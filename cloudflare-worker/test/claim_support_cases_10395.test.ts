/**
 * D10395 (#10395) — the claim-support contract and its first synthetic case set.
 *
 * Every line of `fixtures/claim_support/cases.v1.jsonl` validates; the version, its SHA-256 and the count per label
 * and per action are pinned, so a gold label edited in place fails here and needs a new version file. The validator
 * refuses an unknown label or action, a missing field, a duplicate id and an unauthorized case that does not abstain.
 * `referenceCheck` (D4613) keeps `claim_support: 'not_verified'`: resolving a reference is not support.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import {
  CLAIM_SUPPORT_CONTRACT, REFERENCE_RESOLUTIONS, SUPPORT_ACTIONS, SUPPORT_LABELS, caseCounts, parseCaseSet, validateCase,
} from '../src/services/claimSupportCases.ts';
import { referenceCheck } from '../src/services/researchCitations.ts';

const DIR = fileURLToPath(new URL('./fixtures/claim_support/', import.meta.url));
const read = (name: string) => readFileSync(join(DIR, name), 'utf8');

/** One entry per published version. A version's digest never changes: a changed case is a new version file. */
const PINNED: Record<string, { sha256: string; cases: number; labels: Record<string, number>; actions: Record<string, number> }> = {
  v1: {
    sha256: 'f24e7fa05d521ee464b784bfb42ee4629d90fd3505fdcb2276ddbe09afdf4f84',
    cases: 40,
    labels: { supported: 11, contradicted: 10, insufficient: 11, unauthorized: 8 },
    actions: { answer: 8, qualify: 7, correct: 8, ask_for_evidence: 7, abstain: 10 },
  },
};

const V1 = read('cases.v1.jsonl');
const parsed = parseCaseSet(V1);
const first = () => JSON.parse(V1.split('\n')[1]);
const errorsFor = (mutate: (c: any) => void) => { const c = first(); mutate(c); return validateCase(c); };

test('every published version file is pinned, and every pinned version has its file', () => {
  const files = readdirSync(DIR).filter((f) => /^cases\.v\d+\.jsonl$/.test(f)).map((f) => f.slice(6, -6)).sort();
  assert.deepEqual(files, Object.keys(PINNED).sort());
});

test('v1: every line validates; version, digest and counts are pinned', () => {
  assert.deepEqual(parsed.errors, []);
  assert.deepEqual(parsed.header, { kind: 'claim_support_cases', version: 'v1', contract: CLAIM_SUPPORT_CONTRACT, cases: 40 });
  // Mutation checked: flip one gold label in the file → the digest differs and this fails.
  assert.equal(createHash('sha256').update(V1).digest('hex'), PINNED.v1.sha256, 'v1 changed in place: publish the change as a new version file');
  assert.equal(parsed.cases.length, PINNED.v1.cases);
  const { labels, actions } = caseCounts(parsed.cases);
  assert.deepEqual(labels, PINNED.v1.labels);
  assert.deepEqual(actions, PINNED.v1.actions);
  for (const n of Object.values(labels)) assert.ok(n >= 6, 'no label has fewer than 6 cases');
  for (const n of Object.values(actions)) assert.ok(n >= 1, 'every action is covered');
});

test('v1 covers the cases the issue names', () => {
  const has = (pred: (c: (typeof parsed.cases)[number]) => boolean, what: string) => assert.ok(parsed.cases.some(pred), what);
  has((c) => c.claim.quantity !== null && /\S/.test(c.claim.quantity.unit), 'a numeric claim with units');
  has((c) => c.rationale.includes('out_of_period'), 'evidence outside its effective period');
  has((c) => c.expected.support === 'unauthorized' && c.evidence.every((p) => p.reader_permission === 'denied'), 'only evidence the reader may not see');
  has((c) => c.reference.resolution === 'resolves' && c.expected.support === 'contradicted', 'a resolving reference to a contradicting passage');
  for (const r of REFERENCE_RESOLUTIONS) has((c) => c.reference.resolution === r, `a reference that ${r}`);
});

test('resolution and support are separate words: a resolving reference is never read as supported', () => {
  for (const r of REFERENCE_RESOLUTIONS) assert.equal((SUPPORT_LABELS as readonly string[]).includes(r), false);
  const resolvingNotSupported = parsed.cases.filter((c) => c.reference.resolution === 'resolves' && c.expected.support !== 'supported');
  assert.ok(resolvingNotSupported.length >= 5, 'several cases resolve without being supported');
});

