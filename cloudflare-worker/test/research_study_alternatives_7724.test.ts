/** D7724 (#7724): a study's alternatives over the complete migrated schema, through the mounted routes.
 * Prices reach an alternative only through a link to a referenced price observation, share a line only on equal
 * terms and are never summed or converted; an unlinked field is `unsupported`; edits raise the revision; a removed
 * alternative still resolves for a pinned reference; the three competitor-module kinds resolve under their own rules.
 * Willingness to pay (D7724-p2) lists referenced Validate demand records with an amount and a period, in their own
 * units, through #7722's resolver. Every company, price, person and demand record here is invented.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { SignJWT } from 'jose';
import { Hono } from 'hono';
import { d1Over } from './_d1_sqlite.mjs';
import { openSchema } from './_schema_once.mjs';
import refs from '../src/routes/research_study_refs.ts';
import alternatives, { priceLines } from '../src/routes/research_study_alternatives.ts';

const app = new Hono().route('/api/research/projects', refs).route('/api/research/projects', alternatives);
app.onError((e, c) => c.json({ error: e.message }, e.message === 'Unauthorized' ? 401 : 500));
const KEY = `unit-${crypto.randomUUID()}-${crypto.randomUUID()}`;
const OWNER = 701;
const OTHER = 702;
/** An invented person, recorded on every demand fixture; it must never reach a read. */
const PERSON = 'Quillon Marchbanks';
const open: { close(): void }[] = [];
test.after(() => { for (const db of open) db.close(); });

const P = {
  seatMonthlyUsd: 'a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1',
  seatAnnualUsd: 'b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2',
  seatMonthlyEur: 'c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3',
  seatMonthlyUsd2: 'd4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4',
  laterVenture: 'e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5',
  correction: 'f6f6f6f6f6f6f6f6f6f6f6f6f6f6f6f6',
  othersVenture: '0707070707070707070707070707070a',
};

