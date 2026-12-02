/** D8010: the deterministic SYNTHETIC fixture set for trace export: archive vectors, offer vectors and outcome vectors. */
import { spawn } from 'node:child_process';
import { chmodSync, linkSync, mkdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createTraceExporter, EXPORT_LIMITS } from '../trace-exporter.mjs';

/**
 * Every fact here is SYNTHETIC: the archives are built in this file, not copied out of a container, and the offers
 * are written by the real exporter from those archives with a stand-in engine. Nothing here is native export,
 * host-loss cleanup or pilot evidence. Same inputs give the same bytes on every run (fixed mtimes and owners).
 */
export const SYNTHETIC = true;
export const CONTAINER_ID = 'c'.repeat(64);
const NOW = 1800000000000;
/** A full receipt in the shape `runner-admission.mjs` admits; every value is synthetic. */
export const receipt = (over = {}) => ({
  version: 1, requestId: 'synthetic-8010-0001', repository: 'AxalNetwork/StudioOS', logicalShard: 'worker-2-of-6', event: 'push',
  parentRunId: 101, parentAttempt: 1, parentWorkflowId: 11, sourceSha: 'a'.repeat(40), queueBaseSha: null,
  planDigest: 'sha256:' + 'd'.repeat(64), planArtifactId: 31, executorSha: 'e'.repeat(40), profile: 'linux-x64',
  generation: 1, childRunId: 202, childAttempt: 1, startDeadline: NOW + 60000, executionDeadline: NOW + 1500000, ...over,
});
export const OWNER = '202-1-1';
export const TRACES = Object.freeze(['traces/123-1795283662320.83.trace.json', 'traces/124-1795283662419.369.trace.json']);
/** Trace bodies in the unchanged D5608 tracer's record shape (`test-tracer.mjs`); the consumer never parses them. */
export const traceBody = n => Buffer.from(JSON.stringify({ test: `frontend/test/synthetic_${n}.test.mjs`, isTest: true, wallMs: 10 * n, exitCode: 0, opaque: false,
  reads: [], directories: [], modules: [], probes: { hits: [], misses: [] }, sqlite: [], children: [] }));

// ── USTAR archive vectors ─────────────────────────────────────────────────
function header({ name, size = 0, type = '0', mode = 0o644, uid = 10000, gid = 10000, linkname = '', magic = 'ustar\0', version = '00' }) {
  const b = Buffer.alloc(512);
  const put = (at, len, value) => b.write(value, at, len, 'latin1');
  const oct = (at, len, n) => put(at, len, n.toString(8).padStart(len - 1, '0') + '\0');
  put(0, 100, name); oct(100, 8, mode); oct(108, 8, uid); oct(116, 8, gid); oct(124, 12, size); oct(136, 12, 1700000000);
  b[156] = type.charCodeAt(0); put(157, 100, linkname); put(257, 6, magic); put(263, 2, version);
  b.fill(32, 148, 156);
  let sum = 0; for (const byte of b) sum += byte;
  put(148, 8, sum.toString(8).padStart(6, '0') + '\0 ');
  return b;
}
const pad = data => Buffer.concat([data, Buffer.alloc((512 - (data.length % 512)) % 512)]);
const file = (name, data, opts = {}) => Buffer.concat([header({ name, size: data.length, ...opts }), pad(data)]);
const dir = () => header({ name: 'traces/', type: '5', mode: 0o755 });
const archive = (...parts) => Buffer.concat([...parts, Buffer.alloc(1024)]);
export const validArchive = () => archive(dir(), file(TRACES[0], traceBody(1)), file(TRACES[1], traceBody(2)));

/**
 * Each vector is run through the exporter's own `ustarReader` with the default EXPORT_LIMITS. `expect` is `accept`
 * or the refusal code. The traversal, link, identity, duplicate and oversize cases are the ones #8010 names.
 */
