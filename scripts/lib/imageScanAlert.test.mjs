/** D10422 (#10422): the weekly image scan opens, updates and closes one issue per image, and an unread report changes nothing. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { IMAGES, decide, issueFor, markerOf, readReport } from './imageScanAlert.mjs';
import { githubApi, run } from '../image-scan-alert.mjs';

const BOT = 'meeting-bot', COMPUTE = 'agent-compute', URL_ = 'https://github.com/AxalNetwork/StudioOS/actions/runs/7';
const NAMES = { [BOT]: `ghcr.io/axalnetwork/studioos/meeting-bot:sha-${'a'.repeat(40)}`, [COMPUTE]: 'studioos-agent-compute:local' };
const vuln = (id, over = {}) => ({ VulnerabilityID: id, PkgName: 'openssl', InstalledVersion: '3.0.1', FixedVersion: '3.0.2', Severity: 'HIGH', ...over });
const unfixed = (id, over = {}) => { const { FixedVersion: _, ...row } = vuln(id, over); return row; };
// The shape Trivy 0.76.2 writes: a clean image keeps its `os-pkgs` entry, without a `Vulnerabilities` key.
const report = (image, rows, over = {}) => ({
  SchemaVersion: 2, ArtifactType: 'container_image', ArtifactName: NAMES[image], Metadata: { OS: { Family: 'debian', Name: '12' } },
  Results: [{ Target: 'x (debian 12)', Class: 'os-pkgs', Type: 'debian', ...(rows?.length ? { Vulnerabilities: rows } : {}) }], ...over,
});
const scan = (image, rows, over) => readReport(image, JSON.stringify(report(image, rows, over)));
const ids = result => result.findings.map(f => f.id);

/** A GitHub stand-in holding issues in memory. */
function github(issues = []) {
  const calls = [];
  const api = async (path, init = {}) => {
    assert.ok(path.startsWith('/repos/o/r/issues'), path);
    if (!init.method) { const page = Number(/&page=(\d+)/.exec(path)[1]); return issues.filter(i => i.state === 'open').slice((page - 1) * 100, page * 100); }
    const body = JSON.parse(init.body); calls.push(init.method + ' ' + path.replace('/repos/o/r', ''));
    if (path.endsWith('/issues')) issues.push({ number: 100 + issues.length, state: 'open', user: { login: 'github-actions[bot]' }, ...body });
    else if (path.endsWith('/comments')) { const i = issues.find(x => path.includes(`/${x.number}/`)); (i.comments ??= []).push(body.body); }
    else Object.assign(issues.find(i => path.endsWith('/' + i.number)), body);
    return {};
  };
  const go = files => { calls.length = 0; return run({ api, repository: 'o/r', runUrl: URL_, log() {}, read: image => { if (!(image in files)) throw new Error('ENOENT'); return typeof files[image] === 'string' ? files[image] : JSON.stringify(files[image]); } }); };
  return { issues, calls, go };
}

test('a finding with no fixed version blocks the compute image and not the meeting bot', () => {
  const rows = [unfixed('CVE-2026-0001'), vuln('CVE-2026-0002', { FixedVersion: '' }), vuln('CVE-2026-0003'), vuln('CVE-2026-0004', { Severity: 'CRITICAL' }), vuln('CVE-2026-0005', { Severity: 'MEDIUM' })];
  assert.deepEqual(ids(scan(COMPUTE, rows)), ['CVE-2026-0004', 'CVE-2026-0003', 'CVE-2026-0001', 'CVE-2026-0002'], 'critical first');
  assert.deepEqual(ids(scan(BOT, rows)), ['CVE-2026-0004', 'CVE-2026-0003']);
});

test('findings in application packages count too, and one listed twice is counted once', () => {
  const base = report(COMPUTE, [vuln('CVE-2026-0001')]);
  base.Results.push({ Target: 'a', Class: 'lang-pkgs', Vulnerabilities: [vuln('CVE-2026-0002')] }, { Target: 'b', Class: 'lang-pkgs', Vulnerabilities: [vuln('CVE-2026-0002')] });
  assert.deepEqual(ids(readReport(COMPUTE, JSON.stringify(base))), ['CVE-2026-0001', 'CVE-2026-0002']);
});

