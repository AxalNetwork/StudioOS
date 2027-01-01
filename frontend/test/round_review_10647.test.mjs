// D10647 part 3 (#10647): the round review and its readiness checklist, mounted over the Worker's own services and the
// migrated schema, so the screens are held to what the Worker returns and refuses. Every name and figure is made up.
//
//   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/round_review_10647.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { installDocument } from './_contracts_dom.mjs';
import { openSchema } from '../../cloudflare-worker/test/_schema_once.mjs';
import { d1Over } from '../../cloudflare-worker/test/_d1_sqlite.mjs';
import { compareRead, overview } from '../../cloudflare-worker/src/services/roundRevisions/read.ts';
import { addGap, returnTo, saveRevision, updateGap } from '../../cloudflare-worker/src/services/roundRevisions/store.ts';
import { decide, issue, setReview } from '../../cloudflare-worker/src/services/roundRevisions/review.ts';
import { RoundReview, useRoundReview } from '../src/pages/raise/round/RoundReview.jsx';
import { changedWords, compareSides, doneBlock, gapCounts, goalBody, goalForm, keyKeeper, ownershipRows, parseMicros, periodText, roundBody, selectPlan, termChoices, termValue } from '../src/pages/raise/round/roundReviewModel.js';

const h = React.createElement, P = 50, TODAY = '2026-12-30';
const TERMS = { target_minor: 300_000_000, currency: 'USD', period_start: '2027-01-01', period_end: '2027-06-30', close_on: '2027-06-30', price_per_share_micros: 1_200_000, pool_top_up_shares: 500_000 };

function world({ round = true, safe2 = false } = {}) {
  const db = openSchema();
  db.exec(`INSERT INTO users (id, role, name, email, founder_id, is_active) VALUES (1, 'founder', 'Fay', 'fay@example.test', 10, 1), (2, 'founder', 'Cid', 'cid@example.test', 20, 1);
    INSERT INTO projects (id, uid, name, founder_id) VALUES (50, 'p50', 'Venture', 10);
    INSERT INTO project_members (project_id, user_id, role, status) VALUES (50, 2, 'cofounder', 'accepted');
    INSERT INTO cap_table_holders (id, user_id, project_id, name, kind) VALUES (1, 1, 50, 'Founder A', 'founder'), (2, 1, 50, 'Founder B', 'founder'), (3, 1, 50, 'Angel One', 'investor'), (4, 1, 50, 'Angel S', 'investor');
    INSERT INTO cap_table_share_classes (id, uid, project_id, name, kind, authorized_shares) VALUES (1, 'common', 50, 'Common', 'common', NULL), (2, 'pool', 50, 'Pool', 'option_pool', 1000000);
    INSERT INTO cap_table_issuances (uid, project_id, kind, holder_id, class_id, shares, issued_on, source, status, origin) VALUES
      ('f-a', 50, 'founding', 1, 1, 4400000, '2025-01-01', 'typed', 'recorded', 'owner'), ('f-b', 50, 'founding', 2, 1, 3600000, '2025-01-01', 'typed', 'recorded', 'owner'), ('f-c', 50, 'founding', 3, 1, 1000000, '2025-01-01', 'typed', 'recorded', 'owner');
    INSERT INTO cap_table_issuances (uid, project_id, kind, holder_id, amount_cents, currency, cap_cents, discount_bps, basis, mfn, issued_on, document_ref, source, status, origin)
      VALUES ('safe-1', 50, 'safe', 4, 50000000, 'USD', 800000000, NULL, 'pre_money', 0, '2025-06-01', 'data_room_files:9', 'signed', 'recorded', 'owner');
    INSERT INTO data_room_files (id, uid, project_id, name, r2_key) VALUES (9, 'file-9', 50, 'SAFE.pdf', 'k9'), (10, 'file-10', 50, 'Consent.pdf', 'k10');`);
  if (round) db.exec("INSERT INTO raise_rounds (id, uid, project_id, name, status, target_cents, currency) VALUES (1, 'round-1', 50, 'Seed', 'active', 300000000, 'USD')");
  if (safe2) db.exec("INSERT INTO cap_table_issuances (uid, project_id, kind, holder_name, amount_cents, currency, discount_bps, source, status, origin) VALUES ('safe-2', 50, 'safe', 'Angel Two', 25000000, 'USD', 2000, 'typed', 'recorded', 'owner')");
  const env = { DB: d1Over(db) };
  const scope = (owner = true) => ({ user: { id: owner ? 1 : 2, role: 'founder', founder_id: owner ? 10 : 20, licences: ['founder'] }, projectId: P, founderId: 10, owner });
  let n = 0;
  const key = () => `request-${++n}-0000`;
  return {
    db, env, scope,
    save: (expected, terms = TERMS) => saveRevision(env, scope(), { ...terms, instruments: [{ instrument_uid: 'safe-1', terms: { discount: 'none' } }], expected_revision: expected, request_key: key() }),
    gap: (uid, o = {}) => addGap(env, scope(), uid, { label: 'Hiring plan', holds_up: 'The go-to-market line', about: 'costs', request_key: key(), ...o }),
  };
}
/** The client the screens call, answered by the Worker's services: a refusal is the error `request()` throws. */
function client(w, { owner = true, over = {} } = {}) {
  const s = w.scope(owner), calls = [], open = { n: 0 };
  const as = (name, f) => async (...a) => { calls.push([name, ...a]); open.n += 1; try { return await f(...a); } catch (e) { if (e.code && e.sentence) throw Object.assign(new Error(e.sentence), { status: e.status, code: e.code }); throw e; } finally { open.n -= 1; } };
  const reason = 'Only the venture’s owner changes the round. You can read every revision and its figures.';
  const all = {
    overview: async () => JSON.parse(JSON.stringify({ ...(await overview(w.env, s, TODAY)), viewer: { owner, reason: owner ? null : reason } })),
    compare: async (_p, a, b) => JSON.parse(JSON.stringify(await compareRead(w.env, s, a, b))), returnTo: (_p, uid, b) => returnTo(w.env, s, uid, b),
    save: (_p, b) => saveRevision(w.env, s, b), review: (_p, uid, b) => setReview(w.env, s, uid, b, TODAY), verdict: (_p, uid, b) => decide(w.env, s, uid, b, TODAY), issue: (_p, uid, b) => issue(w.env, s, uid, b, TODAY), addGap: (_p, uid, b) => addGap(w.env, s, uid, b), updateGap: (_p, uid, b) => updateGap(w.env, s, uid, b), ...over,
  };
  return { calls, open, api: Object.fromEntries(Object.entries(all).map(([k, f]) => [k, as(k, f)])) };
}
function Page({ api, rounds, start, settings }) {
  const review = useRoundReview(P, api);
  api.reread = review.reload;
  const [at, set] = React.useState(start);
  return h(RoundReview, { review, query: '?project_id=50', page: at, onPage: set, rounds, settings });
}
async function page(w, { phone = false, readiness = false, at = null, rounds = {}, settings = null, hangs = false, ...o } = {}, run) {
  const restore = installDocument(), previous = globalThis.matchMedia;
  globalThis.matchMedia = () => ({ matches: phone, addEventListener() {}, removeEventListener() {} });
  const create = document.createElement.bind(document);
  document.createElement = (tag) => { const n = create(tag); n.querySelector = () => null; n.querySelectorAll = () => []; n.focus = () => {}; n.children = []; return n; };
  document.body.style = { overflow: 'auto', paddingRight: '' }; document.getElementById = () => null;
  const c = client(w, o), box = document.createElement('div'); document.body.appendChild(box);
  const root = createRoot(box);
  // Quiet means forty turns in a row with no call open: the Worker hashes off this thread, so a fixed wait is a race.
  const flush = () => act(async () => { for (let i = 0; i < 40; i = c.open.n && !hangs ? 0 : i + 1) await new Promise((r) => setImmediate(r)); });
  const walk = (n) => [n, ...(n.childNodes || []).flatMap(walk)];
  const text = (n) => (n?.nodeType === 3 ? n.textContent : n?.childNodes?.length ? n.childNodes.map(text).join('') : n?.textContent || '');
  const pr = (n) => Object.entries(n).find(([k]) => k.startsWith('__reactProps$'))?.[1] || {};
  const by = (id) => walk(box).find((n) => pr(n)['data-testid'] === id);
  const must = (id) => { const n = by(id); assert.ok(n, `no ${id}`); return n; };
  await act(async () => root.render(h(MemoryRouter, { initialEntries: ['/raise/status?project_id=50'] }, h(Page, { api: c.api, rounds, start: at ?? (readiness ? 'readiness' : null), settings }))));
  await flush();
  try {
    await run({
      calls: c.calls, by, props: (id) => pr(must(id)), text: () => text(box), textOf: (id) => text(must(id)), reread: async () => { await act(async () => c.api.reread()); await flush(); }, links: () => walk(box).map((n) => pr(n).href).filter(Boolean), flush,
      async click(id) { const n = must(id); await act(async () => pr(n).onClick?.({ preventDefault() {}, stopPropagation() {} })); await flush(); },
      async change(id, v) { const n = must(id); await act(async () => pr(n).onChange?.({ target: { value: v, checked: true } })); await flush(); },
      sent: (name) => c.calls.filter(([k]) => k === name).map((x) => x.at(-1)),
    });
  } finally { await act(async () => root.unmount()); globalThis.matchMedia = previous; restore(); }
}

