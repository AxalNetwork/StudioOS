/**
 * D10651 part 2 (#10651) — performance claims on a private deal preparation, over the migrated schema: the five
 * fictional kinds, the two separate reviews, the conflict hold, each reuse blocker, affected placements, the rebuilt
 * past, the recipient's view and the admin gate. Every person, company, fund and figure is invented.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/deal_performance_claims_10651.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import type { DatabaseSync } from 'node:sqlite';
import { SignJWT } from 'jose';
import { Hono } from 'hono';
import { openSchema } from './_schema_once.mjs';
import { d1Over } from './_d1_sqlite.mjs';
import { MESSAGES, mount } from '../src/routes/admin_deal_performance_claims.ts';
import { AUTH_ERROR_STATUSES } from '../src/util/authErrors.ts';
import { createPreparationDraft } from '../src/services/dealDraftStore.ts';
import { preparationCapabilities } from '../src/services/dealPreparation.ts';
import { CLAIM_KINDS, KIND_RULES, foldClaim, claimState, claimBlockers, nextFacts, says, sourceReading, type ClaimKind } from '../src/services/dealPerformanceClaims.ts';
import {
  CLAIM_ACTIONS, actOnClaim, createClaim, listClaims, previewClaims, readClaim, type ClaimActionName,
} from '../src/services/dealPerformanceClaimStore.ts';

const JWT_SECRET = 'unit-test-jwt-secret-0123456789-abcdef';
// Ada prepares, Ben validates, Quinn signs off, Rae resolves; Pia is a partner, Ivo an investor, Zed left.
const ADA = 1, BEN = 2, QUINN = 3, RAE = 4, PIA = 5, IVO = 6, ZED = 7;
const ROLE: Record<number, string> = { 1: 'admin', 2: 'admin', 3: 'admin', 4: 'admin', 5: 'partner', 6: 'investor', 7: 'admin' };
const user = (id: number) => ({ id, role: ROLE[id], email: `${id}@example.test` }) as any;
const QUALIFIED = 'Chartered accountant, fictional register 0001';

/** One complete, clean case per kind: its facts and what its source record says. */
const CASES: Record<ClaimKind, { facts: Record<string, any>; source: Record<string, any> }> = {
  personal_experience: {
    facts: {
      wording: 'Fern Alder led grid-software sales at Copperline from 2019 to 2022.', subject: 'Fern Alder', role: 'Head of sales, Copperline',
      period_start: '2019-01-01', period_end: '2022-12-31', basis: 'Employment record', caveat: 'Experience at another company.', qualifiers: [], audiences: ['invited'],
    },
    source: { label: 'Employment record', version: 'revision 1', role: 'Head of sales, Copperline', period_start: '2019-01-01', period_end: '2022-12-31' },
  },
  portfolio_relationship: {
    facts: {
      wording: 'Moss Reed backed 11 companies at Larch Partners, and 4 of 11 went on to raise a Series A.', subject: 'Moss Reed', role: 'Co-lead investor, Larch Partners',
      period_start: '2018-01-01', period_end: '2025-12-31', population_counted: 4, population_total: 11, population_unit: 'investments',
      population_selection: '4 of 11', basis: 'Count of investments', caveat: 'Not this fund’s performance.', qualifiers: [], audiences: ['invited'],
    },
    source: { label: 'Larch investment list', role: 'Co-lead investor, Larch Partners', period_start: '2018-01-01', period_end: '2025-12-31', population_counted: 4, population_total: 11 },
  },
  financing_announcement: {
    facts: {
      wording: 'Northfern Labs has raised $2.1m in its seed round, committed, not yet closed.', subject: 'Northfern Labs, Inc.', role: 'Issuer', figure: '$2.1m',
      as_of: '2026-11-18', basis: 'Committed amounts', caveat: 'Commitments can be withdrawn.', qualifiers: ['committed, not yet closed'], audiences: ['invited'],
    },
    source: { label: 'Term sheet', version: 'revision 3', figure: '$2.1m', as_of: '2026-11-18', basis: 'Committed amounts', qualifiers: ['committed'] },
  },
  valuation: {
    facts: {
      wording: 'Northfern Labs is valued at $9m post-money.', subject: 'Northfern Labs, Inc.', role: 'Issuer', figure: '$9m',
      as_of: '2026-09-30', basis: 'Post-money', caveat: 'An estimate, not a market price.', qualifiers: ['post-money'], audiences: ['invited'],
    },
    source: { label: 'Board minutes', version: 'revision 2', figure: '$9m', as_of: '2026-09-30', basis: 'Post-money' },
  },
  fund_return: {
    facts: {
      wording: 'Tallgrass Fund II returned 1.6x net TVPI from Q1 2024 to Q3 2026, across all 12 investments.', subject: 'Tallgrass Fund II, L.P.', role: 'Manager of record for the whole period',
      figure: '1.6x', period_start: '2024-01-01', period_end: '2026-09-30', population_counted: 12, population_total: 12, population_unit: 'investments',
      basis: 'TVPI from fund metrics', gross_net: 'net', comparison_source: 'Benchmark Heron, 2024 quartiles', rights: 'Licensed until 31 Mar 2027',
      caveat: 'Unrealised values are estimates.', qualifiers: [], audiences: ['invited', 'invited_nda'],
    },
    source: {
      label: 'Fund metrics Q3 2026', figure: '1.6x', period_start: '2024-01-01', period_end: '2026-09-30', population_counted: 12, population_total: 12,
      basis: 'TVPI from fund metrics', gross_net: 'net', comparison_source: 'Benchmark Heron, 2024 quartiles',
    },
  },
};

let clock = Date.parse('2026-12-01T09:00:00Z');
let seq = 0;
const key = () => `claim-op-${String(++seq).padStart(6, '0')}`;
const env = (db: DatabaseSync) => ({ DB: d1Over(db) }) as any;
/** Each write is a minute after the last, so a moment in time names one state. */
const deps = (who = ADA) => ({ capabilities: preparationCapabilities({} as any, user(who), null, { writesFrozen: false }), now: () => new Date((clock += 60_000)) });
const readDeps = { capabilities: new Set(['read'] as const) } as any;

