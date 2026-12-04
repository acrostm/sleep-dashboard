import { dateKeyInTimeZone, parseLocalDateTime } from "./time.js";

const METRIC_ALIASES = new Map([
  ["heart_rate", "heart_rate"],
  ["heart rate", "heart_rate"],
  ["heartrate", "heart_rate"],
  ["hr", "heart_rate"],
  ["心率", "heart_rate"],
  ["resting_heart_rate", "resting_heart_rate"],
  ["resting heart rate", "resting_heart_rate"],
  ["rhr", "resting_heart_rate"],
  ["静息心率", "resting_heart_rate"],
  ["hrv", "hrv"],
  ["heart_rate_variability", "hrv"],
  ["heart rate variability", "hrv"],
  ["heart rate variability sdnn", "hrv"],
  ["sdnn", "hrv"],
  ["心率变异性", "hrv"],
  ["steps", "steps"],
  ["step_count", "steps"],
  ["step count", "steps"],
  ["步数", "steps"],
  ["active_energy", "active_energy"],
  ["active energy", "active_energy"],
  ["active_calories", "active_energy"],
  ["活动能量", "active_energy"],
  ["动态能量", "active_energy"],
  ["basal_energy", "basal_energy"],
  ["resting_energy", "basal_energy"],
  ["静息能量", "basal_energy"],
  ["respiratory_rate", "respiratory_rate"],
  ["respiratory rate", "respiratory_rate"],
  ["呼吸频率", "respiratory_rate"],
  ["呼吸速率", "respiratory_rate"],
  ["blood_oxygen", "blood_oxygen"],
  ["blood oxygen", "blood_oxygen"],
  ["oxygen_saturation", "blood_oxygen"],
  ["spo2", "blood_oxygen"],
  ["血氧", "blood_oxygen"],
  ["血氧饱和度", "blood_oxygen"],
  ["wrist_temperature", "wrist_temperature"],
  ["sleeping_wrist_temperature", "wrist_temperature"],
  ["手腕温度", "wrist_temperature"],
  ["body_temperature", "body_temperature"],
  ["体温", "body_temperature"],
  ["workout", "workout"],
  ["workouts", "workout"],
  ["exercise", "workout"],
  ["exercise_time", "workout"],
  ["锻炼", "workout"],
  ["体能训练", "workout"],
  ["stand_hours", "stand_hours"],
  ["stand", "stand_hours"],
  ["站立", "stand_hours"],
  ["mindful_minutes", "mindful_minutes"],
  ["mindfulness", "mindful_minutes"],
  ["正念", "mindful_minutes"],
]);

export function normalizeMetricType(raw) {
  const cleaned = String(raw || "")
    .trim()
    .toLowerCase();
  if (!cleaned) return null;
  if (METRIC_ALIASES.has(cleaned)) return METRIC_ALIASES.get(cleaned);
  const snake = cleaned
    .replace(/[^a-z0-9\u4e00-\u9fa5]+/g, "_")
    .replace(/^_+|_+$/g, "");
  return METRIC_ALIASES.get(snake) || snake.slice(0, 64) || null;
}

function parseTimestampUtc(value, fallbackTimeZone = "UTC") {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value === "number" && Number.isFinite(value)) {
    return Math.floor(value > 1e11 ? value / 1000 : value);
  }
  const text = String(value).trim();
  if (!text) return null;
  if (/^\d{10,13}$/.test(text)) {
    const n = Number(text);
    return Math.floor(n > 1e11 ? n / 1000 : n);
  }
  if (/[zZ]$|[+-]\d{2}:?\d{2}$/.test(text)) {
    const ms = Date.parse(text);
    return Number.isFinite(ms) ? Math.floor(ms / 1000) : null;
  }
  const local = parseLocalDateTime(text, fallbackTimeZone);
  if (local) return Math.floor(local.getTime() / 1000);
  const ms = Date.parse(text);
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : null;
}

