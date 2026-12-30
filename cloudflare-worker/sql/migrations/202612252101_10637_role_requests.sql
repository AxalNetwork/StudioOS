-- D10637-p2 (#10637, HG02): a role requested from an uncovered responsibility.
--
-- A lead writes what the role must do, the skills it needs, how a person judges
-- them, a budget, dates, and the two people who must approve it. Nothing is
-- listed, sent or granted by a row here: approvals, candidates and the
-- invitation are later parts, each with its own table.
--
-- status: draft (editable), submitted (waiting for approval, fixed), withdrawn.
-- revision rises with every change, so a save over a newer one is refused.
-- function_name is copied from company_function_coverage (migration 326), whose
-- rows are deleted and re-inserted on each save, so it is a name, not a key.
-- The company is the venture's (projects.company_id) and is not copied, so a
-- venture that moves takes its requests with it.
-- Budget is in minor units with its currency, or both ends are null.
--
-- Additive only. STANDS ALONE under the runner: no BEGIN/COMMIT.

CREATE TABLE IF NOT EXISTS role_requests (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  uid               TEXT NOT NULL UNIQUE,
  project_id        INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  function_name     TEXT NOT NULL COLLATE NOCASE,
  status            TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'submitted', 'withdrawn')),
  kind              TEXT CHECK (kind IN ('staff', 'contractor', 'advisor', 'ai')),
  outcome           TEXT,
  -- JSON array of { skill, weight: 'must' | 'nice', judged_by }.
  rubric            TEXT NOT NULL DEFAULT '[]',
  budget_from_minor INTEGER CHECK (budget_from_minor >= 0),
  budget_to_minor   INTEGER CHECK (budget_to_minor >= budget_from_minor),
  currency          TEXT CHECK (currency GLOB '[A-Z][A-Z][A-Z]'),
  start_on          TEXT,
  end_on            TEXT,
  approver_a        INTEGER REFERENCES users(id),
  approver_b        INTEGER REFERENCES users(id) CHECK (approver_b <> approver_a),
  revision          INTEGER NOT NULL DEFAULT 1,
  created_by        INTEGER NOT NULL REFERENCES users(id),
  created_at        TEXT NOT NULL DEFAULT (datetime('now')),
  updated_by        INTEGER NOT NULL REFERENCES users(id),
  updated_at        TEXT NOT NULL DEFAULT (datetime('now')),
  submitted_by      INTEGER REFERENCES users(id),
  submitted_at      TEXT
);
-- One open request for a responsibility on a venture, however many times it is asked for.
CREATE UNIQUE INDEX IF NOT EXISTS idx_role_requests_open ON role_requests(project_id, function_name) WHERE status IN ('draft', 'submitted');
CREATE INDEX IF NOT EXISTS idx_role_requests_project ON role_requests(project_id, id);
