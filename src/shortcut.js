import { isValidTimeZone, parseLocalDateTime } from "./time.js";

const STAGE_ALIASES = [
  ["core", ["core", "asleep core", "核心", "核心睡眠", "浅睡"]],
  ["deep", ["deep", "asleep deep", "深睡", "深度睡眠"]],
  ["rem", ["rem", "asleep rem", "快速眼动", "快速眼动睡眠"]],
  ["awake", ["awake", "清醒", "醒着"]],
  ["inBed", ["in bed", "inbed", "卧床", "在床上"]],
  ["unspecified", ["asleep", "asleep unspecified", "睡眠", "未指定", "睡着"]],
];

// Priority when multiple Apple Health sources write overlapping samples for the same minute.
// Specific stages beat coarse "Asleep (unspecified)", and explicit "Awake" prevents double-counting.
const STAGE_PRIORITY = {
  awake: 5,
  deep: 4,
  rem: 3,
  core: 2,
  unspecified: 1,
};

export function normalizeStage(value) {
  const text = String(value || "").trim().toLowerCase();
  for (const [stage, aliases] of STAGE_ALIASES) {
    if (aliases.includes(text)) return stage;
  }
  return null;
}

export function parseShortcutTimestamp(value, fallbackTimeZone = null) {
  const text = String(value || "").trim();
  if (!text) return null;

  const hasExplicitZone = /(?:Z|[+-]\d{2}:?\d{2}|GMT|UTC)$/i.test(text);
  if (hasExplicitZone) {
    // Normalize "YYYY-MM-DD HH:mm:ss+0800" variants to ISO 8601.
    const normalized = text
      .replace(/^(\d{4}-\d{2}-\d{2})\s+(\d{2}:\d{2})/, "$1T$2")
      .replace(/([+-]\d{2})(\d{2})$/, "$1:$2");
    const parsed = Date.parse(normalized);
    return Number.isFinite(parsed) ? Math.floor(parsed / 1000) : null;
  }

  if (isValidTimeZone(fallbackTimeZone)) {
    const localDate = parseLocalDateTime(text, fallbackTimeZone);
    if (localDate) return Math.floor(localDate.getTime() / 1000);
  }

  const parsed = Date.parse(text);
  return Number.isFinite(parsed) ? Math.floor(parsed / 1000) : null;
}

export function parseShortcutSleep(text, { fallbackTimeZone = null } = {}) {
  const seen = new Set();
  const samples = [];
  for (const line of String(text || "").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const parts = trimmed.split("|").map((part) => part.trim());
    if (parts.length < 3) continue;
    const startUtc = parseShortcutTimestamp(parts[0], fallbackTimeZone);
    const endUtc = parseShortcutTimestamp(parts[1], fallbackTimeZone);
    const stage = normalizeStage(parts[2]);
    if (!Number.isFinite(startUtc) || !Number.isFinite(endUtc) || endUtc <= startUtc || !stage) {
      continue;
    }
    if (endUtc - startUtc > 24 * 3600) continue;
    const key = `${startUtc}:${endUtc}:${stage}`;
    if (seen.has(key)) continue;
    seen.add(key);
    samples.push({ startUtc, endUtc, stage });
  }
  return samples.sort((a, b) => a.startUtc - b.startUtc || a.endUtc - b.endUtc);
}

function mergeIntervals(intervals) {
  if (!intervals.length) return [];
  const sorted = [...intervals].sort((a, b) => a.startUtc - b.startUtc || a.endUtc - b.endUtc);
  const merged = [{ startUtc: sorted[0].startUtc, endUtc: sorted[0].endUtc }];
  for (let i = 1; i < sorted.length; i += 1) {
    const current = merged[merged.length - 1];
    if (sorted[i].startUtc <= current.endUtc) {
      current.endUtc = Math.max(current.endUtc, sorted[i].endUtc);
    } else {
      merged.push({ startUtc: sorted[i].startUtc, endUtc: sorted[i].endUtc });
    }
  }
  return merged;
}

function unionDuration(intervals) {
  return mergeIntervals(intervals).reduce((sum, item) => sum + (item.endUtc - item.startUtc), 0);
}

function resolveGroupSegments(samples) {
  const points = [
    ...new Set(samples.flatMap((sample) => [sample.startUtc, sample.endUtc])),
  ].sort((a, b) => a - b);
  const segments = [];
  for (let i = 0; i < points.length - 1; i += 1) {
    const startUtc = points[i];
    const endUtc = points[i + 1];
    if (endUtc <= startUtc) continue;
    let bestStage = null;
    let bestPriority = 0;
    for (const sample of samples) {
      if (sample.startUtc <= startUtc && sample.endUtc >= endUtc) {
        const priority = STAGE_PRIORITY[sample.stage] || 0;
        if (priority > bestPriority) {
          bestPriority = priority;
          bestStage = sample.stage;
        }
      }
    }
    if (!bestStage) continue;
    const prev = segments[segments.length - 1];
    if (prev && prev.stage === bestStage && prev.endUtc === startUtc) {
      prev.endUtc = endUtc;
    } else {
      segments.push({ startUtc, endUtc, stage: bestStage });
    }
  }
  return segments;
}

