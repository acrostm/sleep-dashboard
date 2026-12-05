import { initBedroomDiorama } from "./spatial.js";

const visitorTimeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
let dashboard = null;
let selectedRange = 30;
let selectedAnalysis = "daily";
let selectedAiTab = 0;
let selectedTimelineDate = null;
let scrubWindowHours = 12;
let currentView = location.hash === "#details" ? "details" : "status";
let timelineDayMap = new Map();

const $ = (selector) => document.querySelector(selector);
const bedroom = initBedroomDiorama($("#bedroom-canvas"));

const STAGE_META = {
  awake: { label: "清醒", color: "var(--stage-awake)", lane: 0 },
  rem: { label: "REM", color: "var(--stage-rem)", lane: 1 },
  core: { label: "核心", color: "var(--stage-core)", lane: 2 },
  unspecified: { label: "睡眠", color: "var(--stage-unspec)", lane: 2 },
  deep: { label: "深睡", color: "var(--stage-deep)", lane: 3 },
};

const EVENT_LABELS = {
  bedtime_start: "就寝开始",
  winding_down: "睡前放松",
  sleep_focus_on: "睡眠专注开启",
  sleep_focus_off: "睡眠专注关闭",
  wake_up: "起床唤醒",
  charging_on: "连接充电",
  charging_off: "断开充电",
};

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function clamp(min, max, val) {
  return Math.max(min, Math.min(max, val));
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
  const guess = Date.UTC(
    parts.year,
    parts.month - 1,
    parts.day,
    parts.hour || 0,
    parts.minute || 0,
    parts.second || 0,
  );
  let utc = guess - timeZoneOffsetMs(new Date(guess), timeZone);
  utc = guess - timeZoneOffsetMs(new Date(utc), timeZone);
  return new Date(utc);
}

function localMidnightUtc(key, timeZone = visitorTimeZone) {
  const [year, month, day] = key.split("-").map(Number);
  return zonedTimeToUtc({ year, month, day, hour: 0, minute: 0, second: 0 }, timeZone);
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

function formatDurationHM(seconds) {
  if (!Number.isFinite(seconds) || seconds <= 0) return "--";
  const totalMin = Math.round(seconds / 60);
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  if (h === 0) return `${m}m`;
  if (m === 0) return `${h}h`;
  return `${h}h ${m}m`;
}

function formatDurationChinese(minutes) {
  if (!Number.isFinite(minutes) || minutes < 0) return "--";
  const rounded = Math.round(minutes);
  const h = Math.floor(rounded / 60);
  const m = rounded % 60;
  if (h === 0) return `${m} 分钟`;
  if (m === 0) return `${h} 小时`;
  return `${h} 小时 ${m} 分钟`;
}

function clock(minutes) {
  if (!Number.isFinite(minutes)) return "--:--";
  const normalized = ((Math.round(minutes) % 1440) + 1440) % 1440;
  return `${String(Math.floor(normalized / 60)).padStart(2, "0")}:${String(normalized % 60).padStart(2, "0")}`;
}

function circularMean(values) {
  const clean = values.filter(Number.isFinite);
  if (!clean.length) return null;
  let x = 0;
  let y = 0;
  for (const value of clean) {
    const angle = ((value % 1440) / 1440) * Math.PI * 2;
    x += Math.cos(angle);
    y += Math.sin(angle);
  }
  let angle = Math.atan2(y / clean.length, x / clean.length);
  if (angle < 0) angle += Math.PI * 2;
  return (angle / (Math.PI * 2)) * 1440;
}

function circularDiffMinutes(a, b) {
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 0;
  let diff = (((a - b) % 1440) + 1440) % 1440;
  if (diff > 720) diff -= 1440;
  return diff;
}

function circularStd(values) {
  const clean = values.filter(Number.isFinite);
  const mean = circularMean(clean);
  if (mean === null || clean.length < 2) return null;
  const variance =
    clean.reduce((sum, value) => {
      const diff = Math.abs(circularDiffMinutes(value, mean));
      return sum + diff * diff;
    }, 0) / clean.length;
  return Math.sqrt(variance);
}

function weekdayIndex(key) {
  // Returns 0=Mon .. 6=Sun
  const [y, m, d] = key.split("-").map(Number);
  const jsDay = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return (jsDay + 6) % 7;
}

function weekdayLabel(key) {
  const [year, month, day] = key.split("-").map(Number);
  return new Intl.DateTimeFormat("zh-CN", { weekday: "short", timeZone: "UTC" }).format(
    new Date(Date.UTC(year, month - 1, day)),
  );
}

/* ==========================================================================
   核心睡眠算法引擎：分组、Sleep Score、中点、社交时差、五维指标
   ========================================================================== */
function groupSleepDays(sessions) {
  const groups = new Map();
  for (const session of sessions) {
    const key = sleepDateKey(new Date(session.startUtc * 1000));
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(session);
  }
  return [...groups.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, daySessions]) => {
      const sorted = [...daySessions].sort((a, b) => a.startUtc - b.startUtc);
      const main = [...sorted].sort((a, b) => b.asleepSec - a.asleepSec)[0];
      const asleepSec = sorted.reduce((sum, s) => sum + (s.asleepSec || 0), 0);
      const inBedSec = sorted.reduce((sum, s) => sum + (s.inBedSec || s.endUtc - s.startUtc || 0), 0);
      const deepSec = sorted.reduce((sum, s) => sum + (s.deepSec || 0), 0);
      const remSec = sorted.reduce((sum, s) => sum + (s.remSec || 0), 0);
      const coreSec = sorted.reduce((sum, s) => sum + (s.coreSec || 0), 0);
      const awakeSec = sorted.reduce((sum, s) => sum + (s.awakeSec || 0), 0);
      const unspecifiedSec = sorted.reduce((sum, s) => sum + (s.unspecifiedSec || 0), 0);
      const awakenings = sorted.reduce((sum, s) => sum + (s.awakenings || 0), 0);

      const effValues = sorted.map((s) => s.efficiency).filter(Number.isFinite);
      const efficiency = effValues.length
        ? effValues.reduce((a, b) => a + b, 0) / effValues.length
        : inBedSec > 0
          ? Math.min(100, (asleepSec / inBedSec) * 100)
          : null;

      const qualValues = sorted.map((s) => s.qualityScore).filter(Number.isFinite);
      const nativeQuality = qualValues.length
        ? qualValues.reduce((a, b) => a + b, 0) / qualValues.length
        : null;

      const onsetMin = main ? minutesOfDay(new Date(main.startUtc * 1000)) : null;
      const wakeMin = main ? minutesOfDay(new Date(main.endUtc * 1000)) : null;
      const midUtcSec = main ? (main.startUtc + main.endUtc) / 2 : null;
      const midpointMin = midUtcSec ? minutesOfDay(new Date(midUtcSec * 1000)) : null;

      return {
        date,
        sessions: sorted,
        main,
        asleepSec,
        inBedSec,
        deepSec,
        remSec,
        coreSec,
        awakeSec,
        unspecifiedSec,
        awakenings,
        efficiency,
        nativeQuality,
        onsetMin,
        wakeMin,
        midpointMin,
      };
    });
}

function parseTargetBedtimeMinutes() {
  const [h, m] = String(dashboard?.settings?.targetBedtime || "00:00").split(":").map(Number);
  return ((h || 0) * 60 + (m || 0)) % 1440;
}

function computeDaySleepScore(day, { targetMinutes = 480, refOnsetMin = 0 } = {}) {
  if (!day || day.asleepSec <= 0) return null;
  const asleepMin = day.asleepSec / 60;

  // 1. 时长充足度 (0-100, 权重 40%)
  const ratio = asleepMin / Math.max(240, targetMinutes);
  const durationPct =
    ratio <= 1.08 ? clamp(0, 100, ratio * 100) : clamp(75, 100, 100 - (ratio - 1.08) * 45);

  // 2. 深睡+REM恢复占比 (0-100, 权重 25%，基准理想值 ~42%)
  const stagedTotal = day.deepSec + day.remSec + day.coreSec;
  let restorativePct = 78;
  if (stagedTotal > 600) {
    const share = (day.deepSec + day.remSec) / stagedTotal;
    restorativePct = clamp(25, 100, (share / 0.42) * 92);
  }

  // 3. 连续性与效率 (0-100, 权重 20%)
  const eff = Number.isFinite(day.efficiency) ? day.efficiency : 88;
  const wakePenalty = Math.min(18, (day.awakenings || 0) * 2.5 + (day.awakeSec / 60) * 0.22);
  const continuityPct = clamp(20, 100, eff - wakePenalty * 0.45);

  // 4. 节律吻合度 (0-100, 权重 15%)
  const onsetDiff = Math.abs(circularDiffMinutes(day.onsetMin ?? refOnsetMin, refOnsetMin));
  const regularityPct = clamp(15, 100, 100 - Math.max(0, onsetDiff - 15) * 0.42);

  let composite =
    durationPct * 0.4 + restorativePct * 0.25 + continuityPct * 0.2 + regularityPct * 0.15;
  if (Number.isFinite(day.nativeQuality)) {
    composite = composite * 0.55 + day.nativeQuality * 0.45;
  }
  const total = Math.round(clamp(1, 100, composite));
  const grade = total >= 88 ? "极佳" : total >= 78 ? "良好" : total >= 65 ? "尚可" : "待恢复";

  return {
    total,
    grade,
    durationPct: Math.round(durationPct),
    restorativePct: Math.round(restorativePct),
    continuityPct: Math.round(continuityPct),
    regularityPct: Math.round(regularityPct),
  };
}

function analyzeRange(rangeDays) {
  const allDays = groupSleepDays(dashboard.sessions).filter((d) => d.asleepSec > 0);
  const end = latestCompleteSleepDate();
  const start = addDays(end, -rangeDays + 1);
  const prevEnd = addDays(start, -1);
  const prevStart = addDays(prevEnd, -rangeDays + 1);

  const targetMinutes = dashboard.settings?.targetSleepMinutes || 480;
  const habitualOnset =
    circularMean(allDays.slice(-30).map((d) => d.onsetMin)) ?? parseTargetBedtimeMinutes();

  const enrich = (list) =>
    list.map((d) => ({
      ...d,
      score: computeDaySleepScore(d, { targetMinutes, refOnsetMin: habitualOnset }),
    }));

  const currentDays = enrich(allDays.filter((d) => d.date >= start && d.date <= end));
  const prevDays = enrich(allDays.filter((d) => d.date >= prevStart && d.date <= prevEnd));

  return {
    start,
    end,
    targetMinutes,
    habitualOnset,
    allDays: enrich(allDays),
    days: currentDays,
    prevDays,
    summary: summarizeEnrichedDays(currentDays, rangeDays, targetMinutes),
    prevSummary: summarizeEnrichedDays(prevDays, rangeDays, targetMinutes),
    baseline90: summarizeEnrichedDays(enrich(allDays), 90, targetMinutes),
  };
}

function summarizeEnrichedDays(days, requestedDays, targetMinutes) {
  if (!days.length) {
    return {
      requestedDays,
      count: 0,
      avgScore: null,
      maxScore: null,
      avgAsleepHours: null,
      avgInBedHours: null,
      minHours: null,
      maxHours: null,
      avgEfficiency: null,
      avgQuality: null,
      avgWasoMin: null,
      avgAwakenings: null,
      avgSessions: null,
      onsetMean: null,
      wakeMean: null,
      midpointMean: null,
      onsetStd: null,
      regularityIndex: null,
      debtHours: 0,
      socialJetlagMin: null,
      deepShare: 0,
      remShare: 0,
      coreShare: 0,
      restorativeShare: 0,
      radar: [50, 50, 50, 50, 50],
    };
  }

  const count = days.length;
  const totalAsleep = days.reduce((s, d) => s + d.asleepSec, 0);
  const totalInBed = days.reduce((s, d) => s + d.inBedSec, 0);
  const hoursList = days.map((d) => d.asleepSec / 3600);
  const scores = days.map((d) => d.score?.total).filter(Number.isFinite);
  const effs = days.map((d) => d.efficiency).filter(Number.isFinite);
  const quals = days.map((d) => d.nativeQuality).filter(Number.isFinite);

  const deepSum = days.reduce((s, d) => s + d.deepSec, 0);
  const remSum = days.reduce((s, d) => s + d.remSec, 0);
  const coreSum = days.reduce((s, d) => s + d.coreSec, 0);
  const stageTotal = deepSum + remSum + coreSum;

  const deepShare = stageTotal ? deepSum / stageTotal : 0;
  const remShare = stageTotal ? remSum / stageTotal : 0;
  const coreShare = stageTotal ? coreSum / stageTotal : 0;
  const restorativeShare = deepShare + remShare;

  const onsetMean = circularMean(days.map((d) => d.onsetMin));
  const wakeMean = circularMean(days.map((d) => d.wakeMin));
  const midpointMean = circularMean(days.map((d) => d.midpointMin));
  const onsetStd = circularStd(days.map((d) => d.onsetMin));
  const regularityIndex =
    onsetStd === null ? 80 : Math.round(clamp(15, 100, 100 - Math.max(0, onsetStd - 12) * 0.72));

  const debtHours = days.reduce(
    (s, d) => s + Math.max(0, targetMinutes - d.asleepSec / 60) / 60,
    0,
  );

  // Social Jetlag: Weekend sleep nights (Fri=4, Sat=5) vs Weekday nights (Sun=6, Mon..Thu=0..3)
  const weekendMids = days
    .filter((d) => {
      const w = weekdayIndex(d.date);
      return w === 4 || w === 5;
    })
    .map((d) => d.midpointMin);
  const weekdayMids = days
    .filter((d) => {
      const w = weekdayIndex(d.date);
      return w !== 4 && w !== 5;
    })
    .map((d) => d.midpointMin);
  const socialJetlagMin =
    weekendMids.length && weekdayMids.length
      ? Math.round(Math.abs(circularDiffMinutes(circularMean(weekendMids), circularMean(weekdayMids))))
      : null;

  const avgAsleepHours = totalAsleep / 3600 / count;
  const avgEfficiency = effs.length ? effs.reduce((a, b) => a + b, 0) / effs.length : 88;

  // 5-axis normalized scores [Duration, Deep, REM, Continuity, Regularity]
  const radar = [
    Math.round(clamp(20, 100, (avgAsleepHours / (targetMinutes / 60)) * 95)),
    Math.round(stageTotal ? clamp(25, 100, (deepShare / 0.2) * 88) : 72),
    Math.round(stageTotal ? clamp(25, 100, (remShare / 0.22) * 88) : 74),
    Math.round(clamp(25, 100, avgEfficiency)),
    regularityIndex,
  ];

  return {
    requestedDays,
    count,
    avgScore: scores.length ? Math.round(scores.reduce((a, b) => a + b, 0) / scores.length) : null,
    maxScore: scores.length ? Math.max(...scores) : null,
    avgAsleepHours,
    avgInBedHours: totalInBed / 3600 / count,
    minHours: Math.min(...hoursList),
    maxHours: Math.max(...hoursList),
    avgEfficiency: effs.length ? effs.reduce((a, b) => a + b, 0) / effs.length : null,
    avgQuality: quals.length ? quals.reduce((a, b) => a + b, 0) / quals.length : null,
    avgWasoMin: days.reduce((s, d) => s + d.awakeSec / 60, 0) / count,
    avgAwakenings: days.reduce((s, d) => s + d.awakenings, 0) / count,
    avgSessions: days.reduce((s, d) => s + d.sessions.length, 0) / count,
    onsetMean,
    wakeMean,
    midpointMean,
    onsetStd,
    regularityIndex,
    debtHours,
    socialJetlagMin,
    deepShare,
    remShare,
    coreShare,
    restorativeShare,
    radar,
  };
}

