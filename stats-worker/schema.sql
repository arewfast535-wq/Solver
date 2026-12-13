-- Solver analytics schema for Cloudflare D1.
-- Fresh installs: run this whole file in the D1 console.
-- Existing databases: run migration.sql instead.

CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  install_id TEXT NOT NULL,
  event TEXT NOT NULL,
  ts INTEGER NOT NULL,
  country TEXT DEFAULT '',
  manufacturer TEXT DEFAULT '',
  model TEXT DEFAULT '',
  android TEXT DEFAULT '',
  app_version TEXT DEFAULT '',
  mode TEXT DEFAULT '',
  duration_ms INTEGER DEFAULT 0,
  confidence REAL,
  search_used INTEGER DEFAULT 0,
  error TEXT DEFAULT '',
  key_index INTEGER DEFAULT -1,
  question TEXT DEFAULT '',
  answer_text TEXT DEFAULT '',
  tokens INTEGER DEFAULT 0,
  prompt_tokens INTEGER DEFAULT 0,
  completion_tokens INTEGER DEFAULT 0,
  options_count INTEGER DEFAULT 0,
  options_json TEXT DEFAULT '',
  answer_letter TEXT DEFAULT '',
  explanation TEXT DEFAULT '',
  setting_key TEXT DEFAULT '',
  setting_value TEXT DEFAULT ''
);

CREATE INDEX IF NOT EXISTS idx_events_install ON events(install_id);
CREATE INDEX IF NOT EXISTS idx_events_ts ON events(ts);
CREATE INDEX IF NOT EXISTS idx_events_type ON events(event);
