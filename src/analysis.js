import { getSessions, getSettings } from "./db.js";
import { groupSleepDays, summarizeSleepDays } from "./metrics.js";
import { addDaysToDateKey, latestCompleteSleepDateKey, noonUtcForDateKey } from "./time.js";

const PERIODS = [
  { type: "daily", days: 1, label: "每日分析" },
  { type: "weekly", days: 7, label: "每周分析" },
  { type: "monthly", days: 30, label: "每月分析" },
];

function dateRangeEnding(endDate, days) {
  return Array.from({ length: days }, (_, index) => addDaysToDateKey(endDate, index - days + 1));
}

function daysForDates(groupsByDate, dates) {
  return dates.map(
    (date) =>
      groupsByDate.get(date) || {
        date,
        sessions: [],
        main: null,
        asleepSec: 0,
        inBedSec: 0,
      },
  );
}

async function sha256Hex(text) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function fallbackBody(period, metrics, baseline) {
  if (!metrics.daysWithData) {
    return [
      "## 结论",
      "这个周期还没有足够的睡眠数据，暂时无法判断趋势。",
      "",
      "## 数据限制",
      "缺失数据可能来自 iPhone 未同步或设备未记录，不能按 0 小时睡眠处理。",
    ].join("\n");
  }

  const lines = [
    "## 结论",
    `${period.label}覆盖 ${metrics.daysRequested} 个睡眠日，其中 ${metrics.daysWithData} 天有数据；平均实睡 ${metrics.averageAsleepHours} 小时，平均入睡 ${metrics.averageOnset}，平均起床 ${metrics.averageWake}。`,
    "",
    "## 趋势",
    `- 睡眠效率平均 ${metrics.averageEfficiency ?? "--"}%，质量分平均 ${metrics.averageQualityScore ?? "--"}。`,
    `- 入睡时间标准差约 ${metrics.onsetStdMinutes ?? "--"} 分钟，平均每天 ${metrics.averageSessionsPerDay} 段睡眠。`,
    `- 相对 ${metrics.targetHours} 小时目标，累计睡眠债约 ${metrics.sleepDebtHours} 小时。`,
  ];

  if (baseline?.daysWithData) {
    const diff = Math.round((metrics.averageAsleepHours - baseline.averageAsleepHours) * 100) / 100;
    lines.push(
      `- 与前一可比周期相比，平均实睡${diff >= 0 ? "增加" : "减少"} ${Math.abs(diff)} 小时。`,
    );
  }

  lines.push(
    "",
    "## 建议",
    "- 先固定起床时间，再逐步把入睡时间往目标窗口靠。",
    "- 如果白天需要补觉，尽量短一些并放在下午早些时候，避免把夜间主睡眠继续切碎。",
    "- 睡前减少屏幕刺激，给入睡留出稳定的收尾流程。",
    "",
    "## 数据限制",
    "以上是设备估算和趋势复盘，不是医疗诊断；缺失日不按 0 小时处理。",
  );
  return lines.join("\n");
}

function extractAiText(result) {
  if (!result) return "";
  if (typeof result === "string") return result;
  if (typeof result.response === "string") return result.response;
  if (typeof result.result?.response === "string") return result.result.response;
  const choice = result.choices?.[0];
  if (typeof choice?.message?.content === "string") return choice.message.content;
  if (typeof choice?.text === "string") return choice.text;
  return "";
}

async function generateBody(env, period, metrics, baseline) {
  const fallback = fallbackBody(period, metrics, baseline);
  if (env.ENABLE_WORKERS_AI !== "true" || !env.AI || !metrics.daysWithData) {
    return { body: fallback, model: "deterministic-fallback" };
  }

  const model = env.AI_MODEL || "@cf/meta/llama-3.1-8b-instruct-fast";
  const prompt = [
    `请用中文写一份${period.label}，只引用下面 JSON 中的指标，不要编造日期、数值或疾病。`,
    "结构固定为：## 结论、## 趋势、## 异常、## 建议、## 数据限制。",
    "建议只能是一般睡眠卫生建议，不做医疗诊断，不建议药物或补充剂剂量。",
    "缺失数据不能按 0 小时处理。语言直接、具体，避免空泛鼓励。",
    "",
    JSON.stringify({ period: period.type, metrics, baseline }, null, 2),
  ].join("\n");

  try {
    const result = await env.AI.run(model, {
      messages: [
        { role: "system", content: "你是一个谨慎的睡眠趋势分析助手，只根据给定统计指标写作。" },
        { role: "user", content: prompt },
      ],
      max_tokens: 900,
      temperature: 0.3,
    });
    const text = extractAiText(result).trim();
    if (text.length < 80) throw new Error("AI response too short");
    return { body: text, model };
  } catch {
    return { body: fallback, model: "deterministic-fallback" };
  }
}

