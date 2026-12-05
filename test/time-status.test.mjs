import assert from "node:assert/strict";
import test from "node:test";
import { getHealthSamples, getSessions, rowToSession, upsertHealthSamples } from "../src/db.js";
import { parseHealthIngest, summarizeHealthSignals } from "../src/health.js";
import { insertSessions } from "../src/index.js";
import {
  buildMuseContext,
  computePeriodSnapshots,
  mergeMuseStatusOverride,
  normalizeMusePublishPayload,
} from "../src/muse.js";
import { aggregateShortcutSessions, parseShortcutSleep } from "../src/shortcut.js";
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

test("shortcut bedtime event still works with empty sessions", () => {
  const now = new Date("2026-12-02T09:00:00.000Z");
  const status = inferSleepStatus({
    now,
    ownerTimeZone: "America/Vancouver",
    sessions: [],
    event: { eventType: "bedtime_start", occurredAt: Math.floor(now.getTime() / 1000) - 1800 },
  });
  assert.equal(status.state, "likely_asleep");
});

test("earlier wake_up event does not override a newer nap session", () => {
  const now = new Date("2026-12-02T22:15:00.000Z"); // 14:15 Vancouver
  const status = inferSleepStatus({
    now,
    ownerTimeZone: "America/Vancouver",
    sessions: [
      {
        startUtc: Math.floor(Date.parse("2026-12-02T21:45:00.000Z") / 1000),
        endUtc: Math.floor(Date.parse("2026-12-02T22:30:00.000Z") / 1000),
        asleepSec: 2700,
      },
    ],
    event: { eventType: "wake_up", occurredAt: Math.floor(Date.parse("2026-12-02T15:30:00.000Z") / 1000) },
  });
  assert.equal(status.state, "asleep");
});

test("parses and aggregates shortcut sleep samples", () => {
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
  assert.equal(sessions[0].efficiency, 96);
});

test("deduplicates overlapping multi-source samples and isolates In Bed bounds", () => {
  const text = [
    // Apple Watch detailed stages
    "2026-12-01T23:00:00-08:00 | 2026-12-02T01:00:00-08:00 | Core",
    "2026-12-02T01:00:00-08:00 | 2026-12-02T02:00:00-08:00 | Deep",
    "2026-12-02T02:00:00-08:00 | 2026-12-02T02:10:00-08:00 | Awake",
    "2026-12-02T02:10:00-08:00 | 2026-12-02T03:10:00-08:00 | REM",
    // Duplicate line
    "2026-12-02T01:00:00-08:00 | 2026-12-02T02:00:00-08:00 | Deep",
    // Coarse iPhone / 3rd-party Asleep overlapping the entire night
    "2026-12-01T23:00:00-08:00 | 2026-12-02T03:10:00-08:00 | Asleep",
    // Two overlapping In Bed records starting 30 min earlier
    "2026-12-01T22:30:00-08:00 | 2026-12-02T03:20:00-08:00 | In Bed",
    "2026-12-01T22:45:00-08:00 | 2026-12-02T03:20:00-08:00 | In Bed",
  ].join("\n");
  const sessions = aggregateShortcutSessions(parseShortcutSleep(text));
  assert.equal(sessions.length, 1);
  const s = sessions[0];
  // Start/end remain anchored to actual asleep span, not In Bed
  assert.equal(s.startUtc, Math.floor(Date.parse("2026-12-01T23:00:00-08:00") / 1000));
  assert.equal(s.endUtc, Math.floor(Date.parse("2026-12-02T03:10:00-08:00") / 1000));
  assert.equal(s.asleepSec, 4 * 3600);
  assert.equal(s.unspecifiedSec, 0);
  assert.equal(s.awakeSec, 600);
  assert.equal(s.inBedSec, 17400); // 4h 50m union, not doubled
  assert.equal(s.efficiency, 82.8);
});

