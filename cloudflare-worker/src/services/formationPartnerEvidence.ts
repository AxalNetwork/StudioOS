/**
 * D6711 part 5 (#6711, P3 of #6680) — evidence a partner firm's member uploads
 * to a formation case its firm has accepted, and the firm's own read of it.
 * The route is routes/partner_formation_evidence.ts, which resolves the case
 * and calls `canAccessFormationCase`; every function here has 'full' access.
 *
 * WHAT. One PDF of at most 10 MB, of a listed class. The type is read from the
 * file's first bytes. A filing pack or a certificate is uploaded as `evidence`:
 * formationFilings.ts gives it its class, visible to the founder, when a filing
 * names it. That table holds one row per case, document and class, so a
 * partner-only row of those classes would keep the founder's row out.
 *
 * NO IDENTITY DOCUMENT (#6680, decision 13 A). The firm keeps those in its own
 * system and records a state and a reference. The Worker cannot tell what a
 * PDF shows, so there is no class for one, no photo type is taken, and the
 * member must state that the file is not one; the statement is on the event.
 *
 * WHERE. R2 `formation-evidence/<case uid>/<uuid>.pdf`, a record written once
 * (D6651). The `documents` row carries no project and no company, so the
 * founder's document lists never show it; the case row is `hq_partner`.
 *
 * WHO. The firm that forms the company, through its accepted `formation`
 * assignment. A firm that holds only another service could never open its own
 * file (the founder's consent names the forming firm), so it uploads none.
 *
 * READING. The pointer records the firm that uploaded the file, and only that
 * firm opens it: who its members were or are now does not matter. It needs the
 * founder's documents consent, and the access log is written before any byte.
 */
import type { Env, User } from '../types';
import { newUid } from '../routes/_t13t14t15_helpers';
import { sha256Hex, sniffLetter } from './accreditationEvidence';
import {
  consented, fail, formationFirm, guarded, logged, PARTNER_EVENT, REQUIRE_CHANGE, type PartnerCase, type Refusal,
} from './formationPartnerWrites';
import { PARTNER_DOCUMENT_VISIBILITY, PARTNER_READ_SCOPES } from './formationPartnerActions';
import { eraseRecordObjects } from './recordErasure';
import { putRecordOrThrow } from './recordStore';

export const PARTNER_EVIDENCE_PREFIX = 'formation-evidence/';
export const PARTNER_EVIDENCE_MAX_BYTES = 10 * 1024 * 1024;
/** What a member may say a file is. A pack and a certificate are `evidence` until a filing names them. */
export const PARTNER_EVIDENCE_CLASSES = Object.freeze(['evidence', 'registry_receipt', 'registry_query', 'rejection_notice'] as const);
/** `documents.template_name` of every row this file writes. */
export const PARTNER_EVIDENCE_TEMPLATE = 'formation_partner_evidence';
const UID = /^[A-Za-z0-9_-]{1,64}$/;

type EvidenceRefusal = Refusal | { ok: false; status: 413 | 415 | 503; error: string };
const refuse = (status: 413 | 415 | 503, error: string): EvidenceRefusal => ({ ok: false, status, error });