function fixture() {
  const db = openSchema();
  open.push(db);
  const price = (uid: string, venture: number, name: string, amount: string, currency: string, period: string, term: string, region: string, corrects: string | null = null) =>
    `('${uid}','${name}','${name.toLowerCase().replace(/\s+/g, '')}.example','${name.toLowerCase()}',${venture},'Workspace','Team','subscription','${amount}','${currency}','per_seat','${period}','${term}','${region}','2026-10-0${venture % 9 + 1}','official_page','https://${name.toLowerCase().replace(/\s+/g, '')}.example/pricing',1,701,${corrects ? `'${corrects}'` : 'NULL'})`;
  db.exec(`PRAGMA foreign_keys=ON;
    INSERT INTO founders (id,name,email) VALUES (50,'Ada','ada@example.test'), (60,'Bo','bo@example.test');
    INSERT INTO users (id,email,name,role,founder_id,is_active) VALUES (701,'one@example.test','One','founder',50,1), (702,'two@example.test','Two','founder',60,1);
    INSERT INTO research_projects (id,uid,owner_user_id,title,question,created_by) VALUES
      (1,'project-own',701,'T','Q',701), (2,'project-other',702,'T','Q',702), (4,'project-archived',701,'T','Q',701);
    INSERT INTO research_studies (project_id,owner_user_id,product,created_by) VALUES (1,701,'Product',701), (2,702,'Product',702), (4,701,'P',701);
    INSERT INTO research_study_segments (id,uid,project_id,name,position,created_by) VALUES (1,'segment-live',1,'SMB',1,701);
    INSERT INTO research_project_subjects (id,project_id,owner_user_id,kind,directory_uid,name,created_by) VALUES
      (1,1,701,'company','co-brightquill','Brightquill Labs',701), (2,2,702,'company','co-elsewhere','Elsewhere Ltd',702);
    -- 10 and 12: the owner's ventures. 13: Bo's.
    INSERT INTO projects (id,uid,name,founder_id) VALUES (10,'v-ten','Ten',50), (12,'v-twelve','Twelve',50), (13,'v-thirteen','Thirteen',60);
    INSERT INTO competitor_price_observations (uid,competitor_name,competitor_domain,competitor_key,project_id,product,plan,charge_type,amount,currency,
      pricing_unit,billing_period,contract_term,region,captured_on,source_kind,source_url,source_use_confirmed,entered_by,corrects_uid) VALUES
      ${price(P.seatMonthlyUsd, 10, 'Brightquill', '30', 'USD', 'monthly', 'no_commitment', 'north_america')},
      ${price(P.seatAnnualUsd, 10, 'Copperlane', '300', 'USD', 'annual', 'annual', 'north_america')},
      ${price(P.seatMonthlyEur, 10, 'Copperlane Europe', '25', 'EUR', 'monthly', 'no_commitment', 'europe')},
      ${price(P.seatMonthlyUsd2, 10, 'Dovetail Desk', '45', 'USD', 'monthly', 'no_commitment', 'global')},
      ${price(P.laterVenture, 12, 'Fernhollow', '19', 'USD', 'monthly', 'no_commitment', 'global')},
      ${price(P.othersVenture, 13, 'Gullwing', '99', 'USD', 'monthly', 'no_commitment', 'global')};
    INSERT INTO competitor_analyses (id,user_id,project_id,mode,title,status) VALUES ('analysis-own',701,10,'custom','Ledger tools','complete'), ('analysis-bo',702,13,'custom','Bo tools','complete');
    -- Validate demand on venture 10 (the study's venture). The person's name sits on the signal and the interview.
    UPDATE research_studies SET venture_project_id = 10 WHERE project_id = 1;
    INSERT INTO customer_segments (id,project_id,name,name_norm) VALUES (40,10,'Small finance teams','small finance teams');
    INSERT INTO discovery_interviews (id,project_id,kind,interviewee_name,notes,quote_consent,segment_id,stage,interview_date)
      VALUES (41,10,'interview','${PERSON}','Private notes',0,40,'done','2026-09-01');
    INSERT INTO demand_signals (id,project_id,kind,who,status,amount_cents,currency,period,signal_date,interview_id) VALUES
      (31,10,'would_pay','${PERSON}','confirmed',1200,'usd','month','2026-09-02',41),
      (32,10,'would_pay','${PERSON}','to_confirm',NULL,'usd','month','2026-09-03',41),
      (33,10,'pre_sale','${PERSON}','counted',900000,'eur','year','2026-09-04',NULL),
      (34,10,'loi','${PERSON}','confirmed',5000,'usd',NULL,'2026-09-05',NULL);
    INSERT INTO revenue_entries (id,uid,project_id,customer,amount_cents,currency,revenue_type,received_on,verification)
      VALUES (51,'pay-fixture',10,'${PERSON}',1500,'usd','pilot','2026-09-06','supported');
    INSERT INTO competitor_analysis_outputs (analysis_id,output_json,version) VALUES ('analysis-own','{}',1), ('analysis-bo','{}',1);
    INSERT INTO competitor_candidates (id,analysis_id,name,domain,position) VALUES ('cand-1','analysis-own','Brightquill','brightquill.example',0), ('cand-2','analysis-own','Copperlane','copperlane.example',1);`);
  const base = d1Over(db);
  return { db, env: { DB: base, JWT_SECRET: KEY, ENVIRONMENT: 'development' } as any };
}
type F = ReturnType<typeof fixture>;
async function call(f: F, method: string, path: string, body?: unknown, who = OWNER, project = 'project-own', headers: Record<string, string> = {}) {
  const token = await new SignJWT({ user_id: who, role: 'founder' }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(KEY));
  const r = await app.request(`/api/research/projects/${project}${path}`, { method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }, f.env);
  return { status: r.status, body: await r.json() as any };
}
const ok = async (f: F, method: string, path: string, body?: unknown, status = 200, who = OWNER, project = 'project-own') => {
  const r = await call(f, method, path, body, who, project);
  assert.equal(r.status, status, JSON.stringify(r.body));
  return r.body;
};
const addRef = async (f: F, kind: string, source_key: string, topic = 'pricing') => (await ok(f, 'POST', '/study/refs', { kind, source_key, topic }, 201)).ref;
const addAlt = async (f: F, body: Record<string, unknown>) => (await ok(f, 'POST', '/study/alternatives', body, 201)).alternative;
const link = (f: F, alt: string, field: string, ref_uid: string) => ok(f, 'POST', `/study/alternatives/${alt}/links`, { field, ref_uid }, 201);
const compare = (f: F) => ok(f, 'GET', '/study/alternatives');
const byUid = (items: any[], uid: string) => items.find((i) => i.uid === uid);

test('a monthly per-seat price and an annual contract, or two currencies, never share a line; equal terms do; nothing is summed', async () => {
  const f = fixture();
  const a = await addAlt(f, { kind: 'direct_competitor', name: 'Brightquill', subject_directory_uid: 'co-brightquill' });
  const b = await addAlt(f, { kind: 'direct_competitor', name: 'Copperlane', competitor_key: '  Copperlane  ' });
  const d = await addAlt(f, { kind: 'adjacent_product', name: 'Dovetail Desk' });
  assert.equal(b.competitor_key, 'copperlane');
  assert.deepEqual(a.subject_directory_uid, 'co-brightquill');
  const r1 = await addRef(f, 'price_observation', P.seatMonthlyUsd);
  const r2 = await addRef(f, 'price_observation', P.seatAnnualUsd);
  const r3 = await addRef(f, 'price_observation', P.seatMonthlyEur);
  const r4 = await addRef(f, 'price_observation', P.seatMonthlyUsd2);
  await link(f, a.uid, 'price', r1.uid);
  await link(f, b.uid, 'price', r2.uid);
  await link(f, b.uid, 'price', r3.uid);
  await link(f, d.uid, 'price', r4.uid);
  const cmp = (await compare(f)).price_comparison;
  // Only the two monthly, no-commitment, per-seat US-dollar prices share a line.
  assert.equal(cmp.lines.length, 1);
  assert.deepEqual(cmp.lines[0].prices.map((p: any) => p.ref_uid).sort(), [r1.uid, r4.uid].sort());
  assert.deepEqual(cmp.lines[0].prices.map((p: any) => p.amount).sort(), ['30', '45']);
  assert.deepEqual(cmp.lines[0].terms, { charge_type: 'subscription', pricing_unit: 'per_seat', unit_quantity: null, unit_label: null,
    billing_period: 'monthly', contract_term: 'no_commitment', currency: 'USD' });
  const annual = cmp.not_comparable.find((p: any) => p.ref_uid === r2.uid);
  const euro = cmp.not_comparable.find((p: any) => p.ref_uid === r3.uid);
  assert.equal(annual.reason, 'terms_differ');
  assert.deepEqual(annual.differs_on, ['billing_period', 'contract_term']);
  assert.equal(euro.reason, 'terms_differ');
  assert.deepEqual(euro.differs_on, ['currency']);
  assert.deepEqual([annual.nearest_ref_uid, euro.nearest_ref_uid], [r1.uid, r1.uid]);
  // Region and capture date show beside every price; amounts stay the stated text.
  for (const p of [...cmp.lines[0].prices, annual, euro]) { assert.ok(p.region); assert.match(p.captured_on, /^\d{4}-\d{2}-\d{2}$/); }
  assert.equal(annual.amount, '300');
  // Nothing is summed, averaged or converted anywhere in the read.
  const text = JSON.stringify(await compare(f));
  for (const word of ['total', 'average', 'mean', 'sum', 'converted', 'annualised']) assert.doesNotMatch(text, new RegExp(`"${word}`));
  assert.doesNotMatch(text, /"(75|330|355|400)"/);
});