test("uses fallbackTimeZone when shortcut timestamp omits offset", () => {
  const vancouver = parseShortcutSleep("2026-12-02 00:00:00 | 2026-12-02 07:30:00 | Core", {
    fallbackTimeZone: "America/Vancouver",
  });
  assert.equal(vancouver.length, 1);
  assert.equal(
    vancouver[0].startUtc,
    Math.floor(parseLocalDateTime("2026-12-02 00:00:00", "America/Vancouver").getTime() / 1000),
  );
  assert.notEqual(vancouver[0].startUtc, Math.floor(Date.parse("2026-12-02T00:00:00.000Z") / 1000));

  const shanghai = parseShortcutSleep("2026-12-02 08:00:00 | 2026-12-02 15:30:00 | Core", {
    fallbackTimeZone: "Asia/Shanghai",
  });
  assert.equal(shanghai.length, 1);
  assert.equal(shanghai[0].startUtc, Math.floor(Date.parse("2026-12-02T00:00:00.000Z") / 1000));
});

test("rowToSession normalizes legacy shortcut efficiency <= 1 to percentage", () => {
  const row = rowToSession({
    id: "shortcut-100-200",
    start_utc: 100,
    end_utc: 200,
    asleep_sec: 95,
    in_bed_sec: 100,
    core_sec: 95,
    deep_sec: 0,
    rem_sec: 0,
    awake_sec: 0,
    unspecified_sec: 0,
    efficiency: 0.95,
    quality_score: null,
    awakenings: 0,
    updated_at: 200,
  });
  assert.equal(row.efficiency, 95);
});

test("insertSessions with preserveWider protects full night from truncated shortcut tail and preserves metadata", async () => {
  const rows = [
    {
      id: "healthkit-full-night",
      start_utc: 10000,
      end_utc: 38800, // 8 hours
      source_timezone: "America/Vancouver",
      asleep_sec: 27000,
      in_bed_sec: 28800,
      core_sec: 15000,
      deep_sec: 6000,
      rem_sec: 6000,
      awake_sec: 1800,
      unspecified_sec: 0,
      efficiency: 93.8,
      quality_score: 86,
      awakenings: 2,
      raw_json: "{}",
      updated_at: 39000,
    },
  ];

  const mockDb = {
    prepare(sql) {
      return {
        args: [],
        bind(...args) {
          this.args = args;
          return this;
        },
        async all() {
          if (sql.includes("SELECT id, start_utc")) {
            const [endUtc, startUtc] = this.args;
            return { results: rows.filter((r) => r.start_utc < endUtc && r.end_utc > startUtc) };
          }
          return { results: [] };
        },
        runSync() {
          if (sql.startsWith("DELETE FROM sleep_sessions")) {
            const [endUtc, startUtc] = this.args;
            for (let i = rows.length - 1; i >= 0; i -= 1) {
              if (rows[i].start_utc < endUtc && rows[i].end_utc > startUtc) rows.splice(i, 1);
            }
          } else if (sql.startsWith("INSERT INTO sleep_sessions")) {
            const a = this.args;
            rows.push({
              id: a[0],
              start_utc: a[1],
              end_utc: a[2],
              source_timezone: a[3],
              asleep_sec: a[4],
              in_bed_sec: a[5],
              core_sec: a[6],
              deep_sec: a[7],
              rem_sec: a[8],
              awake_sec: a[9],
              unspecified_sec: a[10],
              efficiency: a[11],
              quality_score: a[12],
              awakenings: a[13],
              raw_json: a[14],
              updated_at: a[15],
            });
          }
        },
      };
    },
    async batch(stmts) {
      for (const s of stmts) s.runSync();
    },
  };

  // Truncated tail (starts 1800s later) should be skipped
  const truncatedRes = await insertSessions(
    { DB: mockDb },
    [
      {
        id: "shortcut-11800-38800",
        startUtc: 11800,
        endUtc: 38800,
        sourceTimezone: null,
        asleepSec: 25200,
        inBedSec: 27000,
        coreSec: 14000,
        deepSec: 5600,
        remSec: 5600,
        awakeSec: 1800,
        unspecifiedSec: 0,
        efficiency: 93.3,
        qualityScore: null,
        awakenings: 2,
        rawJson: "{}",
      },
    ],
    40000,
    { preserveWider: true },
  );
  assert.equal(truncatedRes.skipped, 1);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].id, "healthkit-full-night");

  // Full re-upload of the same night replaces cleanly and carries over qualityScore & sourceTimezone
  const sameSpanRes = await insertSessions(
    { DB: mockDb },
    [
      {
        id: "shortcut-10000-38800",
        startUtc: 10000,
        endUtc: 38800,
        sourceTimezone: null,
        asleepSec: 27000,
        inBedSec: 28800,
        coreSec: 15000,
        deepSec: 6000,
        remSec: 6000,
        awakeSec: 1800,
        unspecifiedSec: 0,
        efficiency: 93.8,
        qualityScore: null,
        awakenings: 2,
        rawJson: "{}",
      },
    ],
    41000,
    { preserveWider: true },
  );
  assert.equal(sameSpanRes.inserted, 1);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].id, "shortcut-10000-38800");
  assert.equal(rows[0].quality_score, 86);
  assert.equal(rows[0].source_timezone, "America/Vancouver");
});

