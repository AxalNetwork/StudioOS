/**
 * D10439 (#10439) — a cart order's invoice renders for any buyer and item name.
 *
 * Helvetica encodes WinAnsi only and pdf-lib throws on anything else, so on main a Cyrillic buyer name, an item
 * name with a combining mark that has no precomposed WinAnsi form, or an emoji made the render throw: the download
 * refused and the receipt went out with no attachment and no word of it. Here:
 *  - every placed string is NFC-normalised and each grapheme the font cannot encode draws as one `?`;
 *  - a label too wide for its column keeps whole graphemes, so no surrogate pair is ever cut in half;
 *  - a failed render during fulfilment writes one structured log line (reference, reason, time; no name or email)
 *    and the receipt says where to download the invoice.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/order_invoice_pdf_unicode.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { d1Over } from './_d1_sqlite.mjs';
import { pdfText } from './_pdf_text.ts';
import { ensureOrdersSchema, renderOrderInvoicePdf, orderInvoiceInput } from '../src/services/orders.ts';
import {
  encodeForCharset,
  truncateToWidth,
  layoutOrderInvoice,
  renderInvoiceAttachment,
  orderInvoiceDownloadUrl,
  INVOICE_PLACEHOLDER,
  INVOICE_PAGE,
} from '../src/services/orderInvoicePdf.ts';
import { brandedInvoiceContent, INVOICE_NOT_ATTACHED_NOTE } from '../src/services/email.ts';

async function helvetica() {
  const doc = await PDFDocument.create();
  return { regular: await doc.embedFont(StandardFonts.Helvetica), bold: await doc.embedFont(StandardFonts.HelveticaBold) };
}

/** An unpaired high or low surrogate anywhere in `s`. */
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

const NAMES = {
  cyrillic: 'Ирина Фикстурова',
  cjk: '测试买家',
  arabic: 'مشتري تجريبي',
  combiningComposable: 'Zoé Fixture', // NFC makes é, which WinAnsi has
  combiningBare: 'Fixture ṉame', // n + macron below: no precomposed WinAnsi form
  emoji: 'Fixture 🚀 Pack',
  zwjFamily: 'Fixture 👩‍👩‍👧 Bundle',
  flag: 'Fixture 🇦🇪 Edition',
};

async function fixture(buyerName: string, itemNames: string[]) {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE users (id INTEGER PRIMARY KEY, email TEXT, name TEXT)');
  db.prepare('INSERT INTO users VALUES (7, ?, ?)').run('buyer@example.test', buyerName);
  const env = { DB: d1Over(db) } as any;
  await ensureOrdersSchema(env);
  const lines = itemNames.map((name, i) => ({ price_id: `price_FixtureU${i}`, name, quantity: 1, line_total: 1000, unit_amount: 1000 }));
  db.prepare(`INSERT INTO orders (id, order_ref, user_id, status, currency, subtotal_cents, vat_cents, total_cents, items_json, paid_at)
    VALUES ('MRD-2026-UNI01', 'MRD-2026-UNI01', 7, 'paid', 'usd', ?, 0, ?, ?, '2026-12-01 09:00:00')`)
    .run(lines.length * 1000, lines.length * 1000, JSON.stringify(lines));
  return env;
}

for (const [kind, name] of Object.entries(NAMES)) {
  test(`a buyer and an item named in ${kind} text render, the unencodable part drawn as the placeholder`, async () => {
    const env = await fixture(name, [name, 'Fixture Plain Item']);
    const bytes = await renderOrderInvoicePdf(env, 'MRD-2026-UNI01');
    const text = await pdfText(bytes);
    assert.ok(text.includes('Fixture Plain Item 1'), 'the other line still draws');
    assert.ok(text.includes('Billed to: '), 'the billed-to line draws');
  });
}