export async function ensureAnalyses(env, { force = false, now = new Date(), maxPeriods = 1 } = {}) {
  const settings = await getSettings(env);
  const ownerTimeZone = settings.ownerTimeZone;
  const sinceUtc = Math.floor(now.getTime() / 1000) - 130 * 24 * 60 * 60;
  const sessions = await getSessions(env, { sinceUtc, limit: 3000 });
  const groups = groupSleepDays(sessions, ownerTimeZone);
  const groupsByDate = new Map(groups.map((group) => [group.date, group]));
  const latestComplete = latestCompleteSleepDateKey(now, ownerTimeZone);
  const candidates = [];

  for (const period of PERIODS) {
    const dates = dateRangeEnding(latestComplete, period.days);
    const baselineDates = dateRangeEnding(addDaysToDateKey(latestComplete, -period.days), period.days);
    const metrics = summarizeSleepDays(daysForDates(groupsByDate, dates), {
      targetMinutes: settings.targetSleepMinutes,
      timeZone: ownerTimeZone,
    });
    const baseline = summarizeSleepDays(daysForDates(groupsByDate, baselineDates), {
      targetMinutes: settings.targetSleepMinutes,
      timeZone: ownerTimeZone,
    });
    const periodStartUtc = Math.floor(noonUtcForDateKey(dates[0], ownerTimeZone).getTime() / 1000);
    const periodEndUtc = Math.floor(
      noonUtcForDateKey(addDaysToDateKey(dates.at(-1), 1), ownerTimeZone).getTime() / 1000,
    );
    const metricsPayload = {
      ownerTimeZone,
      dates,
      metrics,
      baseline,
    };
    const metricsHash = await sha256Hex(JSON.stringify(metricsPayload));
    const existing = await env.DB.prepare(
      `SELECT metrics_hash, model FROM analyses
       WHERE period_type = ? AND period_start_utc = ? AND period_end_utc = ?`,
    )
      .bind(period.type, periodStartUtc, periodEndUtc)
      .first();

    if (!force && existing?.metrics_hash === metricsHash) continue;
    if (!force && existing?.model && existing.model !== "deterministic-fallback" && env.ENABLE_WORKERS_AI !== "true") {
      continue;
    }
    candidates.push({
      period,
      dates,
      metrics,
      baseline,
      periodStartUtc,
      periodEndUtc,
      metricsPayload,
      metricsHash,
      missing: !existing,
    });
  }

  candidates.sort((a, b) => Number(b.missing) - Number(a.missing));
  const generated = [];
  for (const candidate of candidates.slice(0, maxPeriods)) {
    const {
      period,
      dates,
      metrics,
      baseline,
      periodStartUtc,
      periodEndUtc,
      metricsPayload,
      metricsHash,
    } = candidate;
    const { body, model } = await generateBody(env, period, metrics, baseline);
    const summary = metrics.daysWithData
      ? `平均实睡 ${metrics.averageAsleepHours} 小时，入睡 ${metrics.averageOnset}，起床 ${metrics.averageWake}，覆盖 ${metrics.daysWithData}/${metrics.daysRequested} 天。`
      : "数据不足，等待更多睡眠记录同步。";
    const title = `${period.label} · ${dates[0]}${period.days > 1 ? ` 至 ${dates.at(-1)}` : ""}`;

    await env.DB.prepare(
      `INSERT INTO analyses(
         period_type, period_start_utc, period_end_utc, generated_at,
         model, title, summary, body_md, metrics_json, metrics_hash
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(period_type, period_start_utc, period_end_utc) DO UPDATE SET
         generated_at = excluded.generated_at,
         model = excluded.model,
         title = excluded.title,
         summary = excluded.summary,
         body_md = excluded.body_md,
         metrics_json = excluded.metrics_json,
         metrics_hash = excluded.metrics_hash`,
    )
      .bind(
        period.type,
        periodStartUtc,
        periodEndUtc,
        Math.floor(now.getTime() / 1000),
        model,
        title,
        summary,
        body,
        JSON.stringify(metricsPayload),
        metricsHash,
      )
      .run();
    generated.push(period.type);
  }

  return generated;
}