test('priceLines: two prices alone are not comparable on a differing term; a lone price has no other', () => {
  const p = (over: Record<string, unknown>) => ({ charge_type: 'subscription', pricing_unit: 'per_seat', unit_quantity: null, unit_label: null,
    billing_period: 'monthly', contract_term: 'no_commitment', currency: 'USD', amount: '10', ...over });
  const lone = priceLines([{ alternative_uid: 'x', ref_uid: 'r1', price: p({}) }]);
  assert.deepEqual([lone.lines.length, lone.not_comparable[0].reason, lone.not_comparable[0].differs_on], [0, 'no_other_price', []]);
  const usage = priceLines([
    { alternative_uid: 'x', ref_uid: 'r1', price: p({ charge_type: 'usage', pricing_unit: 'per_use', unit_quantity: '1000', unit_label: 'calls' }) },
    { alternative_uid: 'y', ref_uid: 'r2', price: p({ charge_type: 'usage', pricing_unit: 'per_use', unit_quantity: '100', unit_label: 'calls' }) },
  ]);
  assert.equal(usage.lines.length, 0);
  assert.deepEqual(usage.not_comparable.map((n: any) => n.differs_on), [['unit_quantity'], ['unit_quantity']]);
  const label = priceLines([
    { alternative_uid: 'x', ref_uid: 'r1', price: p({ unit_label: 'calls' }) }, { alternative_uid: 'y', ref_uid: 'r2', price: p({ unit_label: 'messages' }) },
  ]);
  assert.deepEqual(label.not_comparable.map((n: any) => n.differs_on), [['unit_label'], ['unit_label']]);
  const unit = priceLines([{ alternative_uid: 'x', ref_uid: 'r1', price: p({}) }, { alternative_uid: 'y', ref_uid: 'r2', price: p({ pricing_unit: 'per_account' }) }]);
  assert.deepEqual(unit.not_comparable.map((n: any) => n.differs_on), [['pricing_unit'], ['pricing_unit']]);
  const charge = priceLines([{ alternative_uid: 'x', ref_uid: 'r1', price: p({}) }, { alternative_uid: 'y', ref_uid: 'r2', price: p({ charge_type: 'implementation_fee' }) }]);
  assert.deepEqual(charge.not_comparable.map((n: any) => n.differs_on), [['charge_type'], ['charge_type']]);
});

test('priceLines: a term the source did not state matches nothing; one observation linked twice is one price', () => {
  const p = (over: Record<string, unknown>) => ({ charge_type: 'subscription', pricing_unit: 'per_seat', unit_quantity: null, unit_label: null,
    billing_period: 'monthly', contract_term: 'no_commitment', currency: 'USD', amount: '10', ...over });
  // Two prices whose contract term neither source stated are not on the same terms, however alike they look.
  const term = priceLines([
    { alternative_uid: 'x', ref_uid: 'r1', price: p({ contract_term: 'not_stated' }) },
    { alternative_uid: 'y', ref_uid: 'r2', price: p({ contract_term: 'not_stated', amount: '99' }) },
  ]);
  assert.equal(term.lines.length, 0);
  assert.deepEqual(term.not_comparable.map((n: any) => [n.reason, n.differs_on]), [['term_not_stated', ['contract_term']], ['term_not_stated', ['contract_term']]]);
  // Two quotes with no stated billing period: the same.
  const quote = priceLines([
    { alternative_uid: 'x', ref_uid: 'q1', price: p({ charge_type: 'quote', amount: null, billing_period: 'not_stated', contract_term: 'not_stated' }) },
    { alternative_uid: 'y', ref_uid: 'q2', price: p({ charge_type: 'quote', amount: '5000', billing_period: 'not_stated', contract_term: 'not_stated' }) },
  ]);
  assert.equal(quote.lines.length, 0);
  assert.deepEqual(quote.not_comparable[0].differs_on, ['billing_period', 'contract_term']);
  // A stated price still finds its line beside a not-stated one.
  const mixed = priceLines([
    { alternative_uid: 'x', ref_uid: 'r1', price: p({}) }, { alternative_uid: 'y', ref_uid: 'r2', price: p({ amount: '12' }) },
    { alternative_uid: 'z', ref_uid: 'r3', price: p({ contract_term: 'not_stated' }) },
  ]);
  assert.deepEqual([mixed.lines.length, mixed.lines[0].prices.map((e: any) => e.ref_uid), mixed.not_comparable.map((n: any) => n.ref_uid)], [1, ['r1', 'r2'], ['r3']]);
  // One observation linked to two alternatives is one price, not a line of two.
  const twice = priceLines([
    { alternative_uid: 'x', ref_uid: 'r1', price: p({}) }, { alternative_uid: 'y', ref_uid: 'r1', price: p({}) },
  ]);
  assert.deepEqual([twice.lines.length, twice.not_comparable.length, twice.not_comparable[0].alternative_uids, twice.not_comparable[0].reason],
    [0, 1, ['x', 'y'], 'no_other_price']);
});

