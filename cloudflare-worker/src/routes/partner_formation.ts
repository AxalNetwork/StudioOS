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
 * Part 2 (D6711-p2; rules in services/formationPartnerWrites.ts):
 *   POST /api/partner/formation/cases/:uid/people/:personUid/verification   a person's verification state and reference
 *   POST /api/partner/formation/cases/:uid/requests        a request to the founder (D6695 `openRequest`)
 *   POST /api/partner/formation/cases/:uid/notes           a note to HQ (`hq_partner`, never the founder)
 *   POST /api/partner/formation/cases/:uid/fact-flags      a fact of the case's form is out of date (a case event)
 *   POST /api/partner/formation/cases/:uid/filings         a new filing (D6694 `createFiling`)
 *   POST /api/partner/formation/cases/:uid/filings/:filingUid/pack     its pack, and the founder's approval request
 *   POST /api/partner/formation/cases/:uid/filings/:filingUid/events   a filing move through the D6694/D6706 gates
 *   POST /api/partner/formation/cases/:uid/documents/generate          D11252: the form's document set
 *   POST /api/partner/formation/cases/:uid/people/:personUid/consent-to-act   D11252: `document_uid`, a signed consent on the case
 *   GET  /api/partner/formation/firm                       the user's firms' coverage and licences
 *   GET  /api/partner/formation/notices                    deletion and return requests sent to the user's firms
 *   POST /api/partner/formation/notices/:uid/acknowledge   acknowledge one
 *
 * WHO. `requireAuth`, then the partner licence and a live membership of a
 * verified firm; each route that names a case or an offer calls
 * `canAccessFormationCase`. Another firm's case or offer answers 404.
 *
 * OFF. Every route answers 404 `partner_formation_off` unless
 * FORMATION_PARTNER_ACCESS_ENABLED is "true", and on a branch. No real partner
 * is given access before #5511's launch wording is approved.
 *
 * Evidence upload is routes/partner_formation_evidence.ts (D6711-p5).
 * Rules: services/formationPartnerActions.ts and services/formationPartnerWrites.ts.
 */
import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import type { Env } from '../types';
import { requireAuth } from '../auth';
import { canAccessFormationCase } from '../services/formationAssignments';
import { readCaseByUid } from '../services/formationQueue';
import { branchOf } from '../util/branch';
import { refuse } from '../util/refusal';
import { readJsonObject } from '../util/jsonBody';
import type { RouteMount } from '../util/routeRegistry';
import {
  answerPartnerOffer, listOffers, myCases, partnerFormationOn, readPartnerCase,
} from '../services/formationPartnerActions';
import {
  acknowledgeNotice, flagStaleFact, listNotices, myFirms, noteToHq, openFounderRequest, partnerCreateFiling, partnerFilingEvent,
  partnerGenerateDocuments, partnerRecordConsent, partnerSetPack, setPersonVerification, type PartnerCase,
} from '../services/formationPartnerWrites';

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
  // Part 2: case writes.
  offer_not_accepted: 'Accept the offer before working on this case.',
  case_moved: 'This case changed. Reload it before trying again.',
  case_closed: 'This case is closed.',
  case_on_hold: 'This case is on hold. HQ has to release it first.',
  consent_required: 'The founder has not consented to share this with your firm.',
  formation_firm_only: 'Only the firm that forms the company does this.',
  person_not_found: 'That person is not on this case.',
  person_moved: 'This case or person changed. Reload it before trying again.',
  not_an_appointee: 'Only a director, secretary or legal representative gives a consent to act.',
  consent_already_recorded: 'This person’s consent to act is already recorded.',
  consent_not_an_upload: 'Choose the uploaded file of the signed consent, not a document this case made.',
  case_not_v2: 'Documents are generated here for new cases only.',
  case_has_no_form: 'The case has no chosen company form yet.',
  case_has_no_order: 'The case has no order yet. Its documents are filled from the order.',
  verification_state_invalid: 'A verification state is pending, verified or failed.',
  verification_reference_required: 'Give your reference for this check.',
  verification_reference_invalid: 'A verification reference is up to 200 characters.',
  kind_invalid: 'Choose a listed kind.',
  title_required: 'Give the request a title.',
  due_on_invalid: 'A due date is a calendar day.',
  bound_sha256_required: 'An approval request names the SHA-256 of what is approved.',
  bound_only_on_approval: 'Only an approval request names a hash or a filing.',
  pack_changed: 'The filing pack changed. Reload it before trying again.',
  pack_approval_is_the_founders: 'Only the founder approves a filing pack.',
  text_required: 'Write the note.',
  text_too_long: 'A note is up to 4,000 characters.',
  fact_key_invalid: 'Name the fact that is out of date.',
  fact_not_found: 'That fact is not recorded for this case’s form.',
  note_invalid: 'Add a note of up to the allowed length.',
  document_not_on_case: 'Choose a document your firm can see on this case.',
  filing_not_found: 'That filing is not on this case.',
  filing_not_on_case: 'That filing is not on this case.',
  filing_live: 'This kind of filing is already in progress.',
  filing_moved: 'This filing changed. Reload it before trying again.',
  filing_event_invalid: 'Choose a listed filing event.',
  filing_not_prepared: 'This filing is past preparation.',
  filing_not_submitted: 'This filing has not been submitted.',
  filing_not_queried: 'The registry has not queried this filing.',
  filing_decided: 'The registry has already decided this filing.',
  pack_missing: 'Set the filing pack first.',
  pack_document_not_found: 'Choose the pack document.',
  pack_sha256_invalid: 'A pack hash is 64 lower-case hex characters.',
  pack_needs_document_and_sha256: 'A pack names both its document and its SHA-256.',
  founder_approval_required: 'The founder must approve the current filing pack first.',
  consent_to_act_required: 'Every appointee must consent to act first.',
  case_not_preparing: 'The case is not being prepared.',
  case_not_ready_to_file: 'The case is not ready to file.',
  case_not_awaiting_registry: 'The case is not waiting on the registry.',
  not_a_v2_incorporation_filing: 'Only the incorporation filing of a current case makes it ready to file.',
  registration_number_required: 'Give the registration number.',
  certificate_required: 'Name the certificate document.',
  registry_date_before_submission: 'The registry’s date is before the submission.',
  decided_on_before_submission: 'The registry’s date is before the submission.',
  rejection_reason_required: 'Give the registry’s reason for rejecting it.',
  use_legacy_correction: 'HQ records a legacy case’s registration.',
  address_invalid: 'An address has a first line and a two-letter country code.',
  notice_not_found: 'This request is not available.',
  notice_acknowledged: 'This request is already acknowledged.',
};
// A code the merged writers send that has no sentence above still gets one.
const said = (c: Ctx, status: 400 | 403 | 404 | 409 | 502 | 503, code: string) =>
  refuse(c, status, { code, message: REFUSALS[code] ?? 'This change could not be made (' + code.replaceAll('_', ' ') + ').' });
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

