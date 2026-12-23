/**
 * D10492 (#10492): the release manifest, one JSON record and digest of what a production release is. The pure half of
 * `../release-manifest.mjs`: validation, the two digests, the field-by-field diff, and the workflow-shape check.
 *
 * - The candidate part needs no credential: source commit, lockfile hashes, Node and Wrangler versions, and every
 *   migration with its hash, in the order the runner applies them. Admission records it before the review.
 * - The release part is known only inside the deploy job. `manifestDigest` covers it and the candidate digest.
 * - The provider's version id is written after the upload and is in neither digest.
 *
 * Every field is listed here and every value has to match its pattern, so a variable or secret value has nowhere to go.
 * A field nobody could read is `null` and named in `notRecorded`; it is never filled in.
 */
import { createHash } from 'node:crypto';

export const MANIFEST_SCHEMA = 1;
export const LOCKFILES = Object.freeze(['frontend/package-lock.json', 'cloudflare-worker/package-lock.json']);

/** Release fields that may be `null`, and what that means. The module inventory is always null until #10277 is built. */
export const NOT_RECORDED = Object.freeze({
  previousVersionId: 'no single version served all traffic, or the deployments could not be read',
  rollbackClass: 'the rollback class was not written (D7151)',
  moduleInventoryDigest: 'no module inventory is produced yet (#10277)',
});

const HASH = /^[0-9a-f]{64}$/;
const COMMIT = /^[0-9a-f]{40}$/;
const VERSION = /^\d{1,4}\.\d{1,4}\.\d{1,4}$/;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const MIGRATION = /^[0-9]{3,12}[a-z]?_[A-Za-z0-9._-]{1,200}\.sql$/;
const NUMBER = /^[1-9][0-9]{0,19}$/;
const CLASS = /^(auto|auto-additive|manual)$/;

export const sha256 = (data) => createHash('sha256').update(data).digest('hex');

/** An object with no key outside `keys`; a missing one fails its own check. The error never prints a value. */
function shape(value, keys, where) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`release manifest: ${where} is not an object`);
  for (const key of Object.keys(value)) if (!keys.includes(key)) throw new Error(`release manifest: ${where} has a field that is not allowed: ${key}`);
  return value;
}
function text(value, pattern, where) {
  if (typeof value !== 'string' || !pattern.test(value)) throw new Error(`release manifest: ${where} is missing or malformed`);
  return value;
}
const optional = (value, pattern, where) => (value === null ? null : text(value, pattern, where));

const CANDIDATE = ['schema', 'sourceSha', 'lockfiles', 'nodeVersion', 'wranglerResolved', 'migrations'];

/** The candidate part, validated and in its fixed key order. */
export function candidatePart(input) {
  const c = shape({ schema: MANIFEST_SCHEMA, ...input }, CANDIDATE, 'candidate');
  if (c.schema !== MANIFEST_SCHEMA) throw new Error('release manifest: candidate.schema is not supported');
  shape(c.lockfiles, LOCKFILES, 'candidate.lockfiles');
  if (!Array.isArray(c.migrations) || !c.migrations.length) throw new Error('release manifest: candidate.migrations is empty');
  const migrations = c.migrations.map((m, i) => {
    shape(m, ['name', 'sha256'], `candidate.migrations[${i}]`);
    return { name: text(m.name, MIGRATION, `candidate.migrations[${i}].name`), sha256: text(m.sha256, HASH, `candidate.migrations[${i}].sha256`) };
  });
  if (new Set(migrations.map((m) => m.name)).size !== migrations.length) throw new Error('release manifest: candidate.migrations names a file twice');
  return {
    schema: MANIFEST_SCHEMA,
    sourceSha: text(c.sourceSha, COMMIT, 'candidate.sourceSha'),
    lockfiles: Object.fromEntries(LOCKFILES.map((f) => [f, text(c.lockfiles[f], HASH, `candidate.lockfiles.${f}`)])),
    nodeVersion: text(c.nodeVersion, VERSION, 'candidate.nodeVersion'),
    wranglerResolved: text(c.wranglerResolved, VERSION, 'candidate.wranglerResolved'),
    migrations,
  };
}

/** sha256 of the candidate part's JSON in its fixed key order. */
export const candidateDigest = (candidate) => sha256(JSON.stringify(candidatePart(candidate)));

const RELEASE = ['wranglerInstalled', 'assetsDigest', 'pendingMigrations', 'previousVersionId', 'rollbackClass', 'runId', 'runAttempt'];

