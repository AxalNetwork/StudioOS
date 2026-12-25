// D10487 (#10487): the publish reconcile verdicts, the reads the CLI makes, and the shape of the proposed deploy job.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { parse } from 'yaml';
import { LEDGER_DDL, dryRunPlanLines } from './migrationPlan.mjs';
import { VERDICTS, classifyPublishLog, reconcilePublish, reconcileSummary } from './publishReconcile.mjs';
import { readDeployments, readHosts, readLedger } from '../reconcile-publish.mjs';

const SHA = 'a'.repeat(40);
const OLD_SHA = 'b'.repeat(40);
const V_OLD = '11111111-1111-4111-8111-111111111111';
const V_NEW = '22222222-2222-4222-8222-222222222222';
const dep = (id, at) => ({ id: `d-${id}`, created_on: at, versions: [{ version_id: id, percentage: 100 }] });
const RECORDED = [dep(V_OLD, '2026-12-14T10:00:00Z')];
const PLAN = '[migrate-d1] Plan:\n  skip  0001_init.sql\n  apply 202612150101_10487_a.sql\n  apply 202612150102_10487_b.sql\n';
const host = (h, sha, vid) => ({ host: h, ok: true, sha, version_id: vid });

// D10498: the CLI's own SQL, run on the ledger table the migration runner creates, so a wrong column fails here.
function ledgerQuery(files, sql) {
  const db = new DatabaseSync(':memory:');
  db.exec(LEDGER_DDL);
  for (const f of files) db.prepare("INSERT INTO schema_migrations (filename, checksum) VALUES (?, 'x')").run(f);
  return db.prepare(sql).all();
}

// A fake provider: every call is logged; a write is anything that is not a read.
function fakeProvider({ deployments, ledger, deploymentsFail = false, ledgerFail = false } = {}) {
  const calls = [];
  const runner = (cmd, args) => {
    calls.push([cmd, ...args].join(' '));
    if (args.includes('deployments')) return deploymentsFail ? null : JSON.stringify(deployments);
    if (args.includes('d1')) return ledgerFail ? null : JSON.stringify([{ success: true, results: ledgerQuery(ledger, args[args.indexOf('--command') + 1]) }]);
    return null;
  };
  const writes = () => calls.filter((c) => !/ deployments list .*--json$/.test(c) && !/ d1 execute .*--command SELECT filename FROM schema_migrations$/.test(c));
  return { runner, calls, writes };
}

async function reconcileWith(p, { hosts = [], publishLog = null, plan = PLAN } = {}) {
  return reconcilePublish({
    intendedSha: SHA, recorded: RECORDED, current: readDeployments(p.runner),
    hosts, plan, ledger: readLedger(p.runner), publishLog,
  });
}

test('an upload accepted but its answer lost ends published, with the live version id and zero writes', async () => {
  const p = fakeProvider({ deployments: [...RECORDED, dep(V_NEW, '2026-12-15T10:00:00Z')], ledger: [] });
  const hosts = await readHosts(['https://axal.vc', 'https://app.axal.vc'], async () => ({ ok: true, json: async () => ({ sha: SHA, version_id: V_NEW }) }));
  const r = await reconcileWith(p, { hosts, publishLog: 'Uploaded studioos\n✘ [ERROR] socket hang up' });
  assert.equal(r.verdict, 'published');
  assert.equal(r.versionId, V_NEW);
  assert.equal(r.retry, false);
  assert.equal(r.hostsConfirmed, true);
  assert.equal(p.calls.length, 2);
  assert.deepEqual(p.writes(), []);
});

test('an authorization refusal ends not_published with no retry', async () => {
  const p = fakeProvider({ deployments: RECORDED, ledger: ['0001_init.sql'] });
  const r = await reconcileWith(p, {
    hosts: [host('https://axal.vc', OLD_SHA, V_OLD)],
    publishLog: '✘ [ERROR] A request to the Cloudflare API failed. Authentication error [code: 10000]',
  });
  assert.equal(r.verdict, 'not_published');
  assert.equal(r.publishError, 'refused');
  assert.equal(r.retry, false);
  assert.deepEqual(p.writes(), []);
});

