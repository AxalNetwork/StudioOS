/**
 * D10439 (#10439) — the cart order invoice's text encoding and pagination, apart from the order store.
 *
 * `layoutOrderInvoice` is pure: given the invoice's words (`InvoiceLayoutInput`) and two fonts to measure with, it
 * returns the pages and every placed text and rule, before anything is drawn. `renderOrderInvoiceDocument` draws that
 * layout with pdf-lib's standard Helvetica pair and saves it. `services/orders.ts` builds the input from the order row.
 *
 * ENCODING. Helvetica covers WinAnsi only, and pdf-lib throws on any other character. Every string is NFC-normalised
 * (so `e` + a combining acute becomes `é`), control characters become spaces, and each grapheme with a code point the
 * font's character set lacks is replaced, whole, by one `?` (`INVOICE_PLACEHOLDER`). So a non-Latin name, a mark with
 * no precomposed WinAnsi form, or an emoji (with its joiners and modifiers) draws as `?` and the render completes.
 *
 * TRUNCATION. A label wider than its column keeps the longest prefix of whole graphemes that fits (binary search), so
 * a code point and a surrogate pair are never cut. No ellipsis is added: the invoice's look is unchanged.
 *
 * PAGES. US Letter, 54pt margins, 16pt rows. A row whose baseline would fall below the bottom margin starts a new
 * page, which repeats the invoice reference with `page n of m` and the column headings. The totals block (rule,
 * subtotal, discount, VAT, total, token-pack note) is placed whole: if its lowest line would cross the margin, all of
 * it moves to a new page. A one-page invoice reads exactly as before (no page label).
 *
 * ATTACHMENT. `renderInvoiceAttachment` runs a render for the receipt email; on failure it writes one structured log
 * line (order reference, reason, time; never a name or email) and hands back the order's download page instead.
 */
import type { PDFFont } from 'pdf-lib';

export const INVOICE_PAGE = { width: 612, height: 792, margin: 54 } as const;
/** What a character the font cannot encode draws as. In WinAnsi, so it can always be drawn. */
export const INVOICE_PLACEHOLDER = '?';
export const INVOICE_ROW_STEP = 16;
export const INVOICE_HEADINGS = ['Item', 'Qty', 'Amount'] as const;

/** The two things layout needs from a font: its width at a size, and the code points it can encode. */
export interface InvoiceFontMetrics {
  widthOfTextAtSize(text: string, size: number): number;
  getCharacterSet(): number[];
}
export type InvoiceFontKey = 'regular' | 'bold';
export type InvoiceColor = 'ink' | 'muted' | 'brand';
export type InvoiceTextRole =
  | 'seller' | 'title' | 'descriptor' | 'reference' | 'date' | 'billed_to' | 'status'
  | 'heading' | 'line_label' | 'line_qty' | 'line_amount' | 'totals_label' | 'totals_amount' | 'note';

export interface PlacedText {
  text: string;
  x: number;
  y: number;
  size: number;
  font: InvoiceFontKey;
  color: InvoiceColor;
  role: InvoiceTextRole;
  /** The line's index in `input.lines` (line_* roles), or the totals row's index (totals_* roles). */
  index?: number;
}
export interface InvoicePage {
  texts: PlacedText[];
  /** Horizontal rules, margin to margin, at these baselines. */
  rules: number[];
}

export interface InvoiceLayoutInput {
  orderRef: string;
  sellerName: string;
  sellerDescriptor: string;
  date: string;
  /** Lines under "Date", each drawn as given: `Billed to: …`, then the company and VAT number when the order has them (D10438). Empty when there is no buyer. */
  billedTo: string[];
  status: string;
  lines: Array<{ label: string; quantity: string; amount: string }>;
  totals: Array<{ label: string; amount: string; strong?: boolean }>;
  note: string | null;
}

// ---------------------------------------------------------------------------
// Text: graphemes, encoding, truncation.
// ---------------------------------------------------------------------------

const SEGMENTER: { segment(s: string): Iterable<{ segment: string }> } | null =
  typeof Intl !== 'undefined' && typeof (Intl as any).Segmenter === 'function'
    ? new (Intl as any).Segmenter(undefined, { granularity: 'grapheme' })
    : null;

/** User-perceived characters; whole code points where `Intl.Segmenter` is missing. */
export function graphemes(text: string): string[] {
  if (SEGMENTER) return Array.from(SEGMENTER.segment(text), (s) => s.segment);
  return Array.from(text);
}

/** `text` with every grapheme the character set cannot encode replaced by one placeholder. */
export function encodeForCharset(text: string, charset: ReadonlySet<number>): string {
  const normalised = String(text ?? '').normalize('NFC').replace(/[\p{Cc}\u2028\u2029]/gu, ' ');
  let out = '';
  for (const g of graphemes(normalised)) {
    let ok = true;
    for (const ch of g) {
      if (!charset.has(ch.codePointAt(0)!)) { ok = false; break; }
    }
    out += ok ? g : INVOICE_PLACEHOLDER;
  }
  return out;
}

