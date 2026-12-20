-- Solver stats-worker migration 7: additive aggregate tables + triggers for cheap D1 reads.
-- Safe to run more than once; deletes nothing. Run this BEFORE deploying the worker
-- that reads install_stats/install_days/install_modes/install_versions/install_errors/install_settings.
-- Stats are derived from events; raw events stay untouched and remain the source of truth.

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
  latest_last_mode_ts INTEGER NOT NULL DEFAULT 0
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

-- Backfill from existing raw events (idempotent upserts). Triggers are created below
-- so this backfill does not feed itself.
INSERT OR REPLACE INTO install_days (
  install_id, day, launches, answers, errors, tokens, tokens_in, tokens_out, tokens_unsplit,
  search_used, duration_sum, duration_count, conf_sum, conf_count
)
SELECT e.install_id, date((((e.ts) + CASE WHEN (e.ts) >= (CAST(strftime('%s', CAST(strftime('%Y', (e.ts) / 1000, 'unixepoch') AS INTEGER) || '-03-' || printf('%02d', (31 - CAST(strftime('%w', CAST(strftime('%Y', (e.ts) / 1000, 'unixepoch') AS INTEGER) || '-03-31') AS INTEGER))) || ' 01:00:00') AS INTEGER) * 1000) AND (e.ts) < (CAST(strftime('%s', CAST(strftime('%Y', (e.ts) / 1000, 'unixepoch') AS INTEGER) || '-10-' || printf('%02d', (31 - CAST(strftime('%w', CAST(strftime('%Y', (e.ts) / 1000, 'unixepoch') AS INTEGER) || '-10-31') AS INTEGER))) || ' 01:00:00') AS INTEGER) * 1000) THEN 10800000 ELSE 7200000 END)) / 1000, 'unixepoch') AS day,
  SUM(CASE WHEN e.event IN ('app_open','install') THEN 1 ELSE 0 END),
  SUM(CASE WHEN e.event = 'answer_success' THEN 1 ELSE 0 END),
  SUM(CASE WHEN e.event = 'answer_error' THEN 1 ELSE 0 END),
  SUM(CASE WHEN e.event = 'answer_success' THEN (CASE WHEN COALESCE(e.tokens,0) != 0 THEN e.tokens ELSE COALESCE(e.prompt_tokens,0) + COALESCE(e.completion_tokens,0) END) ELSE 0 END),
  SUM(CASE WHEN e.event = 'answer_success' THEN (CASE WHEN COALESCE(e.prompt_tokens,0) != 0 OR COALESCE(e.completion_tokens,0) != 0 THEN COALESCE(e.prompt_tokens,0) ELSE 0 END) ELSE 0 END),
  SUM(CASE WHEN e.event = 'answer_success' THEN (CASE WHEN COALESCE(e.prompt_tokens,0) != 0 OR COALESCE(e.completion_tokens,0) != 0 THEN COALESCE(e.completion_tokens,0) ELSE 0 END) ELSE 0 END),
  SUM(CASE WHEN e.event = 'answer_success' THEN (CASE WHEN COALESCE(e.prompt_tokens,0) = 0 AND COALESCE(e.completion_tokens,0) = 0 THEN (CASE WHEN COALESCE(e.tokens,0) != 0 THEN e.tokens ELSE COALESCE(e.prompt_tokens,0) + COALESCE(e.completion_tokens,0) END) ELSE 0 END) ELSE 0 END),
  SUM(CASE WHEN e.event = 'answer_success' AND e.search_used THEN 1 ELSE 0 END),
  SUM(CASE WHEN e.event = 'answer_success' AND e.duration_ms > 0 THEN e.duration_ms ELSE 0 END),
  SUM(CASE WHEN e.event = 'answer_success' AND e.duration_ms > 0 THEN 1 ELSE 0 END),
  SUM(CASE WHEN e.event = 'answer_success' AND e.confidence IS NOT NULL THEN e.confidence ELSE 0 END),
  SUM(CASE WHEN e.event = 'answer_success' AND e.confidence IS NOT NULL THEN 1 ELSE 0 END)
FROM events e
WHERE e.install_id != ''
GROUP BY e.install_id, day;

