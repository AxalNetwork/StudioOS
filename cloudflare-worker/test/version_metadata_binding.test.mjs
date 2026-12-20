/**
 * D10485 (#10485): the `studioos` Worker carries the `[version_metadata]` binding `CF_VERSION_METADATA` in the
 * top-level table and in `[env.production]` (an environment does not inherit bindings), so
 * `GET /api/public/version` can answer a `version_id` on both production hosts; `main` stays the Worker entry.
 *
 *   node --test cloudflare-worker/test/version_metadata_binding.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const PATH = fileURLToPath(new URL('../../wrangler.toml', import.meta.url));
const REAL = readFileSync(PATH, 'utf8');
const BINDING = 'CF_VERSION_METADATA';
const MAIN = 'cloudflare-worker/src/index.ts';

/**
 * The key/value lines of each TOML table, by header (`''` for the root). A plain
 * `[x]` header and an array-of-tables `[[x]]` header both start a table; only the
 * keys that sit directly under a header belong to it.
 */
export function tables(text) {
  const out = new Map([['', []]]);
  let current = '';
  for (const raw of text.split('\n')) {
    const line = raw.replace(/\s+#.*$/, '').trim();
    if (!line || line.startsWith('#')) continue;
    const header = line.match(/^\[\[?\s*([^\]]+?)\s*\]\]?$/);
    if (header) { current = header[1]; if (!out.has(current)) out.set(current, []); continue; }
    out.get(current).push(line);
  }
  return out;
}

/** The string value of `key` in one table, or null. */
export function valueIn(text, table, key) {
  for (const line of tables(text).get(table) ?? []) {
    const m = line.match(/^([\w-]+)\s*=\s*"([^"]*)"$/);
    if (m && m[1] === key) return m[2];
  }
  return null;
}

test('the top-level table and [env.production] each bind version metadata as CF_VERSION_METADATA', () => {
  assert.equal(valueIn(REAL, 'version_metadata', 'binding'), BINDING, 'top-level [version_metadata] is missing or misnamed');
  assert.equal(valueIn(REAL, 'env.production.version_metadata', 'binding'), BINDING, '[env.production.version_metadata] is missing or misnamed; an environment does not inherit bindings');
});

test('the Worker entry is unchanged', () => {
  assert.equal(valueIn(REAL, '', 'main'), MAIN);
  assert.equal(valueIn(REAL, '', 'name'), 'studioos');
  assert.equal(valueIn(REAL, 'env.production', 'name'), 'studioos');
});

test('the reader tells a table apart from a key of the same name elsewhere', () => {
  const only = (s) => valueIn(s, 'env.production.version_metadata', 'binding');
  assert.equal(only('[version_metadata]\nbinding = "CF_VERSION_METADATA"\n[env.production]\nname = "studioos"\n'), null, 'top-level only');
  assert.equal(only('[env.production.version_metadata]\nbinding = "OTHER"\n'), 'OTHER');
  assert.equal(only('[env.production]\n# [env.production.version_metadata]\nbinding = "CF_VERSION_METADATA"\n'), null, 'a commented header is no table');
  assert.equal(valueIn('[version_metadata] # the id\nbinding = "CF_VERSION_METADATA" # bound\n', 'version_metadata', 'binding'), BINDING, 'trailing comments');
});

test('Wrangler itself resolves the binding for production and the top level', async () => {
  let wrangler = null;
  try { wrangler = await import('wrangler'); } catch { /* asserted below */ }
  assert.ok(wrangler, 'cloudflare-worker/node_modules/wrangler is missing: run `npm ci` in cloudflare-worker/; this is the wrangler that deploys');
  const read = (env) => wrangler.unstable_readConfig({ config: PATH, ...(env ? { env } : {}) }, { hideWarnings: true });
  assert.equal(read('production').version_metadata?.binding, BINDING);
  assert.equal(read().version_metadata?.binding, BINDING);
});
