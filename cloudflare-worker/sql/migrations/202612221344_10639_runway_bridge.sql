-- D10639 part 2 (#10639): the runway bridge's own stores. None of them is a
-- book: the dated balances stay in financial_statement_snapshots (D5833),
-- which nothing here writes.
--
--   runway_restrictions   a founder marks part of one entity's cash restricted
--                         from a date, with a reason, or releases one mark.
--                         Append only: a release is a row that names its mark.
--   runway_revisions      one saved set of assumptions, scenarios and the
--                         closed periods they were saved over, per entity and
--                         currency. Append only; the number is taken inside
--                         the INSERT and UNIQUE refuses a second taker.
--   runway_pack_choices   the revision a board meeting's pack uses. Append
--                         only: a change of mind is the next `seq`.
CREATE TABLE IF NOT EXISTS runway_restrictions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uid TEXT NOT NULL UNIQUE,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  provider TEXT NOT NULL,
  entity_key TEXT NOT NULL,
  currency TEXT NOT NULL CHECK (length(currency) = 3),
  kind TEXT NOT NULL CHECK (kind IN ('mark', 'release')),
  -- The mark a release ends. UNIQUE, so one mark is released once.
  releases_id INTEGER UNIQUE REFERENCES runway_restrictions(id),
  amount_minor INTEGER NOT NULL CHECK (amount_minor > 0),
  effective_on TEXT NOT NULL CHECK (length(effective_on) = 10),
  reason TEXT NOT NULL CHECK (length(reason) BETWEEN 1 AND 300),
  recorded_by INTEGER NOT NULL,
  recorded_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  CHECK ((kind = 'release') = (releases_id IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS idx_runway_restrictions_entity ON runway_restrictions(project_id, provider, entity_key, currency, effective_on);

CREATE TABLE IF NOT EXISTS runway_revisions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uid TEXT NOT NULL UNIQUE,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  provider TEXT NOT NULL,
  entity_key TEXT NOT NULL,
  currency TEXT NOT NULL CHECK (length(currency) = 3),
  revision INTEGER NOT NULL CHECK (revision >= 1),
  -- SHA-256 of body_json, which is canonical: keys and items sorted.
  fingerprint TEXT NOT NULL CHECK (length(fingerprint) = 64),
  body_json TEXT NOT NULL,
  saved_by INTEGER NOT NULL,
  saved_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (project_id, provider, entity_key, currency, revision)
);

CREATE TABLE IF NOT EXISTS runway_pack_choices (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uid TEXT NOT NULL UNIQUE,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  -- The board meeting (compliance_events.id) and the date it was set for. Not
  -- a foreign key: removing a meeting must not be blocked by, or erase, the
  -- record of what its pack used. The title is kept for the same reason.
  event_id INTEGER NOT NULL,
  meeting_on TEXT NOT NULL CHECK (length(meeting_on) = 10),
  meeting_title TEXT NOT NULL,
  seq INTEGER NOT NULL CHECK (seq >= 1),
  revision_id INTEGER NOT NULL REFERENCES runway_revisions(id) ON DELETE CASCADE,
  chosen_by INTEGER NOT NULL,
  chosen_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (project_id, event_id, meeting_on, seq)
);
CREATE INDEX IF NOT EXISTS idx_runway_pack_choices_revision ON runway_pack_choices(revision_id);

CREATE TRIGGER IF NOT EXISTS trg_runway_restriction_immutable BEFORE UPDATE ON runway_restrictions
BEGIN SELECT RAISE(ABORT, 'runway_restriction_immutable'); END;
CREATE TRIGGER IF NOT EXISTS trg_runway_revision_immutable BEFORE UPDATE ON runway_revisions
BEGIN SELECT RAISE(ABORT, 'runway_revision_immutable'); END;
CREATE TRIGGER IF NOT EXISTS trg_runway_pack_choice_immutable BEFORE UPDATE ON runway_pack_choices
BEGIN SELECT RAISE(ABORT, 'runway_pack_choice_immutable'); END;
