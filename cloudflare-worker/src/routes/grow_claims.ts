/**
 * D10642 part 2 (#10642): the claims of a Grow campaign, their evidence, placements, withdrawal and external corrections.
 *
 *   GET  /api/grow/claims?project=&campaign=                 every claim of one campaign, with evidence asked now
 *   POST /api/grow/claims { project, campaign, label, wording, channels?, audience?, caveat?, call_to_action?, next_action? }
 *   POST /api/grow/claims/:uid/revisions { project, base_revision, wording, ... }        a new exact wording
 *   POST /api/grow/claims/:uid/evidence { project, class, document_uid?, valid_until? }  the caller's own Library document
 *   POST /api/grow/claims/:uid/placements { project, base_revision, channel, label, wording, subject? }
 *   POST /api/grow/claims/placements/:uid/revisions { project, base_revision, wording, subject? }
 *   POST /api/grow/claims/:uid/withdraw { project, reason }  this claim only; asking twice changes nothing
 *   POST /api/grow/claims/:uid/corrections { project, place, correction }
 *   POST /api/grow/claims/corrections/:uid/done { project }
 *
 * Reads follow Grow's `canAccessProject` read gate, writes its write gate. Another venture's row is 404. Every write
 * answers with the campaign's claims as they now read. Nothing publishes, sends or approves.
 */
import { Hono, type Context } from 'hono';
import type { Env, User } from '../types';
import { requireAuth } from '../auth';
import { canAccessProject } from '../services/projectAccess';
import {
  attachEvidence, campaignClaims, createClaim, createPlacement, finishCorrection, recordCorrection, reviseClaim, revisePlacement, withdrawClaim, type Venture,
} from '../services/growClaims';
import { Refused } from '../services/growWriters';

const router = new Hono<{ Bindings: Env }>();
type C = Context<{ Bindings: Env }>;
type Body = Record<string, unknown>;

async function access(c: C, user: User, raw: unknown, write: boolean): Promise<Venture> {
  if (!/^[1-9]\d{0,9}$/.test(String(raw ?? ''))) throw new Refused(400, 'Choose a venture.', 'project');
  const venture = await c.env.DB.prepare('SELECT id, founder_id FROM projects WHERE id = ? AND deleted_at IS NULL').bind(Number(raw)).first<Venture>();
  if (!venture) throw new Refused(404, 'No such venture.');
  if (!(await canAccessProject(c.env, user, venture, { write }))) throw new Refused(403, write ? 'You can read this venture but not change it.' : 'You cannot read this venture.');
  return venture;
}
const refuse = (c: C, e: unknown) => {
  if (e instanceof Refused) return c.json({ detail: e.sentence, field: e.field, ...e.extra }, e.status as 400);
  throw e;
};
type Written = { campaign: string } & Record<string, unknown>;
const write = (fn: (env: Env, venture: Venture, user: User, b: Body, uid: string) => Promise<Written>, status: 200 | 201 = 201) => async (c: C) => {
  try {
    const user = await requireAuth(c);
    const b = await c.req.json<Body>().catch(() => null);
    if (!b || typeof b !== 'object' || Array.isArray(b)) throw new Refused(400, 'Send the form fields.');
    const venture = await access(c, user, b.project, true);
    const { campaign, ...done } = await fn(c.env, venture, user, b, c.req.param('uid') ?? '');
    return c.json({ ...done, ...await campaignClaims(c.env, venture, user, campaign, true) }, status);
  } catch (e) { return refuse(c, e); }
};

router.get('/', async (c) => {
  try {
    const user = await requireAuth(c);
    const venture = await access(c, user, c.req.query('project'), false);
    return c.json(await campaignClaims(c.env, venture, user, c.req.query('campaign') ?? '', await canAccessProject(c.env, user, venture, { write: true })));
  } catch (e) { return refuse(c, e); }
});
router.post('/', write((env, v, user, b) => createClaim(env, v.id, user, String(b.campaign ?? ''), b)));
router.post('/placements/:uid/revisions', write((env, v, user, b, uid) => revisePlacement(env, v.id, user, uid, b)));
router.post('/corrections/:uid/done', write((env, v, user, _b, uid) => finishCorrection(env, v.id, user, uid), 200));
router.post('/:uid/revisions', write((env, v, user, b, uid) => reviseClaim(env, v.id, user, uid, b)));
router.post('/:uid/evidence', write((env, v, user, b, uid) => attachEvidence(env, v.id, user, uid, b)));
router.post('/:uid/placements', write((env, v, user, b, uid) => createPlacement(env, v.id, user, uid, b)));
router.post('/:uid/withdraw', write((env, v, user, b, uid) => withdrawClaim(env, v, user, uid, b), 200));
router.post('/:uid/corrections', write((env, v, user, b, uid) => recordCorrection(env, v.id, user, uid, b)));

export const mount = { path: '/api/grow/claims', router: router };
export default router;