test('a status-quo alternative has no company and no price; an unlinked field is unsupported; a price comes only through a link', async () => {
  const f = fixture();
  const sq = await addAlt(f, { kind: 'status_quo', name: 'Spreadsheets and email', target_customer: 'Finance leads at small firms' });
  assert.deepEqual([sq.competitor_key, sq.subject_directory_uid, sq.revision], [null, null, 1]);
  for (const kind of ['status_quo', 'in_house']) {
    const r = await call(f, 'POST', '/study/alternatives', { kind, name: 'X', competitor_key: 'brightquill' });
    assert.deepEqual([r.status, r.body.error], [400, 'alternative_company_not_allowed']);
  }
  const both = await call(f, 'POST', '/study/alternatives', { kind: 'direct_competitor', name: 'X', competitor_key: 'a', subject_directory_uid: 'co-brightquill' });
  assert.equal(both.body.error, 'alternative_company_conflict');
  const elsewhere = await call(f, 'POST', '/study/alternatives', { kind: 'direct_competitor', name: 'X', subject_directory_uid: 'co-elsewhere' });
  assert.deepEqual([elsewhere.status, elsewhere.body.error], [404, 'alternative_subject_not_found']);
  // A competitor named like a priced row gets no price: nothing is matched by name.
  const named = await addAlt(f, { kind: 'direct_competitor', name: 'Brightquill', competitor_key: 'brightquill' });
  await addRef(f, 'price_observation', P.seatMonthlyUsd);
  const read = await compare(f);
  const s = byUid(read.alternatives, sq.uid);
  assert.deepEqual(s.prices, []);
  assert.equal(s.fields.target_customer.value, 'Finance leads at small firms');
  assert.equal(s.fields.target_customer.support, 'unsupported');
  assert.equal(s.fields.switching_cost.support, 'unsupported');
  assert.equal(s.fields.switching_cost.value, null);
  assert.deepEqual(byUid(read.alternatives, named.uid).prices, []);
  assert.deepEqual(read.price_comparison, { lines: [], not_comparable: [], terms_matched: ['charge_type', 'pricing_unit', 'unit_quantity', 'unit_label', 'billing_period', 'contract_term', 'currency'] });
  // A field backed by a readable reference is supported; revenue shows the linked reference with its source.
  const analysis = await addRef(f, 'competitor_analysis', 'analysis-own', 'competition');
  await link(f, sq.uid, 'target_customer', analysis.uid);
  const fig = await addRef(f, 'competitor_analysis', 'analysis-own', 'pricing');
  await link(f, named.uid, 'revenue', fig.uid);
  const again = await compare(f);
  assert.equal(byUid(again.alternatives, sq.uid).fields.target_customer.support, 'supported');
  assert.equal(byUid(again.alternatives, sq.uid).fields.target_customer.evidence[0].ref_uid, analysis.uid);
  assert.equal(byUid(again.alternatives, named.uid).revenue[0].pinned.analysis_id, 'analysis-own');
  // A price link needs a price reference, and a price reference backs nothing but the price.
  const priceRef = await addRef(f, 'price_observation', P.seatAnnualUsd);
  assert.equal((await call(f, 'POST', `/study/alternatives/${named.uid}/links`, { field: 'price', ref_uid: analysis.uid })).body.error, 'alternative_price_needs_price_ref');
  assert.equal((await call(f, 'POST', `/study/alternatives/${named.uid}/links`, { field: 'revenue', ref_uid: priceRef.uid })).body.error, 'alternative_price_ref_field');
  assert.equal((await call(f, 'POST', `/study/alternatives/${named.uid}/links`, { field: 'price', ref_uid: 'no-such-ref' })).status, 404);
  await link(f, named.uid, 'price', priceRef.uid);
  assert.equal((await call(f, 'POST', `/study/alternatives/${named.uid}/links`, { field: 'price', ref_uid: priceRef.uid })).body.error, 'alternative_link_exists');
  // Unlinking takes the price away again.
  const l = byUid((await compare(f)).alternatives, named.uid).prices[0];
  assert.equal(l.amount ?? l.pinned?.amount, '300');
  await ok(f, 'DELETE', `/study/alternatives/${named.uid}/links/${l.link_uid}`);
  assert.deepEqual(byUid((await compare(f)).alternatives, named.uid).prices, []);
});

