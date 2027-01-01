/**
 * D10647 part 2 (#10647): a raise round's numbered revisions, each instrument's term states, readiness gaps, money by
 * state and scenario comparison, over the migrated schema with signed requests. Every name and figure is made up.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/round_revisions_10647.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import type { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { SignJWT } from 'jose';
import { openSchema } from './_schema_once.mjs';
import { d1Over } from './_d1_sqlite.mjs';
import { AUTH_ERROR_STATUSES } from '../src/util/authErrors.ts';
import { mount } from '../src/routes/round_revisions.ts';
import { writeSnapshot } from '../src/services/financialStatements/store.ts';
import { moneyIn } from '../src/services/roundRevisions/money.ts';

const JWT_SECRET = 'synthetic-10647-only-not-a-real-credential'.repeat(2);
const FAY = 1, CID = 2, AVA = 3, SOL = 4, IVY = 5, ADA = 6, BEA = 7, P = 50, OTHER = 51;
const TERMS = { target_minor: 300_000_000, currency: 'USD', period_start: '2026-12-01', period_end: '2027-06-30', close_on: '2027-02-26', price_per_share_micros: 1_200_000, pool_top_up_shares: 800_000 };

/** 10,000,000 shares fully diluted: two founders at 44% and 36%, an angel at 10%, a pool of 10%. One complete SAFE. */
function world() {
  const db: DatabaseSync = openSchema();
  const u = db.prepare('INSERT INTO users (id, role, name, email, founder_id, is_active) VALUES (?, ?, ?, ?, ?, 1)');
  u.run(FAY, 'founder', 'Fay', 'fay@example.test', 10); u.run(CID, 'founder', 'Cid', 'cid@example.test', 20); u.run(AVA, 'advisor', 'Ava', 'ava@example.test', null);
  u.run(SOL, 'founder', 'Sol', 'sol@example.test', 40); u.run(IVY, 'investor', 'Ivy', 'ivy@example.test', null); u.run(ADA, 'admin', 'Ada', 'ada@example.test', null);
  u.run(BEA, 'founder', 'Bea', 'bea@example.test', 70);
  db.exec("INSERT INTO account_licences (user_id, licence, source, granted_by, granted_at) VALUES (7, 'investor', 'admin', 6, '2026-01-01T00:00:00Z')");
  db.prepare("INSERT INTO projects (id, name, founder_id) VALUES (?, 'Venture', 10), (?, 'Other', 40)").run(P, OTHER);
  const m = db.prepare("INSERT INTO project_members (project_id, user_id, role, status) VALUES (?, ?, ?, ?)");
  m.run(P, CID, 'cofounder', 'accepted'); m.run(P, AVA, 'advisor', 'accepted'); m.run(P, IVY, 'investor', 'accepted'); m.run(P, BEA, 'cofounder', 'accepted');
  db.exec(`INSERT INTO raise_rounds (id, uid, project_id, name, status, target_cents, currency) VALUES (1, 'round-1', 50, 'Seed', 'active', 300000000, 'USD'), (2, 'round-2', 51, 'Theirs', 'active', 100, 'USD');
    INSERT INTO cap_table_holders (id, user_id, project_id, name, kind) VALUES (1, 1, 50, 'Founder A', 'founder'), (2, 1, 50, 'Founder B', 'founder'), (3, 1, 50, 'Angel One', 'investor'), (4, 1, 50, 'Angel S', 'investor');
    INSERT INTO cap_table_share_classes (id, uid, project_id, name, kind, authorized_shares) VALUES (1, 'common', 50, 'Common', 'common', NULL), (2, 'pool', 50, 'Pool', 'option_pool', 1000000);
    INSERT INTO cap_table_issuances (uid, project_id, kind, holder_id, class_id, shares, issued_on, source, status, origin) VALUES
      ('f-a', 50, 'founding', 1, 1, 4400000, '2025-01-01', 'typed', 'recorded', 'owner'), ('f-b', 50, 'founding', 2, 1, 3600000, '2025-01-01', 'typed', 'recorded', 'owner'),
      ('f-c', 50, 'founding', 3, 1, 1000000, '2025-01-01', 'typed', 'recorded', 'owner');
    INSERT INTO cap_table_issuances (uid, project_id, kind, holder_id, amount_cents, currency, cap_cents, discount_bps, basis, mfn, issued_on, document_ref, source, status, origin)
      VALUES ('safe-1', 50, 'safe', 4, 50000000, 'USD', 800000000, NULL, 'pre_money', 0, '2025-06-01', 'data_room_files:9', 'signed', 'recorded', 'owner');
    INSERT INTO data_room_files (id, uid, project_id, name, r2_key) VALUES (9, 'file-9', 50, 'SAFE.pdf', 'k9'), (10, 'file-10', 50, 'Consent.pdf', 'k10'), (11, 'file-11', 51, 'Theirs.pdf', 'k11');`);
  const env: any = { DB: d1Over(db), JWT_SECRET, ENVIRONMENT: 'development' };
  return { db, env };
}
/** A SAFE with a discount and nothing else known. The engine alone would convert it on the discount. */
const partialSafe = (db: DatabaseSync) => db.exec(`INSERT INTO cap_table_issuances (uid, project_id, kind, holder_name, amount_cents, currency, discount_bps, source, status, origin)
  VALUES ('safe-2', 50, 'safe', 'Angel Two', 25000000, 'USD', 2000, 'typed', 'recorded', 'owner')`);
const plan = (db: DatabaseSync, currency = 'usd') => {
  db.exec(`INSERT INTO uof_scenarios (id, project_id, name, is_base, currency, amount_to_raise_cents, target_runway_months) VALUES (5, 50, 'Base', 1, '${currency}', 300000000, 18)`);
  const l = db.prepare('INSERT INTO uof_scenario_lines (scenario_id, category_key, share_pct) VALUES (5, ?, ?)');
  for (const [k, n] of [['product', 55], ['go-to-market', 30], ['infrastructure', 0], ['operations', 15], ['reserve', 0]] as const) l.run(k, n);
};
const books = async (w: ReturnType<typeof world>, cash = '420000.00', o: any = {}) => {
  w.db.exec("INSERT OR IGNORE INTO integrations (id, uid, user_id, provider_key, status, auth_type) VALUES (1, 'int-1', 1, 'quickbooks', 'active', 'oauth2')");
  const at = '2026-11-30';
  await writeSnapshot(w.env, { user: { id: FAY, role: 'founder', founder_id: 10, licences: ['founder'] } as any, projectId: P }, 1, { provider: 'quickbooks', entity_key: 'inc-1', report: 'balance_sheet', basis: 'accrual', currency: 'USD',
    requested: { as_of: at }, returned: { as_of: at }, lines: [{ source_key: 'total:BankAccounts', label: 'Total Bank Accounts', section: null, kind: 'cash_total', amount: cash }], ...o } as any);
};

