-- D5461 part 2 (#5461, ADP-06 of #5453; D5461-p2.md): the deal-preparation assist ledger learns the
-- compare_revisions task.
--
-- Part 2 adds a fourth task, `compare_revisions`, to Eadwyn's evidence-scoped proposals on a private deal
-- preparation. `deal_preparation_assist_requests` (202612021837_5461_deal_preparation_assist_requests.sql) lists the
-- tasks it accepts in a CHECK, and SQLite cannot widen a CHECK in place, so this migration rebuilds the table with the
-- wider list:
--   1. create it under a new name;
--   2. copy every row, ids included;
--   3. drop the old table (its index and two triggers go with it; a DROP fires no trigger);
--   4. rename the new one;
--   5. recreate the index and the two triggers.
-- Every other column, CHECK, default and the key are exactly as the first file wrote them. `task` is the only change.
--
-- OWNER DECISION. This is a table rebuild, so a drop (SCHEMA_DRIFT.md section 4). The owner chose it on 2026-12-03
-- (Q1 = A): https://github.com/AxalNetwork/StudioOS/issues/5461#issuecomment-7379785702
-- Before the deploy that applies this file, the operator exports the table and records a Time Travel bookmark
-- (D5461-p2.md, "Deploy"). Production should hold no rows: with no provider, every request answers 503 before a ledger
-- row is written. The copy in step 2 keeps whatever a preview or production database does hold.
--
-- RELEASE WINDOW (D8532): the DROP makes the rollback classifier call this file manual. A Worker from before it only
-- ever writes the three older tasks, which the wider CHECK accepts, and reads the same columns, so a rolled-back
-- Worker needs nothing. The fix below puts back the index and triggers if a hand recovery loses them.
-- forward-fix: cloudflare-worker/sql/forward-fixes/202612031326_5461_deal_preparation_assist_compare_revisions.fix.sql
--
-- No transaction statements, no PRAGMA (scripts/check-sql-migrations.mjs). D1 applies the file as one transaction.

CREATE TABLE IF NOT EXISTS deal_preparation_assist_requests_next (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  scope_code TEXT NOT NULL CHECK (length(scope_code) BETWEEN 2 AND 16),
  actor_user_id INTEGER NOT NULL REFERENCES users(id),
  preparation_uid TEXT NOT NULL CHECK (length(preparation_uid) BETWEEN 8 AND 64),
  op_key TEXT NOT NULL CHECK (length(op_key) BETWEEN 8 AND 128),
  request_sha256 TEXT NOT NULL CHECK (length(request_sha256) = 64),
  execution_id TEXT NOT NULL CHECK (length(execution_id) BETWEEN 8 AND 120),
  base_revision INTEGER NOT NULL CHECK (base_revision >= 1),
  task TEXT NOT NULL CHECK (task IN ('draft_sections', 'missing_evidence', 'risk_summary', 'compare_revisions')),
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

INSERT INTO deal_preparation_assist_requests_next (id, scope_code, actor_user_id, preparation_uid, op_key,
  request_sha256, execution_id, base_revision, task, provider, model, state, outcome_code, proposal_uid,
  reservation_uid, charged_microusd, usage_reported, reconcile, created_at, updated_at)
SELECT id, scope_code, actor_user_id, preparation_uid, op_key,
  request_sha256, execution_id, base_revision, task, provider, model, state, outcome_code, proposal_uid,
  reservation_uid, charged_microusd, usage_reported, reconcile, created_at, updated_at
  FROM deal_preparation_assist_requests;

DROP TABLE deal_preparation_assist_requests;

ALTER TABLE deal_preparation_assist_requests_next RENAME TO deal_preparation_assist_requests;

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
