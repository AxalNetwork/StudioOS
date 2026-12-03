/**
 * D6711 part 3 (#6711, P3 of #6680) — a partner firm's follow-through on the
 * requests it asked the founder on a case it has accepted.
 *
 *   GET  /api/partner/formation/cases/:uid/requests                         the firm's requests, each answer under its consent
 *   POST /api/partner/formation/cases/:uid/requests/:requestUid/accept      take the answer (an identity check: with the firm's `partner_reference`)
 *   POST /api/partner/formation/cases/:uid/requests/:requestUid/return      send it back to the founder, with a `reason`
 *   POST /api/partner/formation/cases/:uid/requests/:requestUid/cancel      withdraw it
 *
 * WHO. `requireAuth`, then `canAccessFormationCase` must grant the user 'full'
 * access to the case: another firm's case, a closed case or an ended
 * assignment is 404; the firm's own unanswered offer is 403. Rules:
 * services/formationPartnerRequests.ts.
 *
 * OFF. Like routes/partner_formation.ts, every route answers 404
 * `partner_formation_off` unless FORMATION_PARTNER_ACCESS_ENABLED is "true",
 * and on a branch whatever it says. No real partner is given access before
 * #5511's launch wording is approved.
 */
import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import type { Env } from '../types';
import { requireAuth } from '../auth';
import { canAccessFormationCase } from '../services/formationAssignments';
import { partnerFormationOn } from '../services/formationPartnerActions';
import { decidePartnerRequest, listPartnerRequests, type PartnerCase } from '../services/formationPartnerRequests';
import { readCaseByUid } from '../services/formationQueue';
import { branchOf } from '../util/branch';
import { readJsonObject } from '../util/jsonBody';
import { refuse } from '../util/refusal';
import type { RouteMount } from '../util/routeRegistry';

type Ctx = Context<{ Bindings: Env }>;
const partnerFormationRequests = new Hono<{ Bindings: Env }>();
const UID = /^[A-Za-z0-9_-]{1,64}$/;

const REFUSALS: Record<string, string> = {
  partner_formation_off: 'Partner access to formation cases is not switched on yet.',
  case_not_found: 'This case is not available.',
  offer_not_accepted: 'Accept the offer before working on this case.',
  invalid_body: 'Send a JSON object.',
  request_not_found: 'That request is not one your firm asked on this case.',
  not_the_asker: 'Only the person who asked this request can decide it.',
  request_not_answered: 'The founder has not answered this request yet.',
  request_closed: 'This request is already closed.',
  request_moved: 'This request changed. Reload it before trying again.',
  reason_required: 'Say why you are sending the answer back.',
  reason_too_long: 'A reason is up to 2,000 characters.',
  partner_reference_required: 'Give your reference for this identity check.',
  partner_reference_invalid: 'A reference is up to 200 characters.',
  reference_only_on_identity: 'Only an identity check takes a reference.',
  consent_required: 'The founder has not consented to share this with your firm.',
};
const said = (c: Ctx, status: 400 | 403 | 404 | 409, code: string) =>
  refuse(c, status, { code, message: REFUSALS[code] ?? 'This change could not be made (' + code.replaceAll('_', ' ') + ').' });
const unreadable = (c: Ctx, raw: unknown) =>
  refuse(c, 503, { code: 'partner_formation_unreadable', message: 'The formation cases could not be read. Try again in a moment.', raw });

partnerFormationRequests.use('*', bodyLimit({ maxSize: 8192, onError: c => refuse(c, 413, { code: 'payload_too_large', message: 'That formation request is too large.' }) }));
partnerFormationRequests.use('*', async (c, next) => {
  if (!partnerFormationOn(c.env) || branchOf(c.env)) return said(c, 404, 'partner_formation_off');
  c.header('Cache-Control', 'private, no-store');
  await next();
});

/** The case named by `:uid`, with 'full' access (canAccessFormationCase), or the refusal. */
async function acceptedCase(c: Ctx, user: any): Promise<PartnerCase | Response> {
  const uid = c.req.param('uid') ?? '';
  if (!UID.test(uid)) return said(c, 404, 'case_not_found');
  const kase = await readCaseByUid(c.env, uid);
  if (!kase) return said(c, 404, 'case_not_found');
  const access = await canAccessFormationCase(c.env, user, Number(kase.id));
  if (!access) return said(c, 404, 'case_not_found');
  if (access !== 'full') return said(c, 403, 'offer_not_accepted');
  return kase;
}

partnerFormationRequests.get('/cases/:uid/requests', async (c) => {
  const user = await requireAuth(c);
  try {
    const kase = await acceptedCase(c, user);
    if (kase instanceof Response) return kase;
    const r = await listPartnerRequests(c.env, user, kase);
    return c.json({ requests: r.requests, read_at: new Date().toISOString() });
  } catch (e) { return unreadable(c, e); }
});

for (const decision of ['accept', 'return', 'cancel'] as const) {
  partnerFormationRequests.post(`/cases/:uid/requests/:requestUid/${decision}`, async (c) => {
    const user = await requireAuth(c);
    const body = await readJsonObject<Record<string, unknown>>(c, { allowEmpty: decision !== 'return' });
    if (body instanceof Response) return said(c, 400, 'invalid_body');
    try {
      const kase = await acceptedCase(c, user);
      if (kase instanceof Response) return kase;
      const r = await decidePartnerRequest(c.env, user, kase, c.req.param('requestUid') ?? '', decision, body);
      return r.ok ? c.json(r) : said(c, r.status, r.error);
    } catch (e) { return unreadable(c, e); }
  });
}

export default partnerFormationRequests;
export const mount: RouteMount = { path: '/api/partner/formation', router: partnerFormationRequests };
