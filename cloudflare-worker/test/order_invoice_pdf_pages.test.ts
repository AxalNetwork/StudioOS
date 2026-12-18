/**
 * D10439 (#10439) — a long cart order's invoice keeps every line and its totals on a page.
 *
 * On main the invoice had one page and moved down 16pt a line with no bound, so a long order drew its last lines and
 * totals below the page edge. The Worker has no PDF text extractor for layout, so these tests read the pure layout
 * `layoutOrderInvoice` returns before drawing (pages, placed text, rules); one test checks the saved PDF has that
 * many pages.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/order_invoice_pdf_pages.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { d1Over } from './_d1_sqlite.mjs';
import { pdfPageTexts } from './_pdf_text.ts';
import { ensureOrdersSchema, renderOrderInvoicePdf, orderInvoiceInput } from '../src/services/orders.ts';
import {
  layoutOrderInvoice,
  INVOICE_PAGE,
  INVOICE_HEADINGS,
  type InvoiceLayoutInput,
  type InvoicePage,
} from '../src/services/orderInvoicePdf.ts';

const { width: W, height: H, margin: M } = INVOICE_PAGE;

async function helvetica() {
  const doc = await PDFDocument.create();
  return { regular: await doc.embedFont(StandardFonts.Helvetica), bold: await doc.embedFont(StandardFonts.HelveticaBold) };
}

const ref = (n: number) => `MRD-2026-PG${String(n).padStart(3, '0')}`;

/** An order of `n` lines, each with a long unique name, and a discount. */
async function fixture(counts: number[], pack = false) {
  const db = new DatabaseSync(':memory:');
  db.exec("CREATE TABLE users (id INTEGER PRIMARY KEY, email TEXT, name TEXT); INSERT INTO users VALUES (7, 'buyer@example.test', 'Fixture Buyer');");
  const env = { DB: d1Over(db), STRIPE_PRICE_AI_TOPUP: 'price_FixturePagesPack' } as any;
  await ensureOrdersSchema(env);
  for (const n of counts) {
    const lines = Array.from({ length: n }, (_, i) => ({
      price_id: pack ? 'price_FixturePagesPack' : `price_FixturePg${i}`,
      name: `L${i + 1} Fixture Annual Founder Template Bundle with every jurisdiction and a long descriptive suffix`,
      quantity: 1,
      line_total: 1000 + i,
      unit_amount: 1000 + i,
    }));
    const subtotal = lines.reduce((s, l) => s + l.line_total, 0);
    db.prepare(`INSERT INTO orders (id, order_ref, user_id, status, currency, subtotal_cents, discount_cents, vat_cents, total_cents, items_json, paid_at)
      VALUES (?, ?, 7, 'paid', 'usd', ?, 500, 250, ?, ?, '2026-12-01 09:00:00')`)
      .run(ref(n), ref(n), subtotal, subtotal - 500 + 250, JSON.stringify(lines));
  }
  return env;
}