test('the war-room draws the Worker’s revision: why it was made, the goal, and ownership before and after', async () => {
  const w = world(); await w.save(0); await w.save(1, { ...TERMS, pool_top_up_shares: 800_000, milestones: [{ key: 'm1', label: '3 paying pilots', evidence: 'Signed pilots', due_on: '2027-03-15' }] });
  await page(w, {}, async (v) => {
    assert.match(v.textOf('rrv-bar'), /Draft.*Seed · revision r2 · made .* by Fay changing the option pool top-up from 500,000 to 800,000, the milestones/);
    assert.match(v.textOf('rrv-issued'), /No revision is the investor view yet\. Nothing on this page is shown to an investor/);
    assert.match(v.textOf('rrv-target'), /\$3,000,000USD · one currency per round/); assert.match(v.textOf('rrv-period'), /1 Jan – 30 Jun 2027Close by 30 Jun 2027/);
    assert.match(v.textOf('rrv-horizon'), /Not recorded/, 'no plan is not zero months');
    assert.match(v.textOf('rrv-milestones'), /M13 paying pilotsEvidence: Signed pilots · due 15 Mar 2027/);
    const t = v.textOf('rrv-own-table');
    assert.match(v.textOf('rrv-own-founders'), /80\.00%57\.45%/); assert.match(t, /Seed investors · new money–17\.95%/); assert.match(t, /Option pool · after a 800,000 top-up10\.00%12\.93%/); assert.match(t, /Angel S.*converts4\.49%/);
    assert.ok(!v.by('rrv-own-missing')); assert.match(v.textOf('rrv-own'), /13,925,000 shares after the round, 2,500,000 of them new at \$1\.20 a share/);
    assert.match(v.textOf('rrv-cash-none'), /Not recorded/); assert.match(v.textOf('rrv-uses-none'), /No Use of funds plan/); assert.ok(!v.by('rrv-cash-after'));
    assert.match(v.textOf('rrv-money-none'), /No indication or commitment is recorded/);
  });
});

test('with a term missing there is no After column, no figure and no range: the missing terms and where to record them', async () => {
  const w = world({ safe2: true }); await w.save(0);
  await page(w, {}, async (v) => {
    assert.match(v.textOf('rrv-own-state'), /Not definitive/); assert.doesNotMatch(v.textOf('rrv-own-table'), /After r1|57\.|investors/);
    assert.match(v.textOf('rrv-own-founders'), /^Founders together80\.00%$/, 'today still reads');
    assert.match(v.textOf('rrv-own-missing'), /No dilution figure yet.*Angel Two: Valuation cap is not recorded/);
    assert.ok(v.links().includes('/raise/cap-table/instrument/safe-2?project_id=50'));
  });
});

test('money in: each currency by itself, received inside signed, and what it covers', async () => {
  const w = world(); await w.save(0);
  const m = (minor, investors, o = {}) => ({ minor, investors, amount_not_recorded: 0, latest_on: '2026-12-06', ...o });
  const line = (currency, o) => ({ currency, indicated: m(0, 0, { latest_on: null }), signed: m(0, 0, { from_check_minor: 0 }), received: m(0, 0), status_not_recorded: m(0, 0), withdrawn: m(0, 0), ...o });
  const base = client(w).api, view = await base.overview();
  view.latest.commitments = { state: 'recorded', reason: null, covers: 'Every commitment recorded for this venture, whichever round it was made in.', received_reason: null, withdrawn_reason: 'Withdrawn commitments could not be read. Try again.',
    currencies: [line('EUR', { indicated: m(20_000_000, 1) }), line('USD', { signed: m(150_000_000, 2, { from_check_minor: 0 }), received: m(75_000_000, 2), withdrawn: null, indicated: m(0, 1, { amount_not_recorded: 1 }) })] };
  await page(w, { over: { overview: async () => view } }, async (v) => {
    assert.match(v.textOf('rrv-money-USD-signed'), /Signed\$1,500,0002 investors · latest 6 Dec 2026/); assert.match(v.textOf('rrv-money-USD-received'), /\$750,000.*inside Signed/);
    assert.match(v.textOf('rrv-money-USD-indicated'), /Not recorded.*1 amount not recorded/); assert.doesNotMatch(v.textOf('rrv-money-USD-indicated'), /\$0/);
    assert.match(v.textOf('rrv-money-USD-withdrawn'), /Unavailable.*could not be read/); assert.doesNotMatch(v.textOf('rrv-money-USD-withdrawn'), /\$/);
    assert.match(v.textOf('rrv-money-EUR'), /EUR · kept apart, never converted into USD.*€200,000/);
    assert.ok(v.textOf('rrv-money').indexOf('$1,500,000') < v.textOf('rrv-money').indexOf('€200,000'), 'the round’s own currency first');
    assert.match(v.textOf('rrv-money'), /whichever round it was made in/); assert.doesNotMatch(v.textOf('rrv-money'), /1,700,000|% of target/);
  });
});

