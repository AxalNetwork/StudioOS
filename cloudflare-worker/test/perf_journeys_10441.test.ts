/**
 * D10441 (#10441) — D1 statement budgets for whole journeys: the ordered requests the SPA makes for one thing a
 * member does (`JOURNEYS` in `_perf_harness.ts`, where what a total includes and leaves out is written down). A
 * change that makes one route cheaper by moving its reads to three others passes `perf_budgets_4573` and fails here.
 * Nothing is timing-based. Every account, company and figure is synthetic.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/perf_journeys_10441.test.ts
 */
import test, { before } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { JOURNEYS, categoryOf, outcomeOf, playJourney } from './_perf_harness.ts';

/** journey → [auth, telemetry, route], summed over its steps, as measured on main when #10441 was built. */
const BUDGETS: Record<string, [number, number, number]> = {
  'signin.founder_studio': [126, 25, 111],
  'company.switch': [43, 7, 26],
  'portfolio.activity.next_page': [12, 2, 34],
  'portfolio.activity.marks_unreadable': [6, 1, 17],
  'notifications.mark_read': [30, 5, 5],
};

type Played = Awaited<ReturnType<typeof playJourney>>;
const played = new Map<string, Played>();
before(async () => { for (const j of JOURNEYS) played.set(j.name, await playJourney(j)); });

test('every journey has a budget and every budget a journey, and its source files exist', () => {
  assert.deepEqual(Object.keys(BUDGETS).sort(), JOURNEYS.map((j) => j.name).sort());
  for (const j of JOURNEYS) {
    assert.ok(j.source.length > 0, `${j.name}: names no source`);
    for (const f of j.source) assert.ok(existsSync(resolve(import.meta.dirname, '../..', f)), `${j.name}: ${f}`);
  }
});

for (const j of JOURNEYS) {
  test(`${j.name}: every step answers as recorded`, () => {
    const steps = played.get(j.name)!.steps;
    assert.deepEqual(
      steps.map(({ name, status, outcome, fields }) => ({ name, status, outcome, fields })),
      j.steps.map(({ name, expect }) => ({ name, status: expect.status, outcome: expect.outcome, fields: expect.fields ?? {} })),
    );
  });

  test(`${j.name}: within its statement budget`, () => {
    const p = played.get(j.name)!;
    const [auth, telemetry, route] = BUDGETS[j.name];
    const table = p.steps.map((s) => `${s.auth}/${s.telemetry}/${s.route} ${s.name}`).join('\n');
    assert.ok(p.auth <= auth, `${p.auth} auth statements, budget ${auth}\n${table}`);
    assert.ok(p.telemetry <= telemetry, `${p.telemetry} telemetry statements, budget ${telemetry}\n${table}`);
    assert.ok(p.route <= route, `${p.route} route statements, budget ${route}\n${table}\n${p.steps.flatMap((s) => s.statements.filter((q) => categoryOf(q) === 'route')).join('\n')}`);
  });
}

test('the same journey twice runs the same statements, step by step', async () => {
  for (const j of JOURNEYS) {
    const again = await playJourney(j);
    for (const [i, s] of played.get(j.name)!.steps.entries()) assert.deepEqual(again.steps[i].statements, s.statements, `${j.name}: ${s.name}`);
  }
});

test('a write is sent once, and its count says it includes initialization', () => {
  const writes = [...played.values()].flatMap((p) => p.steps).filter((s) => s.method !== 'GET');
  assert.deepEqual(writes.map((s) => [s.name, s.initialization]), [
    ['auth/login', 'included'], ['advisor/start', 'included'], ['company/visits', 'included'], ['mark-read', 'included'],
  ]);
  // The one row marked was still unread when the counted write arrived: a warm-up that sent it first answers 0.
  assert.equal(writes.find((s) => s.name === 'mark-read')!.fields.updated, 1);
});

test('a switch reads the rail\u2019s proposals once, and no journey counts the sampled request metric', () => {
  const rail = played.get('company.switch')!.steps.filter((s) => s.name === 'ai/rail/proposals');
  assert.equal(rail.length, 1);
  for (const p of played.values()) for (const s of p.steps) assert.ok(!s.statements.some((q) => q.includes('system_metrics')), `${p.name}: ${s.name}`);
});

test('a failed optional read is partial, never an empty success', () => {
  assert.equal(outcomeOf(200, { partial: true, items: [] }), 'partial');
  assert.equal(outcomeOf(200, { partial: false, items: [] }), 'ok');
  assert.equal(outcomeOf(403, {}), 'refused');
  assert.equal(outcomeOf(503, {}), 'failed');
  const whole = played.get('portfolio.activity.next_page')!.steps[0];
  const cut = played.get('portfolio.activity.marks_unreadable')!.steps[0];
  assert.deepEqual([whole.outcome, cut.outcome], ['ok', 'partial']);
});