const app = new Hono<any>();
app.route(mount.path, mount.router as any);
app.onError((err, c) => c.json({ detail: err.message }, (AUTH_ERROR_STATUSES[err.message] || 500) as any));
async function call(env: any, method: string, path: string, who: number | null = FAY, body?: unknown, claims: object = {}, extra: Record<string, string> = {}) {
  const headers: Record<string, string> = body === undefined ? { ...extra } : { 'content-type': 'application/json', ...extra };
  if (who != null) headers.Authorization = `Bearer ${await new SignJWT({ user_id: who, ...claims }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(JWT_SECRET))}`;
  const res = await app.request(`/api/round-revisions${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }, env);
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null, text, cache: res.headers.get('cache-control') };
}
let n = 0;
const key = () => `request-${++n}-0000`;
async function save(env: any, expected: number, terms: object, request_key = key()) {
  const r = await call(env, 'POST', `/${P}/revisions`, FAY, { ...terms, expected_revision: expected, request_key });
  assert.equal(r.status, 200, r.text);
  return r.body as { state: string; uid: string; revision: number };
}
const latest = async (env: any, who = FAY) => (await call(env, 'GET', `/${P}`, who)).body.latest;
const gap = (env: any, uid: string, o: object = {}) => call(env, 'POST', `/${P}/revisions/${uid}/gaps`, FAY, { label: 'Board consent for the pool', holds_up: 'Closing', about: 'pool', request_key: key(), ...o });
/** The database with every statement naming `table` failing. */
const failing = (env: any, table: string) => ({ ...env, DB: new Proxy(env.DB, { get: (t, k) => (k === 'prepare' ? (sql: string) => { if (sql.split(/\W+/).includes(table)) throw new Error('D1_ERROR: synthetic'); return t.prepare(sql); } : typeof t[k] === 'function' ? t[k].bind(t) : t[k]) }) });
const count = (db: DatabaseSync, table: string) => Number((db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as any).n);

// ───────────────────────────────────────────────────────────── reconciliation

test('a complete round reconciles its uses, its cash and its ownership', async () => {
  const w = world(); plan(w.db); await books(w);
  await save(w.env, 0, { ...TERMS, instruments: [{ instrument_uid: 'safe-1', terms: { discount: 'none' } }] });
  const r = await latest(w.env);
  assert.deepEqual([r.uses.state, r.uses.total_minor, r.uses.target_minor, r.uses.difference_minor, r.uses.horizon_months], ['recorded', 300_000_000, 300_000_000, 0, 18]);
  assert.equal(r.uses.lines.reduce((a: number, l: any) => a + l.minor, 0), 300_000_000);
  assert.deepEqual([r.cash.state, r.cash.opening.unrestricted_minor, r.cash.opening.as_of, r.cash.after_plan_minor], ['recorded', 42_000_000, '2026-11-30', 42_000_000]);
  const { before, after } = r.ownership;
  assert.deepEqual([before.state, before.figures.fully_diluted_shares, before.figures.founders.pct, before.figures.pool_pct, before.instruments_outstanding], ['recorded', 10_000_000, 80, 10, 1]);
  assert.equal(after.state, 'definitive', JSON.stringify(after));
  const f = after.figures;
  assert.deepEqual([f.fully_diluted_shares, f.new_shares, f.pool_top_up_shares, f.converted[0].shares, f.pre_money_minor, f.price_per_share_micros], [13_925_000, 2_500_000, 800_000, 625_000, 1_200_000_000, 1_200_000]);
  assert.deepEqual([f.founders.pct, f.new_investors_pct, f.pool_pct].map((x) => x.toFixed(2)), ['57.45', '17.95', '12.93']);
  assert.equal(f.holders.reduce((a: number, h: any) => a + h.shares, 0), 13_925_000, 'every share has a holder');
  assert.equal(r.instruments.items[0].blocking.length, 0);
});

test('a partly specified instrument gives no figure, no range and the list of what is missing', async () => {
  const w = world(); partialSafe(w.db);
  await save(w.env, 0, { ...TERMS, instruments: [{ instrument_uid: 'safe-1', terms: { discount: 'none' } }, { instrument_uid: 'safe-2', terms: { source: 'unreadable', discount: 'not_verified' } }] });
  const r = await latest(w.env), a = r.ownership.after;
  assert.deepEqual([a.state, a.figures], ['not_definitive', null]);
  assert.deepEqual(a.missing.map((m: any) => [m.instrument_uid, m.term, m.state]), [['safe-2', 'cap', 'not_recorded'], ['safe-2', 'discount', 'not_verified'], ['safe-2', 'basis', 'not_recorded'],
    ['safe-2', 'issued_on', 'not_recorded'], ['safe-2', 'mfn', 'not_recorded']], 'its MFN is unknown and, undated, so is which SAFE came first');
  assert.match(a.missing[0].sentence, /Valuation cap is not recorded/);
  const s2 = r.instruments.items.find((i: any) => i.instrument_uid === 'safe-2');
  assert.deepEqual(Object.fromEntries(s2.terms.map((t: any) => [t.term, t.state])), { amount: 'recorded', currency: 'recorded', cap: 'not_recorded', discount: 'not_verified', basis: 'not_recorded', mfn: 'not_recorded', issued_on: 'not_recorded', source: 'unreadable' });
  assert.equal(JSON.stringify(a).match(/"pct"/), null, 'no percentage anywhere in the answer');
  assert.equal(r.ownership.before.figures.founders.pct, 80, 'today is still shown');
});

test('each term that sets a conversion stops the figure on its own', async () => {
  const cases: [string, string | null, string][] = [
    ["UPDATE cap_table_issuances SET cap_cents = NULL WHERE uid = 'safe-1'", null, 'cap'], ["UPDATE cap_table_issuances SET basis = NULL WHERE uid = 'safe-1'", null, 'basis'],
    ["UPDATE cap_table_issuances SET amount_cents = NULL WHERE uid = 'safe-1'", null, 'amount'], ["UPDATE cap_table_issuances SET currency = 'EUR' WHERE uid = 'safe-1'", null, 'currency'],
    ['SELECT 1', 'price_per_share_micros', 'price_per_share'], ['SELECT 1', 'pool_top_up_shares', 'pool_top_up'],
    ["UPDATE cap_table_issuances SET kind = 'note', interest_bps = NULL WHERE uid = 'safe-1'", null, 'interest'],
    ["UPDATE cap_table_issuances SET kind = 'note', interest_bps = 500, issued_on = NULL WHERE uid = 'safe-1'", null, 'issued_on'],
    ["UPDATE cap_table_issuances SET kind = 'note', interest_bps = 500 WHERE uid = 'safe-1'", 'close_on', 'close_on'],
  ];
  for (const [sql, off, term] of cases) {
    const w = world(); w.db.exec(sql);
    await save(w.env, 0, { ...TERMS, ...(off ? { [off]: null } : {}), instruments: [{ instrument_uid: 'safe-1', terms: { discount: 'none' } }] });
    const a = (await latest(w.env)).ownership.after;
    assert.deepEqual([a.state, a.figures, a.missing.map((m: any) => m.term)], ['not_definitive', null, [term]], term);
  }
});

test('a discount that is not recorded is not the same as no discount', async () => {
  const w = world();
  await save(w.env, 0, TERMS);
  let a = (await latest(w.env)).ownership.after;
  assert.deepEqual([a.figures, a.missing.map((m: any) => m.term)], [null, ['discount']]);
  assert.equal((await save(w.env, 1, { instruments: [{ instrument_uid: 'safe-1', terms: { discount: 'none' } }] })).revision, 2);
  a = (await latest(w.env)).ownership.after;
  assert.equal(a.state, 'definitive');
  // The founder's word on it carries to the next revision, until the cap table itself says otherwise.
  await save(w.env, 2, { price_per_share_micros: 1_000_000 });
  assert.equal((await latest(w.env)).ownership.after.figures.new_shares, 3_000_000);
  w.db.exec("UPDATE cap_table_issuances SET discount_bps = 1500 WHERE uid = 'safe-1'");
  a = (await latest(w.env)).ownership.after;
  assert.deepEqual([a.figures, a.missing[0].term, a.missing[0].state], [null, 'discount', 'changed_since']);
});

test('an instrument recorded after the revision, and an unknown MFN beside a later better cap, stop the figure', async () => {
  const w = world();
  const none = [{ instrument_uid: 'safe-1', terms: { discount: 'none' } }];
  await save(w.env, 0, { ...TERMS, instruments: none });
  w.db.exec("UPDATE cap_table_issuances SET mfn = NULL WHERE uid = 'safe-1'");
  await save(w.env, 1, { price_per_share_micros: 1_100_000 });
  assert.equal((await latest(w.env)).ownership.after.state, 'definitive', 'an unknown MFN with no later SAFE changes nothing');
  w.db.exec(`INSERT INTO cap_table_issuances (uid, project_id, kind, holder_name, amount_cents, currency, cap_cents, discount_bps, basis, mfn, issued_on, source, status, origin)
    VALUES ('safe-3', 50, 'safe', 'Later', 10000000, 'USD', 400000000, 1000, 'pre_money', 0, '2026-06-01', 'typed', 'recorded', 'owner')`);
  let a = (await latest(w.env)).ownership.after;
  assert.equal(a.figures, null);
  assert.deepEqual(a.missing.filter((m: any) => m.instrument_uid !== 'safe-3').map((m: any) => [m.instrument_uid, m.term, m.state]), [['safe-1', 'mfn', 'not_recorded']]);
  assert.deepEqual(a.missing.filter((m: any) => m.instrument_uid === 'safe-3').map((m: any) => [m.term, m.state]), ['amount', 'currency', 'cap', 'discount', 'basis', 'issued_on'].map((t) => [t, 'not_in_revision']), 'its own MFN could take nothing better from safe-1');
  await save(w.env, 2, { price_per_share_micros: 1_200_000 });
  a = (await latest(w.env)).ownership.after;
  assert.deepEqual([a.figures, a.missing.map((m: any) => [m.instrument_uid, m.term])], [null, [['safe-1', 'mfn']]]);
  // A conversion on record takes the instrument out of what is outstanding.
  w.db.exec(`INSERT INTO cap_table_issuances (uid, project_id, kind, holder_id, class_id, shares, related_issuance_id, source, status, origin) SELECT 'conv', 50, 'conversion', 4, 1, 625000, id, 'typed', 'recorded', 'owner' FROM cap_table_issuances WHERE uid = 'safe-1'`);
  assert.equal((await latest(w.env)).ownership.after.state, 'definitive');
});

test('the founders’ total is withheld when a holder’s kind is not recorded', async () => {
  const w = world(); w.db.exec('UPDATE cap_table_holders SET kind = NULL WHERE id = 3');
  await save(w.env, 0, TERMS);
  const f = (await latest(w.env)).ownership.before.figures;
  assert.equal(f.founders.pct, null);
  assert.match(f.founders.reason, /not recorded/);
  assert.equal(f.holders.find((h: any) => h.holder === 'Founder A').pct, 44);
});

test('a SAFE holder whose kind is not recorded withholds the founders’ total after the round', async () => {
  const w = world(); w.db.exec("UPDATE cap_table_holders SET kind = NULL WHERE id = (SELECT holder_id FROM cap_table_issuances WHERE uid = 'safe-1')");
  await save(w.env, 0, { ...TERMS, instruments: [{ instrument_uid: 'safe-1', terms: { discount: 'none' } }] });
  const f = (await latest(w.env)).ownership.after.figures;
  assert.equal(f.founders.pct, null);
  assert.match(f.founders.reason, /not recorded/);
});

// ───────────────────────────────────────────────────────────── versions

test('a changed price or pool makes the next revision, and an existing one is never edited', async () => {
  const w = world(), round = () => JSON.stringify(w.db.prepare('SELECT * FROM raise_rounds').all()), untouched = round();
  const r1 = await save(w.env, 0, { ...TERMS, price_per_share_micros: 1_000_000, pool_top_up_shares: 500_000, milestones: [{ key: 'm1', label: 'Ten pilots', due_on: '2027-06-30' }] });
  const r2 = await save(w.env, 1, { price_per_share_micros: 1_200_000 });
  const r3 = await save(w.env, 2, { pool_top_up_shares: 800_000 });
  assert.deepEqual([r1.revision, r2.revision, r3.revision], [1, 2, 3]);
  const o = (await call(w.env, 'GET', `/${P}`)).body;
  assert.deepEqual(o.revisions.map((r: any) => [r.revision, r.state, r.changed, r.terms.price_per_share_micros, r.terms.pool_top_up_shares]), [
    [3, 'draft', ['pool'], 1_200_000, 800_000], [2, 'superseded', ['price'], 1_200_000, 500_000], [1, 'superseded', [], 1_000_000, 500_000]]);
  assert.equal(o.revisions[0].terms.milestones[0].label, 'Ten pilots', 'what was not sent is carried');
  assert.deepEqual([o.latest.made_by.name, o.latest.made_at.length], ['Fay', 24]);
  for (const t of ['raise_round_revisions SET target_minor = 1', "raise_round_term_states SET state = 'unreadable'"]) assert.throws(() => w.db.exec(`UPDATE ${t}`), /immutable/);
  assert.deepEqual((await save(w.env, 3, { pool_top_up_shares: 800_000 })).state, 'unchanged');
  assert.equal(count(w.db, 'raise_round_revisions'), 3);
  assert.equal(round(), untouched, 'raise_rounds is not written');
  assert.equal((w.db.prepare("SELECT COUNT(*) AS n FROM activity_logs WHERE entity_type = 'raise.round-revision'").get() as any).n, 3);
});

test('returning to an earlier revision makes a new one with its terms, and reopens the gap it undoes', async () => {
  const w = world();
  const r1 = await save(w.env, 0, { ...TERMS, pool_top_up_shares: 500_000 });
  const r2 = await save(w.env, 1, { pool_top_up_shares: 800_000 });
  await gap(w.env, r2.uid, { state: 'done', evidence_ref: 'data_room_files:10' });
  await gap(w.env, r2.uid, { label: 'Target agreed', about: 'target', state: 'done', evidence_ref: 'data_room_files:10', assignee_user_id: CID, due_on: '2027-01-12' });
  const back = await call(w.env, 'POST', `/${P}/revisions/${r1.uid}/return`, FAY, { expected_revision: 2, request_key: key() });
  assert.deepEqual([back.status, back.body.revision], [200, 3]);
  const r = await latest(w.env);
  assert.deepEqual([r.returned_from, r.terms.pool_top_up_shares, r.state], [1, 500_000, 'draft']);
  assert.deepEqual(r.gaps.items.map((g: any) => [g.about, g.state, g.evidence?.ref ?? null, g.carried]), [['pool', 'open', null, true], ['target', 'done', 'data_room_files:10', true]]);
  assert.deepEqual([r.gaps.items[1].assignee, r.gaps.items[1].due_on], [{ user_id: CID, name: 'Cid', can_reach: true }, '2027-01-12']);
  const old = (await call(w.env, 'GET', `/${P}/revisions/${r2.uid}`)).body;
  assert.deepEqual(old.gaps.items.map((g: any) => g.state), ['done', 'done'], 'the earlier revision keeps its own list');
});

test('one of two writers wins, the other is told the number, and a repeated request saves once', async () => {
  const w = world();
  await save(w.env, 0, TERMS);
  const send = (price: number, k: string) => call(w.env, 'POST', `/${P}/revisions`, FAY, { price_per_share_micros: price, expected_revision: 1, request_key: k });
  const [a, b] = await Promise.all([send(1_000_000, 'writer-one-1'), send(1_100_000, 'writer-two-2')]);
  assert.deepEqual([a.status, b.status].sort(), [200, 409]);
  const lost = a.status === 409 ? a : b;
  assert.deepEqual([lost.body.error, lost.body.current_revision], ['revision_changed', 2]);
  assert.equal(count(w.db, 'raise_round_revisions'), 2);
  const body = { price_per_share_micros: 900_000, expected_revision: 2, request_key: 'same-request-1' };
  const twice = await Promise.all([1, 2].map(() => call(w.env, 'POST', `/${P}/revisions`, FAY, body)));
  assert.deepEqual(twice.map((r) => r.body.state).sort(), ['created', 'repeated']);
  assert.equal(twice[0].body.uid, twice[1].body.uid);
  assert.equal((await call(w.env, 'POST', `/${P}/revisions`, FAY, body)).body.state, 'repeated', 'also once the number has moved on');
  const other = await call(w.env, 'POST', `/${P}/revisions`, FAY, { ...body, price_per_share_micros: 1 });
  assert.deepEqual([other.status, other.body.error], [409, 'request_key_reused']);
  const stale = await call(w.env, 'POST', `/${P}/revisions`, FAY, { price_per_share_micros: 900_000, expected_revision: 1, request_key: key() });
  assert.deepEqual([stale.status, stale.body.current_revision], [409, 3], 'an old copy is refused even when its terms happen to match');
  assert.equal(count(w.db, 'raise_round_revisions'), 3);
  assert.equal(count(w.db, 'raise_round_term_states'), 24, 'three revisions of one SAFE’s eight terms');
});

test('a revision or a gap written between another caller’s check and their write is not overwritten', async () => {
  const w = world(); const r1 = await save(w.env, 0, TERMS); const g = (await gap(w.env, r1.uid)).body;
  /** `first` runs after the caller's own reads and just before their batch. */
  const between = (first: () => Promise<unknown>) => {
    let ran = false;
    return { ...w.env, DB: new Proxy(w.env.DB, { get: (t: any, k) => (k === 'batch' ? async (x: unknown[]) => { if (!ran) { ran = true; await first(); } return t.batch(x); } : typeof t[k] === 'function' ? t[k].bind(t) : t[k]) }) };
  };
  const gapNow = await call(between(() => call(w.env, 'PATCH', `/${P}/gaps/${g.uid}`, FAY, { expected_version: 1, state: 'in_progress' })), 'PATCH', `/${P}/gaps/${g.uid}`, FAY, { expected_version: 1, label: 'Mine' });
  assert.deepEqual([gapNow.status, gapNow.body.error, gapNow.body.current_version], [409, 'gap_changed', 2]);
  const late = await call(between(() => save(w.env, 1, { price_per_share_micros: 1_000_000 })), 'POST', `/${P}/revisions`, FAY, { price_per_share_micros: 7, expected_revision: 1, request_key: key() });
  assert.deepEqual([late.status, late.body.error, late.body.current_revision], [409, 'revision_changed', 2]);
  assert.deepEqual([count(w.db, 'raise_round_revisions'), count(w.db, 'raise_round_gaps'), count(w.db, 'raise_round_term_states')], [2, 2, 16], 'nothing of the loser’s is stored');
  assert.equal((await latest(w.env)).gaps.items[0].state, 'in_progress');
});

test('bad terms are refused in a sentence and nothing is stored', async () => {
  const w = world();
  const bad: [object, string][] = [[{ target_minor: 1.5 }, 'round_invalid'], [{ target_minor: 0 }, 'round_invalid'], [{ target_minor: '300' }, 'round_invalid'], [{ currency: 'XQZ' }, 'round_invalid'], [{ period_end: '2027-02-30' }, 'round_invalid'],
    [{ period_end: '2026-01-01' }, 'round_invalid'], [{ price_per_share_micros: 0 }, 'round_invalid'], [{ pool_top_up_shares: -1 }, 'round_invalid'], [{ state: 'accepted' }, 'round_invalid'], [{ milestones: [{ key: 'a', label: '' }] }, 'round_invalid'],
    [{ milestones: [{ key: 'a', label: 'x' }, { key: 'a', label: 'y' }] }, 'round_invalid'], [{ instruments: [{ instrument_uid: 'nope', terms: {} }] }, 'unknown_instrument'], [{ instruments: [{ instrument_uid: 'safe-1', terms: { basis: 'none' } }] }, 'round_invalid']];
  for (const [o, code] of bad) {
    const r = await call(w.env, 'POST', `/${P}/revisions`, FAY, { ...TERMS, ...o, expected_revision: 0, request_key: key() });
    assert.deepEqual([r.status, r.body.error], [400, code], JSON.stringify(o));
  }
  for (const [terms, code] of [[{ cap: 'none' }, 'term_on_record'], [{ discount: 'recorded' }, 'term_not_on_record']] as const) {
    const r = await call(w.env, 'POST', `/${P}/revisions`, FAY, { ...TERMS, instruments: [{ instrument_uid: 'safe-1', terms }], expected_revision: 0, request_key: key() });
    assert.deepEqual([r.status, r.body.error], [409, code]);
  }
  assert.equal((await call(w.env, 'POST', `/${P}/revisions`, FAY, { ...TERMS, expected_revision: 0 })).body.error, 'request_key_required');
  assert.equal((await call(w.env, 'POST', `/${P}/revisions`, FAY, { ...TERMS, request_key: key() })).body.error, 'expected_revision_required');
  assert.equal((await call(w.env, 'POST', `/${P}/revisions`, FAY, { target_minor: 5, expected_revision: 0, request_key: key() })).status, 400);
  assert.equal(count(w.db, 'raise_round_revisions'), 0);
  await save(w.env, 0, TERMS);
  assert.equal((await call(w.env, 'POST', `/${P}/revisions`, FAY, { currency: 'EUR', expected_revision: 1, request_key: key() })).status, 400, 'a target is never re-read in another currency');
});

test('with no active round there is nothing to revise, and the read says so', async () => {
  const w = world(); w.db.exec("UPDATE raise_rounds SET status = 'closed' WHERE id = 1");
  const o = (await call(w.env, 'GET', `/${P}`)).body;
  assert.deepEqual([o.round, o.round_reason, o.latest], [null, 'No active round is recorded.', null]);
  const r = await call(w.env, 'POST', `/${P}/revisions`, FAY, { ...TERMS, expected_revision: 0, request_key: key() });
  assert.deepEqual([r.status, r.body.error], [409, 'no_active_round']);
});

// ───────────────────────────────────────────────────────────── review

const ask = (env: any, uid: string, expected_seq: number, o: object = {}, who = FAY) => call(env, 'POST', `/${P}/revisions/${uid}/review`, who, { state: 'in_review', reviewer_user_id: CID, expected_seq, ...o });
const decide = (env: any, review: string, verdict: string, o: object = {}, who = CID) => call(env, 'POST', `/${P}/reviews/${review}/verdict`, who, { verdict, request_key: key(), ...(verdict === 'accepted' ? {} : { reason: 'The price is not explained.' }), ...o });
const issue = (env: any, uid: string, review_uid: string, who = FAY) => call(env, 'POST', `/${P}/revisions/${uid}/issue`, who, { review_uid });
const round = async (env: any, who = FAY) => (await call(env, 'GET', `/${P}`, who)).body;
const reviewUid = async (env: any) => (await latest(env)).review.uid as string;
const complete = { ...TERMS, instruments: [{ instrument_uid: 'safe-1', terms: { discount: 'none' } }] };

test('a revision is sent to a named reviewer, with what it adds up to frozen, and can be withdrawn; a later one withdraws it', async () => {
  const w = world(); plan(w.db); const r1 = await save(w.env, 0, complete); await gap(w.env, r1.uid); await gap(w.env, r1.uid, { label: 'Closed already', state: 'done', evidence_ref: 'data_room_files:10' });
  for (const s of ['accepted', 'issued', 'approved', 'draft']) assert.deepEqual([(await ask(w.env, r1.uid, 0, { state: s })).status, (await ask(w.env, r1.uid, 0, { state: s })).body.error], [400, 'state_invalid']);
  assert.throws(() => w.db.exec("INSERT INTO raise_round_revision_events (project_id, revision_id, seq, state, actor_user_id) VALUES (50, 1, 1, 'accepted', 1)"), /CHECK/);
  assert.equal((await ask(w.env, r1.uid, 0, { state: 'withdrawn' })).body.error, 'not_in_review');
  assert.equal((await ask(w.env, r1.uid, 3)).body.error, 'revision_changed');
  assert.equal(count(w.db, 'raise_round_reviews'), 0, 'a refused request leaves no row');
  for (const id of [undefined, null, '2']) assert.equal((await ask(w.env, r1.uid, 0, { reviewer_user_id: id })).body.error, 'reviewer_required');
  for (const id of [FAY, AVA, SOL, IVY, ADA, BEA, 999]) assert.equal((await ask(w.env, r1.uid, 0, { reviewer_user_id: id })).body.error, 'reviewer_cannot_review', String(id));
  assert.deepEqual((await latest(w.env)).reviewers.items.map((p: any) => p.user_id), [CID]);
  assert.deepEqual((await ask(w.env, r1.uid, 0)).body, { state: 'saved', uid: r1.uid, review: 'in_review', seq: 1, told: true });
  assert.equal((await ask(w.env, r1.uid, 0)).body.state, 'unchanged');
  const told = w.db.prepare('SELECT user_id, type, link, title FROM notifications_inbox').all().map((x: any) => ({ ...x }));
  assert.deepEqual(told, [{ user_id: CID, type: 'round_review_asked', link: '/raise/status?project_id=50', title: 'You are asked to review round revision r1.' }]);
  let o = await round(w.env);
  assert.deepEqual([o.latest.state, o.latest.review.seq, o.latest.review.reviewer, o.latest.review.mine, o.latest.review.moved, o.issued.state], ['in_review', 1, { user_id: CID, name: 'Cid' }, false, false, 'none']);
  const p = o.latest.review.packet;
  assert.deepEqual([p.revision, p.terms.target_minor, p.founders_before_pct, p.after.fully_diluted_shares, p.after_reason, p.missing, p.horizon_months, p.gaps], [1, 300_000_000, 80, o.latest.ownership.after.figures.fully_diluted_shares, null, [], 18, { total: 2, open: [{ label: 'Board consent for the pool', holds_up: 'Closing' }] }]);
  assert.equal((await round(w.env, CID)).latest.review.mine, true);
  assert.deepEqual([(await ask(w.env, r1.uid, 1, { state: 'withdrawn' })).body.told, (await latest(w.env)).state, (await round(w.env, CID)).latest.review.mine], [true, 'withdrawn', false]);
  assert.equal((await ask(w.env, r1.uid, 2, { state: 'withdrawn' })).body.state, 'unchanged');
  assert.equal((await ask(w.env, r1.uid, 2)).body.seq, 3);
  await save(w.env, 1, { price_per_share_micros: 1_000_000 });
  o = await round(w.env);
  assert.deepEqual(o.revisions.map((r: any) => [r.revision, r.state, r.review.state]), [[2, 'draft', null], [1, 'superseded', 'withdrawn']]);
  assert.equal((await ask(w.env, r1.uid, 4)).body.error, 'revision_superseded');
});

test('the reviewer decides once on the version they saw, and nobody else does', async () => {
  const w = world(); const r1 = await save(w.env, 0, complete); await ask(w.env, r1.uid, 0); const q = await reviewUid(w.env);
  for (const [who, status, code] of [[FAY, 403, 'not_the_reviewer'], [AVA, 404, 'project_not_found'], [BEA, 404, 'project_not_found'], [SOL, 404, 'project_not_found'], [ADA, 403, 'founders_only']] as const) { const x = await decide(w.env, q, 'accepted', {}, who); assert.deepEqual([x.status, x.body.error], [status, code], String(who)); }
  assert.equal((await decide(w.env, 'nope', 'accepted')).body.error, 'review_not_found');
  assert.equal((await decide(w.env, q, 'approved')).body.field, 'verdict');
  for (const v of ['returned', 'declined']) assert.equal((await decide(w.env, q, v, { reason: '  ' })).body.field, 'reason');
  assert.equal((await decide(w.env, q, 'returned', { reason: 'x'.repeat(1001) })).body.field, 'reason');
  assert.equal(count(w.db, 'raise_round_verdicts'), 0);
  const k = key(), first = await decide(w.env, q, 'returned', { request_key: k, reason: 'One.\nTwo.' });
  assert.deepEqual(first.body, { state: 'saved', uid: r1.uid, verdict: 'returned', told: true });
  assert.equal((await decide(w.env, q, 'returned', { request_key: k, reason: 'One.\nTwo.' })).body.state, 'repeated');
  assert.equal((await decide(w.env, q, 'declined', { request_key: k })).body.error, 'request_key_reused');
  assert.equal((await decide(w.env, q, 'accepted')).body.error, 'verdict_given');
  assert.equal((await ask(w.env, r1.uid, 1, { state: 'withdrawn' })).body.error, 'verdict_given');
  const v = await latest(w.env);
  assert.deepEqual([v.state, v.review.verdict.verdict, v.review.verdict.reason, v.review.mine], ['returned', 'returned', 'One.\nTwo.', false]);
  assert.equal((await round(w.env, CID)).latest.review.mine, false, 'nothing is left for its reviewer to decide');
  assert.throws(() => w.db.exec('INSERT INTO raise_round_issued (project_id, round_id, seq, revision_id, review_id, issued_by_user_id) VALUES (50, 1, 1, 1, 1, 1)'), /not_accepted/, 'a returned revision');
  assert.equal((await issue(w.env, r1.uid, q)).body.error, 'not_accepted');
  assert.deepEqual((await ask(w.env, r1.uid, 1)).body.seq, 2, 'a returned revision can be sent again as it is');
  assert.equal((await latest(w.env)).state, 'in_review');
  assert.equal((await decide(w.env, q, 'accepted')).body.error, 'request_withdrawn', 'the first request is over');
  assert.equal((await decide(w.env, await reviewUid(w.env), 'declined')).status, 200);
  await save(w.env, 1, { price_per_share_micros: 1_000_000 });
  assert.deepEqual((await round(w.env)).revisions.map((r: any) => [r.state, r.review.state, r.review.verdict?.verdict ?? null]), [['draft', null, null], ['superseded', 'in_review', 'declined']], 'an answered request is not marked withdrawn');
});

test('a revision with one reviewer is not sent to another until that request is withdrawn', async () => {
  const w = world(); w.db.exec("INSERT INTO users (id, role, name, email, founder_id, is_active) VALUES (8, 'founder', 'Dee', 'dee@example.test', 80, 1); INSERT INTO project_members (project_id, user_id, role, status) VALUES (50, 8, 'cofounder', 'accepted')");
  const r1 = await save(w.env, 0, complete); await ask(w.env, r1.uid, 0);
  assert.equal((await ask(w.env, r1.uid, 1, { reviewer_user_id: 8 })).body.error, 'already_in_review');
  assert.equal((await decide(w.env, await reviewUid(w.env), 'accepted', {}, 8)).body.error, 'not_the_reviewer', 'another co-founder does not decide');
  await ask(w.env, r1.uid, 1, { state: 'withdrawn' }); assert.equal((await ask(w.env, r1.uid, 2, { reviewer_user_id: 8 })).body.state, 'saved');
  assert.equal((await latest(w.env)).review.reviewer.name, 'Dee');
});

test('whoever made a revision does not review it, even once somebody else owns the venture', async () => {
  const w = world(); const r1 = await save(w.env, 0, complete);
  w.db.exec("UPDATE projects SET founder_id = 20 WHERE id = 50; INSERT INTO project_members (project_id, user_id, role, status) VALUES (50, 1, 'cofounder', 'accepted')");
  assert.deepEqual((await latest(w.env, CID)).reviewers.items, []);
  assert.equal((await ask(w.env, r1.uid, 0, { reviewer_user_id: FAY }, CID)).body.error, 'reviewer_cannot_review');
});

test('a verdict on an old version is refused by name, and one on a withdrawn request is refused', async () => {
  const w = world(); const r1 = await save(w.env, 0, complete); await ask(w.env, r1.uid, 0); const q = await reviewUid(w.env);
  await ask(w.env, r1.uid, 1, { state: 'withdrawn' });
  assert.equal((await decide(w.env, q, 'accepted')).body.error, 'request_withdrawn');
  await ask(w.env, r1.uid, 2); const q2 = await reviewUid(w.env);
  await save(w.env, 1, { price_per_share_micros: 1_000_000 });
  const x = await decide(w.env, q2, 'accepted');
  assert.deepEqual([x.status, x.body.error, x.body.message ?? x.body.detail, x.body.current_revision], [409, 'revision_superseded', 'That was for r1; r2 is the current draft. Nothing was saved.', 2]);
  assert.equal(count(w.db, 'raise_round_verdicts'), 0);
});

test('only an accepted revision becomes the investor view, and it stays that until another is accepted and issued', async () => {
  const w = world(); const r1 = await save(w.env, 0, complete);
  assert.equal((await issue(w.env, r1.uid, 'x')).body.error, 'not_accepted');
  await ask(w.env, r1.uid, 0); const q = await reviewUid(w.env);
  assert.equal((await issue(w.env, r1.uid, q)).body.error, 'not_accepted');
  assert.throws(() => w.db.exec('INSERT INTO raise_round_issued (project_id, round_id, seq, revision_id, review_id, issued_by_user_id) VALUES (50, 1, 1, 1, 1, 1)'), /not_accepted/);
  assert.throws(() => w.db.exec("INSERT INTO raise_round_verdicts (project_id, review_id, verdict, reviewer_user_id, request_key, request_hash) VALUES (50, 1, 'accepted', 1, 'k', printf('%064d', 0))"), /not_the_reviewer/);
  assert.equal((await decide(w.env, q, 'accepted')).status, 200);
  assert.deepEqual([(await latest(w.env)).state, (await round(w.env)).issued.state], ['accepted', 'none'], 'accepting does not issue');
  assert.equal((await ask(w.env, r1.uid, 1)).body.error, 'already_accepted');
  assert.equal((await issue(w.env, r1.uid, 'another')).body.error, 'revision_changed');
  assert.deepEqual([(await issue(w.env, r1.uid, q, CID)).body.error, (await issue(w.env, r1.uid, q)).body], ['owner_only', { state: 'saved', uid: r1.uid, revision: 1 }]);
  assert.equal((await issue(w.env, r1.uid, q)).body.state, 'unchanged'); assert.equal((await ask(w.env, r1.uid, 1)).body.error, 'already_issued');
  const before = (await round(w.env)).issued;
  assert.deepEqual([before.state, before.revision, before.review.reviewer.name, before.packet.terms.price_per_share_micros, before.issued_by.name], ['issued', 1, 'Cid', 1_200_000, 'Fay']);
  const r2 = await save(w.env, 1, { price_per_share_micros: 1_000_000 }); await ask(w.env, r2.uid, 0); const q2 = await reviewUid(w.env);
  const during = await round(w.env);
  assert.deepEqual([during.issued, during.revisions.map((r: any) => r.state)], [before, ['in_review', 'issued']], 'r1 stays exactly as issued');
  for (const [uid, q_] of [[r2.uid, q2], [r2.uid, q]]) assert.equal((await issue(w.env, uid, q_)).body.error, 'not_accepted');
  await decide(w.env, q2, 'accepted'); assert.equal((await issue(w.env, r2.uid, q2)).status, 200);
  const after = await round(w.env);
  assert.deepEqual([after.issued.revision, after.issued.packet.terms.price_per_share_micros, after.revisions.map((r: any) => r.state)], [2, 1_000_000, ['issued', 'superseded']]);
  await save(w.env, 2, { price_per_share_micros: 900_000 });
  assert.equal((await issue(w.env, r1.uid, q)).body.error, 'revision_superseded', 'an earlier view is not put back; its terms return as a new revision');
  for (const t of ['raise_round_reviews', 'raise_round_verdicts', 'raise_round_issued']) assert.throws(() => w.db.exec(`UPDATE ${t} SET id = id`), /immutable/, t);
  assert.deepEqual(w.db.prepare("SELECT action FROM activity_logs WHERE action LIKE 'round_revision_%' ORDER BY id").all().map((x: any) => x.action),
    ['round_revision_saved', 'round_revision_sent_for_review', 'round_revision_accepted', 'round_revision_issued', 'round_revision_saved', 'round_revision_sent_for_review', 'round_revision_accepted', 'round_revision_issued', 'round_revision_saved']);
});

test('figures that moved after the revision was sent stop accepting and issuing it, not returning it', async () => {
  const grow = "INSERT INTO cap_table_issuances (uid, project_id, kind, holder_id, class_id, shares, issued_on, source, status, origin) VALUES ('f-new', 50, 'founding', 3, 1, 500000, '2025-01-02', 'typed', 'recorded', 'owner')";
  const w = world(); plan(w.db); const r1 = await save(w.env, 0, complete); await ask(w.env, r1.uid, 0); const q = await reviewUid(w.env);
  const g = (await gap(w.env, r1.uid)).body; assert.ok(g.uid); assert.equal((await latest(w.env)).review.moved, false, 'the readiness list moving on is not another round');
  w.db.exec(grow);
  assert.equal((await latest(w.env)).review.moved, true);
  const x = await decide(w.env, q, 'accepted'); assert.deepEqual([x.status, x.body.error], [409, 'packet_changed']);
  assert.equal((await decide(w.env, q, 'returned')).status, 200);
  await ask(w.env, r1.uid, 1); const q2 = await reviewUid(w.env); assert.equal((await decide(w.env, q2, 'accepted')).status, 200);
  w.db.exec('UPDATE uof_scenarios SET target_runway_months = 12');
  assert.equal((await issue(w.env, r1.uid, q2)).body.error, 'packet_changed');
  assert.equal(count(w.db, 'raise_round_issued'), 0);
  assert.equal((await ask(w.env, r1.uid, 2)).status, 200, 'accepted on other figures, so it can be sent again');
  const q3 = await reviewUid(w.env); await decide(w.env, q3, 'accepted'); assert.equal((await issue(w.env, r1.uid, q3)).status, 200);
  w.db.exec('UPDATE uof_scenarios SET target_runway_months = 9');
  assert.equal((await round(w.env)).issued.packet.horizon_months, 12, 'the view keeps the figures that were accepted');
  assert.equal((await issue(w.env, r1.uid, q3)).body.state, 'unchanged', 'pressed again, it is already the view');
});

test('a revision with a missing term can be reviewed, and what it waits for goes with it', async () => {
  const w = world(); partialSafe(w.db); const r1 = await save(w.env, 0, complete); await ask(w.env, r1.uid, 0);
  const p = (await latest(w.env)).review.packet;
  assert.equal(p.after, null); assert.match(p.after_reason, /no dilution figure/); assert.ok(p.missing.some((m: any) => m.name === 'Angel Two' && /cap/i.test(m.sentence)));
  const q = await reviewUid(w.env); await decide(w.env, q, 'accepted'); await issue(w.env, r1.uid, q);
  assert.equal((await round(w.env)).issued.packet.after, null);
});

test('nothing is frozen from a part that could not be read, and a round with nobody to review it says so', async () => {
  const w = world(); const r1 = await save(w.env, 0, complete);
  for (const t of ['raise_round_gaps', 'cap_table_issuances', 'uof_scenarios']) { const x = await call(failing(w.env, t), 'POST', `/${P}/revisions/${r1.uid}/review`, FAY, { state: 'in_review', reviewer_user_id: CID, expected_seq: 0 }); assert.deepEqual([x.status, x.body.error], [503, 'packet_unreadable'], t); }
  assert.deepEqual([count(w.db, 'raise_round_reviews'), count(w.db, 'raise_round_revision_events')], [0, 0]);
  // An event from before reviewers were named has nobody to answer it.
  w.db.exec("INSERT INTO raise_round_revision_events (project_id, revision_id, seq, state, actor_user_id) VALUES (50, 1, 1, 'in_review', 1)");
  assert.equal((await latest(w.env)).state, 'draft');
  assert.equal((await ask(w.env, r1.uid, 0)).body.error, 'revision_changed'); assert.equal(count(w.db, 'raise_round_reviews'), 0, 'a refused request names no reviewer on the old one');
  assert.equal((await ask(w.env, r1.uid, 1)).body.state, 'saved');
  w.db.prepare('DELETE FROM project_members WHERE user_id = ?').run(CID);
  const v = await latest(w.env); assert.deepEqual(v.reviewers.items, []); assert.match(v.reviewers.reason, /Nobody else can open this round/);
  assert.equal((await decide(w.env, v.review.uid, 'accepted')).status, 404, 'someone who left the venture does not decide');
  assert.equal((await call(failing(w.env, 'raise_round_issued'), 'GET', `/${P}`)).status, 503);
});

test('a notice that does not go out leaves the request saved and says so', async () => {
  const w = world(); const r1 = await save(w.env, 0, complete);
  const x = await call(failing(w.env, 'notifications_inbox'), 'POST', `/${P}/revisions/${r1.uid}/review`, FAY, { state: 'in_review', reviewer_user_id: CID, expected_seq: 0 });
  assert.deepEqual([x.status, x.body.state, x.body.told, (await latest(w.env)).state], [200, 'saved', false, 'in_review']);
});

test('of a verdict and a withdrawal at the same moment, one is stored', async () => {
  for (const first of ['verdict', 'withdrawal']) {
    const w = world(); const r1 = await save(w.env, 0, complete); await ask(w.env, r1.uid, 0); const q = await reviewUid(w.env);
    // The other write lands after this one has read, and before it stores.
    let raced = false;
    const racing = (then: () => Promise<unknown>) => ({ ...w.env, DB: new Proxy(w.env.DB, { get: (t: any, k) => (k === 'batch' ? async (st: any) => { if (!raced) { raced = true; await then(); } return t.batch(st); } : typeof t[k] === 'function' ? t[k].bind(t) : t[k]) }) });
    const slow = first === 'verdict' ? await ask(racing(() => decide(w.env, q, 'accepted')), r1.uid, 1, { state: 'withdrawn' }) : await decide(racing(() => ask(w.env, r1.uid, 1, { state: 'withdrawn' })), q, 'accepted');
    assert.deepEqual([slow.status, slow.body.error], [409, first === 'verdict' ? 'revision_changed' : 'request_withdrawn']);
    assert.deepEqual([(await latest(w.env)).state, count(w.db, 'raise_round_verdicts')], first === 'verdict' ? ['accepted', 1] : ['withdrawn', 0]);
  }
});

test('a new revision saved while the owner issues the old one keeps the old one from being issued', async () => {
  const w = world(); const r1 = await save(w.env, 0, complete); await ask(w.env, r1.uid, 0); const q = await reviewUid(w.env); await decide(w.env, q, 'accepted');
  let raced = false;
  const env = { ...w.env, DB: new Proxy(w.env.DB, { get: (t: any, k) => (k === 'batch' ? async (st: any) => { if (!raced) { raced = true; await save(w.env, 1, { price_per_share_micros: 1_000_000 }); } return t.batch(st); } : typeof t[k] === 'function' ? t[k].bind(t) : t[k]) }) };
  assert.equal((await issue(env, r1.uid, q)).body.error, 'revision_superseded'); assert.equal(count(w.db, 'raise_round_issued'), 0);
});

// ───────────────────────────────────────────────────────────── readiness gaps

test('a gap is assigned to a founder who can open the round, and to nobody else', async () => {
  const w = world(); const r = await save(w.env, 0, TERMS);
  const g = (await gap(w.env, r.uid)).body;
  const patch = (o: object, v = 1) => call(w.env, 'PATCH', `/${P}/gaps/${g.uid}`, FAY, { expected_version: v, ...o });
  assert.deepEqual([(await latest(w.env)).gaps.items[0].assignee, (await latest(w.env)).gaps.counts.unassigned], [null, 1]);
  for (const id of [AVA, SOL, IVY, ADA, BEA, 999, '2']) assert.equal((await patch({ assignee_user_id: id })).body.error, 'assignee_cannot_reach', String(id));
  assert.deepEqual((await patch({ assignee_user_id: CID, due_on: '2027-01-12', state: 'in_progress' })).body, { state: 'saved', uid: g.uid, version: 2 });
  let v = await latest(w.env);
  assert.deepEqual([v.gaps.items[0].assignee.name, v.gaps.items[0].state, v.gaps.items[0].due_on, v.gaps.counts.unassigned], ['Cid', 'in_progress', '2027-01-12', 0]);
  assert.deepEqual(v.people.items.map((p: any) => p.user_id), [FAY, CID]);
  const stale = await patch({ state: 'open' });
  assert.deepEqual([stale.status, stale.body.error, stale.body.current_version], [409, 'gap_changed', 2]);
  w.db.prepare('DELETE FROM project_members WHERE user_id = ?').run(CID);
  v = await latest(w.env);
  assert.deepEqual([v.gaps.items[0].assignee.can_reach, v.gaps.counts.unassigned], [false, 1], 'someone who left is not still responsible');
});

test('a gap is never done without evidence that is there', async () => {
  const w = world(); const r = await save(w.env, 0, TERMS);
  const g = (await gap(w.env, r.uid)).body;
  const patch = (o: object, v = 1) => call(w.env, 'PATCH', `/${P}/gaps/${g.uid}`, FAY, { expected_version: v, ...o });
  assert.deepEqual([(await patch({ state: 'done' })).status, (await patch({ state: 'done' })).body.error], [409, 'evidence_required']);
  assert.equal((await gap(w.env, r.uid, { state: 'done' })).body.error, 'evidence_required');
  assert.equal((await patch({ state: 'done', evidence_ref: 'data_room_files:11' })).body.error, 'unknown_document', 'another venture’s file');
  assert.throws(() => w.db.exec("UPDATE raise_round_gaps SET state = 'done'"), /CHECK/);
  assert.equal((await patch({ state: 'done', evidence_ref: 'data_room_files:10' })).status, 200);
  assert.deepEqual((await latest(w.env)).gaps.counts, { total: 1, open: 0, in_progress: 0, done: 1, unassigned: 0 });
  assert.equal((await patch({ evidence_ref: null }, 2)).body.error, 'evidence_required', 'taking the evidence away does not leave it done');
  w.db.exec('DELETE FROM data_room_files WHERE id = 10');
  const v = (await latest(w.env)).gaps.items[0];
  assert.deepEqual([v.state, v.evidence.state, v.reason], ['open', 'gone', 'Its evidence is no longer in the data room.']);
});

test('a gap about an instrument’s term is not done while the term is missing, whatever is attached', async () => {
  const w = world(); partialSafe(w.db);
  const r = await save(w.env, 0, TERMS);
  assert.equal((await gap(w.env, r.uid, { about: 'instrument' })).status, 400);
  assert.equal((await gap(w.env, r.uid, { about: 'instrument', instrument_uid: 'safe-2', term: 'interest' })).body.error, 'unknown_instrument');
  const about = { about: 'instrument', instrument_uid: 'safe-2', term: 'cap', label: 'Find the cap', evidence_ref: 'data_room_files:10' };
  assert.equal((await gap(w.env, r.uid, { ...about, state: 'done' })).body.error, 'term_missing');
  const g = (await gap(w.env, r.uid, about)).body;
  const done = (uid: string, v = 1) => call(w.env, 'PATCH', `/${P}/gaps/${uid}`, FAY, { expected_version: v, state: 'done' });
  assert.equal((await done(g.uid)).body.error, 'term_missing');
  w.db.exec("UPDATE cap_table_issuances SET cap_cents = 900000000 WHERE uid = 'safe-2'");
  assert.equal((await done(g.uid)).body.error, 'term_missing', 'the revision has not seen it yet');
  await save(w.env, 1, {});
  const carried = (await latest(w.env)).gaps.items[0];
  assert.deepEqual([carried.state, carried.evidence.ref], ['open', 'data_room_files:10']);
  assert.equal((await done(carried.uid)).status, 200);
  // The term stops being certain: the next revision reopens the gap.
  await save(w.env, 2, { instruments: [{ instrument_uid: 'safe-2', terms: { cap: 'not_verified' } }] });
  assert.deepEqual((await latest(w.env)).gaps.items.map((x: any) => [x.state, x.evidence]), [['open', null]]);
});

test('gaps are kept as they were on an earlier revision, and a repeated add is one gap', async () => {
  const w = world(); const r1 = await save(w.env, 0, TERMS);
  const [a, b] = await Promise.all([1, 2].map(() => gap(w.env, r1.uid, { request_key: 'gap-request-1' })));
  assert.equal(a.body.uid, b.body.uid);
  assert.equal((await gap(w.env, r1.uid, { request_key: 'gap-request-1', label: 'Different' })).body.error, 'request_key_reused');
  assert.equal(count(w.db, 'raise_round_gaps'), 1);
  await save(w.env, 1, { price_per_share_micros: 5 });
  const late = await call(w.env, 'PATCH', `/${P}/gaps/${a.body.uid}`, FAY, { expected_version: 1, state: 'in_progress' });
  assert.deepEqual([late.status, late.body.error], [409, 'revision_superseded']);
  assert.equal((await gap(w.env, r1.uid)).body.error, 'revision_superseded');
});

// ───────────────────────────────────────────────────────────── money

const mercury = (db: DatabaseSync, id: number, cents: number, day: string) => {
  const cols = db.prepare("SELECT name, \"notnull\" AS nn, dflt_value AS d, type, pk FROM pragma_table_info('mercury_personal_matches')").all() as any[];
  const v: Record<string, unknown> = { uid: `m-${n += 1}`, user_id: FAY, mercury_transaction_id: `tx-${n}`, target_kind: 'raise_prospect', target_id: id, state: 'confirmed', amount_cents: cents, posted_on: day, account_last_four: '0000' };
  for (const c of cols) if (!c.pk && c.nn && c.d == null && !(c.name in v)) v[c.name] = /INT/.test(c.type) ? 1 : 'x';
  const keys = Object.keys(v).filter((k) => cols.some((c) => c.name === k));
  db.exec('PRAGMA foreign_keys = OFF');
  db.prepare(`INSERT INTO mercury_personal_matches (${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`).run(...keys.map((k) => v[k]) as any[]);
};

test('received is inside signed, withdrawn is apart, and a currency is never added to another', async () => {
  const w = world();
  const p = w.db.prepare("INSERT INTO raise_prospects (id, uid, project_id, name, stage, commit_status, commitment_minor, commitment_currency, commitment_revision, updated_at) VALUES (?, lower(hex(randomblob(8))), 50, ?, 'committed', ?, ?, ?, 1, '2026-11-02T00:00:00Z')");
  p.run(1, 'Investor A', 'signed', 100_000_000, 'USD'); p.run(2, 'Investor B', 'signed', 50_000_000, 'USD'); p.run(3, 'Investor C', 'soft', 70_000_000, 'USD'); p.run(4, 'Investor D', 'soft', 20_000_000, 'EUR'); p.run(5, 'Investor E', 'soft', null, 'USD');
  mercury(w.db, 1, 50_000_000, '2026-12-01'); mercury(w.db, 2, 25_000_000, '2026-12-09');
  w.db.exec(`INSERT INTO deals (id, project_id, status, currency) VALUES (1, 50, 'active', 'USD');
    INSERT INTO commitments (uid, deal_id, investor_user_id, amount, status) VALUES ('c-gone', 1, 5, 300000, 'withdrawn'), ('c-in', 1, 4, 100000, 'confirmed');
    INSERT INTO activity_logs (action, details, user_id, entity_type, entity_id, created_at) VALUES ('deal_commitment_withdrawn', '{"commitment_uid":"c-gone"}', 5, 'deal', '1', '2026-12-05 10:00:00')`);
  await save(w.env, 0, TERMS);
  const m = (await latest(w.env)).commitments, [eur, usd] = m.currencies;
  assert.deepEqual([m.state, eur.currency, usd.currency, m.currencies.length], ['recorded', 'EUR', 'USD', 2]);
  assert.deepEqual([usd.signed.minor, usd.signed.investors, usd.received.minor, usd.received.investors, usd.received.latest_on], [160_000_000, 3, 75_000_000, 2, '2026-12-09']);
  assert.deepEqual([usd.indicated.minor, usd.indicated.investors, usd.indicated.amount_not_recorded], [70_000_000, 2, 1], 'an amount not recorded is counted, not read as 0');
  assert.deepEqual([usd.withdrawn.minor, usd.withdrawn.latest_on], [30_000_000, '2026-12-05']);
  assert.deepEqual([eur.indicated.minor, eur.signed.minor], [20_000_000, 0]);
  // A co-founder does not read the founder's bank connection: received is not known to them, not 0.
  const c = (await latest(w.env, CID)).commitments;
  assert.deepEqual([c.currencies.find((x: any) => x.currency === 'USD').received, c.currencies.find((x: any) => x.currency === 'USD').signed.minor], [null, 160_000_000]);
  assert.match(c.received_reason, /founder’s own bank/);
});

test('one investor in several stores or tranches is counted once, at the most their lines support', () => {
  const l = (status: string, cents: number | null, o: object = {}) => ({ status, cents, currency: 'USD', on: '2026-12-01', amount_basis: null, ...o }) as any;
  const one = (...lines: any[]) => moneyIn([{ lines }], [], true)[0];
  assert.deepEqual([one(l('confirmed', 40), l('signed', 100), l('indicated', 999)).signed.minor, one(l('confirmed', 40), l('signed', 100), l('indicated', 999)).indicated.investors], [100, 0]);
  assert.deepEqual([one(l('received', 60), l('received', 70), l('signed', 100)).signed.minor, one(l('received', 60), l('received', 70), l('signed', 100)).received!.minor], [130, 130], 'more than signed arrived');
  assert.deepEqual([one(l('received', 60), l('wired', 100)).received!.minor, one(l('wired', 100)).received!.minor], [60, 100], 'the bank is read before a typed line, and never on top of it');
  const unknown = one(l('signed', null), l('received', 60));
  assert.deepEqual([unknown.signed.minor, unknown.signed.amount_not_recorded], [60, 1]);
  assert.deepEqual([one(l('not_recorded', 5)).status_not_recorded.minor, one(l('not_recorded', 5)).signed.investors], [5, 0]);
  assert.equal(one(l('signed', 100, { amount_basis: 'check' })).signed.from_check_minor, 100);
  assert.equal(moneyIn([{ lines: [l('signed', 1)] }], null, true)[0].withdrawn, null, 'withdrawn that could not be read is not 0');
});

// ───────────────────────────────────────────────────────────── missing and failed reads

test('planned costs, cash and commitments that are not recorded are null with a reason, never 0', async () => {
  const w = world(); await save(w.env, 0, TERMS);
  const r = await latest(w.env);
  assert.deepEqual([r.uses.state, r.uses.total_minor, r.uses.difference_minor], ['not_recorded', null, null]);
  assert.deepEqual([r.cash.state, r.cash.opening, r.cash.after_plan_minor], ['not_recorded', null, null]);
  assert.deepEqual([r.commitments.state, r.commitments.currencies], ['not_recorded', []]);
  assert.equal(count(w.db, 'uof_scenarios'), 0, 'reading never starts a plan');
  await books(w);
  const withCash = await latest(w.env);
  assert.deepEqual([withCash.cash.opening.unrestricted_minor, withCash.cash.after_plan_minor], [42_000_000, null], 'no costs recorded is not costs of 0');
  plan(w.db); w.db.exec('UPDATE uof_scenario_lines SET share_pct = NULL');
  const half = (await latest(w.env)).uses;
  assert.deepEqual([half.state, half.total_minor], ['not_recorded', null]);
});

test('a plan or cash in another currency is not compared with the target', async () => {
  const w = world(); plan(w.db, 'eur'); await books(w, '900.00', { currency: 'EUR', entity_key: 'eu-1' });
  await save(w.env, 0, TERMS);
  const r = await latest(w.env);
  assert.deepEqual([r.uses.state, r.uses.currency, r.uses.difference_minor], ['other_currency', 'EUR', null]);
  assert.deepEqual([r.cash.state, r.cash.opening, r.cash.ledgers.map((l: any) => [l.currency, l.unrestricted_minor])], ['not_recorded', null, [['EUR', 90_000]]]);
  await books(w); await books(w, '100.00', { entity_key: 'inc-2' });
  assert.deepEqual([(await latest(w.env)).cash.state, (await latest(w.env)).cash.opening], ['several_ledgers', null], 'two companies’ cash is not added');
  await save(w.env, 1, { target_minor: 250_000_000, currency: 'EUR', price_per_share_micros: 1_110_000 });
  const e = await latest(w.env);
  assert.deepEqual([e.uses.state, e.ownership.after.figures, e.ownership.after.missing[0].state], ['recorded', null, 'other_currency']);
});

test('a failed read is its own unreadable state, and the rest still shows', async () => {
  const w = world(); plan(w.db); await books(w); const r = await save(w.env, 0, TERMS); await gap(w.env, r.uid);
  const cases: [string, string[]][] = [['uof_scenarios', ['uses']], ['financial_statement_snapshots', ['cash']], ['raise_prospects', ['commitments']], ['cap_table_issuances', ['instruments', 'ownership']], ['raise_round_term_states', ['instruments', 'ownership']], ['raise_round_gaps', ['gaps']], ['data_room_files', ['gaps']]];
  w.db.exec("UPDATE raise_round_gaps SET evidence_ref = 'data_room_files:10'");
  for (const [tbl, blocks] of cases) {
    const v = await call(failing(w.env, tbl), 'GET', `/${P}`);
    assert.equal(v.status, 200, tbl);
    const bad = ['uses', 'cash', 'commitments', 'instruments', 'ownership', 'gaps'].filter((k) => v.body.latest[k].state === 'unreadable');
    assert.deepEqual(bad, blocks, tbl);
    for (const k of blocks) assert.match(v.body.latest[k].reason, /could not be read/);
  }
  const all = await call(failing(w.env, 'raise_round_revisions'), 'GET', `/${P}`);
  assert.deepEqual([all.status, all.body.error], [503, 'round_unreadable']);
  const blind = await call(failing(w.env, 'cap_table_issuances'), 'POST', `/${P}/revisions`, FAY, { price_per_share_micros: 7, expected_revision: 1, request_key: key() });
  assert.deepEqual([blind.status, blind.body.error], [503, 'cap_table_unreadable']);
  assert.equal(count(w.db, 'raise_round_revisions'), 1, 'no revision is saved over terms nobody could read');
  const cmp = await call(failing(w.env, 'cap_table_issuances'), 'GET', `/${P}/compare?a=revision:${r.uid}&b=revision:${r.uid}`);
  assert.deepEqual([cmp.status, cmp.body.error], [503, 'cap_table_unreadable']);
  w.db.exec("DROP TRIGGER trg_raise_round_revision_immutable; UPDATE raise_round_revisions SET milestones_json = '{'");
  const v = await latest(w.env);
  assert.deepEqual([v.terms, v.terms_state, v.ownership.state, v.uses.state], [null, 'unreadable', 'unreadable', 'unreadable']);
});

// ───────────────────────────────────────────────────────────── comparison

test('two revisions are compared with today, and a scenario saved on the cap table can be one side', async () => {
  const w = world();
  const r1 = await save(w.env, 0, { ...TERMS, price_per_share_micros: 1_000_000, instruments: [{ instrument_uid: 'safe-1', terms: { discount: 'none' } }] });
  const r2 = await save(w.env, 1, { price_per_share_micros: 1_200_000 });
  const cmp = async (a: string, b: string) => (await call(w.env, 'GET', `/${P}/compare?a=${a}&b=${b}`)).body;
  const c = await cmp(`revision:${r1.uid}`, `revision:${r2.uid}`);
  assert.deepEqual([c.today.figures.fully_diluted_shares, c.a.figures.fully_diluted_shares, c.b.figures.fully_diluted_shares], [10_000_000, 14_425_000, 13_925_000]);
  assert.deepEqual([c.difference.new_shares, c.difference.fully_diluted_shares, c.difference.pre_money_minor], [-500_000, -500_000, 200_000_000]);
  assert.equal(c.difference.founders_pct.toFixed(2), (100 * 8 / 13.925 - 100 * 8 / 14.425).toFixed(2));
  assert.ok(Math.abs(c.difference.holders.reduce((s: number, h: any) => s + h.pct, 0)) < 0.01, 'what one side gains the other loses');
  const inputs = (rounds: object[]) => JSON.stringify({ start: { holders: [{ name: 'X', shares: 1, type: 'common' }] }, rounds });
  const sc = w.db.prepare('INSERT INTO cap_table_scenarios (uid, owner_user_id, project_id, name, inputs_json, is_variant) VALUES (?, 1, ?, ?, ?, 1)');
  sc.run('sc-1', P, 'Twelve pre', inputs([{ name: 'Seed', pre_money: 12_000_000, investment: 3_000_000 }])); sc.run('sc-2', P, 'Two rounds', inputs([{ name: 'A', pre_money: 1, investment: 1 }, { name: 'B', pre_money: 1, investment: 1 }]));
  sc.run('sc-3', OTHER, 'Theirs', inputs([])); sc.run('sc-4', P, 'Broken', '{');
  const s = await cmp(`revision:${r2.uid}`, 'scenario:sc-1');
  assert.deepEqual([s.b.name, s.b.figures.new_shares, s.b.figures.fully_diluted_shares, s.difference.pool_top_up_shares], ['Twelve pre', 2_500_000, 13_125_000, -800_000], 'the scenario’s round on today’s record, not its own typed table');
  for (const [ref, why] of [['sc-2', /more than one round/], ['sc-4', /could not be read/]] as const) {
    const x = await cmp(`revision:${r2.uid}`, `scenario:${ref}`);
    assert.deepEqual([x.b.figures, x.difference], [null, null]); assert.match(x.b.reason, why); assert.ok(x.difference_reason);
  }
  assert.equal((await call(w.env, 'GET', `/${P}/compare?a=revision:${r1.uid}&b=scenario:sc-3`)).status, 404, 'another venture’s scenario');
  assert.equal((await call(w.env, 'GET', `/${P}/compare?a=revision:${r1.uid}`)).status, 400);
  // Not definitive on one side: no difference, not even a partial one.
  const r3 = await save(w.env, 2, { pool_top_up_shares: null });
  const d = await cmp(`revision:${r2.uid}`, `revision:${r3.uid}`);
  assert.deepEqual([d.a.state, d.b.state, d.b.figures, d.difference], ['definitive', 'not_definitive', null, null]);
});

test('post-money caps that promise the whole company give no figure', async () => {
  const w = world(); w.db.exec("UPDATE cap_table_issuances SET basis = 'post_money', cap_cents = 50000000 WHERE uid = 'safe-1'");
  await save(w.env, 0, { ...TERMS, instruments: [{ instrument_uid: 'safe-1', terms: { discount: 'none' } }] });
  const a = (await latest(w.env)).ownership.after;
  assert.deepEqual([a.state, a.figures], ['not_definitive', null]);
  assert.match(a.reason, /promise the whole company/);
});

// ───────────────────────────────────────────────────────────── no figure over an unknown input

const NO_DISCOUNT = [{ instrument_uid: 'safe-1', terms: { discount: 'none' } }];
const scenario = (db: DatabaseSync, uid: string, round: object, safes?: unknown) => db.prepare('INSERT INTO cap_table_scenarios (uid, owner_user_id, project_id, name, inputs_json, is_variant) VALUES (?, 1, 50, ?, ?, 1)')
  .run(uid, uid, JSON.stringify({ founders: [{ name: 'X', shares: 1 }], rounds: [{ name: 'Seed', pre_money: 12_000_000, investment: 3_000_000, ...round }], ...(safes === undefined ? {} : { safes }) }));
const compared = async (env: any, uid: string, ref: string) => (await call(env, 'GET', `/${P}/compare?a=revision:${uid}&b=scenario:${ref}`)).body;
const instrument = (db: DatabaseSync, o: Record<string, unknown>) => {
  const v: Record<string, unknown> = { project_id: P, kind: 'safe', amount_cents: 25_000_000, currency: 'USD', cap_cents: 900_000_000, discount_bps: 0, basis: 'pre_money', mfn: 0, issued_on: '2026-01-10', source: 'typed', status: 'recorded', origin: 'owner', ...o };
  db.prepare(`INSERT INTO cap_table_issuances (${Object.keys(v).join(', ')}) VALUES (${Object.keys(v).map(() => '?').join(', ')})`).run(...Object.values(v) as any[]);
};
const set = (db: DatabaseSync, uid: string, sql: string) => db.exec(`UPDATE cap_table_issuances SET ${sql} WHERE uid = '${uid}'`);
const after = async (env: any) => (await latest(env)).ownership.after;

test('a scenario that leaves an instrument out of the round has no figure', async () => {
  const w = world(); instrument(w.db, { uid: 'safe-2', holder_name: 'Angel Two' });
  const r = await save(w.env, 0, { ...TERMS, instruments: NO_DISCOUNT });
  const two = { name: 'Angel Two', amount: 250_000, cap: 9_000_000 }, one = { name: 'Angel S', amount: 500_000, cap: 8_000_000 };
  const cases: [string, unknown, string[]][] = [['held', [{ ...one, converts: false }, two], ['safe-1']], ['unnamed', [{ ...one, converts: false }], ['safe-1', 'safe-2']], ['stranger', [{ ...two, name: 'Gone', converts: false }, one], ['safe-2']],
    ['twice', [{ ...one, converts: false }, one, two], ['safe-1']]];
  for (const [ref, safes, left] of cases) {
    scenario(w.db, ref, {}, safes);
    const c = await compared(w.env, r.uid, ref);
    assert.deepEqual([c.b.state, c.b.figures, c.difference, c.b.missing.map((m: any) => m.instrument_uid)], ['not_definitive', null, null, left], ref);
    assert.ok(c.b.missing.every((m: any) => m.term === 'instrument' && m.state === 'not_converted'), ref);
  }
  scenario(w.db, 'all', {}, [one, two]); scenario(w.db, 'silent', {});
  for (const ref of ['all', 'silent']) assert.equal((await compared(w.env, r.uid, ref)).b.figures.converted.length, 2, ref);
  scenario(w.db, 'broken', {}, 'none');
  assert.equal((await compared(w.env, r.uid, 'broken')).b.figures, null);
});

test('an MFN that is live or not known stops the figure beside a later better term or an undated instrument', async () => {
  const later = { uid: 'safe-2', holder_name: 'Later', issued_on: '2026-01-10' };
  const why = async (o: { mfn?: number | null; date?: null; say?: string; other?: object; own?: string; converted?: true }) => {
    const w = world(); instrument(w.db, { ...later, ...o.other });
    if (o.converted) w.db.exec(`INSERT INTO cap_table_issuances (uid, project_id, kind, holder_id, class_id, shares, related_issuance_id, source, status, origin) SELECT 'conv', 50, 'conversion', 4, 1, 100000, id, 'typed', 'recorded', 'owner' FROM cap_table_issuances WHERE uid = 'safe-2'`);
    if ('mfn' in o) set(w.db, 'safe-1', `mfn = ${o.mfn}`);
    if (o.own) set(w.db, 'safe-1', o.own);
    if (o.date === null) set(w.db, 'safe-1', 'issued_on = NULL');
    await save(w.env, 0, { ...TERMS, instruments: [{ instrument_uid: 'safe-1', terms: { discount: 'none', ...(o.say ? { mfn: o.say } : {}) } }] });
    const a = await after(w.env);
    assert.equal(a.figures === null, a.state === 'not_definitive');
    return a.missing.map((m: any) => `${m.instrument_uid} ${m.term} ${m.state}`);
  };
  const cap = { cap_cents: 700_000_000 }, off = { discount_bps: 1000 };
  // The founder’s word on the term, not only the cap table’s value.
  for (const say of ['not_verified', 'unreadable']) assert.deepEqual(await why({ say, other: cap }), [`safe-1 mfn ${say}`]);
  assert.deepEqual(await why({ other: cap }), [], 'a recorded No is a No');
  assert.deepEqual(await why({ mfn: null, say: 'none', other: cap }), [], 'recorded as having no MFN');
  // A better discount, cap basis or interest is a better term too.
  assert.deepEqual(await why({ mfn: 1, other: off }), ['safe-1 mfn applies']);
  assert.deepEqual(await why({ mfn: null, other: off }), ['safe-1 mfn not_recorded']);
  assert.deepEqual(await why({ mfn: 1, other: { basis: 'post_money' } }), ['safe-1 mfn applies'], 'a post-money cap promises more than a higher pre-money one');
  assert.deepEqual(await why({ mfn: 1, other: { kind: 'note', interest_bps: 500 } }), ['safe-1 mfn applies']);
  assert.deepEqual(await why({ mfn: 1 }), [], 'later, and no better in anything');
  assert.deepEqual(await why({ mfn: 1, other: { ...cap, issued_on: '2025-01-10' } }), [], 'better, but earlier');
  assert.deepEqual(await why({ mfn: 1, other: { ...cap, issued_on: '2025-06-01' } }), ['safe-1 mfn applies'], 'one day gives no order');
  // With no date on either side there is no order, whichever was entered first.
  assert.deepEqual(await why({ mfn: 1, date: null, other: cap }), ['safe-1 issued_on not_recorded', 'safe-1 mfn applies']);
  assert.deepEqual(await why({ mfn: 1, other: { ...cap, issued_on: null } }), ['safe-2 issued_on not_recorded', 'safe-1 mfn applies']);
  // Terms that are no better give it nothing to take, whatever the order.
  assert.deepEqual(await why({ mfn: 1, date: null }), []);
  assert.deepEqual(await why({ mfn: 1, other: { issued_on: null } }), []);
  // A later instrument that has already converted gave its terms all the same.
  assert.deepEqual(await why({ mfn: 1, other: cap, converted: true }), ['safe-1 mfn applies']);
  assert.deepEqual(await why({ mfn: 1, converted: true }), [], 'converted, and no better');
  assert.deepEqual(await why({ mfn: 1, other: { ...cap, issued_on: '2025-01-10' }, converted: true }), [], 'converted and better, but earlier');
  assert.deepEqual(await why({ mfn: 1, other: { ...cap, issued_on: null }, converted: true }), ['safe-2 issued_on not_recorded', 'safe-1 mfn applies']);
  assert.deepEqual(await why({ mfn: 1, other: { cap_cents: null, discount_bps: null }, converted: true }), ['safe-1 mfn applies'], 'converted on terms nobody recorded');
  assert.deepEqual(await why({ mfn: 0, other: { ...cap, mfn: 1 }, converted: true }), [], 'a converted instrument’s own MFN is spent');
  // Converted terms that cannot be compared are not known to be worse.
  assert.deepEqual(await why({ mfn: 1, other: { basis: null }, converted: true }), ['safe-1 mfn applies'], 'its cap may be post-money');
  assert.deepEqual(await why({ mfn: 1, own: "basis = 'post_money'", other: { basis: null }, converted: true }), [], 'a higher cap is no better than a post-money one, on either basis');
  assert.deepEqual(await why({ mfn: 1, other: { currency: 'JPY', cap_cents: 85_000_000_000 }, converted: true }), ['safe-1 mfn applies'], 'another currency');
  assert.deepEqual(await why({ mfn: 1, other: { kind: 'note', interest_bps: null }, converted: true }), ['safe-1 mfn applies'], 'interest nobody recorded');
  assert.deepEqual(await why({ mfn: 1, other: { kind: 'note', interest_bps: 0 }, converted: true }), [], 'a note recorded with no interest');
  assert.deepEqual(await why({ mfn: 0, date: null, other: { issued_on: null } }), [], 'with no MFN the order does not matter');
});

test('one round compares as no difference, whatever a scenario calls it', async () => {
  const w = world(); const r = await save(w.env, 0, { ...TERMS, pool_top_up_shares: 0, instruments: NO_DISCOUNT });
  scenario(w.db, 'same', { name: 'Seed' });
  const c = await compared(w.env, r.uid, 'same');
  assert.deepEqual(c.a.figures, c.b.figures);
  assert.ok(c.difference.holders.length === 6 && c.difference.holders.every((h: any) => h.shares === 0 && h.pct === 0), JSON.stringify(c.difference.holders));
});

test('a value that is not a number, or not an exact one, gives no figure', async () => {
  const w = world(); const r = await save(w.env, 0, { ...TERMS, instruments: NO_DISCOUNT });
  const bad: object[] = [{ pre_money: 'abc' }, { investment: 'abc' }, { investment: null }, { post_round_pool_pct: 'ten' }, { conversion_date: 'soon' }, { pre_money: 1e300 }, { investment: 1e15 }, { pre_money: 9e13 }, { investment: 0.001 }];
  for (const [i, o] of bad.entries()) {
    scenario(w.db, `bad-${i}`, o);
    const c = await compared(w.env, r.uid, `bad-${i}`);
    assert.deepEqual([c.b.state, c.b.figures, c.difference], ['not_definitive', null, null], JSON.stringify(o)); assert.ok(c.b.reason);
  }
  scenario(w.db, 'typed', { pre_money: '12000000', post_round_pool_pct: 10 });
  assert.equal((await compared(w.env, r.uid, 'typed')).b.figures.new_money_minor, 300_000_000);
  // The most shares and the highest price a revision accepts: more money than can be counted exactly.
  set(w.db, 'f-a', 'shares = 90000000000');
  await save(w.env, 1, { price_per_share_micros: 1_000_000_000_000 });
  assert.equal((await after(w.env)).figures, null);
  // A price above the whole target buys no share.
  set(w.db, 'f-a', 'shares = 4400000');
  await save(w.env, 2, { target_minor: 100, price_per_share_micros: 5_000_000 });
  assert.equal((await after(w.env)).figures, null);
});

test('an instrument issued after the round closes does not convert in it', async () => {
  const w = world(); instrument(w.db, { uid: 'note-1', kind: 'note', holder_name: 'Lender', interest_bps: 800, issued_on: '2027-03-01' });
  await save(w.env, 0, { ...TERMS, instruments: NO_DISCOUNT });
  let a = await after(w.env);
  assert.deepEqual([a.figures, a.missing.map((m: any) => [m.instrument_uid, m.term, m.state])], [null, [['note-1', 'issued_on', 'after_close']]]);
  assert.match(a.missing[0].sentence, /after this round’s close date/);
  await save(w.env, 1, { close_on: '2028-02-29' });
  a = await after(w.env);
  // 365 days at 8%: 250,000 + 20,000, at $9M over 10,000,000 shares.
  assert.deepEqual([a.state, a.figures.converted.find((c: any) => c.holder === 'Lender').shares], ['definitive', 300_000]);
});

test('a SAFE with a cap and a discount converts at the lower of the two prices', async () => {
  // Cap: $8M / 10,000,000 = $0.80. A 20% discount is $0.96 on a $1.20 round (the cap is lower) and $0.72 on a $0.90 one.
  for (const [price, shares, fresh] of [[1_200_000, 625_000, 2_500_000], [900_000, 694_444, 3_333_333]] as const) {
    const w = world(); set(w.db, 'safe-1', 'discount_bps = 2000');
    await save(w.env, 0, { ...TERMS, price_per_share_micros: price, pool_top_up_shares: 0 });
    const f = (await after(w.env)).figures;
    assert.deepEqual([f.converted[0].shares, f.new_shares, f.fully_diluted_shares], [shares, fresh, 10_000_000 + shares + fresh], String(price));
  }
  // Post-money: $500k at an $8M cap is 6.25% before the new money, 666,667 shares; the $0.96 discount price would give 520,833.
  const w = world(); set(w.db, 'safe-1', "discount_bps = 2000, basis = 'post_money'");
  await save(w.env, 0, { ...TERMS, pool_top_up_shares: 0 });
  assert.equal((await after(w.env)).figures.converted[0].shares, 666_667);
});

test('the founders’ total counts everything they hold, and a pool that is not recorded is not 0', async () => {
  const w = world(); w.db.exec("INSERT INTO cap_table_issuances (uid, project_id, kind, holder_id, class_id, shares, issued_on, source, status, origin) VALUES ('g-1', 50, 'grant', 1, 2, 500000, '2025-02-01', 'typed', 'recorded', 'owner')");
  await save(w.env, 0, TERMS);
  const before = async () => (await latest(w.env)).ownership.before.figures;
  assert.deepEqual([(await before()).founders.pct, (await before()).pool_pct], [85, 5], '8,000,000 shares and 500,000 options');
  // Two people of one name are one row to the engine: a founder and an investor cannot be told apart there.
  w.db.exec("UPDATE cap_table_holders SET name = 'Founder A' WHERE id = 3");
  assert.equal((await before()).founders.pct, null);
  w.db.exec("DELETE FROM cap_table_issuances WHERE uid = 'g-1'; DELETE FROM cap_table_share_classes WHERE id = 2");
  assert.equal((await before()).pool_pct, null);
});

test('a gap about an instrument that has since converted stays done, and can still be closed', async () => {
  const w = world(); const r = await save(w.env, 0, { ...TERMS, instruments: NO_DISCOUNT });
  const about = { about: 'instrument', instrument_uid: 'safe-1', evidence_ref: 'data_room_files:10' };
  assert.equal((await gap(w.env, r.uid, { ...about, term: 'cap', state: 'done' })).status, 200);
  assert.equal((await gap(w.env, r.uid, { ...about, term: 'mfn' })).status, 200);
  w.db.exec("INSERT INTO cap_table_issuances (uid, project_id, kind, holder_id, class_id, shares, related_issuance_id, source, status, origin) SELECT 'conv', 50, 'conversion', 4, 1, 625000, id, 'typed', 'recorded', 'owner' FROM cap_table_issuances WHERE uid = 'safe-1'");
  await save(w.env, 1, {});
  const [done, open] = (await latest(w.env)).gaps.items;
  assert.deepEqual([done.state, done.evidence?.ref, open.state], ['done', 'data_room_files:10', 'open']);
  assert.equal((await call(w.env, 'PATCH', `/${P}/gaps/${open.uid}`, FAY, { expected_version: 1, state: 'done' })).status, 200);
  // The conversion is voided, so the instrument is outstanding again. No revision between them holds its terms, so nothing says they are the same.
  w.db.exec("UPDATE cap_table_issuances SET status = 'void', void_reason = 'Entered in error' WHERE uid = 'conv'");
  await save(w.env, 2, {});
  assert.deepEqual((await latest(w.env)).gaps.items.map((g: any) => [g.state, g.evidence]), [['open', null], ['open', null]]);
});

test('a gap whose evidence has gone can be assigned and dated, and not marked done again without it', async () => {
  const w = world(); const r = await save(w.env, 0, TERMS);
  const g = (await gap(w.env, r.uid, { state: 'done', evidence_ref: 'data_room_files:10' })).body;
  w.db.exec('DELETE FROM data_room_files WHERE id = 10');
  const patch = (v: number, o: object) => call(w.env, 'PATCH', `/${P}/gaps/${g.uid}`, FAY, { expected_version: v, ...o });
  assert.equal((await patch(1, { assignee_user_id: CID, due_on: '2027-01-12' })).status, 200);
  const v = (await latest(w.env)).gaps.items[0];
  assert.deepEqual([v.state, v.assignee.user_id, v.due_on], ['open', CID, '2027-01-12']);
  assert.deepEqual([(await patch(2, { state: 'done' })).status, (await patch(2, { state: 'done' })).body.error], [400, 'unknown_document']);
  assert.equal((await patch(2, { state: 'done', evidence_ref: 'data_room_files:9' })).status, 200);
});

test('cash says why no planned costs were taken from it', async () => {
  const w = world(); await books(w); await save(w.env, 0, TERMS);
  assert.match((await latest(w.env)).cash.after_plan_reason, /are not recorded/);
  plan(w.db, 'eur');
  assert.match((await latest(w.env)).cash.after_plan_reason, /another currency/);
  const cash = (await call(failing(w.env, 'uof_scenarios'), 'GET', `/${P}`)).body.latest.cash;
  assert.deepEqual([cash.state, cash.after_plan_minor], ['recorded', null]); assert.match(cash.after_plan_reason, /could not be read/);
});

test('money that may already be in the balance is not added to it a second time', async () => {
  const w = world(); plan(w.db); await books(w); await save(w.env, 0, TERMS);
  const cash = async (who = FAY, env = w.env) => (await latest(env, who)).cash;
  assert.equal((await cash()).after_plan_minor, 42_000_000);
  const co = await cash(CID);
  assert.deepEqual([co.state, co.opening.unrestricted_minor, co.after_plan_minor], ['recorded', 42_000_000, null]);
  assert.match(co.after_plan_reason, /Only the founder reads/);
  w.db.exec("INSERT INTO raise_prospects (id, uid, project_id, name, stage, commit_status, commitment_minor, commitment_currency, commitment_revision, updated_at) VALUES (1, 'p1', 50, 'Investor A', 'committed', 'signed', 50000000, 'USD', 1, '2026-11-02')");
  mercury(w.db, 1, 50_000_000, '2026-12-01');
  assert.deepEqual([(await cash()).after_plan_minor, (await cash()).after_plan_reason], [42_000_000, null], 'it arrived the day after the balance');
  for (const day of ["'2026-11-30'", "'2026-11-02'"]) {
    w.db.exec(`UPDATE mercury_personal_matches SET posted_on = ${day}`);
    const c = await cash();
    assert.deepEqual([c.opening.unrestricted_minor, c.after_plan_minor], [42_000_000, null], day);
    assert.match(c.after_plan_reason, /may already be in this balance/);
  }
  // A typed wire with no bank credit: its day may be the day it was typed.
  w.db.exec("DELETE FROM mercury_personal_matches; UPDATE raise_prospects SET commit_status = 'wired', updated_at = '2026-12-20'");
  assert.equal((await cash()).after_plan_minor, null);
  const broken = await cash(FAY, failing(w.env, 'raise_prospects'));
  assert.deepEqual([broken.state, broken.after_plan_minor], ['recorded', null]);
  assert.match(broken.after_plan_reason, /could not be read/);
});

test('a price is never carried into another currency, and a gap about it reopens', async () => {
  const w = world();
  const r = await save(w.env, 0, TERMS);
  await gap(w.env, r.uid, { label: 'Price agreed', about: 'price', state: 'done', evidence_ref: 'data_room_files:10' });
  const no = await call(w.env, 'POST', `/${P}/revisions`, FAY, { currency: 'EUR', target_minor: 250_000_000, expected_revision: 1, request_key: key() });
  assert.equal(no.status, 400); assert.match(no.text, /price per share, or none/);
  assert.equal(count(w.db, 'raise_round_revisions'), 1);
  // The same number, said again for the new currency, is a new price.
  await save(w.env, 1, { currency: 'EUR', target_minor: 250_000_000, price_per_share_micros: TERMS.price_per_share_micros });
  const two = await latest(w.env);
  assert.deepEqual(two.changed, ['target', 'price']);
  assert.deepEqual(two.gaps.items.map((g: any) => [g.state, g.evidence]), [['open', null]]);
  await save(w.env, 2, { price_per_share_micros: null });
  await save(w.env, 3, { currency: 'USD', target_minor: 300_000_000 });
  assert.deepEqual((await latest(w.env)).changed, ['target'], 'with no price there is none to change');
});

test('evidence stays only while what it was for is unchanged, on an open gap too', async () => {
  const w = world(); const doc = 'data_room_files:10';
  const r = await save(w.env, 0, { ...TERMS, pool_top_up_shares: 500_000 });
  const cap = { about: 'instrument', instrument_uid: 'safe-1', term: 'cap', evidence_ref: doc };
  await gap(w.env, r.uid, { ...cap, state: 'done' });
  await gap(w.env, r.uid, { ...cap, term: 'amount', state: 'done' });
  await gap(w.env, r.uid, { ...cap, state: 'in_progress' });
  await gap(w.env, r.uid, { state: 'open', evidence_ref: doc });
  await gap(w.env, r.uid, { about: 'target', state: 'in_progress', evidence_ref: doc });
  const now = async () => (await latest(w.env)).gaps.items.map((g: any) => [g.state, g.evidence?.ref ?? null]);
  await save(w.env, 1, { close_on: '2027-03-31' });
  assert.deepEqual(await now(), [['done', doc], ['done', doc], ['in_progress', doc], ['open', doc], ['in_progress', doc]]);
  // The cap goes from 8,000,000 to 4,000,000 and the pool changes; the amount and the target do not.
  w.db.exec("UPDATE cap_table_issuances SET cap_cents = 400000000 WHERE uid = 'safe-1'");
  await save(w.env, 2, { pool_top_up_shares: 600_000 });
  assert.deepEqual(await now(), [['open', null], ['done', doc], ['in_progress', null], ['open', null], ['in_progress', doc]]);
});

test('a matched bank credit is read end to end: this owner’s, confirmed, once', async () => {
  const w = world();
  w.db.exec("INSERT INTO raise_prospects (id, uid, project_id, name, stage, commit_status, commitment_minor, commitment_currency, commitment_revision, updated_at) VALUES (1, 'p1', 50, 'Wired and matched', 'committed', 'wired', 40000000, 'USD', 1, '2026-11-02'), (2, 'p2', 50, 'Matched only', 'contacted', NULL, NULL, NULL, 0, '2026-11-02'), (3, 'p3', 50, 'Someone else’s match', 'committed', 'signed', 10000000, 'USD', 1, '2026-11-02'), (4, 'p4', 50, 'Suggested', 'committed', 'signed', 5000000, 'USD', 1, '2026-11-02'), (5, 'p5', 51, 'Their investor', 'committed', 'signed', 900000000, 'USD', 1, '2026-11-02')");
  mercury(w.db, 1, 39_000_000, '2026-12-01'); mercury(w.db, 2, 2_500_000, '2026-12-03'); mercury(w.db, 3, 10_000_000, '2026-12-04'); mercury(w.db, 4, 5_000_000, '2026-12-05'); mercury(w.db, 5, 900_000_000, '2026-12-06');
  w.db.exec(`UPDATE mercury_personal_matches SET user_id = ${CID} WHERE target_id = 3; UPDATE mercury_personal_matches SET state = 'withdrawn' WHERE target_id = 4`);
  await save(w.env, 0, TERMS);
  const [usd, ...rest] = (await latest(w.env)).commitments.currencies;
  assert.equal(rest.length, 0);
  assert.deepEqual([usd.received.minor, usd.received.investors, usd.received.latest_on], [41_500_000, 2, '2026-12-03'], 'the bank’s amount, not the typed wire');
  assert.deepEqual([usd.signed.minor, usd.signed.investors], [40_000_000 + 2_500_000 + 10_000_000 + 5_000_000, 4]);
});

// ───────────────────────────────────────────────────────────── who

test('only the venture’s founders reach it, and only its owner writes', async () => {
  const w = world(); const r = await save(w.env, 0, TERMS); const g = (await gap(w.env, r.uid)).body;
  const reads = [`/${P}`, `/${P}/revisions/${r.uid}`, `/${P}/compare?a=revision:${r.uid}&b=revision:${r.uid}`];
  const writes: [string, string, object][] = [['POST', `/${P}/revisions`, { ...TERMS, target_minor: 1, expected_revision: 1, request_key: key() }], ['POST', `/${P}/revisions/${r.uid}/return`, { expected_revision: 1, request_key: key() }],
    ['POST', `/${P}/revisions/${r.uid}/review`, { state: 'in_review', expected_seq: 0 }], ['POST', `/${P}/revisions/${r.uid}/gaps`, { label: 'x', holds_up: 'y', request_key: key() }], ['PATCH', `/${P}/gaps/${g.uid}`, { state: 'in_progress', expected_version: 1 }], ['POST', `/${P}/revisions/${r.uid}/issue`, { review_uid: 'x' }]];
  // A verdict is the one write that is not the owner's; the same people are kept out of it.
  const verdict: [string, string, object] = ['POST', `/${P}/reviews/x/verdict`, { verdict: 'accepted', request_key: key() }];
  const all = async (who: number | null, claims: object = {}) => {
    const out = new Set<string>();
    for (const p of reads) { const x = await call(w.env, 'GET', p, who, undefined, claims); out.add(`${x.status} ${x.body?.error ?? ''}`); }
    for (const [m, p, b] of [...writes, verdict]) { const x = await call(w.env, m, p, who, b, claims); out.add(`${x.status} ${x.body?.error ?? ''}`); }
    return [...out];
  };
  // Another founder, an advisor, an investor on the venture, and a co-founder who holds an investor licence.
  for (const who of [SOL, AVA, IVY, BEA]) assert.deepEqual(await all(who), ['404 project_not_found'], String(who));
  assert.deepEqual(await all(ADA), ['403 founders_only']);
  assert.deepEqual(await all(FAY, { impersonated_by: ADA }), ['403 support_session_refused']);
  assert.match((await all(null)).join(), /^401/);
  for (const p of reads) { const x = await call(w.env, 'GET', p, CID); assert.deepEqual([x.status, x.body.viewer.owner, x.cache], [200, false, 'private, no-store'], p); }
  for (const [m, p, b] of writes) { const x = await call(w.env, m, p, CID, b); assert.deepEqual([x.status, x.body.error], [403, 'owner_only'], p); }
  assert.deepEqual([count(w.db, 'raise_round_revisions'), count(w.db, 'raise_round_gaps'), count(w.db, 'raise_round_revision_events')], [1, 1, 0]);
  // One venture's revision or gap is never reached through another's address.
  const x = await call(w.env, 'GET', `/${OTHER}/revisions/${r.uid}`, SOL);
  assert.deepEqual([x.status, x.body.error], [404, 'revision_not_found']);
  assert.equal((await call(w.env, 'PATCH', `/${OTHER}/gaps/${g.uid}`, SOL, { state: 'in_progress', expected_version: 1 })).status, 404);
  w.db.prepare("UPDATE projects SET deleted_at = '2026-12-01' WHERE id = ?").run(P);
  assert.equal((await call(w.env, 'GET', `/${P}`)).status, 404);
});

test('the owner’s ventures are narrowed to the company they are working in; an unreadable check is not a refusal', async () => {
  const w = world(); await save(w.env, 0, TERMS);
  w.db.exec(`INSERT INTO company_profiles (id, uid, company_name) VALUES (501, 'co-a', 'A'), (502, 'co-b', 'B');
    INSERT INTO user_company_links (uid, company_id, user_id) VALUES ('l1', 501, 1), ('l2', 502, 1), ('l3', 502, 2); UPDATE projects SET company_id = 501 WHERE id = 50`);
  const as = (company: number, who = FAY) => call(w.env, 'GET', `/${P}`, who, undefined, {}, { 'X-Company-Id': String(company) });
  assert.equal((await as(501)).status, 200);
  assert.equal((await as(502)).status, 404);
  assert.equal((await as(502, CID)).status, 200, 'a co-founder’s own company says nothing about this venture');
  const down = await call(failing(w.env, 'project_members'), 'GET', `/${P}`, CID);
  assert.deepEqual([down.status, down.body.error], [503, 'round_access_unreadable']);
});

test('the read lists this venture’s saved scenarios, and a failed read of them leaves the round readable', async () => {
  const w = world(); scenario(w.db, 'one', {}); scenario(w.db, 'two', {}); w.db.exec("UPDATE cap_table_scenarios SET project_id = 51 WHERE uid = 'two'");
  await save(w.env, 0, TERMS);
  assert.deepEqual((await call(w.env, 'GET', `/${P}`)).body.scenarios, { state: 'ok', items: [{ uid: 'one', name: 'one' }], more: false });
  for (let i = 0; i < 50; i += 1) scenario(w.db, `s-${i}`, {});
  const many = (await call(w.env, 'GET', `/${P}`)).body.scenarios; assert.deepEqual([many.items.length, many.more], [50, true]);
  const down = (await call(failing(w.env, 'cap_table_scenarios'), 'GET', `/${P}`)).body;
  assert.deepEqual([down.scenarios.state, down.latest.revision], ['unreadable', 1]);
});

test('what a return would save is worked out with today’s term states, matches what it then saves, and writes nothing', async () => {
  const w = world();
  const r1 = await save(w.env, 0, { ...TERMS, pool_top_up_shares: 500_000 });
  const r2 = await save(w.env, 1, { pool_top_up_shares: 800_000, instruments: NO_DISCOUNT });
  const cmp = async (b: string) => (await call(w.env, 'GET', `/${P}/compare?a=revision:${r2.uid}&b=${b}`));
  assert.equal((await cmp(`revision:${r1.uid}`)).body.b.figures, null, 'r1 itself never knew of the discount');
  const p = (await cmp(`return:${r1.uid}`)).body;
  assert.deepEqual([p.b.name, p.b.changed, p.b.state, p.difference.pool_top_up_shares], ['r3', ['pool'], 'definitive', -300_000]);
  assert.equal(count(w.db, 'raise_round_revisions'), 2);
  await call(w.env, 'POST', `/${P}/revisions/${r1.uid}/return`, FAY, { expected_revision: 2, request_key: key() });
  assert.deepEqual((await after(w.env)).figures, p.b.figures);
  w.db.exec("UPDATE raise_rounds SET status = 'closed' WHERE id = 1; INSERT INTO raise_rounds (id, uid, project_id, name, status, target_cents, currency) VALUES (9, 'round-9', 50, 'A', 'active', 1, 'USD')");
  const next = await save(w.env, 0, TERMS);
  const x = await call(w.env, 'GET', `/${P}/compare?a=revision:${next.uid}&b=return:${r1.uid}`);
  assert.equal(x.status, 409); assert.match(x.text, /other_round/);
});

test('“none” said by mistake is taken back, and never for a term the record knows', async () => {
  const w = world(); await save(w.env, 0, { ...TERMS, instruments: NO_DISCOUNT });
  const back = [{ instrument_uid: 'safe-1', terms: { discount: 'not_recorded' } }];
  await save(w.env, 1, { instruments: back });
  assert.deepEqual((await after(w.env)).missing.map((m: any) => [m.term, m.state]), [['discount', 'not_recorded']]);
  await save(w.env, 2, { price_per_share_micros: 1_000_000 });
  assert.equal((await after(w.env)).figures, null, 'it stays taken back');
  const said = await call(w.env, 'POST', `/${P}/revisions`, FAY, { expected_revision: 3, request_key: key(), instruments: [{ instrument_uid: 'safe-1', terms: { cap: 'not_recorded' } }] });
  assert.equal(said.status, 409); assert.equal(count(w.db, 'raise_round_revisions'), 3);
});

test('a scenario says what it would read as a revision, and that is what saving its price, pool and money gives', async () => {
  for (const [round, same] of [[{}, true], [{ post_round_pool_pct: 12, top_up_payer: 'post_money' }, true], [{ post_round_pool_pct: 12 }, false]] as const) {
    const w = world(); scenario(w.db, 'sc', round); const r = await save(w.env, 0, { ...TERMS, instruments: NO_DISCOUNT });
    const { b } = await compared(w.env, r.uid, 'sc');
    assert.equal(b.as_revision.same, same, JSON.stringify(round));
    await save(w.env, 1, { price_per_share_micros: b.figures.price_per_share_micros, pool_top_up_shares: b.figures.pool_top_up_shares, target_minor: b.figures.new_money_minor });
    assert.deepEqual((await after(w.env)).figures, b.as_revision.figures);
    if (!same) assert.notEqual(b.as_revision.figures.founders.pct, b.figures.founders.pct);
  }
  const w = world(); scenario(w.db, 'sc', {}); const r = await save(w.env, 0, { ...TERMS, currency: 'EUR', instruments: NO_DISCOUNT });
  assert.equal((await compared(w.env, r.uid, 'sc')).b.as_revision, null, 'another currency is not converted');
});
