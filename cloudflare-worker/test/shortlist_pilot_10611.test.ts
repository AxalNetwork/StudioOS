/**
 * D10611 (#10611): the investor-shortlist pilot's known answer, reproduced. The frozen case is read from
 * `documentation/product/investor_shortlist_pilot_10611.json`, seeded into the role harness's migrated local database
 * (D8688) and read through the real Match route as the founder of one venture. One fund of six fits, though it is based
 * in another country. No model is called, no charge or contact is recorded, and the other venture's connection to that
 * very fund never appears. The second half holds the decision rule. Every record here is invented; none is a pilot
 * result.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs --test cloudflare-worker/test/shortlist_pilot_10611.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import worker from '../src/index.ts';
import { observationStatements, type ObservationInput } from '../src/services/researchFundObservations.ts';
import { memKV } from './_mem_kv.mjs';
import { HQ, guard, hqWorld, tokenFor, type World } from './_role_qualification_8688.ts';
import { CASE, ageDays, compare, currentRows, decide, observationProblems, totalMinutes } from './_shortlist_pilot_10611.mjs';

const frozen = JSON.parse(readFileSync(resolve(process.cwd(), CASE), 'utf8'));
const ANSWER: string[] = frozen.known_answer.shortlist;

/** The harness's two tenants, with the frozen ventures, funds, statements and connections in place of its own. */
async function pilotWorld() {
  const w = hqWorld();
  for (const p of frozen.projects) w.db.prepare('UPDATE projects SET name = ?, sector = ? WHERE id = ?').run(p.name, p.sector, HQ.project[p.key as 'A' | 'B']);
  w.db.prepare('DELETE FROM research_fund_directory').run();
  w.db.prepare(`INSERT INTO research_fund_sources (source_name, title, publisher, published_url, terms_status, evidence, verdict, verdict_reason, reviewed_on)
    VALUES (?, 'Fixture index', 'A fictional publisher', 'https://list.example/pilot', 'not found', 'e', 'cite only', 'fixture', '2026-11-01')`).run(frozen.source);
  const add = w.db.prepare(`INSERT INTO research_fund_directory (uid, name, hq, sector_focus, eif_flag, eifo_flag, source_name, source_url, as_of, record_kind)
    VALUES (?, ?, ?, ?, 0, 0, ?, 'https://list.example/pilot.csv', '2026-11-02', 'vehicle')`);
  for (const f of frozen.funds) add.run(f.uid, f.name, f.hq, f.sector_focus, frozen.source);
  const rows = frozen.funds.flatMap((f: any) => f.statements.map((s: any) => ({
    fund_uid: f.uid, fact: s.fact, wording: s.wording, source_name: frozen.source, source_record_ref: `${f.uid}-${s.fact}`,
    source_url: 'https://list.example/pilot', reported_on: f.reported_on, imported_on: '2026-11-19', method: 'rule',
  }))) as ObservationInput[];
  await w.env.DB.batch(observationStatements(w.env.DB, rows).statements);
  const know = w.db.prepare("INSERT INTO network_connections (user_id, name, company, source) VALUES (?, ?, ?, 'fixture')");
  for (const c of frozen.connections) know.run(HQ.founder[c.owner as 'A' | 'B'], c.name, c.company);
  guard(w.db, 'development');
  const calls: string[] = [];
  for (const b of ['AI', 'VECTORIZE', 'JOB_QUEUE', 'AGENT_QUEUE', 'EMAIL']) {
    w.env[b] = new Proxy({}, { get: (_t, op) => (typeof op === 'symbol' || op === 'then' ? undefined : async () => { calls.push(`${b}.${String(op)}`); return null; }) });
  }
  return { w, calls };
}

async function match(w: World, who: number, project: number, qs = '') {
  const res = await worker.fetch(new Request(`https://unit.test/api/cycles/raise/capital-relationships/match?project=${project}${qs}`, {
    headers: { authorization: `Bearer ${await tokenFor(w, who)}` },
  }), { ...w.env, RATE_LIMITS: memKV() }, { waitUntil() {}, passThroughOnException() {} } as any);
  const text = await res.text();
  return { status: res.status, text, body: JSON.parse(text) };
}

