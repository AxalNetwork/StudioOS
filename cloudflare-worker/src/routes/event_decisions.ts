/**
 * D10645 part 2 (#10645): a member's private event briefs, field notes and follow-ups, at /api/event-decisions.
 * Every route is for the signed-in member's own records; the rules are in services/eventDecisions.ts.
 *
 *   GET  /briefs                       their briefs
 *   POST /briefs                       a new one, for a StudioOS event or one elsewhere
 *   GET  /briefs/:uid                  one, with its notes, organisations and follow-ups
 *   PUT  /briefs/:uid                  its fields, on the revision that was read
 *   POST /briefs/:uid/decision         attend in person, attend remotely, host or decline
 *   GET  /briefs/:uid/review           the 30-day review
 *   PUT  /briefs/:uid/answers/:question  link one question to a version of the member's own decision packet (#10613)
 *   DELETE /briefs/:uid/answers/:question  take that link off
 *   GET  /packets                      the member's packets that can be linked
 *   POST /briefs/:uid/notes            a note or a badge scan
 *   POST /briefs/:uid/followups        a follow-up, one per organisation
 *   POST /briefs/:uid/merge            two names, one organisation
 *   POST /notes/:uid/share             with one venture's team
 *   POST /notes/:uid/revoke            take that back
 *   DELETE /notes/:uid
 *   GET  /shared?project_id=           what a venture's team shared
 *   GET  /followups                    follow-ups a teammate gave them
 *   POST /followups/:uid/close         how one ended
 */
import { Hono, type Context } from 'hono';
import type { Env, User } from '../types';
import { requireAuth } from '../auth';
import { refuse } from '../util/refusal';
import { readJsonObject } from '../util/jsonBody';
import type { RouteMount } from '../util/routeRegistry';
import { visibleEventIds } from './events';
import {
  EventDecisionRefusal, addFollowup, addNote, answerPackets, assignedFollowups, closeFollowup, createBrief, decide, deleteNote, linkAnswer, listBriefs, mergeOrganisations,
  readBrief, review, revokeNote, shareNote, sharedNotes, unlinkAnswer, updateBrief, type SeeEvents,
} from '../services/eventDecisions';

type Ctx = Context<{ Bindings: Env }>;
type Call = { env: Env; user: User; uid: string; see: SeeEvents; now: number };
const r = new Hono<{ Bindings: Env }>();

async function run(c: Ctx, work: (x: Call) => Promise<object>, status: 200 | 201 = 200) {
  const user = await requireAuth(c);
  c.header('Cache-Control', 'private, no-store');
  // An admin gets "not found" here, so one acting as the member must not read or change these either.
  if (user.support_session) return refuse(c, 403, { code: 'support_session_refused', message: 'A support session cannot open this member’s private event records.' });
  try {
    return c.json(await work({ env: c.env, user, uid: c.req.param('uid') ?? '', see: (events) => visibleEventIds(c.env, events, user), now: Date.now() }), status);
  } catch (e) {
    if (e instanceof EventDecisionRefusal) return refuse(c, e.status, { code: e.code, message: e.message });
    return refuse(c, 503, { code: 'event_decisions_unreadable', message: 'Your event records could not be reached. Nothing was saved. Try again in a moment.', raw: e });
  }
}
async function write(c: Ctx, work: (x: Call, body: Record<string, unknown>) => Promise<object>, status: 200 | 201 = 200) {
  await requireAuth(c);
  const body = await readJsonObject<Record<string, unknown>>(c);
  return body instanceof Response ? body : run(c, (x) => work(x, body), status);
}

r.get('/briefs', (c) => run(c, async (x) => ({ briefs: await listBriefs(x.env, x.user, x.see, x.now) })));
r.post('/briefs', (c) => write(c, async (x, b) => ({ brief: await createBrief(x.env, x.user, b, x.see, x.now) }), 201));
r.get('/briefs/:uid', (c) => run(c, async (x) => ({ brief: await readBrief(x.env, x.user, x.uid, x.see, x.now) })));
r.put('/briefs/:uid', (c) => write(c, async (x, b) => ({ brief: await updateBrief(x.env, x.user, x.uid, b, x.see, x.now) })));
r.post('/briefs/:uid/decision', (c) => write(c, async (x, b) => ({ brief: await decide(x.env, x.user, x.uid, b, x.see, x.now) })));
r.get('/briefs/:uid/review', (c) => run(c, async (x) => ({ review: await review(x.env, x.user, x.uid, x.see, x.now) })));
r.put('/briefs/:uid/answers/:question', (c) => write(c, (x, b) => linkAnswer(x.env, x.user, x.uid, c.req.param('question') ?? '', b)));
r.delete('/briefs/:uid/answers/:question', (c) => run(c, (x) => unlinkAnswer(x.env, x.user, x.uid, c.req.param('question') ?? '')));
r.get('/packets', (c) => run(c, (x) => answerPackets(x.env, x.user)));
r.post('/briefs/:uid/notes', (c) => write(c, async (x, b) => ({ note: await addNote(x.env, x.user, x.uid, b, x.now) }), 201));
r.post('/briefs/:uid/followups', (c) => write(c, async (x, b) => ({ followup: await addFollowup(x.env, x.user, x.uid, b) }), 201));
r.post('/briefs/:uid/merge', (c) => write(c, (x, b) => mergeOrganisations(x.env, x.user, x.uid, b)));
r.post('/notes/:uid/share', (c) => write(c, (x, b) => shareNote(x.env, x.user, x.uid, b)));
r.post('/notes/:uid/revoke', (c) => run(c, (x) => revokeNote(x.env, x.user, x.uid)));
r.delete('/notes/:uid', (c) => run(c, (x) => deleteNote(x.env, x.user, x.uid)));
r.get('/shared', (c) => run(c, async (x) => ({ notes: await sharedNotes(x.env, x.user, Number(c.req.query('project_id'))) })));
r.get('/followups', (c) => run(c, async (x) => ({ followups: await assignedFollowups(x.env, x.user) })));
r.post('/followups/:uid/close', (c) => write(c, (x, b) => closeFollowup(x.env, x.user, x.uid, b)));

export default r;
export const mount: RouteMount = { path: '/api/event-decisions', router: r };
