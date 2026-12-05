const SCHEMA_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS sleep_sessions (
    id TEXT PRIMARY KEY,
    start_utc INTEGER NOT NULL,
    end_utc INTEGER NOT NULL,
    source_timezone TEXT,
    asleep_sec INTEGER NOT NULL DEFAULT 0,
    in_bed_sec INTEGER NOT NULL DEFAULT 0,
    core_sec INTEGER NOT NULL DEFAULT 0,
    deep_sec INTEGER NOT NULL DEFAULT 0,
    rem_sec INTEGER NOT NULL DEFAULT 0,
    awake_sec INTEGER NOT NULL DEFAULT 0,
    unspecified_sec INTEGER NOT NULL DEFAULT 0,
    efficiency REAL,
    quality_score REAL,
    awakenings INTEGER,
    raw_json TEXT,
    updated_at INTEGER NOT NULL
  )`,
  "CREATE INDEX IF NOT EXISTS idx_sleep_sessions_start_utc ON sleep_sessions(start_utc)",
  "CREATE INDEX IF NOT EXISTS idx_sleep_sessions_end_utc ON sleep_sessions(end_utc)",
  `CREATE TABLE IF NOT EXISTS sync_runs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    started_at INTEGER NOT NULL,
    finished_at INTEGER NOT NULL,
    status TEXT NOT NULL,
    record_count INTEGER NOT NULL DEFAULT 0,
    coverage_complete INTEGER,
    data_latest_at INTEGER,
    source_latest_at INTEGER,
    message TEXT
  )`,
  "CREATE INDEX IF NOT EXISTS idx_sync_runs_finished_at ON sync_runs(finished_at DESC)",
  `CREATE TABLE IF NOT EXISTS analyses (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    period_type TEXT NOT NULL,
    period_start_utc INTEGER NOT NULL,
    period_end_utc INTEGER NOT NULL,
    generated_at INTEGER NOT NULL,
    model TEXT NOT NULL,
    title TEXT NOT NULL,
    summary TEXT NOT NULL,
    body_md TEXT NOT NULL,
    metrics_json TEXT NOT NULL,
    metrics_hash TEXT NOT NULL,
    UNIQUE(period_type, period_start_utc, period_end_utc)
  )`,
  "CREATE INDEX IF NOT EXISTS idx_analyses_period_generated ON analyses(period_type, generated_at DESC)",
  `CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS sleep_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    event_type TEXT NOT NULL,
    occurred_at INTEGER NOT NULL,
    received_at INTEGER NOT NULL,
    source TEXT,
    raw_json TEXT
  )`,
  "CREATE INDEX IF NOT EXISTS idx_sleep_events_occurred_at ON sleep_events(occurred_at DESC)",
  `CREATE TABLE IF NOT EXISTS auth_attempts (
    ip_hash TEXT PRIMARY KEY,
    window_start INTEGER NOT NULL,
    count INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS health_samples (
    id TEXT PRIMARY KEY,
    metric_type TEXT NOT NULL,
    start_utc INTEGER NOT NULL,
    end_utc INTEGER NOT NULL,
    value REAL NOT NULL,
    unit TEXT,
    source TEXT,
    source_timezone TEXT,
    raw_json TEXT,
    updated_at INTEGER NOT NULL
  )`,
  "CREATE INDEX IF NOT EXISTS idx_health_samples_type_start ON health_samples(metric_type, start_utc DESC)",
  "CREATE INDEX IF NOT EXISTS idx_health_samples_start ON health_samples(start_utc DESC)",
];

let schemaPromise;

export function ensureSchema(env) {
  if (!schemaPromise) {
    schemaPromise = env.DB.batch(SCHEMA_STATEMENTS.map((sql) => env.DB.prepare(sql))).catch((error) => {
      schemaPromise = undefined;
      throw error;
    });
  }
  return schemaPromise;
}

function extractSessionStages(rawJson) {
  if (!rawJson) return null;
  const parsed = safeJsonParse(rawJson);
  if (!parsed || typeof parsed !== "object") return null;
  if (Array.isArray(parsed.segments)) {
    const valid = parsed.segments
      .filter(
        (seg) =>
          Array.isArray(seg) &&
          seg.length >= 3 &&
          Number.isFinite(seg[0]) &&
          Number.isFinite(seg[1]) &&
          seg[1] > seg[0] &&
          typeof seg[2] === "string",
      )
      .map(([startUtc, endUtc, stage]) => ({ startUtc, endUtc, stage }));
    return valid.length ? valid : null;
  }
  return null;
}

export function rowToSession(row) {
  let efficiency = row.efficiency;
  if (
    typeof row.id === "string" &&
    row.id.startsWith("shortcut-") &&
    Number.isFinite(efficiency) &&
    efficiency > 0 &&
    efficiency <= 1
  ) {
    efficiency = Math.round(efficiency * 1000) / 10;
  }
  return {
    id: row.id,
    startUtc: row.start_utc,
    endUtc: row.end_utc,
    sourceTimezone: row.source_timezone,
    asleepSec: row.asleep_sec,
    inBedSec: row.in_bed_sec,
    coreSec: row.core_sec,
    deepSec: row.deep_sec,
    remSec: row.rem_sec,
    awakeSec: row.awake_sec,
    unspecifiedSec: row.unspecified_sec,
    efficiency,
    qualityScore: row.quality_score,
    awakenings: row.awakenings,
    stages: extractSessionStages(row.raw_json),
    updatedAt: row.updated_at,
  };
}

export async function getSessions(env, { sinceUtc = 0, limit = 2000 } = {}) {
  const minStartUtc = sinceUtc > 0 ? Math.max(0, sinceUtc - 7 * 24 * 3600) : 0;
  const result = await env.DB.prepare(
    `SELECT * FROM sleep_sessions
     WHERE start_utc >= ?
       AND end_utc >= ?
     ORDER BY start_utc ASC
     LIMIT ?`,
  )
    .bind(minStartUtc, sinceUtc, limit)
    .all();
  return (result.results || []).map(rowToSession);
}

export async function getSettings(env) {
  const result = await env.DB.prepare("SELECT key, value FROM settings").all();
  const stored = Object.fromEntries((result.results || []).map((row) => [row.key, row.value]));
  return {
    ownerTimeZone: stored.owner_timezone || env.OWNER_TIMEZONE || "America/Vancouver",
    targetSleepMinutes: Number(stored.target_sleep_minutes || env.TARGET_SLEEP_MINUTES || 480),
    targetBedtime: stored.target_bedtime || env.TARGET_BEDTIME || "00:00",
    syncIntervalMinutes: Number(stored.sync_interval_minutes || env.SYNC_INTERVAL_MINUTES || 30),
  };
}

export async function setSetting(env, key, value) {
  await env.DB.prepare(
    `INSERT INTO settings(key, value, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
  )
    .bind(key, String(value), Math.floor(Date.now() / 1000))
    .run();
}

