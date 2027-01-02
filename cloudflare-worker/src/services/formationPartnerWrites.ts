/**
 * D6711 part 2 (#6711, P3 of #6680) — what a partner firm's member records on
 * a formation case its firm has accepted: a person's verification state and
 * reference, a request to the founder, a note to HQ, a flag that a fact is out
 * of date, the case's documents and an appointee's signed consent to act
 * (D11252), and the case's filings (create, pack, state moves); plus the firm's
 * own coverage and licences, and the deletion or return requests sent to it.
 * The route is routes/partner_formation.ts; reads are formationPartnerActions.ts.
 *
 * WHO. The route resolves the case and calls `canAccessFormationCase`; every
 * function here that takes a case is reached only with 'full' access. Filing
 * writes also need the firm the case names (the accepted `formation` service,
 * `formationFirm`). Naming a person needs the people consent for this firm, and
 * naming a document the documents consent (`canReadFormationPeople`, D6705).
 *
 * THE WRITES go through the merged writers, never a copy of them: D6694's and
 * D6706's filing gates (formationFilings.ts: 'submitted' needs the founder's
 * approval of the current pack and every appointee's consent to act; 'accepted'
 * needs the registry's number, date and certificate), D6706's pack approval
 * request (`setPackForApproval`) and D6695's requests and notes. Each carries
 * the partner actor with a guard that the user is still a live member of the
 * firm holding the accepted assignment, so a revocation between the check and
 * the batch writes nothing.
 *
 * HQ CONFIRMS THE COMPANY WRITE. A partner's 'accepted' on a v2 case's
 * incorporation filing is recorded with `deferRegistration`: the filing is
 * accepted, the certificate goes on the case and the case waits on HQ; the
 * company is written only when HQ confirms it (`confirm-registration`, D6698).
 *
 * NOT HERE. No function writes the case's form, catalogue version, fee lines
 * or the catalogue; a fact flag is a case event, never a catalogue edit. No
 * free messaging: a note goes to HQ only (`hq_partner`), and a request is to
 * the founder, of a listed kind. Evidence upload is formationPartnerEvidence.ts
 * (D6711-p5), which uses the guards exported here.
 */
import type { Env, User } from '../types';
import { holdsLicence } from './accountLicences';
import { logAdminAction } from './adminAudit';
import { canReadFormationPeople } from './formationAssignments';
import type { Actor } from './formationCase';
import { generateCaseDocuments, recordConsentUpload, setPackForApproval } from './formationDocuments';
import {
  acceptFiling, answerQuery, createFiling, markReadyToFile, queryFiling, rejectFiling, submitFiling, withdrawFiling,
  type FilingResult, type FilingRow,
} from './formationFilings';
import { PARTNER_DOCUMENT_VISIBILITY, PARTNER_READ_SCOPES, needsCrossBorder } from './formationPartnerActions';
import type { readCaseByUid } from './formationQueue';
import { addNote, notifyCaseStage, openRequest } from './formationRequests';

export type PartnerCase = NonNullable<Awaited<ReturnType<typeof readCaseByUid>>>;
export type Refusal = { ok: false; status: 400 | 403 | 404 | 409; error: string };
export const fail = (status: Refusal['status'], error: string): Refusal => ({ ok: false, status, error });
const clean = (v: unknown, max: number) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);
const tooLong = (v: unknown, max: number) => typeof v === 'string' && v.trim().length > max;
const UID = /^[A-Za-z0-9_-]{1,64}$/;

/** The states a firm may record for a person's identity check. 'unverified' is the store's default and HQ's. */
export const PARTNER_VERIFICATION_STATES = Object.freeze(['pending', 'verified', 'failed'] as const);
/** The request kinds a firm may open to the founder. A payment request is not one: paying partners is out of scope. */
export const PARTNER_REQUEST_KINDS = Object.freeze(['document', 'answer', 'signature', 'identity', 'approval'] as const);
/** The filing moves a firm records, each through its formationFilings.ts writer. */
export const PARTNER_FILING_EVENTS = Object.freeze(['ready_to_file', 'submitted', 'queried', 'answered', 'accepted', 'rejected', 'withdrawn'] as const);
export const NOTE_MAX = 4000;
export const FLAG_NOTE_MAX = 1000;
export const ACK_NOTE_MAX = 2000;