async function setup() {
  const db = openSchema();
  db.exec(`PRAGMA synchronous = OFF;
    INSERT INTO users (id, role, name, email, is_active) VALUES
      (1, 'admin', 'Ada Author', 'ada@example.test', 1), (2, 'admin', 'Ben Checker', 'ben@example.test', 1),
      (3, 'admin', 'Quinn Signer', 'quinn@example.test', 1), (4, 'admin', 'Rae Resolver', 'rae@example.test', 1),
      (5, 'partner', 'Pia Partner', 'pia@example.test', 1), (6, 'investor', 'Ivo Investor', 'ivo@example.test', 1),
      (7, 'admin', 'Zed Gone', 'zed@example.test', 0);
    INSERT INTO company_profiles (id, uid, company_name) VALUES (70, 'co-70', 'Northfern Labs Inc');
    INSERT INTO projects (id, name, company_id) VALUES (10, 'Northfern', 70);
  `);
  const p: any = await createPreparationDraft(env(db), user(ADA), { company_id: 70, project_id: 10, content: { title: 'Northfern seed' }, operation_key: key() }, deps() as any);
  assert.equal(p.ok, true, JSON.stringify(p));
  const uid = p.preparation_uid as string;
  const claimOf = async (claim: string) => ((await readClaim(env(db), uid, claim, {}, readDeps)) as any).claim;
  const create = async (kind: ClaimKind, over: Record<string, unknown> = {}) => {
    const out: any = await createClaim(env(db), user(ADA), uid, { kind, facts: { ...CASES[kind].facts, ...over }, operation_key: key() }, deps());
    assert.equal(out.ok, true, JSON.stringify(out));
    return out.claim_uid as string;
  };
  const act = async (who: number, claim: string, name: ClaimActionName, body: Record<string, unknown> = {}): Promise<any> =>
    actOnClaim(env(db), user(who), uid, claim, name, { expected_revision: (await claimOf(claim)).revision, operation_key: key(), ...body }, deps(who));
  const done = async (...args: Parameters<typeof act>) => {
    const out = await act(...args);
    assert.equal(out.ok, true, `${args[2]}: ${JSON.stringify(out)}`);
    return out.claim;
  };
  const nameSigner = (claim: string, who = QUINN) => done(ADA, claim, 'name_reviewer', { purpose: 'signoff', reviewer_user_id: who, qualification: QUALIFIED });
  /** Validated by Ben against `source`, then signed off by Quinn. */
  const clear = async (claim: string, source: Record<string, unknown>) => {
    await done(BEN, claim, 'validate', { source });
    await nameSigner(claim);
    return done(QUINN, claim, 'sign_off');
  };
  return { db, uid, claimOf, create, act, done, nameSigner, clear };
}
const codes = (c: any) => c.blockers.map((b: any) => b.code);
const FUND = CASES.fund_return, VALUE = CASES.valuation;

// ------------------------------------------------------------------------------------------------ the record

test('five kinds: each keeps whose claim it is, and is permitted only after its validation and its sign-off', async () => {
  const { db, create, claimOf, done, nameSigner } = await setup();
  const kinds: Record<string, string> = {};
  for (const kind of CLAIM_KINDS) {
    const id = await create(kind);
    let c = await claimOf(id);
    kinds[kind] = c.subject_kind;
    assert.deepEqual([c.state, codes(c)], ['awaiting_validation', ['missing_validation', 'missing_signoff']], kind);
    c = await done(BEN, id, 'validate', { source: CASES[kind].source });
    assert.equal(c.validation.outcome, 'passed', `${kind}: ${JSON.stringify(c.validation.checks)}`);
    // The passed check fills nothing of the sign-off.
    assert.deepEqual([c.state, codes(c), c.signoff], ['awaiting_signoff', ['missing_signoff'], { reviewer: null, recorded: null }], kind);
    await nameSigner(id);
    c = await done(QUINN, id, 'sign_off');
    assert.deepEqual([c.state, codes(c)], ['permitted', []], kind);
    assert.deepEqual([c.signoff.recorded.user_id, c.signoff.recorded.name, c.signoff.recorded.qualification], [QUINN, 'Quinn Signer', QUALIFIED]);
    assert.deepEqual([c.validation.user_id, c.prepared.user_id], [BEN, ADA]);
  }
  assert.deepEqual(kinds, { personal_experience: 'person', portfolio_relationship: 'person', financing_announcement: 'company', valuation: 'company', fund_return: 'fund' });
  db.close();
});

test('missing facts stay missing: not recorded, not applicable and a recorded zero are three answers', async () => {
  const { db, uid, claimOf } = await setup();
  const bare: any = await createClaim(env(db), user(ADA), uid, { kind: 'portfolio_relationship', facts: { wording: 'Moss Reed backed companies.' }, operation_key: key() }, deps());
  assert.equal(bare.claim.state, 'blocked');
  assert.equal(bare.claim.facts.population_total, null);
  assert.deepEqual(bare.claim.not_applicable, ['as_of', 'gross_net']);
  assert.ok(bare.claim.not_recorded.includes('population_total') && bare.claim.not_recorded.includes('rights') && !bare.claim.not_recorded.includes('gross_net'));
  assert.deepEqual(bare.claim.blockers[0].fields,
    ['subject', 'basis', 'caveat', 'qualifiers', 'audiences', 'period_start', 'period_end', 'population_counted', 'population_total']);
  const zero: any = await createClaim(env(db), user(ADA), uid, {
    kind: 'portfolio_relationship', operation_key: key(),
    facts: { ...CASES.portfolio_relationship.facts, wording: 'Moss Reed: 0 of 11 investments raised a Series A.', population_counted: 0, population_selection: '0 of 11' },
  }, deps());
  assert.equal(zero.claim.facts.population_counted, 0);
  assert.deepEqual([zero.claim.not_recorded.includes('population_counted'), codes(zero.claim)], [false, ['missing_validation', 'missing_signoff']]);
  // What each kind needs beyond the common facts blocks it when absent.
  for (const kind of CLAIM_KINDS) {
    for (const fact of ['subject', 'basis', 'caveat', 'qualifiers', 'audiences', ...KIND_RULES[kind].needs]) {
      const out: any = await createClaim(env(db), user(ADA), uid, { kind, facts: { ...CASES[kind].facts, [fact]: null }, operation_key: key() }, deps());
      assert.deepEqual(out.claim.blockers.find((b: any) => b.code === 'facts_not_recorded')?.fields, [fact], `${kind}.${fact}`);
    }
  }
  assert.equal((await claimOf(bare.claim_uid)).facts.wording, 'Moss Reed backed companies.');
  db.close();
});