test('the cash bridge shows the plan’s uses beside the target, and says why there is no figure after them', async () => {
  const w = world(); await w.save(0);
  const view = await client(w).api.overview();
  view.latest.uses = { state: 'recorded', reason: null, currency: 'USD', horizon_months: 18, lines: [{ key: 'product', label: 'Product', minor: 165_000_000 }, { key: 'reserve', label: 'Reserve', minor: 0 }, { key: 'ops', label: 'Operations', minor: 115_000_000 }], total_minor: 280_000_000, target_minor: 300_000_000, difference_minor: 20_000_000 };
  view.latest.cash = { state: 'recorded', reason: null, ledgers: [], opening: { currency: 'USD', unrestricted_minor: 42_000_000, as_of: '2026-11-30', stale: true }, after_plan_minor: null, after_plan_reason: 'Money recorded as received may already be in this balance, so the whole target is not added to it.' };
  await page(w, { over: { overview: async () => view } }, async (v) => {
    assert.match(v.textOf('rrv-cash'), /Stale · balance of 30 Nov 2026/); assert.match(v.textOf('rrv-cash-opening'), /\$420,000/); assert.match(v.textOf('rrv-cash-product'), /− Product\$1,650,00059%/);
    assert.ok(!v.by('rrv-cash-reserve')); assert.ok(!v.by('rrv-cash-after')); assert.match(v.textOf('rrv-cash-why'), /may already be in this balance/);
    assert.match(v.textOf('rrv-uses-difference'), /\$200,000 less than the target/); assert.match(v.textOf('rrv-horizon'), /18 months/);
  });
});

test('loading, a failed read, a refusal and no round are four different things; one failed card leaves the others', async () => {
  const w = world(), fail = (status, code) => async () => { throw Object.assign(new Error('secret 815'), { status, code }); };
  await page(w, { hangs: true, over: { overview: () => new Promise(() => {}) } }, async (v) => { assert.ok(v.by('rrv-loading')); assert.ok(!v.by('rrv-empty')); });
  await page(w, { over: { overview: fail(503, 'round_unreadable') } }, async (v) => {
    assert.match(v.textOf('rrv-unavailable'), /Unavailable.*not a claim that there are none.*Retry/); await v.click('rrv-retry'); assert.equal(v.sent('overview').length, 2);
  });
  await page(w, { over: { overview: fail(404, 'project_not_found') } }, async (v) => { assert.match(v.textOf('rrv-refused'), /Refused.*don’t have access/); assert.ok(!v.by('rrv-retry')); assert.doesNotMatch(v.text(), /815/); });
  await page(w, { over: { overview: async () => ({}) } }, async (v) => assert.ok(v.by('rrv-unavailable'), 'an answer in the wrong shape is not an empty round'));
  await page(w, { settings: { name: 'Seed', currency: 'EUR', target_amount: 500000, close_date: '2027-05-01' } }, async (v) => {
    assert.match(v.textOf('rrv-empty'), /Seed: no revision yet.*Set a funding goal/); await v.click('rrv-start');
    assert.deepEqual(['rrv-goal-currency', 'rrv-goal-target', 'rrv-goal-close_on'].map((id) => v.props(id).value), ['EUR', '500000', '2027-05-01'], 'the round’s own settings, never a guessed currency'); assert.ok(!v.by('rrv-goal-name'));
  });
  await w.save(0);
  const view = await client(w).api.overview(), lost = { state: 'unreadable', reason: 'The cap table could not be read. Try again.' };
  view.latest.ownership = lost; view.latest.gaps = { state: 'unreadable', reason: 'The readiness list could not be read. Try again.' };
  await page(w, { over: { overview: async () => view } }, async (v) => {
    assert.match(v.textOf('rrv-own'), /Unavailable.*cap table could not be read/); assert.doesNotMatch(v.textOf('rrv-own'), /%/); assert.match(v.textOf('rrv-target'), /\$3,000,000/);
    assert.match(v.textOf('rrv-readiness-count'), /Unavailable/); await v.click('rrv-open-readiness'); assert.ok(v.by('rrv-gaps-unreadable')); assert.equal(v.props('rrv-add-gap')['aria-disabled'], 'true');
  });
});

test('no round at all: the form starts the round once, then r1; a failed save does not start it twice', async () => {
  const w = world({ round: false }), started = [];
  let fail = true;
  const rounds = { raiseRoundSave: async (b) => { started.push(b); w.db.prepare("INSERT INTO raise_rounds (uid, project_id, name, status, target_cents, currency, close_date) VALUES ('new', ?, ?, 'active', ?, ?, ?)").run(b.project_id, b.name, b.target_amount * 100, b.currency, b.close_date); } };
  const save = (_p, b) => { if (fail) { fail = false; throw Object.assign(new Error('x'), { status: 503 }); } return saveRevision(w.env, w.scope(), b); };
  await page(w, { rounds, over: { save } }, async (v) => {
    assert.match(v.textOf('rrv-empty'), /No round recorded yet/); await v.click('rrv-start');
    await v.click('rrv-goal-save'); assert.match(v.textOf('rrv-goal-save-error'), /Set the target/); assert.equal(started.length, 0); assert.equal(v.props('rrv-goal-target')['aria-invalid'], 'true');
    await v.change('rrv-goal-name', 'Pre-seed'); await v.change('rrv-goal-target', '1,250,000.50'); await v.change('rrv-goal-close_on', '2027-06-30');
    await v.click('rrv-goal-save'); assert.match(v.textOf('rrv-goal-save-error'), /not saved/);
    await v.click('rrv-goal-save');
    assert.deepEqual(started, [{ project_id: 50, name: 'Pre-seed', target_amount: 1250000.5, currency: 'USD', close_date: '2027-06-30' }]);
    const [a, b] = v.sent('save'); assert.equal(a.request_key, b.request_key, 'the same request keeps its key'); assert.equal(b.expected_revision, 0);
    assert.match(v.textOf('rrv-said'), /^r1 is saved\.$/); assert.match(v.textOf('rrv-target'), /\$1,250,000\.50/); assert.match(v.textOf('rrv-price'), /Price per shareNot recorded.*top-upNot recorded/);
  });
});

test('changing the terms makes the next revision with every term sent, and never writes over one saved meanwhile', async () => {
  const w = world(); await w.save(0);
  await page(w, {}, async (v) => {
    await v.click('rrv-edit'); assert.match(v.textOf('rrv-goal-sheet'), /Change the terms: r2.*r1 is kept as it is/);
    assert.equal(v.props('rrv-goal-target').value, '3000000.00'); assert.equal(v.props('rrv-goal-price').value, '1.2');
    await v.click('rrv-goal-save'); assert.match(v.textOf('rrv-said'), /Nothing changed since r1, so no revision was saved/);
    await v.click('rrv-edit'); await v.change('rrv-goal-price', ''); await v.click('rrv-goal-add-m'); await v.change('rrv-goal-m-0-label', 'Two hires'); await v.click('rrv-goal-save');
    const sent = v.sent('save').at(-1); assert.equal(sent.price_per_share_micros, null); assert.equal(sent.pool_top_up_shares, 500_000); assert.equal(sent.milestones[0].label, 'Two hires');
    assert.match(v.textOf('rrv-said'), /r2 is saved\. r1 is kept/); assert.match(v.textOf('rrv-own-missing'), /price per share is not recorded/);
    await v.click('rrv-edit'); await w.save(2, { ...TERMS, target_minor: 1 }); await v.reread(); await v.change('rrv-goal-target', '9'); await v.click('rrv-goal-save');
    assert.match(v.textOf('rrv-goal-save-error'), /at r3 now\. Nothing of yours was saved/); assert.equal(v.props('rrv-goal-target').value, '9', 'what was typed stays');
    assert.equal(w.db.prepare('SELECT COUNT(*) AS n FROM raise_round_revisions').get().n, 3);
  });
});

