CREATE TABLE IF NOT EXISTS sleep_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_type TEXT NOT NULL,
  occurred_at INTEGER NOT NULL,
  received_at INTEGER NOT NULL,
  source TEXT,
  raw_json TEXT
);
CREATE INDEX IF NOT EXISTS idx_sleep_events_occurred_at ON sleep_events(occurred_at DESC);