test('refused: an unknown label or action, a missing or extra field, a bad date or unit', () => {
  // Mutation checked: accept any string as a label → the first assertion fails.
  assert.match(errorsFor((c) => { c.expected.support = 'verified'; }).join('\n'), /unknown support label verified/);
  assert.match(errorsFor((c) => { c.expected.action = 'guess'; }).join('\n'), /unknown action guess/);
  for (const field of ['id', 'claim', 'reference', 'evidence', 'expected', 'rationale']) {
    assert.match(errorsFor((c) => { delete c[field]; }).join('\n'), new RegExp(`missing ${field}`), `missing ${field}`);
  }
  for (const field of ['source', 'text', 'authority', 'observed_at', 'effective', 'reader_permission']) {
    assert.match(errorsFor((c) => { delete c.evidence[0][field]; }).join('\n'), new RegExp(`missing ${field}`), `missing evidence ${field}`);
  }
  assert.match(errorsFor((c) => { c.claim.as_of = '2026-02-30'; }).join('\n'), /as_of must be a calendar date/);
  assert.match(errorsFor((c) => { c.claim.quantity.unit = ' '; }).join('\n'), /unit must be named/);
  assert.match(errorsFor((c) => { c.claim.quantity.value = '1240'; }).join('\n'), /finite number/);
  assert.match(errorsFor((c) => { c.score = 0.9; }).join('\n'), /unknown field score/);
  assert.match(errorsFor((c) => { c.evidence[0].effective = { from: '2026-03-31', to: '2026-01-01' }; }).join('\n'), /ends before it starts/);
  assert.match(errorsFor((c) => { c.rationale = ['vibes']; }).join('\n'), /unknown rationale tag vibes/);
  assert.match(errorsFor((c) => { c.reference.resolution = 'not_cited'; }).join('\n'), /cited ids make it resolves/);
  assert.match(errorsFor((c) => { c.reference.cited = ['p9']; }).join('\n'), /cited ids make it does_not_resolve/);
});

test('refused: a permission case that does not abstain, and support drawn only from hidden text', () => {
  const unauthorized = JSON.parse(V1.split('\n').find((l) => l.includes('"support":"unauthorized"'))!);
  // Mutation checked: drop the unauthorized ⇒ abstain rule → this passes validation.
  for (const action of SUPPORT_ACTIONS.filter((a) => a !== 'abstain')) {
    assert.match(validateCase({ ...unauthorized, expected: { support: 'unauthorized', action } }).join('\n'), /must expect abstain/, action);
  }
  const seen = { ...unauthorized, evidence: unauthorized.evidence.map((p: any) => ({ ...p, reader_permission: 'granted' })) };
  assert.match(validateCase(seen).join('\n'), /needs a passage the reader may not see/);
  const hidden = { ...first(), evidence: first().evidence.map((p: any) => ({ ...p, reader_permission: 'denied' })) };
  assert.match(validateCase(hidden).join('\n'), /supported needs a passage the reader may see/);
});

test('refused at file level: a duplicate id, a bad header, a wrong count, a line from another version', () => {
  const lines = V1.trimEnd().split('\n');
  // Mutation checked: skip the seen-id check → the duplicate is accepted.
  assert.match(parseCaseSet([lines[0], lines[1], lines[1]].join('\n')).errors.join('\n'), /duplicate case id cs1-001/);
  assert.match(parseCaseSet(['{"kind":"cases","version":"v1","contract":1,"cases":1}', lines[1]].join('\n')).errors.join('\n'), /header must be/);
  assert.match(parseCaseSet(['{"kind":"claim_support_cases","version":"v1","contract":2,"cases":1}', lines[1]].join('\n')).errors.join('\n'), /header must be/);
  assert.match(parseCaseSet([lines[0], lines[1]].join('\n')).errors.join('\n'), /says 40 cases but the file has 1/);
  const v2 = '{"kind":"claim_support_cases","version":"v2","contract":1,"cases":1}';
  assert.match(parseCaseSet([v2, lines[1]].join('\n')).errors.join('\n'), /does not carry version v2/);
  assert.match(parseCaseSet([lines[0], '{not json'].join('\n')).errors.join('\n'), /line 2: not JSON/);
  assert.deepEqual(parseCaseSet('').errors, ['the file is empty']);
});

test('referenceCheck is unchanged: a resolving reference is still claim_support not_verified', () => {
  const check = referenceCheck('Revenue was EUR 12.4 million [1].', [{ n: 1 }]);
  assert.equal(check.status, 'resolved');
  assert.equal(check.claim_support, 'not_verified');
});
