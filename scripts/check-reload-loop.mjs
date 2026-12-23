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
import { RELOAD_CEILING, isMarkedReload, reloadVerdict, typingVerdict, updateVerdict } from './lib/reloadVerdict.mjs';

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
// The budget the verdicts enforce is the app's own, read from source so the two cannot drift.
const BUDGET = Number((readFileSync(join(ROOT, 'frontend/src/lib/pwa.js'), 'utf8').match(/const MAX_SW_RELOADS = (\d+);/) || [])[1]);
const ENTRY = (readFileSync(SHELL, 'utf8').match(/\/assets\/index-[A-Za-z0-9_-]+\.js/) || [])[0];
const SW_SOURCE = readFileSync(ASSETS.get('/sw.js'), 'utf8');
const OLD_VERSION = (SW_SOURCE.match(/const VERSION = '([^']+)';/) || [])[1];
const NEW_VERSION = `${OLD_VERSION}-update-check`;
const NEW_ENTRY = ENTRY && ENTRY.replace(/\.js$/, 'v2.js');
const VERSION_2 = new Map();
if (ENTRY && OLD_VERSION) {
  // Test-only additions, never shipped: version 2's worker answers a version handshake on a MessageChannel,
  // so the check reads which worker controls THIS tab rather than inferring it from origin-wide cache names,
  // and version 2's entry sets a marker before its own code runs, so "the tab runs version 2" means its
  // script executed, not only that its tag is in the HTML. Import declarations are hoisted, so a leading
  // statement keeps the module valid.
  VERSION_2.set('/sw.js', Buffer.from(`${SW_SOURCE.replace(`const VERSION = '${OLD_VERSION}';`, `const VERSION = '${NEW_VERSION}';`)}
self.addEventListener('message', (event) => {
  if (event.data === 'AXAL_VERSION_CHECK' && event.ports && event.ports[0]) event.ports[0].postMessage(VERSION);
});
`));
  VERSION_2.set(NEW_ENTRY, Buffer.concat([Buffer.from('globalThis.__axalV2Executed = true;\n'), readFileSync(ASSETS.get(ENTRY))]));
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

// #10249: every main-frame navigation counts toward the ceiling. A reload is a NEW main-frame document, counted
// when the document is created (an init script, which runs before any of the page's own code), not when it
// finishes parsing, so a document that commits and is replaced before DOMContentLoaded still counts. It is the
// update reload only when that document's own URL carries a positive `__swreload`: a history.replaceState onto
// the marker creates no document, so it cannot pair with some other document (reloadVerdict.mjs).
async function trackDocuments(p) {
  const counts = { navigations: 0, documents: 0, markedDocuments: 0 };
  p.on('framenavigated', (f) => { if (f === p.mainFrame()) counts.navigations += 1; });
  await p.exposeBinding('__axalReloadCheckDocument', ({ frame }, href) => {
    if (frame !== p.mainFrame()) return;
    counts.documents += 1;
    if (isMarkedReload(href)) counts.markedDocuments += 1;
  });
  await p.addInitScript(() => { try { window.__axalReloadCheckDocument(window.location.href); } catch { /* binding gone */ } });
  return counts;
}
const reset = (counts) => { counts.navigations = 0; counts.documents = 0; counts.markedDocuments = 0; };

const failures = [];
if (!Number.isInteger(BUDGET) || BUDGET < 1) failures.push('frontend/src/lib/pwa.js has no `const MAX_SW_RELOADS = <n>;` to read the budget from');
const page = await ctx.newPage();
const storm = await trackDocuments(page);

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
  const oldBuild = await page.evaluate(
    () => document.querySelector('script[type="module"][src*="/assets/index-"]')?.getAttribute('src') ?? null);
  reset(storm);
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
  const { navigations, documents, markedDocuments } = storm;
  console.log(`  ${DISPATCHES} controllerchange events → ${navigations} navigation(s), ${documents} new document(s), `
    + `${markedDocuments} created at __swreload (bound 1..${RELOAD_CEILING})`);

  // 4. And the bound must be readable from where it was stored, not just from a
  //    variable that happened to survive.
  const carried = await page.evaluate(() => ({
    url: window.location.search,
    stored: (() => { try { return sessionStorage.getItem('axal:sw-reload-attempts'); } catch { return null; } })(),
    // Only where sessionStorage refuses a write may the URL marker carry the attempt alone (reloadGuard.js).
    storageWritable: (() => {
      try { sessionStorage.setItem('axal:reload-check-probe', '1'); sessionStorage.removeItem('axal:reload-check-probe'); return true; } catch { return false; }
    })(),
  }));
  failures.push(...reloadVerdict({
    documents, navigations, markedDocuments, stored: carried.stored, url: carried.url, oldBuild, booted,
    storageWritable: carried.storageWritable, budget: BUDGET, dispatches: DISPATCHES,
  }));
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
// Retries only while a navigation replaces the page's context; any other error, a closed target included, is a
// finding, and a state that cannot be read at the end is a failure, never an earlier snapshot reused.
const NAVIGATING = /Execution context was destroyed|Cannot find context with specified id|because of a navigation/i;
async function pageState(p) {
  let last = '';
  for (let attempt = 0; attempt < 10; attempt += 1) {
    try {
      return await p.evaluate(async (asset) => {
        const ctrl = navigator.serviceWorker.controller;
        const controllerVersion = ctrl ? await new Promise((resolve) => {
          const channel = new MessageChannel();
          const timer = setTimeout(() => resolve(null), 2000);
          channel.port1.onmessage = (event) => { clearTimeout(timer); resolve(String(event.data)); };
          ctrl.postMessage('AXAL_VERSION_CHECK', [channel.port2]);
        }) : null;
        return {
          controlled: !!ctrl,
          controllerVersion,
          cacheNames: await caches.keys(),
          build: document.querySelector('script[type="module"][src*="/assets/index-"]')?.getAttribute('src') ?? null,
          booted: !!window.__axalBooted,
          // __axalBooted is set before React mounts (main.jsx); LoginPage's heading (TITLE_ID), rendered on every
          // sign-in step, shows the app actually rendered.
          loginReady: !!document.querySelector('h1#signin-title'),
          newBuildExecuted: globalThis.__axalV2Executed === true,
          assetStatus: await fetch(asset, { cache: 'no-store' }).then((r) => r.status, () => 0),
          url: window.location.search,
          stored: (() => { try { return sessionStorage.getItem('axal:sw-reload-attempts'); } catch { return null; } })(),
          storageWritable: (() => {
            try { sessionStorage.setItem('axal:reload-check-probe', '1'); sessionStorage.removeItem('axal:reload-check-probe'); return true; } catch { return false; }
          })(),
        };
      }, NEW_ENTRY);
    } catch (e) {
      last = String(e).split('\n')[0];
      if (!NAVIGATING.test(last)) return { error: last };
      await p.waitForTimeout(500);
    }
  }
  return { error: `the page kept navigating: ${last}` };
}
if (!ENTRY || !OLD_VERSION) {
  failures.push(`two versions: docs/ has no ${ENTRY ? "`const VERSION = '…'` in sw.js" : 'hashed entry script in index.html'} to change`);
} else {
  const ctx2 = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  await ctx2.route('**/*', (route) => (route.request().url().startsWith(base) ? route.fallback() : route.abort()));
  await ctx2.route('**/api/**', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: '{}' }));
  const tab = await ctx2.newPage();
  const tabCounts = await trackDocuments(tab);
  // An uncaught error once version 2 is being served fails the case: a v2 entry can set both flags and then throw.
  const pageErrors = [];
  tab.on('pageerror', (e) => { if (served === 2) pageErrors.push(String(e && e.message).split('\n')[0].slice(0, 160)); });
  try {
    served = 1;
    // Counted from the very first document, at creation: a first-install reload that lands before control is
    // observed, or that is still loading when the wait ends, is still a reload of a new visitor. Every document
    // beyond the first one, up to the deliberate reload, fails.
    await tab.goto(base + ROUTE, { waitUntil: 'domcontentloaded', timeout: 20000 });
    const firstControlled = await tab.waitForFunction(() => !!navigator.serviceWorker?.controller, null, { timeout: 15000 })
      .then(() => true, () => false);
    if (!firstControlled) throw new Error('two versions: version 1 never took control of the first visit');
    await tab.waitForTimeout(1500);
    const firstVisitNavigations = tabCounts.documents - 1;

    await tab.reload({ waitUntil: 'domcontentloaded', timeout: 20000 });
    await tab.waitForFunction(() => !!window.__axalBooted, null, { timeout: 15000 });
    const before = await pageState(tab);
    if (before.error) throw new Error(`two versions: version 1's state could not be read (${before.error})`);

    served = 2;
    reset(tabCounts);
    await tab.evaluate(() => navigator.serviceWorker.getRegistration().then((registration) => registration.update()));
    const deadline = Date.now() + 20000;
    while (Date.now() < deadline) {
      await settle(tab, 2000);
      const s = await pageState(tab);
      if (!s.error && s.build === NEW_ENTRY && s.booted && s.loginReady && s.controllerVersion === NEW_VERSION) break;
      await tab.waitForTimeout(500);
    }
    await tab.waitForTimeout(1200);
    const state = await pageState(tab);
    if (state.error) throw new Error(`two versions: the final state could not be read (${state.error})`);
    const { navigations, documents, markedDocuments } = tabCounts;
    console.log(`  two versions: ${OLD_VERSION} → ${NEW_VERSION}, ${navigations} navigation(s), ${documents} new `
      + `document(s), ${markedDocuments} created at __swreload, controller answers ${state.controllerVersion}, tab on ${state.build}`);
    failures.push(...updateVerdict({
      firstVisitNavigations, preStored: before.stored, controlled: state.controlled, controllerVersion: state.controllerVersion,
      cacheNames: state.cacheNames, oldVersion: OLD_VERSION, newVersion: NEW_VERSION, build: state.build, newBuild: NEW_ENTRY,
      oldBuild: before.build, booted: state.booted, newBuildExecuted: state.newBuildExecuted, loginReady: state.loginReady,
      pageErrors, assetStatus: state.assetStatus, documents, navigations, markedDocuments, stored: state.stored, url: state.url,
      storageWritable: state.storageWritable, budget: BUDGET,
    }).map((f) => `two versions: ${f}`));
  } catch (e) {
    failures.push(String(e).split('\n')[0].slice(0, 160));
  }
  await tab.close();
  await ctx2.close();
}