test('only the transient code on not_published offers a retry', async () => {
  const p = fakeProvider({ deployments: RECORDED, ledger: ['0001_init.sql'] });
  const r = await reconcileWith(p, { hosts: [host('https://axal.vc', OLD_SHA, V_OLD)], publishLog: 'failed [code: 10013]' });
  assert.equal(r.verdict, 'not_published');
  assert.equal(r.retry, true);
  const other = await reconcileWith(p, { hosts: [host('https://axal.vc', OLD_SHA, V_OLD)], publishLog: 'Build failed: syntax' });
  assert.equal(other.retry, false);
});

test('an unreadable deployments read ends unknown, with no retry and no write', async () => {
  const p = fakeProvider({ deploymentsFail: true, ledger: [] });
  const r = await reconcileWith(p, { publishLog: 'failed [code: 10013]' });
  assert.equal(r.verdict, 'unknown');
  assert.equal(r.retry, false);
  assert.equal(r.versionId, null);
  assert.deepEqual(p.writes(), []);
});

test('a job with no outcome and a live version newer than the recorded one ends published', async () => {
  const p = fakeProvider({ deployments: [dep(V_NEW, '2026-12-15T10:00:00Z'), ...RECORDED], ledger: [] });
  const r = await reconcileWith(p, { hosts: [{ host: 'https://axal.vc', ok: false }], publishLog: null });
  assert.equal(r.publishError, 'none');
  assert.equal(r.verdict, 'published');
  assert.equal(r.versionId, V_NEW);
  assert.equal(r.hostsConfirmed, false);
});

test('an unchanged live version with new ledger rows ends migrations_applied_only', async () => {
  const p = fakeProvider({ deployments: RECORDED, ledger: ['0001_init.sql', '202612150101_10487_a.sql'] });
  const r = await reconcileWith(p, { hosts: [host('https://axal.vc', OLD_SHA, V_OLD)], publishLog: 'failed' });
  assert.equal(r.verdict, 'migrations_applied_only');
  assert.equal(r.pendingApplied, 1);
  assert.equal(r.retry, false);
});

test('an unreadable ledger or plan, when the Worker did not change, is unknown', async () => {
  const p = fakeProvider({ deployments: RECORDED, ledgerFail: true });
  assert.equal((await reconcileWith(p, { hosts: [host('https://axal.vc', OLD_SHA, V_OLD)] })).verdict, 'unknown');
  const q = fakeProvider({ deployments: RECORDED, ledger: [] });
  assert.equal((await reconcileWith(q, { plan: 'would REFUSE' })).verdict, 'unknown');
  assert.equal((await reconcileWith(q, { plan: null })).verdict, 'unknown');
});

test('the plan a dry run prints today is read, adopt rows included (D10498)', async () => {
  const action = (a, name) => ({ action: a, file: { name, number: 1, checksum: 'c' } });
  const [a, b] = ['202612150101_10487_a.sql', '202612150102_10487_b.sql'];
  const plan = ['7 already applied, 2 pending (mode=apply).', '', ...dryRunPlanLines({
    actions: [action('skip', '0001_init.sql'), action('apply', a), action('apply', b)],
    predictions: new Map([[a, { action: 'adopt', columns: ['c'] }], [b, { action: 'apply' }]]),
    candidate: SHA, database: 'studioos-db', generatedAt: '2026-12-15T10:00:00.000Z',
  })].join('\n');
  const hosts = [host('https://axal.vc', OLD_SHA, V_OLD)];
  const none = await reconcileWith(fakeProvider({ deployments: RECORDED, ledger: ['0001_init.sql'] }), { plan, hosts });
  assert.equal(none.verdict, 'not_published');
  const one = await reconcileWith(fakeProvider({ deployments: RECORDED, ledger: ['0001_init.sql', a] }), { plan, hosts });
  assert.equal(one.verdict, 'migrations_applied_only');
  assert.equal(one.pendingApplied, 1);
});

