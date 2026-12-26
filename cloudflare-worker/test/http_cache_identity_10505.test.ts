/**
 * D10505 (#10505): every `jsonWithEtag` call names its class here. A signed-in read passes a
 * policy no shared cache may store, and a new call fails until it is classified.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/http_cache_identity_10505.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const SRC = fileURLToPath(new URL('../src/', import.meta.url));

/** `file · handler path · policy` → who the answer is for. */
const CLASSES: Record<string, 'public' | 'member'> = {
  "routes/public.ts · get '/plans-and-packs' · PLANS_CACHE_CONTROL": 'public',
  "routes/settings.ts · get '/explainers' · MEMBER_SETTINGS_CACHE": 'member',
  "routes/settings.ts · get '/appearance' · MEMBER_SETTINGS_CACHE": 'member',
};

/** The last argument of the call that opens at `at`, by bracket depth, strings skipped. */
function lastArgument(text: string, at: number): string {
  let depth = 0, from = at, quote = '';
  for (let i = at; i < text.length; i += 1) {
    const ch = text[i];
    if (quote) { if (ch === '\\') i += 1; else if (ch === quote) quote = ''; continue; }
    if (ch === "'" || ch === '"' || ch === '`') { quote = ch; continue; }
    if ('([{'.includes(ch)) { depth += 1; if (depth === 1) from = i + 1; }
    else if (')]}'.includes(ch)) { depth -= 1; if (depth === 0) return text.slice(from, i).replace(/,\s*$/, '').trim(); }
    else if (ch === ',' && depth === 1 && text.slice(i + 1).trimStart()[0] !== ')') from = i + 1;
  }
  throw new Error('unclosed call');
}

export function etagSites(file: string, text: string): Array<{ site: string; policy: string }> {
  return [...text.matchAll(/(?<!function )\bjsonWithEtag\s*\(/g)].map((m) => {
    const arg = lastArgument(text, m.index + m[0].length - 1);
    const handler = [...text.slice(0, m.index).matchAll(/\.(get|post|put|patch|delete|all)\(\s*('[^']*'|"[^"]*")/g)].at(-1);
    const named = /^[A-Z_][A-Z0-9_]*$/.test(arg) ? new RegExp(`const ${arg}\\s*=\\s*(['"])(.*?)\\1`).exec(text)?.[2] : /^(['"])(.*)\1$/.exec(arg)?.[2];
    return { site: `${file} · ${handler?.[1]} ${handler?.[2]} · ${arg}`, policy: named ?? '' };
  });
}

/** A shared cache may keep an answer unless its policy says `private` or `no-store`. */
export const sharedMayStore = (policy: string): boolean => {
  const parts = policy.toLowerCase().split(',').map((p) => p.trim());
  return !(parts.includes('private') || parts.includes('no-store')) || parts.includes('public') || parts.some((p) => p.startsWith('s-maxage'));
};

const files = readdirSync(SRC, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.ts'));
const sites = files.flatMap((f) => { const t = readFileSync(SRC + f, 'utf8'); return t.includes('jsonWithEtag') ? etagSites(f, t) : []; });

test('every jsonWithEtag call is classified, and none in the table is gone', () => {
  assert.deepEqual(sites.map((s) => s.site).sort(), Object.keys(CLASSES).sort());
  assert.equal(files.filter((f) => /\bjsonWithEtag\s+as\b/.test(readFileSync(SRC + f, 'utf8'))).length, 0, 'an alias would hide a call');
});

test('a signed-in answer is never one a shared cache may store', () => {
  for (const { site, policy } of sites) {
    assert.ok(policy, `${site}: the policy is a text this test can read`);
    assert.equal(sharedMayStore(policy), CLASSES[site] === 'public', `${site}: ${policy}`);
  }
});

test('the reader sees a call however it is written, and a policy that lets a shared cache in', () => {
  const text = `const OPEN = 'public, max-age=5';\nr.get('/a', async (c) => jsonWithEtag(c, { a: [1, ')'] }, OPEN));\nr.post("/b", (c) => jsonWithEtag(\n c, body(c, 1),\n 'private, no-cache',\n));`;
  assert.deepEqual(etagSites('x.ts', text), [
    { site: "x.ts · get '/a' · OPEN", policy: 'public, max-age=5' },
    { site: `x.ts · post "/b" · 'private, no-cache'`, policy: 'private, no-cache' },
  ]);
  for (const p of ['public, max-age=5', 'max-age=5', 'no-cache', 'private, s-maxage=5', '']) assert.equal(sharedMayStore(p), true, p);
  for (const p of ['private, no-cache', 'no-store', 'Private, max-age=5']) assert.equal(sharedMayStore(p), false, p);
});
