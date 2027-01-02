-- D10644 part 2 (#10644): a draft pilot on one Grow partner, and who is responsible for each piece of its work.
--
-- One pilot per partner (UNIQUE partner_id). A row here is always a draft: there is no status, no activation date and
-- no confirmation column, because nothing records the partner's confirmation yet (#11081, #11101, #11102). The part
-- that adds the confirmation adds its own columns. NULL is "Not recorded", never zero and never "no".
--
-- `right_*` says what the pilot would allow the partner. It grants nothing. There is no money here.
--
-- Grep first: neither table exists in schema_baseline.sql or any migration. Additive.
-- Only services/growPartnerPilots.ts writes these tables. The Grow proposal undo (services/growProposalReceipts.ts) also
-- reads growth_partner_pilots, because its delete of a partner would cascade to the draft.
CREATE TABLE IF NOT EXISTS growth_partner_pilots (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uid TEXT NOT NULL UNIQUE CHECK (length(uid) BETWEEN 8 AND 64),
  partner_id INTEGER NOT NULL UNIQUE REFERENCES growth_partners(id) ON DELETE CASCADE,
  exchange_type TEXT CHECK (exchange_type IS NULL OR exchange_type IN ('service_distribution', 'sponsorship', 'benefit_access')),
  scope TEXT CHECK (scope IS NULL OR length(scope) BETWEEN 1 AND 1000),
  cohort TEXT CHECK (cohort IS NULL OR length(cohort) BETWEEN 1 AND 300),
  accepted_work_rule TEXT CHECK (accepted_work_rule IS NULL OR length(accepted_work_rule) BETWEEN 1 AND 1000),
  right_read_pilot INTEGER CHECK (right_read_pilot IS NULL OR right_read_pilot IN (0, 1)),
  right_status_reports INTEGER CHECK (right_status_reports IS NULL OR right_status_reports IN (0, 1)),
  right_contact_referred INTEGER CHECK (right_contact_referred IS NULL OR right_contact_referred IN (0, 1)),
  right_use_name INTEGER CHECK (right_use_name IS NULL OR right_use_name IN (0, 1)),
  -- Teams the partner can take in the window, and the venture's review time in whole minutes a week.
  partner_capacity_teams INTEGER CHECK (partner_capacity_teams IS NULL OR partner_capacity_teams BETWEEN 0 AND 10000),
  venture_review_minutes INTEGER CHECK (venture_review_minutes IS NULL OR venture_review_minutes BETWEEN 0 AND 10080),
  -- The direct delivery the pilot will be compared with, in words, and the day it was read.
  baseline TEXT CHECK (baseline IS NULL OR length(baseline) BETWEEN 1 AND 1000),
  baseline_read_on TEXT CHECK (baseline_read_on IS NULL OR date(baseline_read_on) IS baseline_read_on),
  follow_up_days INTEGER CHECK (follow_up_days IS NULL OR follow_up_days BETWEEN 1 AND 365),
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS growth_partner_pilot_responsibilities (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  pilot_id INTEGER NOT NULL REFERENCES growth_partner_pilots(id) ON DELETE CASCADE,
  position INTEGER NOT NULL CHECK (position >= 0),
  work TEXT NOT NULL CHECK (length(work) BETWEEN 1 AND 300),
  venture_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  partner_person TEXT CHECK (partner_person IS NULL OR length(partner_person) BETWEEN 1 AND 160),
  deliverable TEXT CHECK (deliverable IS NULL OR length(deliverable) BETWEEN 1 AND 300),
  UNIQUE (pilot_id, position)
);