test('input is refused, never repaired: unknown fields, impossible values and a figure the wording does not state', () => {
  const errs = (o: Record<string, unknown>) => nextFacts(null, { wording: 'It returned 11.4x.', ...o }).errors;
  assert.deepEqual(errs({ state: 'permitted', signed_off: true }), { state: 'unknown_field', signed_off: 'unknown_field' });
  assert.deepEqual(nextFacts(null, 'permitted').errors, { _: 'not_an_object', wording: 'required' });
  assert.deepEqual(errs({ wording: '  ' }), { wording: 'required' });
  assert.deepEqual(errs({ wording: 'x'.repeat(2001) }), { wording: 'too_long' });
  assert.deepEqual(errs({ role: 'x'.repeat(501) }), { role: 'too_long' });
  assert.deepEqual(errs({ role: 7 }), { role: 'not_text' });
  assert.deepEqual(errs({ as_of: '2026-02-30' }), { as_of: 'not_a_date' });
  assert.deepEqual(errs({ as_of: 'soon' }), { as_of: 'not_a_date' });
  assert.deepEqual(errs({ population_total: -1 }), { population_total: 'not_a_count' });
  assert.deepEqual(errs({ population_total: '12' }), { population_total: 'not_a_count' });
  assert.deepEqual(errs({ population_counted: 13, population_total: 12 }), { population_counted: 'over_total' });
  assert.deepEqual(errs({ period_start: '2026-01-02', period_end: '2026-01-01' }), { period_end: 'before_start' });
  assert.deepEqual(errs({ gross_net: 'both' }), { gross_net: 'not_gross_or_net' });
  assert.deepEqual(errs({ audiences: [] }), { audiences: 'not_an_audience' });
  assert.deepEqual(errs({ audiences: ['everyone'] }), { audiences: 'not_an_audience' });
  assert.deepEqual(errs({ qualifiers: [''] }), { qualifiers: 'not_text' });
  assert.deepEqual(errs({ qualifiers: 'committed' }), { qualifiers: 'not_a_list' });
  assert.deepEqual(errs({ figure: '1.4x' }), { figure: 'not_in_wording' });
  assert.deepEqual(errs({ figure: '11.4X' }), {});
  assert.deepEqual(sourceReading({ label: ' ', population_counted: 3, population_total: 2, outcome: 'passed' }).errors,
    { outcome: 'unknown_field', label: 'required', population_counted: 'over_total' });
  for (const [w, p, want] of [['up $5.2m', '$5', false], ['up $5m', '$5', false], ['up $5.', '$5', true], ['-1.4x', '1.4x', false], ['1.2x-1.4x', '1.4x', true],
    ['at 12.5%', '5%', false], ['internet', 'net', false], ['TVPI (net)', 'NET', true], ['a  b', 'a b', true], ['11 of 114, 1 of 11', '1 of 11', true], ['x', ' ', false]] as const) {
    assert.equal(says(w, p), want, `${p} in ${w}`);
  }
});

// ------------------------------------------------------------------------------------------------ the two reviews

test('the sign-off is the named, qualified and independent person’s, and waits for a passed validation', async () => {
  const { db, uid, create, act, done, nameSigner, claimOf } = await setup();
  const id = await create('fund_return');
  const refused = async (who: number, name: ClaimActionName, body: Record<string, unknown>, status: number, code: string) => {
    const before = (await claimOf(id)).revision;
    const out = await act(who, id, name, body);
    assert.deepEqual([out.ok, out.status, out.code], [false, status, code], `${name} by ${who}`);
    assert.equal((await claimOf(id)).revision, before, 'nothing was written');
    return out;
  };
  const named = { purpose: 'signoff', reviewer_user_id: QUINN, qualification: QUALIFIED };
  await refused(ADA, 'name_reviewer', { ...named, purpose: 'approval' }, 400, 'invalid_purpose');
  assert.deepEqual((await refused(ADA, 'name_reviewer', { ...named, qualification: ' ' }, 422, 'invalid_fields')).extra.fields, { qualification: 'required' });
  await refused(ADA, 'name_reviewer', { ...named, reviewer_user_id: null }, 422, 'invalid_fields');
  await refused(ADA, 'name_reviewer', { ...named, reviewer_user_id: ADA }, 409, 'reviewer_not_independent');
  // Quinn has no part in the claim, and still cannot name themself for either review.
  for (const purpose of ['signoff', 'resolution']) await refused(QUINN, 'name_reviewer', { ...named, purpose }, 409, 'reviewer_named_self');
  await refused(ADA, 'name_reviewer', { ...named, reviewer_user_id: PIA }, 422, 'reviewer_not_eligible');
  await refused(ADA, 'name_reviewer', { ...named, reviewer_user_id: ZED }, 422, 'reviewer_not_eligible');
  await nameSigner(id);
  // Quinn is named: they cannot also record the evidence, and cannot sign before there is any.
  await refused(QUINN, 'validate', { source: FUND.source }, 403, 'reviewer_cannot_validate');
  const early = await refused(QUINN, 'sign_off', {}, 409, 'signoff_not_ready');
  assert.deepEqual([early.extra.state, early.extra.blockers.length], ['awaiting_validation', 2]);
  await done(BEN, id, 'validate', { source: FUND.source });
  await refused(ADA, 'name_reviewer', { ...named, reviewer_user_id: BEN }, 409, 'reviewer_not_independent');
  await refused(ADA, 'sign_off', {}, 403, 'not_named_reviewer');
  await refused(BEN, 'sign_off', {}, 403, 'not_named_reviewer');
  // Named, then edited the wording: no longer independent, even though still named.
  await nameSigner(id, RAE);
  await done(RAE, id, 'edit', { changes: { caveat: 'Unrealised values are estimates only.' } });
  await done(BEN, id, 'validate', { source: FUND.source });
  await refused(RAE, 'sign_off', {}, 403, 'reviewer_not_independent');
  await nameSigner(id);
  assert.equal((await done(QUINN, id, 'sign_off')).state, 'permitted');
  await refused(QUINN, 'sign_off', {}, 409, 'signoff_not_ready');
  // Whoever signed this wording stays independent of its evidence after another person is named.
  db.exec("INSERT INTO users (id, role, name, email, is_active) VALUES (8, 'admin', 'Sol Second', 'sol@example.test', 1)");
  await nameSigner(id, 8);
  await refused(QUINN, 'validate', { source: FUND.source }, 403, 'reviewer_cannot_validate');
  assert.equal((await claimOf(id)).state, 'permitted', 'naming someone else undoes no recorded sign-off');
  assert.equal((await listClaims(env(db), uid, {}, readDeps) as any).claims.length, 1);
  db.close();
});

test('the database itself refuses an unqualified or self-given review, and keeps every row', async () => {
  const { db, create, done } = await setup();
  const id = await create('valuation');
  await done(BEN, id, 'validate', { source: VALUE.source });
  const insert = (event: string, who: number, qualification: string | null, reviewer: number | null = null) => () => db.prepare(
    `INSERT INTO deal_performance_claim_events (claim_id, seq, event, actor_user_id, reviewer_user_id, qualification, payload_json, op_key, payload_sha256)
     VALUES (1, 90, ?, ?, ?, ?, '{}', 'raw-insert-01', ?)`).run(event, who, reviewer, qualification, 'a'.repeat(64));
  assert.throws(insert('signoff', QUINN, null), /dpce_signoff_qualified/);
  assert.throws(insert('signoff', QUINN, '  '), /dpce_signoff_qualified/);
  assert.throws(insert('signoff', ADA, QUALIFIED), /not reviewed by who prepared or validated/);
  assert.throws(insert('resolution', BEN, null), /not reviewed by who prepared or validated/);
  assert.throws(insert('reviewer_named', ADA, QUALIFIED), /dpce_reviewer_named/);
  assert.throws(insert('reviewer_named', QUINN, QUALIFIED, QUINN), /dpce_not_self_named/);
  assert.throws(insert('approved', QUINN, QUALIFIED), /CHECK constraint failed/);
  assert.throws(() => db.exec("UPDATE deal_performance_claim_events SET payload_json = '{}'"), /append-only/);
  assert.throws(() => db.exec('DELETE FROM deal_performance_claim_events'), /append-only/);
  assert.throws(() => db.exec("UPDATE deal_performance_claims SET kind = 'fund_return'"), /immutable/);
  assert.throws(() => db.exec('DELETE FROM deal_performance_claims'), /immutable/);
  db.close();
});