test('placeholders: NFC first, one `?` per unencodable grapheme, everything else kept', async () => {
  const { regular } = await helvetica();
  const charset = new Set(regular.getCharacterSet());
  assert.equal(INVOICE_PLACEHOLDER, '?');
  assert.equal(encodeForCharset(NAMES.combiningComposable, charset), 'Zoé Fixture');
  assert.equal(encodeForCharset(NAMES.combiningBare, charset), 'Fixture ?ame');
  assert.equal(encodeForCharset(NAMES.emoji, charset), 'Fixture ? Pack');
  assert.equal(encodeForCharset(NAMES.zwjFamily, charset), 'Fixture ? Bundle', 'a joined emoji is one grapheme, one placeholder');
  assert.equal(encodeForCharset(NAMES.flag, charset), 'Fixture ? Edition');
  assert.equal(encodeForCharset(NAMES.cyrillic, charset), '????? ??????????');
  assert.equal(encodeForCharset('Fixture\nBuyer\tCo', charset), 'Fixture Buyer Co', 'control characters become spaces');
  assert.equal(encodeForCharset('Fixture — Café · £5 €', charset), 'Fixture — Café · £5 €', 'WinAnsi text is unchanged');
  for (const name of Object.values(NAMES)) {
    for (const ch of encodeForCharset(name, charset)) assert.ok(charset.has(ch.codePointAt(0)!), `${name}: ${ch}`);
  }
});

test('every text the layout places is encodable by its font, and the PDF draws the placeholders', async () => {
  const fonts = await helvetica();
  const env = await fixture(NAMES.cyrillic, Object.values(NAMES));
  const pages = layoutOrderInvoice(await orderInvoiceInput(env, 'MRD-2026-UNI01'), fonts);
  for (const p of pages) for (const t of p.texts) {
    const set = new Set(fonts[t.font].getCharacterSet());
    for (const ch of t.text) assert.ok(set.has(ch.codePointAt(0)!), `${t.role} ${JSON.stringify(t.text)}`);
  }
  const billed = pages[0].texts.find((t) => t.role === 'billed_to')!;
  assert.equal(billed.text, 'Billed to: ????? ?????????? · buyer@example.test');
  const text = await pdfText(await renderOrderInvoicePdf(env, 'MRD-2026-UNI01'));
  assert.ok(text.includes('Fixture ? Pack 1'), text);
  assert.ok(text.includes('Zoé Fixture 1'), 'é drawn as WinAnsi, read back as Latin-1');
});

test('truncation keeps whole graphemes: never half a surrogate pair, never a mark without its base', () => {
  // A measure that counts UTF-16 units, so any unit-based cut would land mid-pair.
  const width = (s: string) => s.length * 5;
  const emojiRun = '🚀'.repeat(20) + 'x';
  for (let max = 0; max <= 120; max += 5) {
    const out = truncateToWidth(emojiRun, width, max);
    assert.doesNotMatch(out, LONE_SURROGATE, `max ${max}: ${JSON.stringify(out)}`);
    assert.ok(width(out) <= max, `max ${max} fits`);
    assert.ok(emojiRun.startsWith(out));
  }
  assert.equal(truncateToWidth(emojiRun, width, 15), '🚀', 'the longest prefix that fits: 3 units hold one pair, not one and a half');
  assert.equal(truncateToWidth('ééé', width, 15), 'é', 'a combining mark stays with its base');
  assert.equal(truncateToWidth('Fixture', width, 1000), 'Fixture', 'a label that fits is untouched');
  assert.equal(truncateToWidth('abcdefgh', width, 20), 'abcd', 'the longest prefix, not a shorter one');
});

test('an over-long label is truncated inside its column and keeps a prefix of its text', async () => {
  const fonts = await helvetica();
  const long = 'Fixture Annual Templates Bundle with every jurisdiction and a very long descriptive suffix 🚀🚀🚀';
  const env = await fixture('Fixture Buyer', [long]);
  const [page] = layoutOrderInvoice(await orderInvoiceInput(env, 'MRD-2026-UNI01'), fonts);
  const label = page.texts.find((t) => t.role === 'line_label')!;
  const qty = page.texts.find((t) => t.role === 'line_qty')!;
  assert.ok(label.text.length > 10 && long.startsWith(label.text), label.text);
  assert.ok(label.x + fonts.regular.widthOfTextAtSize(label.text, label.size) <= qty.x - 8);
  assert.ok(label.text.length < long.length);
  assert.ok(label.x >= INVOICE_PAGE.margin);
});

