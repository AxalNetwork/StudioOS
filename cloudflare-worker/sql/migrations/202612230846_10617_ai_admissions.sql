-- D10617 (#10617): one capacity reservation for one AI operation (services/aiAdmission.ts).
--
-- Additive. Nothing reads or writes this table unless AI_ADMISSION is `on`, which no environment sets.
-- It holds no prompt, answer, name or address: `input_digest` is a SHA-256 bound to the operation id, and `tenant`
-- is an account number (`user:<id>`), or `system`. Money is whole micro-USD. Times are epoch seconds, except
-- `first_seen_at`, which is epoch milliseconds so that waiting operations keep the order they arrived in.
--
-- `ai_budget_reservations` stays the member's money. `reservation_uid` names the hold the run took there, if any.
CREATE TABLE IF NOT EXISTS ai_admissions (
  operation_id     TEXT PRIMARY KEY NOT NULL,
  input_digest     TEXT NOT NULL CHECK (length(input_digest) = 64),
  tenant           TEXT NOT NULL,
  workload         TEXT NOT NULL,
  window_start     INTEGER NOT NULL,
  units_microusd   INTEGER NOT NULL CHECK (typeof(units_microusd) = 'integer' AND units_microusd >= 0),
  status           TEXT NOT NULL CHECK (status IN ('deferred', 'held', 'attempted', 'reconcile', 'settled', 'released')),
  settled_microusd INTEGER CHECK (settled_microusd IS NULL OR (typeof(settled_microusd) = 'integer' AND settled_microusd >= 0)),
  rate_revision    TEXT NOT NULL,
  defer_reason     TEXT CHECK (defer_reason IS NULL OR defer_reason IN ('platform_cap', 'workload_cap', 'tenant_cap', 'member_budget')),
  defers           INTEGER NOT NULL DEFAULT 0,
  reservation_uid  TEXT,
  first_seen_at    INTEGER NOT NULL,
  last_seen_at     INTEGER NOT NULL,
  admitted_at      INTEGER,
  expires_at       INTEGER,
  updated_at       INTEGER NOT NULL,
  CHECK ((status IN ('settled', 'released')) = (settled_microusd IS NOT NULL)),
  CHECK ((status = 'deferred') = (defer_reason IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS idx_ai_admissions_status_window ON ai_admissions (status, window_start);
CREATE INDEX IF NOT EXISTS idx_ai_admissions_tenant ON ai_admissions (tenant, status);
