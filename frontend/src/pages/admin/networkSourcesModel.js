/**
 * D9070 (#9070): Admin › Network sources, the words and checks (pure, no React).
 *
 * The console sends one thing: a reviewed organisation upload to `POST /admin/organisation-apply` (D7674 part 2).
 * Before it is sent, `preflightUpload` reads the file in the browser and refuses anything the owner ruled out
 * (#7739 Q3 B, #7674, #7681): a person row or person-only key, a contact column, an email value, a personal profile
 * link, a derived organisation, or another contract. A refused file is never sent, so a mistake never reaches the
 * Worker, which checks the same rules again. The people apply is not authorised and nothing here builds one.
 */

export const ORGANISATION_CONTRACT = 'network-directory-organisation-apply-v1';
/** The Worker's own ceiling (`APPLY_LIMITS.MAX_BODY_BYTES`): a larger file is refused before it is read. */
export const MAX_UPLOAD_BYTES = 4 * 1024 * 1024;

const CONTACT_FIELD = /e-?mail|phone|mobile|\btel\b|whats\s?app|telegram|twitter|contact|address|\bcell\b/i;
const EMAIL_VALUE = /[^\s@<>"']+@[^\s@<>"']+\.[a-z]{2,}/i;
/** A personal LinkedIn profile link anywhere in a string: refused wherever it appears, so a plain substring test. */
const PERSONAL_PROFILE = 'linkedin.com/in/';
const hasPersonalProfile = (s) => s.toLowerCase().includes(PERSONAL_PROFILE);
const PERSON_ROW_KEYS = ['affiliation_disposition', 'title', 'title_disposition'];
const SQL_KEYS = ['batches', 'statements', 'sql', 'params'];

const isObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

function strings(value, out = []) {
  if (typeof value === 'string') out.push(value);
  else if (Array.isArray(value)) value.forEach((v) => strings(v, out));
  else if (isObject(value)) for (const [k, v] of Object.entries(value)) { out.push(k); strings(v, out); }
  return out;
}

const refused = (code, sentence) => ({ ok: false, code, sentence });

/**
 * The reviewed upload, read in the browser before it is sent. `{ ok: true, upload, facts }` or
 * `{ ok: false, code, sentence }`. Never returns a cell's value: `facts` holds counts, ids and digests only.
 */
export function preflightUpload(text, byteLength = typeof text === 'string' ? text.length : 0) {
  if (byteLength > MAX_UPLOAD_BYTES) return refused('body_too_large', 'The file is larger than the 4 MB the Worker accepts. Split the upload; nothing was sent.');
  let upload;
  try { upload = JSON.parse(text); } catch { return refused('invalid_json', 'The file is not JSON. Choose the upload the offline planner wrote; nothing was sent.'); }
  if (!isObject(upload)) return refused('invalid_json', 'The file is not a JSON object. Choose the upload the offline planner wrote; nothing was sent.');
  if (Object.keys(upload).some((k) => SQL_KEYS.includes(k)) || (isObject(upload.plan) && Object.keys(upload.plan).some((k) => SQL_KEYS.includes(k)))) {
    return refused('submitted_sql_refused', 'The file carries statements. An upload carries records and a review manifest only; nothing was sent.');
  }
  if (upload.contract !== ORGANISATION_CONTRACT) {
    return refused('contract_unknown', 'This is not an organisation upload. Only organisation records are applied here; people records are not imported (#7739 Q3 B). Nothing was sent.');
  }
  const records = Array.isArray(upload.records) ? upload.records : [];
  const manifest = isObject(upload.manifest) ? upload.manifest : {};
  const rows = Array.isArray(manifest.rows) ? manifest.rows : [];
  if (!records.length) return refused('records_invalid', 'The file holds no organisation records. Nothing was sent.');
  for (const s of strings([records, manifest])) {
    if (EMAIL_VALUE.test(s)) return refused('contact_field_refused', 'The file carries an email address. Contact values are never uploaded (#7739 Q3 B). Nothing was sent.');
    if (hasPersonalProfile(s)) return refused('personal_profile_refused', 'The file carries a personal LinkedIn profile link. Links to people are never uploaded (#7739 Q3 B). Nothing was sent.');
  }
  for (const r of records) {
    const fields = isObject(r) && isObject(r.raw_fields) ? Object.keys(r.raw_fields) : [];
    if (fields.some((f) => CONTACT_FIELD.test(f))) return refused('contact_field_refused', 'The file carries a contact column. Contact columns are never uploaded (#7739 Q3 B). Nothing was sent.');
  }
  for (const row of rows) {
    if (!isObject(row) || row.entity_kind !== 'organization' || PERSON_ROW_KEYS.some((k) => Object.hasOwn(row, k))) {
      return refused('people_records_refused', 'A manifest row is about a person, or was not reviewed as an organisation. People records are never uploaded (#7739 Q3 B). Nothing was sent.');
    }
  }
  if (Array.isArray(manifest.organizations) ? manifest.organizations.length : manifest.organizations !== undefined) {
    return refused('derived_organizations_refused', 'Derived organisations come from person rows, which are not uploaded (#7739 Q3 B). Nothing was sent.');
  }
  const snapshot = isObject(upload.snapshot) ? upload.snapshot : {};
  const plan = isObject(upload.plan) ? upload.plan : {};
  const sources = [...new Set(records.map((r) => (isObject(r) && typeof r.source === 'string' ? r.source : '')).filter(Boolean))].sort();
  return {
    ok: true,
    upload,
    facts: {
      target_environment: typeof upload.target_environment === 'string' ? upload.target_environment : null,
      schema: typeof upload.schema === 'string' ? upload.schema : null,
      planner_version: typeof upload.planner_version === 'string' ? upload.planner_version : null,
      record_count: records.length,
      declared_count: Number.isInteger(snapshot.record_count) ? snapshot.record_count : null,
      records_sha256: typeof snapshot.records_sha256 === 'string' ? snapshot.records_sha256 : null,
      run_uid: typeof plan.run_uid === 'string' ? plan.run_uid : null,
      review_manifest_hash: typeof plan.review_manifest_hash === 'string' ? plan.review_manifest_hash : null,
      manifest_rows: rows.length,
      sources,
    },
  };
}

/** Readiness blockers (`services/networkDirectory.ts` `readiness`), in words. */
export const BLOCKER_WORDS = Object.freeze({
  no_source_record: 'No source record',
  same_time_conflict: 'Two observations at the same time disagree',
  latest_observation_not_accepted: 'Latest observation is held or skipped',
  open_review: 'Open identity review',
});
export const blockerWord = (code) => BLOCKER_WORDS[code] || 'Blocked';

export const PUBLICATION_WORDS = Object.freeze({ staged: 'Staged', published: 'Published', suppressed: 'Suppressed', archived: 'Archived' });
export const REVIEW_WORDS = Object.freeze({ pending: 'Pending', kept_separate: 'Kept separate', resolved: 'Resolved by merge', dismissed: 'Dismissed' });

/** A review whose either side is a person: shown by kind only, never decided here (people are not imported). */
export const reviewTouchesPerson = (r) => r?.record?.entry_kind === 'person' || r?.candidate?.entry_kind === 'person';

/** A fresh idempotency key the Worker accepts (8 to 120 of letters, digits, `. _ : -`). */
export function idempotencyKey(prefix = 'nsrc') {
  const rand = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
  return `${prefix}:${rand}`;
}

/**
 * The apply's answer, as the console reads it. A partial result names its counts (#9070 acceptance): batches
 * applied in this call, pending and total, and, when the read-back ran, every count that did or did not reconcile.
 */
export function applyOutcome(result) {
  if (!isObject(result)) return { kind: 'unknown', headline: 'The answer could not be read. Read the run again before sending it twice.', counts: [] };
  const n = (v) => (Number.isFinite(Number(v)) ? Number(v) : null);
  const counts = [
    ['Batches applied in this call', n(result.applied_batches)],
    ['Batches pending', n(result.pending_batches)],
    ['Batches in the plan', n(result.total_batches)],
    ['Protected entries left as they were', n(result.protected_entries)],
  ];
  if (result.status === 'complete') {
    return {
      kind: result.replayed ? 'noop' : 'complete',
      headline: result.replayed ? 'No-op replay. This run was already complete; nothing was written.' : 'Applied and read back. Every count reconciles with the plan; entries stay staged until published.',
      counts,
    };
  }
  if (result.status === 'in_progress') {
    return {
      kind: 'partial',
      headline: `Partial: ${n(result.applied_batches) ?? 0} of ${n(result.total_batches) ?? 0} batches are applied and ${n(result.pending_batches) ?? 0} are pending. Send the same upload again to resume; an applied batch is never run twice.`,
      counts,
    };
  }
  return { kind: 'unknown', headline: 'The answer could not be read. Read the run again before sending it twice.', counts };
}

/** A refusal from the apply (`e.code`, `e.data`): resumable when the Worker says earlier batches are kept. */
export function applyRefusal(error) {
  const code = error?.code || null;
  const data = isObject(error?.data) ? error.data : {};
  const resumable = code === 'apply_batch_failed' || code === 'apply_step_failed';
  const held = code === 'production_apply_held';
  const counts = [];
  if (Number.isFinite(Number(data.applied_batches))) counts.push(['Batches applied before it stopped', Number(data.applied_batches)]);
  if (Number.isFinite(Number(data.pending_batches))) counts.push(['Batches pending', Number(data.pending_batches)]);
  if (Number.isFinite(Number(data.stale_rows))) counts.push(['Rows with a newer observation', Number(data.stale_rows)]);
  return {
    code,
    held,
    resumable,
    wrote: data.wrote === true,
    sentence: error?.message || 'The apply was refused.',
    counts,
    mismatches: isObject(data.read_back) && Array.isArray(data.read_back.mismatches) ? data.read_back.mismatches : [],
  };
}

/* ── Import runs (D10090, `GET /network/directory/admin/import-runs`) ───── */

export const RUN_STATUS_WORDS = Object.freeze({ planned: 'Planned, not complete', complete: 'Complete and read back' });

/**
 * D10178 (#10178): the reason a stopped run shows, for each refusal the Worker records on a run (`applyPlan` in
 * `services/networkDirectoryApply.ts`). A code not listed here still shows, as itself, never as in progress.
 */
export const RUN_REFUSAL_WORDS = Object.freeze({
  apply_batch_failed: 'a batch failed and was rolled back; earlier batches are kept',
  apply_step_failed: 'a step after the batches failed; what was committed is kept',
  read_back_mismatch: 'the counts read back did not match the plan',
  manifest_stale: 'a newer observation of a row already exists',
  entity_kind_conflict: 'a planned entry exists as the other kind',
  plan_exceeds_call_budget: 'the next batch does not fit in one call',
  schema_not_ready: 'the directory tables were not ready',
  run_snapshot_differs: 'the upload was not the snapshot this run started from',
});

/**
 * One run as the runs board shows it. Every figure is the Worker's: plan counts are what the reviewed plan expected,
 * checkpoint counts are what the apply wrote. A field the run does not record (`not_recorded`) is null here, so the
 * board says Not recorded, never 0. The snapshot's digest and count, the review hash and the actor's user id are stored
 * from the run's first apply (#10107); an earlier run has none of them.
 */
export function runView(run) {
  const missing = new Set(Array.isArray(run?.not_recorded) ? run.not_recorded : []);
  const planned = run?.planned || {};
  const applied = run?.applied || {};
  const input = Number.isInteger(planned.input) ? planned.input : null;
  const rows = Number.isInteger(applied.rows) ? applied.rows : null;
  const refusal = run?.status === 'planned' && isObject(run?.refusal) && typeof run.refusal.code === 'string' && run.refusal.code ? run.refusal : null;
  return {
    uid: run?.uid || '',
    mapping: run?.mapping_version || null,
    status: run?.status || null,
    /** A planned run whose last apply call was refused shows the refusal, never the planned wording (#10178). */
    refusal: refusal ? { code: refusal.code, at: refusal.at || null, reason: RUN_REFUSAL_WORDS[refusal.code] || refusal.code } : null,
    statusWord: refusal ? `Refused: ${RUN_REFUSAL_WORDS[refusal.code] || refusal.code}` : RUN_STATUS_WORDS[run?.status] || 'Not recorded',
    started: run?.started_at || null,
    completed: missing.has('completed_at') ? null : run?.completed_at || null,
    sources: missing.has('sources') || !Array.isArray(run?.sources) ? null : run.sources.map((s) => s.name),
    planned: { input, accepted: planned.accepted ?? null, review: planned.review ?? null, skipped: planned.skipped ?? null },
    applied: { rows, accepted: applied.accepted ?? null, review: applied.review ?? null, skipped: applied.skipped ?? null },
    /** A planned run that has written some, not all, of its rows: the board names both counts. */
    partial: run?.status === 'planned' && rows !== null && input !== null && rows > 0 && rows < input,
    snapshot: missing.has('snapshot_version') ? null : run?.snapshot_version || null,
    snapshotSha: missing.has('snapshot_sha256') ? null : run?.snapshot_sha256 || null,
    snapshotRecords: missing.has('snapshot_record_count') ? null : run?.snapshot_record_count ?? null,
    reviewHash: missing.has('review_manifest_hash') ? null : run?.review_manifest_hash || null,
    actor: missing.has('applied_by') ? null : run?.applied_by ?? null,
  };
}
