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
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { crc32 } from 'node:zlib';
import {
  LAST_ACTIVE_BEFORE, LAST_ACTIVE_SENTINEL, PROBES, RESULT_NAME, apiHealthVerdict, cookieHeader, csrfToken, databaseIdProblem, driftDifferences, driftVerdict,
  dryRunVerdict, probeAddress, probePng, qualificationResult, readRelease, runQualification, schemaParityVerdict,
  signInRoundTrip, spaLiveVerdict, storageReachability, summaryMarkdown, targetProblems, withOneRetry,
} from './stagingQualification.mjs';
import { BASE, OLD_SHA, RUN, SHA, fakeStaging, outputs, production, release } from './stagingQualificationFixtures.mjs';
import { validateRecord } from './stagingShadow.mjs';
import { RUN_ID_RE } from './agentSyntheticFixtures.mjs';

const ROOT = resolve(import.meta.dirname, '../..');
const ok = (raw) => { const r = readRelease(raw); assert.equal(r.ok, true, JSON.stringify(r.problems)); return r.release; };

test('the release contract: a good file reads, and each bad field is named', () => {
  const { sha, worker_version_id, base_url, d1_name, fixture_run } = release();
  assert.deepEqual(ok(release()), { sha, worker_version_id, base_url, d1_name, fixture_run });
  assert.equal(base_url, BASE);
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

test('a record #7148 calls failed or malformed is never probed, by its own validator', () => {
  const refused = (raw, re) => {
    const r = readRelease(raw);
    assert.equal(r.ok, false);
    assert.ok(r.problems.some((p) => re.test(p)), `${re} not in ${r.problems}`);
  };
  for (const phase of ['migrations', 'publish']) {
    const failed = release({}, { phases: { [phase]: 'failure' } });
    assert.deepEqual(validateRecord(failed), [], `${phase}: #7148 calls this a valid failed record`);
    refused(failed, /^outcome is "failed", not "published"$/);
  }
  refused(release({}, { deployLog: `${BASE}\naxal.vc (custom domain)\nCurrent Version ID: 11111111-2222-3333-4444-555555555555\n` }), /^outcome is "failed"/);
  refused(release({ worker_deploy_version: OLD_SHA }), /^record: worker_deploy_version is not the candidate$/);
  refused(release({ cannot_prove: [] }), /^record: cannot_prove/);
  refused(release({ schema: undefined }), /^record: schema/);
  refused(release({ worker_version_id: null }), /^record: published without/);
  refused(release({ base_url: 'https://axal.vc' }), /^record: base_url is not the bare staging/);
});

test('the CLI refuses a failed release before any request and writes no result', () => {
  const dir = mkdtempSync(join(tmpdir(), 'staging-7149-'));
  const file = join(dir, 'staging-release.json');
  const out = join(dir, 'result.json');
  const calls = join(dir, 'calls');
  const trap = join(dir, 'trap.mjs');
  writeFileSync(trap, `import { appendFileSync } from 'node:fs'; globalThis.fetch = async (u) => { appendFileSync(${JSON.stringify(calls)}, String(u)); throw new Error('no network in this test'); };`);
  for (const bad of [release({}, { phases: { publish: 'failure' } }), release({ worker_deploy_version: OLD_SHA })]) {
    writeFileSync(file, JSON.stringify(bad));
    const r = spawnSync(process.execPath, ['--import', trap, 'scripts/staging-qualification.mjs', '--release', file, '--out', out], {
      cwd: ROOT, encoding: 'utf8', env: { PATH: process.env.PATH, CLOUDFLARE_API_TOKEN: 'synthetic', CLOUDFLARE_ACCOUNT_ID: 'synthetic' },
    });
    assert.equal(r.status, 2, r.stderr);
    assert.equal(existsSync(calls), false, 'a refused release was contacted');
    assert.equal(existsSync(out), false, 'a refused release produced a result');
  }
});

test('production is refused by host and by database, each on its own', () => {
  const prod = production();
  assert.deepEqual(targetProblems(ok(release()), prod), []);
  for (const host of ['https://axal.vc', 'https://app.axal.vc']) {
    assert.match(targetProblems({ ...ok(release()), ...{ base_url: host } }, prod).join(), /production host/);
  }
  assert.match(targetProblems({ ...ok(release()), ...{ base_url: 'https://studioos.axal-test.workers.dev' } }, prod).join(), /not the studioos-preview/);
  assert.match(targetProblems({ ...ok(release()), ...{ base_url: 'https://studioos-preview.a.workers.dev.evil.example' } }, prod).join(), /not the studioos-preview/);
  assert.match(targetProblems({ ...ok(release()), ...{ d1_name: 'studioos-db' } }, prod).join(), /production database/);
  assert.match(targetProblems({ ...ok(release()), ...{ d1_name: 'studioos-fr' } }, prod).join(), /not studioos-db-preview/);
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
  assert.equal(differs.detail, 'check-baseline-drift exited 1; 2 object(s) on staging only, 1 object(s) missing from staging');
  // The headings are the script's own: one it rewords would go uncounted, so each is held to its source.
  const script = readFileSync(join(ROOT, 'scripts/check-baseline-drift.mjs'), 'utf8');
  const headings = [...script.matchAll(/console\.error\(`\\n( {2}[^`]*\(\$\{[^}]*\.length\}\)[^`]*)`\)/g)]
    .map((m) => m[1].replace('${BASELINE}', 'schema_baseline.sql').replace(/\$\{[^}]*\.length\}/, '7'));
  assert.equal(headings.length, 6);
  for (const line of headings) assert.equal(driftDifferences(line).length, 1, `not counted: ${line}`);
  assert.equal(new Set(headings.flatMap((l) => driftDifferences(l))).size, 6, 'two directions share a name');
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

test('the CSRF token is the CSRF cookie\'s value, HQ or branch', () => {
  assert.equal(csrfToken(['studioos_auth=j; HttpOnly', 'studioos_csrf=t0k; Secure']), 't0k');
  assert.equal(csrfToken(['studioos_csrf_fr=b1; Secure']), 'b1');
  assert.equal(csrfToken(['studioos_auth=j', 'studioos_csrf=; Secure']), null, 'an empty value is no token');
  assert.equal(csrfToken(['studioos_auth=j']), null);
  assert.equal(csrfToken([]), null);
});

test('the probe image is a valid PNG naming the commit and the attempt', () => {
  const png = probePng(SHA, 1);
  assert.deepEqual([...png.slice(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  // Walk the chunks: each CRC must match, and IEND ends the file.
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  const types = [];
  for (let at = 8; at < png.length;) {
    const len = view.getUint32(at);
    const typed = png.slice(at + 4, at + 8 + len);
    types.push(new TextDecoder().decode(typed.slice(0, 4)));
    assert.equal(view.getUint32(at + 8 + len), crc32(typed) >>> 0, `${types.at(-1)} CRC`);
    at += 12 + len;
  }
  assert.deepEqual(types, ['IHDR', 'tEXt', 'IDAT', 'IEND']);
  assert.ok(Buffer.from(png).includes(Buffer.from(`studioos staging qualification ${SHA} attempt 1`)));
  assert.notDeepEqual(probePng(SHA, 2), png, 'a retry writes other bytes');
  assert.notDeepEqual(probePng(OLD_SHA, 1), png, 'another commit writes other bytes');
});

const signedIn = async (knobs = {}) => {
  const s = fakeStaging(knobs);
  const address = probeAddress(RUN, SHA);
  const sign = await signInRoundTrip({ base: BASE, address, ...s.effects });
  assert.equal(sign.ok, true, sign.detail);
  const probe = (over = {}) => storageReachability({ base: BASE, address, session: sign.session, sha: SHA, ...s.effects, stampWaitMs: 1000, settleMs: 0, pollMs: 0, ...over });
  return { s, address, sign, probe };
};

test('storage: R2 and KV are each written and read back through existing routes with the sign-in session', async () => {
  const { s, address, probe } = await signedIn();
  const out = await probe();
  assert.deepEqual(out, { ok: true, detail: `R2: ${probePng(SHA).length} bytes written and read back; KV: throttle key written and read back` });
  assert.deepEqual(s.calls.fetch.slice(3).map((u) => new URL(u).pathname), ['/api/settings/headshot', `/api/settings/headshot/${s.users.get(address).uid}`, '/api/settings']);
  // What the Worker holds afterwards: the probe's exact bytes in R2, the throttle key in KV, the sentinel in D1.
  assert.deepEqual([...s.r2.values()].map((b) => Buffer.from(b).toString('hex')), [Buffer.from(probePng(SHA)).toString('hex')]);
  assert.deepEqual([...s.kv.keys()], [`last_active:${s.users.get(address).id}`]);
  assert.equal(s.users.get(address).last_active_at, LAST_ACTIVE_SENTINEL);
  // No probe-only route, header or flag: only the routes the SPA itself calls.
  assert.ok(s.calls.fetch.every((u) => /^\/api\/(auth\/(magic\/(start|verify)|me)|settings(\/headshot(\/[^/]+)?)?)$/.test(new URL(u).pathname)));
});

test('storage: a Last Active stamp that lands after the request is waited for, within the bound', async () => {
  const { probe } = await signedIn({ stampDelayReads: 2 });
  assert.equal((await probe()).ok, true);
  const late = await signedIn({ stampDelayReads: 1000 });
  let t = 0;
  assert.deepEqual(await late.probe({ now: () => (t += 400) }), { cannotRun: true, detail: NOT_ESTABLISHED });
});

const NOT_ESTABLISHED = "KV not established: no fresh Last Active stamp within 1000 ms of this run's request "
  + '(a throttle key an earlier request left, or a Last Active middleware that did not run); R2 passed';

test('storage: only a stamp this run caused counts; an earlier run\'s stamp or throttle key never passes KV (S39 review)', async () => {
  // The review's case: the probe user carries a stamp from an earlier run of the same commit, and nothing stamps now.
  // Before the baseline write this passed on the old stamp with KV empty; now the KV half is not established.
  const stale = await signedIn({ priorStamp: '2026-12-01 09:00:00', noStamp: true });
  assert.deepEqual(await stale.probe(), { cannotRun: true, detail: NOT_ESTABLISHED });
  assert.equal(stale.s.kv.size, 0, 'KV stayed empty');
  // Its control: no earlier stamp and no middleware is the same answer, not a pass.
  assert.deepEqual(await (await signedIn({ noStamp: true })).probe(), { cannotRun: true, detail: NOT_ESTABLISHED });
  // An earlier request's throttle key still in KV: this run's request cannot stamp, so KV is not established either.
  const primed = await signedIn({ priorStamp: '2026-12-01 09:00:00', kvPrimed: true });
  assert.deepEqual(await primed.probe(), { cannotRun: true, detail: NOT_ESTABLISHED });
  // An earlier stamp with a working middleware and no live key: the baseline is overwritten, this run stamps, it passes.
  const fine = await signedIn({ priorStamp: '2026-12-01 09:00:00' });
  assert.equal((await fine.probe()).ok, true);
  assert.equal(fine.s.users.get(fine.address).last_active_at, LAST_ACTIVE_SENTINEL);
  // The baseline must land on exactly the probe user's row.
  const none = async (sql, p) => (/^UPDATE users SET last_active_at = \? WHERE email = \?$/.test(sql) ? { ok: true, rows: [], changes: 0 } : fine.s.effects.d1(sql, p));
  assert.deepEqual(await fine.probe({ d1: none }), { ok: false, detail: 'the Last Active baseline write changed 0 row(s), not 1' });
});

test('storage: each broken store or step is caught and named (deliberate failures)', async () => {
  const fails = async (knobs, re) => {
    const { probe } = await signedIn(knobs);
    const out = await probe();
    assert.equal(out.ok, false, `${JSON.stringify(knobs)} passed`);
    assert.match(out.detail, re, JSON.stringify(knobs));
  };
  await fails({ r2PutStatus: 503 }, /^R2 write: POST \/api\/settings\/headshot answered HTTP 503$/);
  await fails({ r2GetStatus: 503 }, /^R2 read: GET \/api\/settings\/headshot\/:uid answered HTTP 503$/);
  await fails({ r2Corrupt: true }, /^R2 read: \d+ bytes came back, not the \d+ written$/);
  await fails({ kvLosesWrites: true }, /^KV read: the Worker stamped Last Active again/);
  await fails({ kvReadThrows: true }, /^KV read: the Worker stamped Last Active again/);
  await fails({ settingsStatus: 500 }, /^KV read: GET \/api\/settings with the session answered HTTP 500$/);
  await fails({ csrfCookie: false }, /set no CSRF cookie/);
});

test('storage: no session is a cannot-run, a refused CSRF and a D1 outage are named, and the sentinel must hit one row', async () => {
  const { s, address, sign, probe } = await signedIn();
  assert.deepEqual(await probe({ session: null }), { cannotRun: true, detail: 'no session: sign_in_round_trip did not pass' });
  assert.match((await probe({ session: { ...sign.session, csrf: 'wrong' } })).detail, /^R2 write: .* HTTP 403 csrf_failed$/);
  const down = async () => ({ ok: false, cannotRun: true, why: 'HTTP 403' });
  assert.deepEqual(await probe({ d1: down }), { cannotRun: true, detail: 'D1 write: HTTP 403' });
  const readDown = async (sql, p) => (/^SELECT last_active_at/.test(sql) ? down() : s.effects.d1(sql, p));
  assert.deepEqual(await probe({ d1: readDown }), { cannotRun: true, detail: 'D1 read: HTTP 403' });
  // A fresh fixture: the probes above left this run's throttle key in KV, so a further probe here cannot stamp.
  const z = await signedIn();
  const zero = async (sql, p) => (/^UPDATE users.*IS NOT NULL/.test(sql) ? { ok: true, rows: [], changes: 0 } : z.s.effects.d1(sql, p));
  assert.match((await z.probe({ d1: zero })).detail, /sentinel write changed 0 row\(s\), not 1/);
  const gone = async (sql, p) => (/^SELECT last_active_at/.test(sql) ? { ok: true, rows: [], changes: 0 } : s.effects.d1(sql, p));
  assert.deepEqual(await probe({ d1: gone }), { ok: false, detail: 'D1 read: no users row for the probe address' });
  assert.ok(s.users.has(address));
  // The read path must be the headshot route on staging itself, never a URL the answer supplies.
  for (const headshot_url of ['https://elsewhere.example/x.png', '/api/files/dl/abc', '', '/api/settings/headshot/a/../../x']) {
    const steered = async (url, init) => (init?.method === 'POST'
      ? { status: 200, text: async () => JSON.stringify({ ok: true, headshot_url }) }
      : s.effects.fetch(url, init));
    assert.deepEqual(await probe({ fetch: steered }), { ok: false, detail: 'R2 write: the route named no headshot read path' }, headshot_url);
  }
});

test('the runner: storage runs on the sign-in session, and without one it cannot run', async () => {
  const good = await runQualification({ release: ok(release()), production: production(), effects: fakeStaging().effects, retryMs: 0, storage: { settleMs: 0, pollMs: 0 } });
  assert.equal(good.rows.find((x) => x.probe === 'storage_reachability').status, 'pass');
  assert.ok(!JSON.stringify(good).includes('axal_auth'), 'the session never reaches the evidence');

  const noSignIn = await runQualification({ release: ok(release()), production: production(), effects: fakeStaging({ startStatus: 429 }).effects, retryMs: 0, storage: { settleMs: 0, pollMs: 0 } });
  assert.equal(noSignIn.rows.find((x) => x.probe === 'sign_in_round_trip').status, 'fail');
  const st = noSignIn.rows.find((x) => x.probe === 'storage_reachability');
  assert.equal(st.status, 'cannot_run');
  assert.equal(st.attempts[0].detail, 'no session: sign_in_round_trip did not pass');
  assert.equal(noSignIn.exit, 1, 'the sign-in failure still fails the result');

  const r2Down = await runQualification({ release: ok(release()), production: production(), effects: fakeStaging({ r2PutStatus: 503 }).effects, retryMs: 0, storage: { settleMs: 0, pollMs: 0 } });
  const row = r2Down.rows.find((x) => x.probe === 'storage_reachability');
  assert.equal(row.status, 'fail');
  assert.equal(row.attempts.length, 2, 'both attempts kept');
  assert.equal(r2Down.exit, 1);

  // A blip on the first read: the retry writes its own image (attempt 2) and passes, and says so.
  const s = fakeStaging();
  let reads = 0;
  const blippy = async (url, init) => (/\/api\/settings\/headshot\/[^/]+$/.test(new URL(url).pathname) && reads++ === 0
    ? { status: 502, text: async () => '', arrayBuffer: async () => new ArrayBuffer(0) }
    : s.effects.fetch(url, init));
  const retried = await runQualification({ release: ok(release()), production: production(), effects: { ...s.effects, fetch: blippy }, retryMs: 0, storage: { settleMs: 0, pollMs: 0 } });
  const st2 = retried.rows.find((x) => x.probe === 'storage_reachability');
  assert.equal(st2.status, 'pass_after_retry');
  assert.deepEqual(st2.attempts.map((a) => a.outcome), ['fail', 'pass']);
  assert.match(st2.attempts[0].detail, /^R2 read: .* HTTP 502$/);
  assert.deepEqual([...s.r2.values()].map((b) => Buffer.from(b).toString('hex')), [probePng(SHA, 1), probePng(SHA, 2)].map((b) => Buffer.from(b).toString('hex')));
});

test('sign-in round trip: it signs in only because the token row was swapped', async () => {
  const s = fakeStaging();
  const address = probeAddress(RUN, SHA);
  const out = await signInRoundTrip({ base: BASE, address, ...s.effects });
  assert.deepEqual(out, {
    ok: true,
    detail: 'signed in as the probe address through /onboarding/chat',
    session: { cookie: 'axal_auth=jwt-41; axal_csrf=c1', csrf: 'c1' },
  });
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
  const status = Object.fromEntries(r.rows.map((x) => [x.probe, x.status]));
  assert.deepEqual([status.shell_routes, status.schema_parity], ['pass', 'pass'], 'one broken probe does not hide the read-only ones');
  // The signed-in probes would write to staging and be recorded against a commit it does not serve.
  assert.deepEqual([status.sign_in_round_trip, status.storage_reachability], ['cannot_run', 'cannot_run']);
  assert.equal(s.calls.d1.length, 0, 'a write reached staging D1 under the wrong build');
  assert.ok(s.calls.fetch.every((c) => /\/api\/(health|public\/version)$/.test(String(c.url ?? c))), 'a signed-in request was sent to the wrong build');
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
  const storage = r.rows.find((x) => x.probe === 'storage_reachability');
  assert.equal(storage.status, 'cannot_run');
  assert.equal(storage.attempts[0].detail, 'no staging D1 credential (CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID)');
});

test('the runner: a production target makes no request at all', async () => {
  for (const over of [{ base_url: 'https://axal.vc' }, { d1_name: 'studioos-db' }]) {
    const s = fakeStaging();
    const r = await runQualification({ release: { ...ok(release()), ...over }, production: production(), effects: s.effects, retryMs: 0 });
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
  // The record's own validator refuses it first (D7149 part 3); `targetProblems` stays behind it, in the runner test.
  assert.match(prod.stderr, /cannot run: record: base_url is not the bare staging workers\.dev origin/);
  assert.match(prod.stderr, /cannot run: record: d1_name is not studioos-db-preview/);
});

test('the CLI reads production\'s targets from wrangler.toml itself', async () => {
  const { productionTargets } = await import('../staging-qualification.mjs');
  const t = productionTargets(readFileSync(join(ROOT, 'wrangler.toml'), 'utf8'));
  assert.ok(t.hosts.has('axal.vc') && t.hosts.has('app.axal.vc'));
  assert.ok(t.d1Names.has('studioos-db'));
  assert.ok(!t.d1Names.has('studioos-db-preview'));
  assert.equal(t.d1Ids.size, 1);
});

// #10473: a retry may pass only after this run's own Last Active baseline is confirmed.
const BASELINE_SQL = /^UPDATE users SET last_active_at = \? WHERE email = \?$/;
const runStorage = async (s, d1) => (await runQualification({ release: ok(release()), production: production(), effects: { ...s.effects, d1 }, retryMs: 0, storage: { settleMs: 0, pollMs: 0, stampWaitMs: 1000 } }))
  .rows.find((x) => x.probe === 'storage_reachability');

test('storage (#10473): a first attempt whose baseline write failed is retried with its own baseline, never an earlier run\'s stamp', async () => {
  // The bug: an earlier run left a stamp, nothing stamps now, and attempt 1's baseline write changed 0 rows. The old
  // retry skipped the baseline, read the earlier run's stamp as fresh and ended pass_after_retry.
  for (const fault of ['zero rows', 'throws', 'two rows']) {
    const s = fakeStaging({ priorStamp: '2026-12-01 09:00:00', noStamp: true });
    let baselines = 0;
    const d1 = async (sql, p) => {
      if (BASELINE_SQL.test(sql) && baselines++ === 0) {
        if (fault === 'throws') throw new Error('D1 timeout');
        return { ok: true, rows: [], changes: fault === 'zero rows' ? 0 : 2 };
      }
      return s.effects.d1(sql, p);
    };
    const st = await runStorage(s, d1);
    assert.notEqual(st.status, 'pass_after_retry', `${fault}: passed on another run's stamp`);
    assert.notEqual(st.status, 'pass', fault);
    assert.equal(st.status, 'cannot_run', fault);
    assert.equal(baselines, 2, `${fault}: the retry wrote the baseline again`);
    assert.deepEqual(st.attempts.map((a) => a.baseline), ['unconfirmed', 'written'], fault);
    assert.deepEqual(st.attempts.map((a) => a.outcome), ['fail', 'cannot_run'], fault);
  }
});

test('storage (#10473): the retry confirms the baseline and passes on this run\'s own stamp', async () => {
  const s = fakeStaging({ priorStamp: '2026-12-01 09:00:00' });
  let baselines = 0;
  const d1 = async (sql, p) => (BASELINE_SQL.test(sql) && baselines++ === 0 ? { ok: true, rows: [], changes: 0 } : s.effects.d1(sql, p));
  const st = await runStorage(s, d1);
  assert.equal(st.status, 'pass_after_retry');
  assert.deepEqual(st.attempts.map((a) => [a.outcome, a.baseline]), [['fail', 'unconfirmed'], ['pass', 'written']]);
  assert.equal(st.attempts[0].detail, 'the Last Active baseline write changed 0 row(s), not 1');
});

test('storage (#10473): a baseline confirmed on neither attempt ends fail or cannot_run, never a pass', async () => {
  const s = fakeStaging();
  const zero = async (sql, p) => (BASELINE_SQL.test(sql) ? { ok: true, rows: [], changes: 0 } : s.effects.d1(sql, p));
  const st = await runStorage(s, zero);
  assert.equal(st.status, 'fail');
  assert.deepEqual(st.attempts.map((a) => [a.outcome, a.baseline]), [['fail', 'unconfirmed'], ['fail', 'unconfirmed']]);
  assert.equal(s.calls.fetch.filter((u) => /headshot/.test(u)).length, 0, 'no storage request without a baseline');
  const s2 = fakeStaging();
  const refused = async (sql, p) => (BASELINE_SQL.test(sql) ? { ok: false, cannotRun: true, why: 'HTTP 403' } : s2.effects.d1(sql, p));
  const st2 = await runStorage(s2, refused);
  assert.equal(st2.status, 'cannot_run');
  assert.deepEqual(st2.attempts.map((a) => [a.detail, a.baseline]), [['D1 write: HTTP 403', 'unconfirmed']]);
  const s3 = fakeStaging();
  const thrown = async (sql, p) => { if (BASELINE_SQL.test(sql)) throw new Error('D1 timeout'); return s3.effects.d1(sql, p); };
  assert.equal((await runStorage(s3, thrown)).status, 'fail');
});

test('storage (#10473): a confirmed baseline is kept, not rewritten, on the retry, and no address or stamp is recorded', async () => {
  const s = fakeStaging();
  let baselines = 0;
  const d1 = async (sql, p) => { if (BASELINE_SQL.test(sql)) baselines++; return s.effects.d1(sql, p); };
  let reads = 0;
  const blippy = async (url, init) => (/\/api\/settings\/headshot\/[^/]+$/.test(new URL(url).pathname) && reads++ === 0
    ? { status: 502, text: async () => '', arrayBuffer: async () => new ArrayBuffer(0) }
    : s.effects.fetch(url, init));
  const out = await runQualification({ release: ok(release()), production: production(), effects: { ...s.effects, d1, fetch: blippy }, retryMs: 0, storage: { settleMs: 0, pollMs: 0 } });
  const st = out.rows.find((x) => x.probe === 'storage_reachability');
  assert.equal(st.status, 'pass_after_retry');
  assert.equal(baselines, 1, 'the retry did not rewrite the baseline');
  assert.deepEqual(st.attempts.map((a) => a.baseline), ['written', 'kept']);
  const evidence = JSON.stringify(out);
  assert.ok(!evidence.includes(probeAddress(RUN, SHA)), 'no probe address in the evidence');
  for (const stamp of [LAST_ACTIVE_BEFORE, LAST_ACTIVE_SENTINEL]) assert.ok(!evidence.includes(stamp), `no stamp value ${stamp}`);
});

test('a redirect from staging is refused, so no probe request reaches another host', async () => {
  const { createServer } = await import('node:http');
  const listen = (handler) => new Promise((done) => { const srv = createServer(handler); srv.listen(0, '127.0.0.1', () => done(srv)); });
  const at = (srv) => `http://127.0.0.1:${srv.address().port}`;
  const reached = [];
  const other = await listen((req, res) => { reached.push(req.url); res.end('{}'); });
  const staging = await listen((req, res) => { res.writeHead(307, { location: `${at(other)}${req.url}` }); res.end(); });
  try {
    const s = fakeStaging();
    const inits = [];
    const redirecting = async (url, init) => { inits.push([new URL(url).pathname, init.redirect]); return fetch(url.replace(BASE, at(staging)), init); };
    const out = await runQualification({ release: ok(release()), production: production(), effects: { ...s.effects, fetch: redirecting }, retryMs: 0, storage: { polls: 1, pollMs: 0 } });
    assert.notEqual(out.exit, 0, 'a staging host that redirects does not pass');
    assert.deepEqual(reached, [], 'the other host was never asked');
    // The probes past the health check, on a healthy build: every request but the magic link refuses a redirect.
    inits.length = 0;
    const healthy = async (url, init) => { inits.push([new URL(url).pathname, init.redirect]); return s.effects.fetch(url, init); };
    await runQualification({ release: ok(release()), production: production(), effects: { ...s.effects, fetch: healthy }, retryMs: 0, storage: { polls: 1, pollMs: 0 } });
    assert.ok(inits.some(([path]) => path === '/api/auth/magic/start'), 'the sign-in probe ran');
    for (const [path, redirect] of inits) assert.equal(redirect, path === '/api/auth/magic/verify' ? 'manual' : 'error', path);
  } finally { staging.close(); other.close(); }
});