/** The longest prefix of whole graphemes whose width is at most `maxWidth` (all of `text` when it fits). */
export function truncateToWidth(text: string, width: (s: string) => number, maxWidth: number): string {
  if (width(text) <= maxWidth) return text;
  const parts = graphemes(text);
  let lo = 0; // parts.slice(0, lo) fits
  let hi = parts.length; // parts.slice(0, hi) does not
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (width(parts.slice(0, mid).join('')) <= maxWidth) lo = mid;
    else hi = mid;
  }
  return parts.slice(0, lo).join('');
}

// ---------------------------------------------------------------------------
// Layout.
// ---------------------------------------------------------------------------

/** The pages and placed text of an invoice. Pure: no PDF is created. */
export function layoutOrderInvoice(
  input: InvoiceLayoutInput,
  fonts: Record<InvoiceFontKey, InvoiceFontMetrics>,
): InvoicePage[] {
  const { width: W, height: H, margin: M } = INVOICE_PAGE;
  const right = W - M;
  const amountX = right - 120;
  const qtyX = amountX - 60;
  const charsets: Record<InvoiceFontKey, Set<number>> = {
    regular: new Set(fonts.regular.getCharacterSet()),
    bold: new Set(fonts.bold.getCharacterSet()),
  };
  /** Encodable, and no wider than `maxWidth`. */
  const fit = (raw: string, font: InvoiceFontKey, size: number, maxWidth: number) =>
    truncateToWidth(encodeForCharset(raw, charsets[font]), (s) => fonts[font].widthOfTextAtSize(s, size), maxWidth);

  const pages: InvoicePage[] = [];
  let page!: InvoicePage;
  let y = 0;
  const put = (t: Omit<PlacedText, 'text'> & { raw: string; maxWidth: number }) => {
    const { raw, maxWidth, ...rest } = t;
    page.texts.push({ ...rest, text: fit(raw, t.font, t.size, maxWidth) });
  };
  const headings = () => {
    page.rules.push(y);
    y -= 18;
    const hx = [M, qtyX, amountX];
    const hw = [qtyX - M - 8, amountX - qtyX - 8, right - amountX];
    INVOICE_HEADINGS.forEach((h, i) => put({ raw: h, x: hx[i], y, size: 9.5, font: 'bold', color: 'ink', role: 'heading', maxWidth: hw[i] }));
    y -= INVOICE_ROW_STEP;
  };
  const continuationPage = () => {
    page = { texts: [], rules: [] };
    pages.push(page);
    y = H - 64;
    // The reference's words are set once the page count is known (below).
    put({ raw: '', x: M, y, size: 10, font: 'regular', color: 'muted', role: 'reference', maxWidth: right - M });
    y -= 22;
    headings();
  };

  // Page 1 — the header, as before.
  page = { texts: [], rules: [] };
  pages.push(page);
  y = H - 64;
  const titleW = fonts.bold.widthOfTextAtSize('INVOICE', 16);
  put({ raw: input.sellerName, x: M, y, size: 16, font: 'bold', color: 'brand', role: 'seller', maxWidth: right - titleW - 12 - M });
  put({ raw: 'INVOICE', x: right - titleW, y, size: 16, font: 'bold', color: 'ink', role: 'title', maxWidth: titleW });
  y -= 14;
  put({ raw: input.sellerDescriptor, x: M, y, size: 9, font: 'regular', color: 'muted', role: 'descriptor', maxWidth: right - M });
  y -= 18;
  put({ raw: '', x: M, y, size: 10, font: 'regular', color: 'muted', role: 'reference', maxWidth: right - M });
  y -= 14;
  put({ raw: `Date: ${input.date}`, x: M, y, size: 10, font: 'regular', color: 'muted', role: 'date', maxWidth: right - M });
  y -= 14;
  for (const line of input.billedTo) {
    put({ raw: line, x: M, y, size: 10, font: 'regular', color: 'muted', role: 'billed_to', maxWidth: right - M });
    y -= 14;
  }
  put({ raw: `Status: ${input.status}`, x: M, y, size: 10, font: 'regular', color: 'muted', role: 'status', maxWidth: right - M });
  y -= 22;
  headings();

  // Item rows: a row whose baseline would cross the bottom margin goes to a new page.
  input.lines.forEach((line, index) => {
    if (y < M) continuationPage();
    put({ raw: line.label, x: M, y, size: 10, font: 'regular', color: 'ink', role: 'line_label', index, maxWidth: qtyX - M - 8 });
    put({ raw: line.quantity, x: qtyX, y, size: 10, font: 'regular', color: 'ink', role: 'line_qty', index, maxWidth: amountX - qtyX - 8 });
    put({ raw: line.amount, x: amountX, y, size: 10, font: 'regular', color: 'ink', role: 'line_amount', index, maxWidth: right - amountX });
    y -= INVOICE_ROW_STEP;
  });

  // The totals block, whole: its lowest baseline is measured before anything is placed.
  const step = (strong?: boolean) => (strong ? 18 : 15);
  const blockDepth = (() => {
    let d = 6 + 18; // gap, rule, first totals row
    input.totals.forEach((t, i) => { if (i < input.totals.length - 1) d += step(t.strong); });
    if (input.note) d += (input.totals.length ? step(input.totals[input.totals.length - 1].strong) : 0) + 10;
    return d;
  })();
  if (y - blockDepth < M) continuationPage();
  y -= 6;
  page.rules.push(y);
  y -= 18;
  input.totals.forEach((t, index) => {
    const font: InvoiceFontKey = t.strong ? 'bold' : 'regular';
    const size = t.strong ? 11 : 10;
    put({ raw: t.label, x: qtyX - 40, y, size, font, color: 'ink', role: 'totals_label', index, maxWidth: amountX - (qtyX - 40) - 8 });
    put({ raw: t.amount, x: amountX, y, size, font, color: 'ink', role: 'totals_amount', index, maxWidth: right - amountX });
    y -= step(t.strong);
  });
  if (input.note) {
    y -= 10;
    put({ raw: input.note, x: M, y, size: 9, font: 'regular', color: 'muted', role: 'note', maxWidth: right - M });
  }

  // The reference line, now that the page count is known: `page n of m` only when there is more than one.
  const m = pages.length;
  pages.forEach((p, n) => {
    const ref = p.texts.find((t) => t.role === 'reference')!;
    const words = m > 1 ? `Invoice: ${input.orderRef} · page ${n + 1} of ${m}` : `Invoice: ${input.orderRef}`;
    ref.text = fit(words, 'regular', ref.size, right - M);
  });
  return pages;
}