/* ==========================================================================
   SVG 几何辅助函数
   ========================================================================== */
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

function setRingProgress(circleEl, radius, ratio) {
  if (!circleEl) return;
  const circumference = 2 * Math.PI * radius;
  circleEl.style.strokeDasharray = `${circumference.toFixed(2)}`;
  const clamped = clamp(0.02, 1, Number(ratio) || 0);
  requestAnimationFrame(() => {
    circleEl.style.strokeDashoffset = `${(circumference * (1 - clamped)).toFixed(2)}`;
  });
}

function syncSummaryText(sync) {
  if (!sync) return "尚无同步记录";
  const cov =
    sync.coverageComplete === true
      ? "覆盖完整"
      : sync.coverageComplete === false
        ? "覆盖不完整"
        : "快捷指令同步";
  return `最近同步 ${formatDateTime(sync.finishedAt)} · ${cov}`;
}

/* ==========================================================================
   第一层渲染：空间状态主页 + Apple 三联卡 + 可拖动近几小时时间轴
   ========================================================================== */
function updateLiveClock() {
  const now = new Date();
  const ownerZone = dashboard?.settings?.ownerTimeZone || visitorTimeZone;
  const clockEl = $("#stage-clock");
  if (clockEl) {
    clockEl.textContent = new Intl.DateTimeFormat("zh-CN", {
      timeZone: ownerZone,
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).format(now);
  }

  // Sync 3D bedroom window exterior sky (day/sunset/night) to owner's real local timezone!
  const ownerHourFloat = minutesOfDay(now, ownerZone) / 60;
  bedroom.setLocalHour(ownerHourFloat);

  if (!dashboard) return;

  // Update Sleep Circle perimeter now-dot in visitor timezone
  const nowMin = minutesOfDay(now, visitorTimeZone);
  const pt = polarPoint(80, 80, 64, nowMin);
  const markerDot = $("#dial-now-marker circle");
  if (markerDot) {
    markerDot.setAttribute("cx", pt.x.toFixed(2));
    markerDot.setAttribute("cy", pt.y.toFixed(2));
  }

  updateStatusSubline(now);
}

function updateStatusSubline(now = new Date()) {
  const subline = $("#status-subline");
  if (!subline || !dashboard?.status) return;
  const status = dashboard.status;

  if (status.state === "asleep" && status.latestSession) {
    const mins = Math.max(1, (now.getTime() - Date.parse(status.latestSession.startUtc)) / 60000);
    subline.textContent = `当前片段已持续 ${formatDurationChinese(mins)}`;
    return;
  }
  if (status.state === "likely_asleep") {
    if (
      status.latestEvent &&
      ["bedtime_start", "sleep_focus_on", "winding_down"].includes(status.latestEvent.eventType)
    ) {
      const mins = Math.max(1, (now.getTime() / 1000 - status.latestEvent.occurredAt) / 60);
      subline.textContent = `约 ${formatDurationChinese(mins)}前收到入睡信号`;
      return;
    }
    if (status.latestSession) {
      const mins = Math.max(1, (now.getTime() - Date.parse(status.latestSession.endUtc)) / 60000);
      subline.textContent = `距上次醒来 ${formatDurationChinese(mins)}`;
      return;
    }
  }
  if ((status.state === "awake" || status.state === "just_woke") && status.latestSession) {
    const mins = Math.max(1, (now.getTime() - Date.parse(status.latestSession.endUtc)) / 60000);
    subline.textContent =
      status.state === "just_woke"
        ? `唤醒后约 ${formatDurationChinese(mins)}`
        : `已清醒约 ${formatDurationChinese(mins)}`;
    return;
  }
  subline.textContent = "等待睡眠数据同步";
}

function initDialTicks() {
  const g = $("#dial-hour-ticks");
  if (!g || g.childElementCount > 0) return;
  const lines = [];
  for (let h = 0; h < 24; h += 1) {
    const min = h * 60;
    const inner = h % 6 === 0 ? 53 : 56;
    const p1 = polarPoint(80, 80, inner, min);
    const p2 = polarPoint(80, 80, 58, min);
    lines.push(
      `<line x1="${p1.x.toFixed(1)}" y1="${p1.y.toFixed(1)}" x2="${p2.x.toFixed(1)}" y2="${p2.y.toFixed(1)}"></line>`,
    );
  }
  g.innerHTML = lines.join("");
}

function renderHomeStage(rangeData) {
  const status = dashboard.status;
  const stateKey = status.state || "unknown";
  document.body.dataset.state = stateKey;

  const ownerZone = dashboard.settings?.ownerTimeZone || visitorTimeZone;
  bedroom.setLocalHour(minutesOfDay(new Date(), ownerZone) / 60);
  bedroom.setState(stateKey);

  const confPct = Math.round((status.confidence || 0) * 100);
  $("#owner-tz-badge").textContent = ownerZone;
  $("#status-label").textContent = status.label;
  $("#mini-status-text").textContent = `${status.label} · ${confPct}%`;
  if (status.aiSource && Number.isFinite(status.sleepProbability)) {
    $("#status-confidence").textContent = `Muse AI · 睡眠概率 ${Math.round(status.sleepProbability)}%`;
  } else {
    $("#status-confidence").textContent = `置信度 ${confPct}%`;
  }
  $("#sync-freshness").textContent = status.freshness;
  if ($("#sync-freshness-pop")) $("#sync-freshness-pop").textContent = status.freshness;
  $("#sync-detail-mini").textContent = syncSummaryText(dashboard.sync);

  const reasons = status.reasons || [];
  if ($("#status-reason-short")) {
    $("#status-reason-short").textContent = reasons[0] ? `依据：${reasons[0]}` : "查看推断依据";
  }
  $("#status-reasons").innerHTML = reasons.map((r) => `<li>${escapeHtml(r)}</li>`).join("");

  // Floating Apple Sleep Score Circle on Homepage
  const latestDay = rangeData.allDays.at(-1) || null;
  if (latestDay && latestDay.score) {
    $("#home-score-val").textContent = `${latestDay.score.total}`;
    $("#home-score-duration").textContent = formatDurationHM(latestDay.asleepSec);
    setRingProgress($("#home-score-arc"), 51, latestDay.score.total / 100);
    setRingProgress($("#home-efficiency-arc"), 42, (latestDay.efficiency || 88) / 100);
  } else {
    $("#home-score-val").textContent = "--";
    $("#home-score-duration").textContent = "待同步";
    setRingProgress($("#home-score-arc"), 51, 0.05);
    setRingProgress($("#home-efficiency-arc"), 42, 0.05);
  }

  renderRecentScrubber(rangeData);
  updateLiveClock();
}

function renderDetailSummaryCards(rangeData) {
  const latestDay = rangeData.allDays.at(-1) || null;
  const currentSleepKey = sleepDateKey(new Date());
  const s30 = rangeData.summary;
  const habStart = Number.isFinite(s30.onsetMean) ? s30.onsetMean : 0;
  const habEnd = Number.isFinite(s30.wakeMean) ? s30.wakeMean : 480;

  // 1. Sleep Score Breakdown Card in Details View
  if (latestDay && latestDay.score) {
    const isToday = latestDay.date === currentSleepKey || latestDay.date === addDays(currentSleepKey, -1);
    $("#detail-score-date").textContent = `${isToday ? "最新" : ""} ${latestDay.date.slice(5)}`;
    $("#detail-score-val").textContent = `${latestDay.score.total}`;
    $("#detail-score-grade").textContent = latestDay.score.grade;
    setRingProgress($("#detail-score-arc"), 54, latestDay.score.total / 100);
    setRingProgress($("#detail-efficiency-arc"), 42, (latestDay.efficiency || 88) / 100);

    const factors = [
      ["时长充足", latestDay.score.durationPct],
      ["深睡+REM", latestDay.score.restorativePct],
      ["连续效率", latestDay.score.continuityPct],
      ["节律规律", latestDay.score.regularityPct],
    ];
    $("#detail-score-factors").innerHTML = factors
      .map(
        ([lbl, pct]) => `
        <div class="factor-row">
          <div class="factor-head"><span>${lbl}</span><span class="tabular">${pct}</span></div>
          <div class="factor-track"><div class="factor-fill" style="width:${pct}%"></div></div>
        </div>`,
      )
      .join("");
  } else {
    $("#detail-score-date").textContent = "暂无记录";
    $("#detail-score-val").textContent = "--";
    $("#detail-score-grade").textContent = "待同步";
    $("#detail-score-factors").innerHTML = '<p class="widget-subnote">同步睡眠记录后自动计算多维评分</p>';
  }

  // 2. Today's Sleep & Stage Architecture Card in Details View
  if (latestDay) {
    $("#detail-sleep-window").textContent = `${clock(latestDay.onsetMin)} → ${clock(latestDay.wakeMin)}`;
    $("#detail-today-duration").textContent = formatDurationHM(latestDay.asleepSec);
    const diffMin = Math.round(latestDay.asleepSec / 60 - rangeData.targetMinutes);
    const badge = $("#detail-goal-badge");
    badge.textContent = diffMin >= 0 ? `达标 +${diffMin}m` : `距目标 ${diffMin}m`;
    badge.className = `delta-pill tabular${diffMin < -30 ? " warn" : ""}`;

    const effText = Number.isFinite(latestDay.efficiency) ? `效率 ${latestDay.efficiency.toFixed(1)}%` : "效率 --";
    $("#detail-today-sub").textContent = `${latestDay.date} · ${effText} · 醒来 ${latestDay.awakenings || 0} 次`;

    const totalStage =
      latestDay.deepSec +
      latestDay.remSec +
      latestDay.coreSec +
      latestDay.awakeSec +
      latestDay.unspecifiedSec;
    const parts = [
      ["deep", "深睡", latestDay.deepSec, "var(--stage-deep)"],
      ["rem", "REM", latestDay.remSec, "var(--stage-rem)"],
      ["core", "核心", latestDay.coreSec + latestDay.unspecifiedSec, "var(--stage-core)"],
      ["awake", "清醒", latestDay.awakeSec, "var(--stage-awake)"],
    ];
    $("#detail-stage-bar").innerHTML = parts
      .filter(([, , sec]) => sec > 0)
      .map(
        ([cls, , sec]) =>
          `<span class="stage-seg-${cls}" style="width:${Math.max(4, (sec / Math.max(1, totalStage)) * 100).toFixed(1)}%"></span>`,
      )
      .join("");
    $("#detail-stage-legend").innerHTML = parts
      .map(
        ([, lbl, sec, col]) =>
          `<span><i class="legend-dot" style="background:${col}"></i>${lbl} ${formatDurationHM(sec)}</span>`,
      )
      .join("");
  } else {
    $("#detail-today-duration").textContent = "--";
    $("#detail-goal-badge").textContent = "--";
    $("#detail-today-sub").textContent = "尚无睡眠片段";
    $("#detail-stage-bar").innerHTML = "";
    $("#detail-stage-legend").innerHTML = "";
  }

  // 3. Sleep Circle 24h Dial in Details View
  initDialTicks();
  $("#dial-habitual-arc").setAttribute("d", describeArc(80, 80, 64, habStart, habEnd));

  const nowSec = Math.floor(Date.now() / 1000);
  let dialSessions = dashboard.sessions.filter((s) => s.endUtc >= nowSec - 86400);
  if (!dialSessions.length && latestDay) dialSessions = latestDay.sessions;

  $("#dial-session-arcs").innerHTML = dialSessions
    .map((s) => {
      const m1 = minutesOfDay(new Date(s.startUtc * 1000));
      const m2 = minutesOfDay(new Date(s.endUtc * 1000));
      const d = describeArc(80, 80, 64, m1, m2);
      return d ? `<path d="${d}" class="dial-sleep-arc"></path>` : "";
    })
    .join("");

  const midVal = latestDay?.midpointMin ?? s30.midpointMean;
  $("#detail-midpoint-val").textContent = clock(midVal);
  const alignScore = latestDay?.score?.regularityPct ?? s30.regularityIndex;
  $("#detail-alignment-meta").textContent = Number.isFinite(alignScore) ? `吻合度 ${alignScore}%` : "节律 --";

  $("#detail-circle-stats").innerHTML = `
    <div class="circle-stat-item">
      <span>习惯窗口</span>
      <strong>${clock(habStart)}–${clock(habEnd)}</strong>
    </div>
    <div class="circle-stat-item">
      <span>入睡波动</span>
      <strong>±${s30.onsetStd !== null ? Math.round(s30.onsetStd) : "--"}m</strong>
    </div>
    <div class="circle-stat-item">
      <span>区间均睡</span>
      <strong>${Number.isFinite(s30.avgAsleepHours) ? `${s30.avgAsleepHours.toFixed(1)}h` : "--"}</strong>
    </div>`;
}

/* ==========================================================================
   可拖动近 48 小时真实睡眠阶段与事件时间轴
   ========================================================================== */
function renderRecentScrubber(rangeData, { preserveScroll = false } = {}) {
  const viewport = $("#recent-strip-viewport");
  const canvas = $("#recent-strip-canvas");
  if (!viewport || !canvas) return;

  const prevRightOffset = viewport.scrollWidth - viewport.scrollLeft;

  const nowSec = Math.floor(Date.now() / 1000);
  const totalSpanHours = 48;
  const startSec = nowSec - (totalSpanHours - 0.8) * 3600;
  const endSec = nowSec + 0.8 * 3600;
  const spanSec = endSec - startSec;

  const vw = Math.max(320, viewport.clientWidth || 960);
  const totalWidth = Math.round(vw * (totalSpanHours / scrubWindowHours));
  const height = 102;
  const laneY = [14, 34, 54, 74]; // Awake, REM, Core, Deep
  const axisY = 92;

  const xOf = (sec) => ((sec - startSec) / spanSec) * totalWidth;

  // Habitual window background bands across the 48h window
  const habStart = rangeData.summary.onsetMean ?? 0;
  const habEnd = rangeData.summary.wakeMean ?? 480;
  const bandRects = [];
  const baseDayKey = addDays(dateKey(partsInTimeZone(new Date(startSec * 1000))), -1);
  for (let d = 0; d < 4; d += 1) {
    const dKey = addDays(baseDayKey, d);
    const midnightSec = Math.floor(localMidnightUtc(dKey).getTime() / 1000);
    let wStartSec = midnightSec + habStart * 60;
    let wEndSec = midnightSec + habEnd * 60;
    if (wEndSec <= wStartSec) wEndSec += 86400;
    const cs = Math.max(startSec, wStartSec);
    const ce = Math.min(endSec, wEndSec);
    if (ce > cs) {
      bandRects.push(
        `<rect x="${xOf(cs).toFixed(1)}" y="6" width="${(xOf(ce) - xOf(cs)).toFixed(1)}" height="${axisY - 12}" rx="8" fill="rgba(84,199,252,0.055)" />`,
      );
    }
  }

  // Horizontal swimlane guide lines
  const laneLines = laneY
    .map(
      (y) =>
        `<line x1="0" y1="${y}" x2="${totalWidth}" y2="${y}" stroke="rgba(255,255,255,0.055)" stroke-width="1" />`,
    )
    .join("");

  // Time ticks along bottom axis
  const stepHours = scrubWindowHours <= 6 ? 1 : scrubWindowHours <= 12 ? 2 : 3;
  const firstHourSec = Math.ceil(startSec / 3600) * 3600;
  const tickEls = [];
  for (let t = firstHourSec; t <= endSec; t += 3600) {
    const parts = partsInTimeZone(new Date(t * 1000));
    if (parts.hour % stepHours !== 0) continue;
    const x = xOf(t);
    const isMidnight = parts.hour === 0;
    const label = isMidnight
      ? `${String(parts.month).padStart(2, "0")}/${String(parts.day).padStart(2, "0")} 00:00`
      : `${String(parts.hour).padStart(2, "0")}:00`;
    tickEls.push(`
      <line x1="${x.toFixed(1)}" y1="8" x2="${x.toFixed(1)}" y2="${axisY - 10}" stroke="${isMidnight ? "rgba(255,255,255,0.14)" : "rgba(255,255,255,0.045)"}" stroke-dasharray="${isMidnight ? "none" : "2 4"}" />
      <text x="${x.toFixed(1)}" y="${axisY + 4}" text-anchor="middle" class="chart-axis-text">${label}</text>
    `);
  }

  // Real sleep sessions & stage hypnogram segments
  const recentSessions = dashboard.sessions.filter((s) => s.endUtc > startSec && s.startUtc < endSec);
  const sessionShapes = [];

  for (const s of recentSessions) {
    const sx1 = xOf(Math.max(startSec, s.startUtc));
    const sx2 = xOf(Math.min(endSec, s.endUtc));
    const sw = Math.max(4, sx2 - sx1);
    const tipSummary = `${formatDateTime(s.startUtc)} → ${formatTimeOnly(s.endUtc)} · 实睡 ${formatDurationHM(s.asleepSec)}`;

    if (Array.isArray(s.stages) && s.stages.length > 0) {
      // Soft session backdrop
      sessionShapes.push(
        `<rect x="${sx1.toFixed(1)}" y="8" width="${sw.toFixed(1)}" height="${axisY - 16}" rx="10" fill="rgba(44,140,244,0.08)" class="scrubber-hit-session" data-tip="${escapeHtml(tipSummary)}" />`,
      );
      let prevEndX = null;
      let prevY = null;
      for (const seg of s.stages) {
        if (seg.endUtc <= startSec || seg.startUtc >= endSec) continue;
        const meta = STAGE_META[seg.stage] || STAGE_META.core;
        const x1 = xOf(Math.max(startSec, seg.startUtc));
        const x2 = xOf(Math.min(endSec, seg.endUtc));
        const y = laneY[meta.lane];
        if (prevEndX !== null && Math.abs(x1 - prevEndX) < 4) {
          sessionShapes.push(
            `<line x1="${x1.toFixed(1)}" y1="${prevY}" x2="${x1.toFixed(1)}" y2="${y}" stroke="rgba(255,255,255,0.28)" stroke-width="1.4" />`,
          );
        }
        const segTip = `${formatTimeOnly(seg.startUtc)}–${formatTimeOnly(seg.endUtc)} · ${meta.label} (${formatDurationHM(seg.endUtc - seg.startUtc)})`;
        sessionShapes.push(
          `<rect x="${x1.toFixed(1)}" y="${y - 6}" width="${Math.max(2.5, x2 - x1).toFixed(1)}" height="12" rx="5" fill="${meta.color}" class="scrubber-hit-session" data-tip="${escapeHtml(segTip)}" />`,
        );
        prevEndX = x2;
        prevY = y;
      }
    } else {
      // Historical session with exact session-level stage totals (no synthetic fake timestamps; proportional vertical lanes)
      const total = Math.max(
        1,
        (s.awakeSec || 0) + (s.remSec || 0) + (s.coreSec || 0) + (s.unspecifiedSec || 0) + (s.deepSec || 0),
      );
      const bands = [
        [s.awakeSec || 0, "var(--stage-awake)", laneY[0]],
        [s.remSec || 0, "var(--stage-rem)", laneY[1]],
        [(s.coreSec || 0) + (s.unspecifiedSec || 0), "var(--stage-core)", laneY[2]],
        [s.deepSec || 0, "var(--stage-deep)", laneY[3]],
      ];
      sessionShapes.push(
        `<g class="scrubber-hit-session" data-tip="${escapeHtml(`${tipSummary} · 深睡 ${formatDurationHM(s.deepSec)} / REM ${formatDurationHM(s.remSec)} / 核心 ${formatDurationHM(s.coreSec)}`)}">
          <rect x="${sx1.toFixed(1)}" y="10" width="${sw.toFixed(1)}" height="${axisY - 20}" rx="10" fill="rgba(44,140,244,0.14)" stroke="rgba(84,199,252,0.32)" stroke-width="1" />
          ${bands
            .filter(([sec]) => sec > 0)
            .map(
              ([sec, col, y]) =>
                `<rect x="${(sx1 + 2).toFixed(1)}" y="${y - 5}" width="${Math.max(2, (sw - 4) * (sec / total)).toFixed(1)}" height="10" rx="4" fill="${col}" opacity="0.92" />`,
            )
            .join("")}
        </g>`,
      );
    }
  }

  // Shortcut Events Pins
  const recentEvents = (dashboard.events || []).filter(
    (ev) => ev.occurredAt >= startSec && ev.occurredAt <= endSec,
  );
  const eventPins = recentEvents
    .map((ev) => {
      const x = xOf(ev.occurredAt);
      const label = EVENT_LABELS[ev.eventType] || ev.eventType;
      return `
        <g data-tip="${escapeHtml(`${formatDateTime(ev.occurredAt)} · 快捷指令：${label}`)}">
          <line x1="${x.toFixed(1)}" y1="8" x2="${x.toFixed(1)}" y2="${axisY - 12}" stroke="var(--accent-amber)" stroke-opacity="0.45" stroke-dasharray="2 3" />
          <circle cx="${x.toFixed(1)}" cy="12" r="4" fill="var(--accent-amber)" />
        </g>`;
    })
    .join("");

  // Live "Now" marker
  const nowX = xOf(nowSec);
  const nowMarker = `
    <g>
      <line x1="${nowX.toFixed(1)}" y1="4" x2="${nowX.toFixed(1)}" y2="${axisY - 10}" stroke="var(--accent-mint)" stroke-width="1.6" />
      <circle cx="${nowX.toFixed(1)}" cy="8" r="3.5" fill="var(--accent-mint)" />
      <text x="${(nowX - 6).toFixed(1)}" y="16" text-anchor="end" fill="var(--accent-mint)" font-size="10" font-weight="600">现在</text>
    </g>
    <line id="scrubber-cursor-line" x1="0" y1="6" x2="0" y2="${axisY - 10}" stroke="rgba(255,255,255,0.45)" stroke-width="1" visibility="hidden" />
  `;

  canvas.style.width = `${totalWidth}px`;
  canvas.dataset.startSec = String(startSec);
  canvas.dataset.spanSec = String(spanSec);
  canvas.dataset.totalWidth = String(totalWidth);
  canvas.innerHTML = `
    <svg viewBox="0 0 ${totalWidth} ${height}" width="${totalWidth}" height="${height}" class="hypno-svg">
      ${bandRects.join("")}
      ${laneLines}
      ${tickEls.join("")}
      ${sessionShapes.join("")}
      ${eventPins}
      ${nowMarker}
    </svg>`;

  requestAnimationFrame(() => {
    if (preserveScroll) {
      viewport.scrollLeft = Math.max(0, viewport.scrollWidth - prevRightOffset);
    } else {
      viewport.scrollLeft = Math.max(0, viewport.scrollWidth - viewport.clientWidth);
    }
  });
}

function describeScrubInstant(targetSec) {
  const tsText = formatDateTime(targetSec);
  const session = dashboard.sessions.find((s) => targetSec >= s.startUtc && targetSec <= s.endUtc);
  if (session) {
    if (Array.isArray(session.stages)) {
      const seg = session.stages.find((st) => targetSec >= st.startUtc && targetSec <= st.endUtc);
      if (seg) {
        const meta = STAGE_META[seg.stage] || STAGE_META.core;
        return `${tsText} · ${meta.label}阶段（持续 ${formatDurationHM(seg.endUtc - seg.startUtc)}）`;
      }
    }
    return `${tsText} · 睡眠时段（当段实睡 ${formatDurationHM(session.asleepSec)}）`;
  }
  const nearEvent = (dashboard.events || []).find((ev) => Math.abs(ev.occurredAt - targetSec) <= 900);
  if (nearEvent) {
    return `${tsText} · 事件：${EVENT_LABELS[nearEvent.eventType] || nearEvent.eventType}`;
  }
  return `${tsText} · 清醒 / 未记录时段`;
}

function initScrubberInteractions() {
  const viewport = $("#recent-strip-viewport");
  const canvas = $("#recent-strip-canvas");
  const readout = $("#scrubber-live-readout");
  if (!viewport || !canvas) return;

  let isDown = false;
  let startX = 0;
  let startScroll = 0;
  let movedPx = 0;
  let velocity = 0;
  let lastX = 0;
  let lastT = 0;
  let inertiaId = 0;

  const updateReadoutAtClientX = (clientX) => {
    const rect = viewport.getBoundingClientRect();
    const localX = viewport.scrollLeft + (clientX - rect.left);
    const totalW = Number(canvas.dataset.totalWidth || 1);
    const startSec = Number(canvas.dataset.startSec || 0);
    const spanSec = Number(canvas.dataset.spanSec || 1);
    const sec = Math.round(startSec + clamp(0, 1, localX / totalW) * spanSec);
    if (readout) readout.textContent = describeScrubInstant(sec);
    const cursor = $("#scrubber-cursor-line");
    if (cursor) {
      cursor.setAttribute("x1", localX.toFixed(1));
      cursor.setAttribute("x2", localX.toFixed(1));
      cursor.setAttribute("visibility", "visible");
    }
    if (isDown) {
      const ownerZone = dashboard.settings?.ownerTimeZone || visitorTimeZone;
      const hourFloat = minutesOfDay(new Date(sec * 1000), ownerZone) / 60;
      const inSleep = dashboard.sessions.some((s) => sec >= s.startUtc && sec <= s.endUtc);
      bedroom.previewScrubInstant(hourFloat, inSleep);
    }
  };

  viewport.addEventListener("pointerdown", (e) => {
    cancelAnimationFrame(inertiaId);
    isDown = true;
    movedPx = 0;
    startX = e.clientX;
    lastX = e.clientX;
    lastT = performance.now();
    velocity = 0;
    startScroll = viewport.scrollLeft;
    viewport.classList.add("is-dragging");
    viewport.setPointerCapture(e.pointerId);
  });

  viewport.addEventListener("pointermove", (e) => {
    if (dashboard) updateReadoutAtClientX(e.clientX);
    if (!isDown) return;
    const nowT = performance.now();
    const dx = e.clientX - startX;
    movedPx = Math.max(movedPx, Math.abs(dx));
    viewport.scrollLeft = startScroll - dx;

    const dt = Math.max(1, nowT - lastT);
    velocity = (lastX - e.clientX) / dt;
    lastX = e.clientX;
    lastT = nowT;
  });

  const endDrag = (e) => {
    if (!isDown) return;
    isDown = false;
    viewport.classList.remove("is-dragging");
    bedroom.clearPreview();

    // Clean click without drag on a sleep block -> open detailed timeline view!
    if (movedPx < 6 && e.type === "pointerup") {
      const hit = document.elementFromPoint(e.clientX, e.clientY);
      if (hit && hit.closest(".scrubber-hit-session")) {
        applyView("details", { focusSection: "section-timeline" });
        return;
      }
    }

    // Smooth inertial glide
    const stepInertia = () => {
      if (Math.abs(velocity) < 0.03) return;
      viewport.scrollLeft += velocity * 16;
      velocity *= 0.92;
      inertiaId = requestAnimationFrame(stepInertia);
    };
    inertiaId = requestAnimationFrame(stepInertia);
  };

  viewport.addEventListener("pointerup", endDrag);
  viewport.addEventListener("pointercancel", endDrag);
  viewport.addEventListener("pointerleave", () => {
    const cursor = $("#scrubber-cursor-line");
    if (cursor && !isDown) cursor.setAttribute("visibility", "hidden");
  });

  viewport.addEventListener(
    "scroll",
    () => {
      const maxScroll = Math.max(1, viewport.scrollWidth - viewport.clientWidth);
      const ratio = (viewport.scrollLeft / maxScroll - 0.5) * 2;
      bedroom.setScrubRatio(ratio);
    },
    { passive: true },
  );

  viewport.addEventListener(
    "wheel",
    (e) => {
      if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
        viewport.scrollLeft += e.deltaY;
        e.preventDefault();
      }
    },
    { passive: false },
  );
}

