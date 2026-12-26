-- D7751 (#7751) — Research imports: where each promoted catalogue entry came from, and an append-only trail of every
-- promotion, undo and withdrawal. Two empty tables, named research_source_* so #7742's table-name check covers them.
-- Public DDL, no rows. Ids, hashes, codes, actors and times only: never a field value.
--
-- research_source_promotion_origins: one row per staged record whose promotion stands. `mode` says whether the
-- promotion created the catalogue row or only added statements to an existing one. `source_name` is the list the rows
-- were written under, kept here because a source's list name can change later and an undo must still find them.
-- `catalogue_uid` is NOT NULL on purpose: a promotion's first statement writes NULL there when anything it was
-- planned on has moved, which aborts the whole batch (services/researchSourcePromotion.ts).
-- A migration that re-keys a catalogue uid (research_fund_directory_uid_moves) updates `catalogue_uid` here too.
--
-- research_source_promotion_events: `promoted`, `undone`, `withdrawn`. A sibling of #7746's link history, whose event
-- CHECK allows only decisions and marks. `request_key` lets a repeated request answer with what it already wrote.
-- forward-fix: cloudflare-worker/sql/forward-fixes/202612221430_7751_research_source_promotion_origins.fix.sql

CREATE TABLE IF NOT EXISTS research_source_promotion_origins (
  source_key         TEXT NOT NULL CHECK (length(source_key) BETWEEN 1 AND 100),
  provider_record_id TEXT NOT NULL CHECK (length(provider_record_id) BETWEEN 1 AND 200),
  catalogue_uid      TEXT NOT NULL CHECK (length(catalogue_uid) BETWEEN 1 AND 80),
  mode               TEXT NOT NULL CHECK (mode IN ('created', 'linked')),
  source_name        TEXT NOT NULL CHECK (length(source_name) BETWEEN 1 AND 200),
  row_hash           TEXT NOT NULL CHECK (length(row_hash) BETWEEN 1 AND 200),
  link_revision      INTEGER NOT NULL CHECK (link_revision >= 1),
  statements         INTEGER NOT NULL CHECK (statements >= 0),
  run_uid            TEXT NOT NULL,
  request_key        TEXT NOT NULL CHECK (length(request_key) BETWEEN 8 AND 200),
  actor_user_id      INTEGER,
  promoted_at        TEXT NOT NULL,
  PRIMARY KEY (source_key, provider_record_id)
);
CREATE INDEX IF NOT EXISTS idx_research_source_promotion_origins_uid
  ON research_source_promotion_origins (catalogue_uid);

CREATE TABLE IF NOT EXISTS research_source_promotion_events (
  id                 INTEGER PRIMARY KEY AUTOINCREMENT,
  event              TEXT NOT NULL CHECK (event IN ('promoted', 'undone', 'withdrawn')),
  source_key         TEXT NOT NULL,
  provider_record_id TEXT,
  catalogue_uid      TEXT,
  mode               TEXT CHECK (mode IS NULL OR mode IN ('created', 'linked')),
  source_name        TEXT NOT NULL,
  reason_code        TEXT CHECK (reason_code IS NULL OR length(reason_code) BETWEEN 1 AND 40),
  request_key        TEXT,
  actor_user_id      INTEGER,
  at                 TEXT NOT NULL,
  CHECK ((event = 'withdrawn') = (provider_record_id IS NULL)),
  CHECK ((event = 'withdrawn') = (reason_code IS NOT NULL)),
  CHECK ((provider_record_id IS NULL) = (catalogue_uid IS NULL))
);
CREATE INDEX IF NOT EXISTS idx_research_source_promotion_events_source
  ON research_source_promotion_events (source_key, provider_record_id, id);
CREATE INDEX IF NOT EXISTS idx_research_source_promotion_events_request
  ON research_source_promotion_events (request_key);

CREATE TRIGGER IF NOT EXISTS research_source_promotion_events_no_update
BEFORE UPDATE ON research_source_promotion_events
BEGIN
  SELECT RAISE(ABORT, 'research_source_promotion_events is append-only');
END;

CREATE TRIGGER IF NOT EXISTS research_source_promotion_events_no_delete
BEFORE DELETE ON research_source_promotion_events
BEGIN
  SELECT RAISE(ABORT, 'research_source_promotion_events is append-only');
END;
