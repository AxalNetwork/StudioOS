/**
 * D5987 (#5987): an episode in the D5979 outbox recovers only when both hold: the deployment
 * serving now is later than the one it opened on, and fresh healthy evidence for the same
 * operation exists after that deploy (and after the last occurrence). A closed issue, a merged
 * PR or a deploy alone never recovers it. Deployment truth is read from the D5673 store only.
 */
import type { Env } from '../types';
import { cfHash, parseCfReceipt, type CfScript } from './cloudflareSourceReceipt';

/** Healthy evidence must be at most this old when the decision is made. */
export const RECOVERY_EVIDENCE_FRESH_MS = 15 * 60 * 1000;
const SKEW_MS = 60_000;
const PASS_LIMIT = 20;

/** One healthy reading for an operation, or none, from whatever records them (a port: no store exists yet). */
export type HealthEvidence =
  | { state: 'healthy'; fingerprint: string; observedMs: number; samples: number }
  | { state: 'none' };
export interface HealthEvidenceSource {
  /** The newest healthy reading for the operation. Throwing means the evidence could not be read. */
  latest(fingerprint: string): Promise<HealthEvidence>;
}

/** What the deployment store could not supply. Each names one missing fact, never a guess. */
export type DeploymentGap =
  | 'deployment_store_unreadable'
  | 'active_deployment_unrecorded'
  | 'active_version_not_single'
  | 'active_deployment_receipt_missing'
  | 'deployments_not_observed_since_opening'
  | 'opening_deployment_unrecorded'
  | 'deployment_history_gap';

export type ActiveDeployment = { deploymentId: string; version: string; activeVersions: string; deployedMs: number; observedThroughMs: number };

export type RecoveryDecision =
  | { state: 'recovered'; deploymentId: string; version: string; evidenceMs: number }
  | { state: 'open'; reason: 'no_later_deployment' | 'same_version_as_opening' | 'no_healthy_evidence'
      | 'evidence_other_operation' | 'evidence_before_deploy' | 'evidence_before_last_occurrence' | 'evidence_stale' }
  | { state: 'unknown'; missing: Array<DeploymentGap | 'opening_time_unrecorded' | 'evidence_unreadable'> }
  | { state: 'not_open' }
  | { state: 'not_found' }
  | { state: 'raced' };

type Row = { episode_id: string; fingerprint: string; opened_ms: number | null; last_seen_ms: number | null; is_open: number };

/** The deployment receipt codes that put a version into service (bound, never written into the query). */
const DEPLOY_CODES = ['traffic_changed', 'rollback', 'unattributed'] as const;
const sourceKey = (script: CfScript) => `deployments:${script}`;

/**
 * The deployment serving now, from the D5673 cursor and its own receipt. Reads the store's
 * tables directly; it never writes the cursor (the store's `read` would create one).
 */
export async function readActiveDeployment(db: D1Database, script: CfScript = 'studioos')
  : Promise<{ ok: true; active: ActiveDeployment } | { ok: false; missing: DeploymentGap[] }> {
  let cursor: { revision: number; through_ms: number; active_id: string | null; active_versions: string } | null;
  try {
    cursor = await db.prepare('SELECT revision, through_ms, active_id, active_versions FROM cf_source_cursors WHERE source_key = ?')
      .bind(sourceKey(script)).first();
  } catch {
    return { ok: false, missing: ['deployment_store_unreadable'] };
  }
  if (!cursor || cursor.revision < 1 || !cursor.active_id) return { ok: false, missing: ['active_deployment_unrecorded'] };
  const missing: DeploymentGap[] = [];
  let versions: unknown;
  try { versions = JSON.parse(cursor.active_versions); } catch { versions = null; }
  // A split (or empty) traffic table has no one version that "the deploy" put in service.
  if (!Array.isArray(versions) || versions.length !== 1 || typeof versions[0] !== 'string') missing.push('active_version_not_single');
  let deployedMs: number | null = null;
  try {
    const row = await db.prepare('SELECT receipt_json FROM cf_source_receipts WHERE receipt_id = ? AND source_key = ?')
      .bind(await cfHash([script, ['deploy', cursor.active_id]]), sourceKey(script)).first<{ receipt_json: string }>();
    if (row) deployedMs = parseCfReceipt(JSON.parse(row.receipt_json)).occurred_ms;
  } catch {
    return { ok: false, missing: ['deployment_store_unreadable'] };
  }
  if (deployedMs === null) missing.push('active_deployment_receipt_missing');
  if (missing.length) return { ok: false, missing };
  return { ok: true, active: { deploymentId: cursor.active_id, version: (versions as string[])[0], activeVersions: cursor.active_versions,
    deployedMs: deployedMs!, observedThroughMs: cursor.through_ms } };
}

