-- Server-side LLM key pool + site password control.
-- Run on the existing solver-stats-db BEFORE deploying the updated worker.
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
INSERT OR IGNORE INTO control (key, value) VALUES ('site_password', '');
