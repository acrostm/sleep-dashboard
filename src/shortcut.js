const STAGE_ALIASES = [
  ["core", ["core", "asleep core", "核心", "核心睡眠", "浅睡"]],
  ["deep", ["deep", "asleep deep", "深睡", "深度睡眠"]],
  ["rem", ["rem", "asleep rem", "快速眼动", "快速眼动睡眠"]],
  ["awake", ["awake", "清醒", "醒着"]],
  ["inBed", ["in bed", "inbed", "卧床", "在床上"]],
  ["unspecified", ["asleep", "asleep unspecified", "睡眠", "未指定", "睡着"]],
];

export function normalizeStage(value) {
  const text = String(value || "").trim().toLowerCase();
  for (const [stage, aliases] of STAGE_ALIASES) {
    if (aliases.includes(text)) return stage;
  }
  return null;
}

export function parseShortcutSleep(text) {
  const samples = [];
  for (const line of String(text || "").split(/\r?\n/)) {
    const parts = line.split("|").map((part) => part.trim());
    if (parts.length < 3) continue;
    const startUtc = Math.floor(Date.parse(parts[0]) / 1000);
    const endUtc = Math.floor(Date.parse(parts[1]) / 1000);
    const stage = normalizeStage(parts[2]);
    if (!Number.isFinite(startUtc) || !Number.isFinite(endUtc) || endUtc <= startUtc || !stage) continue;
    if (endUtc - startUtc > 24 * 3600) continue;
    samples.push({ startUtc, endUtc, stage });
  }
  return samples.sort((a, b) => a.startUtc - b.startUtc);
}

export function aggregateShortcutSessions(samples, { gapSeconds = 1800 } = {}) {
  const groups = [];
  for (const sample of samples) {
    const current = groups.at(-1);
    if (!current || sample.startUtc - current.endUtc > gapSeconds) {
      groups.push({ startUtc: sample.startUtc, endUtc: sample.endUtc, samples: [sample] });
    } else {
      current.endUtc = Math.max(current.endUtc, sample.endUtc);
      current.samples.push(sample);
    }
  }
  return groups
    .map((group) => {
      const sums = { core: 0, deep: 0, rem: 0, awake: 0, inBed: 0, unspecified: 0 };
      let awakenings = 0;
      for (const sample of group.samples) {
        sums[sample.stage] += sample.endUtc - sample.startUtc;
        if (sample.stage === "awake") awakenings += 1;
      }
      const asleepSec = sums.core + sums.deep + sums.rem + sums.unspecified;
      if (asleepSec <= 0) return null;
      const span = group.endUtc - group.startUtc;
      const inBedSec = sums.inBed > 0 ? sums.inBed : span;
      return {
        id: `shortcut-${group.startUtc}-${group.endUtc}`,
        startUtc: group.startUtc,
        endUtc: group.endUtc,
        sourceTimezone: null,
        asleepSec,
        inBedSec,
        coreSec: sums.core,
        deepSec: sums.deep,
        remSec: sums.rem,
        awakeSec: sums.awake,
        unspecifiedSec: sums.unspecified,
        efficiency: inBedSec > 0 ? Math.min(1, asleepSec / inBedSec) : null,
        qualityScore: null,
        awakenings,
        rawJson: JSON.stringify({ source: "shortcuts", sampleCount: group.samples.length }),
      };
    })
    .filter(Boolean);
}
