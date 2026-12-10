/**
 * D7831 (#7831), ahead of the route: what a Companies export file must read, pinned against the shared CSV helper the
 * route will use (`services/csv.ts`, #7811 landed) and the words #7831 and the canvas (`Research Companies Trust and
 * Coverage`, RCT-03) fix. No router, no database: the fixture pack `_company_export_fixture_7831.ts` supplies the words,
 * the columns and an RFC 4180 reader, so each case is written with `toSafeCsv` and read back.
 *
 *   cells        a comma, a quote, a line break (LF, CR, CRLF) and a formula-led name each survive a round trip; a
 *                plain negative number stays a number.
 *   unknowns     the helper writes null as an empty cell, so the export maps null and empty to "Not recorded" before
 *                it writes (#7831 "Unknowns": no cell is blank).
 *   dates        a source date is written as served (YYYY-MM-DD, no time, no zone).
 *   words        the three scope words, singular and plural, and zero; RCT-03's file name.
 *   columns      #7831's twelve headings, header row first; which are served today and which wait on #7830.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs --test cloudflare-worker/test/research_company_export_cells_7831.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { toSafeCsv } from '../src/services/csv.ts';
import {
  EXPORT_COLUMNS, NOT_RECORDED, SCOPE_WORDS, expectedCell, filteredFileName, parseCsv,
} from './_company_export_fixture_7831.ts';

const HEAD = EXPORT_COLUMNS.map((c) => c.heading);
const roundTrip = (cells: unknown[]) => parseCsv(toSafeCsv(HEAD, [cells.map(expectedCell)]));

test('cells: comma, quote and line breaks survive a round trip, one record each', () => {
  const tricky = ['Sample, Co', 'Sample "Quoted" Co', 'Line one\nline two', 'Carriage\rreturn', 'Windows\r\nbreak'];
  for (const name of tricky) {
    const rows = roundTrip(['exp-l00', name]);
    assert.equal(rows.length, 2, `${JSON.stringify(name)}: header and one record`);
    assert.deepEqual(rows[0], HEAD, 'the header row is line 1');
    assert.equal(rows[1][1], name, `${JSON.stringify(name)} reads back as written`);
  }
});

test('cells: a formula-led value is written safe; a plain negative number is not touched', () => {
  assert.equal(roundTrip(['exp-l38', '=Formula Start'])[1][1], "'=Formula Start");
  for (const lead of ['+', '-', '@', '\t']) assert.equal(roundTrip(['u', `${lead}x`])[1][1], `'${lead}x`, JSON.stringify(lead));
  assert.equal(roundTrip(['u', '-42'])[1][1], '-42');
});

test('unknowns: the helper alone writes null as blank, so the export writes "Not recorded" itself', () => {
  assert.equal(parseCsv(toSafeCsv(['a', 'b'], [[null, '']]))[1].join('|'), '|', 'the helper leaves null blank');
  const rows = roundTrip(['exp-l38', '=Formula Start', null, null, '', undefined]);
  assert.deepEqual(rows[1].slice(2, 6), [NOT_RECORDED, NOT_RECORDED, NOT_RECORDED, NOT_RECORDED]);
  assert.ok(rows[1].every((c) => c !== ''), 'no cell is blank');
});

test('dates: a source date is written as served, a calendar day with no time or zone', () => {
  const asOf = '2026-09-30';
  assert.match(asOf, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(roundTrip(['u', 'n', null, null, null, null, null, null, null, null, null, asOf])[1][11], asOf);
});

test('words: the three scopes, singular and plural, zero included, and the filtered file name', () => {
  assert.equal(SCOPE_WORDS.page(25), 'Export this page · 25 rows');
  assert.equal(SCOPE_WORDS.selection(2), 'Export selection · 2 companies');
  assert.equal(SCOPE_WORDS.selection(1), 'Export selection · 1 company');
  assert.equal(SCOPE_WORDS.filtered(183), 'Export filtered companies · 183 rows');
  assert.equal(SCOPE_WORDS.filtered(0), 'Export filtered companies · 0 rows', 'zero is stated, not hidden (not drawn on RCT-03)');
  assert.notEqual(SCOPE_WORDS.selection(3).replace(/\d+/, ''), SCOPE_WORDS.filtered(3).replace(/\d+/, ''), 'the scopes read differently');
  assert.equal(filteredFileName(183, '2026-11-21'), 'companies-filtered-183-rows-2026-11-21.csv');
});

test('columns: fourteen headings (#7831\'s twelve plus RCT-03\'s two, owner 2a), one per field; four not on list rows', () => {
  assert.equal(EXPORT_COLUMNS.length, 14);
  assert.equal(new Set(HEAD).size, 14);
  assert.equal(HEAD[0], 'Record uid', 'the uid stays first so rows can be matched');
  for (const h of ['Legal name', 'Website state']) assert.ok(HEAD.includes(h), `${h} is exported`);
  const fields = EXPORT_COLUMNS.map((c) => c.field).filter(Boolean);
  assert.equal(new Set(fields).size, fields.length, 'no field twice');
  assert.deepEqual(EXPORT_COLUMNS.filter((c) => c.served !== 'list').map((c) => c.heading), ['Legal name', 'Website state', 'Tracked market', 'Review status']);
});
