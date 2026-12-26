/**
 * D8770-p7 (#8770) — the look a deck's theme gives its exports: a template's kept palette, chart colours and faces.
 *
 * `deckLook` is null for a theme with no whole palette, and every writer then draws exactly what it drew before. The
 * writers name their colours as fixed hex values; `recolour` maps those to the palette in one pass, so a palette
 * colour that happens to equal one of the writer's own is never mapped twice.
 */
import { themeColoursOf, type ThemeColours } from './slideModel';
import { themeFontsOf } from './brandFonts';

export type DeckLook = { colours: ThemeColours; chart: string[]; fonts: { display: string; body: string } | null };

/** The export look of a stored theme, or null when it keeps no palette. */
export function deckLook(theme: any): DeckLook | null {
  const kept = themeColoursOf(theme);
  return kept ? { colours: kept.colours, chart: kept.chart ?? [], fonts: themeFontsOf(theme?.fonts) } : null;
}

/** A palette colour as OOXML writes it: six upper-case digits. */
export const ooxmlHex = (v: string) => v.slice(1).toUpperCase();

/** What each of the PowerPoint writer's own colours stands for. */
const ROLE: Readonly<Record<string, 'ink' | 'muted' | 'accent' | 'surface' | 'hairline'>> = Object.freeze({
  '0F172A': 'ink', '111827': 'ink', '1F2937': 'ink', '334155': 'ink', '0F2A3D': 'ink',
  '475569': 'muted', '64748B': 'muted', '94A3B8': 'muted',
  '7C3AED': 'accent', '6D28D9': 'accent',
  F8FAFC: 'surface', FBFAF7: 'surface', E5E7EB: 'hairline',
});

/** The slide's shapes in the look's colours. A colour that carries its own alpha is a picture's wash, and stays. */
export function recolour(xml: string, look: DeckLook | null): string {
  if (!look) return xml;
  return xml.replace(/<a:srgbClr val="([0-9A-F]{6})"\/>/g, (all, hex) => (ROLE[hex] ? `<a:srgbClr val="${ooxmlHex(look.colours[ROLE[hex]])}"/>` : all));
}

/** A slide's own background: the founder's colour, else the look's ground, else none. */
export function slideGround(own: unknown, look: DeckLook | null): string {
  const hex = /^#[0-9a-f]{6}$/i.test(String(own || '')) ? String(own) : look?.colours.ground;
  return hex ? `<p:bg><p:bgPr><a:solidFill><a:srgbClr val="${ooxmlHex(hex)}"/></a:solidFill><a:effectLst/></p:bgPr></p:bg>` : '';
}