// ── Part 2 ──────────────────────────────────────────────────────────────────

/**
 * The case named by `:uid`, for a write: canAccessFormationCase must grant
 * this user 'full' access. Another firm's case, a closed case or an ended
 * assignment is 404; the firm's own unanswered offer is 403.
 */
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

type Answer = { ok: true; [k: string]: unknown } | { ok: false; status: 400 | 403 | 404 | 409 | 502 | 503; error: string };
const answered = (c: Ctx, r: Answer) => (r.ok ? c.json(r) : said(c, r.status, r.error));

/** One case write: sign-in, a JSON object, the accepted case (canAccessFormationCase), then the rule in formationPartnerWrites.ts. */
const caseWrite = (run: (env: Env, user: any, kase: PartnerCase, body: Record<string, unknown>, c: Ctx) => Promise<Answer>) => async (c: Ctx) => {
  const user = await requireAuth(c);
  const body = await readJsonObject<Record<string, unknown>>(c, { allowEmpty: true });
  if (body instanceof Response) return said(c, 400, 'invalid_body');
  try {
    const kase = await acceptedCase(c, user);
    if (kase instanceof Response) return kase;
    return answered(c, await run(c.env, user, kase, body, c));
  } catch (e) { return unreadable(c, e); }
};

partnerFormation.post('/cases/:uid/people/:personUid/verification',
  caseWrite((env, user, kase, body, c) => setPersonVerification(env, user, kase, c.req.param('personUid') ?? '', body)));
partnerFormation.post('/cases/:uid/people/:personUid/consent-to-act',
  caseWrite((env, user, kase, body, c) => partnerRecordConsent(env, user, kase, c.req.param('personUid') ?? '', body)));
partnerFormation.post('/cases/:uid/documents/generate', caseWrite(partnerGenerateDocuments));
partnerFormation.post('/cases/:uid/requests', caseWrite(openFounderRequest));
partnerFormation.post('/cases/:uid/notes', caseWrite(noteToHq));
partnerFormation.post('/cases/:uid/fact-flags', caseWrite(flagStaleFact));
partnerFormation.post('/cases/:uid/filings', caseWrite(partnerCreateFiling));
partnerFormation.post('/cases/:uid/filings/:filingUid/pack',
  caseWrite((env, user, kase, body, c) => partnerSetPack(env, user, kase, c.req.param('filingUid') ?? '', body)));
partnerFormation.post('/cases/:uid/filings/:filingUid/events',
  caseWrite((env, user, kase, body, c) => partnerFilingEvent(env, user, kase, c.req.param('filingUid') ?? '', body)));

partnerFormation.get('/firm', async (c) => {
  const user = await requireAuth(c);
  try {
    const r = await myFirms(c.env, user);
    return r.ok ? c.json({ firms: r.firms, read_at: new Date().toISOString() }) : said(c, r.status, r.error);
  } catch (e) { return unreadable(c, e); }
});

partnerFormation.get('/notices', async (c) => {
  const user = await requireAuth(c);
  try {
    const r = await listNotices(c.env, user);
    return r.ok ? c.json({ notices: r.notices, read_at: new Date().toISOString() }) : said(c, r.status, r.error);
  } catch (e) { return unreadable(c, e); }
});

// A notice names no case the firm still holds (its assignment ended), so it is scoped to the firm's membership instead.
partnerFormation.post('/notices/:uid/acknowledge', async (c) => {
  const user = await requireAuth(c);
  const body = await readJsonObject<Record<string, unknown>>(c, { allowEmpty: true });
  if (body instanceof Response) return said(c, 400, 'invalid_body');
  try {
    return answered(c, await acknowledgeNotice(c.env, user, c.req.param('uid'), body));
  } catch (e) { return unreadable(c, e); }
});

export default partnerFormation;
export const mount: RouteMount = { path: '/api/partner/formation', router: partnerFormation };