export const ARCHIVE_VECTORS = Object.freeze([
  ['valid-two-traces', validArchive, 'accept'],
  ['valid-no-directory-header', () => archive(file(TRACES[0], traceBody(1))), 'accept'],
  ['valid-mode-0600', () => archive(dir(), file(TRACES[0], traceBody(1), { mode: 0o600 })), 'accept'],
  ['traversal-dotdot', () => archive(dir(), file('traces/../123-1795283662320.trace.json', traceBody(1))), 'archive_path_refused'],
  ['traversal-absolute', () => archive(file('/traces/123-1795283662320.trace.json', traceBody(1))), 'archive_path_refused'],
  ['nested-path', () => archive(dir(), file('traces/a/123-1795283662320.trace.json', traceBody(1))), 'archive_path_refused'],
  ['symlink-member', () => archive(dir(), header({ name: TRACES[0], type: '2', linkname: '/etc/passwd' })), 'archive_member_type_refused'],
  ['hardlink-member', () => archive(dir(), file(TRACES[0], traceBody(1)), header({ name: TRACES[1], type: '1', linkname: TRACES[0] })), 'archive_member_type_refused'],
  ['regular-file-with-linkname', () => archive(dir(), file(TRACES[0], traceBody(1), { linkname: '/etc/shadow' })), 'archive_link_refused'],
  ['wrong-source-owner', () => archive(dir(), file(TRACES[0], traceBody(1), { uid: 0, gid: 0 })), 'archive_source_identity_refused'],
  ['setuid-mode', () => archive(dir(), file(TRACES[0], traceBody(1), { mode: 0o4755 })), 'archive_source_identity_refused'],
  ['duplicate-logical-trace', () => archive(dir(), file(TRACES[0], traceBody(1)), file(TRACES[0], traceBody(2))), 'archive_duplicate_path'],
  ['gzip-transport', () => Buffer.from([0x1f, 0x8b, 8, 0, 0, 0, 0, 0, 0, 3, ...Buffer.alloc(502)]), 'archive_compressed_refused'],
  ['gnu-format', () => archive(header({ name: 'traces/', type: '5', magic: 'ustar ', version: ' \0' })), 'archive_format_unsupported'],
  ['truncated-member', () => validArchive().subarray(0, 1100), 'archive_truncated'],
  ['oversized-declared-file', () => archive(dir(), header({ name: TRACES[0], size: EXPORT_LIMITS.fileBytes + 1 })), 'archive_file_size_limit'],
  ['too-many-files', () => archive(...Array.from({ length: EXPORT_LIMITS.files + 1 }, (_, i) => file(`traces/${i + 1}-1795283662320.trace.json`, Buffer.from('{}')))), 'archive_file_count_limit'],
]);

// ── Offer vectors ─────────────────────────────────────────────────────────
/** Write the valid offer with the real exporter: pause and copy are stand-ins, every byte after that is the exporter's. */
export async function exportOffer(stagingRoot, { bytes = validArchive(), rcpt = receipt(), owner = OWNER, observedTest = { phase: 'test', status: 'success', exitCode: 0 } } = {}) {
  const source = join(stagingRoot, '..', `archive-${owner}.tar`);
  writeFileSync(source, bytes);
  const exporter = createTraceExporter({ stagingRoot, engine: async () => '', spawnCopy: () => spawn('/bin/cat', [source], { stdio: ['ignore', 'pipe', 'ignore'] }) });
  const result = await exporter({ receipt: rcpt, container: { id: CONTAINER_ID, owner }, observedTest, deadline: Date.now() + 60000 });
  rmSync(source);
  if (result.state !== 'complete') throw new Error(`synthetic export did not complete: ${result.reason}`);
  return join(stagingRoot, owner, 'ready');
}
/** Edit a sealed (0400) file or directory in place, as a tampering host process would, then reseal it. */
const writable = (path, edit, mode = 0o400) => { chmodSync(path, 0o600); edit(); chmodSync(path, mode); };
const inDir = (path, edit) => { chmodSync(path, 0o700); edit(); };
const sealOf = ready => JSON.parse(readFileSync(join(ready, 'COMPLETE.json'), 'utf8'));
const reseal = (ready, change) => {
  const path = join(ready, 'COMPLETE.json'), seal = sealOf(ready); change(seal);
  writable(path, () => writeFileSync(path, JSON.stringify(seal) + '\n'));
};
const sealIdentity = key => (ready, v) => reseal(ready, s => { s.receipt[key] = v; });

/**
 * Each vector exports the valid offer, applies one change and names what the consumer must answer: `admitted`, or
 * the state/reason. `mutate(ready, stagingRoot, root)` runs on the exported tree. `expected` overrides the receipt the consumer checks against; `select` uses `selectOffer`.
 */
