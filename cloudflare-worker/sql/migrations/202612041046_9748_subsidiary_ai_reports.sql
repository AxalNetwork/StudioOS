-- D9748 (#9748) — the AI billed, cost and margin each branch reports for its own
-- licence, per period and currency, so HQ can read token P&L per subsidiary.
--
-- A branch's AI holds and usage rows carry its licence (D5948) and live in the
-- BRANCH's database. HQ never reads them; it reads what the branch reports over
-- `reportUsage`, which since D9748 carries the period's figures from D5948's
-- `licenceAiPeriod`. They are stored here, not in `subsidiary_usage_reports`:
-- that table holds one figure in cents per stream, and this is three figures in
-- millionths of a currency, with run counts, per currency.
--
--   licence_uid       the AUTHENTICATED branch's licence (`authenticateBranch`),
--                     never a value from the report.
--   currency          the figures' own currency. One row per currency; nothing
--                     is converted or summed across them. Every figure a branch
--                     records today is USD (provider cost and top-up spend).
--   *_micro           millionths of `currency`. NULLABLE, and that is the point:
--                     a licence whose runs have no usage row to cost them has no
--                     billed, cost or margin, and a 0 would read as a quarter
--                     that earned nothing.
--   state             complete | incomplete | not_recorded, the read model's words
--                     (D5950). A not_recorded row carries no figure.
--   unattributed_runs, pre_migration_runs, attribution_started_at
--                     the branch's own coverage, as `licenceAiPeriod` read it.
--   source, source_as_of
--                     what the branch read and when. `reported_at` is HQ's stamp
--                     of the report.
--
-- A RE-REPORT REPLACES THAT LICENCE'S ROWS FOR THE PERIOD, all currencies at
-- once (a delete and the inserts in one batch), so a currency the branch no
-- longer reports does not linger. The unique key keeps one row per (licence,
-- period, currency).
--
-- No person and no project is named here: the inventories (D9045, D8530) are
-- unchanged.
CREATE TABLE IF NOT EXISTS subsidiary_ai_reports (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  licence_uid TEXT NOT NULL,
  branch_code TEXT NOT NULL,
  period TEXT NOT NULL,
  currency TEXT NOT NULL,
  runs INTEGER,
  runs_not_recorded INTEGER,
  included_micro INTEGER,
  billed_micro INTEGER,
  cost_micro INTEGER,
  margin_micro INTEGER,
  state TEXT NOT NULL CHECK (state IN ('complete', 'incomplete', 'not_recorded')),
  reason TEXT,
  unattributed_runs INTEGER,
  pre_migration_runs INTEGER,
  attribution_started_at TEXT,
  source TEXT,
  source_as_of TEXT,
  reported_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_subsidiary_ai_reports_once
  ON subsidiary_ai_reports(licence_uid, period, currency);
CREATE INDEX IF NOT EXISTS idx_subsidiary_ai_reports_period ON subsidiary_ai_reports(period);
