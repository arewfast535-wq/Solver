-- Solver stats-worker migration 9: premium provider panel, daily limits and
-- usage statistics for the promo codes tab.
-- Run once on existing databases BEFORE deploying the worker that uses them
-- (after migration6.sql, migration7.sql and migration8.sql).
-- Adds promo_codes.daily_limit, premium_entitlements.daily_limit and new tables.
-- Deletes nothing.

ALTER TABLE promo_codes ADD COLUMN daily_limit INTEGER DEFAULT 0;
ALTER TABLE premium_entitlements ADD COLUMN daily_limit INTEGER DEFAULT 0;

CREATE TABLE IF NOT EXISTS premium_providers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT DEFAULT '',
  base_url TEXT NOT NULL,
  model TEXT NOT NULL,
  api_key TEXT NOT NULL,
  vision INTEGER DEFAULT 1,
  enabled INTEGER DEFAULT 1,
  priority INTEGER DEFAULT 100,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  last_used_ts INTEGER DEFAULT 0,
  last_ok_ts INTEGER DEFAULT 0,
  last_error_ts INTEGER DEFAULT 0,
  last_error TEXT DEFAULT '',
  success_count INTEGER DEFAULT 0,
  error_count INTEGER DEFAULT 0,
  tokens_in INTEGER DEFAULT 0,
  tokens_out INTEGER DEFAULT 0,
  cooldown_until INTEGER DEFAULT 0,
  cooldown_reason TEXT DEFAULT ''
);

CREATE TABLE IF NOT EXISTS premium_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  global_daily_limit INTEGER DEFAULT 0,
  legacy_fallback INTEGER DEFAULT 1,
  updated_at INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS premium_usage (
  install_id TEXT NOT NULL,
  day TEXT NOT NULL,
  code_norm TEXT DEFAULT '',
  requests INTEGER DEFAULT 0,
  success INTEGER DEFAULT 0,
  errors INTEGER DEFAULT 0,
  tokens_in INTEGER DEFAULT 0,
  tokens_out INTEGER DEFAULT 0,
  duration_sum INTEGER DEFAULT 0,
  duration_count INTEGER DEFAULT 0,
  last_ts INTEGER DEFAULT 0,
  last_provider TEXT DEFAULT '',
  last_model TEXT DEFAULT '',
  PRIMARY KEY (install_id, day)
);
CREATE INDEX IF NOT EXISTS idx_premium_usage_day ON premium_usage(day);
CREATE INDEX IF NOT EXISTS idx_premium_usage_code ON premium_usage(code_norm);

CREATE TABLE IF NOT EXISTS premium_global_daily (
  day TEXT PRIMARY KEY,
  requests INTEGER DEFAULT 0,
  updated_at INTEGER DEFAULT 0
);
