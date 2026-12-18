/**
 * #10423 — one behavioural parity test for legal entity routing.
 *
 * `axalEntityKeyForDoc` decides which Axal entity is the party to a document,
 * twice: in the Worker (`cloudflare-worker/src/services/legalDocFormat.ts`,
 * which assembles the PDF and the e-sign document) and in its frontend mirror
 * (`frontend/src/lib/legalDocFormat.js`, which renders the admin preview).
 * The per-decision tests (D705, D706, D707, D716) compare named slug sets as
 * source text. This file calls both functions with the same inputs, so the
 * inline fallback sets and the two regular expressions are compared too.
 *
 * The inputs are built from the code, not by hand:
 *   · every string literal inside every `new Set([...])` of either file;
 *   · every word of each fallback regular expression in either file, alone,
 *     inside a longer name with each separator (space, underscore, hyphen),
 *     and in upper and mixed case;
 *   · every template slug a committed SQL seed inserts into `legal_templates`;
 *   · an unknown slug, '', null and undefined;
 * and each of them with and without a `category` argument.
 *
 * Parity alone passes when the same wrong edit is made to both files, so a
 * pinned table (`PINNED`) names the expected entity for one input per entity
 * and per branch. The Worker is the production behaviour (#10423 scope): if
 * the two ever differ, the mirror is the one to fix.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { axalEntityKeyForDoc as frontendRoute } from '../src/lib/legalDocFormat.js';
import { axalEntityKeyForDoc as workerRoute } from '../../cloudflare-worker/src/services/legalDocFormat.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const WORKER_SRC = readFileSync(join(ROOT, 'cloudflare-worker/src/services/legalDocFormat.ts'), 'utf8');
const FRONTEND_SRC = readFileSync(join(ROOT, 'frontend/src/lib/legalDocFormat.js'), 'utf8');
const SQL_DIR = join(ROOT, 'cloudflare-worker/sql');

const CATEGORIES = [undefined, null, '', 'gp', 'fund', 'portfolio', 'compliance', 'operations'];

/** The single-quoted string literals inside every `new Set([ … ])` of a source file. */
function setLiterals(src) {
  const out = [];
  for (const m of src.matchAll(/new Set\(\[([\s\S]*?)\]\)/g)) {
    for (const s of m[1].matchAll(/'((?:[^'\\]|\\.)*)'/g)) out.push(s[1]);
  }
  return out;
}

/** The body of `axalEntityKeyForDoc` as text, from its signature to the closing brace at column 0. */
function routingBody(src) {
  const start = src.indexOf('export function axalEntityKeyForDoc');
  assert.ok(start >= 0, 'axalEntityKeyForDoc is in the file');
  const end = src.indexOf('\n}', start);
  return src.slice(start, end);
}

/** The words of each `/\b( … )\b/` alternation in the routing body. */
function regexWords(src) {
  const words = [];
  for (const m of routingBody(src).matchAll(/\/\\b\(([^)]*)\)\\b\//g)) words.push(...m[1].split('|'));
  return words;
}

/** Expand a regex word into the plain strings it stands for (`brand[\s_-]?ip` → brandip, brand ip, brand_ip, brand-ip). */
function spellings(word) {
  if (!word.includes('[')) return [word];
  const m = word.match(/^(.*)\[\\s_-\]\?(.*)$/);
  assert.ok(m, `a regex word this test knows how to spell: ${word}`);
  return ['', ' ', '_', '-'].map((sep) => `${m[1]}${sep}${m[2]}`);
}

/** Split one SQL VALUES list into its top-level tuples' first string value. */
function firstValues(valuesText) {
  const out = [];
  let depth = 0;
  let inStr = false;
  let tupleStart = -1;
  for (let i = 0; i < valuesText.length; i++) {
    const ch = valuesText[i];
    if (inStr) {
      if (ch === "'" && valuesText[i + 1] === "'") { i++; continue; }
      if (ch === "'") inStr = false;
      continue;
    }
    if (ch === "'") { inStr = true; continue; }
    if (ch === '(') { if (depth === 0) tupleStart = i + 1; depth++; continue; }
    if (ch === ')') {
      depth--;
      if (depth < 0) break; // the close of an `INSERT … SELECT … FROM (VALUES …)` subquery
      if (depth === 0) {
        const m = valuesText.slice(tupleStart).match(/^\s*'((?:[^']|'')*)'/);
        if (m) out.push(m[1].replace(/''/g, "'"));
      }
      continue;
    }
    if (ch === ';' && depth === 0) break;
  }
  return out;
}