const wtpKeys = ['amount_cents', 'currency', 'date', 'is_current', 'kind', 'link_uid', 'period', 'ref_kind', 'ref_uid', 'status'];

test('willingness to pay lists a referenced demand record with an amount and a period, in its own units; omits the rest; names nobody; averages nothing', async () => {
  const f = fixture();
  const a = await addAlt(f, { kind: 'direct_competitor', name: 'Brightquill' });
  const b = await addAlt(f, { kind: 'status_quo', name: 'Spreadsheets' });
  const quiet = await addAlt(f, { kind: 'in_house', name: 'Built by ops' });
  const s31 = await addRef(f, 'validate_demand_signal', '10:31');
  const s32 = await addRef(f, 'validate_demand_signal', '10:32');
  const s33 = await addRef(f, 'validate_demand_signal', '10:33');
  await addRef(f, 'validate_demand_signal', '10:34', 'demand');
  const pay = await addRef(f, 'validate_payment', '10:51');
  await link(f, a.uid, 'willingness_to_pay', s31.uid);
  await link(f, a.uid, 'willingness_to_pay', s32.uid);
  await link(f, a.uid, 'willingness_to_pay', pay.uid);
  await link(f, b.uid, 'willingness_to_pay', s33.uid);
  const read = await compare(f);
  // The study's block: every referenced demand record, linked or not.
  const top = read.willingness_to_pay;
  assert.equal(top.state, 'read');
  assert.deepEqual(top.listed, [
    { ref_uid: s31.uid, ref_kind: 'validate_demand_signal', kind: 'would_pay', status: 'confirmed', amount_cents: 1200, currency: 'usd', period: 'month', date: '2026-09-02', is_current: true },
    { ref_uid: s33.uid, ref_kind: 'validate_demand_signal', kind: 'pre_sale', status: 'counted', amount_cents: 900000, currency: 'eur', period: 'year', date: '2026-09-04', is_current: true },
  ]);
  // No amount (32), no period (34, and a ledger payment, whose period is null): counted, not shown.
  assert.deepEqual(top.omitted, { no_amount: 1, no_period: 2 });
  assert.deepEqual([top.withheld, top.not_read], [{ count: 0, refs: [] }, { count: 0, refs: [] }]);
  assert.deepEqual(read.withheld, { prices: 0, willingness_to_pay: 0 });
  // Beside an alternative only where the member linked it.
  const wa = byUid(read.alternatives, a.uid).willingness_to_pay;
  assert.deepEqual(wa.listed.map((l: any) => l.ref_uid), [s31.uid]);
  assert.deepEqual(Object.keys(wa.listed[0]).sort(), wtpKeys);
  assert.deepEqual([wa.state, wa.omitted], ['read', { no_amount: 1, no_period: 1 }]);
  const wb = byUid(read.alternatives, b.uid).willingness_to_pay;
  assert.deepEqual([wb.listed.map((l: any) => [l.amount_cents, l.currency, l.period]), wb.omitted], [[[900000, 'eur', 'year']], { no_amount: 0, no_period: 0 }]);
  const wq = byUid(read.alternatives, quiet.uid).willingness_to_pay;
  assert.deepEqual([wq.state, wq.listed, wq.omitted], ['no_references', [], { no_amount: 0, no_period: 0 }]);
  // Two currencies and two periods stay apart, each as the source holds it; nothing is averaged, converted or summed.
  const text = JSON.stringify(read);
  for (const word of ['total', 'average', 'mean', 'sum', 'converted', 'annualised', 'median']) assert.doesNotMatch(text, new RegExp(`"${word}`));
  for (const figure of [901200, 450600, 914400, 902700, 2700, 1350]) assert.doesNotMatch(text, new RegExp(`:${figure}[,}]`));
  // No person's name, interview or segment travels.
  assert.doesNotMatch(text, /Quillon|Marchbanks/);
  assert.doesNotMatch(JSON.stringify(top), /"who"|interview|segment|Small finance teams|Private notes/);
  // A changed record says it is no longer the pinned version.
  f.db.exec('UPDATE demand_signals SET amount_cents = 1300 WHERE id = 31');
  const changed = (await compare(f)).willingness_to_pay.listed[0];
  assert.deepEqual([changed.amount_cents, changed.is_current], [1300, false]);
});

test('willingness to pay takes only a Validate demand signal or payment', async () => {
  const f = fixture();
  const a = await addAlt(f, { kind: 'direct_competitor', name: 'Brightquill' });
  const analysis = await addRef(f, 'competitor_analysis', 'analysis-own', 'competition');
  const price = await addRef(f, 'price_observation', P.seatMonthlyUsd);
  const interview = await addRef(f, 'discovery_interview', '10:41', 'demand');
  for (const ref of [analysis, price, interview]) {
    const r = await call(f, 'POST', `/study/alternatives/${a.uid}/links`, { field: 'willingness_to_pay', ref_uid: ref.uid });
    assert.deepEqual([r.status, r.body.error], [400, 'alternative_wtp_needs_demand_ref'], ref.kind);
  }
  // A demand record is not a price.
  const signal = await addRef(f, 'validate_demand_signal', '10:31');
  assert.equal((await call(f, 'POST', `/study/alternatives/${a.uid}/links`, { field: 'price', ref_uid: signal.uid })).body.error, 'alternative_price_needs_price_ref');
  await link(f, a.uid, 'willingness_to_pay', signal.uid);
  const pay = await addRef(f, 'validate_payment', '10:51');
  await link(f, a.uid, 'willingness_to_pay', pay.uid);
  assert.equal((f.db.prepare("SELECT COUNT(*) AS n FROM research_study_alternative_links WHERE field = 'willingness_to_pay' AND removed_at IS NULL").get() as any).n, 2);
});

