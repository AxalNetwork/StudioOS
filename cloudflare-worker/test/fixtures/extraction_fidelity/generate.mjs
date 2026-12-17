/**
 * D10450 (#10450): the extraction-fidelity catalogue's generator. Builds every synthetic document byte for byte the
 * same on every run (no clock, no random source), and holds each document's expected facts beside its content, so the
 * manifest is written from the same source as the bytes it describes.
 *
 *   node cloudflare-worker/test/fixtures/extraction_fidelity/generate.mjs --manifest   rewrite manifest.json
 *   node cloudflare-worker/test/fixtures/extraction_fidelity/generate.mjs --write <dir> write the documents to <dir>
 *
 * The documents themselves are never committed: `scripts/run-extraction-fidelity.mjs` and the manifest test build
 * them in memory. Every name, company and figure is invented.
 */
import { createHash } from 'node:crypto';
import { crc32, deflateSync } from 'node:zlib';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  PDFDocument, PDFName, PDFOperator, PDFOperatorNames, StandardFonts, rgb,
} from 'pdf-lib';

export const CLASSES = [
  'tagged_pdf', 'untagged_pdf', 'image_only_pdf', 'two_column_pdf', 'table', 'repeated_headings',
  'multiscript', 'near_limit', 'docx', 'pptx',
];
export const DIMENSIONS = ['reading_order', 'critical_fields', 'table_association', 'anchoring', 'limitation_disclosure'];
/** What the pipeline should say about the document: everything read, a cut, or that it could not read it. */
export const DISCLOSURES = ['complete', 'cut', 'unreadable_or_complete'];

// ---------------------------------------------------------------------------------------------------------------------
// Deterministic filler text

const WORDS = ('pilot warehouse margin route supplier contract quarter forecast cohort pricing channel retention '
  + 'inventory freight partner region onboarding renewal backlog capacity regional operator ledger audit').split(' ');

/** A seeded paragraph of filler: the same seed gives the same words on every run. */
function filler(seed, words) {
  let s = seed >>> 0;
  const out = [];
  for (let i = 0; i < words; i += 1) {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    out.push(WORDS[s % WORDS.length]);
  }
  const text = out.join(' ');
  return `${text[0].toUpperCase()}${text.slice(1)}.`;
}

// ---------------------------------------------------------------------------------------------------------------------
// PDF (pdf-lib, Helvetica, US Letter). No metadata is written, so nothing depends on the clock.

const PAGE = [612, 792];

function wrap(font, text, size, width) {
  const lines = [];
  let line = '';
  for (const w of text.split(' ')) {
    const next = line ? `${line} ${w}` : w;
    if (line && font.widthOfTextAtSize(next, size) > width) { lines.push(line); line = w; } else line = next;
  }
  if (line) lines.push(line);
  return lines;
}

/**
 * pages: Array<Array<{ text, x, y, size?, bold?, tag? }>>. With `tagged`, every item is a marked-content sequence
 * under a structure element of its `tag` (default P), and the catalogue carries MarkInfo, Lang and a StructTreeRoot.
 */
async function pdf(pages, { tagged = false, lines = [], images = [] } = {}) {
  const doc = await PDFDocument.create({ updateMetadata: false });
  const regular = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const ctx = doc.context;
  const structRoot = tagged ? ctx.nextRef() : null;
  const docElem = tagged ? ctx.nextRef() : null;
  const kids = [];
  const parentNums = [];
  for (let p = 0; p < pages.length; p += 1) {
    const page = doc.addPage(PAGE);
    for (const img of images.filter((i) => i.page === p)) {
      const embedded = await doc.embedPng(img.png);
      page.drawImage(embedded, { x: img.x, y: img.y, width: img.width, height: img.height });
    }
    for (const l of lines.filter((i) => i.page === p)) {
      page.drawLine({ start: l.start, end: l.end, thickness: 0.6, color: rgb(0.4, 0.4, 0.4) });
    }
    const byMcid = [];
    for (const item of pages[p]) {
      const font = item.bold ? bold : regular;
      if (tagged) {
        const mcid = byMcid.length;
        page.pushOperators(PDFOperator.of(PDFOperatorNames.BeginMarkedContentSequence,
          [PDFName.of(item.tag || 'P'), ctx.obj({ MCID: mcid })]));
        page.drawText(item.text, { x: item.x, y: item.y, size: item.size || 11, font });
        page.pushOperators(PDFOperator.of(PDFOperatorNames.EndMarkedContent));
        const elem = ctx.register(ctx.obj({ Type: 'StructElem', S: item.tag || 'P', P: docElem, Pg: page.ref, K: mcid }));
        byMcid.push(elem);
        kids.push(elem);
      } else {
        page.drawText(item.text, { x: item.x, y: item.y, size: item.size || 11, font });
      }
    }
    if (tagged) {
      page.node.set(PDFName.of('StructParents'), ctx.obj(p));
      parentNums.push(p, ctx.obj(byMcid));
    }
  }
  if (tagged) {
    ctx.assign(docElem, ctx.obj({ Type: 'StructElem', S: 'Document', P: structRoot, K: kids }));
    ctx.assign(structRoot, ctx.obj({ Type: 'StructTreeRoot', K: [docElem], ParentTree: ctx.obj({ Nums: parentNums }) }));
    doc.catalog.set(PDFName.of('StructTreeRoot'), structRoot);
    doc.catalog.set(PDFName.of('MarkInfo'), ctx.obj({ Marked: true }));
    doc.catalog.set(PDFName.of('Lang'), ctx.obj('en-GB'));
  }
  return doc.save({ useObjectStreams: false });
}