// The user is still a live member of a verified firm with an accepted assignment on the open case.
export const STILL_ASSIGNED =
  `SELECT CASE WHEN EXISTS (SELECT 1 FROM formation_case_assignments a
     JOIN formation_partners f ON f.id = a.formation_partner_id AND f.status = 'verified'
     JOIN formation_partner_members m ON m.formation_partner_id = a.formation_partner_id AND m.user_id = ? AND m.revoked_at IS NULL
     JOIN formation_cases c ON c.id = a.case_id AND c.closed_at IS NULL
    WHERE a.case_id = ? AND a.state = 'accepted' AND (a.service <> 'formation' OR c.partner_id = a.partner_id)
  ) THEN 1 ELSE abs(-9223372036854775808) END`;
export const REQUIRE_CHANGE = 'SELECT CASE WHEN changes() > 0 THEN 1 ELSE abs(-9223372036854775808) END';
export const PARTNER_EVENT = `INSERT INTO formation_case_events (case_id, actor_user_id, party, kind, visibility, detail_json)
  VALUES (?, ?, 'partner', ?, ?, ?)`;

/** The partner actor for one case: its writes carry the still-assigned guard into the domain writer's batch. */
function partnerActor(env: Env, user: User, caseId: number, attribution: Record<string, unknown> = {}): Actor {
  return {
    party: 'partner', userId: Number(user.id), email: user.email ?? null,
    hqWrite: { guards: [env.DB.prepare(STILL_ASSIGNED).bind(Number(user.id), caseId)], receipts: [], attribution },
  };
}

export async function logged(env: Env, user: User, action: string, details: Record<string, unknown>) {
  await logAdminAction(env, Number(user.id), user.email ?? '', action, { party: 'partner', ...details });
}

/** A lost guard (SQLite's integer overflow) is a conflict; a hold trigger is the hold. Anything else is thrown. */
export async function guarded<T>(write: () => Promise<T>): Promise<T | Refusal> {
  try { return await write(); } catch (e) {
    const text = String(e);
    if (/formation_checkpoint_held/.test(text)) return fail(409, 'case_on_hold');
    if (/integer overflow/i.test(text)) return fail(409, 'case_moved');
    throw e;
  }
}

/** The firm the case names, through this user's accepted `formation` assignment on it; null for any other firm. */
export async function formationFirm(env: Env, user: User, caseId: number) {
  return (await env.DB.prepare(
    `SELECT a.partner_id, f.uid AS formation_partner_uid FROM formation_case_assignments a
       JOIN formation_partners f ON f.id = a.formation_partner_id AND f.status = 'verified'
       JOIN formation_partner_members m ON m.formation_partner_id = a.formation_partner_id AND m.user_id = ? AND m.revoked_at IS NULL
       JOIN formation_cases c ON c.id = a.case_id AND c.closed_at IS NULL AND c.partner_id = a.partner_id
      WHERE a.case_id = ? AND a.service = 'formation' AND a.state = 'accepted'`,
  ).bind(Number(user.id), caseId).first<{ partner_id: number; formation_partner_uid: string }>()) || null;
}

/** Whether this firm member holds the founder's consent for `scope` on this case (D6705's gate, D6711's cross-border rule). */
export async function consented(env: Env, user: User, kase: PartnerCase, scope: string) {
  const crossBorder = await needsCrossBorder(env, Number(kase.id), kase.country);
  return canReadFormationPeople(env, user, Number(kase.id), scope, crossBorder);
}

// ── A person's verification ─────────────────────────────────────────────────

/**
 * The firm records a person's verification state and its own reference. It
 * needs the people consent for this firm. The person's revision is unchanged:
 * the screening is of who the person is, which this does not change.
 */
