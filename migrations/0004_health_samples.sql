CREATE TABLE IF NOT EXISTS health_samples (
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
);

CREATE INDEX IF NOT EXISTS idx_health_samples_type_start ON health_samples(metric_type, start_utc DESC);
CREATE INDEX IF NOT EXISTS idx_health_samples_start ON health_samples(start_utc DESC);