const POSITIVE_VITALS = new Set([
  "heart_rate",
  "resting_heart_rate",
  "hrv",
  "respiratory_rate",
  "blood_oxygen",
  "wrist_temperature",
  "body_temperature",
]);

const RESERVED_PAYLOAD_KEYS = new Set([
  "sleep",
  "samplestext",
  "ownertimezone",
  "health",
  "healthsamples",
  "metrics",
  "samples",
  "items",
  "text",
]);

const UNIT_NUMBER_RE =
  /^\s*([+-]?\d+(?:\.\d+)?)\s*(?:%|bpm|ms|count|counts|steps|kcal|cal|kj|min|mins|minutes|sec|s|breaths?\/min|count\/min|次\/分|度|deg[cf]|°?[cf])?\s*$/i;

function parseMetricNumber(rawValue) {
  if (typeof rawValue === "number") return Number.isFinite(rawValue) ? rawValue : null;
  if (rawValue === null || rawValue === undefined) return null;
  const direct = Number(rawValue);
  if (Number.isFinite(direct)) return direct;
  const match = UNIT_NUMBER_RE.exec(String(rawValue));
  if (!match) return null;
  const parsed = Number(match[1]);
  return Number.isFinite(parsed) ? parsed : null;
}

function sanitizeMetricValue(metricType, rawValue) {
  let value = parseMetricNumber(rawValue);
  if (!Number.isFinite(value)) return null;
  if (metricType === "blood_oxygen" && value > 0 && value <= 1) {
    value *= 100;
  }
  if (POSITIVE_VITALS.has(metricType) && value <= 0) return null;
  if (metricType === "heart_rate" && (value < 25 || value > 220)) return null;
  if (metricType === "resting_heart_rate" && (value < 25 || value > 160)) return null;
  if (metricType === "hrv" && (value < 2 || value > 300)) return null;
  if (metricType === "respiratory_rate" && (value < 5 || value > 50)) return null;
  if (metricType === "blood_oxygen" && (value < 50 || value > 100)) return null;
  if (metricType === "wrist_temperature" && (value < -5 || value > 45)) return null;
  return value;
}

function normalizeSample(item, fallbackTimeZone) {
  if (!item || typeof item !== "object") return null;
  const metricType = normalizeMetricType(item.metricType ?? item.type ?? item.metric ?? item.name);
  if (!metricType) return null;

  const tz = item.timezone || item.sourceTimezone || fallbackTimeZone || "UTC";
  const startUtc = parseTimestampUtc(item.startUtc ?? item.start ?? item.date ?? item.timestamp, tz);
  const endRaw = item.endUtc ?? item.end;
  const endUtc = endRaw ? parseTimestampUtc(endRaw, tz) : startUtc;
  const value = sanitizeMetricValue(metricType, item.value ?? item.val ?? item.quantity);

  if (!startUtc || !endUtc || endUtc < startUtc || value === null) return null;

  return {
    id: `${metricType}:${startUtc}:${endUtc}`,
    metricType,
    startUtc,
    endUtc,
    value,
    unit: item.unit ? String(item.unit).trim().slice(0, 32) : null,
    source: item.source ? String(item.source).trim().slice(0, 80) : "shortcuts",
    sourceTimezone: tz ? String(tz).slice(0, 80) : null,
    rawJson: JSON.stringify(item).slice(0, 1500),
  };
}