export async function setPersonVerification(env: Env, user: User, kase: PartnerCase, personUid: string, body: Record<string, unknown>) {
  const state = body.state;
  if (typeof state !== 'string' || !(PARTNER_VERIFICATION_STATES as readonly string[]).includes(state)) return fail(400, 'verification_state_invalid');
  if (tooLong(body.reference, 200)) return fail(400, 'verification_reference_invalid');
  const reference = clean(body.reference, 200);
  if (state !== 'pending' && !reference) return fail(400, 'verification_reference_required');
  if (!(await consented(env, user, kase, PARTNER_READ_SCOPES.people))) return fail(403, 'consent_required');
  const caseId = Number(kase.id);
  const person = UID.test(personUid) ? await env.DB.prepare(
    'SELECT id FROM formation_case_people WHERE uid = ? AND case_id = ? AND removed_at IS NULL',
  ).bind(personUid, caseId).first<{ id: number }>() : null;
  if (!person) return fail(404, 'person_not_found');
  const db = env.DB;
  const r = await guarded(() => db.batch([
    db.prepare(STILL_ASSIGNED).bind(Number(user.id), caseId),
    db.prepare(`UPDATE formation_case_people SET verification_state = ?, verification_reference = ?, verified_by_party = 'partner',
                       verified_at = CASE WHEN ? = 'pending' THEN NULL ELSE datetime('now') END
                 WHERE id = ? AND case_id = ? AND removed_at IS NULL`).bind(state, reference, state, person.id, caseId),
    db.prepare(REQUIRE_CHANGE),
    db.prepare(PARTNER_EVENT).bind(caseId, Number(user.id), 'person_verification_recorded', 'hq_partner', JSON.stringify({ person_uid: personUid, state })),
  ]));
  if (!Array.isArray(r)) return r;
  await logged(env, user, 'formation_partner_verification', { case_uid: kase.uid, person_uid: personUid, state });
  return { ok: true as const, person: personUid, verification_state: state };
}

// ── A request to the founder, a note to HQ, a fact flag ─────────────────────

/** A request to the founder of a listed kind, through D6695's `openRequest`. An approval may name a filing's pack. */
export async function openFounderRequest(env: Env, user: User, kase: PartnerCase, body: Record<string, unknown>) {
  if (!(PARTNER_REQUEST_KINDS as readonly unknown[]).includes(body.kind)) return fail(400, 'kind_invalid');
  let filingId: number | null = null;
  if (body.filing_uid != null) {
    const f = typeof body.filing_uid === 'string' && UID.test(body.filing_uid)
      ? await env.DB.prepare('SELECT id FROM formation_filings WHERE case_id = ? AND uid = ?').bind(Number(kase.id), body.filing_uid).first<{ id: number }>()
      : null;
    if (!f) return fail(400, 'filing_not_on_case');
    filingId = Number(f.id);
  }
  const r = await guarded(() => openRequest(env, Number(kase.id), {
    askedOf: 'founder', kind: body.kind, title: body.title, body: body.body, dueOn: body.due_on,
    boundSha256: body.bound_sha256, filingId,
  }, partnerActor(env, user, Number(kase.id))));
  if (!r.ok) return r;
  await logged(env, user, 'formation_request_opened', { case_uid: kase.uid, request_uid: r.request.uid, kind: body.kind, asked_of: 'founder' });
  const q = r.request as any;
  return { ok: true as const, request: { uid: q.uid, kind: q.kind, state: q.state, title: q.title, due_on: q.due_on ?? null } };
}

/** A note to HQ: always `hq_partner`, whatever the body asks, so the founder never reads it. */
export async function noteToHq(env: Env, user: User, kase: PartnerCase, body: Record<string, unknown>) {
  if (tooLong(body.text, NOTE_MAX)) return fail(400, 'text_too_long');
  const r = await guarded(() => addNote(env, Number(kase.id), { text: body.text, visibility: 'hq_partner' }, partnerActor(env, user, Number(kase.id))));
  if (!r.ok) return r;
  await logged(env, user, 'formation_case_note', { case_uid: kase.uid, visibility: 'hq_partner' });
  return { ok: true as const, visibility: 'hq_partner' };
}

/**
 * The firm flags that a fact of the case's form, in the case's catalogue
 * version, is out of date. It is a case event for HQ; the fact and the
 * catalogue are not touched.
 */