test('a validation is the server’s comparison: a difference fails it and a value the source does not give is not a match', async () => {
  const { db, create, act, done } = await setup();
  for (const kind of CLAIM_KINDS) {
    for (const fact of KIND_RULES[kind].compares) {
      const other: Record<string, unknown> = {
        figure: '$7m', role: 'Observer', period_start: '2017-01-01', period_end: '2026-10-31', as_of: '2025-01-01',
        population_counted: 1, population_total: 40, basis: 'Another basis', gross_net: 'gross', comparison_source: 'Another benchmark',
      };
      const id = await create(kind);
      const wrong = await done(BEN, id, 'validate', { source: { ...CASES[kind].source, [fact]: other[fact] }, outcome: 'passed', state: 'permitted' });
      assert.deepEqual([wrong.validation.outcome, wrong.validation.checks[fact], wrong.state], ['failed', 'differs', 'blocked'], `${kind}.${fact}`);
      assert.deepEqual(wrong.blockers.find((b: any) => b.code === 'validation_not_passed').fields, [fact]);
      const silentId = await create(kind);
      const silent = await done(BEN, silentId, 'validate', { source: { ...CASES[kind].source, [fact]: null } });
      assert.deepEqual([silent.validation.outcome, silent.validation.checks[fact], silent.state], ['incomplete', 'not_compared', 'blocked'], `${kind}.${fact} silent`);
    }
  }
  const none = await create('fund_return', { comparison_source: null });
  assert.equal((await done(BEN, none, 'validate', { source: FUND.source })).validation.checks.comparison_source, 'not_applicable');
  const bad = await act(BEN, none, 'validate', { source: { figure: '1.6x' } });
  assert.deepEqual([bad.code, bad.extra.fields], ['invalid_fields', { label: 'required' }]);
  db.close();
});

// ------------------------------------------------------------------------------------------------ conflict

test('conflicting figures hold the claim until the named independent reviewer records which source stands and why', async () => {
  const { db, uid, create, act, done, claimOf, clear } = await setup();
  const id = await create('valuation');
  await clear(id, VALUE.source);
  await done(ADA, id, 'place', { location: 'Memo section 3', audience: 'invited', quotes: 'figure' });
  await done(ADA, id, 'place', { location: 'Data room index', audience: 'invited', quotes: 'link' });
  const cap = { label: 'SAFE', figure: '$8m', as_of: '2026-10-02', basis: 'Post-money valuation cap' };
  let c = await done(BEN, id, 'validate', { source: cap });
  assert.deepEqual([c.state, c.validation.outcome, c.conflict.sources, codes(c)[0]], ['held', 'conflict', ['Board minutes', 'SAFE'], 'conflicting_figures']);
  assert.deepEqual(c.placements.map((p: any) => p.state), ['held', 'held'], 'a conflict holds the link too');
  assert.equal(c.signoff.recorded, null);
  // Neither new wording, nor a fresh reading, nor a restatement that agrees releases it.
  c = await done(ADA, id, 'edit', { changes: { wording: 'Northfern Labs is valued at $8m post-money.', figure: '$8m' } });
  assert.equal(c.state, 'held');
  c = await done(BEN, id, 'validate', { source: { ...cap, figure: '$9m' } });
  assert.deepEqual([c.state, c.validation.outcome], ['held', 'conflict']);
  await done(BEN, id, 'validate', { source: cap });
  const tryResolve = async (who: number, body: Record<string, unknown>) => { const o = await act(who, id, 'resolve', body); return [o.status, o.code]; };
  const verdict = { stands: 'Board minutes', reason: 'The SAFE states a cap, not a priced valuation.' };
  assert.deepEqual(await tryResolve(RAE, verdict), [403, 'not_named_reviewer']);
  c = await done(ADA, id, 'name_reviewer', { purpose: 'resolution', reviewer_user_id: RAE });
  assert.equal(c.conflict.reviewer.user_id, RAE);
  assert.deepEqual(await tryResolve(BEN, verdict), [403, 'not_named_reviewer']);
  assert.deepEqual(await tryResolve(RAE, { ...verdict, stands: 'The claim' }), [422, 'invalid_source']);
  assert.deepEqual(await tryResolve(RAE, { ...verdict, reason: '' }), [422, 'invalid_fields']);
  c = await done(RAE, id, 'resolve', verdict);
  assert.deepEqual([c.conflict, c.resolution.stands, c.resolution.reason, c.resolution.user_id], [null, verdict.stands, verdict.reason, RAE]);
  assert.deepEqual(c.placements.map((p: any) => [p.state, p.returned?.reason]), [['back_for_review', 'conflicting_figures'], ['permitted', undefined]]);
  // The resolution validates nothing: the claim still states the other figure, and both reviews start again.
  assert.deepEqual([c.state, codes(c)], ['awaiting_validation', ['stale_validation', 'missing_signoff']]);
  c = await done(BEN, id, 'validate', { source: cap });
  assert.deepEqual([c.validation.outcome, c.state], ['set_aside', 'blocked'], 'agreeing with the source set aside is not validation');
  await done(ADA, id, 'edit', { changes: { wording: VALUE.facts.wording, figure: '$9m' } });
  await done(BEN, id, 'validate', { source: VALUE.source });
  assert.equal((await done(QUINN, id, 'sign_off')).state, 'permitted');
  assert.deepEqual(await tryResolve(RAE, verdict), [409, 'claim_not_held']);
  // The source set aside changes its figure: it speaks again, and holds the claim again.
  assert.equal((await done(BEN, id, 'validate', { source: { ...cap, figure: '$7m' } })).state, 'held');
  assert.equal((await claimOf(id)).state, 'held');
  assert.deepEqual((await previewClaims(env(db), uid, { audience: 'invited' }, readDeps) as any).claims, []);
  db.close();
});

test('a resolver is independent of the evidence, and sources that still disagree keep the hold', async () => {
  const { db, create, act, done } = await setup();
  const id = await create('fund_return');
  const src = (label: string, over: Record<string, unknown>) => ({ ...FUND.source, label, ...over });
  await done(BEN, id, 'validate', { source: src('A', {}) });
  await done(ADA, id, 'name_reviewer', { purpose: 'resolution', reviewer_user_id: RAE });
  await done(RAE, id, 'validate', { source: src('B', { figure: '1.4x', population_counted: null }) });
  assert.equal((await act(RAE, id, 'resolve', { stands: 'A', reason: 'Audited.' })).code, 'reviewer_not_independent');
  await done(BEN, id, 'validate', { source: src('C', { figure: null, population_counted: 11 }) });
  await done(BEN, id, 'validate', { source: src('D', { figure: null, population_counted: 10 }) });
  await done(ADA, id, 'name_reviewer', { purpose: 'resolution', reviewer_user_id: QUINN });
  let c = await done(QUINN, id, 'resolve', { stands: 'B', reason: 'B is the restated record.' });
  assert.deepEqual([c.state, c.conflict.sources, c.conflict.readings.length], ['held', ['C', 'D'], 3], 'B rules out A; C and D still count differently');
  c = await done(QUINN, id, 'resolve', { stands: 'C', reason: 'C lists each investment.' });
  assert.deepEqual([c.state, c.conflict], ['awaiting_validation', null]);
  db.close();
});

