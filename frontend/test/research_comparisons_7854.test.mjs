/**
 * D7854 (#7854), written ahead of the build: one fund cell and one cheque wording in Research Project comparisons, and
 * the synthetic matrix the screen tests will read (`_comparison_matrix_fixture_7854.mjs`), checked against main.
 *
 * #7854's acceptance: "a test fails if this issue defines its own fund cell or cheque wording instead of importing
 * them". The cell is #7759's multi-statement cell (`Statements` in ProjectComparisons.jsx, FND-P18); the wording is
 * #7757's `chequeWording` in fundProfileRead.js. #7854 adds ComparisonCriteria.jsx and ComparisonSnapshots.jsx; this
 * test reads them once they exist, so a snapshot or matrix that re-renders a cheque or a statement cell fails here.
 *
 * Each rule first proves it finds the real definition, so a renamed helper cannot make it pass by matching nothing.
 *
 * The fixture is held to what main already fixes: every criterion key is one of #7828's attributes (or listed as
 * missing), every cell state is #7828's or the two #7841 adds, no cell is blank, a recorded cell carries a statement
 * type and the three dates, a conflict carries every statement, a quotation is never a number, and a snapshot stores no
 * `source_record_ref`.
 *
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/research_comparisons_7854.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { COMPANY_FACT_ATTRIBUTES } from '../../cloudflare-worker/src/services/researchCompanyFacts.ts';
import { ABSENCE_STATES, EVIDENCE_DATES, EVIDENCE_STATES, STATEMENT_TYPES } from '../../cloudflare-worker/src/services/researchEvidenceVocabulary.ts';
import {
  AFTER_SAVE, CELLS, CELL_STATES, CRITERIA_GROUPS, DEFAULT_CHOICE, MEMBERS, MISSING_KEYS, OPTIONAL_ROWS, SNAPSHOT, SNAPSHOT_FIELDS,
} from './_comparison_matrix_fixture_7854.mjs';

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

// ---- the matrix fixture, held to main ------------------------------------------------------------------------------

test('fixture criteria: RCE-07\'s groups in order; every key is a #7828 attribute; two board rows have none yet', () => {
  const keyed = CRITERIA_GROUPS.filter((g) => !g.optional).flatMap((g) => g.rows).filter((r) => r.key).map((r) => r.key);
  assert.deepEqual([...keyed].sort(), [...COMPANY_FACT_ATTRIBUTES].sort(), 'the twelve attributes, each once');
  assert.deepEqual(CRITERIA_GROUPS.map((g) => g.group), ['Customer', 'Product', 'Commercial model', 'Market', 'Differentiation', 'Financial and headcount']);
  assert.deepEqual(CRITERIA_GROUPS.flatMap((g) => g.rows).filter((r) => !r.key).map((r) => r.label), MISSING_KEYS);
  assert.deepEqual(OPTIONAL_ROWS, ['employees', 'last_round', 'total_funding', 'revenue']);
  assert.ok(DEFAULT_CHOICE.every((k) => !OPTIONAL_ROWS.includes(k)), 'optional rows are off in a new choice');
});

test('fixture cells: two companies, every criterion a cell, no cell blank, states from #7828 plus Not recorded and unreadable', () => {
  assert.deepEqual(CELL_STATES.slice(0, 5), [...EVIDENCE_STATES]);
  const listed = MEMBERS.filter((m) => m.state === 'listed');
  assert.equal(listed.length, 2);
  for (const m of listed) {
    assert.deepEqual(Object.keys(CELLS[m.uid]).sort(), [...COMPANY_FACT_ATTRIBUTES].sort(), `${m.uid}: a cell per criterion`);
    for (const [k, c] of Object.entries(CELLS[m.uid])) {
      assert.ok(CELL_STATES.includes(c.state), `${m.uid}.${k}: ${c.state}`);
      assert.notEqual(c.state, 'unsupported', 'never #7724\'s word');
      if (ABSENCE_STATES.includes(c.state)) {
        assert.ok(c.source_name && c.retrieved_at && !c.statements, `${m.uid}.${k}: an absence names its source and date, no value`);
      }
      for (const st of c.statements || []) {
        assert.ok(STATEMENT_TYPES.includes(st.statement_type), `${m.uid}.${k}: statement type`);
        assert.ok(String(st.value || '').trim(), `${m.uid}.${k}: a statement has a value`);
        for (const d of EVIDENCE_DATES) assert.ok(Object.hasOwn(st, d), `${m.uid}.${k}: ${d}`);
      }
    }
  }
  assert.equal(Object.values(CELLS['cmp-b']).filter((c) => c.state === 'not_recorded').length > 0, true, 'one company has a missing criterion');
  for (const m of MEMBERS.filter((x) => x.state !== 'listed')) assert.deepEqual(CELLS[m.uid], { withheld: m.state }, `${m.uid}: no values`);
});

test('fixture cells: a conflict keeps every statement; a commercial-model quotation is never a number', () => {
  const conflicts = MEMBERS.flatMap((m) => Object.values(CELLS[m.uid]).filter((c) => c.conflict));
  assert.ok(conflicts.length > 0);
  for (const c of conflicts) assert.ok(c.statements.length >= 2 && !Object.hasOwn(c, 'chosen'), 'none chosen');
  const quote = CELLS['cmp-a'].pricing_model;
  assert.equal(quote.quotation, true);
  for (const st of quote.statements) {
    assert.match(st.value, /^As published: /);
    assert.equal(typeof st.value, 'string');
    assert.ok(!Object.hasOwn(st, 'amount') && !Object.hasOwn(st, 'price'), 'no parsed amount, never called a price');
  }
});

test('fixture snapshot: stores what #7842 names and no source_record_ref; the dropped criterion stays, the held member is withheld', () => {
  for (const f of SNAPSHOT_FIELDS.snapshot) assert.ok(Object.hasOwn(SNAPSHOT, f), f);
  for (const m of SNAPSHOT.members) assert.deepEqual(Object.keys(m).sort(), [...SNAPSHOT_FIELDS.member].sort());
  assert.ok(!JSON.stringify({ SNAPSHOT, CELLS }).includes('source_record_ref'));
  assert.ok(!AFTER_SAVE.current.criteria.includes('markets_served') && AFTER_SAVE.snapshotRead.criteria.includes('markets_served'));
  assert.deepEqual(AFTER_SAVE.snapshotRead.withheld, Object.entries(AFTER_SAVE.current.members).filter(([, s]) => s !== 'listed').map(([u]) => u));
  assert.ok(AFTER_SAVE.OPEN.length > 0, 'unsettled points are named, not guessed');
});

test('frozen export (#7842 item 4): one row per statement, absences in words, withheld members left out and counted', async () => {
  const { COMPARISON_EXPORT_COLUMNS, EXPORT_OPEN, comparisonExportRows, SNAPSHOT, AFTER_SAVE, MEMBERS } = await import('./_comparison_matrix_fixture_7854.mjs');
  const current = comparisonExportRows({ label: 'current values, read 2026-12-11 09:00 UTC', criteria: ['buyer', 'customer_segment', 'pricing_model'],
    members: MEMBERS.map((m) => ({ uid: m.uid, kept_name: m.kept_name })) });
  assert.deepEqual(current.leftOut, { held: 1, withdrawn: 1 }, 'held and withdrawn members are counted, not written');
  for (const r of current.rows) {
    assert.deepEqual(Object.keys(r).sort(), [...COMPARISON_EXPORT_COLUMNS].sort());
    assert.ok(Object.values(r).every((v) => v !== null && v !== undefined && v !== ''), 'no blank field');
  }
  const conflict = current.rows.filter((r) => r.record_uid === 'cmp-a' && r.criterion_key === 'customer_segment');
  assert.deepEqual(conflict.map((r) => r.statement_type), ['company_statement', 'third_party_observation'], 'a conflict keeps both statements as rows');
  const quote = current.rows.find((r) => r.record_uid === 'cmp-a' && r.criterion_key === 'pricing_model');
  assert.equal(quote.value, 'As published: from 400 a month per site', 'a quotation exports as worded, never as a number');
  const absent = current.rows.find((r) => r.record_uid === 'cmp-b' && r.criterion_key === 'pricing_model');
  assert.deepEqual([absent.state, absent.value, absent.source_name], ['not_offered', 'Not recorded', 'Sample Source 6']);
  assert.equal(current.rows.length, 3 + 1 + 3, 'cmp-a: 3 criteria + 1 extra statement; cmp-b: 3');

  // The snapshot read after the fixture changes: its stored criteria (markets_served kept), cmp-b held since the save.
  const snap = comparisonExportRows({ label: `${SNAPSHOT.title}, saved ${SNAPSHOT.saved_at}`, criteria: AFTER_SAVE.snapshotRead.criteria,
    members: SNAPSHOT.members.map((m) => ({ ...m, withheld: AFTER_SAVE.snapshotRead.withheld.includes(m.uid) ? 'held' : undefined })) });
  assert.deepEqual(snap.leftOut, { held: 1 });
  assert.ok(snap.rows.some((r) => r.criterion_key === 'markets_served'), 'the dropped criterion stays in the snapshot export');
  assert.ok(snap.rows.every((r) => r.read.startsWith('Sample board review')), 'every row says which read it is');
  assert.ok(!JSON.stringify(snap).includes('source_record_ref'));
  assert.equal(EXPORT_OPEN.length, 3, 'what #7842 leaves open is listed, not guessed');
});