INSERT OR REPLACE INTO install_stats (
  install_id, first_ts, last_ts, first_day, last_day, launches, answers, errors, tokens,
  tokens_in, tokens_out, tokens_unsplit, search_used, duration_sum, duration_count,
  conf_sum, conf_count, has_overlay, has_started, has_answer, meaningful, internal, active_days,
  latest_event_ts, latest_event_id, latest_country, latest_country_ts, latest_manufacturer,
  latest_model, latest_android, latest_app_version, latest_last_mode, latest_last_mode_ts
)
SELECT s.install_id, s.first_ts, s.last_ts, date((((s.first_ts) + CASE WHEN (s.first_ts) >= (CAST(strftime('%s', CAST(strftime('%Y', (s.first_ts) / 1000, 'unixepoch') AS INTEGER) || '-03-' || printf('%02d', (31 - CAST(strftime('%w', CAST(strftime('%Y', (s.first_ts) / 1000, 'unixepoch') AS INTEGER) || '-03-31') AS INTEGER))) || ' 01:00:00') AS INTEGER) * 1000) AND (s.first_ts) < (CAST(strftime('%s', CAST(strftime('%Y', (s.first_ts) / 1000, 'unixepoch') AS INTEGER) || '-10-' || printf('%02d', (31 - CAST(strftime('%w', CAST(strftime('%Y', (s.first_ts) / 1000, 'unixepoch') AS INTEGER) || '-10-31') AS INTEGER))) || ' 01:00:00') AS INTEGER) * 1000) THEN 10800000 ELSE 7200000 END)) / 1000, 'unixepoch'), date((((s.last_ts) + CASE WHEN (s.last_ts) >= (CAST(strftime('%s', CAST(strftime('%Y', (s.last_ts) / 1000, 'unixepoch') AS INTEGER) || '-03-' || printf('%02d', (31 - CAST(strftime('%w', CAST(strftime('%Y', (s.last_ts) / 1000, 'unixepoch') AS INTEGER) || '-03-31') AS INTEGER))) || ' 01:00:00') AS INTEGER) * 1000) AND (s.last_ts) < (CAST(strftime('%s', CAST(strftime('%Y', (s.last_ts) / 1000, 'unixepoch') AS INTEGER) || '-10-' || printf('%02d', (31 - CAST(strftime('%w', CAST(strftime('%Y', (s.last_ts) / 1000, 'unixepoch') AS INTEGER) || '-10-31') AS INTEGER))) || ' 01:00:00') AS INTEGER) * 1000) THEN 10800000 ELSE 7200000 END)) / 1000, 'unixepoch'),
  s.launches, s.answers, s.errors, s.tokens, s.tokens_in, s.tokens_out, s.tokens_unsplit,
  s.search_used, s.duration_sum, s.duration_count, s.conf_sum, s.conf_count,
  s.has_overlay, s.has_started, s.has_answer, s.meaningful, s.internal,
  (SELECT COUNT(*) FROM install_days d WHERE d.install_id = s.install_id),
  le.ts, le.id, COALESCE(cn.country,''), COALESCE(cn.ts,0),
  COALESCE(le.manufacturer,''), COALESCE(le.model,''), COALESCE(le.android,''), COALESCE(le.app_version,''),
  COALESCE(am.mode,''), COALESCE(am.ts,0)
