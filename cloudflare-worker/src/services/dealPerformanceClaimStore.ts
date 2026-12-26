/**
 * D10651 part 2 (#10651) — reads and writes the performance claims of one private deal preparation. The rules are
 * `dealPerformanceClaims.ts`; the contract is `documentation/architecture/decisions/D10651-p2.md`.
 *
 * THE GATE is the preparation's own (D5454): `read` to see a claim, `edit` to prepare one, `review` to validate, sign
 * off or resolve. A preparation outside this deployment is not found.
 *
 * ONE EVENT PER WRITE. Each action appends one event and its `admin_audit_log` row in one `DB.batch`. The writer names
 * the revision they saw (`expected_revision`, the claim's last event) and writes the next number, so of two concurrent
 * writers one is refused `revision_conflict`. An operation key makes a retry answer from what committed.
 *
 * NOTHING IS PUBLISHED OR SENT. No investor route reads these claims: `previewClaims` is an administrator's view of
 * what an audience would read.
 */
import type { Env, User } from '../types';
import { adminAuditStatement } from './adminAudit';
import { ensureAdminAuditLogTable } from '../routes/admin';
import { deploymentScope, type PreparationCapability } from './dealPreparation';
import { OPERATION_KEY, sqlTime, type Refusal } from './dealDraftStore';
import { canonicalJson, sha256Hex } from './dealDraftValidation';
import { RELEASE_AUDIENCES, type ReleaseAudience } from './dealPackageManifest';
import {
  CLAIM_KINDS, claimBlockers, claimState, claimView, evaluateReading, foldClaim, nextFacts, recipientClaims, sourceReading, textOf,
  type ClaimEvent, type ClaimEventName, type ClaimKind,
} from './dealPerformanceClaims';

export type ClaimDeps = {
  /** The caller's capabilities on this deployment's preparations, from `preparationCapabilities`. */
  capabilities: ReadonlySet<PreparationCapability>;
  now: () => Date;
};
type Body = Record<string, unknown>;
type ClaimRow = { id: number; uid: string; kind: ClaimKind };
type Fold = NonNullable<ReturnType<typeof foldClaim>>;

const refuse = (status: number, code: string, extra?: Record<string, unknown>): Refusal => ({ ok: false, status, code, ...(extra ? { extra } : {}) });
const invalid = (fields: Record<string, string>) => refuse(422, 'invalid_fields', { fields });

async function readPreparation(env: Env, uid: string) {
  return env.DB.prepare(`SELECT p.id, r.uid AS revision_uid FROM deal_preparations p
      LEFT JOIN deal_preparation_revisions r ON r.id = p.working_revision_id WHERE p.uid = ? AND p.scope_code = ?`)
    .bind(uid, deploymentScope(env)).first<{ id: number; revision_uid: string | null }>();
}

async function readClaims(env: Env, prepId: number): Promise<Array<{ claim: ClaimRow; events: ClaimEvent[] }>> {
  const claims = (await env.DB.prepare('SELECT id, uid, kind FROM deal_performance_claims WHERE preparation_id = ? ORDER BY id')
    .bind(prepId).all<ClaimRow>()).results || [];
  const rows = (await env.DB.prepare(
    `SELECT e.claim_id, e.seq, e.event, e.actor_user_id, a.name AS actor_name, e.reviewer_user_id, n.name AS reviewer_name,
            e.qualification, e.payload_json, e.created_at
       FROM deal_performance_claim_events e JOIN deal_performance_claims c ON c.id = e.claim_id
       LEFT JOIN users a ON a.id = e.actor_user_id LEFT JOIN users n ON n.id = e.reviewer_user_id
      WHERE c.preparation_id = ? ORDER BY e.claim_id, e.seq`,
  ).bind(prepId).all<any>()).results || [];
  return claims.map((claim) => ({
    claim,
    events: rows.filter((r) => Number(r.claim_id) === Number(claim.id)).map((r): ClaimEvent => ({
      seq: Number(r.seq), event: r.event, actor_user_id: Number(r.actor_user_id), actor_name: r.actor_name ?? null,
      reviewer_user_id: r.reviewer_user_id == null ? null : Number(r.reviewer_user_id), reviewer_name: r.reviewer_name ?? null,
      qualification: r.qualification ?? null, payload: JSON.parse(r.payload_json), at: String(r.created_at),
    })),
  }));
}