test('willingness to pay: a withheld record is its uid, kind and state, counted; unreadable, gone and removed are their own states, never zero', async () => {
  const f = fixture();
  const a = await addAlt(f, { kind: 'direct_competitor', name: 'Brightquill' });
  const s31 = await addRef(f, 'validate_demand_signal', '10:31');
  const s33 = await addRef(f, 'validate_demand_signal', '10:33');
  const pay = await addRef(f, 'validate_payment', '10:51');
  for (const r of [s31, s33, pay]) await link(f, a.uid, 'willingness_to_pay', r.uid);
  // The payment's store cannot be read: its reference is unreadable, and the demand signals still list.
  f.db.exec('ALTER TABLE revenue_entries RENAME TO revenue_entries_moved');
  let read = await compare(f);
  assert.equal(read.willingness_to_pay.state, 'incomplete');
  assert.deepEqual(read.willingness_to_pay.not_read, { count: 1, refs: [{ ref_uid: pay.uid, ref_kind: 'validate_payment', state: 'unreadable' }] });
  assert.deepEqual(read.willingness_to_pay.listed.map((l: any) => l.ref_uid), [s31.uid, s33.uid]);
  assert.deepEqual(read.willingness_to_pay.omitted, { no_amount: 0, no_period: 0 });
  const onAlt = byUid(read.alternatives, a.uid).willingness_to_pay.not_read.refs[0];
  assert.deepEqual(onAlt, { link_uid: onAlt.link_uid, ref_uid: pay.uid, ref_kind: 'validate_payment', state: 'unreadable' });
  f.db.exec('ALTER TABLE revenue_entries_moved RENAME TO revenue_entries');
  // The venture passes to another founder: every record is withheld, with no amount, currency, date or name.
  f.db.exec('UPDATE projects SET founder_id = 60 WHERE id = 10');
  read = await compare(f);
  const top = read.willingness_to_pay;
  assert.deepEqual([top.state, top.listed, top.omitted, top.not_read.count], ['incomplete', [], { no_amount: 0, no_period: 0 }, 0]);
  assert.deepEqual(top.withheld, { count: 3, refs: [s31, s33, pay].map((r) => ({ ref_uid: r.uid, ref_kind: r.kind, state: 'withheld' })) });
  assert.deepEqual(read.withheld, { prices: 0, willingness_to_pay: 3 });
  const wa = byUid(read.alternatives, a.uid).willingness_to_pay;
  assert.equal(wa.withheld.count, 3);
  for (const w of wa.withheld.refs) assert.deepEqual(Object.keys(w).sort(), ['link_uid', 'ref_kind', 'ref_uid', 'state']);
  const text = JSON.stringify(read);
  // Amounts are JSON numbers. A withheld ref uid is hex, so 1500 inside one is not an amount.
  assert.doesNotMatch(text, /(?<![0-9a-fA-F])(?:1200|900000|1500)(?![0-9a-fA-F])|"usd"|"eur"|2026-09-0|Marchbanks/);
  // The venture is deleted: the records are gone, said as gone.
  f.db.exec("UPDATE projects SET founder_id = 50, deleted_at = datetime('now') WHERE id = 10");
  read = await compare(f);
  assert.deepEqual(read.willingness_to_pay.not_read.refs.map((r: any) => r.state), ['gone', 'gone', 'gone']);
  assert.deepEqual([read.willingness_to_pay.state, read.willingness_to_pay.withheld.count], ['incomplete', 0]);
  f.db.exec('UPDATE projects SET deleted_at = NULL WHERE id = 10');
  // A removed reference leaves the study's block; the alternative's link says the reference was removed.
  await ok(f, 'DELETE', `/study/refs/${s33.uid}`);
  read = await compare(f);
  assert.deepEqual(read.willingness_to_pay.listed.map((l: any) => l.ref_uid), [s31.uid]);
  const alt = byUid(read.alternatives, a.uid).willingness_to_pay;
  assert.deepEqual(alt.not_read.refs.map((r: any) => [r.ref_uid, r.state]), [[s33.uid, 'reference_removed']]);
  assert.equal(alt.state, 'incomplete');
});