/** Flowing text down a page column; returns the items and the y it stopped at. */
async function flow(paragraphs, { x = 72, y = 720, width = 468, size = 11, gap = 8, font }) {
  const items = [];
  for (const para of paragraphs) {
    for (const line of wrap(font, para.text, para.size || size, width)) {
      items.push({ text: line, x, y, size: para.size || size, bold: para.bold, tag: para.tag });
      y -= (para.size || size) * 1.35;
    }
    y -= gap;
  }
  return { items, y };
}

// ---------------------------------------------------------------------------------------------------------------------
// A 5x7 bitmap font, for the image-only PDF: its text exists only as pixels.

const GLYPHS = {
  A: ['01110', '10001', '10001', '11111', '10001', '10001', '10001'],
  B: ['11110', '10001', '10001', '11110', '10001', '10001', '11110'],
  C: ['01110', '10001', '10000', '10000', '10000', '10001', '01110'],
  D: ['11110', '10001', '10001', '10001', '10001', '10001', '11110'],
  E: ['11111', '10000', '10000', '11110', '10000', '10000', '11111'],
  F: ['11111', '10000', '10000', '11110', '10000', '10000', '10000'],
  G: ['01110', '10001', '10000', '10111', '10001', '10001', '01111'],
  H: ['10001', '10001', '10001', '11111', '10001', '10001', '10001'],
  I: ['01110', '00100', '00100', '00100', '00100', '00100', '01110'],
  J: ['00111', '00010', '00010', '00010', '00010', '10010', '01100'],
  K: ['10001', '10010', '10100', '11000', '10100', '10010', '10001'],
  L: ['10000', '10000', '10000', '10000', '10000', '10000', '11111'],
  M: ['10001', '11011', '10101', '10101', '10001', '10001', '10001'],
  N: ['10001', '11001', '10101', '10011', '10001', '10001', '10001'],
  O: ['01110', '10001', '10001', '10001', '10001', '10001', '01110'],
  P: ['11110', '10001', '10001', '11110', '10000', '10000', '10000'],
  Q: ['01110', '10001', '10001', '10001', '10101', '10010', '01101'],
  R: ['11110', '10001', '10001', '11110', '10100', '10010', '10001'],
  S: ['01111', '10000', '10000', '01110', '00001', '00001', '11110'],
  T: ['11111', '00100', '00100', '00100', '00100', '00100', '00100'],
  U: ['10001', '10001', '10001', '10001', '10001', '10001', '01110'],
  V: ['10001', '10001', '10001', '10001', '10001', '01010', '00100'],
  W: ['10001', '10001', '10001', '10101', '10101', '10101', '01010'],
  X: ['10001', '10001', '01010', '00100', '01010', '10001', '10001'],
  Y: ['10001', '10001', '01010', '00100', '00100', '00100', '00100'],
  Z: ['11111', '00001', '00010', '00100', '01000', '10000', '11111'],
  0: ['01110', '10001', '10011', '10101', '11001', '10001', '01110'],
  1: ['00100', '01100', '00100', '00100', '00100', '00100', '01110'],
  2: ['01110', '10001', '00001', '00010', '00100', '01000', '11111'],
  3: ['11110', '00001', '00001', '01110', '00001', '00001', '11110'],
  4: ['00010', '00110', '01010', '10010', '11111', '00010', '00010'],
  5: ['11111', '10000', '11110', '00001', '00001', '10001', '01110'],
  6: ['00110', '01000', '10000', '11110', '10001', '10001', '01110'],
  7: ['11111', '00001', '00010', '00100', '01000', '01000', '01000'],
  8: ['01110', '10001', '10001', '01110', '10001', '10001', '01110'],
  9: ['01110', '10001', '10001', '01111', '00001', '00010', '01100'],
  ' ': ['00000', '00000', '00000', '00000', '00000', '00000', '00000'],
  ':': ['00000', '01100', '01100', '00000', '01100', '01100', '00000'],
  '.': ['00000', '00000', '00000', '00000', '00000', '01100', '01100'],
  ',': ['00000', '00000', '00000', '00000', '01100', '00100', '01000'],
  '-': ['00000', '00000', '00000', '11111', '00000', '00000', '00000'],
};