test('send for review names the reviewer, says what goes with it, and can be withdrawn', async () => {
  const w = world({ safe2: true }); const r = await w.save(0); await w.gap(r.uid);
  await page(w, {}, async (v) => {
    assert.match(v.textOf('rrv-send'), /Send r1 for review/); assert.ok(!v.by('rrv-verdict')); await v.click('rrv-send');
    assert.equal(v.props('rrv-reviewer').value, 2, 'the one person who can is chosen'); assert.doesNotMatch(v.textOf('rrv-reviewer'), /Fay/);
    assert.match(v.textOf('rrv-send-packet'), /no definitive dilution figure: terms of Angel Two are missing\. 1 readiness gap is open\./);
    await v.change('rrv-reviewer', ''); await v.click('rrv-send-go'); assert.equal(v.sent('review').length, 0); await v.change('rrv-reviewer', '2'); assert.equal(v.textOf('rrv-send-go'), 'Send r1 to Cid');
    await v.click('rrv-send-go'); assert.ok(!v.by('rrv-send-sheet'));
    assert.match(v.textOf('rrv-state'), /In review/); assert.match(v.textOf('rrv-said'), /^r1 is sent to Cid\. No revision is the investor view yet\.$/); assert.match(v.textOf('rrv-bar'), /sent to Cid for review on/);
    assert.match(v.textOf('rrv-sent'), /Waiting for review · r1/); assert.match(v.textOf('rrv-waiting'), /Sent to Cid on .*exactly this version/); assert.match(v.textOf('rrv-packet-gaps'), /Hiring plan · holds up The go-to-market line/); assert.ok(!v.by('rrv-decide'), 'the owner does not decide');
    assert.equal(v.props('rrv-replace')['aria-disabled'], 'true'); await v.click('rrv-replace'); assert.equal(v.sent('issue').length, 0); assert.match(v.textOf('rrv-actions'), /r1 is not accepted\. An unapproved revision cannot become the investor view.*makes r2 and withdraws this request: Cid’s decision/);
    await v.click('rrv-edit'); assert.match(v.textOf('rrv-goal-sheet'), /review request for r1 is withdrawn/);
    await v.click('rrv-send'); assert.match(v.textOf('rrv-state'), /Draft · review withdrawn/); assert.ok(!v.by('rrv-verdict'));
    assert.deepEqual(v.sent('review').map((b) => [b.state, b.expected_seq, b.reviewer_user_id]), [['in_review', 0, 2], ['withdrawn', 1, undefined]]);
  });
});

test('a reviewer who could not be notified is said, and the request stands', async () => {
  const w = world(); await w.save(0);
  await page(w, { over: { review: async (_p, uid, b) => ({ ...(await setReview(w.env, w.scope(), uid, b, TODAY)), told: false }) } }, async (v) => {
    await v.click('rrv-send'); await v.click('rrv-send-go'); assert.match(v.textOf('rrv-said'), /r1 is sent to Cid\. StudioOS could not notify them, so tell them yourself\./); assert.match(v.textOf('rrv-state'), /In review/);
  });
});

test('nobody to review it, or a list that could not be read, is said beside the button', async () => {
  const w = world(); await w.save(0); w.db.exec('DELETE FROM project_members');
  await page(w, {}, async (v) => {
    assert.equal(v.props('rrv-send')['aria-disabled'], 'true'); assert.match(v.textOf('rrv-bar'), /Nobody else can open this round.*Add a co-founder/); await v.click('rrv-send'); assert.ok(!v.by('rrv-send-sheet'));
    await w.save(1, { ...TERMS, pool_top_up_shares: 800_000 }); await v.reread(); await v.click('rrv-compare-open'); await v.change('rrv-pick-a', 'on'); assert.match(v.textOf('rrv-no-reviewer'), /Nobody else can open this round/); assert.equal(v.props('rrv-send-pick')['aria-disabled'], 'true');
    await v.click('rrv-send-pick'); assert.equal(v.sent('review').length, 0);
  });
  const view = await client(w).api.overview(); view.latest.reviewers = { state: 'unreadable', reason: 'The people on this venture could not be read. Try again.' };
  await page(w, { over: { overview: async () => view } }, async (v) => { assert.equal(v.props('rrv-send')['aria-disabled'], 'true'); assert.match(v.textOf('rrv-bar'), /could not be read/); });
});

const sent = async (w, n = 1) => { const r = await client(w).api.overview(); await setReview(w.env, w.scope(), r.latest.uid, { state: 'in_review', reviewer_user_id: 2, expected_seq: r.latest.review.seq }, TODAY); assert.equal(r.latest.revision, n); return (await client(w).api.overview()).latest; };
const accept = async (w) => { const r = (await client(w).api.overview()).latest; await decide(w.env, w.scope(false), r.review.uid, { verdict: 'accepted', request_key: `accept-${r.uid}` }, TODAY); return r; };

test('the reviewer accepts, and only then does the owner make it the investor view', async () => {
  const w = world(); await w.save(0); await sent(w);
  await page(w, { owner: false }, async (v) => {
    assert.match(v.textOf('rrv-sent'), /Your review · r1/); assert.match(v.textOf('rrv-sent-facts'), /Target\$3,000,000Price a share\$1\.20Option pool top-up500,000 sharesFounders after[\d.]+%Cash horizonNot recorded/);
    assert.equal(v.props('rrv-replace')['aria-disabled'], 'true'); await v.click('rrv-decide-go'); assert.equal(v.sent('verdict').length, 0);
    await v.change('rrv-say-returned', 'on'); await v.click('rrv-decide-go'); assert.equal(v.sent('verdict').length, 0, 'a return needs a reason'); assert.match(v.textOf('rrv-decide'), /Say why first/);
    await v.change('rrv-say-accepted', 'on'); assert.equal(v.textOf('rrv-decide-go'), 'Accept r1'); await v.click('rrv-decide-go');
    assert.match(v.textOf('rrv-said'), /You accepted r1\. The owner can now make it the investor view/); assert.match(v.textOf('rrv-state'), /Accepted/); assert.ok(!v.by('rrv-decide')); assert.match(v.textOf('rrv-verdict-said'), /Accepted by Cid on /);
    await v.click('rrv-replace'); assert.equal(v.sent('issue').length, 0, 'a co-founder does not issue it');
  });
  await page(w, {}, async (v) => {
    assert.equal(v.props('rrv-send')['aria-disabled'], 'true'); assert.match(v.textOf('rrv-bar'), /r1 is accepted already/); assert.equal(v.textOf('rrv-replace'), 'Make r1 the investor view'); await v.click('rrv-replace');
    assert.match(v.textOf('rrv-said'), /^r1 is the investor view now\. Nobody was sent anything\.$/); assert.match(v.textOf('rrv-state'), /Issued/); assert.match(v.textOf('rrv-investor-view'), /The investor view · r1.*Accepted by Cid on/); assert.ok(!v.by('rrv-actions')); assert.ok(!v.by('rrv-sent'));
    assert.match(v.textOf('rrv-issued'), /nobody is sent it, and no investor page shows it/);
  });
});

