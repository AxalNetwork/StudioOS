/**
 * What HQ answers when a branch asks — as plain functions (D108).
 *
 * The mirror of `branchOps.ts`, and split from the entrypoint class for the
 * same reason: `cloudflare:workers` does not exist under `node --test`, so
 * logic that lived in the class could only be verified by deploying.
 *
 * THE CALLER'S CODE IS AN ARGUMENT, AND THAT IS THE WHOLE SECURITY MODEL HERE.
 * D.7 records the one thing a service binding does not give you: a callee
 * cannot see which binding called it. So every branch→HQ call passes its own
 * `BRANCH_CODE`, and HQ cannot verify it from the transport. Three
 * consequences, each deliberate:
 *
 *   - The code is validated against the same regex `branchOf` uses, so a
 *     malformed one is refused rather than written into a row.
 *   - It is checked against `licence_deployments`, so a code HQ has never
 *     provisioned cannot file an escalation. That is the check that makes the
 *     stamp mean something, and it is why migration 258 lands in the same PR.
 *   - It is NOT enough for a call whose answer or whose effect is about money.
 *     Those carry a per-deployment secret verified against `rpc_secret_hash`:
 *     `reportUsage` (D111), which feeds a statement, and since D244 `licence`,
 *     which hands back a licence's fees, revenue share and signatory. Saying
 *     so here rather than leaving the asymmetry to be discovered.
 *
 * An entrypoint is callable by any Worker in the account. The account is ours,
 * so this is not an authentication boundary — it is an attribution one, and
 * the difference is worth stating because treating it as the former is how a
 * binding ends up trusted for something it cannot establish.
 */
import type { Env } from '../types';
import { branchOf, BRANCH_CODE_RE } from '../util/branch';
import { PERIOD_RE } from '../services/statements';
import type { PromoIssuedOutcome, PromoIssuedReport } from '../services/promoIssuedReport';
import { verifySecret } from './secret';
import { allocateRevision, assembleLicenceRecord } from '../services/licencePush';
import { bandForRemaining, dueSoonWindowHours, SLA_DUE_SOON_HOURS } from '../services/slaWindow';
import {
  CONCERN_KIND, parseRelation, BAD_RELATION, RELATION_NEEDS_ITEM, RELATION_NOT_FOR_KIND,
} from '../services/escalationConcerns';
import {
  parseRequest, parseNoteFor, decodeRequestDetail, encodeRequestDetail, withNoticeDate, isRequestKind, REQUEST_FORMAT,
  isProgramRequestKind, type RequestRefusalCode,
} from '../services/escalationRequests';
import {
  checkProgramRequest, openFromBranch, openOnHqTier, openProgramRequestsFromBranch, type ProgramRefusalCode,
} from '../services/programRequests';

/**
 * What a branch, or an Administrator on HQ, cannot decide for itself. The
 * first four are migration 259's. D799 added the Administrator's requests:
 * a renewal, a term change, a delegate admin and notice of non-renewal, beside
 * the older `seat_increase` (`services/escalationRequests.ts`). D983 added
 * the three program requests: a grant, a terms change and an end
 * (`services/programRequests.ts`).
 */
export const ESCALATION_KINDS = [
  'moderation', 'content', 'seat_increase', 'other',
  'renewal', 'terms_change', 'delegate', 'non_renewal',
  'program_grant', 'program_terms_change', 'program_end',
] as const;
export type EscalationKind = (typeof ESCALATION_KINDS)[number];

/** Hours a kind gets before it is past SLA, per the subsidiary canvas's bands. */
export const SLA_HOURS: Record<EscalationKind, number> = {
  moderation: 24,
  content: 72,
  seat_increase: 72,
  other: 72,
  renewal: 72,
  terms_change: 120,
  delegate: 72,
  non_renewal: 72,
  // GR9: "HQ answers within 3 days."
  program_grant: 72,
  program_terms_change: 72,
  program_end: 72,
};

/**
 * D206 — the one sentence for the one kind a licence can hide (canvas H30,
 * verbatim). A white-label's admins have no HQ brand desk, so "content for
 * brand approval" is an escalation they could raise and nobody could answer.
 */
export const WHITE_LABEL_CONTENT_HIDDEN =
  'Hidden for this kind — there is no brand desk to send it to.';

export type EscalationKindAvailability = {
  /** What the licence says it is, or null when nothing says. */
  licence_kind: string | null;
  /** Whether that kind is one this rule recognises. */
  known: boolean;
  available: EscalationKind[];
  hidden: { kind: EscalationKind; reason: string }[];
};

/**
 * D206 — which escalation kinds a branch may raise, by the KIND of licence it
 * runs under (migration 279).
 *
 * ONE RULE, THREE READERS. HQ's `recordEscalation` refuses what this hides,
 * the branch's route refuses it before it calls HQ, and the branch's drawer
 * draws it as hidden with the reason. Each asks this function rather than
 * restating "a white-label has no brand desk", because three copies of one
 * rule is how three surfaces come to disagree about which kind is hidden.
 *
 * ONLY `white_label` HIDES ANYTHING. A subsidiary gets all four. Anything else
 * — null, because a branch's copy predates migration 284, or a value this
 * build does not recognise — gets all four with `known: false`: the branch
 * cannot tell, so it offers everything, and HQ, which can tell, decides.
 * Hiding on "is not a subsidiary" instead would take `content` away from every
 * branch whose copy is merely old, which is a refusal nobody decided.
 */
export function escalationKindsFor(licenceKind: unknown): EscalationKindAvailability {
  const k = typeof licenceKind === 'string' ? licenceKind.trim().toLowerCase() : '';
  if (k === 'white_label') {
    return {
      licence_kind: 'white_label',
      known: true,
      available: ESCALATION_KINDS.filter((x) => x !== 'content'),
      hidden: [{ kind: 'content', reason: WHITE_LABEL_CONTENT_HIDDEN }],
    };
  }
  if (k === 'subsidiary') {
    return { licence_kind: 'subsidiary', known: true, available: [...ESCALATION_KINDS], hidden: [] };
  }
  return { licence_kind: k || null, known: false, available: [...ESCALATION_KINDS], hidden: [] };
}

/**
 * The escalation kinds some licence kind can hide — the ONLY kinds HQ reads
 * its ledger for. An ungated kind never depends on that read, and that matters
 * for one of them in particular: `other` is how a suspended branch appeals
 * (D107), and an appeal that failed because HQ could not read a licence's kind
 * would lock the one door out of the freeze. A test holds this list equal to
 * every kind `escalationKindsFor` can hide, so a kind that becomes hideable
 * without joining it — hidden on the branch, unchecked at HQ — fails the
 * build rather than being recorded.
 */
export const KIND_GATED_ESCALATIONS: readonly EscalationKind[] = ['content'];

/** HQ refused an escalation for its kind — a decision, returned, never thrown. */
export type EscalationRefusal = {
  refused: 'kind_not_available';
  kind: EscalationKind;
  licence_kind: string | null;
  reason: string;
};

/**
 * D275 — HQ refused the RELATION an escalation carried. Returned, never
 * thrown, for the reason D206 gives the kind refusal: a throw reaches the
 * branch as "HQ did not accept the escalation", which it stores `undelivered`
 * and which reads as retryable, and a retry of a bad value is refused again.
 */
/**
 * D799 — HQ refused the REQUEST a kind carries: its fields were missing,
 * unknown or out of range. Returned, never thrown, for D206's reason.
 */
export type EscalationRequestRefusal = {
  /** D983 adds HQ's own program checks and the open-request cap beside the field refusals. */
  refused: RequestRefusalCode | ProgramRefusalCode | 'too_many_open';
  kind: EscalationKind;
  reason: string;
};

