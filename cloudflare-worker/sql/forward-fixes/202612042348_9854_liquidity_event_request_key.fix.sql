-- Forward fix for 202612042348_9854_liquidity_event_request_key.sql (D9854, #9854).
--
-- When to run it: the Worker was rolled back past #9854, or a recovery was done by hand, while the migration stays
-- applied (D1 is never rolled back). The previous Worker never writes `request_key`, so its events are NULL there and
-- the partial unique index ignores them: it needs nothing. If a hand recovery dropped the index, this puts it back,
-- so a re-shipped #9854 again holds one event per Execute request. The column stays.
--
-- Idempotent: creating an index that exists changes nothing. Never deletes or changes a row. The release-window
-- rehearsal runs it on the migrated database and on a clean build (D8532, step 5).

CREATE UNIQUE INDEX IF NOT EXISTS idx_liquidity_events_request_key
  ON liquidity_events(request_key) WHERE request_key IS NOT NULL;
