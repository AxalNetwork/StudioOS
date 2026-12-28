-- D10626 part 2 (#10626): market estimates a reader can recalculate, and peer comparisons that say who was left out.
--
--   research_market_estimates     one estimate in a research study.
--   research_estimate_inputs      a frozen input version: every assumption with its value, unit, source and read date.
--   research_estimate_scenarios   the original of an input version, or one change to a parent. Each keeps the full
--                                 inputs it was calculated from and the change that made it.
--   research_estimate_benchmarks  a metric, the terms peers must match, and the peers as they were read.
--
-- `project_id` is a research project, not a venture. The last three are append-only: a trigger refuses an update, so a
-- changed assumption is always a new row and the original stays. They go only with their estimate.
CREATE TABLE IF NOT EXISTS research_market_estimates (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uid TEXT NOT NULL UNIQUE,
  project_id INTEGER NOT NULL REFERENCES research_projects(id) ON DELETE CASCADE,
  title TEXT NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 200),
  currency TEXT NOT NULL CHECK (length(currency) = 3),
  unit TEXT NOT NULL CHECK (length(trim(unit)) BETWEEN 1 AND 120),
  created_by INTEGER NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_research_market_estimates_project ON research_market_estimates(project_id, id);

CREATE TABLE IF NOT EXISTS research_estimate_inputs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uid TEXT NOT NULL UNIQUE,
  estimate_id INTEGER NOT NULL REFERENCES research_market_estimates(id) ON DELETE CASCADE,
  version INTEGER NOT NULL CHECK (version >= 1),
  formula TEXT NOT NULL,
  fingerprint TEXT NOT NULL CHECK (length(fingerprint) = 64),
  body_json TEXT NOT NULL CHECK (json_valid(body_json)),
  created_by INTEGER NOT NULL REFERENCES users(id),
  frozen_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (estimate_id, version)
);
CREATE TABLE IF NOT EXISTS research_estimate_scenarios (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uid TEXT NOT NULL UNIQUE,
  estimate_id INTEGER NOT NULL REFERENCES research_market_estimates(id) ON DELETE CASCADE,
  input_id INTEGER NOT NULL REFERENCES research_estimate_inputs(id) ON DELETE CASCADE,
  number INTEGER NOT NULL CHECK (number >= 1),
  parent_id INTEGER REFERENCES research_estimate_scenarios(id) ON DELETE CASCADE,
  change_json TEXT CHECK (change_json IS NULL OR json_valid(change_json)),
  fingerprint TEXT NOT NULL CHECK (length(fingerprint) = 64),
  body_json TEXT NOT NULL CHECK (json_valid(body_json)),
  created_by INTEGER NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (estimate_id, number),
  -- An original has no parent and no change; every other scenario has both.
  CHECK ((parent_id IS NULL) = (change_json IS NULL))
);
CREATE INDEX IF NOT EXISTS idx_research_estimate_scenarios_input ON research_estimate_scenarios(input_id);
CREATE TABLE IF NOT EXISTS research_estimate_benchmarks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uid TEXT NOT NULL UNIQUE,
  estimate_id INTEGER NOT NULL REFERENCES research_market_estimates(id) ON DELETE CASCADE,
  fingerprint TEXT NOT NULL CHECK (length(fingerprint) = 64),
  body_json TEXT NOT NULL CHECK (json_valid(body_json)),
  created_by INTEGER NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_research_estimate_benchmarks_estimate ON research_estimate_benchmarks(estimate_id, id);

CREATE TRIGGER IF NOT EXISTS trg_research_estimate_inputs_frozen BEFORE UPDATE ON research_estimate_inputs
BEGIN SELECT RAISE(ABORT, 'estimate_input_frozen'); END;
CREATE TRIGGER IF NOT EXISTS trg_research_estimate_scenarios_frozen BEFORE UPDATE ON research_estimate_scenarios
BEGIN SELECT RAISE(ABORT, 'estimate_scenario_frozen'); END;
CREATE TRIGGER IF NOT EXISTS trg_research_estimate_benchmarks_frozen BEFORE UPDATE ON research_estimate_benchmarks
BEGIN SELECT RAISE(ABORT, 'estimate_benchmark_frozen'); END;