// ------------------------------------------------------------------------------------------------ blockers

test('selective population, unclear role and an omitted qualifier each block reuse with their reason, reviews or not', async () => {
  const { db, uid, create, claimOf, act, done } = await setup();
  const only = async (kind: ClaimKind, over: Record<string, unknown>) => {
    const id = await create(kind, over);
    await done(BEN, id, 'validate', { source: CASES[kind].source });
    const c = await done(ADA, id, 'name_reviewer', { purpose: 'signoff', reviewer_user_id: QUINN, qualification: QUALIFIED });
    assert.equal((await act(QUINN, id, 'sign_off')).ok, c.state === 'awaiting_signoff');
    return c;
  };
  const partner = (over: Record<string, unknown>) => only('portfolio_relationship', { wording: 'Moss Reed backed 4 companies that raised a Series A.', population_selection: null, ...over });
  for (const over of [{}, { population_selection: '4 of 11' }, { population_selection: '4 companies' },
    { wording: 'Of 11 companies, some raised a Series A.', population_selection: 'Of 11 companies' }]) {
    const c = await partner(over);
    assert.deepEqual([c.state, codes(c)], ['blocked', ['selective_population', 'missing_signoff']], JSON.stringify(over));
    assert.match(c.blockers[0].reason, /4 of 11/);
  }
  assert.equal((await only('portfolio_relationship', {})).state, 'awaiting_signoff', 'the selection is stated in the wording');
  const role = await create('portfolio_relationship', { role: null });
  assert.deepEqual([(await claimOf(role)).state, codes(await claimOf(role))[0]], ['blocked', 'unclear_role']);
  const omitted = async (kind: ClaimKind, over: Record<string, unknown>, missing: string[]) => {
    const c = await only(kind, over);
    assert.deepEqual([c.state, c.blockers[0].code, c.blockers[0].missing], ['blocked', 'omitted_qualifier', missing]);
  };
  const bareRaise = 'Northfern Labs has raised $2.1m in its seed round.';
  await omitted('financing_announcement', { wording: bareRaise }, ['committed, not yet closed', 'committed']);
  await omitted('financing_announcement', { wording: bareRaise, qualifiers: [] }, ['committed']);
  await omitted('fund_return', { wording: 'Tallgrass Fund II returned 1.6x across all 12 investments.' }, ['net']);
  assert.equal((await previewClaims(env(db), uid, { audience: 'invited' }, readDeps) as any).claims.length, 1, 'only the one that states its selection');
  db.close();
});

test('an unapproved audience blocks only the placement that reaches it', async () => {
  const { db, create, act, done, clear } = await setup();
  const id = await create('personal_experience');
  await clear(id, CASES.personal_experience.source);
  await done(ADA, id, 'place', { location: 'Memo, team', audience: 'invited', quotes: 'figure' });
  let c = await done(ADA, id, 'place', { location: 'Marketplace teaser', audience: 'marketplace_teaser', quotes: 'figure' });
  c = await done(ADA, id, 'place', { location: 'Teaser link', audience: 'marketplace_teaser', quotes: 'link' });
  assert.deepEqual(c.placements.map((p: any) => [p.state, p.blockers.map((b: any) => b.code)]),
    [['permitted', []], ['blocked', ['unapproved_audience']], ['blocked', ['unapproved_audience']]]);
  assert.equal(c.state, 'permitted');
  assert.match(c.placements[0].revision_uid, /^[a-z0-9-]{36}$/, 'the draft revision it was placed in');
  c = await done(ADA, id, 'remove_placement', { placement: c.placements[1].id });
  assert.deepEqual(c.placements.map((p: any) => p.location), ['Memo, team', 'Teaser link']);
  assert.equal((await act(ADA, id, 'remove_placement', { placement: 999 })).code, 'placement_not_found');
  assert.deepEqual((await act(ADA, id, 'place', { location: 'x', audience: 'everyone', quotes: 'figure' })).extra.fields, { audience: 'not_an_audience' });
  assert.deepEqual((await act(ADA, id, 'place', { location: 'x', audience: 'invited', quotes: 'all' })).extra.fields, { quotes: 'not_figure_or_link' });
  assert.deepEqual((await act(ADA, id, 'place', { location: '', audience: 'invited', quotes: 'link' })).extra.fields, { location: 'required' });
  // A link keeps its own sign-off's audiences: one approved later still waits for the next sign-off.
  c = await done(ADA, id, 'edit', { changes: { audiences: ['invited', 'marketplace_teaser'] } });
  assert.equal(c.placements[1].state, 'awaiting_validation');
  db.close();
});

// ------------------------------------------------------------------------------------------------ affected placements

test('a changed calculation sends back only the placements that quote the figure; the link and other claims stay', async () => {
  const { db, create, act, done, clear, claimOf } = await setup();
  const id = await create('fund_return'), other = await create('personal_experience');
  await clear(other, CASES.personal_experience.source);
  await done(ADA, other, 'place', { location: 'Memo, team', audience: 'invited', quotes: 'figure' });
  await done(ADA, id, 'place', { location: 'Data room index', audience: 'invited', quotes: 'link' });
  assert.equal((await claimOf(id)).placements[0].state, 'awaiting_validation', 'a link is not permitted before any sign-off');
  await clear(id, FUND.source);
  await done(ADA, id, 'place', { location: 'Memo section 4', audience: 'invited', quotes: 'figure' });
  await done(ADA, id, 'place', { location: 'Investor preview', audience: 'invited_nda', quotes: 'figure' });
  await done(ADA, id, 'place', { location: 'Teaser', audience: 'marketplace_teaser', quotes: 'figure' });
  assert.equal((await act(ADA, id, 'recalculate', { source: 'Another record', after: { figure: '1.4x' } })).code, 'invalid_source');
  assert.equal((await act(ADA, id, 'recalculate', { source: FUND.source.label, after: { figure: '1.6x' } })).code, 'changes_required');
  assert.deepEqual((await act(ADA, id, 'recalculate', { source: FUND.source.label, after: null })).extra.fields, { after: 'required' });
  assert.deepEqual((await act(ADA, id, 'recalculate', { source: FUND.source.label, after: { state: 'x' } })).extra.fields, { state: 'unknown_field' });

  let c = await done(ADA, id, 'recalculate', { source: FUND.source.label, after: { figure: '1.4x', version: 'restated' } });
  assert.deepEqual(c.placements.map((p: any) => p.state), ['permitted', 'back_for_review', 'back_for_review', 'blocked']);
  assert.deepEqual([c.placements[1].returned.reason, c.placements[0].returned, c.placements[3].returned], ['calculation_changed', null, null]);
  assert.deepEqual([c.calculation_change.source, c.calculation_change.before, c.calculation_change.after], [FUND.source.label, { figure: '1.6x' }, { figure: '1.4x' }]);
  assert.deepEqual([c.state, codes(c), c.signoff.recorded], ['awaiting_validation', ['stale_validation', 'missing_signoff'], null]);
  assert.deepEqual([(await claimOf(other)).state, (await claimOf(other)).placements[0].state], ['permitted', 'permitted']);

  // The old wording no longer matches; the corrected one needs both reviews before anything is permitted again.
  c = await done(BEN, id, 'validate', { source: { ...FUND.source, figure: '1.4x' } });
  assert.deepEqual([c.state, c.placements.map((p: any) => p.state)], ['blocked', ['permitted', 'blocked', 'blocked', 'blocked']]);
  await done(ADA, id, 'edit', { changes: { wording: FUND.facts.wording.replace('1.6x', '1.4x'), figure: '1.4x' } });
  c = await done(BEN, id, 'validate', { source: { ...FUND.source, figure: '1.4x' } });
  assert.deepEqual(c.placements.map((p: any) => p.state), ['permitted', 'back_for_review', 'back_for_review', 'blocked']);
  c = await done(QUINN, id, 'sign_off');
  assert.deepEqual(c.placements.map((p: any) => [p.state, p.returned]), [['permitted', null], ['permitted', null], ['permitted', null], ['blocked', null]]);

  // A reading that quietly differs from the same source's last one is a changed calculation too, on any compared fact.
  c = await done(BEN, id, 'validate', { source: { ...FUND.source, figure: '1.4x', basis: 'TVPI, new method' } });
  assert.deepEqual([c.placements[1].returned.reason, c.calculation_change.after, c.validation.outcome], ['calculation_changed', { basis: 'TVPI, new method' }, 'failed']);
  db.close();
});

