// D10474 (#10474): the Pipeline import keeps the indicative check, the
// commitment and the currency apart. On main 'check size', 'check',
// 'commitment' and 'amount' were one field and the first column won.
//
//   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/caprel_import_amounts.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { importRows, parseCsv, readMoneyCell } from '../src/pages/raise/caprel/capRelModel.js';

const read = (csv, choices) => importRows(parseCsv(csv), choices);

test('column order does not decide the money: Check size and Commitment swapped give the same rows, each value kept apart', () => {
  const a = read('Name,Check size,Commitment\nKite,25000,50000\nJuno,,40000\n');
  const b = read('Name,Commitment,Check size\nKite,50000,25000\nJuno,40000,\n');
  assert.deepEqual(a.needsMapping, []);
  assert.deepEqual(a.rows, b.rows);
  assert.deepEqual(a.rows[0], { name: 'Kite', email: '', firm: '', notes: '', check: '25000', commitment: '50000' });
  assert.deepEqual(a.rows[1], { name: 'Juno', email: '', firm: '', notes: '', commitment: '40000' }, 'a blank check with a commitment keeps the commitment');
  assert.deepEqual(a.mapped.map((m) => `${m.column} → ${m.label}`), ['Name → name', 'Check size → indicative check', 'Commitment → commitment']);
});

test('a Currency column is carried on each row, and a symbol or code is read only where there is none', () => {
  const r = read('Name,Check,Currency\nKite,"25,000",eur\nJuno,100,GBP\n').rows;
  assert.deepEqual(r.map((x) => [x.check, x.currency]), [['25000', 'EUR'], ['100', 'GBP']]);
  const s = read('Name,Check\nKite,€1500\nJuno,"$25,000"\nLark,3000000 JPY\nMoss,¥500\n');
  assert.deepEqual(s.rows.map((x) => [x.check, x.currency]), [['1500', 'EUR'], ['25000', 'USD'], ['3000000', 'JPY'], [undefined, undefined]]);
  assert.match(s.problems[0].reason, /more than one currency/);
});

test('a value that does not read is left blank and listed, never coerced to a number', () => {
  const p = read('Name,Check size,Currency\nKite,50k,USD\nJuno,"1,5",EUR\nLark,100.5,JPY\nMoss,£10,EUR\nNash,10,EURO\n');
  assert.deepEqual(p.rows.map((x) => x.check), [undefined, undefined, undefined, undefined, '10']);
  assert.deepEqual(p.problems.map((x) => x.row), [1, 2, 3, 4, 5]);
  assert.match(p.problems[3].reason, /GBP disagrees with the row's currency EUR/);
  assert.equal(p.rows[4].currency, 'EURO', 'a bad code still goes to the writer, which skips that row');
  assert.deepEqual(readMoneyCell('-5'), { error: 'An amount cannot be negative' });
});

test('a bare Amount needs a choice and gives no rows until it has one', () => {
  const p = read('Name,Amount\nKite,25000\n');
  assert.deepEqual(p.rows, []);
  assert.deepEqual(p.needsMapping.map((q) => [q.heading, q.reason, q.options]), [['Amount', 'ambiguous', ['check', 'commitment', 'ignore']]]);
  assert.deepEqual(read('Name,Amount\nKite,25000\n', { 1: 'commitment' }).rows, [{ name: 'Kite', email: '', firm: '', notes: '', commitment: '25000' }]);
  assert.deepEqual(read('Name,Amount\nKite,25000\n', { 1: 'ignore' }).rows, [{ name: 'Kite', email: '', firm: '', notes: '' }]);
});

test('two columns for one destination are a choice, not first-wins', () => {
  const p = read('Name,Check size,Check\nKite,100,200\n');
  assert.deepEqual(p.rows, []);
  assert.deepEqual(p.needsMapping.map((q) => [q.heading, q.reason]), [['Check size', 'duplicate'], ['Check', 'duplicate']]);
  assert.deepEqual(read('Name,Check size,Check\nKite,100,200\n', { 1: 'ignore' }).rows[0].check, '200');
});
