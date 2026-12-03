#!/usr/bin/env node
/** D8010: run every SYNTHETIC fixture through the exporter's reader and the offer prototype; optionally write the archive vectors with checksums. */
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { classifyOutcome } from '../../runner-execution.mjs';
import { ustarReader } from '../trace-exporter.mjs';
import { ARCHIVE_VECTORS, OFFER_VECTORS, OUTCOME_VECTORS, exportOffer, receipt } from './fixtures.mjs';
import { acceptanceInput, selectOffer, validateOffer } from './offer-validator.mjs';

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

export function readArchive(bytes) {
  const r = ustarReader({ onFile: () => {} });
  try { for (let i = 0; i < bytes.length; i += 4093) r.push(bytes.subarray(i, i + 4093)); r.end(); return 'accept'; }
  catch (error) { return error.code ?? 'unexpected'; }
}

export async function runOffer(vector) {
  const root = mkdtempSync(join(tmpdir(), 'offer-8010-'));
  try {
    const stagingRoot = join(root, 'trace-export');
    const ready = await exportOffer(stagingRoot);
    if (vector.extra) await exportOffer(stagingRoot, vector.extra);
    vector.mutate?.(ready, stagingRoot, root);
    const check = vector.select ? selectOffer : validateOffer;
    const result = check({ stagingRoot, expected: vector.expected ?? receipt() });
    return result.state === 'admitted' ? 'admitted' : `${result.state}:${result.reason}`;
  } finally { rmSync(root, { recursive: true, force: true }); }
}

export function runOutcome(vector) {
  const outcome = vector.run ? classifyOutcome(vector.run) : null;
  const evidence = vector.evidence === 'admitted' ? { state: 'admitted', observedTest: vector.sealTest ?? { phase: 'test', ...vector.run.test } }
    : vector.evidence === 'refused' ? { state: 'refused', reason: 'offer_digest_mismatch' } : { state: 'unavailable', reason: 'evidence_unavailable' };
  const answer = acceptanceInput({ outcome, observedTest: vector.run ? { phase: 'test', ...vector.run.test } : null, evidence });
  const differs = Object.entries(vector.expect).filter(([key, value]) => answer[key] !== value).map(([key]) => key);
  return { answer, differs };
}

/** Every expectation in the set, as one list of `{ kind, name, expected, actual }`. */
export async function runFixtures() {
  const rows = [];
  for (const [name, build, expected] of ARCHIVE_VECTORS) rows.push({ kind: 'archive', name, expected, actual: readArchive(build()) });
  for (const vector of OFFER_VECTORS) rows.push({ kind: 'offer', name: vector.name, expected: vector.expect, actual: await runOffer(vector) });
  for (const vector of OUTCOME_VECTORS) {
    const { differs } = runOutcome(vector);
    rows.push({ kind: 'outcome', name: vector.name, expected: 'match', actual: differs.length ? `differs:${differs.join(',')}` : 'match' });
  }
  return rows;
}

/** `--write <dir>`: a new directory (never an existing one) with each archive vector and a SHA-256 manifest. */
export function writeArchives(out) {
  mkdirSync(out, { mode: 0o755 }); // refuses an existing directory: a fixture set is never overwritten in place
  const manifest = { schema: 'studioos.trace-export-fixtures.v1', synthetic: true, claims: 'none: no live export, host-loss cleanup or pilot acceptance', vectors: [] };
  for (const [name, build, expect] of ARCHIVE_VECTORS) {
    const bytes = build();
    writeFileSync(join(out, `${name}.tar`), bytes, { flag: 'wx' });
    manifest.vectors.push({ file: `${name}.tar`, bytes: bytes.length, sha256: sha256(bytes), expect });
  }
  writeFileSync(join(out, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', { flag: 'wx' });
  return manifest;
}

async function main(args) {
  const rows = await runFixtures();
  const bad = rows.filter(row => row.expected !== row.actual);
  for (const row of bad) console.error(`mismatch ${row.kind} ${row.name}: expected ${row.expected}, got ${row.actual}`);
  const count = kind => rows.filter(row => row.kind === kind).length;
  console.log(`SYNTHETIC trace-export fixtures (D8010): ${count('archive')} archive, ${count('offer')} offer, ${count('outcome')} outcome vectors; ${rows.length - bad.length} matched, ${bad.length} mismatched.`);
  console.log('No live trace export, host-loss cleanup or pilot acceptance is claimed by this run.');
  const at = args.indexOf('--write');
  if (at >= 0) {
    if (!args[at + 1]) throw new Error('Usage: consume-fixtures.mjs [--write <new-directory>]');
    const manifest = writeArchives(resolve(args[at + 1]));
    console.log(`Wrote ${manifest.vectors.length} synthetic archive vectors and manifest.json to ${args[at + 1]}.`);
  }
  return bad.length ? 1 : 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then(code => { process.exitCode = code; }, error => { console.error(`consume-fixtures: ${error.message}`); process.exitCode = 1; });
}