test('a failed render during fulfilment logs reference, reason and time — no name or email — and names the download page', async () => {
  const lines: string[] = [];
  const at = new Date('2026-12-01T09:00:00Z');
  const url = orderInvoiceDownloadUrl('https://axal.example/', 'MRD-2026-UNI01');
  assert.equal(url, 'https://axal.example/checkout/confirmation?order=MRD-2026-UNI01');
  const failed = await renderInvoiceAttachment('MRD-2026-UNI01', async () => {
    throw new Error('WinAnsi cannot encode "Fixture Buyer <buyer@example.test>"');
  }, { downloadUrl: url, now: () => at, log: (l) => lines.push(l) });
  assert.equal(failed.pdfBytes, null);
  assert.equal(failed.downloadUrl, url);
  assert.equal(lines.length, 1, 'one log line');
  const entry = JSON.parse(lines[0]);
  assert.deepEqual(Object.keys(entry).sort(), ['at', 'event', 'order_ref', 'reason']);
  assert.equal(entry.event, 'order_invoice_attachment_failed');
  assert.equal(entry.order_ref, 'MRD-2026-UNI01');
  assert.equal(entry.at, '2026-12-01T09:00:00.000Z');
  assert.match(entry.reason, /^Error: WinAnsi cannot encode/);
  assert.ok(!lines[0].includes('Fixture Buyer') && !lines[0].includes('buyer@example.test'), lines[0]);

  const code = await renderInvoiceAttachment('MRD-2026-UNI01', async () => { throw new Error('order_not_found'); },
    { downloadUrl: url, now: () => at, log: (l) => lines.push(l) });
  assert.equal(code.pdfBytes, null);
  assert.equal(JSON.parse(lines[1]).reason, 'order_not_found');

  const ok = await renderInvoiceAttachment('MRD-2026-UNI01', async () => new Uint8Array([1]), { downloadUrl: url, log: (l) => lines.push(l) });
  assert.deepEqual(ok, { pdfBytes: new Uint8Array([1]), downloadUrl: null });
  assert.equal(lines.length, 2, 'a render that works logs nothing');
});

test('the receipt without an attachment says where to download the invoice; with one, or from other senders, it is unchanged', () => {
  const base = {
    to: 'buyer@example.test', name: 'Fixture Buyer', amountCents: 1000, currency: 'usd',
    description: 'Fixture Plain Item ×1', invoiceNumber: 'MRD-2026-UNI01', paidAt: new Date('2026-12-01T09:00:00Z'),
  };
  const url = 'https://axal.example/checkout/confirmation?order=MRD-2026-UNI01';
  const missing = brandedInvoiceContent({ ...base, pdfBytes: null, invoiceDownloadUrl: url });
  assert.ok(missing.html.includes(`${INVOICE_NOT_ATTACHED_NOTE} <a href="${url}"`), 'the html names the download page');
  assert.ok(missing.text.split('\n').includes(`${INVOICE_NOT_ATTACHED_NOTE} ${url}`), 'so does the text part');
  assert.ok(!missing.text.includes('is attached'));
  const attached = brandedInvoiceContent({ ...base, pdfBytes: new Uint8Array([1]), invoiceDownloadUrl: url });
  assert.ok(!attached.html.includes(INVOICE_NOT_ATTACHED_NOTE) && attached.text.includes('Your invoice PDF is attached.'));
  assert.deepEqual(brandedInvoiceContent({ ...base, pdfBytes: null }), brandedInvoiceContent(base), 'no URL, no change');
});

test('fulfilment sends the render through renderInvoiceAttachment and passes its download page to the receipt', () => {
  const src = readFileSync('cloudflare-worker/src/services/orders.ts', 'utf8');
  assert.doesNotMatch(src, /renderOrderInvoicePdf\(env, orderRef\)\.catch\(/, 'no silent catch');
  assert.match(src, /renderInvoiceAttachment\(orderRef, \(\) => renderOrderInvoicePdf\(env, orderRef\)/);
  assert.match(src, /pdfBytes: invoice\.pdfBytes,\n\s+invoiceDownloadUrl: invoice\.downloadUrl,/);
});
