/**
 * D6711 (#6711, P3 of #6680) — what a partner firm's member reads and answers
 * on formation cases: the firm's open offers, accepting or declining one, the
 * firm's cases, and one case read limited to the consent scope for this firm.
 * The route is routes/partner_formation.ts.
 *
 * WHO. A partner-licensed user with a live `formation_partner_members` row for
 * a verified firm. Every read or write that names a case or an offer calls
 * `canAccessFormationCase` (D6710) first; a case or offer of another firm, an
 * ended assignment or a closed case is "not found", never "forbidden", so a
 * firm learns nothing about cases that are not its own.
 *
 * REDACTION. An offer, and a case read while the firm's offer is unanswered
 * ('redacted' access), carries the case's form, country, stage and the number
 * of people on it: no name, no email, no document. After acceptance ('full'),
 * people and documents are each returned only when `canReadFormationPeople`
 * passes for that scope (`PARTNER_READ_SCOPES`): a live consent from the
 * founder naming this firm for the scope (and a cross-border consent when one
 * applies), each person noticed for this firm and screened clear, and no hold.
 * Otherwise the read says what is withheld and why, with a count.
 *
 * CROSS-BORDER. No rule on main says when a share is a cross-border transfer.
 * This file treats it as one unless every current person's country of
 * residence is recorded and equal to the form's country (`needsCrossBorder`),
 * so an unknown residence asks for the stricter consent, never the weaker.
 *
 * ACCESS LOG. Every response that returns people or documents writes one
 * `formation_case_access_log` row per kind, before the response is sent; if
 * the row cannot be written nothing is returned.
 *
 * NOT HERE. Filings, filing packs, evidence, requests to the founder, notes to
 * HQ, verification states and notice acknowledgements wait on #6706's filing
 * and document gates (PR #8887); D6711 records the hand-off. Nothing here
 * writes the case's form, fee lines or catalogue.
 */
import type { Env, User } from '../types';
import { holdsLicence } from './accountLicences';
import { answerOffer, canAccessFormationCase, canReadFormationPeople, sqlTime } from './formationAssignments';
import { STAGES } from './formationCase';
import { readCaseByUid } from './formationQueue';

/** The consent scopes a firm's read asks for: `formation_case_consents.scope` for people, and for documents. */
export const PARTNER_READ_SCOPES = Object.freeze({ people: 'people', documents: 'documents' } as const);
/** The document visibilities a firm with consent may read (`formation_case_documents.visible_to`). */
export const PARTNER_DOCUMENT_VISIBILITY = Object.freeze(['all', 'hq_partner'] as const);
export const DECLINE_REASON_MAX = 2000;

type Refusal = { ok: false; status: 400 | 403 | 404 | 409; error: string };
const fail = (status: Refusal['status'], error: string): Refusal => ({ ok: false, status, error });

/** Real partner access stays off until #5511's launch wording is approved: only `true` turns these routes on. */
export function partnerFormationOn(env: Env): boolean {
  return env.FORMATION_PARTNER_ACCESS_ENABLED === 'true';
}

/** The firm's open offers to this user: offered and unexpired, on open cases, redacted. */
export async function listOffers(env: Env, user: User, now = new Date()) {
  if (!holdsLicence(user as any, 'partner')) return fail(403, 'partner_required');
  const r = await env.DB.prepare(
    `SELECT a.uid AS assignment, a.service, a.offered_at, a.expires_at, f.uid AS partner,
            c.uid AS case_uid, c.intent, c.path, c.stage, c.form_key, (SELECT j.country FROM formation_entity_forms ef JOIN formation_jurisdictions j ON j.id = ef.jurisdiction_id
              WHERE ef.version_id = c.catalogue_version_id AND ef.form_key = c.form_key LIMIT 1) AS country,
            (SELECT count(*) FROM formation_case_people p WHERE p.case_id = c.id AND p.removed_at IS NULL) AS people_count
       FROM formation_case_assignments a
       JOIN formation_partners f ON f.id = a.formation_partner_id AND f.status = 'verified'
       JOIN formation_partner_members m ON m.formation_partner_id = a.formation_partner_id AND m.user_id = ? AND m.revoked_at IS NULL
       JOIN formation_cases c ON c.id = a.case_id AND c.closed_at IS NULL
      WHERE a.state = 'offered' AND datetime(a.expires_at) > datetime(?)
      ORDER BY a.expires_at, a.id`,
  ).bind(Number(user.id), sqlTime(now)).all<any>();
  const offers = (r.results || []).map((o: any) => ({ ...o, people_count: Number(o.people_count) }));
  return { ok: true as const, offers };
}

/**
 * Accept or decline one offer. The offer is resolved to its case through the
 * user's own firm, and the case must pass `canAccessFormationCase`; anything
 * else is `offer_not_found`. A decline needs a reason. The write is D6710's
 * `answerOffer`, which touches the assignment, the case's firm and its track only.
 */
