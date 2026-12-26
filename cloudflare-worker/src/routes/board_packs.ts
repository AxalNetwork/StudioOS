/**
 * D10652 part 2 (#10652): the founders' board packs, mounted at /api/board-packs.
 *
 *   GET /:projectId                       the venture's packs, its next board meeting and who may own a section
 *   GET /:projectId/:eventId/:meetingOn   one pack: period, currency, agenda, questions and what its sections read
 *   PUT /:projectId/:eventId              save the pack for that meeting, whole {expected_revision, period_start,
 *                                         as_of, currency, sections, questions}
 *
 * WHO. Reads: `canAccessProject` with `write: true`, the gate of /api/runway-bridge whose revision a pack reads: the
 * founder, a co-founder or an admin. An advisor, an investor and a stranger get the same 404. Writes: the founder or a
 * co-founder, never an admin and never a support session. The restricted reviewer's view is a later part (Q1).
 */
import { Hono, type Context } from 'hono';
import type { Env } from '../types';
import { requireAuth } from '../auth';
import { readJsonObject } from '../util/jsonBody';
import { refuse } from '../util/refusal';
import type { RouteMount } from '../util/routeRegistry';
import { BoardPackRefusal, listOwners, listPacks, readPack, savePack, type Project, type Scope } from '../services/boardPacks';
import { isSupportSession } from '../services/companyAccess';
import { canAccessProject } from '../services/projectAccess';
import { isDay } from '../services/runwayBridge/dates';

type Ctx = Context<{ Bindings: Env }>;
const r = new Hono<{ Bindings: Env }>();
const today = () => new Date().toISOString().slice(0, 10);
const TEAM_ONLY = 'Only the founders edit a board pack. You can read it.';

/** The venture, when the caller may read its packs, and whether they may edit them. */
async function venture(c: Ctx): Promise<{ scope: Scope; editor: boolean } | null> {
  const user = await requireAuth(c);
  const id = Number(c.req.param('projectId'));
  if (!Number.isSafeInteger(id) || id <= 0) return null;
  const project = await c.env.DB.prepare('SELECT id, founder_id FROM projects WHERE id = ? AND deleted_at IS NULL').bind(id).first<Project>();
  if (!project || !(await canAccessProject(c.env, user, project, { write: true }))) return null;
  c.header('Cache-Control', 'private, no-store');
  return { scope: { user, project }, editor: user.role !== 'admin' && !(await isSupportSession(c)) };
}

async function answer(c: Ctx, run: (v: { scope: Scope; editor: boolean }) => Promise<Response>): Promise<Response> {
  const v = await venture(c);
  if (!v) return refuse(c, 404, { code: 'project_not_found', message: 'Not found.' });
  try { return await run(v); } catch (e) {
    if (e instanceof BoardPackRefusal) return refuse(c, e.status, { code: e.code, message: e.sentence });
    return refuse(c, 503, { code: 'board_pack_unreadable', message: 'The board pack could not be reached. Try again in a moment.', raw: e });
  }
}
const viewer = (editor: boolean) => ({ can_edit: editor, reason: editor ? null : TEAM_ONLY });
const eventOf = (c: Ctx) => {
  const n = Number(c.req.param('eventId'));
  if (!Number.isSafeInteger(n) || n <= 0) throw new BoardPackRefusal(404, 'meeting_not_found', 'That board meeting is not on this venture.');
  return n;
};

r.get('/:projectId', (c) => answer(c, async ({ scope, editor }) => c.json({
  ...(await listPacks(c.env, scope.project, today())), owners: await listOwners(c.env, scope.project), viewer: viewer(editor),
})));

r.get('/:projectId/:eventId/:meetingOn', (c) => answer(c, async ({ scope, editor }) => {
  const on = c.req.param('meetingOn');
  if (!isDay(on)) throw new BoardPackRefusal(404, 'pack_not_found', 'No board pack is saved for that meeting.');
  return c.json({ pack: await readPack(c.env, scope, eventOf(c), on), viewer: viewer(editor) });
}));

r.put('/:projectId/:eventId', (c) => answer(c, async ({ scope, editor }) => {
  if (!editor) return refuse(c, 403, { code: 'team_only', message: TEAM_ONLY });
  const body = await readJsonObject(c);
  if (body instanceof Response) return body;
  return c.json({ pack: await savePack(c.env, scope, eventOf(c), body, today()), viewer: viewer(editor) });
}));

export const mount: RouteMount = { path: '/api/board-packs', router: r };
