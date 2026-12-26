/**
 * D8683 part 3 (#8683, canvas "Investor LP and Own Fund Navigation"): the two
 * investor fund rows say whose fund each is, and where the member stands,
 * before either opens. Every relationship of LPV-2 and LPV-8, from fake reads.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import {
  IDLE, LOADING, WITHHELD, axalOwnershipLine, readFundStanding, standingRow,
} from '../src/lib/fundStandingModel.js';
import { createFundStandingStore, standingKey } from '../src/hooks/useFundStanding.js';
import FundStandingRow from '../src/ui/FundStandingRow.jsx';
import { SIDEBAR_GROUPS } from '../src/sidebarConfig.js';
import { buildLicenceSidebar } from '../src/lib/licenceSidebar.js';

const h = React.createElement;
const AXAL = 'Axal Fund I (synthetic)';
const OWN = 'Own Fund I (synthetic)';
const lpFund = { id: 1, name: AXAL, relationship: 'lp', can_manage: false };
const ownFund = { id: 2, name: OWN, relationship: 'gp', can_manage: true };
const seat = (over = {}) => ({ lp_id: 9, fund_id: 1, fund_name: AXAL, fund_slug: 'spinout-fund-i', commitment: 250000, lpa_signed: true, ...over });
const portalOf = (...seats) => ({
  lp_holdings: seats.map((s) => ({ id: s.lp_id, fund_id: s.fund_id, fund_name: s.fund_name, fund_slug: s.fund_slug })), performance: seats, unlinked_commitment: false,
});
const fail = () => Promise.reject(new Error('synthetic failure'));

/** A client over fixed answers; a function answer is called, so it can reject. */
function client({ funds = [], application = null, portal = portalOf() } = {}) {
  const calls = [];
  const answer = (name, v) => () => { calls.push(name); return typeof v === 'function' ? v() : Promise.resolve(v); };
  return {
    calls,
    funds: answer('funds', typeof funds === 'function' ? funds : { items: funds }),
    application: answer('application', typeof application === 'function' ? application : { application }),
    portal: answer('portal', portal),
  };
}
const read = async (over, opts) => {
  const s = await readFundStanding(client(over));
  return [standingRow('axal-lp', s), standingRow('own-fund', s, opts)].map((r) => [r.tag?.label ?? null, r.sub]);
};
const LOCKED = ['Institutional', 'Run your own fund. Institutional add-on.'];
const VISITOR = [null, 'Axal’s own fund. You are not an LP in it.'];

test('visitor, applicant and LP only, each with My fund locked', async () => {
  assert.deepEqual(await read({}, { locked: true }), [VISITOR, LOCKED]);
  for (const status of ['pending', 'approved']) {
    assert.deepEqual(await read({ application: { status } }, { locked: true }),
      [['Applied', 'Axal’s own fund. Your application is in review.'], LOCKED], `${status} with no holding stays Applied`);
  }
  assert.deepEqual(await read({ application: { status: 'declined' } }, { locked: true }), [VISITOR, LOCKED]);
  assert.deepEqual(await read({ funds: [lpFund], portal: portalOf(seat()) }, { locked: true }),
    [['LP', `Your LP seat in ${AXAL}.`], LOCKED]);
});

test('GP only, both relationships, and the add-on with no fund', async () => {
  const gp = ['GP', `${OWN}. You run it for your LPs.`];
  assert.deepEqual(await read({ funds: [ownFund] }), [VISITOR, gp]);
  assert.deepEqual(await read({ funds: [lpFund, ownFund], portal: portalOf(seat()) }), [['LP', `Your LP seat in ${AXAL}.`], gp]);
  assert.deepEqual(await read({}), [VISITOR, [null, 'Run your own fund. No fund recorded yet.']]);
});

test('a seat in the fund the member runs shows both tags, though the list says only gp', async () => {
  const mine = seat({ fund_id: 2, fund_name: OWN });
  assert.deepEqual((await read({ funds: [ownFund], portal: portalOf(mine) })).map((r) => r[0]), ['LP', 'GP']);
});

