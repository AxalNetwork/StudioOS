-- D5461 (#5461, ADP-06 of #5453): the request ledger for Eadwyn's evidence-scoped
-- proposals on a private deal preparation.
--
-- One new table, additive and re-runnable; nothing is backfilled and no existing
-- row changes. One row per explicit request an admin makes, keyed by the
-- caller's operation key, so a retry after a lost response returns the first
-- outcome instead of running (and charging) a second time:
--
--   scope_code + actor_user_id + preparation_uid + op_key   is the key.
--                    The same key with the same request returns the stored
--                    outcome; another request under it is refused
--                    (request_sha256 differs).
--   base_revision    the preparation's revision token the proposal is bound to.
--   state            running until the run ends, then exactly one of proposed,
--                    rejected (the output failed validation), refused (the
--                    hold was refused: no provider call), failed, timed_out or
--                    cancelled. It moves once, out of running, and never back.
--   charged_microusd what the hold settled at; NULL is "not known" (a cost
--                    above the hold waiting for review), never zero.
--   usage_reported   whether the provider reported its usage; 0 means the hold
--                    settled at its quote and reconcile is 1.
--   reconcile        1 when the provider may have done work the ledger cannot
--                    see (a timeout, a cancellation, no usage reported), so the
--                    canonical reconciliation still owes an answer.
--
-- The proposal itself is an ai_rail_proposals row (D780), named by
-- proposal_uid; nothing here holds source text, the model's words or a figure.
-- No transaction statements, no PRAGMA (scripts/check-sql-migrations.mjs).

CREATE TABLE IF NOT EXISTS deal_preparation_assist_requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  scope_code TEXT NOT NULL CHECK (length(scope_code) BETWEEN 2 AND 16),
  actor_user_id INTEGER NOT NULL REFERENCES users(id),
  preparation_uid TEXT NOT NULL CHECK (length(preparation_uid) BETWEEN 8 AND 64),
  op_key TEXT NOT NULL CHECK (length(op_key) BETWEEN 8 AND 128),
  request_sha256 TEXT NOT NULL CHECK (length(request_sha256) = 64),
  execution_id TEXT NOT NULL CHECK (length(execution_id) BETWEEN 8 AND 120),
  base_revision INTEGER NOT NULL CHECK (base_revision >= 1),
  task TEXT NOT NULL CHECK (task IN ('draft_sections', 'missing_evidence', 'risk_summary')),
  provider TEXT NOT NULL CHECK (length(provider) BETWEEN 1 AND 80),
  model TEXT NOT NULL CHECK (length(model) BETWEEN 1 AND 120),
  state TEXT NOT NULL DEFAULT 'running'
    CHECK (state IN ('running', 'proposed', 'rejected', 'refused', 'failed', 'timed_out', 'cancelled')),
  outcome_code TEXT CHECK (outcome_code IS NULL OR length(outcome_code) <= 64),
  proposal_uid TEXT CHECK (proposal_uid IS NULL OR length(proposal_uid) <= 64),
  reservation_uid TEXT CHECK (reservation_uid IS NULL OR length(reservation_uid) <= 64),
  charged_microusd INTEGER CHECK (charged_microusd IS NULL OR charged_microusd >= 0),
  usage_reported INTEGER CHECK (usage_reported IS NULL OR usage_reported IN (0, 1)),
  reconcile INTEGER NOT NULL DEFAULT 0 CHECK (reconcile IN (0, 1)),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (scope_code, actor_user_id, preparation_uid, op_key)
);

CREATE INDEX IF NOT EXISTS idx_deal_preparation_assist_requests_prep
  ON deal_preparation_assist_requests(preparation_uid, id DESC);

-- A request's outcome is written once: only a running row moves, and its key,
-- request and binding never change.
CREATE TRIGGER IF NOT EXISTS deal_preparation_assist_requests_settle_once
BEFORE UPDATE ON deal_preparation_assist_requests
WHEN OLD.state <> 'running'
  OR NEW.op_key IS NOT OLD.op_key OR NEW.request_sha256 IS NOT OLD.request_sha256
  OR NEW.preparation_uid IS NOT OLD.preparation_uid OR NEW.base_revision IS NOT OLD.base_revision
  OR NEW.actor_user_id IS NOT OLD.actor_user_id OR NEW.execution_id IS NOT OLD.execution_id
BEGIN
  SELECT RAISE(ABORT, 'deal_preparation_assist_requests settle once');
END;

CREATE TRIGGER IF NOT EXISTS deal_preparation_assist_requests_no_delete
BEFORE DELETE ON deal_preparation_assist_requests
BEGIN
  SELECT RAISE(ABORT, 'deal_preparation_assist_requests are append-only');
END;
