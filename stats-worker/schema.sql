-- Solver analytics schema for Cloudflare D1.
-- Fresh installs: run this whole file in the D1 console.
-- Existing databases: run migrations/migration.sql, migrations/migration2.sql,
-- migrations/migration3.sql, migrations/migration4.sql, migrations/migration5.sql,
-- migrations/migration6.sql, migrations/migration7.sql, migrations/migration8.sql,
-- migrations/migration9.sql, then migrations/migration10.sql in order
-- BEFORE deploying the worker.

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
  daily_limit INTEGER DEFAULT 0,
  daily_limit_schedule TEXT DEFAULT '',
  total_limit INTEGER DEFAULT 0,
  created_at INTEGER NOT NULL,
  used_by TEXT DEFAULT '',
  used_at INTEGER DEFAULT 0,
  revoked INTEGER DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_promo_codes_used ON promo_codes(used_by);

-- Active premium entitlements keyed by the app's stable install_id.
-- `daily_limit` is used for manual admin grants (0 = unlimited); code-based
-- entitlements read the live limit from promo_codes.daily_limit.
CREATE TABLE IF NOT EXISTS premium_entitlements (
  install_id TEXT PRIMARY KEY,
  premium_until INTEGER NOT NULL DEFAULT 0,
  source TEXT DEFAULT '',
  code_norm TEXT DEFAULT '',
  daily_limit INTEGER DEFAULT 0,
  used_total INTEGER DEFAULT 0,
  updated_at INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_premium_entitlements_until ON premium_entitlements(premium_until);

-- Custom OpenAI-compatible providers for the premium route (managed in
-- /admin -> «Промокоди»). Keys stay server-side and are never returned to
-- clients; the admin API only exposes a masked form.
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

-- Global premium route settings (single row id = 1): optional global daily
-- request cap and whether the legacy server pool stays as a fallback after
-- custom providers fail.
CREATE TABLE IF NOT EXISTS premium_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  global_daily_limit INTEGER DEFAULT 0,
  legacy_fallback INTEGER DEFAULT 1,
  updated_at INTEGER NOT NULL DEFAULT 0
);

-- Per-install daily usage of server premium answers (Kyiv calendar day).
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

-- Global daily request counter for the premium route (atomic cap enforcement).
CREATE TABLE IF NOT EXISTS premium_global_daily (
  day TEXT PRIMARY KEY,
  requests INTEGER DEFAULT 0,
  updated_at INTEGER DEFAULT 0
);

