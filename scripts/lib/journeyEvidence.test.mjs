/** D10667 (#10667): what the journey evidence record counts, what it does not, and what it recommends. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { BROWSER, CASES, buildRecord, filesOf, indexProblems, judge, renderRecord } from './journeyEvidence.mjs';
import { resultOf } from './journeyReporter.mjs';
import { browserRuns, importedBy, productOf } from '../journey-evidence.mjs';

const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
const INDEX = JSON.parse(read('documentation/operations/JOURNEY_EVIDENCE.json'));
const CAND = { commit: 'c'.repeat(40), tested: 'd'.repeat(40), product: 'p1' };
const cell = { tests: [{ file: 'a.test.ts', title: 'one' }] };
const run = (x = {}) => ({ file: 'a.test.ts', title: 'one', result: 'passed', tier: 'local', product: 'p1', commit: 'd'.repeat(40), attempt: 1,
  event: 'manual', environment: 'Node', finished_at: '2026-12-22T10:00:00.000Z', ...x });

test('the index on main is sound: ten journeys, three cases each, and 27 local, two preview and one human case', () => {
  assert.deepEqual(indexProblems(INDEX), []);
  assert.ok(filesOf(INDEX).length > 20);
});

test('the index is refused when a journey, a case, a field or a tier is missing', () => {
  const broken = (edit) => { const i = structuredClone(INDEX); edit(i); return indexProblems(i).join('\n'); };
  assert.match(broken((i) => i.journeys.pop()), /not the ten/);
  assert.match(broken((i) => { delete i.journeys[0].cases.withdrawn; }), /investor-shortlist withdrawn: no entry/);
  assert.match(broken((i) => { i.journeys[0].cases.missing = { tests: [] }; }), /names no test and no gap/);
  assert.match(broken((i) => { delete i.journeys[1].cost; }), /competitor-comparison: no cost/);
  assert.match(broken((i) => { delete i.journeys[1].defects; }), /defects must be a list/);
  assert.match(broken((i) => { i.isolation[21].tier = 'local'; }), /28 local cases, not 27[\s\S]*1 preview cases, not 2/);
});

test('only a finished pass on this candidate counts', () => {
  const s = (r, tier) => judge(cell, r ? [r] : [], CAND, tier).status;
  assert.equal(s(run()), 'pass');
  assert.equal(s(null), 'missing');
  for (const result of ['failed', 'cancelled', 'skipped']) assert.equal(s(run({ result })), result);
  assert.equal(s(run({ result: 'something new' })), 'missing', 'a word it does not know is not a pass');
  assert.equal(s(run({ product: 'p0' })), 'stale');
  assert.equal(judge(cell, [run({ product: null })], { ...CAND, product: null }).status, 'stale', 'an uncommitted build matches nothing');
  assert.equal(s(run(), 'preview'), 'wrong tier');
  assert.equal(s(run({ tier: 'preview' }), 'preview'), 'unauthorised');
  assert.equal(s(run({ tier: 'preview', authorisation: '#1' }), 'preview'), 'pass');
});

test('the newest run decides, and a stale one never replaces a run on this candidate', () => {
  const late = '2026-12-22T11:00:00.000Z';
  assert.equal(judge(cell, [run(), run({ result: 'failed', finished_at: late, attempt: 2 })], CAND).status, 'failed');
  const retried = judge(cell, [run({ result: 'failed' }), run({ finished_at: late, attempt: 2 })], CAND);
  assert.deepEqual([retried.status, retried.runs[0].attempt], ['pass', 2]);
  assert.equal(judge(cell, [run({ result: 'failed' }), run({ product: 'p0', finished_at: late })], CAND).status, 'failed');
});

test('a case is as good as its worst test, a gap keeps it at part, and an unclear title proves nothing', () => {
  const two = { tests: [...cell.tests, { file: 'a.test.ts', title: 'two' }] };
  assert.equal(judge(two, [run()], CAND).status, 'missing');
  assert.equal(judge(two, [run(), run({ title: 'two', result: 'skipped' })], CAND).status, 'skipped');
  assert.equal(judge({ ...cell, gap: 'x' }, [run()], CAND).status, 'part');
  assert.equal(judge({ ...cell, gap: 'x' }, [run({ result: 'failed' })], CAND).status, 'failed');
  assert.equal(judge({ gap: 'x' }, [run()], CAND).status, 'none');
  const short = { tests: [{ file: 'a.test.ts', title: 'one: …' }] };
  assert.equal(judge(short, [run({ title: 'one: a' })], CAND).status, 'pass');
  assert.equal(judge(short, [run({ title: 'one: a' }), run({ title: 'one: b' })], CAND).status, 'missing');
});

/** An index with nothing open, and a passing run for each test it names. */
function ready() {
  const index = structuredClone(INDEX);
  const plain = (c, i) => { delete c.gap; c.tests = [{ file: 'a.test.ts', title: `t${i}` }]; };
  let n = 0;
  for (const j of index.journeys) { j.waits_on = []; j.defects = []; for (const k of CASES) plain(j.cases[k], n++); for (const k of BROWSER) plain(j.browser[k], n++); }
  for (const t of index.isolation) plain(t, n++);
  for (const b of Object.keys(index.browsers)) index.browsers[b] = true;
  index.release = { approvals: [], rollback_owner: 'A named person', recovery: { evidence: 'A restore on this candidate.' } };
  const tier = new Map(index.isolation.map((t) => [t.tests[0].title, t.tier]));
  const runs = Array.from({ length: n }, (_, i) => run({ title: `t${i}`, tier: tier.get(`t${i}`) ?? 'local', authorisation: 'recorded' }));
  const served = ['axal.vc', 'app.axal.vc'].map((host) => ({ host, sha: 'e'.repeat(40), version_id: 'v1', product: 'p0' }));
  return { index, runs, served, candidate: { ...CAND }, at: '2026-12-22T12:00:00.000Z' };
}