test('new wording restarts both reviews and sends quoting placements back; a note restarts nothing', async () => {
  const { db, create, act, done, clear } = await setup();
  const id = await create('fund_return');
  await clear(id, FUND.source);
  await done(ADA, id, 'place', { location: 'Memo', audience: 'invited', quotes: 'figure' });
  let c = await done(ADA, id, 'note', { text: 'PRIVATE: one mark rests on a single bid.' });
  assert.deepEqual([c.state, c.private_notes.map((n: any) => n.text)], ['permitted', ['PRIVATE: one mark rests on a single bid.']]);
  assert.equal((await act(ADA, id, 'edit', { changes: { role: FUND.facts.role } })).code, 'changes_required');
  c = await done(ADA, id, 'edit', { changes: { caveat: null } });
  assert.deepEqual([c.version_no, c.facts.caveat, c.facts.figure, c.state, c.placements[0].state], [2, null, '1.6x', 'blocked', 'blocked']);
  c = await done(ADA, id, 'edit', { changes: { caveat: 'Values are estimates.' } });
  assert.deepEqual([c.state, c.placements[0].state, c.placements[0].returned.reason, c.validation.stale], ['awaiting_validation', 'back_for_review', 'wording_changed', true]);
  // A failed validation after the sign-off ends it as well.
  await done(BEN, id, 'validate', { source: FUND.source });
  await done(QUINN, id, 'sign_off');
  c = await done(BEN, id, 'validate', { source: { ...FUND.source, label: 'Auditor letter', basis: 'Another basis' } });
  assert.deepEqual([c.state, c.signoff.recorded], ['blocked', null]);
  c = await done(BEN, id, 'validate', { source: FUND.source });
  assert.equal(c.state, 'awaiting_signoff', 'the earlier sign-off does not come back');
  db.close();
});

// ------------------------------------------------------------------------------------------------ the past

test('an earlier moment is rebuilt exactly: wording, sources, reviews and placements, by event or by time', async () => {
  const { db, uid, create, done, clear } = await setup();
  const id = await create('fund_return');
  await clear(id, FUND.source);
  const then = await done(ADA, id, 'place', { location: 'Memo', audience: 'invited', quotes: 'figure' });
  const moment = new Date(clock).toISOString();
  await done(ADA, id, 'recalculate', { source: FUND.source.label, after: { figure: '1.4x' } });
  await done(ADA, id, 'edit', { changes: { wording: FUND.facts.wording.replace('1.6x', '1.4x'), figure: '1.4x' } });
  const later = await create('valuation');

  const now: any = await readClaim(env(db), uid, id, {}, readDeps);
  assert.deepEqual([now.at, now.events.length, now.claim.state, now.claim.facts.figure], [7, 7, 'awaiting_validation', '1.4x']);
  assert.deepEqual(now.events.map((e: any) => e.event), ['version', 'validation', 'reviewer_named', 'signoff', 'placement_added', 'recalculation', 'version']);
  assert.equal(now.events[0].payload.facts.wording, FUND.facts.wording);
  const at: any = await readClaim(env(db), uid, id, { at: String(then.revision) }, readDeps);
  assert.deepEqual(at.claim, then);
  assert.deepEqual([at.claim.state, at.claim.facts.wording, at.claim.validation.source.label, at.claim.signoff.recorded.name, at.claim.placements[0].state],
    ['permitted', FUND.facts.wording, FUND.source.label, 'Quinn Signer', 'permitted']);
  for (const q of [moment, moment.slice(0, 19).replace('T', ' ')]) {
    const past: any = await listClaims(env(db), uid, { as_of: q }, readDeps);
    assert.deepEqual(past.claims, [then], 'a claim written later is not in it');
  }
  assert.deepEqual((await listClaims(env(db), uid, {}, readDeps) as any).claims.map((c: any) => c.uid), [id, later]);
  assert.deepEqual((await listClaims(env(db), uid, { as_of: '2020-01-01 00:00:00' }, readDeps) as any).claims, []);
  for (const as_of of ['yesterday', '2026-02-30 00:00:00', '']) assert.equal((await listClaims(env(db), uid, { as_of }, readDeps) as any).code, 'invalid_as_of');
  for (const bad of ['0', '8', '-1', 'x']) assert.equal((await readClaim(env(db), uid, id, { at: bad }, readDeps) as any).code, 'invalid_at', bad);
  assert.equal(foldClaim('valuation', []), null);
  db.close();
});

// ------------------------------------------------------------------------------------------------ the recipient