FROM (
  SELECT e.install_id, MIN(e.ts) AS first_ts, MAX(e.ts) AS last_ts,
    SUM(CASE WHEN e.event IN ('app_open','install') THEN 1 ELSE 0 END) AS launches,
    SUM(CASE WHEN e.event = 'answer_success' THEN 1 ELSE 0 END) AS answers,
    SUM(CASE WHEN e.event = 'answer_error' THEN 1 ELSE 0 END) AS errors,
    SUM(CASE WHEN e.event = 'answer_success' THEN (CASE WHEN COALESCE(e.tokens,0) != 0 THEN e.tokens ELSE COALESCE(e.prompt_tokens,0) + COALESCE(e.completion_tokens,0) END) ELSE 0 END) AS tokens,
    SUM(CASE WHEN e.event = 'answer_success' THEN (CASE WHEN COALESCE(e.prompt_tokens,0) != 0 OR COALESCE(e.completion_tokens,0) != 0 THEN COALESCE(e.prompt_tokens,0) ELSE 0 END) ELSE 0 END) AS tokens_in,
    SUM(CASE WHEN e.event = 'answer_success' THEN (CASE WHEN COALESCE(e.prompt_tokens,0) != 0 OR COALESCE(e.completion_tokens,0) != 0 THEN COALESCE(e.completion_tokens,0) ELSE 0 END) ELSE 0 END) AS tokens_out,
    SUM(CASE WHEN e.event = 'answer_success' THEN (CASE WHEN COALESCE(e.prompt_tokens,0) = 0 AND COALESCE(e.completion_tokens,0) = 0 THEN (CASE WHEN COALESCE(e.tokens,0) != 0 THEN e.tokens ELSE COALESCE(e.prompt_tokens,0) + COALESCE(e.completion_tokens,0) END) ELSE 0 END) ELSE 0 END) AS tokens_unsplit,
    SUM(CASE WHEN e.event = 'answer_success' AND e.search_used THEN 1 ELSE 0 END) AS search_used,
    SUM(CASE WHEN e.event = 'answer_success' AND e.duration_ms > 0 THEN e.duration_ms ELSE 0 END) AS duration_sum,
    SUM(CASE WHEN e.event = 'answer_success' AND e.duration_ms > 0 THEN 1 ELSE 0 END) AS duration_count,
    SUM(CASE WHEN e.event = 'answer_success' AND e.confidence IS NOT NULL THEN e.confidence ELSE 0 END) AS conf_sum,
    SUM(CASE WHEN e.event = 'answer_success' AND e.confidence IS NOT NULL THEN 1 ELSE 0 END) AS conf_count,
    MAX(CASE WHEN e.event = 'overlay_allowed' THEN 1 ELSE 0 END) AS has_overlay,
    MAX(CASE WHEN e.event = 'assistant_started' THEN 1 ELSE 0 END) AS has_started,
    MAX(CASE WHEN e.event = 'answer_success' THEN 1 ELSE 0 END) AS has_answer,
    MAX(CASE WHEN e.event IN ('overlay_allowed','assistant_started','answer_success','answer_error','prep_used','setting_change','icon_changed','bubble_color_changed','stealth_changed') THEN 1 ELSE 0 END) AS meaningful,
    MAX(CASE WHEN LOWER(COALESCE(e.manufacturer,'') || ' ' || COALESCE(e.model,'')) LIKE '%24116raccg%' OR LOWER(COALESCE(e.manufacturer,'') || ' ' || COALESCE(e.model,'')) LIKE '%sdk_gphone%' OR LOWER(COALESCE(e.manufacturer,'') || ' ' || COALESCE(e.model,'')) LIKE '%emulator%' OR LOWER(COALESCE(e.manufacturer,'') || ' ' || COALESCE(e.model,'')) LIKE '%android sdk built for%' OR LOWER(COALESCE(e.manufacturer,'') || ' ' || COALESCE(e.model,'')) LIKE '%android-x86_64%' OR LOWER(COALESCE(e.manufacturer,'') || ' ' || COALESCE(e.model,'')) LIKE '%generic_x86%' OR LOWER(COALESCE(e.manufacturer,'') || ' ' || COALESCE(e.model,'')) LIKE '%vbox86%' OR LOWER(COALESCE(e.manufacturer,'') || ' ' || COALESCE(e.model,'')) LIKE '%goldfish%' OR LOWER(COALESCE(e.manufacturer,'') || ' ' || COALESCE(e.model,'')) LIKE '%ranchu%' OR LOWER(COALESCE(e.manufacturer,'') || ' ' || COALESCE(e.model,'')) LIKE '%aosp on ia%' OR LOWER(COALESCE(e.manufacturer,'') || ' ' || COALESCE(e.model,'')) LIKE '%web (safari)%' OR LOWER(COALESCE(e.manufacturer,'') || ' ' || COALESCE(e.model,'')) LIKE '%android (browser)%' THEN 1 ELSE 0 END) AS internal
  FROM events e WHERE e.install_id != '' GROUP BY e.install_id
) s
JOIN (
  SELECT install_id, id, ts, manufacturer, model, android, app_version FROM (
    SELECT e.install_id, e.id, e.ts, e.manufacturer, e.model, e.android, e.app_version,
      ROW_NUMBER() OVER (PARTITION BY e.install_id ORDER BY e.ts DESC, e.id DESC) AS rn
    FROM events e WHERE e.install_id != ''
  ) WHERE rn = 1
) le ON le.install_id = s.install_id
LEFT JOIN (
  SELECT install_id, country, ts FROM (
    SELECT install_id, country, ts,
      ROW_NUMBER() OVER (PARTITION BY install_id ORDER BY ts DESC, country DESC) AS rn
    FROM events WHERE install_id != '' AND COALESCE(country,'') != ''
  ) WHERE rn = 1
) cn ON cn.install_id = s.install_id
LEFT JOIN (
  SELECT install_id, mode, ts FROM (
    SELECT install_id, mode, ts,
      ROW_NUMBER() OVER (PARTITION BY install_id ORDER BY ts DESC, mode DESC) AS rn
    FROM events WHERE install_id != '' AND event = 'answer_success' AND COALESCE(mode,'') != ''
  ) WHERE rn = 1
) am ON am.install_id = s.install_id;