export const OFFER_VECTORS = Object.freeze([
  { name: 'valid-offer', expect: 'admitted' },
  { name: 'no-offer-host-lost', mutate: (ready, root) => rmSync(root, { recursive: true, force: true }), expect: 'unavailable:evidence_unavailable' },
  { name: 'no-leaf-for-this-context', expected: receipt({ childRunId: 203 }), expect: 'unavailable:evidence_unavailable' },
  { name: 'pending-only-never-published', mutate: ready => renameSync(ready, join(ready, '..', 'pending')), expect: 'incomplete:evidence_incomplete' },
  { name: 'seal-missing', mutate: ready => inDir(ready, () => rmSync(join(ready, 'COMPLETE.json'))), expect: 'incomplete:evidence_incomplete' },
  { name: 'transport-incomplete', mutate: ready => reseal(ready, s => { s.transport.complete = false; }), expect: 'refused:evidence_incomplete' },
  { name: 'wrong-candidate-sha', mutate: (ready) => sealIdentity('sourceSha')(ready, 'b'.repeat(40)), expect: 'refused:seal_candidate_mismatch' },
  { name: 'wrong-plan-digest', mutate: (ready) => sealIdentity('planDigest')(ready, 'sha256:' + 'f'.repeat(64)), expect: 'refused:seal_plan_mismatch' },
  { name: 'wrong-logical-shard', mutate: (ready) => sealIdentity('logicalShard')(ready, 'worker-3-of-6'), expect: 'refused:seal_shard_mismatch' },
  { name: 'wrong-child-run', mutate: (ready) => sealIdentity('childRunId')(ready, 999), expect: 'refused:seal_child_mismatch' },
  { name: 'wrong-generation', mutate: (ready) => sealIdentity('generation')(ready, 2), expect: 'refused:seal_generation_mismatch' },
  { name: 'wrong-other-receipt-field', mutate: (ready) => sealIdentity('executorSha')(ready, 'f'.repeat(40)), expect: 'refused:seal_identity_mismatch' },
  { name: 'extra-receipt-field', mutate: ready => reseal(ready, s => { s.receipt.trusted = true; }), expect: 'refused:seal_identity_mismatch' },
  { name: 'container-owner-mismatch', mutate: ready => reseal(ready, s => { s.container.owner = '202-1-2'; }), expect: 'refused:seal_container_mismatch' },
  { name: 'unknown-evidence-class', mutate: ready => reseal(ready, s => { s.evidenceClass = 'native-qualified'; }), expect: 'refused:seal_evidence_class_refused' },
  { name: 'unknown-schema', mutate: ready => reseal(ready, s => { s.schema = 'studioos.trace-export.v2'; }), expect: 'refused:seal_schema_unsupported' },
  { name: 'seal-not-compact', mutate: ready => writable(join(ready, 'COMPLETE.json'), () => writeFileSync(join(ready, 'COMPLETE.json'), JSON.stringify(sealOf(ready), null, 1) + '\n')), expect: 'refused:seal_malformed' },
  { name: 'seal-traversal-path', mutate: ready => reseal(ready, s => { s.files[0].path = 'traces/../123-1795283662320.83.trace.json'; }), expect: 'refused:seal_path_refused' },
  { name: 'seal-duplicate-path', mutate: ready => reseal(ready, s => { s.files[1].path = s.files[0].path; }), expect: 'refused:seal_duplicate_path' },
  { name: 'seal-oversized-file', mutate: ready => reseal(ready, s => { s.files[0].bytes = EXPORT_LIMITS.fileBytes + 1; }), expect: 'refused:seal_file_size_limit' },
  { name: 'seal-too-many-files', mutate: ready => reseal(ready, s => { s.files = Array.from({ length: EXPORT_LIMITS.files + 1 }, () => s.files[0]); }), expect: 'refused:seal_file_count_limit' },
  { name: 'seal-expanded-total-mismatch', mutate: ready => reseal(ready, s => { s.transport.expandedBytes += 1; }), expect: 'refused:seal_inventory_mismatch' },
  { name: 'trace-truncated', mutate: ready => { const p = join(ready, TRACES[0]); writable(p, () => writeFileSync(p, traceBody(1).subarray(0, 10))); }, expect: 'refused:offer_truncated' },
  { name: 'trace-substituted', mutate: ready => { const p = join(ready, TRACES[0]); writable(p, () => writeFileSync(p, Buffer.from(traceBody(1).toString().replace('"exitCode":0', '"exitCode":7')))); }, expect: 'refused:offer_digest_mismatch' },
  { name: 'trace-extra-file', mutate: ready => inDir(join(ready, 'traces'), () => writeFileSync(join(ready, 'traces', '9-1795283662320.trace.json'), '{}', { mode: 0o400 })), expect: 'refused:offer_inventory_mismatch' },
  { name: 'trace-missing-file', mutate: ready => inDir(join(ready, 'traces'), () => rmSync(join(ready, TRACES[1]))), expect: 'refused:offer_inventory_mismatch' },
  { name: 'trace-symlink', mutate: ready => inDir(join(ready, 'traces'), () => { rmSync(join(ready, TRACES[0])); symlinkSync('/etc/hostname', join(ready, TRACES[0])); }), expect: 'refused:offer_file_unsafe' },
  { name: 'trace-hardlinked', mutate: (ready, stagingRoot, root) => linkSync(join(ready, TRACES[0]), join(root, 'outside-link')), expect: 'refused:offer_file_unsafe' },
  { name: 'trace-writable-mode', mutate: ready => chmodSync(join(ready, TRACES[0]), 0o600), expect: 'refused:offer_file_unsafe' },
  { name: 'ready-world-readable', mutate: ready => chmodSync(ready, 0o755), expect: 'refused:offer_stage_unsafe' },
  { name: 'ready-unexpected-entry', mutate: ready => mkdirSync(join(ready, 'more'), { mode: 0o700 }), expect: 'refused:offer_unexpected_entry' },
  { name: 'leaf-ready-and-pending', mutate: ready => mkdirSync(join(ready, '..', 'pending'), { mode: 0o700 }), expect: 'refused:offer_unexpected_entry' },
  { name: 'competing-offer-same-shard', select: true, extra: { rcpt: receipt({ childRunId: 204 }), owner: '204-1-1' }, expect: 'refused:evidence_conflicting' },
  { name: 'other-shard-offer-ignored', select: true, extra: { rcpt: receipt({ childRunId: 205, logicalShard: 'worker-5-of-6' }), owner: '205-1-1' }, expect: 'admitted' },
]);

