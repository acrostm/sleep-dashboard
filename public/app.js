const visitorTimeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
let dashboard = null;
let selectedRange = 90;
let selectedAnalysis = "daily";
let selectedTimelineDate = null;
let timelineDaySessions = new Map();
let currentView = location.hash === "#details" ? "details" : "status";

const $ = (selector) => document.querySelector(selector);
const CONFIDENCE_RADIUS = 118;
const CONFIDENCE_CIRCUMFERENCE = 2 * Math.PI * CONFIDENCE_RADIUS;

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function partsInTimeZone(date, timeZone = visitorTimeZone) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return {
    year: Number(values.year),
    month: Number(values.month),
    day: Number(values.day),
    hour: Number(values.hour) % 24,
    minute: Number(values.minute),
    second: Number(values.second),
  };
}

function dateKey(parts) {
  return `${parts.year}-${String(parts.month).padStart(2, "0")}-${String(parts.day).padStart(2, "0")}`;
}

function addDays(key, days) {
  const [year, month, day] = key.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day) + days * 86400000).toISOString().slice(0, 10);
}

function timeZoneOffsetMs(date, timeZone = visitorTimeZone) {
  const parts = partsInTimeZone(date, timeZone);
  const asUtc = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
  return asUtc - Math.floor(date.getTime() / 1000) * 1000;
}

function zonedTimeToUtc(parts, timeZone = visitorTimeZone) {
  const guess = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour || 0, parts.minute || 0, parts.second || 0);
  let utc = guess - timeZoneOffsetMs(new Date(guess), timeZone);
  utc = guess - timeZoneOffsetMs(new Date(utc), timeZone);
  return new Date(utc);
}

function localMidnightUtc(key) {
  const [year, month, day] = key.split("-").map(Number);
  return zonedTimeToUtc({ year, month, day, hour: 0, minute: 0, second: 0 });
}

function minutesOfDay(date, timeZone = visitorTimeZone) {
  const parts = partsInTimeZone(date, timeZone);
  return parts.hour * 60 + parts.minute + parts.second / 60;
}

function sleepDateKey(date) {
  const parts = partsInTimeZone(date);
  const key = dateKey(parts);
  return parts.hour < 12 ? addDays(key, -1) : key;
}

function latestCompleteSleepDate() {
  const parts = partsInTimeZone(new Date());
  return addDays(dateKey(parts), parts.hour >= 12 ? -1 : -2);
}

