-- D10640 part 3 (#10640): invoices of a customer opportunity, and the payments and refunds recorded against them.
--
-- An INVOICE's number, amount and dates never change; it can only be voided, with a reason, while nothing was paid.
-- CASH EVENTS are append-only. A payment adds, a refund subtracts from one payment, and collected cash is their sum, so
-- the order they arrive in does not matter. `event_key` is the payment's own reference: a repeated event is the same row.
-- Payments of an invoice never pass its amount, whatever was refunded, so no late payment can restore a refund.
-- services/growOpportunityCollection.ts checks both limits inside the insert.
--
-- Grep first (D689 D-t): neither table exists in schema_baseline.sql or any migration. Additive. These are what a
-- founder recorded about their own customer: no provider is called, and no other table takes a figure from here.
CREATE TABLE IF NOT EXISTS grow_opportunity_invoices (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uid TEXT NOT NULL UNIQUE CHECK (length(uid) BETWEEN 8 AND 64),
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  opportunity_id INTEGER NOT NULL REFERENCES grow_opportunities(id) ON DELETE CASCADE,
  deliverable_id INTEGER REFERENCES grow_opportunity_deliverables(id) ON DELETE CASCADE,
  number TEXT NOT NULL CHECK (length(number) BETWEEN 1 AND 40),
  what_for TEXT NOT NULL CHECK (length(what_for) BETWEEN 1 AND 200),
  amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
  currency TEXT NOT NULL CHECK (length(currency) = 3),
  issued_on TEXT NOT NULL CHECK (date(issued_on) IS issued_on),
  due_on TEXT NOT NULL CHECK (date(due_on) IS due_on AND due_on >= issued_on),
  voided_on TEXT CHECK (voided_on IS NULL OR date(voided_on) IS voided_on),
  void_reason TEXT CHECK (void_reason IS NULL OR length(void_reason) BETWEEN 1 AND 500),
  recorded_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  CHECK ((voided_on IS NULL) = (void_reason IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_grow_opportunity_invoices_number ON grow_opportunity_invoices(project_id, lower(number));
CREATE INDEX IF NOT EXISTS idx_grow_opportunity_invoices_opportunity ON grow_opportunity_invoices(opportunity_id, id);

CREATE TRIGGER IF NOT EXISTS grow_opportunity_invoices_frozen BEFORE UPDATE ON grow_opportunity_invoices
WHEN NEW.uid IS NOT OLD.uid OR NEW.project_id IS NOT OLD.project_id OR NEW.opportunity_id IS NOT OLD.opportunity_id OR NEW.deliverable_id IS NOT OLD.deliverable_id
  OR NEW.number IS NOT OLD.number OR NEW.what_for IS NOT OLD.what_for OR NEW.amount_cents IS NOT OLD.amount_cents OR NEW.currency IS NOT OLD.currency
  OR NEW.issued_on IS NOT OLD.issued_on OR NEW.due_on IS NOT OLD.due_on OR OLD.voided_on IS NOT NULL AND (NEW.voided_on IS NOT OLD.voided_on OR NEW.void_reason IS NOT OLD.void_reason)
BEGIN SELECT RAISE(ABORT, 'grow_opportunity_invoice_frozen'); END;

CREATE TABLE IF NOT EXISTS grow_opportunity_cash_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uid TEXT NOT NULL UNIQUE CHECK (length(uid) BETWEEN 8 AND 64),
  opportunity_id INTEGER NOT NULL REFERENCES grow_opportunities(id) ON DELETE CASCADE,
  invoice_id INTEGER NOT NULL REFERENCES grow_opportunity_invoices(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('payment', 'refund')),
  payment_id INTEGER REFERENCES grow_opportunity_cash_events(id) ON DELETE CASCADE,
  amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
  on_date TEXT NOT NULL CHECK (date(on_date) IS on_date),
  event_key TEXT NOT NULL CHECK (length(event_key) BETWEEN 4 AND 120),
  reason TEXT CHECK (reason IS NULL OR length(reason) BETWEEN 1 AND 500),
  recorded_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (opportunity_id, event_key),
  CHECK ((kind = 'refund') = (payment_id IS NOT NULL)),
  CHECK (kind = 'payment' OR reason IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS idx_grow_opportunity_cash_events_invoice ON grow_opportunity_cash_events(invoice_id, id);
CREATE INDEX IF NOT EXISTS idx_grow_opportunity_cash_events_payment ON grow_opportunity_cash_events(payment_id);

CREATE TRIGGER IF NOT EXISTS grow_opportunity_cash_events_append_only BEFORE UPDATE ON grow_opportunity_cash_events
WHEN NEW.recorded_by IS NOT NULL OR NEW.uid IS NOT OLD.uid OR NEW.opportunity_id IS NOT OLD.opportunity_id OR NEW.invoice_id IS NOT OLD.invoice_id OR NEW.kind IS NOT OLD.kind
  OR NEW.payment_id IS NOT OLD.payment_id OR NEW.amount_cents IS NOT OLD.amount_cents OR NEW.on_date IS NOT OLD.on_date OR NEW.event_key IS NOT OLD.event_key
  OR NEW.reason IS NOT OLD.reason OR NEW.at IS NOT OLD.at
BEGIN SELECT RAISE(ABORT, 'grow_opportunity_cash_event_append_only'); END;
