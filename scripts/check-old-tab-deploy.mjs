#!/usr/bin/env node
/**
 * D10494 (#10494): a tab opened before a deploy still works after it, and one opened on a new build still works after
 * production returns to the previous build. MEASURED: a real tab stays open while the served files change under it.
 *
 *     npm run build && node scripts/check-old-tab-deploy.mjs
 *     node scripts/check-old-tab-deploy.mjs --a <docs of build A> --b <docs of build B>
 *
 * `check-spa-live.mjs` fetches the previous build's chunks by URL and `check-reload-loop.mjs` counts reloads on one
 * build. Neither keeps a tab open across a change of build, so the retention window and the recovery reload were only
 * ever tested apart.
 *
 * Generation A is `docs/` (or `--a`). Generation B is `--b`, or A with every JavaScript and CSS file under `/assets/`
 * renamed and every reference rewritten, so an old name answers 404 as it does after a real deploy. If a route's
 * chunk has the same name in both, nothing would be measured, so that exits 1.
 *
 * Service workers are blocked: their update is #10249's, and their cache could answer for a missing chunk here.
 *
 * A check that cannot run must not report success: in CI a missing browser exits 1 (`scripts/lib/browserCheck.mjs`).
 */
import http from 'node:http';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { browserPlan, launchFailure } from './lib/browserCheck.mjs';

const NAME = 'check-old-tab-deploy';
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** The four cases. `from` is the build the tab opened on, `to` the one served when it moves on. */
export const CASES = Object.freeze([
  { id: 'deploy-retained', from: 'A', to: 'B', retained: true },
  { id: 'deploy-not-retained', from: 'A', to: 'B', retained: false },
  { id: 'reversal-retained', from: 'B', to: 'A', retained: true },
  { id: 'reversal-not-retained', from: 'B', to: 'A', retained: false },
].map(Object.freeze));

/** Where the tab opens, and the lazy routes it then opens by clicking a link. */
export const START = Object.freeze({ path: '/contact', heading: 'Tell us what you need.', field: '#ax-contact-name' });
export const ROUTES = Object.freeze([
  Object.freeze({ path: '/articles', heading: /^Articles/ }),
  Object.freeze({ path: '/directory', heading: /\S/ }),
]);

/** What happens today to text typed before the tab moves on. A change either way fails, so this line is updated. */
export const KNOWN_INPUT_OUTCOME = Object.freeze({ outcome: 'discarded', issue: 10494 });

/** The stale-chunk budget and its storage key, read from `main.jsx` so this check cannot drift from it. */
export function recoveryBudget(source) {
  const max = Number((source.match(/const MAX_CHUNK_RELOADS = (\d+);/) || [])[1]);
  const key = (source.match(/const CHUNK_KEY = '([^']+)';/) || [])[1];
  return Number.isInteger(max) && max > 0 && key ? { max, key } : null;
}

/** Generation B from A: every JS and CSS asset renamed, and every reference to one rewritten. */
export function renamedGeneration(files) {
  const names = new Map();
  for (const path of files.keys()) {
    const m = /^\/assets\/([^/]+)\.(js|css)$/.exec(path);
    if (m) names.set(`${m[1]}.${m[2]}`, `${m[1]}-gen2.${m[2]}`);
  }
  const out = new Map();
  for (const [path, body] of files) {
    const at = path.startsWith('/assets/') ? `/assets/${names.get(path.slice(8)) ?? path.slice(8)}` : path;
    out.set(at, /\.(?:js|css|html)$/.test(path)
      ? Buffer.from(body.toString('utf8').replace(/[\w.~$-]+\.(?:js|css)\b/g, (name) => names.get(name) ?? name))
      : body);
  }
  return out;
}

/** What is served after the change: `to`, plus the other build's assets when they were retained. */
export function servedTree(to, from, retained) {
  if (!retained) return to;
  const out = new Map(to);
  for (const [path, body] of from) if (path.startsWith('/assets/') && !out.has(path)) out.set(path, body);
  return out;
}

