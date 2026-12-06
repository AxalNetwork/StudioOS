/**
 * D9168 (#9168): the /og/ link-preview cards leave the assets binding with a
 * one-day Cache-Control from `frontend/public/_headers`, the only place that
 * reaches them (they are not in `run_worker_first`). The rule cannot see
 * `?v=`, so it must not be `immutable`, and no other rule may set
 * Cache-Control on the shell or the cards, or the values would be joined.
 *
 * Run: node --test frontend/test/og_cache_9168.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '../..');
const read = (p) => readFileSync(path.join(ROOT, p), 'utf8');

/** `_headers` as [{ pattern, set: Map(lower-name → value) }], comments dropped. */
function parseHeaders(text) {
  const rules = [];
  let cur = null;
  for (const raw of text.split('\n')) {
    if (/^\s*#/.test(raw) || !raw.trim()) continue;
    if (!/^\s/.test(raw)) { cur = { pattern: raw.trim(), set: new Map() }; rules.push(cur); continue; }
    const line = raw.trim();
    const at = line.indexOf(':');
    if (cur && !line.startsWith('!') && at > 0) cur.set.set(line.slice(0, at).trim().toLowerCase(), line.slice(at + 1).trim());
  }
  return rules;
}

const rules = parseHeaders(read('frontend/public/_headers'));

test('/og/* cards are cached for one day, not immutable', () => {
  const og = rules.filter((r) => r.pattern === '/og/*' && r.set.has('cache-control'));
  assert.equal(og.length, 1, 'expected exactly one /og/* rule setting Cache-Control');
  const v = og[0].set.get('cache-control');
  assert.match(v, /^public, max-age=86400$/);
  assert.doesNotMatch(v, /immutable/, 'a _headers rule cannot see ?v=, so an OG card must not be immutable');
});

test('no other rule sets Cache-Control, so the shell keeps max-age=0 and the values are never joined', () => {
  for (const r of rules) {
    if (r.pattern === '/og/*') continue;
    assert.ok(!r.set.has('cache-control'), `${r.pattern} sets Cache-Control; the shell HTML must keep the binding's max-age=0`);
  }
});

test('the cards the rule covers are static files the assets binding serves', () => {
  const cards = readdirSync(path.join(ROOT, 'frontend/public/og')).filter((f) => f.endsWith('.png'));
  assert.ok(cards.includes('home.png') && cards.length > 3, 'frontend/public/og no longer holds the cards');
  const wrangler = read('wrangler.toml');
  const first = /run_worker_first\s*=\s*\[([\s\S]*?)\]/.exec(wrangler);
  assert.ok(first, 'wrangler.toml has no run_worker_first list');
  assert.doesNotMatch(first[1], /["']\/og/, '/og/ is answered by the Worker now; set the header there instead (D9168)');
});
