-- D9454 (#9454, part of #7078) — how often each team ran at HQ's elastic ceiling.
--
-- HQ › AI agents › Policies (SA38, D4137-p7) asks which teams ran at the
-- elastic ceiling and how often, so Eadwyn can propose a higher one with its
-- reason. `agent_task_runs` cannot answer it: it does not record the limit a
-- team was held to when a run was admitted (a team's capacity mode and HQ's
-- ceiling both change without history), nor when a run stopped being live.
--
-- One row per team per UTC day. `times_at_ceiling` counts the admissions that took the
-- last place HQ's `elastic_runs_ceiling` allows (the team elastic, the limit
-- in force equal to that ceiling, the live runs reaching it); `ceiling` is the
-- ceiling the last of them reached. Written by `agents/engine.ts`
-- `noteElasticCeiling` after the run is admitted, best effort; read by
-- `GET /api/admin/ai-agents/policy` (Super Admin) only.
--
-- `scope_id` is the company id for a company team and the project id for a
-- project team. One new table, no change to an existing one.

CREATE TABLE IF NOT EXISTS agent_elastic_ceiling_days (
  scope_kind TEXT NOT NULL CHECK (scope_kind IN ('company', 'project')),
  scope_id INTEGER NOT NULL CHECK (scope_id > 0),
  day_key TEXT NOT NULL CHECK (length(day_key) = 10),
  times_at_ceiling INTEGER NOT NULL DEFAULT 0 CHECK (times_at_ceiling >= 0),
  ceiling INTEGER CHECK (ceiling IS NULL OR ceiling >= 1),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (scope_kind, scope_id, day_key)
);

CREATE INDEX IF NOT EXISTS idx_agent_elastic_ceiling_days_day
  ON agent_elastic_ceiling_days (day_key);
