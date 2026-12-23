-- D10614 part 2 (#10614): the content versions of a Library document, so an Ask citation can name the exact one it read.
--
-- One row each time an index run reads content that differs from the document's last version. `content_sha256` is the
-- digest of the stored file's bytes; `read_at` is that run's revision (`research_documents.indexed_at`). A re-index of
-- the same file adds nothing. No text and no file key is kept. Rows are never updated; they go with their document.
--
-- Grep first (D689 D-t): no `research_document_versions` table exists in schema_baseline.sql or any migration.
-- Additive and idempotent. No rows: a document indexed before this has no version until it is next indexed.

CREATE TABLE IF NOT EXISTS research_document_versions (
  document_id    INTEGER NOT NULL REFERENCES research_documents(id) ON DELETE CASCADE,
  version_no     INTEGER NOT NULL CHECK (version_no >= 1),
  content_sha256 TEXT NOT NULL CHECK (length(content_sha256) = 64),
  read_at        TEXT NOT NULL,
  PRIMARY KEY (document_id, version_no)
);

CREATE TRIGGER IF NOT EXISTS research_document_versions_no_update
BEFORE UPDATE ON research_document_versions
BEGIN
  SELECT RAISE(ABORT, 'research_document_versions: a recorded version is never changed');
END;
