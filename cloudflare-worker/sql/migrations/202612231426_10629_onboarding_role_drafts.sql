-- D10629 part 2 (#10629): one saved onboarding draft per member and role.
--
-- `onboarding_progress` keeps one row per member, so starting a second role's
-- setup replaced the first role's answers. This table keeps a copy per flow.
-- `onboarding_progress` stays the row the app's onboarding gate reads.
--
--   flow        founder, investor or partner: the three wizards on main.
--   project_id  the venture the founder had selected, or NULL. A pointer only:
--               access to the venture is checked again on every read. Deleting the
--               venture clears it and keeps the member's answers.
--   revision    starts at 1 and goes up by one on every save. A save may name
--               the revision it read, so a stale tab cannot overwrite a newer one.
CREATE TABLE IF NOT EXISTS onboarding_role_drafts (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  flow TEXT NOT NULL CHECK (flow IN ('founder', 'investor', 'partner')),
  project_id INTEGER REFERENCES projects(id) ON DELETE SET NULL,
  step INTEGER NOT NULL DEFAULT 0 CHECK (step >= 0),
  total_steps INTEGER NOT NULL DEFAULT 0 CHECK (total_steps >= 0),
  data TEXT NOT NULL DEFAULT '{}',
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
  completed_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (user_id, flow)
);

-- The answers members have saved so far. A row whose member no longer exists is left out.
INSERT OR IGNORE INTO onboarding_role_drafts (user_id, flow, step, total_steps, data, completed_at, updated_at)
SELECT p.user_id, p.flow, MAX(0, COALESCE(p.step, 0)), MAX(0, COALESCE(p.total_steps, 0)), COALESCE(p.data, '{}'),
       p.completed_at, COALESCE(p.updated_at, datetime('now'))
  FROM onboarding_progress p JOIN users u ON u.id = p.user_id
 WHERE p.flow IN ('founder', 'investor', 'partner');