export function aggregateShortcutSessions(samples, { gapSeconds = 1800, sourceTimezone = null } = {}) {
  const sleepSamples = [];
  const inBedSamples = [];
  for (const sample of samples) {
    if (sample.stage === "inBed") inBedSamples.push(sample);
    else if (STAGE_PRIORITY[sample.stage]) sleepSamples.push(sample);
  }

  sleepSamples.sort((a, b) => a.startUtc - b.startUtc || a.endUtc - b.endUtc);

  const groups = [];
  for (const sample of sleepSamples) {
    const current = groups.at(-1);
    if (!current || sample.startUtc - current.endUtc > gapSeconds) {
      groups.push({ startUtc: sample.startUtc, endUtc: sample.endUtc, samples: [sample] });
    } else {
      current.endUtc = Math.max(current.endUtc, sample.endUtc);
      current.samples.push(sample);
    }
  }

  const prelimSessions = groups
    .map((group) => {
      const segments = resolveGroupSegments(group.samples);
      const asleepSegments = segments.filter((seg) => seg.stage !== "awake");
      if (!asleepSegments.length) return null;

      const sessionStart = asleepSegments[0].startUtc;
      const sessionEnd = asleepSegments[asleepSegments.length - 1].endUtc;

      const sums = { core: 0, deep: 0, rem: 0, awake: 0, unspecified: 0 };
      const clampedSegments = [];
      let awakenings = 0;
      for (const seg of segments) {
        const clampedStart = Math.max(seg.startUtc, sessionStart);
        const clampedEnd = Math.min(seg.endUtc, sessionEnd);
        if (clampedEnd <= clampedStart) continue;
        sums[seg.stage] += clampedEnd - clampedStart;
        if (seg.stage === "awake") awakenings += 1;
        clampedSegments.push([clampedStart, clampedEnd, seg.stage]);
      }

      const asleepSec = sums.core + sums.deep + sums.rem + sums.unspecified;
      if (asleepSec <= 0) return null;

      return {
        startUtc: sessionStart,
        endUtc: sessionEnd,
        sums,
        asleepSec,
        awakenings,
        sampleCount: group.samples.length,
        segments: clampedSegments,
      };
    })
    .filter(Boolean);

  return prelimSessions.map((item, index) => {
    const prevEnd = index > 0 ? prelimSessions[index - 1].endUtc : -Infinity;
    const nextStart = index + 1 < prelimSessions.length ? prelimSessions[index + 1].startUtc : Infinity;
    const minBound = Number.isFinite(prevEnd) ? Math.floor((prevEnd + item.startUtc) / 2) : -Infinity;
    const maxBound = Number.isFinite(nextStart) ? Math.ceil((item.endUtc + nextStart) / 2) : Infinity;

    const overlappingInBed = inBedSamples
      .filter((sample) => sample.startUtc < item.endUtc && sample.endUtc > item.startUtc)
      .map((sample) => ({
        startUtc: Math.max(sample.startUtc, minBound),
        endUtc: Math.min(sample.endUtc, maxBound),
      }))
      .filter((sample) => sample.endUtc > sample.startUtc);

    const span = item.endUtc - item.startUtc;
    const inBedUnionSec = unionDuration(overlappingInBed);
    const inBedSec = inBedUnionSec > 0 ? Math.max(inBedUnionSec, item.asleepSec) : span;
    const efficiency =
      inBedSec > 0 ? Math.round(Math.min(100, (item.asleepSec / inBedSec) * 100) * 10) / 10 : null;

    return {
      id: `shortcut-${item.startUtc}-${item.endUtc}`,
      startUtc: item.startUtc,
      endUtc: item.endUtc,
      sourceTimezone,
      asleepSec: item.asleepSec,
      inBedSec,
      coreSec: item.sums.core,
      deepSec: item.sums.deep,
      remSec: item.sums.rem,
      awakeSec: item.sums.awake,
      unspecifiedSec: item.sums.unspecified,
      efficiency,
      qualityScore: null,
      awakenings: item.awakenings,
      rawJson: JSON.stringify({
        source: "shortcuts",
        sampleCount: item.sampleCount,
        segments: item.segments.slice(0, 240),
      }),
    };
  });
}
