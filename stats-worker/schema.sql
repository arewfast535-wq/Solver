-- Solver analytics schema for Cloudflare D1.
-- Fresh installs: run this whole file in the D1 console.
-- Existing databases: run migration.sql, migration2.sql, migration3.sql,
-- migration4.sql, migration5.sql, then migration6.sql in order BEFORE deploying the worker.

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
CREATE INDEX IF NOT EXISTS idx_events_type_ts ON events(event, ts);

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
  ('kill_message', ''),
  ('outdated_message', ''),
  ('gate_title', ''),
  ('gate_show_tg', '1'),
  ('gate_allow_later', '0'),
  ('tg_channel_url', 'https://t.me/qrewsolver'),
  ('site_password', ''),
  ('blocked_versions', '[]');

-- Legacy server-side key pool. Public model endpoints are closed; the table is
-- kept untouched (and copied to archived_llm_keys by migration5.sql) only so
-- historical data can be audited/restored. The new dashboard never shows keys
-- or providers.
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

-- In-app APK releases. APK bytes are stored in chunks (base64 text) because a
-- single D1 row is limited to ~2 MB. Only one release per platform should be
-- active; activating one deactivates the others (rollback = activate older).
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

-- Editable text presets for release notes, version blocks, gate messages and
-- ban reasons. The dashboard can apply, edit, add and delete presets.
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

-- Archive: explicit copies of the former key pool/access configuration.
-- The original tables are not deleted, so nothing is lost.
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
CREATE TABLE IF NOT EXISTS archived_control (
  key TEXT PRIMARY KEY,
  value TEXT DEFAULT '',
  archived_at INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS archived_user_access (
  install_id TEXT PRIMARY KEY,
  banned INTEGER DEFAULT 0,
  reason TEXT DEFAULT '',
  daily_limit INTEGER DEFAULT 0,
  updated_at INTEGER NOT NULL,
  archived_at INTEGER NOT NULL DEFAULT 0
);

-- Stored archive snapshots (chunked JSON) for one-click preservation and
-- download from the dashboard. Events remain in `events`; snapshots can also
-- include them on request.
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

-- Audit trail of owner actions (no secrets).
CREATE TABLE IF NOT EXISTS admin_actions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts INTEGER NOT NULL,
  action TEXT NOT NULL,
  target TEXT DEFAULT '',
  summary TEXT DEFAULT ''
);

-- One-time promo codes for premium access (e.g. Telegram giveaway winners).
-- `code` is the human-readable form (SOLVER-XXXX-XXXX-XXXX), `code_norm` is
-- uppercase alphanumeric-only for tolerant matching. Codes are single-use.
CREATE TABLE IF NOT EXISTS promo_codes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL,
  code_norm TEXT NOT NULL UNIQUE,
  label TEXT DEFAULT '',
  source TEXT DEFAULT '',
  duration_days INTEGER DEFAULT 30,
  created_at INTEGER NOT NULL,
  used_by TEXT DEFAULT '',
  used_at INTEGER DEFAULT 0,
  revoked INTEGER DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_promo_codes_used ON promo_codes(used_by);

-- Active premium entitlements keyed by the app's stable install_id.
CREATE TABLE IF NOT EXISTS premium_entitlements (
  install_id TEXT PRIMARY KEY,
  premium_until INTEGER NOT NULL DEFAULT 0,
  source TEXT DEFAULT '',
  code_norm TEXT DEFAULT '',
  updated_at INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_premium_entitlements_until ON premium_entitlements(premium_until);
