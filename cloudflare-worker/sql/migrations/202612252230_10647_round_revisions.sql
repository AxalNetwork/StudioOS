-- D10647 part 2 (#10647): the numbered revisions of a raise round, the state of each instrument's terms on a revision,
-- its readiness gaps, and a request to review it. `raise_rounds` is read and never written.
--
--   raise_round_revisions         one set of terms. Never updated: a changed price, pool or any other term is the next
--                                 number. The number is taken inside the INSERT and UNIQUE refuses a second taker.
--                                 NULL is "Not recorded" and never 0; only the target and its currency are required.
--   raise_round_term_states       what was known of each instrument's terms when the revision was made. `value` is the
--                                 cap table's own value then, so a later change to the cap table is seen. `none` is a
--                                 recorded "it has no such term". Never updated.
--   raise_round_revision_events   review asked for, or that request withdrawn. No row means Draft. No other state
--                                 exists here: nothing in this file can mark a revision accepted or issued.
--   raise_round_gaps              what a revision still needs. The one table that is updated, by `version`; a gap is
--                                 never done without evidence.
CREATE TABLE IF NOT EXISTS raise_round_revisions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uid TEXT NOT NULL UNIQUE,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  round_id INTEGER NOT NULL REFERENCES raise_rounds(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL CHECK (revision >= 1),
  target_minor INTEGER NOT NULL CHECK (typeof(target_minor) = 'integer' AND target_minor > 0),
  currency TEXT NOT NULL CHECK (length(currency) = 3 AND currency = upper(currency)),
  period_start TEXT CHECK (period_start IS NULL OR length(period_start) = 10),
  period_end TEXT CHECK (period_end IS NULL OR length(period_end) = 10),
  close_on TEXT CHECK (close_on IS NULL OR length(close_on) = 10),
  price_per_share_micros INTEGER CHECK (price_per_share_micros IS NULL OR (typeof(price_per_share_micros) = 'integer' AND price_per_share_micros > 0)),
  pool_top_up_shares INTEGER CHECK (pool_top_up_shares IS NULL OR (typeof(pool_top_up_shares) = 'integer' AND pool_top_up_shares >= 0)),
  milestones_json TEXT NOT NULL DEFAULT '[]',
  required_evidence_json TEXT NOT NULL DEFAULT '[]',
  -- The earlier revision whose terms this one took.
  returned_from_id INTEGER REFERENCES raise_round_revisions(id) ON DELETE CASCADE,
  -- One request makes one revision, however often it is sent.
  request_key TEXT NOT NULL,
  request_hash TEXT NOT NULL CHECK (length(request_hash) = 64),
  made_by_user_id INTEGER NOT NULL REFERENCES users(id),
  made_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (round_id, revision),
  UNIQUE (project_id, request_key)
);

CREATE TABLE IF NOT EXISTS raise_round_term_states (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  revision_id INTEGER NOT NULL REFERENCES raise_round_revisions(id) ON DELETE CASCADE,
  -- cap_table_issuances.uid. Not a foreign key: the cap table owns that row.
  instrument_uid TEXT NOT NULL,
  term TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('recorded', 'not_recorded', 'not_verified', 'unreadable')),
  none INTEGER NOT NULL DEFAULT 0 CHECK (none IN (0, 1)),
  value TEXT,
  UNIQUE (revision_id, instrument_uid, term),
  CHECK (none = 0 OR (state = 'recorded' AND value IS NULL)),
  CHECK (state <> 'recorded' OR none = 1 OR value IS NOT NULL),
  CHECK (state <> 'not_recorded' OR value IS NULL)
);
CREATE INDEX IF NOT EXISTS idx_raise_round_term_states_project ON raise_round_term_states(project_id);

CREATE TABLE IF NOT EXISTS raise_round_revision_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  revision_id INTEGER NOT NULL REFERENCES raise_round_revisions(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL CHECK (seq >= 1),
  state TEXT NOT NULL CHECK (state IN ('in_review', 'withdrawn')),
  actor_user_id INTEGER NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (revision_id, seq)
);
CREATE INDEX IF NOT EXISTS idx_raise_round_revision_events_project ON raise_round_revision_events(project_id);

CREATE TABLE IF NOT EXISTS raise_round_gaps (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uid TEXT NOT NULL UNIQUE,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  revision_id INTEGER NOT NULL REFERENCES raise_round_revisions(id) ON DELETE CASCADE,
  -- The same gap on the revision before.
  carried_from_id INTEGER REFERENCES raise_round_gaps(id) ON DELETE CASCADE,
  label TEXT NOT NULL CHECK (length(trim(label)) BETWEEN 1 AND 160),
  -- Which part of the round it is about, so a changed part reopens it.
  about TEXT NOT NULL CHECK (about IN ('target', 'period', 'price', 'pool', 'milestones', 'evidence', 'costs', 'cash', 'instrument', 'other')),
  holds_up TEXT NOT NULL CHECK (length(trim(holds_up)) BETWEEN 1 AND 200),
  -- For `about = 'instrument'`: the term it waits for.
  instrument_uid TEXT,
  term TEXT,
  -- data_room_files:<id> or legal_documents:<id>.
  evidence_ref TEXT,
  assignee_user_id INTEGER REFERENCES users(id),
  due_on TEXT CHECK (due_on IS NULL OR length(due_on) = 10),
  state TEXT NOT NULL DEFAULT 'open' CHECK (state IN ('open', 'in_progress', 'done')),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  -- NULL on a gap carried from the revision before.
  request_key TEXT,
  request_hash TEXT,
  created_by_user_id INTEGER NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_by_user_id INTEGER NOT NULL REFERENCES users(id),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (project_id, request_key),
  CHECK (state <> 'done' OR evidence_ref IS NOT NULL),
  CHECK ((instrument_uid IS NULL) = (term IS NULL)),
  CHECK ((about = 'instrument') = (instrument_uid IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS idx_raise_round_gaps_revision ON raise_round_gaps(revision_id, id);

CREATE TRIGGER IF NOT EXISTS trg_raise_round_revision_immutable BEFORE UPDATE ON raise_round_revisions
BEGIN SELECT RAISE(ABORT, 'raise_round_revision_immutable'); END;
CREATE TRIGGER IF NOT EXISTS trg_raise_round_term_state_immutable BEFORE UPDATE ON raise_round_term_states
BEGIN SELECT RAISE(ABORT, 'raise_round_term_state_immutable'); END;
CREATE TRIGGER IF NOT EXISTS trg_raise_round_revision_event_immutable BEFORE UPDATE ON raise_round_revision_events
BEGIN SELECT RAISE(ABORT, 'raise_round_revision_event_immutable'); END;