/** The findings of one route opened in one case; empty when it behaved. Pure. */
export function routeVerdict({ retained, first, budget, seen }) {
  const out = [];
  if (seen.error) return [seen.error];
  if (!seen.rendered) out.push(`the page did not render (heading ${JSON.stringify(seen.heading)})`);
  if (seen.pageBuild !== (retained ? seen.fromBuild : seen.toBuild)) out.push(`the tab runs ${seen.pageBuild}, not the ${retained ? 'build it opened on' : 'build now served'}`);
  // Retained: the old tab just carries on. Not retained: one recovery, on the first missing chunk only.
  if (retained || !first) {
    if (seen.documents !== 0) out.push(`the tab reloaded ${seen.documents} time(s); it should not reload`);
    if (!seen.chunks.length) out.push('no JavaScript was loaded, so the route was not a lazy one');
    for (const c of seen.chunks) {
      if (c.status !== 200 || !/^(?:text|application)\/javascript\b/.test(c.type) || !(c.bytes > 0)) out.push(`${c.path} answered ${c.status} ${c.type || 'no type'}, ${c.bytes} bytes`);
    }
    return out;
  }
  if (!seen.chunks.some((c) => c.status === 404)) out.push('no chunk was missing, so no recovery was measured');
  if (seen.documents < 1) out.push('the tab never reloaded onto the build now served');
  if (seen.documents > budget.max) out.push(`the tab reloaded ${seen.documents} times; the bound is ${budget.max}`);
  if (seen.documentsLater !== seen.documents) out.push('the tab was still reloading after the page rendered');
  // RouteErrorBoundary is a second layer and would hide a broken first one, so main.jsx's own attempt must be on record.
  if (!(parseInt(seen.attempts ?? '', 10) >= 1)) out.push('the stale-chunk handler in main.jsx recorded no attempt; something else recovered the tab');
  return out;
}

/** What became of typed text. */
export function inputOutcome({ asked, value, typed }) {
  if (asked) return 'asked';
  return value === typed ? 'survived' : 'discarded';
}

/** The run passes only when every case ran on every route and none has a finding. */
export function finalVerdict(results) {
  const failures = [];
  for (const c of CASES) {
    for (const r of ROUTES) {
      const hit = results.find((x) => x.id === c.id && x.path === r.path);
      if (!hit) failures.push(`${c.id} ${r.path}: did not run`);
      else failures.push(...hit.findings.map((f) => `${c.id} ${r.path}: ${f}`));
    }
    if (c.retained) continue;
    const input = results.find((x) => x.id === c.id && x.path === 'input');
    if (!input) failures.push(`${c.id} typed text: did not run`);
    else if (input.outcome !== KNOWN_INPUT_OUTCOME.outcome) failures.push(`${c.id} typed text: ${input.outcome}; #${KNOWN_INPUT_OUTCOME.issue} records ${KNOWN_INPUT_OUTCOME.outcome}. Update KNOWN_INPUT_OUTCOME and say so there`);
  }
  return failures;
}

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json' };

function readTree(dir) {
  const files = new Map();
  const walk = (at, prefix) => {
    for (const e of readdirSync(at, { withFileTypes: true })) {
      if (e.isDirectory()) walk(join(at, e.name), `${prefix}${e.name}/`);
      else files.set(`${prefix}${e.name}`, readFileSync(join(at, e.name)));
    }
  };
  walk(dir, '/');
  return files;
}
const entryOf = (tree) => (tree.get('/index.html')?.toString('utf8').match(/\/assets\/index-[\w-]+\.js/) || [])[0] ?? null;