export async function flagStaleFact(env: Env, user: User, kase: PartnerCase, body: Record<string, unknown>) {
  const key = typeof body.fact_key === 'string' ? body.fact_key.trim() : '';
  if (!key || key.length > 64) return fail(400, 'fact_key_invalid');
  if (tooLong(body.note, FLAG_NOTE_MAX)) return fail(400, 'note_invalid');
  const note = clean(body.note, FLAG_NOTE_MAX);
  if (!note) return fail(400, 'note_invalid');
  const caseId = Number(kase.id);
  const fact = await env.DB.prepare(
    `SELECT f.fact_key, f.status, f.checked_on FROM formation_cases c
       JOIN formation_entity_forms e ON e.version_id = c.catalogue_version_id AND e.form_key = c.form_key
       JOIN formation_form_facts f ON f.form_id = e.id AND f.version_id = e.version_id
      WHERE c.id = ? AND f.fact_key = ?`,
  ).bind(caseId, key).first<{ fact_key: string; status: string; checked_on: string | null }>();
  if (!fact) return fail(404, 'fact_not_found');
  const db = env.DB;
  const detail = { fact_key: key, text: note, fact_status: fact.status, fact_checked_on: fact.checked_on };
  const r = await guarded(() => db.batch([
    db.prepare(STILL_ASSIGNED).bind(Number(user.id), caseId),
    db.prepare(PARTNER_EVENT).bind(caseId, Number(user.id), 'partner_fact_flagged', 'hq_partner', JSON.stringify(detail)),
  ]));
  if (!Array.isArray(r)) return r;
  await logged(env, user, 'formation_partner_fact_flagged', { case_uid: kase.uid, fact_key: key });
  return { ok: true as const, fact_key: key };
}

// ── The document set and a consent to act (D11252) ──────────────────────────

/** The form's document set, generated from the case. Its texts name the people, so it needs both of the founder's consents. */
export async function partnerGenerateDocuments(env: Env, user: User, kase: PartnerCase) {
  const actor = await filingWriter(env, user, kase);
  if ('ok' in actor) return actor;
  for (const scope of [PARTNER_READ_SCOPES.people, PARTNER_READ_SCOPES.documents]) {
    if (!(await consented(env, user, kase, scope))) return fail(403, 'consent_required');
  }
  const r = await generateCaseDocuments(env, Number(kase.id), actor);
  if (!r.ok) return r;
  await logged(env, user, 'formation_partner_documents_generated', { case_uid: kase.uid, documents: r.documents.filter((d) => !d.reused).map((d) => d.uid) });
  return { ...r };
}

/** An appointee's signed consent to act, from a file already on the case that the firm can see. */
export async function partnerRecordConsent(env: Env, user: User, kase: PartnerCase, personUid: string, body: Record<string, unknown>) {
  const actor = await filingWriter(env, user, kase);
  if ('ok' in actor) return actor;
  if (!(await consented(env, user, kase, PARTNER_READ_SCOPES.people))) return fail(403, 'consent_required');
  const person = UID.test(personUid) ? await env.DB.prepare('SELECT id FROM formation_case_people WHERE uid = ? AND case_id = ?')
    .bind(personUid, Number(kase.id)).first<{ id: number }>() : null;
  if (!person) return fail(404, 'person_not_found');
  const documentId = await caseDocument(env, user, kase, body.document_uid);
  if (typeof documentId !== 'number') return documentId;
  const r = await guarded(() => recordConsentUpload(env, Number(kase.id), Number(person.id), { documentId }, actor));
  if (!r.ok) return r;
  await logged(env, user, 'formation_partner_consent_to_act', { case_uid: kase.uid, person_uid: personUid, document_uid: body.document_uid });
  return { ok: true as const, person: personUid };
}

// ── Filings ─────────────────────────────────────────────────────────────────