test('a host serving another commit, or another version id, beside a new live version is unknown', () => {
  const current = [...RECORDED, dep(V_NEW, '2026-12-15T10:00:00Z')];
  const base = { intendedSha: SHA, recorded: RECORDED, current, plan: PLAN, ledger: [] };
  assert.equal(reconcilePublish({ ...base, hosts: [host('https://axal.vc', OLD_SHA, V_NEW)] }).verdict, 'unknown');
  assert.equal(reconcilePublish({ ...base, hosts: [host('https://axal.vc', SHA, V_OLD)] }).verdict, 'unknown');
  assert.equal(reconcilePublish({ ...base, hosts: [host('https://axal.vc', SHA, null)] }).verdict, 'published', 'a null version id is never required');
});

test('a split deployment, a bad sha or an unreadable recorded list is unknown', () => {
  const split = [{ created_on: '2026-12-15T10:00:00Z', versions: [{ version_id: V_NEW, percentage: 50 }, { version_id: V_OLD, percentage: 50 }] }];
  assert.equal(reconcilePublish({ intendedSha: SHA, recorded: RECORDED, current: split }).verdict, 'unknown');
  assert.equal(reconcilePublish({ intendedSha: 'nope', recorded: RECORDED, current: RECORDED }).verdict, 'unknown');
  assert.equal(reconcilePublish({ intendedSha: SHA, recorded: null, current: RECORDED }).verdict, 'unknown');
});

test('a provider answer that is not a list is unknown', () => {
  for (const current of [{}, 'x', 0]) {
    assert.equal(reconcilePublish({ intendedSha: SHA, recorded: RECORDED, current }).verdict, 'unknown');
  }
});

test('a host that did not answer is not counted, whatever its record holds', () => {
  const current = [...RECORDED, dep(V_NEW, '2026-12-15T10:00:00Z')];
  const r = reconcilePublish({ intendedSha: SHA, recorded: RECORDED, current,
    hosts: [host('https://axal.vc', SHA, V_NEW), { host: 'https://app.axal.vc', ok: false, sha: OLD_SHA, version_id: V_OLD }] });
  assert.equal(r.verdict, 'published');
  assert.equal(r.hostsConfirmed, true);
});

test('a re-run of a commit the recorded version already serves is published with nothing to write', () => {
  const r = reconcilePublish({ intendedSha: SHA, recorded: RECORDED, current: RECORDED, hosts: [host('https://axal.vc', SHA, V_OLD)] });
  assert.equal(r.verdict, 'published');
  assert.equal(r.versionId, V_OLD);
});

// Every input shape the cases above use, and then some: unknown never carries a
// retry, and no verdict or summary names a migration command.
test('unknown never offers a retry, and no output ever names a migration command', () => {
  const MIGRATION_COMMAND = /migrate-d1|d1 migrations|d1 execute|--file|apply\s+\S+\.sql|INSERT INTO schema_migrations/i;
  const currents = [null, [], RECORDED, [...RECORDED, dep(V_NEW, '2026-12-15T10:00:00Z')]];
  const hostSets = [[], [host('https://axal.vc', SHA, null)], [host('https://axal.vc', OLD_SHA, V_OLD)], [{ host: 'x', ok: false }]];
  const ledgers = [null, [], ['202612150101_10487_a.sql']];
  const plans = [null, PLAN, 'would REFUSE'];
  const logs = [null, '', 'failed [code: 10013]', 'Authentication error [code: 10000]', 'other'];
  let n = 0;
  for (const current of currents) for (const hosts of hostSets) for (const ledger of ledgers) for (const plan of plans) for (const publishLog of logs) {
    const r = reconcilePublish({ intendedSha: SHA, recorded: RECORDED, current, hosts, ledger, plan, publishLog });
    n += 1;
    assert.ok(VERDICTS.includes(r.verdict));
    if (r.verdict !== 'not_published') assert.equal(r.retry, false, `${r.verdict} offered a retry`);
    if (r.retry) assert.equal(r.publishError, 'transient');
    const text = `${JSON.stringify(r)}\n${reconcileSummary(r)}`;
    assert.doesNotMatch(text, MIGRATION_COMMAND);
  }
  assert.equal(n, 4 * 4 * 3 * 3 * 5);
});