test('it says continue only when nothing at all is open, and each open thing alone is a hold', () => {
  const choose = (edit = () => {}) => { const r = ready(); edit(r); const x = buildRecord(r).recommendation; return [x.choice, x.reasons.length, x.executed]; };
  assert.deepEqual(choose(), ['continue', 0, false]);
  const holds = {
    'a missing run': (r) => r.runs.shift(),
    'an isolation case': (r) => r.runs.pop(),
    'a gap': (r) => { r.index.journeys[0].cases.expected.gap = 'x'; },
    'work it waits on': (r) => { r.index.journeys[0].waits_on = [1]; },
    'an untested browser': (r) => { r.index.browsers.WebKit = false; },
    'an unread host': (r) => { r.served[1] = { host: 'app.axal.vc', error: 'not reached' }; },
    'two versions': (r) => { r.served[1].version_id = 'v2'; },
    'no recovery evidence': (r) => { r.index.release.recovery = { evidence: null, gap: 'none' }; },
    'an approval': (r) => { r.index.release.approvals = ['one']; },
    'no rollback owner': (r) => { r.index.release.rollback_owner = null; },
    'a failure before release': (r) => { r.runs.at(-1).result = 'failed'; },
  };
  for (const [name, edit] of Object.entries(holds)) assert.equal(choose(edit)[0], 'hold', name);
  assert.equal(choose((r) => { r.index.journeys[0].defects = ['x']; })[0], 'hold', 'a defect');
  const flawed = ready();
  flawed.index.journeys[0].defects = ['x'];
  assert.ok(buildRecord(flawed).recommendation.reasons.includes('1 unresolved defect.'), 'and it is named as one');
  assert.equal(choose((r) => { r.candidate.product = null; })[0], 'hold', 'an uncommitted build');
});

test('it says revert only when what people are being served has failed', () => {
  const r = ready();
  r.runs[0].result = 'failed';
  for (const s of r.served) s.product = 'p1';
  assert.equal(buildRecord(r).recommendation.choice, 'revert');
  r.runs[0].result = 'cancelled';
  assert.equal(buildRecord(r).recommendation.choice, 'hold', 'an unfinished run is not a failure');
});

