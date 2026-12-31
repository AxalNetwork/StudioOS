/**
 * D10656 (#10656): why the signed-in member has a tool today, and what their AI token holds came to. The reads store nothing.
 *
 *   GET /api/access-explanation/founder-lens  the sources that give the founder lens, longest-lasting first
 *   GET /api/access-explanation/ai-holds      this month's holds: reserved = consumed + released + unconfirmed
 *   GET /api/access-explanation/charges/:order_ref  one of the caller's cart orders: charged, given back, net, timeline
 *
 *   POST /api/access-explanation/support-requests  files a Help ticket that carries a safe reference and no records
 *
 * Each answers for the caller only, and another payer is "another party" with nothing more. A member without the lens
 * gets 200 with `allowed: false` and no source, not a refusal. Another member's order and one that does not exist get
 * the same 404. The rules are `services/accessExplanation.ts` and `services/chargeExplanation.ts`. Separate routes, so
 * one failing leaves the others readable. The one write is `services/supportRequests.ts`.
 */
import { Hono } from 'hono';
import type { Env } from '../types';
import { requireAuth } from '../auth';
import { refuse } from '../util/refusal';
import { readJsonObject } from '../util/jsonBody';
import type { RouteMount } from '../util/routeRegistry';
import { explainAiHolds, explainFounderLens } from '../services/accessExplanation';
import { explainCharge } from '../services/chargeExplanation';
import { fileSupportRequest, parseSupportAsk } from '../services/supportRequests';
import { githubConfigured } from '../services/githubSync';
import { getSQL } from '../db';
import { mirrorSavedTicket } from './tickets';

const accessExplanation = new Hono<{ Bindings: Env }>();

accessExplanation.get('/founder-lens', async (c) => {
  const user = await requireAuth(c);
  c.header('Cache-Control', 'private, no-store');
  return c.json(explainFounderLens(user));
});

accessExplanation.get('/ai-holds', async (c) => {
  const user = await requireAuth(c);
  c.header('Cache-Control', 'private, no-store');
  try {
    return c.json(await explainAiHolds(c.env, Number(user.id)));
  } catch (error) {
    return refuse(c, 503, { code: 'ai_holds_unreadable', message: 'Unreadable: your AI token holds could not be read.', raw: error, audience: 'member' });
  }
});

accessExplanation.get('/charges/:order_ref', async (c) => {
  const user = await requireAuth(c);
  c.header('Cache-Control', 'private, no-store');
  let charge;
  try {
    charge = await explainCharge(c.env, Number(user.id), c.req.param('order_ref'));
  } catch (error) {
    return refuse(c, 503, { code: 'charge_unreadable', message: 'Unreadable: this charge could not be read.', raw: error, audience: 'member' });
  }
  if (!charge) return refuse(c, 404, { code: 'order_not_found', message: 'No order of yours has this reference.', audience: 'member' });
  return c.json(charge);
});

accessExplanation.post('/support-requests', async (c) => {
  const user = await requireAuth(c);
  c.header('Cache-Control', 'private, no-store');
  const body = await readJsonObject(c);
  if (body instanceof Response) return body;
  const parsed = parseSupportAsk(body);
  if (!parsed.ok) return refuse(c, 400, { code: 'support_request_invalid', message: parsed.error, audience: 'member' });
  let filed;
  try {
    filed = await fileSupportRequest(c.env, { id: Number(user.id), name: user.name, email: user.email }, parsed.value);
  } catch (error) {
    return refuse(c, 503, { code: 'support_request_not_saved', message: 'Your request was not sent. Nothing was saved; try again.', raw: error, audience: 'member' });
  }
  if (filed.state === 'order_not_found') return refuse(c, 404, { code: 'order_not_found', message: 'No order of yours has this reference.', audience: 'member' });
  // The ticket is saved. What follows tells the team, and a failure there never undoes it.
  if (filed.state === 'filed') {
    try {
      if (githubConfigured(c.env)) await mirrorSavedTicket(c.env, getSQL(c.env), filed.ticket, `out:create:ticket-${filed.ticket.id}`);
      else await c.env.DB.prepare("UPDATE tickets SET github_sync_status = 'not_configured' WHERE id = ?").bind(filed.ticket.id).run();
    } catch (error) { console.warn('[support-requests] mirror failed', (error as Error).message); }
    try {
      const { postToChannel, buildEventCard } = await import('../services/slackBus');
      const card = buildEventCard({ appUrl: c.env.APP_URL || '', header: ':ticket: New billing support request', title: filed.ticket.title, cta: { label: 'Open ticket', path: `/help/tickets/${filed.ticket.id}` } });
      await postToChannel(c.env, { channel: 'review', text: card.text, blocks: card.blocks });
    } catch (error) { console.warn('[support-requests] slack notify failed', (error as Error).message); }
  }
  return c.json({ reference: filed.reference, about: filed.about, asked_at: filed.ticket.created_at, ticket_id: filed.ticket.id, already_sent: filed.state === 'already_filed' }, filed.state === 'filed' ? 201 : 200);
});

export default accessExplanation;

export const mount: RouteMount = { path: '/api/access-explanation', router: accessExplanation };
