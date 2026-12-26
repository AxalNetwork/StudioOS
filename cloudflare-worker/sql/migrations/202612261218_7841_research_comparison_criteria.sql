-- D7841 (#7841): the rows a comparison's owner chose, and their order.
--
-- One row per chosen criterion. A comparison with no row here has no choice and
-- reads the fixed rows it always had. `criterion` is a key of the comparison's
-- kind (services/researchComparisonCriteria.ts holds the closed lists), so a
-- key that is retired later stays here and the read names it.
--
-- The kind is on both sides of the foreign key, as on the comparison's members
-- (202611130634_5157), so a fund's key list can never be kept on a company
-- comparison's id under the wrong kind. Deleting the comparison removes its
-- choice (CASCADE).
--
-- Additive: one table, no rows.

CREATE TABLE IF NOT EXISTS research_project_comparison_criteria (
  comparison_id  INTEGER NOT NULL,
  kind           TEXT NOT NULL CHECK (kind IN ('company', 'fund')),
  criterion      TEXT NOT NULL CHECK (length(criterion) BETWEEN 1 AND 64),
  position       INTEGER NOT NULL CHECK (position BETWEEN 1 AND 16),
  created_by     INTEGER NOT NULL REFERENCES users(id),
  created_at     TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (comparison_id, criterion),
  UNIQUE (comparison_id, position),
  FOREIGN KEY (comparison_id, kind) REFERENCES research_project_comparisons(id, kind) ON DELETE CASCADE
);
