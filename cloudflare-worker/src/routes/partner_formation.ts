/**
 * D6711 (#6711, P3 of #6680) — partner firms' formation routes: a firm's
 * member reads the firm's offers, accepts or declines one, lists the firm's
 * cases and reads one case limited to the founder's consent for this firm.
 *
 *   GET  /api/partner/formation/offers                     open offers to the user's firm(s): form, country,
 *                                                         stage, service, expiry, a people count; no names or documents
 *   POST /api/partner/formation/offers/:uid/accept         accept the offer (D6710 `answerOffer`)
 *   POST /api/partner/formation/offers/:uid/decline        decline it, with a `reason`
 *   GET  /api/partner/formation/cases                      the firm's open cases with an accepted assignment
 *   GET  /api/partner/formation/cases/:uid                 one case; people and documents only with a consent
 *                                                         naming this firm, each such read in formation_case_access_log
 *
 * WHO. `requireAuth`, then the partner licence and a live membership of a
 * verified firm; each route that names a case or an offer calls
 * `canAccessFormationCase`. Another firm's case or offer answers 404.
 *
 * OFF. Every route answers 404 `partner_formation_off` unless
 * FORMATION_PARTNER_ACCESS_ENABLED is "true", and on a branch. No real partner
 * is given access before #5511's launch wording is approved.
 *
 * NOT HERE. Filings, packs, evidence, requests, notes and acknowledgements:
 * D6711 § Hand-off (#6706, PR #8887). Rules: services/formationPartnerActions.ts.
 */
import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import type { Env } from '../types';
import { requireAuth } from '../auth';
import { branchOf } from '../util/branch';
import { refuse } from '../util/refusal';
import { readJsonObject } from '../util/jsonBody';
import type { RouteMount } from '../util/routeRegistry';
import {
  answerPartnerOffer, listOffers, myCases, partnerFormationOn, readPartnerCase,
} from '../services/formationPartnerActions';

type Ctx = Context<{ Bindings: Env }>;
const partnerFormation = new Hono<{ Bindings: Env }>();
const UID = /^[A-Za-z0-9_-]{1,64}$/;

const REFUSALS: Record<string, string> = {
  partner_formation_off: 'Partner access to formation cases is not switched on yet.',
  partner_required: 'Only a partner firm’s staff can use this.',
  offer_not_found: 'This offer is not available.',
  offer_moved: 'This offer changed. Reload it before trying again.',
  case_not_found: 'This case is not available.',
  reason_required: 'Give a reason for declining, up to 2,000 characters.',
  invalid_body: 'Send a JSON object.',
};
const said = (c: Ctx, status: 400 | 403 | 404 | 409, code: string) => refuse(c, status, { code, message: REFUSALS[code] });
const unreadable = (c: Ctx, raw: unknown) =>
  refuse(c, 503, { code: 'partner_formation_unreadable', message: 'The formation cases could not be read. Try again in a moment.', raw });

partnerFormation.use('*', bodyLimit({ maxSize: 8192, onError: c => refuse(c, 413, { code: 'payload_too_large', message: 'That formation request is too large.' }) }));
partnerFormation.use('*', async (c, next) => {
  if (!partnerFormationOn(c.env) || branchOf(c.env)) return said(c, 404, 'partner_formation_off');
  c.header('Cache-Control', 'private, no-store');
  await next();
});

partnerFormation.get('/offers', async (c) => {
  const user = await requireAuth(c);
  try {
    const r = await listOffers(c.env, user);
    return r.ok ? c.json({ offers: r.offers, read_at: new Date().toISOString() }) : said(c, r.status, r.error);
  } catch (e) { return unreadable(c, e); }
});

for (const answer of ['accept', 'decline'] as const) {
  partnerFormation.post(`/offers/:uid/${answer}`, async (c) => {
    const user = await requireAuth(c);
    const uid = c.req.param('uid');
    if (!UID.test(uid)) return said(c, 404, 'offer_not_found');
    // An accept may come with no body; a decline must send one.
    const body = await readJsonObject<any>(c, { allowEmpty: answer === 'accept' });
    if (body instanceof Response) return said(c, 400, 'invalid_body');
    try {
      // The service resolves the offer to its case and calls canAccessFormationCase before answering it.
      const r = await answerPartnerOffer(c.env, user, uid, answer, body);
      return r.ok ? c.json(r) : said(c, r.status, r.error);
    } catch (e) { return unreadable(c, e); }
  });
}

partnerFormation.get('/cases', async (c) => {
  const user = await requireAuth(c);
  try {
    const r = await myCases(c.env, user);
    return r.ok ? c.json({ cases: r.cases, read_at: new Date().toISOString() }) : said(c, r.status, r.error);
  } catch (e) { return unreadable(c, e); }
});

partnerFormation.get('/cases/:uid', async (c) => {
  const user = await requireAuth(c);
  const uid = c.req.param('uid');
  if (!UID.test(uid)) return said(c, 404, 'case_not_found');
  try {
    // readPartnerCase answers case_not_found unless canAccessFormationCase grants this user the case.
    const r = await readPartnerCase(c.env, user, uid);
    if (!r.ok) return said(c, r.status, r.error);
    return c.json({ ...r, read_at: new Date().toISOString() });
  } catch (e) { return unreadable(c, e); }
});

export default partnerFormation;
export const mount: RouteMount = { path: '/api/partner/formation', router: partnerFormation };