/** A case document by its case-document uid, visible to partners; it needs the documents consent. */
async function caseDocument(env: Env, user: User, kase: PartnerCase, uid: unknown): Promise<number | Refusal> {
  if (typeof uid !== 'string' || !UID.test(uid)) return fail(400, 'document_not_on_case');
  if (!(await consented(env, user, kase, PARTNER_READ_SCOPES.documents))) return fail(403, 'consent_required');
  const d = await env.DB.prepare(
    'SELECT document_id FROM formation_case_documents WHERE uid = ? AND case_id = ? AND visible_to IN (SELECT value FROM json_each(?))',
  ).bind(uid, Number(kase.id), JSON.stringify(PARTNER_DOCUMENT_VISIBILITY)).first<{ document_id: number }>();
  return d ? Number(d.document_id) : fail(400, 'document_not_on_case');
}
/** Each named document uid, or the first refusal. Absent names stay undefined. */
async function documents(env: Env, user: User, kase: PartnerCase, names: Record<string, unknown>)
  : Promise<{ ok: true; ids: Record<string, number | undefined> } | Refusal> {
  const ids: Record<string, number | undefined> = {};
  for (const [k, v] of Object.entries(names)) {
    if (v == null) continue;
    const id = await caseDocument(env, user, kase, v);
    if (typeof id !== 'number') return id;
    ids[k] = id;
  }
  return { ok: true, ids };
}

const filingView = (f: Pick<FilingRow, 'uid' | 'kind' | 'state' | 'attempt' | 'submitted_on' | 'decided_on' | 'registration_number' | 'pack_sha256' | 'founder_approved_sha256'>) => ({
  uid: f.uid, kind: f.kind, state: f.state, attempt: f.attempt, submitted_on: f.submitted_on, decided_on: f.decided_on,
  registration_number: f.registration_number, pack_sha256: f.pack_sha256,
  founder_approved: !!f.pack_sha256 && f.founder_approved_sha256 === f.pack_sha256,
});

/** The case's firm and an open, unheld case: the precondition of every filing and document write. */
async function filingWriter(env: Env, user: User, kase: PartnerCase) {
  const firm = await formationFirm(env, user, Number(kase.id));
  if (!firm) return fail(403, 'formation_firm_only');
  if (kase.hold_reason) return fail(409, 'case_on_hold');
  // HQ's confirm-registration matches this partner on the accepted event (D6698).
  return partnerActor(env, user, Number(kase.id), { recorded_for_partner_id: Number(firm.partner_id), formation_partner_uid: firm.formation_partner_uid });
}

/** A new filing at 'prepared', submitted by the partner. A pack may be named now or later. */
export async function partnerCreateFiling(env: Env, user: User, kase: PartnerCase, body: Record<string, unknown>) {
  const actor = await filingWriter(env, user, kase);
  if ('ok' in actor) return actor;
  const named = await documents(env, user, kase, { pack: body.pack_document_uid });
  if (!named.ok) return named;
  const docs = named.ids;
  const r = await guarded(() => createFiling(env, Number(kase.id), {
    kind: body.kind, authorityName: body.authority_name, submittedByParty: 'partner',
    packDocumentId: docs.pack, packSha256: body.pack_sha256,
  }, actor));
  if (!r.ok) return r;
  await logged(env, user, 'formation_partner_filing_created', { case_uid: kase.uid, filing_uid: r.filing.uid, kind: r.filing.kind });
  return { ok: true as const, filing: filingView(r.filing) };
}

async function caseFiling(env: Env, kase: PartnerCase, uid: string) {
  if (!UID.test(uid)) return null;
  return env.DB.prepare('SELECT id, kind FROM formation_filings WHERE case_id = ? AND uid = ?').bind(Number(kase.id), uid).first<{ id: number; kind: string }>();
}

/** A new pack on a prepared filing; the founder is asked to approve it, by its hash (D6706 `setPackForApproval`). */
export async function partnerSetPack(env: Env, user: User, kase: PartnerCase, filingUid: string, body: Record<string, unknown>) {
  const actor = await filingWriter(env, user, kase);
  if ('ok' in actor) return actor;
  const f = await caseFiling(env, kase, filingUid);
  if (!f) return fail(404, 'filing_not_found');
  if (body.pack_document_uid == null) return fail(400, 'pack_document_not_found');
  const named = await documents(env, user, kase, { pack: body.pack_document_uid });
  if (!named.ok) return named;
  const docs = named.ids;
  const r = await guarded(() => setPackForApproval(env, Number(f.id), { packDocumentId: docs.pack, packSha256: body.pack_sha256 }, actor));
  if (!r.ok) return r;
  await logged(env, user, 'formation_partner_filing_pack', { case_uid: kase.uid, filing_uid: filingUid });
  return { ok: true as const, filing: filingView(r.filing), approval_request: r.request_uid };
}

