import { summarizeHealthSignals } from "./health.js";
import { groupSleepDays, summarizeSleepDays } from "./metrics.js";
import { inferSleepStatus } from "./status.js";
import {
  addDaysToDateKey,
  formatClockMinutes,
  latestCompleteSleepDateKey,
  minutesOfDayInTimeZone,
  noonUtcForDateKey,
} from "./time.js";

export const MUSE_STATUS_SETTING_KEY = "muse_status_override";

export const ANALYSIS_PERIODS = [
  { type: "daily", days: 1, label: "每日分析" },
  { type: "weekly", days: 7, label: "每周分析" },
  { type: "monthly", days: 30, label: "每月分析" },
];

const VALID_SLEEP_STATES = new Set(["asleep", "likely_asleep", "awake", "just_woke", "unknown"]);

const DEFAULT_STATE_LABELS = {
  asleep: "正在睡",
  likely_asleep: "可能正在睡",
  awake: "清醒",
  just_woke: "刚醒",
  unknown: "状态未知",
};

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

function round(value, digits = 2) {
  if (!Number.isFinite(value)) return null;
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

export async function computePeriodSnapshots(sessions, settings, now = new Date()) {
  const ownerTimeZone = settings.ownerTimeZone;
  const groups = groupSleepDays(sessions, ownerTimeZone);
  const groupsByDate = new Map(groups.map((group) => [group.date, group]));
  const latestComplete = latestCompleteSleepDateKey(now, ownerTimeZone);
  const snapshots = {};

  for (const period of ANALYSIS_PERIODS) {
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
    snapshots[period.type] = {
      period,
      dates,
      periodStartUtc,
      periodEndUtc,
      metrics,
      baseline,
      metricsPayload,
      metricsHash,
      defaultTitle: `${period.label} · ${dates[0]}${period.days > 1 ? ` 至 ${dates.at(-1)}` : ""}`,
    };
  }

  return { groups, snapshots };
}

export async function buildMuseContext({
  now = new Date(),
  settings,
  sessions = [],
  sync = null,
  events = [],
  latestEvent = null,
  healthSamples = [],
}) {
  const ownerTimeZone = settings.ownerTimeZone;
  const { groups, snapshots } = await computePeriodSnapshots(sessions, settings, now);
  const status = inferSleepStatus({
    now,
    sessions,
    sync,
    ownerTimeZone,
    event: latestEvent,
  });
  const healthSignals = summarizeHealthSignals(healthSamples, { now, ownerTimeZone });

  const recentDays = groups
    .filter((day) => day.asleepSec > 0)
    .slice(-14)
    .map((day) => {
      const deepSec = day.sessions.reduce((sum, s) => sum + (s.deepSec || 0), 0);
      const remSec = day.sessions.reduce((sum, s) => sum + (s.remSec || 0), 0);
      const coreSec = day.sessions.reduce((sum, s) => sum + (s.coreSec || 0), 0);
      const awakeSec = day.sessions.reduce((sum, s) => sum + (s.awakeSec || 0), 0);
      const effList = day.sessions.map((s) => s.efficiency).filter((v) => Number.isFinite(v));
      const qualList = day.sessions.map((s) => s.qualityScore).filter((v) => Number.isFinite(v));
      return {
        date: day.date,
        asleepHours: round(day.asleepSec / 3600),
        inBedHours: round(day.inBedSec / 3600),
        efficiency: effList.length ? round(effList.reduce((a, b) => a + b, 0) / effList.length, 1) : null,
        qualityScore: qualList.length ? round(qualList.reduce((a, b) => a + b, 0) / qualList.length, 1) : null,
        deepMinutes: Math.round(deepSec / 60),
        remMinutes: Math.round(remSec / 60),
        coreMinutes: Math.round(coreSec / 60),
        awakeMinutes: Math.round(awakeSec / 60),
        mainOnsetLocal: day.main
          ? formatClockMinutes(minutesOfDayInTimeZone(new Date(day.main.startUtc * 1000), ownerTimeZone))
          : null,
        mainWakeLocal: day.main
          ? formatClockMinutes(minutesOfDayInTimeZone(new Date(day.main.endUtc * 1000), ownerTimeZone))
          : null,
        sessions: day.sessions.length,
      };
    });

  const periods = {};
  for (const [key, snap] of Object.entries(snapshots)) {
    periods[key] = {
      periodType: key,
      label: snap.period.label,
      defaultTitle: snap.defaultTitle,
      dates: snap.dates,
      periodStartUtc: snap.periodStartUtc,
      periodEndUtc: snap.periodEndUtc,
      metricsHash: snap.metricsHash,
      metrics: snap.metrics,
      baseline: snap.baseline,
    };
  }

  const nowSec = Math.floor(now.getTime() / 1000);
  const latestSyncAt = sync?.sourceLatestAt || sync?.finishedAt || null;
  const latestSessionEndUtc = status.latestSession?.endUtc
    ? Math.floor(Date.parse(status.latestSession.endUtc) / 1000)
    : null;
  const last3Days = recentDays.slice(-3);
  const recent3DayAvgAsleepHours = last3Days.length
    ? round(last3Days.reduce((sum, d) => sum + (d.asleepHours || 0), 0) / last3Days.length)
    : null;
  const targetHours = round((settings.targetSleepMinutes || 480) / 60);
  const recent3DayDebtHours = last3Days.length
    ? round(last3Days.reduce((sum, d) => sum + Math.max(0, targetHours - (d.asleepHours || 0)), 0))
    : null;

  const timingSignals = {
    localClock: formatClockMinutes(minutesOfDayInTimeZone(now, ownerTimeZone)),
    localMinutesOfDay: Math.round(minutesOfDayInTimeZone(now, ownerTimeZone)),
    hoursSinceLastSync: latestSyncAt ? round((nowSec - latestSyncAt) / 3600) : null,
    hoursSinceLastSessionEnd: latestSessionEndUtc ? round((nowSec - latestSessionEndUtc) / 3600) : null,
    minutesSinceLastEvent: latestEvent?.occurredAt ? Math.round((nowSec - latestEvent.occurredAt) / 60) : null,
    recent3DayAvgAsleepHours,
    recent3DayDebtHours,
    weeklyOnsetStdMinutes: periods.weekly?.metrics?.onsetStdMinutes ?? null,
    weeklyAvgOnset: periods.weekly?.metrics?.averageOnset ?? null,
    weeklyAvgWake: periods.weekly?.metrics?.averageWake ?? null,
  };

  return {
    generatedAt: now.toISOString(),
    ownerTimeZone,
    localTime: now.toLocaleString("zh-CN", { timeZone: ownerTimeZone, hour12: false }),
    timingSignals,
    healthSignals,
    deterministicStatus: status,
    sync,
    recentEvents: events.slice(0, 20),
    recentDays,
    periods,
    guidelines: {
      grounding: "Only cite numbers computed by the server in periods/recentDays/timingSignals/healthSignals/deterministicStatus.",
      medical: "Offer evidence-based sleep science & hygiene guidance only; no clinical medical diagnosis or medication dosages.",
      missingData: "Missing days must not be treated as 0 hours of sleep.",
      markdownSections: ["## 核心洞察", "## 深度趋势", "## 异常与节律", "## 睡眠医学建议", "## 数据限制"],
    },
  };
}

export function normalizeMusePublishPayload(body, { nowSec, snapshots }) {
  const defaultModel = String(body?.model || "muse").trim().slice(0, 80) || "muse";
  let statusAssessment = null;

  const rawStatus = body?.statusAssessment || body?.status || null;
  if (rawStatus && typeof rawStatus === "object") {
    const state = VALID_SLEEP_STATES.has(rawStatus.state) ? rawStatus.state : "unknown";
    let probPct = Number(rawStatus.sleepProbability);
    let conf = Number(rawStatus.confidence);

    if (Number.isFinite(probPct)) {
      probPct = Math.max(0, Math.min(100, Math.round(probPct)));
      if (!Number.isFinite(conf)) {
        const isSleepingState = state === "asleep" || state === "likely_asleep";
        conf = (isSleepingState ? probPct : 100 - probPct) / 100;
      }
    } else if (Number.isFinite(conf)) {
      conf = Math.max(0.05, Math.min(0.99, conf));
      const isSleepingState = state === "asleep" || state === "likely_asleep";
      probPct = Math.round((isSleepingState ? conf : 1 - conf) * 100);
    } else {
      conf = state === "asleep" || state === "awake" ? 0.85 : 0.7;
      probPct = state === "asleep" || state === "likely_asleep" ? 80 : 15;
    }

    conf = Math.max(0.05, Math.min(0.99, Math.round(conf * 100) / 100));
    const validMinutes = Math.max(15, Math.min(720, Number(rawStatus.validMinutes) || 180));
    const reasons = Array.isArray(rawStatus.reasons)
      ? rawStatus.reasons.map((r) => String(r || "").trim()).filter(Boolean).slice(0, 5)
      : [];

    statusAssessment = {
      state,
      label: String(rawStatus.label || DEFAULT_STATE_LABELS[state] || "未知").trim().slice(0, 32),
      confidence: conf,
      sleepProbability: probPct,
      reasons,
      model: String(rawStatus.model || defaultModel).trim().slice(0, 80) || defaultModel,
      generatedAt: nowSec,
      expiresAt: nowSec + validMinutes * 60,
    };
  }

  const rawAnalyses = body?.analyses;
  const list = [];
  if (Array.isArray(rawAnalyses)) {
    for (const item of rawAnalyses) {
      if (item && typeof item === "object") list.push(item);
    }
  } else if (rawAnalyses && typeof rawAnalyses === "object") {
    for (const [periodType, item] of Object.entries(rawAnalyses)) {
      if (item && typeof item === "object") list.push({ periodType, ...item });
    }
  }

  const analyses = [];
  for (const item of list) {
    const periodType = String(item.periodType || item.type || "");
    const snap = snapshots[periodType];
    if (!snap) continue;
    const bodyMd = String(item.bodyMd || item.body || "").trim();
    if (!bodyMd) continue;

    const summary =
      String(item.summary || "").trim() ||
      (snap.metrics.daysWithData
        ? `平均实睡 ${snap.metrics.averageAsleepHours} 小时，入睡 ${snap.metrics.averageOnset}，起床 ${snap.metrics.averageWake}，覆盖 ${snap.metrics.daysWithData}/${snap.metrics.daysRequested} 天。`
        : "数据不足，等待更多睡眠记录同步。");

    analyses.push({
      periodType,
      periodStartUtc: snap.periodStartUtc,
      periodEndUtc: snap.periodEndUtc,
      generatedAt: nowSec,
      model: String(item.model || defaultModel).trim().slice(0, 80) || defaultModel,
      title: String(item.title || snap.defaultTitle).trim().slice(0, 120),
      summary: summary.slice(0, 400),
      bodyMd: bodyMd.slice(0, 12000),
      metricsJson: JSON.stringify(snap.metricsPayload),
      metricsHash: snap.metricsHash,
    });
  }

  return { statusAssessment, analyses };
}

export function mergeMuseStatusOverride(
  deterministicStatus,
  museStatus,
  { nowSec, latestSessionEndUtc = 0, latestEventAt = 0 } = {},
) {
  if (!museStatus || typeof museStatus !== "object") return deterministicStatus;
  if (!Number.isFinite(museStatus.expiresAt) || nowSec > museStatus.expiresAt) {
    return deterministicStatus;
  }
  // If newer sleep data or shortcut event arrived after Muse's assessment, yield to real-time deterministic inference
  if (
    (Number.isFinite(latestSessionEndUtc) && latestSessionEndUtc > museStatus.generatedAt) ||
    (Number.isFinite(latestEventAt) && latestEventAt > museStatus.generatedAt)
  ) {
    return deterministicStatus;
  }

  const ageMin = Math.max(0, Math.round((nowSec - museStatus.generatedAt) / 60));
  const aiFreshness = ageMin < 1 ? "Muse 刚刚研判" : `Muse ${ageMin} 分钟前研判`;
  const reasons = [...(museStatus.reasons || [])];
  if (!reasons.some((r) => r.includes("Muse"))) {
    reasons.push(`${aiFreshness} · ${deterministicStatus.freshness}`);
  }

  return {
    ...deterministicStatus,
    state: VALID_SLEEP_STATES.has(museStatus.state) ? museStatus.state : deterministicStatus.state,
    label: museStatus.label || deterministicStatus.label,
    confidence: Number.isFinite(museStatus.confidence) ? museStatus.confidence : deterministicStatus.confidence,
    sleepProbability: Number.isFinite(museStatus.sleepProbability) ? museStatus.sleepProbability : null,
    reasons,
    aiSource: museStatus.model || "muse",
    aiGeneratedAt: museStatus.generatedAt,
    aiExpiresAt: museStatus.expiresAt,
    deterministicState: deterministicStatus.state,
    deterministicLabel: deterministicStatus.label,
  };
}
