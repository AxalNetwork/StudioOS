/**
 * D10649 part 2 (#10649): what HQ found about one formation case document, in six parts, bound to the bytes it read.
 * A finding on other bytes, or on a document with no digest, never counts as confirmed. The substantive conclusion is
 * not recorded here (Q1), so the best result is `parts_confirmed`, never "ready".
 */
import type { Env } from '../types';

/** The parts found once for the document, whatever it is used for. */
export const DOCUMENT_PARTS = ['issuer', 'integrity', 'signer', 'jurisdiction'] as const;
/** The parts found for one purpose, such as opening the company's bank account. */
export const PURPOSE_PARTS = ['authority', 'permitted_purpose'] as const;
export const FINDINGS = ['confirmed', 'not_established', 'pending'] as const;
type Part = (typeof DOCUMENT_PARTS)[number] | (typeof PURPOSE_PARTS)[number];
type Finding = (typeof FINDINGS)[number];
/** `stale`: the last finding was on other bytes. `not_recorded`: nobody has recorded one. */
type PartState = { state: Finding | 'stale' | 'not_recorded'; finding_uid: string | null };

interface DocumentRow {
  id: number; uid: string; class: string; origin: string | null; sha256: string | null; title: string | null; content: string | null;
  filing_superseded: number;
}
interface FindingRow {
  uid: string; part: Part; purpose: string | null; finding: Finding; sha256: string | null; note: string;
  recorded_by: number; recorded_by_name: string | null; created_at: string;
}

const DIGEST = /^[0-9a-f]{64}$/;
const oneLine = (v: unknown) => (typeof v === 'string' ? v.trim().replace(/\s+/g, ' ') : '');

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * The digest of the document as it is now, and whether it is still the one the case recorded. A generated document is
 * hashed again; a stored file is read by the digest kept with it, not by fetching the file.
 */
async function bytesNow(doc: DocumentRow): Promise<{ sha256: string | null; bytes: 'recorded' | 'changed' | 'not_recorded' }> {
  if (!doc.sha256) return { sha256: null, bytes: 'not_recorded' };
  let now: string | null = doc.sha256;
  if (doc.origin === 'generated') now = doc.content == null ? null : await sha256Hex(doc.content);
  else {
    try {
      const kept = JSON.parse(String(doc.content ?? ''))?.sha256;
      if (typeof kept === 'string' && DIGEST.test(kept)) now = kept;
    } catch { /* not a stored-file record: the case's own digest stands */ }
  }
  return { sha256: now, bytes: now === doc.sha256 ? 'recorded' : 'changed' };
}

const readDocument = (env: Env, caseId: number, docUid: string) => env.DB.prepare(
  `SELECT cd.id, cd.uid, cd.class, cd.origin, cd.sha256, d.title, d.content,
          EXISTS (SELECT 1 FROM formation_filings f WHERE f.supersedes_filing_id = cd.filing_id) AS filing_superseded
     FROM formation_case_documents cd JOIN documents d ON d.id = cd.document_id WHERE cd.case_id = ? AND cd.uid = ?`,
).bind(caseId, docUid).first<DocumentRow>();