/* ==========================================================================
   第二层渲染：6维 KPI + 视觉化 AI 图谱 + 6 大深度科学图表
   ========================================================================== */
function formatDeltaBadge(curr, prev, unit = "", invertGood = false) {
  if (!Number.isFinite(curr) || !Number.isFinite(prev)) return "对比基线 --";
  const diff = curr - prev;
  if (Math.abs(diff) < 0.05) return "与上周期持平";
  const sign = diff > 0 ? "+" : "";
  const arrow = diff > 0 ? "▲" : "▼";
  const formatted = Number.isInteger(diff) ? `${diff}` : diff.toFixed(1);
  return `${arrow} ${sign}${formatted}${unit}`;
}

function renderKpiGrid(rangeData) {
  const { summary: s, prevSummary: p, targetMinutes } = rangeData;
  $("#range-note").textContent = `${rangeData.start} 至 ${rangeData.end} · 有效记录 ${s.count}/${selectedRange} 晚`;
  $("#sync-detail").textContent = syncSummaryText(dashboard.sync);

  const cards = [
    {
      label: "综合睡眠评分",
      badge: formatDeltaBadge(s.avgScore, p.avgScore, "分"),
      value: s.avgScore !== null ? `${s.avgScore}` : "--",
      unit: s.maxScore !== null ? `峰值 ${s.maxScore}` : "",
      sub: "融合时长、深睡+REM、连续效率与节律四维算法",
    },
    {
      label: "日均实睡 / 卧床",
      badge: formatDeltaBadge(s.avgAsleepHours, p.avgAsleepHours, "h"),
      value: Number.isFinite(s.avgAsleepHours) ? `${s.avgAsleepHours.toFixed(1)}h` : "--",
      unit: Number.isFinite(s.avgInBedHours) ? `卧床 ${s.avgInBedHours.toFixed(1)}h` : "",
      sub: Number.isFinite(s.minHours)
        ? `区间 ${s.minHours.toFixed(1)}h – ${s.maxHours.toFixed(1)}h · 目标 ${(targetMinutes / 60).toFixed(1)}h`
        : "缺失日期不计为 0 小时",
    },
    {
      label: "深睡 + REM 恢复比",
      badge: `深睡 ${Math.round(s.deepShare * 100)}% · REM ${Math.round(s.remShare * 100)}%`,
      value: s.count ? `${Math.round(s.restorativeShare * 100)}%` : "--",
      unit: `核心 ${Math.round(s.coreShare * 100)}%`,
      sub: Number.isFinite(s.avgAsleepHours)
        ? `日均恢复性睡眠 ${(s.avgAsleepHours * s.restorativeShare).toFixed(1)} 小时`
        : "设备睡眠阶段估算",
    },
    {
      label: "连续性与睡眠效率",
      badge: formatDeltaBadge(s.avgEfficiency, p.avgEfficiency, "%"),
      value: Number.isFinite(s.avgEfficiency) ? `${s.avgEfficiency.toFixed(1)}%` : "--",
      unit: Number.isFinite(s.avgQuality) ? `质量 ${s.avgQuality.toFixed(0)}` : "",
      sub: s.count
        ? `夜间清醒 WASO 均 ${Math.round(s.avgWasoMin)}m · 醒来 ${s.avgAwakenings.toFixed(1)} 次 · ${s.avgSessions.toFixed(1)} 段/天`
        : "尚无效率样本",
    },
    {
      label: "睡眠中点与规律指数",
      badge: `SRI 规律分 ${s.regularityIndex ?? "--"}`,
      value: clock(s.midpointMean),
      unit: `${clock(s.onsetMean)} → ${clock(s.wakeMean)}`,
      sub: `主睡眠入睡环形标准差 ±${s.onsetStd !== null ? Math.round(s.onsetStd) : "--"} 分钟`,
    },
    {
      label: "累计睡眠债与社交时差",
      badge: s.socialJetlagMin !== null ? `社交时差 ${s.socialJetlagMin}m` : "社交时差 --",
      value: `${s.debtHours.toFixed(1)}h`,
      unit: s.count ? `日均差 ${(s.debtHours / s.count).toFixed(1)}h` : "",
      sub: "社交时差衡量周末与工作日睡眠中点偏移幅度",
    },
  ];

  $("#stats-grid").innerHTML = cards
    .map(
      (c) => `
      <article class="kpi-card liquid-glass">
        <div class="kpi-top">
          <span class="kpi-label">${escapeHtml(c.label)}</span>
          <span class="kpi-badge tabular">${escapeHtml(c.badge)}</span>
        </div>
        <div class="kpi-main">
          <strong class="kpi-value tabular">${escapeHtml(c.value)}</strong>
          <span class="widget-meta tabular">${escapeHtml(c.unit)}</span>
        </div>
        <span class="kpi-sub tabular">${escapeHtml(c.sub)}</span>
      </article>`,
    )
    .join("");
}

