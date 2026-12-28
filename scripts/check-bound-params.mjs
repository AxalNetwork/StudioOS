#!/usr/bin/env node
/**
 * D10431: no Worker statement may be handed more bound parameters than D1
 * accepts (100). The tests run on node:sqlite, which accepts far more, so a
 * placeholder list sized from an array passes every test and fails only in
 * production. This guard finds every such list in `cloudflare-worker/src`:
 *
 *   ids.map(() => '?')           ids.map((_) => '(?, ?)')
 *   Array(n).fill('?')           Array.from({ length: n }, () => '?')
 *
 * and fails on one that is not on record in `scripts/bound-params-baseline.json`.
 * A list is not counted when it is built by `util/boundParams.ts` (the helpers
 * that chunk it, or bind it as one JSON parameter), or when the line, or the
 * line above it, carries a visible cap: `// bound-params: <the bound>`, e.g.
 * `// bound-params: at most 25 (MAX_TOLD, refused above)`.
 *
 * The baseline records each file's sites in order, each classified:
 * `bounded` (with its bound) or `reachable` (real input can pass 100; the issue
 * fixing it is named). It only shrinks: a file with more sites than on record,
 * or a file not on record, fails. A file with fewer fails too, until its entry
 * is lowered, so the record stays true.
 *
 *   node scripts/check-bound-params.mjs            check
 *   node scripts/check-bound-params.mjs --write    rewrite the baseline from the tree, keeping each
 *                                                  site's classification; refuses to grow any file
 *   node scripts/check-bound-params.mjs --json     the inventory
 */
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const SRC = 'cloudflare-worker/src';
export const HELPER = 'cloudflare-worker/src/util/boundParams.ts';
export const BASELINE = join(ROOT, 'scripts', 'bound-params-baseline.json');

const Q = String.raw`\s*\(?\s*\?(?:\s*,\s*\?)*\s*\)?\s*`;
const STR = (inner) => String.raw`(?:'${inner}'|"${inner}"|\`${inner}\`)`;
/** One placeholder list sized from an array; group 1 is what it is sized from. */
export const SITE = new RegExp([
  String.raw`((?:Array\.from\([\w$.]+\)|\[\.\.\.[\w$.]+\]|\.\.\.[\w$.]+|[\w$.]+))\s*\.map\(\s*\(\s*[\w$]*\s*\)\s*=>\s*${STR(Q)}\s*\)`,
  String.raw`(Array\s*\([^)]*\))\s*\.fill\(\s*${STR(Q)}\s*\)`,
  String.raw`(Array\.from\(\s*\{\s*length\s*:[^}]*\})\s*,\s*\(\s*[\w$]*\s*\)\s*=>\s*${STR(Q)}\s*\)`,
].join('|'), 'g');
const CAP = /\/\/\s*bound-params:\s*\S/;

/** Every uncapped site in one file's text, in order. */
export function sitesIn(text) {
  const lines = text.split('\n');
  const out = [];
  lines.forEach((line, i) => {
    for (const m of line.matchAll(SITE)) {
      if (CAP.test(line) || (i > 0 && CAP.test(lines[i - 1]))) continue;
      const from = (m[1] ?? m[2] ?? m[3]).replace(/\s+/g, '');
      out.push({ line: i + 1, site: from });
    }
  });
  return out;
}

function tsFiles(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    if (e.isDirectory()) return tsFiles(p);
    return /\.(ts|mts|js|mjs)$/.test(e.name) && !/\.d\.ts$/.test(e.name) ? [p] : [];
  });
}

/** `{ file: [{ line, site }] }` for every file under `root/SRC` with a site. */
export function inventory(root = ROOT) {
  const out = {};
  for (const abs of tsFiles(join(root, SRC)).sort()) {
    const rel = relative(root, abs).split('\\').join('/');
    if (rel === HELPER) continue;
    const found = sitesIn(readFileSync(abs, 'utf8'));
    if (found.length) out[rel.slice(SRC.length + 1)] = found;
  }
  return out;
}

