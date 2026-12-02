const DAY_MS = 24 * 60 * 60 * 1000;

export function isValidTimeZone(timeZone) {
  if (!timeZone || typeof timeZone !== "string") return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone }).format(new Date());
    return true;
  } catch {
    return false;
  }
}

export function partsInTimeZone(date, timeZone) {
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

export function dateKeyFromParts(parts) {
  return `${parts.year}-${String(parts.month).padStart(2, "0")}-${String(parts.day).padStart(2, "0")}`;
}

export function dateKeyInTimeZone(date, timeZone) {
  return dateKeyFromParts(partsInTimeZone(date, timeZone));
}

export function minutesOfDayInTimeZone(date, timeZone) {
  const parts = partsInTimeZone(date, timeZone);
  return parts.hour * 60 + parts.minute + parts.second / 60;
}

export function addDaysToDateKey(dateKey, days) {
  const [year, month, day] = dateKey.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day) + days * DAY_MS);
  return date.toISOString().slice(0, 10);
}

export function timeZoneOffsetMs(date, timeZone) {
  const parts = partsInTimeZone(date, timeZone);
  const asUtc = Date.UTC(
    parts.year,
    parts.month - 1,
    parts.day,
    parts.hour,
    parts.minute,
    parts.second,
  );
  return asUtc - Math.floor(date.getTime() / 1000) * 1000;
}

export function zonedTimeToUtc(parts, timeZone) {
  const guess = Date.UTC(
    parts.year,
    parts.month - 1,
    parts.day,
    parts.hour || 0,
    parts.minute || 0,
    parts.second || 0,
  );
  let utc = guess - timeZoneOffsetMs(new Date(guess), timeZone);
  // Re-check once around DST transitions.
  utc = guess - timeZoneOffsetMs(new Date(utc), timeZone);
  return new Date(utc);
}

export function parseLocalDateTime(value, timeZone) {
  const match = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?$/.exec(value || "");
  if (!match) return null;
  const [, year, month, day, hour, minute, second] = match;
  return zonedTimeToUtc(
    {
      year: Number(year),
      month: Number(month),
      day: Number(day),
      hour: Number(hour),
      minute: Number(minute),
      second: Number(second || 0),
    },
    timeZone,
  );
}

export function sleepDateKeyForInstant(date, timeZone) {
  const parts = partsInTimeZone(date, timeZone);
  const key = dateKeyFromParts(parts);
  return parts.hour < 12 ? addDaysToDateKey(key, -1) : key;
}

export function noonUtcForDateKey(dateKey, timeZone) {
  const [year, month, day] = dateKey.split("-").map(Number);
  return zonedTimeToUtc({ year, month, day, hour: 12, minute: 0, second: 0 }, timeZone);
}

export function latestCompleteSleepDateKey(now, timeZone) {
  const parts = partsInTimeZone(now, timeZone);
  const today = dateKeyFromParts(parts);
  return addDaysToDateKey(today, parts.hour >= 12 ? -1 : -2);
}

export function circularMeanMinutes(values) {
  const clean = values.filter((value) => Number.isFinite(value));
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

export function circularStdMinutes(values) {
  const mean = circularMeanMinutes(values);
  const clean = values.filter((value) => Number.isFinite(value));
  if (mean === null || clean.length < 2) return null;
  const variance =
    clean.reduce((sum, value) => {
      let diff = Math.abs(((value - mean) % 1440 + 1440) % 1440);
      if (diff > 720) diff = 1440 - diff;
      return sum + diff * diff;
    }, 0) / clean.length;
  return Math.sqrt(variance);
}

export function isMinuteInWindow(minute, start, end) {
  const normalizedMinute = ((minute % 1440) + 1440) % 1440;
  const normalizedStart = ((start % 1440) + 1440) % 1440;
  const normalizedEnd = ((end % 1440) + 1440) % 1440;
  if (normalizedStart === normalizedEnd) return true;
  if (normalizedStart < normalizedEnd) {
    return normalizedMinute >= normalizedStart && normalizedMinute <= normalizedEnd;
  }
  return normalizedMinute >= normalizedStart || normalizedMinute <= normalizedEnd;
}

export function formatClockMinutes(minutes) {
  if (!Number.isFinite(minutes)) return "--:--";
  const normalized = ((Math.round(minutes) % 1440) + 1440) % 1440;
  return `${String(Math.floor(normalized / 60)).padStart(2, "0")}:${String(normalized % 60).padStart(2, "0")}`;
}
