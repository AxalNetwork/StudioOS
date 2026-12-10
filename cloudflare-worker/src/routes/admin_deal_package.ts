/**
 * D5457 part 2 (#5457, ADP-03 of #5453) — the package preflight and source picker for one private deal preparation,
 * mounted beside D5456's `admin_deal_preparations.ts` at `/api/admin/deals`. Admin only, read only.
 *
 *   GET /:uid/readiness        D5457's four-dimension preflight (`readPackageReadiness`) for the working revision, or
 *                              the submitted one with `?pointer=submitted`; with the manifest's resolved sources
 *   GET /:uid/sources/:kind    one page of the issuer project's selectable sources of one kind (`pickSources`):
 *                              `q`, `cursor`, `limit` ≤ 50. A kind not integrated yet answers 200 `unavailable`.
 *   GET /queue/readiness       D5457 part 3: the queue's release checks for up to 25 listed preparations
 *                              (`?uids=a,b,…`), each the SAME evaluator's answer as `/:uid/readiness` for its working
 *                              revision, so the queue, the editor and review never disagree about one revision. One
 *                              row's failed read is that row's `unreadable`, never a pass and never the whole answer.
 *
 * ADVISORY, NOT AUTHORITY. A readiness answer is never a permission: ADP-04's release (#5458) re-runs it inside its
 * own transaction. Nothing here writes, calls an AI or provider, or changes a preparation.
 *
 * FAILED READS ARE NOT ANSWERS. A preparation the caller cannot read, or that does not exist, is 404; a read that
 * failed is 503 `readiness_unavailable` or `sources_unavailable`, never a passed check or an empty page.
 */
import { Hono, type Context } from 'hono';
import type { Env } from '../types';
import type { RouteMount } from '../util/routeRegistry';
import { adminWritesFrozen, requireAdmin } from '../auth';
import { refuse } from '../util/refusal';
import { isSourceKind } from '../services/dealPackageManifest';
import { readPackageReadiness } from '../services/dealPackageReadiness';
import { pickPreparationSources } from '../services/dealPackageReads';

const r = new Hono<{ Bindings: Env }>();

const UID = /^[A-Za-z0-9-]{8,64}$/;

export const MESSAGES: Readonly<Record<string, string>> = Object.freeze({
  invalid_id: 'That is not a deal preparation id.',
  invalid_ids: 'uids is a comma-separated list of 1 to 25 different deal preparation ids.',
  invalid_pointer: 'pointer is working or submitted.',
  invalid_source_kind: 'That is not a package source kind.',
  preparation_not_found: 'No deal preparation you can read has that id on this deployment.',
  no_revision: 'This preparation has no revision of that kind to check.',
  readiness_unavailable: 'The readiness checks could not be read just now. Nothing is shown in their place; try again.',
  sources_unavailable: 'That list of sources could not be read just now. Nothing is shown in its place; try again.',
});

const send = (c: Context<{ Bindings: Env }>, status: number, code: string) =>
  refuse(c, status, { code, message: MESSAGES[code] });

/** D5457 part 3: how many preparations one queue read checks, the queue's own page size. */
export const QUEUE_READINESS_MAX = 25;
const DIMENSION_KEYS = ['content_completeness', 'release_eligibility', 'investor_access', 'closing_readiness'] as const;

/**
 * One queue row's release checks: the evaluator's four dimension states and blocking counts for the working revision,
 * or why there are none. Bounded: at most QUEUE_READINESS_MAX evaluations, each at most READINESS_QUERY_MAX statements.
 */
r.get('/queue/readiness', async (c) => {
  const user = await requireAdmin(c);
  const uids = (c.req.query('uids') ?? '').split(',');
  if (uids.length > QUEUE_READINESS_MAX || new Set(uids).size !== uids.length || !uids.every((u) => UID.test(u))) return send(c, 400, 'invalid_ids');
  const writesFrozen = await adminWritesFrozen(c.env, user);
  const items = [];
  for (const uid of uids) {
    let out: Awaited<ReturnType<typeof readPackageReadiness>>;
    try { out = await readPackageReadiness(c.env, user, uid, { writesFrozen, pointer: 'working' }); } catch { out = { ok: false, code: 'unreadable' }; }
    if (!out.ok) { items.push({ uid, state: out.code }); continue; }
    const d = out.result.dimensions;
    items.push({
      uid, state: 'checked', revision_id: out.result.revision_id, evaluated_at: out.result.evaluated_at,
      release_ready: out.result.release_ready, closing_ready: out.result.closing_ready,
      dimensions: Object.fromEntries(DIMENSION_KEYS.map((k) => [k, { state: d[k]?.state ?? 'unreadable', blocking: d[k]?.blocking ?? 0 }])),
    });
  }
  if (items.length && items.every((i) => i.state === 'unreadable')) {
    console.warn('[deal-package] queue readiness unreadable', { rows: items.length });
    return send(c, 503, 'readiness_unavailable');
  }
  return c.json({ items });
});

r.get('/:uid/readiness', async (c) => {
  const user = await requireAdmin(c);
  const uid = c.req.param('uid');
  if (!UID.test(uid)) return send(c, 400, 'invalid_id');
  const pointer = c.req.query('pointer') ?? 'working';
  if (pointer !== 'working' && pointer !== 'submitted') return send(c, 400, 'invalid_pointer');
  const out = await readPackageReadiness(c.env, user, uid, { writesFrozen: await adminWritesFrozen(c.env, user), pointer });
  if (out.ok) return c.json({ pointer, result: out.result, sources: out.sources });
  if (out.code === 'not_found') return send(c, 404, 'preparation_not_found');
  if (out.code === 'no_revision') return send(c, 404, 'no_revision');
  console.warn('[deal-package] readiness read failed', { code: 'readiness_unavailable' });
  return send(c, 503, 'readiness_unavailable');
});

r.get('/:uid/sources/:kind', async (c) => {
  const user = await requireAdmin(c);
  const uid = c.req.param('uid');
  if (!UID.test(uid)) return send(c, 400, 'invalid_id');
  const kind = c.req.param('kind');
  if (!isSourceKind(kind)) return send(c, 400, 'invalid_source_kind');
  const q = c.req.query();
  const out = await pickPreparationSources(c.env, user, uid, kind, { writesFrozen: await adminWritesFrozen(c.env, user) }, {
    q: q.q, cursor: q.cursor, limit: q.limit,
  });
  if (out.ok) return c.json(out.page);
  if (out.code === 'not_found') return send(c, 404, 'preparation_not_found');
  return send(c, 503, 'sources_unavailable');
});

export const mount: RouteMount = { path: '/api/admin/deals', router: r };