test("persists deduplicated shortcut stage segments and extracts them in rowToSession", () => {
  const text = [
    "2026-12-01T23:00:00-08:00 | 2026-12-02T00:30:00-08:00 | Core",
    "2026-12-02T00:30:00-08:00 | 2026-12-02T01:15:00-08:00 | Deep",
    "2026-12-02T01:15:00-08:00 | 2026-12-02T02:00:00-08:00 | REM",
  ].join("\n");
  const [agg] = aggregateShortcutSessions(parseShortcutSleep(text));
  const hydrated = rowToSession({
    id: agg.id,
    start_utc: agg.startUtc,
    end_utc: agg.endUtc,
    source_timezone: agg.sourceTimezone,
    asleep_sec: agg.asleepSec,
    in_bed_sec: agg.inBedSec,
    core_sec: agg.coreSec,
    deep_sec: agg.deepSec,
    rem_sec: agg.remSec,
    awake_sec: agg.awakeSec,
    unspecified_sec: agg.unspecifiedSec,
    efficiency: agg.efficiency,
    quality_score: agg.qualityScore,
    awakenings: agg.awakenings,
    raw_json: agg.rawJson,
    updated_at: agg.endUtc,
  });
  assert.equal(Array.isArray(hydrated.stages), true);
  assert.equal(hydrated.stages.length, 3);
  assert.deepEqual(
    hydrated.stages.map((s) => s.stage),
    ["core", "deep", "rem"],
  );
});

test("buildMuseContext computes server metrics and normalizeMusePublishPayload validates output", async () => {
  const now = new Date("2026-12-03T06:00:00.000Z"); // 22:00 Vancouver
  const settings = {
    ownerTimeZone: "America/Vancouver",
    targetSleepMinutes: 480,
    targetBedtime: "00:00",
    syncIntervalMinutes: 30,
  };
  const sessions = [
    {
      id: "s1",
      startUtc: Math.floor(Date.parse("2026-12-02T08:00:00.000Z") / 1000),
      endUtc: Math.floor(Date.parse("2026-12-02T15:30:00.000Z") / 1000),
      asleepSec: 7 * 3600,
      inBedSec: 7.5 * 3600,
      coreSec: 4 * 3600,
      deepSec: 1.5 * 3600,
      remSec: 1.5 * 3600,
      awakeSec: 1800,
      efficiency: 93.3,
      qualityScore: 88,
    },
  ];
  const ctx = await buildMuseContext({ now, settings, sessions });
  assert.equal(ctx.recentDays.length, 1);
  assert.equal(ctx.recentDays[0].asleepHours, 7);
  assert.equal(ctx.periods.daily.metrics.daysWithData, 1);

  const { snapshots } = await computePeriodSnapshots(sessions, settings, now);
  const nowSec = Math.floor(now.getTime() / 1000);
  const normalized = normalizeMusePublishPayload(
    {
      model: "muse-pro",
      statusAssessment: {
        state: "likely_asleep",
        sleepProbability: 78,
        validMinutes: 120,
        reasons: ["已接近习惯入睡窗口"],
      },
      analyses: {
        daily: {
          summary: "实睡 7.0 小时，效率 93.3%。",
          bodyMd: "## 结论\n- 实睡 7.0 小时\n## 数据限制\n- 非医疗诊断",
        },
      },
    },
    { nowSec, snapshots },
  );

  assert.equal(normalized.statusAssessment.state, "likely_asleep");
  assert.equal(normalized.statusAssessment.sleepProbability, 78);
  assert.equal(normalized.analyses.length, 1);
  assert.equal(normalized.analyses[0].model, "muse-pro");

  // Active Muse status overrides deterministic status until expired or superseded by newer data
  const merged = mergeMuseStatusOverride(ctx.deterministicStatus, normalized.statusAssessment, {
    nowSec: nowSec + 600,
    latestSessionEndUtc: sessions[0].endUtc,
    latestEventAt: 0,
  });
  assert.equal(merged.state, "likely_asleep");
  assert.equal(merged.sleepProbability, 78);
  assert.equal(merged.aiSource, "muse-pro");

  // Newer event supersedes Muse override
  const superseded = mergeMuseStatusOverride(ctx.deterministicStatus, normalized.statusAssessment, {
    nowSec: nowSec + 600,
    latestSessionEndUtc: sessions[0].endUtc,
    latestEventAt: nowSec + 300,
  });
  assert.equal(superseded.aiSource, undefined);
});

