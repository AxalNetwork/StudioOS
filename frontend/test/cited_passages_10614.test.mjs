// D10614 part 1 (#10614): the pages say why the Worker withheld a cited passage. A withheld passage is never described as
// "not recorded", nor as one that "remains", and nothing offers to copy its words.
//   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/cited_passages_10614.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { withheldWhy } from '../src/pages/research/roomLibraryModel.js';
import { answerWithCitations } from '../src/pages/research/researchStates.js';
import { FINDING_ERRORS, citationPanel } from '../src/pages/research/researchFindings.js';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
const withheld = (reason) => ({ n: 1, title: 'Cohorts.csv', page: 2, chunk: 0, passage: null, withheld: { reason } });

test('every reason the Worker gives has words, and the three that are not a lapsed grant have their own', () => {
  const worker = read('../../cloudflare-worker/src/services/citedPassages.ts');
  const own = [...worker.match(/WITHHELD_REASONS = \[\.\.\.LOST_REASONS, ([^\]]+)\]/)[1].matchAll(/'([a-z_]+)'/g)].map((m) => m[1]);
  assert.deepEqual(own, ['removed_from_library', 'source_unconfirmed', 'unreadable']);
  const lapsed = withheldWhy(withheld('revoked'));
  assert.match(lapsed, /data room no longer gives you this file/);
  assert.equal(new Set([lapsed, ...own.map((r) => withheldWhy(withheld(r)))]).size, 4);
  assert.match(withheldWhy(withheld('unreadable')), /could not check.*try again/i, 'a failed check is not a lost right');
  for (const none of [null, {}, { withheld: null }, { passage: 'words' }]) assert.equal(withheldWhy(none), null);
});

test('Copy with citations says the passage is withheld and why, and still copies the ones that are not', () => {
  const text = answerWithCitations({ answer: 'It held [1] [2] [3].', citations: [withheld('expired'), { n: 2, title: 'Own.pdf', passage: 'Eleven weeks.' }, { n: 3, title: 'Old.pdf' }] });
  assert.match(text, /\[1\] Cohorts\.csv.*\n {4}Passage withheld\. The data room no longer gives you this file\./);
  assert.match(text, /“Eleven weeks\.”/);
  assert.match(text, /\[3\] Old\.pdf\n {4}Passage not recorded for this answer\./);
});

test('a finding’s citation panel carries the reason, and does not say a withheld passage remains', () => {
  const gone = citationPanel({ ...withheld('removed_from_library'), availability: 'removed' });
  assert.deepEqual([gone.passage, gone.note], [null, null]);
  assert.match(gone.withheld, /no longer in your Library/);
  const kept = citationPanel({ n: 1, title: 'Own.pdf', passage: 'Eleven weeks.', availability: 'removed', withheld: null });
  assert.deepEqual([kept.passage, kept.withheld], ['Eleven weeks.', null]);
  assert.match(kept.note, /only the passage recorded with this finding remains/);
  assert.match(FINDING_ERRORS.source_unreadable, /Nothing was saved/);
});

test('the two pages show the reason where the passage would be', () => {
  const ask = read('../src/pages/research/AskZone.jsx');
  assert.match(ask, /room\?\.lost \|\| withheldWhy\(ct\) \? \(\s*<p[^>]*data-testid=\{`ask-passage-withheld-/);
  assert.match(ask, /withheldWhy\(ct\) \? \(\s*<p[^>]*data-testid="ask-source-sheet-withheld"/);
  assert.match(ask, /availKey === 'gone' && !withheldWhy\(ct\)/);
  assert.match(read('../src/pages/research/ProjectFindings.jsx'), /p\.withheld \? <p[^>]*data-testid="citation-panel-withheld"/);
});