test('an edit raises the revision and needs the revision read; a removed alternative still resolves for a pinned reference, as removed', async () => {
  const f = fixture();
  const a = await addAlt(f, { kind: 'in_house', name: 'Built by the ops team' });
  const pinned = await addRef(f, 'study_alternative', a.uid, 'competition');
  assert.deepEqual([pinned.state, pinned.pinned_version, pinned.pinned.name, pinned.pinned.removed], ['ok', '1', 'Built by the ops team', false]);
  assert.equal((await call(f, 'PATCH', `/study/alternatives/${a.uid}`, { name: 'Y' })).body.error, 'alternative_revision_required');
  const edited = await ok(f, 'PATCH', `/study/alternatives/${a.uid}`, { revision: 1, switching_cost: 'Six weeks of retraining' });
  assert.deepEqual([edited.alternative.revision, edited.alternative.name, edited.alternative.switching_cost], [2, 'Built by the ops team', 'Six weeks of retraining']);
  const stale = await call(f, 'PATCH', `/study/alternatives/${a.uid}`, { revision: 1, name: 'Z' });
  assert.deepEqual([stale.status, stale.body.error, stale.body.revision], [409, 'alternative_changed', 2]);
  const viaHeader = await call(f, 'PATCH', `/study/alternatives/${a.uid}`, { name: 'Ops tool' }, OWNER, 'project-own', { 'If-Match': '"2"' });
  assert.equal(viaHeader.body.alternative.revision, 3);
  // The revision-1 pin no longer holds the current text: it says so, with the current revision.
  let item = byUid((await ok(f, 'GET', '/study/refs')).refs, pinned.uid);
  assert.deepEqual([item.state, item.reason, item.current_version], ['unreadable', 'revision_superseded', '3']);
  const pin3 = await addRef(f, 'study_alternative', a.uid, 'competition');
  assert.equal(pin3.pinned_version, '3');
  await ok(f, 'DELETE', `/study/alternatives/${a.uid}`);
  item = byUid((await ok(f, 'GET', '/study/refs')).refs, pin3.uid);
  assert.deepEqual([item.state, item.pinned.removed, item.pinned.name, item.current_version, item.is_current], ['ok', true, 'Ops tool', null, false]);
  // The comparison read leaves it out; it can no longer be edited, removed or newly referenced.
  assert.equal(byUid((await compare(f)).alternatives, a.uid), undefined);
  assert.equal((await call(f, 'PATCH', `/study/alternatives/${a.uid}`, { revision: 3, name: 'Q' })).status, 404);
  assert.equal((await call(f, 'DELETE', `/study/alternatives/${a.uid}`)).status, 404);
  assert.equal((await call(f, 'POST', '/study/refs', { kind: 'study_alternative', source_key: a.uid, topic: 'competition' })).status, 404);
  // The row stays.
  assert.equal((f.db.prepare('SELECT revision FROM research_study_alternatives WHERE uid = ?').get(a.uid) as any).revision, 3);
});

test('an archived project refuses every write; another member reaches nothing; a support session reads only', async () => {
  const f = fixture();
  f.db.exec("UPDATE research_projects SET status = 'archived', archived_at = datetime('now') WHERE id = 4");
  const add = await call(f, 'POST', '/study/alternatives', { kind: 'status_quo', name: 'Do nothing' }, OWNER, 'project-archived');
  assert.deepEqual([add.status, add.body.error], [409, 'project_archived']);
  const a = await addAlt(f, { kind: 'status_quo', name: 'Do nothing' });
  f.db.exec("UPDATE research_projects SET status = 'archived', archived_at = datetime('now') WHERE id = 1");
  for (const [m, p, b] of [['PATCH', `/study/alternatives/${a.uid}`, { revision: 1, name: 'Q' }], ['DELETE', `/study/alternatives/${a.uid}`, undefined],
    ['POST', `/study/alternatives/${a.uid}/links`, { field: 'distribution', ref_uid: 'x' }], ['DELETE', `/study/alternatives/${a.uid}/links/x`, undefined]] as const) {
    const r = await call(f, m, p, b);
    assert.deepEqual([r.status, r.body.error], [409, 'project_archived'], `${m} ${p}`);
  }
  assert.equal((await compare(f)).alternatives.length, 1);
  f.db.exec("UPDATE research_projects SET status = 'in_progress', archived_at = NULL WHERE id = 1");
  // Bo is not the owner: the project is not found, for reads and writes.
  assert.equal((await call(f, 'GET', '/study/alternatives', undefined, OTHER)).status, 404);
  assert.equal((await call(f, 'POST', '/study/alternatives', { kind: 'status_quo', name: 'Q' }, OTHER)).status, 404);
  assert.equal((await call(f, 'DELETE', `/study/alternatives/${a.uid}`, undefined, OTHER)).status, 404);
  assert.equal((await call(f, 'DELETE', `/study/alternatives/${a.uid}`, undefined, OWNER, 'project-other')).status, 404);
  // Every change wrote its receipt with no text in it.
  const logs = f.db.prepare("SELECT action, details FROM activity_logs WHERE action LIKE 'research_study_alternative%'").all() as any[];
  assert.deepEqual(logs.map((l) => l.action), ['research_study_alternative_added']);
  assert.doesNotMatch(logs[0].details, /Do nothing/);
});