export async function getSettingValue(env, key) {
  const row = await env.DB.prepare("SELECT value FROM settings WHERE key = ?").bind(key).first();
  return row ? row.value : null;
}

export async function getLatestSleepEvent(env) {
  const row = await env.DB.prepare(
    `SELECT * FROM sleep_events
     WHERE event_type IN ('bedtime_start', 'winding_down', 'sleep_focus_on', 'sleep_focus_off', 'wake_up')
     ORDER BY occurred_at DESC
     LIMIT 1`,
  ).first();
  if (!row) return null;
  return {
    eventType: row.event_type,
    occurredAt: row.occurred_at,
    receivedAt: row.received_at,
    source: row.source,
  };
}

export async function getRecentSleepEvents(env, { sinceUtc = 0, limit = 120 } = {}) {
  const result = await env.DB.prepare(
    `SELECT event_type, occurred_at, received_at, source
     FROM sleep_events
     WHERE event_type != 'test_ping' AND occurred_at >= ?
     ORDER BY occurred_at ASC
     LIMIT ?`,
  )
    .bind(sinceUtc, limit)
    .all();
  return (result.results || []).map((row) => ({
    eventType: row.event_type,
    occurredAt: row.occurred_at,
    receivedAt: row.received_at,
    source: row.source,
  }));
}

export async function getLatestSync(env) {
  const row = await env.DB.prepare(
    "SELECT * FROM sync_runs ORDER BY finished_at DESC LIMIT 1",
  ).first();
  if (!row) return null;
  return {
    startedAt: row.started_at,
    finishedAt: row.finished_at,
    status: row.status,
    recordCount: row.record_count,
    coverageComplete: row.coverage_complete === null ? null : Boolean(row.coverage_complete),
    dataLatestAt: row.data_latest_at,
    sourceLatestAt: row.source_latest_at,
    message: row.message,
  };
}

export async function getLatestAnalyses(env) {
  const result = await env.DB.prepare(
    `SELECT a.*
     FROM analyses a
     JOIN (
       SELECT period_type, MAX(generated_at) AS generated_at
       FROM analyses
       GROUP BY period_type
     ) latest
       ON latest.period_type = a.period_type
      AND latest.generated_at = a.generated_at
     ORDER BY a.period_type`,
  ).all();
  return (result.results || []).map((row) => ({
    periodType: row.period_type,
    periodStartUtc: row.period_start_utc,
    periodEndUtc: row.period_end_utc,
    generatedAt: row.generated_at,
    model: row.model,
    title: row.title,
    summary: row.summary,
    bodyMd: row.body_md,
    metrics: safeJsonParse(row.metrics_json),
  }));
}

function sameMetricValue(a, b) {
  if (a === b) return true;
  const na = Number(a);
  const nb = Number(b);
  return Number.isFinite(na) && Number.isFinite(nb) && Math.abs(na - nb) <= 1e-6;
}

function isSameHealthSample(existing, incoming) {
  if (!existing) return false;
  if (!sameMetricValue(existing.value, incoming.value)) return false;
  const nextUnit = incoming.unit || null;
  if (nextUnit && existing.unit !== nextUnit) return false;
  const nextSource = incoming.source || "shortcuts";
  if (nextSource !== "shortcuts" && existing.source !== nextSource) return false;
  const nextTz = incoming.sourceTimezone || null;
  if (nextTz && existing.source_timezone !== nextTz) return false;
  return true;
}

