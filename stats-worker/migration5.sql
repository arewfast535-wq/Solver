-- Statistics site v2 (2026-12-18): archive former pool data, add APK releases,
-- editable presets, archive snapshots and owner audit log.
-- Run on the existing solver-stats-db BEFORE deploying the new stats-worker.
-- Nothing is deleted: old keys/providers are copied to archived_* tables and
-- stay hidden from the new dashboard (downloadable from the archive only).

CREATE INDEX IF NOT EXISTS idx_events_type_ts ON events(event, ts);

INSERT OR IGNORE INTO control (key, value) VALUES
  ('kill_message', ''),
  ('outdated_message', ''),
  ('gate_title', ''),
  ('gate_show_tg', '1'),
  ('gate_allow_later', '0');

CREATE TABLE IF NOT EXISTS releases (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  platform TEXT NOT NULL DEFAULT 'android',
  version TEXT NOT NULL,
  version_code INTEGER DEFAULT 0,
  title TEXT DEFAULT '',
  notes TEXT DEFAULT '',
  apk_name TEXT DEFAULT 'Solver.apk',
  apk_size INTEGER DEFAULT 0,
  apk_sha256 TEXT DEFAULT '',
  package_name TEXT DEFAULT '',
  active INTEGER DEFAULT 0,
  published_at INTEGER DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  downloads INTEGER DEFAULT 0,
  options_json TEXT DEFAULT '{}',
  preset_name TEXT DEFAULT '',
  mirror_github INTEGER DEFAULT 0,
  github_release_url TEXT DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_releases_active ON releases(active, platform, published_at);
CREATE TABLE IF NOT EXISTS release_apk_chunks (
  release_id INTEGER NOT NULL,
  idx INTEGER NOT NULL,
  data TEXT NOT NULL,
  PRIMARY KEY (release_id, idx)
);

CREATE TABLE IF NOT EXISTS presets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,
  name TEXT NOT NULL,
  title TEXT DEFAULT '',
  body TEXT DEFAULT '',
  builtin INTEGER DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_presets_kind_name ON presets(kind, name);

INSERT OR IGNORE INTO presets (kind, name, title, body, builtin, created_at, updated_at) VALUES
  ('release', 'Що нового', 'Solver {version} — що нового', 'Що нового у версії {version}:
•

Оновлення вже доступне в застосунку.', 1, 1766000000000, 1766000000000),
  ('release', 'Багфікс', 'Solver {version} — виправлення', 'Виправлено:
•

Рекомендуємо оновитися до нової версії.', 1, 1766000000000, 1766000000000),
  ('release', 'Критичне оновлення', 'Важливе оновлення Solver {version}', 'Потрібно оновити застосунок:
•

Після оновлення Solver працюватиме стабільно.', 1, 1766000000000, 1766000000000),
  ('release', 'Тільки зміни', '', '• ', 1, 1766000000000, 1766000000000),
  ('block', 'Застаріла версія', 'Потрібне оновлення', 'Ця версія Solver ({version}) застаріла й більше не підтримується. Оновіть застосунок до актуальної версії.', 1, 1766000000000, 1766000000000),
  ('block', 'Версію заблоковано', 'Версію заблоковано', 'Версія Solver {version} заблокована адміністратором. Оновіть застосунок, щоб продовжити користуватися.', 1, 1766000000000, 1766000000000),
  ('block', 'Критична помилка', 'Потрібне оновлення', 'У версії {version} знайдено критичну помилку. Будь ласка, оновіться до останньої версії.', 1, 1766000000000, 1766000000000),
  ('block', 'Перехід на нову версію', 'Доступне оновлення', 'Вийшла нова версія Solver. Оновіть застосунок, щоб отримати виправлення й покращення.', 1, 1766000000000, 1766000000000),
  ('gate', 'Технічні роботи', 'Сервіс тимчасово недоступний', 'На Solver зараз проводяться технічні роботи. Спробуйте пізніше.', 1, 1766000000000, 1766000000000),
  ('gate', 'Сервіс зупинено', 'Сервіс тимчасово зупинено', 'Сервіс тимчасово зупинено власником. Спробуйте пізніше або слідкуйте за Telegram-каналом.', 1, 1766000000000, 1766000000000),
  ('gate', 'Застаріла версія', 'Потрібне оновлення', 'Ви користуєтеся застарілою версією Solver. Оновіть застосунок, щоб продовжити користуватися.', 1, 1766000000000, 1766000000000),
  ('ban', 'Порушення правил', '', 'Порушення правил використання Solver.', 1, 1766000000000, 1766000000000),
  ('ban', 'Підозріла активність', '', 'Підозріла активність. Зверніться до власника.', 1, 1766000000000, 1766000000000);

CREATE TABLE IF NOT EXISTS archived_llm_keys (
  id INTEGER PRIMARY KEY,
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
  tokens_out INTEGER DEFAULT 0,
  archived_at INTEGER NOT NULL DEFAULT 0
);
INSERT OR IGNORE INTO archived_llm_keys (
  id, provider, label, api_key, enabled, created_at, cooldown_until, cooldown_reason,
  last_used_ts, last_ok_ts, last_error_ts, last_error, success_count, error_count,
  usage_date, usage_count, model_usage, tokens_in, tokens_out, archived_at
)
SELECT
  id, provider, label, api_key, enabled, created_at, cooldown_until, cooldown_reason,
  last_used_ts, last_ok_ts, last_error_ts, last_error, success_count, error_count,
  usage_date, usage_count, model_usage, tokens_in, tokens_out,
  CAST(strftime('%s','now') AS INTEGER) * 1000
FROM llm_keys;

CREATE TABLE IF NOT EXISTS archived_control (
  key TEXT PRIMARY KEY,
  value TEXT DEFAULT '',
  archived_at INTEGER NOT NULL DEFAULT 0
);
INSERT OR IGNORE INTO archived_control (key, value, archived_at)
SELECT key, value, CAST(strftime('%s','now') AS INTEGER) * 1000 FROM control;

CREATE TABLE IF NOT EXISTS archived_user_access (
  install_id TEXT PRIMARY KEY,
  banned INTEGER DEFAULT 0,
  reason TEXT DEFAULT '',
  daily_limit INTEGER DEFAULT 0,
  updated_at INTEGER NOT NULL,
  archived_at INTEGER NOT NULL DEFAULT 0
);
INSERT OR IGNORE INTO archived_user_access (install_id, banned, reason, daily_limit, updated_at, archived_at)
SELECT install_id, banned, reason, daily_limit, updated_at, CAST(strftime('%s','now') AS INTEGER) * 1000 FROM user_access;

CREATE TABLE IF NOT EXISTS archive_snapshots (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at INTEGER NOT NULL,
  kind TEXT NOT NULL DEFAULT 'legacy',
  title TEXT DEFAULT '',
  note TEXT DEFAULT '',
  meta_json TEXT DEFAULT '{}',
  sha256 TEXT DEFAULT '',
  size_bytes INTEGER DEFAULT 0,
  chunk_count INTEGER DEFAULT 0
);
CREATE TABLE IF NOT EXISTS archive_chunks (
  snapshot_id INTEGER NOT NULL,
  idx INTEGER NOT NULL,
  data TEXT NOT NULL,
  PRIMARY KEY (snapshot_id, idx)
);

CREATE TABLE IF NOT EXISTS admin_actions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts INTEGER NOT NULL,
  action TEXT NOT NULL,
  target TEXT DEFAULT '',
  summary TEXT DEFAULT ''
);