test('a seat in a fund another GP runs, or in the member’s own fund, is never said to be in a fund Axal VC runs', async () => {
  const other = { fund_id: 3, fund_name: 'Third', fund_slug: null };
  const third = { ...lpFund, id: 3, name: 'Third', slug: null };
  const line = async (over) => axalOwnershipLine(await readFundStanding(client(over)));
  for (const over of [
    { funds: [third], portal: portalOf(seat(other)) },
    { funds: [ownFund], portal: portalOf(seat({ fund_id: 2, fund_name: OWN, fund_slug: null })) },
    { funds: [third], portal: portalOf(seat({ ...other, commitment: 0, lpa_signed: false })) },
    { funds: [third], portal: { ...portalOf(), unlinked_commitment: true } },
  ]) {
    assert.doesNotMatch(await line(over), /Axal VC runs/);
    assert.doesNotMatch((await read(over))[0][1], /Axal/);
  }
  assert.match(await line({ funds: [third, lpFund], portal: portalOf(seat(other), seat()) }), /^Axal VC runs this fund\./, 'one seat in Fund I is enough');
  assert.match(await line({ funds: [{ ...lpFund, slug: 'spinout-fund-i' }], portal: { ...portalOf(), unlinked_commitment: true } }), /^Axal VC runs this fund\./);
});

test('a fund run under another company is not "no fund recorded", and is not a GP tag', async () => {
  const [, own] = await read({ funds: [{ ...ownFund, can_manage: false }] });
  assert.deepEqual(own, [null, 'Run your own fund. None under this company.']);
});

test('several funds are counted, and one fund with two seats is one fund', async () => {
  const other = { ...lpFund, id: 3, name: 'Third' };
  const [lp, gp] = await read({ funds: [lpFund, other, ownFund, { ...ownFund, id: 4 }], portal: portalOf(seat(), seat({ lp_id: 10, fund_id: 3 })) });
  assert.deepEqual([lp[1], gp[1]], ['Your LP seats in 2 funds.', '2 funds. You run them for your LPs.']);
  const [once] = await read({ funds: [lpFund], portal: portalOf(seat(), seat({ lp_id: 10 })) });
  assert.equal(once[1], `Your LP seat in ${AXAL}.`);
});

test('a position with nothing committed and no signature is not called LP', async () => {
  const [lp] = await read({ funds: [lpFund], portal: portalOf(seat({ commitment: 0, lpa_signed: false })) });
  assert.deepEqual(lp, ['Applied', 'Axal’s own fund. Your LP position is not signed yet.']);
});

test('a seat under the member’s email that is not claimed yet still reads LP', async () => {
  const unclaimed = { ...portalOf(), unlinked_commitment: true };
  assert.deepEqual((await read({ funds: [lpFund], portal: unclaimed }))[0], ['LP', `Your LP seat in ${AXAL}.`]);
  assert.deepEqual((await read({ funds: [ownFund], portal: unclaimed }))[0], ['LP', 'Your LP seat.']);
});

test('a failed read is Unavailable on the row it answers, never a lower standing', async () => {
  const unLp = ['Unavailable', 'Your standing could not be read.'];
  const unGp = ['Unavailable', 'Your fund records could not be read.'];
  assert.deepEqual(await read({ funds: fail }), [unLp, unGp]);
  assert.deepEqual(await read({ funds: () => Promise.resolve({ ok: true }) }), [unLp, unGp], 'a list in another shape');
  assert.deepEqual((await read({ application: fail }))[0], unLp, 'an unread application is not "never applied"');
  for (const portal of [fail, () => Promise.resolve({})]) {
    const [lp, gp] = await read({ funds: [lpFund, ownFund], portal });
    assert.deepEqual([lp, gp[0]], [unLp, 'GP'], 'the other row keeps what was read');
  }
  assert.equal((await read({ funds: [lpFund], portal: portalOf(seat()), application: fail }))[0][0], 'LP', 'a recorded seat does not need the application');
});

test('the LP view is read only for a member the list names a fund for', async () => {
  const none = client();
  await readFundStanding(none);
  assert.deepEqual(none.calls.sort(), ['application', 'funds']);
  const some = client({ funds: [ownFund] });
  await readFundStanding(some);
  assert.deepEqual(some.calls.sort(), ['application', 'funds', 'portal']);
});

test('loading and an administrator’s preview claim no standing', () => {
  for (const which of ['axal-lp', 'own-fund']) {
    assert.equal(standingRow(which, LOADING).tag, null);
    assert.equal(standingRow(which, LOADING).loading, true);
    assert.equal(standingRow(which, IDLE).tag, null);
    assert.match(standingRow(which, WITHHELD).sub, /withheld in preview/);
    assert.equal(standingRow(which, WITHHELD).tag, null);
  }
  assert.match(axalOwnershipLine(LOADING), /^Axal VC runs this fund\. This page is your relationship with it as an LP\.$/);
  assert.match(axalOwnershipLine({ lp: 'none' }), /You are not an LP in it/);
  assert.equal(axalOwnershipLine({ lp: 'unread' }), axalOwnershipLine(LOADING), 'an unread standing is not "not an LP"');
});

