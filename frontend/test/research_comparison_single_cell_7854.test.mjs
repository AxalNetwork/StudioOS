/**
 * D7854 (#7854), written ahead of the build: one fund cell and one cheque wording in Research Project comparisons.
 *
 * #7854's acceptance: "a test fails if this issue defines its own fund cell or cheque wording instead of importing
 * them". The cell is #7759's multi-statement cell (`Statements` in ProjectComparisons.jsx, FND-P18); the wording is
 * #7757's `chequeWording` in fundProfileRead.js. #7854 adds ComparisonCriteria.jsx and ComparisonSnapshots.jsx; this
 * test reads them once they exist, so a snapshot or matrix that re-renders a cheque or a statement cell fails here.
 *
 * Each rule first proves it finds the real definition, so a renamed helper cannot make it pass by matching nothing.
 *
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/research_comparison_single_cell_7854.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const DIR = resolve(process.cwd(), 'frontend/src/pages/research');
/** The comparison page's files: today's three, and the two #7854 adds when they exist. */
const COMPARISON = ['ProjectComparisons.jsx', 'researchComparisons.js', 'comparisonSave.js', 'ComparisonCriteria.jsx', 'ComparisonSnapshots.jsx'];
const read = (f) => readFileSync(resolve(DIR, f), 'utf8');
const present = COMPARISON.filter((f) => existsSync(resolve(DIR, f)));

/** A declaration of a function whose name says cheque (declared, assigned or exported), the way a second wording would be written. */
const CHEQUE_FN = /(?:function\s+(\w*[Cc]heque\w*)\s*\(|(?:const|let|var)\s+(\w*[Cc]heque\w*)\s*=\s*(?:\([^)]*\)|\w+)\s*=>|(?:const|let|var)\s+(\w*[Cc]heque\w*)\s*=\s*function\b)/g;
/** A component that renders a cell's statements. */
const STATEMENT_CELL = /(?:function\s+(Statements|StatementCell|FundCell)\b|const\s+(Statements|StatementCell|FundCell)\s*=)/g;
const names = (src, re) => [...src.matchAll(re)].map((m) => m.slice(1).find(Boolean));

test('the rules find the real definitions (so they cannot pass by matching nothing)', () => {
  assert.deepEqual(names(read('fundProfileRead.js'), CHEQUE_FN).filter((n) => n === 'chequeWording'), ['chequeWording']);
  assert.deepEqual(names(read('ProjectComparisons.jsx'), STATEMENT_CELL), ['Statements']);
  assert.ok(present.includes('ProjectComparisons.jsx') && present.includes('researchComparisons.js'), 'the comparison files are where this test expects');
});

test('no comparison file declares its own cheque wording', () => {
  const found = present.flatMap((f) => names(read(f), CHEQUE_FN).map((n) => `${f}: ${n}`));
  assert.deepEqual(found, [], 'import chequeWording from ./fundProfileRead.js (#7757) instead');
});

test('the comparison cheque cell is worded by #7757\'s chequeWording, imported', () => {
  const src = read('researchComparisons.js');
  assert.match(src, /import\s*\{[^}]*\bchequeWording\b[^}]*\}\s*from\s*'\.\/fundProfileRead\.js'/);
  assert.match(src, /chequeWording\(s, STATEMENT_CELL_FIELDS\.cheque\)/, 'the cheque statement goes through it');
});

test('the multi-statement cell is defined once, in ProjectComparisons.jsx; the matrix and snapshot files define none', () => {
  const found = present.flatMap((f) => names(read(f), STATEMENT_CELL).map((n) => `${f}: ${n}`));
  assert.deepEqual(found, ['ProjectComparisons.jsx: Statements']);
});

test('STATEMENT_CELL_FIELDS, the rows that use the statement cell, is declared once', () => {
  const found = present.filter((f) => /\bSTATEMENT_CELL_FIELDS\s*=/.test(read(f)));
  assert.deepEqual(found, ['researchComparisons.js']);
});