test('a recipient reads approved claims for their audience only, with nothing private and no sign of the others', async () => {
  const { db, uid, create, done, clear } = await setup();
  const fund = await create('fund_return');
  await clear(fund, { ...FUND.source, version: 'PRIVATE-FILE-V3' });
  await done(ADA, fund, 'note', { text: 'PRIVATE: single bid.' });
  await done(ADA, fund, 'place', { location: 'PRIVATE-LOCATION', audience: 'invited', quotes: 'figure' });
  const person = await create('personal_experience');
  await clear(person, CASES.personal_experience.source);
  await create('valuation');
  await create('financing_announcement', { audiences: ['marketplace_teaser'] });

  const invited: any = await previewClaims(env(db), uid, { audience: 'invited' }, readDeps);
  assert.deepEqual(Object.keys(invited).sort(), ['audience', 'claims', 'ok']);
  const { wording, subject, role, period_start, period_end, population_counted, population_total, population_unit, basis, gross_net, comparison_source, caveat } = FUND.facts;
  assert.deepEqual(invited.claims[0], {
    kind: 'fund_return', subject, wording, role, period_start, period_end, as_of: null, population_counted, population_total, population_unit,
    basis, gross_net, comparison_source, caveat, source: FUND.source.label,
  });
  assert.deepEqual(invited.claims.map((c: any) => c.kind), ['fund_return', 'personal_experience']);
  assert.doesNotMatch(JSON.stringify(invited), /PRIVATE|Quinn|Ben Checker|Ada|Chartered|Licensed|valued at|Northfern/);
  const nda: any = await previewClaims(env(db), uid, { audience: 'invited_nda' }, readDeps);
  assert.deepEqual(nda.claims.map((c: any) => c.kind), ['fund_return']);
  assert.deepEqual(await previewClaims(env(db), uid, { audience: 'marketplace_teaser' }, readDeps), { ok: true, audience: 'marketplace_teaser', claims: [] });
  assert.equal((await previewClaims(env(db), uid, { audience: 'everyone' }, readDeps) as any).code, 'invalid_audience');
  db.close();
});

// ------------------------------------------------------------------------------------------------ writes

test('one event per write: a retry replays, a stale or racing writer is refused, and each is audited without its words', async () => {
  const { db, uid, create, claimOf } = await setup();
  const id = await create('valuation');
  const n = (sql: string) => Number((db.prepare(sql).get() as any).n);
  const events = () => n('SELECT COUNT(*) AS n FROM deal_performance_claim_events');
  const run = (body: Record<string, unknown>, who = ADA, name: ClaimActionName = 'note', on = env(db)): Promise<any> => actOnClaim(on, user(who), uid, id, name, body, deps(who));
  const body = { expected_revision: 1, operation_key: 'retry-key-0001', text: 'First.' };
  assert.deepEqual([(await run(body)).recorded_revision, events()], [2, 2]);
  const again = await run(body);
  assert.deepEqual([again.ok, again.replayed, again.recorded_revision, events()], [true, true, 2, 2]);
  assert.equal((await run({ ...body, text: 'Second.' })).code, 'operation_key_reused');
  const stale = await run({ ...body, operation_key: key() });
  assert.deepEqual([stale.status, stale.code, stale.extra.revision], [409, 'revision_conflict', 2]);
  for (const expected_revision of [undefined, '2', 0, 1.5]) assert.equal((await run({ ...body, operation_key: key(), expected_revision })).code, 'expected_revision_required');
  assert.equal((await run({ ...body, operation_key: 'short' })).code, 'invalid_operation_key');
  assert.deepEqual((await run({ ...body, operation_key: key(), expected_revision: 2, text: '' })).extra.fields, { text: 'required' });

  // Another writer commits between this one's read and its batch.
  const raced = env(db), batch = raced.DB.batch.bind(raced.DB);
  raced.DB = { ...raced.DB, prepare: raced.DB.prepare.bind(raced.DB), batch: async (stmts: any[]) => {
    await run({ expected_revision: 2, operation_key: 'racing-writer-1', text: 'Theirs.' }, BEN);
    return batch(stmts);
  } };
  const lost = await run({ expected_revision: 2, operation_key: key(), text: 'Mine.' }, ADA, 'note', raced);
  assert.deepEqual([lost.code, lost.extra?.revision, events()], ['revision_conflict', 3, 3]);
  assert.deepEqual((await claimOf(id)).private_notes.map((x: any) => x.text), ['First.', 'Theirs.']);

  // The audit row and the event land together or not at all.
  const down = env(db);
  down.DB = { ...down.DB, prepare: down.DB.prepare.bind(down.DB), batch: async () => { throw new Error('synthetic'); } };
  assert.deepEqual([(await run({ expected_revision: 3, operation_key: key(), text: 'x' }, ADA, 'note', down)).code, events()], ['action_not_committed', 3]);
  db.exec("CREATE TRIGGER block_audit BEFORE INSERT ON admin_audit_log BEGIN SELECT RAISE(ABORT, 'synthetic'); END");
  assert.deepEqual([(await run({ expected_revision: 3, operation_key: key(), text: 'x' })).code, events()], ['action_not_committed', 3]);
  db.exec('DROP TRIGGER block_audit');

  await run({ expected_revision: 3, operation_key: key(), purpose: 'signoff', reviewer_user_id: QUINN, qualification: QUALIFIED }, ADA, 'name_reviewer');
  const audit = db.prepare("SELECT admin_user_id, action, viewed_user_id, filters_json FROM admin_audit_log WHERE action LIKE 'deal_performance_claim_%' ORDER BY id").all() as any[];
  assert.deepEqual(audit.map((a) => [a.admin_user_id, a.action, a.viewed_user_id]), [
    [ADA, 'deal_performance_claim_version', null], [ADA, 'deal_performance_claim_note', null], [BEN, 'deal_performance_claim_note', null],
    [ADA, 'deal_performance_claim_reviewer_named', QUINN]]);
  assert.deepEqual(JSON.parse(audit[1].filters_json), { preparation_uid: uid, claim_uid: id, kind: 'valuation', revision: 2 });

  const made = { kind: 'valuation', facts: VALUE.facts, operation_key: 'create-key-0001' };
  const first: any = await createClaim(env(db), user(ADA), uid, made, deps());
  const second: any = await createClaim(env(db), user(ADA), uid, made, deps());
  assert.deepEqual([first.replayed, second.replayed, second.claim_uid === first.claim_uid], [false, true, true]);
  assert.equal((await createClaim(env(db), user(ADA), uid, { ...made, kind: 'fund_return' }, deps()) as any).code, 'operation_key_reused');
  assert.equal(n('SELECT COUNT(*) AS n FROM deal_performance_claims'), 2);
  assert.equal((await createClaim(env(db), user(ADA), uid, { ...made, kind: 'rumour' }, deps()) as any).code, 'invalid_kind');
  db.close();
});

// ------------------------------------------------------------------------------------------------ the gate

const app = (() => {
  const a = new Hono();
  a.route(mount.path, mount.router as any);
  a.onError((err: any, c) => {
    const st = AUTH_ERROR_STATUSES[err?.message ?? ''];
    return st ? c.json({ detail: err.message }, st) : c.json({ detail: 'Internal server error' }, 500);
  });
  return a;
})();
async function call(DB: unknown, who: number, method: string, path: string, body?: unknown, extra: Record<string, unknown> = {}) {
  const tok = await new SignJWT({ user_id: who, role: ROLE[who] }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(JWT_SECRET));
  const res = await app.fetch(new Request(`http://x/api/admin/deals${path}`, {
    method, headers: { Authorization: `Bearer ${tok}`, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body),
  }), { JWT_SECRET, ENVIRONMENT: 'development', DB, ...extra } as any);
  return { status: res.status, cache: res.headers.get('Cache-Control'), body: await res.json().catch(() => null) as any };
}

