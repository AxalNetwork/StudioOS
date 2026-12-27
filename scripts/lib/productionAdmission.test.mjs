/**
 * D5501: trust, failure and supersession fixtures and mutation ordering in the
 * release workflows.
 *
 * D5501: disposable promotion fixtures over the real Actions admission
 * decision. D8932: a recent main ancestor, its bounds and the deployed version.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ADMISSION_WAIT_MS, CHECK_WAIT_MS, MAX_BEHIND_COMMITS, MAX_BEHIND_MS, MAX_NEWER_READS, PRE_VERSION_ROUTE, VERSION_READ_ATTEMPTS, VERSION_READ_RETRY_MS, VERSION_READ_USER_AGENT,
  VERSION_ROUTE_COMMIT,
  servesNoVersionRoute, verifyCandidate, waitFor }
  from '../verify-production-candidate.mjs';
import { checkProductionQueues } from '../check-production-queues.mjs';
import { fold, prerequisiteVerdict } from './releasePrerequisites.mjs';
import { classifyStartup } from '../check-worker-startup.mjs';

const repo = 'AxalNetwork/StudioOS';
const a = 'a'.repeat(40);
const b = 'b'.repeat(40);
const c = 'c'.repeat(40);
const noon = Date.UTC(2026, 10, 27, 12);
const committed = hours => ({ commit: { committer: { date: new Date(noon - hours * 3_600_000).toISOString() } } });
// GET /compare/{base}...{head}. `behind`: head is `by` commits behind base, committed `hours` before it.
function comparison(base, head, { status = 'behind', by = 1, hours = 0 } = {}) {
  return { status, ahead_by: status === 'ahead' ? by : 0, behind_by: status === 'behind' ? by : 0,
    base_commit: { sha: base, ...committed(0) }, merge_base_commit: { sha: status === 'behind' ? head : base, ...committed(hours) } };
}
const contexts = {
  'ci.yml': ['frontend (build)', 'worker (typecheck)', 'api ↔ worker drift', 'test:drift (full suite)'],
  'migration-immutability.yml': ['applied migrations unchanged'],
  'gitleaks.yml': ['scan'],
};

// D10491: the `by` commits after `candidate` on main, newest first. Each is `main`, or a filler SHA by its place.
const lineOf = (main, by) => Array.from({ length: by }, (_, i) => i === 0 ? main : (i + 0xd000).toString(16).padStart(40, '0'));

/**
 * `newer` maps a place on that line (0 is the tip) to its runs: 'verified', or { file, run, job } to change one
 * workflow's run or its first job. A place it does not name has no CI run yet. Its release run is in progress unless
 * `released` gives another (null for none).
 */
function actions({ candidate = a, main = candidate, runChange = {}, jobChange = {}, missing = false, missingJob = false, olderRun = false, onRead,
  compares = {}, newer = {}, released = {} } = {}) {
  const files = Object.keys(contexts);
  // A newer main is, by default, further ahead than the D8932 bound allows.
  const known = { [`${main}...${candidate}`]: comparison(main, candidate, { by: 31 }), ...compares };
  return async path => {
    onRead?.(path);
    if (path.endsWith('/git/ref/heads/main')) return { ref: 'refs/heads/main', object: { type: 'commit', sha: main } };
    const [, compared] = /\/compare\/([0-9a-f]{40}\.\.\.[0-9a-f]{40})$/.exec(path) ?? [];
    if (compared === `${candidate}...${main}` && !(compared in known)) {
      const by = known[`${main}...${candidate}`].behind_by, line = lineOf(main, by);
      return { status: 'ahead', ahead_by: by, behind_by: 0, base_commit: { sha: candidate },
        commits: line.map((sha, i) => ({ sha, parents: [{ sha: line[i + 1] ?? candidate }] })).reverse() };
    }
    if (compared) {
      if (known[compared] == null) throw new Error('GitHub verification request failed (404).');
      return known[compared];
    }
    const runPath = /\/workflows\/([^/]+)\/runs\?(.*)$/.exec(path);
    if (runPath) {
      const [, file, query] = runPath;
      if (file === 'cloudflare-worker-deploy.yml') {
        const line = lineOf(main, known[`${main}...${candidate}`].behind_by);
        return { workflow_runs: Object.keys(newer).filter(at => released[at] !== null)
          .map(at => ({ head_sha: line[at], status: 'in_progress', conclusion: null, ...released[at] })) };
      }
      const asked = new URLSearchParams(query).get('head_sha');
      if (asked !== candidate) {
        const line = lineOf(main, known[`${main}...${candidate}`].behind_by);
        return { workflow_runs: Object.entries(newer).filter(([at]) => asked === null || line[at] === asked).map(([at, change]) => ({
          id: 1000 * (Number(at) + 1) + files.indexOf(file) + 11, path: `.github/workflows/${file}`, head_sha: line[at], head_branch: 'main', event: 'push',
          head_repository: { full_name: repo }, repository: { full_name: repo }, run_attempt: 2, status: 'completed', ...(change.file === file ? change.run : {}) })) };
      }
      if (new URLSearchParams(query).get('head_sha') !== candidate) throw new Error('Unexpected candidate');
      if (file === 'ci.yml' && missing) return { workflow_runs: [] };
      const run = { id: files.indexOf(file) + 11, path: `.github/workflows/${file}`, head_sha: candidate, head_branch: 'main',
        event: 'push', head_repository: { full_name: repo }, repository: { full_name: repo }, run_attempt: 2, status: 'completed' };
      return { workflow_runs: file === 'ci.yml' ? [...(olderRun ? [{ ...run, id: run.id - 1 }] : []), { ...run, ...runChange }] : [run] };
    }
    const [, rawId, rawAttempt] = /\/actions\/runs\/(\d+)\/attempts\/(\d+)\/jobs\?/.exec(path) ?? [];
    const id = Number(rawId), attempt = Number(rawAttempt);
    if (attempt !== 2) throw new Error('Expected current attempt');
    if (id >= 1000) {
      const at = Math.floor(id / 1000) - 1, file = files[id % 1000 - 11], sha = lineOf(main, known[`${main}...${candidate}`].behind_by)[at];
      return { jobs: contexts[file].map((name, i) => ({ id: id * 10 + i, name, run_id: id, run_attempt: 2, head_sha: sha, head_branch: 'main',
        status: 'completed', conclusion: 'success', ...(i === 0 && newer[at].file === file ? newer[at].job : {}) })) };
    }
    return { jobs: contexts[files[id - 11]].map((name, i) => ({ id: id * 10 + i, name, run_id: id, run_attempt: 2,
      head_sha: candidate, head_branch: 'main', status: 'completed', conclusion: 'success', ...(id === 11 && i === 0 ? jobChange : {}) })).filter((_, i) => !(missingJob && id === 11 && i === 0)) };
  };
}

async function rehearse({ get = actions(), recheck = get, queueNames = ['prod-jobs', 'prod-dlq'], active = 250, publishFails = false } = {}) {
  const events = [];
  if ((await verifyCandidate(a, get)).status !== 'verified') return events;
  const queues = await checkProductionQueues({ names: ['prod-jobs', 'prod-dlq'], account: a.slice(0, 32), token: 'fixture',
    fetchImpl: async () => Response.json({ success: true, result: queueNames.map(queue_name => ({ queue_name })), result_info: { page: 1, total_pages: 1 } }) });
  if (queues.status !== 'verified' || classifyStartup([active, active, active].map(activeMs => ({ activeMs }))) !== 'verified') return events;
  if ((await verifyCandidate(a, recheck)).status !== 'verified') return events;
  events.push('migrate', 'publish');
  if (!publishFails) events.push('smoke');
  return events;
}