/** The single version serving at `at`: the latest deployment receipt at or before it. */
async function versionServingAt(db: D1Database, script: CfScript, at: number): Promise<string[] | null> {
  const row = await db.prepare(`SELECT receipt_json FROM cf_source_receipts
    WHERE source_key = ? AND json_extract(receipt_json, '$.family') = 'deployment'
      AND json_extract(receipt_json, '$.component') = 'release' AND json_extract(receipt_json, '$.code') IN (?, ?, ?)
      AND json_extract(receipt_json, '$.occurred_ms') <= ?
    ORDER BY json_extract(receipt_json, '$.occurred_ms') DESC, receipt_id DESC LIMIT 1`)
    .bind(sourceKey(script), ...DEPLOY_CODES, at).first<{ receipt_json: string }>();
  if (!row) return null;
  return parseCfReceipt(JSON.parse(row.receipt_json)).versions.filter(v => v.weight === null || v.weight > 0).map(v => v.id);
}

/** Receipts that say the order of deployments in a window is not known. */
async function historyGap(db: D1Database, script: CfScript, from: number, to: number): Promise<boolean> {
  const row = await db.prepare(`SELECT 1 AS gap FROM cf_source_receipts
    WHERE source_key = ? AND json_extract(receipt_json, '$.component') = 'coverage'
      AND json_extract(receipt_json, '$.code') = 'history_gap'
      AND json_extract(receipt_json, '$.window_end_ms') >= ? AND json_extract(receipt_json, '$.window_start_ms') <= ?
    LIMIT 1`).bind(sourceKey(script), from, to).first<{ gap: number }>();
  return !!row;
}

async function record(env: Env, episodeId: string, decision: RecoveryDecision, sweptMs: number) {
  await env.DB.prepare('UPDATE section_incident_outbox SET recovery_check = ?, recovery_swept_ms = ? WHERE episode_id = ? AND is_open = 1')
    .bind(JSON.stringify(decision), sweptMs, episodeId).run();
  return decision;
}

