-- D10640 part 12 (#10640): which functions (sales, delivery, support, finance) a person holds in an operating partner's
-- firm, and the account Axal HQ chose to set them when no account has the firm's own email.
--
-- A row is ended, never deleted, so who could see what, and when, stays on record. One active row per person and function,
-- and one chosen account per firm. Grep first (D689 D-t): no table of either name exists in schema_baseline.sql or any
-- migration. Additive: with no row here, access stays as it was. Only services/partnerFirmAccess.ts uses them.
CREATE TABLE IF NOT EXISTS partner_firm_grants (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  partner_id INTEGER NOT NULL REFERENCES partners(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  function TEXT NOT NULL CHECK (function IN ('sales', 'delivery', 'support', 'finance')),
  granted_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  granted_at TEXT NOT NULL DEFAULT (datetime('now')),
  ended_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  ended_at TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_partner_firm_grants_active ON partner_firm_grants(partner_id, user_id, function) WHERE ended_at IS NULL;

CREATE TABLE IF NOT EXISTS partner_firm_leads (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  partner_id INTEGER NOT NULL REFERENCES partners(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  chosen_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  chosen_at TEXT NOT NULL DEFAULT (datetime('now')),
  ended_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  ended_at TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_partner_firm_leads_active ON partner_firm_leads(partner_id) WHERE ended_at IS NULL;
