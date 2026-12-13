-- D9824 (#9824): a Super Admin marks a member's connector request handled.
-- Expand only: two nullable columns. Every existing row reads as open
-- (handled_at IS NULL), which is what it was before this file.
ALTER TABLE connector_requests ADD COLUMN handled_at TEXT;
ALTER TABLE connector_requests ADD COLUMN handled_by INTEGER REFERENCES users(id);
