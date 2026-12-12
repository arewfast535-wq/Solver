-- Solver analytics schema for Cloudflare D1.
-- Run this once in the D1 console (Console tab) after creating the database.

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
  key_index INTEGER DEFAULT -1
);

CREATE INDEX IF NOT EXISTS idx_events_install ON events(install_id);
CREATE INDEX IF NOT EXISTS idx_events_ts ON events(ts);
CREATE INDEX IF NOT EXISTS idx_events_type ON events(event);