-- Aggregate tables (migration7.sql): per-install rollups maintained by triggers on
-- events so dashboard queries do not rescan the whole events table. Raw events
-- remain the source of truth; the backfill for existing databases lives in
-- migration7.sql. migration8.sql adds event_count for the archive event total.
CREATE TABLE IF NOT EXISTS install_stats (
  install_id TEXT PRIMARY KEY,
  first_ts INTEGER NOT NULL DEFAULT 0,
  last_ts INTEGER NOT NULL DEFAULT 0,
  first_day TEXT NOT NULL DEFAULT '',
  last_day TEXT NOT NULL DEFAULT '',
  launches INTEGER NOT NULL DEFAULT 0,
  answers INTEGER NOT NULL DEFAULT 0,
  errors INTEGER NOT NULL DEFAULT 0,
  tokens INTEGER NOT NULL DEFAULT 0,
  tokens_in INTEGER NOT NULL DEFAULT 0,
  tokens_out INTEGER NOT NULL DEFAULT 0,
  tokens_unsplit INTEGER NOT NULL DEFAULT 0,
  search_used INTEGER NOT NULL DEFAULT 0,
  duration_sum INTEGER NOT NULL DEFAULT 0,
  duration_count INTEGER NOT NULL DEFAULT 0,
  conf_sum REAL NOT NULL DEFAULT 0,
  conf_count INTEGER NOT NULL DEFAULT 0,
  has_overlay INTEGER NOT NULL DEFAULT 0,
  has_started INTEGER NOT NULL DEFAULT 0,
  has_answer INTEGER NOT NULL DEFAULT 0,
  meaningful INTEGER NOT NULL DEFAULT 0,
  internal INTEGER NOT NULL DEFAULT 0,
  active_days INTEGER NOT NULL DEFAULT 0,
  latest_event_ts INTEGER NOT NULL DEFAULT 0,
  latest_event_id INTEGER NOT NULL DEFAULT 0,
  latest_country TEXT NOT NULL DEFAULT '',
  latest_country_ts INTEGER NOT NULL DEFAULT 0,
  latest_manufacturer TEXT NOT NULL DEFAULT '',
  latest_model TEXT NOT NULL DEFAULT '',
  latest_android TEXT NOT NULL DEFAULT '',
  latest_app_version TEXT NOT NULL DEFAULT '',
  latest_last_mode TEXT NOT NULL DEFAULT '',
  latest_last_mode_ts INTEGER NOT NULL DEFAULT 0,
  event_count INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS install_days (
  install_id TEXT NOT NULL,
  day TEXT NOT NULL,
  launches INTEGER NOT NULL DEFAULT 0,
  answers INTEGER NOT NULL DEFAULT 0,
  errors INTEGER NOT NULL DEFAULT 0,
  tokens INTEGER NOT NULL DEFAULT 0,
  tokens_in INTEGER NOT NULL DEFAULT 0,
  tokens_out INTEGER NOT NULL DEFAULT 0,
  tokens_unsplit INTEGER NOT NULL DEFAULT 0,
  search_used INTEGER NOT NULL DEFAULT 0,
  duration_sum INTEGER NOT NULL DEFAULT 0,
  duration_count INTEGER NOT NULL DEFAULT 0,
  conf_sum REAL NOT NULL DEFAULT 0,
  conf_count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (install_id, day)
);
CREATE INDEX IF NOT EXISTS idx_install_days_day ON install_days(day);

CREATE TABLE IF NOT EXISTS install_modes (
  install_id TEXT NOT NULL,
  mode TEXT NOT NULL,
  answers INTEGER NOT NULL DEFAULT 0,
  errors INTEGER NOT NULL DEFAULT 0,
  duration_sum INTEGER NOT NULL DEFAULT 0,
  duration_count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (install_id, mode)
);

CREATE TABLE IF NOT EXISTS install_versions (
  install_id TEXT NOT NULL,
  version TEXT NOT NULL,
  answers INTEGER NOT NULL DEFAULT 0,
  errors INTEGER NOT NULL DEFAULT 0,
  launches INTEGER NOT NULL DEFAULT 0,
  first_ts INTEGER NOT NULL DEFAULT 0,
  last_ts INTEGER NOT NULL DEFAULT 0,
  has_ios INTEGER NOT NULL DEFAULT 0,
  has_android INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (install_id, version)
);

CREATE TABLE IF NOT EXISTS install_errors (
  install_id TEXT NOT NULL,
  error TEXT NOT NULL,
  c INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (install_id, error)
);

CREATE TABLE IF NOT EXISTS install_settings (
  install_id TEXT NOT NULL,
  setting_key TEXT NOT NULL,
  setting_value TEXT NOT NULL DEFAULT '',
  ts INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (install_id, setting_key)
);

-- Keep aggregate tables in sync with newly inserted raw events.
CREATE TRIGGER IF NOT EXISTS trg_events_ai_agg AFTER INSERT ON events
BEGIN
  -- Per-install lifetime profile (active_days checks install_days BEFORE it is created below).
  INSERT INTO install_stats (
    install_id, first_ts, last_ts, first_day, last_day, launches, answers, errors, tokens,
    tokens_in, tokens_out, tokens_unsplit, search_used, duration_sum, duration_count,
    conf_sum, conf_count, has_overlay, has_started, has_answer, meaningful, internal, active_days,
    latest_event_ts, latest_event_id, latest_country, latest_country_ts, latest_manufacturer,
    latest_model, latest_android, latest_app_version, latest_last_mode, latest_last_mode_ts, event_count
  )
  SELECT NEW.install_id, NEW.ts, NEW.ts, date((((NEW.ts) + CASE WHEN (NEW.ts) >= (CAST(strftime('%s', CAST(strftime('%Y', (NEW.ts) / 1000, 'unixepoch') AS INTEGER) || '-03-' || printf('%02d', (31 - CAST(strftime('%w', CAST(strftime('%Y', (NEW.ts) / 1000, 'unixepoch') AS INTEGER) || '-03-31') AS INTEGER))) || ' 01:00:00') AS INTEGER) * 1000) AND (NEW.ts) < (CAST(strftime('%s', CAST(strftime('%Y', (NEW.ts) / 1000, 'unixepoch') AS INTEGER) || '-10-' || printf('%02d', (31 - CAST(strftime('%w', CAST(strftime('%Y', (NEW.ts) / 1000, 'unixepoch') AS INTEGER) || '-10-31') AS INTEGER))) || ' 01:00:00') AS INTEGER) * 1000) THEN 10800000 ELSE 7200000 END)) / 1000, 'unixepoch'), date((((NEW.ts) + CASE WHEN (NEW.ts) >= (CAST(strftime('%s', CAST(strftime('%Y', (NEW.ts) / 1000, 'unixepoch') AS INTEGER) || '-03-' || printf('%02d', (31 - CAST(strftime('%w', CAST(strftime('%Y', (NEW.ts) / 1000, 'unixepoch') AS INTEGER) || '-03-31') AS INTEGER))) || ' 01:00:00') AS INTEGER) * 1000) AND (NEW.ts) < (CAST(strftime('%s', CAST(strftime('%Y', (NEW.ts) / 1000, 'unixepoch') AS INTEGER) || '-10-' || printf('%02d', (31 - CAST(strftime('%w', CAST(strftime('%Y', (NEW.ts) / 1000, 'unixepoch') AS INTEGER) || '-10-31') AS INTEGER))) || ' 01:00:00') AS INTEGER) * 1000) THEN 10800000 ELSE 7200000 END)) / 1000, 'unixepoch'),
    CASE WHEN NEW.event IN ('app_open','install') THEN 1 ELSE 0 END,
    CASE WHEN NEW.event = 'answer_success' THEN 1 ELSE 0 END,
    CASE WHEN NEW.event = 'answer_error' THEN 1 ELSE 0 END,
    CASE WHEN NEW.event = 'answer_success' THEN (CASE WHEN COALESCE(NEW.tokens,0) != 0 THEN NEW.tokens ELSE COALESCE(NEW.prompt_tokens,0) + COALESCE(NEW.completion_tokens,0) END) ELSE 0 END,
    CASE WHEN NEW.event = 'answer_success' THEN (CASE WHEN COALESCE(NEW.prompt_tokens,0) != 0 OR COALESCE(NEW.completion_tokens,0) != 0 THEN COALESCE(NEW.prompt_tokens,0) ELSE 0 END) ELSE 0 END,
    CASE WHEN NEW.event = 'answer_success' THEN (CASE WHEN COALESCE(NEW.prompt_tokens,0) != 0 OR COALESCE(NEW.completion_tokens,0) != 0 THEN COALESCE(NEW.completion_tokens,0) ELSE 0 END) ELSE 0 END,
    CASE WHEN NEW.event = 'answer_success' THEN (CASE WHEN COALESCE(NEW.prompt_tokens,0) = 0 AND COALESCE(NEW.completion_tokens,0) = 0 THEN (CASE WHEN COALESCE(NEW.tokens,0) != 0 THEN NEW.tokens ELSE COALESCE(NEW.prompt_tokens,0) + COALESCE(NEW.completion_tokens,0) END) ELSE 0 END) ELSE 0 END,
    CASE WHEN NEW.event = 'answer_success' AND NEW.search_used THEN 1 ELSE 0 END,
    CASE WHEN NEW.event = 'answer_success' AND NEW.duration_ms > 0 THEN NEW.duration_ms ELSE 0 END,
    CASE WHEN NEW.event = 'answer_success' AND NEW.duration_ms > 0 THEN 1 ELSE 0 END,
    CASE WHEN NEW.event = 'answer_success' AND NEW.confidence IS NOT NULL THEN NEW.confidence ELSE 0 END,
    CASE WHEN NEW.event = 'answer_success' AND NEW.confidence IS NOT NULL THEN 1 ELSE 0 END,
    CASE WHEN NEW.event = 'overlay_allowed' THEN 1 ELSE 0 END,
    CASE WHEN NEW.event = 'assistant_started' THEN 1 ELSE 0 END,
    CASE WHEN NEW.event = 'answer_success' THEN 1 ELSE 0 END,
    CASE WHEN NEW.event IN ('overlay_allowed','assistant_started','answer_success','answer_error','prep_used','setting_change','icon_changed','bubble_color_changed','stealth_changed') THEN 1 ELSE 0 END,
    CASE WHEN LOWER(COALESCE(NEW.manufacturer,'') || ' ' || COALESCE(NEW.model,'')) LIKE '%24116raccg%' OR LOWER(COALESCE(NEW.manufacturer,'') || ' ' || COALESCE(NEW.model,'')) LIKE '%sdk_gphone%' OR LOWER(COALESCE(NEW.manufacturer,'') || ' ' || COALESCE(NEW.model,'')) LIKE '%emulator%' OR LOWER(COALESCE(NEW.manufacturer,'') || ' ' || COALESCE(NEW.model,'')) LIKE '%android sdk built for%' OR LOWER(COALESCE(NEW.manufacturer,'') || ' ' || COALESCE(NEW.model,'')) LIKE '%android-x86_64%' OR LOWER(COALESCE(NEW.manufacturer,'') || ' ' || COALESCE(NEW.model,'')) LIKE '%generic_x86%' OR LOWER(COALESCE(NEW.manufacturer,'') || ' ' || COALESCE(NEW.model,'')) LIKE '%vbox86%' OR LOWER(COALESCE(NEW.manufacturer,'') || ' ' || COALESCE(NEW.model,'')) LIKE '%goldfish%' OR LOWER(COALESCE(NEW.manufacturer,'') || ' ' || COALESCE(NEW.model,'')) LIKE '%ranchu%' OR LOWER(COALESCE(NEW.manufacturer,'') || ' ' || COALESCE(NEW.model,'')) LIKE '%aosp on ia%' OR LOWER(COALESCE(NEW.manufacturer,'') || ' ' || COALESCE(NEW.model,'')) LIKE '%web (safari)%' OR LOWER(COALESCE(NEW.manufacturer,'') || ' ' || COALESCE(NEW.model,'')) LIKE '%android (browser)%' THEN 1 ELSE 0 END,
    CASE WHEN EXISTS (SELECT 1 FROM install_days d WHERE d.install_id = NEW.install_id AND d.day = date((((NEW.ts) + CASE WHEN (NEW.ts) >= (CAST(strftime('%s', CAST(strftime('%Y', (NEW.ts) / 1000, 'unixepoch') AS INTEGER) || '-03-' || printf('%02d', (31 - CAST(strftime('%w', CAST(strftime('%Y', (NEW.ts) / 1000, 'unixepoch') AS INTEGER) || '-03-31') AS INTEGER))) || ' 01:00:00') AS INTEGER) * 1000) AND (NEW.ts) < (CAST(strftime('%s', CAST(strftime('%Y', (NEW.ts) / 1000, 'unixepoch') AS INTEGER) || '-10-' || printf('%02d', (31 - CAST(strftime('%w', CAST(strftime('%Y', (NEW.ts) / 1000, 'unixepoch') AS INTEGER) || '-10-31') AS INTEGER))) || ' 01:00:00') AS INTEGER) * 1000) THEN 10800000 ELSE 7200000 END)) / 1000, 'unixepoch')) THEN 0 ELSE 1 END,
    NEW.ts, NEW.id, COALESCE(NEW.country,''),
    CASE WHEN COALESCE(NEW.country,'') != '' THEN NEW.ts ELSE 0 END,
    COALESCE(NEW.manufacturer,''), COALESCE(NEW.model,''), COALESCE(NEW.android,''), COALESCE(NEW.app_version,''),
    CASE WHEN NEW.event = 'answer_success' AND COALESCE(NEW.mode,'') != '' THEN NEW.mode ELSE '' END,
    CASE WHEN NEW.event = 'answer_success' AND COALESCE(NEW.mode,'') != '' THEN NEW.ts ELSE 0 END,
    1
  WHERE COALESCE(NEW.install_id,'') != ''
  ON CONFLICT(install_id) DO UPDATE SET
    first_day = CASE WHEN excluded.first_ts < first_ts THEN excluded.first_day ELSE first_day END,
    first_ts = MIN(first_ts, excluded.first_ts),
    last_day = CASE WHEN excluded.last_ts > last_ts THEN excluded.last_day ELSE last_day END,
    last_ts = MAX(last_ts, excluded.last_ts),
    launches = launches + excluded.launches,
    answers = answers + excluded.answers,
    errors = errors + excluded.errors,
    tokens = tokens + excluded.tokens,
    tokens_in = tokens_in + excluded.tokens_in,
    tokens_out = tokens_out + excluded.tokens_out,
    tokens_unsplit = tokens_unsplit + excluded.tokens_unsplit,
    search_used = search_used + excluded.search_used,
    duration_sum = duration_sum + excluded.duration_sum,
    duration_count = duration_count + excluded.duration_count,
    conf_sum = conf_sum + excluded.conf_sum,
    conf_count = conf_count + excluded.conf_count,
    has_overlay = MAX(has_overlay, excluded.has_overlay),
    has_started = MAX(has_started, excluded.has_started),
    has_answer = MAX(has_answer, excluded.has_answer),
    meaningful = MAX(meaningful, excluded.meaningful),
    internal = MAX(internal, excluded.internal),
    active_days = active_days + excluded.active_days,
    event_count = event_count + excluded.event_count,
    latest_country = CASE WHEN excluded.latest_country != '' AND (excluded.latest_country_ts > latest_country_ts OR (excluded.latest_country_ts = latest_country_ts AND excluded.latest_country > latest_country)) THEN excluded.latest_country ELSE latest_country END,
    latest_country_ts = CASE WHEN excluded.latest_country != '' AND (excluded.latest_country_ts > latest_country_ts OR (excluded.latest_country_ts = latest_country_ts AND excluded.latest_country > latest_country)) THEN excluded.latest_country_ts ELSE latest_country_ts END,
    latest_manufacturer = CASE WHEN excluded.latest_event_ts > latest_event_ts OR (excluded.latest_event_ts = latest_event_ts AND excluded.latest_event_id >= latest_event_id) THEN excluded.latest_manufacturer ELSE latest_manufacturer END,
    latest_model = CASE WHEN excluded.latest_event_ts > latest_event_ts OR (excluded.latest_event_ts = latest_event_ts AND excluded.latest_event_id >= latest_event_id) THEN excluded.latest_model ELSE latest_model END,
    latest_android = CASE WHEN excluded.latest_event_ts > latest_event_ts OR (excluded.latest_event_ts = latest_event_ts AND excluded.latest_event_id >= latest_event_id) THEN excluded.latest_android ELSE latest_android END,
    latest_app_version = CASE WHEN excluded.latest_event_ts > latest_event_ts OR (excluded.latest_event_ts = latest_event_ts AND excluded.latest_event_id >= latest_event_id) THEN excluded.latest_app_version ELSE latest_app_version END,
    latest_last_mode = CASE WHEN excluded.latest_last_mode != '' AND (excluded.latest_last_mode_ts > latest_last_mode_ts OR (excluded.latest_last_mode_ts = latest_last_mode_ts AND excluded.latest_last_mode > latest_last_mode)) THEN excluded.latest_last_mode ELSE latest_last_mode END,
    latest_last_mode_ts = CASE WHEN excluded.latest_last_mode != '' AND (excluded.latest_last_mode_ts > latest_last_mode_ts OR (excluded.latest_last_mode_ts = latest_last_mode_ts AND excluded.latest_last_mode > latest_last_mode)) THEN excluded.latest_last_mode_ts ELSE latest_last_mode_ts END,
    latest_event_id = CASE WHEN excluded.latest_event_ts > latest_event_ts OR (excluded.latest_event_ts = latest_event_ts AND excluded.latest_event_id >= latest_event_id) THEN excluded.latest_event_id ELSE latest_event_id END,
    latest_event_ts = MAX(latest_event_ts, excluded.latest_event_ts);

  -- Per-install per-day counters (only stats events UPDATE; all events keep the day row for activity).
  INSERT INTO install_days (
    install_id, day, launches, answers, errors, tokens, tokens_in, tokens_out, tokens_unsplit,
    search_used, duration_sum, duration_count, conf_sum, conf_count
  )
  SELECT NEW.install_id, date((((NEW.ts) + CASE WHEN (NEW.ts) >= (CAST(strftime('%s', CAST(strftime('%Y', (NEW.ts) / 1000, 'unixepoch') AS INTEGER) || '-03-' || printf('%02d', (31 - CAST(strftime('%w', CAST(strftime('%Y', (NEW.ts) / 1000, 'unixepoch') AS INTEGER) || '-03-31') AS INTEGER))) || ' 01:00:00') AS INTEGER) * 1000) AND (NEW.ts) < (CAST(strftime('%s', CAST(strftime('%Y', (NEW.ts) / 1000, 'unixepoch') AS INTEGER) || '-10-' || printf('%02d', (31 - CAST(strftime('%w', CAST(strftime('%Y', (NEW.ts) / 1000, 'unixepoch') AS INTEGER) || '-10-31') AS INTEGER))) || ' 01:00:00') AS INTEGER) * 1000) THEN 10800000 ELSE 7200000 END)) / 1000, 'unixepoch'),
    CASE WHEN NEW.event IN ('app_open','install') THEN 1 ELSE 0 END,
    CASE WHEN NEW.event = 'answer_success' THEN 1 ELSE 0 END,
    CASE WHEN NEW.event = 'answer_error' THEN 1 ELSE 0 END,
    CASE WHEN NEW.event = 'answer_success' THEN (CASE WHEN COALESCE(NEW.tokens,0) != 0 THEN NEW.tokens ELSE COALESCE(NEW.prompt_tokens,0) + COALESCE(NEW.completion_tokens,0) END) ELSE 0 END,
    CASE WHEN NEW.event = 'answer_success' THEN (CASE WHEN COALESCE(NEW.prompt_tokens,0) != 0 OR COALESCE(NEW.completion_tokens,0) != 0 THEN COALESCE(NEW.prompt_tokens,0) ELSE 0 END) ELSE 0 END,
    CASE WHEN NEW.event = 'answer_success' THEN (CASE WHEN COALESCE(NEW.prompt_tokens,0) != 0 OR COALESCE(NEW.completion_tokens,0) != 0 THEN COALESCE(NEW.completion_tokens,0) ELSE 0 END) ELSE 0 END,
    CASE WHEN NEW.event = 'answer_success' THEN (CASE WHEN COALESCE(NEW.prompt_tokens,0) = 0 AND COALESCE(NEW.completion_tokens,0) = 0 THEN (CASE WHEN COALESCE(NEW.tokens,0) != 0 THEN NEW.tokens ELSE COALESCE(NEW.prompt_tokens,0) + COALESCE(NEW.completion_tokens,0) END) ELSE 0 END) ELSE 0 END,
    CASE WHEN NEW.event = 'answer_success' AND NEW.search_used THEN 1 ELSE 0 END,
    CASE WHEN NEW.event = 'answer_success' AND NEW.duration_ms > 0 THEN NEW.duration_ms ELSE 0 END,
    CASE WHEN NEW.event = 'answer_success' AND NEW.duration_ms > 0 THEN 1 ELSE 0 END,
    CASE WHEN NEW.event = 'answer_success' AND NEW.confidence IS NOT NULL THEN NEW.confidence ELSE 0 END,
    CASE WHEN NEW.event = 'answer_success' AND NEW.confidence IS NOT NULL THEN 1 ELSE 0 END
  WHERE COALESCE(NEW.install_id,'') != '' AND NEW.event IN ('app_open','install','answer_success','answer_error')
  ON CONFLICT(install_id, day) DO UPDATE SET
    launches = launches + excluded.launches,
    answers = answers + excluded.answers,
    errors = errors + excluded.errors,
    tokens = tokens + excluded.tokens,
    tokens_in = tokens_in + excluded.tokens_in,
    tokens_out = tokens_out + excluded.tokens_out,
    tokens_unsplit = tokens_unsplit + excluded.tokens_unsplit,
    search_used = search_used + excluded.search_used,
    duration_sum = duration_sum + excluded.duration_sum,
    duration_count = duration_count + excluded.duration_count,
    conf_sum = conf_sum + excluded.conf_sum,
    conf_count = conf_count + excluded.conf_count;

  INSERT OR IGNORE INTO install_days (install_id, day)
  SELECT NEW.install_id, date((((NEW.ts) + CASE WHEN (NEW.ts) >= (CAST(strftime('%s', CAST(strftime('%Y', (NEW.ts) / 1000, 'unixepoch') AS INTEGER) || '-03-' || printf('%02d', (31 - CAST(strftime('%w', CAST(strftime('%Y', (NEW.ts) / 1000, 'unixepoch') AS INTEGER) || '-03-31') AS INTEGER))) || ' 01:00:00') AS INTEGER) * 1000) AND (NEW.ts) < (CAST(strftime('%s', CAST(strftime('%Y', (NEW.ts) / 1000, 'unixepoch') AS INTEGER) || '-10-' || printf('%02d', (31 - CAST(strftime('%w', CAST(strftime('%Y', (NEW.ts) / 1000, 'unixepoch') AS INTEGER) || '-10-31') AS INTEGER))) || ' 01:00:00') AS INTEGER) * 1000) THEN 10800000 ELSE 7200000 END)) / 1000, 'unixepoch')
  WHERE COALESCE(NEW.install_id,'') != '' AND NEW.event NOT IN ('app_open','install','answer_success','answer_error');

  INSERT INTO install_modes (install_id, mode, answers, errors, duration_sum, duration_count)
  SELECT NEW.install_id, COALESCE(NEW.mode,''),
    CASE WHEN NEW.event = 'answer_success' THEN 1 ELSE 0 END,
    CASE WHEN NEW.event = 'answer_error' THEN 1 ELSE 0 END,
    CASE WHEN NEW.event = 'answer_success' AND NEW.duration_ms > 0 THEN NEW.duration_ms ELSE 0 END,
    CASE WHEN NEW.event = 'answer_success' AND NEW.duration_ms > 0 THEN 1 ELSE 0 END
  WHERE COALESCE(NEW.install_id,'') != '' AND NEW.event IN ('answer_success','answer_error')
  ON CONFLICT(install_id, mode) DO UPDATE SET
    answers = answers + excluded.answers,
    errors = errors + excluded.errors,
    duration_sum = duration_sum + excluded.duration_sum,
    duration_count = duration_count + excluded.duration_count;

  INSERT INTO install_versions (install_id, version, answers, errors, launches, first_ts, last_ts, has_ios, has_android)
  SELECT NEW.install_id, COALESCE(NULLIF(TRIM(NEW.app_version),''),'(невідома)'),
    CASE WHEN NEW.event = 'answer_success' THEN 1 ELSE 0 END,
    CASE WHEN NEW.event = 'answer_error' THEN 1 ELSE 0 END,
    CASE WHEN NEW.event IN ('app_open','install') THEN 1 ELSE 0 END,
    NEW.ts, NEW.ts,
    CASE WHEN (LOWER(TRIM(COALESCE(NEW.app_version,''))) LIKE 'ios-%' OR UPPER(COALESCE(NEW.mode,'')) = 'IOS' OR LOWER(COALESCE(NEW.manufacturer,'')) = 'apple') THEN 1 ELSE 0 END,
    CASE WHEN (LOWER(TRIM(COALESCE(NEW.app_version,''))) LIKE 'ios-%' OR UPPER(COALESCE(NEW.mode,'')) = 'IOS' OR LOWER(COALESCE(NEW.manufacturer,'')) = 'apple') THEN 0 ELSE 1 END
  WHERE COALESCE(NEW.install_id,'') != ''
  ON CONFLICT(install_id, version) DO UPDATE SET
    answers = answers + excluded.answers,
    errors = errors + excluded.errors,
    launches = launches + excluded.launches,
    first_ts = MIN(first_ts, excluded.first_ts),
    last_ts = MAX(last_ts, excluded.last_ts),
    has_ios = MAX(has_ios, excluded.has_ios),
    has_android = MAX(has_android, excluded.has_android);

  INSERT INTO install_errors (install_id, error, c)
  SELECT NEW.install_id, COALESCE(NEW.error,''), 1
  WHERE COALESCE(NEW.install_id,'') != '' AND NEW.event = 'answer_error'
  ON CONFLICT(install_id, error) DO UPDATE SET c = c + 1;

  INSERT INTO install_settings (install_id, setting_key, setting_value, ts)
  SELECT NEW.install_id, NEW.setting_key, COALESCE(NEW.setting_value,''), NEW.ts
  WHERE COALESCE(NEW.install_id,'') != '' AND NEW.event = 'setting_change'
    AND COALESCE(NEW.setting_key,'') != '' AND LOWER(COALESCE(NEW.setting_key,'')) NOT LIKE '%provider%' AND LOWER(COALESCE(NEW.setting_key,'')) NOT LIKE '%model%' AND LOWER(COALESCE(NEW.setting_key,'')) NOT LIKE '%api_key%' AND LOWER(COALESCE(NEW.setting_key,'')) NOT LIKE '%api-key%' AND LOWER(COALESCE(NEW.setting_key,'')) NOT LIKE '%apikey%' AND LOWER(COALESCE(NEW.setting_key,'')) NOT LIKE '%own_key%' AND LOWER(COALESCE(NEW.setting_key,'')) NOT LIKE '%own-key%' AND LOWER(COALESCE(NEW.setting_key,'')) NOT LIKE '%ownkey%' AND LOWER(COALESCE(NEW.setting_key,'')) NOT LIKE '%token%' AND LOWER(COALESCE(NEW.setting_key,'')) NOT LIKE '%secret%' AND LOWER(COALESCE(NEW.setting_key,'')) NOT LIKE '%password%' AND LOWER(COALESCE(NEW.setting_key,'')) NOT LIKE '%passwd%' AND LOWER(COALESCE(NEW.setting_key,'')) NOT LIKE '%email%' AND LOWER(COALESCE(NEW.setting_key,'')) NOT LIKE '%base_url%' AND LOWER(COALESCE(NEW.setting_key,'')) NOT LIKE '%base-url%' AND LOWER(COALESCE(NEW.setting_key,'')) NOT LIKE '%baseurl%' AND LOWER(COALESCE(NEW.setting_key,'')) NOT LIKE '%endpoint%' AND LOWER(COALESCE(NEW.setting_key,'')) NOT LIKE '%authorization%'
  ON CONFLICT(install_id, setting_key) DO UPDATE SET
    setting_value = excluded.setting_value, ts = excluded.ts
  WHERE excluded.ts >= install_settings.ts AND excluded.setting_value != install_settings.setting_value;

  INSERT INTO install_settings (install_id, setting_key, setting_value, ts)
  SELECT NEW.install_id, j.key,
    CASE j.type WHEN 'true' THEN 'true' WHEN 'false' THEN 'false' WHEN 'null' THEN 'null' ELSE CAST(j.value AS TEXT) END,
    NEW.ts
  FROM json_each(CASE WHEN json_valid(NEW.setting_value) THEN NEW.setting_value ELSE '{}' END) AS j
  WHERE COALESCE(NEW.install_id,'') != '' AND NEW.event = 'settings_snapshot'
    AND COALESCE(NEW.setting_value,'') != '' AND j.key != '' AND LOWER(COALESCE(j.key,'')) NOT LIKE '%provider%' AND LOWER(COALESCE(j.key,'')) NOT LIKE '%model%' AND LOWER(COALESCE(j.key,'')) NOT LIKE '%api_key%' AND LOWER(COALESCE(j.key,'')) NOT LIKE '%api-key%' AND LOWER(COALESCE(j.key,'')) NOT LIKE '%apikey%' AND LOWER(COALESCE(j.key,'')) NOT LIKE '%own_key%' AND LOWER(COALESCE(j.key,'')) NOT LIKE '%own-key%' AND LOWER(COALESCE(j.key,'')) NOT LIKE '%ownkey%' AND LOWER(COALESCE(j.key,'')) NOT LIKE '%token%' AND LOWER(COALESCE(j.key,'')) NOT LIKE '%secret%' AND LOWER(COALESCE(j.key,'')) NOT LIKE '%password%' AND LOWER(COALESCE(j.key,'')) NOT LIKE '%passwd%' AND LOWER(COALESCE(j.key,'')) NOT LIKE '%email%' AND LOWER(COALESCE(j.key,'')) NOT LIKE '%base_url%' AND LOWER(COALESCE(j.key,'')) NOT LIKE '%base-url%' AND LOWER(COALESCE(j.key,'')) NOT LIKE '%baseurl%' AND LOWER(COALESCE(j.key,'')) NOT LIKE '%endpoint%' AND LOWER(COALESCE(j.key,'')) NOT LIKE '%authorization%'
  ON CONFLICT(install_id, setting_key) DO UPDATE SET
    setting_value = excluded.setting_value, ts = excluded.ts
  WHERE excluded.ts >= install_settings.ts AND excluded.setting_value != install_settings.setting_value;
END;
