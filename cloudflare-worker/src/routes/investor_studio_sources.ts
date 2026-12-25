/**
 * D11055 (#11055): the Investor Studio's own reads in one request, mounted at /api/investor-studio.
 *
 *   GET /sources   signed in; one JSON line per source as it settles: { source, status, body }
 *
 * The page read nine sources in ten requests. This answers them in one, and never waits for all of them (#4622): each
 * line is written when its own source settles, so a slow calendar holds nobody else's section, and a source that fails
 * is a line with its own status.
 *
 * Every source is answered by the route that already serves it, with the caller's own headers: `inner` mounts the same
 * routers behind the same path gates as index.ts (the plan paywalls, the recovery cool-off), and each route checks the
 * session and the record itself. Nothing here decides access, and a refusal is passed on as it was given.
 * `investor_studio_sources_11055.test.ts` holds each line equal to the single route, asked through the whole Worker.
 */
import { Hono } from 'hono';
import type { Context } from 'hono';
import type { Env } from '../types';
import type { RouteMount } from '../util/routeRegistry';
import { requireAuth } from '../auth';
import { requireTier } from '../middleware/requireTier';
import { requireInvestorTierExcept } from '../middleware/requireInvestorTier';
import { recoveryCoolOff } from '../middleware/recoveryCoolOff';
import { INVESTOR_PRO_PREFIXES, STUDIO_PREFIXES } from '../middleware/paywallPrefixes';
import { authRefusal, edgeFallback } from '../util/authErrors';
import { withThrownResponses } from '../util/thrownResponse';
import positions from './positions';
import calendar from './calendar';
import funds from './funds';
import fundNotices from './fund_notices';
import fundBooklets from './fund_booklets';
import trust from './trust';
import notifications from './notifications';
import portfolioUpdates from './portfolio_updates';
import dealFlow from './deal_flow';
import dealViews from './deal_views';

type App = { Bindings: Env };

const inner = new Hono<App>();
for (const p of STUDIO_PREFIXES) { inner.use(p, requireTier('studio')); inner.use(`${p}/*`, requireTier('studio')); }
const investorPro = requireInvestorTierExcept('professional');
for (const p of INVESTOR_PRO_PREFIXES) { inner.use(p, investorPro); inner.use(`${p}/*`, investorPro); }
for (const p of ['/api/fund-booklets', '/api/fund-notices']) { inner.use(p, recoveryCoolOff); inner.use(`${p}/*`, recoveryCoolOff); }
inner.route('/api/deals/flow', dealFlow);
inner.route('/api/deals', dealViews);
inner.route('/api/positions', positions);
inner.route('/api/calendar', calendar);
inner.route('/api/funds', funds);
inner.route('/api/fund-notices', fundNotices);
inner.route('/api/fund-booklets', fundBooklets);
inner.route('/api/trust', trust);
inner.route('/api/notifications', notifications);
inner.route('/api/portfolio-updates', portfolioUpdates);
inner.onError((err, c) => { try { return authRefusal(c, err); } catch { return edgeFallback(c, err); } });

/** The calendar kinds the Studio's tile reads (`INVESTOR_AGENDA_KINDS`, frontend/src/pages/studio/studioAgenda.js). */
const AGENDA_KINDS = 'investor_meeting,ic_meeting,event_ticket,event_hosted,deal_closing,round_close,nda_expiry,manual,calendly_event,external_google,external_microsoft';
/** How many live deals the fit is read for (`FIT_SHOWN`, frontend/src/pages/investor/investorHomeModel.js). */
const FIT_SHOWN = 6;

/** Each source and the read that already serves it. `deals` is two reads: the flow, then the fit of its first live deals. */
export const SOURCES: Readonly<Record<string, string>> = {
  portfolio: '/api/positions/analytics',
  events: `/api/calendar/events?kinds=${encodeURIComponent(AGENDA_KINDS)}`,
  fund: '/api/funds/lp-portal?view=studio',
  notices: '/api/fund-notices/mine',
  trust: '/api/trust/me',
  booklet: '/api/fund-booklets/mine',
  inbox: '/api/notifications/unread-count',
  updates: '/api/portfolio-updates/latest',
  deals: '/api/deals/flow',
};

type Answer = { status: number; body: unknown };

function reader(c: Context<App>) {
  let ctx: ExecutionContext | undefined;
  try { ctx = c.executionCtx as ExecutionContext; } catch { ctx = undefined; }
  return async (path: string): Promise<Answer> => {
    const request = new Request(new URL(path, c.req.url), { headers: c.req.raw.headers });
    const res = await withThrownResponses(() => inner.fetch(request, c.env, ctx));
    return { status: res.status, body: await res.json() };
  };
}

async function readSource(read: (path: string) => Promise<Answer>, source: string): Promise<Answer> {
  const first = await read(SOURCES[source]);
  if (source !== 'deals' || first.status !== 200) return first;
  const items = (first.body as { items?: Array<{ deal_id?: unknown; stage?: string }> } | null)?.items;
  const ids = (Array.isArray(items) ? items : [])
    .filter((i) => i && i.stage !== 'passed' && Number.isSafeInteger(Number(i.deal_id)))
    .slice(0, FIT_SHOWN).map((i) => Number(i.deal_id));
  if (!ids.length) return { status: 200, body: { flow: first.body, fit: { items: [] } } };
  const fit = await read(`/api/deals/fit?ids=${encodeURIComponent(ids.join(','))}`);
  return fit.status === 200 ? { status: 200, body: { flow: first.body, fit: fit.body } } : fit;
}

const r = new Hono<App>();

r.get('/sources', async (c) => {
  try { await requireAuth(c); } catch (e) { return authRefusal(c, e); }
  const read = reader(c);
  const text = new TextEncoder();
  let gone = false;
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      await Promise.all(Object.keys(SOURCES).map(async (source) => {
        let answer: Answer;
        try { answer = await readSource(read, source); } catch (e) {
          console.error('[investor-studio] source failed', source, e);
          answer = { status: 500, body: { error: 'source_unavailable', message: 'Source unavailable' } };
        }
        if (!gone) controller.enqueue(text.encode(`${JSON.stringify({ source, ...answer })}\n`));
      }));
      if (!gone) controller.close();
    },
    cancel() { gone = true; },
  });
  return new Response(stream, { headers: { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'private, no-store' } });
});

export const mount: RouteMount = { path: '/api/investor-studio', router: r };
export default r;