export type EscalationRelationRefusal = {
  refused: 'bad_relation' | 'relation_needs_item' | 'relation_not_for_kind';
  kind: EscalationKind;
  reason: string;
};

export type EscalationInput = {
  kind: string;
  subject: string;
  subject_ref?: string | null;
  detail?: string | null;
  raised_by_name?: string | null;
  raised_by_branch_user_id?: number | null;
  /**
   * The branch's idempotency key for this raise (D243). Generated there
   * before the call. A second insert with the same key on the same branch
   * returns the row already stored.
   */
  raise_key?: string | null;
  /**
   * D275 — what a content escalation that names an item is to that item:
   * `localises` or `changes`. Absent from a branch built before migration 296,
   * and from a retry of a row it raised; that is accepted and stored as NULL,
   * "not recorded". Never inside `concerns`, which says which item.
   */
  relation?: string | null;
};

/**
 * Refuse to answer on a branch.
 *
 * `BranchEntrypoint` is HQ's surface. A branch that exported and answered it
 * would be a second HQ as far as its own callers were concerned — escalations
 * filed into a database that has no HQ console to read them.
 */
function requireHq(env: Env): void {
  if (branchOf(env)) throw new Error('BranchEntrypoint is only live on HQ');
}

/**
 * Is this a branch HQ has actually provisioned — and if so, which licence
 * does it run under?
 *
 * A MISSING TABLE IS A REFUSAL, NOT A PASS. Before migration 258 runs there is
 * no deployment registry, and treating "cannot check" as "allowed" would make
 * the attribution check disappear exactly when the schema is in flux. The
 * escalation is rejected with a reason the caller can act on instead.
 *
 * D206 — it returns the licence uid rather than a boolean, because the kind
 * gate needs exactly that and a second read of the same row would be a second
 * question asked of one fact.
 */
async function deploymentOf(env: Env, code: string): Promise<{ licence_uid: string } | null> {
  return await env.DB.prepare('SELECT licence_uid FROM licence_deployments WHERE code = ?')
    .bind(code).first<{ licence_uid: string }>();
}

/**
 * The kind of licence a provisioned branch runs under (migration 279).
 *
 * FAILS CLOSED, on `deploymentOf`'s rule above and H30's: a white-label row
 * appearing in HQ's brand lane IS the gate failing, so "could not read the
 * kind" must never become "allowed". An unreadable ledger throws, and so does
 * an ORPHAN — a deployment naming a licence HQ's ledger does not hold — which
 * is a registry fault an operator should see, not a pass. A throw reaches the
 * branch as an undelivered escalation with this sentence, which is the honest
 * state: HQ did not record it, and could not say why beyond this.
 */
async function licenceKindOf(env: Env, code: string, licenceUid: string): Promise<string> {
  const row = await env.DB.prepare('SELECT kind FROM territory_licences WHERE uid = ?')
    .bind(licenceUid).first<{ kind: string | null }>();
  if (!row) {
    throw new Error(
      `escalate: ${code}'s deployment names licence ${licenceUid}, which HQ's ledger does not hold, `
      + 'so the kind of licence it runs under cannot be read',
    );
  }
  return String(row.kind ?? '');
}

/**
 * D267 — every provisioned branch's licence kind, in ONE read, keyed by code.
 *
 * FOR THE READER THAT CHECKS THE GATE, NOT FOR THE GATE. `licenceKindOf` above
 * fails closed because it decides whether a row is recorded. This one decides
 * nothing: HQ's content lane asks it whether a row that IS recorded should not
 * have been, so it answers what the ledger holds and never invents a kind.
 *
 *   - THE LEFT JOIN IS THE ORPHAN RULE. A deployment naming a licence the
 *     ledger does not hold comes back with a NULL kind rather than throwing or
 *     vanishing: "unknown" is an answer the lane can state, and one orphan must
 *     not blank every other branch's kind.
 *   - A FAILED STATEMENT THROWS, to the caller. No ledger is not "every kind is
 *     unknown", and the caller is the one that knows how to say "not checked".
 *
 * Read at display time rather than stamped on the row, because nothing changes
 * a licence's kind after it is issued, and `licence_deployments.code` and
 * `.licence_uid` are both UNIQUE (migration 258): one code, one licence, one
 * kind, today and at the time the row was raised.
 */
export async function licenceKindsByCode(env: Env): Promise<Map<string, string | null>> {
  requireHq(env);
  const rows = await env.DB.prepare(
    `SELECT d.code, l.kind
       FROM licence_deployments d
       LEFT JOIN territory_licences l ON l.uid = d.licence_uid`,
  ).all<{ code: string; kind: string | null }>();
  const kinds = new Map<string, string | null>();
  for (const r of rows.results || []) {
    kinds.set(String(r.code), r.kind == null ? null : String(r.kind));
  }
  return kinds;
}

function newUid(): string {
  return `esc_${crypto.randomUUID().replace(/-/g, '').slice(0, 20)}`;
}

/**
 * A branch pushes an item up. Returns the escalation's uid so the branch can
 * show it in its own "To HQ" lane and follow the answer back.
 */
