/**
 * D10664 part 2 (#10664) — the Super Admin read of what one scope's agent tasks cost per accepted result, over
 * `services/agents/costReconciliation.ts`. Aggregates only: no run, prompt, task or person. It writes nothing.
 *
 *   GET /api/admin/ai-agents/cost-reconciliation?scope=company|project&id=&from=YYYY-MM-DD&to=YYYY-MM-DD[&cutoff=YYYY-MM-DDTHH:MM:SSZ]
 *
 * `from` and `to` are UTC days, both included. `cutoff` is now when left out.
 */
import { Hono } from 'hono';
import { requireSuperAdmin } from '../auth';
import type { Env } from '../types';
import { refuse } from '../util/refusal';
import type { RouteMount } from '../util/routeRegistry';
import { CohortTooLarge, costReconciliation } from '../services/agents/costReconciliation';
import { TaskEvidenceScopeError } from '../services/agents/taskEvidence';

const DAY_MS = 86_400_000;
const sql = (ms: number) => new Date(ms).toISOString().slice(0, 19).replace('T', ' ');

/** A real UTC instant written exactly this way, in milliseconds, or null (2026-02-30 is not one). */
function instant(v: string | undefined, suffix: string): number | null {
  const iso = `${v ?? ''}${suffix}`;
  if (!/^20\d\d-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(iso)) return null;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) && new Date(ms).toISOString().replace('.000', '') === iso ? ms : null;
}

const r = new Hono<{ Bindings: Env }>();

r.get('/', async (c) => {
  c.header('Cache-Control', 'no-store');
  await requireSuperAdmin(c);
  const kind = c.req.query('scope');
  const rawId = c.req.query('id') ?? '';
  if ((kind !== 'company' && kind !== 'project') || !/^[1-9]\d{0,14}$/.test(rawId)) {
    return refuse(c, 400, { code: 'invalid_scope', message: 'Choose one company or one project. Costs of two owners are never read together.' });
  }
  const from = instant(c.req.query('from'), 'T00:00:00Z');
  const to = instant(c.req.query('to'), 'T00:00:00Z');
  if (from == null || to == null || to < from) return refuse(c, 400, { code: 'invalid_window', message: 'Choose the first and last day the tasks were created, as UTC days.' });
  const now = Math.floor(Date.now() / 1000) * 1000;
  const cutoff = c.req.query('cutoff') === undefined ? now : instant(c.req.query('cutoff'), '');
  if (cutoff == null || cutoff > now || cutoff <= from) return refuse(c, 400, { code: 'invalid_cutoff', message: 'Choose a cutoff after the first day and not in the future.' });
  try {
    const read = await costReconciliation(c.env, { scope: { kind, id: Number(rawId) }, from: sql(from), before: sql(to + DAY_MS), cutoff: sql(cutoff) });
    if (!read) return refuse(c, 404, { code: 'scope_not_found', message: 'That company or project was not found.' });
    return c.json({ ...read, read_at: sql(now) });
  } catch (e) {
    if (e instanceof CohortTooLarge) return refuse(c, 422, { code: 'cohort_too_large', message: 'This scope has more records than one read takes, so no figure is shown rather than a partial one.' });
    if (e instanceof TaskEvidenceScopeError) return refuse(c, 409, { code: 'mixed_scope', message: 'A record here belongs to another owner or to an HQ evaluation, so no figure is shown.', extra: { record_kind: e.kind } });
    return refuse(c, 503, { code: 'reconciliation_unavailable', message: 'The reconciliation read failed. No figure is shown rather than an old or partial one. Try again.', raw: e });
  }
});

export const mount: RouteMount = { path: '/api/admin/ai-agents/cost-reconciliation', router: r };
export default r;
