/**
 * D8770-p6 (#8770) — the face a deck's theme gives its cards, pure: no React, no network.
 *
 * A template's theme carries a palette and a font pair (`themeColoursOf` and `themeFontsOf` in the Worker's
 * `slideModel.ts` keep them on Keep). `keptFace` reads them for the editor, Present and the print page, so the three
 * draw one look. A theme with no whole palette gives null: the brand kit, the named themes and Present's plain face
 * draw as they did. `themeFonts`, `stack` and `fontsHref` are also the template preview's (`templatePreviewModel.js`).
 */
const str = (v) => String(v ?? '').trim();
export const HEX = /^#[0-9a-f]{6}$/i;
const FAMILY = /^[A-Za-z0-9 ]{1,40}$/;
const SERIF = new Set(['Lora', 'Fraunces', 'Newsreader', 'Playfair Display', 'Source Serif 4', 'Libre Caslon Text', 'Literata', 'Cormorant Garamond']);
const MONO = new Set(['Roboto Mono', 'IBM Plex Mono', 'JetBrains Mono']);
/** The store's own fallbacks (`templateLibrary.FALLBACK_FONTS`) when a theme names none. */
const FALLBACKS = { display: 'Space Grotesk', body: 'Inter', mono: 'Roboto Mono' };

const family = (v) => (FAMILY.test(str(v)) ? str(v) : null);
const generic = (f) => (SERIF.has(f) ? 'serif' : MONO.has(f) ? 'monospace' : 'sans-serif');
/** A CSS stack: the theme's face, then its fallback, then the generic family of the theme's face. */
export function stack(face, fallback) {
  const list = [face, fallback].filter(Boolean);
  const unique = [...new Set(list)];
  return [...unique.map((f) => `"${f}"`), generic(face || fallback)].join(', ');
}

/** The faces a theme names: display, body and mono, each a known-safe family name or the fallback. */
export function themeFonts(theme) {
  const f = theme && typeof theme === 'object' && theme.fonts && typeof theme.fonts === 'object' ? theme.fonts : {};
  const fb = theme?.fallback_fonts && typeof theme.fallback_fonts === 'object' ? theme.fallback_fonts : {};
  const out = {};
  for (const role of ['display', 'body', 'mono']) out[role] = { face: family(f[role]), fallback: family(fb[role]) || FALLBACKS[role] };
  return out;
}

/**
 * The Google Fonts stylesheet for the theme's faces (each under an open
 * licence, `templateLibrary.FONT_LICENCES`), or null when it names none.
 * Only plain family names pass `themeFonts`, so nothing else reaches the URL.
 */
export function fontsHref(theme) {
  const fonts = themeFonts(theme);
  const names = [...new Set(['display', 'body', 'mono'].map((r) => fonts[r].face).filter(Boolean))];
  if (!names.length) return null;
  const q = names.map((n) => `family=${n.replace(/ /g, '+')}:wght@400;500;700`).join('&');
  return `https://fonts.googleapis.com/css2?${q}&display=swap`;
}

const KEPT = ['ground', 'surface', 'ink', 'muted', 'hairline', 'accent'];
/** The kept template palette and faces as `BlockView`'s `colours`, or null when the theme holds no whole palette. */
export function keptFace(theme) {
  const c = theme?.colours;
  if (!c || !KEPT.every((k) => HEX.test(str(c[k])))) return null;
  const fonts = themeFonts(theme);
  const chart = Array.isArray(theme.chart) ? theme.chart.filter((x) => HEX.test(str(x))) : [];
  return {
    bg: c.ground, ink: c.ink, accent: c.accent, muted: c.muted, surface: c.surface, hairline: c.hairline,
    ...(HEX.test(str(c.accent_ink)) ? { accent_ink: c.accent_ink } : {}),
    ...(chart.length ? { chart } : {}),
    ...(fonts.display.face ? { display: stack(fonts.display.face, fonts.display.fallback) } : {}),
    ...(fonts.body.face ? { body: stack(fonts.body.face, fonts.body.fallback) } : {}),
  };
}
/** The theme whose faces a drawn card needs loaded, or null when `keptFace` draws none. */
export const faceTheme = (theme) => (keptFace(theme) ? theme : null);

/** The plain face Present and the print page draw for a deck with no kept palette. */
export const PLAIN_FACE = Object.freeze({ bg: '#fbfaf7', ink: '#0f2a3d', accent: '#6d28d9', muted: '#64748b' });
/** D8770-p7: the face Present and the print page draw: `colours` for the blocks, `box` for the card, `kept` the palette or null. */
export function drawnFace(theme) {
  const kept = keptFace(theme);
  const c = kept || PLAIN_FACE;
  return { kept, colours: c, box: { background: c.bg, color: c.ink, fontFamily: kept?.body || 'Outfit, sans-serif' } };
}
/** A decor item's colour: its tone in the kept palette, else the colour its plan gave it. */
export const toneColour = (kept, d) => (kept && typeof kept[d.tone] === 'string' ? kept[d.tone] : d.colour);
