/**
 * D7674 part 2 (#7674): the organisation-only controlled apply of a reviewed #7672 directory manifest.
 *
 * A Super Admin uploads the reviewed organisation records, the review manifest and the digests and run id the
 * offline planner printed. This file checks the envelope (contract, target environment, schema, mapping version,
 * snapshot digest), refuses anything about a person or a contact channel (#7739 Q3 B), re-plans on the server with
 * the landed planner (`scripts/lib/networkDirectoryPlan.mjs`, unchanged), refuses a plan that differs from the
 * reviewed one or that an already-stored newer observation has overtaken, and applies the plan's own parameterized
 * batches. No SQL is accepted from the request: every statement run here is the planner's or this file's.
 *
 * Resumable from durable state: a record batch is done when its `network_directory_import_rows` checkpoint exists,
 * so a retry (or a resume after a failed batch) applies only what is missing and an applied batch is never run twice.
 * The run is marked complete only after the read-back counts reconcile with the plan, and protected entries
 * (published, suppressed, archived, reviewed, verified, withdrawn or account/company-linked) are fingerprinted before
 * and after, so a change to one is a mismatch, not a completion. Entries stay `staged`; nothing here publishes.
 *
 * The re-plan check, the apply and the read-back (`replanReviewed`, `applyPlan`, `readBack`) are shared with the
 * people-only contract (D7674 part 4, `networkDirectoryPeopleApply.ts`), which has its own envelope and route.
 *
 * This file counts rows of `network_directory_private_sources` and never selects a cell from it. It creates no
 * account, membership, relationship, notice or outreach, and it writes no Research row.
 */
import type { Env } from '../types';
import { DirectoryRefusal } from './networkDirectory';
import { VERSION, buildDirectoryPlan, canonical, type DirectoryPlan, type PlanBatch } from '../../../scripts/lib/networkDirectoryPlan.mjs';
import { recordsDigest } from '../../../scripts/lib/networkDirectoryDigest.mjs';

export { recordsDigest };

export const APPLY_CONTRACT = 'network-directory-organisation-apply-v1';
/** The #7672 migration whose tables the plan writes. An upload names it; the database must hold its tables. */
export const APPLY_SCHEMA = '202611191414_7672_network_directory';
/**
 * D1 allows 1,000 queries per Worker invocation on the paid plan, and each statement inside a `batch()` counts as
 * one (Cloudflare's D1 limits page; `services/labMilestoneCredits.ts` sizes its backfill by the same 1,000). This
 * service stops a call once its own statements would pass `STATEMENT_BUDGET`, which leaves the rest of the cap for
 * the gate, the audit write and headroom; the caller sends the same upload again to resume.
 */
export const D1_QUERIES_PER_INVOCATION = 1000;
export const APPLY_LIMITS = Object.freeze({ MAX_BODY_BYTES: 4 * 1024 * 1024, MAX_RECORDS: 5000, MAX_BATCHES_PER_CALL: 200, DEFAULT_BATCHES_PER_CALL: 100,
  STATEMENT_BUDGET: 400 });
/**
 * #7739 Q4 A: no real production apply while the queue alert is open (#8232, formerly #5719). #8232 closed on
 * 2026-11-25 and the owner's field answers on #7674 are in (D7674-p5), so the hold is lifted. Putting it back is the
 * same reviewed one-line change, never a request field; the refusal below stays so that change needs no other edit.
 */
export const HELD_APPLY_ENVIRONMENTS: readonly string[] = Object.freeze([]);

/**
 * The organisation fields each source may upload, from D7672's mapping table. A source with no entry has no
 * organisation-only mapping: Folk's organisations are derived from its person rows, so they cannot be uploaded
 * without people records. #7681 adds NFX here once its field names are posted.
 */
export const ORGANISATION_FIELDS: Readonly<Record<string, readonly string[]>> = Object.freeze({
  airtable_angels: Object.freeze(['Name', 'Type', 'Headquarters', 'Sector Focus', 'Investment Stage', 'Currently investing?', 'Previous Investments', 'LinkedIn']),
});

