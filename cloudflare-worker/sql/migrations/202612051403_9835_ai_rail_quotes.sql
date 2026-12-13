-- 202612051403 — ai_rail_quotes: the price a member saw for one ✦ page-control run (D9835, #9835).
--
-- A ✦ control on a page shows its price only after it is pressed (D5130, the
-- owner's 16 Nov answer). `POST /api/ai/rail/quote` prices the run with
-- `quoteRun` (D897) and stores what it quoted here; `POST /api/ai/rail/run`
-- with `option: 'control:<key>'` runs only against a quote of the caller's
-- that is unused and unexpired, and uses it up in the same statement that
-- reads it. So a run without a fresh quote is refused, and a second press of
-- the same quote (a double click, a retry) never runs twice.
--
-- ai_rail_quotes
--   id            row id.
--   uid           the quote's opaque id (crypto.randomUUID()), what the client sends back.
--   user_id       the member who pressed. Every read binds it: no route takes a user id.
--   rail_page     the matrix page key (services/ai/railMatrix.ts).
--   control_key   the page control's key (services/ai/pageControls.ts), `<verb>:<object>`.
--   scope_kind    'company' or 'project': the space the quote was made in (D9277's shape).
--   company_id    the company, for a company space; NULL otherwise.
--   project_id    the project, for a project space; NULL otherwise. ON DELETE CASCADE, so a venture's hard
--                 delete removes its quotes (D8530's inventory lists the table as cascade).
--   record_ref    the record the control reads, `<table>:<id>`.
--   model         the model the quote priced; the run is pinned to it.
--   hold_microusd what the run will hold, from the same arithmetic as the hold.
--   created_at    when it was quoted.
--   expires_at    when it stops being fresh (ten minutes on).
--   used_at       when a run used it; NULL until then.
--
-- Retention: a quote is a few hundred bytes and goes with the account (ON
-- DELETE CASCADE from users). Nothing reads a used or expired quote except to
-- say why a run was refused.
--
-- Additive: CREATE TABLE IF NOT EXISTS and CREATE INDEX IF NOT EXISTS only. No BEGIN/COMMIT.
CREATE TABLE IF NOT EXISTS ai_rail_quotes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uid TEXT NOT NULL UNIQUE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  rail_page TEXT NOT NULL,
  control_key TEXT NOT NULL,
  scope_kind TEXT NOT NULL CHECK (scope_kind IN ('company', 'project')),
  company_id INTEGER,
  project_id INTEGER REFERENCES projects(id) ON DELETE CASCADE,
  record_ref TEXT NOT NULL,
  model TEXT,
  hold_microusd INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  expires_at TEXT NOT NULL,
  used_at TEXT,
  CHECK ((scope_kind = 'company' AND company_id IS NOT NULL AND project_id IS NULL)
      OR (scope_kind = 'project' AND project_id IS NOT NULL AND company_id IS NULL))
);

CREATE INDEX IF NOT EXISTS idx_ai_rail_quotes_user ON ai_rail_quotes (user_id, created_at);
