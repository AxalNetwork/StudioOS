-- D9290 (#9290): an Eadwyn ask stores the member's turn before the model runs, under a run id, and its reply under
-- the same id, so a replayed request returns what was stored instead of running again (routes/eadwyn.ts).
--
-- eadwyn_messages.run_id      the ask this row belongs to: the member's turn and the reply share it. NULL on every row
--                             written before this file, and on every row the Worker one version back writes.
-- eadwyn_messages.reply_json  on the member's turn only, and only between the model's answer and the reply's own row:
--                             the parsed answer, its proposal and its sources, parked in one small write so a reply
--                             whose row failed to store is finished on replay without a second run. Cleared in the
--                             same batch that stores the reply.
--
-- The unique index holds one member turn and one reply per run id in a conversation, so two replays racing cannot both
-- store a reply. It is partial (run_id IS NOT NULL): rows without a run id, old or new, are never compared.
--
-- Additive: ADD COLUMN with no NOT NULL and no default, CREATE INDEX IF NOT EXISTS. No backfill, no trigger, no
-- BEGIN/COMMIT. The Worker one version back never names either column, so a rollback keeps working.
--
-- The unique index makes the rollback classifier call this file manual; its rehearsed recovery (D8532):
-- forward-fix: cloudflare-worker/sql/forward-fixes/202611290048_9290_eadwyn_turn_run.fix.sql
ALTER TABLE eadwyn_messages ADD COLUMN run_id TEXT;
ALTER TABLE eadwyn_messages ADD COLUMN reply_json TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS idx_eadwyn_messages_run
  ON eadwyn_messages(conversation_id, run_id, role) WHERE run_id IS NOT NULL;
