-- D9757 (#9757): one row per confirmed distribution execution, written in the
-- same D1 batch as the liquidity event and the returns_distribution job it
-- starts, so a recorded execution and its money writes land together or not
-- at all. The row is the receipt the GP distribution screen (#6239) shows.
--
-- idempotency_key is the key the client sends with Confirm and resends on a
-- retry. It is UNIQUE, so a second request with the same key cannot write a
-- second execution: the batch fails on this row and rolls back, and the route
-- answers with the original receipt. NULL for a keyless admin run (a UNIQUE
-- column admits many NULLs), as before this file.
--
-- request_fingerprint is what the key was first used for (fund, proceeds,
-- liquidity event, subsidiary, actor); the same key with a different request
-- is refused, never replayed.
CREATE TABLE IF NOT EXISTS fund_distribution_executions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uid TEXT NOT NULL UNIQUE,
  fund_id INTEGER NOT NULL,
  idempotency_key TEXT UNIQUE,
  request_fingerprint TEXT NOT NULL,
  proceeds_cents INTEGER NOT NULL,
  subsidiary_id INTEGER,
  liquidity_event_id INTEGER,
  job_id INTEGER,
  executed_by INTEGER NOT NULL,
  executed_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_fund_distribution_executions_fund
  ON fund_distribution_executions(fund_id, id);
