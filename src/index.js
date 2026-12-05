import { ensureAnalyses } from "./analysis.js";
import {
  ensureSchema,
  getHealthSamples,
  getLatestAnalyses,
  getLatestSleepEvent,
  getLatestSync,
  getRecentSleepEvents,
  getSettingValue,
  getSessions,
  getSettings,
  setSetting,
  upsertHealthSamples,
} from "./db.js";
import { parseHealthIngest, summarizeHealthSignals } from "./health.js";
import {
  MUSE_STATUS_SETTING_KEY,
  buildMuseContext,
  computeMuseWatermark,
  computePeriodSnapshots,
  mergeMuseStatusOverride,
  normalizeMusePublishPayload,
} from "./muse.js";
import { aggregateShortcutSessions, parseShortcutSleep } from "./shortcut.js";
import { inferSleepStatus } from "./status.js";
import { isValidTimeZone } from "./time.js";

function json(data, status = 200, headers = {}) {
  return Response.json(data, {
    status,
    headers: {
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      ...headers,
    },
  });
}

async function sha256Bytes(text) {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
}

async function secretsEqual(a, b) {
  if (!a || !b) return false;
  const [hashA, hashB] = await Promise.all([sha256Bytes(String(a)), sha256Bytes(String(b))]);
  let diff = 0;
  for (let i = 0; i < hashA.length; i += 1) diff |= hashA[i] ^ hashB[i];
  return diff === 0;
}

async function isLoggedIn(request, env) {
  const accessEmail = request.headers.get("Cf-Access-Authenticated-User-Email");
  if (env.ACCESS_ALLOWED_EMAIL && accessEmail && accessEmail !== env.ACCESS_ALLOWED_EMAIL) {
    return false;
  }
  return true;
}

async function hasIngestAuth(request, env) {
  const header = request.headers.get("Authorization") || "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : "";
  return secretsEqual(token, env.INGEST_TOKEN);
}

async function hasEventAuth(request, env) {
  const header = request.headers.get("Authorization") || "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : "";
  if (env.EVENT_TOKEN && (await secretsEqual(token, env.EVENT_TOKEN))) return true;
  return secretsEqual(token, env.INGEST_TOKEN);
}

const EVENT_TYPES = new Set([
  "bedtime_start",
  "winding_down",
  "sleep_focus_on",
  "sleep_focus_off",
  "wake_up",
  "charging_on",
  "charging_off",
  "test_ping",
]);

async function handleEventIngest(request, env) {
  if (!(await hasEventAuth(request, env))) return json({ error: "Unauthorized" }, 401);
  const body = await request.json().catch(() => null);
  const eventType = String(body?.event || body?.eventType || "");
  if (!EVENT_TYPES.has(eventType)) return json({ error: "Unknown event type" }, 400);
  const now = Math.floor(Date.now() / 1000);
  const occurredAt = unixSeconds(body.occurredAt) || now;

  if (eventType !== "test_ping") {
    const duplicate = await env.DB.prepare(
      `SELECT id FROM sleep_events
       WHERE event_type = ? AND ABS(occurred_at - ?) <= 300
       LIMIT 1`,
    )
      .bind(eventType, occurredAt)
      .first();
    if (duplicate) {
      return json({ ok: true, event: eventType, occurredAt, deduplicated: true });
    }
  }

  await env.DB.prepare(
    "INSERT INTO sleep_events(event_type, occurred_at, received_at, source, raw_json) VALUES (?, ?, ?, ?, ?)",
  )
    .bind(
      eventType,
      occurredAt,
      now,
      body.source ? String(body.source).slice(0, 80) : "shortcuts",
      JSON.stringify(body).slice(0, 2000),
    )
    .run();
  return json({ ok: true, event: eventType, occurredAt, deduplicated: false });
}

