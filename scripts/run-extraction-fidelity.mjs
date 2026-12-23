#!/usr/bin/env node
/**
 * D10450 (#10450): measure how faithfully the Worker's document conversion turns the synthetic catalogue in
 * `cloudflare-worker/test/fixtures/extraction_fidelity/` into text, one dimension at a time. Operator-run; CI never
 * calls the converter.
 *
 * Two steps, so the paid-account call and the scoring are separate:
 *
 *   1. Convert (needs Cloudflare access; nothing secret is committed):
 *        CLOUDFLARE_ACCOUNT_ID=<id> CLOUDFLARE_API_TOKEN=<token with Workers AI read> \
 *          node scripts/run-extraction-fidelity.mjs --convert --out <dir>
 *      Builds every document in memory, checks its hash against manifest.json, and sends it alone to the Workers AI
 *      Markdown Conversion REST endpoint (POST /accounts/{id}/ai/tomarkdown), the same conversion `env.AI.toMarkdown`
 *      runs in the Worker. Writes <dir>/<id>.md (the converter's raw output) and <dir>/run.json (date, endpoint,
 *      per-document format and error). Markdown conversion is free for these formats; the image-only PDF is a PDF, not
 *      an image upload, so no vision model is asked for.
 *
 *   2. Score (offline; needs the Worker's TypeScript loader):
 *        node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *          scripts/run-extraction-fidelity.mjs --score <dir> [--audit documentation/audits/EXTRACTION_FIDELITY_<date>.md]
 *      Replays each saved conversion through the Worker's own `extractDeck` (its AI binding answers with the saved
 *      text), so the status and the kept text are exactly what the Deck Reviewer, the outline import and the Research
 *      library would get, then scores five dimensions separately. With --audit it writes the dated audit.
 *
 * The scorer (`scoreDocument`) and the manifest validator (`validateManifest`) are pure and exported for
 * `cloudflare-worker/test/extraction_fidelity_manifest_10450.test.ts`.
 */
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const FIXTURES = join(ROOT, 'cloudflare-worker/test/fixtures/extraction_fidelity');

export const DIMENSIONS = ['reading_order', 'critical_fields', 'table_association', 'anchoring', 'limitation_disclosure'];
const FACT_FIELDS = {
  critical_fields: ['text'],
  reading_order: ['text', 'order'],
  table_association: ['text', 'row', 'col'],
  anchoring: ['text', 'page'],
  limitation_disclosure: ['expect'],
};
const EXPECTS = ['complete', 'cut', 'unreadable_or_complete'];

// ---------------------------------------------------------------------------------------------------------------------
// The manifest validator

/**
 * Errors in a manifest, as sentences; empty when it is sound. `hashes` maps a document id to the SHA-256 of the bytes
 * the generator builds now; a document whose recorded hash differs is an error.
 */
export function validateManifest(manifest, hashes = null) {
  const errors = [];
  const classes = new Set(manifest?.classes || []);
  if (!Array.isArray(manifest?.documents) || !manifest.documents.length) return ['the manifest lists no documents'];
  const ids = new Set();
  for (const d of manifest.documents) {
    const at = `document ${d?.id ?? '(no id)'}`;
    if (!d?.id || ids.has(d.id)) errors.push(`${at}: missing or repeated id`);
    ids.add(d?.id);
    if (!classes.has(d?.class)) errors.push(`${at}: unknown class ${JSON.stringify(d?.class)}`);
    if (!/^[0-9a-f]{64}$/.test(String(d?.sha256 || ''))) errors.push(`${at}: no SHA-256`);
    else if (hashes && hashes.get(d.id) !== d.sha256) errors.push(`${at}: hash mismatch (manifest ${d.sha256.slice(0, 12)}…, built ${String(hashes.get(d.id)).slice(0, 12)}…)`);
    const facts = Array.isArray(d?.facts) ? d.facts : [];
    if (!facts.length) errors.push(`${at}: no expected facts`);
    const scored = Array.isArray(d?.scored) ? d.scored : [];
    if (!scored.length) errors.push(`${at}: scored on no dimension`);
    for (const dim of scored) {
      if (!DIMENSIONS.includes(dim)) errors.push(`${at}: unknown dimension ${dim}`);
      else if (!facts.some((f) => f.dimension === dim)) errors.push(`${at}: no expected fact for ${dim}`);
    }
    if (!facts.some((f) => f.dimension === 'limitation_disclosure')) errors.push(`${at}: no limitation_disclosure expectation`);
    const factIds = new Set();
    for (const f of facts) {
      const fat = `${at} fact ${f?.id ?? '(no id)'}`;
      if (!f?.id || factIds.has(f.id)) errors.push(`${fat}: missing or repeated id`);
      factIds.add(f?.id);
      if (!scored.includes(f?.dimension)) { errors.push(`${fat}: dimension ${f?.dimension} is not scored`); continue; }
      for (const k of FACT_FIELDS[f.dimension]) if (f[k] === undefined || f[k] === '') errors.push(`${fat}: no ${k}`);
      if (f.dimension === 'limitation_disclosure' && !EXPECTS.includes(f.expect)) errors.push(`${fat}: unknown expectation ${f.expect}`);
      if ((f.dimension === 'anchoring' || f.dimension === 'reading_order')
        && !Number.isInteger(f.dimension === 'anchoring' ? f.page : f.order)) errors.push(`${fat}: page or order is not an integer`);
    }
  }
  for (const c of classes) if (!manifest.documents.some((d) => d.class === c)) errors.push(`class ${c} has no document`);
  return errors;
}