test('the sidebar reads per member and company, and never for an administrator', () => {
  const user = { id: 7, role: 'investor' };
  assert.equal(standingKey({ user: null }), null);
  assert.equal(standingKey({ user: { id: 7, role: 'admin' } }), 'preview');
  assert.notEqual(standingKey({ user, companyUid: 'a' }), standingKey({ user, companyUid: 'b' }));
  assert.notEqual(standingKey({ user }), standingKey({ user: { ...user, id: 8 } }));
});

test('a late answer for one member never lands on the next, and a failed read is tried again', async () => {
  let release;
  const slow = new Promise((r) => { release = r; });
  let turn = 0;
  const store = createFundStandingStore({
    funds: () => { turn += 1; return turn === 1 ? slow : turn === 2 ? fail() : Promise.resolve({ items: [ownFund] }); },
    application: () => Promise.resolve({ application: null }),
    portal: () => Promise.resolve(portalOf()),
  });
  const first = store.open('7:');
  assert.deepEqual(store.get(), LOADING);
  await store.open('8:');
  assert.equal(store.get().gp, 'unread');
  release({ items: [ownFund] });
  await first;
  assert.equal(store.get().gp, 'unread', 'member 7’s answer was dropped');
  const retry = store.retryUnread();
  assert.equal(store.retryUnread(), undefined, 'the second row does not read again');
  await retry;
  assert.equal(store.get().gp, 'gp');
  assert.equal(store.retryUnread(), undefined, 'nothing is unread, so nothing is read again');
  store.open('preview');
  assert.deepEqual(store.get(), WITHHELD);
  assert.equal(store.refresh(), undefined, 'a preview is never read');
  assert.equal(turn, 3);
  store.open(null);
  assert.deepEqual(store.get(), IDLE);
});

const items = SIDEBAR_GROUPS.investor.flatMap((g) => g.items);
const rowA = items.find((i) => i.standing === 'axal-lp');
const rowB = items.find((i) => i.standing === 'own-fund');
const draw = (props) => renderToStaticMarkup(h(MemoryRouter, null, h(FundStandingRow, props)));
const DUAL = { lp: 'lp', lpFund: { count: 1, name: AXAL }, gp: 'gp', gpFund: { count: 1, name: OWN } };

test('the rows keep their routes, tier and order, in the investor block and the licence union', () => {
  assert.deepEqual([rowA.label, rowA.to, rowA.requiredInvestorTier], ['Axal VC Fund', '/spinout-lab/investor-workspace', undefined]);
  assert.deepEqual([rowB.label, rowB.to, rowB.requiredInvestorTier], ['My fund', '/funds', 'institutional']);
  assert.equal(items.indexOf(rowB), items.indexOf(rowA) + 1);
  const union = buildLicenceSidebar(['founder', 'investor'], { primaryRole: 'founder' }).items;
  assert.equal(union.indexOf(rowB), union.indexOf(rowA) + 1, 'the union carries the same two rows');
});

test('expanded: the label, the tag as a word, and the sub-line as the row’s description', () => {
  const html = draw({ item: rowA, standing: DUAL, active: true });
  assert.match(html, /href="\/spinout-lab\/investor-workspace"/);
  assert.match(html, /aria-current="page"/);
  assert.match(html, />LP<\/span>/);
  const id = html.match(/aria-describedby="([^"]+)"/)[1];
  assert.ok(html.includes(`<span id="${id}" aria-hidden="true"`), 'the description is the sub-line, out of the link’s name');
  assert.ok(html.includes(`Your LP seat in ${AXAL}.`));
});

test('collapsed: the short word, the tag’s glyph, and a description with the full label', () => {
  const a = draw({ item: rowA, standing: DUAL, collapsed: true });
  assert.match(a, />Axal LP<\/span>/);
  assert.match(a, /data-testid="fund-row-corner"/);
  assert.ok(a.includes(`Axal VC Fund, LP. Your LP seat in ${AXAL}.`));
  assert.match(draw({ item: rowB, standing: DUAL, collapsed: true }), />My fund<\/span>/);
  assert.doesNotMatch(draw({ item: rowA, standing: { lp: 'none', gp: 'none' }, collapsed: true }), /fund-row-corner/);
});

test('locked My fund is a link to /funds with the Institutional tag, not a button', () => {
  const html = draw({ item: rowB, standing: DUAL, locked: true });
  assert.match(html, /<a [^>]*href="\/funds"/);
  assert.doesNotMatch(html, /<button/);
  assert.match(html, />Institutional<\/span>/);
  assert.doesNotMatch(html, />GP<\/span>/);
});

test('loading draws a skeleton nothing reads out, and no tag', () => {
  const html = draw({ item: rowB, standing: LOADING });
  assert.match(html, /aria-hidden="true" data-testid="fund-row-loading"/);
  assert.doesNotMatch(html, /fund-row-tag/);
});