test('only the six checks from their trusted push workflows admit a candidate', async () => {
  const result = await verifyCandidate(a, actions());
  assert.deepEqual([result.status, result.checks.flatMap(x => x.checks.map(y => y.context))], ['verified', Object.values(contexts).flat()]);
  assert.deepEqual(await rehearse(), ['migrate', 'publish', 'smoke']);
  assert.equal((await verifyCandidate(a, actions({ missingJob: true }))).status, 'waiting');
});

test('missing, pending, failed, cancelled, skipped and wrong-identity results write and publish nothing', async () => {
  const denied = [
    { missing: true }, { missingJob: true }, { runChange: { status: 'in_progress' }, jobChange: { status: 'queued' } },
    { jobChange: { conclusion: 'failure' }, olderRun: true }, { jobChange: { conclusion: 'cancelled' } },
    { jobChange: { conclusion: 'skipped' } }, { jobChange: { head_sha: b } }, { jobChange: { run_attempt: 1 } },
    { runChange: { event: 'pull_request' } }, { runChange: { event: 'merge_group', head_sha: b } },
    { runChange: { path: '.github/workflows/copied.yml' } }, { runChange: { head_repository: { full_name: 'Example/StudioOS' } } },
  ];
  assert.deepEqual(await Promise.all(denied.map(opts => rehearse({ get: actions(opts) }))), denied.map(() => []));
});

test('missing production DLQ, over-budget startup, and a newer main under the lock stop before D1', async () => {
  assert.deepEqual(await Promise.all([
    rehearse({ queueNames: ['prod-jobs', 'preview-dlq'] }), rehearse({ active: 801 }),
    rehearse({ recheck: actions({ main: b }) }),
  ]), [[], [], []]);
});

test('a publish failure leaves migrations recorded and skips smoke without an automatic D1 downgrade', async () => {
  assert.deepEqual(await rehearse({ publishFails: true }), ['migrate', 'publish']);
});

const workflow = name => readFileSync(new URL(`../../.github/workflows/${name}.yml`, import.meta.url), 'utf8');
const steps = source => source.split(/^      - name: /m).slice(1).map(step => step.trim());

async function admissionCLI(t, { mode = '--wait-for-decision', stage = 'initial', fixture, deployed, versionReply, versionReplies, throwFirst } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'release-admission-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const output = join(dir, 'output'), summary = join(dir, 'summary'), mock = join(dir, 'github.mjs');
  writeFileSync(output, '');
  writeFileSync(summary, '');
  const replies = {};
  if (deployed) replies['https://axal.vc/api/public/version'] = { sha: deployed, version_id: null, built_at: null, missing: [] };
  // D9253: `versionReply` is { status, body } for a version read that is not a 200.
  if (versionReply) replies['https://axal.vc/api/public/version'] = { __status: versionReply.status, __body: versionReply.body };
  // D9253: `versionReplies` answers successive version reads in order (the last one repeats).
  if (versionReplies) replies['https://axal.vc/api/public/version'] = { __sequence: versionReplies };
  if (fixture) {
    const get = actions(fixture);
    await verifyCandidate(a, async path => {
      replies['https://api.github.com' + path] = await get(path);
      return replies['https://api.github.com' + path];
    }, async () => {
      const last = versionReplies?.at(-1) ?? versionReply;
      return last && servesNoVersionRoute(last.status, last.body) ? PRE_VERSION_ROUTE : deployed;
    }, { standDown: mode === '--wait-for-decision' });
  }
  // Exhaust the wait budget on the first API read. Missing fixture entries
  // simulate an unavailable API, without contacting GitHub or sleeping in CI.
  writeFileSync(mock, `const replies = JSON.parse(process.env.REPLIES);
    let now = 0;
    Date.now = () => now;
    const reads = {};
    globalThis.fetch = async (url, init = {}) => {
      now = ${ADMISSION_WAIT_MS + 60_000};
      if (String(url).startsWith('https://axal.vc/')) {
        console.error('version ua=' + (init.headers?.['User-Agent'] ?? '') + ' redirect=' + (init.redirect ?? ''));
        if (process.env.THROW_FIRST === '1' && !globalThis.__threw) { globalThis.__threw = true; throw new TypeError('fetch failed'); }
      }
      if (!(url in replies)) return new Response(null, { status: 503 });
      let reply = replies[url];
      if (reply && '__sequence' in reply) {
        const n = reads[url] = (reads[url] ?? 0) + 1;
        console.error('version read ' + n);
        reply = reply.__sequence[Math.min(n, reply.__sequence.length) - 1];
        return new Response(reply.body, { status: reply.status });
      }
      return reply && '__status' in reply ? new Response(reply.__body, { status: reply.__status }) : Response.json(reply);
    };`);
  const script = fileURLToPath(new URL('../verify-production-candidate.mjs', import.meta.url));
  const result = spawnSync(process.execPath, ['--import', mock, script, a, mode], {
    encoding: 'utf8', timeout: 5000,
    env: { REPLIES: JSON.stringify(replies), GITHUB_SHA: a, GITHUB_REF: 'refs/heads/main', GITHUB_EVENT_NAME: 'push',
      GITHUB_REPOSITORY: repo, GH_TOKEN: 'fixture', STUDIOOS_RELEASE_CHECK: stage, GITHUB_RUN_ID: '31',
      GITHUB_RUN_ATTEMPT: '2', GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: summary, THROW_FIRST: throwFirst ? '1' : '' },
  });
  if (result.error) throw result.error;
  return { code: result.status, stdout: result.stdout, stderr: result.stderr, reads: (result.stderr.match(/version read \d+/g) ?? []).length, output: readFileSync(output, 'utf8'), summary: readFileSync(summary, 'utf8') };
}

test('initial admission permits a superseded no-op and only a verified candidate can start the deploy job', async t => {
  const stale = await admissionCLI(t, { fixture: { main: b } });
  assert.deepEqual([stale.code, stale.output], [0, 'decision=superseded\n']);
  assert.ok(stale.summary.includes(a) && stale.summary.includes(b));
  assert.ok(stale.stdout.includes(`::notice title=StudioOS release outcome v1::superseded initial 31 2 ${a} ${b}`));
  for (const [fixture, status, code, output] of [
    [{}, 'verified', 0, 'decision=verified\n'],
    [{ jobChange: { conclusion: 'failure' } }, 'blocked', 1, ''],
    [{ missingJob: true }, 'waiting', 1, ''],
    [undefined, 'unreadable', 1, ''],
  ]) {
    const result = await admissionCLI(t, { fixture });
    assert.deepEqual([JSON.parse(result.stdout).status, result.code, result.output], [status, code, output]);
  }
  for (const mode of ['--once', '--wait', '--wait-for-decision']) {
    const result = await admissionCLI(t, { mode, stage: 'production-lock', fixture: { main: b } });
    assert.deepEqual([result.code, result.output], [1, ''], mode);
  }
});

