/**
 * D10649 part 2 (#10649): HQ's findings on one formation case document (services/formationDocumentFindings.ts).
 *
 *   GET  /api/admin/formation/cases/:uid/documents/:doc/findings   the six parts for each purpose, and every finding
 *   POST /api/admin/formation/cases/:uid/documents/:doc/findings   record one finding on the bytes that were read
 *
 * HQ admins only, and only the case's assigned HQ owner or a Super Admin, as for the case's documents. Each read is
 * written to the case's access log first. A support session is refused: a finding is never edited, so it must name who made it. Nothing here reaches a founder or a partner.
 */
import { Hono, type Context } from 'hono';
import type { Env, User } from '../types';
import { isSuperAdmin, requireHqAdmin } from '../auth';
import { readJsonObject } from '../util/jsonBody';
import { refuse } from '../util/refusal';
import type { RouteMount } from '../util/routeRegistry';
import { isSupportSession } from '../services/companyAccess';
import { readCaseByUid } from '../services/formationQueue';
import { documentQualification, recordDocumentFinding } from '../services/formationDocumentFindings';

type Ctx = Context<{ Bindings: Env }>;
const findings = new Hono<{ Bindings: Env }>();
const UID = /^[A-Za-z0-9_-]{1,64}$/;

const REFUSALS: Record<string, string> = {
  support_session_refused: 'A support session cannot review a case’s documents. Use your own staff account.',
  case_owner_required: 'Only the assigned HQ owner or a Super Admin can review this case’s documents.',
  document_not_found: 'This case has no such document.',
  document_changed: 'This document is not the one you read. Reload it before recording a finding.',
  bytes_changed: 'This document has changed since it was added to the case, so its integrity cannot be confirmed.',
  digest_not_recorded: 'No digest is recorded for this document, so nothing about it can be confirmed.',
  invalid_part: 'Choose issuer, integrity, signer, authority, jurisdiction or permitted purpose.',
  invalid_finding: 'A finding is confirmed, not established or pending.',
  invalid_purpose: 'Name the purpose, in 200 characters or fewer, for authority and permitted purpose only.',
  invalid_sha256: 'Send the digest of the document you read, or null when it has none.',
  note_required: 'Say what the finding rests on, in 2,000 characters or fewer.',
};
const no = (c: Ctx, status: 400 | 403 | 404 | 409, code: string) => refuse(c, status, { code, message: REFUSALS[code] });
const unreadable = (c: Ctx, raw: unknown) =>
  refuse(c, 503, { code: 'document_findings_unreadable', message: 'The document’s findings could not be read. Try again in a moment.', raw });

/** The case, for an admin who may see its documents; otherwise the refusal. */
async function reviewed(c: Ctx): Promise<{ user: User; caseId: number; doc: string } | Response> {
  const user = await requireHqAdmin(c);
  c.header('Cache-Control', 'private, no-store');
  if (await isSupportSession(c)) return no(c, 403, 'support_session_refused');
  const uid = String(c.req.param('uid')), doc = String(c.req.param('doc'));
  const row = UID.test(uid) && UID.test(doc) ? await readCaseByUid(c.env, uid) : null;
  if (!row) return no(c, 404, 'document_not_found');
  if (!isSuperAdmin(user) && Number(row.hq_owner_user_id ?? 0) !== Number(user.id)) return no(c, 403, 'case_owner_required');
  return { user, caseId: Number(row.id), doc };
}

findings.get('/:uid/documents/:doc/findings', async (c) => {
  const s = await reviewed(c);
  if (s instanceof Response) return s;
  try {
    const out = await documentQualification(c.env, s.caseId, s.doc);
    if (!out) return no(c, 404, 'document_not_found');
    await c.env.DB.prepare("INSERT INTO formation_case_access_log (case_id, viewer_user_id, what) VALUES (?, ?, 'documents')").bind(s.caseId, Number(s.user.id)).run();
    return c.json(out);
  } catch (e) { return unreadable(c, e); }
});

findings.post('/:uid/documents/:doc/findings', async (c) => {
  const s = await reviewed(c);
  if (s instanceof Response) return s;
  const body = await readJsonObject(c);
  if (body instanceof Response) return body;
  const out = await recordDocumentFinding(c.env, { caseId: s.caseId, docUid: s.doc, userId: Number(s.user.id), body });
  if (!out.ok) return no(c, out.status, out.error);
  return c.json({ uid: out.uid, created: out.created }, out.created ? 201 : 200);
});

export default findings;
export const mount: RouteMount = { path: '/api/admin/formation/cases', router: findings };