// ── Outcome vectors: what the acceptance verifier may conclude ────────────
const ok = { status: 'success', exitCode: 0 };
/**
 * `run` is `classifyOutcome`'s input (runner-execution.mjs), `evidence` the offer check. `expect` is the
 * `acceptanceInput` answer the vector pins; `sealTest` is the observation the offer sealed when it differs from `run.test`. `run: null` is a lost host: no outcome reached the verifier.
 */
export const OUTCOME_VECTORS = Object.freeze([
  { name: 'pass-with-evidence', run: { install: ok, test: ok, exported: { state: 'complete' }, cleanup: { state: 'complete' } }, evidence: 'admitted', expect: { testResult: 'success', exitCode: 0, evidence: 'available', acceptable: true } },
  { name: 'real-failure-export-failed', run: { install: ok, test: { status: 'failure', exitCode: 3 }, exported: { state: 'failed' }, cleanup: { state: 'complete' } }, evidence: 'unavailable', expect: { testResult: 'test_failure', exitCode: 3, evidence: 'unavailable', acceptable: false } },
  { name: 'real-failure-cleanup-failed', run: { install: ok, test: { status: 'failure', exitCode: 1 }, exported: { state: 'complete' }, cleanup: { state: 'failed' } }, evidence: 'admitted', expect: { testResult: 'test_failure', exitCode: 1, cleanupComplete: false, acceptable: false } },
  { name: 'pass-export-failed', run: { install: ok, test: ok, exported: { state: 'failed' }, cleanup: { state: 'complete' } }, evidence: 'unavailable', expect: { testResult: 'export_failure', exitCode: 1, acceptable: false } },
  { name: 'pass-offer-refused', run: { install: ok, test: ok, exported: { state: 'complete' }, cleanup: { state: 'complete' } }, evidence: 'refused', expect: { testResult: 'success', evidence: 'unavailable', evidenceReason: 'offer_digest_mismatch', acceptable: false } },
  { name: 'pass-cleanup-incomplete', run: { install: ok, test: ok, exported: { state: 'complete' }, cleanup: { state: 'failed' } }, evidence: 'admitted', expect: { testResult: 'cleanup_failure', category: 'incomplete_cleanup', acceptable: false } },
  { name: 'cancelled-no-traces', run: { install: ok, test: { status: 'cancelled' }, exported: { state: 'failed' }, cleanup: { state: 'complete' }, aborted: true }, evidence: 'unavailable', expect: { testResult: 'cancelled', exitCode: 130, acceptable: false } },
  { name: 'timed-out-no-traces', run: { install: ok, test: { status: 'timed_out' }, exported: { state: 'failed' }, cleanup: { state: 'complete' } }, evidence: 'unavailable', expect: { testResult: 'timed_out', exitCode: 124, acceptable: false } },
  { name: 'host-lost', run: null, evidence: 'unavailable', expect: { testResult: 'unknown', exitCode: null, acceptable: false } },
  { name: 'unknown-test-with-evidence', run: { install: ok, test: { status: 'unknown' }, exported: { state: 'complete' }, cleanup: { state: 'complete' } }, evidence: 'admitted', expect: { testResult: 'unknown', acceptable: false } },
  { name: 'seal-claims-pass-supervisor-saw-failure', sealTest: { phase: 'test', ...ok }, run: { install: ok, test: { status: 'failure', exitCode: 2 }, exported: { state: 'complete' }, cleanup: { state: 'complete' } }, evidence: 'admitted', expect: { testResult: 'test_failure', exitCode: 2, evidence: 'unavailable', evidenceReason: 'evidence_outcome_conflict', acceptable: false } },
]);
