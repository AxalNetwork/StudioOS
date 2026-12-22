-- D7846 (#7846) — Partnership prospects: a member keeps a Research › Companies company as a prospective partner,
-- with an objective, a partnership state, an owner, a status and a next action.
--
-- One row per owner, venture (or none), company and objective: the unique index below. The company is named by
-- `research_company_directory.uid` and the name as saved; nothing here is an account's own company record. The
-- venture is a label for the owner: it gives no other account a read. The row stores no person and nothing here
-- writes a `network_*` table. 'authorized_overlap' is in the store so no rebuild is needed when a later,
-- permissioned capability uses it; the route refuses it today.
CREATE TABLE IF NOT EXISTS research_partnership_prospects (
  id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  uid                 TEXT NOT NULL UNIQUE CHECK (length(uid) BETWEEN 8 AND 64),
  owner_user_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  venture_project_id  INTEGER,
  company_uid         TEXT NOT NULL CHECK (length(company_uid) BETWEEN 1 AND 64),
  company_saved_name  TEXT NOT NULL CHECK (length(company_saved_name) BETWEEN 1 AND 300),
  objective           TEXT NOT NULL CHECK (objective IN ('integration', 'distribution', 'referral', 'implementation',
                        'service_delivery', 'manufacturing_or_supply', 'co_marketing', 'other')),
  objective_other     TEXT CHECK (objective_other IS NULL OR length(objective_other) BETWEEN 1 AND 200),
  partnership_state   TEXT NOT NULL DEFAULT 'proposed' CHECK (partnership_state IN ('proposed', 'publicly_reported',
                        'privately_confirmed', 'authorized_overlap')),
  state_basis_url     TEXT CHECK (state_basis_url IS NULL OR (length(state_basis_url) <= 2000
                        AND (state_basis_url LIKE 'http://%' OR state_basis_url LIKE 'https://%'))),
  state_basis_passage TEXT CHECK (state_basis_passage IS NULL OR length(state_basis_passage) BETWEEN 1 AND 1000),
  state_basis_note    TEXT CHECK (state_basis_note IS NULL OR length(state_basis_note) BETWEEN 1 AND 1000),
  rationale           TEXT CHECK (rationale IS NULL OR length(rationale) <= 4000),
  rationale_author_id INTEGER,
  notes               TEXT CHECK (notes IS NULL OR length(notes) <= 8000),
  notes_author_id     INTEGER,
  status              TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
  closed_on           TEXT CHECK (closed_on IS NULL OR closed_on GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  next_action         TEXT CHECK (next_action IS NULL OR length(next_action) <= 300),
  next_action_due     TEXT CHECK (next_action_due IS NULL OR next_action_due GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  version             INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at          TEXT NOT NULL,
  updated_at          TEXT NOT NULL,
  CHECK ((objective = 'other') = (objective_other IS NOT NULL)),
  CHECK ((status = 'closed') = (closed_on IS NOT NULL)),
  CHECK (partnership_state <> 'publicly_reported' OR (state_basis_url IS NOT NULL AND state_basis_passage IS NOT NULL)),
  CHECK (partnership_state <> 'privately_confirmed' OR state_basis_note IS NOT NULL)
);
-- 'Other' counts as one objective per company: its description is not part of the key.
CREATE UNIQUE INDEX IF NOT EXISTS idx_research_partnership_prospects_one
  ON research_partnership_prospects (owner_user_id, COALESCE(venture_project_id, 0), company_uid, objective);
CREATE INDEX IF NOT EXISTS idx_research_partnership_prospects_owner
  ON research_partnership_prospects (owner_user_id, status, updated_at);

-- Supporting links the member adds: http or https only, dated, returned as member-supplied. Stored, never fetched.
CREATE TABLE IF NOT EXISTS research_partnership_prospect_links (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  prospect_id INTEGER NOT NULL REFERENCES research_partnership_prospects(id) ON DELETE CASCADE,
  url         TEXT NOT NULL CHECK (length(url) <= 2000 AND (url LIKE 'http://%' OR url LIKE 'https://%')),
  label       TEXT CHECK (label IS NULL OR length(label) <= 200),
  added_on    TEXT NOT NULL CHECK (added_on GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  added_by    INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_research_partnership_prospect_links_prospect
  ON research_partnership_prospect_links (prospect_id, id);
