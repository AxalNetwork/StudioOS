-- D9798 (#9798): when a connection's places were last refreshed, for the Publishing section (PUB13).
--
-- `POST /api/publish/destinations/refresh/:integrationUid` re-reads the places a connection lists for one company.
-- A refresh that lists nothing still happened, so the time is kept per (connection, company) here, not on each place
-- row: no place row would carry it. One row per pair, replaced on each refresh with who ran it and how many places it
-- listed. No row means never refreshed, read as null (Not recorded), never a zero.
--
-- No backfill: no earlier refresh time was stored anywhere.
CREATE TABLE IF NOT EXISTS publish_destination_refreshes (
  integration_id  INTEGER NOT NULL REFERENCES integrations(id) ON DELETE CASCADE,
  company_id      INTEGER NOT NULL,
  refreshed_at    TEXT NOT NULL DEFAULT (datetime('now')),
  refreshed_by    INTEGER REFERENCES users(id),
  listed          INTEGER NOT NULL CHECK (listed >= 0),
  PRIMARY KEY (integration_id, company_id)
);
