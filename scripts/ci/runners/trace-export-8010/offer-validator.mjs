/** D8010: prototype consumer of one exported trace offer; it checks a `ready` offer against the expected receipt and never upgrades a result. */
import { createHash } from 'node:crypto';
import { lstatSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { basename, join } from 'node:path';
import { receiptIdentity } from '../../runner-admission.mjs';
import { EXPORT_LIMITS } from '../trace-exporter.mjs';

/**
 * PROTOTYPE, not integrated. The acceptance verifier (s38) and the exporter (S09) own integration; this module only
 * shows that the D8010 contract can be checked from the host side with the exporter's own envelope. It reads the
 * offer the exporter in `../trace-exporter.mjs` publishes; it adds no trace parser and no second result ledger: the
 * trace files stay opaque bytes, checked by size and digest, and `merge-test-deps.mjs` still reads them.
 */
export const SCHEMA = 'studioos.trace-export.v1';
/** The exporter's only evidence class. A synthetic or native-unqualified offer is never qualification. */
export const EVIDENCE_CLASSES = Object.freeze(['native-unqualified']);
/** Same pattern as the exporter's reader (`TRACE` in trace-exporter.mjs); the test reads both sources to keep them equal. */
export const TRACE = /^traces\/[1-9][0-9]{0,9}-[0-9]{13}(?:\.[0-9]{1,3})?\.trace\.json$/;
const CONTAINER = /^[a-f0-9]{64}$/, DIGEST = /^sha256:[a-f0-9]{64}$/, SHA = /^[a-f0-9]{40}$/;
const FILE_KEYS = ['bytes', 'digest', 'path', 'sourceGid', 'sourceLinks', 'sourceMode', 'sourceUid', 'type'];
const SEAL_KEYS = ['container', 'evidenceClass', 'files', 'observedTest', 'receipt', 'schema', 'transport'];
/** The binding fields D8010 names, each with its own refusal so a reviewer sees which binding broke. */
const BINDINGS = [['sourceSha', 'seal_candidate_mismatch'], ['planDigest', 'seal_plan_mismatch'], ['logicalShard', 'seal_shard_mismatch'],
  ['childRunId', 'seal_child_mismatch'], ['childAttempt', 'seal_child_mismatch'], ['generation', 'seal_generation_mismatch']];

export class OfferRefusal extends Error { constructor(code) { super(code); this.code = code; } }
const need = (ok, code) => { if (!ok) throw new OfferRefusal(code); };
const sameKeys = (value, keys) => value && typeof value === 'object' && !Array.isArray(value) && JSON.stringify(Object.keys(value).sort()) === JSON.stringify(keys);
const stat = path => { try { return lstatSync(path); } catch (error) { if (error.code === 'ENOENT') return null; throw error; } };
export const ownerOf = identity => `${identity.childRunId}-${identity.childAttempt}-${identity.generation}`;

const privateDir = (path, uid, code) => {
  const st = stat(path);
  need(st && st.isDirectory() && !st.isSymbolicLink() && st.uid === uid && (st.mode & 0o777) === 0o700 && realpathSync(path) === path, code);
};
/** A sealed file: regular, one link, the listener's, 0400. Anything else is not the exporter's output. */
const sealedFile = (path, uid, code) => {
  const st = stat(path);
  need(st && st.isFile() && !st.isSymbolicLink() && st.nlink === 1 && st.uid === uid && (st.mode & 0o7777) === 0o400, code);
  return st;
};

function checkExpected(expected) {
  const id = receiptIdentity(expected ?? {});
  need(SHA.test(id.sourceSha ?? '') && DIGEST.test(id.planDigest ?? '') && typeof id.logicalShard === 'string'
    && ['childRunId', 'childAttempt', 'generation'].every(key => Number.isSafeInteger(id[key]) && id[key] > 0), 'expected_identity_invalid');
  return id;
}

function checkSeal(seal, id, owner, limits) {
  need(sameKeys(seal, SEAL_KEYS), 'seal_shape_refused');
  need(seal.schema === SCHEMA, 'seal_schema_unsupported');
  need(EVIDENCE_CLASSES.includes(seal.evidenceClass), 'seal_evidence_class_refused');
  const want = JSON.parse(JSON.stringify(id));
  need(sameKeys(seal.receipt, Object.keys(want).sort()), 'seal_identity_mismatch');
  for (const [key, code] of BINDINGS) need(seal.receipt[key] === want[key], code);
  need(JSON.stringify(receiptIdentity(seal.receipt)) === JSON.stringify(want), 'seal_identity_mismatch');
  need(sameKeys(seal.container, ['id', 'owner']) && CONTAINER.test(seal.container.id) && seal.container.owner === owner, 'seal_container_mismatch');
  const t = seal.transport;
  need(sameKeys(t, ['archiveBytes', 'complete', 'expandedBytes', 'format']) && t.format === 'uncompressed-ustar', 'seal_transport_refused');
  need(t.complete === true, 'evidence_incomplete');
  need(Number.isSafeInteger(t.archiveBytes) && t.archiveBytes > 0 && t.archiveBytes <= limits.archiveBytes, 'seal_archive_limit');
  need(Array.isArray(seal.files) && seal.files.length > 0, 'evidence_missing_traces');
  need(seal.files.length <= limits.files, 'seal_file_count_limit');
  const paths = new Set();
  let total = 0;
  for (const f of seal.files) {
    need(sameKeys(f, FILE_KEYS) && f.type === 'file', 'seal_file_refused');
    need(TRACE.test(f.path), 'seal_path_refused');
    need(!paths.has(f.path), 'seal_duplicate_path'); paths.add(f.path);
    need(f.sourceUid === 10000 && f.sourceGid === 10000 && f.sourceLinks === 1 && [0o600, 0o644].includes(f.sourceMode), 'seal_source_identity_refused');
    need(Number.isSafeInteger(f.bytes) && f.bytes > 0 && f.bytes <= limits.fileBytes, 'seal_file_size_limit');
    need((total += f.bytes) <= limits.totalBytes, 'seal_expanded_size_limit');
    need(DIGEST.test(f.digest), 'seal_file_refused');
  }
  need(t.expandedBytes === total, 'seal_inventory_mismatch');
  return total;
}

/**
 * Check the one offer for `expected` under `stagingRoot` (`<stagingRoot>/<run>-<attempt>-<generation>/ready`).
 * Returns `{ state: 'admitted', ... }` or `{ state: 'unavailable' | 'incomplete' | 'refused', reason }`. Never
 * throws for a hostile offer. An admitted offer is still `qualified: false`: it proves bytes, not a native run.
 */
export function validateOffer({ stagingRoot, expected, uid = process.getuid?.(), limits = EXPORT_LIMITS }) {
  try {
    const id = checkExpected(expected), owner = ownerOf(id);
    need(typeof stagingRoot === 'string' && stagingRoot.startsWith('/'), 'offer_stage_unconfigured');
    if (!stat(stagingRoot)) return { state: 'unavailable', reason: 'evidence_unavailable' };
    privateDir(stagingRoot, uid, 'offer_stage_unsafe');
    const leaf = join(stagingRoot, owner);
    if (!stat(leaf)) return { state: 'unavailable', reason: 'evidence_unavailable' };
    privateDir(leaf, uid, 'offer_stage_unsafe');
    const entries = readdirSync(leaf).sort();
    // pending/ without ready/ is an export that never reached its publication point: incomplete, never a pass.
    if (!entries.includes('ready')) return entries.every(e => e === 'pending') ? { state: 'incomplete', reason: 'evidence_incomplete' } : { state: 'refused', reason: 'offer_unexpected_entry' };
    need(entries.length === 1, 'offer_unexpected_entry');
    const ready = join(leaf, 'ready');
    privateDir(ready, uid, 'offer_stage_unsafe');
    const inside = readdirSync(ready).sort();
    if (!inside.includes('COMPLETE.json')) return { state: 'incomplete', reason: 'evidence_incomplete' };
    need(JSON.stringify(inside) === JSON.stringify(['COMPLETE.json', 'traces']), 'offer_unexpected_entry');
    const sealPath = join(ready, 'COMPLETE.json');
    need(sealedFile(sealPath, uid, 'seal_file_unsafe').size <= limits.sealBytes, 'seal_size_limit');
    const raw = readFileSync(sealPath, 'utf8');
    let seal;
    try { seal = JSON.parse(raw); } catch { throw new OfferRefusal('seal_malformed'); }
    // The exporter writes compact JSON and one LF; any other encoding of the same values was not written by it.
    need(raw === JSON.stringify(seal) + '\n', 'seal_malformed');
    const total = checkSeal(seal, id, owner, limits);
    const traces = join(ready, 'traces');
    privateDir(traces, uid, 'offer_stage_unsafe');
    const names = readdirSync(traces).sort();
    need(JSON.stringify(names) === JSON.stringify(seal.files.map(f => basename(f.path)).sort()), 'offer_inventory_mismatch');
    for (const f of seal.files) {
      const path = join(traces, basename(f.path));
      need(sealedFile(path, uid, 'offer_file_unsafe').size === f.bytes, 'offer_truncated');
      need('sha256:' + createHash('sha256').update(readFileSync(path)).digest('hex') === f.digest, 'offer_digest_mismatch');
    }
    return { state: 'admitted', qualified: false, evidenceClass: seal.evidenceClass, owner, files: seal.files.length, bytes: total, observedTest: seal.observedTest };
  } catch (error) {
    return { state: 'refused', reason: error instanceof OfferRefusal ? error.code : 'offer_unreadable' };
  }
}

/**
 * Duplicate or conflicting logical results: every other leaf in the stage that admits as an offer for the same
 * candidate, plan and logical shard is a second producer. The prototype refuses both rather than choose; which
 * attempt supersedes another is the coordinator's authority (s39), not this consumer's.
 */
export function selectOffer({ stagingRoot, expected, uid = process.getuid?.(), limits = EXPORT_LIMITS }) {
  const own = validateOffer({ stagingRoot, expected, uid, limits });
  if (own.state !== 'admitted') return own;
  const id = receiptIdentity(expected);
  for (const name of readdirSync(stagingRoot).sort()) {
    if (name === own.owner) continue;
    const match = /^([1-9][0-9]*)-([1-9][0-9]*)-([1-9][0-9]*)$/.exec(name);
    if (!match) return { state: 'refused', reason: 'offer_unexpected_entry' };
    const [childRunId, childAttempt, generation] = match.slice(1).map(Number);
    const other = validateOffer({ stagingRoot, expected: { ...id, childRunId, childAttempt, generation }, uid, limits });
    // A leaf that does not admit under the same candidate, plan and shard is not a competing result for this one.
    if (other.state === 'admitted') return { state: 'refused', reason: 'evidence_conflicting', competing: name };
  }
  return own;
}

/**
 * What the acceptance verifier may conclude from the supervisor's outcome (`classifyOutcome` in runner-execution.mjs),
 * its test observation and the offer check. The test result, its exit and the cleanup state pass through unchanged; evidence can only take
 * acceptance away. A missing outcome (host loss) is unknown, never a pass.
 */
export function acceptanceInput({ outcome, observedTest, evidence }) {
  const known = outcome && typeof outcome.result === 'string';
  const testResult = known ? outcome.result : 'unknown';
  const category = known ? outcome.category : 'infrastructure';
  const exitCode = known && Number.isSafeInteger(outcome.code) ? outcome.code : null;
  const cleanupComplete = known && outcome.cleanupComplete === true;
  let available = evidence?.state === 'admitted', reason = available ? null : evidence?.reason ?? 'evidence_unavailable';
  // An offer whose sealed test observation disagrees with the supervisor's is not this run's evidence.
  if (available && (!observedTest || evidence.observedTest?.status !== observedTest.status || evidence.observedTest?.exitCode !== observedTest.exitCode)) { available = false; reason = 'evidence_outcome_conflict'; }
  return { testResult, category, exitCode, cleanupComplete, evidence: available ? 'available' : 'unavailable', evidenceReason: reason,
    acceptable: category === 'success' && testResult === 'success' && cleanupComplete && available, qualified: false };
}