export async function recordEscalation(
  env: Env, callerCode: string, item: EscalationInput,
): Promise<{ uid: string; due_at: string; status: 'open' } | EscalationRefusal | EscalationRelationRefusal | EscalationRequestRefusal> {
  requireHq(env);

  const code = String(callerCode ?? '').trim().toLowerCase();
  if (!BRANCH_CODE_RE.test(code)) {
    throw new Error('escalate: the caller must name a valid branch code');
  }
  const deployment = await deploymentOf(env, code);
  if (!deployment) {
    throw new Error(`escalate: ${code} is not a provisioned branch`);
  }

  const kind = String(item?.kind ?? '').trim().toLowerCase() as EscalationKind;
  if (!(ESCALATION_KINDS as readonly string[]).includes(kind)) {
    throw new Error(`escalate: kind must be one of ${ESCALATION_KINDS.join(', ')}`);
  }
  const subject = String(item?.subject ?? '').trim().slice(0, 300);
  if (!subject) throw new Error('escalate: a subject is required');
  const subjectRef = item?.subject_ref ? String(item.subject_ref).slice(0, 300) : null;

  // D275 — THE RELATION, CHECKED FOR ITS VALUE ONLY. The branch requires one
  // whenever an item is picked; HQ cannot tell a pick from a label, so it does
  // not require it — a NULL relation beside a `subject_ref` is what a branch
  // built before migration 296 sends, and what a retry of such a row sends, and
  // it is recorded as NULL: not recorded, never guessed. What HQ does refuse is
  // a value that could not be stored honestly: an unknown one, one on a kind
  // other than content, or one with no item named. Each is a refusal object,
  // before the ledger is read and before anything is inserted.
  const relation = parseRelation(item?.relation);
  if (relation === null) {
    return { refused: 'bad_relation', kind, reason: BAD_RELATION };
  }
  if (relation !== undefined && kind !== CONCERN_KIND) {
    return { refused: 'relation_not_for_kind', kind, reason: RELATION_NOT_FOR_KIND };
  }
  if (relation !== undefined && !subjectRef) {
    return { refused: 'relation_needs_item', kind, reason: RELATION_NEEDS_ITEM };
  }

  // D206 — THE KIND GATE, AT THE DOOR THAT RECORDS. The branch refuses a
  // hidden kind before it calls, but a branch's copy can be stale or missing,
  // and it is HQ's ledger that knows which licence this branch runs under — so
  // HQ checks too, and nothing is inserted when it refuses. A refusal is
  // RETURNED, not thrown: a throw reaches the branch as "HQ did not accept the
  // escalation", which the branch stores as `undelivered` and which reads as
  // retryable. A refusal is a decision, and retrying it would be refused again.
  if (KIND_GATED_ESCALATIONS.includes(kind)) {
    const gate = escalationKindsFor(await licenceKindOf(env, code, deployment.licence_uid));
    const hidden = gate.hidden.find((h) => h.kind === kind);
    if (hidden) {
      return { refused: 'kind_not_available', kind, licence_kind: gate.licence_kind, reason: hidden.reason };
    }
  }

  // D799 — THE REQUEST, CHECKED AGAIN AT THE DOOR THAT RECORDS. A branch
  // sends a request kind's fields inside `detail` (`encodeRequestDetail`); HQ
  // reads them back and applies the same rule the branch did, because the
  // branch's copy of the rule can be older than HQ's. A kind D799 added needs
  // its request here too; an older `seat_increase` sent as text is accepted
  // as text. A non-renewal's notice date is set here, on the day HQ records it.
  let detail = item?.detail ? String(item.detail).slice(0, 4000) : null;
  const decoded = decodeRequestDetail(detail);
  if (decoded.request && !isRequestKind(kind)) {
    const parsed = parseRequest(kind, decoded.request);
    if (!parsed.ok) return { refused: parsed.error, kind, reason: parsed.message };
  }
  if (isRequestKind(kind)) {
    const parsed = parseRequest(kind, decoded.request ?? undefined);
    if (!parsed.ok) return { refused: parsed.error, kind, reason: parsed.message };
    let request = parsed.request;
    // D983 — A PROGRAM REQUEST, checked against HQ's grants for the licence
    // this branch runs under, inside the same open-request cap as HQ's lane.
    if (request && isProgramRequestKind(kind)) {
      const note = parseNoteFor(kind, decoded.note);
      if (!note.ok) return { refused: note.error, kind, reason: note.message };
      if (await openProgramRequestsFromBranch(env, code) >= LICENCE_REQUESTS_OPEN_MAX) {
        return { refused: 'too_many_open', kind, reason: LICENCE_REQUEST_REFUSALS.too_many_open };
      }
      const licence = await env.DB.prepare('SELECT id FROM territory_licences WHERE uid = ?')
        .bind(deployment.licence_uid).first<{ id: number }>();
      const checked = await checkProgramRequest(env, licence?.id ?? null, kind, request,
        await openFromBranch(env, code, kind, request));
      if (!checked.ok) return { refused: checked.error, kind, reason: checked.message };
      request = checked.request;
    }
    if (request) detail = encodeRequestDetail(withNoticeDate(kind, request)!, decoded.request ? decoded.note : detail);
  }

  const uid = newUid();
  // The due date, not a band: a band stored at write time is wrong an hour
  // later, which is the whole reason migration 259 stores this column.
  const dueAt = new Date(Date.now() + SLA_HOURS[kind] * 3600_000).toISOString();
  const raisedBy = item?.raised_by_name ? String(item.raised_by_name).slice(0, 200) : null;
  const raisedById = Number.isFinite(Number(item?.raised_by_branch_user_id))
    ? Number(item.raised_by_branch_user_id) : null;

  // D243 — THE KEY IS THE BRANCH'S, AND A REPEAT IS THE SAME ROW. Absent on a
  // caller that predates the key: that insert is the old statement, so an old
  // branch still records. Present, the partial unique index makes the second
  // insert change nothing, and the uid already stored is what comes back.
  const raiseKey = String(item?.raise_key ?? '').trim().slice(0, 80);
  if (/^[A-Za-z0-9_-]{8,80}$/.test(raiseKey)) {
    const inserted = await env.DB.prepare(
      `INSERT INTO hq_escalations
         (uid, branch_code, kind, subject, subject_ref, detail,
          raised_by_name, raised_by_branch_user_id, status, due_at, raise_key, relation)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?, ?)
       ON CONFLICT(branch_code, raise_key) WHERE raise_key IS NOT NULL DO NOTHING`,
    ).bind(uid, code, kind, subject, subjectRef, detail, raisedBy, raisedById, dueAt, raiseKey, relation ?? null).run();
    const changes = Number((inserted as { meta?: { changes?: number } })?.meta?.changes ?? 0);
    if (changes === 0) {
      const existing = await env.DB.prepare(
        `SELECT uid, due_at FROM hq_escalations WHERE branch_code = ? AND raise_key = ?`,
      ).bind(code, raiseKey).first<{ uid: string; due_at: string }>();
      if (!existing) throw new Error('escalate: the raise key matched no row and recorded none');
      return { uid: existing.uid, due_at: existing.due_at, status: 'open' };
    }
    return { uid, due_at: dueAt, status: 'open' };
  }

  await env.DB.prepare(
    `INSERT INTO hq_escalations
       (uid, branch_code, kind, subject, subject_ref, detail,
        raised_by_name, raised_by_branch_user_id, status, due_at, relation)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?)`,
  ).bind(uid, code, kind, subject, subjectRef, detail, raisedBy, raisedById, dueAt, relation ?? null).run();

  return { uid, due_at: dueAt, status: 'open' };
}

export type EscalationRow = {
  uid: string; branch_code: string; kind: string; subject: string; subject_ref: string | null;
  detail: string | null; raised_by_name: string | null; status: string; due_at: string | null;
  created_at: string; answer: string | null; answered_at: string | null;
  /** D275 — `localises`, `changes`, or null: not recorded (every row before migration 296). */
  relation: string | null;
};

/**
 * The SLA band S3 and H1 both draw, derived on READ so it stays true. The
 * window and the boundary are `services/slaWindow.ts`'s, the ones a ticket's
 * band uses (D459); `windowHours` defaults to the widest window.
 */
export function slaBand(dueAt: string | null, now = Date.now(), windowHours = SLA_DUE_SOON_HOURS): 'ok' | 'due_soon' | 'past' {
  if (!dueAt) return 'ok';
  const due = Date.parse(dueAt);
  if (!Number.isFinite(due)) return 'ok';
  return bandForRemaining((due - now) / 3600_000, windowHours);
}

/**
 * An escalation's band, with the window its kind's limit gives (D459): a
 * 24-hour moderation escalation is due soon for its last 12 hours, not from the
 * moment it is raised. An unknown kind takes the widest window.
 */
export function escalationSlaBand(row: { due_at: string | null; kind: string }, now = Date.now()): 'ok' | 'due_soon' | 'past' {
  const limit = SLA_HOURS[row.kind as EscalationKind];
  return slaBand(row.due_at, now, limit ? dueSoonWindowHours(limit) : SLA_DUE_SOON_HOURS);
}

export type OpenEscalation = EscalationRow & { sla: 'ok' | 'due_soon' | 'past' };

/**
 * How many open escalations one read will count before it stops calling its
 * count a total (D204).
 *
 * Past it the read is still useful — it is ordered oldest first, so the oldest
 * items and their ages are exact — but the count is not, and a count that was
 * cut is never shown as the total (D131). `complete: false` is how a caller
 * learns that, rather than reading the length of a truncated list.
 */
export const OPEN_ESCALATION_CEILING = 2000;

/**
 * Every open escalation, oldest first — THE one statement that says what "open"
 * means for an escalation (D204).
 *
 * TWO CALLERS, ONE READ. HQ Home lists the oldest few; HQ Support counts them,
 * bands them by SLA and attributes them to a branch. Both used to be possible
 * only by writing a second `WHERE status = 'open'`, and two statements for one
 * question is how a digest and a desk come to disagree about what is waiting.
 * So the list and the count are one measurement: whoever needs the count reads
 * `items.length` of a COMPLETE summary, and a summary cut at the ceiling says so.
 *
 * Oldest first: the canvas orders queue pressure by age, not by count, on both
 * tiers. `id` breaks ties because `created_at` is `datetime('now')`, one-second
 * resolution, and two escalations raised in one second must not swap places
 * between reads.
 */
