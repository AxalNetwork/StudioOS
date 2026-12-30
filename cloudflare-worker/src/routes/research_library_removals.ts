/**
 * D10614 part 5 (#10614): the reviewer's list of withdrawn Library sources and what is still to be removed, at
 * /api/research-library-removals. Every route is `requireSuperAdmin`, on HQ (owner answer 1A). It shows a source
 * reference, never a title, a passage or whose Library it was. The store is `services/libraryRemovals.ts`.
 */
import { Hono, type Context } from 'hono';
import type { Env } from '../types';
import { requireSuperAdmin } from '../auth';
import { logAdminAction } from '../services/adminAudit';
import { EVIDENCE_LIMIT, EVIDENCE_MIN, countIncomplete, listRemovals, oneRemoval, recordEvidence, removalDto, removeFromIndex } from '../services/libraryRemovals';
import { readJsonObject } from '../util/jsonBody';
import { decodeCursor, encodeCursor, trimPage } from '../util/keyset';
import { refuse } from '../util/refusal';
import type { RouteMount } from '../util/routeRegistry';

const r = new Hono<{ Bindings: Env }>();
const PAGE = 50;

/** Our sentence for each code this router sends. */
export const REMOVAL_REFUSALS = Object.freeze({
  list_invalid: 'That list address is not valid. Reload the page.',
  removal_not_found: 'There is no such withdrawal.',
  evidence_invalid: `Say what shows the outside copies were removed, in ${EVIDENCE_MIN} to ${EVIDENCE_LIMIT} characters.`,
  evidence_recorded: 'Evidence was already recorded for this withdrawal. It was not changed.',
  storage_unavailable: 'The withdrawals could not be reached. Try again.',
});
const no = (c: Context<{ Bindings: Env }>, status: 400 | 404 | 409 | 503, code: keyof typeof REMOVAL_REFUSALS) => refuse(c, status, { code, message: REMOVAL_REFUSALS[code] });
const failed = (c: Context<{ Bindings: Env }>, e: unknown) => {
  console.error('[research_library_removals] failed', (e as Error)?.name ?? 'unknown');
  return no(c, 503, 'storage_unavailable');
};

/** `?state=incomplete` (the default) or `complete`, newest first, a page at a time. */
r.get('/', async (c) => {
  await requireSuperAdmin(c);
  const state = c.req.query('state') ?? 'incomplete';
  let after: ReturnType<typeof decodeCursor>;
  try { after = decodeCursor(c.req.query('cursor'), 1); } catch { return no(c, 400, 'list_invalid'); }
  const before = after ? Number(after[0]) : null;
  if (!['incomplete', 'complete'].includes(state) || (before !== null && !Number.isSafeInteger(before))) return no(c, 400, 'list_invalid');
  try {
    const [rows, counts] = await Promise.all([listRemovals(c.env, { complete: state === 'complete', before, limit: PAGE }), countIncomplete(c.env)]);
    const page = trimPage(rows, PAGE);
    return c.json({
      state, ...counts, items: page.rows.map(removalDto),
      next_cursor: page.hasMore ? encodeCursor([page.rows[page.rows.length - 1].id]) : null,
    });
  } catch (e) { return failed(c, e); }
});

/** Try the index removal again. Repeating it is safe: a confirmed one is not touched. */
r.post('/:uid/retry', async (c) => {
  const user = await requireSuperAdmin(c);
  const uid = c.req.param('uid');
  try {
    const row = await oneRemoval(c.env, uid);
    if (!row) return no(c, 404, 'removal_not_found');
    if (!row.index_confirmed_at) {
      const confirmed = await removeFromIndex(c.env, row.document_id);
      await logAdminAction(c.env, user.id, user.email, 'research_removal_retried', { removal_uid: uid, confirmed });
    }
    return c.json({ item: removalDto((await oneRemoval(c.env, uid))!) });
  } catch (e) { return failed(c, e); }
});

/** `{ evidence }`: what shows that copies outside StudioOS were removed. Recorded once, with who and when. */
r.post('/:uid/evidence', async (c) => {
  const user = await requireSuperAdmin(c);
  const uid = c.req.param('uid');
  const body = await readJsonObject(c);
  if (body instanceof Response) return body;
  const evidence = typeof body.evidence === 'string' ? body.evidence.trim() : '';
  if (evidence.length < EVIDENCE_MIN || evidence.length > EVIDENCE_LIMIT) return no(c, 400, 'evidence_invalid');
  try {
    if (!(await oneRemoval(c.env, uid))) return no(c, 404, 'removal_not_found');
    if (!(await recordEvidence(c.env, uid, user.id, evidence))) return no(c, 409, 'evidence_recorded');
    await logAdminAction(c.env, user.id, user.email, 'research_removal_evidence_recorded', { removal_uid: uid });
    return c.json({ item: removalDto((await oneRemoval(c.env, uid))!) });
  } catch (e) { return failed(c, e); }
});

export const mount: RouteMount = { path: '/api/research-library-removals', router: r };
export default r;