test("parseHealthIngest deduplicates and summarizes multi-metric Apple Health telemetry", () => {
  const payload = {
    health: [
      "心率|2026-12-02T19:20:00-08:00|2026-12-02T19:20:00-08:00|64|bpm",
      "heart_rate|2026-12-02T19:20:00-08:00|2026-12-02T19:20:00-08:00|64|bpm",
      "步数|2026-12-02T19:00:00-08:00|2026-12-02T19:25:00-08:00|320|count",
      "心率变异性|2026-12-02T07:10:00-08:00|2026-12-02T07:10:00-08:00|58|ms",
    ].join("\n"),
  };
  const samples = parseHealthIngest(payload, { fallbackTimeZone: "America/Vancouver" });
  assert.equal(samples.length, 3); // duplicate heart_rate collapsed by id

  const summary = summarizeHealthSignals(samples, {
    now: new Date("2026-12-03T03:30:00.000Z"), // 19:30 Vancouver
    ownerTimeZone: "America/Vancouver",
  });
  assert.equal(summary.totalSamples, 3);
  assert.equal(summary.realtime.stepsLast1h, 320);
  assert.equal(summary.realtime.latestHeartRate.value, 64);
  assert.equal(summary.realtime.latestHrv.value, 58);
  assert.equal(summary.dailyHealth.length, 1);
  assert.equal(summary.dailyHealth[0].steps, 320);
  assert.equal(summary.recentHeartRateSeries.length, 1);
  assert.equal(summary.hourlyActivitySeries.length, 1);
  assert.equal(summary.computed.avgHr7d, 64);
  assert.equal(summary.computed.avgHrv7d, 58);
  assert.equal(summary.computed.cardioDipPct, 0);
  assert.ok(Number.isFinite(summary.computed.readinessIndex));

  // Per-metric top-level JSON keys (like { heart_rate: "start|end|val|bpm" }) + filtering 0-value vitals
  const perMetric = parseHealthIngest(
    {
      sleep: "ignored-here",
      heart_rate: [
        "2026-12-02T20:00:00-08:00|2026-12-02T20:00:00-08:00|72|bpm",
        "2026-12-02T20:01:00-08:00|2026-12-02T20:01:00-08:00|0|bpm",
        "2026-12-02T20:02:00-08:00|2026-12-02T20:02:00-08:00|1068.4|bpm",
      ].join("\n"),
      blood_oxygen: "2026-12-02T20:00:00-08:00|2026-12-02T20:00:00-08:00|0.98|%",
      steps: "2026-12-02T20:00:00-08:00|2026-12-02T20:05:00-08:00|0|count",
    },
    { fallbackTimeZone: "America/Vancouver" },
  );
  assert.equal(perMetric.length, 3); // 0 bpm and 1068.4 bpm dropped; 0.98 -> 98%
  assert.equal(perMetric[0].metricType, "heart_rate");
  assert.equal(perMetric[0].value, 72);
  assert.equal(perMetric[1].metricType, "blood_oxygen");
  assert.equal(perMetric[1].value, 98);
  assert.equal(perMetric[2].metricType, "steps");
  assert.equal(perMetric[2].value, 0);
});