/** The release part, validated and in its fixed key order. `moduleInventoryDigest` cannot be passed in. */
function releasePart(input) {
  const r = shape(input, RELEASE, 'release');
  if (!Array.isArray(r.pendingMigrations)) throw new Error('release manifest: release.pendingMigrations is not a list');
  const part = {
    wranglerInstalled: text(r.wranglerInstalled, VERSION, 'release.wranglerInstalled'),
    assetsDigest: text(r.assetsDigest, HASH, 'release.assetsDigest'),
    pendingMigrations: r.pendingMigrations.map((name, i) => text(name, MIGRATION, `release.pendingMigrations[${i}]`)),
    previousVersionId: optional(r.previousVersionId, UUID, 'release.previousVersionId'),
    rollbackClass: optional(r.rollbackClass, CLASS, 'release.rollbackClass'),
    moduleInventoryDigest: null,
    runId: text(r.runId, NUMBER, 'release.runId'),
    runAttempt: text(r.runAttempt, NUMBER, 'release.runAttempt'),
  };
  return { ...part, notRecorded: Object.fromEntries(Object.keys(NOT_RECORDED).filter((f) => part[f] === null).map((f) => [f, NOT_RECORDED[f]])) };
}

/** The whole manifest, with both digests and no published version yet. */
export function completeManifest(candidate, release) {
  const c = candidatePart(candidate);
  const body = { schema: MANIFEST_SCHEMA, candidateDigest: candidateDigest(c), candidate: c, release: releasePart(release) };
  return { ...body, manifestDigest: sha256(JSON.stringify(body)), publishedVersionId: null };
}

/** A manifest read back from a file, or an error when it is not exactly what `completeManifest` wrote. */
export function readManifest(value) {
  const m = shape(value, ['schema', 'candidateDigest', 'candidate', 'release', 'manifestDigest', 'publishedVersionId'], 'manifest');
  const { moduleInventoryDigest, notRecorded, ...release } = m.release ?? {};
  const rebuilt = { ...completeManifest(m.candidate, release), publishedVersionId: optional(m.publishedVersionId, UUID, 'publishedVersionId') };
  if (JSON.stringify(rebuilt) !== JSON.stringify(m)) throw new Error('release manifest: the file does not match its own digests');
  return rebuilt;
}

/** The manifest with the provider's version id. Neither digest changes. A different id is never written over one. */
export function withPublishedVersion(manifest, id) {
  const m = readManifest(manifest);
  text(id, UUID, 'the published version id');
  if (m.publishedVersionId && m.publishedVersionId !== id) throw new Error('release manifest: another published version id is already recorded');
  return { ...m, publishedVersionId: id };
}

function diffMigrations(a, b) {
  const left = new Map(a.map((m) => [m.name, m.sha256]));
  const right = new Map(b.map((m) => [m.name, m.sha256]));
  const changed = [...new Set([...left.keys(), ...right.keys()])].filter((name) => left.get(name) !== right.get(name)).map((name) => `migrations.${name}`);
  const shared = (list, other) => list.map((m) => m.name).filter((name) => other.has(name)).join('\n');
  return shared(a, right) === shared(b, left) ? changed : [...changed, 'migrations.order'];
}

/** The name of every field in which two candidate parts differ. */
export function diffCandidates(a, b) {
  const [x, y] = [candidatePart(a), candidatePart(b)];
  return [
    ...['sourceSha', 'nodeVersion', 'wranglerResolved'].filter((f) => x[f] !== y[f]),
    ...LOCKFILES.filter((f) => x.lockfiles[f] !== y.lockfiles[f]).map((f) => `lockfiles.${f}`),
    ...diffMigrations(x.migrations, y.migrations),
  ];
}

/** The name of every field in which two whole manifests differ. A difference in `notRecorded` follows from its field. */
export function diffManifests(a, b) {
  const [x, y] = [readManifest(a), readManifest(b)];
  const release = Object.keys(x.release).filter((f) => f !== 'notRecorded' && JSON.stringify(x.release[f]) !== JSON.stringify(y.release[f]));
  return [...diffCandidates(x.candidate, y.candidate), ...release.map((f) => `release.${f}`),
    ...(x.publishedVersionId === y.publishedVersionId ? [] : ['publishedVersionId'])];
}

