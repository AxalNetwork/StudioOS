-- D10640 part 1 (#10640): one opportunity per customer of a venture, with its owner, next action, buyer criterion and
-- date. Scope, deliverables, collection and renewal get their own tables in later parts; nothing here records money.
--
-- KEYS are how a repeated import finds the opportunity it already made: the source system's own id, an email address,
-- or the customer's name when a row carries neither. A key names one opportunity of its venture, so two imports of one
-- row at the same time cannot both add it. An old email or name stays as a key, so an older export still matches.
-- EVENTS are the history, one per revision and append-only. UNIQUE (opportunity_id, revision) is also what refuses a
-- second save made from the same revision: its event, and the change beside it, fail together.
--
-- Grep first (D689 D-t): no grow_opportunities table exists in schema_baseline.sql or any migration. Additive.
-- Only services/growOpportunities.ts reads or writes these tables.
CREATE TABLE IF NOT EXISTS grow_opportunities (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uid TEXT NOT NULL UNIQUE CHECK (length(uid) BETWEEN 8 AND 64),
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 160),
  name_key TEXT NOT NULL CHECK (length(name_key) BETWEEN 1 AND 320),
  contact_name TEXT CHECK (contact_name IS NULL OR length(contact_name) BETWEEN 1 AND 160),
  contact_email TEXT CHECK (contact_email IS NULL OR length(contact_email) BETWEEN 3 AND 200),
  stage TEXT NOT NULL DEFAULT 'lead' CHECK (stage IN ('lead', 'qualified', 'paid_pilot', 'customer', 'lost')),
  owner_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  next_action TEXT CHECK (next_action IS NULL OR length(next_action) BETWEEN 1 AND 300),
  next_action_on TEXT CHECK (next_action_on IS NULL OR date(next_action_on) IS next_action_on),
  buyer_criterion TEXT CHECK (buyer_criterion IS NULL OR length(buyer_criterion) BETWEEN 1 AND 300),
  qualified_at TEXT,
  lost_reason TEXT CHECK (lost_reason IS NULL OR length(lost_reason) BETWEEN 1 AND 500),
  lost_on TEXT CHECK (lost_on IS NULL OR date(lost_on) IS lost_on),
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  CHECK ((stage = 'lost') = (lost_reason IS NOT NULL AND lost_on IS NOT NULL)),
  -- The owner is not here: a deleted account sets it to NULL, and the read then says what is missing.
  CHECK (stage IN ('lead', 'lost') OR (next_action IS NOT NULL AND next_action_on IS NOT NULL AND buyer_criterion IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS idx_grow_opportunities_next ON grow_opportunities(project_id, next_action_on, id);
CREATE INDEX IF NOT EXISTS idx_grow_opportunities_name ON grow_opportunities(project_id, name_key);

CREATE TABLE IF NOT EXISTS grow_opportunity_keys (
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  key TEXT NOT NULL CHECK (length(key) BETWEEN 5 AND 400),
  opportunity_id INTEGER NOT NULL REFERENCES grow_opportunities(id) ON DELETE CASCADE,
  PRIMARY KEY (project_id, key)
);
CREATE INDEX IF NOT EXISTS idx_grow_opportunity_keys_opportunity ON grow_opportunity_keys(opportunity_id);

CREATE TABLE IF NOT EXISTS grow_opportunity_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  opportunity_id INTEGER NOT NULL REFERENCES grow_opportunities(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL CHECK (revision >= 1),
  kind TEXT NOT NULL CHECK (kind IN ('added', 'imported', 'merged', 'changed')),
  changes_json TEXT NOT NULL CHECK (json_valid(changes_json)),
  by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (opportunity_id, revision)
);

-- The ON DELETE SET NULL of a departed person's id is the one change an event takes.
CREATE TRIGGER IF NOT EXISTS grow_opportunity_events_append_only BEFORE UPDATE ON grow_opportunity_events
WHEN NEW.by_user_id IS NOT NULL OR NEW.opportunity_id IS NOT OLD.opportunity_id OR NEW.revision IS NOT OLD.revision
  OR NEW.kind IS NOT OLD.kind OR NEW.changes_json IS NOT OLD.changes_json OR NEW.at IS NOT OLD.at
BEGIN SELECT RAISE(ABORT, 'grow_opportunity_event_append_only'); END;