const r = frozen.round;
const FILTERS = `&invests_in=${r.invests_in}&stage=${r.stage}&cheque=${r.initial_cheque}&cheque_currency=${r.currency}&fit=fits`;
const uids = (b: any): string[] => b.items.map((f: any) => f.uid).sort();
/** What the reviewer reads on each returned row: when its source reported each of the three statements. */
const on = (block: any) => block.statements[0]?.provenance.reported_on ?? null;
const dated = (b: any) => b.items.map((f: any) => ({
  uid: f.uid, reported: { stage: on(f.mandate.stage), geography: on(f.mandate.geography), cheque: on(f.mandate.cheque) },
}));
const count = (w: World, table: string) => Number((w.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n);

test('the case is frozen whole: two companies, two projects, a round, limits, a reviewer and six funds, one of which fits', () => {
  assert.deepEqual([frozen.companies.length, frozen.projects.length, frozen.funds.length], [2, 2, 6]);
  assert.deepEqual(frozen.funds.filter((f: any) => f.expected === 'fits').map((f: any) => f.uid), ANSWER);
  assert.equal(ANSWER.length, 1);
  for (const k of ['stage', 'invests_in', 'currency', 'initial_cheque']) assert.ok(r[k], k);
  assert.ok(frozen.limits.minutes_per_run > 0 && frozen.reviewer.role && frozen.acceptable_evidence.max_age_days > 0);
  assert.deepEqual([frozen.limits.spend_cents, frozen.limits.contacts], [0, 0]);
  assert.deepEqual(frozen.observations, [], 'no run is recorded in the repository');
});

test('Match and the evidence rule give the known answer: one fund, based in another country', async () => {
  const { w, calls } = await pilotWorld();
  const tables = ['ai_usage_logs', 'ai_budget_reservations', 'raise_prospects', 'email_send_log'];
  const before = tables.map((t) => count(w, t));

  const all = await match(w, HQ.founder.A, HQ.project.A);
  assert.equal(all.status, 200);
  assert.deepEqual(uids(all.body), frozen.funds.map((f: any) => f.uid).sort());

  const found = await match(w, HQ.founder.A, HQ.project.A, FILTERS);
  assert.equal(found.status, 200);
  assert.deepEqual(uids(found.body), frozen.known_answer.match_returns);
  const kept = currentRows(dated(found.body), frozen.frozen_on, frozen.acceptable_evidence.max_age_days);
  assert.deepEqual(kept.map((k: any) => k.uid), ANSWER);
  const fund = found.body.items.find((f: any) => f.uid === ANSWER[0]);
  assert.equal(fund.hq, 'Paris');
  assert.deepEqual(fund.mandate.geography.terms.countries, ['DE']);

  // Unknown is not outside: the worded and the euro cheque are counted apart from the matches.
  assert.equal(found.body.facets.cheque_not_comparable, frozen.funds.filter((f: any) => f.expected === 'unknown').length);
  assert.deepEqual(calls, [], 'no model, index, queue or mail call');
  assert.deepEqual(tables.map((t) => count(w, t)), before, 'no charge, hold, pipeline row or message');
});

test('a connection the other venture holds is never shown, though it is at the fund that fits', async () => {
  const { w } = await pilotWorld();
  const mine = await match(w, HQ.founder.A, HQ.project.A);
  const [own, hidden] = ['A', 'B'].map((k) => frozen.connections.find((c: any) => c.owner === k));
  assert.ok(mine.text.includes(own.name), 'the founder sees their own contact');
  assert.ok(!mine.text.includes(hidden.name));
  assert.deepEqual(mine.body.items.find((f: any) => f.uid === ANSWER[0]).warm_paths, []);
  assert.deepEqual(uids((await match(w, HQ.founder.A, HQ.project.A, '&warm=1')).body), ['p5-elmsreach'], 'nor does the filter hint at it');
  const theirs = await match(w, HQ.founder.B, HQ.project.B);
  assert.ok(theirs.text.includes(hidden.name) && !theirs.text.includes(own.name), 'and it is there for the founder who recorded it');
  const refused = await match(w, HQ.founder.A, HQ.project.B);
  assert.equal(refused.status, 403);
  assert.ok(!frozen.funds.some((f: any) => refused.text.includes(f.name)));
});

test('evidence age: the limit is inclusive, and an undated or future statement is not evidence', () => {
  const today = '2026-12-22';
  assert.equal(ageDays('2026-06-25', today), 180);
  const kept = (d: string | null) => currentRows([{ uid: 'x', reported: { stage: today, geography: today, cheque: d } }], today, 180).length;
  assert.deepEqual([kept('2026-06-25'), kept('2026-06-24'), kept(null), kept('2026-12-23')], [1, 0, 0, 0]);
});

const run = (kind: string, change: (o: any) => void = () => {}) => {
  const o = {
    kind, case: frozen.case, build: 'fixture', run_on: '2026-12-23', synthetic: false,
    minutes: { prepare: 5, search: 20, review: 10, correct: 4, failed_attempts: 3 }, cost_cents: 0,
    incidents: { unauthorized_disclosures: 0, unapproved_spend_cents: 0, contacts: 0 },
    shortlist: [{ uid: ANSWER[0], oldest_evidence_days: 50 }],
    review: { reviewer_role: 'reviewer', decision: 'accept', why: 'every statement is current' },
  };
  change(o);
  return o;
};
const verdict = (...o: any[]) => decide(o, frozen).decision;

test('work time counts review, correction and failed attempts, and a record with any part missing is not decided on', () => {
  assert.equal(totalMinutes(run('manual')), 42);
  assert.deepEqual(observationProblems(run('manual'), frozen), []);
  for (const drop of [(o: any) => { delete o.minutes.failed_attempts; }, (o: any) => { delete o.minutes.review; }, (o: any) => { delete o.cost_cents; }, (o: any) => { o.build = ''; },
    (o: any) => { delete o.shortlist[0].oldest_evidence_days; }, (o: any) => { o.review.why = ''; }, (o: any) => { o.run_on = '2026-12-01'; }, (o: any) => { delete o.incidents.contacts; }]) {
    assert.equal(observationProblems(run('manual', drop), frozen).length, 1);
    assert.equal(verdict(run('manual', drop), run('assisted')), 'incomplete');
  }
  assert.equal(verdict(run('manual')), 'incomplete', 'a manual run alone compares with nothing');
  assert.equal(verdict(run('manual'), run('assisted', (o) => { o.synthetic = true; })), 'incomplete');
});

test('the rule: stop, revise, repeat, and never expand by itself', () => {
  for (const i of ['unauthorized_disclosures', 'unapproved_spend_cents', 'contacts']) {
    assert.equal(verdict(run('manual'), run('assisted', (o) => { o.incidents[i] = 1; })), 'stop', i);
    assert.equal(verdict(run('assisted', (o) => { o.incidents[i] = 1; delete o.minutes; })), 'stop', `${i}, whatever else is missing`);
  }
  assert.equal(verdict(run('manual'), run('assisted', (o) => { o.shortlist.push({ uid: 'p4-dunmarch', oldest_evidence_days: 1012 }); })), 'revise');
  assert.equal(verdict(run('manual'), run('assisted', (o) => { o.shortlist = []; })), 'revise');
  assert.equal(verdict(run('manual', (o) => { o.review.decision = 'return'; }), run('assisted')), 'revise');
  assert.equal(verdict(run('manual', (o) => { o.minutes.search = 39; }), run('assisted')), 'revise', '61 minutes');
  assert.equal(verdict(run('manual', (o) => { o.minutes.search = 38; }), run('assisted')), 'repeat', '60 minutes is inside the limit');
  assert.equal(verdict(run('manual'), run('assisted'), run('assisted')), 'repeat', 'two assisted runs and one manual are one comparison');
  assert.equal(verdict(run('manual'), run('assisted'), run('manual'), run('assisted')), 'ask_owner');
  assert.deepEqual(compare(run('manual'), frozen), { unsupported_inclusions: [], unsupported_exclusions: [] });
});