/** The layout's invariants; returns the page holding the totals. */
function assertInvariants(pages: InvoicePage[], input: InvoiceLayoutInput, fonts: Awaited<ReturnType<typeof helvetica>>) {
  const all = pages.flatMap((p, page) => p.texts.map((t) => ({ ...t, page })));
  // Every drawn text inside the margins.
  for (const t of all) {
    if (!t.text) continue;
    const w = fonts[t.font].widthOfTextAtSize(t.text, t.size);
    assert.ok(t.y >= M && t.y <= H - M, `${t.role} "${t.text}" y=${t.y} on page ${t.page + 1}`);
    assert.ok(t.x >= M && t.x + w <= W - M + 1e-6, `${t.role} "${t.text}" x=${t.x}..${t.x + w}`);
  }
  for (const p of pages) for (const y of p.rules) assert.ok(y >= M && y <= H - M, `rule at ${y}`);
  // Every line once: label, quantity and amount, together on one page and one baseline.
  input.lines.forEach((line, i) => {
    for (const role of ['line_label', 'line_qty', 'line_amount'] as const) {
      const hits = all.filter((t) => t.role === role && t.index === i);
      assert.equal(hits.length, 1, `line ${i + 1} ${role} drawn ${hits.length} times`);
    }
    const [label, amount] = ['line_label', 'line_amount'].map((r) => all.find((t) => t.role === r && t.index === i)!);
    assert.equal(label.page, amount.page);
    assert.equal(label.y, amount.y);
    assert.equal(amount.text, line.amount);
    assert.ok(label.text.length > 10 && line.label.startsWith(label.text), label.text);
  });
  assert.equal(all.filter((t) => t.role.startsWith('line_')).length, input.lines.length * 3, 'no extra line text');
  // The totals block whole, on one page, after the last line, every row once.
  const block = all.filter((t) => t.role.startsWith('totals_') || t.role === 'note');
  const blockPages = new Set(block.map((t) => t.page));
  assert.equal(blockPages.size, 1, `totals block split across pages ${[...blockPages].map((p) => p + 1)}`);
  const totalsPage = [...blockPages][0];
  assert.equal(totalsPage, pages.length - 1, 'the totals close the invoice');
  input.totals.forEach((t, i) => {
    assert.equal(all.filter((x) => x.role === 'totals_label' && x.index === i).length, 1, `${t.label} once`);
    const amounts = all.filter((x) => x.role === 'totals_amount' && x.index === i);
    assert.equal(amounts.length, 1, `${t.label} amount once`);
    assert.equal(amounts[0].text, t.amount);
  });
  const total = input.totals.find((t) => t.strong)!;
  assert.equal(all.filter((t) => t.text === total.amount && t.role === 'totals_amount').length, 1, 'the total amount once');
  const lastLine = all.filter((t) => t.role === 'line_label').at(-1);
  if (lastLine && lastLine.page === totalsPage) assert.ok(Math.max(...block.map((t) => t.y)) < lastLine.y, 'totals below the lines');
  // Every page after the first repeats the headings and the reference with its page number.
  pages.forEach((p, n) => {
    const headings = p.texts.filter((t) => t.role === 'heading').map((t) => t.text);
    assert.deepEqual(headings, [...INVOICE_HEADINGS], `page ${n + 1} headings`);
    const reference = p.texts.filter((t) => t.role === 'reference');
    assert.equal(reference.length, 1);
    if (pages.length > 1) assert.equal(reference[0].text, `Invoice: ${input.orderRef} · page ${n + 1} of ${pages.length}`);
    else assert.equal(reference[0].text, `Invoice: ${input.orderRef}`);
  });
  assert.equal(all.filter((t) => t.role === 'seller').length, 1, 'the letterhead is on page 1 only');
  return totalsPage;
}

for (const n of [34, 35, 37]) {
  test(`a ${n}-line order with a discount and long names keeps every line and the totals inside the page`, async () => {
    const fonts = await helvetica();
    const env = await fixture([n]);
    const input = await orderInvoiceInput(env, ref(n));
    assert.equal(input.totals.map((t) => t.label).join(','), 'Subtotal,Discount,VAT,Total');
    const pages = layoutOrderInvoice(input, fonts);
    assert.equal(pages.length, 2, `${n} lines need two pages`);
    assertInvariants(pages, input, fonts);
  });
}

test('35 lines fill page one; 34 lines leave no room for the totals, which move whole to page two', async () => {
  const fonts = await helvetica();
  const env = await fixture([34, 35, 37]);
  const onPage = async (n: number) => {
    const pages = layoutOrderInvoice(await orderInvoiceInput(env, ref(n)), fonts);
    return pages.map((p) => p.texts.filter((t) => t.role === 'line_label').length);
  };
  assert.deepEqual(await onPage(34), [34, 0]);
  assert.deepEqual(await onPage(35), [35, 0]);
  assert.deepEqual(await onPage(37), [35, 2]);
});

test('a token-pack note stays with the totals; a short order is one page with no page label', async () => {
  const fonts = await helvetica();
  const env = await fixture([1, 29, 30], true);
  for (const n of [29, 30]) {
    const input = await orderInvoiceInput(env, ref(n));
    assert.ok(input.note, 'pack orders carry the note');
    const pages = layoutOrderInvoice(input, fonts);
    const totalsPage = assertInvariants(pages, input, fonts);
    assert.ok(pages[totalsPage].texts.some((t) => t.role === 'note'));
  }
  const one = await orderInvoiceInput(env, ref(1));
  const pages = layoutOrderInvoice(one, fonts);
  assert.equal(pages.length, 1);
  assertInvariants(pages, one, fonts);
});

test('the saved PDF has as many pages as the layout, each continuation page with the headings', async () => {
  const fonts = await helvetica();
  const env = await fixture([1, 37]);
  for (const n of [1, 37]) {
    const pages = layoutOrderInvoice(await orderInvoiceInput(env, ref(n)), fonts);
    const bytes = await renderOrderInvoicePdf(env, ref(n));
    assert.equal((await PDFDocument.load(bytes)).getPageCount(), pages.length, `${n} lines`);
    const texts = await pdfPageTexts(bytes);
    assert.equal(texts.length, pages.length);
    texts.forEach((t, i) => assert.ok(t.includes('Item Qty Amount'), `page ${i + 1}`));
    if (pages.length > 1) {
      assert.ok(texts[1].startsWith(`Invoice: ${ref(n)} · page 2 of 2`), texts[1].slice(0, 60));
      assert.ok(texts[1].includes('L37 Fixture') && texts[1].includes('Total'));
    }
  }
});