/* 交互式视觉化 AI 趋势洞察图谱 */
function parseAiSections(markdown) {
  const sections = [];
  let current = { title: "结论", items: [] };
  for (const rawLine of String(markdown || "").split("\n")) {
    const line = rawLine.trim();
    if (!line) continue;
    if (line.startsWith("## ")) {
      if (current.items.length) sections.push(current);
      current = { title: line.slice(3).trim(), items: [] };
    } else {
      current.items.push(line.replace(/^[-*]\s+/, ""));
    }
  }
  if (current.items.length) sections.push(current);
  return sections;
}

function renderAiVisualChart(metrics, baseline) {
  const daily = metrics?.daily || [];
  if (!daily.length) {
    return `<p class="widget-subnote">当前周期暂无可绘制的睡眠样本。</p>`;
  }

  const w = 520;
  const h = 132;
  const padL = 32;
  const padR = 16;
  const padT = 16;
  const padB = 22;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;
  const targetH = metrics.targetHours || 8;

  if (daily.length === 1) {
    // Visual comparison bars for single-day daily analysis
    const currH = daily[0].asleepHours || 0;
    const baseH = baseline?.averageAsleepHours || targetH;
    const maxV = Math.max(10, currH, baseH, targetH);
    const wCurr = (currH / maxV) * plotW;
    const wBase = (baseH / maxV) * plotW;
    const xTarget = padL + (targetH / maxV) * plotW;
    return `
      <svg viewBox="0 0 ${w} ${h}" class="svg-full" role="img" aria-label="单日对比基线图">
        <text x="${padL}" y="28" class="chart-axis-text">当晚实睡 (${daily[0].date.slice(5)})</text>
        <rect x="${padL}" y="35" width="${wCurr.toFixed(1)}" height="18" rx="6" fill="var(--accent-cyan)" />
        <text x="${(padL + wCurr + 8).toFixed(1)}" y="48" class="chart-axis-text">${currH}h (${daily[0].mainOnset}→${daily[0].mainWake})</text>

        <text x="${padL}" y="76" class="chart-axis-text">前一日基线对比</text>
        <rect x="${padL}" y="83" width="${wBase.toFixed(1)}" height="16" rx="6" fill="rgba(255,255,255,0.22)" />
        <text x="${(padL + wBase + 8).toFixed(1)}" y="95" class="chart-axis-text">${baseH}h</text>

        <line x1="${xTarget.toFixed(1)}" y1="18" x2="${xTarget.toFixed(1)}" y2="112" class="chart-target-line" />
        <text x="${xTarget.toFixed(1)}" y="124" text-anchor="middle" class="chart-axis-text">目标 ${targetH}h</text>
      </svg>`;
  }

  const maxH = Math.max(10.5, ...daily.map((d) => d.asleepHours || 0));
  const xAt = (i) => padL + (i / Math.max(1, daily.length - 1)) * plotW;
  const yAt = (val) => padT + (1 - clamp(0, maxH, val) / maxH) * plotH;
  const targetY = yAt(targetH);

  let maxIdx = 0;
  let minIdx = 0;
  daily.forEach((d, idx) => {
    if (d.asleepHours > daily[maxIdx].asleepHours) maxIdx = idx;
    if (d.asleepHours < daily[minIdx].asleepHours) minIdx = idx;
  });

  const linePts = daily.map((d, i) => `${xAt(i).toFixed(1)},${yAt(d.asleepHours).toFixed(1)}`).join(" ");
  const areaPts = `${padL},${padT + plotH} ${linePts} ${xAt(daily.length - 1).toFixed(1)},${padT + plotH}`;

  return `
    <svg viewBox="0 0 ${w} ${h}" class="svg-full" role="img" aria-label="AI周期睡眠轨迹与极值点">
      <defs>
        <linearGradient id="aiAreaGrad" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="var(--accent-cyan)" stop-opacity="0.34" />
          <stop offset="100%" stop-color="var(--accent-cyan)" stop-opacity="0.0" />
        </linearGradient>
      </defs>
      <line x1="${padL}" y1="${targetY.toFixed(1)}" x2="${w - padR}" y2="${targetY.toFixed(1)}" class="chart-target-line" />
      <text x="${padL - 5}" y="${(targetY + 3).toFixed(1)}" text-anchor="end" class="chart-axis-text">${targetH}h</text>
      <polygon points="${areaPts}" fill="url(#aiAreaGrad)" />
      <polyline points="${linePts}" fill="none" stroke="var(--accent-cyan)" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" />
      ${daily
        .map((d, i) => {
          const cx = xAt(i).toFixed(1);
          const cy = yAt(d.asleepHours).toFixed(1);
          const isMax = i === maxIdx;
          const isMin = i === minIdx;
          const fill = isMax ? "var(--accent-mint)" : isMin ? "var(--accent-amber)" : "#ffffff";
          const r = isMax || isMin ? 4.6 : 3;
          return `<circle cx="${cx}" cy="${cy}" r="${r}" fill="${fill}" data-tip="${escapeHtml(`${d.date} · 实睡 ${d.asleepHours}h (${d.mainOnset}→${d.mainWake})`)}" />`;
        })
        .join("")}
      <text x="${padL}" y="${h - 4}" class="chart-axis-text">${daily[0].date.slice(5)}</text>
      <text x="${w - padR}" y="${h - 4}" text-anchor="end" class="chart-axis-text">${daily.at(-1).date.slice(5)}</text>
    </svg>`;
}

