/**
 * D10639 part 2 (#10639): the runway forecast traced to dated, unrestricted
 * operating cash, mounted at /api/runway-bridge.
 *
 *   GET  /:projectId                          each entity and currency with its three-month cash bridge and runway,
 *                                             the saved revisions, the next board pack and its choice
 *   GET  /:projectId/revisions/:uid           one saved revision, exactly as it was saved
 *   POST /:projectId/revisions                save the next revision {entity, assumptions?, scenarios?}
 *   POST /:projectId/restrictions             mark an amount restricted {entity, amount_minor, effective_on, reason}
 *   POST /:projectId/restrictions/:uid/release   release one mark {effective_on, reason}
 *   POST /:projectId/packs/:eventId           choose a pack's revision {revision_uid, expected_seq}
 *   GET  /:projectId/packs/:eventId/:meetingOn[/export.csv]   the pack's revision, and the board export of it
 *
 * WHO. Reads: `canAccessProject` with `write: true`, the gate of
 * /api/financial-statements whose figures these are: the founder, a team member
 * or an admin. An advisor, an investor and a stranger get the same 404, with no
 * figure, entity or count. Writes: the venture's owner only (the owner's Q2 A
 * and Q3 A on #10639), never an admin and never a support session.
 */
import { Hono, type Context } from 'hono';
import type { Env } from '../types';
import { requireAuth } from '../auth';
import { refuse } from '../util/refusal';
import type { RouteMount } from '../util/routeRegistry';
import { canAccessProject } from '../services/projectAccess';
import { isSupportSession } from '../services/companyAccess';
import { StatementRefusal } from '../services/financialStatements/contract';
import { RunwayRefusal } from '../services/runwayBridge/assumptions';
import { exportSummary, packCsv } from '../services/runwayBridge/exportPack';
import { isDay } from '../services/runwayBridge/dates';
import { choosePack, markRestricted, overview, packRevision, readRevision, releaseRestricted, saveRevision, type Scope } from '../services/runwayBridge/store';
import { ownsVenture } from './_founder_validate_helpers';

type Ctx = Context<{ Bindings: Env }>;
const r = new Hono<{ Bindings: Env }>();
const UID = /^[0-9a-f-]{36}$/i;
const today = () => new Date().toISOString().slice(0, 10);
const OWNER_ONLY = 'Only the venture owner chooses the board pack’s revision. You can compare scenarios and read every source.';

const notFound = (c: Ctx) => refuse(c, 404, { code: 'project_not_found', message: 'Not found.' });

type Allowed = { scope: Scope; owner: boolean };
/** The venture, when the caller may read its ledger, and whether they are its owner in their own session. */
async function venture(c: Ctx): Promise<Allowed | null> {
  const user = await requireAuth(c);
  const id = Number(c.req.param('projectId'));
  if (!Number.isSafeInteger(id) || id <= 0) return null;
  const p = await c.env.DB.prepare('SELECT id, founder_id FROM projects WHERE id = ?').bind(id).first<{ id: number; founder_id: number | null }>();
  if (!p || !(await canAccessProject(c.env, user, p, { write: true }))) return null;
  c.header('Cache-Control', 'private, no-store');
  return { scope: { user, projectId: id }, owner: user.role !== 'admin' && ownsVenture(p, user) && !(await isSupportSession(c)) };
}

function fail(c: Ctx, e: unknown) {
  if (e instanceof RunwayRefusal) return refuse(c, e.status, { code: e.code, message: e.message });
  if (e instanceof StatementRefusal) return refuse(c, e.status, { code: e.code, message: 'The imported statements could not be read.' });
  return refuse(c, 503, { code: 'runway_unreadable', message: 'The runway forecast could not be reached. This is not a claim that there is no cash. Try again in a moment.', raw: e });
}

async function read(c: Ctx, run: (s: Scope, owner: boolean) => Promise<Response>) {
  const v = await venture(c);
  if (!v) return notFound(c);
  try { return await run(v.scope, v.owner); } catch (e) { return fail(c, e); }
}
async function write(c: Ctx, run: (s: Scope, body: Record<string, unknown>) => Promise<object>) {
  const v = await venture(c);
  if (!v) return notFound(c);
  if (!v.owner) return refuse(c, 403, { code: 'owner_only', message: OWNER_ONLY });
  const body = await c.req.json().catch(() => null);
  if (!body || typeof body !== 'object' || Array.isArray(body)) return refuse(c, 400, { code: 'body_invalid', message: 'The request could not be read.' });
  try { return c.json(await run(v.scope, body as Record<string, unknown>)); } catch (e) { return fail(c, e); }
}

r.get('/:projectId', (c) => read(c, async (s, owner) => c.json({
  ...(await overview(c.env, s, today())), viewer: { owner, reason: owner ? null : OWNER_ONLY },
})));

r.get('/:projectId/revisions/:uid', (c) => read(c, async (s) => {
  const uid = c.req.param('uid')!;
  if (!UID.test(uid)) throw new RunwayRefusal(404, 'revision_not_found', 'That revision is not on this venture.');
  const out = await readRevision(c.env, s, uid, today());
  return c.json({ ...out, export: exportSummary(out) });
}));

r.post('/:projectId/revisions', (c) => write(c, (s, b) => saveRevision(c.env, s, b, today())));
r.post('/:projectId/restrictions', (c) => write(c, (s, b) => markRestricted(c.env, s, b, today())));
r.post('/:projectId/restrictions/:uid/release', (c) => write(c, (s, b) => releaseRestricted(c.env, s, String(c.req.param('uid')), b, today())));

const eventOf = (c: Ctx) => {
  const n = Number(c.req.param('eventId'));
  if (!Number.isSafeInteger(n) || n <= 0) throw new RunwayRefusal(404, 'meeting_not_found', 'That board meeting is not on this venture.');
  return n;
};
r.post('/:projectId/packs/:eventId', (c) => write(c, async (s, b) => choosePack(c.env, s, eventOf(c), b, today())));

async function pack(c: Ctx, s: Scope) {
  const on = c.req.param('meetingOn');
  if (!isDay(on)) throw new RunwayRefusal(404, 'pack_not_chosen', 'No revision is chosen for that board pack.');
  return packRevision(c.env, s, eventOf(c), on);
}
r.get('/:projectId/packs/:eventId/:meetingOn', (c) => read(c, async (s) => {
  const p = await pack(c, s);
  return c.json({ ...p, export: exportSummary(p) });
}));
r.get('/:projectId/packs/:eventId/:meetingOn/export.csv', (c) => read(c, async (s) => {
  const p = await pack(c, s);
  return new Response(packCsv(p), { headers: {
    'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="runway-r${p.revision}-${p.fingerprint.slice(0, 8)}.csv"`, 'Cache-Control': 'private, no-store',
  } });
}));

export default r;

export const mount: RouteMount = { path: '/api/runway-bridge', router: r };
