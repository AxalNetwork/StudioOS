-- D7711 (#7711) — a market-intelligence observation is stored once, and a
-- revised value is linked to the one it replaces.
--
-- Until D7711 `persistRows` (services/market_intel/aggregator.ts) was a plain
-- insert and the six-hourly block ran every free connector of every cadence,
-- so an annual World Bank figure gained about four identical rows a day. From
-- D7711 the writer keeps one current row per observation:
--
--   observation_key    the identity the writer stored the row under:
--                      `observationKey()` of services/market_intel/liveRows.ts
--                      (source, sector, geo, metric, and `p:<period>` or, with
--                      no period, `d:<UTC day of ts>`). Set on live rows the
--                      D7711 writer stores; null on every row written before,
--                      and on development stub rows, which are appended as
--                      before.
--   superseded_at      when a revised value replaced this row; null while it
--                      is the current value.
--   supersedes_row_id  on a revised row, the id of the row it replaced.
--
-- WHY THE UNIQUE INDEX IS ON observation_key AND NOT ON THE FIVE COLUMNS.
-- #7711 proposed (source_key, sector, geo, metric_key, observed_period) where
-- the period is set, on the premise that no stored row carried a period. That
-- held on 19 and 23 November, but the six keyless connectors flagged live
-- (D538) store a period on every row since D7707 and run four times a day, so
-- by the time this file applies production may hold several rows per period.
-- Owner answer A leaves those rows as they are, and an index over them would
-- fail to build and stop the deploy. Only rows the D7711 writer stores carry
-- `observation_key`, so the index builds on any history, and it also covers
-- rows with no period, which the five-column index could not (D7711).
--
-- Additive only, and no backfill: no existing row changes, so no index value
-- changes (D7708 already counts each observation once). Not re-runnable
-- (SQLite has no ADD COLUMN IF NOT EXISTS); the migration ledger stops the
-- replay. services/market_intel/schema.ts declares the same columns and index
-- for a development database through runSchemaBootstrap.
--
-- The unique index is on a table that already exists, so the rollback
-- classifier calls this file manual (D8532); its rehearsed forward fix
-- re-creates the index.
-- forward-fix: cloudflare-worker/sql/forward-fixes/202612091256_7711_market_intel_row_identity.fix.sql
ALTER TABLE market_intel_rows ADD COLUMN observation_key TEXT;
ALTER TABLE market_intel_rows ADD COLUMN superseded_at TEXT;
ALTER TABLE market_intel_rows ADD COLUMN supersedes_row_id INTEGER;

-- At most one current row per observation the D7711 writer stored.
CREATE UNIQUE INDEX IF NOT EXISTS uq_mi_rows_current_observation
  ON market_intel_rows(observation_key)
  WHERE observation_key IS NOT NULL AND superseded_at IS NULL;
