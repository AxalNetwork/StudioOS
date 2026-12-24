/**
 * D10614 part 3 (#10614): which statements of an Ask answer rest on a source that changed or can no longer be read.
 * Pure: synthetic answers and citations as the Worker serves them.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/cited_conclusions_10614.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { CONCLUSION_STATES, citedStatements, conclusionsOf } from '../src/services/citedConclusions.ts';
import { servable } from '../src/services/citedPassages.ts';

const split = (answer: string | null) => citedStatements(answer).map((s) => [s.text, ...s.groups]);
const source = (n: number, state: string | null, document_uid = `doc-${n}`) => ({
  n, document_uid, passage: state === 'lost' ? null : 'words',
  ...(state === 'lost' ? { withheld: { reason: 'revoked' } } : state === null ? {} : { source_version: { state } }),
});
const states = (answer: string, citations: any[]) => conclusionsOf(answer, citations).map((c) => c.state);

test('a statement is the text its references close, one for each group of references', () => {
  assert.deepEqual(split('A paid 4.1 million [1], and B paid 2 [2]. C paid none [3].'), [['A paid 4.1 million', [1]], ['B paid 2', [2]], ['C paid none', [3]]]);
  assert.deepEqual(split('It grew [1][2], [3]; it hired [4].'), [['It grew', [1, 2, 3]], ['it hired', [4]]], 'adjacent references back one statement');
  assert.deepEqual(split('It grew [1, 3].\nIt hired [2-4].'), [['It grew', [1, 3]], ['It hired', [2, 3, 4]]]);
  assert.deepEqual(split('Paid out. [1] Then it grew [2].'), [['Paid out.', [1]], ['Then it grew', [2]]], 'references after the full stop belong to the sentence before');
});

test('a reference inside a sentence makes the sentence one statement, and an uncited sentence is not one', () => {
  assert.deepEqual(split('According to [1], retention held.'), [['According to [1], retention held.', [1]]]);
  assert.deepEqual(split('It grew [1] and later [2] shrank.'), [['It grew [1] and later [2] shrank.', [1], [2]]]);
  assert.deepEqual(split('Nothing cited here. **Rounds** closed [1].\n- A point [2]'), [['Rounds closed', [1]], ['A point', [2]]]);
  assert.deepEqual(split('Paid out:\n[1]'), [['[1]', [1]]], 'a reference with no words of its own is still shown, never as an empty statement');
  assert.deepEqual([split(null), split(''), split('No reference [see note].')], [[], [], []]);
});

test('only the statements that rely on the source that moved are affected', () => {
  for (const moved of ['changed', 'lost']) {
    assert.deepEqual(states('A paid [1]. B paid [2]. C paid [1][3].', [source(1, moved), source(2, 'same'), source(3, 'same')]), ['affected', 'intact', 'independent'], moved);
  }
  assert.deepEqual(conclusionsOf('C paid [1][3].', [source(1, 'changed'), source(3, 'same')])[0], { text: 'C paid', state: 'independent', refs: [{ n: 1, state: 'changed' }, { n: 3, state: 'same' }] }, 'n is the citation’s own number, not its place');
});

test('two passages of one document are not independent evidence', () => {
  // The stored states can differ for one document when only one citation recorded its version.
  assert.deepEqual(states('A paid [1][2].', [source(1, 'changed', 'doc'), source(2, 'same', 'doc')]), ['affected']);
});

test('references apart in one sentence may back different halves of it, so the worst decides', () => {
  assert.deepEqual(states('A paid [1] while B [2] did not.', [source(1, 'changed'), source(2, 'same')]), ['affected']);
  assert.deepEqual(states('A paid [1] while B [2] did not.', [source(1, 'same'), source(2, 'not_read')]), ['unchecked']);
});

test('what could not be compared is not called intact, unless another source still holds', () => {
  for (const state of ['not_recorded', 'not_read', 'unreadable']) {
    assert.deepEqual(states('A paid [1]. B paid [1][2].', [source(1, state), source(2, 'same')]), ['unchecked', 'intact'], state);
    assert.deepEqual(states('A paid [1][2].', [source(1, state), source(2, 'changed')]), ['affected'], state);
  }
  assert.deepEqual(states('A paid [1].', [{ n: 1, document_uid: 'd', passage: null, withheld: { reason: 'unreadable' } }]), ['unchecked'], 'a failed check is not a lost source');
});

test('with nothing to compare: a removed own upload and the oldest citations hold; one with no passage left cannot say', () => {
  assert.deepEqual(states('A [1].', [source(1, null)]), ['intact']);
  assert.deepEqual(states('A [1].', [{ n: 1, title: 'Old' }]), ['intact']);
  assert.deepEqual(states('A [1].', [{ n: 1, document_uid: 'gone', passage: null }]), ['unchecked']);
});

test('a source the answer was never given is left out, and a citation stored without a number counts by its place', () => {
  assert.deepEqual(conclusionsOf('A [1]. B [7]. C [1][7].', [source(1, 'same')]).map((c) => [c.text, c.refs.map((r) => r.n)]), [['A', [1]], ['C', [1]]]);
  assert.deepEqual(states('A [2].', [{ title: 'first' }, { ...source(2, 'changed'), n: null }]), ['affected']);
  assert.deepEqual(conclusionsOf(null, [source(1, 'changed')]), []);
  assert.equal(new Set(CONCLUSION_STATES).size, 4);
});

test('a citation stored without its passage is still compared, unless its source cannot be read', () => {
  const own = { withheld: null, room: false, read: true, indexed_at: null, versions: [] };
  const cite = { n: 1, document_uid: 'd' };
  assert.deepEqual((servable([cite], new Map([['d', own]])) as any)[0].source_version.state, 'same');
  assert.deepEqual(servable([cite], new Map([['d', { ...own, room: true, withheld: 'revoked' as const }]])), [cite]);
});