export async function answerPartnerOffer(
  env: Env, user: User, assignmentUid: string, answer: 'accept' | 'decline', body: { reason?: unknown }, now = new Date(),
) {
  if (!holdsLicence(user as any, 'partner')) return fail(403, 'partner_required');
  const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
  if (answer === 'decline' && (!reason || reason.length > DECLINE_REASON_MAX)) return fail(400, 'reason_required');
  const offer = await env.DB.prepare(
    `SELECT a.case_id FROM formation_case_assignments a
       JOIN formation_partner_members m ON m.formation_partner_id = a.formation_partner_id AND m.user_id = ? AND m.revoked_at IS NULL
      WHERE a.uid = ? AND a.state = 'offered'`,
  ).bind(Number(user.id), assignmentUid).first<{ case_id: number }>();
  if (!offer || !(await canAccessFormationCase(env, user, Number(offer.case_id), now))) return fail(404, 'offer_not_found');
  const r = await answerOffer(env, user, assignmentUid, answer, now, answer === 'decline' ? { reason } : {});
  if (!r.ok) return r.status === 409 ? fail(409, 'offer_moved') : fail(404, 'offer_not_found');
  return r;
}

/** The firm's cases for this user: open cases with an accepted assignment (for formation, the case names the firm). */
export async function myCases(env: Env, user: User) {
  if (!holdsLicence(user as any, 'partner')) return fail(403, 'partner_required');
  const r = await env.DB.prepare(
    `SELECT c.uid AS case_uid, c.intent, c.path, c.stage, c.stage_entered_at, c.waiting_on, c.form_key, (SELECT j.country FROM formation_entity_forms ef JOIN formation_jurisdictions j ON j.id = ef.jurisdiction_id
              WHERE ef.version_id = c.catalogue_version_id AND ef.form_key = c.form_key LIMIT 1) AS country,
            (c.hold_reason IS NOT NULL) AS on_hold, a.service, a.decided_at AS accepted_at, f.uid AS partner
       FROM formation_case_assignments a
       JOIN formation_partners f ON f.id = a.formation_partner_id AND f.status = 'verified'
       JOIN formation_partner_members m ON m.formation_partner_id = a.formation_partner_id AND m.user_id = ? AND m.revoked_at IS NULL
       JOIN formation_cases c ON c.id = a.case_id AND c.closed_at IS NULL
      WHERE a.state = 'accepted' AND (a.service <> 'formation' OR c.partner_id = a.partner_id)
      ORDER BY c.stage_entered_at, c.id, a.service`,
  ).bind(Number(user.id)).all<any>();
  const byCase = new Map<string, any>();
  for (const row of r.results || []) {
    const { service, accepted_at, partner, on_hold, ...kase } = row;
    const entry = byCase.get(row.case_uid) ?? { ...kase, on_hold: Number(on_hold) === 1, partner, services: [] as any[] };
    entry.services.push({ service, accepted_at });
    byCase.set(row.case_uid, entry);
  }
  return { ok: true as const, cases: [...byCase.values()] };
}

/** True unless every current person's residence is recorded and is the form's country. */
export async function needsCrossBorder(env: Env, caseId: number, formCountry: string | null): Promise<boolean> {
  if (!formCountry) return true;
  const r = await env.DB.prepare(
    `SELECT count(*) AS n FROM formation_case_people
      WHERE case_id = ? AND removed_at IS NULL AND (residence_country IS NULL OR upper(residence_country) <> upper(?))`,
  ).bind(caseId, formCountry).first<{ n: number }>();
  return Number(r?.n ?? 1) > 0;
}

/**
 * One case for a firm's member. Null access is `case_not_found`. Redacted: the
 * case's shape and a people count. Full: also the firm's assignments, the
 * stages and the filings; people and documents each behind the consent gate,
 * each logged when returned.
 */