// D8932 (#8933): candidate `a`, main tip `b`, deployed `c` unless a case says otherwise.
const near = (extra = {}) => ({ [`${b}...${a}`]: comparison(b, a, { by: 3, hours: 1 }), [`${c}...${a}`]: comparison(c, a, { status: 'ahead', by: 2 }), ...extra });
async function admit({ by = 3, hours = 1, status = 'behind', deployed = c, progress = 'ahead', compares, ...change } = {}) {
  const get = actions({ main: b, compares: compares ?? {
    [`${b}...${a}`]: comparison(b, a, { status, by, hours }),
    [`${c}...${a}`]: comparison(c, a, { status: progress, by: 2 }),
  }, ...change });
  return verifyCandidate(a, get, typeof deployed === 'function' ? deployed : async () => deployed);
}

test('D8932: the tip is admitted as before and records the deployed version', async () => {
  const tip = await verifyCandidate(a, actions(), async () => c);
  assert.deepEqual([tip.status, tip.main, tip.behind_by, tip.deployed], ['verified', a, 0, c]);
  // The tip keeps D5501's rule: an unreadable deployed version is recorded as null, never a refusal.
  const unread = await verifyCandidate(a, actions(), async () => { throw new Error('offline'); });
  assert.deepEqual([unread.status, unread.deployed], ['verified', null]);
  assert.equal((await verifyCandidate(a, actions())).deployed, null);
});

test('D8932: an ancestor of main inside the bound and not older than production is admitted', async () => {
  const result = await admit();
  assert.deepEqual([result.status, result.main, result.behind_by, result.deployed], ['verified', b, 3, c]);
  assert.equal(result.checks.length, 3);
  const edge = await admit({ by: MAX_BEHIND_COMMITS, hours: MAX_BEHIND_MS / 3_600_000 });
  assert.deepEqual([edge.status, edge.behind_by], ['verified', MAX_BEHIND_COMMITS]);
  const same = await admit({ deployed: a, compares: { [`${b}...${a}`]: comparison(b, a) } });
  assert.deepEqual([same.status, same.deployed], ['verified', a]);
  assert.equal((await admit({ progress: 'identical' })).status, 'verified');
  const identical = await admit({ status: 'identical' });
  assert.deepEqual([identical.status, identical.behind_by], ['verified', 0]);
  // Both admission points (initial and under the lock) accept it, so the rehearsal publishes.
  const get = actions({ main: b, compares: near() });
  assert.deepEqual([(await verifyCandidate(a, get, async () => c)).status, (await verifyCandidate(a, get, async () => c)).status],
    ['verified', 'verified']);
});

test('D8932: the bound is 30 commits and 6 hours behind the tip', () => {
  assert.deepEqual([MAX_BEHIND_COMMITS, MAX_BEHIND_MS], [30, 6 * 60 * 60_000]);
});

test('D8932: more than 30 commits behind is superseded', async () => {
  assert.deepEqual(await admit({ by: MAX_BEHIND_COMMITS + 1 }), { candidate: a, status: 'superseded', main: b, behind_by: 31 });
});

test('D8932: more than 6 hours older than the tip is superseded', async () => {
  assert.deepEqual(await admit({ by: 2, hours: 6.01 }), { candidate: a, status: 'superseded', main: b, behind_by: 2 });
});

test('D8932: a candidate that diverged from main or is ahead of it is untrusted', async () => {
  for (const status of ['diverged', 'ahead']) {
    assert.deepEqual(await admit({ status }), { candidate: a, status: 'untrusted', main: b, comparison: status });
  }
});

test('D8932: a candidate older than the deployed version is stale', async () => {
  for (const progress of ['behind', 'diverged']) {
    assert.deepEqual(await admit({ progress }), { candidate: a, status: 'stale', main: b, behind_by: 3, deployed: c });
  }
});

test('D8932: an unreadable deployed version refuses a non-tip candidate', async () => {
  const unreadable = { candidate: a, status: 'unreadable', main: b, behind_by: 3, deployed: null, reason: 'deployed version unreadable' };
  for (const deployed of [null, '', 'c'.repeat(39), 'C'.repeat(40), async () => { throw new Error('offline'); }]) {
    assert.deepEqual(await admit({ deployed }), unreadable, String(deployed));
  }
});

test('D8932: a failed or inconsistent compare read throws and never admits', async () => {
  const bad = [
    { [`${b}...${a}`]: null },
    near({ [`${b}...${a}`]: { ...comparison(b, a), status: 'unknown' } }),
    near({ [`${b}...${a}`]: { ...comparison(b, a), behind_by: '3' } }),
    near({ [`${b}...${a}`]: { ...comparison(b, a), ahead_by: undefined } }),
    near({ [`${b}...${a}`]: { ...comparison(b, a), base_commit: { sha: c, ...committed(0) } } }),
    near({ [`${b}...${a}`]: { ...comparison(b, a), ahead_by: 1 } }),
    near({ [`${b}...${a}`]: { ...comparison(b, a), behind_by: 0 } }),
    near({ [`${b}...${a}`]: { ...comparison(b, a), merge_base_commit: { sha: c, ...committed(1) } } }),
    near({ [`${b}...${a}`]: { ...comparison(b, a), merge_base_commit: { sha: a, commit: { committer: { date: 'soon' } } } } }),
    near({ [`${b}...${a}`]: { ...comparison(b, a), base_commit: { sha: b } } }),
    { [`${b}...${a}`]: comparison(b, a) },
    near({ [`${c}...${a}`]: { ...comparison(c, a, { status: 'ahead' }), base_commit: { sha: a } } }),
    near({ [`${c}...${a}`]: { ...comparison(c, a, { status: 'ahead' }), ahead_by: undefined } }),
    near({ [`${c}...${a}`]: { ...comparison(c, a, { status: 'ahead' }), behind_by: null } }),
  ];
  for (const compares of bad) await assert.rejects(admit({ compares }), /unreadable|failed/, JSON.stringify(compares));
});

test('D8932: each of the six checks still fails an admitted ancestor as before', async () => {
  const files = Object.keys(contexts);
  for (const [file, names] of Object.entries(contexts)) {
    for (const context of names) {
      const get = actions({ main: b, compares: near() });
      const failing = async path => {
        const reply = await get(path);
        return reply.jobs ? { jobs: reply.jobs.map(job => job.name === context ? { ...job, conclusion: 'failure' } : job) } : reply;
      };
      const result = await verifyCandidate(a, failing, async () => c);
      const check = result.checks.find(x => x.file === file);
      assert.deepEqual([result.status, check.state, check.context, check.conclusion, check.run], ['blocked', 'failed', context, 'failure', files.indexOf(file) + 11]);
    }
  }
  const missing = await verifyCandidate(a, actions({ main: b, compares: near(), missing: true }), async () => c);
  assert.equal(missing.status, 'waiting');
});

test('D8932: the decision job skips a stale candidate and the lock recheck refuses it', async t => {
  const compares = near({ [`${c}...${a}`]: comparison(c, a, { status: 'behind' }) });
  const stale = await admissionCLI(t, { fixture: { main: b, compares }, deployed: c });
  assert.deepEqual([JSON.parse(stale.stdout).status, stale.code, stale.output], ['stale', 0, 'decision=stale\n']);
  assert.ok(stale.summary.includes(`\`${a}\` is older than \`${c}\``));
  assert.ok(!stale.stdout.includes('::notice'));
  const lock = await admissionCLI(t, { mode: '--once', stage: 'production-lock', fixture: { main: b, compares }, deployed: c });
  assert.deepEqual([JSON.parse(lock.stdout).status, lock.code, lock.output], ['stale', 1, '']);
  for (const [mode, stage, output] of [['--wait-for-decision', 'initial', 'decision=verified\n'], ['--once', 'production-lock', '']]) {
    const result = await admissionCLI(t, { mode, stage, fixture: { main: b, compares: near() }, deployed: c });
    const report = JSON.parse(result.stdout);
    assert.deepEqual([report.status, report.main, report.behind_by, report.deployed, result.code, result.output], ['verified', b, 3, c, 0, output]);
  }
  // No version reply: the CLI's own read of /api/public/version fails closed.
  const blind = await admissionCLI(t, { mode: '--once', stage: 'production-lock', fixture: { main: b, compares: near() } });
  assert.deepEqual([JSON.parse(blind.stdout).status, blind.code], ['unreadable', 1]);
});