// ---------------------------------------------------------------------------
// Drawing.
// ---------------------------------------------------------------------------

/** Draws `layoutOrderInvoice`'s pages with Helvetica and returns the saved bytes and the layout drawn. */
export async function renderOrderInvoiceDocument(
  input: InvoiceLayoutInput,
  meta: { title: string; author: string },
): Promise<{ bytes: Uint8Array; pages: InvoicePage[] }> {
  const { PDFDocument, StandardFonts, rgb } = await import('pdf-lib');
  const doc = await PDFDocument.create();
  doc.setTitle(meta.title);
  doc.setAuthor(meta.author);
  doc.setProducer('Axal StudioOS');
  const fonts: Record<InvoiceFontKey, PDFFont> = {
    regular: await doc.embedFont(StandardFonts.Helvetica),
    bold: await doc.embedFont(StandardFonts.HelveticaBold),
  };
  const colors = {
    ink: rgb(0.13, 0.17, 0.22),
    muted: rgb(0.55, 0.55, 0.58),
    brand: rgb(0.486, 0.227, 0.929),
    line: rgb(0.85, 0.85, 0.85),
  };
  const pages = layoutOrderInvoice(input, fonts);
  const { width: W, height: H, margin: M } = INVOICE_PAGE;
  for (const p of pages) {
    const page = doc.addPage([W, H]);
    for (const y of p.rules) {
      page.drawLine({ start: { x: M, y }, end: { x: W - M, y }, thickness: 0.5, color: colors.line });
    }
    for (const t of p.texts) {
      if (!t.text) continue;
      page.drawText(t.text, { x: t.x, y: t.y, size: t.size, font: fonts[t.font], color: colors[t.color] });
    }
  }
  return { bytes: await doc.save(), pages };
}

// ---------------------------------------------------------------------------
// The receipt's attachment.
// ---------------------------------------------------------------------------

/** Where a member downloads an order's invoice: the order's confirmation page. */
export function orderInvoiceDownloadUrl(baseUrl: string, orderRef: string): string {
  return `${String(baseUrl).replace(/\/$/, '')}/checkout/confirmation?order=${encodeURIComponent(orderRef)}`;
}

/** A failure's reason for a log line: a bare code as is, otherwise the error's name and message with quoted text dropped. */
export function invoiceFailureReason(e: unknown): string {
  const err = e as { name?: unknown; message?: unknown } | null;
  const message = String(err?.message ?? e ?? 'unknown');
  if (/^[a-z][a-z0-9_]{0,63}$/.test(message)) return message;
  const name = typeof err?.name === 'string' && err.name ? err.name : 'Error';
  return `${name}: ${message.replace(/"[^"]*"|'[^']*'/g, '"…"')}`.slice(0, 160);
}

/**
 * Runs `render` for the receipt email. On success: the bytes. On failure: no bytes, one structured log line
 * (`order_invoice_attachment_failed`, order reference, reason, time) and the download page for the receipt to name.
 */
export async function renderInvoiceAttachment(
  orderRef: string,
  render: () => Promise<Uint8Array>,
  opts: { downloadUrl: string; now?: () => Date; log?: (line: string) => void },
): Promise<{ pdfBytes: Uint8Array | null; downloadUrl: string | null }> {
  try {
    return { pdfBytes: await render(), downloadUrl: null };
  } catch (e) {
    const line = JSON.stringify({
      event: 'order_invoice_attachment_failed',
      order_ref: orderRef,
      reason: invoiceFailureReason(e),
      at: (opts.now ?? (() => new Date()))().toISOString(),
    });
    (opts.log ?? ((l: string) => console.error(l)))(line);
    return { pdfBytes: null, downloadUrl: opts.downloadUrl };
  }
}