test('the routes: admins of this deployment only, each path does its own action, and a failed read is never an empty list', async () => {
  const { db, uid } = await setup();
  const DB = d1Over(db);
  const made = await call(DB, ADA, 'POST', `/${uid}/claims`, { kind: 'fund_return', facts: FUND.facts, operation_key: key() });
  assert.deepEqual([made.status, made.body.claim.state, made.cache], [201, 'awaiting_validation', 'no-store'], JSON.stringify(made.body));
  const base = `/${uid}/claims/${made.body.claim_uid}`;
  let revision = 1;
  const write = async (who: number, method: string, path: string, body: Record<string, unknown>) => {
    const out = await call(DB, who, method, `${base}${path}`, { expected_revision: revision, operation_key: key(), ...body });
    assert.equal(out.status, 200, `${path}: ${JSON.stringify(out.body)}`);
    revision += 1;
    return out.body.claim;
  };
  await write(ADA, 'PATCH', '', { changes: { rights: 'Licensed' } });
  await write(BEN, 'POST', '/validation', { source: FUND.source });
  await write(ADA, 'POST', '/reviewer', { purpose: 'signoff', reviewer_user_id: QUINN, qualification: QUALIFIED });
  assert.equal((await write(QUINN, 'POST', '/signoff', {})).state, 'permitted');
  const placed = await write(ADA, 'POST', '/placements', { location: 'Memo', audience: 'invited', quotes: 'figure' });
  await write(ADA, 'POST', '/placements/remove', { placement: placed.placements[0].id });
  await write(ADA, 'POST', '/notes', { text: 'A note.' });
  assert.equal((await call(DB, ADA, 'GET', `/${uid}/claims/preview?audience=invited`)).body.claims.length, 1);
  await write(ADA, 'POST', '/recalculation', { source: FUND.source.label, after: { figure: '1.4x' } });
  await write(BEN, 'POST', '/validation', { source: { ...FUND.source, label: 'Second record' } });
  await write(ADA, 'POST', '/reviewer', { purpose: 'resolution', reviewer_user_id: RAE });
  assert.equal((await write(RAE, 'POST', '/resolution', { stands: 'Second record', reason: 'Audited.' })).resolution.stands, 'Second record');
  assert.equal((await call(DB, ADA, 'GET', `${base}?at=5`)).body.claim.state, 'permitted');
  assert.equal((await call(DB, ADA, 'GET', `/${uid}/claims?as_of=2020-01-01T00:00:00Z`)).body.claims.length, 0);

  const reads = [`/${uid}/claims`, `/${uid}/claims/preview?audience=invited`, base];
  const writes: Array<[string, string]> = [['POST', `/${uid}/claims`], ['PATCH', base],
    ...['validation', 'reviewer', 'signoff', 'resolution', 'recalculation', 'placements', 'placements/remove', 'notes'].map((p): [string, string] => ['POST', `${base}/${p}`])];
  for (const who of [PIA, IVO]) {
    for (const p of reads) assert.equal((await call(DB, who, 'GET', p)).status, 403, p);
    for (const [m, p] of writes) assert.equal((await call(DB, who, m, p, {})).status, 403, p);
  }
  for (const [m, p] of writes) {
    const bad = await call(DB, ADA, m, p, []);
    assert.deepEqual([bad.status, bad.body.error], [400, 'invalid_body'], p);
  }
  for (const p of reads) {
    assert.deepEqual([(await call(DB, ADA, 'GET', p.replace(uid, 'no-such-prep-01'))).body.error], ['preparation_not_found']);
    assert.equal((await call(DB, ADA, 'GET', p, undefined, { BRANCH_CODE: 'SE' })).status, 404, 'another deployment’s preparation');
    const failing = { ...DB, prepare: (sql: string) => { if (/FROM deal_performance_claim_events e JOIN/.test(sql)) throw new Error('synthetic'); return DB.prepare(sql); } };
    const broken = await call(failing, ADA, 'GET', p);
    assert.deepEqual([broken.status, broken.body.error, 'claims' in broken.body], [503, 'claims_unavailable', false], p);
  }
  assert.equal((await call(DB, ADA, 'GET', `/${uid}/claims/no-such-claim`)).body.error, 'claim_not_found');
  assert.equal((await call(DB, ADA, 'GET', `/${uid}/claims/x`)).body.error, 'invalid_id');
  // A claim is found only under its own preparation.
  const other: any = await createPreparationDraft(env(db), user(ADA), { company_id: 70, project_id: 10, new_round: true, operation_key: key() }, deps() as any);
  assert.equal((await call(DB, ADA, 'GET', `/${other.preparation_uid}/claims/${made.body.claim_uid}`)).body.error, 'claim_not_found');
  db.close();
});

test('each action asks for its own capability, and every refusal has a sentence', async () => {
  const { db, uid, create } = await setup();
  const id = await create('valuation');
  const only = (...caps: string[]) => ({ capabilities: new Set(caps), now: () => new Date(clock) }) as any;
  for (const [name, action] of Object.entries(CLAIM_ACTIONS)) {
    const out: any = await actOnClaim(env(db), user(ADA), uid, id, name as ClaimActionName, {}, only('read', action.cap === 'edit' ? 'review' : 'edit'));
    assert.deepEqual([out.status, out.code], [403, `preparation_${action.cap}_not_permitted`], name);
  }
  assert.deepEqual(Object.entries(CLAIM_ACTIONS).filter(([, a]) => a.cap === 'review').map(([n]) => n), ['validate', 'sign_off', 'resolve']);
  assert.equal((await createClaim(env(db), user(ADA), uid, {}, only('read', 'review')) as any).code, 'preparation_edit_not_permitted');
  for (const out of [await listClaims(env(db), uid, {}, only()), await readClaim(env(db), uid, id, {}, only()), await previewClaims(env(db), uid, { audience: 'invited' }, only())] as any[]) {
    assert.deepEqual([out.status, out.code], [403, 'not_permitted']);
  }
  const { readFileSync } = await import('node:fs');
  const src = ['../src/services/dealPerformanceClaimStore.ts', '../src/routes/admin_deal_performance_claims.ts'].map((f) => readFileSync(new URL(f, import.meta.url), 'utf8')).join('\n');
  const sent = new Set([...src.matchAll(/refuse\(\d+, '([a-z_]+)'|code: '([a-z_]+)' \}(?=\)|;)/g)].map((m) => m[1] ?? m[2]).filter((c) => c !== 'batch_failed'));
  for (const code of sent) assert.ok(MESSAGES[code], `${code} has no sentence`);
  assert.ok(sent.size > 20);
  const s = foldClaim('valuation', [{ seq: 1, event: 'version', actor_user_id: 1, payload: { facts: nextFacts(null, VALUE.facts).facts }, at: '2026-12-01 09:00:00' }])!;
  assert.deepEqual([claimState(s), claimBlockers(s).length], ['awaiting_validation', 2]);
  db.close();
});
