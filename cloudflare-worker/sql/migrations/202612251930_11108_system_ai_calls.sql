-- #11108 part 4 (D11108-p4): the model call a queue job made, by the job's own key.
--
-- op_key: `<job type>:<the job's delivery key>`, the same on every delivery of one job.
-- state: 'out' from before the call until it is known what became of it; 'answered' with the answer; 'refused' when
--   the provider certainly did nothing, so the job may ask again; 'unknown' when a call was sent and never answered.
-- run: the delivery whose call is out. Only that one may store the answer.
-- tries: how many times the job has asked. It is part of the id the router sees.
-- answer: what the model said, so a job that failed after its answer does not pay for it twice. Rows go after 14 days.
--
-- Additive: one new table.
CREATE TABLE IF NOT EXISTS system_ai_calls (
  op_key TEXT PRIMARY KEY NOT NULL,
  task TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('out','answered','refused','unknown')),
  run TEXT NOT NULL,
  tries INTEGER NOT NULL DEFAULT 1,
  answer TEXT,
  started_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  CHECK ((state = 'answered') = (answer IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS idx_system_ai_calls_started ON system_ai_calls (started_at);
