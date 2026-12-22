-- Statistics v3: full answer options for auditing + settings tracking.
-- Run on the existing solver-stats-db BEFORE deploying the updated workers.
ALTER TABLE events ADD COLUMN options_json TEXT DEFAULT '';
ALTER TABLE events ADD COLUMN answer_letter TEXT DEFAULT '';
ALTER TABLE events ADD COLUMN explanation TEXT DEFAULT '';
ALTER TABLE events ADD COLUMN setting_key TEXT DEFAULT '';
ALTER TABLE events ADD COLUMN setting_value TEXT DEFAULT '';
