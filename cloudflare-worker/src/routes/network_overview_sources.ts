/**
 * D11056 (#11056): the founder Network overview's nine reads in one request, mounted at /api/network-overview.
 *
 *   GET /sources?keys=book,pending   signed in; one JSON line per source asked for, as it settles: { source, status, body }
 *
 * Each source is answered by the route that already serves it (util/sourceStream.ts), so its own access rule decides:
 * the relationships reads refuse a support session, contacts are for a founder or an admin and hide investor rows, and
 * the summary is a 503 when any part of it was not recorded. Nothing here decides access.
 *
 * `propositions` WRITES when it is read: it expires old matches and may add new ones. It is asked once, and only when
 * it is in `keys`; `keys` left out means all nine. The three introduction reads stay three: each one's totals are for
 * its own status, and one page of 200 across every status could lose a pending request.
 */
import { Hono } from 'hono';
import type { Env } from '../types';
import type { RouteMount } from '../util/routeRegistry';
import { requireAuth } from '../auth';
import { authRefusal, edgeFallback } from '../util/authErrors';
import { refuse } from '../util/refusal';
import { sourceReader, streamSources } from '../util/sourceStream';
import contactImports from './contact_imports';
import contacts from './contacts';
import introductions from './introductions';
import relationships from './relationships';

type App = { Bindings: Env };

// The same routers at the same paths, in index.ts's order. None of the four has a plan or cool-off gate there.
const inner = new Hono<App>();
inner.route('/api/contacts', contactImports);
inner.route('/api/contacts', contacts);
inner.route('/api/relationships', relationships);
inner.route('/api/introductions', introductions);
inner.onError((err, c) => { try { return authRefusal(c, err); } catch { return edgeFallback(c, err); } });

/** Each source and the read that already serves it. The page's own list is `NETWORK_SOURCES` (lib/api/networkOverview.js). */
export const SOURCES: Readonly<Record<string, string>> = {
  book: '/api/contacts/book',
  followUps: '/api/contacts/book/follow-ups-due?limit=3',
  summary: '/api/relationships/summary',
  pending: '/api/relationships/intro-requests?status=pending',
  accepted: '/api/relationships/intro-requests?status=accepted',
  made: '/api/relationships/intro-requests?status=made',
  propositions: '/api/introductions/propositions?status=pending',
  contacts: '/api/contacts',
  activity: '/api/relationships/activity?limit=5',
};

const r = new Hono<App>();

r.get('/sources', async (c) => {
  try { await requireAuth(c); } catch (e) { return authRefusal(c, e); }
  const raw = c.req.query('keys');
  const keys = raw === undefined ? Object.keys(SOURCES) : [...new Set(raw.split(','))];
  if (!keys.every((k) => Object.hasOwn(SOURCES, k))) return refuse(c, 400, { code: 'source_unknown', message: 'That part of the Network overview is not one this page reads.' });
  const read = sourceReader(c, inner);
  return streamSources('network-overview', keys, (source) => read(SOURCES[source]));
});

export const mount: RouteMount = { path: '/api/network-overview', router: r };
export default r;