test('the investor view stays as issued beside a later revision, whose changed figures are marked', async () => {
  const w = world(); await w.save(0); await sent(w); const r1 = await accept(w); await issue(w.env, w.scope(), r1.uid, { review_uid: r1.review.uid }, TODAY); await w.save(1, { ...TERMS, pool_top_up_shares: 800_000 });
  await page(w, {}, async (v) => {
    assert.ok(!v.by('rrv-sent')); assert.match(v.textOf('rrv-replace'), /Replace the investor view with r2/); assert.match(v.textOf('rrv-actions'), /cannot replace r1, the investor view/); await v.click('rrv-send'); await v.click('rrv-send-go');
    assert.match(v.textOf('rrv-said'), /r2 is sent to Cid\. The investor view is still r1\./);
    assert.match(v.textOf('rrv-issued-facts'), /Option pool top-up500,000 shares/); assert.match(v.textOf('rrv-sent-facts'), /Option pool top-upChanged from 500,000 shares → {1,2}to 800,000 shares/); assert.match(v.textOf('rrv-sent-facts'), /Target\$3,000,000Price/, 'an unchanged figure is not marked');
    await v.click('rrv-history-open'); assert.match(v.textOf('rrv-rev-1'), /Issued.*Accepted by Cid/); assert.match(v.textOf('rrv-rev-2'), /In review/);
  });
  await accept(w); const r2 = (await client(w).api.overview()).latest; await page(w, {}, async (v) => { await v.click('rrv-replace'); assert.match(v.textOf('rrv-said'), /r2 is the investor view now, in place of r1/); });
  assert.equal(r2.state, 'accepted');
});

test('a decision that comes too late is said, and the page reads the round again', async () => {
  const w = world(); await w.save(0); await sent(w);
  await page(w, { owner: false }, async (v) => {
    await v.change('rrv-say-declined', 'on'); await v.change('rrv-reason', '  Too early.  '); await w.save(1, { ...TERMS, pool_top_up_shares: 800_000 }); await v.click('rrv-decide-go');
    assert.equal(v.sent('verdict')[0].reason, 'Too early.'); assert.equal(v.textOf('rrv-said'), 'That was for r1; r2 is the current draft. Nothing was saved.'); assert.ok(!v.by('rrv-decide')); assert.match(v.textOf('rrv-bar'), /revision r2/);
  });
});

test('a returned revision says why in the war-room and in History, and can be sent again', async () => {
  const w = world(); await w.save(0, { ...TERMS, pool_top_up_shares: 800_000 }); await w.save(1); const r = await sent(w, 2); await decide(w.env, w.scope(false), r.review.uid, { verdict: 'returned', reason: 'Explain the pool.', request_key: 'returned-1' }, TODAY);
  await page(w, {}, async (v) => {
    assert.match(v.textOf('rrv-state'), /Returned/); assert.match(v.textOf('rrv-verdict-said'), /Returned by Cid on .*: Explain the pool\./); await v.click('rrv-edit'); await v.click('rrv-terms-safe-1'); assert.match(v.textOf('rrv-terms'), /Saving makes r3/); assert.doesNotMatch(v.textOf('rrv-terms'), /request for r2 is withdrawn/); assert.doesNotMatch(v.textOf('rrv-goal-sheet'), /request for r2 is withdrawn/, 'an answered request is not withdrawn');
    await v.click('rrv-history-open'); assert.match(v.textOf('rrv-answer-2'), /Returned by Cid: Explain the pool/); await v.click('rrv-return-1'); assert.match(v.textOf('rrv-return-sheet'), /Nothing is sent to an investor/); assert.doesNotMatch(v.textOf('rrv-return-sheet'), /request for r2 is withdrawn/); await v.click('rrv-back');
    await v.click('rrv-send'); await v.click('rrv-send-go'); assert.match(v.textOf('rrv-state'), /In review/); assert.equal(v.sent('review')[0].expected_seq, 1);
  });
});

test('figures that moved since it was sent stop Accept and Replace, and say so', async () => {
  const w = world(); await w.save(0); await sent(w);
  w.db.exec("INSERT INTO cap_table_issuances (uid, project_id, kind, holder_id, class_id, shares, issued_on, source, status, origin) VALUES ('f-n', 50, 'founding', 3, 1, 500000, '2025-01-02', 'typed', 'recorded', 'owner')");
  await page(w, { owner: false }, async (v) => { assert.match(v.textOf('rrv-moved'), /cannot be accepted on them/); await v.change('rrv-say-accepted', 'on'); await v.click('rrv-decide-go'); assert.equal(v.sent('verdict').length, 0); assert.match(v.textOf('rrv-decide'), /Return it, so it can be sent again/); });
  w.db.exec("DELETE FROM cap_table_issuances WHERE uid = 'f-n'"); await accept(w); w.db.exec("UPDATE cap_table_issuances SET shares = 4500000 WHERE uid = 'f-a'");
  await page(w, {}, async (v) => { assert.match(v.textOf('rrv-actions'), /its reviewer accepted other figures/); await v.click('rrv-replace'); assert.equal(v.sent('issue').length, 0); assert.ok(!v.props('rrv-send')['aria-disabled'], 'it can be sent again'); });
});

test('an investor view that could not be read is never "none", and the rest of the page stands', async () => {
  const w = world(); await w.save(0); const view = await client(w).api.overview(); view.issued = { state: 'unreadable', reason: 'The investor view could not be read. Try again.' };
  await page(w, { over: { overview: async () => view } }, async (v) => { assert.match(v.textOf('rrv-issued-unread'), /Unavailable.*could not be read/); assert.ok(v.by('rrv-goal')); assert.doesNotMatch(v.text(), /No revision is the investor view yet/); });
});

test('assigning an owner: the announcement, the new counts and Undo', async () => {
  const w = world(); const r = await w.save(0); const a = await w.gap(r.uid); await w.gap(r.uid, { label: 'Consent', holds_up: 'The pool', about: 'pool' });
  await page(w, { readiness: true }, async (v) => {
    assert.match(v.textOf('rrv-counts'), /Done 0.*In progress 0.*Open 0.*Unassigned 2/);
    await v.click(`rrv-owner-${a.uid}`); assert.match(v.textOf('rrv-assign'), /Owner for “Hiring plan”.*Fayowns 0 open.*Cidowns 0 open.*No message is sent/);
    assert.equal(v.props('rrv-assign-go')['aria-disabled'], 'true'); await v.click('rrv-assign-go'); assert.equal(v.sent('updateGap').length, 0, 'the blocked button does nothing');
    await v.change('rrv-person-2', 'on'); await v.change('rrv-due', '2027-01-12'); await v.click('rrv-assign-go');
    assert.equal(v.textOf('rrv-readiness-said'), 'Cid owns Hiring plan, due 12 Jan 2027. Readiness: 2 open of 2, 1 unassigned.');
    assert.match(v.textOf(`rrv-row-${a.uid}`), /Cid○Open12 Jan 2027/); assert.match(v.textOf('rrv-counts'), /Open 1.*Unassigned 1/); assert.ok(!v.by('rrv-assign'));
    await v.click('rrv-undo'); assert.match(v.textOf('rrv-readiness-said'), /^Undone/); assert.match(v.textOf(`rrv-row-${a.uid}`), /Assign owner.*Unassigned–/); assert.ok(!v.by('rrv-undo'));
    await v.click(`rrv-owner-${a.uid}`); await updateGap(w.env, w.scope(), a.uid, { expected_version: 3, state: 'in_progress' }); await v.change('rrv-person-1', 'on'); await v.click('rrv-assign-go');
    assert.match(v.textOf('rrv-assign-go-error'), /Someone changed this gap.*Nothing of yours was saved/);
  });
});