/**
 * Whether the deploy job holds the candidate admission recorded.
 *
 * @param {object} o
 * @param {object} o.recorded        the candidate part admission wrote
 * @param {string} o.expectedDigest  the digest admission handed over by itself, not in the file
 * @param {object} o.actual          the candidate part of the deploy job's own checkout
 * @param {string|null} o.wranglerInstalled
 * @param {{ file: string, checksum: string }[]|null} o.pending  the plan's pending rows; null when unreadable
 * @returns {string[]} the fields that are not proven; empty when the identity holds
 */
export function unprovenFields({ recorded, expectedDigest, actual, wranglerInstalled, pending }) {
  const hashes = new Map(candidatePart(actual).migrations.map((m) => [m.name, m.sha256]));
  return [
    ...(candidateDigest(recorded) === expectedDigest ? [] : ['candidateDigest']),
    ...diffCandidates(recorded, actual),
    ...(wranglerInstalled === actual.wranglerResolved ? [] : ['wranglerInstalled']),
    ...(Array.isArray(pending) ? pending.filter((p) => !p?.checksum || hashes.get(p.file) !== p.checksum).map((p) => `pendingMigrations.${p?.file}`) : ['pendingMigrations']),
  ];
}

const CLI = 'node scripts/release-manifest.mjs';
const MIGRATE = /migrate-d1\.mjs\s+--remote(?![^\n]*--dry-run)/;
const PUBLISH = /wrangler(\.js)?\s+deploy\s/;

/**
 * What is wrong with the shape of the deploy workflow, given as the parsed YAML; empty when nothing is. The candidate
 * must be recorded before the review, by a job with no environment and no secret, and proven in the deploy job by a
 * step that can stop it before the first migration.
 */
export function releaseWorkflowProblems(workflow) {
  const problems = [];
  const { admission, deploy } = workflow?.jobs ?? {};
  if (!admission || !deploy) return ['the admission or the deploy job is missing'];
  const steps = (job) => (Array.isArray(job.steps) ? job.steps : []);
  const at = (job, test) => steps(job).map((s, i) => (test(String(s?.run ?? '').trim()) ? i : -1)).filter((i) => i >= 0);
  const soft = (step) => step['continue-on-error'] !== undefined && step['continue-on-error'] !== false;

  if (admission.environment !== undefined) problems.push('the admission job enters an environment, so the candidate is not recorded before the review');
  if (/\bsecrets\b/.test(JSON.stringify(admission))) problems.push('the admission job reads a secret');
  const candidate = at(admission, (run) => run === `${CLI} candidate "$RUNNER_TEMP/release-candidate.json"`);
  if (candidate.length !== 1) problems.push('the admission job does not record the candidate in exactly one step');
  else {
    const step = steps(admission)[candidate[0]];
    if (soft(step)) problems.push('the candidate step may fail without stopping the release');
    if (!step.id || admission.outputs?.candidate_digest !== `\${{ steps.${step.id}.outputs.digest }}`) problems.push('the admission job does not hand over the candidate digest');
  }

  if (![deploy.needs].flat().includes('admission')) problems.push('the deploy job does not wait for admission');
  const migrate = at(deploy, (run) => MIGRATE.test(run));
  const publish = at(deploy, (run) => PUBLISH.test(run));
  if (!migrate.length) problems.push('the deploy job has no migration step to come before');
  if (!publish.length) problems.push('the deploy job has no publish step to come before');
  const firstWrite = Math.min(...migrate, ...publish);
  let before = -1;
  for (const command of ['verify', 'complete']) {
    const found = at(deploy, (run) => run === `${CLI} ${command} "$RUNNER_TEMP/release-evidence"`);
    if (found.length !== 1) { problems.push(`the deploy job does not run \`${command}\` alone in exactly one step`); continue; }
    const step = steps(deploy)[found[0]];
    if (soft(step) || step.if !== undefined) problems.push(`\`${command}\` can be skipped or can fail without stopping the release`);
    if (step.env?.RELEASE_CANDIDATE_DIGEST !== '${{ needs.admission.outputs.candidate_digest }}') problems.push(`\`${command}\` is not given the digest admission recorded`);
    if (found[0] > firstWrite) problems.push(`\`${command}\` does not come before the migration and publish steps`);
    if (found[0] < before) problems.push('`complete` comes before `verify`');
    before = found[0];
  }
  const append = at(deploy, (run) => run.includes(`${CLI} append-version `));
  if (append.length !== 1 || append[0] < Math.max(...publish)) problems.push('the published version id is not recorded in one step after the publish step');
  return problems;
}