test('a report that is empty, unreadable or not recognised is unknown, never clean', () => {
  const bad = {
    report_unreadable: ['', '{"SchemaVersion":2', undefined],
    report_unrecognised: ['null', '[]', '{}', '"ok"', JSON.stringify(report(BOT, [], { SchemaVersion: 3 })), JSON.stringify(report(BOT, [], { ArtifactType: 'filesystem' }))],
    report_other_image: [JSON.stringify(report(COMPUTE, [])), JSON.stringify(report(BOT, [], { ArtifactName: undefined }))],
    os_unrecognised: [JSON.stringify(report(BOT, [], { Metadata: {} })), JSON.stringify(report(BOT, [], { Metadata: { OS: { Family: 'alpine' } } }))],
    os_packages_not_scanned: [JSON.stringify(report(BOT, [], { Results: undefined })), JSON.stringify(report(BOT, [], { Results: [] })), JSON.stringify(report(BOT, [], { Results: [{ Class: 'lang-pkgs' }] }))],
    findings_unrecognised: [{ Severity: 'high' }, { VulnerabilityID: undefined }, { PkgName: ' ' }, { InstalledVersion: 3 }].map(over => JSON.stringify(report(BOT, [vuln('CVE-2026-0001', over)])))
      .concat(JSON.stringify(report(BOT, [], { Results: [{ Class: 'os-pkgs', Vulnerabilities: {} }] })), JSON.stringify(report(BOT, [null]))),
  };
  for (const [reason, raws] of Object.entries(bad)) for (const raw of raws) {
    const result = readReport(BOT, raw);
    assert.deepEqual(result, { state: 'unknown', reason, findings: [] }, raw);
    for (const issue of [null, { number: 5, body: markerOf(BOT) }]) assert.deepEqual(decide(BOT, result, issue, URL_), { action: 'unknown', reason });
  }
  assert.deepEqual(decide(BOT, undefined, null, URL_), { action: 'unknown', reason: 'report_unreadable' });
  assert.equal(scan(BOT, []).state, 'read');
  assert.throws(() => readReport('toString', '{}'), /image_unknown/);
});

test('open once, update on the next scan, close when clean, open again on a later finding', async () => {
  const hub = github(), clean = { [BOT]: report(BOT, []), [COMPUTE]: report(COMPUTE, []) };
  const found = rows => ({ ...clean, [BOT]: report(BOT, rows) });
  await hub.go(clean); assert.deepEqual(hub.calls, []);

  await hub.go(found([vuln('CVE-2026-0001')])); assert.deepEqual(hub.calls, ['POST /issues']);
  const [issue] = hub.issues;
  assert.match(issue.title, /Meeting bot image/); assert.ok(issue.labels.includes('state:ready'));
  assert.ok(issue.body.includes('| `openssl` | `3.0.1` | `3.0.2` | `CVE-2026-0001` |'));

  await hub.go(found([vuln('CVE-2026-0001')]));
  assert.deepEqual(hub.calls, ['PATCH /issues/100'], 'the same finding: one edit, no comment and no second issue');
  await hub.go(found([vuln('CVE-2026-0001'), vuln('CVE-2026-0002')]));
  assert.deepEqual(hub.calls, ['PATCH /issues/100', 'POST /issues/100/comments']);
  assert.match(issue.comments[0], /lists 1 finding this issue did not have/); assert.match(issue.body, /CVE-2026-0002/);

  await hub.go(clean); assert.deepEqual(hub.calls, ['POST /issues/100/comments', 'PATCH /issues/100']);
  assert.deepEqual([issue.state, issue.state_reason], ['closed', 'completed']);
  await hub.go(found([vuln('CVE-2026-0003')])); assert.equal(hub.issues.length, 2);
});

test('a missing or broken report leaves its issue alone, and the other image is still handled', async () => {
  const hub = github();
  await hub.go({ [BOT]: report(BOT, [vuln('CVE-2026-0001')]), [COMPUTE]: report(COMPUTE, [vuln('CVE-2026-0009')]) });
  const before = structuredClone(hub.issues[0]);
  for (const files of [{}, { [BOT]: '' }, { [BOT]: report(COMPUTE, []) }]) {
    const results = await hub.go({ ...files, [COMPUTE]: report(COMPUTE, []) });
    assert.equal(results[0].action, 'unknown'); assert.notEqual(results[1].action, 'unknown');
    assert.deepEqual(hub.issues[0], before);
  }
  assert.equal(hub.issues[1].state, 'closed');
});

