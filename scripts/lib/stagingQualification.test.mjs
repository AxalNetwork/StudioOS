/**
 * D7149 (#7149): the staging qualification probes, driven from the fake
 * staging in `stagingQualificationFixtures.mjs` with no live call — the
 * release contract, the production refusals, one retry with both attempts
 * kept, each probe's verdict, the sign-in round trip that works only because
 * the token row was swapped, and deliberate failures caught. The CLI is run
 * only on inputs it refuses before any request.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  PROBES, RESULT_NAME, apiHealthVerdict, cookieHeader, databaseIdProblem, driftVerdict, dryRunVerdict,
  probeAddress, qualificationResult, readRelease, runQualification, schemaParityVerdict, signInRoundTrip,
  spaLiveVerdict, summaryMarkdown, targetProblems, withOneRetry,
} from './stagingQualification.mjs';
import { BASE, OLD_SHA, RUN, SHA, fakeStaging, outputs, production, release } from './stagingQualificationFixtures.mjs';
import { RUN_ID_RE } from './agentSyntheticFixtures.mjs';

const ROOT = resolve(import.meta.dirname, '../..');
const ok = (raw) => { const r = readRelease(raw); assert.equal(r.ok, true, JSON.stringify(r.problems)); return r.release; };

test('the release contract: a good file reads, and each bad field is named', () => {
  assert.deepEqual(ok(release()), { ...release(), base_url: BASE });
  assert.equal(ok(release({ base_url: `${BASE}/` })).base_url, BASE);
  const bad = (over, re) => {
    const r = readRelease(release(over));
    assert.equal(r.ok, false);
    assert.ok(r.problems.some((p) => re.test(p)), `${JSON.stringify(over)} → ${r.problems}`);
  };
  bad({ sha: 'abc' }, /^sha /);
  bad({ worker_version_id: 'v1' }, /worker_version_id/);
  bad({ base_url: 'http://studioos-preview.x.workers.dev' }, /bare https origin/);
  bad({ base_url: `${BASE}/api` }, /bare https origin/);
  bad({ base_url: 'not a url' }, /not a URL/);
  bad({ d1_name: '' }, /d1_name/);
  bad({ fixture_run: 'STG' }, /fixture_run/);
  assert.equal(readRelease(null).ok, false);
});

test('production is refused by host and by database, each on its own', () => {
  const prod = production();
  assert.deepEqual(targetProblems(ok(release()), prod), []);
  for (const host of ['https://axal.vc', 'https://app.axal.vc']) {
    assert.match(targetProblems(ok(release({ base_url: host })), prod).join(), /production host/);
  }
  assert.match(targetProblems(ok(release({ base_url: 'https://studioos.axal-test.workers.dev' })), prod).join(), /not the studioos-preview/);
  assert.match(targetProblems(ok(release({ base_url: 'https://studioos-preview.a.workers.dev.evil.example' })), prod).join(), /not the studioos-preview/);
  assert.match(targetProblems(ok(release({ d1_name: 'studioos-db' })), prod).join(), /production database/);
  assert.match(targetProblems(ok(release({ d1_name: 'studioos-fr' })), prod).join(), /not studioos-db-preview/);
  assert.equal(databaseIdProblem('16a23acd-c82e-4ff1-a6c0-408e3eb014c8', prod), 'the staging D1 resolved to a production database id');
  assert.match(databaseIdProblem('nope', prod), /not a UUID/);
  assert.equal(databaseIdProblem('11111111-2222-3333-4444-555555555555', prod), null);
});

test('the probe address is a fixture address of the run, one per commit', () => {
  const a = probeAddress(RUN, SHA);
  assert.equal(a, `syn-${RUN}-qualaaaaaaaa@synthetic.invalid`);
  assert.ok(a.startsWith(`syn-${RUN}-`) && a.endsWith('@synthetic.invalid'));
  assert.notEqual(probeAddress(RUN, OLD_SHA), a);
  assert.ok(RUN_ID_RE.test(RUN));
  assert.throws(() => probeAddress('BAD', SHA));
});

test('one retry: both attempts are kept, a cannot-run is not retried, a throw is a failure', async () => {
  let t = 0;
  const slept = [];
  const opts = { now: () => (t += 10), sleep: async (ms) => slept.push(ms), retryMs: 1234 };
  const seq = (...outs) => { let i = 0; return async () => { const o = outs[i++]; if (o instanceof Error) throw o; return o; }; };

  const first = await withOneRetry('p', seq({ ok: true, detail: 'fine' }), opts);
  assert.equal(first.status, 'pass');
  assert.equal(first.attempts.length, 1);
  assert.deepEqual(slept, []);

  const blip = await withOneRetry('p', seq({ ok: false, detail: 'reset' }, { ok: true, detail: 'fine' }), opts);
  assert.equal(blip.status, 'pass_after_retry');
  assert.deepEqual(blip.attempts.map((a) => [a.attempt, a.outcome, a.detail]), [[1, 'fail', 'reset'], [2, 'pass', 'fine']]);
  assert.deepEqual(slept, [1234]);
  assert.equal(blip.duration_ms, blip.attempts[0].duration_ms + blip.attempts[1].duration_ms);
  assert.ok(blip.duration_ms > 0);

  const real = await withOneRetry('p', seq({ ok: false, detail: 'x' }, new Error('boom')), opts);
  assert.equal(real.status, 'fail');
  assert.deepEqual(real.attempts.map((a) => a.outcome), ['fail', 'fail']);
  assert.equal(real.attempts[1].detail, 'threw: boom');

  slept.length = 0;
  const cannot = await withOneRetry('p', seq({ cannotRun: true, detail: 'no token' }, { ok: true }), opts);
  assert.equal(cannot.status, 'cannot_run');
  assert.equal(cannot.attempts.length, 1);
  assert.deepEqual(slept, []);

  const vague = await withOneRetry('p', seq({ detail: 'no ok field' }, { ok: 'yes' }), opts);
  assert.equal(vague.status, 'fail', 'only ok === true passes');
  assert.deepEqual(vague.attempts.map((a) => a.outcome), ['fail', 'fail']);
});

test('API health: health ok and the published sha served (D9191: the public body carries no bindings)', () => {
  const health = { status: 200, body: JSON.stringify({ status: 'ok', app: 'StudioOS API', runtime: 'Cloudflare Workers' }) };
  const version = (sha) => ({ status: 200, body: JSON.stringify({ sha }) });
  assert.equal(apiHealthVerdict({ health, version: version(SHA), sha: SHA }).ok, true);
  assert.match(apiHealthVerdict({ health, version: version(OLD_SHA), sha: SHA }).detail, /served sha bbbbbbbbbbbb is not the deployed sha aaaaaaaaaaaa/);
  assert.match(apiHealthVerdict({ health, version: version(null), sha: SHA }).detail, /no commit sha/);
  assert.match(apiHealthVerdict({ health: { status: 503, body: '{}' }, version: version(SHA), sha: SHA }).detail, /HTTP 503/);
  assert.match(apiHealthVerdict({ health: { status: 200, body: '<html>' }, version: version(SHA), sha: SHA }).detail, /status "ok"/);
  assert.match(apiHealthVerdict({ health: { status: 200, body: '{"status":"down"}' }, version: version(SHA), sha: SHA }).detail, /status "ok"/);
  // The D1 binding is sign_in_round_trip's to prove (a row written and read through the Worker), not this probe's.
  assert.ok(PROBES.indexOf('sign_in_round_trip') > PROBES.indexOf('api_health'));
});

test('shell routes: check-spa-live\'s exit code decides, and its FAIL lines are the detail', () => {
  assert.deepEqual(spaLiveVerdict({ status: 0, stdout: outputs.SPA_PASS }), { ok: true, detail: '2 checks passed' });
  const fail = spaLiveVerdict({ status: 1, stdout: outputs.SPA_PASS, stderr: outputs.SPA_FAIL });
  assert.equal(fail.ok, false);
  assert.match(fail.detail, /exited 1: 1 FAIL line\(s\): https:\/\/x\/login — missing security header x-frame-options/);
  assert.equal(spaLiveVerdict({ status: 0, stdout: '' }).ok, false, 'an exit 0 that checked nothing is not a pass');
  assert.equal(spaLiveVerdict({ status: null }).cannotRun, true);
});

test('schema parity: the drift check matches and the dry run has nothing pending', () => {
  assert.equal(driftVerdict({ status: 0, stdout: outputs.DRIFT_PASS }).ok, true);
  assert.equal(driftVerdict({ status: 0, stdout: 'nothing' }).ok, false, 'exit 0 without the success line is not a pass');
  const differs = driftVerdict({ status: 1, stderr: outputs.DRIFT_FAIL });
  assert.equal(differs.ok, false);
  assert.match(differs.detail, /exited 1; 2 difference/);
  assert.equal(driftVerdict({ status: 2, stderr: 'could not read' }).cannotRun, true);

  assert.deepEqual(dryRunVerdict({ status: 0, stdout: outputs.dryRun(0) }), { ok: true, detail: '903 applied, 0 pending' });
  assert.match(dryRunVerdict({ status: 0, stdout: outputs.dryRun(2) }).detail, /^2 migration\(s\) pending/);
  assert.equal(dryRunVerdict({ status: 0, stdout: 'no plan' }).ok, false);
  assert.equal(dryRunVerdict({ status: 1, stdout: 'auth error' }).cannotRun, true);
  assert.equal(dryRunVerdict({ status: 1, stdout: outputs.dryRun(0) }).ok, false);

  const pass = { ok: true, detail: 'a' };
  assert.equal(schemaParityVerdict(pass, pass).ok, true);
  assert.equal(schemaParityVerdict(pass, { ok: false, detail: 'b' }).ok, false);
  assert.equal(schemaParityVerdict({ cannotRun: true, detail: 'c' }, { ok: false, detail: 'b' }).cannotRun, true);
});

test('the session cookie header keeps only name=value pairs', () => {
  assert.equal(cookieHeader(['a=1; HttpOnly; Path=/', 'b=2; Secure', 'junk', '=x']), 'a=1; b=2');
  assert.equal(cookieHeader([]), '');
});

test('sign-in round trip: it signs in only because the token row was swapped', async () => {
  const s = fakeStaging();
  const address = probeAddress(RUN, SHA);
  const out = await signInRoundTrip({ base: BASE, address, ...s.effects });
  assert.deepEqual(out, { ok: true, detail: 'signed in as the probe address through /onboarding/chat' });
  assert.equal(s.tokens.length, 1);
  assert.equal(s.tokens[0].used_at, 'now', 'the link was claimed through the route');
  assert.deepEqual(s.calls.fetch.map((u) => new URL(u).pathname), ['/api/auth/magic/start', '/api/auth/magic/verify', '/api/auth/me']);

  // Without the swap the route's own (unseen) hash stays, and verify refuses.
  const noSwap = fakeStaging();
  const d1 = async (sql, p) => (/^UPDATE/.test(sql) ? { ok: true, rows: [], changes: 1 } : noSwap.effects.d1(sql, p));
  const refused = await signInRoundTrip({ base: BASE, address, ...noSwap.effects, d1 });
  assert.deepEqual(refused, { ok: false, detail: '/magic/verify refused the link: magic_error=expired' });
});

test('sign-in round trip: each broken step is caught and named', async () => {
  const address = probeAddress(RUN, SHA);
  const tryWith = (knobs, over = {}) => { const s = fakeStaging(knobs); return signInRoundTrip({ base: BASE, address, ...s.effects, ...over }); };
  assert.match((await tryWith({ startStatus: 429 })).detail, /HTTP 429, not 202/);
  assert.match((await tryWith({ writeRow: false })).detail, /wrote no token row/);
  assert.deepEqual(await tryWith({ d1Down: true }), { cannotRun: true, detail: 'D1 read: HTTP 403' });
  assert.match((await tryWith({ meEmail: 'someone@else.example' })).detail, /different account/);
  assert.match((await tryWith({ verifyLocation: '/dashboard' })).detail, /redirected to \/dashboard without magic=ok/);
  assert.match((await tryWith({ verifyCookies: false })).detail, /set no session cookie/);
  const s = fakeStaging();
  const zero = async (sql, p) => (/^UPDATE/.test(sql) ? { ok: true, rows: [], changes: 0 } : s.effects.d1(sql, p));
  assert.match((await signInRoundTrip({ base: BASE, address, ...s.effects, d1: zero })).detail, /changed 0 row\(s\), not 1/);
  const failRead = async () => ({ ok: false, why: 'HTTP 500' });
  assert.deepEqual(await tryWith({}, { d1: failRead }), { ok: false, detail: 'D1 read: HTTP 500' });
});

test('the runner: every probe passes on a healthy staging, in order, with the contract fields', async () => {
  const s = fakeStaging();
  const r = await runQualification({ release: ok(release()), production: production(), effects: s.effects, retryMs: 0 });
  assert.equal(r.result, RESULT_NAME);
  assert.equal(r.verdict, 'pass');
  assert.equal(r.exit, 0);
  assert.deepEqual(r.rows.map((x) => [x.probe, x.status]), PROBES.map((p) => [p, 'pass']));
  assert.equal(r.sha, SHA);
  assert.equal(r.worker_version_id, release().worker_version_id);
  assert.ok(r.rows.every((x) => x.duration_ms > 0 && x.attempts.length === 1));
  assert.ok(Date.parse(r.finished_at) > Date.parse(r.started_at));
  const spa = s.calls.run.find((c) => c.script === 'scripts/check-spa-live.mjs');
  assert.deepEqual(spa.args, [BASE]);
  assert.equal(spa.env.SMOKE_EXPECT_SHA, SHA);
  assert.equal(spa.env.SMOKE_RETRIES, '1', 'the runner\'s retry is the only one');
  assert.equal(s.calls.run.find((c) => c.script === 'scripts/check-baseline-drift.mjs').env.DRIFT_D1_NAME, 'studioos-db-preview');
  assert.deepEqual(s.calls.run.find((c) => c.script === 'scripts/migrate-d1.mjs').args, ['--preview', '--dry-run']);
});

test('the runner: a deliberate failure (the previous build still served) fails, with both attempts', async () => {
  const s = fakeStaging({ servedSha: OLD_SHA });
  const r = await runQualification({ release: ok(release()), production: production(), effects: s.effects, retryMs: 0 });
  assert.equal(r.verdict, 'fail');
  assert.equal(r.exit, 1);
  const health = r.rows.find((x) => x.probe === 'api_health');
  assert.equal(health.status, 'fail');
  assert.equal(health.attempts.length, 2);
  assert.ok(health.attempts.every((a) => /is not the deployed sha/.test(a.detail)));
  assert.ok(r.rows.filter((x) => x.probe !== 'api_health').every((x) => x.status === 'pass'), 'one broken probe does not hide the others');
});

test('the runner: a blip passes on the retry and says so; pending migrations fail schema parity', async () => {
  const blip = await runQualification({ release: ok(release()), production: production(), effects: fakeStaging({ healthStatus: [503] }).effects, retryMs: 0 });
  assert.equal(blip.exit, 0);
  assert.deepEqual(blip.rows[0].attempts.map((a) => a.outcome), ['fail', 'pass']);
  assert.equal(blip.rows[0].status, 'pass_after_retry');

  const pending = await runQualification({ release: ok(release()), production: production(), effects: fakeStaging({ pending: 3 }).effects, retryMs: 0 });
  assert.equal(pending.exit, 1);
  assert.equal(pending.rows.find((x) => x.probe === 'schema_parity').status, 'fail');

  const headers = await runQualification({ release: ok(release()), production: production(), effects: fakeStaging({ spa: { status: 1, stdout: '', stderr: outputs.SPA_FAIL } }).effects, retryMs: 0 });
  assert.equal(headers.rows.find((x) => x.probe === 'shell_routes').status, 'fail');
});

test('the runner: no D1 credential is a cannot-run (exit 2), never a pass', async () => {
  const s = fakeStaging();
  const r = await runQualification({ release: ok(release()), production: production(), effects: { ...s.effects, d1: null }, retryMs: 0 });
  assert.equal(r.verdict, 'cannot_run');
  assert.equal(r.exit, 2);
  assert.equal(r.rows.find((x) => x.probe === 'sign_in_round_trip').status, 'cannot_run');
});

test('the runner: a production target makes no request at all', async () => {
  for (const over of [{ base_url: 'https://axal.vc' }, { d1_name: 'studioos-db' }]) {
    const s = fakeStaging();
    const r = await runQualification({ release: ok(release(over)), production: production(), effects: s.effects, retryMs: 0 });
    assert.equal(r.exit, 2);
    assert.ok(r.refused.length > 0);
    assert.deepEqual([s.calls.fetch.length, s.calls.d1.length, s.calls.run.length], [0, 0, 0]);
  }
});

test('the result: a missing row fails, and the summary has one row per probe', () => {
  const rows = [{ probe: 'api_health', status: 'pass', duration_ms: 5, attempts: [{ attempt: 1, outcome: 'pass', duration_ms: 5, detail: 'a | b' }] }];
  const r = qualificationResult({ release: ok(release()), rows, startedAt: 's', finishedAt: 'f' });
  assert.equal(r.verdict, 'fail');
  assert.deepEqual(r.missing, PROBES.slice(1));
  const md = summaryMarkdown(r);
  assert.match(md, /^### staging qualification: fail/);
  assert.match(md, /\| api_health \| pass \| pass, 5 ms: a \\\| b \| — \|/);
  for (const p of PROBES.slice(1)) assert.match(md, new RegExp(`\\| ${p} \\| missing \\|`));
  assert.match(md, /synthetic data only/);
  // A detail that already holds `\|` stays one cell: its backslash is escaped before the pipe.
  const tricky = summaryMarkdown(qualificationResult({ release: ok(release()), startedAt: 's', finishedAt: 'f',
    rows: [{ probe: 'api_health', status: 'fail', duration_ms: 1, attempts: [{ attempt: 1, outcome: 'fail', duration_ms: 1, detail: 'x\\| y' }] }] }));
  const line = tricky.split('\n').find((l) => l.startsWith('| api_health |'));
  assert.equal(line, '| api_health | fail | fail, 1 ms: x\\\\\\| y | — |');
});

test('the CLI refuses before any request: a bad release file, and a production target', () => {
  const dir = mkdtempSync(join(tmpdir(), 'stgq-'));
  const cli = (file) => spawnSync(process.execPath, ['scripts/staging-qualification.mjs', '--release', file, '--out', join(dir, 'out.json')], {
    cwd: ROOT, encoding: 'utf8', env: { ...process.env, CLOUDFLARE_API_TOKEN: '', CLOUDFLARE_ACCOUNT_ID: '', GITHUB_STEP_SUMMARY: '' }, timeout: 30_000,
  });
  const missing = cli(join(dir, 'nope.json'));
  assert.equal(missing.status, 2);
  assert.match(missing.stderr, /cannot run: cannot read --release/);
  const prodFile = join(dir, 'prod.json');
  writeFileSync(prodFile, JSON.stringify(release({ base_url: 'https://axal.vc', d1_name: 'studioos-db' })));
  const prod = cli(prodFile);
  assert.equal(prod.status, 2);
  assert.match(prod.stderr, /refused: base_url axal\.vc is a production host/);
  assert.match(prod.stderr, /refused: d1_name studioos-db is a production database/);
});

test('the CLI reads production\'s targets from wrangler.toml itself', async () => {
  const { productionTargets } = await import('../staging-qualification.mjs');
  const t = productionTargets(readFileSync(join(ROOT, 'wrangler.toml'), 'utf8'));
  assert.ok(t.hosts.has('axal.vc') && t.hosts.has('app.axal.vc'));
  assert.ok(t.d1Names.has('studioos-db'));
  assert.ok(!t.d1Names.has('studioos-db-preview'));
  assert.equal(t.d1Ids.size, 1);
});