test('the page names each journey, its open gaps, both hosts and the recommendation', () => {
  const page = renderRecord(buildRecord({ index: INDEX, runs: [], candidate: CAND, at: '2026-12-22T12:00:00.000Z' }));
  assert.match(page, /\*\*Recommendation: hold\.\*\*/);
  for (const j of INDEX.journeys) assert.ok(page.includes(`### ${j.title}`), j.title);
  assert.match(page, /\| axal\.vc \| not read \|[\s\S]*\| app\.axal\.vc \| not read \|/);
  assert.match(page, /There is no board pack on main/);
  assert.doesNotMatch(page, /undefined|\[object|null/);
  assert.match(page, /\| Runway \| Did not run \|/);
});

test('a skipped, todo or cancelled test is never written as a pass', () => {
  assert.equal(resultOf('test:pass', {}), 'passed');
  assert.equal(resultOf('test:pass', { skip: true }), 'skipped');
  assert.equal(resultOf('test:pass', { todo: '' }), 'skipped');
  assert.equal(resultOf('test:fail', { details: { error: { failureType: 'testCodeFailure' } } }), 'failed');
  assert.equal(resultOf('test:fail', { details: { error: { failureType: 'cancelledByParent' } } }), 'cancelled');
  const spec = (title, ...statuses) => ({ title, file: 'x.spec.mjs', tests: [{ results: statuses.map((status, retry) => ({ status, retry })) }] });
  const got = browserRuns({ suites: [{ specs: [spec('a', 'timedOut', 'passed')], suites: [{ specs: [spec('b', 'interrupted'), spec('c')] }] }] }, 'dir');
  assert.deepEqual(got.map((r) => [r.file, r.title, r.result, r.attempt]),
    [['dir/x.spec.mjs', 'a', 'failed', 1], ['dir/x.spec.mjs', 'a', 'passed', 2], ['dir/x.spec.mjs', 'b', 'cancelled', 1], ['dir/x.spec.mjs', 'c', 'skipped', 1]]);
  // On this record's first run every browser check failed because no browser could open; that says nothing about the product.
  const shut = { title: 'd', file: 'x.spec.mjs', tests: [{ results: [{ status: 'failed', retry: 0, error: { message: "browserType.launch: Executable doesn't exist" } }] }] };
  assert.equal(browserRuns({ suites: [{ specs: [shut] }] }, 'dir')[0].result, 'missing');
});

test('same product means every file that ships, with what the code imports from outside its folder, and no test', () => {
  const root = mkdtempSync(join(tmpdir(), 'journey-product-'));
  const git = (...a) => { const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.test', '-c', 'commit.gpgsign=false', ...a], { cwd: root, encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); };
  const put = (files) => { for (const [f, text] of Object.entries(files)) { mkdirSync(join(root, dirname(f)), { recursive: true }); writeFileSync(join(root, f), text); } git('add', '-A'); git('commit', '-qm', 'x'); return productOf('HEAD', root); };
  try {
    git('init', '-q');
    const first = put({
      'cloudflare-worker/src/a.ts': "import { b } from '../../scripts/lib/b.mjs';\nimport { d } from './d';\nconst e = await import('../jobs/e');\n", 'cloudflare-worker/src/d.ts': '',
      'scripts/lib/b.mjs': "export { c } from './c.mjs';\n", 'scripts/lib/c.mjs': '1', 'scripts/lib/b.test.mjs': '1', 'cloudflare-worker/jobs/e.ts': '1',
      'frontend/src/p.jsx': "import '../../shared/q.js';\n", 'shared/q.js': '1',
      ...Object.fromEntries(['cloudflare-worker/sql/x.sql', 'cloudflare-worker/package-lock.json', 'frontend/public/x', 'frontend/index.html', 'frontend/package-lock.json', 'frontend/vite.config.js', 'package-lock.json', 'wrangler.toml'].map((f) => [f, '1'])),
    });
    assert.deepEqual(importedBy('HEAD', root), ['cloudflare-worker/jobs/e.ts', 'scripts/lib/b.mjs', 'scripts/lib/c.mjs', 'shared/q.js']);
    assert.equal(put({ 'scripts/lib/b.test.mjs': '2', 'scripts/lib/unused.mjs': '1' }), first, 'a test is not the product');
    let last = first;
    for (const f of ['scripts/lib/c.mjs', 'cloudflare-worker/jobs/e.ts', 'shared/q.js', 'cloudflare-worker/package-lock.json', 'cloudflare-worker/src/d.ts']) {
      const now = put({ [f]: '2' });
      assert.ok(now && now !== last, `${f} changed and the product did not`);
      last = now;
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
  // And on this repository: a script the Worker imports, and one that script imports.
  const here = importedBy('HEAD');
  for (const f of ['scripts/lib/prOverlap.mjs', 'scripts/lib/ciScorecard.mjs']) assert.ok(here.includes(f), f);
});