async function handleEventSetup(request, env) {
  if (!(await isLoggedIn(request, env))) return json({ error: "Unauthorized" }, 401);
  const url = new URL(request.url);
  return json({
    endpoint: `${url.origin}/api/ingest/event`,
    shortcutEndpoint: `${url.origin}/api/ingest/shortcut`,
    healthEndpoint: `${url.origin}/api/ingest/health`,
    museContextEndpoint: `${url.origin}/api/ingest/muse/context`,
    musePublishEndpoint: `${url.origin}/api/ingest/muse/publish`,
    authorization: `Bearer ${env.EVENT_TOKEN || env.INGEST_TOKEN || ""}`,
    events: [...EVENT_TYPES],
  });
}

function numberOrNull(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function unixSeconds(value) {
  if (Number.isFinite(Number(value)) && Number(value) > 0) {
    const number = Number(value);
    return Math.floor(number > 100000000000 ? number / 1000 : number);
  }
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? Math.floor(parsed / 1000) : null;
}

function validateSession(input) {
  const startUtc = unixSeconds(input.startUtc ?? input.start_utc ?? input.start);
  const endUtc = unixSeconds(input.endUtc ?? input.end_utc ?? input.end);
  if (!input.id || !startUtc || !endUtc || endUtc <= startUtc) return null;
  const asleepSec = Math.max(0, Math.round(numberOrNull(input.asleepSec) || 0));
  return {
    id: String(input.id).slice(0, 200),
    startUtc,
    endUtc,
    sourceTimezone: input.sourceTimezone ? String(input.sourceTimezone).slice(0, 80) : null,
    asleepSec,
    inBedSec: Math.max(0, Math.round(numberOrNull(input.inBedSec) || endUtc - startUtc)),
    coreSec: Math.max(0, Math.round(numberOrNull(input.coreSec) || 0)),
    deepSec: Math.max(0, Math.round(numberOrNull(input.deepSec) || 0)),
    remSec: Math.max(0, Math.round(numberOrNull(input.remSec) || 0)),
    awakeSec: Math.max(0, Math.round(numberOrNull(input.awakeSec) || 0)),
    unspecifiedSec: Math.max(0, Math.round(numberOrNull(input.unspecifiedSec) || 0)),
    efficiency: numberOrNull(input.efficiency),
    qualityScore: numberOrNull(input.qualityScore),
    awakenings:
      input.awakenings === null || input.awakenings === undefined
        ? null
        : Math.round(Number(input.awakenings)),
    rawJson: input.raw ? JSON.stringify(input.raw).slice(0, 20000) : null,
  };
}

async function handleIngest(request, env, ctx) {
  if (!env.INGEST_TOKEN) return json({ error: "Ingest token is not configured" }, 500);
  if (!(await hasIngestAuth(request, env))) return json({ error: "Unauthorized" }, 401);

  const body = await request.json().catch(() => null);
  if (!body || !Array.isArray(body.sessions)) {
    return json({ error: "Expected JSON with sessions array" }, 400);
  }
  if (body.sessions.length > 1000) return json({ error: "Too many sessions" }, 413);

  const now = Math.floor(Date.now() / 1000);
  const sessions = body.sessions.map(validateSession).filter(Boolean);
  const { inserted } = await insertSessions(env, sessions, now);
  if (isValidTimeZone(body.ownerTimeZone)) {
    await setSetting(env, "owner_timezone", body.ownerTimeZone);
  }
  const dataLatestAt = sessions.length ? Math.max(...sessions.map((session) => session.endUtc)) : null;
  const sourceLatestAt = unixSeconds(body.sourceLatestAt) || dataLatestAt;
  await recordSyncRun(env, {
    startedAt: unixSeconds(body.startedAt) || now,
    finishedAt: now,
    recordCount: inserted,
    coverageComplete: body.coverageComplete,
    dataLatestAt,
    sourceLatestAt,
    message: body.message ? String(body.message).slice(0, 500) : null,
  });
  ctx.waitUntil(ensureAnalyses(env).catch(() => {}));
  return json({ ok: true, accepted: sessions.length, inserted, rejected: body.sessions.length - sessions.length });
}

async function recordSyncRun(env, run) {
  await env.DB.prepare(
    `INSERT INTO sync_runs(
       started_at, finished_at, status, record_count, coverage_complete,
       data_latest_at, source_latest_at, message
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      run.startedAt,
      run.finishedAt,
      "success",
      run.recordCount,
      run.coverageComplete === undefined || run.coverageComplete === null ? null : run.coverageComplete ? 1 : 0,
      run.dataLatestAt,
      run.sourceLatestAt,
      run.message,
    )
    .run();
}

function deduplicatePayloadSessions(sessions) {
  const sorted = [...sessions].sort(
    (a, b) => a.startUtc - b.startUtc || (b.endUtc - b.startUtc) - (a.endUtc - a.startUtc),
  );
  const kept = [];
  for (const session of sorted) {
    const prev = kept.at(-1);
    if (!prev || session.startUtc >= prev.endUtc) {
      kept.push(session);
      continue;
    }
    const prevScore = prev.asleepSec + (prev.qualityScore !== null ? 60 : 0);
    const nextScore = session.asleepSec + (session.qualityScore !== null ? 60 : 0);
    if (nextScore >= prevScore) {
      kept[kept.length - 1] = session;
    }
  }
  return kept;
}

export async function insertSessions(env, sessions, now, { preserveWider = false } = {}) {
  const cleanSessions = deduplicatePayloadSessions(sessions);
  const toWrite = [];
  let skipped = 0;

  for (const session of cleanSessions) {
    if (preserveWider) {
      const existingResult = await env.DB.prepare(
        `SELECT id, start_utc, end_utc, source_timezone, quality_score, asleep_sec,
                in_bed_sec, core_sec, deep_sec, rem_sec, awake_sec, unspecified_sec, raw_json
         FROM sleep_sessions
         WHERE start_utc < ? AND end_utc > ?`,
      )
        .bind(session.endUtc, session.startUtc)
        .all();
      const existingRows = existingResult.results || [];
      const widerExisting = existingRows.find(
        (row) =>
          row.start_utc < session.startUtc - 300 &&
          row.end_utc >= session.endUtc - 60 &&
          row.end_utc - row.start_utc <= 16 * 3600 &&
          row.asleep_sec >= session.asleepSec,
      );
      if (widerExisting) {
        skipped += 1;
        continue;
      }
      const exactExisting =
        existingRows.length === 1 &&
        existingRows[0].id === session.id &&
        existingRows[0].start_utc === session.startUtc &&
        existingRows[0].end_utc === session.endUtc &&
        existingRows[0].asleep_sec === session.asleepSec &&
        Number.isFinite(existingRows[0].in_bed_sec) &&
        existingRows[0].in_bed_sec === session.inBedSec &&
        existingRows[0].core_sec === session.coreSec &&
        existingRows[0].deep_sec === session.deepSec &&
        existingRows[0].rem_sec === session.remSec &&
        existingRows[0].awake_sec === session.awakeSec &&
        existingRows[0].unspecified_sec === session.unspecifiedSec &&
        existingRows[0].raw_json === session.rawJson;
      if (exactExisting) {
        skipped += 1;
        continue;
      }
      const sameNight = existingRows.find(
        (row) =>
          Math.abs(row.start_utc - session.startUtc) <= 1800 &&
          Math.abs(row.end_utc - session.endUtc) <= 1800,
      );
      if (sameNight) {
        toWrite.push({
          ...session,
          sourceTimezone: session.sourceTimezone || sameNight.source_timezone || null,
          qualityScore: session.qualityScore ?? sameNight.quality_score ?? null,
        });
        continue;
      }
    }
    toWrite.push(session);
  }

  const statements = toWrite.flatMap((session) => [
    env.DB.prepare("DELETE FROM sleep_sessions WHERE start_utc < ? AND end_utc > ?").bind(
      session.endUtc,
      session.startUtc,
    ),
    env.DB.prepare(
      `INSERT INTO sleep_sessions(
         id, start_utc, end_utc, source_timezone, asleep_sec, in_bed_sec,
         core_sec, deep_sec, rem_sec, awake_sec, unspecified_sec,
         efficiency, quality_score, awakenings, raw_json, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         start_utc = excluded.start_utc,
         end_utc = excluded.end_utc,
         source_timezone = excluded.source_timezone,
         asleep_sec = excluded.asleep_sec,
         in_bed_sec = excluded.in_bed_sec,
         core_sec = excluded.core_sec,
         deep_sec = excluded.deep_sec,
         rem_sec = excluded.rem_sec,
         awake_sec = excluded.awake_sec,
         unspecified_sec = excluded.unspecified_sec,
         efficiency = excluded.efficiency,
         quality_score = excluded.quality_score,
         awakenings = excluded.awakenings,
         raw_json = excluded.raw_json,
         updated_at = excluded.updated_at`,
    ).bind(
      session.id,
      session.startUtc,
      session.endUtc,
      session.sourceTimezone,
      session.asleepSec,
      session.inBedSec,
      session.coreSec,
      session.deepSec,
      session.remSec,
      session.awakeSec,
      session.unspecifiedSec,
      session.efficiency,
      session.qualityScore,
      session.awakenings,
      session.rawJson,
      now,
    ),
  ]);

  for (let index = 0; index < statements.length; index += 50) {
    await env.DB.batch(statements.slice(index, index + 50));
  }

  return { inserted: toWrite.length, skipped };
}

async function handleShortcutIngest(request, env, ctx) {
  if (!(await hasEventAuth(request, env))) return json({ error: "Unauthorized" }, 401);
  const raw = await request.text();
  let sleepText = raw;
  let parsedBody = null;
  let bodyOwnerTimeZone = null;
  try {
    const body = JSON.parse(raw);
    if (body && typeof body === "object") {
      parsedBody = body;
      sleepText = body.sleep ?? body.samplesText ?? "";
      if (isValidTimeZone(body.ownerTimeZone)) bodyOwnerTimeZone = body.ownerTimeZone;
    }
  } catch {}

  const settings = await getSettings(env);
  const ownerTimeZone = bodyOwnerTimeZone || settings.ownerTimeZone;
  if (bodyOwnerTimeZone && bodyOwnerTimeZone !== settings.ownerTimeZone) {
    await setSetting(env, "owner_timezone", bodyOwnerTimeZone);
  }

  const now = Math.floor(Date.now() / 1000);
  let healthAccepted = 0;
  let healthUpserted = 0;
  let healthSkipped = 0;
  let healthDeleted = 0;
  if (parsedBody) {
    const healthSamples = parseHealthIngest(parsedBody, { fallbackTimeZone: ownerTimeZone });
    healthAccepted = healthSamples.length;
    if (healthSamples.length) {
      const stats = await upsertHealthSamples(env, healthSamples, now);
      healthUpserted = stats.upserted;
      healthSkipped = stats.skipped;
      healthDeleted = stats.deleted;
    }
  }

  if (!String(sleepText || "").trim()) {
    const msg = healthUpserted || healthDeleted
      ? "shortcuts health sync (health only)"
      : healthSkipped
        ? "shortcuts health sync (health unchanged)"
        : "shortcuts health sync (no samples)";
    await recordSyncRun(env, {
      startedAt: now,
      finishedAt: now,
      recordCount: healthUpserted,
      coverageComplete: null,
      dataLatestAt: null,
      sourceLatestAt: now,
      message: msg,
    });
    return json({
      ok: true,
      samples: 0,
      sessions: 0,
      inserted: 0,
      skipped: 0,
      healthAccepted,
      healthUpserted,
      healthSkipped,
      healthDeleted,
    });
  }

  const samples = parseShortcutSleep(sleepText, { fallbackTimeZone: ownerTimeZone });
  if (!samples.length) return json({ error: "No valid sleep samples" }, 400);

  const sessions = aggregateShortcutSessions(samples, { sourceTimezone: ownerTimeZone });
  if (!sessions.length) {
    await recordSyncRun(env, {
      startedAt: now,
      finishedAt: now,
      recordCount: healthUpserted,
      coverageComplete: null,
      dataLatestAt: null,
      sourceLatestAt: now,
      message: "shortcuts health sync (no asleep stages yet)",
    });
    return json({
      ok: true,
      samples: samples.length,
      sessions: 0,
      inserted: 0,
      skipped: 0,
      healthAccepted,
      healthUpserted,
      healthSkipped,
      healthDeleted,
    });
  }

  const { inserted, skipped } = await insertSessions(env, sessions, now, { preserveWider: true });
  await recordSyncRun(env, {
    startedAt: now,
    finishedAt: now,
    recordCount: inserted + healthUpserted,
    coverageComplete: null,
    dataLatestAt: Math.max(...sessions.map((session) => session.endUtc)),
    sourceLatestAt: now,
    message:
      inserted || healthUpserted || healthDeleted
        ? "shortcuts health sync"
        : "shortcuts health sync (unchanged)",
  });
  if (inserted > 0) {
    ctx.waitUntil(ensureAnalyses(env).catch(() => {}));
  }
  return json({
    ok: true,
    samples: samples.length,
    sessions: sessions.length,
    inserted,
    skipped,
    healthAccepted,
    healthUpserted,
    healthSkipped,
    healthDeleted,
  });
}

async function handleHealthIngest(request, env) {
  if (!(await hasEventAuth(request, env))) return json({ error: "Unauthorized" }, 401);
  const raw = await request.text();
  let parsed = raw;
  let bodyOwnerTimeZone = null;
  try {
    const obj = JSON.parse(raw);
    parsed = obj;
    if (obj && typeof obj === "object" && isValidTimeZone(obj.ownerTimeZone)) {
      bodyOwnerTimeZone = obj.ownerTimeZone;
    }
  } catch {}

  const settings = await getSettings(env);
  const ownerTimeZone = bodyOwnerTimeZone || settings.ownerTimeZone;
  if (bodyOwnerTimeZone && bodyOwnerTimeZone !== settings.ownerTimeZone) {
    await setSetting(env, "owner_timezone", bodyOwnerTimeZone);
  }

  const now = Math.floor(Date.now() / 1000);
  const healthSamples = parseHealthIngest(parsed, { fallbackTimeZone: ownerTimeZone });
  if (!healthSamples.length) {
    return json({ ok: true, accepted: 0, upserted: 0, skipped: 0, deleted: 0, types: [] });
  }
  const { upserted, skipped, deleted } = await upsertHealthSamples(env, healthSamples, now);
  const types = [...new Set(healthSamples.map((s) => s.metricType))];
  return json({
    ok: true,
    accepted: healthSamples.length,
    upserted,
    skipped,
    deleted,
    types,
  });
}

async function handleMuseContext(request, env) {
  if (!(await hasEventAuth(request, env))) return json({ error: "Unauthorized" }, 401);
  const now = new Date();
  const nowSec = Math.floor(now.getTime() / 1000);
  const sinceUtc = nowSec - 130 * 24 * 60 * 60;
  const healthSinceUtc = nowSec - 14 * 24 * 60 * 60;
  const eventsSinceUtc = nowSec - 7 * 24 * 60 * 60;
  const [sessions, sync, settings, latestEvent, events, healthSamples] = await Promise.all([
    getSessions(env, { sinceUtc, limit: 3000 }),
    getLatestSync(env),
    getSettings(env),
    getLatestSleepEvent(env),
    getRecentSleepEvents(env, { sinceUtc: eventsSinceUtc, limit: 120 }),
    getHealthSamples(env, { sinceUtc: healthSinceUtc, limit: 8000 }),
  ]);

  const context = await buildMuseContext({
    now,
    settings,
    sessions,
    sync,
    events,
    latestEvent,
    healthSamples,
  });
  return json(context);
}

async function handleMusePublish(request, env) {
  if (!(await hasEventAuth(request, env))) return json({ error: "Unauthorized" }, 401);
  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object") {
    return json({ error: "Expected JSON body" }, 400);
  }

  const now = new Date();
  const nowSec = Math.floor(now.getTime() / 1000);
  const sinceUtc = nowSec - 130 * 24 * 60 * 60;
  const healthSinceUtc = nowSec - 48 * 3600;
  const [settings, sessions, latestEvent, healthSamples] = await Promise.all([
    getSettings(env),
    getSessions(env, { sinceUtc, limit: 3000 }),
    getLatestSleepEvent(env),
    getHealthSamples(env, { sinceUtc: healthSinceUtc, limit: 2000 }),
  ]);
  const healthSignals = summarizeHealthSignals(healthSamples, {
    now,
    ownerTimeZone: settings.ownerTimeZone,
  });
  const currentWatermark = computeMuseWatermark({
    now,
    ownerTimeZone: settings.ownerTimeZone,
    sessions,
    latestEvent,
    healthSignals,
  });
  const { snapshots } = await computePeriodSnapshots(sessions, settings, now);
  const { statusAssessment, statusStaleReason, analyses } = normalizeMusePublishPayload(body, {
    nowSec,
    snapshots,
    currentWatermark,
  });

  if (!statusAssessment && !statusStaleReason && !analyses.length) {
    return json({ error: "Provide statusAssessment and/or analyses" }, 400);
  }

  if (statusAssessment) {
    await setSetting(env, MUSE_STATUS_SETTING_KEY, JSON.stringify(statusAssessment));
  }

  for (const item of analyses) {
    await env.DB.prepare(
      `INSERT INTO analyses(
         period_type, period_start_utc, period_end_utc, generated_at,
         model, title, summary, body_md, metrics_json, metrics_hash
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(period_type, period_start_utc, period_end_utc) DO UPDATE SET
         generated_at = excluded.generated_at,
         model = excluded.model,
         title = excluded.title,
         summary = excluded.summary,
         body_md = excluded.body_md,
         metrics_json = excluded.metrics_json,
         metrics_hash = excluded.metrics_hash`,
    )
      .bind(
        item.periodType,
        item.periodStartUtc,
        item.periodEndUtc,
        item.generatedAt,
        item.model,
        item.title,
        item.summary,
        item.bodyMd,
        item.metricsJson,
        item.metricsHash,
      )
      .run();
  }

  return json({
    ok: true,
    statusUpdated: Boolean(statusAssessment),
    statusStaleReason,
    sleepProbability: statusAssessment?.sleepProbability ?? null,
    expiresAt: statusAssessment?.expiresAt ?? null,
    updatedAnalyses: analyses.map((a) => a.periodType),
  });
}

async function handleDashboard(request, env) {
  if (!(await isLoggedIn(request, env))) return json({ error: "Unauthorized" }, 401);
  const url = new URL(request.url);
  const days = Math.min(90, Math.max(1, Number(url.searchParams.get("days") || 90)));
  const now = new Date();
  const nowSec = Math.floor(now.getTime() / 1000);
  const sinceUtc = nowSec - days * 24 * 60 * 60;
  const statusSinceUtc = nowSec - 45 * 24 * 60 * 60;
  const querySessionsSinceUtc = Math.min(sinceUtc, statusSinceUtc);
  const eventsSinceUtc = nowSec - 7 * 24 * 60 * 60;
  const healthSinceUtc = nowSec - Math.min(days, 30) * 24 * 60 * 60;
  const [allSessions, sync, analyses, settings, latestEvent, events, rawMuseStatus, healthSamples] =
    await Promise.all([
      getSessions(env, { sinceUtc: querySessionsSinceUtc, limit: 2000 }),
      getLatestSync(env),
      getLatestAnalyses(env),
      getSettings(env),
      getLatestSleepEvent(env),
      getRecentSleepEvents(env, { sinceUtc: eventsSinceUtc, limit: 120 }),
      getSettingValue(env, MUSE_STATUS_SETTING_KEY),
      getHealthSamples(env, { sinceUtc: healthSinceUtc, limit: 8000 }),
    ]);
  const sessions = days >= 45 ? allSessions : allSessions.filter((s) => s.endUtc >= sinceUtc);
  const statusSessions = days <= 45 ? allSessions : allSessions.filter((s) => s.endUtc >= statusSinceUtc);

  let museStatus = null;
  if (rawMuseStatus) {
    try {
      museStatus = JSON.parse(rawMuseStatus);
    } catch {}
  }

  const deterministicStatus = inferSleepStatus({
    now,
    sessions: statusSessions,
    sync,
    ownerTimeZone: settings.ownerTimeZone,
    event: latestEvent,
  });
  const health = summarizeHealthSignals(healthSamples, {
    now,
    ownerTimeZone: settings.ownerTimeZone,
  });
  const latestSessionEndUtc = statusSessions.length
    ? Math.max(...statusSessions.map((s) => s.endUtc || 0))
    : 0;
  const stepsAfterAssessment = museStatus?.generatedAt
    ? healthSamples
        .filter((s) => s.metricType === "steps" && s.startUtc >= museStatus.generatedAt)
        .reduce((sum, s) => sum + (Number(s.value) || 0), 0)
    : 0;
  const status = mergeMuseStatusOverride(deterministicStatus, museStatus, {
    nowSec,
    latestSessionEndUtc,
    latestEventAt: latestEvent?.occurredAt || 0,
    stepsAfterAssessment,
    stepsToday: health?.realtime?.stepsToday ?? null,
  });

  return json({
    generatedAt: now.toISOString(),
    days,
    sessions: sessions.map((session) => ({
      ...session,
      startIso: new Date(session.startUtc * 1000).toISOString(),
      endIso: new Date(session.endUtc * 1000).toISOString(),
    })),
    events,
    sync,
    analyses,
    settings,
    status,
    health,
  });
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    try {
      if (url.pathname === "/api/health") {
        return json({
          ok: true,
          service: "sleep-dashboard",
          configured: {
            cloudflareAccess: Boolean(env.ACCESS_ALLOWED_EMAIL),
            ingestToken: Boolean(env.INGEST_TOKEN),
            eventToken: Boolean(env.EVENT_TOKEN),
            database: Boolean(env.DB),
            ai: env.ENABLE_WORKERS_AI === "true" && Boolean(env.AI),
            museApi: Boolean(env.EVENT_TOKEN || env.INGEST_TOKEN),
          },
        });
      }

      if (url.pathname.startsWith("/api/")) {
        await ensureSchema(env);
        if (url.pathname === "/api/dashboard" && request.method === "GET") {
          return handleDashboard(request, env);
        }
        if (url.pathname === "/api/ingest/sleep" && request.method === "POST") {
          return handleIngest(request, env, ctx);
        }
        if (url.pathname === "/api/ingest/shortcut" && request.method === "POST") {
          return handleShortcutIngest(request, env, ctx);
        }
        if (url.pathname === "/api/ingest/health" && request.method === "POST") {
          return handleHealthIngest(request, env);
        }
        if (url.pathname === "/api/ingest/event" && request.method === "POST") {
          return handleEventIngest(request, env);
        }
        if (url.pathname === "/api/ingest/muse/context" && request.method === "GET") {
          return handleMuseContext(request, env);
        }
        if (url.pathname === "/api/ingest/muse/publish" && request.method === "POST") {
          return handleMusePublish(request, env);
        }
        if (url.pathname === "/api/event-setup" && request.method === "GET") {
          return handleEventSetup(request, env);
        }
        return json({ error: "Not found" }, 404);
      }

      if (env.ASSETS) return env.ASSETS.fetch(request);
      return new Response("Sleep Dashboard", { headers: { "Content-Type": "text/plain" } });
    } catch (error) {
      console.error(error);
      return json({ error: "Internal server error" }, 500);
    }
  },

  async scheduled(_event, env, ctx) {
    ctx.waitUntil(
      (async () => {
        await ensureSchema(env);
        await ensureAnalyses(env);
      })(),
    );
  },
};
