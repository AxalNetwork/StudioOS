-- D7724 (#7724) — a study's alternatives: what the customer could choose
-- instead (a direct competitor, an adjacent product, an in-house solution or
-- the status quo), each claim tied to one of the study's references. The
-- routes are `cloudflare-worker/src/routes/research_study_alternatives.ts`.
--
-- NO PRICE, REVENUE OR SHARE COLUMN. A price reaches an alternative only
-- through a `price` link the member made to a referenced price observation
-- (#7723's immutable rows, through #7721's `research_study_refs`). Revenue and
-- market share are links too. Nothing is matched by name.
--
-- A COMPANY IS OPTIONAL. An alternative may carry a competitor name key or
-- one of the project's company subjects, never both; an in-house solution and
-- the status quo carry neither.
--
-- REVISIONED. `revision` starts at 1 and every edit raises it by one, so a
-- study reference pins the revision it relied on. Removing an alternative
-- sets `removed_at` and leaves the revision alone: the row stays, so a pinned
-- reference and a frozen report still resolve, as removed.
--
-- THE LINK TABLE names one of the same project's study references for one
-- field of one alternative. `willingness_to_pay` is in the field list for
-- #7722; the Worker refuses it until that resolver lands. An unlinked link
-- keeps its row with `removed_at`.
--
-- No transaction statements: D1 rejects them (scripts/check-sql-migrations.mjs).

CREATE TABLE IF NOT EXISTS research_study_alternatives (
  id                    INTEGER PRIMARY KEY AUTOINCREMENT,
  uid                   TEXT NOT NULL UNIQUE CHECK (length(uid) BETWEEN 8 AND 64),
  project_id            INTEGER NOT NULL REFERENCES research_projects(id) ON DELETE CASCADE,
  kind                  TEXT NOT NULL CHECK (kind IN ('direct_competitor', 'adjacent_product', 'in_house', 'status_quo')),
  name                  TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 200),
  competitor_key        TEXT CHECK (competitor_key IS NULL OR length(competitor_key) BETWEEN 1 AND 200),
  subject_id            INTEGER REFERENCES research_project_subjects(id) ON DELETE SET NULL,
  segment_id            INTEGER REFERENCES research_study_segments(id) ON DELETE SET NULL,
  target_customer       TEXT CHECK (target_customer IS NULL OR length(trim(target_customer)) BETWEEN 1 AND 2000),
  distribution          TEXT CHECK (distribution IS NULL OR length(trim(distribution)) BETWEEN 1 AND 2000),
  buying_process        TEXT CHECK (buying_process IS NULL OR length(trim(buying_process)) BETWEEN 1 AND 2000),
  implementation_cost   TEXT CHECK (implementation_cost IS NULL OR length(trim(implementation_cost)) BETWEEN 1 AND 2000),
  switching_cost        TEXT CHECK (switching_cost IS NULL OR length(trim(switching_cost)) BETWEEN 1 AND 2000),
  reason_to_switch      TEXT CHECK (reason_to_switch IS NULL OR length(trim(reason_to_switch)) BETWEEN 1 AND 2000),
  differentiation_claim TEXT CHECK (differentiation_claim IS NULL OR length(trim(differentiation_claim)) BETWEEN 1 AND 2000),
  revision              INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
  created_by            INTEGER NOT NULL REFERENCES users(id),
  created_at            TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at            TEXT NOT NULL DEFAULT (datetime('now')),
  removed_at            TEXT,
  CHECK (competitor_key IS NULL OR subject_id IS NULL),
  CHECK (kind IN ('direct_competitor', 'adjacent_product') OR (competitor_key IS NULL AND subject_id IS NULL))
);

CREATE INDEX IF NOT EXISTS idx_research_study_alternatives_project
  ON research_study_alternatives(project_id, removed_at, id);

-- At most 100 live alternatives per project, inside the write.
CREATE TRIGGER IF NOT EXISTS research_study_alternatives_limit BEFORE INSERT ON research_study_alternatives
WHEN (SELECT count(*) FROM research_study_alternatives WHERE project_id = NEW.project_id AND removed_at IS NULL) >= 100
BEGIN SELECT RAISE(ABORT, 'study_alternative_limit'); END;

CREATE TABLE IF NOT EXISTS research_study_alternative_links (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  uid            TEXT NOT NULL UNIQUE CHECK (length(uid) BETWEEN 8 AND 64),
  project_id     INTEGER NOT NULL REFERENCES research_projects(id) ON DELETE CASCADE,
  alternative_id INTEGER NOT NULL REFERENCES research_study_alternatives(id) ON DELETE CASCADE,
  field          TEXT NOT NULL CHECK (field IN ('target_customer', 'distribution', 'buying_process', 'implementation_cost',
                   'switching_cost', 'reason_to_switch', 'differentiation_claim',
                   'price', 'revenue', 'market_share', 'willingness_to_pay')),
  ref_id         INTEGER NOT NULL REFERENCES research_study_refs(id) ON DELETE CASCADE,
  created_by     INTEGER NOT NULL REFERENCES users(id),
  created_at     TEXT NOT NULL DEFAULT (datetime('now')),
  removed_at     TEXT
);

CREATE INDEX IF NOT EXISTS idx_research_study_alternative_links_alt
  ON research_study_alternative_links(alternative_id, removed_at, id);

CREATE INDEX IF NOT EXISTS idx_research_study_alternative_links_ref
  ON research_study_alternative_links(ref_id);

-- One live link per alternative, field and reference.
CREATE UNIQUE INDEX IF NOT EXISTS idx_research_study_alternative_links_live
  ON research_study_alternative_links(alternative_id, field, ref_id) WHERE removed_at IS NULL;

-- At most 200 live links per alternative, inside the write.
CREATE TRIGGER IF NOT EXISTS research_study_alternative_links_limit BEFORE INSERT ON research_study_alternative_links
WHEN (SELECT count(*) FROM research_study_alternative_links WHERE alternative_id = NEW.alternative_id AND removed_at IS NULL) >= 200
BEGIN SELECT RAISE(ABORT, 'study_alternative_link_limit'); END;