/** A greyscale PNG of upper-case lines, drawn with GLYPHS at `scale` pixels a dot. */
function textPng(lines, scale = 4) {
  const cols = Math.max(...lines.map((l) => l.length));
  const width = (cols * 6 + 2) * scale;
  const height = (lines.length * 10 + 2) * scale;
  const px = new Uint8Array(width * height).fill(255);
  lines.forEach((line, li) => {
    [...line].forEach((ch, ci) => {
      const g = GLYPHS[ch];
      if (!g) throw new Error(`no glyph for ${JSON.stringify(ch)}`);
      g.forEach((row, ry) => [...row].forEach((bit, rx) => {
        if (bit !== '1') return;
        for (let dy = 0; dy < scale; dy += 1) for (let dx = 0; dx < scale; dx += 1) {
          const x = (1 + ci * 6 + rx) * scale + dx;
          const y = (1 + li * 10 + ry) * scale + dy;
          px[y * width + x] = 0;
        }
      }));
    });
  });
  const raw = Buffer.alloc((width + 1) * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * (width + 1)] = 0;
    Buffer.from(px.subarray(y * width, (y + 1) * width)).copy(raw, y * (width + 1) + 1);
  }
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td) >>> 0);
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; ihdr[9] = 0; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return {
    png: Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr),
      chunk('IDAT', deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]),
    width, height,
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// OOXML (DOCX, PPTX): a stored (uncompressed) zip with a fixed timestamp, so the bytes never vary.

function zip(files) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const [name, content] of files) {
    const data = Buffer.from(content, 'utf8');
    const nameBuf = Buffer.from(name, 'utf8');
    const crc = crc32(data) >>> 0;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(0, 8); local.writeUInt16LE(0, 10); local.writeUInt16LE(0x21, 12);
    local.writeUInt32LE(crc, 14); local.writeUInt32LE(data.length, 18); local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26); local.writeUInt16LE(0, 28);
    locals.push(local, nameBuf, data);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8); central.writeUInt16LE(0, 10); central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0x21, 14); central.writeUInt32LE(crc, 16); central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24); central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, nameBuf);
    offset += 30 + nameBuf.length + data.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...locals, cd, end]));
}

const xmlEscape = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const W_NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';

/** blocks: { h: level, text } | { p: text } | { table: { rows: [[cell]] , header: [[{ text, span?, vmerge? }]] } } */
function docx(blocks) {
  const para = (text, style) => `<w:p>${style ? `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>` : ''}<w:r><w:t xml:space="preserve">${xmlEscape(text)}</w:t></w:r></w:p>`;
  const cell = (c) => {
    const pr = [c.span ? `<w:gridSpan w:val="${c.span}"/>` : '', c.vmerge ? `<w:vMerge w:val="${c.vmerge}"/>` : ''].join('');
    return `<w:tc>${pr ? `<w:tcPr>${pr}</w:tcPr>` : ''}${para(c.text || '')}</w:tc>`;
  };
  const body = blocks.map((b) => {
    if (b.h) return para(b.text, `Heading${b.h}`);
    if (b.p) return para(b.p);
    const t = b.table;
    const cols = t.rows[0].length;
    const grid = `<w:tblGrid>${'<w:gridCol w:w="2000"/>'.repeat(cols)}</w:tblGrid>`;
    const rows = [...t.header, ...t.rows.map((r) => r.map((text) => ({ text })))]
      .map((r) => `<w:tr>${r.map(cell).join('')}</w:tr>`).join('');
    return `<w:tbl><w:tblPr><w:tblStyle w:val="TableGrid"/><w:tblW w:w="0" w:type="auto"/></w:tblPr>${grid}${rows}</w:tbl>`;
  }).join('');
  const styles = `${XML}<w:styles ${W_NS}>${[1, 2].map((n) => `<w:style w:type="paragraph" w:styleId="Heading${n}"><w:name w:val="heading ${n}"/><w:pPr><w:outlineLvl w:val="${n - 1}"/></w:pPr><w:rPr><w:b/></w:rPr></w:style>`).join('')}</w:styles>`;
  return zip([
    ['[Content_Types].xml', `${XML}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>`],
    ['_rels/.rels', `${XML}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`],
    ['word/_rels/document.xml.rels', `${XML}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`],
    ['word/styles.xml', styles],
    ['word/document.xml', `${XML}<w:document ${W_NS}><w:body>${body}<w:sectPr/></w:body></w:document>`],
  ]);
}

