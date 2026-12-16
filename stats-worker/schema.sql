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

-- Access control: per-install bans/limits + global control values.
CREATE TABLE IF NOT EXISTS user_access (
  install_id TEXT PRIMARY KEY,
  banned INTEGER DEFAULT 0,
  reason TEXT DEFAULT '',
  daily_limit INTEGER DEFAULT 0,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS control (
  key TEXT PRIMARY KEY,
  value TEXT DEFAULT ''
);
INSERT OR IGNORE INTO control (key, value) VALUES
  ('min_version_code', '1'),
  ('kill_switch', '0'),
  ('gate_message', ''),
  ('tg_channel_url', 'https://t.me/qrewsolver'),
  ('site_password', ''),
  ('blocked_versions', '[]');

-- Server-side LLM key pool (managed from /admin, never bundled in the APK).
CREATE TABLE IF NOT EXISTS llm_keys (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  provider TEXT NOT NULL,
  label TEXT DEFAULT '',
  api_key TEXT NOT NULL,
  enabled INTEGER DEFAULT 1,
  created_at INTEGER NOT NULL,
  cooldown_until INTEGER DEFAULT 0,
  cooldown_reason TEXT DEFAULT '',
  last_used_ts INTEGER DEFAULT 0,
  last_ok_ts INTEGER DEFAULT 0,
  last_error_ts INTEGER DEFAULT 0,
  last_error TEXT DEFAULT '',
  success_count INTEGER DEFAULT 0,
  error_count INTEGER DEFAULT 0,
  usage_date TEXT DEFAULT '',
  usage_count INTEGER DEFAULT 0,
  model_usage TEXT DEFAULT '',
  tokens_in INTEGER DEFAULT 0,
  tokens_out INTEGER DEFAULT 0
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_llm_keys_provider_key ON llm_keys(provider, api_key);