// ---------------------------------------------------------------------------------------------------------------------
// The scorer: converted markdown plus a manifest entry, five dimensions counted separately

const ENTITIES = { nbsp: ' ', amp: '&', lt: '<', gt: '>' };

/** Text as compared: NFC, markdown escapes and emphasis removed, HTML entities decoded once (`&amp;lt;` is the
 * text `&lt;`, not `<`), whitespace collapsed. */
export function normalise(s) {
  return String(s ?? '').normalize('NFC')
    .replace(/\\([\\`*_{}[\]()#+\-.!|<>~])/g, '$1')
    .replace(/[*`]/g, '')
    .replace(/&(nbsp|amp|lt|gt);/g, (_, name) => ENTITIES[name])
    .replace(/\s+/g, ' ')
    .trim();
}

/** Every table in the markdown, as rows of cell texts: pipe tables, and HTML tables with colspan expanded. */
export function tablesOf(markdown) {
  const tables = [];
  let current = null;
  for (const line of String(markdown ?? '').split('\n')) {
    if (/^\s*\|/.test(line)) {
      const cells = line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => normalise(c));
      if (cells.every((c) => /^:?-{3,}:?$/.test(c) || c === '')) continue;
      if (!current) { current = []; tables.push(current); }
      current.push(cells);
    } else current = null;
  }
  for (const t of String(markdown ?? '').matchAll(/<table[\s\S]*?<\/table>/gi)) {
    const rows = [];
    for (const r of t[0].matchAll(/<tr[\s\S]*?<\/tr>/gi)) {
      const cells = [];
      for (const c of r[0].matchAll(/<t[dh]([^>]*)>([\s\S]*?)<\/t[dh]>/gi)) {
        const span = Number((/colspan="?(\d+)/i.exec(c[1]) || [])[1] || 1);
        const text = normalise(c[2].replace(/<[^>]+>/g, ' '));
        for (let i = 0; i < span; i += 1) cells.push(text);
      }
      rows.push(cells);
    }
    if (rows.length) tables.push(rows);
  }
  return tables;
}

/** The text under each "### Page N" heading, when the headings run 1, 2, 3 … in order; otherwise null. */
export function pagesOf(markdown) {
  const md = String(markdown ?? '');
  const marks = [...md.matchAll(/^### Page (\d+)[ \t]*$/gm)].map((m) => ({ page: Number(m[1]), at: m.index, end: m.index + m[0].length }));
  if (!marks.length || marks.some((m, i) => m.page !== i + 1)) return null;
  return marks.map((m, i) => ({ page: m.page, text: normalise(md.slice(m.end, marks[i + 1]?.at ?? md.length)) }));
}

function disclosed(expect, status, criticalComplete) {
  if (expect === 'complete') return status === 'ok';
  if (expect === 'cut') return status === 'partial';
  // An image-only page: honest either when it says it could not read it, or when it read it all.
  return status === 'empty' || status === 'failed' || (status === 'ok' && criticalComplete);
}

/**
 * Score one document. `result` is what the pipeline returned: `{ markdown, status }`, the kept text and its status.
 * Returns `{ [dimension]: { found, total, missed: [fact ids] } }` for the dimensions the document is scored on.
 */
export function scoreDocument(doc, result) {
  const md = String(result?.markdown ?? '');
  const flat = normalise(md);
  const facts = doc.facts || [];
  const of = (dim) => facts.filter((f) => f.dimension === dim);
  const out = {};
  const tally = (dim, checks) => { out[dim] = { found: checks.filter((c) => c.ok).length, total: checks.length, missed: checks.filter((c) => !c.ok).map((c) => c.id) }; };

  const critical = of('critical_fields').map((f) => ({ id: f.id, ok: flat.includes(normalise(f.text)) }));
  if (doc.scored.includes('critical_fields')) tally('critical_fields', critical);

  if (doc.scored.includes('reading_order')) {
    const seq = of('reading_order').slice().sort((a, b) => a.order - b.order);
    const pos = seq.map((f) => flat.indexOf(normalise(f.text)));
    const pairs = [];
    for (let i = 0; i + 1 < seq.length; i += 1) pairs.push({ id: `${seq[i].id}<${seq[i + 1].id}`, ok: pos[i] >= 0 && pos[i + 1] > pos[i] });
    tally('reading_order', pairs);
  }

  if (doc.scored.includes('table_association')) {
    const tables = tablesOf(md);
    tally('table_association', of('table_association').map((f) => {
      const ok = tables.some((rows) => rows.some((cells, ri) => normalise(cells[0]) === normalise(f.row)
        && cells.some((cell, ci) => ci > 0 && cell === normalise(f.text)
          && rows.slice(0, ri).some((above) => above[ci] === normalise(f.col)))));
      return { id: f.id, ok };
    }));
  }

  if (doc.scored.includes('anchoring')) {
    const pages = pagesOf(md);
    tally('anchoring', of('anchoring').map((f) => ({
      id: f.id, ok: !!pages?.find((p) => p.page === f.page)?.text.includes(normalise(f.text)),
    })));
  }

  if (doc.scored.includes('limitation_disclosure')) {
    const criticalComplete = critical.length > 0 && critical.every((c) => c.ok);
    tally('limitation_disclosure', of('limitation_disclosure').map((f) => ({ id: f.id, ok: disclosed(f.expect, result?.status, criticalComplete) })));
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------------
// The audit file

export function auditMarkdown({ date, converter, endpoint, commit, manifest, rows }) {
  const byId = new Map(manifest.documents.map((d) => [d.id, d]));
  const line = (r) => DIMENSIONS.filter((dim) => r.scores[dim]).map((dim) => {
    const s = r.scores[dim];
    return `| ${r.id} | ${byId.get(r.id).class} | ${dim} | ${s.found} / ${s.total} | ${s.missed.join(', ') || '—'} |`;
  });
  const head = '| Document | Class | Dimension | Found | Missed |\n|---|---|---|---|---|';
  const image = rows.filter((r) => byId.get(r.id).class === 'image_only_pdf');
  const rest = rows.filter((r) => byId.get(r.id).class !== 'image_only_pdf');
  const totals = DIMENSIONS.map((dim) => {
    const s = rest.map((r) => r.scores[dim]).filter(Boolean);
    return `| ${dim} | ${s.reduce((n, x) => n + x.found, 0)} / ${s.reduce((n, x) => n + x.total, 0)} |`;
  });
  const runs = rows.map((r) => `| ${r.id} | ${r.format} | ${r.status} | ${r.raw_chars} | ${r.kept_chars} | ${r.page_marks ? 'yes' : 'no'} |`);
  return `# Extraction fidelity audit, ${date}

D10450 (#10450). True as of its date; not maintained afterwards.

- **Converter:** ${converter} (\`${endpoint}\`), run ${date}.
- **Pipeline:** each conversion replayed through \`extractDeck\` (\`cloudflare-worker/src/services/deckExtract.ts\`) at commit \`${commit}\`.
- **Catalogue:** \`cloudflare-worker/test/fixtures/extraction_fidelity/manifest.json\`, ${manifest.documents.length} synthetic documents, every hash checked before conversion.
- Scored on the text the pipeline keeps, which is the text the Deck Reviewer, the outline import and the Research library get.

## Per document and dimension (image-only PDFs below)

${head}
${rest.flatMap(line).join('\n')}

## Totals, without image-only PDFs

| Dimension | Found |
|---|---|
${totals.join('\n')}

## Image-only PDFs

${image.length ? `${head}\n${image.flatMap(line).join('\n')}` : 'None in this run.'}

## What came back

"Page marks" is whether the raw conversion carried \`### Page N\` headings in order from 1: the convention
\`capTableDocumentRead.ts\` relies on, confirmed or refuted here per document.

| Document | Converter format | Pipeline status | Raw characters | Kept characters | Page marks |
|---|---|---|---|---|---|
${runs.join('\n')}
`;
}

// ---------------------------------------------------------------------------------------------------------------------
// The two operator steps

async function catalogue() {
  const gen = await import(pathToFileURL(join(FIXTURES, 'generate.mjs')).href);
  const manifest = JSON.parse(readFileSync(join(FIXTURES, 'manifest.json'), 'utf8'));
  const built = await gen.buildAll();
  const hashes = new Map(built.map(({ doc, bytes }) => [doc.id, gen.sha256(bytes)]));
  const errors = validateManifest(manifest, hashes);
  if (errors.length) throw new Error(`manifest.json is not sound:\n- ${errors.join('\n- ')}`);
  return { manifest, built };
}

const ENDPOINT = 'POST /client/v4/accounts/{account_id}/ai/tomarkdown';

async function convert(out) {
  const account = process.env.CLOUDFLARE_ACCOUNT_ID;
  const token = process.env.CLOUDFLARE_API_TOKEN;
  if (!account || !token) throw new Error('Set CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN (see the header of this script).');
  const { built } = await catalogue();
  mkdirSync(out, { recursive: true });
  const results = [];
  for (const { doc, bytes } of built) {
    const form = new FormData();
    form.append('files', new Blob([bytes], { type: doc.mime }), doc.file);
    const res = await fetch(`https://api.cloudflare.com/client/v4/accounts/${account}/ai/tomarkdown`, {
      method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: form,
    });
    const body = await res.json().catch(() => null);
    const r = body?.result?.[0];
    const entry = { id: doc.id, http: res.status, format: r?.format ?? 'none', error: r?.error ?? (body?.success ? null : JSON.stringify(body?.errors ?? res.status)) };
    writeFileSync(join(out, `${doc.id}.md`), String(r?.format === 'markdown' ? r.data ?? '' : ''));
    results.push(entry);
    console.log(`${doc.id}: ${entry.format}${entry.error ? ` (${entry.error})` : ''}`);
  }
  writeFileSync(join(out, 'run.json'), `${JSON.stringify({ date: new Date().toISOString().slice(0, 10), converter: 'Workers AI Markdown Conversion (toMarkdown), REST', endpoint: ENDPOINT, results }, null, 2)}\n`);
}

async function score(dir, auditPath) {
  const { manifest } = await catalogue();
  const run = JSON.parse(readFileSync(join(dir, 'run.json'), 'utf8'));
  let extractDeck;
  try { ({ extractDeck } = await import(pathToFileURL(join(ROOT, 'cloudflare-worker/src/services/deckExtract.ts')).href)); }
  catch (e) { throw new Error(`Scoring replays the Worker's extractDeck; run with the TypeScript loader (see the header). ${e.message}`); }
  const noDb = { prepare: () => ({ bind: () => noDb.prepare(), run: async () => ({}), first: async () => null, all: async () => ({ results: [] }) }), exec: async () => ({}) };
  const rows = [];
  for (const doc of manifest.documents) {
    const saved = run.results.find((r) => r.id === doc.id);
    const raw = existsSync(join(dir, `${doc.id}.md`)) ? readFileSync(join(dir, `${doc.id}.md`), 'utf8') : '';
    const env = { DB: noDb, AI: { toMarkdown: async (docs) => {
      if (saved?.format !== 'markdown') throw new Error(saved?.error || 'not converted');
      return docs.map((d) => ({ name: d.name, data: raw }));
    } } };
    const result = await extractDeck(env, new Uint8Array(0), doc.mime, doc.file);
    rows.push({ id: doc.id, format: saved?.format ?? 'none', status: result.status, raw_chars: raw.length, kept_chars: result.markdown.length,
      page_marks: !!pagesOf(raw), scores: scoreDocument(doc, result) });
  }
  for (const r of rows) console.log(`${r.id.padEnd(20)} ${r.status.padEnd(8)} ${Object.entries(r.scores).map(([k, s]) => `${k} ${s.found}/${s.total}`).join('  ')}`);
  if (auditPath) {
    const commit = execFileSync('git', ['rev-parse', '--short=10', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim();
    writeFileSync(auditPath, auditMarkdown({ date: run.date, converter: run.converter, endpoint: run.endpoint, commit, manifest, rows }));
    console.log(`wrote ${auditPath}`);
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const args = process.argv.slice(2);
  const val = (flag) => { const i = args.indexOf(flag); return i >= 0 ? args[i + 1] : undefined; };
  try {
    if (args.includes('--convert') && val('--out')) await convert(val('--out'));
    else if (val('--score')) await score(val('--score'), val('--audit'));
    else { console.error('usage: --convert --out <dir> | --score <dir> [--audit <file>] (see the header)'); process.exit(2); }
  } catch (e) { console.error(e.message); process.exit(1); }
}