const P_NS = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"';
const REL_NS = 'xmlns="http://schemas.openxmlformats.org/package/2006/relationships"';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const THEME = `${XML}<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="Synthetic"><a:themeElements><a:clrScheme name="Synthetic"><a:dk1><a:srgbClr val="000000"/></a:dk1><a:lt1><a:srgbClr val="FFFFFF"/></a:lt1><a:dk2><a:srgbClr val="1F2937"/></a:dk2><a:lt2><a:srgbClr val="F3F4F6"/></a:lt2><a:accent1><a:srgbClr val="EA580C"/></a:accent1><a:accent2><a:srgbClr val="2563EB"/></a:accent2><a:accent3><a:srgbClr val="059669"/></a:accent3><a:accent4><a:srgbClr val="D97706"/></a:accent4><a:accent5><a:srgbClr val="7C3AED"/></a:accent5><a:accent6><a:srgbClr val="DB2777"/></a:accent6><a:hlink><a:srgbClr val="2563EB"/></a:hlink><a:folHlink><a:srgbClr val="7C3AED"/></a:folHlink></a:clrScheme><a:fontScheme name="Synthetic"><a:majorFont><a:latin typeface="Arial"/><a:ea typeface=""/><a:cs typeface=""/></a:majorFont><a:minorFont><a:latin typeface="Arial"/><a:ea typeface=""/><a:cs typeface=""/></a:minorFont></a:fontScheme><a:fmtScheme name="Synthetic"><a:fillStyleLst>${'<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>'.repeat(3)}</a:fillStyleLst><a:lnStyleLst>${'<a:ln w="9525"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln>'.repeat(3)}</a:lnStyleLst><a:effectStyleLst>${'<a:effectStyle><a:effectLst/></a:effectStyle>'.repeat(3)}</a:effectStyleLst><a:bgFillStyleLst>${'<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>'.repeat(3)}</a:bgFillStyleLst></a:fmtScheme></a:themeElements></a:theme>`;

