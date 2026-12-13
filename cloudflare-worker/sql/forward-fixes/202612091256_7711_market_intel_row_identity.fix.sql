-- Forward fix for 202612091256_7711_market_intel_row_identity.sql (D7711, #7711).
--
-- That migration adds `observation_key`, `superseded_at` and `supersedes_row_id` to market_intel_rows and a partial
-- unique index over observation_key for current rows that carry one. A Worker one version back needs nothing: it never
-- names the new columns, so every row it writes has observation_key NULL, which the partial index never compares. What
-- a manual recovery can lose is the index, and with it the guard that one observation keeps one current row. This fix
-- puts it back as the migration wrote it. It never deletes, moves or rewrites a row.
--
-- Idempotent: CREATE ... IF NOT EXISTS. Rows written while the index was missing could only collide if the D7711
-- Worker served without it; then the CREATE fails and names the table, and nothing is changed. The release-window
-- rehearsal runs it on the migrated database and on a clean build (D8532, step 5).

CREATE UNIQUE INDEX IF NOT EXISTS uq_mi_rows_current_observation
  ON market_intel_rows(observation_key)
  WHERE observation_key IS NOT NULL AND superseded_at IS NULL;
