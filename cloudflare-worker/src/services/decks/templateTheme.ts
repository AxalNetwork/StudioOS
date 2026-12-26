/**
 * D8770-p4 (#8770, owner answer Q4 = A) — the theme a template's proposal gives the deck on Keep.
 *
 * The template's theme applies, but a part of the venture's brand kit that is locked (D1572) wins:
 *   - fonts locked   → the version's own font pair stays (the template's fonts are not applied);
 *   - palette locked → the version's theme kind, background and kept palette stay (so the brand colours draw);
 *   - logo locked    → the version's logo-corner setting stays.
 * Each part kept is returned with its line, so the page can list them. A proposal with no template
 * theme (every other fill) keeps the version's theme, as D898 does. Pure: no database, no I/O.
 */
import { lockedLine, LOCK_PARTS, type BrandLocks, type LockPart } from './brandLocks';

export type Theme = Record<string, any> | null;
export type KeptPart = { part: LockPart; by: string | null; line: string };

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

export function themeForKeep(template: Theme, base: Theme, locks: BrandLocks): { theme: Theme; kept: KeptPart[] } {
  if (!template) return { theme: base ?? null, kept: [] };
  const out: Record<string, any> = { ...template };
  const kept: KeptPart[] = [];
  const keep = (part: LockPart) => { const l = locks[part]; kept.push({ part, by: l?.by ?? null, line: lockedLine(part, l?.by ?? null) }); };

  if (locks.fonts && !same(template.fonts, base?.fonts)) {
    if (base?.fonts) out.fonts = base.fonts; else delete out.fonts;
    keep('fonts');
  }
  if (locks.palette && !(same(template.kind, base?.kind ?? 'brand') && same(template.background, base?.background ?? null)
    && same(template.colours, base?.colours) && same(template.chart, base?.chart))) {
    out.kind = base?.kind ?? 'brand';
    out.background = base?.background ?? null;
    // D8770-p6: the kept palette goes with them.
    for (const k of ['colours', 'chart']) { if (base?.[k]) out[k] = base[k]; else delete out[k]; }
    keep('palette');
  }
  const corner = (t: Theme) => t?.chrome?.logo_corner === true;
  if (locks.logo && corner(template) !== corner(base)) {
    const chrome = { ...(out.chrome || {}), logo_corner: corner(base) };
    const anyOn = chrome.page_number || chrome.footer_text || chrome.logo_corner || chrome.confidential;
    if (anyOn) out.chrome = chrome; else delete out.chrome;
    keep('logo');
  }
  // Listed in the kit's own order, whatever order the checks ran in.
  kept.sort((a, b) => LOCK_PARTS.indexOf(a.part) - LOCK_PARTS.indexOf(b.part));
  return { theme: out, kept };
}
