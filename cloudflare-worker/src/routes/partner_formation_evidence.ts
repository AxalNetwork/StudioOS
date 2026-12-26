/**
 * D6711 part 5 (#6711, P3 of #6680) — a partner firm's evidence on a formation
 * case it has accepted.
 *
 *   POST /api/partner/formation/cases/:uid/evidence                    multipart `file` (PDF, at most 10 MB), `class`,
 *                                                                      `not_identity_document=true`, `filing_uid?`
 *   GET  /api/partner/formation/cases/:uid/evidence/:documentUid/file  a file the firm uploaded, as an attachment;
 *                                                                      needs the documents consent, and is in
 *                                                                      formation_case_access_log
 *
 * WHO. `requireAuth`, then `canAccessFormationCase` must grant 'full' access:
 * another firm's case, a closed case or an ended assignment is 404; the firm's
 * own unanswered offer is 403. Rules: services/formationPartnerEvidence.ts.
 *
 * MOUNTED FIRST. The two other routers on this path cap every request under it
 * at 8 KB, so this one mounts ahead of them. Its own middleware is per route,
 * never `use('*')`, so it changes nothing of theirs.
 *
 * OFF. As in routes/partner_formation.ts: 404 `partner_formation_off` unless
 * FORMATION_PARTNER_ACCESS_ENABLED is "true", and on a branch whatever it says.
 */
import { Hono, type Context, type Next } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import type { Env } from '../types';
import { requireAuth } from '../auth';
import { isSupportSession } from '../services/companyAccess';
import { canAccessFormationCase } from '../services/formationAssignments';
import { partnerFormationOn } from '../services/formationPartnerActions';
import { PARTNER_EVIDENCE_MAX_BYTES, readPartnerEvidence, uploadPartnerEvidence } from '../services/formationPartnerEvidence';
import type { PartnerCase } from '../services/formationPartnerWrites';
import { readCaseByUid } from '../services/formationQueue';
import { branchOf } from '../util/branch';
import { refuse } from '../util/refusal';
import type { RouteMount } from '../util/routeRegistry';
import partnerFormation from './partner_formation';
import partnerFormationRequests from './partner_formation_requests';

type Ctx = Context<{ Bindings: Env }>;
const partnerFormationEvidence = new Hono<{ Bindings: Env }>();
const UID = /^[A-Za-z0-9_-]{1,64}$/;

const REFUSALS: Record<string, string> = {
  partner_formation_off: 'Partner access to formation cases is not switched on yet.',
  case_not_found: 'This case is not available.',
  offer_not_accepted: 'Accept the offer before working on this case.',
  case_moved: 'This case changed. Reload it before trying again.',
  case_on_hold: 'This case is on hold. HQ has to release it first.',
  consent_required: 'The founder has not consented to share this with your firm.',
  formation_firm_only: 'Only the firm that forms the company adds evidence and records filings on this case.',
  support_session: 'A file is uploaded by the firm itself. This cannot be done from a support session.',
  invalid_form: 'Send the file as a form upload.',
  class_invalid: 'Choose what this file is from the list.',
  class_set_by_filing: 'Upload a filing pack or certificate as evidence, then name it on the filing.',
  identity_statement_required: 'Confirm that this file is not an identity document. Keep those in your own system.',
  file_required: 'Choose the PDF to upload.',
  file_too_large: 'A file is at most 10 MB.',
  file_type: 'Upload the file as a PDF.',
  filing_not_on_case: 'That filing is not on this case.',
  storage_unavailable: 'Files cannot be stored or opened just now. Try again later.',
  evidence_not_found: 'That file is not one your firm uploaded to this case.',
  evidence_file_missing: 'This file could not be opened. Tell HQ if it happens again.',
};
type Status = 400 | 403 | 404 | 409 | 413 | 415 | 503;
const said = (c: Ctx, status: Status, code: string) =>
  refuse(c, status, { code, message: REFUSALS[code] ?? 'This change could not be made (' + code.replaceAll('_', ' ') + ').' });
const unreadable = (c: Ctx, raw: unknown) =>
  refuse(c, 503, { code: 'partner_formation_unreadable', message: 'The formation cases could not be read. Try again in a moment.', raw });

const switchedOn = async (c: Ctx, next: Next) => {
  if (!partnerFormationOn(c.env) || branchOf(c.env)) return said(c, 404, 'partner_formation_off');
  c.header('Cache-Control', 'private, no-store');
  await next();
};
// The form's other fields and boundaries take the last 64 KB.
const uploadLimit = bodyLimit({ maxSize: PARTNER_EVIDENCE_MAX_BYTES + 65536, onError: (c) => said(c as Ctx, 413, 'file_too_large') });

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

partnerFormationEvidence.post('/cases/:uid/evidence', switchedOn, uploadLimit, async (c) => {
  const user = await requireAuth(c);
  try {
    // The upload states that the file is not an identity document, which only the member can say.
    if (await isSupportSession(c)) return said(c, 403, 'support_session');
    const kase = await acceptedCase(c, user);
    if (kase instanceof Response) return kase;
    let form: FormData;
    try { form = await c.req.formData(); } catch { return said(c, 400, 'invalid_form'); }
    const r = await uploadPartnerEvidence(c.env, user, kase, form);
    return r.ok ? c.json(r, r.already_stored ? 200 : 201) : said(c, r.status, r.error);
  } catch (e) { return unreadable(c, e); }
});

partnerFormationEvidence.get('/cases/:uid/evidence/:documentUid/file', switchedOn, async (c) => {
  const user = await requireAuth(c);
  try {
    const kase = await acceptedCase(c, user);
    if (kase instanceof Response) return kase;
    const r = await readPartnerEvidence(c.env, user, kase, c.req.param('documentUid') ?? '');
    if (!r.ok) return said(c, r.status, r.error);
    return new Response(r.body as any, { headers: {
      'Content-Type': 'application/pdf', 'Content-Disposition': `attachment; filename="${r.file_name}"`,
      'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, no-store',
    } });
  } catch (e) { return unreadable(c, e); }
});

export default partnerFormationEvidence;
export const mount: RouteMount = {
  path: '/api/partner/formation', router: partnerFormationEvidence, before: [partnerFormation, partnerFormationRequests],
};