test('one image\'s findings never reach the other\'s issue', async () => {
  const hub = github();
  await hub.go({ [BOT]: report(BOT, [vuln('CVE-2026-0001')]), [COMPUTE]: report(COMPUTE, [unfixed('CVE-2026-0009')]) });
  await hub.go({ [BOT]: report(BOT, [vuln('CVE-2026-0002')]), [COMPUTE]: report(COMPUTE, [unfixed('CVE-2026-0008')]) });
  assert.equal(hub.issues.length, 2);
  const listed = hub.issues.map(i => i.body.match(/CVE-\d+-\d+/g));
  assert.deepEqual(listed, [['CVE-2026-0002'], ['CVE-2026-0008']]);
  assert.match(hub.issues[1].body, /none yet/);
});

test('only an open issue that a trusted author opened with the marker is the image\'s own', () => {
  const row = (number, over) => ({ number, state: 'open', user: { login: 'github-actions[bot]' }, body: markerOf(BOT) + '\n\nx', ...over });
  const others = [row(1, { user: { login: 'someone' } }), row(2, { state: 'closed' }), row(3, { pull_request: {} }), row(4, { body: 'see ' + markerOf(BOT) }), row(5, { body: null }), row(6, { body: markerOf(COMPUTE) })];
  assert.equal(issueFor(BOT, others), null);
  assert.equal(issueFor(BOT, [row(9), ...others, row(8, { user: { login: 'guillaumelauzier' } })]).number, 8);
});

test('package text cannot leave its table cell, and a long list is cut with a count', () => {
  const odd = scan(COMPUTE, [vuln('CVE-2026-0001', { PkgName: '`|\n<!-- x --> [a](http://b)', FixedVersion: '1.2, 1.3~rc1+b' })]).findings[0];
  assert.doesNotMatch(odd.pkg, /[`|\n<>[\]()]/); assert.equal(odd.fixed, '1.2, 1.3~rc1+b');
  const many = Array.from({ length: 250 }, (_, i) => vuln('CVE-2026-' + (1000 + i), { PkgName: 'p'.repeat(2000) }));
  const act = decide(COMPUTE, scan(COMPUTE, many), null, URL_);
  assert.match(act.body, /50 more are in the run's report/); assert.ok(act.body.length < 65_536);
  assert.equal(decide(COMPUTE, scan(COMPUTE, many), { number: 1, body: act.body }, URL_).comment, null);
});

test('rows with every field at its longest still fit in one GitHub issue, and the count says how many are left out', () => {
  const long = 'v'.repeat(300);
  const many = Array.from({ length: 200 }, (_, i) => vuln(`CVE-${1000 + i}-${long}`, { PkgName: long, InstalledVersion: long, FixedVersion: long }));
  const act = decide(COMPUTE, scan(COMPUTE, many), null, URL_);
  assert.ok(act.body.length < 65_536, `${act.body.length} characters`);
  const listed = act.body.split('\n').filter(l => l.startsWith('| `')).length;
  assert.ok(listed > 100); assert.ok(act.body.includes(`${200 - listed} more are in the run's report.`));
  assert.equal(decide(COMPUTE, scan(COMPUTE, many), { number: 1, body: act.body }, URL_).comment, null, 'a row left out is not announced as new');
});

test('the issue list is read to its end, and a list that cannot be read opens nothing', async () => {
  const filler = Array.from({ length: 100 }, (_, i) => ({ number: i + 1, state: 'open', user: { login: 'someone' }, body: '' }));
  const own = { number: 500, state: 'open', user: { login: 'github-actions[bot]' }, body: markerOf(BOT) };
  const hub = github([...filler, own]);
  await hub.go({ [BOT]: report(BOT, [vuln('CVE-2026-0001')]) });
  assert.equal(hub.calls[0], 'PATCH /issues/500'); assert.equal(hub.issues.length, 101);
  for (const list of [{ message: 'x' }, filler]) {
    const writes = [];
    await assert.rejects(run({ api: async (path, init = {}) => { if (init.method) writes.push(path); return list; }, repository: 'o/r', runUrl: URL_, read: () => '', log() {} }), /issues_unreadable/);
    assert.deepEqual(writes, []);
  }
});

test('a refused GitHub call fails the run', async () => {
  const api = githubApi({ token: 't', fetcher: async (url, init) => { assert.equal(url, 'https://api.github.com/x'); assert.equal(init.headers.authorization, 'Bearer t'); return { ok: false, status: 403 }; } });
  await assert.rejects(api('/x'), /github_http_403/);
  assert.deepEqual(Object.keys(IMAGES), [BOT, COMPUTE]);
});