test('a gap is done only with its evidence, and over a missing term it stays blocked with the reason', async () => {
  const w = world({ safe2: true }); const r = await w.save(0);
  const plain = await w.gap(r.uid), term = await w.gap(r.uid, { label: 'Angel Two’s cap', holds_up: 'A dilution figure', about: 'instrument', instrument_uid: 'safe-2', term: 'cap', evidence_ref: 'data_room_files:10' });
  await page(w, { readiness: true }, async (v) => {
    assert.match(v.textOf('rrv-blocked'), /Mark “Angel Two’s cap” done.*Record the valuation cap on the cap table first.*Done is never set by hand over a missing term.*Open the instrument/);
    assert.doesNotMatch(v.textOf('rrv-blocked'), /Hiring/);
    await v.click(`rrv-gap-${plain.uid}`); assert.equal(v.props('rrv-gap-done')['aria-disabled'], 'true'); assert.match(v.textOf('rrv-gap'), /Attach the evidence first/); await v.click('rrv-gap-done'); assert.equal(v.sent('updateGap').length, 0);
  });
  const view = await client(w).api.overview();
  const gone = { ...view.latest.gaps.items[0], evidence: { ref: 'data_room_files:9', state: 'gone' } };
  assert.match(doneBlock(gone, view.latest.instruments), /Attach the evidence/); assert.equal(doneBlock({ ...gone, evidence: { ref: 'x', state: 'attached' } }, view.latest.instruments), null);
  assert.match(doneBlock(view.latest.gaps.items[1], { state: 'unreadable' }), /could not be read/); assert.match(doneBlock(view.latest.gaps.items[1], view.latest.instruments), /valuation cap/); assert.ok(term.uid);
});

test('adding a gap sends its part and its term once; a co-founder reads and is told why the buttons are off', async () => {
  const w = world({ safe2: true }); await w.save(0);
  await page(w, { readiness: true }, async (v) => {
    assert.match(v.textOf('rrv-gaps-empty'), /No gap is listed/); await v.click('rrv-add-gap'); await v.change('rrv-add-label', 'Cap'); await v.click('rrv-add-go'); assert.equal(v.sent('addGap').length, 0, 'what it holds up is not optional'); await v.change('rrv-add-holds', 'Dilution'); await v.change('rrv-add-about', 'instrument');
    assert.equal(v.props('rrv-add-go')['aria-disabled'], 'true'); await v.change('rrv-add-instrument', 'safe-2'); assert.match(v.textOf('rrv-add-term'), /Valuation cap \(missing\)/); await v.change('rrv-add-term', 'cap'); await v.click('rrv-add-go');
    const [{ request_key, ...b }] = v.sent('addGap'); assert.ok(request_key.length >= 8); assert.deepEqual(b, { label: 'Cap', holds_up: 'Dilution', about: 'instrument', instrument_uid: 'safe-2', term: 'cap' });
    assert.match(v.textOf('rrv-readiness-said'), /Cap is on the checklist/); assert.match(v.textOf('rrv-counts'), /Unassigned 1/);
  });
  await page(w, { owner: false }, async (v) => {
    for (const id of ['rrv-send', 'rrv-edit']) { assert.equal(v.props(id)['aria-disabled'], 'true'); await v.click(id); }
    assert.ok(!v.by('rrv-goal-sheet')); assert.equal(v.sent('review').length, 0); assert.match(v.textOf('rrv-issued'), /Only the venture’s owner changes the round/);
    await v.click('rrv-open-readiness'); assert.equal(v.props('rrv-add-gap')['aria-disabled'], 'true'); assert.match(v.text(), /No owner/); assert.ok(!v.text().includes('Assign owner'));
  });
});

test('on a phone the list is rows, the send button is at the foot and the founders’ figure stands alone', async () => {
  const w = world(); const r = await w.save(0); const a = await w.gap(r.uid);
  await page(w, { phone: true }, async (v) => {
    assert.match(v.textOf('rrv-founders'), /Founders, before and after80\.00% → \d\d\.\d\d%/); assert.match(v.textOf('rrv-foot'), /Send r1 for review/);
    await v.click('rrv-assign-owners'); assert.match(v.textOf(`rrv-row-${a.uid}`), /Hiring planHolds up: The go-to-market line · None attached.*Assign owner.*Unassigned/); assert.ok(!v.text().includes('Required evidence'));
    await v.click('rrv-back'); assert.ok(v.by('rrv-bar'));
  });
});

test('the model: exact prices and amounts, unread changes stay unsaid, and one key per request', () => {
  assert.deepEqual([parseMicros('1.20').value, parseMicros('0.000001').value, parseMicros('').value, parseMicros('1,234.5').value], [1_200_000, 1, null, 1_234_500_000]);
  for (const t of ['0', '1.2345678', 'abc', '-1', '1,2']) assert.equal(parseMicros(t).ok, false, t);
  const f = { ...goalForm(null, { currency: 'JPY', target_amount: 5000 }), pool: '0' };
  assert.equal(goalBody(f).body.target_minor, 5000, 'a currency with no minor unit'); assert.equal(goalBody(f).body.pool_top_up_shares, 0, 'zero is zero'); assert.equal(goalBody({ ...f, pool: '' }).body.pool_top_up_shares, null, 'empty is not zero');
  assert.equal(goalBody({ ...f, target: '10.5' }).field, 'target'); assert.equal(goalBody({ ...f, target: '0' }).field, 'target'); assert.equal(goalBody({ ...f, pool: '1.5' }).field, 'pool'); assert.equal(goalBody({ ...f, period_start: '2027-02-01', period_end: '2027-01-01' }).field, 'period_end');
  assert.equal(goalBody({ ...f, milestones: [{ key: 'a', label: ' ', evidence: '', due_on: '' }] }).field, 'milestones');
  assert.equal(roundBody(1, { name: ' ' }, { target_minor: 1001, currency: 'KWD', close_on: null }).target_amount, 1.001);
  const t = { target_minor: 1, currency: 'USD', price_per_share_micros: null, pool_top_up_shares: 1 };
  assert.equal(changedWords({ revision: 2, changed: null, terms: t }, null), ''); assert.match(changedWords({ revision: 2, changed: [], terms: t }), /instrument changed/); assert.equal(changedWords({ revision: 4, returned_from: 2 }), 'with the terms of r2');
  assert.match(changedWords({ revision: 2, changed: ['price'], terms: t }, { terms: { ...t, price_per_share_micros: 1_200_000 } }), /from \$1\.20 to Not recorded/);
  const g = [{ state: 'open', assignee: { can_reach: false } }, { state: 'in_progress', assignee: { can_reach: true } }, { state: 'done', assignee: null }];
  assert.equal(periodText({ period_start: '2026-12-01', period_end: '2027-06-30' }), '1 Dec 2026 – 30 Jun 2027'); assert.equal(periodText({ period_start: null, period_end: null }), null);
  assert.deepEqual(gapCounts(g), { done: 1, in_progress: 1, open: 0, unassigned: 1 });
  assert.equal(ownershipRows({ holders: [{ type: 'common', holder: 'A', pct: 100 }] }, null, null)[0].after, null);
  let n = 0; const key = keyKeeper(() => { n += 1; return `k${n}`; }); assert.deepEqual([key({ a: 1 }), key({ a: 1 }), key({ a: 2 })], ['k1', 'k1', 'k2']);
});