async function main(argv) {
  const flag = (name) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined; };
  let chromium = null;
  try { ({ chromium } = await import(join(ROOT, 'frontend/node_modules/@playwright/test/index.mjs'))); } catch { /* browserPlan reports it */ }
  const plan = browserPlan({ env: process.env, exists: existsSync, playwright: !!chromium, name: NAME });
  if (plan.action !== 'run') {
    (plan.action === 'fail' ? console.error : console.log)(plan.message);
    return plan.action === 'fail' ? 1 : 0;
  }
  const fail = (line) => { console.error(`${NAME}: FAILED — ${line}`); return 1; };
  const budget = recoveryBudget(readFileSync(join(ROOT, 'frontend/src/main.jsx'), 'utf8'));
  if (!budget) return fail('frontend/src/main.jsx has no MAX_CHUNK_RELOADS and CHUNK_KEY to read the bound from.');
  const dirA = resolve(flag('--a') ?? join(ROOT, 'docs'));
  if (!existsSync(join(dirA, 'index.html'))) return fail(`${dirA} has no index.html. Run \`npm run build\` first.`);
  const A = readTree(dirA);
  const B = flag('--b') ? readTree(resolve(flag('--b'))) : renamedGeneration(A);
  const trees = { A, B };
  if (!entryOf(A) || !entryOf(B) || entryOf(A) === entryOf(B)) return fail(`the two builds have the same entry script (${entryOf(A)}).`);

  let served = A;
  const server = http.createServer((req, res) => {
    let path = '/';
    try { path = decodeURIComponent(req.url.split('?')[0]); } catch { /* the shell answers */ }
    let hit = [path, `${path.replace(/\/$/, '')}/index.html`].find((p) => served.has(p));
    // A hashed asset that does not exist is a 404, as in production; any other path is the SPA's shell.
    if (!hit && path.startsWith('/assets/')) { res.writeHead(404, { 'content-type': 'text/plain' }); res.end('not found'); return; }
    hit ??= '/index.html';
    res.writeHead(200, { 'content-type': MIME[extname(hit)] || 'application/octet-stream', 'cache-control': 'no-store' });
    res.end(served.get(hit));
  });
  await new Promise((r) => { server.listen(0, '127.0.0.1', r); });
  const base = `http://127.0.0.1:${server.address().port}`;
  let browser;
  try { browser = await chromium.launch(plan.executablePath ? { executablePath: plan.executablePath } : {}); } catch (error) {
    server.close();
    const { message, code } = launchFailure(NAME, error);
    console.error(message);
    return code;
  }

  /** One tab in its own profile, opened on START; `work` drives it. */
  async function withTab(work) {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, serviceWorkers: 'block' });
    try {
      await ctx.route('**/*', (route) => (route.request().url().startsWith(base) ? route.fallback() : route.abort()));
      await ctx.route('**/api/**', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: '{}' }));
      const page = await ctx.newPage();
      const tab = { page, documents: 0, asked: false, responses: [] };
      // A reload is a new main-frame document, counted when it is created. Requests are not reloads: the error
      // boundary's reload can replace main.jsx's before it commits, which is two requests and one document.
      await page.exposeBinding('__axalOldTabDocument', ({ frame }) => { if (frame === page.mainFrame()) tab.documents += 1; });
      await page.addInitScript(() => { try { window.__axalOldTabDocument(); } catch { /* binding gone */ } });
      page.on('response', (r) => { if (/^\/assets\/.+\.js$/.test(new URL(r.url()).pathname)) tab.responses.push(r); });
      page.on('dialog', (d) => { tab.asked = true; d.accept().catch(() => {}); });
      await page.goto(base + START.path, { waitUntil: 'domcontentloaded', timeout: 20000 });
      await page.getByRole('heading', { level: 1, name: START.heading }).waitFor({ timeout: 15000 });
      await page.waitForLoadState('networkidle', { timeout: 15000 });
      return await work(tab);
    } finally { await ctx.close(); }
  }
  const heading = (page) => page.evaluate(() => document.querySelector('h1')?.textContent?.trim() ?? '').catch(() => '');
  const build = (page) => page.evaluate(() => document.querySelector('script[type="module"][src*="/assets/index-"]')?.getAttribute('src') ?? null);
  const click = (page, path) => page.locator(`a[href="${path}"]:visible`).first().click({ timeout: 8000 });

  /** Click through to a route and say what the tab did. */
  async function open(tab, route, from, to) {
    const { page } = tab;
    tab.documents = 0; tab.responses = [];
    const before = await heading(page);
    try {
      await click(page, route.path);
      let now = '';
      const end = Date.now() + 15000;
      while (Date.now() < end) {
        now = await heading(page);
        if (now && now !== before && route.heading.test(now) && new URL(page.url()).pathname.startsWith(route.path)) break;
        await page.waitForTimeout(100);
      }
      const rendered = now !== before && route.heading.test(now) && new URL(page.url()).pathname.startsWith(route.path);
      const documents = tab.documents;
      await page.waitForTimeout(1500);
      const chunks = await Promise.all(tab.responses.map(async (r) => ({ path: new URL(r.url()).pathname, status: r.status(),
        type: r.headers()['content-type'] ?? '', bytes: await r.body().then((b) => b.length, () => 0) })));
      return { rendered, heading: now, documents, documentsLater: tab.documents, chunks, fromBuild: entryOf(from), toBuild: entryOf(to),
        pageBuild: await build(page), attempts: await page.evaluate((k) => sessionStorage.getItem(k), budget.key) };
    } catch (e) { return { error: String(e).split('\n')[0].slice(0, 200), documents: tab.documents, chunks: [] }; }
  }

  const results = [];
  try {
    // Which chunks each route loads in each build, read from an ordinary visit. A shared name would measure nothing.
    const chunksOf = {};
    for (const [id, tree] of Object.entries(trees)) {
      served = tree;
      chunksOf[id] = await withTab(async (tab) => {
        const out = {};
        for (const route of ROUTES) {
          const seen = await open(tab, route, tree, tree);
          const wrong = routeVerdict({ retained: true, first: true, budget, seen });
          if (wrong.length) throw new Error(`build ${id} alone, ${route.path}: ${wrong.join('; ')}`);
          out[route.path] = seen.chunks.map((c) => c.path);
        }
        return out;
      });
    }
    for (const [id, other] of [['A', B], ['B', A]]) {
      for (const route of ROUTES) {
        if (chunksOf[id][route.path].every((p) => other.has(p))) throw new Error(`every chunk of ${route.path} in build ${id} has the same name in the other build, so nothing would be measured`);
      }
    }
    for (const c of CASES) {
      const from = trees[c.from]; const to = trees[c.to];
      served = from;
      await withTab(async (tab) => {
        served = servedTree(to, from, c.retained);
        for (const [i, route] of ROUTES.entries()) {
          const seen = await open(tab, route, from, to);
          const findings = routeVerdict({ retained: c.retained, first: i === 0, budget, seen });
          results.push({ id: c.id, path: route.path, findings });
          console.log(`  ${findings.length ? '✗' : '✓'} ${c.id} ${route.path}: ${seen.documents} reload(s), ${seen.chunks.filter((x) => x.status === 200).length} chunk(s) loaded, ${seen.chunks.filter((x) => x.status === 404).length} missing`);
        }
      });
      // Typed text: enter it, move on, come back with Back. The retained cases are the comparison, not a verdict.
      served = from;
      await withTab(async (tab) => {
        const typed = 'Typed before the deploy';
        await tab.page.fill(START.field, typed);
        served = servedTree(to, from, c.retained);
        const seen = await open(tab, ROUTES[0], from, to);
        if (seen.error || !seen.rendered) throw new Error(`${c.id} typed text: ${seen.error ?? 'the route did not render'}`);
        await tab.page.goBack({ timeout: 10000 });
        const field = tab.page.locator(START.field);
        await field.waitFor({ timeout: 15000 });
        const outcome = inputOutcome({ asked: tab.asked, value: await field.inputValue(), typed });
        results.push({ id: c.id, path: 'input', outcome });
        console.log(`  · ${c.id} typed text: ${outcome}`);
      });
    }
  } catch (e) {
    console.error(`${NAME}: FAILED — ${String(e?.message ?? e).split('\n')[0]}`);
    return 1;
  } finally { await browser.close(); server.close(); }

  const failures = finalVerdict(results);
  for (const f of failures) console.error(`  ✗ ${f}`);
  if (failures.length) return fail(`${failures.length} finding(s).`);
  console.log(`✓ ${NAME}: ${CASES.length} cases on ${ROUTES.length} routes; a missing chunk costs at most ${budget.max} reloads. Typed text is ${KNOWN_INPUT_OUTCOME.outcome} (#${KNOWN_INPUT_OUTCOME.issue}).`);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exit(await main(process.argv.slice(2)));
