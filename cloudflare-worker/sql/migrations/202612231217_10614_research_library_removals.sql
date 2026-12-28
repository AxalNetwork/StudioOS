-- D10614 part 5 (#10614): what must still be removed after a data room withdraws a file from a member's Library.
--
-- One row per withdrawn Library document, written with the withdrawal itself. `chunk_count` names every search entry the
-- document may have (`research_doc:<document_id>:<n>`), so a removal that failed can be tried again: the document's own
-- count is cleared when it is withdrawn. `index_confirmed_at` is set only once the index no longer returns any of them.
-- `outside_*` is a reviewer's evidence that copies outside StudioOS were removed; without it they stay unconfirmed.
--
-- The document's id has no foreign key on purpose: its entries must still be removed after the member deletes the row.
-- No title, no text, no file key and no member is kept.
--
-- Grep first (D689 D-t): no `research_library_removals` table exists in schema_baseline.sql or any migration.
-- Additive and idempotent. No rows: a file withdrawn before this has none, because its count was not kept.

CREATE TABLE IF NOT EXISTS research_library_removals (
  id                   INTEGER PRIMARY KEY AUTOINCREMENT,
  uid                  TEXT NOT NULL UNIQUE,
  document_id          INTEGER NOT NULL UNIQUE,
  document_uid         TEXT NOT NULL,
  reason               TEXT NOT NULL,
  withdrawn_at         TEXT NOT NULL,
  chunk_count          INTEGER NOT NULL CHECK (chunk_count >= 0),
  attempts             INTEGER NOT NULL DEFAULT 0,
  attempted_at         TEXT,
  index_confirmed_at   TEXT,
  outside_evidence     TEXT CHECK (outside_evidence IS NULL OR length(outside_evidence) <= 1000),
  outside_confirmed_at TEXT,
  outside_confirmed_by_user_id INTEGER REFERENCES users(id),
  CHECK ((outside_confirmed_at IS NULL) = (outside_evidence IS NULL)),
  CHECK ((outside_confirmed_at IS NULL) = (outside_confirmed_by_user_id IS NULL))
);

CREATE INDEX IF NOT EXISTS idx_research_library_removals_owed
  ON research_library_removals(attempted_at, id) WHERE index_confirmed_at IS NULL;
