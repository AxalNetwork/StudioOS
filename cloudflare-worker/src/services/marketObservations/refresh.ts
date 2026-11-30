/**
 * D7930 (#7930): the scheduled refresh of registered market-observation plans from the existing Worker tick, on the HQ
 * production Worker only. Each due plan of an enabled source runs one bounded batch through its own importer and the
 * shared writer; a failure writes no observation (the last good value stays) and is recorded on the plan and its run.
 */
import type { Env } from '../../types';
import { branchOf } from '../../util/branch';
import { reportPrivateError } from '../../util/errorPrivacy';
import { IMPORTERS } from './importers';
import { ImportRequestError, type ImportReport } from './write';

/** Per tick and per plan bounds. One batch per source per run is the provider pace; the importers pace inside a batch. */
export const REFRESH_LIMITS = Object.freeze({
  batches_per_run: 2,
  candidates: 40,
  wall_ms: 25_000,
  lease_ms: 10 * 60_000,
  continue_gap_ms: 5 * 60_000,
  first_backoff_ms: 30 * 60_000,
  plans_per_source: 8,
});
/** How often a plan is checked, from its source's `refresh_policy`: a fraction of the provider's publication period. */
export const CHECK_INTERVAL_DAYS: Readonly<Record<string, number>> = Object.freeze({
  monthly: 7, quarterly: 14, april_october: 30, annual: 30,
});
export const DEFAULT_CHECK_INTERVAL_DAYS = 30;
/** A plan with no complete pass for this many check intervals reads as stale. */
export const STALE_AFTER_INTERVALS = 2;
const DAY_MS = 86_400_000;

export const intervalMs = (policy: unknown) =>
  (typeof policy === 'string' && Object.hasOwn(CHECK_INTERVAL_DAYS, policy) ? CHECK_INTERVAL_DAYS[policy] : DEFAULT_CHECK_INTERVAL_DAYS) * DAY_MS;

/** Only the HQ production Worker refreshes. A branch (any BRANCH_CODE, valid or not), preview or dev does nothing. */
export function refreshEligible(env: Pick<Env, 'ENVIRONMENT' | 'BRANCH_CODE'>): boolean {
  if (env.ENVIRONMENT !== 'production') return false;
  try { return branchOf(env) === null; } catch { return false; }
}

type Registry = Readonly<Record<string, { source_id: string; validate: (raw: unknown) => unknown; run: (env: Env, params: any, cursor?: unknown) => Promise<ImportReport> }>>;
type Candidate = { id: number; source_id: string; importer: string; params_json: string; cursor: string | null; consecutive_failures: number; refresh_policy: string | null };
export type PlanOutcome = 'succeeded' | 'continued' | 'partial' | 'failed' | 'refused';
export interface RefreshReport {
  eligible: boolean; considered: number; ran: number; raced: number; deferred: number; held_disabled: number;
  outcomes: { plan_id: number; source_id: string; outcome: PlanOutcome; run_id: number | null; error: string | null }[];
}

const iso = (ms: number) => new Date(ms).toISOString();
const refusedText = (code: string) => /^[a-z0-9_]{1,64}$/.test(code) ? 'refused ' + code : 'refused';

type PlanResult = { report: ImportReport } | { refused: string } | { unavailable: true };
/** 30 minutes after the first failure, doubling, never longer than the plan's check interval. */
export const backoffMs = (interval: number, failures: number) =>
  Math.min(interval, REFRESH_LIMITS.first_backoff_ms * 2 ** Math.min(Math.max(failures, 1) - 1, 20));

/** Next state of a plan after one batch. Pure, so the schedule is tested without a clock or a provider. */
export function nextPlanState(plan: Pick<Candidate, 'cursor' | 'consecutive_failures' | 'refresh_policy'>, nowMs: number,
  result: PlanResult) {
  const interval = intervalMs(plan.refresh_policy);
  if ('unavailable' in result) {
    const failures = plan.consecutive_failures + 1;
    return { outcome: 'failed' as const, cursor: plan.cursor, due_at: iso(nowMs + backoffMs(interval, failures)), failures, complete: false,
      run_id: null, error: 'refresh_unavailable' };
  }
  if ('refused' in result) {
    return { outcome: 'refused' as const, cursor: result.refused === 'invalid_cursor' ? null : plan.cursor, due_at: iso(nowMs + interval),
      failures: plan.consecutive_failures + 1, complete: false, run_id: null, error: refusedText(result.refused) };
  }
  const r = result.report;
  if (r.status === 'succeeded') {
    const more = typeof r.next_cursor === 'string' && r.next_cursor.length > 0;
    return { outcome: more ? 'continued' as const : 'succeeded' as const, cursor: more ? r.next_cursor : null,
      due_at: iso(nowMs + (more ? REFRESH_LIMITS.continue_gap_ms : interval)), failures: 0, complete: !more, run_id: r.run_id, error: null };
  }
  // A failed or partial batch keeps the stored rows as they were and retries from the writer's cursor, backing off.
  const failures = plan.consecutive_failures + 1;
  return { outcome: r.status, cursor: r.next_cursor ?? null, due_at: iso(nowMs + backoffMs(interval, failures)), failures, complete: false,
    run_id: r.run_id, error: r.failure };
}

