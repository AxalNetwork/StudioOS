-- D10637-p1 (#10637): a lead's decision to put off an uncovered responsibility.
--
-- Grow > Talent lists the functions of company_function_coverage (migration
-- 326) that are 'gap' or 'thin'. A lead may defer one: a date to come back to
-- it and why. It stays on the list as a gap; nothing here changes coverage.
--
-- Keyed on the company and the function's name, never on the coverage row:
-- each save of the coverage list deletes and re-inserts every row with a new
-- uid. The name compares without case, as validateCoverage does.
--
-- Append only by its one writer (services/talentGaps.ts): a new decision is a
-- new row and the latest row is the current one, so earlier dates and reasons
-- stay on record. A coverage save that no longer lists the function as 'gap' or
-- 'thin' stamps closed_at, so a gap that opens again starts with no deferral.
--
-- Additive only. STANDS ALONE under the runner: no BEGIN/COMMIT.

CREATE TABLE IF NOT EXISTS company_function_deferrals (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  uid            TEXT NOT NULL UNIQUE,
  company_id     INTEGER NOT NULL REFERENCES company_profiles(id),
  function_name  TEXT NOT NULL COLLATE NOCASE,
  -- The coverage when it was deferred: 'gap' or 'thin'.
  coverage_state TEXT NOT NULL CHECK (coverage_state IN ('gap', 'thin')),
  -- A calendar day, YYYY-MM-DD.
  deferred_until TEXT NOT NULL CHECK (deferred_until GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  reason         TEXT NOT NULL CHECK (length(trim(reason)) > 0),
  decided_by     INTEGER NOT NULL REFERENCES users(id),
  decided_at     TEXT NOT NULL DEFAULT (datetime('now')),
  closed_at      TEXT
);
CREATE INDEX IF NOT EXISTS idx_company_function_deferrals_current ON company_function_deferrals(company_id, function_name, id);
