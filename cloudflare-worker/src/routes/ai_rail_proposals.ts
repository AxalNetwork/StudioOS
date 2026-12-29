/**
 * /api/ai/rail/proposals — the member's own drafts, proposals and notes from a
 * rail option's run, and their press on each (D780, #2105; D720 §9).
 *
 * Two routes, both the caller's own rows only (`services/railProposals.ts`
 * binds `user_id` on every read and write):
 *   GET  /?option=<key>&record=<type:id>&status=proposed   newest first
 *   GET  /?page=<rail page>&run=<usage_log_id>               D1442: the Ask panel's
 *        "N waiting" (a page instead of an option; at least one of the two) and
 *        one run's rows
 *   POST /:uid/decide  { decision: 'accept' | 'edit' | 'discard', payload? }
 *
 * Deciding keeps or throws away the proposal. It writes no record: the page's
 * own Save does, through the record's own route.
 *
 * ONE AT A TIME (D777 part 3). A placement is decided by its own uid; there is
 * no bulk decision. Keeping one for a field Eadwyn never fills is refused 422
 * `{ refusal: 'never_fill' }` with the registry's sentence, and nothing is kept.
 */
import { Hono } from 'hono';
import type { Context } from 'hono';
import type { Env } from '../types';
import { onSupportSession, requireAuth } from '../auth';
import { refuse } from '../util/refusal';
import { SUPPORT_REFUSAL, askedInRoom, roomDecisionRefusal } from '../services/teamRoomRequests';
import { neverFillMessage } from '../services/fills/neverFill';
import { NeverFillRefusal, decideRail, getRail, listRail, type RailDecision, type RailProposal, type RailProposalStatus } from '../services/railProposals';
import { mayReadDdDraft } from '../services/ddRail';
import { roomProject } from './data_room';

const r = new Hono<{ Bindings: Env }>();

const STATUSES: readonly RailProposalStatus[] = ['proposed', 'accepted', 'edited', 'discarded', 'withdrawn'];
const DECISIONS: readonly RailDecision[] = ['accept', 'edit', 'discard'];

/** A diligence draft is read and decided only while the caller can still open what it was made from. */
async function readable(c: Context<{ Bindings: Env }>, user: any, p: RailProposal): Promise<boolean> {
  if (!p.rail_option.startsWith('dd:')) return true;
  return mayReadDdDraft(c.env, user, p, async (uid) => (await roomProject(c as any, user, uid))?.role === 'owner');
}

r.get('/', async (c) => {
  const user = await requireAuth(c);
  const option = String(c.req.query('option') || '') || null;
  const page = String(c.req.query('page') || '') || null;
  // D1442: an option or a page picks the rows; neither would list every row the member has.
  if (!option && !page) return c.json({ error: 'option_or_page_required' }, 400);
  const status = c.req.query('status');
  if (status && !STATUSES.includes(status as RailProposalStatus)) return c.json({ error: 'invalid_status' }, 400);
  const runRaw = c.req.query('run');
  const run = runRaw != null && runRaw !== '' ? Number(runRaw) : null;
  if (run != null && !(Number.isSafeInteger(run) && run > 0)) return c.json({ error: 'invalid_run' }, 400);
  const rows = await listRail(c.env, user.id, {
    option, page, record: c.req.query('record') ?? null, status: (status as RailProposalStatus) || null, run,
  });
  const proposals: RailProposal[] = [];
  for (const p of rows) if (await readable(c, user, p)) proposals.push(p);
  return c.json({ proposals });
});

r.post('/:uid/decide', async (c) => {
  const user = await requireAuth(c);
  const body = await c.req.json().catch(() => ({} as any));
  const decision = String(body?.decision || '') as RailDecision;
  if (!DECISIONS.includes(decision)) return c.json({ error: 'invalid_decision' }, 400);
  const payload = body?.payload && typeof body.payload === 'object' && !Array.isArray(body.payload) ? body.payload : null;
  if (decision === 'edit' && !payload) return c.json({ error: 'payload_required' }, 400);
  const own = await getRail(c.env, user.id, c.req.param('uid'));
  if (own && !await readable(c, user, own)) return c.json({ error: 'not_open', message: 'That proposal is not yours, or it has already been decided.' }, 409);
  if (own && await askedInRoom(c.env, c.req.param('uid')) && await onSupportSession(c, user.id)) return refuse(c, 403, SUPPORT_REFUSAL);
  let decided;
  try {
    decided = await decideRail(c.env, user.id, c.req.param('uid'), decision, payload);
  } catch (e) {
    if (e instanceof NeverFillRefusal) {
      return c.json({ error: 'never_fill', refusal: 'never_fill', message: neverFillMessage(e.field), field: e.field, discarded: e.discarded }, 422);
    }
    throw e;
  }
  // #9283 part 2: the sponsor's own proposal can still belong to the approver named in a team room.
  const named = decided ? null : await roomDecisionRefusal(c.env, c.req.param('uid'), user.id, decision);
  if (named && await getRail(c.env, user.id, c.req.param('uid'))) return refuse(c, 403, { code: named.code, message: named.message });
  if (!decided) return c.json({ error: 'not_open', message: 'That proposal is not yours, or it has already been decided.' }, 409);
  return c.json({ proposal: decided });
});

export default r;