/** One tick of the refresh. At most `batches_per_run` batches, one per source, each on a plan this tick has leased. */
export async function runMarketObservationRefresh(env: Env, now: Date, registry: Registry = IMPORTERS as unknown as Registry): Promise<RefreshReport> {
  const report: RefreshReport = { eligible: refreshEligible(env), considered: 0, ran: 0, raced: 0, deferred: 0, held_disabled: 0, outcomes: [] };
  if (!report.eligible) return report;
  const nowMs = now.getTime(), at = iso(nowMs), started = Date.now();
  const held = await env.DB.prepare(
    `SELECT COUNT(*) AS n FROM research_market_refresh_plans p JOIN research_market_sources s ON s.id=p.source_id
      WHERE p.active=1 AND s.enabled<>1`).first<{ n: number }>();
  report.held_disabled = Number(held?.n || 0);
  const due = (await env.DB.prepare(
    `SELECT p.id,p.source_id,p.importer,p.params_json,p.cursor,p.consecutive_failures,s.refresh_policy
       FROM research_market_refresh_plans p JOIN research_market_sources s ON s.id=p.source_id
      WHERE p.active=1 AND s.enabled=1 AND datetime(p.due_at)<=datetime(?)
        AND (p.lease_expires_at IS NULL OR datetime(p.lease_expires_at)<=datetime(?))
      ORDER BY datetime(p.due_at), p.id LIMIT ?`,
  ).bind(at, at, REFRESH_LIMITS.candidates).all<Candidate>()).results || [];
  report.considered = due.length;
  const sources = new Set<string>();
  for (const plan of due) {
    if (sources.has(plan.source_id)) continue;
    if (report.ran >= REFRESH_LIMITS.batches_per_run || Date.now() - started >= REFRESH_LIMITS.wall_ms) { report.deferred++; continue; }
    const lease = iso(nowMs + REFRESH_LIMITS.lease_ms);
    const claim = await env.DB.prepare(
      `UPDATE research_market_refresh_plans SET lease_expires_at=?
        WHERE id=? AND active=1 AND datetime(due_at)<=datetime(?)
          AND (lease_expires_at IS NULL OR datetime(lease_expires_at)<=datetime(?))
          AND EXISTS (SELECT 1 FROM research_market_sources WHERE id=? AND enabled=1)`,
    ).bind(lease, plan.id, at, at, plan.source_id).run();
    if (Number(claim.meta?.changes || 0) !== 1) { report.raced++; continue; }
    sources.add(plan.source_id); report.ran++;
    let result: PlanResult;
    try {
      const importer = Object.hasOwn(registry, plan.importer) ? registry[plan.importer] : null;
      if (!importer || importer.source_id !== plan.source_id) throw new ImportRequestError('unknown_importer');
      const params = importer.validate(JSON.parse(plan.params_json));
      result = { report: await importer.run(env, params, plan.cursor ?? undefined) };
    } catch (error) {
      if (!(error instanceof ImportRequestError)) reportPrivateError('import_row', error, 'market_refresh_failed');
      result = error instanceof ImportRequestError ? { refused: error.code } : { unavailable: true };
    }
    const next = nextPlanState(plan, nowMs, result);
    await env.DB.prepare(
      `UPDATE research_market_refresh_plans SET lease_expires_at=NULL,cursor=?,due_at=?,consecutive_failures=?,last_run_id=COALESCE(?,last_run_id),
         last_attempt_at=?,last_outcome=?,last_error=?,last_complete_at=CASE WHEN ?=1 THEN ? ELSE last_complete_at END
        WHERE id=? AND lease_expires_at=?`,
    ).bind(next.cursor, next.due_at, next.failures, next.run_id, at, next.outcome === 'continued' ? 'succeeded' : next.outcome, next.error,
      next.complete ? 1 : 0, at, plan.id, lease).run();
    report.outcomes.push({ plan_id: plan.id, source_id: plan.source_id, outcome: next.outcome, run_id: next.run_id, error: next.error });
  }
  return report;
}

/** The line the tick records: counts and classed failures only, never a provider body. */
export function refreshSummary(r: RefreshReport): string {
  const n = (o: PlanOutcome) => r.outcomes.filter(x => x.outcome === o).length;
  return `market observation refresh ran=${r.ran} succeeded=${n('succeeded')} continued=${n('continued')} partial=${n('partial')}`
    + ` failed=${n('failed')} refused=${n('refused')} deferred=${r.deferred} raced=${r.raced} held_disabled=${r.held_disabled}`;
}

