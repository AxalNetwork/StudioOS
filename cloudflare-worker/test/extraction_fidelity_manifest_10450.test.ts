/**
 * D10450 (#10450): the extraction-fidelity catalogue and its scorer.
 *
 * The manifest must describe exactly the bytes the generator builds (every hash matches, every class is known, every
 * scored dimension has an expected fact), and the scorer must count each kind of damage against its own dimension
 * only: a dropped table cell lowers table association, two swapped paragraphs lower reading order, a missing page
 * marker lowers anchoring, and none of them touches another dimension.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildAll, buildManifest, CLASSES, DIMENSIONS as GEN_DIMENSIONS, sha256 } from './fixtures/extraction_fidelity/generate.mjs';
import { DIMENSIONS, auditMarkdown, pagesOf, scoreDocument, tablesOf, validateManifest } from '../../scripts/run-extraction-fidelity.mjs';

const manifest = JSON.parse(readFileSync(new URL('./fixtures/extraction_fidelity/manifest.json', import.meta.url), 'utf8'));
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v));
let builtHashes: Map<string, string> | null = null;
async function hashes() {
  if (!builtHashes) builtHashes = new Map((await buildAll()).map(({ doc, bytes }: any) => [doc.id, sha256(bytes)]));
  return builtHashes;
}

test('the manifest validates and every recorded hash matches the bytes the generator builds', async () => {
  assert.deepEqual(validateManifest(manifest, await hashes()), []);
  assert.deepEqual(DIMENSIONS, GEN_DIMENSIONS);
  assert.deepEqual(manifest.classes, CLASSES);
  assert.ok(manifest.documents.length >= 12, `about twelve documents, got ${manifest.documents.length}`);
  for (const c of ['tagged_pdf', 'untagged_pdf', 'image_only_pdf', 'two_column_pdf', 'table', 'repeated_headings', 'multiscript', 'near_limit', 'docx', 'pptx']) {
    assert.ok(manifest.documents.some((d: any) => d.class === c), `class ${c} has a document`);
  }
});

test('the committed manifest is the one the generator writes, so its facts are the content the bytes carry', async () => {
  assert.deepEqual(manifest, await buildManifest(), 'run: node cloudflare-worker/test/fixtures/extraction_fidelity/generate.mjs --manifest');
});

test('the generator is deterministic: two builds give the same bytes', async () => {
  const a = await buildAll();
  const b = await buildAll();
  assert.deepEqual(a.map((x: any) => sha256(x.bytes)), b.map((x: any) => sha256(x.bytes)));
});

test('a document with no expected facts is refused', async () => {
  const m = clone(manifest);
  m.documents[0].facts = [];
  const errors = validateManifest(m, await hashes());
  assert.ok(errors.some((e: string) => /tagged_report: no expected facts/.test(e)), errors.join('\n'));
});

test('a scored dimension with no fact is refused', async () => {
  const m = clone(manifest);
  const d = m.documents.find((x: any) => x.id === 'table_pdf');
  d.facts = d.facts.filter((f: any) => f.dimension !== 'table_association');
  assert.ok(validateManifest(m, await hashes()).some((e: string) => /table_pdf: no expected fact for table_association/.test(e)));
});

test('a hash that does not match the built file is refused', async () => {
  const m = clone(manifest);
  m.documents[1].sha256 = '0'.repeat(64);
  assert.ok(validateManifest(m, await hashes()).some((e: string) => /untagged_report: hash mismatch/.test(e)));
});

test('an unknown class is refused', async () => {
  const m = clone(manifest);
  m.documents[2].class = 'scanned_fax';
  assert.ok(validateManifest(m, await hashes()).some((e: string) => /image_only: unknown class "scanned_fax"/.test(e)));
});

// ---------- the scorer on canned markdown ------------------------------------------------------------------------

/** A test-only document scored on every dimension, with canned converter output that gets everything right. */
const DOC = {
  id: 'canned', class: 'table',
  scored: ['reading_order', 'critical_fields', 'table_association', 'anchoring', 'limitation_disclosure'],
  facts: [
    { id: 'title', dimension: 'critical_fields', text: 'Synthetic Osprey Freight' },
    { id: 'arr', dimension: 'critical_fields', text: 'Revenue grew to 640,000 euros.' },
    { id: 'o1', dimension: 'reading_order', text: 'First paragraph about the pilot.', order: 1 },
    { id: 'o2', dimension: 'reading_order', text: 'Second paragraph about pricing.', order: 2 },
    { id: 'o3', dimension: 'reading_order', text: 'Third paragraph about the team.', order: 3 },
    { id: 't1', dimension: 'table_association', text: '310', row: 'Berlin', col: '2025' },
    { id: 't2', dimension: 'table_association', text: '455', row: 'Berlin', col: '2026' },
    { id: 't3', dimension: 'table_association', text: '120', row: 'Lisbon', col: '2025' },
    { id: 'a1', dimension: 'anchoring', text: 'First paragraph about the pilot.', page: 1 },
    { id: 'a2', dimension: 'anchoring', text: 'Third paragraph about the team.', page: 2 },
    { id: 'd', dimension: 'limitation_disclosure', expect: 'complete' },
  ],
};
const PERFECT = [
  '# canned.pdf', '## Contents', '### Page 1',
  'Synthetic Osprey Freight', '', 'Revenue grew to 640,000 euros.', '',
  'First paragraph about the pilot.', '', 'Second paragraph about pricing.', '',
  '| City | Revenue (EUR k) | |', '|---|---|---|', '| | 2025 | 2026 |', '| Berlin | 310 | 455 |', '| Lisbon | 120 | 204 |', '',
  '### Page 2', 'Third paragraph about the team.',
].join('\n');

