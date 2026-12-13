-- 202612071414 — D5586 part 6 (#5586, WorkGraph under #5577): the coordinator's caps and each venture's swarm policy as
-- D1 records, the owner's answer D1 of 2026-11-28. Named by its UTC minute and its issue (D4106, D5398).
-- Decision: documentation/architecture/decisions/D5586-p6.md.
--
--   swarm_provider_caps     concurrent executions the `WorkspaceAdmission` coordinator may admit per provider (region
--                           '') or per `provider:region`. They become `AdmissionLimits.per_provider_running` and
--                           `per_region_running` (#5570); a provider or pair with no row admits nothing, as today.
--   swarm_venture_policies  one venture's standing swarm policy (`VenturePolicy` in `swarmAdmission.ts`): its kill
--                           switch, concurrency, queue bound, the modalities, providers and models it may use, its
--                           render budget and storage quota. A venture with no row admits nothing.
--
-- EMPTY ROWS ADMIT NOTHING. Nothing writes either table yet: the quota screen writes them once its canvas (#8832)
-- lands. Every default is the closed one: 0 concurrency, no modality, a 0 budget, a 0 quota, and a render needs its
-- release approval. A row the Worker cannot read whole (a modality list that does not parse) is `unavailable` and
-- admits nothing either; it is never read in part.
--
-- Additive only. Not a ledger: a cap or policy is the current value, edited in place. Admission's record stays #5570's
-- coordinator state and its audit `swarm_admission_events` (D5586-p2).

CREATE TABLE IF NOT EXISTS swarm_provider_caps (
  provider TEXT NOT NULL CHECK (provider IN ('cloudflare', 'azure', 'gcp', 'aws', 'byoc')),
  -- '' is the provider-wide cap; otherwise a region as `workspaceSpec.ts` spells one.
  region TEXT NOT NULL DEFAULT '' CHECK (region = '' OR (length(region) BETWEEN 2 AND 32 AND region GLOB '[a-z]*' AND region NOT GLOB '*[^a-z0-9-]*')),
  max_running INTEGER NOT NULL DEFAULT 0 CHECK (max_running >= 0 AND max_running <= 10000),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_by INTEGER REFERENCES users(id),
  PRIMARY KEY (provider, region)
);

CREATE TABLE IF NOT EXISTS swarm_venture_policies (
  tenant_id INTEGER NOT NULL CHECK (tenant_id >= 1),
  company_id INTEGER NOT NULL CHECK (company_id >= 1),
  halted INTEGER NOT NULL DEFAULT 0 CHECK (halted IN (0, 1)),
  max_concurrent INTEGER NOT NULL DEFAULT 0 CHECK (max_concurrent >= 0 AND max_concurrent <= 1000),
  max_waiting INTEGER NOT NULL DEFAULT 0 CHECK (max_waiting >= 0 AND max_waiting <= 1000),
  -- { "<modality>": { "max_concurrent": n, "providers": [..], "models": [..] } }; a modality with no entry admits nothing.
  modalities_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(modalities_json) AND json_type(modalities_json) = 'object'),
  render_budget_microusd INTEGER NOT NULL DEFAULT 0 CHECK (render_budget_microusd >= 0),
  storage_quota_bytes INTEGER NOT NULL DEFAULT 0 CHECK (storage_quota_bytes >= 0),
  render_approval_required INTEGER NOT NULL DEFAULT 1 CHECK (render_approval_required IN (0, 1)),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_by INTEGER REFERENCES users(id),
  PRIMARY KEY (tenant_id, company_id)
);