test("muse watermark and step guards prevent stale likely_asleep override across belated syncs", async () => {
  const settings = {
    ownerTimeZone: "America/Vancouver",
    targetSleepMinutes: 480,
    targetBedtime: "23:30",
    syncIntervalMinutes: 30,
  };
  const prevEndUtc = Math.floor(Date.parse("2026-12-02T15:00:00.000Z") / 1000); // Dec 2 07:00
  const prevSession = {
    id: "prev-dec2",
    startUtc: prevEndUtc - 7 * 3600,
    endUtc: prevEndUtc,
    updatedAt: prevEndUtc + 300,
    asleepSec: 7 * 3600,
    inBedSec: 7.5 * 3600,
    coreSec: 4 * 3600,
    deepSec: 1.5 * 3600,
    remSec: 1.5 * 3600,
    awakeSec: 1800,
    efficiency: 93.3,
    qualityScore: 86,
  };

  // 07:06 local time on Dec 3 before Apple Watch finalizes the overnight sleep session
  const assessTime = new Date("2026-12-03T15:06:00.000Z");
  const assessSec = Math.floor(assessTime.getTime() / 1000);
  const ctx = await buildMuseContext({
    now: assessTime,
    settings,
    sessions: [prevSession],
    sync: {
      lastSyncAt: assessSec - 144, // 0.04h ago from health telemetry
      lastSleepDataAt: prevEndUtc + 300, // sleep data still stale from yesterday
    },
    healthSamples: [
      {
        metricType: "steps",
        startUtc: assessSec - 300,
        endUtc: assessSec - 60,
        value: 0,
        unit: "count",
      },
    ],
  });

  assert.equal(ctx.contextWatermark.latestSessionEndUtc, prevEndUtc);
  assert.equal(ctx.contextWatermark.stepsToday, 0);
  assert.ok(ctx.timingSignals.hoursSinceLastSleepDataAt > 20);

  const { snapshots } = await computePeriodSnapshots([prevSession], settings, assessTime);
  const published = normalizeMusePublishPayload(
    {
      model: "muse-pro",
      contextWatermark: ctx.contextWatermark,
      statusAssessment: {
        state: "likely_asleep",
        sleepProbability: 82,
        validMinutes: 90,
        reasons: ["距离上次睡眠记录已过 24 小时且暂无步数"],
      },
      analyses: {
        daily: {
          summary: "前一日睡眠 7.0 小时。",
          bodyMd: "## 结论\n- 前一日实睡 7.0 小时",
        },
      },
    },
    {
      nowSec: assessSec,
      snapshots,
      currentWatermark: ctx.contextWatermark,
    },
  );

  assert.equal(published.statusStaleReason, null);
  assert.equal(published.statusAssessment.basedOnSessionEndUtc, prevEndUtc);
  assert.equal(published.statusAssessment.basedOnStepsToday, 0);

  // Unchanged re-sync with tiny step count preserves active Muse override
  const preserved = mergeMuseStatusOverride(ctx.deterministicStatus, published.statusAssessment, {
    nowSec: assessSec + 60,
    latestSessionEndUtc: prevEndUtc,
    latestEventAt: 0,
    stepsAfterAssessment: 10,
    stepsToday: 10,
  });
  assert.equal(preserved.state, "likely_asleep");
  assert.equal(preserved.aiSource, "muse-pro");

  // Contradictory walking after assessment immediately invalidates likely_asleep
  const invalidatedByRecentSteps = mergeMuseStatusOverride(
    ctx.deterministicStatus,
    published.statusAssessment,
    {
      nowSec: assessSec + 180,
      latestSessionEndUtc: prevEndUtc,
      latestEventAt: 0,
      stepsAfterAssessment: 30,
      stepsToday: 30,
    },
  );
  assert.equal(invalidatedByRecentSteps.aiSource, undefined);

  const invalidatedByTodayDelta = mergeMuseStatusOverride(
    ctx.deterministicStatus,
    published.statusAssessment,
    {
      nowSec: assessSec + 180,
      latestSessionEndUtc: prevEndUtc,
      latestEventAt: 0,
      stepsAfterAssessment: 0,
      stepsToday: 55,
    },
  );
  assert.equal(invalidatedByTodayDelta.aiSource, undefined);

  // Overnight session (22:24-06:32) uploads at 07:10; note endUtc (06:32) < generatedAt (07:06)
  const checkTime = new Date("2026-12-03T15:10:00.000Z"); // Dec 3 07:10
  const checkSec = Math.floor(checkTime.getTime() / 1000);
  const overnightSession = {
    id: "overnight-dec3",
    startUtc: Math.floor(Date.parse("2026-12-03T06:24:00.000Z") / 1000), // Dec 2 22:24
    endUtc: Math.floor(Date.parse("2026-12-03T14:32:00.000Z") / 1000), // Dec 3 06:32
    asleepSec: 7.8 * 3600,
    inBedSec: 8.1 * 3600,
    coreSec: 4.5 * 3600,
    deepSec: 1.6 * 3600,
    remSec: 1.7 * 3600,
    awakeSec: 1080,
    efficiency: 96.3,
    qualityScore: 91,
  };
  assert.ok(overnightSession.endUtc < published.statusAssessment.generatedAt);

  const deterministicAfterSync = inferSleepStatus({
    now: checkTime,
    ownerTimeZone: "America/Vancouver",
    sessions: [overnightSession],
  });
  assert.equal(deterministicAfterSync.state, "just_woke");

  const invalidatedByBelatedSession = mergeMuseStatusOverride(
    deterministicAfterSync,
    published.statusAssessment,
    {
      nowSec: checkSec,
      latestSessionEndUtc: overnightSession.endUtc,
      latestEventAt: 0,
      stepsAfterAssessment: 0,
      stepsToday: 0,
    },
  );
  assert.equal(invalidatedByBelatedSession.aiSource, undefined);
  assert.equal(invalidatedByBelatedSession.state, "just_woke");

  // Mid-inference race: sleep arrived between /context fetch and /publish POST
  const currentWatermark = {
    ...ctx.contextWatermark,
    latestSessionEndUtc: overnightSession.endUtc,
  };
  const midRace = normalizeMusePublishPayload(
    {
      model: "muse-pro",
      contextWatermark: ctx.contextWatermark,
      statusAssessment: {
        state: "likely_asleep",
        sleepProbability: 85,
        validMinutes: 90,
        reasons: ["未见到昨夜记录"],
      },
      analyses: {
        daily: {
          summary: "前一日睡眠 7.0 小时。",
          bodyMd: "## 结论\n- 前一日实睡 7.0 小时",
        },
      },
    },
    {
      nowSec: checkSec,
      snapshots,
      currentWatermark,
    },
  );
  assert.equal(midRace.statusStaleReason, "newer_sleep_session_arrived");
  assert.equal(midRace.statusAssessment, null);
  assert.equal(midRace.analyses.length, 1);
});

