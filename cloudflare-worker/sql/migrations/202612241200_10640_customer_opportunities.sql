-- D10640 part 1 (#10640): one customer opportunity links five separately dated states: next action, scope,
-- deliverables, collection and renewal. Every figure is one a member of the venture recorded; no row here sends a
-- message, charges a card or moves money. Money is whole cents with its currency.
CREATE TABLE IF NOT EXISTS customer_opportunities (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uid TEXT NOT NULL UNIQUE,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  -- The Grow customer it is about, when the venture has a record of one.
  contact_uid TEXT,
  account TEXT NOT NULL,
  title TEXT NOT NULL,
  -- What a repeated import matches: the source's own id, else the account and title in one spelling.
  source_ref TEXT,
  name_key TEXT NOT NULL,
  owner_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  next_action TEXT,
  next_action_on TEXT,
  buyer_criterion TEXT,
  qualified_on TEXT,
  renewal_due_on TEXT,
  closed_on TEXT,
  closed_reason TEXT,
  -- Goes up on every change to this row, so an edit made against an older reading is refused.
  revision INTEGER NOT NULL DEFAULT 1,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  -- A qualified lead has a next action, a buyer criterion and a date. The owner is checked by the Worker, because
  -- an account that is removed empties it.
  CHECK (qualified_on IS NULL OR closed_on IS NOT NULL OR (next_action IS NOT NULL AND next_action_on IS NOT NULL AND buyer_criterion IS NOT NULL)),
  CHECK (closed_on IS NULL OR closed_reason IS NOT NULL)
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_customer_opportunities_ref ON customer_opportunities(project_id, source_ref) WHERE source_ref IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_customer_opportunities_name ON customer_opportunities(project_id, name_key) WHERE source_ref IS NULL;
CREATE INDEX IF NOT EXISTS ix_customer_opportunities_name ON customer_opportunities(project_id, name_key);

-- Who may do what on one opportunity. The venture's owner or the opportunity's owner grants a function; a revoked grant is kept.
CREATE TABLE IF NOT EXISTS customer_opportunity_grants (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  opportunity_id INTEGER NOT NULL REFERENCES customer_opportunities(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  duty TEXT NOT NULL CHECK (duty IN ('sales', 'delivery', 'support', 'finance')),
  granted_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  granted_at TEXT NOT NULL,
  revoked_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  revoked_at TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_customer_opportunity_grants ON customer_opportunity_grants(opportunity_id, user_id, duty) WHERE revoked_at IS NULL;

CREATE TABLE IF NOT EXISTS customer_opportunity_imports (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  file_name TEXT,
  rows_read INTEGER NOT NULL,
  rows_new INTEGER NOT NULL,
  rows_merged INTEGER NOT NULL,
  rows_refused INTEGER NOT NULL,
  imported_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  imported_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_customer_opportunity_imports ON customer_opportunity_imports(project_id, id);

CREATE TABLE IF NOT EXISTS customer_opportunity_proposals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  opportunity_id INTEGER NOT NULL REFERENCES customer_opportunities(id) ON DELETE CASCADE,
  version INTEGER NOT NULL CHECK (version > 0),
  price_cents INTEGER NOT NULL CHECK (price_cents >= 0),
  currency TEXT NOT NULL CHECK (length(currency) = 3),
  terms TEXT NOT NULL,
  change_note TEXT,
  state TEXT NOT NULL DEFAULT 'draft' CHECK (state IN ('draft', 'sent', 'signed', 'superseded', 'withdrawn')),
  sent_on TEXT,
  signed_on TEXT,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL,
  UNIQUE (opportunity_id, version),
  CHECK (state <> 'signed' OR signed_on IS NOT NULL),
  CHECK (signed_on IS NULL OR sent_on IS NOT NULL)
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_customer_opportunity_signed ON customer_opportunity_proposals(opportunity_id) WHERE state = 'signed';
CREATE TRIGGER IF NOT EXISTS customer_opportunity_proposal_terms_kept
BEFORE UPDATE OF opportunity_id, version, price_cents, currency, terms ON customer_opportunity_proposals
BEGIN
  SELECT RAISE(ABORT, 'customer_opportunity_proposals: a version keeps its terms (D10640); record a new version');
END;

CREATE TABLE IF NOT EXISTS customer_opportunity_deliverables (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uid TEXT NOT NULL UNIQUE,
  opportunity_id INTEGER NOT NULL REFERENCES customer_opportunities(id) ON DELETE CASCADE,
  proposal_id INTEGER NOT NULL REFERENCES customer_opportunity_proposals(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  deliverer_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  due_on TEXT,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_customer_opportunity_deliverables ON customer_opportunity_deliverables(opportunity_id, id);

-- What happened to a deliverable, in order. The newest row is its acceptance state.
CREATE TABLE IF NOT EXISTS customer_opportunity_acceptance (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  deliverable_id INTEGER NOT NULL REFERENCES customer_opportunity_deliverables(id) ON DELETE CASCADE,
  step INTEGER NOT NULL CHECK (step > 0),
  kind TEXT NOT NULL CHECK (kind IN ('sent', 'accepted', 'disputed')),
  -- The buyer's reason for a dispute, and where the buyer said it.
  reason TEXT,
  buyer_source TEXT,
  occurred_on TEXT NOT NULL,
  recorded_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  recorded_at TEXT NOT NULL,
  UNIQUE (deliverable_id, step),
  CHECK (kind = 'sent' OR buyer_source IS NOT NULL),
  CHECK (kind <> 'disputed' OR reason IS NOT NULL)
);

CREATE TABLE IF NOT EXISTS customer_opportunity_recoveries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  dispute_id INTEGER NOT NULL REFERENCES customer_opportunity_acceptance(id) ON DELETE CASCADE,
  action TEXT NOT NULL,
  deliverer_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  resend_by TEXT NOT NULL,
  support_reason TEXT NOT NULL,
  remedy TEXT NOT NULL CHECK (remedy IN ('none', 'credit', 'refund')),
  remedy_cents INTEGER CHECK (remedy_cents > 0),
  recorded_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  recorded_at TEXT NOT NULL,
  CHECK ((remedy = 'none') = (remedy_cents IS NULL))
);
CREATE INDEX IF NOT EXISTS ix_customer_opportunity_recoveries ON customer_opportunity_recoveries(dispute_id, id);

CREATE TABLE IF NOT EXISTS customer_opportunity_invoices (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uid TEXT NOT NULL UNIQUE,
  opportunity_id INTEGER NOT NULL REFERENCES customer_opportunities(id) ON DELETE CASCADE,
  deliverable_id INTEGER REFERENCES customer_opportunity_deliverables(id) ON DELETE SET NULL,
  reference TEXT NOT NULL,
  label TEXT NOT NULL,
  amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
  currency TEXT NOT NULL CHECK (length(currency) = 3),
  issued_on TEXT NOT NULL,
  due_on TEXT NOT NULL,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL,
  UNIQUE (opportunity_id, reference)
);

-- Money that moved elsewhere, as someone recorded it. A refund is its own row: it never edits the payment.
CREATE TABLE IF NOT EXISTS customer_opportunity_invoice_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  invoice_id INTEGER NOT NULL REFERENCES customer_opportunity_invoices(id) ON DELETE CASCADE,
  -- Named by the sender once per event, so a repeat of the same event is not counted twice.
  event_key TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('paid', 'refunded', 'voided')),
  amount_cents INTEGER NOT NULL CHECK (amount_cents >= 0),
  recovery_id INTEGER REFERENCES customer_opportunity_recoveries(id) ON DELETE SET NULL,
  occurred_on TEXT NOT NULL,
  recorded_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  recorded_at TEXT NOT NULL,
  UNIQUE (invoice_id, event_key),
  CHECK ((kind = 'voided') = (amount_cents = 0))
);

-- Recurring revenue reads only from here.
CREATE TABLE IF NOT EXISTS customer_opportunity_renewals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  opportunity_id INTEGER NOT NULL REFERENCES customer_opportunities(id) ON DELETE CASCADE,
  step INTEGER NOT NULL CHECK (step > 0),
  decision TEXT NOT NULL CHECK (decision IN ('renew', 'not_renewing', 'decide_later')),
  reason TEXT,
  note TEXT,
  term_months INTEGER CHECK (term_months BETWEEN 1 AND 120),
  amount_cents INTEGER CHECK (amount_cents > 0),
  currency TEXT,
  starts_on TEXT,
  next_decision_on TEXT,
  decided_on TEXT NOT NULL,
  recorded_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  recorded_at TEXT NOT NULL,
  UNIQUE (opportunity_id, step),
  CHECK (decision <> 'renew' OR (term_months IS NOT NULL AND amount_cents IS NOT NULL AND currency IS NOT NULL AND starts_on IS NOT NULL)),
  CHECK (decision <> 'not_renewing' OR reason IS NOT NULL),
  CHECK (decision <> 'decide_later' OR next_decision_on IS NOT NULL)
);

-- A Grow feedback item opened from a dispute or a lost customer, once each.
CREATE TABLE IF NOT EXISTS customer_opportunity_reviews (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  opportunity_id INTEGER NOT NULL REFERENCES customer_opportunities(id) ON DELETE CASCADE,
  subject TEXT NOT NULL,
  feedback_uid TEXT,
  opened_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  opened_at TEXT NOT NULL,
  UNIQUE (opportunity_id, subject)
);

-- The records above are added to, never rewritten. A removed account may still be emptied from them, so the triggers
-- name what was recorded and not who recorded it.
CREATE TRIGGER IF NOT EXISTS customer_opportunity_acceptance_kept
BEFORE UPDATE OF deliverable_id, step, kind, reason, buyer_source, occurred_on, recorded_at ON customer_opportunity_acceptance
BEGIN
  SELECT RAISE(ABORT, 'customer_opportunity_acceptance is append-only (D10640)');
END;
CREATE TRIGGER IF NOT EXISTS customer_opportunity_invoice_events_kept
BEFORE UPDATE OF invoice_id, event_key, kind, amount_cents, occurred_on, recorded_at ON customer_opportunity_invoice_events
BEGIN
  SELECT RAISE(ABORT, 'customer_opportunity_invoice_events is append-only (D10640)');
END;
CREATE TRIGGER IF NOT EXISTS customer_opportunity_renewals_kept
BEFORE UPDATE OF opportunity_id, step, decision, reason, note, term_months, amount_cents, currency, starts_on, next_decision_on, decided_on, recorded_at ON customer_opportunity_renewals
BEGIN
  SELECT RAISE(ABORT, 'customer_opportunity_renewals is append-only (D10640)');
END;
