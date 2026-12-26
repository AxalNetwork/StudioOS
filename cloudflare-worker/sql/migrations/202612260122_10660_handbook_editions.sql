-- D10660 part 2 (#10660): a handbook, its editions, what each edition holds,
-- and which items rest on a claim, so one correction can be traced through
-- every edition.
--
-- Seven new tables, additive and re-runnable; nothing is backfilled and no
-- existing row changes. Nothing here links to `admin_publications`,
-- `articles` or the adult assessment pilot.
--
--   handbooks              the parent record.
--   handbook_editions      Kids, Beginner or Expert, one of each at most. Kids
--                          is always supervised and paper-first.
--   handbook_items         an edition's chapters, passages, exercises, answer
--                          keys and solutions, objectives, transcripts and
--                          renditions, by name only: no text and no file.
--                          `position` is the reading order within its kind.
--   handbook_claims        a statement the handbook makes.
--   handbook_claim_items   the items that rest on a claim. An item with no row
--                          here was never checked: that is not a zero.
--   handbook_corrections   a correction to one claim. Never edited or removed; a
--                          mistaken one is withdrawn once, with a reason.
--   handbook_correction_items  the items that rested on the claim when the
--                          correction was recorded, so a link changed later does
--                          not change what the correction touched.
--
-- A claim's exact source version is not stored: #10614 supplies it.
--
-- No transaction statements, no PRAGMA (scripts/check-sql-migrations.mjs).

CREATE TABLE IF NOT EXISTS handbooks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uid TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  created_by_user_id INTEGER NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS handbook_editions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uid TEXT NOT NULL UNIQUE,
  handbook_id INTEGER NOT NULL REFERENCES handbooks(id),
  audience TEXT NOT NULL CHECK (audience IN ('kids', 'beginner', 'expert')),
  supervised INTEGER NOT NULL DEFAULT 0 CHECK (supervised IN (0, 1)),
  paper_first INTEGER NOT NULL DEFAULT 0 CHECK (paper_first IN (0, 1)),
  created_by_user_id INTEGER NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (handbook_id, audience),
  CHECK (audience <> 'kids' OR (supervised = 1 AND paper_first = 1))
);

CREATE TABLE IF NOT EXISTS handbook_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uid TEXT NOT NULL UNIQUE,
  edition_id INTEGER NOT NULL REFERENCES handbook_editions(id),
  kind TEXT NOT NULL CHECK (kind IN (
    'chapter', 'passage', 'exercise', 'solution', 'objective', 'transcript', 'rendition')),
  ref TEXT NOT NULL,
  title TEXT,
  position INTEGER NOT NULL CHECK (position >= 1),
  created_by_user_id INTEGER NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (edition_id, kind, ref),
  UNIQUE (edition_id, kind, position)
);

CREATE TABLE IF NOT EXISTS handbook_claims (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uid TEXT NOT NULL UNIQUE,
  handbook_id INTEGER NOT NULL REFERENCES handbooks(id),
  ref TEXT NOT NULL,
  statement TEXT NOT NULL,
  created_by_user_id INTEGER NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (handbook_id, ref)
);

CREATE TABLE IF NOT EXISTS handbook_claim_items (
  claim_id INTEGER NOT NULL REFERENCES handbook_claims(id),
  item_id INTEGER NOT NULL REFERENCES handbook_items(id),
  linked_by_user_id INTEGER NOT NULL REFERENCES users(id),
  linked_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (claim_id, item_id)
);
CREATE INDEX IF NOT EXISTS idx_handbook_claim_items_item ON handbook_claim_items(item_id);

CREATE TABLE IF NOT EXISTS handbook_corrections (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uid TEXT NOT NULL UNIQUE,
  claim_id INTEGER NOT NULL REFERENCES handbook_claims(id),
  ref TEXT NOT NULL,
  change_note TEXT NOT NULL,
  created_by_user_id INTEGER NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  withdrawn_at TEXT,
  withdrawn_by_user_id INTEGER REFERENCES users(id),
  withdrawn_reason TEXT,
  UNIQUE (claim_id, ref),
  CHECK ((withdrawn_at IS NULL) = (withdrawn_reason IS NULL))
);

CREATE TABLE IF NOT EXISTS handbook_correction_items (
  correction_id INTEGER NOT NULL REFERENCES handbook_corrections(id),
  item_id INTEGER NOT NULL REFERENCES handbook_items(id),
  PRIMARY KEY (correction_id, item_id)
);

-- Recorded with the correction itself, whoever writes it.
CREATE TRIGGER IF NOT EXISTS handbook_corrections_touched
AFTER INSERT ON handbook_corrections
BEGIN
  INSERT INTO handbook_correction_items (correction_id, item_id)
  SELECT NEW.id, item_id FROM handbook_claim_items WHERE claim_id = NEW.claim_id;
END;

CREATE TRIGGER IF NOT EXISTS handbook_corrections_fixed
BEFORE UPDATE OF claim_id, ref, change_note, created_at, withdrawn_at, withdrawn_reason ON handbook_corrections
WHEN OLD.withdrawn_at IS NOT NULL OR NEW.claim_id IS NOT OLD.claim_id OR NEW.ref IS NOT OLD.ref
  OR NEW.change_note IS NOT OLD.change_note OR NEW.created_at IS NOT OLD.created_at
BEGIN
  SELECT RAISE(ABORT, 'handbook_corrections: a recorded correction is withdrawn, never changed');
END;

-- A claim reaches items of its own handbook only.
CREATE TRIGGER IF NOT EXISTS handbook_claim_items_same_handbook
BEFORE INSERT ON handbook_claim_items
WHEN (SELECT handbook_id FROM handbook_claims WHERE id = NEW.claim_id)
  IS NOT (SELECT e.handbook_id FROM handbook_items i JOIN handbook_editions e ON e.id = i.edition_id WHERE i.id = NEW.item_id)
BEGIN
  SELECT RAISE(ABORT, 'handbook_claim_items: the item is in another handbook');
END;
