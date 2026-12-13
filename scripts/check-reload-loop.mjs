#!/usr/bin/env node
/**
 * A recovery reload is bounded, or it is a reload loop — MEASURED in a browser
 * rather than read out of the source.
 *
 * WHY THIS EXISTS. `frontend/test/chunk_reload_loop.test.mjs` reads the source
 * as text: it can see that a bound is written down, not that the bound holds.
 * That is exactly the gap the service-worker reload lived in. Its guard was
 *
 *     let _reloadingForUpdate = false;
 *
 * inside the registration closure, with a comment claiming it "guard[s] against
 * any reload loop with a one-shot flag". A source-reading test sees a flag being
 * checked and set, and passes. What it cannot see is that the flag dies with the
 * document, so every reload re-arms it: the bound was one reload PER PAGE LOAD,
 * which bounds no loop at all. Only counting actual navigations catches that.
 *
 * WHAT IT DOES. Serves the built `docs/`, lets the real service worker install
 * and take control, then dispatches `controllerchange` at the page repeatedly —
 * which is what `sw.js` produces for real, since it calls `skipWaiting()` on
 * every install and `clients.claim()` on activate, and `claim()` fires
 * `controllerchange` on a page that already has a controller. Then it counts how
 * many times the main frame actually navigated.
 *
 * #10249: the count is held from BOTH sides (`scripts/lib/reloadVerdict.mjs`). At most the ceiling, and at
 * least one: zero navigations used to pass, so a build whose update listener was removed or never armed
 * was reported healthy. A page that never sets `__axalBooted` fails too. Then a REAL second version: the
 * same server switches to docs/ with a changed `sw.js` VERSION and a renamed entry script, a fresh tab asks
 * its registration for an update, and the tab must end controlled by version 2, running version 2's
 * build, within the same bound — and a first visit must not be reloaded at all.
 *
 * The event is dispatched synthetically because `ServiceWorkerContainer` is an
 * `EventTarget` and the app's listener is an ordinary `addEventListener` on it.
 * That tests the app's handler, which is where the defect was — not the
 * browser's worker lifecycle, which is not ours to test.
 *
 * WHAT IT DOES NOT DO. It cannot reproduce Safari, and the bug was only ever
 * seen there. Chromium proves the BOUND; whether Safari's worker lifecycle is
 * what fires `controllerchange` repeatedly is a separate question, answered from
 * a real browser. A green run here means "the app stops reloading", not "Safari
 * is fixed".
 *
 * Not in `test:guards`: it needs a Chromium, and a check that cannot run must
 * not report success. `ci.yml` job `visual` runs it on every PR's own build with
 * the pinned browser (`PW_CHROMIUM_PATH`, #9038, D9038); there, with `CI` set, a
 * missing Playwright, a browser that does not launch or a service worker that
 * never takes control exits 1 instead of SKIPPED (`scripts/lib/browserCheck.mjs`).
 *
 *     npm run build && node scripts/check-reload-loop.mjs
 */
import http from 'node:http';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join, extname, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { browserPlan, inCI, launchFailure } from './lib/browserCheck.mjs';
import { RELOAD_CEILING, reloadVerdict, updateVerdict } from './lib/reloadVerdict.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DOCS = join(ROOT, 'docs');

let chromium = null;
try {
  ({ chromium } = await import(join(ROOT, 'frontend/node_modules/@playwright/test/index.mjs')));
} catch { /* reported by browserPlan below */ }
// #9038: PW_CHROMIUM_PATH first (ci.yml job `visual`), then the sandbox's pin; in CI nothing here may skip.
const plan = browserPlan({ env: process.env, exists: existsSync, playwright: !!chromium, name: 'check-reload-loop' });
if (plan.action !== 'run') {
  (plan.action === 'fail' ? console.error : console.log)(plan.message);
  process.exit(plan.action === 'fail' ? 1 : 0);
}
const EXECUTABLE = plan.executablePath;