const UPLOAD_KEYS = new Set(['contract', 'target_environment', 'schema', 'planner_version', 'snapshot', 'plan', 'manifest', 'records', 'max_batches']);
/** A plan's executable parts. The server builds its own; an upload that carries them is refused, not ignored. */
const SQL_KEYS = new Set(['batches', 'statements', 'sql', 'params']);
export const RECORD_KEYS = new Set(['source', 'source_record_id', 'observed_at', 'raw_fields']);
export const MANIFEST_KEYS = new Set(['version', 'rows', 'duplicate_channel_groups', 'source_snapshot_sha256', 'organizations']);
export const ROW_KEYS = new Set(['source', 'source_record_id', 'entity_kind', 'disposition', 'reasons', 'linkedin_disposition']);
/** Manifest keys that only a person's row carries (affiliation and title review). */
export const PERSON_ROW_KEYS = new Set(['affiliation_disposition', 'title', 'title_disposition']);
export const CONTACT_FIELD = /e-?mail|phone|mobile|\btel\b|whats\s?app|telegram|twitter|contact|address|\bcell\b/i;
export const EMAIL_VALUE = /[^\s@<>"']+@[^\s@<>"']+\.[a-z]{2,}/i;
const PERSONAL_PROFILE = 'linkedin.com/in/';
/** The eight #7672 tables the plan writes, spelled out so the schema probe binds nothing. */
const SCHEMA_PROBE = `SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name IN (
  'network_directory_sources', 'network_directory_import_runs', 'network_directory_entries', 'network_directory_source_records',
  'network_directory_private_sources', 'network_directory_import_rows', 'network_directory_affiliations', 'network_directory_reviews')`;
const SCHEMA_TABLES = 8;

const refuse = (status: number, code: string, sentence: string, extra: Record<string, unknown> = {}) =>
  new DirectoryRefusal(status, code, sentence, extra);

export const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

export type ApplyEnvelope = {
  target_environment: string;
  records: Record<string, any>[];
  manifest: Record<string, any>;
  snapshot: { records_sha256: string; record_count: number };
  plan: { run_uid: string; review_manifest_hash: string };
  max_batches: number;
};

/** Every string anywhere in a value, for the contact and personal-profile scan. */
export function strings(value: unknown, out: string[] = []): string[] {
  if (typeof value === 'string') out.push(value);
  else if (Array.isArray(value)) for (const v of value) strings(v, out);
  else if (isObject(value)) for (const [k, v] of Object.entries(value)) { out.push(k); strings(v, out); }
  return out;
}

function contactScan(where: unknown) {
  for (const s of strings(where)) {
    if (EMAIL_VALUE.test(s)) throw refuse(422, 'contact_field_refused', 'The upload carries an email address. Contact values are never uploaded (owner decision #7739 Q3 B). Nothing was written.');
    if (s.toLowerCase().includes(PERSONAL_PROFILE)) throw refuse(422, 'personal_profile_refused', 'The upload carries a personal LinkedIn profile link. Links to people are never uploaded (#7739 Q3 B). Nothing was written.');
  }
}

/**
 * The envelope checks both apply contracts share (D7674 parts 2 and 4), in order: no submitted SQL, no unknown
 * field, the contract, the target environment, the production hold, the schema, the mapping version and the
 * shapes. Pure: reads no database. `noun` names the records in the refusal sentence.
 */
export function envelopeBase(body: Record<string, unknown>, env: Pick<Env, 'ENVIRONMENT'>, contract: string, noun: string) {
  if (Object.keys(body).some(k => SQL_KEYS.has(k))) throw refuse(400, 'submitted_sql_refused', 'An upload carries records and a review manifest only; the server builds every statement. Nothing was written.');
  if (Object.keys(body).some(k => !UPLOAD_KEYS.has(k))) throw refuse(400, 'upload_field_unknown', 'The upload carries a field this contract does not take. Nothing was written.');
  if (body.contract !== contract) throw refuse(400, 'contract_unknown', `Send an upload under the ${contract} contract.`);
  const target = typeof body.target_environment === 'string' ? body.target_environment : '';
  if (!env.ENVIRONMENT || target !== env.ENVIRONMENT) {
    throw refuse(409, 'wrong_target_environment', 'This upload was reviewed for another environment than the one it was sent to. Nothing was written.');
  }
  if (HELD_APPLY_ENVIRONMENTS.includes(target)) {
    throw refuse(409, 'production_apply_held', 'A production apply is held while the queue alert is open (owner decision #7739 Q4 A). Nothing was written.');
  }
  if (body.schema !== APPLY_SCHEMA) throw refuse(409, 'schema_version_mismatch', `This route applies plans for schema ${APPLY_SCHEMA}. Re-plan against it.`);
  if (body.planner_version !== VERSION) throw refuse(409, 'mapping_version_mismatch', `This route re-plans with mapping ${VERSION}. Re-plan and review with it.`);
  const snapshot = body.snapshot, plan = body.plan, manifest = body.manifest, records = body.records;
  if (!isObject(snapshot) || typeof snapshot.records_sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(snapshot.records_sha256) || !Number.isInteger(snapshot.record_count)) {
    throw refuse(400, 'snapshot_invalid', 'Give the snapshot as its record count and the 64-character SHA-256 of its records.');
  }
  if (isObject(plan) && Object.keys(plan).some(k => SQL_KEYS.has(k))) throw refuse(400, 'submitted_sql_refused', 'An upload carries records and a review manifest only; the server builds every statement. Nothing was written.');
  if (!isObject(plan) || typeof plan.run_uid !== 'string' || typeof plan.review_manifest_hash !== 'string') {
    throw refuse(400, 'plan_invalid', 'Give the reviewed plan’s run id and review manifest hash, as the offline planner printed them.');
  }
  if (!Array.isArray(records) || !records.length || records.length > APPLY_LIMITS.MAX_RECORDS) {
    throw refuse(400, 'records_invalid', `Send 1 to ${APPLY_LIMITS.MAX_RECORDS} ${noun} records.`);
  }
  if (!isObject(manifest) || manifest.version !== 1 || !Array.isArray(manifest.rows) || Object.keys(manifest).some(k => !MANIFEST_KEYS.has(k))) {
    throw refuse(400, 'manifest_invalid', 'The review manifest is not a version 1 manifest in the expected shape. Nothing was written.');
  }
  let maxBatches: number = APPLY_LIMITS.DEFAULT_BATCHES_PER_CALL;
  if (body.max_batches !== undefined) {
    if (!Number.isInteger(body.max_batches) || (body.max_batches as number) < 1 || (body.max_batches as number) > APPLY_LIMITS.MAX_BATCHES_PER_CALL) {
      throw refuse(400, 'max_batches_invalid', `A call applies 1 to ${APPLY_LIMITS.MAX_BATCHES_PER_CALL} batches.`);
    }
    maxBatches = body.max_batches as number;
  }
  return { target, snapshot: snapshot as ApplyEnvelope['snapshot'], plan: plan as ApplyEnvelope['plan'], records: records as Record<string, any>[],
    manifest: manifest as Record<string, any>, max_batches: maxBatches };
}

/** The envelope, the organisation-only rule and the contact rule. Pure: reads no database. */
export function applyEnvelope(body: Record<string, unknown>, env: Pick<Env, 'ENVIRONMENT'>): ApplyEnvelope {
  const { target, snapshot, plan, records, manifest, max_batches: maxBatches } = envelopeBase(body, env, APPLY_CONTRACT, 'organisation');
  contactScan(records);
  contactScan(manifest);
  if (Array.isArray(manifest.organizations) ? manifest.organizations.length : manifest.organizations !== undefined) {
    throw refuse(422, 'derived_organizations_refused', 'Derived organisations come from person rows, which are not uploaded (#7739 Q3 B). Upload organisation records instead.');
  }
  for (const g of Array.isArray(manifest.duplicate_channel_groups) ? manifest.duplicate_channel_groups : []) {
    if (!isObject(g) || g.channel_type !== 'linkedin') throw refuse(422, 'contact_field_refused', 'Only a LinkedIn channel review is accepted for organisations; contact channels are never uploaded (#7739 Q3 B).');
  }
  const decisions = new Map<string, Record<string, unknown>>();
  for (const row of manifest.rows as unknown[]) {
    if (!isObject(row)) throw refuse(400, 'manifest_invalid', 'The review manifest is not a version 1 manifest in the expected shape. Nothing was written.');
    if (Object.keys(row).some(k => PERSON_ROW_KEYS.has(k)) || row.entity_kind !== 'organization') {
      throw refuse(422, 'people_records_refused', 'Only organisation records are applied here. A row about a person, or one not reviewed as an organisation, is never uploaded (#7739 Q3 B).');
    }
    if (Object.keys(row).some(k => !ROW_KEYS.has(k))) throw refuse(400, 'manifest_invalid', 'The review manifest is not a version 1 manifest in the expected shape. Nothing was written.');
    decisions.set(canonical([row.source, row.source_record_id]), row);
  }
  const identities = new Set<string>();
  for (const r of records as unknown[]) {
    if (!isObject(r) || Object.keys(r).some(k => !RECORD_KEYS.has(k)) || !isObject(r.raw_fields)) {
      throw refuse(400, 'records_invalid', `Send 1 to ${APPLY_LIMITS.MAX_RECORDS} organisation records.`);
    }
    const allowed = typeof r.source === 'string' && Object.hasOwn(ORGANISATION_FIELDS, r.source) ? ORGANISATION_FIELDS[r.source] : null;
    if (!allowed) {
      throw refuse(422, 'source_not_organisation_mapped', 'That source has no organisation-only mapping. Its organisations come from person rows, which are not uploaded.');
    }
    for (const field of Object.keys(r.raw_fields)) {
      if (allowed.includes(field)) continue;
      if (CONTACT_FIELD.test(field)) throw refuse(422, 'contact_field_refused', 'The upload carries a contact column. Contact values are never uploaded (owner decision #7739 Q3 B). Nothing was written.');
      throw refuse(422, 'field_not_permitted', 'The upload carries a column outside the source’s organisation mapping. Remove it before upload. Nothing was written.');
    }
    const k = canonical([r.source, r.source_record_id]);
    if (!decisions.has(k)) throw refuse(422, 'record_unreviewed', 'A record has no reviewed organisation row in the manifest. An unclassified record could be a person, so nothing was written.');
    identities.add(k);
  }
  for (const k of decisions.keys()) {
    if (!identities.has(k)) throw refuse(400, 'manifest_invalid', 'The review manifest is not a version 1 manifest in the expected shape. Nothing was written.');
  }
  return { target_environment: target, records, manifest, snapshot, plan, max_batches: maxBatches };
}

/** Re-plan on the server, then hold the result to what was reviewed (both contracts). */
export async function replanReviewed(input: ApplyEnvelope): Promise<DirectoryPlan> {
  if (input.snapshot.record_count !== input.records.length || (await recordsDigest(input.records)) !== input.snapshot.records_sha256) {
    throw refuse(409, 'snapshot_mismatch', 'These records are not the reviewed snapshot: the count or digest differs. Nothing was written.');
  }
  let plan: DirectoryPlan;
  // The planner's own error text can quote a source value, so only our sentence leaves.
  try { plan = buildDirectoryPlan({ records: input.records, manifest: input.manifest }); }
  catch { throw refuse(400, 'manifest_invalid', 'The review manifest is not a version 1 manifest in the expected shape. Nothing was written.'); }
  if (plan.summary.run_uid !== input.plan.run_uid || plan.summary.review_manifest_hash !== input.plan.review_manifest_hash) {
    throw refuse(409, 'plan_stale', 'The server’s plan for this upload differs from the reviewed plan. Re-plan and review again; nothing was written.');
  }
  return plan;
}

/** The organisation contract's re-plan: the reviewed plan, holding no person, affiliation or derived organisation. */
export async function replan(input: ApplyEnvelope): Promise<DirectoryPlan> {
  const plan = await replanReviewed(input);
  if (plan.summary.people !== 0 || plan.summary.affiliations !== 0 || plan.summary.derived_organizations.input !== 0) {
    throw refuse(422, 'people_records_refused', 'Only organisation records are applied here. A row about a person, or one not reviewed as an organisation, is never uploaded (#7739 Q3 B).');
  }
  return plan;
}

/** Planned entries, read from the plan's own entry statements (uid, kind, source, source row id are its first four parameters). */
function plannedEntries(plan: DirectoryPlan) {
  const out = new Map<string, { kind: string; source: string }>();
  for (const b of plan.batches) for (const s of b.statements) {
    if (/^INSERT INTO network_directory_entries\b/.test(s.sql)) out.set(String(s.params[0]), { kind: String(s.params[1]), source: String(s.params[2]) });
  }
  return out;
}

type EntryState = { uid: string; kind: string; display_name: string; website: string | null; profile_url: string | null; publication_status: string;
  verification_status: string; linked_user_id: number | null; linked_company_id: number | null; observed_at: string };

const isProtected = (e: EntryState) => e.publication_status !== 'staged' || e.verification_status !== 'unverified_source_claim'
  || e.linked_user_id !== null || e.linked_company_id !== null;

async function existingEntries(env: Env, sources: string[], planned: Map<string, unknown>) {
  const out = new Map<string, EntryState>();
  for (const source of sources) {
    const rows = (await env.DB.prepare(
      `SELECT uid, kind, display_name, website, profile_url, publication_status, verification_status, linked_user_id, linked_company_id, observed_at
         FROM network_directory_entries WHERE source_uid = ?`,
    ).bind(source).all<EntryState>()).results ?? [];
    for (const r of rows) if (planned.has(r.uid)) out.set(r.uid, r);
  }
  return out;
}

/** Protected entries' facts, so a change to one between the start and the end of a call is caught. */
const fingerprint = (m: Map<string, EntryState>) => canonical([...m.values()].filter(isProtected).sort((a, b) => a.uid < b.uid ? -1 : 1));

/**
 * Latest applicable source wins: when the database already holds a newer observation of a source row than this
 * upload carries, the upload's review is stale (an older acceptance must not land behind a later hold).
 */
async function staleRows(env: Env, records: Record<string, any>[]) {
  const latest = new Map<string, number>();
  for (const r of records) {
    const k = canonical([r.source, r.source_record_id]);
    const t = Date.parse(r.observed_at);
    if (!latest.has(k) || t > latest.get(k)!) latest.set(k, t);
  }
  let stale = 0;
  for (const source of [...new Set(records.map(r => String(r.source)))].sort()) {
    const rows = (await env.DB.prepare(
      'SELECT external_record_id, MAX(observed_at) AS latest FROM network_directory_source_records WHERE source_uid = ? GROUP BY external_record_id',
    ).bind(source).all<{ external_record_id: string; latest: string }>()).results ?? [];
    for (const row of rows) {
      const mine = latest.get(canonical([source, row.external_record_id]));
      if (mine !== undefined && Date.parse(row.latest) > mine) stale++;
    }
  }
  return stale;
}

export type ReadBack = { reconciled: boolean; mismatches: string[]; expected: Record<string, number>; actual: Record<string, number> };

/** Read the run back from the database and hold every count to the plan. */
export async function readBack(env: Env, plan: DirectoryPlan): Promise<ReadBack> {
  const s = plan.summary, run = s.run_uid;
  const expected = {
    checkpoints: s.all_staged_records.input, accepted: s.all_staged_records.accepted, review: s.all_staged_records.review,
    skipped: s.all_staged_records.skipped, private_sources: s.all_staged_records.input, organizations: s.organizations,
    // Zero for an organisation upload (its re-plan refuses any); the people contract's plan names its own (D7674 part 4).
    people: s.people, affiliations: s.affiliations, review_records_without_item: 0,
  };
  const byDisposition = (await env.DB.prepare(
    `SELECT r.disposition AS disposition, COUNT(*) AS n,
            SUM(CASE WHEN p.source_record_uid IS NULL THEN 0 ELSE 1 END) AS private_n,
            SUM(CASE WHEN r.entry_kind = 'person' THEN 1 ELSE 0 END) AS people_n
       FROM network_directory_import_rows i
       JOIN network_directory_source_records r ON r.uid = i.source_record_uid
       LEFT JOIN network_directory_private_sources p ON p.source_record_uid = r.uid
      WHERE i.run_uid = ? GROUP BY r.disposition`,
  ).bind(run).all<{ disposition: string; n: number; private_n: number; people_n: number }>()).results ?? [];
  const pick = (d: string) => Number(byDisposition.find(r => r.disposition === d)?.n ?? 0);
  const sum = (k: 'n' | 'private_n' | 'people_n') => byDisposition.reduce((t, r) => t + Number(r[k] ?? 0), 0);
  const orgs = await env.DB.prepare(
    `SELECT COUNT(DISTINCT e.uid) AS n FROM network_directory_import_rows i
       JOIN network_directory_source_records r ON r.uid = i.source_record_uid AND r.disposition = 'accept'
       JOIN network_directory_entries e ON e.uid = r.entry_uid AND e.kind = 'organization'
      WHERE i.run_uid = ?`,
  ).bind(run).first<{ n: number }>();
  const affiliations = await env.DB.prepare(
    `SELECT COUNT(*) AS n FROM network_directory_affiliations a
      WHERE a.source_record_uid IN (SELECT source_record_uid FROM network_directory_import_rows WHERE run_uid = ?)`,
  ).bind(run).first<{ n: number }>();
  const unreviewed = await env.DB.prepare(
    `SELECT COUNT(DISTINCT r.uid) AS n FROM network_directory_import_rows i
       JOIN network_directory_source_records r ON r.uid = i.source_record_uid AND r.disposition = 'review'
      WHERE i.run_uid = ? AND NOT EXISTS (SELECT 1 FROM network_directory_reviews v WHERE v.source_record_uid = r.uid)`,
  ).bind(run).first<{ n: number }>();
  const actual = {
    checkpoints: sum('n'), accepted: pick('accept'), review: pick('review'), skipped: pick('skip'), private_sources: sum('private_n'),
    organizations: Number(orgs?.n ?? 0), people: sum('people_n'), affiliations: Number(affiliations?.n ?? 0),
    review_records_without_item: Number(unreviewed?.n ?? 0),
  };
  const mismatches = (Object.keys(expected) as (keyof typeof expected)[]).filter(k => expected[k] !== actual[k]);
  return { reconciled: mismatches.length === 0, mismatches, expected, actual };
}

async function runRow(env: Env, uid: string) {
  return env.DB.prepare('SELECT status, snapshot_sha256 FROM network_directory_import_runs WHERE uid = ?').bind(uid)
    .first<{ status: string; snapshot_sha256: string | null }>();
}

/**
 * D10107 (#10107, owner's answer 1A): what the run was applied from, already verified by `replanReviewed`, and who
 * applied it. It runs in the same batch that creates the run, so a run never exists without it, and only while
 * nothing is stored, so a second or concurrent first apply never overwrites it.
 */
const RECORD_SNAPSHOT = `UPDATE network_directory_import_runs
  SET snapshot_sha256 = ?, snapshot_record_count = ?, review_manifest_hash = ?, applied_by = ?
  WHERE uid = ? AND snapshot_sha256 IS NULL`;

/**
 * The planner sorts its rows before it names a run, so the same rows sent in another order name the same run from
 * another snapshot. A run stores one snapshot, so any other is refused. A run from before #10107 stores none, and
 * its resume goes on unrecorded (2A): this upload is not proof of what the earlier call was sent.
 */
function holdToSnapshot(run: { snapshot_sha256: string | null } | null, input: ApplyEnvelope, extra: Record<string, unknown>) {
  if (run?.snapshot_sha256 && run.snapshot_sha256 !== input.snapshot.records_sha256) {
    throw refuse(409, 'run_snapshot_differs', 'This run was first applied from another snapshot than the one in this upload. Send the upload it was started with.', extra);
  }
}

const statements = (env: Env, b: PlanBatch) => b.statements.map(s => env.DB.prepare(s.sql).bind(...s.params));

/**
 * The same database, counting what it runs: one per prepared statement executed, one per statement in a batch.
 * Every read and write of an apply goes through it, so `used` is the call's own share of D1's per-invocation limit.
 */
function metered(env: Env) {
  const meter = { used: 0 };
  const wrap = (stmt: any): any => ({
    inner: stmt,
    bind: (...args: unknown[]) => wrap(stmt.bind(...args)),
    first: (...args: unknown[]) => { meter.used++; return stmt.first(...args); },
    all: () => { meter.used++; return stmt.all(); },
    run: () => { meter.used++; return stmt.run(); },
  });
  const DB = {
    prepare: (sql: string) => wrap(env.DB.prepare(sql)),
    batch: (list: any[]) => { meter.used += list.length; return env.DB.batch(list.map(x => x.inner)); },
  };
  return { env: { ...env, DB } as unknown as Env, meter };
}

export type ApplyResult = {
  status: 'complete' | 'in_progress';
  replayed: boolean;
  /** Whether this call ran any write statement (a plan batch, the review batch or the completion). */
  wrote: boolean;
  run_uid: string;
  applied_batches: number;
  pending_batches: number;
  total_batches: number;
  protected_entries: number;
  /** Statements this call ran against D1, and the per-call budget they stay under. */
  statements_run: number;
  statement_budget: number;
  read_back: ReadBack | null;
  summary: Record<string, unknown>;
};

function summaryOut(plan: DirectoryPlan) {
  const s = plan.summary;
  return { planner_version: s.planner_version, run_uid: s.run_uid, review_manifest_hash: s.review_manifest_hash, records: s.all_staged_records,
    organizations: s.organizations, people: s.people, affiliations: s.affiliations, duplicate_identity_groups: s.duplicate_identity_groups, atomic_batches: s.atomic_batches, statements: s.statements };
}

const mismatch = (rb: ReadBack, extra: Record<string, unknown>) => refuse(409, 'read_back_mismatch',
  'The counts read back from the database do not match the plan, so the run was not marked complete. Nothing more was applied; inspect before retrying.',
  { read_back: rb, ...extra });

/**
 * Apply the reviewed plan's pending batches in order, each atomically, up to `max_batches` and the statement
 * budget, then read back. `complete` only when every checkpoint exists, the counts reconcile and no protected entry
 * changed. Once anything may have been written, every failure leaves as a refusal naming the run, the batches
 * applied and `wrote`, so the route can audit it.
 */
export async function applyOrganisationManifest(rawEnv: Env, input: ApplyEnvelope, appliedBy: number): Promise<ApplyResult> {
  return applyPlan(rawEnv, input, await replan(input), appliedBy);
}

/**
 * D10178 (#10178, owner's answer 1A): the run records the last refusal of its apply, so the runs board can tell a
 * stopped run from one in progress. Written only while the run is still planned, so a completed run is never
 * overwritten; a run that was never created (a refusal before its first batch) has no row and records nothing.
 */
const RECORD_REFUSAL = `UPDATE network_directory_import_runs SET last_refusal_code = ?, last_refused_at = datetime('now')
  WHERE uid = ? AND status = 'planned'`;
/** A call that applied without refusal clears it; the condition keeps an unrefused run's row untouched. */
const CLEAR_REFUSAL = `UPDATE network_directory_import_runs SET last_refusal_code = NULL, last_refused_at = NULL
  WHERE uid = ? AND last_refusal_code IS NOT NULL`;

/**
 * The shared apply of an already re-planned, reviewed plan (organisation and people contracts alike). Every refusal
 * from here on concerns this run, so its code is recorded on the run once per refused call (#10178). The record is
 * best effort: if it cannot be written, the refusal still leaves unchanged.
 */
export async function applyPlan(rawEnv: Env, input: ApplyEnvelope, plan: DirectoryPlan, appliedBy: number): Promise<ApplyResult> {
  const { env, meter } = metered(rawEnv);
  try {
    return await applySteps(env, meter, input, plan, appliedBy);
  } catch (e) {
    if (e instanceof DirectoryRefusal) {
      try { await env.DB.prepare(RECORD_REFUSAL).bind(e.code, plan.summary.run_uid).run(); }
      catch (w) { console.warn('[network_directory_apply] refusal not recorded on the run', (w as Error)?.name ?? 'unknown'); }
    }
    throw e;
  }
}

async function applySteps(env: Env, meter: { used: number }, input: ApplyEnvelope, plan: DirectoryPlan, appliedBy: number): Promise<ApplyResult> {
  const budget = APPLY_LIMITS.STATEMENT_BUDGET;
  const runUid = plan.summary.run_uid;
  const tables = await env.DB.prepare(SCHEMA_PROBE).first<{ n: number }>();
  if (Number(tables?.n ?? 0) !== SCHEMA_TABLES) throw refuse(503, 'schema_not_ready', `The database does not hold the ${APPLY_SCHEMA} tables yet. Release the migration first.`);
  const planned = plannedEntries(plan);
  const sources = [...new Set([...planned.values()].map(p => p.source))].sort();
  const before = await existingEntries(env, sources, planned);
  const protectedCount = [...before.values()].filter(isProtected).length;
  const base = { run_uid: runUid, total_batches: plan.batches.length, protected_entries: protectedCount, statement_budget: budget, summary: summaryOut(plan) };

  const run = await runRow(env, runUid);
  holdToSnapshot(run, input, { run_uid: runUid, applied_batches: 0, wrote: false });
  if (run?.status === 'complete') {
    const rb = await readBack(env, plan);
    if (!rb.reconciled) throw mismatch(rb, { run_uid: runUid, applied_batches: 0, wrote: false });
    return { ...base, status: 'complete', replayed: true, wrote: false, applied_batches: 0, pending_batches: 0, statements_run: meter.used, read_back: rb };
  }
  for (const [uid, e] of before) {
    if (e.kind !== planned.get(uid)!.kind) throw refuse(409, 'entity_kind_conflict', 'A planned entry already exists as the other kind (a person or an organisation). Review the identity; nothing was written.');
  }
  const stale = await staleRows(env, input.records);
  if (stale) throw refuse(409, 'manifest_stale', 'The directory already holds a newer observation of a row in this upload, so its review is stale. Re-plan from the newer source.', { stale_rows: stale });

  const done = new Set(((await env.DB.prepare('SELECT row_key FROM network_directory_import_rows WHERE run_uid = ?')
    .bind(runUid).all<{ row_key: string }>()).results ?? []).map(r => r.row_key));
  const tailBatches = plan.batches.filter(b => b.key === 'duplicate-reviews' || b.key === 'complete');
  const tailKeys = new Set(tailBatches.map(b => b.key));
  const pending = plan.batches.filter(b => b.key === 'prepare' ? !run : !tailKeys.has(b.key) && !done.has(b.key));
  // Kept back in every call: the protected re-read, the review and completion batches, the four read-back counts
  // and the final run read, so the call that applies the last batch can still finish inside the budget.
  // One more for clearing an earlier refusal (#10178), and one for the snapshot read after the run is created (#10107).
  const reserve = sources.length + tailBatches.reduce((n, b) => n + b.statements.length, 0) + 4 + 1 + 1 + 1;
  let applied = 0;
  let wrote = false;
  const progress = (extra: Record<string, unknown> = {}) => ({ run_uid: runUid, applied_batches: applied, pending_batches: pending.length - applied, wrote, ...extra });
  try {
    for (const b of pending.slice(0, input.max_batches)) {
      const list = statements(env, b);
      if (b.key === 'prepare') {
        list.push(env.DB.prepare(RECORD_SNAPSHOT).bind(input.snapshot.records_sha256, input.snapshot.record_count,
          plan.summary.review_manifest_hash, appliedBy, runUid));
      }
      if (meter.used + list.length + reserve > budget) break;
      try { await env.DB.batch(list); }
      catch (e) {
        console.warn('[network_directory_apply] batch failed', (e as Error)?.name ?? 'unknown');
        throw refuse(503, 'apply_batch_failed', 'A batch failed and was rolled back. Every earlier batch is kept; send the same upload again to resume.', progress());
      }
      applied++;
      wrote = true;
      // Another first apply may have created the run between the read above and this batch: its snapshot stands, and
      // an upload that differs stops here, before any record is written.
      if (b.key === 'prepare') holdToSnapshot(await runRow(env, runUid), input, progress());
    }
    if (pending.length && !applied) {
      throw refuse(422, 'plan_exceeds_call_budget', 'The next batch of this plan does not fit in one call’s statement budget. Split the upload; nothing was written.', progress());
    }
    const after = await existingEntries(env, sources, planned);
    if (fingerprint(before) !== fingerprint(after)) throw mismatch(await readBack(env, plan), progress({ protected_entry_changed: true }));
    if (applied < pending.length) {
      if (wrote) await env.DB.prepare(CLEAR_REFUSAL).bind(runUid).run();
      return { ...base, status: 'in_progress', replayed: false, wrote, applied_batches: applied, pending_batches: pending.length - applied, statements_run: meter.used, read_back: null };
    }
    for (const b of tailBatches.filter(b => b.key === 'duplicate-reviews')) { wrote = true; await env.DB.batch(statements(env, b)); }
    const rb = await readBack(env, plan);
    if (!rb.reconciled) throw mismatch(rb, progress());
    for (const b of tailBatches.filter(b => b.key === 'complete')) { wrote = true; await env.DB.batch(statements(env, b)); }
    if ((await runRow(env, runUid))?.status !== 'complete') throw mismatch(rb, progress({ run_not_complete: true }));
    await env.DB.prepare(CLEAR_REFUSAL).bind(runUid).run();
    return { ...base, status: 'complete', replayed: false, wrote, applied_batches: applied, pending_batches: 0, statements_run: meter.used, read_back: rb };
  } catch (e) {
    if (e instanceof DirectoryRefusal) throw e;
    console.warn('[network_directory_apply] step failed', (e as Error)?.name ?? 'unknown');
    throw refuse(503, 'apply_step_failed', 'A step after the batches failed. What was committed is kept and the run is not complete; send the same upload again to resume.', progress());
  }
}