/**
 * One filing move, through its formationFilings.ts writer and that writer's
 * gates. A v2 case's incorporation 'accepted' waits for HQ's confirmation
 * before the company is written.
 */
export async function partnerFilingEvent(env: Env, user: User, kase: PartnerCase, filingUid: string, body: Record<string, unknown>) {
  const actor = await filingWriter(env, user, kase);
  if ('ok' in actor) return actor;
  const f = await caseFiling(env, kase, filingUid);
  if (!f) return fail(404, 'filing_not_found');
  const event = body.event;
  if (!(PARTNER_FILING_EVENTS as readonly unknown[]).includes(event)) return fail(400, 'filing_event_invalid');
  const address = body.address;
  if (address != null && (typeof address !== 'object' || Array.isArray(address)
    || Object.values(address).some((v) => v != null && typeof v !== 'string'))) return fail(400, 'address_invalid');
  const named = await documents(env, user, kase, { evidence: body.evidence_document_uid, certificate: body.certificate_document_uid });
  if (!named.ok) return named;
  const docs = named.ids;
  const id = Number(f.id);
  const date = { occurredOn: body.occurred_on, evidenceDocumentId: docs.evidence };
  const r: FilingResult | Refusal = await guarded(async () => {
    switch (event) {
      case 'ready_to_file': return markReadyToFile(env, id, actor);
      case 'submitted': return submitFiling(env, id, { submittedOn: body.submitted_on, reference: body.reference, evidenceDocumentId: docs.evidence }, actor);
      case 'queried': return queryFiling(env, id, { ...date, note: body.note }, actor);
      case 'answered': return answerQuery(env, id, date, actor);
      case 'accepted': return acceptFiling(env, id, {
        decidedOn: body.registry_date, registrationNumber: body.registration_number, certificateDocumentId: docs.certificate,
        address: (address ?? null) as any, evidenceDocumentId: docs.evidence,
      }, actor, undefined, true);
      case 'rejected': return rejectFiling(env, id, { decidedOn: body.registry_date, reason: body.rejection_reason, evidenceDocumentId: docs.evidence }, actor);
      default: return withdrawFiling(env, id, { reason: body.reason }, actor);
    }
  });
  if (!r.ok) return r;
  const stage = r.case?.stage ?? null;
  await logged(env, user, 'formation_partner_filing_event', { case_uid: kase.uid, filing_uid: filingUid, event, ...(stage ? { stage } : {}) });
  if (stage) await notifyCaseStage(env, kase, stage);
  const awaitingHq = event === 'accepted' && f.kind === 'incorporation' && kase.track === 'v2';
  return { ok: true as const, filing: filingView(r.filing), stage, awaiting_hq_confirmation: awaitingHq };
}

// ── The firm's own records ──────────────────────────────────────────────────

/**
 * The user's firms with their coverage and licences. Priorities and prices are
 * HQ's and are not returned. `current` says whether a licence holds today.
 */
export async function myFirms(env: Env, user: User, now = new Date()) {
  if (!holdsLicence(user as any, 'partner')) return fail(403, 'partner_required');
  const firms = (await env.DB.prepare(
    `SELECT f.id, f.uid, f.status, p.name, m.role FROM formation_partner_members m
       JOIN formation_partners f ON f.id = m.formation_partner_id
       JOIN partners p ON p.id = f.partner_id
      WHERE m.user_id = ? AND m.revoked_at IS NULL ORDER BY f.id`,
  ).bind(Number(user.id)).all<any>()).results || [];
  const ids = JSON.stringify(firms.map((f: any) => Number(f.id)));
  const [coverage, licences] = await Promise.all([
    env.DB.prepare(
      `SELECT formation_partner_id, uid, country, form_key, service, is_on, target_hours FROM formation_partner_coverage
        WHERE formation_partner_id IN (SELECT value FROM json_each(?)) ORDER BY country, form_key, service`,
    ).bind(ids).all<any>(),
    env.DB.prepare(
      `SELECT formation_partner_id, uid, country, licence_type, licence_number, regulator, valid_until, checked_on FROM formation_partner_credentials
        WHERE formation_partner_id IN (SELECT value FROM json_each(?)) ORDER BY country, valid_until`,
    ).bind(ids).all<any>(),
  ]);
  const today = now.toISOString().slice(0, 10);
  return {
    ok: true as const,
    firms: firms.map(({ id, ...f }: any) => ({
      ...f,
      coverage: (coverage.results || []).filter((r: any) => Number(r.formation_partner_id) === Number(id))
        .map(({ formation_partner_id: _f, is_on, ...r }: any) => ({ ...r, is_on: Number(is_on) === 1 })),
      licences: (licences.results || []).filter((r: any) => Number(r.formation_partner_id) === Number(id))
        .map(({ formation_partner_id: _f, ...r }: any) => ({ ...r, current: String(r.valid_until) >= today })),
    })),
  };
}