INSERT OR REPLACE INTO install_modes (install_id, mode, answers, errors, duration_sum, duration_count)
SELECT e.install_id, COALESCE(e.mode,'') AS mode,
  SUM(CASE WHEN e.event = 'answer_success' THEN 1 ELSE 0 END),
  SUM(CASE WHEN e.event = 'answer_error' THEN 1 ELSE 0 END),
  SUM(CASE WHEN e.event = 'answer_success' AND e.duration_ms > 0 THEN e.duration_ms ELSE 0 END),
  SUM(CASE WHEN e.event = 'answer_success' AND e.duration_ms > 0 THEN 1 ELSE 0 END)
FROM events e
WHERE e.install_id != '' AND e.event IN ('answer_success','answer_error')
GROUP BY e.install_id, COALESCE(e.mode,'');

INSERT OR REPLACE INTO install_versions (install_id, version, answers, errors, launches, first_ts, last_ts, has_ios, has_android)
SELECT e.install_id, COALESCE(NULLIF(TRIM(e.app_version),''),'(невідома)') AS version,
  SUM(CASE WHEN e.event = 'answer_success' THEN 1 ELSE 0 END),
  SUM(CASE WHEN e.event = 'answer_error' THEN 1 ELSE 0 END),
  SUM(CASE WHEN e.event IN ('app_open','install') THEN 1 ELSE 0 END),
  MIN(e.ts), MAX(e.ts),
  MAX(CASE WHEN (LOWER(TRIM(COALESCE(e.app_version,''))) LIKE 'ios-%' OR UPPER(COALESCE(e.mode,'')) = 'IOS' OR LOWER(COALESCE(e.manufacturer,'')) = 'apple') THEN 1 ELSE 0 END),
  MAX(CASE WHEN (LOWER(TRIM(COALESCE(e.app_version,''))) LIKE 'ios-%' OR UPPER(COALESCE(e.mode,'')) = 'IOS' OR LOWER(COALESCE(e.manufacturer,'')) = 'apple') THEN 0 ELSE 1 END)
FROM events e WHERE e.install_id != ''
GROUP BY e.install_id, version;

INSERT OR REPLACE INTO install_errors (install_id, error, c)
SELECT e.install_id, COALESCE(e.error,''), COUNT(*)
FROM events e
WHERE e.install_id != '' AND e.event = 'answer_error'
GROUP BY e.install_id, COALESCE(e.error,'');