export async function upsertHealthSamples(env, samples, now = Math.floor(Date.now() / 1000)) {
  if (!samples || !samples.length) return { upserted: 0, skipped: 0, deleted: 0 };

  const byMetric = new Map();
  for (const s of samples) {
    let bucket = byMetric.get(s.metricType);
    if (!bucket) {
      bucket = { minStart: s.startUtc, maxEnd: s.endUtc, incoming: new Map() };
      byMetric.set(s.metricType, bucket);
    } else {
      if (s.startUtc < bucket.minStart) bucket.minStart = s.startUtc;
      if (s.endUtc > bucket.maxEnd) bucket.maxEnd = s.endUtc;
    }
    bucket.incoming.set(s.id, s);
  }

  // Read existing samples in each metric's bounded span first so unchanged rows consume zero D1 row writes,
  // while still catching older wider-interval overlaps without scanning all historical rows.
  const MAX_HEALTH_SPAN_SEC = 7 * 24 * 3600;
  const metricEntries = [...byMetric.entries()];
  const selectStatements = metricEntries.map(([metricType, bucket]) => {
    const lookbackStart = Math.max(0, bucket.minStart - MAX_HEALTH_SPAN_SEC);
    return env.DB.prepare(
      `SELECT id, value, unit, source, source_timezone
       FROM health_samples
       WHERE metric_type = ?
         AND start_utc >= ?
         AND start_utc <= ?
         AND ((start_utc >= ? AND end_utc <= ?) OR (start_utc < ? AND end_utc > ?))`,
    ).bind(
      metricType,
      lookbackStart,
      bucket.maxEnd,
      bucket.minStart,
      bucket.maxEnd,
      bucket.maxEnd,
      bucket.minStart,
    );
  });

  const selectResults = [];
  for (let i = 0; i < selectStatements.length; i += 50) {
    const batchRes = await env.DB.batch(selectStatements.slice(i, i + 50));
    selectResults.push(...batchRes);
  }

  const toDeleteIds = [];
  const toUpsert = [];
  let skipped = 0;

  for (let i = 0; i < metricEntries.length; i += 1) {
    const [, bucket] = metricEntries[i];
    const existingRows = selectResults[i]?.results || [];
    const existingById = new Map();

    for (const row of existingRows) {
      if (!bucket.incoming.has(row.id)) {
        toDeleteIds.push(row.id);
      } else {
        existingById.set(row.id, row);
      }
    }

    for (const sample of bucket.incoming.values()) {
      const existing = existingById.get(sample.id);
      if (isSameHealthSample(existing, sample)) {
        skipped += 1;
      } else {
        toUpsert.push(sample);
      }
    }
  }

  const writeStatements = [];
  for (let i = 0; i < toDeleteIds.length; i += 50) {
    const chunk = toDeleteIds.slice(i, i + 50);
    const placeholders = chunk.map(() => "?").join(", ");
    writeStatements.push(
      env.DB.prepare(`DELETE FROM health_samples WHERE id IN (${placeholders})`).bind(...chunk),
    );
  }

  for (const s of toUpsert) {
    writeStatements.push(
      env.DB.prepare(
        `INSERT INTO health_samples(
           id, metric_type, start_utc, end_utc, value, unit, source, source_timezone, raw_json, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           value = excluded.value,
           unit = COALESCE(excluded.unit, health_samples.unit),
           source = COALESCE(excluded.source, health_samples.source),
           source_timezone = COALESCE(excluded.source_timezone, health_samples.source_timezone),
           raw_json = excluded.raw_json,
           updated_at = excluded.updated_at`,
      ).bind(
        s.id,
        s.metricType,
        s.startUtc,
        s.endUtc,
        s.value,
        s.unit || null,
        s.source || "shortcuts",
        s.sourceTimezone || null,
        s.rawJson || null,
        now,
      ),
    );
  }

  for (let i = 0; i < writeStatements.length; i += 50) {
    await env.DB.batch(writeStatements.slice(i, i + 50));
  }

  return {
    upserted: toUpsert.length,
    skipped,
    deleted: toDeleteIds.length,
  };
}

export async function getHealthSamples(env, { sinceUtc = 0, limit = 5000 } = {}) {
  const minStartUtc = sinceUtc > 0 ? Math.max(0, sinceUtc - 7 * 24 * 3600) : 0;
  const result = await env.DB.prepare(
    `SELECT id, metric_type, start_utc, end_utc, value, unit, source, source_timezone
     FROM health_samples
     WHERE start_utc >= ?
       AND end_utc >= ?
     ORDER BY start_utc ASC
     LIMIT ?`,
  )
    .bind(minStartUtc, sinceUtc, limit)
    .all();
  return (result.results || []).map((row) => ({
    id: row.id,
    metricType: row.metric_type,
    startUtc: row.start_utc,
    endUtc: row.end_utc,
    value: row.value,
    unit: row.unit,
    source: row.source,
    sourceTimezone: row.source_timezone,
  }));
}

function safeJsonParse(value) {
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}
