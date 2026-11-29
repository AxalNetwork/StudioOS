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
