/**
 * D8770-p7 (#8770): the offline page and the PowerPoint file draw a template's kept palette and faces. The themes are
 * the library's own 24, through the sanitizer a kept deck's theme is stored by.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { inflateRawSync } from 'node:zlib';
import { LIBRARY } from '../src/services/decks/templateLibrary.ts';
import { sanitizeTheme } from '../src/services/decks/slideModel.ts';
import { sanitizeImageUrl } from '../src/routes/decks.ts';
import { lookCss, writeOfflineDeck } from '../src/services/decks/offlineHtml.ts';
import { writeEditableDeck } from '../src/services/decks/pptxEditable.ts';
import { deckLook, ooxmlHex, recolour } from '../src/services/decks/deckLook.ts';
import { contrast } from '../src/services/decks/designSystem.ts';

const stored = (t: any) => sanitizeTheme(t, sanitizeImageUrl) as any;
const grid = { c1: 1, c2: 6, r1: 1, r2: 2 };
const SLIDES = [
  { title: 'One', blocks: [
    { id: 'h', kind: 'text', style: 'heading', text: 'A synthetic heading', grid },
    { id: 'm', kind: 'metric', label: 'Pilots', value: '3', grid },
    { id: 'c', kind: 'chart', chart_type: 'columns', series: [{ label: 'A', points: [{ x: '2026-01', y: 1 }, { x: '2026-02', y: 2 }] }], grid },
    { id: 'g', kind: 'graphic', diagram: { v: 1, type: 'flow', items: [{ label: 'First' }, { label: 'Second' }, { label: 'Third' }] }, grid },
    { id: 'l', kind: 'link', label: 'Open', url: 'https://example.invalid/', grid },
  ], decor: [{ id: 'd1', kind: 'shape', ref: 'circle', tone: 'accent', grid }] },
  { title: 'Two', background: { color: '#123456' }, blocks: [{ id: 'p', kind: 'text', text: 'Body', grid }] },
  { title: 'Three', fields: [{ key: 'body', kind: 'paragraph', label: 'Body', value: 'A synthetic line' }] },
];
const brand: any = { show_footer: true, footer_text: 'Footer', watermark_url: null };
const html = (theme: unknown) => writeOfflineDeck({ title: 'T', version: 1, slides: SLIDES, images: new Map(), footer: null, watermark: null, notes: false, sources: false, theme } as any);
async function pptx(theme: unknown) {
  const renderable: any = SLIDES.map((s: any) => ({ title: s.title, subtitle: '', fields: s.fields ?? [] }));
  const { bytes } = await writeEditableDeck({ slides: SLIDES, renderable, brand, notes: false, images: new Map(), today: '2026-12-26', theme } as any);
  return { bytes, parts: unzip(bytes) };
}
/** The package's parts by name, read from its own local headers. */
function unzip(b: Uint8Array): Record<string, string> {
  const d = Buffer.from(b), out: Record<string, string> = {};
  for (let i = 0; d.readUInt32LE(i) === 0x04034b50;) {
    const size = d.readUInt32LE(i + 18), n = d.readUInt16LE(i + 26), x = d.readUInt16LE(i + 28), at = i + 30 + n + x;
    const raw = d.subarray(at, at + size);
    out[d.toString('utf8', i + 30, i + 30 + n)] = (d.readUInt16LE(i + 8) ? inflateRawSync(raw) : raw).toString('utf8');
    i = at + size;
  }
  return out;
}
const OWN = ['0F172A', '64748B', '94A3B8', '7C3AED', '6D28D9', '334155', '111827', 'E5E7EB', 'F8FAFC'];