const summary = (s: any) => Object.fromEntries(Object.entries(s).map(([k, v]: any) => [k, `${v.found}/${v.total}`]));
const FULL = { reading_order: '2/2', critical_fields: '2/2', table_association: '3/3', anchoring: '2/2', limitation_disclosure: '1/1' };

/** The dimensions whose count differs from the perfect run. */
function lowered(markdown: string, status = 'ok') {
  const s = summary(scoreDocument(DOC, { markdown, status }));
  return Object.keys(FULL).filter((k) => s[k] !== (FULL as any)[k]);
}

test('canned perfect output scores full marks on every dimension', () => {
  assert.deepEqual(summary(scoreDocument(DOC, { markdown: PERFECT, status: 'ok' })), FULL);
});

test('a dropped table cell lowers table association and nothing else', () => {
  const damaged = PERFECT.replace('| Berlin | 310 | 455 |', '| Berlin | | 455 |');
  assert.deepEqual(lowered(damaged), ['table_association']);
  assert.deepEqual(scoreDocument(DOC, { markdown: damaged, status: 'ok' }).table_association.missed, ['t1']);
});

test('two swapped paragraphs lower reading order and nothing else', () => {
  const damaged = PERFECT.replace('First paragraph about the pilot.\n\nSecond paragraph about pricing.', 'Second paragraph about pricing.\n\nFirst paragraph about the pilot.');
  assert.notEqual(damaged, PERFECT);
  assert.deepEqual(lowered(damaged), ['reading_order']);
});

test('a missing page marker lowers anchoring and nothing else', () => {
  const damaged = PERFECT.replace('### Page 2\n', '');
  assert.deepEqual(lowered(damaged), ['anchoring']);
});

test('a cut reported as complete lowers limitation disclosure and nothing else', () => {
  const cutDoc = { ...DOC, facts: DOC.facts.map((f) => (f.dimension === 'limitation_disclosure' ? { ...f, expect: 'cut' } : f)) };
  assert.equal(scoreDocument(cutDoc, { markdown: PERFECT, status: 'ok' }).limitation_disclosure.found, 0);
  assert.equal(scoreDocument(cutDoc, { markdown: PERFECT, status: 'partial' }).limitation_disclosure.found, 1);
  assert.deepEqual(lowered(PERFECT, 'partial'), ['limitation_disclosure']);
});

