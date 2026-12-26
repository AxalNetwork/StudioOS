-- D10660 part 2 (#10660): a handbook, its editions, what each edition holds,
-- and which items rest on a claim, so one correction can be traced through
-- every edition.
--
-- Six new tables, additive and re-runnable; nothing is backfilled and no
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
--   handbook_corrections   a correction to one claim.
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
  UNIQUE (claim_id, ref)
);

-- A claim reaches items of its own handbook only.
CREATE TRIGGER IF NOT EXISTS handbook_claim_items_same_handbook
BEFORE INSERT ON handbook_claim_items
WHEN (SELECT handbook_id FROM handbook_claims WHERE id = NEW.claim_id)
  IS NOT (SELECT e.handbook_id FROM handbook_items i JOIN handbook_editions e ON e.id = i.edition_id WHERE i.id = NEW.item_id)
BEGIN
  SELECT RAISE(ABORT, 'handbook_claim_items: the item is in another handbook');
END;
