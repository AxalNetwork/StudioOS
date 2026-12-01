/** D7722: study-owner demand and entry-plan reads from the linked venture, under each source module's access rule. */
import { Hono } from 'hono';
import { toMajorString } from '../../../frontend/src/lib/money.js';
import type { Env, User } from '../types';
import { requireAuth } from '../auth';
import { checkProjectOwner } from './research_projects';
import { studyError } from './research_study_questions';
import { canReadBoard } from './_founder_validate_helpers';
import { canAccessProject } from '../services/projectAccess';
import { isTeamViewer } from '../services/mercury/teamViewer';
import { visitStage } from '../services/posthog/visits';
import { kinds as validateKinds, ventureById } from '../services/studyRefs/validate';
import { kinds as growKinds } from '../services/studyRefs/grow';
import { resolveStudyRefs, studyRefCatalogue } from '../services/studyRefs/registry';
import type { StoredStudyRef } from '../services/studyRefs/types';
import type { RouteMount } from '../util/routeRegistry';

const router = new Hono<{ Bindings: Env }>();
type Ref = StoredStudyRef & { uid: string; segment_id: number | null };
type Data = Record<string, unknown>;
type Segment = { id: number; uid: string; name: string; validate_segment_id: number | null; sample_note: string | null };
type Reading = { ref: Ref; data: Data };
const unavailable = (reason: string) => ({ state: 'not_recorded', reason });
async function records(env: Env, viewer: User, refs: Ref[]) {
  const answers = await resolveStudyRefs(env, viewer, refs);
  const readable: Reading[] = [];
  const withheld: { uid: string; kind: string; state: string; reason?: string }[] = [];
  for (const ref of refs) {
    const answer = answers.get(ref.id);
    if (answer?.state === 'ok') {
      readable.push({ ref, data: { ...answer.pinned, pinned_version: ref.pinned_version,
        current_version: answer.current_version, is_current: ref.pinned_version === answer.current_version } });
    } else {
      withheld.push({ uid: ref.uid, kind: ref.kind, state: answer?.state ?? 'unreadable',
        ...(answer?.state === 'unreadable' && { reason: answer.reason ?? 'source_read_failed' }) });
    }
  }
  return { readable, withheld };
}
function demandGroups(rows: Reading[], segments: Segment[]) {
  type Group = { segment: string | null; validate_segment_id: number | null; name: string; sample_note: string | null; interviews_held: number;
    experiments_with_results: number; stages: Record<string, number | null>; evidence: Data[] };
  const groups = new Map<string, Group>();
  const seen = new Map<string, Set<string>>();
  for (const { ref, data } of rows) {
    const filed = segments.find(s => s.id === ref.segment_id);
    const real = data.segment_id == null ? null : Number(data.segment_id);
    // When two study segments cite the same Validate segment, only the filing can disambiguate.
    const matches = real == null ? [] : segments.filter(s => s.validate_segment_id === real);
    const study = real == null || filed?.validate_segment_id === real ? filed : matches.length === 1 ? matches[0] : undefined;
    const key = study?.uid ?? (real == null ? 'none' : 'validate:' + real);
    if (!groups.has(key)) {
      groups.set(key, { segment: study?.uid ?? null, validate_segment_id: study?.validate_segment_id ?? real, name: study?.name ?? String(data.segment_name ?? 'No segment recorded'),
        sample_note: study?.sample_note ?? null, interviews_held: 0, experiments_with_results: 0,
        stages: { waitlist: null, need: null, stated_willingness: null, letter_of_intent: null, pre_sale: null, trial: null, repeat: null }, evidence: [] });
      seen.set(key, new Set());
    }
    const g = groups.get(key)!;
    const identity = ref.kind + '/' + ref.source_key;
    if (seen.get(key)!.has(identity)) continue;
    seen.get(key)!.add(identity);
    g.evidence.push({ uid: ref.uid, reference_kind: ref.kind, ...data });
    if (typeof data.counted !== 'boolean') continue;
    if (ref.kind === 'discovery_interview' && data.counted) g.interviews_held++;
    if (ref.kind === 'validate_experiment' && data.counted) g.experiments_with_results++;
    if (typeof data.stage === 'string' && Object.hasOwn(g.stages, data.stage)) {
      // A venture-wide aggregate already includes confirmed waitlist signals. Keep it separate from segment counts.
      if (ref.kind === 'validate_waitlist') continue;
      g.stages[data.stage] = (g.stages[data.stage] ?? 0) + Number(data.counted);
    }
  }
  return [...groups.values()];
}

export function payback(cac: { cac_cents?: unknown; currency?: unknown; cac_reason?: unknown }, annual: number | null, currency: string | null) {
  const inputs = { channel_cac_cents: cac.cac_cents ?? null, cac_currency: cac.currency ?? null,
    annual_revenue_per_account: annual, revenue_currency: currency };
  const label = 'Payback on revenue';
  let reason: string | null = null;
  if (typeof cac.cac_cents !== 'number') reason = String(cac.cac_reason ?? 'Channel CAC not recorded');
  else if (annual == null || annual <= 0) reason = 'Positive annual revenue per account not recorded';
  else if (!currency || currency !== cac.currency) reason = 'CAC and revenue per account require the same recorded currency';
  const amount = toMajorString(cac.cac_cents, currency);
  if (reason || amount == null || annual == null) return { ...unavailable(reason ?? 'Channel CAC not recorded'), label, inputs, months: null };
  return { state: 'recorded', label, inputs, months: Number(amount) * 12 / annual };
}