/** The document, its six parts for each purpose under review, and every finding, newest first. Null when the case has no such document. */
export async function documentQualification(env: Env, caseId: number, docUid: string) {
  const doc = await readDocument(env, caseId, docUid);
  if (!doc) return null;
  const now = await bytesNow(doc);
  const history = (await env.DB.prepare(
    `SELECT f.uid, f.part, f.purpose, f.finding, f.sha256, f.note, f.recorded_by_user_id AS recorded_by, u.name AS recorded_by_name, f.created_at
       FROM formation_document_findings f LEFT JOIN users u ON u.id = f.recorded_by_user_id WHERE f.case_document_id = ? ORDER BY f.id DESC`,
  ).bind(doc.id).all<FindingRow>()).results || [];
  const key = (p: string | null) => (p ?? '').toLowerCase();
  const stateOf = (part: Part, purpose: string | null): PartState => {
    const last = history.find((f) => f.part === part && key(f.purpose) === key(purpose));
    if (!last) return { state: 'not_recorded', finding_uid: null };
    return { state: last.sha256 === now.sha256 ? last.finding : 'stale', finding_uid: last.uid };
  };
  const parts = Object.fromEntries(DOCUMENT_PARTS.map((p) => [p, stateOf(p, null)])) as Record<(typeof DOCUMENT_PARTS)[number], PartState>;
  const seen = new Map<string, string>();
  for (const f of history) if (f.purpose != null && !seen.has(key(f.purpose))) seen.set(key(f.purpose), f.purpose);
  const blockers = [
    ...(now.bytes === 'not_recorded' ? ['digest_not_recorded'] : now.bytes === 'changed' ? ['bytes_changed'] : []),
    ...(Number(doc.filing_superseded) ? ['filing_superseded'] : []),
  ];
  const purposes = [...seen.values()].map((purpose) => {
    const own = Object.fromEntries(PURPOSE_PARTS.map((p) => [p, stateOf(p, purpose)])) as Record<(typeof PURPOSE_PARTS)[number], PartState>;
    const all = Object.entries({ ...parts, ...own });
    const open = [...blockers, ...all.filter(([, s]) => s.state !== 'confirmed').map(([p]) => p)];
    return {
      purpose, parts: own, open,
      result: all.some(([, s]) => s.state === 'not_established') ? 'not_established' : open.length ? 'pending' : 'parts_confirmed',
    };
  });
  return {
    document: { uid: doc.uid, title: doc.title, class: doc.class, sha256: now.sha256, recorded_sha256: doc.sha256, bytes: now.bytes, filing_superseded: !!Number(doc.filing_superseded) },
    parts, purposes, substantive_conclusion: 'not_recorded' as const,
    history: history.map(({ recorded_by, recorded_by_name, ...f }) => ({ ...f, recorded_by: { id: Number(recorded_by), name: recorded_by_name ?? null } })),
  };
}

type Refused = { ok: false; status: 400 | 404 | 409; error: string };
const refused = (status: Refused['status'], error: string): Refused => ({ ok: false, status, error });

/** Records one finding on the bytes the reviewer read (`sha256`, or null for none). The same finding sent twice is kept once. */
export async function recordDocumentFinding(
  env: Env, input: { caseId: number; docUid: string; userId: number; body: Record<string, unknown> },
): Promise<{ ok: true; uid: string; created: boolean } | Refused> {
  const { body } = input;
  const part = body.part as Part;
  const forPurpose = (PURPOSE_PARTS as readonly unknown[]).includes(part);
  if (!forPurpose && !(DOCUMENT_PARTS as readonly unknown[]).includes(part)) return refused(400, 'invalid_part');
  if (!(FINDINGS as readonly unknown[]).includes(body.finding)) return refused(400, 'invalid_finding');
  const purpose = oneLine(body.purpose);
  if (forPurpose ? !purpose || purpose.length > 200 : body.purpose != null) return refused(400, 'invalid_purpose');
  const note = typeof body.note === 'string' ? body.note.trim() : '';
  if (!note || note.length > 2000) return refused(400, 'note_required');
  if (body.sha256 !== null && !(typeof body.sha256 === 'string' && DIGEST.test(body.sha256))) return refused(400, 'invalid_sha256');
  const doc = await readDocument(env, input.caseId, input.docUid);
  if (!doc) return refused(404, 'document_not_found');
  const now = await bytesNow(doc);
  if (body.sha256 !== now.sha256) return refused(409, 'document_changed');
  if (body.finding === 'confirmed') {
    if (!now.sha256) return refused(409, 'digest_not_recorded');
    if (part === 'integrity' && now.bytes === 'changed') return refused(409, 'bytes_changed');
  }
  const uid = `fdf_${crypto.randomUUID()}`;
  const wrote = await env.DB.prepare(
    `INSERT INTO formation_document_findings (uid, case_id, case_document_id, part, purpose, finding, sha256, note, recorded_by_user_id)
     SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9
      WHERE NOT EXISTS (SELECT 1 FROM formation_document_findings f
        WHERE f.id = (SELECT MAX(x.id) FROM formation_document_findings x WHERE x.case_document_id = ?3 AND x.part = ?4 AND lower(x.purpose) IS lower(?5))
          AND f.finding = ?6 AND f.sha256 IS ?7 AND f.note = ?8 AND f.recorded_by_user_id = ?9)`,
  ).bind(uid, input.caseId, doc.id, part, forPurpose ? purpose : null, body.finding, now.sha256, note, input.userId).run();
  if (wrote.meta?.changes) return { ok: true, uid, created: true };
  const kept = await env.DB.prepare(
    'SELECT uid FROM formation_document_findings WHERE case_document_id = ? AND part = ? AND lower(purpose) IS lower(?) ORDER BY id DESC LIMIT 1',
  ).bind(doc.id, part, forPurpose ? purpose : null).first<{ uid: string }>();
  return { ok: true, uid: String(kept?.uid), created: false };
}
