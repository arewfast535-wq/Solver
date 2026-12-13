-- Migration for existing solver-stats-db (run once via D1 console or wrangler).
ALTER TABLE events ADD COLUMN question TEXT DEFAULT '';
ALTER TABLE events ADD COLUMN answer_text TEXT DEFAULT '';
ALTER TABLE events ADD COLUMN tokens INTEGER DEFAULT 0;
ALTER TABLE events ADD COLUMN prompt_tokens INTEGER DEFAULT 0;
ALTER TABLE events ADD COLUMN completion_tokens INTEGER DEFAULT 0;
ALTER TABLE events ADD COLUMN options_count INTEGER DEFAULT 0;