INSERT OR REPLACE INTO install_settings (install_id, setting_key, setting_value, ts)
SELECT install_id, k, v, ts FROM (
  SELECT install_id, k, v, ts,
    ROW_NUMBER() OVER (PARTITION BY install_id, k ORDER BY ts DESC, rid DESC) AS rn
  FROM (
    SELECT e.install_id, e.setting_key AS k, COALESCE(e.setting_value,'') AS v, e.ts, e.id AS rid
    FROM events e
    WHERE e.install_id != '' AND e.event = 'setting_change' AND COALESCE(e.setting_key,'') != ''
      AND LOWER(COALESCE(e.setting_key,'')) NOT LIKE '%provider%' AND LOWER(COALESCE(e.setting_key,'')) NOT LIKE '%model%' AND LOWER(COALESCE(e.setting_key,'')) NOT LIKE '%api_key%' AND LOWER(COALESCE(e.setting_key,'')) NOT LIKE '%api-key%' AND LOWER(COALESCE(e.setting_key,'')) NOT LIKE '%apikey%' AND LOWER(COALESCE(e.setting_key,'')) NOT LIKE '%own_key%' AND LOWER(COALESCE(e.setting_key,'')) NOT LIKE '%own-key%' AND LOWER(COALESCE(e.setting_key,'')) NOT LIKE '%ownkey%' AND LOWER(COALESCE(e.setting_key,'')) NOT LIKE '%token%' AND LOWER(COALESCE(e.setting_key,'')) NOT LIKE '%secret%' AND LOWER(COALESCE(e.setting_key,'')) NOT LIKE '%password%' AND LOWER(COALESCE(e.setting_key,'')) NOT LIKE '%passwd%' AND LOWER(COALESCE(e.setting_key,'')) NOT LIKE '%email%' AND LOWER(COALESCE(e.setting_key,'')) NOT LIKE '%base_url%' AND LOWER(COALESCE(e.setting_key,'')) NOT LIKE '%base-url%' AND LOWER(COALESCE(e.setting_key,'')) NOT LIKE '%baseurl%' AND LOWER(COALESCE(e.setting_key,'')) NOT LIKE '%endpoint%' AND LOWER(COALESCE(e.setting_key,'')) NOT LIKE '%authorization%'
    UNION ALL
    SELECT e.install_id, j.key AS k,
      CASE j.type WHEN 'true' THEN 'true' WHEN 'false' THEN 'false' WHEN 'null' THEN 'null' ELSE CAST(j.value AS TEXT) END AS v,
      e.ts, e.id AS rid
    FROM events e, json_each(CASE WHEN json_valid(e.setting_value) THEN e.setting_value ELSE '{}' END) j
    WHERE e.install_id != '' AND e.event = 'settings_snapshot' AND COALESCE(e.setting_value,'') != ''
      AND j.key != '' AND LOWER(COALESCE(j.key,'')) NOT LIKE '%provider%' AND LOWER(COALESCE(j.key,'')) NOT LIKE '%model%' AND LOWER(COALESCE(j.key,'')) NOT LIKE '%api_key%' AND LOWER(COALESCE(j.key,'')) NOT LIKE '%api-key%' AND LOWER(COALESCE(j.key,'')) NOT LIKE '%apikey%' AND LOWER(COALESCE(j.key,'')) NOT LIKE '%own_key%' AND LOWER(COALESCE(j.key,'')) NOT LIKE '%own-key%' AND LOWER(COALESCE(j.key,'')) NOT LIKE '%ownkey%' AND LOWER(COALESCE(j.key,'')) NOT LIKE '%token%' AND LOWER(COALESCE(j.key,'')) NOT LIKE '%secret%' AND LOWER(COALESCE(j.key,'')) NOT LIKE '%password%' AND LOWER(COALESCE(j.key,'')) NOT LIKE '%passwd%' AND LOWER(COALESCE(j.key,'')) NOT LIKE '%email%' AND LOWER(COALESCE(j.key,'')) NOT LIKE '%base_url%' AND LOWER(COALESCE(j.key,'')) NOT LIKE '%base-url%' AND LOWER(COALESCE(j.key,'')) NOT LIKE '%baseurl%' AND LOWER(COALESCE(j.key,'')) NOT LIKE '%endpoint%' AND LOWER(COALESCE(j.key,'')) NOT LIKE '%authorization%'
  )
) WHERE rn = 1;

-- Keep aggregate tables in sync with newly inserted raw events.
CREATE TRIGGER IF NOT EXISTS trg_events_ai_agg AFTER INSERT ON events
BEGIN
  -- Per-install lifetime profile (active_days checks install_days BEFORE it is created below).
  INSERT INTO install_stats (
    install_id, first_ts, last_ts, first_day, last_day, launches, answers, errors, tokens,
    tokens_in, tokens_out, tokens_unsplit, search_used, duration_sum, duration_count,
    conf_sum, conf_count, has_overlay, has_started, has_answer, meaningful, internal, active_days,
    latest_event_ts, latest_event_id, latest_country, latest_country_ts, latest_manufacturer,
    latest_model, latest_android, latest_app_version, latest_last_mode, latest_last_mode_ts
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
    CASE WHEN NEW.event = 'answer_success' AND COALESCE(NEW.mode,'') != '' THEN NEW.ts ELSE 0 END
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
