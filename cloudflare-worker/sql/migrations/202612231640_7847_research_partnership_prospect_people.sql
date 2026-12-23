-- D7847 (#7847) — Who the member knows at a partnership prospect: the owner's confirmed pointers from a prospect
-- (#7846) to a person in their own book, and the suggestions they dismissed.
--
-- One row per prospect and book row. The reference is the (book_kind, book_record_id) of #7672's
-- network_directory_book_links; 'partner_book_contacts' is not a source here, so the CHECK refuses it. The row holds
-- no name, address, directory person uid, suggestion source or Network organisation uid: all are read at request
-- time. A book row that is later removed leaves the pointer, which then reads as removed. Deleting the owner or the
-- prospect deletes the row.
CREATE TABLE IF NOT EXISTS research_partnership_prospect_people (
  id                 INTEGER PRIMARY KEY AUTOINCREMENT,
  prospect_id        INTEGER NOT NULL REFERENCES research_partnership_prospects(id) ON DELETE CASCADE,
  owner_user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  book_kind          TEXT NOT NULL CHECK (book_kind IN ('network_connections', 'contacts')),
  book_record_id     TEXT NOT NULL CHECK (length(book_record_id) BETWEEN 1 AND 64),
  state              TEXT NOT NULL CHECK (state IN ('confirmed', 'dismissed')),
  decided_by_user_id INTEGER NOT NULL,
  decided_at         TEXT NOT NULL,
  UNIQUE (prospect_id, book_kind, book_record_id)
);
CREATE INDEX IF NOT EXISTS idx_research_partnership_prospect_people_owner
  ON research_partnership_prospect_people (owner_user_id);
