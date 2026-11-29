/**
 * D9171 (#9171) — every page Eadwyn links to, and every upgrade CTA it shows, is a mounted route.
 *
 * The question banks (Worker and frontend), `stateMachine.ts`'s `paywallCtas` and `writeRouter.ts`'s
 * saved-to links and upgrade link are read with D2319's syntax-aware collector
 * (`_redirectLinks_2319.mjs`, `keep: () => true`), which also follows a bank's `block()`/`lab()`
 * factory into its `page_target`. Each path, without its query or hash, must match a `path="…"` in
 * `App.jsx` or `frontend/src/routes/`. The `*` catch-all (NotFoundPage) is not a match.
 *
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/eadwyn_link_targets_9171.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { retiredNavigationLinks } from './_redirectLinks_2319.mjs';
import { readRoutesSource } from './_routesSource.mjs';

const ROOT = resolve(new URL('../../', import.meta.url).pathname);
const read = (p) => readFileSync(join(ROOT, p), 'utf8');
const list = (dir, re) => readdirSync(join(ROOT, dir)).filter((f) => re.test(f)).map((f) => `${dir}/${f}`);

export const SOURCES = [
  ...list('cloudflare-worker/src/services/advisor/banks', /\.ts$/),
  ...list('frontend/src/lib/advisor/banks', /\.js$/),
  'cloudflare-worker/src/services/advisor/stateMachine.ts',
  'cloudflare-worker/src/services/advisor/writeRouter.ts',
];

/**
 * Every route pattern the app mounts, as a RegExp. Excluded: the `*` catch-all (NotFoundPage), and a
 * route whose first segment is a bare parameter, which is the influencer handle's `/:at` and
 * `/:at/:channel` (`routes/influencerHandle.jsx`). Those match any one- or two-segment path, so they
 * would pass a dead target as an influencer's page; the issue names `/:at` as the catch-all to ignore.
 */
export function routeMatchers(src = readRoutesSource(ROOT)) {
  const paths = [...new Set([...src.matchAll(/\bpath="([^"]+)"/g)].map((m) => m[1]))]
    .filter((p) => p !== '*' && p.startsWith('/') && !/^\/:/.test(p));
  return paths.map((p) => ({ path: p, test: (target) => routeMatches(p, target) }));
}

const PARAM = /^:[A-Za-z_]\w*$/;

/**
 * Whether a route pattern takes a path, segment by segment: a `:param` segment takes any one non-empty segment, a
 * trailing `/*` takes the pattern's own path and anything under it, every other segment must be equal, and the path
 * may end in one extra slash (`/raise/` is `/raise`). Compared segment-wise rather than compiled into a RegExp from
 * the route source (Semgrep's `detect-non-literal-regexp`; the repo's practice in `fills_registry.test.ts`).
 */
export function routeMatches(pattern, path) {
  const wild = pattern.endsWith('/*');
  const want = (wild ? pattern.slice(0, -2) : pattern).split('/');
  let got = path.split('/');
  if (!wild && got.length === want.length + 1 && got[got.length - 1] === '') got = got.slice(0, -1);
  if (wild ? got.length < want.length : got.length !== want.length) return false;
  return want.every((w, i) => (PARAM.test(w) ? got[i] !== '' : w === got[i]));
}
const bare = (p) => p.split(/[?#]/)[0];
export const mounted = (matchers, p) => matchers.some((m) => m.test(bare(p)));

/** The links one file shows: the collector's navigation fields, plus the upgrade paths it hands out. */
export function linksOf(file, src = read(file)) {
  const links = retiredNavigationLinks(src, file, { worker: file.startsWith('cloudflare-worker/'), keep: () => true }).map((r) => r.path);
  // `upgrade_link: '…'` and `upgradePath = '…'` are not navigation fields the collector reads.
  for (const m of src.matchAll(/\b(?:upgrade_link|upgradePath)\s*[:=]\s*'([^']+)'/g)) links.push(m[1]);
  return [...new Set(links)];
}

test('the collector reads each source and finds its links', () => {
  // A source with no links would make the route check below pass on nothing.
  const per = Object.fromEntries(SOURCES.map((f) => [f, linksOf(f)]));
  assert.ok(SOURCES.length >= 7, SOURCES.join(', '));
  // The fit_* banks carry no page target (their questions open nothing); every other source does.
  for (const [f, links] of Object.entries(per)) {
    if (/page_target|page_url|upgrade_link|upgradePath/.test(read(f))) assert.ok(links.length > 0, `${f}: names a target the collector did not find`);
  }
  assert.ok(per['cloudflare-worker/src/services/advisor/stateMachine.ts'].includes('/pricing'), 'the paywall CTA default');
  assert.ok(per['cloudflare-worker/src/services/advisor/writeRouter.ts'].includes('/pricing'), 'the investor upgrade link');
  assert.ok(per['cloudflare-worker/src/services/advisor/banks/investor.ts'].includes('/deals'), 'block() targets are followed');
});

test('every Eadwyn page target and upgrade path is a mounted route, not the 404 catch-all', () => {
  // Mutation checked: one bank's '/deals' put back to '/deal-flow', and paywallCtas' default back to
  // '/billing/upgrade' → each is named here.
  const matchers = routeMatchers();
  assert.ok(matchers.length > 300, `route table read (${matchers.length})`);
  const missing = SOURCES.flatMap((f) => linksOf(f).filter((p) => !mounted(matchers, p)).map((p) => `${f}: ${p}`));
  assert.deepEqual(missing, []);
});

test('the matcher: params and splats match, the catch-all and unknown paths do not', () => {
  const m = routeMatchers('<Route path="/raise/:slug" /><Route path="/account/builder/*" /><Route path="*" />');
  assert.equal(mounted(m, '/raise/legal-engine'), true);
  assert.equal(mounted(m, '/raise/legal-engine?x=1#a'), true, 'query and hash are not part of the route');
  assert.equal(mounted(m, '/raise/legal-engine/'), true, 'one trailing slash is the same path');
  assert.equal(mounted(m, '/account/builder/a/b'), true);
  assert.equal(mounted(m, '/raise'), false);
  assert.equal(mounted(m, '/raise/'), false, 'a parameter takes one non-empty segment');
  assert.equal(mounted(m, '/billing/upgrade'), false, 'only the catch-all would take it');
  const handle = routeMatchers('<Route path="/:at" /><Route path="/:at/:channel" /><Route path="/deals" /><Route path="/" />');
  assert.equal(mounted(handle, '/deal-flow'), false, 'an influencer handle route is not a match for a dead target');
  assert.equal(mounted(handle, '/deals'), true);
  assert.equal(mounted(handle, '/deals/legal-engine'), false, 'a route without /* does not take a deeper path');
  assert.equal(mounted(handle, '/'), true, 'the home route takes /');
});

test('the nine dead targets the issue names are gone from Eadwyn', () => {
  const dead = ['/legal/incorporation', '/capital/fundraise', '/cofounder-match', '/legal/compliance', '/network/advisors', '/investor-profile', '/deal-flow', '/billing/upgrade', '/billing/investor-upgrade'];
  const found = SOURCES.flatMap((f) => linksOf(f).filter((p) => dead.includes(bare(p))).map((p) => `${f}: ${p}`));
  assert.deepEqual(found, []);
});
