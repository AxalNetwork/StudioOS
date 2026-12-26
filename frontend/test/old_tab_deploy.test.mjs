/**
 * D10494 (#10494): what `scripts/check-old-tab-deploy.mjs` must keep doing. The browser run itself is CI's `visual` job;
 * this holds its cases, its verdicts and the rule that it cannot pass in CI without a browser.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { CASES, KNOWN_INPUT_OUTCOME, ROUTES, finalVerdict, inputOutcome, recoveryBudget, renamedGeneration, routeVerdict, servedTree }
  from '../../scripts/check-old-tab-deploy.mjs';

const SCRIPT = fileURLToPath(new URL('../../scripts/check-old-tab-deploy.mjs', import.meta.url));
const main = readFileSync(new URL('../src/main.jsx', import.meta.url), 'utf8');
const js = (path, over = {}) => ({ path, status: 200, type: 'text/javascript', bytes: 10, ...over });
const missing = { path: '/assets/x.js', status: 404, type: 'text/plain', bytes: 9 };
const budget = { max: 2, key: 'k' };
const stayed = { rendered: true, heading: 'Articles', documents: 0, documentsLater: 0, chunks: [js('/assets/x.js')], fromBuild: '/a', toBuild: '/b', pageBuild: '/a', attempts: null };
const recovered = { ...stayed, documents: 1, documentsLater: 1, chunks: [missing, js('/assets/y.js')], pageBuild: '/b', attempts: '1@/a' };
const kept = (seen) => routeVerdict({ retained: true, first: true, budget, seen: { ...stayed, ...seen } });
const gone = (seen, first = true) => routeVerdict({ retained: false, first, budget, seen: { ...recovered, ...seen } });

test('it covers a deploy and its reversal, each with and without the other build’s assets', () => {
  assert.deepEqual(CASES.map((c) => `${c.from}>${c.to} ${c.retained}`), ['A>B true', 'A>B false', 'B>A true', 'B>A false']);
  assert.equal(new Set(CASES.map((c) => c.id)).size, 4);
  assert.ok(ROUTES.length >= 2);
});

test('a case, a route or the typed-text reading that did not run fails the whole check', () => {
  const all = CASES.flatMap((c) => [...ROUTES.map((r) => ({ id: c.id, path: r.path, findings: [] })), { id: c.id, path: 'input', outcome: KNOWN_INPUT_OUTCOME.outcome }]);
  assert.deepEqual(finalVerdict(all), []);
  for (const [i, one] of all.entries()) {
    const verdict = finalVerdict(all.filter((_, at) => at !== i));
    const needed = one.path !== 'input' || !CASES.find((c) => c.id === one.id).retained;
    assert.equal(verdict.length, needed ? 1 : 0, `${one.id} ${one.path}`);
  }
  assert.match(finalVerdict(all.map((x) => (x.path === 'input' ? { ...x, outcome: 'survived' } : x)))[0], /typed text: survived/);
  assert.deepEqual(finalVerdict([{ ...all[0], findings: ['broken'] }, ...all.slice(1)]), [`${CASES[0].id} ${ROUTES[0].path}: broken`]);
});

test('with the old assets kept, the old tab opens the route on its own build with no reload', () => {
  assert.deepEqual(kept({}), []);
  for (const [seen, says] of [[{ documents: 1 }, /reloaded 1/], [{ pageBuild: '/b' }, /build it opened on/], [{ rendered: false }, /did not render/],
    [{ chunks: [] }, /not a lazy one/], [{ chunks: [js('/x', { type: 'text/html' })] }, /text\/html/], [{ chunks: [js('/x', { bytes: 0 })] }, /0 bytes/], [{ chunks: [js('/x', { status: 500 })] }, /answered 500/],
    [{ chunks: [missing] }, /404/], [{ error: 'click timed out' }, /timed out/]]) {
    assert.equal(kept(seen).length, 1, JSON.stringify(seen)); assert.match(kept(seen)[0], says);
  }
});

test('without them, the tab recovers onto the served build once, within the bound, through main.jsx', () => {
  assert.deepEqual(gone({}), []);
  assert.deepEqual(gone({ documents: 2, documentsLater: 2 }), []);
  for (const [seen, says] of [[{ documents: 3, documentsLater: 3 }, /bound is 2/], [{ documents: 0, documentsLater: 0 }, /never reloaded/],
    [{ documentsLater: 2 }, /still reloading/], [{ pageBuild: '/a' }, /build now served/], [{ chunks: [js('/y')] }, /no chunk was missing/],
    [{ attempts: null }, /main\.jsx recorded no attempt/]]) {
    assert.equal(gone(seen).length, 1, JSON.stringify(seen)); assert.match(gone(seen)[0], says);
  }
  // The second route is opened on the build now served, so it must not reload again.
  assert.match(gone({ chunks: [js('/y')] }, false)[0], /should not reload/);
  assert.deepEqual(gone({ documents: 0, documentsLater: 0, chunks: [js('/y')] }, false), []);
});

test('a second build shares no JavaScript or CSS name with the first, and still points at its own files', () => {
  const a = new Map(Object.entries({ '/index.html': '<script src="/assets/index-A.js"></script>', '/assets/index-A.js': 'import("./Lazy-B.js");"assets/s-C.css"',
    '/assets/Lazy-B.js': '1', '/assets/s-C.css': 'a{}', '/assets/p.png': 'x', '/sw.js': 'keep' }).map(([k, v]) => [k, Buffer.from(v)]));
  const b = renamedGeneration(a);
  assert.deepEqual([...b.keys()], ['/index.html', '/assets/index-A-gen2.js', '/assets/Lazy-B-gen2.js', '/assets/s-C-gen2.css', '/assets/p.png', '/sw.js']);
  assert.equal(b.get('/index.html').toString(), '<script src="/assets/index-A-gen2.js"></script>');
  assert.equal(b.get('/assets/index-A-gen2.js').toString(), 'import("./Lazy-B-gen2.js");"assets/s-C-gen2.css"');
  assert.equal(servedTree(b, a, false), b);
  const both = servedTree(b, a, true);
  assert.ok(both.has('/assets/Lazy-B.js') && both.has('/assets/Lazy-B-gen2.js'));
  assert.equal(both.get('/index.html'), b.get('/index.html'));
  // A name both builds use is served from the build now live.
  const same = servedTree(new Map([['/assets/p.png', 'new']]), new Map([['/assets/p.png', 'old']]), true);
  assert.equal(same.get('/assets/p.png'), 'new');
});

test('the bound is main.jsx’s own, and typed text is read as survived, asked or discarded', () => {
  assert.deepEqual(recoveryBudget(main), { max: 2, key: 'axal:chunk-reload-attempts' });
  assert.equal(recoveryBudget('nothing here'), null);
  assert.equal(inputOutcome({ asked: false, value: 'x', typed: 'x' }), 'survived');
  assert.equal(inputOutcome({ asked: false, value: '', typed: 'x' }), 'discarded');
  assert.equal(inputOutcome({ asked: false, value: 'something else', typed: 'x' }), 'discarded');
  assert.equal(inputOutcome({ asked: true, value: '', typed: 'x' }), 'asked');
});

test('in CI it exits 1 when no browser can run, never "skipped"', () => {
  const run = spawnSync(process.execPath, [SCRIPT], { encoding: 'utf8', env: { ...process.env, CI: 'true', PW_CHROMIUM_PATH: '/nonexistent/chromium' } });
  assert.equal(run.status, 1, run.stdout + run.stderr);
  assert.match(run.stderr, /FAILED/);
  assert.doesNotMatch(run.stdout, /✓/);
});
