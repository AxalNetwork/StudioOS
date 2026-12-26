/**
 * #10665 (D10665) — the mixed workload rehearsal in CI: a small one, on the counted clock, so its figures are the same
 * on any machine. The issue's full size runs from `scripts/mixed-workload.mjs`.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/mixed_workload_10665.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  AGENT_QUEUE_RETRIES, CEILING, CLASSES, HOLDS, ISSUE_WORKLOAD, NOT_MEASURED, agentFirst, checks, mixedWorkload, pulledBody, type Facts, type Options,
} from './_mixed_workload_10665.ts';
import { removeMigratedDatabases } from './_storage_schema.ts';

test.after(() => removeMigratedDatabases());

const SMALL: Options = { clock: 'counted', importRows: 200, sweeps: 2, tenantRows: 60, historyRows: 1000, fileBytes: 3 * 1024 * 1024, approvals: 10 };
type Report = Awaited<ReturnType<typeof mixedWorkload>>;
const failed = (r: Report) => r.checks.filter((c) => !c.ok).map((c) => c.name);
/** What must be the same twice: everything but wall times (the cold, warm and mitigation reads) and the job's random id. */
const steady = (r: Report) => { const { cold_warm, mitigation, ...rest } = r; return { ...rest, facts: { ...r.facts, jobs: r.facts.jobs.length } }; };
let small: Report;

test('the issue\'s workload is the default, and the ceilings refuse', async () => {
  assert.deepEqual(ISSUE_WORKLOAD, { importRows: 5000, chunkRows: 50, chunkPauseMs: 0, searchTenants: 5, sweeps: 6, tenantRows: 120, historyRows: 200_000,
    files: 4, fileBytes: 41_943_040, toolReads: 12, toolDelayMs: 3000, approvals: 100, retryJobs: 1 });
  for (const bad of [{ approvals: CEILING.approvals + 1 }, { importRows: 0 }, { files: 1.5 }, { chunkRows: 51 }]) await assert.rejects(mixedWorkload({ ...SMALL, ...bad }), /must be/);
});

test('everything at once completes, with every check named and every class reported', async () => {
  small = await mixedWorkload(SMALL);
  assert.deepEqual(failed(small), []);
  assert.equal(small.outcome, 'complete');
  assert.equal(small.checks.length, 13);
  assert.deepEqual(Object.keys(small.classes), [...CLASSES]);
  for (const c of CLASSES) {
    const row: any = small.classes[c];
    assert.ok(row.requests > 0 && row.statements_read > 0 && row.latency && row.queue_age, `${c} did its work`);
    // What a local run cannot know is said, never written as zero.
    for (const k of ['rows_read', 'worker_cpu', 'hosted_queue_age', 'hosted_cost']) assert.equal(row[k], NOT_MEASURED);
  }
  assert.ok(small.classes.import.queue_age!.max > 0 && small.classes.search.queue_age!.max > 0, 'the classes really queued behind each other');
  assert.deepEqual([small.back_pressure.most_at_once, small.back_pressure.most_for_one_tenant], [8, 2]);
  assert.ok((small.back_pressure.waits.model_full ?? 0) > 0, 'a ninth tool read waited');
  assert.ok((small.back_pressure.waits.tenant_share ?? 0) > 0, 'and so did one team\'s third');
  assert.equal(small.cold_warm.same_answer, true);
  assert.ok(small.cold_warm.items > 0);
  assert.equal(small.class, 'simulated');
});

test('the counted clock gives the same report twice', async () => {
  assert.deepEqual(steady(await mixedWorkload(SMALL)), steady(small));
});

test('starting the list from the agents gives each team the same page and no scan of every proposal', async () => {
  assert.deepEqual(Object.values(small.mitigation).map((m) => m.same_answer), [true, true]);
  if (small.plan.rewrite_applies) {
    assert.ok(small.plan.on_main.includes('SCAN p'), small.plan.on_main.join('; '));
    assert.ok(!small.plan.agent_first.includes('SCAN p') && small.plan.agent_first.some((d) => /^SEARCH p USING INDEX/.test(d)), small.plan.agent_first.join('; '));
  }
  const r = await mixedWorkload({ ...SMALL, only: ['search'], agentFirst: true });
  assert.deepEqual([r.outcome, failed(r)], ['complete', []]);
  assert.equal(agentFirst('SELECT 1'), 'SELECT 1');
});

test('a broken run is reported, not dropped: a stopped import, a corrupt file, and a run out of time', async () => {
  const stopped = await mixedWorkload({ ...SMALL, only: ['import'], fault: { importStopsAfter: 2 } });
  assert.deepEqual([stopped.outcome, failed(stopped)], ['incomplete', ['the import is whole and sealed']]);
  assert.match(stopped.checks.find((c) => !c.ok)!.saw, /^100 of 200 rows, partial$/);

  const corrupt = await mixedWorkload({ ...SMALL, only: ['file'], fault: { corruptFile: 1 } });
  assert.deepEqual([corrupt.outcome, failed(corrupt)], ['incomplete', ['every file arrived whole and verified']]);
  assert.equal(corrupt.checks.find((c) => !c.ok)!.saw, 'complete, failed, complete, complete');

  const cut = await mixedWorkload({ ...SMALL, only: ['tool', 'job'], maxVirtualMs: 40_000 });
  assert.equal(cut.outcome, 'incomplete');
  assert.deepEqual(cut.facts.unfinished, ['job 0'], 'the job was still waiting for its retry');
  assert.deepEqual(failed(cut), ['every workload ended', 'no job was lost at the retry cutoff']);
});