/** Register (or re-activate) a plan. The parameters are the importer's own validated, canonical form. */
export async function registerRefreshPlan(env: Env, input: { importer: unknown; params: unknown; reason: string; actor: number | null }, now = new Date()) {
  if (typeof input.importer !== 'string' || !Object.hasOwn(IMPORTERS, input.importer)) throw new ImportRequestError('unknown_importer');
  const importer = IMPORTERS[input.importer as keyof typeof IMPORTERS];
  const params = JSON.stringify(importer.validate(input.params as never));
  const source = await env.DB.prepare('SELECT enabled FROM research_market_sources WHERE id=?').bind(importer.source_id).first<{ enabled: number }>();
  if (!source) throw new ImportRequestError('source_not_found', 404);
  if (source.enabled !== 1) throw new ImportRequestError('source_disabled', 409);
  const at = now.toISOString();
  const row = await env.DB.prepare(
    `INSERT INTO research_market_refresh_plans(source_id,importer,params_json,active,reason,created_by,created_at,due_at)
     SELECT ?,?,?,1,?,?,?,? WHERE (SELECT COUNT(*) FROM research_market_refresh_plans WHERE source_id=? AND active=1
       AND NOT (importer=? AND params_json=?)) < ?
     ON CONFLICT(importer, params_json) DO UPDATE SET
       due_at=CASE WHEN active=0 THEN excluded.due_at ELSE due_at END,
       consecutive_failures=CASE WHEN active=0 THEN 0 ELSE consecutive_failures END,
       active=1, reason=excluded.reason, stopped_at=NULL, stopped_by=NULL
     RETURNING id`,
  ).bind(importer.source_id, input.importer, params, input.reason, input.actor, at, at,
    importer.source_id, input.importer, params, REFRESH_LIMITS.plans_per_source).first<{ id: number }>();
  if (!row) throw new ImportRequestError('refresh_plan_limit', 409);
  return { id: row.id, source_id: importer.source_id, importer: input.importer, params: JSON.parse(params) };
}

/** Stop a plan. Its state and its runs stay readable; a stopped plan is never leased again. */
export async function stopRefreshPlan(env: Env, id: number, actor: number | null, now = new Date()) {
  const r = await env.DB.prepare('UPDATE research_market_refresh_plans SET active=0,stopped_at=?,stopped_by=? WHERE id=? AND active=1')
    .bind(now.toISOString(), actor, id).run();
  if (Number(r.meta?.changes || 0) !== 1) throw new ImportRequestError('refresh_plan_not_found', 404);
}

type PlanRow = Record<string, unknown> & { active: number; source_enabled: number; refresh_policy: string | null; created_at: string;
  last_complete_at: string | null; consecutive_failures: number; cursor: string | null; last_error: string | null; params_json: string };

/** What an operator reads: each flag measured from the plan's own record, and one label in a fixed order. */
export function describePlan(row: PlanRow, nowMs: number) {
  const interval = intervalMs(row.refresh_policy), limit = interval * STALE_AFTER_INTERVALS;
  const since = Date.parse(String(row.last_complete_at ?? row.created_at));
  const stale = row.active === 1 && row.source_enabled === 1 && (!Number.isFinite(since) || nowMs - since > limit);
  const failing = row.active === 1 && row.consecutive_failures > 0;
  const status_label = row.active !== 1 ? 'Stopped' : row.source_enabled !== 1 ? 'Off: source disabled'
    : failing ? 'Failing' : stale ? 'Stale' : row.cursor ? 'In progress' : row.last_complete_at ? 'Current' : 'Not yet refreshed';
  const { params_json, cursor, source_enabled, ...rest } = row;
  return { ...rest, params: JSON.parse(params_json), in_progress: cursor !== null, source_enabled: source_enabled === 1,
    check_interval_days: interval / DAY_MS, stale, failing, status_label };
}

export async function listRefreshPlans(env: Env, source: string | null, limit: number, now = new Date()) {
  const rows = (await env.DB.prepare(
    `SELECT p.id,p.source_id,p.importer,p.params_json,p.active,p.reason,p.created_at,p.stopped_at,p.due_at,p.cursor,p.last_run_id,
            p.last_attempt_at,p.last_outcome,p.last_error,p.last_complete_at,p.consecutive_failures,s.enabled AS source_enabled,s.refresh_policy
       FROM research_market_refresh_plans p JOIN research_market_sources s ON s.id=p.source_id
      WHERE (? IS NULL OR p.source_id=?) ORDER BY p.id DESC LIMIT ?`,
  ).bind(source, source, limit).all<PlanRow>()).results || [];
  return rows.map(r => describePlan(r, now.getTime()));
}