/** Decide one episode and, when it qualifies, record the recovery once. */
export async function decideSectionIncidentRecovery(
  env: Env,
  episodeId: string,
  evidence: HealthEvidenceSource,
  now = new Date(),
  script: CfScript = 'studioos',
): Promise<RecoveryDecision> {
  const instant = now.getTime();
  const row = await env.DB.prepare(`SELECT episode_id, fingerprint, opened_ms, last_seen_ms, is_open
    FROM section_incident_outbox WHERE episode_id = ?`).bind(episodeId).first<Row>();
  if (!row) return { state: 'not_found' };
  if (row.is_open !== 1) return { state: 'not_open' };
  if (row.opened_ms == null) return record(env, episodeId, { state: 'unknown', missing: ['opening_time_unrecorded'] }, instant);

  const read = await readActiveDeployment(env.DB, script);
  if (!read.ok) return record(env, episodeId, { state: 'unknown', missing: read.missing }, instant);
  const { active } = read;
  if (active.observedThroughMs < row.opened_ms) {
    return record(env, episodeId, { state: 'unknown', missing: ['deployments_not_observed_since_opening'] }, instant);
  }
  if (active.deployedMs <= row.opened_ms) return record(env, episodeId, { state: 'open', reason: 'no_later_deployment' }, instant);
  const opening = await versionServingAt(env.DB, script, row.opened_ms);
  const missing: DeploymentGap[] = [];
  if (!opening) missing.push('opening_deployment_unrecorded');
  if (await historyGap(env.DB, script, row.opened_ms, active.deployedMs)) missing.push('deployment_history_gap');
  if (missing.length) return record(env, episodeId, { state: 'unknown', missing }, instant);
  if (opening!.length === 1 && opening![0] === active.version) {
    return record(env, episodeId, { state: 'open', reason: 'same_version_as_opening' }, instant);
  }

  let healthy: HealthEvidence;
  try {
    healthy = await evidence.latest(row.fingerprint);
  } catch {
    return record(env, episodeId, { state: 'unknown', missing: ['evidence_unreadable'] }, instant);
  }
  if (!healthy || (healthy.state !== 'healthy' && healthy.state !== 'none')
      || (healthy.state === 'healthy' && (!Number.isSafeInteger(healthy.observedMs) || healthy.observedMs > instant + SKEW_MS
        || !Number.isSafeInteger(healthy.samples) || healthy.samples < 1))) {
    return record(env, episodeId, { state: 'unknown', missing: ['evidence_unreadable'] }, instant);
  }
  if (healthy.state === 'none') return record(env, episodeId, { state: 'open', reason: 'no_healthy_evidence' }, instant);
  if (healthy.fingerprint !== row.fingerprint) return record(env, episodeId, { state: 'open', reason: 'evidence_other_operation' }, instant);
  if (healthy.observedMs <= active.deployedMs) return record(env, episodeId, { state: 'open', reason: 'evidence_before_deploy' }, instant);
  if (row.last_seen_ms != null && healthy.observedMs <= row.last_seen_ms) {
    return record(env, episodeId, { state: 'open', reason: 'evidence_before_last_occurrence' }, instant);
  }
  if (instant - healthy.observedMs > RECOVERY_EVIDENCE_FRESH_MS) return record(env, episodeId, { state: 'open', reason: 'evidence_stale' }, instant);

  const decision: RecoveryDecision = { state: 'recovered', deploymentId: active.deploymentId, version: active.version,
    evidenceMs: healthy.observedMs };
  // Fenced on what was read: an occurrence written meanwhile, or another deployment now serving, keeps the episode open.
  const won = await env.DB.prepare(`UPDATE section_incident_outbox
    SET is_open = 0, recovered = recovered + 1, recovered_deployment = ?, recovered_version = ?, recovered_ms = ?,
        recovery_check = ?, recovery_swept_ms = ?, state = CASE WHEN state = 'delivered' THEN 'pending' ELSE state END
    WHERE episode_id = ? AND is_open = 1 AND opened_ms = ? AND last_seen_ms IS ?
      AND EXISTS (SELECT 1 FROM cf_source_cursors WHERE source_key = ? AND active_id = ? AND active_versions = ?)
    RETURNING episode_id`)
    .bind(active.deploymentId, active.version, instant, JSON.stringify(decision), instant, episodeId, row.opened_ms, row.last_seen_ms,
      sourceKey(script), active.deploymentId, active.activeVersions)
    .first<{ episode_id: string }>();
  if (won) return decision;
  await env.DB.prepare('UPDATE section_incident_outbox SET recovery_swept_ms = ? WHERE episode_id = ? AND is_open = 1')
    .bind(instant, episodeId).run();
  return { state: 'raced' };
}

/** The scheduled pass over open episodes. Not wired to any cron: no healthy-evidence source exists yet (D5987). */
export async function evaluateSectionIncidentRecoveries(env: Env, evidence: HealthEvidenceSource, now = new Date()) {
  const open = await env.DB.prepare(`SELECT episode_id FROM section_incident_outbox WHERE is_open = 1
    ORDER BY recovery_swept_ms IS NOT NULL, recovery_swept_ms, episode_id LIMIT ?`).bind(PASS_LIMIT).all<{ episode_id: string }>();
  const tally: Record<RecoveryDecision['state'], number> = { recovered: 0, open: 0, unknown: 0, not_open: 0, not_found: 0, raced: 0 };
  for (const { episode_id } of open.results) tally[(await decideSectionIncidentRecovery(env, episode_id, evidence, now)).state] += 1;
  return tally;
}