// ── Deletion and return requests ────────────────────────────────────────────

// A notice of a firm this user is a live member of, and one that was sent. A notice still
// `awaiting_counsel` has no approved wording (D6710), so the firm is not shown it.
const MY_NOTICES =
  `FROM formation_partner_notices n
     JOIN formation_partners f ON f.id = n.formation_partner_id AND f.status = 'verified'
     JOIN formation_partner_members m ON m.formation_partner_id = n.formation_partner_id AND m.user_id = ? AND m.revoked_at IS NULL
     JOIN formation_cases c ON c.id = n.case_id
    WHERE n.delivery = 'sent'`;

/** The deletion and return requests sent to the user's firms. */
export async function listNotices(env: Env, user: User) {
  if (!holdsLicence(user as any, 'partner')) return fail(403, 'partner_required');
  const r = await env.DB.prepare(
    `SELECT n.uid, n.kind, n.sent_at, n.requested_at, n.acknowledged_at, n.acknowledgement_note, c.uid AS case_uid, f.uid AS partner `
    + MY_NOTICES + ' ORDER BY n.id',
  ).bind(Number(user.id)).all<any>();
  return { ok: true as const, notices: r.results || [] };
}

/** The firm acknowledges a deletion or return request, once, with an optional note. */
export async function acknowledgeNotice(env: Env, user: User, uid: string, body: Record<string, unknown>) {
  if (!holdsLicence(user as any, 'partner')) return fail(404, 'notice_not_found');
  if (tooLong(body.note, ACK_NOTE_MAX)) return fail(400, 'note_invalid');
  const note = clean(body.note, ACK_NOTE_MAX);
  const n = UID.test(uid)
    ? await env.DB.prepare('SELECT n.id, n.case_id, n.kind, n.acknowledged_at ' + MY_NOTICES + ' AND n.uid = ?').bind(Number(user.id), uid)
      .first<{ id: number; case_id: number; kind: string; acknowledged_at: string | null }>()
    : null;
  if (!n) return fail(404, 'notice_not_found');
  if (n.acknowledged_at) return fail(409, 'notice_acknowledged');
  const db = env.DB;
  const r = await guarded(() => db.batch([
    db.prepare(`UPDATE formation_partner_notices SET acknowledged_by = ?, acknowledged_at = datetime('now'), acknowledgement_note = ?
                 WHERE id = ? AND acknowledged_at IS NULL AND delivery = 'sent' AND formation_partner_id IN (
                   SELECT m.formation_partner_id FROM formation_partner_members m JOIN formation_partners f ON f.id = m.formation_partner_id
                    WHERE m.user_id = ? AND m.revoked_at IS NULL AND f.status = 'verified')`).bind(Number(user.id), note, n.id, Number(user.id)),
    db.prepare(REQUIRE_CHANGE),
    db.prepare(PARTNER_EVENT).bind(n.case_id, Number(user.id), 'partner_notice_acknowledged', 'hq_only', JSON.stringify({ notice_uid: uid, kind: n.kind })),
  ]));
  if (!Array.isArray(r)) return r.error === 'case_moved' ? fail(409, 'notice_acknowledged') : r;
  await logged(env, user, 'formation_partner_notice_acknowledged', { notice_uid: uid, kind: n.kind });
  return { ok: true as const, notice: uid, kind: n.kind };
}
