-- D9823: record severity and a private HQ note without inferring values for old reports.
ALTER TABLE security_reports ADD COLUMN severity TEXT
  CHECK (severity IN ('critical', 'high', 'medium', 'low'));
ALTER TABLE security_reports ADD COLUMN hq_note_enc TEXT;
ALTER TABLE security_reports ADD COLUMN hq_note_at TEXT;