function renderAnalysisStudio() {
  const container = $("#analysis-studio");
  if (!container) return;
  const analysis = dashboard.analyses.find((item) => item.periodType === selectedAnalysis);
  if (!analysis) {
    container.innerHTML = `<p class="widget-subnote">该周期的 AI 分析尚未生成，请让 Muse 运行睡眠分析 Skill 写回洞察。</p>`;
    return;
  }

  const m = analysis.metrics?.metrics || {};
  const b = analysis.metrics?.baseline || {};

  const diffHours =
    Number.isFinite(m.averageAsleepHours) && Number.isFinite(b.averageAsleepHours)
      ? m.averageAsleepHours - b.averageAsleepHours
      : null;
  const diffEff =
    Number.isFinite(m.averageEfficiency) && Number.isFinite(b.averageEfficiency)
      ? m.averageEfficiency - b.averageEfficiency
      : null;

  const sections = parseAiSections(analysis.bodyMd);
  const limitSection = sections.find((s) => s.title.includes("限制"));
  const interactiveSections = sections.filter((s) => !s.title.includes("限制"));
  const activeIdx = clamp(0, Math.max(0, interactiveSections.length - 1), selectedAiTab);
  const activeSec = interactiveSections[activeIdx] || { title: "概览", items: [analysis.summary] };

  container.innerHTML = `
    <div class="ai-visual-board">
      <div class="ai-delta-grid tabular">
        <div class="ai-delta-tile">
          <span>周期均睡</span>
          <strong>${m.averageAsleepHours ?? "--"}h</strong>
          <span class="ai-delta-tag ${diffHours !== null && diffHours < 0 ? "neg" : ""}">
            ${diffHours === null ? "基线对比 --" : `${diffHours >= 0 ? "▲ +" : "▼ "}${diffHours.toFixed(1)}h`}
          </span>
        </div>
        <div class="ai-delta-tile">
          <span>平均效率</span>
          <strong>${m.averageEfficiency ?? "--"}%</strong>
          <span class="ai-delta-tag ${diffEff !== null && diffEff < 0 ? "neg" : ""}">
            ${diffEff === null ? "入睡 " + (m.averageOnset || "--") : `${diffEff >= 0 ? "▲ +" : "▼ "}${diffEff.toFixed(1)}%`}
          </span>
        </div>
        <div class="ai-delta-tile">
          <span>周期睡眠债</span>
          <strong>${m.sleepDebtHours ?? "--"}h</strong>
          <span class="ai-delta-tag ${Number(m.sleepDebtHours) > 4 ? "neg" : ""}">
            波动 ±${m.onsetStdMinutes ?? "--"}m
          </span>
        </div>
        <div class="ai-delta-tile">
          <span>有效覆盖</span>
          <strong>${m.daysWithData ?? 0}/${m.daysRequested ?? "--"}</strong>
          <span class="ai-delta-tag">${Math.round((m.coverageRatio || 0) * 100)}% 完整度</span>
        </div>
      </div>

      <div class="ai-spark-wrap">
        ${renderAiVisualChart(m, b)}
      </div>

      <div class="ai-meta-foot tabular">
        <span>${escapeHtml(analysis.title)} · 绿点最佳日 / 橙点波动日</span>
        <span>${escapeHtml(analysis.model)} · ${formatDateTime(analysis.generatedAt)}</span>
      </div>
    </div>

    <div class="ai-interactive-deck">
      <div class="ai-tab-bar" role="tablist">
        ${interactiveSections
          .map(
            (sec, idx) =>
              `<button type="button" class="ai-tab-btn${idx === activeIdx ? " active" : ""}" data-ai-tab="${idx}">${escapeHtml(sec.title)}</button>`,
          )
          .join("")}
      </div>

      <div class="ai-cards-stack">
        ${activeSec.items
          .map(
            (item) =>
              `<div class="ai-bullet-card">${escapeHtml(item).replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")}</div>`,
          )
          .join("")}
      </div>

      <div class="ai-limit-note">
        ${escapeHtml(limitSection ? limitSection.items.join(" ") : "仅引用服务端确定性统计指标，不做医疗诊断。")}
      </div>
    </div>
  `;

  container.querySelectorAll("[data-ai-tab]").forEach((btn) => {
    btn.addEventListener("click", () => {
      selectedAiTab = Number(btn.dataset.aiTab);
      renderAnalysisStudio();
    });
  });
}

/* 图表 1：每日阶段堆叠与 7 日移动均线 */
function renderArchitectureChart(rangeData) {
  const box = $("#architecture-chart");
  if (!box) return;
  const end = rangeData.end;
  const plotCount = Math.min(selectedRange, 30);
  const dates = Array.from({ length: plotCount }, (_, i) => addDays(end, i - plotCount + 1));
  const byDate = new Map(rangeData.allDays.map((d) => [d.date, d]));

  const w = 560;
  const h = 228;
  const padL = 34;
  const padR = 12;
  const padT = 14;
  const padB = 26;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;
  const maxHours = 12;
  const yOfH = (hrs) => padT + (1 - clamp(0, maxHours, hrs) / maxHours) * plotH;
  const barStep = plotW / dates.length;
  const barW = Math.max(4, Math.min(18, barStep * 0.66));

  const bars = [];
  const rollingPts = [];

  dates.forEach((date, idx) => {
    const xCenter = padL + (idx + 0.5) * barStep;
    const day = byDate.get(date);
    if (day && day.asleepSec > 0) {
      const deepH = day.deepSec / 3600;
      const remH = day.remSec / 3600;
      const coreH = (day.coreSec + day.unspecifiedSec) / 3600;
      const awakeH = day.awakeSec / 3600;
      const segments = [
        [deepH, "var(--stage-deep)"],
        [remH, "var(--stage-rem)"],
        [coreH, "var(--stage-core)"],
        [awakeH, "var(--stage-awake)"],
      ];
      let acc = 0;
      const rects = segments
        .filter(([val]) => val > 0)
        .map(([val, col]) => {
          const yTop = yOfH(acc + val);
          const yBot = yOfH(acc);
          acc += val;
          return `<rect x="${(xCenter - barW / 2).toFixed(1)}" y="${yTop.toFixed(1)}" width="${barW.toFixed(1)}" height="${Math.max(1.2, yBot - yTop).toFixed(1)}" rx="2" fill="${col}" />`;
        })
        .join("");
      const tip = `${date} · 实睡 ${(day.asleepSec / 3600).toFixed(1)}h（深睡 ${deepH.toFixed(1)}h / REM ${remH.toFixed(1)}h / 核心 ${coreH.toFixed(1)}h）`;
      bars.push(`<g data-tip="${escapeHtml(tip)}">${rects}</g>`);
    }

    // 7-day rolling mean ignoring missing days
    const windowDays = [];
    for (let k = Math.max(0, idx - 6); k <= idx; k += 1) {
      const wd = byDate.get(dates[k]);
      if (wd && wd.asleepSec > 0) windowDays.push(wd.asleepSec / 3600);
    }
    if (windowDays.length >= 2) {
      const avg = windowDays.reduce((a, b) => a + b, 0) / windowDays.length;
      rollingPts.push(`${xCenter.toFixed(1)},${yOfH(avg).toFixed(1)}`);
    }
  });

  const targetH = rangeData.targetMinutes / 60;
  const targetY = yOfH(targetH);

  box.innerHTML = `
    <svg viewBox="0 0 ${w} ${h}" class="svg-full" role="img" aria-label="每日睡眠阶段堆叠与7日均线">
      ${[0, 4, 8, 12]
        .map(
          (hv) => `
          <line x1="${padL}" y1="${yOfH(hv).toFixed(1)}" x2="${w - padR}" y2="${yOfH(hv).toFixed(1)}" class="chart-grid-line" />
          <text x="${padL - 6}" y="${(yOfH(hv) + 3.5).toFixed(1)}" text-anchor="end" class="chart-axis-text">${hv}h</text>`,
        )
        .join("")}
      <line x1="${padL}" y1="${targetY.toFixed(1)}" x2="${w - padR}" y2="${targetY.toFixed(1)}" class="chart-target-line" />
      ${bars.join("")}
      ${
        rollingPts.length > 1
          ? `<polyline points="${rollingPts.join(" ")}" fill="none" stroke="#ffffff" stroke-opacity="0.85" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" />`
          : ""
      }
      <text x="${padL}" y="${h - 6}" class="chart-axis-text">${dates[0].slice(5)}</text>
      <text x="${w / 2}" y="${h - 6}" text-anchor="middle" class="chart-axis-text">白线：7日移动均线</text>
      <text x="${w - padR}" y="${h - 6}" text-anchor="end" class="chart-axis-text">${dates.at(-1).slice(5)}</text>
    </svg>`;
}

/* 图表 2：入睡—起床浮动胶囊与睡眠中点漂移图 */
function renderDriftChart(rangeData) {
  const box = $("#drift-chart");
  if (!box) return;
  const plotCount = Math.min(selectedRange, 30);
  const dates = Array.from({ length: plotCount }, (_, i) => addDays(rangeData.end, i - plotCount + 1));
  const byDate = new Map(rangeData.allDays.map((d) => [d.date, d]));

  const w = 560;
  const h = 228;
  const padL = 42;
  const padR = 12;
  const padT = 14;
  const padB = 26;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;

  // Map 18:00 (0) .. next day 14:00 (1200m)
  const shift18 = (min) => (((min - 1080) % 1440) + 1440) % 1440;
  const maxSpan = 1200;
  const yOf = (s) => padT + (clamp(0, maxSpan, s) / maxSpan) * plotH;
  const step = plotW / dates.length;
  const capW = Math.max(3.5, Math.min(12, step * 0.5));

  const capsules = [];
  const midPts = [];

  dates.forEach((date, idx) => {
    const d = byDate.get(date);
    if (!d || !d.main) return;
    const x = padL + (idx + 0.5) * step;
    const sOnset = shift18(d.onsetMin);
    let sWake = shift18(d.wakeMin);
    if (sWake < sOnset) sWake += 720;
    const sMid = shift18(d.midpointMin);

    const y1 = yOf(sOnset);
    const y2 = yOf(sWake);
    const ym = yOf(sMid);
    midPts.push(`${x.toFixed(1)},${ym.toFixed(1)}`);

    const tip = `${date} · ${clock(d.onsetMin)} 入睡 → ${clock(d.wakeMin)} 起床 · 中点 ${clock(d.midpointMin)}`;
    capsules.push(`
      <g data-tip="${escapeHtml(tip)}">
        <rect x="${(x - capW / 2).toFixed(1)}" y="${y1.toFixed(1)}" width="${capW.toFixed(1)}" height="${Math.max(4, y2 - y1).toFixed(1)}" rx="${(capW / 2).toFixed(1)}" fill="rgba(84,199,252,0.28)" stroke="rgba(84,199,252,0.55)" stroke-width="1" />
        <circle cx="${x.toFixed(1)}" cy="${ym.toFixed(1)}" r="2.6" fill="var(--accent-mint)" />
      </g>`);
  });

  const ticks = [
    ["18:00", 0],
    ["22:00", 240],
    ["02:00", 480],
    ["06:00", 720],
    ["10:00", 960],
    ["14:00", 1200],
  ];

  box.innerHTML = `
    <svg viewBox="0 0 ${w} ${h}" class="svg-full" role="img" aria-label="入睡起床区间与睡眠中点漂移">
      ${ticks
        .map(
          ([lbl, sv]) => `
          <line x1="${padL}" y1="${yOf(sv).toFixed(1)}" x2="${w - padR}" y2="${yOf(sv).toFixed(1)}" class="chart-grid-line" />
          <text x="${padL - 6}" y="${(yOf(sv) + 3.5).toFixed(1)}" text-anchor="end" class="chart-axis-text">${lbl}</text>`,
        )
        .join("")}
      ${capsules.join("")}
      ${
        midPts.length > 1
          ? `<polyline points="${midPts.join(" ")}" fill="none" stroke="var(--accent-mint)" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" />`
          : ""
      }
      <text x="${padL}" y="${h - 6}" class="chart-axis-text">${dates[0].slice(5)}</text>
      <text x="${w / 2}" y="${h - 6}" text-anchor="middle" class="chart-axis-text">青绿轨迹：每晚睡眠中点</text>
      <text x="${w - padR}" y="${h - 6}" text-anchor="end" class="chart-axis-text">${dates.at(-1).slice(5)}</text>
    </svg>`;
}

/* 图表 3：五维睡眠健康雷达图 */
function renderRadarChart(rangeData) {
  const box = $("#radar-chart");
  if (!box) return;
  const labels = ["时长充足", "深睡恢复", "REM活跃", "连续效率", "作息规律"];
  const curr = rangeData.summary.radar;
  const base = rangeData.baseline90.radar;

  const cx = 160;
  const cy = 116;
  const maxR = 64;

  const ptAt = (idx, val) => {
    const angle = (-90 + idx * 72) * (Math.PI / 180);
    const r = (clamp(0, 100, val) / 100) * maxR;
    return [cx + r * Math.cos(angle), cy + r * Math.sin(angle)];
  };

  const rings = [0.33, 0.66, 1.0]
    .map((level) => {
      const pts = labels.map((_, i) => ptAt(i, level * 100).map((v) => v.toFixed(1)).join(",")).join(" ");
      return `<polygon points="${pts}" fill="none" stroke="rgba(255,255,255,0.09)" stroke-width="1" />`;
    })
    .join("");

  const axes = labels
    .map((lbl, i) => {
      const [x, y] = ptAt(i, 100);
      const [lx, ly] = ptAt(i, 122);
      const anchor = i === 0 ? "middle" : i <= 2 ? "start" : "end";
      return `
        <line x1="${cx}" y1="${cy}" x2="${x.toFixed(1)}" y2="${y.toFixed(1)}" stroke="rgba(255,255,255,0.09)" />
        <text x="${lx.toFixed(1)}" y="${(ly + 3.5).toFixed(1)}" text-anchor="${anchor}" class="chart-axis-text">${lbl} ${curr[i]}</text>`;
    })
    .join("");

  const basePoly = base.map((v, i) => ptAt(i, v).map((n) => n.toFixed(1)).join(",")).join(" ");
  const currPoly = curr.map((v, i) => ptAt(i, v).map((n) => n.toFixed(1)).join(",")).join(" ");

  box.innerHTML = `
    <svg viewBox="0 0 320 224" class="svg-full" role="img" aria-label="五维睡眠健康雷达">
      ${rings}
      ${axes}
      <polygon points="${basePoly}" fill="rgba(255,255,255,0.05)" stroke="rgba(255,255,255,0.35)" stroke-width="1.2" stroke-dasharray="3 3" />
      <polygon points="${currPoly}" fill="rgba(53,214,190,0.22)" stroke="var(--accent-cyan)" stroke-width="2" />
    </svg>`;
}

/* 图表 4：24 小时生物钟入睡概率密度曲线 */
function renderDensityChart(rangeData) {
  const box = $("#density-chart");
  if (!box) return;
  const buckets = new Array(48).fill(0);
  const recordedDates = new Set(rangeData.days.map((d) => d.date));
  const denom = Math.max(1, recordedDates.size);

  // For each session in selected range, accumulate half-hour occupancy
  const startCutoff = Math.floor(localMidnightUtc(rangeData.start).getTime() / 1000);
  const relevant = dashboard.sessions.filter((s) => s.endUtc >= startCutoff);

  const dayBucketSeen = new Set();
  for (const s of relevant) {
    for (let t = s.startUtc; t < s.endUtc; t += 900) {
      const d = new Date(t * 1000);
      const parts = partsInTimeZone(d);
      const b = parts.hour * 2 + (parts.minute >= 30 ? 1 : 0);
      const token = `${dateKey(parts)}:${b}`;
      if (!dayBucketSeen.has(token)) {
        dayBucketSeen.add(token);
        buckets[b] += 1;
      }
    }
  }

  const probs = buckets.map((c) => clamp(0, 1, c / denom));
  const peakIdx = probs.indexOf(Math.max(...probs));
  const peakHour = `${String(Math.floor(peakIdx / 2)).padStart(2, "0")}:${peakIdx % 2 ? "30" : "00"}`;

  const w = 340;
  const h = 224;
  const padL = 32;
  const padR = 12;
  const padT = 18;
  const padB = 28;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;

  const xAt = (i) => padL + (i / 47) * plotW;
  const yAt = (p) => padT + (1 - p) * plotH;

  const pts = probs.map((p, i) => `${xAt(i).toFixed(1)},${yAt(p).toFixed(1)}`).join(" ");
  const area = `${padL},${padT + plotH} ${pts} ${xAt(47).toFixed(1)},${padT + plotH}`;

  box.innerHTML = `
    <svg viewBox="0 0 ${w} ${h}" class="svg-full" role="img" aria-label="24小时睡眠概率密度">
      <defs>
        <linearGradient id="densGrad" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="var(--accent-mint)" stop-opacity="0.42" />
          <stop offset="100%" stop-color="var(--stage-core)" stop-opacity="0.02" />
        </linearGradient>
      </defs>
      <line x1="${padL}" y1="${yAt(0.5).toFixed(1)}" x2="${w - padR}" y2="${yAt(0.5).toFixed(1)}" class="chart-grid-line" />
      <text x="${padL - 5}" y="${(yAt(1) + 4).toFixed(1)}" text-anchor="end" class="chart-axis-text">100%</text>
      <text x="${padL - 5}" y="${(yAt(0.5) + 4).toFixed(1)}" text-anchor="end" class="chart-axis-text">50%</text>
      <polygon points="${area}" fill="url(#densGrad)" />
      <polyline points="${pts}" fill="none" stroke="var(--accent-mint)" stroke-width="2" stroke-linecap="round" />
      <text x="${padL}" y="${h - 7}" class="chart-axis-text">00:00</text>
      <text x="${xAt(24).toFixed(1)}" y="${h - 7}" text-anchor="middle" class="chart-axis-text">12:00</text>
      <text x="${w - padR}" y="${h - 7}" text-anchor="end" class="chart-axis-text">24:00</text>
      <text x="${w - padR}" y="13" text-anchor="end" class="chart-axis-text">深睡峰值时刻 ${peakHour}</text>
    </svg>`;
}

/* 图表 5：周一至周日分布与社交时差 */
function renderWeekdayProfile(rangeData) {
  const box = $("#weekday-chart");
  if (!box) return;
  const names = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"];
  const buckets = Array.from({ length: 7 }, () => []);
  for (const d of rangeData.days) {
    buckets[weekdayIndex(d.date)].push(d.asleepSec / 3600);
  }
  const avgs = buckets.map((arr) => (arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : 0));
  const maxV = Math.max(9.5, ...avgs);

  const jetlag = rangeData.summary.socialJetlagMin;
  const jetlagDesc =
    jetlag === null ? "样本积累中" : jetlag <= 35 ? "周末节律高度一致" : jetlag <= 75 ? "轻度周末晚睡晚起" : "明显社交时差偏移";

  box.innerHTML = `
    <div class="weekday-bars tabular">
      ${names
        .map((nm, i) => {
          const val = avgs[i];
          const pct = val > 0 ? Math.max(8, (val / maxV) * 100) : 0;
          const isWknd = i >= 4;
          return `
            <div class="wday-col" data-tip="${escapeHtml(`${nm}睡眠日：日均 ${val ? val.toFixed(1) + "h" : "无记录"}`)}">
              <span class="wday-val">${val ? val.toFixed(1) : "--"}</span>
              <div class="wday-bar${isWknd ? " weekend" : ""}" style="height:${pct.toFixed(1)}%"></div>
              <span class="wday-lbl">${nm.slice(1)}</span>
            </div>`;
        })
        .join("")}
    </div>
    <div class="jetlag-strip tabular">
      <span>社交时差：<strong>${jetlag !== null ? `${jetlag} 分钟` : "--"}</strong></span>
      <span class="muted-text">${jetlagDesc}</span>
    </div>`;
}

/* 图表 6：多日 24h 昼夜节律光栅时间轴 + 单日检查器 */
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

function renderTimelineInspector(date) {
  const box = $("#timeline-inspector");
  if (!box) return;
  const info = timelineDayMap.get(date);
  if (!info || !info.sessions.length) {
    box.hidden = false;
    box.innerHTML = `<div class="inspector-top"><strong>${escapeHtml(date)} ${escapeHtml(weekdayLabel(date))}</strong><span class="muted-text">当日无睡眠记录（未同步或未记录，不计为 0 小时）</span></div>`;
    return;
  }

  const deep = info.sessions.reduce((s, x) => s + (x.deepSec || 0), 0);
  const rem = info.sessions.reduce((s, x) => s + (x.remSec || 0), 0);
  const core = info.sessions.reduce((s, x) => s + (x.coreSec || 0) + (x.unspecifiedSec || 0), 0);
  const awake = info.sessions.reduce((s, x) => s + (x.awakeSec || 0), 0);
  const tot = Math.max(1, deep + rem + core + awake);

  const segText = info.sessions
    .map(
      (s) =>
        `${formatTimeOnly(s.startUtc)}–${formatTimeOnly(s.endUtc)} (${formatDurationHM(s.asleepSec)}${Number.isFinite(s.efficiency) ? ` · 效率 ${s.efficiency.toFixed(1)}%` : ""})`,
    )
    .join(" ｜ ");

  box.hidden = false;
  box.innerHTML = `
    <div class="inspector-top tabular">
      <strong>${escapeHtml(date)} ${escapeHtml(weekdayLabel(date))} · 日内累计 ${formatDurationHM(info.asleepSec)}</strong>
      <span>${escapeHtml(segText)}</span>
    </div>
    <div class="apple-stage-bar">
      <span class="stage-seg-deep" style="width:${((deep / tot) * 100).toFixed(1)}%"></span>
      <span class="stage-seg-rem" style="width:${((rem / tot) * 100).toFixed(1)}%"></span>
      <span class="stage-seg-core" style="width:${((core / tot) * 100).toFixed(1)}%"></span>
      <span class="stage-seg-awake" style="width:${((awake / tot) * 100).toFixed(1)}%"></span>
    </div>
    <div class="stage-mini-legend tabular">
      <span>深睡 ${formatDurationHM(deep)}</span>
      <span>REM ${formatDurationHM(rem)}</span>
      <span>核心 ${formatDurationHM(core)}</span>
      <span>清醒 ${formatDurationHM(awake)}</span>
    </div>`;
}

function renderActigram(rangeData) {
  const rows = timelineSegments().reverse();
  timelineDayMap = new Map(rows.map((r) => [r.date, r]));
  const idealLeft = 0;
  const idealWidth = ((rangeData.targetMinutes || 480) / 1440) * 100;

  $("#timeline").innerHTML = rows
    .map((row) => {
      const segments = row.segments
        .map(
          (seg) =>
            `<span class="sleep-segment" style="left:${(seg.startMinute / 1440) * 100}%;width:${Math.max(0.25, ((seg.endMinute - seg.startMinute) / 1440) * 100)}%"></span>`,
        )
        .join("");
      const sel = selectedTimelineDate === row.date ? " is-selected" : "";
      return `
        <div class="timeline-row${sel} tabular" data-date="${escapeHtml(row.date)}">
          <span class="timeline-date">${row.date.slice(5)} ${weekdayLabel(row.date)}</span>
          <span class="track"><span class="ideal-window" style="left:${idealLeft}%;width:${idealWidth.toFixed(1)}%"></span>${segments}</span>
          <span class="timeline-total">${row.asleepSec ? `${(row.asleepSec / 3600).toFixed(1)}h` : "--"}</span>
        </div>`;
    })
    .join("");
}

/* 图表 7：时长 × 睡眠效率 × 恢复度气泡散点图 + 事件流水 */
function renderScatterAndEvents(rangeData) {
  const box = $("#scatter-chart");
  if (box) {
    const w = 520;
    const h = 216;
    const padL = 38;
    const padR = 16;
    const padT = 16;
    const padB = 28;
    const plotW = w - padL - padR;
    const plotH = h - padT - padB;

    const xOfH = (hrs) => padL + ((clamp(3, 11, hrs) - 3) / 8) * plotW;
    const yOfEff = (eff) => padT + (1 - (clamp(65, 100, eff) - 65) / 35) * plotH;

    const bubbles = rangeData.days
      .map((d) => {
        const hrs = d.asleepSec / 3600;
        const eff = Number.isFinite(d.efficiency) ? d.efficiency : 90;
        const restHrs = (d.deepSec + d.remSec) / 3600;
        const r = clamp(3.5, 10, 3 + restHrs * 1.6);
        const cx = xOfH(hrs).toFixed(1);
        const cy = yOfEff(eff).toFixed(1);
        const tip = `${d.date} · 实睡 ${hrs.toFixed(1)}h · 效率 ${eff.toFixed(1)}% · 深睡+REM ${restHrs.toFixed(1)}h`;
        return `<circle cx="${cx}" cy="${cy}" r="${r.toFixed(1)}" fill="rgba(84,199,252,0.5)" stroke="var(--accent-cyan)" stroke-width="1.2" data-tip="${escapeHtml(tip)}" />`;
      })
      .join("");

    box.innerHTML = `
      <svg viewBox="0 0 ${w} ${h}" class="svg-full" role="img" aria-label="睡眠时长与效率散点分布">
        ${[70, 80, 90, 100]
          .map(
            (ev) => `
            <line x1="${padL}" y1="${yOfEff(ev).toFixed(1)}" x2="${w - padR}" y2="${yOfEff(ev).toFixed(1)}" class="chart-grid-line" />
            <text x="${padL - 6}" y="${(yOfEff(ev) + 3.5).toFixed(1)}" text-anchor="end" class="chart-axis-text">${ev}%</text>`,
          )
          .join("")}
        <line x1="${xOfH(rangeData.targetMinutes / 60).toFixed(1)}" y1="${padT}" x2="${xOfH(rangeData.targetMinutes / 60).toFixed(1)}" y2="${padT + plotH}" class="chart-target-line" />
        ${bubbles}
        ${[4, 6, 8, 10]
          .map(
            (hv) =>
              `<text x="${xOfH(hv).toFixed(1)}" y="${h - 6}" text-anchor="middle" class="chart-axis-text">${hv}h</text>`,
          )
          .join("")}
      </svg>`;
  }

  const evBox = $("#recent-events-list");
  if (evBox) {
    const recent = [...(dashboard.events || [])].reverse().slice(0, 6);
    if (!recent.length) {
      evBox.innerHTML = `<p class="widget-subnote">近 7 天暂无独立睡/醒事件推送；当前主要通过快捷指令 Health 样本同步更新。</p>`;
    } else {
      evBox.innerHTML = recent
        .map(
          (ev) => `
          <div class="event-item tabular">
            <span class="event-tag">${escapeHtml(EVENT_LABELS[ev.eventType] || ev.eventType)}</span>
            <span class="muted-text">${formatDateTime(ev.occurredAt)}</span>
          </div>`,
        )
        .join("");
    }
  }
}

function pearsonCorrelation(pairs) {
  if (!pairs || pairs.length < 3) return null;
  const n = pairs.length;
  const meanX = pairs.reduce((s, [x]) => s + x, 0) / n;
  const meanY = pairs.reduce((s, [, y]) => s + y, 0) / n;
  let num = 0;
  let denX = 0;
  let denY = 0;
  for (const [x, y] of pairs) {
    const dx = x - meanX;
    const dy = y - meanY;
    num += dx * dy;
    denX += dx * dx;
    denY += dy * dy;
  }
  if (denX <= 0 || denY <= 0) return null;
  return num / Math.sqrt(denX * denY);
}

const HEALTH_TYPE_LABELS = {
  heart_rate: "心率",
  resting_heart_rate: "静息心率",
  hrv: "HRV",
  steps: "步数",
  active_energy: "活动能量",
  respiratory_rate: "呼吸频率",
  blood_oxygen: "血氧",
  wrist_temperature: "腕温",
  workout: "锻炼",
};

function renderBiometricsSuite(rangeData) {
  const health = dashboard.health || { totalSamples: 0, availableTypes: [], realtime: null, computed: {}, dailyHealth: [] };
  const rt = health.realtime || {};
  const comp = health.computed || {};
  const dailyHealth = health.dailyHealth || [];

  const badge = $("#biometrics-coverage-badge");
  if (badge) {
    if (health.totalSamples > 0) {
      const names = (health.availableTypes || []).map((t) => HEALTH_TYPE_LABELS[t] || t).join(" · ");
      badge.textContent = `已接入 ${health.totalSamples} 条样本 · ${names}`;
    } else {
      badge.textContent = "等待快捷指令同步全量健康数据";
    }
  }

  // Pair daily steps with same-day sleep duration for Pearson correlation
  const sleepByDate = new Map(rangeData.allDays.map((d) => [d.date, d]));
  const stepSleepPairs = dailyHealth
    .filter((d) => Number.isFinite(d.steps) && d.steps > 0 && sleepByDate.has(d.date))
    .map((d) => [d.steps, sleepByDate.get(d.date).asleepSec / 3600]);
  const stepSleepR = pearsonCorrelation(stepSleepPairs);

  const hrSleepPairs = dailyHealth
    .filter((d) => Number.isFinite(d.avgHeartRate) && sleepByDate.has(d.date))
    .map((d) => [d.avgHeartRate, sleepByDate.get(d.date).efficiency || 90]);
  const hrEffR = pearsonCorrelation(hrSleepPairs);

  // 1. 6-Card Physiological & Activity KPI Matrix
  const kpiGrid = $("#biometrics-kpi-grid");
  if (kpiGrid) {
    const latestHr = rt.latestHeartRate;
    const latestRhr = rt.latestRestingHr;
    const latestHrv = rt.latestHrv;
    const latestResp = rt.latestRespiratoryRate;
    const latestSpo2 = rt.latestBloodOxygen;

    const cards = [
      {
        label: "实时心率 & 2h 波动",
        badge: latestHr ? `${latestHr.minutesAgo}m 前` : "待同步",
        badgeClass: "",
        value: latestHr ? `${Math.round(latestHr.value)} bpm` : "--",
        unit: Number.isFinite(comp.cardioDipPct) ? `夜间降幅 ${comp.cardioDipPct}%` : "",
        sub: Number.isFinite(rt.hrAvgLast2h)
          ? `近 2h 均 ${rt.hrAvgLast2h} · 区间 ${rt.hrMinLast2h}–${rt.hrMaxLast2h} bpm`
          : Number.isFinite(comp.avgHr7d)
            ? `7 日均心率 ${comp.avgHr7d} · 最低 ${comp.minHr7d} bpm`
            : "在快捷指令添加 Heart Rate 同步",
      },
      {
        label: "静息心率 & 就绪指数",
        badge: Number.isFinite(comp.readinessIndex) ? `就绪 ${comp.readinessIndex}` : "生理恢复",
        badgeClass: Number.isFinite(comp.readinessIndex) && comp.readinessIndex < 68 ? "warn" : "",
        value: latestRhr ? `${Math.round(latestRhr.value)} bpm` : Number.isFinite(comp.avgRhr7d) ? `${comp.avgRhr7d} bpm` : "--",
        unit: Number.isFinite(comp.cardioDipPct)
          ? comp.cardioDipPct >= 12
            ? "降幅充沛"
            : "降幅偏平"
          : "",
        sub: Number.isFinite(comp.avgRhr7d)
          ? `7 日静息均值 ${comp.avgRhr7d} bpm · 融合心率/恢复度`
          : "静息心率越平稳，心血管恢复越充分",
      },
      {
        label: "自主神经 HRV (SDNN)",
        badge: latestHrv ? `${latestHrv.minutesAgo}m 前` : "副交感",
        badgeClass: latestHrv && latestHrv.value < 28 ? "warn" : "",
        value: latestHrv ? `${Math.round(latestHrv.value)} ms` : Number.isFinite(comp.avgHrv7d) ? `${comp.avgHrv7d} ms` : "--",
        unit: Number.isFinite(comp.avgHrv7d) ? (comp.avgHrv7d >= 45 ? "恢复充沛" : "中等负荷") : "",
        sub: Number.isFinite(comp.avgHrv7d)
          ? `7 日均值 ${comp.avgHrv7d} ms · 衡量神经压力恢复`
          : "在快捷指令添加 Heart Rate Variability",
      },
      {
        label: "今日步数 & 活动能量",
        badge: rt.stepsLast1h > 0 ? `近1h +${rt.stepsLast1h}` : "近1h 静息",
        badgeClass: "",
        value: Number.isFinite(rt.stepsToday) && (rt.stepsToday > 0 || health.availableTypes.includes("steps"))
          ? `${rt.stepsToday.toLocaleString()} 步`
          : "--",
        unit: Number.isFinite(comp.avgSteps7d) ? `7日均 ${comp.avgSteps7d.toLocaleString()}` : "",
        sub: `近 3h ${rt.stepsLast3h ?? 0} 步 · 今日消耗 ${rt.activeEnergyToday ?? 0} kcal`,
      },
      {
        label: "呼吸频率 & 血氧 SpO₂",
        badge: latestSpo2 ? `SpO₂ ${latestSpo2.value}%` : "夜间体征",
        badgeClass: latestSpo2 && latestSpo2.value < 95 ? "warn" : "",
        value: latestResp
          ? `${latestResp.value} 次/分`
          : Number.isFinite(comp.avgResp7d)
            ? `${comp.avgResp7d} 次/分`
            : latestSpo2
              ? `${latestSpo2.value}%`
              : "--",
        unit: Number.isFinite(comp.avgSpo27d) ? `7日血氧 ${comp.avgSpo27d}%` : "",
        sub: Number.isFinite(comp.avgResp7d)
          ? `7 日呼吸均 ${comp.avgResp7d} 次/分（参考 12–18）`
          : "正常成人夜间静息呼吸约 12–18 次/分",
      },
      {
        label: "活动—睡眠关联系数",
        badge: stepSleepPairs.length >= 3 ? `样本 ${stepSleepPairs.length} 天` : "多日积累中",
        badgeClass: "",
        value: stepSleepR !== null ? `r = ${stepSleepR >= 0 ? "+" : ""}${stepSleepR.toFixed(2)}` : "--",
        unit: hrEffR !== null ? `心率×效率 r=${hrEffR.toFixed(2)}` : "",
        sub:
          stepSleepR !== null
            ? stepSleepR > 0.25
              ? "步数越多当晚实睡越长（正相关）"
              : stepSleepR < -0.25
                ? "高活动日反而睡得偏短，注意恢复"
                : "步数与睡眠时长呈弱相关，受作息主导"
            : "累计满 3 天步数+睡眠数据后自动计算",
      },
    ];

    kpiGrid.innerHTML = cards
      .map(
        (c) => `
        <article class="kpi-card liquid-glass">
          <div class="kpi-top">
            <span class="kpi-label">${escapeHtml(c.label)}</span>
            <span class="kpi-badge ${c.badgeClass} tabular">${escapeHtml(c.badge)}</span>
          </div>
          <div class="kpi-main">
            <strong class="kpi-value tabular">${escapeHtml(c.value)}</strong>
            <span class="widget-meta tabular">${escapeHtml(c.unit)}</span>
          </div>
          <span class="kpi-sub tabular">${escapeHtml(c.sub)}</span>
        </article>`,
      )
      .join("");
  }

  // 2. Chart A: 48h Continuous Heart Rate Trace + Sleep Window Overlay
  const hrBox = $("#hr-curve-chart");
  if (hrBox) {
    const series = health.recentHeartRateSeries || [];
    if (series.length < 2) {
      hrBox.innerHTML = `<div class="chart-empty-state">暂无近 48 小时连续心率样本。<br/>在快捷指令中开启 Heart Rate（Group by: None）同步后，将自动绘制心率轨迹与睡眠叠加带。</div>`;
    } else {
      const w = 560;
      const h = 236;
      const padL = 38;
      const padR = 14;
      const padT = 18;
      const padB = 28;
      const plotW = w - padL - padR;
      const plotH = h - padT - padB;

      const tMin = series[0].t;
      const tMax = Math.max(series.at(-1).t, tMin + 3600);
      const vals = series.map((p) => p.v);
      const vMin = Math.max(35, Math.floor((Math.min(...vals) - 8) / 10) * 10);
      const vMax = Math.min(200, Math.ceil((Math.max(...vals) + 8) / 10) * 10);
      const xOf = (t) => padL + ((t - tMin) / Math.max(1, tMax - tMin)) * plotW;
      const yOf = (v) => padT + plotH - ((v - vMin) / Math.max(1, vMax - vMin)) * plotH;

      // Sleep overlay bands intersecting [tMin, tMax]
      const sleepBands = (dashboard.sessions || [])
        .filter((s) => s.endUtc > tMin && s.startUtc < tMax)
        .map((s) => {
          const x1 = xOf(Math.max(tMin, s.startUtc));
          const x2 = xOf(Math.min(tMax, s.endUtc));
          return `<rect x="${x1.toFixed(1)}" y="${padT}" width="${Math.max(3, x2 - x1).toFixed(1)}" height="${plotH}" rx="4" fill="rgba(44, 140, 244, 0.16)" stroke="rgba(98, 220, 250, 0.25)" stroke-width="0.8" data-tip="睡眠窗口 · ${escapeHtml(formatDateTime(s.startUtc))} → ${escapeHtml(formatTimeOnly(s.endUtc))}"></rect>`;
        })
        .join("");

      const pathD = series
        .map((p, i) => `${i === 0 ? "M" : "L"}${xOf(p.t).toFixed(1)} ${yOf(p.v).toFixed(1)}`)
        .join(" ");
      const areaD = `${pathD} L${xOf(series.at(-1).t).toFixed(1)} ${(padT + plotH).toFixed(1)} L${xOf(series[0].t).toFixed(1)} ${(padT + plotH).toFixed(1)} Z`;

      const rhrRef = rt.latestRestingHr?.value ?? comp.avgRhr7d;
      const rhrLine =
        Number.isFinite(rhrRef) && rhrRef >= vMin && rhrRef <= vMax
          ? `<line x1="${padL}" y1="${yOf(rhrRef).toFixed(1)}" x2="${w - padR}" y2="${yOf(rhrRef).toFixed(1)}" class="chart-target-line"></line>
             <text x="${padL + 6}" y="${(yOf(rhrRef) - 5).toFixed(1)}" text-anchor="start" class="chart-axis-text" fill="#35d6be">静息基线 ${Math.round(rhrRef)} bpm</text>`
          : "";

      const yTicks = [vMin, Math.round((vMin + vMax) / 2), vMax];
      const xTicks = [tMin, Math.round((tMin + tMax) / 2), tMax];

      hrBox.innerHTML = `
        <svg viewBox="0 0 ${w} ${h}" class="svg-full">
          <defs>
            <linearGradient id="hrAreaGrad" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stop-color="#ff8f66" stop-opacity="0.32" />
              <stop offset="100%" stop-color="#54c7fc" stop-opacity="0.02" />
            </linearGradient>
          </defs>
          ${yTicks
            .map(
              (v) => `
              <line x1="${padL}" y1="${yOf(v).toFixed(1)}" x2="${w - padR}" y2="${yOf(v).toFixed(1)}" class="chart-grid-line"></line>
              <text x="${padL - 6}" y="${(yOf(v) + 3.5).toFixed(1)}" text-anchor="end" class="chart-axis-text">${v}</text>`,
            )
            .join("")}
          ${sleepBands}
          ${rhrLine}
          <path d="${areaD}" fill="url(#hrAreaGrad)"></path>
          <path d="${pathD}" fill="none" stroke="#ff8f66" stroke-width="2.1" stroke-linejoin="round" stroke-linecap="round"></path>
          ${series
            .map(
              (p) =>
                `<circle cx="${xOf(p.t).toFixed(1)}" cy="${yOf(p.v).toFixed(1)}" r="3.2" fill="#ffb08f" fill-opacity="0.85" data-tip="${escapeHtml(formatDateTime(p.t))} · 心率 ${p.v} bpm"></circle>`,
            )
            .join("")}
          ${xTicks
            .map(
              (t, idx) =>
                `<text x="${xOf(t).toFixed(1)}" y="${h - 6}" text-anchor="${idx === 0 ? "start" : idx === 2 ? "end" : "middle"}" class="chart-axis-text">${escapeHtml(formatDateTime(t))}</text>`,
            )
            .join("")}
        </svg>`;
    }
  }

  // 3. Chart B: 48h Hourly Steps & Active Energy Cadence
  const actBox = $("#activity-hourly-chart");
  if (actBox) {
    const hours = (health.hourlyActivitySeries || []).slice(-36);
    if (!hours.length) {
      actBox.innerHTML = `<div class="chart-empty-state">暂无逐小时步数或活动能量样本。<br/>在快捷指令中添加 Steps / Active Energy（建议 Group by: Hour）即可查看全天活跃节奏。</div>`;
    } else {
      const w = 560;
      const h = 236;
      const padL = 42;
      const padR = 14;
      const padT = 18;
      const padB = 28;
      const plotW = w - padL - padR;
      const plotH = h - padT - padB;

      const maxSteps = Math.max(500, ...hours.map((r) => r.steps || 0));
      const maxEnergy = Math.max(60, ...hours.map((r) => r.activeEnergy || 0));
      const stepW = plotW / Math.max(1, hours.length);
      const barW = Math.max(4, Math.min(14, stepW * 0.64));
      const ySteps = (v) => padT + plotH - (v / maxSteps) * plotH;
      const yEnergy = (v) => padT + plotH - (v / maxEnergy) * plotH;

      const bars = hours
        .map((row, idx) => {
          const x = padL + idx * stepW + (stepW - barW) / 2;
          const bh = Math.max(row.steps > 0 ? 2 : 0, (row.steps / maxSteps) * plotH);
          const tip = `${formatDateTime(row.t)} · 步数 ${row.steps} 步${row.activeEnergy ? ` · 活动能量 ${row.activeEnergy} kcal` : ""}`;
          return `<rect x="${x.toFixed(1)}" y="${(padT + plotH - bh).toFixed(1)}" width="${barW.toFixed(1)}" height="${bh.toFixed(1)}" rx="3" fill="rgba(53, 214, 190, 0.78)" data-tip="${escapeHtml(tip)}"></rect>`;
        })
        .join("");

      const hasEnergy = hours.some((r) => r.activeEnergy > 0);
      const energyPath = hasEnergy
        ? `<path d="${hours
            .map((r, idx) => {
              const cx = padL + idx * stepW + stepW / 2;
              return `${idx === 0 ? "M" : "L"}${cx.toFixed(1)} ${yEnergy(r.activeEnergy || 0).toFixed(1)}`;
            })
            .join(" ")}" fill="none" stroke="#f7a83b" stroke-width="2" stroke-linejoin="round"></path>`
        : "";

      const xLabels = [0, Math.floor(hours.length / 2), hours.length - 1]
        .filter((v, i, arr) => arr.indexOf(v) === i)
        .map((idx) => {
          const cx = padL + idx * stepW + stepW / 2;
          return `<text x="${cx.toFixed(1)}" y="${h - 6}" text-anchor="${idx === 0 ? "start" : idx === hours.length - 1 ? "end" : "middle"}" class="chart-axis-text">${escapeHtml(formatTimeOnly(hours[idx].t))}</text>`;
        })
        .join("");

      actBox.innerHTML = `
        <svg viewBox="0 0 ${w} ${h}" class="svg-full">
          ${[0, Math.round(maxSteps / 2), maxSteps]
            .map(
              (v) => `
              <line x1="${padL}" y1="${ySteps(v).toFixed(1)}" x2="${w - padR}" y2="${ySteps(v).toFixed(1)}" class="chart-grid-line"></line>
              <text x="${padL - 6}" y="${(ySteps(v) + 3.5).toFixed(1)}" text-anchor="end" class="chart-axis-text">${v}</text>`,
            )
            .join("")}
          ${bars}
          ${energyPath}
          ${xLabels}
        </svg>`;
    }
  }

  // 4. Chart C: Multi-Day Heart Rate Envelope (Min-Avg-Max) + Resting HR
  const rhrBox = $("#rhr-range-chart");
  if (rhrBox) {
    const hrDays = dailyHealth.filter((d) => Number.isFinite(d.avgHeartRate) || Number.isFinite(d.restingHeartRate)).slice(-14);
    if (!hrDays.length) {
      rhrBox.innerHTML = `<div class="chart-empty-state">暂无多日心率区间数据。</div>`;
    } else {
      const w = 340;
      const h = 210;
      const padL = 32;
      const padR = 12;
      const padT = 16;
      const padB = 26;
      const plotW = w - padL - padR;
      const plotH = h - padT - padB;

      const allVals = hrDays.flatMap((d) => [d.minHeartRate, d.maxHeartRate, d.avgHeartRate, d.restingHeartRate].filter(Number.isFinite));
      const vMin = Math.max(35, Math.floor((Math.min(...allVals) - 6) / 10) * 10);
      const vMax = Math.min(200, Math.ceil((Math.max(...allVals) + 6) / 10) * 10);
      const yOf = (v) => padT + plotH - ((v - vMin) / Math.max(1, vMax - vMin)) * plotH;
      const stepW = plotW / Math.max(1, hrDays.length);

      const capsules = hrDays
        .map((d, i) => {
          const cx = padL + i * stepW + stepW / 2;
          const lo = d.minHeartRate ?? d.avgHeartRate;
          const hi = d.maxHeartRate ?? d.avgHeartRate;
          const tip = `${d.date} · 均 ${d.avgHeartRate ?? "--"} / 低 ${d.minHeartRate ?? "--"} / 高 ${d.maxHeartRate ?? "--"} bpm${d.restingHeartRate ? ` · 静息 ${d.restingHeartRate}` : ""}`;
          let parts = "";
          if (Number.isFinite(lo) && Number.isFinite(hi)) {
            const yTop = yOf(hi);
            const yBot = yOf(lo);
            parts += `<rect x="${(cx - 4).toFixed(1)}" y="${yTop.toFixed(1)}" width="8" height="${Math.max(4, yBot - yTop).toFixed(1)}" rx="4" fill="rgba(255, 143, 102, 0.36)" stroke="rgba(255, 143, 102, 0.72)" stroke-width="1" data-tip="${escapeHtml(tip)}"></rect>`;
          }
          if (Number.isFinite(d.avgHeartRate)) {
            parts += `<circle cx="${cx.toFixed(1)}" cy="${yOf(d.avgHeartRate).toFixed(1)}" r="3.2" fill="#54c7fc" data-tip="${escapeHtml(tip)}"></circle>`;
          }
          return parts;
        })
        .join("");

      const rhrPts = hrDays
        .map((d, i) => (Number.isFinite(d.restingHeartRate) ? [padL + i * stepW + stepW / 2, yOf(d.restingHeartRate), d] : null))
        .filter(Boolean);
      const rhrPath =
        rhrPts.length >= 2
          ? `<path d="${rhrPts.map(([x, y], i) => `${i === 0 ? "M" : "L"}${x.toFixed(1)} ${y.toFixed(1)}`).join(" ")}" fill="none" stroke="#35d6be" stroke-width="2"></path>`
          : "";
      const rhrDots = rhrPts
        .map(
          ([x, y, d]) =>
            `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="3.4" fill="#35d6be" data-tip="${d.date} · 静息心率 ${d.restingHeartRate} bpm"></circle>`,
        )
        .join("");

      rhrBox.innerHTML = `
        <svg viewBox="0 0 ${w} ${h}" class="svg-full">
          ${[vMin, Math.round((vMin + vMax) / 2), vMax]
            .map(
              (v) => `
              <line x1="${padL}" y1="${yOf(v).toFixed(1)}" x2="${w - padR}" y2="${yOf(v).toFixed(1)}" class="chart-grid-line"></line>
              <text x="${padL - 5}" y="${(yOf(v) + 3.5).toFixed(1)}" text-anchor="end" class="chart-axis-text">${v}</text>`,
            )
            .join("")}
          ${capsules}
          ${rhrPath}
          ${rhrDots}
          <text x="${padL}" y="${h - 6}" class="chart-axis-text">${hrDays[0].date.slice(5)}</text>
          <text x="${w - padR}" y="${h - 6}" text-anchor="end" class="chart-axis-text">${hrDays.at(-1).date.slice(5)}</text>
        </svg>`;
    }
  }

  // 5. Chart D: Daily Steps × Sleep Duration Dual-Axis Chart
  const stepsBox = $("#steps-sleep-chart");
  if (stepsBox) {
    const actDays = dailyHealth.filter((d) => Number.isFinite(d.steps) && d.steps > 0).slice(-14);
    if (!actDays.length) {
      stepsBox.innerHTML = `<div class="chart-empty-state">暂无多日步数数据。<br/>同步 Steps 后将自动对照每日步数与当晚睡眠时长。</div>`;
    } else {
      const w = 340;
      const h = 210;
      const padL = 38;
      const padR = 26;
      const padT = 16;
      const padB = 26;
      const plotW = w - padL - padR;
      const plotH = h - padT - padB;

      const maxSteps = Math.max(4000, ...actDays.map((d) => d.steps));
      const maxSleep = 11;
      const stepW = plotW / Math.max(1, actDays.length);
      const barW = Math.max(6, Math.min(18, stepW * 0.56));
      const yStep = (v) => padT + plotH - (v / maxSteps) * plotH;
      const ySleep = (hv) => padT + plotH - (Math.min(maxSleep, hv) / maxSleep) * plotH;

      const bars = actDays
        .map((d, i) => {
          const x = padL + i * stepW + (stepW - barW) / 2;
          const bh = (d.steps / maxSteps) * plotH;
          const sDay = sleepByDate.get(d.date);
          const tip = `${d.date} · 步数 ${d.steps.toLocaleString()} 步${sDay ? ` · 当晚实睡 ${(sDay.asleepSec / 3600).toFixed(1)}h` : ""}`;
          return `<rect x="${x.toFixed(1)}" y="${(padT + plotH - bh).toFixed(1)}" width="${barW.toFixed(1)}" height="${bh.toFixed(1)}" rx="4" fill="rgba(53, 214, 190, 0.52)" data-tip="${escapeHtml(tip)}"></rect>`;
        })
        .join("");

      const sleepPts = actDays
        .map((d, i) => {
          const sDay = sleepByDate.get(d.date);
          return sDay ? [padL + i * stepW + stepW / 2, ySleep(sDay.asleepSec / 3600), d, sDay] : null;
        })
        .filter(Boolean);
      const sleepLine =
        sleepPts.length >= 2
          ? `<path d="${sleepPts.map(([x, y], i) => `${i === 0 ? "M" : "L"}${x.toFixed(1)} ${y.toFixed(1)}`).join(" ")}" fill="none" stroke="#54c7fc" stroke-width="2.2"></path>`
          : "";
      const sleepDots = sleepPts
        .map(
          ([x, y, d, sDay]) =>
            `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="3.4" fill="#74d6ff" data-tip="${d.date} · 实睡 ${(sDay.asleepSec / 3600).toFixed(1)}h"></circle>`,
        )
        .join("");

      stepsBox.innerHTML = `
        <svg viewBox="0 0 ${w} ${h}" class="svg-full">
          ${[0, Math.round(maxSteps / 2), maxSteps]
            .map(
              (v) => `
              <line x1="${padL}" y1="${yStep(v).toFixed(1)}" x2="${w - padR}" y2="${yStep(v).toFixed(1)}" class="chart-grid-line"></line>
              <text x="${padL - 5}" y="${(yStep(v) + 3.5).toFixed(1)}" text-anchor="end" class="chart-axis-text">${v >= 1000 ? `${(v / 1000).toFixed(1)}k` : v}</text>`,
            )
            .join("")}
          ${bars}
          ${sleepLine}
          ${sleepDots}
          <text x="${padL}" y="${h - 6}" class="chart-axis-text">${actDays[0].date.slice(5)}</text>
          <text x="${w - padR}" y="${h - 6}" text-anchor="end" class="chart-axis-text">${actDays.at(-1).date.slice(5)}</text>
        </svg>`;
    }
  }

  // 6. Chart E: Autonomic & Respiratory Vitals Band Cards (HRV / Respiratory Rate / SpO2)
  const vitalsBox = $("#vitals-trend-chart");
  if (vitalsBox) {
    const items = [
      {
        name: "心率变异性 HRV",
        val: rt.latestHrv?.value ?? comp.avgHrv7d,
        unit: "ms",
        ref: "参考 20–100 ms",
        pct: (v) => clamp(10, 100, (v / 100) * 100),
        color: "linear-gradient(90deg, #1f82f7, #35d6be)",
        note: Number.isFinite(comp.avgHrv7d) ? `7 日均值 ${comp.avgHrv7d} ms` : "待快捷指令同步 HRV",
      },
      {
        name: "夜间呼吸频率",
        val: rt.latestRespiratoryRate?.value ?? comp.avgResp7d,
        unit: "次/分",
        ref: "参考 12–18 次/分",
        pct: (v) => clamp(10, 100, ((v - 8) / 16) * 100),
        color: "linear-gradient(90deg, #54c7fc, #62dcfa)",
        note: Number.isFinite(comp.avgResp7d) ? `7 日均值 ${comp.avgResp7d} 次/分` : "待快捷指令同步 Respiratory Rate",
      },
      {
        name: "血氧饱和度 SpO₂",
        val: rt.latestBloodOxygen?.value ?? comp.avgSpo27d,
        unit: "%",
        ref: "参考 95–100%",
        pct: (v) => clamp(10, 100, ((v - 88) / 12) * 100),
        color: "linear-gradient(90deg, #35d6be, #74d6ff)",
        note: Number.isFinite(comp.avgSpo27d) ? `7 日均值 ${comp.avgSpo27d}%` : "待快捷指令同步 Blood Oxygen",
      },
    ];

    vitalsBox.innerHTML = `<div class="vitals-summary-list">${items
      .map((it) => {
        const hasVal = Number.isFinite(it.val);
        return `
          <div class="vital-band-card">
            <div class="vital-band-head">
              <span>${escapeHtml(it.name)}</span>
              <strong class="tabular">${hasVal ? `${it.val} ${it.unit}` : "--"}</strong>
            </div>
            <div class="vital-meter-track">
              <div class="vital-meter-fill" style="width:${hasVal ? it.pct(it.val).toFixed(0) : 0}%;background:${it.color}"></div>
            </div>
            <div class="vital-band-meta tabular">
              <span>${escapeHtml(it.note)}</span>
              <span>${escapeHtml(it.ref)}</span>
            </div>
          </div>`;
      })
      .join("")}</div>`;
  }
}

