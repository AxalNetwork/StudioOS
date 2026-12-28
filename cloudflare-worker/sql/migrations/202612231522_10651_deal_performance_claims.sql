-- D10651 part 2 (#10651): performance claims on a private deal preparation
-- (D5454), and everything that ever happened to each one.
--
-- Two new tables, additive and re-runnable; nothing is backfilled and no
-- existing row changes.
--
--   deal_performance_claims        a claim's identity: its preparation and its
--                                  kind. A person's experience never becomes
--                                  fund performance, so the kind never changes.
--   deal_performance_claim_events  the append-only record: each version of the
--                                  exact wording and its facts, each data
--                                  validation, sign-off, named reviewer,
--                                  conflict resolution, recalculation,
--                                  placement and private note. A claim's state
--                                  is worked out from these rows and stored
--                                  nowhere, so any earlier moment can be
--                                  rebuilt from the rows up to it.
--
-- `seq` numbers one claim's events from 1. A writer names the last one they
-- saw and writes the next, so UNIQUE (claim_id, seq) lets one of two
-- concurrent writers through.
--
-- No transaction statements, no PRAGMA (scripts/check-sql-migrations.mjs).

CREATE TABLE IF NOT EXISTS deal_performance_claims (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uid TEXT NOT NULL UNIQUE,
  preparation_id INTEGER NOT NULL REFERENCES deal_preparations(id),
  kind TEXT NOT NULL CHECK (kind IN (
    'personal_experience', 'portfolio_relationship', 'financing_announcement', 'valuation', 'fund_return')),
  created_by_user_id INTEGER NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_deal_performance_claims_prep
  ON deal_performance_claims(preparation_id, id);

CREATE TRIGGER IF NOT EXISTS deal_performance_claims_no_update
BEFORE UPDATE ON deal_performance_claims
BEGIN
  SELECT RAISE(ABORT, 'deal_performance_claims are immutable');
END;

CREATE TRIGGER IF NOT EXISTS deal_performance_claims_no_delete
BEFORE DELETE ON deal_performance_claims
BEGIN
  SELECT RAISE(ABORT, 'deal_performance_claims are immutable');
END;

CREATE TABLE IF NOT EXISTS deal_performance_claim_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  claim_id INTEGER NOT NULL REFERENCES deal_performance_claims(id),
  seq INTEGER NOT NULL CHECK (seq >= 1),
  event TEXT NOT NULL CHECK (event IN (
    'version', 'validation', 'signoff', 'reviewer_named', 'resolution', 'recalculation',
    'placement_added', 'placement_removed', 'note')),
  -- Always a person: no system check writes here on its own.
  actor_user_id INTEGER NOT NULL REFERENCES users(id),
  -- Who was named, on 'reviewer_named' only.
  reviewer_user_id INTEGER REFERENCES users(id),
  -- The named reviewer's qualification as recorded, copied onto their sign-off.
  qualification TEXT CHECK (qualification IS NULL OR length(qualification) <= 500),
  payload_json TEXT NOT NULL CHECK (json_valid(payload_json) AND length(payload_json) <= 32768),
  op_key TEXT NOT NULL CHECK (length(op_key) BETWEEN 8 AND 128),
  payload_sha256 TEXT NOT NULL CHECK (length(payload_sha256) = 64),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (claim_id, seq),
  UNIQUE (actor_user_id, op_key),
  CONSTRAINT dpce_reviewer_named CHECK ((event = 'reviewer_named') = (reviewer_user_id IS NOT NULL)),
  -- Nobody names themself, so nobody vouches for their own qualification.
  CONSTRAINT dpce_not_self_named CHECK (event <> 'reviewer_named' OR reviewer_user_id <> actor_user_id),
  CONSTRAINT dpce_signoff_qualified CHECK (event <> 'signoff' OR (qualification IS NOT NULL AND length(trim(qualification)) > 0))
);

CREATE TRIGGER IF NOT EXISTS deal_performance_claim_events_no_update
BEFORE UPDATE ON deal_performance_claim_events
BEGIN
  SELECT RAISE(ABORT, 'deal_performance_claim_events are append-only');
END;

CREATE TRIGGER IF NOT EXISTS deal_performance_claim_events_no_delete
BEFORE DELETE ON deal_performance_claim_events
BEGIN
  SELECT RAISE(ABORT, 'deal_performance_claim_events are append-only');
END;

-- The sign-off and the resolution are never by someone who prepared the claim
-- or recorded its evidence (D10651 Q2, option A).
CREATE TRIGGER IF NOT EXISTS deal_performance_claim_events_independent
BEFORE INSERT ON deal_performance_claim_events
WHEN NEW.event IN ('signoff', 'resolution') AND EXISTS (
  SELECT 1 FROM deal_performance_claim_events e
   WHERE e.claim_id = NEW.claim_id AND e.actor_user_id = NEW.actor_user_id
     AND e.event IN ('version', 'validation', 'recalculation'))
BEGIN
  SELECT RAISE(ABORT, 'a claim is not reviewed by who prepared or validated it');
END;