test("upsertHealthSamples checks existing rows to skip unchanged writes and clean up granularity switches", async () => {
  const store = new Map();
  let batchWriteCalls = 0;

  const mockDb = {
    prepare(sql) {
      return {
        sql,
        args: [],
        bind(...args) {
          this.args = args;
          return this;
        },
        runSync() {
          if (this.sql.includes("SELECT id, value, unit, source, source_timezone")) {
            const [metricType, lookbackStart, maxStart, minStart, maxEnd, overlapMaxEnd, overlapMinStart] =
              this.args;
            const results = [];
            for (const row of store.values()) {
              if (row.metric_type !== metricType) continue;
              if (row.start_utc < lookbackStart || row.start_utc > maxStart) continue;
              const contained = row.start_utc >= minStart && row.end_utc <= maxEnd;
              const overlaps = row.start_utc < overlapMaxEnd && row.end_utc > overlapMinStart;
              if (contained || overlaps) results.push({ ...row });
            }
            return { results };
          }
          if (this.sql.startsWith("DELETE FROM health_samples WHERE id IN")) {
            for (const id of this.args) store.delete(id);
            return { success: true };
          }
          if (this.sql.startsWith("INSERT INTO health_samples")) {
            const a = this.args;
            const existing = store.get(a[0]);
            store.set(a[0], {
              id: a[0],
              metric_type: a[1],
              start_utc: a[2],
              end_utc: a[3],
              value: a[4],
              unit: a[5] ?? existing?.unit ?? null,
              source: a[6] ?? existing?.source ?? "shortcuts",
              source_timezone: a[7] ?? existing?.source_timezone ?? null,
              raw_json: a[8],
              updated_at: a[9],
            });
            return { success: true };
          }
          return { results: [] };
        },
      };
    },
    async batch(stmts) {
      if (!stmts.length) return [];
      if (!stmts[0].sql.startsWith("SELECT ")) {
        batchWriteCalls += 1;
      }
      return stmts.map((s) => s.runSync());
    },
  };

  const baseSamples = [
    {
      id: "steps:3600:7200",
      metricType: "steps",
      startUtc: 3600, // 01:00-02:00 (adjacent window, should stay untouched later)
      endUtc: 7200,
      value: 120,
      unit: "count",
      source: "shortcuts",
      sourceTimezone: "America/Vancouver",
      rawJson: "{}",
    },
    {
      id: "steps:7200:10800",
      metricType: "steps",
      startUtc: 7200, // 02:00-03:00
      endUtc: 10800,
      value: 300,
      unit: "count",
      source: "shortcuts",
      sourceTimezone: "America/Vancouver",
      rawJson: "{}",
    },
    {
      id: "hrv:7500:7500",
      metricType: "hrv",
      startUtc: 7500,
      endUtc: 7500,
      value: 52,
      unit: "ms",
      source: "shortcuts",
      sourceTimezone: "America/Vancouver",
      rawJson: "{}",
    },
  ];

  // 1. Initial sync writes all 3 rows
  const first = await upsertHealthSamples({ DB: mockDb }, baseSamples, 11000);
  assert.deepEqual(first, { upserted: 3, skipped: 0, deleted: 0 });
  assert.equal(batchWriteCalls, 1);
  assert.equal(store.size, 3);

  // 2. Identical re-sync skips every sample with ZERO write batches
  batchWriteCalls = 0;
  const second = await upsertHealthSamples({ DB: mockDb }, baseSamples, 11600);
  assert.deepEqual(second, { upserted: 0, skipped: 3, deleted: 0 });
  assert.equal(batchWriteCalls, 0);

  // 3. Partial update: only changed steps value and 1 new HR point are written
  batchWriteCalls = 0;
  const third = await upsertHealthSamples(
    { DB: mockDb },
    [
      ...baseSamples.slice(0, 1),
      { ...baseSamples[1], value: 450 }, // updated steps
      baseSamples[2],
      {
        id: "heart_rate:7800:7800",
        metricType: "heart_rate",
        startUtc: 7800,
        endUtc: 7800,
        value: 66,
        unit: "bpm",
        source: "shortcuts",
        sourceTimezone: "America/Vancouver",
        rawJson: "{}",
      },
    ],
    12000,
  );
  assert.deepEqual(third, { upserted: 2, skipped: 2, deleted: 0 });
  assert.equal(batchWriteCalls, 1);
  assert.equal(store.get("steps:7200:10800").value, 450);

  // 4. Granularity switch (`Hour` [7200,10800] -> `None` [7500,10500]):
  // deletes old [7200,10800] bucket while keeping adjacent [3600,7200] intact
  const switchedToRaw = await upsertHealthSamples(
    { DB: mockDb },
    [
      {
        id: "steps:7500:7800",
        metricType: "steps",
        startUtc: 7500,
        endUtc: 7800,
        value: 200,
        unit: "count",
        source: "shortcuts",
        sourceTimezone: "America/Vancouver",
        rawJson: "{}",
      },
      {
        id: "steps:10200:10500",
        metricType: "steps",
        startUtc: 10200,
        endUtc: 10500,
        value: 250,
        unit: "count",
        source: "shortcuts",
        sourceTimezone: "America/Vancouver",
        rawJson: "{}",
      },
    ],
    12600,
  );
  assert.deepEqual(switchedToRaw, { upserted: 2, skipped: 0, deleted: 1 });
  assert.equal(store.has("steps:7200:10800"), false);
  assert.equal(store.has("steps:3600:7200"), true);
});