/** A file name safe to store and to send in a header: printable ASCII, no path or quotes, always `.pdf`. */
export function evidenceFileName(raw: unknown): string {
  const base = String(raw ?? '').replace(/[^\x20-\x7e]/g, '').replace(/["\\/;%]/g, '').trim().replace(/\.pdf$/i, '').trim().slice(0, 150);
  return `${base || 'evidence'}.pdf`;
}

interface StoredRow { uid: string; class: string; sha256: string; created_at: string; title: string; filing: string | null }
const view = (r: StoredRow, already: boolean) => ({
  ok: true as const, already_stored: already,
  document: { uid: r.uid, class: r.class, file_name: r.title, sha256: r.sha256, filing: r.filing, created_at: r.created_at },
});

/** The firm that uploaded the document `d`, from its pointer. */
const UPLOADED_BY_FIRM = "CASE WHEN json_valid(d.content) THEN json_extract(d.content, '$.formation_partner_uid') END";
// The member still acts for the firm `f.uid`, which is still the one that forms the company.
const STILL_FORMING = `SELECT CASE WHEN EXISTS (SELECT 1 FROM formation_case_assignments a
     JOIN formation_partners f ON f.id = a.formation_partner_id AND f.status = 'verified' AND f.uid = ?
     JOIN formation_partner_members m ON m.formation_partner_id = a.formation_partner_id AND m.user_id = ? AND m.revoked_at IS NULL
     JOIN formation_cases c ON c.id = a.case_id AND c.closed_at IS NULL AND c.partner_id = a.partner_id
    WHERE a.case_id = ? AND a.service = 'formation' AND a.state = 'accepted'
  ) THEN 1 ELSE abs(-9223372036854775808) END`;
// This member's earlier upload for the same firm: the same bytes, as the same class, for the same filing (or none).
const SAME_FILE = `SELECT cd.uid, cd.class, cd.sha256, cd.created_at, d.title, f.uid AS filing
    FROM formation_case_documents cd JOIN documents d ON d.id = cd.document_id LEFT JOIN formation_filings f ON f.id = cd.filing_id
   WHERE cd.case_id = ? AND cd.class = ? AND cd.sha256 = ? AND COALESCE(cd.filing_id, 0) = ? AND d.uploaded_by = ? AND d.template_name = ? AND ${UPLOADED_BY_FIRM} = ?`;
// One file of the case that this firm uploaded.
const FIRM_FILE = `SELECT d.title, d.content FROM formation_case_documents cd JOIN documents d ON d.id = cd.document_id
   WHERE cd.uid = ? AND cd.case_id = ? AND d.template_name = ? AND cd.visible_to IN (SELECT value FROM json_each(?)) AND ${UPLOADED_BY_FIRM} = ?`;
const INSERT_ONCE = 'INSERT INTO documents (uid, project_id, company_id, title, doc_type, status, content, template_name, uploaded_by) '
  + "SELECT ?, NULL, NULL, ?, 'other', 'generated', ?, ?, ? WHERE NOT EXISTS (" + SAME_FILE + ')';

export async function uploadPartnerEvidence(env: Env, user: User, kase: PartnerCase, form: FormData) {
  const cls = form.get('class');
  if (cls === 'filing_pack' || cls === 'certificate') return fail(400, 'class_set_by_filing');
  if (typeof cls !== 'string' || !(PARTNER_EVIDENCE_CLASSES as readonly string[]).includes(cls)) return fail(400, 'class_invalid');
  if (form.get('not_identity_document') !== 'true') return fail(400, 'identity_statement_required');
  const f = form.get('file') as unknown;
  const file = f && typeof f === 'object' && typeof (f as File).arrayBuffer === 'function' ? f as File : null;
  if (!file || !file.size) return fail(400, 'file_required');
  if (file.size > PARTNER_EVIDENCE_MAX_BYTES) return refuse(413, 'file_too_large');
  const caseId = Number(kase.id);
  const userId = Number(user.id);
  const firm = (await formationFirm(env, user, caseId))?.formation_partner_uid;
  if (!firm) return fail(403, 'formation_firm_only');

  let filingId = 0;
  const filingUid = form.get('filing_uid');
  if (filingUid != null && filingUid !== '') {
    const row = typeof filingUid === 'string' && UID.test(filingUid)
      ? await env.DB.prepare('SELECT id FROM formation_filings WHERE case_id = ? AND uid = ?').bind(caseId, filingUid).first<{ id: number }>() : null;
    if (!row) return fail(400, 'filing_not_on_case');
    filingId = Number(row.id);
  }

  const bytes = new Uint8Array(await file.arrayBuffer());
  if (sniffLetter(bytes)?.ext !== 'pdf') return refuse(415, 'file_type');
  if (!env.FILES) return refuse(503, 'storage_unavailable');
  const sha256 = await sha256Hex(bytes);
  const db = env.DB;
  const same = () => db.prepare(SAME_FILE).bind(caseId, cls, sha256, filingId, userId, PARTNER_EVIDENCE_TEMPLATE, firm).first<StoredRow>();
  const earlier = await same();
  if (earlier) return view(earlier, true);

  const key = `${PARTNER_EVIDENCE_PREFIX}${kase.uid}/${crypto.randomUUID()}.pdf`;
  const docUid = newUid();
  const uid = newUid();
  const pointer = JSON.stringify({ kind: PARTNER_EVIDENCE_TEMPLATE, formation_partner_uid: firm, r2_key: key, content_type: 'application/pdf', sha256, size_bytes: bytes.byteLength });
  await putRecordOrThrow(env.FILES, key, bytes, { httpMetadata: { contentType: 'application/pdf' }, customMetadata: { sha256 } });

  let written: unknown;
  try {
    written = await guarded(() => db.batch([
      db.prepare(STILL_FORMING).bind(firm, userId, caseId),
      db.prepare(INSERT_ONCE)
        .bind(docUid, evidenceFileName(file.name), pointer, PARTNER_EVIDENCE_TEMPLATE, userId,
          caseId, cls, sha256, filingId, userId, PARTNER_EVIDENCE_TEMPLATE, firm),
      db.prepare(REQUIRE_CHANGE),
      db.prepare(`INSERT INTO formation_case_documents (uid, case_id, filing_id, document_id, class, visible_to, added_by, sha256)
                  SELECT ?, ?, ?, d.id, ?, 'hq_partner', ?, ? FROM documents d WHERE d.uid = ?`)
        .bind(uid, caseId, filingId || null, cls, userId, sha256, docUid),
      db.prepare(PARTNER_EVENT).bind(caseId, userId, 'partner_evidence_uploaded', 'hq_partner',
        JSON.stringify({ document_uid: uid, class: cls, sha256, stated_not_identity_document: true })),
    ]));
  } catch (e) {
    await dropUnnamed(env, key, docUid);
    throw e;
  }
  if (!Array.isArray(written)) {
    await dropUnnamed(env, key, docUid);
    // The guard failed: the same file landed in another call, or the firm no longer holds the case.
    const other = written && (written as Refusal).error === 'case_moved' ? await same() : null;
    return other ? view(other, true) : written as Refusal;
  }
  await logged(env, user, 'formation_partner_evidence_uploaded', { case_uid: kase.uid, document_uid: uid, class: cls });
  return view((await same())!, false);
}

/**
 * Erase the file this call just stored when no row names it (D6651). A batch
 * can commit and still answer with an error, so the row is looked for first; if
 * that read fails too the file stays, since erasing a named record is worse.
 */
async function dropUnnamed(env: Env, key: string, docUid: string) {
  try {
    if (await env.DB.prepare('SELECT 1 AS n FROM documents WHERE uid = ?').bind(docUid).first()) return;
    await eraseRecordObjects(env.FILES!, key, 'unreferenced', { db: env.DB });
  } catch { console.warn('[formation-evidence] orphan_not_erased'); }
}

/** A file the user's firm uploaded to the case, as bytes. The access log is written before the file is fetched. */
export async function readPartnerEvidence(env: Env, user: User, kase: PartnerCase, uid: string) {
  if (!UID.test(uid)) return fail(404, 'evidence_not_found');
  const caseId = Number(kase.id);
  const userId = Number(user.id);
  const firm = (await formationFirm(env, user, caseId))?.formation_partner_uid;
  if (!firm) return fail(403, 'formation_firm_only');
  if (!(await consented(env, user, kase, PARTNER_READ_SCOPES.documents))) return fail(403, 'consent_required');
  const row = await env.DB.prepare(FIRM_FILE).bind(uid, caseId, PARTNER_EVIDENCE_TEMPLATE, JSON.stringify(PARTNER_DOCUMENT_VISIBILITY), firm).first<{ title: string; content: string }>();
  if (!row) return fail(404, 'evidence_not_found');
  if (!env.FILES) return refuse(503, 'storage_unavailable');
  await env.DB.prepare("INSERT INTO formation_case_access_log (case_id, viewer_user_id, what) VALUES (?, ?, 'documents')").bind(caseId, userId).run();
  const object = await env.FILES.get(String(JSON.parse(row.content).r2_key));
  if (!object) return refuse(503, 'evidence_file_missing');
  return { ok: true as const, body: object.body, file_name: evidenceFileName(row.title) };
}