export async function openEscalationSummary(
  env: Env, now = Date.now(),
): Promise<{ items: OpenEscalation[]; complete: boolean }> {
  const rows = await env.DB.prepare(
    `SELECT uid, branch_code, kind, subject, subject_ref, detail, raised_by_name,
            status, due_at, created_at, answer, answered_at, relation
       FROM hq_escalations
      WHERE status = 'open'
      ORDER BY created_at ASC, id ASC
      LIMIT ?`,
  ).bind(OPEN_ESCALATION_CEILING + 1).all<EscalationRow>();
  const all = rows.results || [];
  const complete = all.length <= OPEN_ESCALATION_CEILING;
  const kept = complete ? all : all.slice(0, OPEN_ESCALATION_CEILING);
  return { items: kept.map((r) => ({ ...r, sla: escalationSlaBand(r, now) })), complete };
}

/**
 * What HQ's Home lists under "Escalations awaiting HQ" (H1) — the oldest few of
 * `openEscalationSummary`, never a second statement.
 */
export async function openEscalations(env: Env, limit = 50): Promise<OpenEscalation[]> {
  const cap = Math.max(1, Math.min(200, Number(limit) || 50));
  return (await openEscalationSummary(env)).items.slice(0, cap);
}

/* ------------------------------------------------------------------ *
 * Money-adjacent: the calls that carry a per-deployment secret (D111) *
 * ------------------------------------------------------------------ */

/**
 * Verify the branch's own RPC secret against the hash HQ stores.
 *
 * WHY THESE CALLS NEED MORE THAN A CODE, when escalations do not. The header
 * of this file records that a service binding cannot identify its caller, so
 * `callerCode` is attribution, not authentication: any Worker in the account
 * could claim to be `fr`. For an escalation that is acceptable — the worst
 * case is a spurious item in a queue a person reads. For a USAGE REPORT it is
 * not: the report is the input to a statement, so a false one changes what a
 * subsidiary is billed. The secret is what makes the claim checkable.
 *
 * SHA-256 OF THE SECRET IS WHAT HQ STORES, never the secret. It is generated
 * by `branch-provision.yml`, put on the branch Worker as `RPC_SECRET`, and its
 * hash written into `licence_deployments.rpc_secret_hash` — a read of this
 * table therefore cannot impersonate a branch.
 *
 * A DEPLOYMENT WITH NO HASH REFUSES, and this is the important default. Every
 * branch provisioned before the hash was wired has a NULL there, and treating
 * null as "skip the check" would make the guard disappear on exactly the
 * deployments nobody has audited. The refusal names what to do.
 *
 * THE COMPARISON ITSELF MOVED TO `rpc/secret.ts` (D120) when PR 11 added the
 * reverse leg. The digest, the constant-time compare and the three refusals are
 * one implementation now, shared with `authenticateHq` in `branchOps.ts` —
 * because the part that must not drift between the two directions is not the
 * SHA-256, it is the normalisation and the refusals around it.
 */
export type BranchIdentity = { code: string; licence_uid: string };

/**
 * Resolve and authenticate a branch making a money-adjacent call.
 *
 * Throws rather than returning an error shape, because every caller of this
 * wants the same thing on failure — to not perform the write — and a returned
 * error is one `if` away from being ignored.
 */
export async function authenticateBranch(
  env: Env, callerCode: string, secret: string,
): Promise<BranchIdentity> {
  requireHq(env);
  // LOWERED, DELIBERATELY — and this is the opposite of the rule the DEPLOY
  // route follows, which validates a new code exactly as typed. The difference
  // is what the string is: there, it is a name being chosen, and accepting
  // `FR` would create a branch whose code is not what the operator wrote.
  // Here it is an identifier being presented, and the deployment it resolves
  // to is the same one either way — `FR` reaches `fr` and must still present
  // `fr`'s own secret, so the normalisation cannot reach a branch the caller
  // could not already reach.
  const code = String(callerCode ?? '').trim().toLowerCase();
  if (!BRANCH_CODE_RE.test(code)) throw new Error('rpc: the caller must name a valid branch code');

  const dep = await env.DB.prepare(
    'SELECT code, licence_uid, rpc_secret_hash FROM licence_deployments WHERE code = ?',
  ).bind(code).first<{ code: string; licence_uid: string; rpc_secret_hash: string | null }>();
  if (!dep) throw new Error(`rpc: ${code} is not a provisioned branch`);

  const verdict = await verifySecret(secret, dep.rpc_secret_hash);
  if (verdict === 'no_hash') {
    throw new Error(
      `rpc: ${code} has no rpc_secret_hash on file, so a money-adjacent call from it cannot be `
      + 'verified. Re-run branch-provision.yml for this code, or set the hash from the secret '
      + 'the provisioning run generated.',
    );
  }
  if (verdict === 'no_secret') throw new Error(`rpc: ${code} presented no secret`);
  if (verdict !== 'ok') throw new Error(`rpc: ${code} presented the wrong secret`);
  return { code: dep.code, licence_uid: dep.licence_uid };
}

/**
 * A branch pulls its own licence terms from HQ's ledger.
 *
 * WHY A BRANCH WOULD PULL WHEN HQ ALSO PUSHES. The push is how a change
 * propagates; the pull is how a freshly provisioned branch gets its first copy
 * without waiting for HQ to notice it exists. Both write the same row through
 * `applyLicenceCopy`, so there is one shape and one `pushed_at` rule.
 *
 * D206 — AND ONE ASSEMBLER. This used to build its record from its own column
 * list, and the two emitters drifted: the pull never carried migration 265's
 * five fields, listed territories in join order, and sent `template_version:
 * null` under a comment saying HQ holds no template version — the contract
 * ledger does, and the push already read it from there. It now reads the row
 * whole and hands it to `assembleLicenceRecord`, the function the push uses, so
 * the two cannot send different records again. A test asserts they are equal.
 *
 * D244 — AUTHENTICATED BEFORE IT READS ANYTHING, which is why it lives in this
 * section now. What it returns is a licence's fees, revenue share, token split
 * and signatory, and a service binding cannot say who called it, so until D244
 * any Worker in the account that named a code received that branch's terms. It
 * now takes the branch's per-deployment secret and runs `authenticateBranch`
 * first, exactly as `reportUsage` does: a malformed or unprovisioned code, a
 * deployment with no hash on file, and a missing or wrong secret all throw
 * before the licence row is read. It had no caller when this changed, so
 * nothing that worked stopped working; its first caller, the branch's
 * `pullLicenceCopy` (routes/licence.ts), arrived in the same PR and sends
 * `RPC_SECRET`. A deployment whose licence row has gone still answers
 * `no_licence_for_branch` — that is a fact about HQ's ledger, not a refusal of
 * the caller.
 */
export async function licenceForBranch(
  env: Env, callerCode: string, secret: string,
): Promise<Record<string, unknown> | { error: 'no_licence_for_branch' }> {
  const who = await authenticateBranch(env, callerCode, secret);

  const row = await env.DB.prepare('SELECT * FROM territory_licences WHERE uid = ?')
    .bind(who.licence_uid).first<Record<string, unknown>>();
  if (!row) return { error: 'no_licence_for_branch' };

  // Stamped by HQ at the moment it asserts the content — the branch stores
  // this verbatim rather than the moment its own write lands.
  // #4686 — numbered like a push, so a pulled copy cannot be mistaken for the
  // same revision as a push carrying older content (the branch applies an equal
  // revision again). Null when HQ has no revision store; the copy then goes
  // unnumbered and the branch orders it by `pushed_at`, as before.
  const revision = await allocateRevision(env, Number(row.id));
  return assembleLicenceRecord(env, row, new Date().toISOString(), revision);
}

