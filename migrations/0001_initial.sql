CREATE TABLE IF NOT EXISTS sleep_sessions (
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
);

CREATE INDEX IF NOT EXISTS idx_sleep_sessions_start_utc
  ON sleep_sessions(start_utc);
CREATE INDEX IF NOT EXISTS idx_sleep_sessions_end_utc
  ON sleep_sessions(end_utc);

CREATE TABLE IF NOT EXISTS sync_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  started_at INTEGER NOT NULL,
  finished_at INTEGER NOT NULL,
  status TEXT NOT NULL,
  record_count INTEGER NOT NULL DEFAULT 0,
  coverage_complete INTEGER,
  data_latest_at INTEGER,
  source_latest_at INTEGER,
  message TEXT
);

CREATE INDEX IF NOT EXISTS idx_sync_runs_finished_at
  ON sync_runs(finished_at DESC);

CREATE TABLE IF NOT EXISTS analyses (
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
);

CREATE INDEX IF NOT EXISTS idx_analyses_period_generated
  ON analyses(period_type, generated_at DESC);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS auth_attempts (
  ip_hash TEXT PRIMARY KEY,
  window_start INTEGER NOT NULL,
  count INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);