test('the publish log classes', () => {
  assert.equal(classifyPublishLog(null), 'none');
  assert.equal(classifyPublishLog('  '), 'none');
  assert.equal(classifyPublishLog('x [code: 10013] y'), 'transient');
  assert.equal(classifyPublishLog('HTTP 403 Forbidden'), 'refused');
  assert.equal(classifyPublishLog('Build failed'), 'other');
});

test('the CLI reads the ledger with one SELECT and the deployments with one list', () => {
  const p = fakeProvider({ deployments: RECORDED, ledger: ['x.sql'] });
  assert.deepEqual(readLedger(p.runner), ['x.sql']);
  assert.ok(Array.isArray(readDeployments(p.runner)));
  assert.equal(p.calls.length, 2);
  assert.match(p.calls[0], / d1 execute studioos-db .* --remote --json --command SELECT filename FROM schema_migrations$/);
  assert.match(p.calls[1], / deployments list .* --env production --json$/);
  assert.equal(readLedger(() => JSON.stringify([{ success: false, results: [] }])), null);
  assert.equal(readLedger(() => 'not json'), null);
  assert.equal(readLedger(() => JSON.stringify([{ success: true, results: [{ name: 'x.sql' }] }])), null, 'a ledger of another shape is unread, not empty');
});

// ── The proposed deploy job (T2: the owner lands it; this is a fixture copy) ──
//
// The same lines as the diff in the PR description, reduced to the steps and
// conditions that decide what runs. The evaluator below covers only the
// expressions used here.
const PROPOSED = `
jobs:
  deploy:
    needs: admission
    outputs:
      published: \${{ steps.publish.outcome == 'success' || steps.reconcile.outputs.published == 'true' }}
    steps:
      - id: migrations
      - id: publish
      - id: reconcile
        if: failure() && steps.publish.outcome == 'failure'
      - id: stamp
        if: \${{ !cancelled() && (steps.publish.outcome == 'success' || steps.reconcile.outputs.published == 'true') }}
      - id: cache
        if: always() && (steps.publish.outcome == 'success' || steps.reconcile.outputs.published == 'true')
      - id: outcomes
        if: always()
  spa-smoke:
    needs: deploy
    if: \${{ !cancelled() && needs.deploy.outputs.published == 'true' }}
  schema-drift:
    needs: deploy
    if: \${{ !cancelled() && needs.deploy.outputs.published == 'true' }}
  queue-consumers:
    needs: deploy
    if: \${{ !cancelled() && needs.deploy.outputs.published == 'true' }}
  branches:
    needs: deploy
    if: \${{ !cancelled() && needs.deploy.outputs.published == 'true' }}
`;