export type UsageFigure = {
  stream: string;
  gross_cents: number | null;
  currency?: string;
  is_estimate?: boolean;
  estimate_basis?: string;
  available?: boolean;
  reason?: string;
  /**
   * D5947 — what the branch says about the figure: `complete`, `incomplete`,
   * `not_recorded`, `not_available` or `unreadable` (`StreamState`, rpc/branchOps.ts).
   * A build before D5947 sends none, and HQ stores NULL.
   */
  state?: string;
  /** D5947 — what the figure was read from on the branch, or `none`. */
  source?: string;
  /** D5947 — when the branch read that source (ISO). `reported_at` stays HQ's stamp of the report. */
  source_as_of?: string;
};

/** D5947 — the states a stored figure may carry. Only the first two may carry an amount. */
export const USAGE_FIGURE_STATES: readonly string[] = Object.freeze([
  'complete', 'incomplete', 'not_recorded', 'not_available', 'unreadable',
]);
const FIGURE_STATES_WITH_AMOUNT = new Set(['complete', 'incomplete']);

/** D5947 — an ISO instant, normalised, or null for anything that does not parse. */
function isoOrNull(v: unknown): string | null {
  if (typeof v !== 'string' || !v.trim()) return null;
  const t = Date.parse(v);
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
}

/** D5947 — a short stored text, trimmed and capped, or null when empty. */
function textOrNull(v: unknown, max: number): string | null {
  const t = typeof v === 'string' ? v.trim() : '';
  return t ? t.slice(0, max) : null;
}

/**
 * D9748 — one licence's AI figures for one currency, as a branch reports them (`AiReportLine`,
 * services/aiLicenceAttribution.ts). Figures are millionths of `currency`; a figure the branch did not measure is null.
 * It names no licence: HQ files it under the authenticated caller's.
 */
export type AiUsageLine = {
  currency: string;
  runs: number | null;
  runs_not_recorded: number | null;
  included_micro: number | null;
  billed_micro: number | null;
  cost_micro: number | null;
  margin_micro: number | null;
  state: string;
  reason?: string | null;
};

/**
 * D9748 — the period's AI section of a usage report. `unreadable` means the branch could not read its AI store, and
 * HQ keeps what it holds; any other state replaces the licence's rows for the period with `lines`.
 */
export type AiUsageReport = {
  state: string;
  reason?: string | null;
  source: string;
  source_as_of: string;
  attribution_started_at: string | null;
  unattributed_runs: number | null;
  pre_migration_runs: number | null;
  lines: AiUsageLine[];
};

/** D9748 — at most this many currency lines per report: the AI store records one currency today. */
export const AI_REPORT_MAX_LINES = 8;
export const AI_REPORT_STATES: readonly string[] = Object.freeze(['complete', 'incomplete', 'not_recorded', 'unreadable']);
const AI_LINE_STATES = new Set(['complete', 'incomplete', 'not_recorded']);
const CURRENCY_RE = /^[A-Z]{3}$/;

/** A whole number in the safe range (negative only when `signed`), or null for anything else: never a 0 for a missing value. */
function wholeOrNull(v: unknown, signed = false): number | null {
  if (v === null || v === undefined || typeof v === 'boolean' || v === '') return null;
  const n = Number(v);
  if (!Number.isSafeInteger(n) || (!signed && n < 0)) return null;
  return n;
}

type StoredAiLine = {
  currency: string; runs: number | null; runs_not_recorded: number | null; included_micro: number | null;
  billed_micro: number | null; cost_micro: number | null; margin_micro: number | null; state: string; reason: string | null;
};

/**
 * D9748 — the AI section checked before anything is written, so a malformed one refuses the report as a bad period
 * does. Shape faults throw: not an object, an unknown state, lines that are not a list, more than
 * `AI_REPORT_MAX_LINES`, a currency that is not three capital letters, or one currency twice. A value that is not a
 * whole number reads null, never 0; a `not_recorded` line keeps no figure; margin is kept only beside a billed and a
 * cost.
 */
export function validateAiReport(ai: unknown): { state: string; lines: StoredAiLine[]; meta: {
  reason: string | null; source: string | null; source_as_of: string | null; attribution_started_at: string | null;
  unattributed_runs: number | null; pre_migration_runs: number | null;
} } {
  if (!ai || typeof ai !== 'object' || Array.isArray(ai)) throw new Error('rpc: the AI report is not an object');
  const a = ai as Record<string, unknown>;
  const state = typeof a.state === 'string' ? a.state : '';
  if (!AI_REPORT_STATES.includes(state)) throw new Error(`rpc: ${JSON.stringify(a.state)} is not an AI report state`);
  if (!Array.isArray(a.lines)) throw new Error('rpc: the AI report carries no list of lines');
  if (a.lines.length > AI_REPORT_MAX_LINES) throw new Error(`rpc: the AI report carries more than ${AI_REPORT_MAX_LINES} lines`);
  const seen = new Set<string>();
  const lines = a.lines.map((raw): StoredAiLine => {
    const l = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
    const currency = typeof l.currency === 'string' ? l.currency.trim().toUpperCase() : '';
    if (!CURRENCY_RE.test(currency)) throw new Error(`rpc: ${JSON.stringify(l.currency)} is not a currency`);
    if (seen.has(currency)) throw new Error(`rpc: the AI report names ${currency} twice`);
    seen.add(currency);
    const lineState = typeof l.state === 'string' && AI_LINE_STATES.has(l.state) ? l.state : null;
    if (!lineState) throw new Error(`rpc: ${JSON.stringify(l.state)} is not an AI line state`);
    const measured = lineState !== 'not_recorded';
    const billed = measured ? wholeOrNull(l.billed_micro) : null;
    const cost = measured ? wholeOrNull(l.cost_micro) : null;
    // A line that says it measured, and carries no figure, measured nothing; one figure of two is not complete.
    const stored = billed === null && cost === null ? 'not_recorded'
      : (billed === null || cost === null) && lineState === 'complete' ? 'incomplete' : lineState;
    return {
      currency, state: stored, reason: textOrNull(l.reason, 600),
      runs: wholeOrNull(l.runs), runs_not_recorded: wholeOrNull(l.runs_not_recorded), included_micro: wholeOrNull(l.included_micro),
      billed_micro: billed, cost_micro: cost,
      margin_micro: billed === null || cost === null ? null : wholeOrNull(l.margin_micro, true),
    };
  });
  return {
    state, lines,
    meta: {
      reason: textOrNull(a.reason, 600), source: textOrNull(a.source, 60), source_as_of: isoOrNull(a.source_as_of),
      attribution_started_at: textOrNull(a.attribution_started_at, 40),
      unattributed_runs: wholeOrNull(a.unattributed_runs), pre_migration_runs: wholeOrNull(a.pre_migration_runs),
    },
  };
}

/**
 * A branch reports what it billed in a period (D.8).
 *
 * A RE-REPORT REPLACES, rather than adding a second row: a branch correcting
 * itself is a correction, not a second quarter's trading, and the UNIQUE index
 * on (licence, period, stream) is what makes that structural instead of
 * remembered. `reported_at` is the BRANCH's own stamp, so a statement built
 * from a three-week-old report shows the age of its evidence.
 *
 * A FIGURE THE BRANCH COULD NOT MEASURE IS STORED AS NULL, NOT 0. A branch
 * measures subscriptions only from its own financial ledger (D5947), which is
 * empty while it receives no Stripe webhooks, so this is the normal case and
 * not an edge one. A zero there would make a statement drawn from it read as a
 * complete quarter that earned less. A figure whose state is neither
 * `complete` nor `incomplete` is stored NULL whatever number came with it.
 *
 * D5947: each row also keeps the branch's `state` and `reason`, the `source`
 * it read, and `source_as_of`, when it read it. The currency is the figure's
 * own, as sent; nothing here converts or sums one.
 *
 * D9748: `ai`, when sent, is the period's AI billed, cost and margin for the
 * caller's licence, per currency (`subsidiary_ai_reports`). It is checked
 * before anything is written (`validateAiReport`) and filed under the
 * authenticated licence only: the report names none. A re-report deletes that
 * licence's rows for the period and inserts the new ones in one batch, so no
 * other licence's rows and no other period are touched. An `unreadable` AI
 * section keeps what HQ holds, so a branch's failed read never erases a good
 * report. A build before D9748 sends no `ai`, and HQ's AI rows are left alone.
 */
