-- Forward fix for 202611290048_9290_eadwyn_turn_run.sql (D9290, #9290).
--
-- That migration adds `run_id` and `reply_json` to eadwyn_messages and a partial unique index over
-- (conversation_id, run_id, role) for rows with a run id. A Worker one version back needs nothing: it never names
-- either column, so every row it writes has run_id NULL, which the partial index never compares. What a manual
-- recovery can lose is the index, and with it the guard that one run id stores one member turn and one reply. This
-- fix puts it back as the migration wrote it. It never deletes, moves or rewrites a row.
--
-- Idempotent: CREATE ... IF NOT EXISTS. Rows written while the index was missing could only collide if the D9290
-- Worker served without it; then the CREATE fails and names the table, and nothing is changed. The release-window
-- rehearsal runs it on the migrated database and on a clean build (D8532, step 5).

CREATE UNIQUE INDEX IF NOT EXISTS idx_eadwyn_messages_run
  ON eadwyn_messages(conversation_id, run_id, role) WHERE run_id IS NOT NULL;