function renderDetailsView(rangeData) {
  $("#timezone-line").textContent = `访问者时区：${visitorTimeZone} · 所有者时区：${dashboard.settings.ownerTimeZone}`;
  renderDetailSummaryCards(rangeData);
  renderKpiGrid(rangeData);
  renderAnalysisStudio();
  renderBiometricsSuite(rangeData);
  renderArchitectureChart(rangeData);
  renderDriftChart(rangeData);
  renderRadarChart(rangeData);
  renderDensityChart(rangeData);
  renderWeekdayProfile(rangeData);
  renderActigram(rangeData);
  if (selectedTimelineDate) renderTimelineInspector(selectedTimelineDate);
  renderScatterAndEvents(rangeData);
}

/* ==========================================================================
   视图空间切换、交互事件与数据加载
   ========================================================================== */
function applyView(view, { updateHash = true, focusSection = null } = {}) {
  currentView = view === "details" ? "details" : "status";
  document.body.dataset.view = currentView;
  $("#status-stage").hidden = currentView !== "status";
  $("#details-view").hidden = currentView !== "details";

  if (updateHash) {
    const targetHash = currentView === "details" ? "#details" : "#status";
    if (location.hash !== targetHash) history.pushState(null, "", targetHash);
  }

  if (currentView === "details" && focusSection) {
    requestAnimationFrame(() => {
      const targetEl = document.getElementById(focusSection);
      if (targetEl && focusSection !== "overview") {
        targetEl.scrollIntoView({ behavior: "smooth", block: "start" });
      } else {
        window.scrollTo({ top: 0, behavior: "instant" });
      }
    });
  } else {
    window.scrollTo({ top: 0, behavior: "instant" });
    if (currentView === "status" && dashboard) {
      requestAnimationFrame(() => renderRecentScrubber(analyzeRange(30)));
    }
  }
}