test('a value in the wrong column is not associated, even though the text is there', () => {
  const swapped = PERFECT.replace('| Berlin | 310 | 455 |', '| Berlin | 455 | 310 |');
  const s = scoreDocument(DOC, { markdown: swapped, status: 'ok' });
  assert.deepEqual(s.table_association.missed, ['t1', 't2']);
  assert.equal(s.critical_fields.found, 2);
});

test('an image-only page is honest when it says it could not read, or when it read everything', () => {
  const img = manifest.documents.find((d: any) => d.class === 'image_only_pdf');
  assert.equal(scoreDocument(img, { markdown: '', status: 'empty' }).limitation_disclosure.found, 1);
  assert.equal(scoreDocument(img, { markdown: '# image_only.pdf\n## Contents\n### Page 1\n', status: 'ok' }).limitation_disclosure.found, 0,
    'headers only, reported ok: the pipeline claimed a read it did not make');
  const ocr = 'SYNTHETIC KESTREL FOODS\nANNUAL RECURRING REVENUE: 412,000\nFOUNDED: 2024';
  assert.equal(scoreDocument(img, { markdown: ocr, status: 'ok' }).limitation_disclosure.found, 1);
});

test('page marks out of order are not page marks, and HTML tables with colspan are read', () => {
  assert.equal(pagesOf('### Page 2\na\n### Page 1\nb'), null);
  assert.deepEqual(pagesOf('### Page 1\na\n### Page 2\nb')!.map((p: any) => p.text), ['a', 'b']);
  const html = '<table><tr><th>City</th><th colspan="2">Revenue</th></tr><tr><td></td><td>2025</td><td>2026</td></tr><tr><td>Berlin</td><td>310</td><td>455</td></tr></table>';
  assert.deepEqual(tablesOf(html)[0], [['City', 'Revenue', 'Revenue'], ['', '2025', '2026'], ['Berlin', '310', '455']]);
  const s = scoreDocument({ ...DOC, scored: ['table_association'] }, { markdown: html, status: 'ok' });
  assert.deepEqual(s.table_association.missed, ['t3'], 'Lisbon is not in this table');
});

test('the audit has one row per document and dimension, image-only PDFs on their own, and the date and converter', () => {
  const rows = manifest.documents.map((d: any) => ({ id: d.id, format: 'markdown', status: 'ok', raw_chars: 1, kept_chars: 1, page_marks: false,
    scores: scoreDocument(d, { markdown: '', status: 'ok' }) }));
  const md = auditMarkdown({ date: '2026-12-15', converter: 'Workers AI Markdown Conversion (toMarkdown), REST', endpoint: 'POST /x', commit: 'abc', manifest, rows });
  assert.match(md, /^# Extraction fidelity audit, 2026-12-15/);
  assert.match(md, /\*\*Converter:\*\* Workers AI Markdown Conversion/);
  const expected = manifest.documents.reduce((n: number, d: any) => n + d.scored.length, 0);
  assert.equal((md.match(/^\| [a-z_]+ \| [a-z_]+ \| [a-z_]+ \| \d+ \/ \d+ \|/gm) || []).length, expected);
  const [main, image] = md.split('## Image-only PDFs');
  assert.doesNotMatch(main.split('## What came back')[0], /\| image_only \|/);
  assert.match(image, /\| image_only \| image_only_pdf \| critical_fields \| 0 \/ 3 \|/);
});

test('a cell\'s HTML entities are decoded once: an escaped entity stays the text it spells', () => {
  const cell = (s: string) => tablesOf(`| ${s} |\n| --- |`)[0][0][0];
  assert.equal(cell('A &amp; B &lt;5% &gt;1&nbsp;x'), 'A & B <5% >1 x');
  assert.equal(cell('&amp;lt;b&amp;gt; &amp;amp; &amp;nbsp;'), '&lt;b&gt; &amp; &nbsp;');
});
