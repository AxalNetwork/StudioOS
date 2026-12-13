// D7727 (#7727): the study report prints the brief under the eight headings ProjectBrief.jsx draws. The brief stores
// no heading, so the report keeps them as a constant; this test fails the moment the two lists differ.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../..', import.meta.url));
const read = (p) => readFileSync(root + p, 'utf8');
/** The string items of one array literal, read as text: `name = [ '…', '…' ]`. */
function listOf(src, pattern) {
  const m = pattern.exec(src);
  assert.ok(m, `no list matching ${pattern}`);
  return [...m[1].matchAll(/'([^']*)'/g)].map((x) => x[1]);
}

test('the report keeps the brief headings ProjectBrief.jsx draws, in order', () => {
  const page = listOf(read('frontend/src/pages/research/ProjectBrief.jsx'), /const headings = \[([^\]]*)\]/);
  const report = listOf(read('cloudflare-worker/src/services/studyReport.ts'), /export const BRIEF_HEADINGS = \[([^\]]*)\]/);
  assert.equal(page.length, 8);
  assert.deepEqual(report, page);
});

test('a ticked section is printed as the author’s mark, never as reviewed', () => {
  const src = read('cloudflare-worker/src/services/studyReport.ts');
  assert.match(src, /export const REVIEWED_LABEL = 'Marked reviewed by the author';/);
  assert.doesNotMatch(src, /'Reviewed'/);
});