// 6. #10249: the same real update, with typing in a field. The tab must stay on version 1's page, text intact,
//    after version 2's worker takes control, and reload once the field is empty again.
if (ENTRY && OLD_VERSION) {
  const ctx3 = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  await ctx3.route('**/*', (route) => (route.request().url().startsWith(base) ? route.fallback() : route.abort()));
  await ctx3.route('**/api/**', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: '{}' }));
  const tab = await ctx3.newPage();
  const counts = await trackDocuments(tab);
  const typed = 'typing@example.test';
  try {
    served = 1;
    await tab.goto(`${base}${ROUTE}?step=link`, { waitUntil: 'domcontentloaded', timeout: 20000 });
    await tab.waitForFunction(() => !!navigator.serviceWorker?.controller, null, { timeout: 15000 });
    await tab.reload({ waitUntil: 'domcontentloaded', timeout: 20000 });
    await tab.waitForFunction(() => !!window.__axalBooted, null, { timeout: 15000 });
    const field = tab.locator('input[type="email"]').first();
    await field.waitFor({ state: 'visible', timeout: 15000 });
    await field.click();
    await tab.keyboard.type(typed);

    served = 2;
    reset(counts);
    await tab.evaluate(() => navigator.serviceWorker.getRegistration().then((registration) => registration.update()));
    let held = await pageState(tab);
    for (const deadline = Date.now() + 20000; Date.now() < deadline && held.controllerVersion !== NEW_VERSION;) {
      await tab.waitForTimeout(500);
      held = await pageState(tab);
    }
    // Longer than two of whenIdle's 2-second polls, so a guard that gives up after one is caught.
    await tab.waitForTimeout(5000);
    const documentsWhileTyping = counts.documents;
    const valueWhileTyping = await field.inputValue({ timeout: 2000 }).catch(() => null);

    reset(counts);
    await field.fill('', { timeout: 2000 }).catch(() => { /* the field is gone: the verdict below says why */ });
    for (const deadline = Date.now() + 15000; Date.now() < deadline && counts.documents === 0;) await tab.waitForTimeout(250);
    await settle(tab, 5000);
    const after = await pageState(tab);
    console.log(`  typing: ${documentsWhileTyping} new document(s) while the field held text, ${counts.documents} once it was empty, `
      + `tab on ${after.build ?? after.error}`);
    failures.push(...typingVerdict({
      typed, controllerWhileTyping: held.controllerVersion, newVersion: NEW_VERSION, documentsWhileTyping, valueWhileTyping,
      documentsAfter: counts.documents, markedAfter: counts.markedDocuments, buildAfter: after.build, newBuild: NEW_ENTRY,
    }).map((f) => `typing: ${f}`));
  } catch (e) {
    failures.push(`typing: ${String(e).split('\n')[0].slice(0, 160)}`);
  }
  await tab.close();
  await ctx3.close();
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
  + 'a tab moves onto a real second version, and typing in a field holds that reload until it is gone.');