test('each check fails on the fault it names', () => {
  const good = small.facts, bad = (patch: Partial<Facts>) => checks({ ...structuredClone(good), ...patch }).filter((c) => !c.ok).map((c) => c.name);
  assert.deepEqual(bad({}), []);
  const file = (o: object) => good.files.map((f, i) => (i ? f : { ...f, ...o })) as Facts['files'];
  const hold = (o: Partial<Facts['holds']>) => ({ holds: { ...good.holds, ...o } });
  const table: [string, Partial<Facts>][] = [
    ['every workload ended', { threw: 1 }], ['every workload ended', { unfinished: ['import'] }],
    ['the import is whole and sealed', { importRows: 199 }], ['the import is whole and sealed', { importStatus: 'partial' }],
    ['every tenant finished its searches', { sweeps: { ...good.sweeps, 4: 1 } }], ['every tenant finished its searches', { searchFailures: 1 }],
    ['no tenant read another tenant\'s row', { crossTenant: 1 }],
    ['no page repeated or skipped a row', { cursorRepeats: 1 }], ['no page repeated or skipped a row', { cursorMissed: 1 }],
    ['every file arrived whole and verified', { files: file({ status: 'short' }) }], ['every file arrived whole and verified', { files: good.files.slice(1) }],
    ['no file was held whole in memory', { files: file({ watch: { given: 0, taken: 0, peak: 3 * 1024 * 1024 } }) }],
    ['tool reads stayed inside the upstream limits', { leasePeak: 9 }], ['tool reads stayed inside the upstream limits', { leasePeakTenant: 3 }],
    ['tool reads stayed inside the upstream limits', { toolsDone: 11 }], ['tool reads stayed inside the upstream limits', { leaseLeft: 1 }],
    ['no job was lost at the retry cutoff', { jobsLost: 1 }], ['no job was lost at the retry cutoff', { deadLetters: 0 }], ['no job was lost at the retry cutoff', { jobDeliveries: 5 }],
    ['budget holds stayed inside their limits', hold({ peak: 1801 })], ['budget holds stayed inside their limits', hold({ peakTenant: 501 })],
    ['budget holds stayed inside their limits', hold({ refused: 1 })], ['budget holds stayed inside their limits', hold({ deferred: 0 })], ['budget holds stayed inside their limits', hold({ admitted: 0 })],
    ['no hold was taken twice or lost', hold({ heldTwice: 1 })], ['no hold was taken twice or lost', hold({ lostRoom: good.holds.lostRoom - HOLDS.units })], ['no hold was taken twice or lost', hold({ lost: 0, lostRoom: 0 })],
    ['no hold was taken twice or lost', hold({ unbalanced: 40 })],
    ['waiting runs did not poll', { stray: 1 }], ['waiting runs did not poll', { loopSleeps: 1 }], ['waiting runs did not poll', { waits: 9 }],
    ['every waiting run ended once', { approvalsDone: 9 }], ['every waiting run ended once', { chargedTwice: 1 }],
  ];
  for (const [name, patch] of table) assert.deepEqual(bad(patch), [name], JSON.stringify(patch).slice(0, 80));
  assert.deepEqual(new Set(table.map((t) => t[0])).size, small.checks.length, 'no check is untested');
});

test('the other team\'s history sits ahead of a searching team\'s rows, or behind them, and the report says which', async () => {
  const other = await mixedWorkload({ ...SMALL, only: ['search'], historyFirst: true });
  assert.deepEqual([failed(other), other.outcome, other.history, small.history], [[], 'complete', 'oldest', 'newest']);
  const sixty = SMALL.tenantRows!, others = 4 * sixty;
  assert.equal(other.plan.rows_newer_than_its_own, others, 'only the other searching teams\' rows are newer');
  // The small run also parks approvals, and those are newer still.
  assert.equal(small.plan.rows_newer_than_its_own, others + SMALL.historyRows! + SMALL.approvals!);
});

test('budget holds beside the other work: teams asking for more than there is wait, and no unit is counted twice or lost', () => {
  const h = small.facts.holds;
  assert.ok(h.peak > HOLDS.limits.platform_microusd - HOLDS.units && h.peakTenant === HOLDS.limits.tenant_microusd, `both limits were reached: ${h.peak}, ${h.peakTenant}`);
  // Five a team and eighteen in all: 5 + 5 + 5 + 3. The fifth team asked last, holds nothing, and so has no answer to lose.
  assert.deepEqual([h.lost, h.lostRoom, h.heldTwice, h.unbalanced], [4, 400, 0, 0]);
});

test('the rehearsal\'s retry cutoff is the agent queue\'s own, in both environments', () => {
  const toml = readFileSync(new URL('../../wrangler.toml', import.meta.url), 'utf8');
  const consumers = toml.split(/^\[\[/m).filter((b) => /queues\.consumers\]\]/.test(b) && /^queue\s*=\s*"studioos-agent-queue(-[a-z]+)?"/m.test(b) && !/^queue\s*=\s*"[^"]*dlq/m.test(b));
  assert.ok(consumers.length >= 2, `${consumers.length} agent queue consumers`);
  for (const c of consumers) assert.equal(Number(c.match(/^max_retries\s*=\s*(\d+)/m)?.[1]), AGENT_QUEUE_RETRIES);
});

test('a file body gives only what is asked for', async () => {
  const watch = { given: 0, taken: 0, peak: 0 }, reader = pulledBody(new Uint8Array(1024 * 1024), watch).getReader();
  await reader.read();
  assert.equal(watch.given, 256 * 1024);
});