function formatDateTime(unixSeconds) {
  if (!unixSeconds) return "--";
  return new Intl.DateTimeFormat("zh-CN", {
    timeZone: visitorTimeZone,
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(new Date(unixSeconds * 1000));
}

function formatTimeOnly(unixSeconds) {
  if (!unixSeconds) return "--:--";
  return new Intl.DateTimeFormat("zh-CN", {
    timeZone: visitorTimeZone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(new Date(unixSeconds * 1000));
}

function formatHours(hours) {
  if (!Number.isFinite(hours)) return "--";
  return `${hours.toFixed(1)} 小时`;
}

function formatDurationMinutes(totalMinutes) {
  if (!Number.isFinite(totalMinutes) || totalMinutes < 0) return "--";
  const rounded = Math.round(totalMinutes);
  const h = Math.floor(rounded / 60);
  const m = rounded % 60;
  if (h === 0) return `${m} 分钟`;
  if (m === 0) return `${h} 小时`;
  return `${h} 小时 ${m} 分钟`;
}

function circularMean(values) {
  if (!values.length) return null;
  let x = 0;
  let y = 0;
  for (const value of values) {
    const angle = ((value % 1440) / 1440) * Math.PI * 2;
    x += Math.cos(angle);
    y += Math.sin(angle);
  }
  let angle = Math.atan2(y / values.length, x / values.length);
  if (angle < 0) angle += Math.PI * 2;
  return (angle / (Math.PI * 2)) * 1440;
}

function circularStd(values) {
  const mean = circularMean(values);
  if (mean === null || values.length < 2) return null;
  const variance =
    values.reduce((sum, value) => {
      let diff = Math.abs((((value - mean) % 1440) + 1440) % 1440);
      if (diff > 720) diff = 1440 - diff;
      return sum + diff * diff;
    }, 0) / values.length;
  return Math.sqrt(variance);
}

function clock(minutes) {
  if (!Number.isFinite(minutes)) return "--:--";
  const normalized = ((Math.round(minutes) % 1440) + 1440) % 1440;
  return `${String(Math.floor(normalized / 60)).padStart(2, "0")}:${String(normalized % 60).padStart(2, "0")}`;
}

function groupSleepDays(sessions) {
  const groups = new Map();
  for (const session of sessions) {
    const key = sleepDateKey(new Date(session.startUtc * 1000));
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(session);
  }
  return [...groups.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, daySessions]) => ({
      date,
      sessions: daySessions,
      main: [...daySessions].sort((a, b) => b.asleepSec - a.asleepSec)[0],
      asleepSec: daySessions.reduce((sum, session) => sum + session.asleepSec, 0),
    }));
}

function selectedSleepDays(range = selectedRange) {
  const end = latestCompleteSleepDate();
  const start = addDays(end, -range + 1);
  const groups = groupSleepDays(dashboard.sessions).filter(
    (day) => day.date >= start && day.date <= end && day.asleepSec > 0,
  );
  return { start, end, groups };
}

function syncCoverageLabel(sync) {
  if (!sync) return "尚无同步记录";
  if (sync.coverageComplete === true) return "覆盖完整";
  if (sync.coverageComplete === false) return "覆盖可能不完整";
  return "快捷指令同步";
}

function syncSummaryText(sync) {
  if (!sync) return "尚无同步记录";
  return `最近同步 ${formatDateTime(sync.finishedAt)} · ${sync.recordCount} 条 · ${syncCoverageLabel(sync)}`;
}

/* 星空微粒与视差初始化 */
function initAmbientStars() {
  const container = $("#ambient-stars");
  if (!container || container.childElementCount > 0) return;
  const fragment = document.createDocumentFragment();
  for (let i = 0; i < 36; i += 1) {
    const star = document.createElement("span");
    star.className = "star-dot";
    const left = ((i * 37 + 13) % 97) + 1.5;
    const top = ((i * 53 + 7) % 88) + 4;
    const dur = 3.8 + (i % 5) * 0.9;
    const delay = (i % 7) * 0.6;
    star.style.left = `${left}%`;
    star.style.top = `${top}%`;
    star.style.setProperty("--twinkle-dur", `${dur}s`);
    star.style.setProperty("--twinkle-delay", `${delay}s`);
    fragment.appendChild(star);
  }
  container.appendChild(fragment);
}

function initParallax() {
  const stage = $("#celestial-stage");
  if (!stage) return;
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const finePointer = window.matchMedia("(pointer: fine)").matches;
  if (reduced || !finePointer) return;

  window.addEventListener("pointermove", (event) => {
    if (currentView !== "status" || $("#dashboard-view").hidden) return;
    const x = (event.clientX / window.innerWidth - 0.5) * 14;
    const y = (event.clientY / window.innerHeight - 0.5) * 14;
    stage.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0)`;
  });
}

/* SVG 弧段几何计算（00:00 在正上方，顺时针 24 小时） */
function polarPoint(cx, cy, r, minute) {
  const angleRad = ((minute / 1440) * 360 - 90) * (Math.PI / 180);
  return {
    x: cx + r * Math.cos(angleRad),
    y: cy + r * Math.sin(angleRad),
  };
}

function describeArc(cx, cy, r, startMinute, endMinute) {
  const start = ((startMinute % 1440) + 1440) % 1440;
  const end = ((endMinute % 1440) + 1440) % 1440;
  let delta = end - start;
  if (delta <= 0) delta += 1440;
  if (delta >= 1439) return "";
  const p1 = polarPoint(cx, cy, r, start);
  const p2 = polarPoint(cx, cy, r, start + delta);
  const largeArc = delta > 720 ? 1 : 0;
  return `M ${p1.x.toFixed(2)} ${p1.y.toFixed(2)} A ${r} ${r} 0 ${largeArc} 1 ${p2.x.toFixed(2)} ${p2.y.toFixed(2)}`;
}

function updateLiveClock() {
  const now = new Date();
  const clockEl = $("#stage-clock");
  if (clockEl) {
    clockEl.textContent = new Intl.DateTimeFormat("zh-CN", {
      timeZone: visitorTimeZone,
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).format(now);
  }
  if (!dashboard) return;
  const ownerZone = dashboard.settings?.ownerTimeZone || visitorTimeZone;
  const ownerMinute = minutesOfDay(now, ownerZone);
  const pointer = $("#now-pointer");
  if (pointer) {
    pointer.setAttribute("transform", `rotate(${((ownerMinute / 1440) * 360).toFixed(2)} 180 180)`);
  }
  updateStatusSubline(now);
}

function updateStatusSubline(now = new Date()) {
  const subline = $("#status-subline");
  if (!subline || !dashboard?.status) return;
  const status = dashboard.status;
  const ownerZone = status.ownerTimeZone || visitorTimeZone;

  if (status.state === "asleep" && status.latestSession) {
    const startMs = Date.parse(status.latestSession.startUtc);
    const mins = Math.max(1, (now.getTime() - startMs) / 60000);
    subline.textContent = `当前睡眠片段已持续约 ${formatDurationMinutes(mins)}`;
    return;
  }

  if (status.state === "likely_asleep") {
    if (status.latestEvent && ["bedtime_start", "sleep_focus_on", "winding_down"].includes(status.latestEvent.eventType)) {
      const mins = Math.max(1, (now.getTime() / 1000 - status.latestEvent.occurredAt) / 60);
      subline.textContent = `快捷指令约 ${formatDurationMinutes(mins)}前记录入睡信号 · 等待阶段数据回传`;
      return;
    }
    if (status.latestSession) {
      const endMs = Date.parse(status.latestSession.endUtc);
      const mins = Math.max(1, (now.getTime() - endMs) / 60000);
      subline.textContent = `已进入习惯睡眠窗口（${ownerZone}）· 距上次醒来 ${formatDurationMinutes(mins)}`;
      return;
    }
  }

  if ((status.state === "awake" || status.state === "just_woke") && status.latestSession) {
    const endMs = Date.parse(status.latestSession.endUtc);
    const mins = Math.max(1, (now.getTime() - endMs) / 60000);
    if (status.state === "just_woke") {
      subline.textContent = `刚刚醒来 · 唤醒后约 ${formatDurationMinutes(mins)}`;
    } else {
      subline.textContent = `已清醒约 ${formatDurationMinutes(mins)} · 本地节律正常`;
    }
    return;
  }

  subline.textContent = "等待更多 Apple Health 或快捷指令数据同步";
}

function renderStatusStage() {
  const status = dashboard.status;
  const stateKey = status.state || "unknown";
  document.body.dataset.state = stateKey;

  $("#status-label").textContent = status.label;
  $("#mini-status-text").textContent = status.label;
  $("#status-confidence").textContent = `置信度 ${Math.round(status.confidence * 100)}%`;
  $("#sync-freshness").textContent = status.freshness;
  $("#last-sleep-chip").textContent = status.latestSession
    ? `最近一觉 ${status.latestSession.asleepHours.toFixed(1)} 小时`
    : "最近一觉 --";
  $("#sync-detail-mini").textContent = syncSummaryText(dashboard.sync);
  $("#status-reasons").innerHTML = status.reasons.map((reason) => `<li>${escapeHtml(reason)}</li>`).join("");

  // 置信度圆环动画
  const arc = $("#confidence-arc");
  if (arc) {
    arc.style.strokeDasharray = `${CONFIDENCE_CIRCUMFERENCE.toFixed(2)}`;
    const targetOffset = CONFIDENCE_CIRCUMFERENCE * (1 - Math.max(0.05, Math.min(1, status.confidence || 0.2)));
    requestAnimationFrame(() => {
      arc.style.strokeDashoffset = `${targetOffset.toFixed(2)}`;
    });
  }

  // 习惯睡眠窗口弧段
  const habitualArc = $("#habitual-arc");
  if (habitualArc) {
    if (status.habitualWindow) {
      habitualArc.setAttribute(
        "d",
        describeArc(180, 180, 146, status.habitualWindow.startMinute, status.habitualWindow.endMinute),
      );
    } else {
      habitualArc.setAttribute("d", "");
    }
  }

  // 底部进入详情预览文案
  const week = selectedSleepDays(7);
  const weekAvg = week.groups.length
    ? week.groups.reduce((sum, d) => sum + d.asleepSec, 0) / 3600 / week.groups.length
    : null;
  const dailyAnalysis = dashboard.analyses.find((a) => a.periodType === "daily");
  const previewParts = [];
  if (Number.isFinite(weekAvg)) previewParts.push(`近 7 天均睡 ${weekAvg.toFixed(1)}h`);
  if (dailyAnalysis) previewParts.push("AI 趋势复盘已就绪");
  else previewParts.push("时间轴 · 统计 · AI 建议");
  $("#enter-cta-preview").textContent = previewParts.join(" · ");

  updateLiveClock();
}

function renderStats() {
  const { start, end, groups } = selectedSleepDays();
  $("#range-note").textContent = `统计 ${start} 至 ${end} 的完整睡眠日；有数据 ${groups.length}/${selectedRange} 天。`;
  const targetMinutes = dashboard.settings.targetSleepMinutes || 480;
  const targetHours = targetMinutes / 60;
  const totalAsleep = groups.reduce((sum, day) => sum + day.asleepSec, 0);
  const averageHours = groups.length ? totalAsleep / 3600 / groups.length : NaN;
  const goalPct = Number.isFinite(averageHours) ? Math.min(100, Math.round((averageHours / targetHours) * 100)) : 0;

  const onset = groups.map((day) => minutesOfDay(new Date(day.main.startUtc * 1000)));
  const wake = groups.map((day) => minutesOfDay(new Date(day.main.endUtc * 1000)));
  const onsetStd = circularStd(onset);
  const regularityLabel =
    onsetStd === null ? "样本不足" : onsetStd <= 30 ? "非常规律" : onsetStd <= 60 ? "较规律" : "波动偏大";

  // 严格统计当前选定时间范围内的 sessions，保证 7/30/90 天联动一致
  const rangeSessions = groups.flatMap((day) => day.sessions);
  const efficiencies = rangeSessions.map((session) => session.efficiency).filter(Number.isFinite);
  const qualities = rangeSessions.map((session) => session.qualityScore).filter(Number.isFinite);
  const debt = groups.reduce((sum, day) => sum + Math.max(0, targetMinutes - day.asleepSec / 60) / 60, 0);

  const stageTotal = rangeSessions.reduce(
    (acc, session) => {
      acc.deep += session.deepSec || 0;
      acc.rem += session.remSec || 0;
      acc.core += session.coreSec || 0;
      return acc;
    },
    { deep: 0, rem: 0, core: 0 },
  );
  const stageSum = stageTotal.deep + stageTotal.rem + stageTotal.core;
  const deepPct = stageSum ? Math.round((stageTotal.deep / stageSum) * 100) : 0;
  const remPct = stageSum ? Math.round((stageTotal.rem / stageSum) * 100) : 0;
  const corePct = stageSum ? Math.max(0, 100 - deepPct - remPct) : 0;

  const avgEff = efficiencies.length
    ? `${(efficiencies.reduce((a, b) => a + b, 0) / efficiencies.length).toFixed(1)}%`
    : "--";
  const avgQual = qualities.length
    ? `${(qualities.reduce((a, b) => a + b, 0) / qualities.length).toFixed(0)}`
    : "--";

  $("#stats-grid").innerHTML = `
    <article class="stat-card">
      <span class="stat-label">平均实睡时长</span>
      <strong class="stat-value">${escapeHtml(formatHours(averageHours))}</strong>
      <div class="goal-bar" aria-hidden="true"><div class="goal-fill" style="width:${goalPct}%"></div></div>
      <small class="stat-note">目标 ${targetHours} 小时 · 累计睡眠债 ${debt.toFixed(1)} 小时</small>
    </article>
    <article class="stat-card">
      <span class="stat-label">平均入睡 / 起床</span>
      <strong class="stat-value">${escapeHtml(clock(circularMean(onset)))} / ${escapeHtml(clock(circularMean(wake)))}</strong>
      <small class="stat-note">入睡波动约 ${onsetStd === null ? "--" : Math.round(onsetStd)} 分钟 · ${regularityLabel}</small>
    </article>
    <article class="stat-card">
      <span class="stat-label">睡眠效率 / 质量分</span>
      <strong class="stat-value">${escapeHtml(avgEff)} / ${escapeHtml(avgQual)}</strong>
      <small class="stat-note">基于所选 ${selectedRange} 天 · 设备估算非医学测量</small>
    </article>
    <article class="stat-card">
      <span class="stat-label">深睡 / REM 占比</span>
      <strong class="stat-value">${stageSum ? `${deepPct}% / ${remPct}%` : "--"}</strong>
      <div class="stage-stack" aria-hidden="true">
        <span class="stack-deep" style="width:${deepPct}%"></span>
        <span class="stack-rem" style="width:${remPct}%"></span>
        <span class="stack-core" style="width:${corePct}%"></span>
      </div>
      <small class="stat-note">核心 ${stageSum ? `${corePct}%` : "--"} · 均每天 ${groups.length ? (rangeSessions.length / groups.length).toFixed(1) : "--"} 段睡眠</small>
    </article>`;
}

function timelineSegments() {
  const today = dateKey(partsInTimeZone(new Date()));
  const dates = Array.from({ length: selectedRange }, (_, index) =>
    addDays(today, index - selectedRange + 1),
  );
  const byDate = new Map(dates.map((date) => [date, { segments: [], asleepSec: 0, sessions: [] }]));

  for (const session of dashboard.sessions) {
    const start = new Date(session.startUtc * 1000);
    const end = new Date(session.endUtc * 1000);
    let cursor = start;
    while (cursor < end) {
      const key = dateKey(partsInTimeZone(cursor));
      const nextMidnight = localMidnightUtc(addDays(key, 1));
      const segmentEnd = end < nextMidnight ? end : nextMidnight;
      if (byDate.has(key)) {
        const entry = byDate.get(key);
        const startMinute = minutesOfDay(cursor);
        const endMinute = segmentEnd.getTime() === nextMidnight.getTime() ? 1440 : minutesOfDay(segmentEnd);
        const fraction = (segmentEnd - cursor) / Math.max(1, end - start);
        entry.segments.push({ startMinute, endMinute, session });
        entry.asleepSec += session.asleepSec * fraction;
        if (!entry.sessions.includes(session)) entry.sessions.push(session);
      }
      cursor = segmentEnd;
    }
  }
  return dates.map((date) => ({ date, ...byDate.get(date) }));
}

function weekdayLabel(key) {
  const [year, month, day] = key.split("-").map(Number);
  return new Intl.DateTimeFormat("zh-CN", { weekday: "short", timeZone: "UTC" }).format(
    new Date(Date.UTC(year, month - 1, day)),
  );
}

function renderTimelineInspector(date) {
  const box = $("#timeline-inspector");
  if (!box) return;
  const info = timelineDaySessions.get(date);
  if (!info || !info.sessions.length) {
    box.hidden = false;
    box.innerHTML = `<span><strong>${escapeHtml(date)}</strong> · 当日无睡眠记录（未同步或未佩戴记录，不按 0 小时计算）</span>`;
    return;
  }
  const details = info.sessions
    .map((s) => {
      const deepMin = Math.round((s.deepSec || 0) / 60);
      const remMin = Math.round((s.remSec || 0) / 60);
      const coreMin = Math.round((s.coreSec || 0) / 60);
      const eff = Number.isFinite(s.efficiency) ? `效率 ${s.efficiency.toFixed(1)}%` : "";
      const wakeCount = Number.isFinite(s.awakenings) ? `醒来 ${s.awakenings} 次` : "";
      return `${formatTimeOnly(s.startUtc)}–${formatTimeOnly(s.endUtc)}（实睡 ${(s.asleepSec / 3600).toFixed(1)}h · 深睡 ${deepMin}m / REM ${remMin}m / 核心 ${coreMin}m${eff ? ` · ${eff}` : ""}${wakeCount ? ` · ${wakeCount}` : ""}）`;
    })
    .join(" ｜ ");
  box.hidden = false;
  box.innerHTML = `<span><strong>${escapeHtml(date)} ${escapeHtml(weekdayLabel(date))}</strong> · 日内累计 ${(info.asleepSec / 3600).toFixed(1)}h</span><span>${escapeHtml(details)}</span>`;
}

function renderTimeline() {
  const rows = timelineSegments().reverse();
  timelineDaySessions = new Map(rows.map((r) => [r.date, r]));
  $("#timeline").innerHTML = rows
    .map((row) => {
      const segments = row.segments
        .map(
          (segment) =>
            `<span class="sleep-segment" style="left:${(segment.startMinute / 1440) * 100}%;width:${Math.max(0.25, ((segment.endMinute - segment.startMinute) / 1440) * 100)}%"></span>`,
        )
        .join("");
      const selectedClass = selectedTimelineDate === row.date ? " is-selected" : "";
      return `
        <div class="timeline-row${selectedClass}" data-date="${escapeHtml(row.date)}">
          <span class="timeline-date">${row.date.slice(5)} ${weekdayLabel(row.date)}</span>
          <span class="track"><span class="ideal-window"></span>${segments}</span>
          <span class="timeline-total">${row.asleepSec ? `${(row.asleepSec / 3600).toFixed(1)}h` : "--"}</span>
        </div>`;
    })
    .join("");
}

function renderTrend() {
  const end = latestCompleteSleepDate();
  const targetHours = (dashboard.settings.targetSleepMinutes || 480) / 60;
  const dates = Array.from({ length: 30 }, (_, index) => addDays(end, index - 29));
  const groups = new Map(groupSleepDays(dashboard.sessions).map((day) => [day.date, day]));
  $("#trend").innerHTML = dates
    .map((date) => {
      const day = groups.get(date);
      const hasData = Boolean(day && day.asleepSec > 0);
      const hours = hasData ? day.asleepSec / 3600 : 0;
      const height = hasData ? Math.min(100, Math.max(4, (hours / 12) * 100)) : 0;
      const barClass = hasData ? (hours >= targetHours ? "trend-bar is-goal" : "trend-bar") : "trend-bar is-empty";
      const tipText = hasData ? `${date}：实睡 ${hours.toFixed(1)} 小时` : `${date}：无记录（未同步或未记录）`;
      return `
        <div class="trend-bar-wrap" data-tip="${escapeHtml(tipText)}">
          <div class="${barClass}" style="height:${height}%"></div>
          <span class="trend-label">${date.slice(5)}</span>
        </div>`;
    })
    .join("");
}

function renderOnsetChart() {
  const container = $("#onset-chart");
  if (!container) return;
  const end = latestCompleteSleepDate();
  const dates = Array.from({ length: 30 }, (_, index) => addDays(end, index - 29));
  const groups = new Map(groupSleepDays(dashboard.sessions).map((day) => [day.date, day]));

  // 纵轴窗口：18:00 (0m) 到 次日 10:00 (960m)
  const w = 520;
  const h = 185;
  const padL = 44;
  const padR = 12;
  const padT = 12;
  const padB = 22;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;

  const shiftMinutes = (m) => {
    let shifted = ((m - 1080) % 1440 + 1440) % 1440;
    if (shifted > 1200) shifted -= 1440;
    return Math.max(-60, Math.min(960, shifted));
  };
  const yForShifted = (s) => padT + ((s + 60) / 1020) * plotH;

  // 目标入睡线
  const [tbH, tbM] = String(dashboard.settings.targetBedtime || "00:00").split(":").map(Number);
  const targetShifted = shiftMinutes((tbH || 0) * 60 + (tbM || 0));
  const targetY = yForShifted(targetShifted);

  const ticks = [
    { label: "18:00", shifted: 0 },
    { label: "21:00", shifted: 180 },
    { label: "00:00", shifted: 360 },
    { label: "03:00", shifted: 540 },
    { label: "06:00", shifted: 720 },
    { label: "09:00", shifted: 900 },
  ];

  const points = [];
  dates.forEach((date, idx) => {
    const day = groups.get(date);
    if (!day || !day.main) return;
    const min = minutesOfDay(new Date(day.main.startUtc * 1000));
    const shifted = shiftMinutes(min);
    const x = padL + (idx / Math.max(1, dates.length - 1)) * plotW;
    const y = yForShifted(shifted);
    points.push({ x, y, date, time: clock(min) });
  });

  const gridLines = ticks
    .map((tick) => {
      const y = yForShifted(tick.shifted);
      return `
        <line x1="${padL}" y1="${y.toFixed(1)}" x2="${w - padR}" y2="${y.toFixed(1)}" class="onset-grid-line" />
        <text x="${padL - 8}" y="${(y + 4).toFixed(1)}" text-anchor="end" class="onset-axis-label">${tick.label}</text>`;
    })
    .join("");

  const pathD = points
    .map((p, idx) => `${idx === 0 ? "M" : "L"} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`)
    .join(" ");

  const dots = points
    .map(
      (p) =>
        `<circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="4" class="onset-dot" data-tip="${escapeHtml(`${p.date} · 主睡眠入睡 ${p.time}`)}"></circle>`,
    )
    .join("");

  container.innerHTML = `
    <svg viewBox="0 0 ${w} ${h}" class="onset-svg" role="img" aria-label="近30天入睡时刻分布">
      ${gridLines}
      <line x1="${padL}" y1="${targetY.toFixed(1)}" x2="${w - padR}" y2="${targetY.toFixed(1)}" class="onset-target-line" />
      ${points.length > 1 ? `<path d="${pathD}" class="onset-path" />` : ""}
      ${dots}
      <text x="${padL}" y="${h - 4}" class="onset-axis-label">${dates[0].slice(5)}</text>
      <text x="${w - padR}" y="${h - 4}" text-anchor="end" class="onset-axis-label">${dates.at(-1).slice(5)}</text>
    </svg>`;
}

function parseMarkdownSections(markdown) {
  const sections = [];
  let current = { title: "分析正文", lines: [] };
  for (const rawLine of String(markdown || "").split("\n")) {
    const line = rawLine.trim();
    if (!line) continue;
    if (line.startsWith("## ")) {
      if (current.lines.length) sections.push(current);
      current = { title: line.slice(3).trim(), lines: [] };
    } else {
      current.lines.push(line);
    }
  }
  if (current.lines.length) sections.push(current);
  return sections;
}

function renderSectionLines(lines) {
  const html = [];
  let inList = false;
  for (const line of lines) {
    if (line.startsWith("- ")) {
      if (!inList) html.push("<ul>");
      inList = true;
      html.push(`<li>${escapeHtml(line.slice(2))}</li>`);
    } else {
      if (inList) html.push("</ul>");
      inList = false;
      html.push(`<p>${escapeHtml(line)}</p>`);
    }
  }
  if (inList) html.push("</ul>");
  return html.join("");
}

function renderAnalysis() {
  const analysis = dashboard.analyses.find((item) => item.periodType === selectedAnalysis);
  if (!analysis) {
    $("#analysis").innerHTML = '<p class="empty">这个周期的分析还没有生成，等待下一次同步或定时任务。</p>';
    return;
  }
  const sections = parseMarkdownSections(analysis.bodyMd);
  const blocksHtml = sections
    .map((sec) => {
      const wide = sec.title.includes("建议") || sec.title.includes("结论") || sec.title.includes("限制");
      return `
        <div class="analysis-block${wide ? " is-wide" : ""}">
          <h4>${escapeHtml(sec.title)}</h4>
          ${renderSectionLines(sec.lines)}
        </div>`;
    })
    .join("");

  $("#analysis").innerHTML = `
    <div class="analysis-header">
      <p class="analysis-meta">${escapeHtml(analysis.title)} · 生成于 ${formatDateTime(analysis.generatedAt)} · ${escapeHtml(analysis.model)}</p>
    </div>
    <div class="analysis-summary-box">${escapeHtml(analysis.summary)}</div>
    <div class="analysis-sections">${blocksHtml}</div>`;
}

function renderDetailsView() {
  $("#timezone-line").textContent = `访问者时区：${visitorTimeZone} · 所有者时区：${dashboard.settings.ownerTimeZone}`;
  $("#sync-detail").textContent = syncSummaryText(dashboard.sync);
  renderStats();
  renderTimeline();
  if (selectedTimelineDate) renderTimelineInspector(selectedTimelineDate);
  renderTrend();
  renderOnsetChart();
  renderAnalysis();
}

function applyView(view, { updateHash = true } = {}) {
  currentView = view === "details" ? "details" : "status";
  document.body.dataset.view = currentView;
  $("#status-stage").hidden = currentView !== "status";
  $("#details-view").hidden = currentView !== "details";
  if (updateHash) {
    const targetHash = currentView === "details" ? "#details" : "#status";
    if (location.hash !== targetHash) {
      history.pushState(null, "", targetHash);
    }
  }
  window.scrollTo({ top: 0, behavior: "instant" });
}

function renderAll() {
  renderStatusStage();
  renderDetailsView();
}

async function loadDashboard({ manual = false } = {}) {
  const btns = [$("#stage-refresh-button"), $("#refresh-button")].filter(Boolean);
  if (manual) btns.forEach((b) => b.classList.add("is-spinning"));
  try {
    const response = await fetch("/api/dashboard?days=90", { credentials: "same-origin" });
    if (response.status === 401) {
      $("#loading").hidden = true;
      $("#dashboard-view").hidden = true;
      $("#login-view").hidden = false;
      return;
    }
    if (!response.ok) throw new Error(`Dashboard API failed: ${response.status}`);
    dashboard = await response.json();
    $("#loading").hidden = true;
    $("#login-view").hidden = true;
    $("#dashboard-view").hidden = false;
    renderAll();
    applyView(currentView, { updateHash: false });
  } finally {
    btns.forEach((b) => b.classList.remove("is-spinning"));
  }
}

/* 悬浮提示 Tooltip */
function bindTooltipDelegation() {
  const tip = $("#tooltip");
  if (!tip) return;
  document.addEventListener("pointerover", (event) => {
    const target = event.target.closest("[data-tip]");
    if (!target) return;
    tip.textContent = target.dataset.tip;
    tip.hidden = false;
  });
  document.addEventListener("pointermove", (event) => {
    if (tip.hidden) return;
    const x = Math.min(window.innerWidth - 290, event.clientX + 14);
    const y = Math.max(12, event.clientY - 38);
    tip.style.left = `${x}px`;
    tip.style.top = `${y}px`;
  });
  document.addEventListener("pointerout", (event) => {
    if (event.target.closest("[data-tip]")) {
      tip.hidden = true;
    }
  });
}

/* 事件绑定 */
$("#login-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const errEl = $("#login-error");
  errEl.textContent = "";
  const password = new FormData(event.currentTarget).get("password");
  const response = await fetch("/api/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ password }),
  });
  if (!response.ok) {
    errEl.textContent = response.status === 429 ? "尝试次数过多，请稍后再试。" : "密码不正确。";
    const card = $(".login-card");
    card.classList.remove("shake");
    void card.offsetWidth;
    card.classList.add("shake");
    return;
  }
  await loadDashboard();
});

$("#enter-details-button").addEventListener("click", () => applyView("details"));
$("#back-to-stage-button").addEventListener("click", () => applyView("status"));
window.addEventListener("hashchange", () => {
  applyView(location.hash === "#details" ? "details" : "status", { updateHash: false });
});

$("#stage-refresh-button").addEventListener("click", () => loadDashboard({ manual: true }).catch(showError));
$("#refresh-button").addEventListener("click", () => loadDashboard({ manual: true }).catch(showError));

async function handleLogout() {
  await fetch("/api/logout", { method: "POST" });
  location.hash = "";
  location.reload();
}
$("#stage-logout-button").addEventListener("click", handleLogout);
$("#logout-button").addEventListener("click", handleLogout);

document.querySelectorAll("[data-range]").forEach((button) => {
  button.addEventListener("click", () => {
    selectedRange = Number(button.dataset.range);
    document.querySelectorAll("[data-range]").forEach((item) => item.classList.toggle("active", item === button));
    renderStats();
    renderTimeline();
  });
});

document.querySelectorAll("[data-analysis]").forEach((button) => {
  button.addEventListener("click", () => {
    selectedAnalysis = button.dataset.analysis;
    document.querySelectorAll("[data-analysis]").forEach((item) => item.classList.toggle("active", item === button));
    renderAnalysis();
  });
});

$("#timeline").addEventListener("click", (event) => {
  const row = event.target.closest(".timeline-row");
  if (!row) return;
  selectedTimelineDate = row.dataset.date;
  document.querySelectorAll(".timeline-row").forEach((el) => el.classList.toggle("is-selected", el === row));
  renderTimelineInspector(selectedTimelineDate);
});

$("#event-setup-button").addEventListener("click", async () => {
  const box = $("#event-setup");
  const btn = $("#event-setup-button");
  if (!box.hidden) {
    box.hidden = true;
    btn.setAttribute("aria-expanded", "false");
    return;
  }
  const response = await fetch("/api/event-setup", { credentials: "same-origin" });
  box.hidden = false;
  btn.setAttribute("aria-expanded", "true");
  if (!response.ok) {
    box.innerHTML = '<p class="empty">获取失败，请先登录。</p>';
    return;
  }
  const setup = await response.json();
  const sampleBody = JSON.stringify({ sleep: "2026-12-01T23:30:00-08:00|2026-12-02T07:10:00-08:00|Core" });
  const rows = [
    ["Health 睡眠数据同步接口（POST）", setup.shortcutEndpoint],
    ["Authorization 请求头", setup.authorization],
    ["JSON 请求体示例（sleep = 换行合并文本）", sampleBody],
    ["事件推送接口（可选 POST，如 bedtime_start / wake_up）", setup.endpoint],
  ];
  box.innerHTML = rows
    .map(
      ([label, value], idx) => `
      <div class="setup-row">
        <div class="setup-row-head">
          <span>${escapeHtml(label)}</span>
          <button type="button" class="copy-btn" data-copy-idx="${idx}">复制</button>
        </div>
        <pre class="setup-code" id="setup-val-${idx}">${escapeHtml(value)}</pre>
      </div>`,
    )
    .join("");

  box.querySelectorAll("[data-copy-idx]").forEach((copyBtn) => {
    copyBtn.addEventListener("click", async () => {
      const target = $(`#setup-val-${copyBtn.dataset.copyIdx}`);
      if (!target) return;
      try {
        await navigator.clipboard.writeText(target.textContent);
        copyBtn.textContent = "已复制";
        setTimeout(() => {
          copyBtn.textContent = "复制";
        }, 1600);
      } catch {
        copyBtn.textContent = "请手动复制";
      }
    });
  });
});

function showError(error) {
  $("#loading").hidden = false;
  $("#loading-text").textContent = `加载失败：${error.message}`;
}

initAmbientStars();
initParallax();
bindTooltipDelegation();
loadDashboard().catch(showError);
setInterval(updateLiveClock, 15000);
setInterval(() => {
  if (dashboard) loadDashboard().catch(() => {});
}, 5 * 60 * 1000);