function renderAll() {
  const homeRange = analyzeRange(30);
  const detailsRange = selectedRange === 30 ? homeRange : analyzeRange(selectedRange);
  renderHomeStage(homeRange);
  renderDetailsView(detailsRange);
}

let lastDashboardLoadAt = 0;

async function loadDashboard({ manual = false } = {}) {
  const btns = [$("#stage-refresh-button"), $("#refresh-button")].filter(Boolean);
  if (manual) {
    btns.forEach((b) => b.classList.add("is-spinning"));
  }
  try {
    const response = await fetch("/api/dashboard?days=90", { credentials: "same-origin" });
    if (!response.ok) throw new Error(`Dashboard API ${response.status}`);
    dashboard = await response.json();
    lastDashboardLoadAt = Date.now();
    $("#loading").hidden = true;
    $("#dashboard-view").hidden = false;
    renderAll();
    applyView(currentView, { updateHash: false });
  } finally {
    btns.forEach((b) => b.classList.remove("is-spinning"));
  }
}

/* Liquid Glass 微3D倾角、动态镜面高光与 Tooltip */
function bindGlassAndTooltips() {
  document.addEventListener(
    "pointermove",
    (e) => {
      const card = e.target.closest(".interactive-card");
      if (card) {
        const rect = card.getBoundingClientRect();
        const x = e.clientX - rect.left;
        const y = e.clientY - rect.top;
        const rx = ((0.5 - y / Math.max(1, rect.height)) * 5.2).toFixed(2);
        const ry = ((x / Math.max(1, rect.width) - 0.5) * 5.2).toFixed(2);
        card.style.setProperty("--mx", `${x.toFixed(0)}px`);
        card.style.setProperty("--my", `${y.toFixed(0)}px`);
        card.style.setProperty("--rx", `${rx}deg`);
        card.style.setProperty("--ry", `${ry}deg`);
      }
      const tip = $("#tooltip");
      if (tip && !tip.hidden) {
        tip.style.left = `${Math.min(window.innerWidth - 300, e.clientX + 14)}px`;
        tip.style.top = `${Math.max(12, e.clientY - 40)}px`;
      }
    },
    { passive: true },
  );

  document.querySelectorAll(".interactive-card").forEach((card) => {
    card.addEventListener("pointerleave", () => {
      card.style.setProperty("--rx", "0deg");
      card.style.setProperty("--ry", "0deg");
    });
  });

  document.addEventListener("pointerover", (e) => {
    const target = e.target.closest("[data-tip]");
    const tip = $("#tooltip");
    if (!target || !tip) return;
    tip.textContent = target.dataset.tip;
    tip.hidden = false;
  });

  document.addEventListener("pointerout", (e) => {
    const tip = $("#tooltip");
    if (tip && e.target.closest("[data-tip]")) tip.hidden = true;
  });
}

