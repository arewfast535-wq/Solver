-- Access control: per-install bans/limits + global control values.
-- Run on the existing solver-stats-db BEFORE deploying the updated worker.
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
  ('tg_channel_url', 'https://t.me/qrewsolver');
