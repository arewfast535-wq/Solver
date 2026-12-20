-- migration10.sql — promo quota schedules and total question caps.
-- Run once on existing D1 databases AFTER migration9.sql and BEFORE deploying
-- the worker that reads these columns. Additive only; no data is deleted.
--
-- promo_codes.daily_limit_schedule: compact schedule "limit x days" entries,
--   e.g. "40x5,20x10,10x15" (empty = use flat daily_limit).
-- promo_codes.total_limit: lifetime reserved premium requests for the code
--   (0 = no total cap).
-- premium_entitlements.used_total: reserved requests under the current grant
--   (reset when a new code/entitlement is granted; used for total_limit).

ALTER TABLE promo_codes ADD COLUMN daily_limit_schedule TEXT DEFAULT '';
ALTER TABLE promo_codes ADD COLUMN total_limit INTEGER DEFAULT 0;
ALTER TABLE premium_entitlements ADD COLUMN used_total INTEGER DEFAULT 0;
