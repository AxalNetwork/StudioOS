-- D9747 (#9747, part of #5038): which branch owns a Stripe customer, and the events HQ forwards to it.
-- HQ holds one Stripe account. Owner, 2026-12-04: HQ forwards each event to the branch that owns the customer.
-- Owner, 2026-12-23: the owner of a customer is HQ's own registry, below, with an operator-verified backfill and a
-- transfer rule. Both tables are HQ's; on a branch they stay empty.
CREATE TABLE IF NOT EXISTS stripe_customer_branches (
  id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  uid                 TEXT NOT NULL UNIQUE,
  customer_ref        TEXT NOT NULL CHECK (customer_ref GLOB 'cus_*' AND length(customer_ref) BETWEEN 5 AND 255),
  branch_code         TEXT NOT NULL CHECK (length(branch_code) BETWEEN 2 AND 40),
  -- The licence the branch deployment held when the row was written; stamped on every event it routes.
  licence_uid         TEXT NOT NULL,
  -- proposed: recorded, routes nothing. live: verified, routes. ended: a transfer closed it. rejected: never routed.
  state               TEXT NOT NULL DEFAULT 'proposed' CHECK (state IN ('proposed', 'live', 'ended', 'rejected')),
  source              TEXT NOT NULL CHECK (source IN ('billing', 'enrolment', 'operator', 'backfill', 'transfer')),
  -- Half-open [effective_from, effective_to), UTC 'YYYY-MM-DDTHH:MM:SSZ'. No open end while live.
  effective_from      TEXT NOT NULL CHECK (effective_from GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9]Z'),
  effective_to        TEXT,
  proposed_by_user_id INTEGER,
  decided_by_user_id  INTEGER,
  decided_at          TEXT,
  reason              TEXT NOT NULL CHECK (length(trim(reason)) BETWEEN 1 AND 500),
  created_at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
  CHECK ((state = 'ended') = (effective_to IS NOT NULL)),
  CHECK (effective_to IS NULL OR effective_to >= effective_from),
  CHECK (state = 'proposed' OR decided_by_user_id IS NOT NULL)
);

-- One owner at a time, and one open proposal per customer and branch.
CREATE UNIQUE INDEX IF NOT EXISTS idx_stripe_customer_branches_live
  ON stripe_customer_branches (customer_ref) WHERE state = 'live';
CREATE UNIQUE INDEX IF NOT EXISTS idx_stripe_customer_branches_proposed
  ON stripe_customer_branches (customer_ref, branch_code) WHERE state = 'proposed';
CREATE INDEX IF NOT EXISTS idx_stripe_customer_branches_customer
  ON stripe_customer_branches (customer_ref, effective_from);

CREATE TRIGGER IF NOT EXISTS trg_stripe_customer_branches_kept
BEFORE DELETE ON stripe_customer_branches
BEGIN
  SELECT RAISE(ABORT, 'stripe_customer_branches rows are kept');
END;

-- Who owned a customer, and from when, is history: a correction is a new row, never an edit.
CREATE TRIGGER IF NOT EXISTS trg_stripe_customer_branches_identity
BEFORE UPDATE ON stripe_customer_branches
WHEN NEW.uid IS NOT OLD.uid OR NEW.customer_ref IS NOT OLD.customer_ref OR NEW.branch_code IS NOT OLD.branch_code
  OR NEW.licence_uid IS NOT OLD.licence_uid OR NEW.source IS NOT OLD.source OR NEW.effective_from IS NOT OLD.effective_from
  OR NEW.created_at IS NOT OLD.created_at OR OLD.state IN ('ended', 'rejected')
  OR (OLD.state = 'live' AND NEW.state NOT IN ('live', 'ended'))
BEGIN
  SELECT RAISE(ABORT, 'a customer binding keeps its owner and dates; write a new one');
END;

CREATE TABLE IF NOT EXISTS stripe_event_forwards (
  id                 INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id           TEXT NOT NULL UNIQUE CHECK (length(event_id) BETWEEN 1 AND 255),
  event_type         TEXT NOT NULL,
  -- NULL only for `unresolved`: a dispute whose charge HQ's ledger does not hold.
  branch_code        TEXT,
  binding_id         INTEGER REFERENCES stripe_customer_branches(id),
  -- The payment this event belongs to, so a refund or dispute follows its sale to the same branch.
  charge_ref         TEXT,
  payment_intent_ref TEXT,
  invoice_ref        TEXT,
  -- The reduced event the branch receives: ids, amounts and a stream label. No name, email or address.
  body               TEXT,
  state              TEXT NOT NULL DEFAULT 'queued' CHECK (state IN ('queued', 'delivered', 'refused', 'unresolved')),
  attempts           INTEGER NOT NULL DEFAULT 0,
  -- NULL: not tried yet, so due now.
  next_attempt_at    TEXT,
  last_error         TEXT,
  delivered_at       TEXT,
  created_at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
  CHECK (state = 'unresolved' OR (branch_code IS NOT NULL AND binding_id IS NOT NULL AND body IS NOT NULL)),
  CHECK ((state = 'delivered') = (delivered_at IS NOT NULL))
);

CREATE INDEX IF NOT EXISTS idx_stripe_event_forwards_due ON stripe_event_forwards (state, next_attempt_at);
CREATE INDEX IF NOT EXISTS idx_stripe_event_forwards_charge ON stripe_event_forwards (charge_ref);
CREATE INDEX IF NOT EXISTS idx_stripe_event_forwards_payment ON stripe_event_forwards (payment_intent_ref);
CREATE INDEX IF NOT EXISTS idx_stripe_event_forwards_invoice ON stripe_event_forwards (invoice_ref);
