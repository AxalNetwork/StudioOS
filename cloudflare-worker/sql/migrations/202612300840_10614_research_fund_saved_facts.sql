-- D10614 part 7 (#10614): what a member's saved fund relied on, fact by fact and source version by source version.
--
-- research_fund_saved_bases: one row per saved fund, written when the member saves it from the catalogue or links it to
-- a catalogue vehicle. `facts` is how many rows below belong to it, so a lost row reads as unreadable and never as
-- "nothing changed". A fund saved before this migration has no row, and says that no version was recorded.
--
-- research_fund_saved_facts: one row per public fact the catalogue served for that fund at that moment. `source_version`
-- is the import store's own hash of the promoted record (D7751), NULL for a list no import wrote. `stated_on` is the
-- source's own date. `verdict` is what the list's terms allowed the catalogue to do with it then.
--
-- No value is kept: only digests, one per part of the statement, so a read can tell which part moved. No member id:
-- the saved fund is the owner's, and deleting it deletes these.
--
-- Grep first (D689 D-t): neither table exists in schema_baseline.sql or any migration. Additive and idempotent. No rows.

CREATE TABLE IF NOT EXISTS research_fund_saved_bases (
  fund_id  INTEGER PRIMARY KEY REFERENCES research_funds(id) ON DELETE CASCADE,
  facts    INTEGER NOT NULL CHECK (facts >= 0),
  taken_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS research_fund_saved_facts (
  fund_id         INTEGER NOT NULL REFERENCES research_fund_saved_bases(fund_id) ON DELETE CASCADE,
  origin          TEXT NOT NULL CHECK (origin IN ('row', 'statement', 'vehicle_fact')),
  fact            TEXT NOT NULL CHECK (length(fact) BETWEEN 1 AND 40),
  source_name     TEXT NOT NULL,
  source_ref      TEXT NOT NULL DEFAULT '',
  source_version  TEXT,
  stated_on       TEXT,
  verdict         TEXT NOT NULL CHECK (verdict IN ('republish allowed', 'cite only')),
  wording_sha256  TEXT CHECK (wording_sha256 IS NULL OR length(wording_sha256) = 64),
  amount_sha256   TEXT CHECK (amount_sha256 IS NULL OR length(amount_sha256) = 64),
  currency_sha256 TEXT CHECK (currency_sha256 IS NULL OR length(currency_sha256) = 64),
  period_sha256   TEXT CHECK (period_sha256 IS NULL OR length(period_sha256) = 64),
  PRIMARY KEY (fund_id, origin, fact, source_name, source_ref),
  CHECK (wording_sha256 IS NOT NULL OR amount_sha256 IS NOT NULL)
);