/** `YYYY-MM-DD HH:MM:SS` or an ISO instant, as the stored text; null when it is neither. */
function momentOf(raw: string): string | null {
  const m = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})(?:\.\d+)?Z?$/.exec(raw);
  const t = m ? new Date(`${m[1]}T${m[2]}Z`) : null;
  return t && !Number.isNaN(t.getTime()) && sqlTime(t) === `${m![1]} ${m![2]}` ? sqlTime(t) : null;
}

// ---------------------------------------------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------------------------------------------

/** Every claim of a preparation, now or as it stood at the end of the second `as_of` (UTC). */
export async function listClaims(env: Env, uid: string, input: { as_of?: string }, deps: Pick<ClaimDeps, 'capabilities'>) {
  if (!deps.capabilities.has('read')) return refuse(403, 'not_permitted');
  const at = input.as_of == null ? null : momentOf(input.as_of);
  if (input.as_of != null && !at) return refuse(400, 'invalid_as_of');
  const prep = await readPreparation(env, uid);
  if (!prep) return refuse(404, 'preparation_not_found');
  const claims = (await readClaims(env, Number(prep.id)))
    .map(({ claim, events }) => ({ claim, fold: foldClaim(claim.kind, at ? events.filter((e) => e.at <= at) : events) }))
    .filter((c): c is { claim: ClaimRow; fold: Fold } => !!c.fold);
  return { ok: true as const, as_of: at, claims: claims.map((c) => claimView(c.claim.uid, c.fold)) };
}

/** One claim with its whole event record, now or as it stood after event `at`. */
export async function readClaim(env: Env, uid: string, claimUid: string, input: { at?: string }, deps: Pick<ClaimDeps, 'capabilities'>) {
  if (!deps.capabilities.has('read')) return refuse(403, 'not_permitted');
  const found = await findClaim(env, uid, claimUid);
  if (!found.ok) return found;
  const { claim, events } = found;
  const at = input.at == null ? events.length : /^\d{1,9}$/.test(input.at) ? Number(input.at) : 0;
  if (at < 1 || at > events.length) return refuse(400, 'invalid_at');
  return { ok: true as const, at, claim: claimView(claim.uid, foldClaim(claim.kind, events.slice(0, at))!), events };
}

/** What `audience` would read of this preparation's claims now: the approved ones only, and nothing about the rest. */
export async function previewClaims(env: Env, uid: string, input: { audience?: string }, deps: Pick<ClaimDeps, 'capabilities'>) {
  if (!deps.capabilities.has('read')) return refuse(403, 'not_permitted');
  const audience = RELEASE_AUDIENCES.find((a) => a === input.audience);
  if (!audience) return refuse(400, 'invalid_audience');
  const prep = await readPreparation(env, uid);
  if (!prep) return refuse(404, 'preparation_not_found');
  const folds = (await readClaims(env, Number(prep.id))).map((c) => foldClaim(c.claim.kind, c.events)).filter((f): f is Fold => !!f);
  return { ok: true as const, audience, claims: recipientClaims(folds, audience) };
}

async function findClaim(env: Env, uid: string, claimUid: string) {
  const prep = await readPreparation(env, uid);
  if (!prep) return refuse(404, 'preparation_not_found');
  const found = (await readClaims(env, Number(prep.id))).find((c) => c.claim.uid === claimUid);
  return found && found.events.length ? { ok: true as const, prep, ...found } : refuse(404, 'claim_not_found');
}

// ---------------------------------------------------------------------------------------------------------------
// Writes
// ---------------------------------------------------------------------------------------------------------------

type NewEvent = { event: ClaimEventName; payload: unknown; reviewer_user_id?: number; qualification?: string | null };