test("insertSessions skips identical re-uploads under preserveWider and parseHealthIngest accepts unit suffixes", async () => {
  const sessionRow = {
    id: "shortcut-10000-38800",
    start_utc: 10000,
    end_utc: 38800,
    source_timezone: "America/Vancouver",
    asleep_sec: 27000,
    in_bed_sec: 28800,
    core_sec: 15000,
    deep_sec: 6000,
    rem_sec: 6000,
    awake_sec: 1800,
    unspecified_sec: 0,
    efficiency: 93.8,
    quality_score: 86,
    awakenings: 2,
    raw_json: "{}",
    updated_at: 39000,
  };
  let writeBatches = 0;
  const mockDb = {
    prepare(sql) {
      return {
        sql,
        args: [],
        bind(...args) {
          this.args = args;
          return this;
        },
        async all() {
          if (this.sql.includes("SELECT id, start_utc")) {
            return { results: [{ ...sessionRow }] };
          }
          return { results: [] };
        },
      };
    },
    async batch(stmts) {
      if (stmts.length) writeBatches += 1;
      return [];
    },
  };

  const res = await insertSessions(
    { DB: mockDb },
    [
      {
        id: "shortcut-10000-38800",
        startUtc: 10000,
        endUtc: 38800,
        sourceTimezone: "America/Vancouver",
        asleepSec: 27000,
        inBedSec: 28800,
        coreSec: 15000,
        deepSec: 6000,
        remSec: 6000,
        awakeSec: 1800,
        unspecifiedSec: 0,
        efficiency: 93.8,
        qualityScore: 86,
        awakenings: 2,
        rawJson: "{}",
      },
    ],
    42000,
    { preserveWider: true },
  );
  assert.equal(res.inserted, 0);
  assert.equal(res.skipped, 1);
  assert.equal(writeBatches, 0);

  const unitSamples = parseHealthIngest(
    {
      hrv: [
        "2026-12-03T06:10:00-08:00|2026-12-03T06:10:00-08:00|48.5 ms|ms",
        "2026-12-03T06:20:00-08:00|2026-12-03T06:20:00-08:00|Heart Rate Variability 48.5 ms|ms",
      ].join("\n"),
      blood_oxygen: "2026-12-03T06:15:00-08:00|2026-12-03T06:15:00-08:00|98%|%",
      wrist_temperature: "2026-12-03T06:15:00-08:00|2026-12-03T06:15:00-08:00|36.4 °C|°C",
    },
    { fallbackTimeZone: "America/Vancouver" },
  );
  assert.equal(unitSamples.length, 3);
  assert.equal(unitSamples[0].value, 48.5);
  assert.equal(unitSamples[1].value, 98);
  assert.equal(unitSamples[2].value, 36.4);
});

test("getSessions and getHealthSamples bind start_utc lower bounds to avoid full index scans", async () => {
  const captured = [];
  const mockDb = {
    prepare(sql) {
      return {
        sql,
        args: [],
        bind(...args) {
          this.args = args;
          return this;
        },
        async all() {
          captured.push({ sql: this.sql, args: this.args });
          return { results: [] };
        },
      };
    },
  };

  const sinceUtc = 1_796_000_000;
  await getSessions({ DB: mockDb }, { sinceUtc, limit: 500 });
  await getHealthSamples({ DB: mockDb }, { sinceUtc, limit: 1000 });
  await getSessions({ DB: mockDb }, { sinceUtc: 0, limit: 100 });

  assert.equal(captured.length, 3);
  assert.ok(captured[0].sql.includes("start_utc >= ?"));
  assert.deepEqual(captured[0].args, [sinceUtc - 7 * 24 * 3600, sinceUtc, 500]);
  assert.ok(captured[1].sql.includes("start_utc >= ?"));
  assert.deepEqual(captured[1].args, [sinceUtc - 7 * 24 * 3600, sinceUtc, 1000]);
  assert.deepEqual(captured[2].args, [0, 0, 100]);
});