/** Every slug inserted into `legal_templates` by a committed SQL file. Each seed lists `slug` first. */
function seededSlugs() {
  const files = [join(SQL_DIR, 'schema_baseline.sql'),
    ...readdirSync(join(SQL_DIR, 'migrations')).filter((f) => f.endsWith('.sql')).map((f) => join(SQL_DIR, 'migrations', f))];
  const slugs = [];
  for (const file of files) {
    const sql = readFileSync(file, 'utf8');
    for (const m of sql.matchAll(/INSERT[A-Z ]*INTO\s+legal_templates\s*\(([^)]*)\)/gi)) {
      assert.equal(m[1].split(',')[0].trim(), 'slug', `${file}: a legal_templates seed lists slug first`);
      const rest = sql.slice(m.index + m[0].length);
      // Three shapes are committed: `… (slug, …) VALUES (…), (…)`,
      // `… (slug, …) SELECT v.column1, … FROM (VALUES (…), (…)) v`, and
      // `… (slug, …) SELECT 'slug', … WHERE NOT EXISTS (…)`.
      const literal = rest.match(/^\s*SELECT\s+'((?:[^']|'')*)'\s*,/i);
      if (/^\s*VALUES/i.test(rest)) slugs.push(...firstValues(rest.slice(rest.search(/VALUES/i) + 6)));
      else if (literal) slugs.push(literal[1].replace(/''/g, "'"));
      else {
        assert.match(rest, /^\s*SELECT\s+\w+\.column1\s*,/i, `${file}: a SELECT seed takes the slug from column1`);
        slugs.push(...firstValues(rest.slice(rest.search(/\(\s*VALUES/i) + 1).replace(/^\s*VALUES/i, '')));
      }
    }
  }
  return slugs;
}

function inputs() {
  const literals = [...setLiterals(WORKER_SRC), ...setLiterals(FRONTEND_SRC)];
  const words = [...regexWords(WORKER_SRC), ...regexWords(FRONTEND_SRC)].flatMap(spellings);
  const probes = [];
  for (const w of words) {
    probes.push(w, w.toUpperCase(), w[0].toUpperCase() + w.slice(1));
    for (const sep of [' ', '_', '-']) probes.push(`draft${sep}${w}${sep}agreement`, `${w}${sep}v2`, `x${sep}${w}`);
  }
  const edge = ['not_a_template_slug', '', '   ', null, undefined, 'fund_formation', 'Fund Admin Agreement'];
  return { literals, words, all: [...new Set([...literals, ...probes, ...seededSlugs()]), ...edge] };
}

// One input per entity and per branch, with the entity the Worker gives it on
// main. The same wrong edit made to both files fails here.
const PINNED = [
  ['lp_side_letter', 'fund'], // D706 fund set
  ['lpa_initial', 'gp'], // D706 GP set (`_` keeps the `lpa` regex from matching)
  ['capital_call_notice', 'fund'], // D716 fund set
  ['management_fee_invoice', 'gp'], // D716 GP set
  ['territory_licence_fee_invoice', 'holdings'], // D716 Holdings set
  ['safe', 'fund'], // D705
  ['subscription', 'fund'], // D705 wins over the `subscription` regex word
  ['platform_ip_licence_fund_admin', 'holdings'], // D707 Holdings set
  ['partner_msa_v1', 'management'], // D707 Management set
  ['mgmt_company', 'gp'], // inline GP set, no regex word
  ['secondary purchase agreement', 'gp'], // inline GP set, no regex word
  ['fund admin agreement', 'gp'], // GP regex: fund
  ['draft side letter', 'gp'], // GP regex: side letter
  ['fund_formation', 'management'], // `_` is a word character: no regex match
  ['ip_background_schedule', 'holdings'], // inline Holdings set, no regex word
  ['trademark assignment', 'holdings'], // Holdings regex: trademark
  ['brand-ip licence', 'holdings'], // Holdings regex: brand[\s_-]?ip
  ['domain transfer', 'holdings'], // Holdings regex: domain
  ['LPA', 'gp'], // lowercased first
  ['mutual nda', 'management'], // the default
  ['', 'management'],
  [null, 'management'],
];

test('#10423 the inputs come from the code: both files\' sets and regex words, and the SQL seeds', () => {
  const { literals, words, all } = inputs();
  assert.ok(literals.length >= 2 * 60, `both files contribute their set literals (${literals.length})`);
  for (const w of ['lpa', 'ppm', 'subscription', 'side letter', 'spv', 'fund', 'trademark', 'domain', 'brand_ip']) {
    assert.ok(words.includes(w), `regex word ${w} is extracted`);
  }
  const seeded = seededSlugs();
  assert.ok(seeded.length >= 60, `seeded template slugs are read (${seeded.length})`);
  for (const s of ['lp_side_letter', 'platform_ip_licence_fund_admin', 'securities_legend']) {
    assert.ok(seeded.includes(s), `seed slug ${s} is read`);
  }
  assert.ok(all.length >= 250, `inputs: ${all.length}`); // 260 on main 11e08b564e
});

test('#10423 the Worker and the frontend name the same entity for every input, with and without a category', () => {
  const diffs = [];
  let calls = 0;
  for (const input of inputs().all) {
    for (const category of CATEGORIES) {
      const w = workerRoute(input, category);
      const f = frontendRoute(input, category);
      calls++;
      if (w !== f) diffs.push({ input, category, worker: w, frontend: f });
    }
  }
  assert.deepEqual(diffs, [], `${diffs.length} of ${calls} calls differ`);
});

test('#10423 the pinned table: one input per entity and branch routes as the Worker does on main', () => {
  for (const [input, entity] of PINNED) {
    assert.equal(workerRoute(input), entity, `Worker: ${JSON.stringify(input)}`);
    assert.equal(frontendRoute(input), entity, `frontend: ${JSON.stringify(input)}`);
  }
  assert.deepEqual([...new Set(PINNED.map(([, e]) => e))].sort(), ['fund', 'gp', 'holdings', 'management']);
});