export async function reportUsage(
  env: Env, callerCode: string, secret: string,
  period: string, figures: UsageFigure[], ai?: AiUsageReport,
): Promise<{ ok: true; period: string; streams: number; ai_lines?: number; ai_kept?: true }> {
  const who = await authenticateBranch(env, callerCode, secret);
  const p = String(period ?? '').trim();
  if (!PERIOD_RE.test(p)) throw new Error(`rpc: ${JSON.stringify(p)} is not a period (YYYY-Qn)`);
  const aiReport = ai === undefined || ai === null ? null : validateAiReport(ai);

  const now = new Date().toISOString();
  const rows = (figures || []).filter((f) => f && typeof f.stream === 'string' && f.stream.trim());
  for (const f of rows) {
    // A value that is not a finite number is as unmeasured as a null one, so
    // it is stored as NULL too. `Number(x) || 0` used to turn it into a zero,
    // which is the one reading this function exists to refuse.
    const state = typeof f.state === 'string' && USAGE_FIGURE_STATES.includes(f.state) ? f.state : null;
    const n = f.available === false || f.gross_cents === null || f.gross_cents === undefined
      || (state !== null && !FIGURE_STATES_WITH_AMOUNT.has(state))
      ? NaN
      : Number(f.gross_cents);
    const gross = Number.isFinite(n) ? Math.trunc(n) : null;
    await env.DB.prepare(
      `INSERT INTO subsidiary_usage_reports
         (licence_uid, branch_code, period, stream, gross_cents, currency,
          is_estimate, estimate_basis, reported_at, state, reason, source, source_as_of)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)
       ON CONFLICT(licence_uid, period, stream) DO UPDATE SET
         gross_cents = excluded.gross_cents, currency = excluded.currency,
         is_estimate = excluded.is_estimate, estimate_basis = excluded.estimate_basis,
         reported_at = excluded.reported_at, state = excluded.state, reason = excluded.reason,
         source = excluded.source, source_as_of = excluded.source_as_of`,
    ).bind(
      who.licence_uid, who.code, p, String(f.stream).trim().slice(0, 40),
      gross, String(f.currency || 'EUR').toUpperCase().slice(0, 3),
      f.is_estimate ? 1 : 0, f.estimate_basis ? String(f.estimate_basis).slice(0, 300) : null,
      now, state, textOrNull(f.reason, 600), textOrNull(f.source, 60), isoOrNull(f.source_as_of),
    ).run();
  }
  if (!aiReport) return { ok: true, period: p, streams: rows.length };
  if (aiReport.state === 'unreadable') return { ok: true, period: p, streams: rows.length, ai_kept: true };

  const m = aiReport.meta;
  await env.DB.batch([
    env.DB.prepare('DELETE FROM subsidiary_ai_reports WHERE licence_uid = ? AND period = ?').bind(who.licence_uid, p),
    ...aiReport.lines.map((l) => env.DB.prepare(
      `INSERT INTO subsidiary_ai_reports
         (licence_uid, branch_code, period, currency, runs, runs_not_recorded, included_micro, billed_micro, cost_micro,
          margin_micro, state, reason, unattributed_runs, pre_migration_runs, attribution_started_at, source, source_as_of,
          reported_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    ).bind(
      who.licence_uid, who.code, p, l.currency, l.runs, l.runs_not_recorded, l.included_micro, l.billed_micro,
      l.cost_micro, l.margin_micro, l.state, l.reason ?? m.reason, m.unattributed_runs, m.pre_migration_runs,
      m.attribution_started_at, m.source, m.source_as_of, now,
    )),
  ]);
  return { ok: true, period: p, streams: rows.length, ai_lines: aiReport.lines.length };
}

/**
 * D5949 (#5949): a branch reports what it has issued and spent against its
 * promo ceiling. Authenticated like `reportUsage`, before any read or write.
 *
 * The report is always RECORDED (`licence_promo_issued_reports`, one row per
 * licence, the newest by the branch's own time). It is WRITTEN into HQ's
 * ceiling row only when HQ has a ceiling for that licence and period in that
 * currency. Otherwise it is filed as `no_ceiling` or `currency_mismatch`: a
 * figure is never written into another period's or another currency's row.
 * An older report than the one already held changes nothing.
 */
export async function reportPromoIssued(
  env: Env, callerCode: string, secret: string, report: PromoIssuedReport, now: Date = new Date(),
): Promise<{ ok: true; outcome: PromoIssuedOutcome; written: boolean }> {
  const who = await authenticateBranch(env, callerCode, secret);
  const r = (report && typeof report === 'object' ? report : {}) as Record<string, unknown>;
  const keys = ['period', 'currency', 'issued_cents', 'spent_cents', 'reported_at'];
  const period = String(r.period ?? '');
  const currency = String(r.currency ?? '');
  const issued = r.issued_cents;
  const spent = r.spent_cents;
  const at = String(r.reported_at ?? '');
  const atMs = Date.parse(at);
  if (Object.keys(r).length !== keys.length || !keys.every((k) => Object.hasOwn(r, k))
    || !PERIOD_RE.test(period) || !/^[A-Z]{3}$/.test(currency)
    || typeof issued !== 'number' || !Number.isSafeInteger(issued) || issued < 0
    || typeof spent !== 'number' || !Number.isSafeInteger(spent) || spent < 0 || spent > issued
    || !Number.isFinite(atMs) || new Date(atMs).toISOString() !== at || atMs > now.getTime() + 300_000) {
    throw new Error('rpc: promo issued report is not one HQ reads');
  }
  const ceiling = await env.DB.prepare(
    'SELECT upper(currency) AS currency FROM licence_promo_ceilings WHERE licence_uid = ? AND period = ?',
  ).bind(who.licence_uid, period).first<{ currency: string }>();
  const outcome: PromoIssuedOutcome = !ceiling ? 'no_ceiling' : ceiling.currency !== currency ? 'currency_mismatch' : 'written';
  const received = now.toISOString();
  const statements = [
    env.DB.prepare(
      `INSERT INTO licence_promo_issued_reports
         (licence_uid, branch_code, period, currency, issued_cents, spent_cents, reported_at, received_at, outcome)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(licence_uid) DO UPDATE SET branch_code = excluded.branch_code, period = excluded.period,
         currency = excluded.currency, issued_cents = excluded.issued_cents, spent_cents = excluded.spent_cents,
         reported_at = excluded.reported_at, received_at = excluded.received_at, outcome = excluded.outcome
       WHERE excluded.reported_at > licence_promo_issued_reports.reported_at`,
    ).bind(who.licence_uid, who.code, period, currency, issued, spent, at, received, outcome),
  ];
  if (outcome === 'written') {
    statements.push(env.DB.prepare(
      `UPDATE licence_promo_ceilings
          SET issued_cents = ?, spent_cents = ?, issued_currency = ?, issued_reported_at = ?, updated_at = ?
        WHERE licence_uid = ? AND period = ? AND upper(currency) = ?
          AND (issued_reported_at IS NULL OR issued_reported_at < ?)`,
    ).bind(issued, spent, currency, at, received, who.licence_uid, period, currency, at));
  }
  const results = await env.DB.batch(statements);
  const written = outcome === 'written' && Number(results[1]?.meta?.changes ?? 0) > 0;
  return { ok: true, outcome, written };
}

/* ------------------------------------------------------------------ *
 * HQ answers an escalation (D112)                                     *
 * ------------------------------------------------------------------ */

/** What a branch's own lane needs back, beyond what `recordEscalation` returned. */
export type EscalationAnswer = {
  hq_uid: string;
  answer: string;
  answered_by_name: string;
  answered_at: string;
  status: string;
  pushed_at: string;
};

/**
 * The table's vocabulary. `open` is the write-time default. `withdrawn` is
 * the branch taking its own request back. GET filters on this list. HQ's
 * own decisions are `HQ_DECISION_STATUSES`.
 */
export const ESCALATION_STATUSES = ['open', 'answered', 'declined', 'withdrawn'] as const;
export type EscalationStatus = (typeof ESCALATION_STATUSES)[number];

/** What HQ may store as its own decision. Not `open`, and not `withdrawn`. */
export const HQ_DECISION_STATUSES = ['answered', 'declined'] as const;

/**
 * Record HQ's decision on one escalation.
 *
 * WHY A DECISION AND NOT A MESSAGE. `hq_escalations` carries one `answer` with
 * one author and one time (migration 259). That is the decision half of what
 * the canvas draws and not the conversation half, and this function does not
 * pretend otherwise: a second answer REPLACES the first rather than appending,
 * because two decisions in one column is not a thread, it is a lost decision.
 * A real thread is a messages table and is its own feature.
 *
 * AN ANSWER REQUIRES TEXT even when the decision is "declined". The subsidiary
 * canvas draws the answer as something a branch admin reads and acts on; a
 * status change with nothing written is a refusal with no reason, arriving on
 * the screen of the person least able to find out why.
 *
 * DOES NOT PUSH. The push is the caller's, because whether the branch received
 * the decision is a different fact from whether HQ made it, and the route
 * reports them separately (the D111 promo-ceiling precedent).
 */
export async function answerEscalation(
  env: Env,
  uid: string,
  input: { answer: string; status?: string; answered_by_user_id: number; answered_by_name: string },
): Promise<{ row: EscalationRow; answer: Omit<EscalationAnswer, 'pushed_at'> }> {
  requireHq(env);

  const id = String(uid ?? '').trim().slice(0, 80);
  if (!id) throw new Error('answerEscalation: an escalation uid is required');

  const answer = String(input?.answer ?? '').trim().slice(0, 4000);
  if (!answer) {
    throw new Error(
      'answerEscalation: a decision needs its reason. A status change with nothing written '
      + 'reaches the branch as a refusal it cannot act on.',
    );
  }

  const status = String(input?.status ?? 'answered').trim().toLowerCase();
  // Checked before the decision list so this sentence stays the refusal.
  if (status === 'open') {
    throw new Error('answerEscalation: an answered escalation cannot stay open');
  }
  if (!(HQ_DECISION_STATUSES as readonly string[]).includes(status)) {
    throw new Error(`answerEscalation: status must be one of ${HQ_DECISION_STATUSES.join(', ')}`);
  }

  const name = String(input?.answered_by_name ?? '').trim().slice(0, 200);
  const now = new Date().toISOString();

  const row = await env.DB.prepare(
    `UPDATE hq_escalations
        SET answer = ?, answered_by_user_id = ?, answered_by_name = ?, answered_at = ?, status = ?, updated_at = ?,
            push_ok = NULL, push_reason = NULL, push_at = NULL
      WHERE uid = ?
      RETURNING uid, branch_code, kind, subject, subject_ref, detail, raised_by_name,
                status, due_at, created_at, answer, answered_at, answered_by_name, relation`,
  ).bind(answer, Number(input.answered_by_user_id) || null, name || null, now, status, now, id)
    .first<EscalationRow & { answered_by_name: string | null }>();
  if (!row) throw new Error(`answerEscalation: ${id} is not an escalation`);

  return {
    row,
    answer: { hq_uid: id, answer, answered_by_name: name, answered_at: now, status },
  };
}

/**
 * The escalation board, filtered — H1 lists what is open, H6 lists content.
 *
 * `openEscalations` above stays as it is: H1's zone asks a narrower question
 * ("what is awaiting HQ") and a caller that had to pass `status: 'open'` to get
 * the same list would be one forgotten argument away from showing answered
 * items as a backlog.
 */
export async function listEscalations(
  env: Env,
  filter: { status?: string; kind?: string; limit?: number } = {},
): Promise<{ items: Array<EscalationRow & { sla: 'ok' | 'due_soon' | 'past' }>; complete: boolean }> {
  requireHq(env);
  const cap = Math.max(1, Math.min(200, Number(filter.limit) || 50));
  // One past the ceiling. If it comes back, the list was cut and the extra
  // row is not returned, so a caller cannot print the cap as the count.

  // FOUR LITERAL STATEMENTS RATHER THAN AN ASSEMBLED `WHERE`. The same rule
  // D111's PATCH handler follows and for the same reason: a `${…}` inside
  // `DB.prepare` lands in the query TEXT, where no binding protects it. The
  // filter space here is small enough to enumerate, so it is enumerated.
  const status = filter.status ? String(filter.status).trim().toLowerCase() : '';
  const kind = filter.kind ? String(filter.kind).trim().toLowerCase() : '';

  // AND THE COLUMN LIST IS REPEATED RATHER THAN HOISTED. A first draft put it
  // in a `COLS` const and interpolated it, which `check-sql-prepare` refused —
  // correctly, because the guard's rule is that NO `${…}` reaches the query
  // text, not that the value happens to be safe today. A hoisted fragment is
  // one refactor away from carrying a caller's string, so the four statements
  // are four statements.
  let rows: { results?: EscalationRow[] };
  if (status && kind) {
    rows = await env.DB.prepare(
      `SELECT uid, branch_code, kind, subject, subject_ref, detail, raised_by_name,
              status, due_at, created_at, answer, answered_at, relation
         FROM hq_escalations WHERE status = ? AND kind = ?
        ORDER BY created_at ASC LIMIT ?`,
    ).bind(status, kind, cap + 1).all<EscalationRow>();
  } else if (kind) {
    rows = await env.DB.prepare(
      `SELECT uid, branch_code, kind, subject, subject_ref, detail, raised_by_name,
              status, due_at, created_at, answer, answered_at, relation
         FROM hq_escalations WHERE kind = ?
        ORDER BY created_at ASC LIMIT ?`,
    ).bind(kind, cap + 1).all<EscalationRow>();
  } else if (status) {
    rows = await env.DB.prepare(
      `SELECT uid, branch_code, kind, subject, subject_ref, detail, raised_by_name,
              status, due_at, created_at, answer, answered_at, relation
         FROM hq_escalations WHERE status = ?
        ORDER BY created_at ASC LIMIT ?`,
    ).bind(status, cap + 1).all<EscalationRow>();
  } else {
    rows = await env.DB.prepare(
      `SELECT uid, branch_code, kind, subject, subject_ref, detail, raised_by_name,
              status, due_at, created_at, answer, answered_at, relation
         FROM hq_escalations
        ORDER BY created_at ASC LIMIT ?`,
    ).bind(cap + 1).all<EscalationRow>();
  }

  const now = Date.now();
  const all = (rows.results || []).map((r) => ({ ...r, sla: escalationSlaBand(r, now) }));
  const complete = all.length <= cap;
  return { items: complete ? all : all.slice(0, cap), complete };
}

/* ------------------------------------------------------------------ *
 * D799 — the Administrator's requests on HQ's own tier                *
 * ------------------------------------------------------------------ */

/**
 * The `branch_code` an HQ-tier request is stored under. No branch is deployed
 * (D286), so an Administrator's licence is on HQ's own database and there is
 * no branch to raise from; the request is written here directly. `hq` is not
 * a branch code a deployment can take, so these rows can never be mistaken
 * for one branch's, and HQ's console tells them apart by it.
 */
export const HQ_TIER_CODE = 'hq';

/** How many open requests one licence may hold at once. */
export const LICENCE_REQUESTS_OPEN_MAX = 20;

export const LICENCE_REQUEST_REFUSALS = {
  bad_kind: `kind must be one of ${ESCALATION_KINDS.join(', ')}.`,
  subject_required: 'A request needs a subject. It lands on a queue somebody at HQ reads.',
  subject_ref_not_accepted:
    'A request is filed against your licence, so it names nothing else. Put what it concerns in the subject.',
  concerns_not_for_lane:
    'Naming an item from a list is the branch lane\'s. Put what this concerns in the subject.',
  detail_too_long: 'The note is at most 4000 characters.',
  too_many_open:
    `This licence already has ${LICENCE_REQUESTS_OPEN_MAX} requests open. HQ answers each within its response time; `
    + 'add to an open one rather than raising another.',
} as const;

export type LicenceRequestRow = {
  uid: string; kind: string; subject: string; subject_ref: string | null; detail: string | null;
  raised_by_name: string | null; raised_by_branch_user_id: number | null; status: string;
  due_at: string | null; created_at: string; answer: string | null; answered_by_name: string | null;
  answered_at: string | null;
};

/**
 * Record an Administrator's request on HQ's tier. The caller has settled who
 * this is and which licence they administer (`licence_admins`); this checks
 * the request and writes the one row.
 *
 * NOT GATED ON THE LICENCE'S STATUS, for the reason the branch lane is not
 * (D107, D112): a suspended licence's way out is a request to HQ, and gating
 * this would lock that door. A kind the licence HIDES is refused with its
 * reason (D206), and nothing is written.
 *
 * THE RAISER IS AN HQ USER. On this tier `raised_by_branch_user_id` holds the
 * HQ user's own id — the column's name is migration 259's, from when only a
 * branch raised — and it is the id HQ's answer notifies (`notifyRequestAnswer`).
 */
export async function recordLicenceRequest(
  env: Env,
  licence: { uid: string; kind: string | null },
  raiser: { id: number; name: string | null },
  item: { kind?: unknown; subject?: unknown; subject_ref?: unknown; concerns?: unknown; relation?: unknown; detail?: unknown; request?: unknown },
): Promise<
  | { ok: true; row: LicenceRequestRow }
  | { ok: false; status: 400 | 409; error: string; message: string; kind?: string; licence_kind?: string | null }
> {
  requireHq(env);
  const say = (error: keyof typeof LICENCE_REQUEST_REFUSALS, status: 400 | 409 = 400) =>
    ({ ok: false as const, status, error, message: LICENCE_REQUEST_REFUSALS[error] });

  const kind = String(item?.kind ?? '').trim().toLowerCase() as EscalationKind;
  if (!(ESCALATION_KINDS as readonly string[]).includes(kind)) return say('bad_kind');
  const subject = String(item?.subject ?? '').trim().slice(0, 300);
  if (!subject) return say('subject_required');
  if (item?.subject_ref !== undefined && item?.subject_ref !== null && String(item.subject_ref).trim()) {
    return say('subject_ref_not_accepted');
  }
  if ((item?.concerns !== undefined && item?.concerns !== null) || (item?.relation !== undefined && item?.relation !== null)) {
    return say('concerns_not_for_lane');
  }

  const gate = escalationKindsFor(licence.kind);
  const hidden = gate.hidden.find((h) => h.kind === kind);
  if (hidden) {
    return { ok: false, status: 400, error: 'kind_not_available', message: hidden.reason, kind, licence_kind: gate.licence_kind };
  }

  // On this lane every request kind needs its fields: there is no older
  // caller here to stay compatible with.
  const parsed = parseRequest(kind, item?.request, { required: true });
  if (!parsed.ok) return { ok: false, status: 400, error: parsed.error, message: parsed.message, kind };
  let detail: string | null;
  if (parsed.request) {
    const note = parseNoteFor(kind, item?.detail);
    if (!note.ok) return { ok: false, status: 400, error: note.error, message: note.message, kind };
    let request = parsed.request;
    // D983 — a program request, checked against this licence's grants.
    if (isProgramRequestKind(kind)) {
      const row = await env.DB.prepare('SELECT id FROM territory_licences WHERE uid = ?')
        .bind(licence.uid).first<{ id: number }>();
      const checked = await checkProgramRequest(env, row?.id ?? null, kind, request,
        await openOnHqTier(env, licence.uid, kind, request));
      if (!checked.ok) return { ok: false, status: 409, error: checked.error, message: checked.message, kind };
      request = checked.request;
    }
    detail = encodeRequestDetail(withNoticeDate(kind, request)!, note.note);
  } else {
    const raw = item?.detail === undefined || item?.detail === null ? '' : String(item.detail).trim();
    if (raw.length > 4000) return say('detail_too_long');
    detail = raw || null;
  }

  const open = await env.DB.prepare(
    `SELECT COUNT(*) AS n FROM hq_escalations WHERE branch_code = ? AND subject_ref = ? AND status = 'open'`,
  ).bind(HQ_TIER_CODE, licence.uid).first<{ n: number }>();
  if (Number(open?.n ?? 0) >= LICENCE_REQUESTS_OPEN_MAX) return say('too_many_open', 409);

  const uid = newUid();
  const dueAt = new Date(Date.now() + SLA_HOURS[kind] * 3600_000).toISOString();
  const name = raiser.name ? String(raiser.name).trim().slice(0, 200) || null : null;
  await env.DB.prepare(
    `INSERT INTO hq_escalations
       (uid, branch_code, kind, subject, subject_ref, detail,
        raised_by_name, raised_by_branch_user_id, status, due_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'open', ?)`,
  ).bind(uid, HQ_TIER_CODE, kind, subject, licence.uid, detail, name, raiser.id, dueAt).run();

  const row = await env.DB.prepare(
    `SELECT uid, kind, subject, subject_ref, detail, raised_by_name, raised_by_branch_user_id, status,
            due_at, created_at, answer, answered_by_name, answered_at
       FROM hq_escalations WHERE uid = ?`,
  ).bind(uid).first<LicenceRequestRow>();
  return { ok: true, row: row! };
}

/** One licence's requests on HQ's tier, newest first. Only that licence's rows. */
export async function listLicenceRequests(
  env: Env, licenceUid: string, limit = 100, program: string | null = null,
): Promise<{ items: Array<LicenceRequestRow & { sla: 'ok' | 'due_soon' | 'past' }>; complete: boolean }> {
  requireHq(env);
  const cap = Math.max(1, Math.min(200, Number(limit) || 100));
  const rows = await env.DB.prepare(
    `SELECT uid, kind, subject, subject_ref, detail, raised_by_name, raised_by_branch_user_id, status,
            due_at, created_at, answer, answered_by_name, answered_at
       FROM hq_escalations WHERE branch_code = ? AND subject_ref = ?
        AND (? IS NULL OR (kind IN ('program_grant', 'program_terms_change', 'program_end')
          AND CASE WHEN substr(detail, 1, 5) = '{"v":' AND json_valid(detail)
               THEN json_extract(detail, '$.v') = ? AND json_extract(detail, '$.request.program') = ? ELSE 0 END))
      ORDER BY created_at DESC, id DESC LIMIT ?`,
  ).bind(HQ_TIER_CODE, licenceUid, program, REQUEST_FORMAT, program, cap + 1).all<LicenceRequestRow>();
  const now = Date.now();
  const all = (rows.results || []).map((r) => ({ ...r, sla: escalationSlaBand(r, now) }));
  const complete = all.length <= cap;
  return { items: complete ? all : all.slice(0, cap), complete };
}