test('each of the 24 templates: the offline page carries its palette and faces, and words read on their ground', async () => {
  assert.equal(LIBRARY.length, 24);
  for (const t of LIBRARY) {
    const theme = stored(t.theme), c = theme.colours, page = await html(theme);
    assert.ok(page.includes(`.face{background:${c.ground};color:${c.ink}}`), t.name);
    assert.ok(page.includes(`.face .btn{background:${c.accent};color:${c.accent_ink}}`), t.name);
    assert.ok(page.includes(`font-family:'${t.theme.fonts.display}'`) && page.includes(`font-family:'${t.theme.fonts.body}'`), t.name);
    assert.ok(contrast(c.ink, c.ground) >= 4.5, t.name);
    assert.ok(!/(?:src|href)=["']https?:|url\(https?:/.test(page), `${t.name}: the file still asks for nothing`);
  }
});

test('each of the 24 templates: the PowerPoint draws its ground, words, series and faces', async () => {
  for (const t of LIBRARY) {
    const theme = stored(t.theme), c = theme.colours, hex = (v: string) => ooxmlHex(v);
    const { parts } = await pptx(theme);
    const palette = new Set([...Object.values(c), ...theme.chart].map((v) => hex(v as string)));
    for (const n of [1, 3]) assert.ok(parts[`ppt/slides/slide${n}.xml`].includes(`<p:bgPr><a:solidFill><a:srgbClr val="${hex(c.ground)}"/>`), `${t.name}: slide ${n} ground`);
    assert.ok(parts['ppt/slides/slide2.xml'].includes('<p:bgPr><a:solidFill><a:srgbClr val="123456"/>'), 'a slide\'s own background wins');
    for (const n of [1, 2, 3]) for (const own of OWN) if (!palette.has(own)) assert.ok(!parts[`ppt/slides/slide${n}.xml`].includes(`val="${own}"`), `${t.name}: slide ${n} still draws ${own}`);
    assert.ok(parts['ppt/slides/slide1.xml'].includes(`val="${hex(c.accent)}"`), `${t.name}: the accent circle`);
    assert.ok(parts['ppt/charts/chart1.xml'].includes(`val="${hex(theme.chart[0])}"`), `${t.name}: first series`);
    assert.ok(parts['ppt/charts/chart1.xml'].includes(`val="${hex(c.muted)}"`) && parts['ppt/charts/chart1.xml'].includes(`val="${hex(c.hairline)}"`), t.name);
    const th = parts['ppt/theme/theme1.xml'];
    assert.ok(th.includes(`<a:majorFont><a:latin typeface="${t.theme.fonts.display}"/>`) && th.includes(`<a:minorFont><a:latin typeface="${t.theme.fonts.body}"/>`), t.name);
    assert.ok(th.includes(`<a:dk1><a:srgbClr val="${hex(c.ink)}"/></a:dk1><a:lt1><a:srgbClr val="${hex(c.ground)}"/></a:lt1>`), t.name);
    assert.equal((th.match(/<a:accent\d>/g) || []).length, 6);
    assert.ok(parts['ppt/slideMasters/slideMaster1.xml'].includes(`val="${hex(c.ground)}"`), t.name);
    assert.equal((parts['ppt/slides/slide1.xml'].match(/\+mj-lt/g) || []).length, 2, 'the heading and the figure'); assert.equal((parts['ppt/slides/slide3.xml'].match(/\+mj-lt/g) || []).length, 1, 'the title');
  }
});

test('a deck with no kept palette exports exactly as it did, byte for byte', async () => {
  const plain = await pptx(undefined), page = await html(undefined);
  assert.ok(plain.parts['ppt/slides/slide1.xml'].includes('Flow diagram') && page.includes('Flow diagram'), 'the fixture draws its diagram');
  for (const theme of [null, { kind: 'brand', background: null }, { kind: 'neutral_dark', fonts: { display: 'Fraunces', body: 'Inter' } }, { kind: 'brand', colours: { ground: '#111111' } }]) {
    assert.deepEqual((await pptx(theme)).bytes, plain.bytes); assert.equal(await html(theme), page);
  }
  assert.ok(plain.parts['ppt/theme/theme1.xml'].includes('typeface="Calibri"')); assert.ok(!plain.parts['ppt/slides/slide1.xml'].includes('+mj-lt') && !plain.parts['ppt/slides/slide1.xml'].includes('<p:bg>'));
});

test('the offline page takes the deck\'s slide size', () => {
  assert.equal(lookCss({ kind: 'brand', aspect: '4:3' }), '.face{aspect-ratio:4/3}');
  assert.ok(lookCss(stored({ ...LIBRARY[0].theme, aspect: '4:3' })).startsWith('.face{aspect-ratio:4/3}'));
  for (const a of ['16:9', undefined, '1/1}body{']) assert.equal(lookCss({ kind: 'brand', aspect: a }), '');
});

test('recolouring is one pass, and a picture\'s wash keeps its colour', () => {
  const look = deckLook({ colours: { ground: '#ffffff', surface: '#eeeeee', ink: '#64748b', muted: '#0f172a', hairline: '#dddddd', accent: '#111827' } });
  assert.equal(recolour('<a:srgbClr val="0F172A"/><a:srgbClr val="64748B"/><a:srgbClr val="ABCDEF"/>', look), '<a:srgbClr val="64748B"/><a:srgbClr val="0F172A"/><a:srgbClr val="ABCDEF"/>');
  const wash = '<a:srgbClr val="0F2A3D"><a:alpha val="40000"/></a:srgbClr>'; assert.equal(recolour(wash, look), wash);
});
