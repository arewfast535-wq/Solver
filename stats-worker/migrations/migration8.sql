-- Solver stats-worker migration 8: add install_stats.event_count so the archive
-- event total comes from aggregate rows instead of COUNT(*) on events.
-- Run once on existing databases BEFORE deploying the worker that reads event_count.
-- Deletes nothing; raw events stay the source of truth.

ALTER TABLE install_stats ADD COLUMN event_count INTEGER NOT NULL DEFAULT 0;

UPDATE install_stats SET event_count = COALESCE(
  (SELECT COUNT(*) FROM events e WHERE e.install_id = install_stats.install_id), 0
);

DROP TRIGGER IF EXISTS trg_events_ai_agg;
CREATE TRIGGER trg_events_ai_agg AFTER INSERT ON events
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