/* 隐藏式自然导航：点击主页评分圆环 / 状态标题 / 时间轴直达对应看板模块 */
const SECTION_MAP = {
  overview: "overview",
  score: "section-score",
  stages: "section-stages",
  circadian: "section-circadian",
  timeline: "section-timeline",
};

document.querySelectorAll("[data-open-details]").forEach((el) => {
  const trigger = (e) => {
    e.stopPropagation();
    const key = el.dataset.openDetails;
    applyView("details", { focusSection: SECTION_MAP[key] || "overview" });
  };
  el.addEventListener("click", trigger);
  el.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      trigger(e);
    }
  });
});

function toggleReasonsPopover(forceState = null) {
  const popover = $("#reasons-popover");
  const btn = $("#reasons-toggle");
  if (!popover || !btn) return;
  const nextOpen = forceState !== null ? forceState : popover.hidden;
  popover.hidden = !nextOpen;
  btn.setAttribute("aria-expanded", String(nextOpen));
}

$("#reasons-toggle")?.addEventListener("click", (e) => {
  e.stopPropagation();
  toggleReasonsPopover();
});

document.addEventListener("click", (e) => {
  const popover = $("#reasons-popover");
  if (popover && !popover.hidden && !e.target.closest(".room-overlay-tl")) {
    toggleReasonsPopover(false);
  }
});

$("#bedroom-canvas")?.addEventListener("click", () => {
  bedroom.cycleAction();
});

$("#lamp-toggle-button")?.addEventListener("click", () => {
  const isOn = bedroom.toggleNightLamp();
  $("#lamp-toggle-button")?.setAttribute("aria-pressed", String(isOn));
});

$("#back-to-stage-button")?.addEventListener("click", () => applyView("status"));
window.addEventListener("hashchange", () => {
  applyView(location.hash === "#details" ? "details" : "status", { updateHash: false });
});

document.querySelectorAll("[data-scrub-hours]").forEach((btn) => {
  btn.addEventListener("click", () => {
    scrubWindowHours = Number(btn.dataset.scrubHours);
    document
      .querySelectorAll("[data-scrub-hours]")
      .forEach((b) => b.classList.toggle("active", b === btn));
    if (dashboard) renderRecentScrubber(analyzeRange(30), { preserveScroll: true });
  });
});

document.querySelectorAll("[data-range]").forEach((btn) => {
  btn.addEventListener("click", () => {
    selectedRange = Number(btn.dataset.range);
    document.querySelectorAll("[data-range]").forEach((b) => b.classList.toggle("active", b === btn));
    if (dashboard) renderDetailsView(analyzeRange(selectedRange));
  });
});

document.querySelectorAll("[data-analysis]").forEach((btn) => {
  btn.addEventListener("click", () => {
    selectedAnalysis = btn.dataset.analysis;
    selectedAiTab = 0;
    document
      .querySelectorAll("[data-analysis]")
      .forEach((b) => b.classList.toggle("active", b === btn));
    if (dashboard) renderAnalysisStudio();
  });
});

$("#timeline")?.addEventListener("click", (e) => {
  const row = e.target.closest(".timeline-row");
  if (!row) return;
  selectedTimelineDate = row.dataset.date;
  document.querySelectorAll(".timeline-row").forEach((el) => el.classList.toggle("is-selected", el === row));
  renderTimelineInspector(selectedTimelineDate);
});

$("#stage-refresh-button")?.addEventListener("click", () => loadDashboard({ manual: true }).catch(showError));
$("#refresh-button")?.addEventListener("click", () => loadDashboard({ manual: true }).catch(showError));

$("#event-setup-button")?.addEventListener("click", async () => {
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
    box.innerHTML = `<p class="widget-subnote">获取配置失败，请确认登录态。</p>`;
    return;
  }
  const setup = await response.json();
  const sampleBody = JSON.stringify({
    sleep: "2026-12-01T23:30:00-08:00|2026-12-02T07:10:00-08:00|Core",
    health: "heart_rate|2026-12-02T19:30:00-08:00|2026-12-02T19:30:00-08:00|68|bpm\nsteps|2026-12-02T19:00:00-08:00|2026-12-02T19:30:00-08:00|420|count",
  });
  const rows = [
    ["Sleep 样本同步接口 (POST)", setup.shortcutEndpoint],
    ["全量健康数据接口 (POST)", setup.healthEndpoint || `${location.origin}/api/ingest/health`],
    ["Authorization Header", setup.authorization],
    ["请求体 JSON 示例", sampleBody],
    ["睡/醒事件接口 (可选 POST)", setup.endpoint],
    ["Muse 读取睡眠+健康数据 (GET)", setup.museContextEndpoint || `${location.origin}/api/ingest/muse/context`],
    ["Muse 写回 AI 分析 (POST)", setup.musePublishEndpoint || `${location.origin}/api/ingest/muse/publish`],
  ];
  box.innerHTML = rows
    .map(
      ([label, val], idx) => `
      <div class="setup-row">
        <div class="setup-row-head">
          <span>${escapeHtml(label)}</span>
          <button type="button" class="copy-btn" data-copy-idx="${idx}">复制</button>
        </div>
        <pre class="setup-code" id="setup-val-${idx}">${escapeHtml(val)}</pre>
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
        }, 1500);
      } catch {
        copyBtn.textContent = "手动复制";
      }
    });
  });
});

window.addEventListener(
  "resize",
  () => {
    if (dashboard && currentView === "status") {
      renderRecentScrubber(analyzeRange(30), { preserveScroll: true });
    }
  },
  { passive: true },
);

function showError(error) {
  $("#loading").hidden = false;
  $("#loading-text").textContent = `加载失败：${error.message}`;
}

bindGlassAndTooltips();
initScrubberInteractions();
loadDashboard().catch(showError);
setInterval(updateLiveClock, 15000);
setInterval(() => {
  if (dashboard && document.visibilityState === "visible") {
    loadDashboard().catch(() => {});
  }
}, 5 * 60 * 1000);
document.addEventListener("visibilitychange", () => {
  if (
    document.visibilityState === "visible" &&
    dashboard &&
    Date.now() - lastDashboardLoadAt >= 5 * 60 * 1000
  ) {
    loadDashboard().catch(() => {});
  }
});