if (!existsSync(join(DOCS, 'index.html'))) {
  console.error('check-reload-loop: docs/ has no index.html — run `npm run build` first.');
  process.exit(1);
}

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.woff2': 'font/woff2', '.ico': 'image/x-icon', '.map': 'application/json',
  '.webmanifest': 'application/manifest+json' };

/** Allowlist of real files, so a request is a lookup and never a path to walk. */
function indexDocs() {
  const files = new Map();
  const walk = (dir, prefix) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) walk(join(dir, entry.name), `${prefix}${entry.name}/`);
      else files.set(`${prefix}${entry.name}`, join(dir, entry.name));
    }
  };
  walk(DOCS, '/');
  return files;
}
const ASSETS = indexDocs();
const SHELL = ASSETS.get('/index.html');

function fileFor(rawUrl) {
  let requested;
  try { requested = decodeURIComponent(rawUrl.split('?')[0]); } catch { return { path: '/index.html', file: SHELL }; }
  for (const path of [requested, `${requested.replace(/\/$/, '')}/index.html`]) {
    if (ASSETS.has(path) || VERSION_2.has(path)) return { path, file: ASSETS.get(path) };
  }
  // #10249: a hashed asset that does not exist is a 404, as in production, so "the new asset returns 200"
  // means something in the two-version case.
  if (requested.startsWith('/assets/')) return null;
  return { path: '/index.html', file: SHELL };
}

// #10249: version 2 is docs/ with a changed `sw.js` VERSION and the entry script renamed (every page that
// names it rewritten), so the tab can be shown to pick up a real second build. `served` switches it on.
const ENTRY = (readFileSync(SHELL, 'utf8').match(/\/assets\/index-[A-Za-z0-9_-]+\.js/) || [])[0];
const SW_SOURCE = readFileSync(ASSETS.get('/sw.js'), 'utf8');
const OLD_VERSION = (SW_SOURCE.match(/const VERSION = '([^']+)';/) || [])[1];
const NEW_VERSION = `${OLD_VERSION}-update-check`;
const NEW_ENTRY = ENTRY && ENTRY.replace(/\.js$/, 'v2.js');
const VERSION_2 = new Map();
if (ENTRY && OLD_VERSION) {
  VERSION_2.set('/sw.js', Buffer.from(SW_SOURCE.replace(`const VERSION = '${OLD_VERSION}';`, `const VERSION = '${NEW_VERSION}';`)));
  VERSION_2.set(NEW_ENTRY, readFileSync(ASSETS.get(ENTRY)));
  for (const [path, file] of ASSETS) {
    if (!path.endsWith('.html')) continue;
    const html = readFileSync(file, 'utf8');
    if (html.includes(ENTRY)) VERSION_2.set(path, Buffer.from(html.split(ENTRY).join(NEW_ENTRY)));
  }
}
let served = 1;