// ─────────────────────────────────────────────── part 4: compare, terms, history

const scenario = (w, uid, name, round = {}) => w.db.prepare('INSERT INTO cap_table_scenarios (uid, owner_user_id, project_id, name, inputs_json, is_variant) VALUES (?, 1, 50, ?, ?, 1)').run(uid, name, JSON.stringify({ rounds: [{ name: 'X', pre_money: 10_000_000, investment: 3_000_000, ...round }] }));
const stored = (w) => w.db.prepare('SELECT revision, price_per_share_micros AS price, pool_top_up_shares AS pool, target_minor AS target, returned_from_id AS back FROM raise_round_revisions ORDER BY revision').all().map((r) => Object.values(r));
const asked = (w) => w.db.prepare('SELECT r.revision, e.state FROM raise_round_revision_events e JOIN raise_round_revisions r ON r.id = e.revision_id ORDER BY e.id').all().map((r) => Object.values(r));

test('two are compared with the Worker’s own difference, and the scenario picked becomes the next revision, in review', async () => {
  const w = world(); scenario(w, 'low', 'Lower valuation'); await w.save(0);
  await page(w, {}, async (v) => {
    await v.click('rrv-compare-open');
    assert.match(v.textOf('rrv-compare-table-price_per_share_micros'), /Price a share–\$1\.20\$1\.00−\$0\.20/);
    assert.match(v.textOf('rrv-compare-table-new_shares'), /2,500,0003,000,000\+500,000/); assert.match(v.textOf('rrv-compare-table-new_money_minor'), /\$3,000,000\$3,000,000same/);
    assert.match(v.textOf('rrv-compare-table-founders'), /80\.00%58\.72%58\.72%same/); assert.match(v.textOf('rrv-compare-table-preferred This round Investors'), /Seed investors–18\.35%22\.02%\+3\.67 pts/); assert.match(v.textOf('rrv-compare-table'), /Angel S, converted–/);
    assert.doesNotMatch(v.textOf('rrv-compare'), /Not definitive/); assert.equal(v.props('rrv-send-pick')['aria-disabled'], 'true'); await v.click('rrv-send-pick'); assert.equal(stored(w).length, 1);
    await v.change('rrv-pick-b', 'on'); assert.match(v.textOf('rrv-pick-note'), /r2 takes its price of \$1\.00 a share, its pool top-up of 0 shares and its new money of \$3,000,000.*r1 is kept/);
    assert.equal(v.textOf('rrv-send-pick'), 'Send Lower valuation for review as r2'); await v.click('rrv-send-pick');
    assert.deepEqual(stored(w)[1], [2, 1_000_000, 0, 300_000_000, null]); assert.deepEqual(asked(w), [[2, 'in_review']]);
    assert.match(v.textOf('rrv-said'), /r2 is saved from Lower valuation\. r2 is sent to Cid\. No revision is the investor view yet\./); assert.match(v.textOf('rrv-bar'), /In review.*revision r2/);
  });
});

test('a scenario whose pool is paid by the holders there now says how the revision will read, before it is sent', async () => {
  const w = world(); scenario(w, 'pool', 'Pool first', { post_round_pool_pct: 12 }); await w.save(0);
  await page(w, { at: 'compare' }, async (v) => {
    await v.change('rrv-pick-a', 'on'); assert.ok(!v.by('rrv-pick-differs')); await v.change('rrv-pick-b', 'on');
    const said = /r2 will not read the same as Pool first.*As r2: (\$[\d,.]+) pre-money, not \$10,000,000.*founders at ([\d.]+%), not ([\d.]+%)/.exec(v.textOf('rrv-pick-differs')); assert.ok(said); assert.notEqual(said[2], said[3]);
    await v.click('rrv-send-pick'); assert.match(v.textOf('rrv-own-founders'), new RegExp(`80\\.00%${said[2].replace('.', '\\.')}$`), 'the war-room reads what was said');
  });
});

test('a review request that fails after the save is asked for again without saving a second time', async () => {
  const w = world(); scenario(w, 'low', 'Lower valuation'); await w.save(0); let down = true;
  await page(w, { at: 'compare', over: { review: async (_p, uid, b) => { if (down) throw new Error('Failed to fetch'); return setReview(w.env, w.scope(), uid, b, TODAY); } } }, async (v) => {
    await v.change('rrv-pick-b', 'on'); await v.click('rrv-send-pick'); assert.match(v.textOf('rrv-send-pick-error'), /^r2 is saved, but it was not sent for review/);
    down = false; await v.click('rrv-send-pick'); assert.equal(stored(w).length, 2); assert.equal(v.sent('save').length, 1); assert.deepEqual(asked(w), [[2, 'in_review']]);
  });
});

test('a side with a missing term has no figure and no difference, and its scenario cannot be picked', async () => {
  const w = world({ safe2: true }); scenario(w, 'low', 'Lower valuation'); await w.save(0);
  await page(w, { at: 'compare' }, async (v) => {
    assert.match(v.textOf('rrv-compare-table-founders'), /80\.00%≈ none yet≈ none yet–/); assert.ok(v.by('rrv-no-difference')); assert.match(v.textOf('rrv-missing-scenario:low'), /Angel Two: Valuation cap is not recorded/);
    await v.change('rrv-pick-b', 'on'); assert.equal(v.props('rrv-send-pick')['aria-disabled'], 'true'); assert.match(v.textOf('rrv-compare'), /no definitive figures, so its price and pool cannot be taken/);
    // The round itself may still go to a reviewer with a term open, as from the war-room.
    await v.change('rrv-pick-a', 'on'); await v.click('rrv-send-pick'); assert.deepEqual([stored(w).length, asked(w)], [1, [[1, 'in_review']]]);
  });
});

test('nothing to compare with, the same one twice, unread scenarios and a failed comparison are each said', async () => {
  const w = world(); await w.save(0);
  await page(w, { at: 'compare' }, async (v) => { assert.ok(v.by('rrv-compare-none')); assert.match(v.textOf('rrv-compare'), /No cap-table scenario is saved/); await v.change('rrv-side-b', v.props('rrv-side-a').value); assert.ok(v.by('rrv-compare-same')); assert.ok(!v.calls.some(([k]) => k === 'compare')); });
  await w.save(1, { ...TERMS, pool_top_up_shares: 1 }); const view = await client(w).api.overview(); view.scenarios = { state: 'unreadable', reason: 'The saved scenarios could not be read. Try again.' };
  let down = true;
  await page(w, { at: 'compare', over: { overview: async () => view, compare: async (_p, a, b) => { if (down) throw new Error('x'); return compareRead(w.env, w.scope(), a, b); } } }, async (v) => {
    assert.match(v.textOf('rrv-scenarios-unread'), /could not be read.*Only this round’s revisions/); assert.match(v.textOf('rrv-compare-error'), /not a claim about either one/); assert.ok(!v.by('rrv-compare-table')); down = false; await v.click('rrv-compare-retry'); assert.ok(v.by('rrv-compare-table'));
  });
});

