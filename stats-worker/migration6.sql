-- Solver stats-worker migration 6: one-time promo codes + premium entitlements.
-- Safe to run more than once; deletes nothing. Run this BEFORE deploying the
-- worker that serves POST /api/promo/redeem and POST /api/premium/solve.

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

CREATE TABLE IF NOT EXISTS premium_entitlements (
  install_id TEXT PRIMARY KEY,
  premium_until INTEGER NOT NULL DEFAULT 0,
  source TEXT DEFAULT '',
  code_norm TEXT DEFAULT '',
  updated_at INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_premium_entitlements_until ON premium_entitlements(premium_until);
