/**
 * D7831 (#7831): what a Companies export file must read, cell by cell, through the export route itself. The fixture pack
 * `_company_export_fixture_7831.ts` supplies the world, the columns and an RFC 4180 reader, so each value is stored on a
 * synthetic company, exported and read back.
 *
 *   cells        a comma, a quote, a line break (LF, CR, CRLF) and a formula-led name each survive a round trip; a
 *                plain negative number stays a number.
 *   unknowns     null, empty and blank values read "Not recorded" (#7831 "Unknowns": no cell is blank).
 *   dates        a source date is written as served (YYYY-MM-DD, no time, no zone).
 *   words        the three scope words are recorded in D7831, as RCT-03 draws them; its file name.
 *   columns      fourteen headings (#7831's twelve plus RCT-03's two, owner 2a), one per field.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs --test cloudflare-worker/test/research_company_export_cells_7831.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Hono } from 'hono';
import companyExport, { mount } from '../src/routes/research_company_export.ts';
import { EXPORT_COLUMNS, NOT_RECORDED, SCOPE_WORDS, exportWorld, exporter, filteredFileName, parseCsv } from './_company_export_fixture_7831.ts';

const HEAD = EXPORT_COLUMNS.map((c) => c.heading);
const post = exporter(new Hono<any>().route(mount.path, companyExport));
const at = (h: string) => HEAD.indexOf(h);

const world = exportWorld();
const STORED = world.db.prepare("SELECT name, country, website, sector, source_license, as_of FROM research_company_directory WHERE uid = 'exp-l01'").get() as Record<string, string | null>;

/** Store `values` on one company, export it, and return its row; the file must hold the header and that one record. */
async function rowWith(values: Partial<typeof STORED>) {
  const v = { ...STORED, ...values };
  world.db.prepare("UPDATE research_company_directory SET name = ?, country = ?, website = ?, sector = ?, source_license = ?, as_of = ? WHERE uid = 'exp-l01'")
    .run(v.name, v.country, v.website, v.sector, v.source_license, v.as_of);
  const r = await post(world.env, { scope: 'selection', uids: ['exp-l01'] });
  assert.equal(r.status, 200, r.text);
  const rows = parseCsv(r.text);
  assert.equal(rows.length, 2, `${JSON.stringify(values)}: header and one record`);
  assert.deepEqual(rows[0], HEAD, 'the header row is line 1');
  assert.equal(rows[1].length, HEAD.length);
  return rows[1];
}

test('cells: comma, quote and line breaks survive the export, one record each', async () => {
  for (const name of ['Sample, Co', 'Sample "Quoted" Co', 'Line one\nline two', 'Carriage\rreturn', 'Windows\r\nbreak']) {
    assert.equal((await rowWith({ name }))[at('Company')], name, `${JSON.stringify(name)} reads back as written`);
  }
});

test('cells: a formula-led value is written safe in every column that holds text; a plain negative number is not touched', async () => {
  for (const lead of ['=', '+', '-', '@', '\t']) assert.equal((await rowWith({ name: `${lead}x` }))[at('Company')], `'${lead}x`, JSON.stringify(lead));
  assert.equal((await rowWith({ name: '-42' }))[at('Company')], '-42');
  const row = await rowWith({ country: '=a', website: '=b', sector: '=c', source_license: '=e' });
  assert.deepEqual(['Country', 'Website', 'Sector label', 'Licence'].map((h) => row[at(h)]), ["'=a", "'=b", "'=c", "'=e"]);
});

test('unknowns: null, empty and blank each read "Not recorded"', async () => {
  for (const v of [null, '', '  ']) {
    // Website, licence and as-of date refuse null in the directory, so their unknown is an empty value.
    const row = await rowWith({ country: v, website: v ?? '', sector: v, source_license: v ?? '', as_of: v ?? '' });
    for (const h of ['Country', 'Website', 'Website state', 'Sector label', 'Licence', 'As of']) assert.equal(row[at(h)], NOT_RECORDED, `${h} for ${JSON.stringify(v)}`);
  }
});

test('dates: a source date is written as served, a calendar day with no time or zone', async () => {
  assert.equal((await rowWith({ as_of: '2026-09-30' }))[at('As of')], '2026-09-30');
});

test('words: D7831 records the three scope wordings and both file names', () => {
  const decision = readFileSync(new URL('../../documentation/architecture/decisions/D7831.md', import.meta.url), 'utf8');
  assert.equal(SCOPE_WORDS.selection(2), 'Export selection · 2 companies');
  for (const words of ['Export this page · N rows', 'Export selection · N companies', 'Export filtered companies · N rows']) {
    assert.ok(decision.includes(words), words);
  }
  assert.equal(filteredFileName(183, '2026-11-21'), 'companies-filtered-183-rows-2026-11-21.csv', 'RCT-03');
  assert.ok(decision.includes('companies-selection-<n>-companies-<day>.csv') && decision.includes('companies-filtered-<n>-rows-<day>.csv'));
});

test('columns: fourteen headings, one per field; four are not on list rows', () => {
  assert.equal(EXPORT_COLUMNS.length, 14);
  assert.equal(new Set(HEAD).size, 14);
  assert.equal(HEAD[0], 'Record uid', 'the uid stays first so rows can be matched');
  const fields = EXPORT_COLUMNS.map((c) => c.field);
  assert.equal(new Set(fields).size, fields.length, 'no field twice');
  assert.deepEqual(EXPORT_COLUMNS.filter((c) => c.served !== 'list').map((c) => c.heading), ['Legal name', 'Website state', 'Tracked market', 'Review status']);
});
