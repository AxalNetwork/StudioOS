/**
 * D9802 (#9802): the co-founder NDA as a PDF, for `GET /api/cofounder/connections/:uid/nda.pdf`.
 *
 * It draws one party's copy: the document both founders were shown (`documents.content`, rendered by
 * `renderNda` with that copy's signer's name and email), then the Signed lines. Only this copy's own signer's
 * email appears, on their own Signed line (D639). The other founder's line carries no email. It carries their
 * typed name only on an admin's read: a founder never reads the name the other founder typed (D9802, the issue's
 * rule), so on a party's own copy the line says the other founder countersigned, and when. Nothing here reads a database or decides who may read; the route does.
 * Helvetica is WinAnsi only, so text passes through `winAnsiSafe`, as the legal paper's fallback does (services/pdf.ts).
 */
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { winAnsiSafe } from './legalDocFormat';

export interface NdaSignature { name: string | null; at: string | null; email?: string | null; nameWithheld?: boolean }
export interface NdaPdfInput {
  title: string;
  body: string;
  /** This copy's signer, with their own email. */
  signer: NdaSignature;
  /** The other founder: a time, never an email; their typed name only when `nameWithheld` is not set (an admin's read). */
  counterparty: NdaSignature;
}

const day = (iso: string | null) => (iso ? String(iso).slice(0, 10) : 'Not recorded');

/** The two Signed lines exactly as the PDF prints them (exported so a test can read them without parsing a PDF). */
export function signedLines(input: Pick<NdaPdfInput, 'signer' | 'counterparty'>): [string, string] {
  const s = input.signer; const o = input.counterparty;
  const own = `Signed: ${s.name || 'Not recorded'}, ${day(s.at)}${s.email ? ` (${s.email})` : ''}`;
  const other = o.nameWithheld
    ? `Countersigned by the other founder, ${day(o.at)}`
    : `Countersigned: ${o.name || 'Not recorded'}, ${day(o.at)}`;
  return [own, other];
}

function wrap(text: string, width: number, font: { widthOfTextAtSize: (t: string, s: number) => number }, size: number): string[] {
  const out: string[] = [];
  for (const para of text.split('\n')) {
    if (!para.trim()) { out.push(''); continue; }
    let line = '';
    for (const word of para.split(/\s+/)) {
      const next = line ? `${line} ${word}` : word;
      if (font.widthOfTextAtSize(next, size) > width && line) { out.push(line); line = word; } else line = next;
    }
    if (line) out.push(line);
  }
  return out;
}

export async function renderCofounderNdaPdf(input: NdaPdfInput): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  pdf.setTitle(winAnsiSafe(input.title));
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const [W, H, M, size, lead] = [612, 792, 56, 10.5, 14];
  let page = pdf.addPage([W, H]);
  let y = H - M;
  const line = (text: string, f = font, s = size) => {
    if (y < M + lead) { page = pdf.addPage([W, H]); y = H - M; }
    page.drawText(winAnsiSafe(text), { x: M, y, size: s, font: f, color: rgb(0.1, 0.1, 0.12) });
    y -= lead;
  };
  for (const t of wrap(winAnsiSafe(input.title), W - 2 * M, bold, 14)) line(t, bold, 14);
  y -= lead / 2;
  for (const t of wrap(winAnsiSafe(input.body), W - 2 * M, font, size)) line(t);
  y -= lead;
  for (const t of signedLines(input)) line(t, bold);
  return pdf.save();
}
