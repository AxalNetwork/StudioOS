/**
 * D5458 part 5 (#5458, ADP-04 of #5453, row 5) — the investor's retrieval of a released deal: what one signed-in
 * reader is served for a deal now, decided again on this read by `readReleaseForReader` (`dealReleaseStore.ts`).
 *
 *   GET /api/deal-releases/:dealId   the live release's projection for this reader: `investor` (the package, with
 *                                    only the evidence this reader may receive now), `marketplace_teaser`, or 404
 *
 * DECIDED ON EVERY READ. Sources and the reader's standing are read fresh: a revoked or expired grant, a trashed
 * file, a folder taken out of the grant's scope or unpinned evidence drops that item; a revoked NDA downgrades the
 * reader to the teaser; a deactivated reader reads nothing. A pinned release never preserves access.
 *
 * NOT ADMITTED IS NOT FOUND. A reader the release does not admit, a deal with no live release and a deal that does
 * not exist all answer the same 404 body, so the route never says which. A read that failed is 503 `unreadable`,
 * never an empty view. Read only: nothing is written, granted, noticed or recorded.
 */
import { Hono } from 'hono';
import type { Env } from '../types';
import type { RouteMount } from '../util/routeRegistry';
import { requireAuth } from '../auth';
import { refuse } from '../util/refusal';
import { readReleaseForReader } from '../services/dealReleaseStore';

const r = new Hono<{ Bindings: Env }>();

export const MESSAGES: Readonly<Record<string, string>> = Object.freeze({
  not_found: 'No deal you can read has that id.',
  unreadable: 'This deal could not be read just now. Nothing is shown in its place; try again.',
});

r.get('/:dealId', async (c) => {
  const user = await requireAuth(c);
  const raw = c.req.param('dealId');
  const dealId = /^[1-9]\d{0,15}$/.test(raw) ? Number(raw) : NaN;
  if (!Number.isSafeInteger(dealId)) return refuse(c, 404, { code: 'not_found', message: MESSAGES.not_found });
  let out: Awaited<ReturnType<typeof readReleaseForReader>>;
  try {
    out = await readReleaseForReader(c.env, user, dealId);
  } catch {
    console.warn('[deal-release] retrieval failed', { code: 'unreadable' });
    return refuse(c, 503, { code: 'unreadable', message: MESSAGES.unreadable });
  }
  if (out.ok) return c.json({ projection: out.projection, release_uid: out.release_uid, view: out.view });
  if (out.code === 'unreadable') {
    console.warn('[deal-release] retrieval unreadable', { code: 'unreadable' });
    return refuse(c, 503, { code: 'unreadable', message: MESSAGES.unreadable });
  }
  return refuse(c, 404, { code: 'not_found', message: MESSAGES.not_found });
});

export const mount: RouteMount = { path: '/api/deal-releases', router: r };