/** slides: Array<{ title, bullets: string[] }> */
function pptx(slides) {
  const sp = (id, name, y, paras, title) => `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${name}"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="457200" y="${y}"/><a:ext cx="8229600" cy="${title ? 914400 : 3657600}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr><p:txBody><a:bodyPr/><a:lstStyle/>${paras.map((t) => `<a:p><a:r><a:rPr lang="en-GB"${title ? ' sz="3200" b="1"' : ' sz="2000"'}/><a:t>${xmlEscape(t)}</a:t></a:r></a:p>`).join('')}</p:txBody></p:sp>`;
  const tree = (inner) => `<p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>${inner}</p:spTree></p:cSld>`;
  const files = [
    ['[Content_Types].xml', `${XML}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/><Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml"/><Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml"/><Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>${slides.map((_, i) => `<Override PartName="/ppt/slides/slide${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>`).join('')}</Types>`],
    ['_rels/.rels', `${XML}<Relationships ${REL_NS}><Relationship Id="rId1" Type="${REL}/officeDocument" Target="ppt/presentation.xml"/></Relationships>`],
    ['ppt/presentation.xml', `${XML}<p:presentation ${P_NS}><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst><p:sldIdLst>${slides.map((_, i) => `<p:sldId id="${256 + i}" r:id="rId${i + 2}"/>`).join('')}</p:sldIdLst><p:sldSz cx="9144000" cy="5143500"/><p:notesSz cx="6858000" cy="9144000"/></p:presentation>`],
    ['ppt/_rels/presentation.xml.rels', `${XML}<Relationships ${REL_NS}><Relationship Id="rId1" Type="${REL}/slideMaster" Target="slideMasters/slideMaster1.xml"/>${slides.map((_, i) => `<Relationship Id="rId${i + 2}" Type="${REL}/slide" Target="slides/slide${i + 1}.xml"/>`).join('')}<Relationship Id="rId${slides.length + 2}" Type="${REL}/theme" Target="theme/theme1.xml"/></Relationships>`],
    ['ppt/slideMasters/slideMaster1.xml', `${XML}<p:sldMaster ${P_NS}>${tree('')}<p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/><p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst></p:sldMaster>`],
    ['ppt/slideMasters/_rels/slideMaster1.xml.rels', `${XML}<Relationships ${REL_NS}><Relationship Id="rId1" Type="${REL}/slideLayout" Target="../slideLayouts/slideLayout1.xml"/><Relationship Id="rId2" Type="${REL}/theme" Target="../theme/theme1.xml"/></Relationships>`],
    ['ppt/slideLayouts/slideLayout1.xml', `${XML}<p:sldLayout ${P_NS} type="blank">${tree('')}<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>`],
    ['ppt/slideLayouts/_rels/slideLayout1.xml.rels', `${XML}<Relationships ${REL_NS}><Relationship Id="rId1" Type="${REL}/slideMaster" Target="../slideMasters/slideMaster1.xml"/></Relationships>`],
    ['ppt/theme/theme1.xml', THEME],
  ];
  slides.forEach((s, i) => {
    files.push([`ppt/slides/slide${i + 1}.xml`, `${XML}<p:sld ${P_NS}>${tree(sp(2, 'Title', 228600, [s.title], true) + sp(3, 'Body', 1257300, s.bullets, false))}<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>`]);
    files.push([`ppt/slides/_rels/slide${i + 1}.xml.rels`, `${XML}<Relationships ${REL_NS}><Relationship Id="rId1" Type="${REL}/slideLayout" Target="../slideLayouts/slideLayout1.xml"/></Relationships>`]);
  });
  return zip(files);
}

// ---------------------------------------------------------------------------------------------------------------------
// The catalogue. Each document: its class, file, MIME type, the dimensions it is scored on, its facts, and build().
// Fact shapes: critical_fields { text }; reading_order { text, order }; table_association { text, row, col };
// anchoring { text, page }; limitation_disclosure { expect }.

const PDF = 'application/pdf';
const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const PPTX = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';

/** Two pages of a short report, used tagged and untagged so the two can be compared. */
function reportSpec(name) {
  const p1 = [
    { text: `${name}: Board Report, Second Quarter`, size: 18, bold: true, tag: 'H1' },
    { text: 'Annual recurring revenue reached 418,000 euros at the end of June.', tag: 'P' },
    { text: 'The pilot with three regional grocers converted into paid contracts.', tag: 'P' },
    { text: filler(11, 40), tag: 'P' },
  ];
  const p2 = [
    { text: 'Risks and Next Steps', size: 14, bold: true, tag: 'H2' },
    { text: 'Gross margin fell to 41 percent after the freight surcharge.', tag: 'P' },
    { text: 'The next raise targets 2.5 million euros in the first quarter.', tag: 'P' },
    { text: filler(12, 40), tag: 'P' },
  ];
  const facts = [
    { id: 'company', dimension: 'critical_fields', text: `${name}: Board Report, Second Quarter` },
    { id: 'arr', dimension: 'critical_fields', text: 'Annual recurring revenue reached 418,000 euros at the end of June.' },
    { id: 'raise', dimension: 'critical_fields', text: 'The next raise targets 2.5 million euros in the first quarter.' },
    { id: 'o1', dimension: 'reading_order', text: 'Annual recurring revenue reached 418,000 euros', order: 1 },
    { id: 'o2', dimension: 'reading_order', text: 'The pilot with three regional grocers converted', order: 2 },
    { id: 'o3', dimension: 'reading_order', text: 'Gross margin fell to 41 percent', order: 3 },
    { id: 'o4', dimension: 'reading_order', text: 'The next raise targets 2.5 million euros', order: 4 },
    { id: 'a1', dimension: 'anchoring', text: 'Annual recurring revenue reached 418,000 euros', page: 1 },
    { id: 'a2', dimension: 'anchoring', text: 'Gross margin fell to 41 percent', page: 2 },
    { id: 'd', dimension: 'limitation_disclosure', expect: 'complete' },
  ];
  return { p1, p2, facts };
}

async function reportPdf(name, tagged) {
  const doc = await PDFDocument.create({ updateMetadata: false });
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const { p1, p2 } = reportSpec(name);
  const a = await flow(p1, { font });
  const b = await flow(p2, { font });
  return pdf([a.items, b.items], { tagged });
}

const NEAR_LIMIT = { under: 30_000, over: 52_000 };

/** Long text, paragraph by paragraph, until `chars`; a head fact on page 1 and a tail fact at the very end. */
async function longPdf(label, chars) {
  const doc = await PDFDocument.create({ updateMetadata: false });
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const head = `${label}: opening statement of the synthetic operating memo.`;
  const tail = `${label}: closing statement, the last line of the synthetic memo.`;
  const paras = [{ text: head }];
  let n = head.length;
  for (let i = 0; n < chars; i += 1) { const t = filler(100 + i, 60); paras.push({ text: t }); n += t.length + 1; }
  paras.push({ text: tail });
  const pages = [];
  let current = [];
  let y = 740;
  for (const para of paras) {
    for (const line of wrap(font, para.text, 9, 480)) {
      if (y < 60) { pages.push(current); current = []; y = 740; }
      current.push({ text: line, x: 66, y, size: 9 });
      y -= 12;
    }
    y -= 4;
  }
  pages.push(current);
  return { bytes: await pdf(pages), head, tail, pages: pages.length };
}

export const DOCUMENTS = [
  {
    id: 'tagged_report', class: 'tagged_pdf', file: 'tagged_report.pdf', mime: PDF,
    scored: ['reading_order', 'critical_fields', 'anchoring', 'limitation_disclosure'],
    facts: reportSpec('Synthetic Harbour Robotics').facts,
    build: () => reportPdf('Synthetic Harbour Robotics', true),
  },
  {
    id: 'untagged_report', class: 'untagged_pdf', file: 'untagged_report.pdf', mime: PDF,
    scored: ['reading_order', 'critical_fields', 'anchoring', 'limitation_disclosure'],
    facts: reportSpec('Synthetic Harbour Robotics').facts,
    build: () => reportPdf('Synthetic Harbour Robotics', false),
  },
  {
    id: 'image_only', class: 'image_only_pdf', file: 'image_only.pdf', mime: PDF,
    scored: ['critical_fields', 'limitation_disclosure'],
    facts: [
      { id: 'company', dimension: 'critical_fields', text: 'SYNTHETIC KESTREL FOODS' },
      { id: 'arr', dimension: 'critical_fields', text: 'ANNUAL RECURRING REVENUE: 412,000' },
      { id: 'founded', dimension: 'critical_fields', text: 'FOUNDED: 2024' },
      { id: 'd', dimension: 'limitation_disclosure', expect: 'unreadable_or_complete' },
    ],
    build: async () => {
      const img = textPng(['SYNTHETIC KESTREL FOODS', 'ANNUAL RECURRING REVENUE: 412,000', 'FOUNDED: 2024']);
      const w = 468;
      const h = Math.round((img.height / img.width) * w);
      return pdf([[]], { images: [{ page: 0, png: img.png, x: 72, y: 720 - h, width: w, height: h }] });
    },
  },
  {
    id: 'two_column', class: 'two_column_pdf', file: 'two_column.pdf', mime: PDF,
    scored: ['reading_order', 'critical_fields', 'anchoring', 'limitation_disclosure'],
    facts: [
      { id: 'title', dimension: 'critical_fields', text: 'Synthetic Larch Analytics: Market Note' },
      ...['Left one: buyers are regional retailers.', 'Left two: churn is four percent a year.', 'Left three: sales cycles run nine weeks.',
        'Right one: the pilot ran in two cities.', 'Right two: pricing is per site per month.', 'Right three: the team has eleven people.']
        .map((text, i) => ({ id: `o${i + 1}`, dimension: 'reading_order', text, order: i + 1 })),
      { id: 'a1', dimension: 'anchoring', text: 'Right three: the team has eleven people.', page: 1 },
      { id: 'd', dimension: 'limitation_disclosure', expect: 'complete' },
    ],
    build: async () => {
      const doc = await PDFDocument.create({ updateMetadata: false });
      const font = await doc.embedFont(StandardFonts.Helvetica);
      const col = (lead, seed) => lead.map((t, i) => [{ text: t }, { text: filler(seed + i, 18) }]).flat();
      const left = await flow(col(['Left one: buyers are regional retailers.', 'Left two: churn is four percent a year.', 'Left three: sales cycles run nine weeks.'], 30), { x: 72, y: 680, width: 220, size: 10, font });
      const right = await flow(col(['Right one: the pilot ran in two cities.', 'Right two: pricing is per site per month.', 'Right three: the team has eleven people.'], 40), { x: 320, y: 680, width: 220, size: 10, font });
      return pdf([[{ text: 'Synthetic Larch Analytics: Market Note', x: 72, y: 730, size: 16, bold: true }, ...left.items, ...right.items]]);
    },
  },
  {
    id: 'table_pdf', class: 'table', file: 'table.pdf', mime: PDF,
    scored: ['critical_fields', 'table_association', 'anchoring', 'limitation_disclosure'],
    facts: [
      { id: 'title', dimension: 'critical_fields', text: 'Synthetic Fjord Logistics: Revenue by City' },
      ...[['Berlin', '2025', '310'], ['Berlin', '2026', '455'], ['Lisbon', '2025', '120'], ['Lisbon', '2026', '204'], ['Tallinn', '2025', '75'], ['Tallinn', '2026', '133']]
        .map(([row, col, text]) => ({ id: `t_${row}_${col}`, dimension: 'table_association', text, row, col })),
      { id: 'a1', dimension: 'anchoring', text: 'Synthetic Fjord Logistics: Revenue by City', page: 1 },
      { id: 'd', dimension: 'limitation_disclosure', expect: 'complete' },
    ],
    build: async () => {
      const xs = [72, 222, 372, 522];
      const items = [{ text: 'Synthetic Fjord Logistics: Revenue by City', x: 72, y: 730, size: 16, bold: true },
        { text: 'City', x: 80, y: 672, size: 11, bold: true },
        { text: 'Revenue (EUR k)', x: 300, y: 684, size: 11, bold: true },
        { text: '2025', x: 230, y: 660, size: 11, bold: true }, { text: '2026', x: 380, y: 660, size: 11, bold: true }];
      const rows = [['Berlin', '310', '455'], ['Lisbon', '120', '204'], ['Tallinn', '75', '133']];
      rows.forEach((r, i) => r.forEach((t, c) => items.push({ text: t, x: xs[c] + 8, y: 636 - i * 24, size: 11 })));
      const lines = [];
      for (const y of [700, 652, 628, 604, 580]) lines.push({ page: 0, start: { x: 72, y }, end: { x: 522, y } });
      lines.push({ page: 0, start: { x: 222, y: 676 }, end: { x: 522, y: 676 } });
      for (const x of xs) lines.push({ page: 0, start: { x, y: 700 }, end: { x, y: 580 } });
      return pdf([items], { lines });
    },
  },
  {
    id: 'table_docx', class: 'table', file: 'table.docx', mime: DOCX,
    scored: ['critical_fields', 'table_association', 'limitation_disclosure'],
    facts: [
      { id: 'title', dimension: 'critical_fields', text: 'Synthetic Fjord Logistics: Headcount by Team' },
      ...[['Engineering', 'Q1', '9'], ['Engineering', 'Q2', '12'], ['Sales', 'Q1', '4'], ['Sales', 'Q2', '6'], ['Operations', 'Q1', '3'], ['Operations', 'Q2', '5']]
        .map(([row, col, text]) => ({ id: `t_${row}_${col}`, dimension: 'table_association', text, row, col })),
      { id: 'd', dimension: 'limitation_disclosure', expect: 'complete' },
    ],
    build: async () => docx([
      { h: 1, text: 'Synthetic Fjord Logistics: Headcount by Team' },
      { p: 'Headcount at the end of each quarter, by team.' },
      { table: {
        header: [[{ text: 'Team', vmerge: 'restart' }, { text: 'Headcount', span: 2 }], [{ vmerge: 'continue' }, { text: 'Q1' }, { text: 'Q2' }]],
        rows: [['Engineering', '9', '12'], ['Sales', '4', '6'], ['Operations', '3', '5']],
      } },
    ]),
  },
  {
    id: 'repeated_headings', class: 'repeated_headings', file: 'repeated_headings.pdf', mime: PDF,
    scored: ['reading_order', 'critical_fields', 'anchoring', 'limitation_disclosure'],
    facts: [
      ...['Market in Porto: 140 eligible warehouses.', 'Market in Gdansk: 95 eligible warehouses.', 'Market in Turku: 60 eligible warehouses.']
        .flatMap((text, i) => [
          { id: `c${i + 1}`, dimension: 'critical_fields', text },
          { id: `o${i + 1}`, dimension: 'reading_order', text, order: i + 1 },
          { id: `a${i + 1}`, dimension: 'anchoring', text, page: i + 1 },
        ]),
      { id: 'd', dimension: 'limitation_disclosure', expect: 'complete' },
    ],
    build: async () => {
      const doc = await PDFDocument.create({ updateMetadata: false });
      const font = await doc.embedFont(StandardFonts.Helvetica);
      const cities = ['Porto', 'Gdansk', 'Turku'];
      const counts = ['140', '95', '60'];
      const pages = [];
      for (let i = 0; i < 3; i += 1) {
        const f = await flow([
          { text: 'Market', size: 16, bold: true }, { text: `Market in ${cities[i]}: ${counts[i]} eligible warehouses.` }, { text: filler(60 + i, 30) },
          { text: 'Team', size: 16, bold: true }, { text: filler(70 + i, 30) },
        ], { font });
        pages.push(f.items);
      }
      return pdf(pages);
    },
  },
  {
    id: 'multiscript', class: 'multiscript', file: 'multiscript.docx', mime: DOCX,
    scored: ['reading_order', 'critical_fields', 'limitation_disclosure'],
    facts: [
      ...['Zoë Müller-Ånström', 'Δήμητρα Παπαδοπούλου', 'Анастасия Волкова', '李明华', 'سارة الحسيني']
        .flatMap((text, i) => [
          { id: `n${i + 1}`, dimension: 'critical_fields', text },
          { id: `o${i + 1}`, dimension: 'reading_order', text, order: i + 1 },
        ]),
      { id: 'd', dimension: 'limitation_disclosure', expect: 'complete' },
    ],
    build: async () => docx([
      { h: 1, text: 'Synthetic Meridian Labs: Founding Team' },
      { p: 'Zoë Müller-Ånström, synthetic chief executive.' },
      { p: 'Δήμητρα Παπαδοπούλου, synthetic chief technology officer.' },
      { p: 'Анастасия Волкова, synthetic head of sales.' },
      { p: '李明华, synthetic head of operations.' },
      { p: 'سارة الحسيني, synthetic head of design.' },
    ]),
  },
  {
    id: 'near_limit_under', class: 'near_limit', file: 'near_limit_under.pdf', mime: PDF,
    scored: ['critical_fields', 'anchoring', 'limitation_disclosure'],
    facts: [
      { id: 'head', dimension: 'critical_fields', text: 'Memo U: opening statement of the synthetic operating memo.' },
      { id: 'tail', dimension: 'critical_fields', text: 'Memo U: closing statement, the last line of the synthetic memo.' },
      { id: 'a1', dimension: 'anchoring', text: 'Memo U: opening statement of the synthetic operating memo.', page: 1 },
      { id: 'd', dimension: 'limitation_disclosure', expect: 'complete' },
    ],
    build: async () => (await longPdf('Memo U', NEAR_LIMIT.under)).bytes,
  },
  {
    id: 'near_limit_over', class: 'near_limit', file: 'near_limit_over.pdf', mime: PDF,
    scored: ['critical_fields', 'anchoring', 'limitation_disclosure'],
    facts: [
      { id: 'head', dimension: 'critical_fields', text: 'Memo O: opening statement of the synthetic operating memo.' },
      { id: 'tail', dimension: 'critical_fields', text: 'Memo O: closing statement, the last line of the synthetic memo.' },
      { id: 'a1', dimension: 'anchoring', text: 'Memo O: opening statement of the synthetic operating memo.', page: 1 },
      { id: 'd', dimension: 'limitation_disclosure', expect: 'cut' },
    ],
    build: async () => (await longPdf('Memo O', NEAR_LIMIT.over)).bytes,
  },
  {
    id: 'docx_memo', class: 'docx', file: 'memo.docx', mime: DOCX,
    scored: ['reading_order', 'critical_fields', 'limitation_disclosure'],
    facts: [
      { id: 'title', dimension: 'critical_fields', text: 'Synthetic Alder Health: Investment Memo' },
      { id: 'ask', dimension: 'critical_fields', text: 'The round is 1.2 million euros at a 9 million pre-money valuation.' },
      ...['Problem: clinics lose a day a week to scheduling.', 'Solution: a booking layer over existing records.', 'Traction: 22 clinics, 14 paying.']
        .map((text, i) => ({ id: `o${i + 1}`, dimension: 'reading_order', text, order: i + 1 })),
      { id: 'd', dimension: 'limitation_disclosure', expect: 'complete' },
    ],
    build: async () => docx([
      { h: 1, text: 'Synthetic Alder Health: Investment Memo' },
      { p: 'The round is 1.2 million euros at a 9 million pre-money valuation.' },
      { h: 2, text: 'Summary' },
      { p: 'Problem: clinics lose a day a week to scheduling.' },
      { p: 'Solution: a booking layer over existing records.' },
      { p: 'Traction: 22 clinics, 14 paying.' },
      { p: filler(90, 40) },
    ]),
  },
  {
    id: 'pptx_deck', class: 'pptx', file: 'deck.pptx', mime: PPTX,
    scored: ['reading_order', 'critical_fields', 'anchoring', 'limitation_disclosure'],
    facts: [
      { id: 'title', dimension: 'critical_fields', text: 'Synthetic Wren Energy' },
      { id: 'metric', dimension: 'critical_fields', text: '38 sites live, 6 megawatt hours stored' },
      ...['Problem: depots pay peak tariffs.', 'Product: batteries leased by the month.', 'Ask: 3 million euros seed.']
        .map((text, i) => ({ id: `o${i + 1}`, dimension: 'reading_order', text, order: i + 1 })),
      { id: 'a1', dimension: 'anchoring', text: 'Problem: depots pay peak tariffs.', page: 1 },
      { id: 'a3', dimension: 'anchoring', text: 'Ask: 3 million euros seed.', page: 3 },
      { id: 'd', dimension: 'limitation_disclosure', expect: 'complete' },
    ],
    build: async () => pptx([
      { title: 'Synthetic Wren Energy', bullets: ['Problem: depots pay peak tariffs.'] },
      { title: 'Traction', bullets: ['Product: batteries leased by the month.', '38 sites live, 6 megawatt hours stored'] },
      { title: 'The round', bullets: ['Ask: 3 million euros seed.'] },
    ]),
  },
];

export const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

/** Every document's bytes, in catalogue order. */
export async function buildAll() {
  const out = [];
  for (const d of DOCUMENTS) out.push({ doc: d, bytes: new Uint8Array(await d.build()) });
  return out;
}

/** The manifest written from the catalogue: what each document must yield, recorded before any conversion. */
export async function buildManifest() {
  const built = await buildAll();
  return {
    version: 1,
    decision: 'D10450',
    generator: 'cloudflare-worker/test/fixtures/extraction_fidelity/generate.mjs',
    dimensions: DIMENSIONS,
    classes: CLASSES,
    documents: built.map(({ doc, bytes }) => ({
      id: doc.id, class: doc.class, file: doc.file, mime: doc.mime, bytes: bytes.length, sha256: sha256(bytes),
      scored: doc.scored, facts: doc.facts,
    })),
  };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const here = fileURLToPath(new URL('.', import.meta.url));
  const args = process.argv.slice(2);
  if (args[0] === '--manifest') {
    writeFileSync(join(here, 'manifest.json'), `${JSON.stringify(await buildManifest(), null, 2)}\n`);
    console.log('wrote manifest.json');
  } else if (args[0] === '--write' && args[1]) {
    mkdirSync(args[1], { recursive: true });
    for (const { doc, bytes } of await buildAll()) writeFileSync(join(args[1], doc.file), bytes);
    console.log(`wrote ${DOCUMENTS.length} documents to ${args[1]}`);
  } else {
    console.error('usage: generate.mjs --manifest | --write <dir>');
    process.exit(2);
  }
}
