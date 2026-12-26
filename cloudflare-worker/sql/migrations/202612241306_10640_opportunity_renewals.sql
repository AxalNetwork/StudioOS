-- D10640 part 4 (#10640): renewal decisions of a customer opportunity. Append-only: a later decision never overwrites an
-- earlier one. Recurring revenue is read from the `renew` rows here and from nowhere else.
--
-- UNIQUE (opportunity_id, seq) refuses a second decision made from the same history, as in parts 1 and 2.
-- Grep first (D689 D-t): no grow_opportunity_renewals table exists in schema_baseline.sql or any migration. Additive.
-- Only services/growOpportunityRenewals.ts and services/growOpportunities.ts use it.
CREATE TABLE IF NOT EXISTS grow_opportunity_renewals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uid TEXT NOT NULL UNIQUE CHECK (length(uid) BETWEEN 8 AND 64),
  opportunity_id INTEGER NOT NULL REFERENCES grow_opportunities(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL CHECK (seq >= 1),
  decision TEXT NOT NULL CHECK (decision IN ('renew', 'not_renewing', 'later')),
  decided_on TEXT NOT NULL CHECK (date(decided_on) IS decided_on),
  reason TEXT CHECK (reason IS NULL OR length(reason) BETWEEN 1 AND 500),
  note TEXT CHECK (note IS NULL OR length(note) BETWEEN 1 AND 1000),
  term_months INTEGER CHECK (term_months IS NULL OR term_months BETWEEN 1 AND 120),
  amount_cents INTEGER CHECK (amount_cents IS NULL OR amount_cents > 0),
  currency TEXT CHECK (currency IS NULL OR length(currency) = 3),
  starts_on TEXT CHECK (starts_on IS NULL OR date(starts_on) IS starts_on),
  ends_on TEXT CHECK (ends_on IS NULL OR (date(ends_on) IS ends_on AND ends_on > starts_on)),
  next_decision_on TEXT CHECK (next_decision_on IS NULL OR (date(next_decision_on) IS next_decision_on AND next_decision_on > decided_on)),
  recorded_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (opportunity_id, seq),
  CHECK ((decision = 'renew') = (term_months IS NOT NULL AND amount_cents IS NOT NULL AND currency IS NOT NULL AND starts_on IS NOT NULL AND ends_on IS NOT NULL)),
  CHECK (decision <> 'not_renewing' OR reason IS NOT NULL),
  CHECK ((decision = 'later') = (next_decision_on IS NOT NULL))
);
CREATE TRIGGER IF NOT EXISTS grow_opportunity_renewals_append_only BEFORE UPDATE ON grow_opportunity_renewals
WHEN NEW.recorded_by IS NOT NULL OR NEW.uid IS NOT OLD.uid OR NEW.opportunity_id IS NOT OLD.opportunity_id OR NEW.seq IS NOT OLD.seq OR NEW.decision IS NOT OLD.decision
  OR NEW.decided_on IS NOT OLD.decided_on OR NEW.reason IS NOT OLD.reason OR NEW.note IS NOT OLD.note OR NEW.term_months IS NOT OLD.term_months
  OR NEW.amount_cents IS NOT OLD.amount_cents OR NEW.currency IS NOT OLD.currency OR NEW.starts_on IS NOT OLD.starts_on OR NEW.ends_on IS NOT OLD.ends_on
  OR NEW.next_decision_on IS NOT OLD.next_decision_on OR NEW.at IS NOT OLD.at
BEGIN SELECT RAISE(ABORT, 'grow_opportunity_renewal_append_only'); END;