/** Compare the tree with the record: files that grew, shrank, or are not on record. */
export function compare(inv, files) {
  const grown = [], shrunk = [];
  for (const [file, sites] of Object.entries(inv)) {
    const was = files[file]?.length ?? 0;
    if (sites.length > was) grown.push({ file, now: sites.length, baseline: was, sites });
  }
  for (const [file, entries] of Object.entries(files)) {
    const now = inv[file]?.length ?? 0;
    if (now < entries.length) shrunk.push({ file, now, baseline: entries.length });
  }
  return { grown, shrunk };
}

/** The new record: each site keeps the classification of the entry it matches (same file, same `site`, in order). */
export function rewrite(inv, files) {
  const next = {};
  for (const [file, sites] of Object.entries(inv)) {
    const pool = [...(files[file] ?? [])];
    next[file] = sites.map(({ site }) => {
      const i = pool.findIndex((e) => e.site === site);
      const kept = i >= 0 ? pool.splice(i, 1)[0] : { site, class: 'unclassified' };
      return { ...kept, site };
    });
  }
  return next;
}

/** The record on disk, or an empty one when there is none. Any other read failure, and broken JSON, throws. */
export function readRecord(path = BASELINE) {
  let text;
  try { text = readFileSync(path, 'utf8'); } catch (e) {
    if (e?.code === 'ENOENT') return { files: {} };
    throw e;
  }
  return JSON.parse(text);
}

function main(argv) {
  const inv = inventory();
  if (argv.includes('--json')) { process.stdout.write(`${JSON.stringify(inv, null, 1)}\n`); return 0; }
  const record = readRecord();
  const files = record.files ?? {};
  const { grown, shrunk } = compare(inv, files);
  if (argv.includes('--write')) {
    if (grown.length && !argv.includes('--first-record')) {
      console.error('✖ check-bound-params --write: the record only shrinks. These files have more sites than on record:');
      for (const g of grown) console.error(`  - ${g.file}: ${g.now} (on record: ${g.baseline})`);
      console.error('Build the list with boundChunks or jsonList (cloudflare-worker/src/util/boundParams.ts), or mark a real cap with `// bound-params: <the bound>`.');
      return 1;
    }
    const next = rewrite(inv, files);
    writeFileSync(BASELINE, `${JSON.stringify({ note: record.note ?? '', files: next }, null, 2)}\n`);
    const n = Object.values(next).flat().length;
    console.log(`✓ check-bound-params: wrote ${n} sites in ${Object.keys(next).length} files to the record`);
    return 0;
  }
  if (grown.length) {
    console.error('✖ check-bound-params: a placeholder list sized from an array, not on record (D1 binds at most 100 parameters):');
    for (const g of grown) {
      console.error(`  - ${SRC}/${g.file}: ${g.now} site(s), ${g.baseline} on record`);
      for (const s of g.sites) console.error(`      line ${s.line}: ${s.site}`);
    }
    console.error('\nBuild the list with boundChunks or jsonList (cloudflare-worker/src/util/boundParams.ts). If the list has\n'
      + 'a real cap, put it on the line or the line above: `// bound-params: <the bound>`.');
    return 1;
  }
  if (shrunk.length) {
    console.error('✖ check-bound-params: these files have fewer sites than on record; run `node scripts/check-bound-params.mjs --write`:');
    for (const s of shrunk) console.error(`  - ${SRC}/${s.file}: ${s.now} (on record: ${s.baseline})`);
    return 1;
  }
  const all = Object.values(files).flat();
  const count = (c) => all.filter((e) => e.class === c).length;
  console.log(`✓ check-bound-params: ${all.length} placeholder lists on record in ${Object.keys(files).length} files `
    + `(${count('bounded')} bounded, ${count('reachable')} reachable, ${count('unverified')} unverified, ${count('unclassified')} unclassified), none new`);
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exit(main(process.argv.slice(2)));