test('the Worker workflow consumes the decision before taking the production lock', () => {
  const source = workflow('cloudflare-worker-deploy');
  const admission = source.split('\n  admission:\n')[1].split('\n  deploy:\n')[0];
  assert.match(admission, /outputs:\n      decision: \$\{\{ steps\.candidate\.outputs\.decision \}\}/);
  const candidate = steps(admission).find(step => step.startsWith('Wait for all six required checks\n'));
  assert.match(candidate, /id: candidate\b[\s\S]+STUDIOOS_RELEASE_CHECK: initial\b[\s\S]+verify-production-candidate\.mjs "\$GITHUB_SHA" --wait-for-decision$/);
  const deploy = source.split('\n  deploy:\n')[1].split('\n  spa-smoke:\n')[0];
  assert.match(deploy, /\n    needs: admission\n    if: needs\.admission\.outputs\.decision == 'verified'\n/);
  for (const name of ['spa-smoke', 'schema-drift', 'queue-consumers', 'branches']) {
    const job = source.split(`\n  ${name}:\n`)[1].split(/^  [\w-]+:\n/m)[0].split('    steps:\n')[0];
    assert.match(job, /^    needs: deploy$/m);
    assert.doesNotMatch(job, /^    if:.*(?:always|cancelled|failure)\(/m);
  }
});

test('real workflow gates the two mutation steps, retains diagnostics, and shares the manual D1 lock', () => {
  const source = workflow('cloudflare-worker-deploy');
  const deploy = source.split('\n  deploy:\n')[1].split('\n  spa-smoke:\n')[0];
  const phase = steps(deploy).filter(x => /^(Verify required production queues|Check the prepared Worker startup budget|Confirm the candidate still owns the production release|Apply pending D1 migrations|Deploy to Cloudflare Worker)$/.test(x.split('\n')[0]));
  assert.deepEqual(phase.map(x => x.split('\n')[0]), ['Verify required production queues', 'Check the prepared Worker startup budget',
    'Confirm the candidate still owns the production release', 'Apply pending D1 migrations', 'Deploy to Cloudflare Worker']);
  assert.ok(phase.every(step => !/^        (?:if:|continue-on-error:)/m.test(step)));
  assert.match(phase[0], /node scripts\/check-production-queues\.mjs/);
  // D10225: the consumer check runs after publication, in its own job, and nowhere before it.
  assert.doesNotMatch(deploy, /--after-publish/);
  const consumersJob = source.split('\n  queue-consumers:\n')[1].split(/^  [\w-]+:\n/m)[0];
  assert.match(consumersJob, /node scripts\/check-production-queues\.mjs "\$GITHUB_SHA" --after-publish$/m);
  assert.doesNotMatch(consumersJob, /continue-on-error/);
  assert.match(phase[1], /bash scripts\/prepare-production-worker\.sh/);
  assert.match(deploy, /needs: admission[\s\S]*group: studioos-production-release[\s\S]*cancel-in-progress: false/);
  assert.match(deploy, /Retain release evidence on success or failure\n        if: always\(\)/);
  const manual = workflow('d1-migrate');
  assert.match(manual, /inputs\.mode == 'dry-run'.*'studioos-branch-rollout' \|\| 'studioos-production-release'/);
  const manualStages = ['Check production queues before manual D1 writes', 'Check Worker startup before manual D1 writes',
    'Confirm the manual D1 candidate is still admitted', 'Baseline the production ledger', 'Adopt the legacy ledger and baseline',
    'Verify marked rows against the live schema', 'Apply pending migrations'];
  assert.deepEqual(steps(manual).map(step => step.split('\n')[0]).filter(name => manualStages.includes(name)), manualStages);
});

// D9253 (#9253): production served a Worker built before GET /api/public/version, so every non-tip
// candidate was `unreadable` and no deploy could ship the route. That Worker answers the path with the
// generic API 404, which places it before VERSION_ROUTE_COMMIT; the candidate is measured against that.
test('D9253: only the generic API 404 reads as a Worker without the version route', () => {
  assert.equal(VERSION_ROUTE_COMMIT, '4b837124b93c1c84c9dfd39ce2539b1b63ef22ef');
  assert.equal(servesNoVersionRoute(404, '{"detail":"Not found"}'), true);
  assert.equal(servesNoVersionRoute(404, { detail: 'Not found' }), true);
  for (const [status, body] of [
    [200, '{"detail":"Not found"}'], [500, '{"detail":"Not found"}'], [503, ''], [404, ''], [404, 'Not found'],
    [404, '{"detail":"not found"}'], [404, '{"detail":"Not found","sha":null}'], [404, '{"error":"Not found"}'],
    [404, '[]'], [404, 'null'], [404, '{"detail":"Not found"'],
  ]) assert.equal(servesNoVersionRoute(status, body), false, `${status} ${body}`);
});

test('D9253: a Worker without the version route admits a candidate that descends from the route commit', async () => {
  const floor = `${VERSION_ROUTE_COMMIT}...${a}`;
  const ok = await verifyCandidate(a, actions({ main: b, compares: {
    [`${b}...${a}`]: comparison(b, a, { by: 3, hours: 1 }), [floor]: comparison(VERSION_ROUTE_COMMIT, a, { status: 'ahead', by: 400 }),
  } }), async () => PRE_VERSION_ROUTE);
  assert.deepEqual([ok.status, ok.main, ok.behind_by, ok.deployed], ['verified', b, 3, PRE_VERSION_ROUTE]);
  for (const status of ['behind', 'diverged']) {
    const old = await verifyCandidate(a, actions({ main: b, compares: {
      [`${b}...${a}`]: comparison(b, a, { by: 3, hours: 1 }), [floor]: comparison(VERSION_ROUTE_COMMIT, a, { status }),
    } }), async () => PRE_VERSION_ROUTE);
    assert.deepEqual(old, { candidate: a, status: 'stale', main: b, behind_by: 3, deployed: PRE_VERSION_ROUTE }, status);
  }
  // The floor is read like any deployed SHA: a failed compare never admits.
  await assert.rejects(verifyCandidate(a, actions({ main: b, compares: { [`${b}...${a}`]: comparison(b, a, { by: 3, hours: 1 }) } }),
    async () => PRE_VERSION_ROUTE), /failed|unreadable/);
  // The tip records it as evidence, as it records a SHA.
  assert.deepEqual([(await verifyCandidate(a, actions(), async () => PRE_VERSION_ROUTE)).status,
    (await verifyCandidate(a, actions(), async () => PRE_VERSION_ROUTE)).deployed], ['verified', PRE_VERSION_ROUTE]);
});

test('D9253: the CLI reads a route-less 404 as the floor and still fails closed on any other answer', async t => {
  const compares = near({ [`${VERSION_ROUTE_COMMIT}...${a}`]: comparison(VERSION_ROUTE_COMMIT, a, { status: 'ahead', by: 400 }) });
  const live = { status: 404, body: '{"detail":"Not found"}' };
  for (const [mode, stage, output] of [['--wait-for-decision', 'initial', 'decision=verified\n'], ['--once', 'production-lock', '']]) {
    const result = await admissionCLI(t, { mode, stage, fixture: { main: b, compares }, versionReply: live });
    const report = JSON.parse(result.stdout);
    assert.deepEqual([report.status, report.deployed, result.code, result.output], ['verified', PRE_VERSION_ROUTE, 0, output], stage);
  }
  for (const versionReply of [{ status: 404, body: '' }, { status: 500, body: '{"detail":"Not found"}' }, { status: 404, body: '{"error":"x"}' }]) {
    const result = await admissionCLI(t, { mode: '--once', stage: 'production-lock', fixture: { main: b, compares }, versionReply });
    assert.deepEqual([JSON.parse(result.stdout).status, result.code], ['unreadable', 1], JSON.stringify(versionReply));
  }
});

test('D9253: the CLI retries a Cloudflare 403 page on the version read, and only a few statuses', async t => {
  const compares = near({ [`${VERSION_ROUTE_COMMIT}...${a}`]: comparison(VERSION_ROUTE_COMMIT, a, { status: 'ahead', by: 400 }) });
  const live = { status: 404, body: '{"detail":"Not found"}' };
  const page = { status: 403, body: '<!DOCTYPE html><title>Just a moment...</title>' };
  assert.deepEqual([VERSION_READ_ATTEMPTS, VERSION_READ_RETRY_MS], [3, 1_000]);
  const lock = { mode: '--once', stage: 'production-lock', fixture: { main: b, compares } };
  // The lock recheck reads once per attempt: a 403 page, then the route-less 404, admits.
  const healed = await admissionCLI(t, { ...lock, versionReplies: [page, live] });
  assert.deepEqual([JSON.parse(healed.stdout).status, JSON.parse(healed.stdout).deployed, healed.code, healed.reads],
    ['verified', PRE_VERSION_ROUTE, 0, 2]);
  // Three 403 pages in a row stay unreadable, after exactly three reads.
  const blocked = await admissionCLI(t, { ...lock, versionReplies: [page, page, page, live] });
  assert.deepEqual([JSON.parse(blocked.stdout).status, blocked.code, blocked.reads], ['unreadable', 1, 3]);
  // A status outside the list is not retried: one read, still unreadable.
  const gone = await admissionCLI(t, { ...lock, versionReplies: [{ status: 410, body: 'gone' }, live] });
  assert.deepEqual([JSON.parse(gone.stdout).status, gone.reads], ['unreadable', 1]);
});

test('D9253 part 3: the version read sends the smoke request, names a failed read and retries a thrown one', async t => {
  const compares = near({ [`${VERSION_ROUTE_COMMIT}...${a}`]: comparison(VERSION_ROUTE_COMMIT, a, { status: 'ahead', by: 400 }) });
  const live = { status: 404, body: '{"detail":"Not found"}' };
  const page = { status: 403, body: '<!DOCTYPE html><title>Just a moment...</title>' };
  const lock = { mode: '--once', stage: 'production-lock', fixture: { main: b, compares } };
  assert.equal(VERSION_READ_USER_AGENT, 'axal-spa-smoke/1.0');
  const ok = await admissionCLI(t, { ...lock, versionReplies: [live] });
  assert.match(ok.stderr, /version ua=axal-spa-smoke\/1\.0 redirect=follow/);
  assert.equal(JSON.parse(ok.stdout).status, 'verified');
  // Each refused read says what came back, by status and reason, never the body.
  const blocked = await admissionCLI(t, { ...lock, versionReplies: [page] });
  assert.match(blocked.stderr, /deployed version: attempt 1 HTTP 403 text\/plain: HTTP 403 \(expected 200\)/);
  assert.match(blocked.stderr, /deployed version: attempt 3 HTTP 403/);
  assert.doesNotMatch(blocked.stderr, /Just a moment/);
  // A request that throws (a reset, a timeout) is retried like a 403 page, and named.
  const thrown = await admissionCLI(t, { ...lock, versionReplies: [live], throwFirst: true });
  assert.match(thrown.stderr, /deployed version: attempt 1 failed \(TypeError\)/);
  assert.deepEqual([JSON.parse(thrown.stdout).status, JSON.parse(thrown.stdout).deployed], ['verified', PRE_VERSION_ROUTE]);
});

// D10041: the Worker release's admission waits 240 minutes for pending checks and its job limit leaves a
// margin above that wait. `--wait` (the Meeting bot, inside a 125-minute whole deploy job) keeps 95 minutes.
test('D10041: only --wait-for-decision waits 240 minutes, inside the admission job limit; --wait keeps 95', () => {
  assert.deepEqual([ADMISSION_WAIT_MS, CHECK_WAIT_MS], [240 * 60_000, 95 * 60_000]);
  assert.deepEqual(['--wait-for-decision', '--wait', '--once'].map(waitFor), [ADMISSION_WAIT_MS, CHECK_WAIT_MS, 0]);
  const deploy = workflow('cloudflare-worker-deploy'), bot = workflow('meeting-bot-deploy');
  // Setup, the shadow step (5 minutes at most) and one polling round come out of the margin.
  const limit = Number((deploy.match(/\n  admission:\n([\s\S]*?)\n    steps:/)?.[1] ?? '').match(/^    timeout-minutes: (\d+)$/m)?.[1]);
  assert.ok(limit * 60_000 >= ADMISSION_WAIT_MS + 15 * 60_000, `admission job limit ${limit} min must leave 15 minutes above the wait`);
  assert.ok(limit <= 360, 'a hosted job cannot run longer than 360 minutes');
  // Each workflow's waiting call site, by mode: the long wait belongs to the Worker release alone.
  const modes = text => [...text.matchAll(/verify-production-candidate\.mjs "\$GITHUB_SHA" (--[a-z-]+)/g)].map(m => m[1]);
  assert.deepEqual(modes(deploy).filter(mode => mode !== '--once'), ['--wait-for-decision']);
  assert.deepEqual(modes(bot).filter(mode => mode !== '--once'), ['--wait']);
  const botLimit = Number(bot.match(/^    timeout-minutes: (\d+)$/m)?.[1]);
  assert.ok(botLimit * 60_000 >= CHECK_WAIT_MS + 30 * 60_000, `the bot's ${botLimit}-minute job must keep 30 minutes after its wait`);
  // The polling loop's deadline is the per-mode wait, not a literal beside it.
  const script = readFileSync(new URL('../verify-production-candidate.mjs', import.meta.url), 'utf8');
  assert.match(script, /const deadline = Date\.now\(\) \+ waitFor\(mode\);/);
});

// D7887 part 2 (#7887): a waiting candidate polls on a hosted runner, so one pushed candidate waits at a time.
test('D7887 part 2: pushed candidates share one admission waiter that is never cancelled; a dispatch stands apart', () => {
  const admission = workflow('cloudflare-worker-deploy').split('\n  admission:\n')[1].split('\n  deploy:\n')[0];
  // Read as text: the release rehearsal runs this file without the root packages, so no YAML parser is there.
  const jobText = name => workflow('cloudflare-worker-deploy').split(`\n  ${name}:\n`)[1].split(/\n  [\w-]+:\n/)[0];
  const lock = name => Object.fromEntries(jobText(name).split('\n    concurrency:\n')[1].split(/\n {0,4}\S/)[0]
    .split('\n').filter(line => line.trim() && !line.trim().startsWith('#')).map(line => line.trim().match(/^([\w-]+): (.+)$/).slice(1)));
  // The running waiter is never cancelled: replacing it on each merge would starve the release (D8932, D10041).
  assert.deepEqual(Object.keys(lock('admission')).sort(), ['cancel-in-progress', 'group'], 'no `queue: max`: the newest pending candidate replaces the older one');
  assert.equal(lock('admission')['cancel-in-progress'], 'false');
  const expression = lock('admission').group.match(/^\$\{\{ (.+) \}\}$/)[1];
  const group = (event_name, run_id) => new Function('github', 'format', `return ${expression}`)({ event_name, run_id }, (text, value) => text.replace('{0}', value));
  assert.equal(group('push', 1), group('push', 2), 'two pushes share one waiter');
  assert.notEqual(group('workflow_dispatch', 3), group('push', 3), 'a dispatch does not queue behind a push');
  assert.notEqual(group('workflow_dispatch', 3), group('workflow_dispatch', 4), 'nor behind another dispatch');
  // Admission stays outside the production lock and the rollback lock.
  for (const name of ['deploy', 'rollback', 'branches']) assert.notEqual(group('push', 1), lock(name).group);
  // A cancelled admission has no decision, so nothing after it can start.
  assert.match(jobText('deploy'), /^    needs: admission$/m);
  assert.match(jobText('deploy'), /^    if: needs\.admission\.outputs\.decision == 'verified'$/m);
  assert.doesNotMatch(admission, /always\(\)/);
});

// D10041 (#10041): the polling loop over time. A fake clock advances one minute per poll (the real one-minute
// delay is replaced), and each phase's API answers take over at its start minute. Times are minutes from start.
async function pollingCLI(t, { mode = '--wait-for-decision', phases }) {
  const dir = mkdtempSync(join(tmpdir(), 'release-polling-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const output = join(dir, 'output'), summary = join(dir, 'summary'), mock = join(dir, 'clock.mjs');
  writeFileSync(output, '');
  writeFileSync(summary, '');
  const timeline = {};
  for (const { from, fixture, deployed } of phases) {
    const replies = {};
    await verifyCandidate(a, async path => (replies['https://api.github.com' + path] = await actions(fixture)(path)), async () => deployed,
      { standDown: mode === '--wait-for-decision' });
    if (deployed) replies['https://axal.vc/api/public/version'] = { sha: deployed, version_id: null, built_at: null, missing: [] };
    for (const [url, body] of Object.entries(replies)) (timeline[url] ??= []).push([from * 60_000, body]);
  }
  writeFileSync(mock, `import { createRequire, syncBuiltinESMExports } from 'node:module';
    const timeline = JSON.parse(process.env.TIMELINE);
    let now = 0, polls = 0;
    Date.now = () => now;
    const timers = createRequire(import.meta.url)('node:timers/promises');
    timers.setTimeout = async ms => { if (ms >= 60_000) polls++; now += ms; };
    syncBuiltinESMExports();
    process.on('exit', () => console.error('polls ' + polls + ' minutes ' + now / 60_000));
    globalThis.fetch = async url => {
      const entries = timeline[url];
      if (!entries) return new Response(null, { status: 503 });
      const live = entries.filter(([from]) => from <= now).at(-1);
      return live ? Response.json(live[1]) : new Response(null, { status: 503 });
    };`);
  const result = spawnSync(process.execPath, ['--import', mock, fileURLToPath(new URL('../verify-production-candidate.mjs', import.meta.url)), a, mode], {
    encoding: 'utf8', timeout: 20_000,
    env: { TIMELINE: JSON.stringify(timeline), GITHUB_SHA: a, GITHUB_REF: 'refs/heads/main', GITHUB_EVENT_NAME: 'push', GITHUB_REPOSITORY: repo,
      GH_TOKEN: 'fixture', STUDIOOS_RELEASE_CHECK: 'initial', GITHUB_RUN_ID: '31', GITHUB_RUN_ATTEMPT: '2', GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: summary },
  });
  if (result.error) throw result.error;
  const [, polls, minutes] = /polls (\d+) minutes ([\d.]+)/.exec(result.stderr) ?? [];
  // Minutes are whole: the deployed-version read's one-second retries also advance the fake clock.
  const report = JSON.parse(result.stdout.split('\n').find(line => line.startsWith('{')));
  return { code: result.status, status: report.status, report, stdout: result.stdout, summary: readFileSync(summary, 'utf8'), output: readFileSync(output, 'utf8'), polls: Number(polls), minutes: Math.floor(Number(minutes)) };
}
const pending = { jobChange: { status: 'in_progress', conclusion: null } };

test('D10041: a check that turns green late is admitted, and one that turns red late is refused', async t => {
  const late = await pollingCLI(t, { phases: [{ from: 0, fixture: pending }, { from: 200, fixture: {} }] });
  assert.deepEqual([late.status, late.code, late.output, late.minutes], ['verified', 0, 'decision=verified\n', 200]);
  const red = await pollingCLI(t, { phases: [{ from: 0, fixture: pending }, { from: 200, fixture: { jobChange: { conclusion: 'failure' } } }] });
  assert.deepEqual([red.status, red.code, red.output, red.minutes], ['blocked', 1, '', 200]);
  // A run cancelled while admission waits is a failed check, never a pass.
  const cancelled = await pollingCLI(t, { phases: [{ from: 0, fixture: pending }, { from: 30, fixture: { runChange: { conclusion: 'cancelled' } } }] });
  assert.deepEqual([cancelled.status, cancelled.code, cancelled.output], ['blocked', 1, '']);
});

// #10139 (proposed, not wired; S13 owns acceptance, the owner lands the workflow edit). verifyCandidate runs
// unchanged; the prerequisite verdict for the same candidate is then folded into its report, as D10139 plans.
// Candidate `a`, main `b`, deployed `c` as above; `d` and `e` are other main commits. All values invented.
const d = 'd'.repeat(40);
const e = 'e'.repeat(40);
const dependent = n => ({ sha: a, commit: { message: `dependent (#7001)\n\nRelease-Requires: #${n}` } });
const pullOf = (n, { merged = null, state = merged ? 'closed' : 'open' } = {}) => ({ number: n, state,
  merged_at: merged ? '2026-12-09T00:00:00Z' : null, merge_commit_sha: merged, base: { ref: 'main', repo: { full_name: repo } } });

// The verifier's reads plus the two the check adds: the unshipped range's commits and GET /pulls/{n}.
function withPrerequisites(get, { range = [dependent(7002)], pulls = {}, into = {} } = {}) {
  return async path => {
    const cmp = /\/compare\/([0-9a-f]{40})\.\.\.([0-9a-f]{40})$/.exec(path);
    if (cmp && cmp[1] === c && cmp[2] === a) return { ...(await get(path)), total_commits: range.length, commits: range };
    if (cmp && into[cmp[1]]) return { status: into[cmp[1]] };
    const pull = /\/pulls\/(\d+)$/.exec(path);
    if (pull) {
      if (!pulls[pull[1]]) throw new Error('GitHub verification request failed (404).');
      return pulls[pull[1]];
    }
    return get(path);
  };
}
async function admitWithPrerequisites(records, { compares = near(), change = {} } = {}) {
  const get = withPrerequisites(actions({ main: b, compares, ...change }), records);
  const report = await verifyCandidate(a, get, async () => c);
  return fold(report, await prerequisiteVerdict(a, c, get));
}

test('#10139 satisfied: the six checks admit the candidate and its prerequisite is inside it', async () => {
  const ancestor = await admitWithPrerequisites({ pulls: { 7002: pullOf(7002, { merged: d }) }, into: { [d]: 'ahead' } });
  assert.deepEqual([ancestor.status, ancestor.prerequisites_satisfied], ['verified', [{ by: a, pr: 7002 }]]);
  assert.equal(ancestor.checks.length, 3, 'the six checks are still read');
  // The prerequisite is the candidate itself: no extra compare read.
  const itself = await admitWithPrerequisites({ pulls: { 7002: pullOf(7002, { merged: a }) } });
  assert.equal(itself.status, 'verified');
  // No record on the unshipped commits: verified exactly as before, and no pull request is read.
  const reads = [];
  const plain = withPrerequisites(actions({ main: b, compares: near(), onRead: p => reads.push(p) }), { range: [{ sha: a, commit: { message: 'x' } }] });
  assert.equal(fold(await verifyCandidate(a, plain, async () => c), await prerequisiteVerdict(a, c, plain)).status, 'verified');
  assert.ok(!reads.some(p => p.includes('/pulls/')));
});

test('#10139 missing: a candidate the six checks verify is held, so the deploy job (decision == verified) never starts', async () => {
  const cases = [
    [{ pulls: { 7002: pullOf(7002) } }, 'not_merged'],
    [{ pulls: { 7002: pullOf(7002, { state: 'closed' }) } }, 'closed_unmerged'],
    [{ pulls: { 7002: pullOf(7002, { merged: e }) }, into: { [e]: 'behind' } }, 'newer_than_candidate'],
  ];
  for (const [records, reason] of cases) {
    const r = await admitWithPrerequisites(records);
    assert.deepEqual([r.status, r.prerequisites], ['held', [{ by: a, pr: 7002, reason }]], reason);
    assert.notEqual(r.status, 'verified');
  }
});

test('#10139 superseded and stale: D8932 decides first, and a hold never relabels them', async () => {
  const held = { pulls: { 7002: pullOf(7002) } };
  const superseded = await admitWithPrerequisites(held, { compares: { [`${b}...${a}`]: comparison(b, a, { by: MAX_BEHIND_COMMITS + 1 }) } });
  assert.deepEqual(superseded, { candidate: a, status: 'superseded', main: b, behind_by: MAX_BEHIND_COMMITS + 1 });
  const stale = await admitWithPrerequisites(held, { compares: near({ [`${c}...${a}`]: comparison(c, a, { status: 'behind', by: 1 }) }) });
  assert.equal(stale.status, 'stale');
  assert.equal(stale.prerequisites, undefined);
});

test('#10139 release controls stay: a failed check still blocks a satisfied candidate; an unreadable record refuses', async () => {
  const satisfied = { pulls: { 7002: pullOf(7002, { merged: d }) }, into: { [d]: 'ahead' } };
  const failed = await admitWithPrerequisites(satisfied, { change: { jobChange: { conclusion: 'failure' } } });
  assert.equal(failed.status, 'blocked');
  // An issue number (404 on /pulls), or a range listed short of total_commits: never verified.
  assert.equal((await admitWithPrerequisites({ pulls: {} })).status, 'unreadable');
  const short = await admitWithPrerequisites({ ...satisfied, range: [] });
  assert.equal(short.status, 'verified', 'an empty range has no record');
  const get = withPrerequisites(actions({ main: b, compares: near() }), satisfied);
  const cut = async p => (p.endsWith(`/compare/${c}...${a}`) ? { ...(await get(p)), total_commits: 2 } : get(p));
  assert.equal(fold(await verifyCandidate(a, cut, async () => c), await prerequisiteVerdict(a, c, cut)).status, 'unreadable');
});

test('D10041: the last poll is the one before 240 minutes; a check still pending then ends waiting with no decision', async t => {
  // Polls run at minutes 0 to 239. After the 239th the one-minute sleep reaches the deadline and the loop stops
  // without another read, so a check that turns green at 240 is not admitted: the boundary fails closed.
  const live = (from, fixture) => ({ from, fixture, deployed: a });
  const last = await pollingCLI(t, { phases: [live(0, pending), live(239, {})] });
  assert.deepEqual([last.status, last.output, last.polls], ['verified', 'decision=verified\n', 239]);
  const atDeadline = await pollingCLI(t, { phases: [live(0, pending), live(240, {})] });
  assert.deepEqual([atDeadline.status, atDeadline.code, atDeadline.output, atDeadline.polls, atDeadline.minutes], ['waiting', 1, '', 240, 240]);
  // --wait keeps D5501's 95 minutes: a check that turns green at 95 is never seen.
  const bot = await pollingCLI(t, { mode: '--wait', phases: [live(0, pending), live(95, {})] });
  assert.deepEqual([bot.status, bot.code, bot.minutes], ['waiting', 1, 95]);
  assert.equal((await pollingCLI(t, { mode: '--wait', phases: [live(0, pending), live(94, {})] })).status, 'verified');
});

test('D10041: a candidate superseded or made stale while it waits is skipped, never admitted', async t => {
  const superseded = await pollingCLI(t, { phases: [{ from: 0, fixture: pending }, { from: 120, fixture: { main: b } }] });
  assert.deepEqual([superseded.status, superseded.code, superseded.output, superseded.minutes], ['superseded', 0, 'decision=superseded\n', 120]);
  // An ancestor inside the bound waits; production moves past it at minute 90, so it is stale before its check turns green.
  const behind = { main: b, compares: { [`${b}...${a}`]: comparison(b, a, { by: 2 }), [`${c}...${a}`]: comparison(c, a, { by: 1 }) } };
  const stale = await pollingCLI(t, { phases: [
    { from: 0, fixture: { ...behind, ...pending }, deployed: a },
    { from: 90, fixture: { ...behind, ...pending }, deployed: c },
    { from: 100, fixture: behind, deployed: c }] });
  assert.deepEqual([stale.status, stale.code, stale.output, stale.minutes], ['stale', 0, 'decision=stale\n', 90]);
});

// D10491 (#10491): while an older candidate waits, a newer main commit with its six checks makes it stand down.
const older = (newer, extra = {}) => ({ main: b, compares: near(), newer, ...extra });
const standDown = (fixture, deployed = c, onRead) => verifyCandidate(a, actions({ ...fixture, onRead }), async () => deployed, { standDown: true });
const [tip, second, third] = lineOf(b, 3);

test('D10491: of two verified candidates the newer ships and the older stands down, whichever is judged first', async () => {
  const newest = () => verifyCandidate(b, actions({ candidate: b }), async () => c, { standDown: true });
  const oldest = () => standDown(older({ 0: 'verified' }));
  for (const order of [[newest, oldest], [oldest, newest]]) {
    const reports = {};
    for (const judge of order) { const report = await judge(); reports[report.candidate] = report; }
    assert.equal(reports[b].status, 'verified');
    assert.deepEqual(reports[a], { candidate: a, status: 'superseded', main: b, behind_by: 3, superseded_by: b });
  }
});

test('D10491: any verified commit ahead counts, and the newest one is named', async () => {
  assert.equal((await standDown(older({ 2: 'verified' }))).superseded_by, third);
  assert.equal((await standDown(older({ 1: 'verified', 2: 'verified' }))).superseded_by, second);
  assert.equal((await standDown(older({ 0: { file: 'ci.yml', job: { conclusion: 'failure' } }, 1: 'verified' }))).superseded_by, second);
  assert.equal(tip, b);
});

test('D10491: a newer commit short of any one of the six checks leaves the older candidate as it was', async () => {
  const files = Object.keys(contexts);
  const short = [{}, ...files.flatMap(file => [{ status: 'in_progress', conclusion: null }, { conclusion: 'failure' }, { conclusion: 'cancelled' }, { head_sha: c }]
    .map(job => ({ 0: { file, job } }))), ...files.map(file => ({ 0: { file, run: { conclusion: 'cancelled' } } })),
  { 0: { file: 'ci.yml', run: { event: 'workflow_dispatch' } } }, { 0: { file: 'gitleaks.yml', run: { head_repository: { full_name: 'Example/StudioOS' } } } }];
  for (const newer of short) assert.equal((await standDown(older(newer))).status, 'verified', JSON.stringify(newer));
  assert.equal((await standDown(older({}, { missing: true }))).status, 'waiting');
});

test('D10491: a newer commit whose release run ended, or never started, replaces nothing', async () => {
  // D7887 part 2 lets one candidate wait and cancels the one it replaces: that commit can be green and never ship.
  const ended = conclusion => ({ status: 'completed', conclusion });
  for (const run of [null, ...['cancelled', 'failure', 'success', 'skipped'].map(ended)]) {
    assert.equal((await standDown(older({ 0: 'verified' }, { released: { 0: run } }))).status, 'verified', JSON.stringify(run));
  }
  for (const status of ['queued', 'pending', 'waiting', 'in_progress']) {
    assert.equal((await standDown(older({ 0: 'verified' }, { released: { 0: { status } } }))).superseded_by, b, status);
  }
  const both = older({ 0: 'verified', 1: 'verified' }, { released: { 0: ended('cancelled') } });
  assert.equal((await standDown(both)).superseded_by, second, 'the next one that can still ship');
  const get = actions(older({ 0: 'verified' }));
  await assert.rejects(verifyCandidate(a, async path => (/worker-deploy\.yml/.test(path) ? {} : get(path)), async () => c, { standDown: true }), /unreadable/);
});

test('D10491: an unreadable listing of the newer commits neither stands down nor admits', async () => {
  const good = { status: 'ahead', ahead_by: 3, behind_by: 0, base_commit: { sha: a }, commits: lineOf(b, 3).map((sha, i, line) => ({ sha, parents: [{ sha: line[i + 1] ?? a }] })) };
  const key = `${a}...${b}`, compares = reply => near({ [key]: reply });
  assert.equal((await standDown(older({ 0: 'verified' }, { compares: compares(good) }))).status, 'superseded', 'the control reply is readable');
  for (const reply of [null, { ...good, status: 'diverged' }, { ...good, behind_by: 1 }, { ...good, ahead_by: 2 }, { ...good, commits: undefined },
    { ...good, commits: good.commits.slice(1) }, { ...good, commits: good.commits.map(x => ({ sha: x.sha })) },
    { ...good, commits: good.commits.map(x => ({ ...x, parents: [{ sha: b }] })) }]) {
    await assert.rejects(standDown(older({ 0: 'verified' }, { compares: compares(reply) })), /unreadable|failed/, JSON.stringify(reply));
  }
  const get = actions(older({ 0: 'verified' }));
  const noRuns = async path => /ci\.yml\/runs\?event/.test(path) ? {} : get(path);
  await assert.rejects(verifyCandidate(a, noRuns, async () => c, { standDown: true }), /unreadable/);
});

test('D10491: one round spends at most MAX_NEWER_READS on the newer commits, and running out decides nothing', async () => {
  assert.equal(MAX_NEWER_READS, 13);
  const count = async (newer, by) => {
    const reads = [];
    const report = await standDown({ main: b, newer, compares: near({ [`${b}...${a}`]: comparison(b, a, { by, hours: 1 }) }) }, c, path => reads.push(path));
    const own = path => path.includes(`head_sha=${a}`) || /\/runs\/1[123]\//.test(path) || path.endsWith('/main') || path.endsWith(`...${a}`);
    return [report.status, reads.filter(path => !own(path)).length];
  };
  const red = { file: 'ci.yml', job: { conclusion: 'failure' } };
  const reds = n => Object.fromEntries(Array.from({ length: n }, (_, i) => [i, red]));
  assert.deepEqual(await count({ 0: 'verified' }, 1), ['superseded', 8]);
  // Two listings and one read for each commit whose CI is red, then six for the verified one: the most that fits.
  assert.deepEqual(await count({ ...reds(5), 5: 'verified' }, 6), ['superseded', 13]);
  assert.deepEqual(await count({ ...reds(6), 6: 'verified' }, 7), ['verified', 9]);
  assert.deepEqual(await count(reds(20), 30), ['verified', 13]);
});

test('D10491: only the waiting admission stands down; a lock recheck and --wait judge the candidate alone', async t => {
  const fixture = older({ 0: 'verified' });
  const first = await admissionCLI(t, { fixture, deployed: c });
  assert.deepEqual([first.code, first.output], [0, 'decision=superseded\n']);
  assert.ok(first.summary.includes(`\`${a}\` was superseded by \`${b}\``) && first.summary.includes('all six required checks'));
  assert.ok(first.stdout.includes(`::notice title=StudioOS release outcome v1::superseded initial 31 2 ${a} ${b}\n`));
  // The marker and the summary name the commit that replaced it, which is not always the tip.
  const middle = await admissionCLI(t, { fixture: older({ 2: 'verified' }), deployed: c });
  assert.ok(middle.stdout.includes(`superseded initial 31 2 ${a} ${third}\n`) && middle.summary.includes(`\`${third}\``));
  for (const mode of ['--once', '--wait']) {
    const result = await admissionCLI(t, { mode, stage: 'production-lock', fixture, deployed: c });
    assert.deepEqual([JSON.parse(result.stdout).status, result.code, result.output], ['verified', 0, ''], mode);
  }
  // Production's own order still wins: a candidate older than what is served is stale, not superseded.
  const stale = await standDown(older({ 0: 'verified' }, { compares: near({ [`${c}...${a}`]: comparison(c, a, { status: 'behind' }) }) }));
  assert.equal(stale.status, 'stale');
});

test('D10491: a waiting older candidate ends at the first poll after the newer one verifies', async t => {
  const result = await pollingCLI(t, { phases: [
    { from: 0, fixture: older({ 0: { file: 'ci.yml', job: { status: 'in_progress', conclusion: null } } }, pending), deployed: c },
    { from: 45, fixture: older({ 0: 'verified' }, pending), deployed: c }] });
  assert.deepEqual([result.status, result.code, result.output, result.minutes, result.report.superseded_by], ['superseded', 0, 'decision=superseded\n', 45, b]);
  // Nothing newer verifies: it waits for its own checks and ships, as before.
  const alone = await pollingCLI(t, { phases: [
    { from: 0, fixture: older({ 0: { file: 'ci.yml', job: { conclusion: 'failure' } } }, pending), deployed: c },
    { from: 60, fixture: older({ 0: { file: 'ci.yml', job: { conclusion: 'failure' } } }), deployed: c }] });
  assert.deepEqual([alone.status, alone.output, alone.minutes], ['verified', 'decision=verified\n', 60]);
});