async function entryPlan(env: Env, viewer: User, project: number, refs: Ref[], grow: Reading[], channelsState: string) {
  const prices = studyRefCatalogue().filter(k => k.available && k.module === 'competitor' && k.topics.includes('pricing') && k.kind.includes('price'));
  const price = await records(env, viewer, refs.filter(r => prices.some(k => k.kind === r.kind)));
  const sizing = await records(env, viewer, refs.filter(r => r.kind === 'sizing_version' && r.venture_project_id === project));
  const versions = sizing.readable.map(r => r.ref.source_key);
  const inputs = versions.length ? (await env.DB.prepare(
    `SELECT v.uid, i.input_key, i.value FROM market_sizing_versions v JOIN market_sizing_version_inputs i ON i.version_id = v.id
      WHERE v.project_id = ? AND v.uid IN (SELECT value FROM json_each(?))
        AND i.input_key IN ('capacity','salesCycleMonths','retentionPct','acv')`,
  ).bind(project, JSON.stringify(versions)).all<{ uid: string; input_key: string; value: number }>()).results : [];
  const plans = sizing.readable.map(({ ref, data }) => {
    const input = new Map(inputs.filter(i => i.uid === ref.source_key).map(i => [i.input_key, i.value]));
    return { uid: ref.uid, version: data.version_number, pinned_version: data.pinned_version,
      current_version: data.current_version, is_current: data.is_current, capacity_deals_per_month: input.get('capacity') ?? null,
      sales_cycle_months: input.get('salesCycleMonths') ?? null, horizon_months: data.horizon_months,
      retention_pct: input.get('retentionPct') ?? null, annual_revenue_per_account: input.get('acv') ?? null, currency: String(data.currency) };
  });
  const channels = grow.filter(r => r.ref.kind === 'grow_channel_month').map(({ ref, data }) => ({
    uid: ref.uid, ...data, payback: plans.length ? plans.map(p => ({ sizing_ref: p.uid, month: (data.current as Data).month, ...payback(data.current as Data, p.annual_revenue_per_account, p.currency) }))
      : [payback(data.current as Data, null, null)],
  }));
  return { state: 'ok', channels, channels_state: channelsState, sizing: plans, sizing_withheld: sizing.withheld,
    prices: prices.length ? { state: 'ok', readings: price.readable.map(({ ref, data }) => ({ uid: ref.uid, ...data })), withheld: price.withheld }
      : unavailable('Price observation resolver is unavailable') };
}
async function moduleRead<T>(read: () => Promise<T>) {
  try { return await read(); } catch { return { state: 'unreadable', reason: 'source_read_failed' }; }
}
async function ventureRead(env: Env, user: User, studyProject: number, entry: boolean) {
  const study = await env.DB.prepare('SELECT venture_project_id FROM research_studies WHERE project_id = ? AND owner_user_id = ?')
    .bind(studyProject, user.id).first<{ venture_project_id: number | null }>();
  if (!study?.venture_project_id) return unavailable('No linked venture recorded');
  const v = await ventureById(env, study.venture_project_id);
  if (!v || v.deleted_at) return { state: 'gone' };
  const refs = (await env.DB.prepare(
    `SELECT id, uid, owner_user_id, kind, source_key, segment_id, venture_project_id, pinned_version, pinned_summary
       FROM research_study_refs WHERE project_id = ? AND owner_user_id = ? AND removed_at IS NULL
         AND (venture_project_id = ? OR venture_project_id IS NULL) ORDER BY id`,
  ).bind(studyProject, user.id, v.id).all<Ref>()).results;
  const validate = await moduleRead(async () => {
    if (!canReadBoard(v, user)) return { state: 'refused' };
    const result = await records(env, user, refs.filter(r => validateKinds.some(k => k.kind === r.kind)));
    const segments = (await env.DB.prepare(
      'SELECT id, uid, name, validate_segment_id, sample_note FROM research_study_segments WHERE project_id = ? AND archived_at IS NULL ORDER BY position, id',
    ).bind(studyProject).all<Segment>()).results;
    return { state: 'ok', segments: demandGroups(result.readable, segments), withheld: result.withheld };
  });
  const growResult = await moduleRead(async () => {
    if (!await canAccessProject(env, user, v)) return { state: 'refused' as const };
    const result = await records(env, user, refs.filter(r => growKinds.some(k => k.kind === r.kind)));
    const visits = await visitStage(env, v.id, await isTeamViewer(env, user, v.id));
    return { state: 'ok' as const, visits, ...result };
  });
  const channels = 'readable' in growResult ? growResult.readable : [];
  const grow = 'readable' in growResult ? { state: growResult.state, visits: growResult.visits,
    readings: channels.map(({ ref, data }) => ({ uid: ref.uid, kind: ref.kind, ...data })), withheld: growResult.withheld } : growResult;
  // Sizing versions and prices have their own registry gates, even if Grow refuses this viewer.
  if (entry) {
    const plan = await moduleRead(() => entryPlan(env, user, v.id, refs, channels, growResult.state));
    return { state: 'ok', validate, grow, entry_plan: plan };
  }
  return { state: 'ok', validate, grow };
}
router.get('/:uid/study/venture/demand', async c => {
  const user = await requireAuth(c);
  const project = await checkProjectOwner(c.env, c.req.param('uid'), user.id);
  if (!project) return studyError(c, 'project_not_found', 404);
  return c.json(await ventureRead(c.env, user, project.id, false));
});
router.get('/:uid/study/venture/entry-plan', async c => {
  const user = await requireAuth(c);
  const project = await checkProjectOwner(c.env, c.req.param('uid'), user.id);
  if (!project) return studyError(c, 'project_not_found', 404);
  return c.json(await ventureRead(c.env, user, project.id, true));
});
export default router;
export const mount: RouteMount = { path: '/api/research/projects', router: router };