export async function readPartnerCase(env: Env, user: User, caseUid: string, now = new Date()) {
  if (!holdsLicence(user as any, 'partner')) return fail(404, 'case_not_found');
  const kase = await readCaseByUid(env, caseUid);
  if (!kase) return fail(404, 'case_not_found');
  const id = Number(kase.id);
  const access = await canAccessFormationCase(env, user, id, now);
  if (!access) return fail(404, 'case_not_found');
  const db = env.DB;
  const uid = Number(user.id);
  const [assignments, peopleCount] = await Promise.all([
    db.prepare(
      `SELECT a.uid AS assignment, a.service, a.state, a.offered_at, a.expires_at, a.decided_at, f.uid AS partner
         FROM formation_case_assignments a
         JOIN formation_partner_members m ON m.formation_partner_id = a.formation_partner_id AND m.user_id = ? AND m.revoked_at IS NULL
         JOIN formation_partners f ON f.id = a.formation_partner_id
        WHERE a.case_id = ? AND (a.state = 'accepted' OR (a.state = 'offered' AND datetime(a.expires_at) > datetime(?)))
        ORDER BY a.id`,
    ).bind(uid, id, sqlTime(now)).all<any>(),
    db.prepare('SELECT count(*) AS n FROM formation_case_people WHERE case_id = ? AND removed_at IS NULL').bind(id).first<{ n: number }>(),
  ]);
  const shape = {
    uid: kase.uid, intent: kase.intent, path: kase.path, stage: kase.stage, form_key: kase.form_key, country: kase.country,
  };
  const people_count = Number(peopleCount?.n ?? 0);
  if (access === 'redacted') {
    return {
      ok: true as const, access, case: shape, assignments: assignments.results || [],
      people: { withheld: 'offer_not_accepted', count: people_count },
      documents: { withheld: 'offer_not_accepted' },
    };
  }

  const crossBorder = await needsCrossBorder(env, id, kase.country);
  const [seesPeople, seesDocuments] = await Promise.all([
    canReadFormationPeople(env, user, id, PARTNER_READ_SCOPES.people, crossBorder, now),
    canReadFormationPeople(env, user, id, PARTNER_READ_SCOPES.documents, crossBorder, now),
  ]);
  const [stages, filings, people, roles, documents] = await Promise.all([
    db.prepare('SELECT stage, responsible_role, created_at, completed_at FROM formation_case_stages WHERE case_id = ? ORDER BY id').bind(id).all<any>(),
    db.prepare(`SELECT uid, kind, authority_name, submitted_by_party, reference, submitted_on, state, decided_on, rejection_reason,
                       registration_number, attempt, created_at, updated_at
                  FROM formation_filings WHERE case_id = ? ORDER BY id`).bind(id).all<any>(),
    seesPeople
      ? db.prepare(`SELECT id, uid, name, is_entity, residence_country, nationality, date_of_birth, ownership_bps,
                           verification_state, verification_reference, verified_by_party, verified_at, consent_to_act_at
                      FROM formation_case_people WHERE case_id = ? AND removed_at IS NULL ORDER BY id`).bind(id).all<any>()
      : null,
    seesPeople
      ? db.prepare(`SELECT r.person_id, r.role FROM formation_case_person_roles r JOIN formation_case_people p ON p.id = r.person_id
                     WHERE p.case_id = ? AND p.removed_at IS NULL ORDER BY r.person_id, r.role`).bind(id).all<any>()
      : null,
    seesDocuments
      ? db.prepare(`SELECT d.uid, d.class, d.visible_to, d.created_at, fl.uid AS filing
                      FROM formation_case_documents d LEFT JOIN formation_filings fl ON fl.id = d.filing_id
                     WHERE d.case_id = ? AND d.visible_to IN (SELECT value FROM json_each(?)) ORDER BY d.id`)
        .bind(id, JSON.stringify(PARTNER_DOCUMENT_VISIBILITY)).all<any>()
      : null,
  ]);

  const logged = [...(seesPeople ? ['people'] : []), ...(seesDocuments ? ['documents'] : [])];
  if (logged.length) {
    // The read is recorded before anything is returned; a failed write returns nothing.
    await db.batch(logged.map((what) =>
      db.prepare('INSERT INTO formation_case_access_log (case_id, viewer_user_id, what) VALUES (?, ?, ?)').bind(id, uid, what)));
  }

  const rolesOf = new Map<number, string[]>();
  for (const r of roles?.results || []) rolesOf.set(Number(r.person_id), [...(rolesOf.get(Number(r.person_id)) || []), r.role]);
  const recorded = new Map((stages.results || []).map((s: any) => [s.stage, s]));
  const withheld = (scope: string) => ({ withheld: 'consent_required', scope, cross_border: crossBorder });
  return {
    ok: true as const, access,
    case: { ...shape, stage_entered_at: kase.stage_entered_at, waiting_on: kase.waiting_on, on_hold: kase.hold_reason != null },
    assignments: assignments.results || [],
    stages: STAGES.map((s) => {
      const r: any = recorded.get(s);
      return { stage: s, current: s === kase.stage, record: r ? { responsible_role: r.responsible_role, opened_at: r.created_at, completed_at: r.completed_at } : null };
    }),
    filings: filings.results || [],
    people: people
      ? (people.results || []).map(({ id: pid, ...p }: any) => ({ ...p, is_entity: Number(p.is_entity) === 1, roles: rolesOf.get(Number(pid)) || [] }))
      : { ...withheld(PARTNER_READ_SCOPES.people), count: people_count },
    documents: documents ? documents.results || [] : withheld(PARTNER_READ_SCOPES.documents),
  };
}