test('a competitor analysis resolves for the member who ran it and nobody else, at its pinned saved version', async () => {
  const f = fixture();
  const ref = await addRef(f, 'competitor_analysis', 'analysis-own', 'competition');
  assert.deepEqual([ref.state, ref.pinned_version, ref.pinned.candidate_count, ref.pinned.candidates[0].name], ['ok', '1', 2, 'Brightquill']);
  // Bo's analysis cannot be added, the same answer as a missing one.
  const bo = await call(f, 'POST', '/study/refs', { kind: 'competitor_analysis', source_key: 'analysis-bo', topic: 'competition' });
  const none = await call(f, 'POST', '/study/refs', { kind: 'competitor_analysis', source_key: 'analysis-none', topic: 'competition' });
  assert.deepEqual([bo.status, bo.body.error], [none.status, none.body.error]);
  // A later save: the pin reads the kept copy of version 1.
  f.db.exec(`INSERT INTO competitor_analysis_versions (analysis_id,version,snapshot_json) VALUES ('analysis-own',1,'{"title":"Ledger tools v1","status":"complete","candidates":[{"name":"Brightquill"}]}');
    UPDATE competitor_analysis_outputs SET version = 2 WHERE analysis_id = 'analysis-own'; UPDATE competitor_analyses SET title = 'Ledger tools v2' WHERE id = 'analysis-own'`);
  let item = byUid((await ok(f, 'GET', '/study/refs')).refs, ref.uid);
  assert.deepEqual([item.state, item.pinned.title, item.pinned.candidate_count, item.current_version, item.is_current], ['ok', 'Ledger tools v1', 1, '2', false]);
  f.db.exec("DELETE FROM competitor_analysis_versions WHERE analysis_id = 'analysis-own'");
  item = byUid((await ok(f, 'GET', '/study/refs')).refs, ref.uid);
  assert.deepEqual([item.state, item.reason], ['unreadable', 'version_not_kept']);
  // Run by someone else now (the reference names an analysis whose runner is not the viewer): refused, nothing else.
  f.db.exec("UPDATE competitor_analyses SET user_id = 702 WHERE id = 'analysis-own'");
  item = byUid((await ok(f, 'GET', '/study/refs')).refs, ref.uid);
  assert.deepEqual(item, { uid: ref.uid, kind: 'competitor_analysis', state: 'refused' });
  f.db.exec("DELETE FROM competitor_analyses WHERE id = 'analysis-own'");
  assert.equal(byUid((await ok(f, 'GET', '/study/refs')).refs, ref.uid).state, 'gone');
});

test('a price the reader may not read is withheld with a count and no amount, source or name; a correction is the newer state', async () => {
  const f = fixture();
  const a = await addAlt(f, { kind: 'direct_competitor', name: 'Fernhollow' });
  // Bo's venture's price cannot be referenced at all.
  assert.equal((await call(f, 'POST', '/study/refs', { kind: 'price_observation', source_key: P.othersVenture, topic: 'pricing' })).status, 404);
  const r5 = await addRef(f, 'price_observation', P.laterVenture);
  const r1 = await addRef(f, 'price_observation', P.seatMonthlyUsd);
  await link(f, a.uid, 'price', r5.uid);
  await link(f, a.uid, 'price', r1.uid);
  // A correction of the first price: the pin keeps its own figure and names the newer row as current.
  f.db.exec(`INSERT INTO competitor_price_observations (uid,competitor_name,competitor_key,project_id,product,plan,charge_type,amount,currency,
      pricing_unit,billing_period,contract_term,region,captured_on,source_kind,source_url,source_use_confirmed,entered_by,corrects_uid)
    VALUES ('${P.correction}','Brightquill','brightquill',10,'Workspace','Team','subscription','32','USD','per_seat','monthly','no_commitment','north_america','2026-10-09','official_page','https://brightquill.example/pricing',1,701,'${P.seatMonthlyUsd}')`);
  let item = byUid((await ok(f, 'GET', '/study/refs')).refs, r1.uid);
  assert.deepEqual([item.pinned.amount, item.current_version, item.is_current], ['30', P.correction, false]);
  // Venture 12 passes to Bo: its price is now withheld.
  f.db.exec('UPDATE projects SET founder_id = 60 WHERE id = 12');
  const read = await compare(f);
  assert.deepEqual(read.withheld, { prices: 1, willingness_to_pay: 0 });
  const held = byUid(read.alternatives, a.uid).prices.find((p: any) => p.ref_uid === r5.uid);
  assert.deepEqual(held, { link_uid: held.link_uid, ref_uid: r5.uid, state: 'withheld' });
  const text = JSON.stringify(read);
  assert.doesNotMatch(text, /Fernhollow"?[^"]*pricing|fernhollow\.example|"19"/);
  assert.equal(read.price_comparison.not_comparable.length, 1);
  // A withdrawn price shows withdrawn and sits on no line.
  f.db.exec(`UPDATE competitor_price_observations SET withdrawn_at = datetime('now'), withdrawn_by = 701, withdrawn_reason = 'Plan retired', amount = NULL, source_url = NULL WHERE uid = '${P.seatMonthlyUsd}'`);
  const after = await compare(f);
  const w = byUid(after.alternatives, a.uid).prices.find((p: any) => p.ref_uid === r1.uid);
  assert.deepEqual([w.state, w.pinned.withdrawn, w.pinned.amount, w.pinned.source_url], ['ok', true, null, null]);
  assert.equal(after.price_comparison.not_comparable.length, 0);
  item = byUid((await ok(f, 'GET', '/study/refs')).refs, r1.uid);
  assert.equal(item.current_version, P.correction);
  // No person's id travels on a pinned price.
  assert.equal('entered_by' in w.pinned, false);
  assert.equal('withdrawn_by' in w.pinned, false);
});
