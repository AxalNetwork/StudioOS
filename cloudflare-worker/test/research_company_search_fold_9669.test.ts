/** D9669 (#9669): golden cases for the pure, versioned Research Company search fold. */
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  foldResearchCompanySearch as fold,
  RESEARCH_COMPANY_SEARCH_FOLD_VERSION,
} from '../src/services/researchCompanySearchFold.ts';

const equivalences = [
  ['Ø ø', 'o o'],
  ['Æ æ', 'ae ae'],
  ['Œ œ', 'oe oe'],
  ['ẞ ß', 'ss ss'],
  ['Ł ł', 'l l'],
  ['Đ đ', 'd d'],
  ['Ð ð', 'd d'],
  ['Þ þ', 'th th'],
  ['I ı İ i', 'i i i i'],
] as const;

const golden = [
  ...equivalences,
  ['PÄÄTÖS OY', 'paatos oy'],
  ['ÅLESUND ØKONOMI', 'alesund okonomi'],
  ['ÕÄÖÜ ŠŽ OÜ', 'oaou sz ou'],
  ['École', 'ecole'],
  ['E\u0301cole', 'ecole'],
  ['ΕΛΛΆΣ', 'ελλασ'],
  ['Ελλάς', 'ελλασ'],
  ['МЕЖДУНАРОДНАЯ КОМПАНИЯ', 'международная компания'],
  ['Международная компания', 'международная компания'],
  ['한글', '한글'],
  ['किरण', 'किरण'],
  ['Ａ①', 'ａ①'],
  ['  ACME.Co/AB-123_%\\^  ', '  acme.co/ab-123_%\\^  '],
  ['', ''],
] as const;

test('version 1 has the documented search equivalences', () => {
  assert.equal(RESEARCH_COMPANY_SEARCH_FOLD_VERSION, 1);
  for (const [value, expected] of golden) {
    assert.equal(fold(value), expected, JSON.stringify(value));
  }
});

test('the same input always folds identically and a folded key is idempotent', () => {
  for (const [value, expected] of golden) {
    const folded = fold(value);
    assert.equal(fold(value), folded, JSON.stringify(value));
    assert.equal(fold(folded), expected, JSON.stringify(value));
  }
});
