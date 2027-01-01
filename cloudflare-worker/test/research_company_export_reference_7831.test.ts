/**
 * D7831 (#7831): the reference export and its checker (`referenceExport`, `exportProblems` in
 * `_company_export_fixture_7831.ts`). The route's own test (`research_company_export_contract_7831`) hands its reply to
 * the same checker, so what a correct file is gets fixed once, here. No router, no database.
 *
 *   columns     Record uid first, Legal name right after Company (from #7825's identity store), Website state right
 *               after Website (owner "2a"); the page export's ten headings (D7813) in the same names and order.
 *   scopes      one criteria set: the page, a selection and every match write identical cells for the same record.
 *   held        a selected held record carries its status; every-match leaves held records out and counts them; the
 *               checker catches a held row that lost its status, and a held row left in the every-match file.
 *   cap         exactly the cap is written; cap + 1 is refused with the cap and the count, and no file is sent.
 *   file        header row first and formula-safe, file name with scope, count and day, and the scope, criteria,
 *               total, rows, omitted and date headers.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs --test cloudflare-worker/test/research_company_export_reference_7831.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { COMPANY_CSV_HEADER, companyCsvCells } from '../../frontend/src/pages/research/companyDirectoryExport.js';
import {
  EXPORT_COLUMNS, EXPORT_HEADERS, FILTER_CASES, LISTED, NOT_RECORDED, SELECTIONS, exportCells, exportFileName, exportProblems,
  parseCsv, referenceExport, replyOf, servedRows, type ExportReply,
} from './_company_export_fixture_7831.ts';

const HEAD = EXPORT_COLUMNS.map((c) => c.heading);
const ROWS = servedRows();
const DAY = '2026-12-11';
const CAP = 30;
const at = (h: string) => HEAD.indexOf(h);
const okFile = (w: ReturnType<typeof referenceExport>) => { assert.ok(!('refused' in w), JSON.stringify(w)); return w as Extract<typeof w, { csv: string }>; };

test('columns: uid first, Legal name after Company, Website state after Website; the page export\'s ten in its order', () => {
  assert.equal(HEAD[0], 'Record uid');
  assert.equal(at('Legal name'), at('Company') + 1);
  assert.equal(at('Website state'), at('Website') + 1);
  // The page file (D7813) and this one share every heading the page writes, in the same order.
  const shared = HEAD.filter((h) => COMPANY_CSV_HEADER.includes(h));
  assert.deepEqual(shared, [...COMPANY_CSV_HEADER]);
  // Website state is the profile's own website_status (D7175), in words.
  assert.equal(EXPORT_COLUMNS[at('Website state')].field, 'website_status');
  // Legal name comes from #7825's identity store; a record with no legal-name row reads Not recorded.
  assert.deepEqual([EXPORT_COLUMNS[at('Legal name')].field, EXPORT_COLUMNS[at('Legal name')].served], ['legal_name', 'identity']);
  const named = ROWS.filter((r) => r.legal_name);
  assert.ok(named.length > 0 && named.length < ROWS.length, 'the world has both');
  for (const r of ROWS) assert.equal(exportCells(r)[at('Legal name')], r.legal_name ?? NOT_RECORDED, r.uid);
});

test('scopes: on one criteria set, the page, a selection and every match write the same cells for the same record', () => {
  const criteria = FILTER_CASES[0];
  const listed = ROWS.filter((r) => !r.review_status);
  const matches = (r: any) => criteria.keep(LISTED.find((l) => l.uid === r.uid) ?? { ...r, founded: r.founded_year, funding: null, currency: null } as any);
  const all = okFile(referenceExport(ROWS, { scope: 'all', criteria: criteria.query, day: DAY }, 1000, matches));
  const page = listed.filter(matches).slice(0, 10);
  const sel = okFile(referenceExport(ROWS, { scope: 'selection', uids: page.slice(2, 6).map((r) => r.uid), day: DAY }, 1000));
  const allRows = new Map(parseCsv(all.csv).slice(1).map((r) => [r[0], r]));
  // The page file: the frontend writes its ten columns from the same row; each agrees with the full file's cells.
  for (const r of page) {
    const pageCells = companyCsvCells(r).map(String);
    const full = allRows.get(r.uid)!;
    assert.ok(full, `${r.uid} is in every-match`);
    COMPANY_CSV_HEADER.forEach((h, i) => assert.equal(pageCells[i].replace(/^'/, ''), full[at(h)].replace(/^'/, ''), `${r.uid} ${h}`));
  }
  for (const row of parseCsv(sel.csv).slice(1)) assert.deepEqual(row, allRows.get(row[0]), `${row[0]} reads the same in both files`);
  assert.deepEqual(sel.uids, page.slice(2, 6).map((r) => r.uid), 'a selection keeps its own order');
});

test('held: a selected held record carries its status; every match leaves held out and counts it; the checker catches both slips', () => {
  const sel = okFile(referenceExport(ROWS, { scope: 'selection', uids: SELECTIONS['with held'], day: DAY }, CAP));
  const rows = parseCsv(sel.csv).slice(1);
  assert.deepEqual(rows.map((r) => [r[0], r[at('Review status')]]), [['exp-l01', NOT_RECORDED], ['exp-h0', 'held'], ['exp-h2', 'held']]);
  assert.deepEqual(exportProblems(replyOf(sel), sel), []);
  const lost = replyOf(sel, (r) => { r.text = r.text.replace(/,held,/, `,${NOT_RECORDED},`); });
  assert.ok(exportProblems(lost, sel).some((p) => /exp-h0 reads review status "Not recorded", want "held"/.test(p)), exportProblems(lost, sel).join('; '));

  const all = okFile(referenceExport(ROWS, { scope: 'all', criteria: 'none', day: DAY }, 1000));
  assert.ok(!all.uids.some((u) => u.startsWith('exp-h')), 'no held record in the every-match file');
  assert.equal(all.headers[EXPORT_HEADERS.omitted], JSON.stringify({ held: 3 }));
  assert.ok(!all.uids.some((u) => /^exp-[wx]/.test(u)), 'withdrawn and excluded are never served');
  const leaked = okFile(referenceExport(ROWS, { scope: 'selection', uids: ['exp-h1'], day: DAY }, CAP));
  const withHeld = replyOf(all, (r) => { r.text += '\r\n' + parseCsv(leaked.csv)[1].map((c) => (/[",]/.test(c) ? `"${c}"` : c)).join(','); });
  assert.ok(exportProblems(withHeld, all).some((p) => /exp-h1 is written but should not be/.test(p)));

  const every = okFile(referenceExport(ROWS, { scope: 'selection', uids: SELECTIONS['every kind'], day: DAY }, CAP));
  assert.deepEqual(JSON.parse(every.headers[EXPORT_HEADERS.omitted]), { withdrawn: 2, missing: 1, repeated: 1 });
});

test('cap: exactly the cap is written; one more is refused with the cap and the count, and no file is sent', () => {
  const uids = (n: number) => ROWS.filter((r) => !r.review_status).slice(0, n).map((r) => r.uid);
  const exact = okFile(referenceExport(ROWS, { scope: 'selection', uids: uids(CAP), day: DAY }, CAP));
  assert.equal(exact.headers[EXPORT_HEADERS.rows], String(CAP));
  const over = referenceExport(ROWS, { scope: 'selection', uids: uids(CAP + 1), day: DAY }, CAP);
  assert.deepEqual(over, { refused: { status: 413, code: 'too_many_rows', cap: CAP, matches: CAP + 1 } });
  const all = referenceExport(ROWS, { scope: 'all', criteria: 'none', day: DAY }, CAP);
  assert.deepEqual(all, { refused: { status: 413, code: 'too_many_rows', cap: CAP, matches: 41 } }, 'the count the list shows: held left out');
  const fits = referenceExport(ROWS, { scope: 'all', criteria: 'none', day: DAY }, 41);
  assert.ok(!('refused' in fits), 'held records never push every-match over the cap');
  assert.deepEqual(referenceExport(ROWS, { scope: 'all', criteria: 'none', day: DAY }, 40),
    { refused: { status: 413, code: 'too_many_rows', cap: 40, matches: 41 } }, 'one over the cap, every match');
  assert.deepEqual(exportProblems(replyOf(over), over), []);
  // A cut file, a refusal without the numbers, and a refusal that still names a file are each caught.
  const cut = replyOf(over, (r) => { r.status = 200; r.fileName = exportFileName('selection', CAP, DAY); r.text = exact.csv; });
  assert.ok(exportProblems(cut, over).includes('a refusal carries rows'));
  const vague = replyOf(over, (r) => { r.text = JSON.stringify({ error: 'too_many_rows', detail: 'Too many rows.' }); });
  assert.deepEqual(exportProblems(vague, over), [`the sentence does not state ${CAP}`, `the sentence does not state ${CAP + 1}`]);
  assert.deepEqual(referenceExport(ROWS, { scope: 'selection', uids: [], day: DAY }, CAP), { refused: { status: 400, code: 'selection_empty' } });
  assert.deepEqual(referenceExport(ROWS, { scope: 'selection', uids: SELECTIONS['nothing writable'], day: DAY }, CAP),
    { refused: { status: 409, code: 'nothing_to_export' } }, 'no file of headers only');
});

test('file: header row first and formula-safe, file name with scope, count and day, and the six headers', () => {
  const sel = okFile(referenceExport(ROWS, { scope: 'selection', uids: SELECTIONS['listed only'], day: DAY }, CAP));
  assert.equal(sel.csv.split('\r\n')[0], HEAD.join(','), 'line 1 is the header row');
  assert.equal(sel.fileName, 'companies-selection-3-companies-2026-12-11.csv');
  assert.equal(exportFileName('all', 183, '2026-11-21'), 'companies-filtered-183-rows-2026-11-21.csv', 'RCT-03');
  assert.deepEqual(Object.keys(sel.headers).sort(), Object.values(EXPORT_HEADERS).sort());
  assert.equal(parseCsv(sel.csv)[3][at('Company')], "'=Formula Start", 'exp-l38 is written formula-safe');
  assert.ok(parseCsv(sel.csv).slice(1).every((r) => r.every((c) => c !== '')), 'no blank cell');
  const broken: Array<[string, (r: ExportReply) => void, RegExp]> = [
    ['count in the name', (r) => { r.fileName = 'companies-selection-4-companies-2026-12-11.csv'; }, /^file name/],
    ['criteria header', (r) => { r.headers[EXPORT_HEADERS.criteria] = null; }, /^X-Export-Criteria null/],
    ['header row moved', (r) => { const [h, ...rest] = r.text.split('\r\n'); r.text = [...rest, h].join('\r\n'); }, /header row is not line 1/],
    ['formula unguarded', (r) => { r.text = r.text.replace("'=Formula Start", '=Formula Start'); }, /exp-l38's cells differ/],
    ['blank cell', (r) => { r.text = r.text.replace(`,${NOT_RECORDED},`, ',,'); }, /blank cell/],
    ['order', (r) => { const [h, a, b, c] = r.text.split('\r\n'); r.text = [h, b, a, c].join('\r\n'); }, /not in list order/],
  ];
  for (const [name, mutate, want] of broken) {
    const problems = exportProblems(replyOf(sel, mutate), sel);
    assert.ok(problems.some((p) => want.test(p)), `${name}: ${problems.join('; ')}`);
  }
});