export function parseHealthIngest(payload, { fallbackTimeZone = "UTC" } = {}) {
  const dedup = new Map();

  const pushItem = (item) => {
    const norm = normalizeSample(item, fallbackTimeZone);
    if (norm) dedup.set(norm.id, norm);
  };

  const parseLines = (text, defaultMetricType = null) => {
    for (const rawLine of String(text || "").split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line) continue;
      const parts = line.split("|").map((p) => p.trim());
      if (defaultMetricType) {
        // Supports both `start|end|value|unit?` and `type|start|end|value|unit?`
        const firstIsKnownMetric = parts.length >= 4 && normalizeMetricType(parts[0]) && Number.isNaN(Date.parse(parts[0]));
        if (!firstIsKnownMetric) {
          if (parts.length === 2) {
            pushItem({ type: defaultMetricType, start: parts[0], end: parts[0], value: parts[1] });
          } else if (parts.length >= 3) {
            pushItem({
              type: defaultMetricType,
              start: parts[0],
              end: parts[1] || parts[0],
              value: parts[2],
              unit: parts[3] || null,
              source: parts[4] || "shortcuts",
            });
          }
          continue;
        }
      }
      if (parts.length === 3) {
        // type|timestamp|value
        pushItem({ type: parts[0], start: parts[1], end: parts[1], value: parts[2] });
      } else if (parts.length >= 4) {
        // type|start|end|value|unit?|source?
        pushItem({
          type: parts[0],
          start: parts[1],
          end: parts[2] || parts[1],
          value: parts[3],
          unit: parts[4] || null,
          source: parts[5] || "shortcuts",
        });
      }
    }
  };

  if (typeof payload === "string") {
    const trimmed = payload.trim();
    if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
      try {
        return parseHealthIngest(JSON.parse(trimmed), { fallbackTimeZone });
      } catch {}
    }
    parseLines(trimmed);
    return [...dedup.values()];
  }

  if (Array.isArray(payload)) {
    for (const item of payload) pushItem(item);
    return [...dedup.values()];
  }

  if (payload && typeof payload === "object") {
    const arr = payload.metrics || payload.samples || payload.items || payload.healthSamples;
    if (Array.isArray(arr)) {
      for (const item of arr) pushItem(item);
    }
    const text = payload.text ?? payload.health ?? payload.samplesText;
    if (typeof text === "string") {
      parseLines(text);
    }
    // Also support top-level per-metric fields like { heart_rate: "start|end|val|bpm", steps: "..." }
    for (const [key, val] of Object.entries(payload)) {
      if (RESERVED_PAYLOAD_KEYS.has(key.toLowerCase())) continue;
      const metricType = normalizeMetricType(key);
      if (!metricType) continue;
      if (typeof val === "string") {
        parseLines(val, metricType);
      } else if (Array.isArray(val)) {
        for (const item of val) {
          if (item && typeof item === "object") pushItem({ type: metricType, ...item });
        }
      }
    }
  }

  return [...dedup.values()];
}

function round(value, digits = 1) {
  if (!Number.isFinite(value)) return null;
  const f = 10 ** digits;
  return Math.round(value * f) / f;
}

