-- D10640 part 5 (#10640): which functions (sales, delivery, support, finance) a person holds on one opportunity.
--
-- A grant is ended, never deleted, so who could see what, and when, stays on record. One active row per person and function.
-- Grep first (D689 D-t): no grow_opportunity_grants table exists in schema_baseline.sql or any migration. Additive, and with
-- no row here access stays as it was. Only services/growOpportunityAccess.ts uses it.
CREATE TABLE IF NOT EXISTS grow_opportunity_grants (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  opportunity_id INTEGER NOT NULL REFERENCES grow_opportunities(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  function TEXT NOT NULL CHECK (function IN ('sales', 'delivery', 'support', 'finance')),
  granted_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  granted_at TEXT NOT NULL DEFAULT (datetime('now')),
  ended_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  ended_at TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_grow_opportunity_grants_active ON grow_opportunity_grants(opportunity_id, user_id, function) WHERE ended_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_grow_opportunity_grants_user ON grow_opportunity_grants(user_id, opportunity_id);
