/**
 * D1562 (#3809): the fonts a brand kit may name. Google Fonts under the SIL
 * Open Font License only (owner decision K, A): free to embed and export, so
 * the choice needs no spend and no licence wording. A module with no imports,
 * so the slide model and the brand kit both read it without a cycle.
 */
export const BRAND_FONTS = Object.freeze([
  'Inter', 'Space Grotesk', 'Manrope', 'DM Sans', 'Work Sans', 'IBM Plex Sans', 'Montserrat', 'Poppins',
  'Lora', 'Merriweather', 'Playfair Display', 'Source Serif 4',
] as const);
export type BrandFont = typeof BRAND_FONTS[number];

/**
 * D8770-p6 (#8770): the template library's other faces, each under the SIL Open Font License too
 * (`templateLibrary.FONT_LICENCES`; a test holds the two equal). A deck's theme keeps them; a brand kit does not offer them.
 */
export const TEMPLATE_FONTS = Object.freeze([
  'Fraunces', 'Newsreader', 'Archivo', 'Bricolage Grotesque', 'Source Sans 3', 'Syne', 'Libre Caslon Text', 'Familjen Grotesk',
  'Oswald', 'Literata', 'Cormorant Garamond', 'Hanken Grotesk', 'Unbounded', 'Public Sans',
] as const);

/** D8770-p6: a deck theme's font pair, kept only when both faces are a brand kit's or the template library's. */
export function themeFontsOf(v: any): { display: string; body: string } | null {
  const ok = (f: unknown) => (BRAND_FONTS as readonly string[]).includes(String(f)) || (TEMPLATE_FONTS as readonly string[]).includes(String(f));
  return v && ok(v.display) && ok(v.body) ? { display: String(v.display), body: String(v.body) } : null;
}

/** A theme's font pair, kept only when both are on the list. */
export function fontPairOf(v: any): { display: BrandFont; body: BrandFont } | null {
  const ok = (f: unknown) => (BRAND_FONTS as readonly string[]).includes(String(f));
  return v && ok(v.display) && ok(v.body) ? { display: v.display, body: v.body } : null;
}
