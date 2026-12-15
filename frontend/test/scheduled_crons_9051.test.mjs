// D9051 (#9051): the schedules skipped by a variable on every run are gone, each keeps a dispatch, and the
// monitors that do work keep their crons. Restoring a schedule is a deliberate edit to this test and D9051.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const { parse } = createRequire(new URL('../../cloudflare-worker/package.json', import.meta.url))('yaml');
const read = (f) => readFileSync(new URL(`../../.github/workflows/${f}`, import.meta.url), 'utf8');
const on = (f) => { const o = parse(read(f)).on; return typeof o === 'string' ? { [o]: null } : o ?? {}; };
const crons = (f) => (on(f).schedule ?? []).map((s) => s.cron);

const UNSCHEDULED = Object.freeze({
  'landing-bot-ejection.yml': '3-59/10 * * * *',
  'landing-bot-keeper.yml': '7-59/15 * * * *',
  'landing-bot-main-repair.yml': '7-59/10 * * * *',
  'landing-bot-refresh.yml': '5-59/10 * * * *',
  'landing-conflict-indicator.yml': '11-59/15 * * * *',
  'landing-feeder.yml': '4-59/10 * * * *',
  'cloudflare-heartbeat-5671.yml': '*/5 * * * *',
});

const KEPT = Object.freeze({
  'github-alerts.yml': ['2-57/5 * * * *', '*/15 * * * *', '7 * * * *', '23 2 * * *'],
  'magic-link-insert-probe.yml': ['0 */4 * * *'],
  'magic-link-probe.yml': ['30 */4 * * *'],
  'post-deploy-smoke.yml': ['0 */6 * * *'],
  'claims-reaper.yml': ['17 * * * *'],
  'pr-overlap.yml': ['31 * * * *'],
});

test('D9051: the always-skipped workflows have no schedule and keep workflow_dispatch', () => {
  for (const f of Object.keys(UNSCHEDULED)) {
    const events = on(f);
    assert.equal('schedule' in events, false, `${f} has a schedule again: restore it only with D9051's table`);
    assert.ok('workflow_dispatch' in events, `${f} lost workflow_dispatch, so nothing can start it`);
  }
  assert.ok('push' in on('landing-bot-keeper.yml'), 'the keeper still sweeps on a push to main');
  assert.ok('push' in on('landing-conflict-indicator.yml'), 'the indicator still runs on a push to main');
});

test('D9051: the decision records every removed cron line for its restore', () => {
  const decision = readFileSync(new URL('../../documentation/architecture/decisions/D9051.md', import.meta.url), 'utf8');
  for (const [f, cron] of Object.entries(UNSCHEDULED)) {
    assert.ok(decision.includes(`| \`${f}\` | \`${cron}\` |`), `D9051 lacks the restore line for ${f}`);
  }
});

test('D9051: the monitors that do work keep their schedules until option A', () => {
  for (const [f, expected] of Object.entries(KEPT)) assert.deepEqual(crons(f), expected, f);
});

// #10268: every github-alerts.yml job on the 5- or 15-minute cron is dispatched by part A, or exempt with a reason.
const SHORT = ['2-57/5 * * * *', '*/15 * * * *'];
const alertJobs = () => Object.entries(parse(read('github-alerts.yml')).jobs).map(([id, job]) => {
  const cond = String(job.if ?? '');
  return { id, schedules: [...cond.matchAll(/github\.event\.schedule == '([^']+)'/g)].map((m) => m[1]),
    checks: [...cond.matchAll(/inputs\.check == '([^']+)'/g)].map((m) => m[1]) };
});

test('#10268: each short-cron alert job is in D9051 part A\'s dispatch list or exempt with a reason', async () => {
  const { PART_A_DISPATCH, PART_A_EXEMPT } = await import('../../merge-control/src/lib/scheduledDispatch.mjs');
  const dispatched = new Set(PART_A_DISPATCH.filter((d) => d.workflow === 'github-alerts.yml').map((d) => d.check));
  const short = alertJobs().filter((j) => j.schedules.some((s) => SHORT.includes(s)));
  assert.deepEqual(short.map((j) => j.id).sort(), ['main-red', 'queue-deadline', 'queue-stalled', 'workflow-failures'],
    'the short-cron jobs this test was written against; a new one must still pass the check below');
  for (const job of short) {
    assert.equal(job.checks.length, 1, `${job.id} has no single dispatch check, so part A cannot start it`);
    const [check] = job.checks;
    const where = PART_A_EXEMPT[check] ? 'exempt' : dispatched.has(check) ? 'dispatched' : null;
    assert.ok(where, `${check} runs on the ${job.schedules.join(' / ')} cron and is not in D9051 part A's dispatch list`);
    if (where === 'exempt') assert.ok(PART_A_EXEMPT[check].length > 20, `${check} is exempt without a stated reason`);
  }
  for (const check of Object.keys(PART_A_EXEMPT)) assert.equal(dispatched.has(check), false, `${check} is both dispatched and exempt`);
});

test('#10268: part A dispatches only checks github-alerts.yml accepts, and the queue-stalled exemption still holds', async () => {
  const { PART_A_DISPATCH } = await import('../../merge-control/src/lib/scheduledDispatch.mjs');
  const options = parse(read('github-alerts.yml')).on.workflow_dispatch.inputs.check.options;
  for (const { workflow, check } of PART_A_DISPATCH) {
    assert.ok('workflow_dispatch' in on(workflow), `${workflow} cannot be dispatched`);
    if (workflow === 'github-alerts.yml') assert.ok(options.includes(check), `github-alerts.yml does not accept check ${check}`);
  }
  const stalled = parse(read('queue-stalled.yml'));
  assert.deepEqual(stalled.on.workflow_run?.workflows, ['CI'], 'queue-stalled.yml no longer runs on CI completions: drop the exemption');
  assert.match(String(stalled.jobs['queue-stalled']?.if ?? ''), /workflow_run\.event == 'merge_group'/);
  const decision = readFileSync(new URL('../../documentation/architecture/decisions/D9051.md', import.meta.url), 'utf8');
  assert.match(decision, /ops-schedules, queue-deadline \(all `github-alerts\.yml`/, 'D9051 part A names queue-deadline');
  assert.ok(decision.includes('merge-control/src/lib/scheduledDispatch.mjs'), 'D9051 cites the list it is built from');
});