function eventStatement(env: Env, claimUid: string, seq: number, e: NewEvent, actorId: number, key: string, digest: string, at: string) {
  return env.DB.prepare(
    `INSERT INTO deal_performance_claim_events (claim_id, seq, event, actor_user_id, reviewer_user_id, qualification, payload_json, op_key, payload_sha256, created_at)
     VALUES ((SELECT id FROM deal_performance_claims WHERE uid = ?), ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).bind(claimUid, seq, e.event, actorId, e.reviewer_user_id ?? null, e.qualification ?? null, JSON.stringify(e.payload), key, digest, at);
}

async function readOperation(env: Env, actorId: number, key: string) {
  return env.DB.prepare(`SELECT e.payload_sha256, e.seq, c.uid AS claim_uid FROM deal_performance_claim_events e
      JOIN deal_performance_claims c ON c.id = e.claim_id WHERE e.actor_user_id = ? AND e.op_key = ?`)
    .bind(actorId, key).first<{ payload_sha256: string; seq: number; claim_uid: string }>();
}

async function answer(env: Env, uid: string, claimUid: string, revision: number, replayed: boolean) {
  const found = await findClaim(env, uid, claimUid);
  if (!found.ok) return found;
  return { ok: true as const, replayed, claim_uid: claimUid, recorded_revision: revision, claim: claimView(claimUid, foldClaim(found.claim.kind, found.events)!) };
}

/** Commits the batch, then answers from the ledger: a throw is never reported as an outcome it did not read back. */
async function commit(env: Env, stmts: any[], actorId: number, key: string, digest: string, uid: string, claimUid: string, seq: number) {
  await ensureAdminAuditLogTable(env);
  let failed = false;
  try { await env.DB.batch(stmts); } catch { failed = true; console.warn('[deal-claims] batch failed', { code: 'batch_failed' }); }
  const op = await readOperation(env, actorId, key);
  if (op) return op.payload_sha256 === digest ? answer(env, uid, op.claim_uid, Number(op.seq), failed) : refuse(409, 'operation_key_reused');
  const now = await findClaim(env, uid, claimUid);
  if (now.ok && now.events.length >= seq) return refuse(409, 'revision_conflict', { revision: now.events.length });
  // The batch is one transaction and its ledger row is not there, so nothing was written.
  return refuse(503, 'action_not_committed');
}

/** Creates a claim with its first version. The kind is fixed; missing facts are kept as not recorded. */
export async function createClaim(env: Env, actor: User, uid: string, body: Body, deps: ClaimDeps) {
  if (!deps.capabilities.has('edit')) return refuse(403, 'preparation_edit_not_permitted');
  const key = typeof body.operation_key === 'string' ? body.operation_key : '';
  if (!OPERATION_KEY.test(key)) return refuse(400, 'invalid_operation_key');
  const kind = CLAIM_KINDS.find((k) => k === body.kind);
  if (!kind) return refuse(400, 'invalid_kind');
  const { facts, errors } = nextFacts(null, body.facts);
  if (Object.keys(errors).length) return invalid(errors);
  const prep = await readPreparation(env, uid);
  if (!prep) return refuse(404, 'preparation_not_found');
  const actorId = Number(actor.id);
  const digest = await sha256Hex(canonicalJson({ action: 'create', uid, kind, facts }));
  const prior = await readOperation(env, actorId, key);
  if (prior) return prior.payload_sha256 === digest ? answer(env, uid, prior.claim_uid, Number(prior.seq), true) : refuse(409, 'operation_key_reused');
  const claimUid = crypto.randomUUID(), at = sqlTime(deps.now());
  return commit(env, [
    env.DB.prepare('INSERT INTO deal_performance_claims (uid, preparation_id, kind, created_by_user_id, created_at) VALUES (?, ?, ?, ?, ?)')
      .bind(claimUid, Number(prep.id), kind, actorId, at),
    eventStatement(env, claimUid, 1, { event: 'version', payload: { facts } }, actorId, key, digest, at),
    adminAuditStatement(env, actorId, 'deal_performance_claim_version', { preparation_uid: uid, claim_uid: claimUid, kind, revision: 1 }, { onlyIfChanged: true }),
  ], actorId, key, digest, uid, claimUid, 1);
}

type Current = { env: Env; actorId: number; kind: ClaimKind; events: ClaimEvent[]; now: Fold; revision_uid: string | null };
type Action = { cap: 'edit' | 'review'; build: (body: Body, cur: Current) => Promise<NewEvent | Refusal> | NewEvent | Refusal };
const isRefusal = (v: NewEvent | Refusal): v is Refusal => 'ok' in v;

/** A required text from the body, or the refusal naming its field. */
function requiredText(body: Body, field: string, max: number): string | Refusal {
  const t = textOf(body[field], max);
  if ('error' in t) return invalid({ [field]: t.error });
  return t.value ?? invalid({ [field]: 'required' });
}

/** The person asking must be the one named for this review, and neither prepared the claim nor recorded its evidence. */
function reviewerRefusal(cur: Current, purpose: 'signoff' | 'resolution'): Refusal | null {
  if (cur.now.named[purpose]?.user_id !== cur.actorId) return refuse(403, 'not_named_reviewer');
  if (cur.now.involved.has(cur.actorId)) return refuse(403, 'reviewer_not_independent');
  return null;
}

export const CLAIM_ACTIONS = {
  /** A new version of the wording or its facts. */
  edit: {
    cap: 'edit',
    build: (body, cur) => {
      const { facts, errors } = nextFacts(cur.now.facts, body.changes);
      if (Object.keys(errors).length) return invalid(errors);
      if (canonicalJson(facts) === canonicalJson(cur.now.facts)) return refuse(400, 'changes_required');
      return { event: 'version', payload: { facts } };
    },
  },
  /** One source record compared with the claim. The server decides the outcome; the caller sends only the reading. */
  validate: {
    cap: 'review',
    build: (body, cur) => {
      // Whoever signs, or has signed, this wording must stay independent of its evidence.
      if (cur.now.named.signoff?.user_id === cur.actorId || cur.now.signoff?.user_id === cur.actorId) return refuse(403, 'reviewer_cannot_validate');
      const { reading, errors } = sourceReading(body.source);
      if (Object.keys(errors).length) return invalid(errors);
      return { event: 'validation', payload: { source: reading, ...evaluateReading(cur.events, cur.kind, reading) } };
    },
  },
  /** Names who signs off (with their qualification) or who resolves a conflict. */
  name_reviewer: {
    cap: 'edit',
    build: async (body, cur) => {
      const purpose = body.purpose === 'signoff' || body.purpose === 'resolution' ? body.purpose : null;
      if (!purpose) return refuse(400, 'invalid_purpose');
      const id = Number(body.reviewer_user_id);
      if (!Number.isSafeInteger(id) || id <= 0) return invalid({ reviewer_user_id: 'required' });
      const q = textOf(body.qualification);
      if ('error' in q) return invalid({ qualification: q.error });
      if (purpose === 'signoff' && !q.value) return invalid({ qualification: 'required' });
      if (cur.now.involved.has(id)) return refuse(409, 'reviewer_not_independent');
      // Somebody else names the reviewer and records their qualification.
      if (id === cur.actorId) return refuse(409, 'reviewer_named_self');
      const person = await cur.env.DB.prepare('SELECT role, is_active FROM users WHERE id = ?').bind(id).first<{ role: string; is_active: number }>();
      if (person?.role !== 'admin' || Number(person.is_active) !== 1) return refuse(422, 'reviewer_not_eligible');
      return { event: 'reviewer_named', payload: { purpose }, reviewer_user_id: id, qualification: q.value };
    },
  },
  /** The professional sign-off of exactly the wording at `expected_revision`. */
  sign_off: {
    cap: 'review',
    build: (_body, cur) => {
      const no = reviewerRefusal(cur, 'signoff');
      if (no) return no;
      if (claimState(cur.now) !== 'awaiting_signoff') return refuse(409, 'signoff_not_ready', { state: claimState(cur.now), blockers: claimBlockers(cur.now) });
      return { event: 'signoff', payload: { version_no: cur.now.version_no }, qualification: cur.now.named.signoff!.qualification };
    },
  },
  /** Which source record stands, and why. It validates nothing: both reviews follow it. */
  resolve: {
    cap: 'review',
    build: (body, cur) => {
      if (!cur.now.held) return refuse(409, 'claim_not_held');
      const no = reviewerRefusal(cur, 'resolution');
      if (no) return no;
      const stands = cur.now.held.sources.find((label) => label === body.stands);
      if (!stands) return refuse(422, 'invalid_source', { sources: cur.now.held.sources });
      const reason = requiredText(body, 'reason', 2000);
      return typeof reason === 'string' ? { event: 'resolution', payload: { stands, reason } } : reason;
    },
  },
  /** A source restated its figure: what it reads now. The rest of its reading is kept. */
  recalculate: {
    cap: 'edit',
    build: (body, cur) => {
      const label = typeof body.source === 'string' ? body.source : '';
      const before = [...cur.now.readings.values()].find((r) => r.label === label);
      if (!before) return refuse(422, 'invalid_source', { sources: [...cur.now.readings.values()].map((r) => r.label) });
      if (!body.after || typeof body.after !== 'object' || Array.isArray(body.after)) return invalid({ after: 'required' });
      const { reading, errors } = sourceReading({ ...before, ...(body.after as Body), label: before.label });
      if (Object.keys(errors).length) return invalid(errors);
      if (canonicalJson(reading) === canonicalJson(before)) return refuse(400, 'changes_required');
      return { event: 'recalculation', payload: { source: reading } };
    },
  },
  /** A place the claim is used, for one audience, quoting its figure or only linking its source. */
  place: {
    cap: 'edit',
    build: (body, cur) => {
      const location = requiredText(body, 'location', 200);
      if (typeof location !== 'string') return location;
      const audience = RELEASE_AUDIENCES.find((a): a is ReleaseAudience => a === body.audience);
      if (!audience) return invalid({ audience: 'not_an_audience' });
      if (body.quotes !== 'figure' && body.quotes !== 'link') return invalid({ quotes: 'not_figure_or_link' });
      return { event: 'placement_added', payload: { location, audience, quotes: body.quotes, revision_uid: cur.revision_uid } };
    },
  },
  remove_placement: {
    cap: 'edit',
    build: (body, cur) => (cur.now.placements.some((p) => p.id === body.placement)
      ? { event: 'placement_removed', payload: { placement: body.placement } } : refuse(404, 'placement_not_found')),
  },
  /** A private diligence note. It never reaches a recipient and restarts no review. */
  note: {
    cap: 'edit',
    build: (body) => {
      const text = requiredText(body, 'text', 4000);
      return typeof text === 'string' ? { event: 'note', payload: { text } } : text;
    },
  },
} as const satisfies Record<string, Action>;
export type ClaimActionName = keyof typeof CLAIM_ACTIONS;

/** Runs one action on a claim: checks it against the state at `expected_revision`, then appends its event. */
export async function actOnClaim(env: Env, actor: User, uid: string, claimUid: string, name: ClaimActionName, body: Body, deps: ClaimDeps) {
  const action: Action = CLAIM_ACTIONS[name];
  if (!deps.capabilities.has(action.cap)) return refuse(403, `preparation_${action.cap}_not_permitted`);
  const key = typeof body.operation_key === 'string' ? body.operation_key : '';
  if (!OPERATION_KEY.test(key)) return refuse(400, 'invalid_operation_key');
  const expected = body.expected_revision;
  if (typeof expected !== 'number' || !Number.isSafeInteger(expected) || expected < 1) return refuse(428, 'expected_revision_required');
  const found = await findClaim(env, uid, claimUid);
  if (!found.ok) return found;
  const actorId = Number(actor.id);
  const { operation_key: _key, ...input } = body;
  const digest = await sha256Hex(canonicalJson({ action: name, uid, claim_uid: claimUid, input }));
  const prior = await readOperation(env, actorId, key);
  if (prior) return prior.payload_sha256 === digest ? answer(env, uid, prior.claim_uid, Number(prior.seq), true) : refuse(409, 'operation_key_reused');
  const revision = found.events.length;
  if (revision !== expected) return refuse(409, 'revision_conflict', { revision });
  const built = await action.build(body, {
    env, actorId, kind: found.claim.kind, events: found.events, now: foldClaim(found.claim.kind, found.events)!, revision_uid: found.prep.revision_uid,
  });
  if (isRefusal(built)) return built;
  const seq = revision + 1, at = sqlTime(deps.now());
  return commit(env, [
    eventStatement(env, claimUid, seq, built, actorId, key, digest, at),
    adminAuditStatement(env, actorId, `deal_performance_claim_${built.event}`, {
      preparation_uid: uid, claim_uid: claimUid, kind: found.claim.kind, revision: seq,
      ...(built.reviewer_user_id ? { target_user_id: built.reviewer_user_id } : {}),
    }, { onlyIfChanged: true }),
  ], actorId, key, digest, uid, claimUid, seq);
}
