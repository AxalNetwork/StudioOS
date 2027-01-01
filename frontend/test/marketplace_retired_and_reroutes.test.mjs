import assert from 'node:assert/strict';
import test from 'node:test';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve(process.cwd());
const read = (p) => readFileSync(resolve(root, p), 'utf8');
// Several assertions below say a dead path must not appear. The comments that
// explain WHY it is dead necessarily name it, so those checks read code only.
const code = (p) => read(p)
  .replace(/\/\*[\s\S]*?\*\//g, ' ')
  .replace(/^\s*\/\/.*$/gm, ' ');

// documentation/architecture/DECISIONS.md D11.

test('/marketplace redirects to a surface that works, and its page is gone', () => {
  const app = read('frontend/src/App.jsx');
  // #2338: `/services` itself only forwards now, so `/marketplace` goes where
  // `/services` goes, in one hop: a founder's marketplace tab, else the
  // partner's Offers · Catalog.
  assert.doesNotMatch(app, /path="\/marketplace" element=\{<MarketplaceRedirect role=\{user\?\.role\} founderTab="services" to="\/offers\/catalog" \/>\}/);
  assert.doesNotMatch(app, /\bMarketplacePage\b(?!.*Founder)/);
  assert.equal(existsSync(resolve(root, 'frontend/src/pages/MarketplacePage.jsx')), false);
  // FounderMarketplacePage is a different, working page and must survive.
  assert.ok(existsSync(resolve(root, 'frontend/src/pages/FounderMarketplacePage.jsx')));
  assert.doesNotMatch(read('frontend/src/sidebarConfig.js'), /to: '\/marketplace'/);
});

test('no client method calls the unmounted /marketplace prefix', () => {
  // /networkfx/marketplace/* is a different, mounted prefix — scope to the bare one.
  assert.doesNotMatch(code('frontend/src/lib/api.js'), /request\([`']\/marketplace\//);
});

// The repairs. Each of these was a client pointing at a path the worker never
// mounted while the worker served the same operation elsewhere — deleting them
// would have removed a working feature rather than fixing a broken one.
test('document generation is gone: the worker never wrote a document from it (D758)', () => {
  const api = read('frontend/src/lib/api.js');
  assert.doesNotMatch(code('frontend/src/lib/api.js'), /\/legal\/documents\/generate/);
  // Every key the generate route accepted was a contract type, so it always
  // answered 409; D758 deletes the route and the client method together.
  assert.doesNotMatch(api, /generateDocument/);
  assert.doesNotMatch(api, /\/legal\/templates\/\$\{[^}]*\}\/generate/);
  assert.doesNotMatch(code('frontend/src/pages/LegalPage.jsx'), /genForm/);
});

test('#11286: no screen or route is left for a marketplace Stripe status that was a constant', () => {
  const api = code('frontend/src/lib/api.js');
  for (const m of ['getMyStripeStatus', 'startStripeOnboarding', 'refreshStripeStatus']) {
    assert.doesNotMatch(api, new RegExp(`\\b${m}\\b`), `${m} is back`);
  }
  assert.doesNotMatch(code('cloudflare-worker/src/routes/needs.ts'), /providers\/me\/stripe|stripe_connect_not_configured/);
  assert.doesNotMatch(code('frontend/src/pages/ServiceCatalogPage.jsx'), /Stripe/);
});

test('#11286: every /api call the app makes has a Worker route, and the three that had none are gone', () => {
  assert.deepEqual(JSON.parse(read('scripts/api-drift-baseline.json')).missing_route, []);
  assert.doesNotMatch(code('frontend/src/lib/api.js'), /\/legal\/spinout|\/dashboard\/stats|\/votes\/leaderboard/);
  const page = code('frontend/src/pages/ProjectDetail.jsx');
  assert.doesNotMatch(page, /spinout\b.*onClick|onClick=\{spinout\}|Spin Out/);
  assert.match(page, /onClick=\{incorporate\}/, 'Incorporate beside it stays');
});

test('the drift ledger shrank again', () => {
  const baseline = JSON.parse(read('scripts/api-drift-baseline.json'));
  assert.doesNotMatch(baseline.missing_route.join('\n'), /\/api\/marketplace\//);
  assert.ok(baseline.missing_route.length <= 23,
    `ledger should be at most 23 entries, found ${baseline.missing_route.length}`);
});
