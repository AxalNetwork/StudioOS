/**
 * D10647 part 2 (#10647): the numbered revisions of a raise round, its readiness gaps, and two scenarios side by side,
 * mounted at /api/round-revisions.
 *
 *   GET   /:projectId                           the active round, its revisions, and the latest with its figures
 *   GET   /:projectId/compare?a=&b=             today, A, B and the difference; each `revision:<uid>`, `scenario:<uid>` or `return:<uid>`
 *   GET   /:projectId/revisions/:uid            one revision with its figures
 *   POST  /:projectId/revisions                 the next revision {…terms, instruments?, expected_revision, request_key}
 *   POST  /:projectId/revisions/:uid/return     the next revision, with this one's terms {expected_revision, request_key}
 *   POST  /:projectId/revisions/:uid/review     send it to a reviewer, or withdraw that {state, reviewer_user_id, expected_seq}
 *   POST  /:projectId/reviews/:uid/verdict      the reviewer accepts, returns or declines {verdict, reason, request_key}
 *   POST  /:projectId/revisions/:uid/issue      make the accepted revision the investor view {review_uid}
 *   POST  /:projectId/revisions/:uid/gaps       add a readiness gap {label, holds_up, about, …, request_key}
 *   PATCH /:projectId/gaps/:uid                 assign it, date it, attach evidence, mark it {expected_version, …}
 *
 * WHO. A revision holds the cap table and every investor's amount, so this is the strictest gate those have, the raise
 * pipeline's (D1191): reads are the venture's owner, in the company they are working in, and its accepted co-founders;
 * writes are the owner's, except a verdict, which is only the named reviewer's. A support session and staff are refused before any venture is looked up. An advisor, anyone
 * with an investor licence and a stranger get the 404 a missing venture gets. A draft is never shown to an investor.
 */
import { Hono, type Context } from 'hono';
import type { Env } from '../types';
import { requireAuth } from '../auth';
import { activeCompanyFor } from '../middleware/activeCompany';
import { readJsonObject } from '../util/jsonBody';
import { refuse } from '../util/refusal';
import type { RouteMount } from '../util/routeRegistry';
import { capitalStaff } from '../services/capRelAccess';
import { isSupportSession } from '../services/companyAccess';
import { roundReach } from '../services/roundRevisions/access';
import type { Scope } from '../services/roundRevisions/position';
import { compareRead, overview, revisionRead } from '../services/roundRevisions/read';
import { RoundRefusal } from '../services/roundRevisions/refusal';
import { decide, issue, setReview } from '../services/roundRevisions/review';
import { addGap, returnTo, saveRevision, updateGap } from '../services/roundRevisions/store';
import { projectInActiveCompany } from '../services/tenancyScope';

type Ctx = Context<{ Bindings: Env }>;
const r = new Hono<{ Bindings: Env }>();
const today = () => new Date().toISOString().slice(0, 10);
const OWNER_ONLY = 'Only the venture’s owner changes the round. You can read every revision and its figures.';

/** The caller's scope on this venture, or the refusal. */
async function venture(c: Ctx): Promise<Scope | Response> {
  const user = await requireAuth(c);
  c.header('Cache-Control', 'private, no-store');
  if (await isSupportSession(c)) return refuse(c, 403, { code: 'support_session_refused', message: 'A support session cannot open a venture’s round.' });
  if (capitalStaff(user)) return refuse(c, 403, { code: 'founders_only', message: 'A venture’s round is read by its founders.' });
  const none = () => refuse(c, 404, { code: 'project_not_found', message: 'Not found.' });
  const id = Number(c.req.param('projectId'));
  if (!Number.isSafeInteger(id) || id <= 0) return none();
  try {
    const p = await c.env.DB.prepare('SELECT id, founder_id, company_id FROM projects WHERE id = ? AND deleted_at IS NULL').bind(id).first<{ id: number; founder_id: number | null; company_id: number | null }>();
    const reach = p ? await roundReach(c.env, p, user) : null;
    // The owner's company selection narrows their own ventures; a co-founder's own company says nothing about this one.
    if (!p || !reach || (reach === 'owner' && !projectInActiveCompany(await activeCompanyFor(c, user), p))) return none();
    return { user, projectId: id, founderId: p.founder_id, owner: reach === 'owner' };
  } catch (e) {
    return refuse(c, 503, { code: 'round_access_unreadable', message: 'Access to this venture could not be checked. Try again.', raw: e });
  }
}
function fail(c: Ctx, e: unknown) {
  if (e instanceof RoundRefusal) return refuse(c, e.status, { code: e.code, message: e.sentence, extra: e.extra });
  return refuse(c, 503, { code: 'round_unreadable', message: 'The round’s revisions could not be reached. This is not a claim that there are none. Try again in a moment.', raw: e });
}
async function read(c: Ctx, run: (s: Scope) => Promise<object>) {
  const s = await venture(c);
  if (s instanceof Response) return s;
  try { return c.json({ ...(await run(s)), viewer: { owner: s.owner, reason: s.owner ? null : OWNER_ONLY } }); } catch (e) { return fail(c, e); }
}
async function write(c: Ctx, run: (s: Scope, body: Record<string, unknown>) => Promise<object>, ownerOnly = true) {
  const s = await venture(c);
  if (s instanceof Response) return s;
  if (ownerOnly && !s.owner) return refuse(c, 403, { code: 'owner_only', message: OWNER_ONLY });
  const body = await readJsonObject(c);
  if (body instanceof Response) return body;
  try { return c.json(await run(s, body)); } catch (e) { return fail(c, e); }
}
const uid = (c: Ctx) => String(c.req.param('uid'));

r.get('/:projectId', (c) => read(c, (s) => overview(c.env, s, today())));
r.get('/:projectId/compare', (c) => read(c, (s) => compareRead(c.env, s, c.req.query('a'), c.req.query('b'))));
r.get('/:projectId/revisions/:uid', (c) => read(c, (s) => revisionRead(c.env, s, uid(c), today())));
r.post('/:projectId/revisions', (c) => write(c, (s, b) => saveRevision(c.env, s, b)));
r.post('/:projectId/revisions/:uid/return', (c) => write(c, (s, b) => returnTo(c.env, s, uid(c), b)));
r.post('/:projectId/revisions/:uid/review', (c) => write(c, (s, b) => setReview(c.env, s, uid(c), b, today())));
r.post('/:projectId/reviews/:uid/verdict', (c) => write(c, (s, b) => decide(c.env, s, uid(c), b, today()), false));
r.post('/:projectId/revisions/:uid/issue', (c) => write(c, (s, b) => issue(c.env, s, uid(c), b, today())));
r.post('/:projectId/revisions/:uid/gaps', (c) => write(c, (s, b) => addGap(c.env, s, uid(c), b)));
r.patch('/:projectId/gaps/:uid', (c) => write(c, (s, b) => updateGap(c.env, s, uid(c), b)));

export default r;

export const mount: RouteMount = { path: '/api/round-revisions', router: r };
