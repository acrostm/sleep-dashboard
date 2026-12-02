import {
  circularMeanMinutes,
  circularStdMinutes,
  formatClockMinutes,
  minutesOfDayInTimeZone,
  sleepDateKeyForInstant,
} from "./time.js";

function round(value, digits = 2) {
  if (!Number.isFinite(value)) return null;
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

export function groupSleepDays(sessions, timeZone) {
  const groups = new Map();
  for (const session of sessions) {
    const start = new Date(session.startUtc * 1000);
    const key = sleepDateKeyForInstant(start, timeZone);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(session);
  }
  return [...groups.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, daySessions]) => {
      const sorted = [...daySessions].sort((a, b) => a.startUtc - b.startUtc);
      const main = [...sorted].sort((a, b) => b.asleepSec - a.asleepSec)[0];
      return {
        date,
        sessions: sorted,
        main,
        asleepSec: sorted.reduce((sum, session) => sum + (session.asleepSec || 0), 0),
        inBedSec: sorted.reduce((sum, session) => sum + (session.inBedSec || 0), 0),
      };
    });
}

export function summarizeSleepDays(days, { targetMinutes = 480, timeZone = "UTC" } = {}) {
  const withData = days.filter((day) => day.asleepSec > 0);
  if (!withData.length) {
    return {
      daysRequested: days.length,
      daysWithData: 0,
      coverageRatio: 0,
    };
  }

  const totalAsleepSec = withData.reduce((sum, day) => sum + day.asleepSec, 0);
  const totalInBedSec = withData.reduce((sum, day) => sum + day.inBedSec, 0);
  const stageTotals = { coreSec: 0, deepSec: 0, remSec: 0, awakeSec: 0, unspecifiedSec: 0 };
  let efficiencyTotal = 0;
  let efficiencyCount = 0;
  let qualityTotal = 0;
  let qualityCount = 0;
  let sessionCount = 0;

  for (const day of withData) {
    for (const session of day.sessions) {
      sessionCount += 1;
      for (const key of Object.keys(stageTotals)) stageTotals[key] += session[key] || 0;
      if (Number.isFinite(session.efficiency)) {
        efficiencyTotal += session.efficiency;
        efficiencyCount += 1;
      }
      if (Number.isFinite(session.qualityScore)) {
        qualityTotal += session.qualityScore;
        qualityCount += 1;
      }
    }
  }

  const onsetMinutes = withData.map((day) =>
    minutesOfDayInTimeZone(new Date(day.main.startUtc * 1000), timeZone),
  );
  const wakeMinutes = withData.map((day) =>
    minutesOfDayInTimeZone(new Date(day.main.endUtc * 1000), timeZone),
  );
  const onsetMean = circularMeanMinutes(onsetMinutes);
  const wakeMean = circularMeanMinutes(wakeMinutes);
  const onsetStd = circularStdMinutes(onsetMinutes);
  const durationsHours = withData.map((day) => day.asleepSec / 3600);
  const sleepDebtHours = withData.reduce(
    (sum, day) => sum + Math.max(0, targetMinutes - day.asleepSec / 60) / 60,
    0,
  );

  return {
    daysRequested: days.length,
    daysWithData: withData.length,
    coverageRatio: round(withData.length / Math.max(days.length, 1), 3),
    totalAsleepHours: round(totalAsleepSec / 3600),
    averageAsleepHours: round(totalAsleepSec / 3600 / withData.length),
    averageInBedHours: round(totalInBedSec / 3600 / withData.length),
    minAsleepHours: round(Math.min(...durationsHours)),
    maxAsleepHours: round(Math.max(...durationsHours)),
    averageEfficiency: efficiencyCount ? round(efficiencyTotal / efficiencyCount, 1) : null,
    averageQualityScore: qualityCount ? round(qualityTotal / qualityCount, 1) : null,
    averageSessionsPerDay: round(sessionCount / withData.length),
    averageOnset: formatClockMinutes(onsetMean),
    averageWake: formatClockMinutes(wakeMean),
    onsetStdMinutes: onsetStd === null ? null : round(onsetStd, 0),
    sleepDebtHours: round(sleepDebtHours),
    targetHours: round(targetMinutes / 60),
    stageShare: {
      core: totalAsleepSec ? round(stageTotals.coreSec / totalAsleepSec, 3) : null,
      deep: totalAsleepSec ? round(stageTotals.deepSec / totalAsleepSec, 3) : null,
      rem: totalAsleepSec ? round(stageTotals.remSec / totalAsleepSec, 3) : null,
      unspecified: totalAsleepSec ? round(stageTotals.unspecifiedSec / totalAsleepSec, 3) : null,
    },
    daily: withData.map((day) => ({
      date: day.date,
      asleepHours: round(day.asleepSec / 3600),
      sessions: day.sessions.length,
      mainOnset: formatClockMinutes(
        minutesOfDayInTimeZone(new Date(day.main.startUtc * 1000), timeZone),
      ),
      mainWake: formatClockMinutes(
        minutesOfDayInTimeZone(new Date(day.main.endUtc * 1000), timeZone),
      ),
    })),
  };
}

export function habitualSleepWindow(sessions, timeZone) {
  const days = groupSleepDays(sessions, timeZone).filter((day) => day.asleepSec > 0);
  const recent = days.slice(-30);
  if (!recent.length) return null;
  const onsetMean = circularMeanMinutes(
    recent.map((day) => minutesOfDayInTimeZone(new Date(day.main.startUtc * 1000), timeZone)),
  );
  const wakeMean = circularMeanMinutes(
    recent.map((day) => minutesOfDayInTimeZone(new Date(day.main.endUtc * 1000), timeZone)),
  );
  if (onsetMean === null || wakeMean === null) return null;
  return {
    onsetMean,
    wakeMean,
    start: onsetMean - 60,
    end: wakeMean + 60,
    sampleDays: recent.length,
  };
}
