import assert from "node:assert/strict";
import test from "node:test";
import { inferSleepStatus } from "../src/status.js";
import { parseLocalDateTime, sleepDateKeyForInstant } from "../src/time.js";

test("parses Asia/Shanghai local time to UTC", () => {
  const date = parseLocalDateTime("2026-12-02 11:38:00", "Asia/Shanghai");
  assert.equal(date.toISOString(), "2026-12-02T03:38:00.000Z");
});

test("assigns after-midnight sleep to previous sleep date", () => {
  const date = new Date("2026-12-02T10:12:00.000Z"); // 02:12 in Vancouver
  assert.equal(sleepDateKeyForInstant(date, "America/Vancouver"), "2026-12-01");
});

test("infers just woke from a recently ended session", () => {
  const now = new Date("2026-12-02T16:00:00.000Z");
  const status = inferSleepStatus({
    now,
    ownerTimeZone: "America/Vancouver",
    sessions: [
      {
        startUtc: Math.floor(Date.parse("2026-12-02T08:00:00.000Z") / 1000),
        endUtc: Math.floor(Date.parse("2026-12-02T15:40:00.000Z") / 1000),
        asleepSec: 7 * 3600,
      },
    ],
    sync: { finishedAt: Math.floor(now.getTime() / 1000) },
  });
  assert.equal(status.state, "just_woke");
});

test("aggressively infers likely asleep inside habitual window", () => {
  const sessions = [];
  for (let day = 20; day >= 1; day -= 1) {
    const start = Date.UTC(2026, 10, 30 - day, 8, 0, 0); // 00:00 Vancouver
    sessions.push({
      startUtc: Math.floor(start / 1000),
      endUtc: Math.floor((start + 8 * 3600000) / 1000),
      asleepSec: 7.5 * 3600,
    });
  }
  const now = new Date("2026-12-02T11:00:00.000Z"); // 03:00 Vancouver
  const status = inferSleepStatus({
    now,
    ownerTimeZone: "America/Vancouver",
    sessions,
    sync: { finishedAt: Math.floor(now.getTime() / 1000) - 3600 },
  });
  assert.equal(status.state, "likely_asleep");
  assert.ok(status.confidence >= 0.7);
});

test("shortcut bedtime event overrides stale sync inference", () => {
  const now = new Date("2026-12-02T20:00:00.000Z");
  const status = inferSleepStatus({
    now,
    ownerTimeZone: "America/Vancouver",
    sessions: [
      {
        startUtc: Math.floor(Date.parse("2026-12-02T03:00:00.000Z") / 1000),
        endUtc: Math.floor(Date.parse("2026-12-02T10:00:00.000Z") / 1000),
        asleepSec: 6 * 3600,
      },
    ],
    sync: { finishedAt: Math.floor(now.getTime() / 1000) - 5 * 3600 },
    event: { eventType: "bedtime_start", occurredAt: Math.floor(now.getTime() / 1000) - 2 * 3600 },
  });
  assert.equal(status.state, "likely_asleep");
  assert.ok(status.confidence >= 0.85);
});

test("parses and aggregates shortcut sleep samples", async () => {
  const { parseShortcutSleep, aggregateShortcutSessions } = await import("../src/shortcut.js");
  const text = [
    "2026-12-01T23:00:00-08:00 | 2026-12-02T01:00:00-08:00 | Core",
    "2026-12-02T01:00:00-08:00 | 2026-12-02T02:00:00-08:00 | Deep",
    "2026-12-02T02:00:00-08:00 | 2026-12-02T02:10:00-08:00 | Awake",
    "2026-12-02T02:10:00-08:00 | 2026-12-02T03:10:00-08:00 | REM",
    "bad line",
  ].join("\n");
  const sessions = aggregateShortcutSessions(parseShortcutSleep(text));
  assert.equal(sessions.length, 1);
  assert.equal(sessions[0].asleepSec, 4 * 3600);
  assert.equal(sessions[0].awakeSec, 600);
  assert.equal(sessions[0].awakenings, 1);
});