const server = http.createServer((req, res) => {
  const found = fileFor(req.url);
  if (!found) { res.writeHead(404, { 'content-type': 'text/plain' }); res.end('not found'); return; }
  const body = served === 2 && VERSION_2.has(found.path) ? VERSION_2.get(found.path) : (found.file && readFileSync(found.file));
  if (!body) { res.writeHead(404, { 'content-type': 'text/plain' }); res.end('not found'); return; }
  const headers = { 'content-type': MIME[extname(found.path)] || 'application/octet-stream' };
  // The worker script must be servable at the root scope, which it is: `/sw.js`
  // is a real file in docs/ and resolves through the allowlist above.
  res.writeHead(200, headers);
  res.end(body);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;

// 127.0.0.1 rather than `localhost` ON PURPOSE: `sw.js` short-circuits its whole
// fetch handler on a host matching /localhost|replit/, and this check wants the
// worker behaving as it does in production. A loopback address is still a secure
// context, so registration works.

const browser = await chromium.launch(EXECUTABLE ? { executablePath: EXECUTABLE } : {}).catch((error) => {
  const { message, code } = launchFailure('check-reload-loop', error);
  console.error(message);
  server.close();
  process.exit(code);
});
const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
await ctx.route('**/*', (route) =>
  (route.request().url().startsWith(base) ? route.fallback() : route.abort()));
await ctx.route('**/api/**', (route) => route.fulfill({
  status: 200, contentType: 'application/json', body: '{}',
}));

const failures = [];
const page = await ctx.newPage();
let navigations = 0;
page.on('framenavigated', (f) => { if (f === page.mainFrame()) navigations += 1; });

const ROUTE = '/login/';
try {
  // 1. First load installs the worker. `clients.claim()` gives this page a
  //    controller, but the app's listener is NOT armed on this load — it is
  //    gated on a controller existing at script-evaluation time, which is
  //    correct: a brand-new visitor must not be reloaded.
  await page.goto(base + ROUTE, { waitUntil: 'domcontentloaded', timeout: 20000 });
  await page.waitForFunction(() => !!navigator.serviceWorker, null, { timeout: 10000 });
  const controlled = await page.waitForFunction(
    () => !!navigator.serviceWorker.controller, null, { timeout: 15000 },
  ).then(() => true).catch(() => false);

  if (!controlled) {
    // #9038: in CI the check either measures the bound or fails; a skip there would report success unmeasured.
    const ci = inCI(process.env);
    (ci ? console.error : console.log)(`check-reload-loop: ${ci ? 'FAILED' : 'SKIPPED'} — the service worker never took control here.`);
    await browser.close(); server.close(); process.exit(ci ? 1 : 0);
  }

  // 2. Reload so the page boots WITH a controller and arms the listener.
  await page.reload({ waitUntil: 'domcontentloaded', timeout: 20000 });
  // #10249: a page that never boots never armed the listener, so it is a failure, not a pass.
  const booted = await page.waitForFunction(() => !!window.__axalBooted, null, { timeout: 15000 })
    .then(() => true, () => false);

  // 3. Drive the cycle. Each dispatch is one `clients.claim()` worth of signal.
  //    A bounded handler reloads at most its budget and then ignores the rest;
  //    an unbounded one reloads on every single dispatch, because each reload
  //    hands the next document a fresh flag.
  const DISPATCHES = 6;
  navigations = 0;
  for (let i = 0; i < DISPATCHES; i += 1) {
    await page.evaluate(() => {
      navigator.serviceWorker.dispatchEvent(new Event('controllerchange'));
    }).catch(() => { /* a navigation mid-evaluate is the very thing being counted */ });
    await page.waitForTimeout(700);
  }
  await page.waitForTimeout(1200);

  // The budget is 1 (`MAX_SW_RELOADS` in `lib/pwa.js`), and a reload can land as
  // more than one `framenavigated` on some paths, so the assertion is that the
  // page SETTLES — not an exact count. Six dispatches producing six navigations
  // is the loop; six producing one or two is the bound doing its job. #10249:
  // and at least one — zero means the update reload never happened at all.
  console.log(`  ${DISPATCHES} controllerchange events → ${navigations} navigation(s) (bound 1..${RELOAD_CEILING})`);

  // 4. And the bound must be readable from where it was stored, not just from a
  //    variable that happened to survive.
  const carried = await page.evaluate(() => ({
    url: window.location.search,
    stored: (() => { try { return sessionStorage.getItem('axal:sw-reload-attempts'); } catch { return null; } })(),
  }));
  failures.push(...reloadVerdict({ navigations, stored: carried.stored, url: carried.url, booted, dispatches: DISPATCHES }));
} catch (e) {
  failures.push(String(e).split('\n')[0].slice(0, 160));
}

// 5. #10249: a real second version. A fresh tab visits version 1 and is not reloaded while its worker
//    installs; it reloads once so the listener arms, then the server switches to version 2 and the tab asks
//    its registration for an update. Version 2's worker installs, activates and claims the tab, and the
//    tab must reload onto version 2's build within the same bound.
async function settle(p, ms) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try { await p.waitForLoadState('domcontentloaded', { timeout: 2000 }); return; } catch { /* still navigating */ }
  }
}
async function pageState(p) {
  for (let attempt = 0; attempt < 10; attempt += 1) {
    try {
      return await p.evaluate(async (asset) => ({
        controlled: !!navigator.serviceWorker.controller,
        cacheNames: await caches.keys(),
        build: document.querySelector('script[type="module"][src*="/assets/index-"]')?.getAttribute('src') ?? null,
        assetStatus: await fetch(asset, { cache: 'no-store' }).then((r) => r.status, () => 0),
        url: window.location.search,
        stored: (() => { try { return sessionStorage.getItem('axal:sw-reload-attempts'); } catch { return null; } })(),
      }), NEW_ENTRY);
    } catch { await p.waitForTimeout(500); /* a navigation replaced the context; read the new one */ }
  }
  return null;
}
if (!ENTRY || !OLD_VERSION) {
  failures.push(`two versions: docs/ has no ${ENTRY ? "`const VERSION = '…'` in sw.js" : 'hashed entry script in index.html'} to change`);
} else {
  const ctx2 = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  await ctx2.route('**/*', (route) => (route.request().url().startsWith(base) ? route.fallback() : route.abort()));
  await ctx2.route('**/api/**', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: '{}' }));
  const tab = await ctx2.newPage();
  let tabNavigations = 0;
  tab.on('framenavigated', (f) => { if (f === tab.mainFrame()) tabNavigations += 1; });
  try {
    served = 1;
    await tab.goto(base + ROUTE, { waitUntil: 'domcontentloaded', timeout: 20000 });
    const firstControlled = await tab.waitForFunction(() => !!navigator.serviceWorker?.controller, null, { timeout: 15000 })
      .then(() => true, () => false);
    if (!firstControlled) throw new Error('two versions: version 1 never took control of the first visit');
    tabNavigations = 0;
    await tab.waitForTimeout(1500);
    const firstVisitNavigations = tabNavigations;

    await tab.reload({ waitUntil: 'domcontentloaded', timeout: 20000 });
    await tab.waitForFunction(() => !!window.__axalBooted, null, { timeout: 15000 });
    // No typing step: `whenIdle` defers the update reload only while a recording runs
    // (lib/captureGuard.js), not while someone types, so there is no typing-idle behaviour to assert (#10249).

    served = 2;
    tabNavigations = 0;
    await tab.evaluate(() => navigator.serviceWorker.getRegistration().then((registration) => registration.update()));
    const deadline = Date.now() + 20000;
    let state = null;
    while (Date.now() < deadline) {
      await settle(tab, 2000);
      state = await pageState(tab);
      if (state && state.build === NEW_ENTRY && state.cacheNames.includes(`studioos-precache-${NEW_VERSION}`)) break;
      await tab.waitForTimeout(500);
    }
    await tab.waitForTimeout(1200);
    state = (await pageState(tab)) || state || {};
    const navigationsAfterUpdate = tabNavigations;
    console.log(`  two versions: ${OLD_VERSION} → ${NEW_VERSION}, ${navigationsAfterUpdate} navigation(s), `
      + `tab on ${state.build}`);
    failures.push(...updateVerdict({
      firstVisitNavigations, controlled: !!state.controlled, cacheNames: state.cacheNames || [],
      oldVersion: OLD_VERSION, newVersion: NEW_VERSION, build: state.build ?? null, newBuild: NEW_ENTRY,
      assetStatus: state.assetStatus ?? 0, navigations: navigationsAfterUpdate, stored: state.stored ?? null, url: state.url ?? '',
    }).map((f) => `two versions: ${f}`));
  } catch (e) {
    failures.push(String(e).split('\n')[0].slice(0, 160));
  }
  await tab.close();
  await ctx2.close();
}

await page.close();
await ctx.close();
await browser.close();
server.close();

if (failures.length) {
  console.error(`\ncheck-reload-loop: ${failures.length} failure(s).\n`);
  for (const f of failures) console.error(`  ✗ ${f}`);
  process.exit(1);
}
console.log('✓ check-reload-loop: a service-worker controllerchange storm reloads once within its bound, '
  + 'and a tab moves onto a real second version.');
