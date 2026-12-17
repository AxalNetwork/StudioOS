/**
 * D10449 (#10449): every chunk the shared extractor returns says where it came from.
 *
 * The locator is the chunk's character offset and length in the returned markdown, an exact-quote selector, the
 * converter's page mark or `'none'`, and the SHA-256 of the source bytes. A page is read only from a PDF's
 * "### Page N" headings running 1, 2, 3 … in order; anything else has no page, and says `'none'` rather than a
 * guessed 1 or a silent null.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  chunkMarkdown, chunkWithLocators, extractDeck, extractionFrom, pageMarks, sourceDigest,
} from '../src/services/deckExtract.ts';

/** Synthetic converter output in the documented Workers AI `toMarkdown` PDF shape. */
const PAGED = [
  '# deck.pdf',
  '## Metadata',
  '- PDFFormatVersion=1.7',
  '## Contents',
  '### Page 1',
  'Acme Robotics. Warehouse picking arms for mid-size distributors.',
  '### Page 2',
  'Problem: pickers walk twelve miles a shift.',
  '',
  'Customers lose a fifth of orders to late picks.',
  '### Page 3',
  'Traction: 14 pilots, 3 paid.',
].join('\n');

const UNPAGED = '# Market\n\nWarehouses spend $40B a year on picking.\n\n\n# Team\n\nTwo founders from logistics.';

function assertRoundTrip(markdown: string, chunks: ReturnType<typeof chunkMarkdown>) {
  for (const c of chunks) {
    assert.ok(c.locator, `chunk ${c.idx} has no locator`);
    const { offset, length, quote } = c.locator!;
    assert.equal(markdown.slice(offset, offset + length), c.text, `chunk ${c.idx}: offset ${offset}+${length} is not its text`);
    assert.equal(markdown.slice(offset, offset + quote.length), quote, `chunk ${c.idx}: the quote is not the slice at its offset`);
    assert.ok(quote.length > 0 && quote.length <= 80, `chunk ${c.idx}: quote length ${quote.length}`);
    assert.ok(c.text.startsWith(quote), `chunk ${c.idx}: the quote is not the start of the chunk`);
  }
}

test('a paged PDF yields chunks with the converter page, offsets that round-trip and exact quotes', () => {
  const sha = 'a'.repeat(64);
  const r = extractionFrom(PAGED, { pdf: true, sourceSha256: sha });
  assert.equal(r.status, 'ok');
  assert.ok(r.chunks.length >= 4, `expected several chunks, got ${r.chunks.length}`);
  assertRoundTrip(r.markdown, r.chunks);

  const pageOf = (needle: string) => r.chunks.find((c) => c.text.includes(needle))!.locator!.page;
  assert.equal(pageOf('Acme Robotics'), 1);
  assert.equal(pageOf('pickers walk'), 2);
  assert.equal(pageOf('Traction'), 3);
  // The header before the first page mark is on no page: it is not page 1.
  assert.equal(r.chunks[0].locator!.page, 'none');
  assert.equal(r.chunks[0].page, null);
  // The legacy `page` field mirrors the locator for existing readers.
  for (const c of r.chunks) assert.equal(c.page, c.locator!.page === 'none' ? null : c.locator!.page);
  for (const c of r.chunks) assert.equal(c.locator!.source_sha256, sha);
  // idx and text stay as before.
  assert.deepEqual(r.chunks.map((c) => c.idx), r.chunks.map((_, i) => i));
  assert.deepEqual(r.chunks.map((c) => c.text), chunkMarkdown(r.markdown).map((c) => c.text));
});

test('without page marks every chunk says none, never page 1 and never a bare null', () => {
  const r = extractionFrom(UNPAGED, { sourceSha256: 'b'.repeat(64) });
  assert.ok(r.chunks.length >= 2);
  assertRoundTrip(r.markdown, r.chunks);
  for (const c of r.chunks) {
    assert.equal(c.locator!.page, 'none', `chunk ${c.idx} reported page ${c.locator!.page}`);
    assert.notEqual(c.locator!.page, 1);
    assert.notEqual(c.locator!.page, null);
  }
});

test('page headings are trusted only on a PDF, and only when they run 1, 2, 3 in order', () => {
  assert.ok(pageMarks(PAGED, true));
  assert.equal(pageMarks(PAGED, false), null, 'a markdown file with "### Page" text is not paged');
  const outOfOrder = PAGED.replace('### Page 2', '### Page 7');
  assert.equal(pageMarks(outOfOrder, true), null);
  const notFromOne = PAGED.replace('### Page 1', '### Page 0');
  assert.equal(pageMarks(notFromOne, true), null);
  for (const c of extractionFrom(outOfOrder, { pdf: true }).chunks) assert.equal(c.locator!.page, 'none');
});

test('offsets survive leading whitespace between blocks', () => {
  const md = 'First paragraph about pricing.\n\n\n   Second paragraph, indented.\n\n\nThird.';
  const { chunks } = chunkWithLocators(md);
  assert.equal(chunks.length, 3);
  assertRoundTrip(md, chunks);
  assert.equal(chunks[1].locator!.offset, md.indexOf('Second'));
});

test('a long chunk keeps a short quote, and a shortened chunk still round-trips', () => {
  const md = `# Long\n${'x'.repeat(5000)}`;
  const { chunks } = chunkWithLocators(md);
  assertRoundTrip(md, chunks);
  assert.equal(chunks[0].locator!.quote.length, 80);
  assert.equal(chunks[0].locator!.length, 4000);
});

test('the locators are bound to the SHA-256 of the source bytes', async () => {
  const bytes = new TextEncoder().encode(UNPAGED);
  const expected = createHash('sha256').update(bytes).digest('hex');
  assert.equal(await sourceDigest(bytes), expected);
  const r = await extractDeck({} as any, bytes, 'text/markdown', 'notes.md');
  assert.equal(r.source_sha256, expected);
  for (const c of r.chunks) assert.equal(c.locator!.source_sha256, expected);
});