export function summarizeHealthSignals(rawSamples, { now = new Date(), ownerTimeZone = "UTC" } = {}) {
  const samples = (rawSamples || [])
    .map((s) => {
      const value = sanitizeMetricValue(s.metricType, s.value);
      return value === null ? null : { ...s, value };
    })
    .filter(Boolean);

  if (!samples.length) {
    return {
      totalSamples: 0,
      availableTypes: [],
      realtime: null,
      dailyHealth: [],
    };
  }

  const nowSec = Math.floor(now.getTime() / 1000);
  const todayKey = dateKeyInTimeZone(now, ownerTimeZone);
  const availableTypes = [...new Set(samples.map((s) => s.metricType))].sort();

  const byType = new Map();
  for (const s of samples) {
    if (!byType.has(s.metricType)) byType.set(s.metricType, []);
    byType.get(s.metricType).push(s);
  }
  for (const list of byType.values()) {
    list.sort((a, b) => a.endUtc - b.endUtc);
  }

  const latestOf = (type) => {
    const item = byType.get(type)?.at(-1);
    if (!item) return null;
    return {
      value: round(item.value, 2),
      unit: item.unit,
      atUtc: new Date(item.endUtc * 1000).toISOString(),
      minutesAgo: Math.max(0, Math.round((nowSec - item.endUtc) / 60)),
    };
  };

  const sumSince = (type, sinceSec) =>
    (byType.get(type) || [])
      .filter((s) => s.endUtc >= sinceSec)
      .reduce((acc, s) => acc + s.value, 0);

  const hrRecent2h = (byType.get("heart_rate") || []).filter((s) => s.endUtc >= nowSec - 7200);
  const stepsToday = (byType.get("steps") || [])
    .filter((s) => dateKeyInTimeZone(new Date(s.startUtc * 1000), ownerTimeZone) === todayKey)
    .reduce((acc, s) => acc + s.value, 0);
  const activeEnergyToday = (byType.get("active_energy") || [])
    .filter((s) => dateKeyInTimeZone(new Date(s.startUtc * 1000), ownerTimeZone) === todayKey)
    .reduce((acc, s) => acc + s.value, 0);

  const realtime = {
    stepsLast1h: Math.round(sumSince("steps", nowSec - 3600)),
    stepsLast3h: Math.round(sumSince("steps", nowSec - 10800)),
    stepsToday: Math.round(stepsToday),
    activeEnergyToday: Math.round(activeEnergyToday),
    latestHeartRate: latestOf("heart_rate"),
    hrAvgLast2h: hrRecent2h.length
      ? round(hrRecent2h.reduce((a, b) => a + b.value, 0) / hrRecent2h.length, 1)
      : null,
    hrMinLast2h: hrRecent2h.length ? round(Math.min(...hrRecent2h.map((s) => s.value)), 1) : null,
    hrMaxLast2h: hrRecent2h.length ? round(Math.max(...hrRecent2h.map((s) => s.value)), 1) : null,
    latestRestingHr: latestOf("resting_heart_rate"),
    latestHrv: latestOf("hrv"),
    latestRespiratoryRate: latestOf("respiratory_rate"),
    latestBloodOxygen: latestOf("blood_oxygen"),
    latestWristTemp: latestOf("wrist_temperature"),
    lastWorkout: latestOf("workout"),
  };

  // Group daily physiological & activity summaries (up to 30 days)
  const dayMap = new Map();
  for (const s of samples) {
    const dayKey = dateKeyInTimeZone(new Date(s.startUtc * 1000), ownerTimeZone);
    if (!dayMap.has(dayKey)) dayMap.set(dayKey, {});
    const bucket = dayMap.get(dayKey);
    if (!bucket[s.metricType]) bucket[s.metricType] = [];
    bucket[s.metricType].push(s.value);
  }

  const avg = (arr, digits = 1) =>
    arr && arr.length ? round(arr.reduce((a, b) => a + b, 0) / arr.length, digits) : null;
  const sum = (arr, digits = 0) =>
    arr && arr.length ? round(arr.reduce((a, b) => a + b, 0), digits) : null;

  const dailyHealth = [...dayMap.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .slice(-30)
    .map(([date, b]) => ({
      date,
      steps: sum(b.steps, 0),
      activeEnergy: sum(b.active_energy, 0),
      avgHeartRate: avg(b.heart_rate, 1),
      minHeartRate: b.heart_rate?.length ? round(Math.min(...b.heart_rate), 1) : null,
      maxHeartRate: b.heart_rate?.length ? round(Math.max(...b.heart_rate), 1) : null,
      restingHeartRate: avg(b.resting_heart_rate, 1),
      avgHrv: avg(b.hrv, 1),
      respiratoryRate: avg(b.respiratory_rate, 1),
      bloodOxygen: avg(b.blood_oxygen, 1),
      workouts: b.workout?.length || 0,
    }));

  // 48h continuous heart rate series (evenly downsampled if > 140 points)
  const hr48hRaw = (byType.get("heart_rate") || []).filter((s) => s.endUtc >= nowSec - 48 * 3600);
  const stepStride = hr48hRaw.length > 140 ? Math.ceil(hr48hRaw.length / 140) : 1;
  const recentHeartRateSeries = hr48hRaw
    .filter((_, idx) => idx % stepStride === 0 || idx === hr48hRaw.length - 1)
    .map((s) => ({ t: s.endUtc, v: round(s.value, 1) }));

  // 48h hourly activity buckets (steps & active energy)
  const activityStartHour = Math.floor((nowSec - 48 * 3600) / 3600) * 3600;
  const hourBuckets = new Map();
  for (const type of ["steps", "active_energy"]) {
    for (const s of byType.get(type) || []) {
      if (s.endUtc < activityStartHour) continue;
      const bucketTs = Math.floor(s.startUtc / 3600) * 3600;
      if (!hourBuckets.has(bucketTs)) hourBuckets.set(bucketTs, { t: bucketTs, steps: 0, activeEnergy: 0 });
      const row = hourBuckets.get(bucketTs);
      if (type === "steps") row.steps += s.value;
      else row.activeEnergy += s.value;
    }
  }
  const hourlyActivitySeries = [...hourBuckets.values()]
    .sort((a, b) => a.t - b.t)
    .map((row) => ({
      t: row.t,
      steps: Math.round(row.steps),
      activeEnergy: Math.round(row.activeEnergy),
    }));

  // Derived 7-day physiological parameters & composite Readiness Index
  const last7 = dailyHealth.slice(-7);
  const meanField = (key, digits = 1) => {
    const vals = last7.map((d) => d[key]).filter((v) => Number.isFinite(v));
    return vals.length ? round(vals.reduce((a, b) => a + b, 0) / vals.length, digits) : null;
  };
  const avgHr7d = meanField("avgHeartRate", 1);
  const minHr7d = meanField("minHeartRate", 1);
  const avgRhr7d = meanField("restingHeartRate", 1);
  const avgHrv7d = meanField("avgHrv", 1);
  const avgResp7d = meanField("respiratoryRate", 1);
  const avgSpo27d = meanField("bloodOxygen", 1);
  const avgSteps7d = meanField("steps", 0);
  const avgActiveEnergy7d = meanField("activeEnergy", 0);

  // Cardiovascular Dip % = (avgHR - minHR) / avgHR * 100 (healthy nocturnal/rest dip is ~12-25%)
  const cardioDipPct =
    Number.isFinite(avgHr7d) && Number.isFinite(minHr7d) && avgHr7d > 0
      ? round(((avgHr7d - minHr7d) / avgHr7d) * 100, 1)
      : null;

  // Physiological Readiness Index (0-100) using only available signals (no penalty for unsynced metrics)
  const readinessParts = [];
  if (Number.isFinite(avgRhr7d)) {
    const rhrScore = Math.max(40, Math.min(100, 100 - Math.max(0, avgRhr7d - 55) * 1.4));
    readinessParts.push(rhrScore);
  }
  if (Number.isFinite(cardioDipPct)) {
    const dipScore = Math.max(45, Math.min(100, 100 - Math.abs(cardioDipPct - 18) * 2.2));
    readinessParts.push(dipScore);
  }
  if (Number.isFinite(avgHrv7d)) {
    const hrvScore = Math.max(45, Math.min(100, 50 + avgHrv7d * 0.72));
    readinessParts.push(hrvScore);
  }
  if (Number.isFinite(avgResp7d)) {
    const respScore = Math.max(55, Math.min(100, 100 - Math.abs(avgResp7d - 14.5) * 6));
    readinessParts.push(respScore);
  }
  if (Number.isFinite(avgSpo27d)) {
    const spo2Score = Math.max(50, Math.min(100, 60 + Math.max(0, avgSpo27d - 92) * 5.5));
    readinessParts.push(spo2Score);
  }
  const readinessIndex = readinessParts.length
    ? Math.round(readinessParts.reduce((a, b) => a + b, 0) / readinessParts.length)
    : null;

  const computed = {
    cardioDipPct,
    readinessIndex,
    avgHr7d,
    minHr7d,
    avgRhr7d,
    avgHrv7d,
    avgResp7d,
    avgSpo27d,
    avgSteps7d,
    avgActiveEnergy7d,
  };

  return {
    totalSamples: samples.length,
    availableTypes,
    realtime,
    computed,
    dailyHealth,
    recentHeartRateSeries,
    hourlyActivitySeries,
  };
}