function evaluate(expr, ctx) {
  let src = String(expr).trim().replace(/^\$\{\{\s*|\s*\}\}$/g, '');
  const tokens = src.match(/\s*(&&|\|\||==|!=|!|\(|\)|'[^']*'|[A-Za-z_][\w.-]*\(\)|[A-Za-z_][\w.-]*)/g).map((t) => t.trim());
  let i = 0;
  const peek = () => tokens[i];
  const next = () => tokens[i++];
  const value = (t) => {
    if (t.startsWith("'")) return t.slice(1, -1);
    if (t === 'always()') return true;
    if (t === 'cancelled()') return ctx.cancelled;
    if (t === 'failure()') return ctx.failed;
    if (t === 'success()') return !ctx.failed && !ctx.cancelled;
    const v = t.split('.').reduce((o, k) => (o == null ? undefined : o[k]), ctx);
    return v ?? '';
  };
  const primary = () => {
    const t = next();
    if (t === '!') return !primary();
    if (t === '(') { const v = or(); next(); return v; }
    return value(t);
  };
  const cmp = () => {
    let l = primary();
    while (peek() === '==' || peek() === '!=') { const op = next(); const r = primary(); l = op === '==' ? String(l) === String(r) : String(l) !== String(r); }
    return l;
  };
  const and = () => { let l = cmp(); while (peek() === '&&') { next(); const r = cmp(); l = l && r; } return l; };
  const or = () => { let l = and(); while (peek() === '||') { next(); const r = and(); l = l || r; } return l; };
  return Boolean(or());
}

/** Runs the proposed jobs; `outcomes` says how each step ends when it runs, `reconcile` what the script answers. */
function simulate(spec, { outcomes, reconcile = 'unknown' }) {
  const steps = {};
  let failed = false;
  const ran = [];
  for (const s of spec.jobs.deploy.steps) {
    const cond = s.if ?? 'success()';
    if (!evaluate(cond, { steps, failed, cancelled: false })) { steps[s.id] = { outcome: 'skipped', outputs: {} }; continue; }
    ran.push(s.id);
    const outcome = outcomes[s.id] ?? 'success';
    steps[s.id] = { outcome, outputs: s.id === 'reconcile' ? { published: String(reconcile === 'published') } : {} };
    if (outcome === 'failure') failed = true;
  }
  const published = String(evaluate(spec.jobs.deploy.outputs.published, { steps, failed, cancelled: false }));
  const needs = { deploy: { result: failed ? 'failure' : 'success', outputs: { published } } };
  const jobs = {};
  for (const [name, job] of Object.entries(spec.jobs)) {
    if (name === 'deploy') continue;
    jobs[name] = evaluate(job.if ?? 'success()', { needs, failed, cancelled: false });
  }
  return { ran, published, result: needs.deploy.result, jobs };
}

const CHECKS = ['spa-smoke', 'schema-drift', 'queue-consumers', 'branches'];

test('shape: a failed stamp or cache save after a confirmed publish still runs the checks of the Worker that shipped', () => {
  const spec = parse(PROPOSED);
  for (const outcomes of [{ stamp: 'failure' }, { cache: 'failure' }, { stamp: 'failure', cache: 'failure' }]) {
    const run = simulate(spec, { outcomes });
    assert.equal(run.result, 'failure', 'the deploy job stays red');
    assert.equal(run.published, 'true');
    for (const job of CHECKS) assert.equal(run.jobs[job], true, `${job} must run after ${JSON.stringify(outcomes)}`);
    assert.ok(run.ran.includes('cache'), 'the shipped tree is still saved');
    assert.ok(!run.ran.includes('reconcile'), 'a confirmed publish needs no reconcile');
  }
});

test('shape: a failed publish that the reconcile finds published runs the checks; any other verdict skips them', () => {
  const spec = parse(PROPOSED);
  const shipped = simulate(spec, { outcomes: { publish: 'failure' }, reconcile: 'published' });
  assert.ok(shipped.ran.includes('reconcile'));
  assert.ok(shipped.ran.includes('stamp') && shipped.ran.includes('cache'));
  for (const job of CHECKS) assert.equal(shipped.jobs[job], true);
  for (const verdict of ['not_published', 'migrations_applied_only', 'unknown']) {
    const run = simulate(spec, { outcomes: { publish: 'failure' }, reconcile: verdict });
    assert.equal(run.published, 'false');
    assert.ok(!run.ran.includes('stamp') && !run.ran.includes('cache'), `${verdict} must not stamp or save`);
    for (const job of CHECKS) assert.equal(run.jobs[job], false, `${job} must not run on ${verdict}`);
  }
});

test('shape: a failure before publish runs no reconcile and no checks', () => {
  const run = simulate(parse(PROPOSED), { outcomes: { migrations: 'failure' } });
  assert.ok(!run.ran.includes('publish') && !run.ran.includes('reconcile'));
  for (const job of CHECKS) assert.equal(run.jobs[job], false);
});

test('shape: the evaluator reads the deploy job on main the way GitHub does (dependents skip after a failed stamp)', () => {
  // Main today: no if on the stamp and the dependents. This is the gap #10487 names.
  const today = parse(PROPOSED);
  delete today.jobs.deploy.steps.find((s) => s.id === 'stamp').if;
  for (const job of CHECKS) delete today.jobs[job].if;
  const run = simulate(today, { outcomes: { stamp: 'failure' } });
  for (const job of CHECKS) assert.equal(run.jobs[job], false);
});