test('returning: what would change, the gap that reopens, then a new revision with the later one kept', async () => {
  const w = world(); await w.save(0); const r2 = await w.save(1, { ...TERMS, pool_top_up_shares: 800_000 });
  await w.gap(r2.uid, { label: 'Board consent', about: 'pool', state: 'done', evidence_ref: 'data_room_files:10' }); await w.gap(r2.uid, { label: 'Hiring plan', about: 'costs', state: 'done', evidence_ref: 'data_room_files:10' });
  await page(w, { at: 'history' }, async (v) => {
    assert.match(v.textOf('rrv-rev-2'), /DraftChanging the option pool top-up from 500,000 to 800,000Fay.*Latest/); assert.match(v.textOf('rrv-rev-1'), /Superseded.*Return to r1/); assert.ok(!v.by('rrv-return-2'));
    await v.click('rrv-return-1'); assert.match(v.textOf('rrv-return-sheet'), /Return to r1\?.*This makes r3.*r2 is kept. Nothing is deleted/);
    assert.match(v.textOf('rrv-return-table-pool'), /800,000500,000 · changed/); assert.match(v.textOf('rrv-return-table-price'), /\$1\.20\$1\.20 · same/); assert.match(v.textOf('rrv-return-table-founders'), /57\.45%58\.72%/);
    assert.match(v.textOf('rrv-return-gaps'), /^1 readiness gap gives up its evidence, and opens again if done: Board consent\.$/);
    await v.click('rrv-return-go'); assert.equal(stored(w).length, 3); assert.deepEqual([stored(w)[2][2], stored(w)[2][4]], [500_000, 1]);
    assert.match(v.textOf('rrv-said'), /r3 is saved with the terms of r1. r2 is kept/); assert.match(v.textOf('rrv-bar'), /revision r3.*with the terms of r1/);
  });
});

test('returning is refused over a revision saved meanwhile, and a co-founder may compare but not return', async () => {
  const w = world(); await w.save(0); await w.save(1, { ...TERMS, pool_top_up_shares: 800_000 });
  await page(w, { at: 'history' }, async (v) => {
    await v.click('rrv-return-1'); await w.save(2, { ...TERMS, pool_top_up_shares: 900_000 }); await v.click('rrv-return-go');
    assert.match(v.textOf('rrv-return-go-error'), /at r3 now. Nothing of yours was saved/); assert.equal(stored(w).length, 3);
  });
  await page(w, { at: 'history', owner: false }, async (v) => {
    assert.equal(v.props('rrv-return-1')['aria-disabled'], 'true'); await v.click('rrv-return-1'); assert.ok(!v.by('rrv-return-sheet')); await v.click('rrv-compare-1');
    assert.match(v.textOf('rrv-compare-table-pool_top_up_shares'), /500,000900,000\+400,000/); await v.change('rrv-pick-a', 'on'); assert.equal(v.props('rrv-send-pick')['aria-disabled'], 'true');
  });
});

test('an instrument’s terms: each state, “no cap” saved as the next revision, and the figure that then appears', async () => {
  const w = world({ safe2: true }); w.db.exec("UPDATE cap_table_issuances SET basis = 'post_money', mfn = 0, issued_on = '2025-05-01' WHERE uid = 'safe-2'"); await w.save(0);
  await page(w, {}, async (v) => {
    assert.match(v.textOf('rrv-instruments'), /Terms of Angel S.*≈.*Terms of Angel Two/); await v.click('rrv-terms-safe-2');
    assert.match(v.textOf('rrv-terms-blocking'), /Partly specified.*Valuation cap is not recorded/); assert.match(v.textOf('rrv-term-amount'), /\$250,000.*Recorded/); assert.match(v.textOf('rrv-term-discount'), /20%/); assert.match(v.textOf('rrv-term-cap'), /—Not recorded/);
    assert.ok(v.links().includes('/raise/cap-table/instrument/safe-2?project_id=50')); assert.equal(v.props('rrv-terms-save')['aria-disabled'], 'true');
    await v.change('rrv-say-cap', 'none'); await v.change('rrv-say-cap', ''); assert.equal(v.props('rrv-terms-save')['aria-disabled'], 'true', 'taken back');
    await v.change('rrv-say-cap', 'none'); await v.click('rrv-terms-save');
    const body = v.sent('save')[0]; assert.deepEqual([body.instruments, body.expected_revision, 'target_minor' in body], [[{ instrument_uid: 'safe-2', terms: { cap: 'none' } }], 1, false]);
    assert.match(v.textOf('rrv-said'), /r2 is saved. r1 is kept/); assert.ok(!v.by('rrv-own-missing')); assert.match(v.textOf('rrv-own-table'), /After r2.*Angel Two.*converts\d+\.\d\d%/); await v.click('rrv-terms-safe-2'); assert.match(v.textOf('rrv-term-cap'), /No valuation cap.*Recorded.*Not recorded after all/);
  });
});

test('a term changed on the cap table since is said, offers no choice, and saving takes today’s value', async () => {
  const w = world(); await w.save(0); w.db.exec("UPDATE cap_table_issuances SET cap_cents = 900000000 WHERE uid = 'safe-1'");
  await page(w, {}, async (v) => {
    await v.click('rrv-terms-safe-1'); assert.match(v.textOf('rrv-term-cap'), /Changed on the cap table/); assert.ok(!v.by('rrv-say-cap')); assert.ok(v.by('rrv-terms-moved'));
    await v.click('rrv-terms-save'); assert.deepEqual(Object.keys(v.sent('save')[0]).sort(), ['expected_revision', 'request_key']); assert.ok(!v.by('rrv-own-missing')); await v.click('rrv-terms-safe-1'); assert.match(v.textOf('rrv-term-cap'), /\$9,000,000/);
  });
  await page(w, { owner: false }, async (v) => { await v.click('rrv-terms-safe-1'); assert.ok(!v.by('rrv-say-cap')); assert.equal(v.props('rrv-terms-save')['aria-disabled'], 'true'); assert.match(v.textOf('rrv-terms'), /Only the venture’s owner changes the round/); });
});

test('the model: a scenario in another currency is never taken, and what may be said of a term', () => {
  const latest = { uid: 'x', revision: 2, terms: { currency: 'EUR' }, state: 'in_review', review: { state: 'in_review' } }, f = { price_per_share_micros: 1, pool_top_up_shares: 0, new_money_minor: 1 };
  assert.match(selectPlan({ ref: 'scenario:s', name: 'S', figures: f }, latest, {}, 'USD').why, /in EUR and the scenario in USD/); assert.match(selectPlan({ ref: 'revision:x', name: 'r2', figures: f }, latest, {}, 'EUR').why, /already in review/);
  assert.equal(selectPlan({ ref: 'scenario:s', name: 'S', figures: { ...f, founders: { pct: null } }, as_revision: { same: true, figures: f } }, latest, {}, 'EUR').why, null);
  assert.deepEqual(compareSides({ revisions: [], scenarios: { state: 'unreadable' } }), []);
  const say = (t) => termChoices(t).map(([k]) => k);
  assert.deepEqual(say({ term: 'cap', state: 'not_recorded', value: null }), ['none', 'unreadable']); assert.deepEqual(say({ term: 'basis', state: 'not_recorded', value: null }), ['unreadable']);
  assert.deepEqual(say({ term: 'mfn', state: 'not_verified', value: 'yes' }), ['recorded', 'unreadable']); assert.deepEqual(say({ term: 'cap', state: 'recorded', none: true, value: null }), ['not_recorded', 'unreadable']);
  assert.equal(termValue({ term: 'cap', value: null }, 'USD'), null); assert.equal(termValue({ term: 'cap', value: '100' }, null), 'Its currency is not recorded');
});
