-- D10640 part 2 (#10640): what was proposed to a customer, what must be delivered, and whether the buyer accepted it.
--
-- PROPOSALS are versions. What one said (price, what changed, when it was sent) never changes; only its state does. At
-- most one is signed. A signed proposal is scope: no table or read here adds its price to cash or recurring revenue.
-- DELIVERABLES come from a signed version. DELIVERY EVENTS are their history, one per revision and append-only: added,
-- changed, sent, accepted, disputed, recovery. UNIQUE (deliverable_id, revision) refuses a second save from the same
-- revision, as in part 1.
--
-- Grep first (D689 D-t): none of these tables exists in schema_baseline.sql or any migration. Additive.
-- Only services/growOpportunityDelivery.ts reads or writes them.
CREATE TABLE IF NOT EXISTS grow_opportunity_proposals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uid TEXT NOT NULL UNIQUE CHECK (length(uid) BETWEEN 8 AND 64),
  opportunity_id INTEGER NOT NULL REFERENCES grow_opportunities(id) ON DELETE CASCADE,
  version INTEGER NOT NULL CHECK (version >= 1),
  price_cents INTEGER NOT NULL CHECK (price_cents >= 0),
  currency TEXT NOT NULL CHECK (length(currency) = 3),
  scope TEXT NOT NULL CHECK (length(scope) BETWEEN 1 AND 1000),
  sent_on TEXT NOT NULL CHECK (date(sent_on) IS sent_on),
  state TEXT NOT NULL DEFAULT 'sent' CHECK (state IN ('sent', 'signed', 'superseded', 'withdrawn')),
  signed_on TEXT CHECK (signed_on IS NULL OR date(signed_on) IS signed_on),
  closed_on TEXT CHECK (closed_on IS NULL OR date(closed_on) IS closed_on),
  recorded_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (opportunity_id, version),
  CHECK (state <> 'signed' OR signed_on IS NOT NULL),
  CHECK (state IN ('sent', 'signed') = (closed_on IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_grow_opportunity_proposals_signed ON grow_opportunity_proposals(opportunity_id) WHERE state = 'signed';

CREATE TRIGGER IF NOT EXISTS grow_opportunity_proposals_frozen BEFORE UPDATE ON grow_opportunity_proposals
WHEN NEW.uid IS NOT OLD.uid OR NEW.opportunity_id IS NOT OLD.opportunity_id OR NEW.version IS NOT OLD.version OR NEW.price_cents IS NOT OLD.price_cents
  OR NEW.currency IS NOT OLD.currency OR NEW.scope IS NOT OLD.scope OR NEW.sent_on IS NOT OLD.sent_on
BEGIN SELECT RAISE(ABORT, 'grow_opportunity_proposal_frozen'); END;

CREATE TABLE IF NOT EXISTS grow_opportunity_deliverables (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uid TEXT NOT NULL UNIQUE CHECK (length(uid) BETWEEN 8 AND 64),
  opportunity_id INTEGER NOT NULL REFERENCES grow_opportunities(id) ON DELETE CASCADE,
  proposal_id INTEGER NOT NULL REFERENCES grow_opportunity_proposals(id) ON DELETE CASCADE,
  title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
  delivers_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  due_on TEXT CHECK (due_on IS NULL OR date(due_on) IS due_on),
  state TEXT NOT NULL DEFAULT 'not_sent' CHECK (state IN ('not_sent', 'sent', 'accepted', 'disputed')),
  state_on TEXT CHECK (state_on IS NULL OR date(state_on) IS state_on),
  recovery INTEGER NOT NULL DEFAULT 0 CHECK (recovery IN (0, 1)),
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  CHECK ((state = 'not_sent') = (state_on IS NULL)),
  CHECK (recovery = 0 OR state = 'disputed')
);
CREATE INDEX IF NOT EXISTS idx_grow_opportunity_deliverables_opportunity ON grow_opportunity_deliverables(opportunity_id, id);

CREATE TABLE IF NOT EXISTS grow_opportunity_delivery_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  deliverable_id INTEGER NOT NULL REFERENCES grow_opportunity_deliverables(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL CHECK (revision >= 1),
  kind TEXT NOT NULL CHECK (kind IN ('added', 'changed', 'sent', 'accepted', 'disputed', 'recovery')),
  on_date TEXT CHECK (on_date IS NULL OR date(on_date) IS on_date),
  reason TEXT CHECK (reason IS NULL OR length(reason) BETWEEN 1 AND 1000),
  details_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(details_json)),
  by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (deliverable_id, revision),
  CHECK (kind NOT IN ('disputed', 'recovery') OR reason IS NOT NULL),
  CHECK (kind NOT IN ('sent', 'accepted', 'disputed') OR on_date IS NOT NULL)
);
CREATE TRIGGER IF NOT EXISTS grow_opportunity_delivery_events_append_only BEFORE UPDATE ON grow_opportunity_delivery_events
WHEN NEW.by_user_id IS NOT NULL OR NEW.deliverable_id IS NOT OLD.deliverable_id OR NEW.revision IS NOT OLD.revision OR NEW.kind IS NOT OLD.kind
  OR NEW.on_date IS NOT OLD.on_date OR NEW.reason IS NOT OLD.reason OR NEW.details_json IS NOT OLD.details_json OR NEW.at IS NOT OLD.at
BEGIN SELECT RAISE(ABORT, 'grow_opportunity_delivery_event_append_only'); END;
