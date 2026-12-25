-- D10649 part 2 (#10649): what a reviewer found about one formation case document, one row per finding, never edited.
CREATE TABLE IF NOT EXISTS formation_document_findings (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  uid               TEXT NOT NULL UNIQUE,
  case_id           INTEGER NOT NULL,
  case_document_id  INTEGER NOT NULL,
  part              TEXT NOT NULL CHECK (part IN ('issuer', 'integrity', 'signer', 'authority', 'jurisdiction', 'permitted_purpose')),
  -- Authority and permitted purpose are found for one purpose; the other parts are about the document itself.
  purpose           TEXT,
  finding           TEXT NOT NULL CHECK (finding IN ('confirmed', 'not_established', 'pending')),
  -- The bytes the reviewer read. NULL when the case holds no digest for them, and then nothing can be confirmed.
  sha256            TEXT CHECK (sha256 IS NULL OR (length(sha256) = 64 AND sha256 NOT GLOB '*[^0-9a-f]*')),
  note              TEXT NOT NULL,
  recorded_by_user_id INTEGER NOT NULL,
  created_at        TEXT NOT NULL DEFAULT (datetime('now')),
  CHECK ((part IN ('authority', 'permitted_purpose')) = (purpose IS NOT NULL)),
  CHECK (finding <> 'confirmed' OR sha256 IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS idx_formation_document_findings_doc ON formation_document_findings(case_document_id, id);

CREATE TRIGGER IF NOT EXISTS trg_formation_document_findings_no_update BEFORE UPDATE ON formation_document_findings
BEGIN SELECT RAISE(ABORT, 'formation_document_findings: a finding is never edited'); END;
CREATE TRIGGER IF NOT EXISTS trg_formation_document_findings_no_delete BEFORE DELETE ON formation_document_findings
BEGIN SELECT RAISE(ABORT, 'formation_document_findings: a finding is never deleted'); END;
