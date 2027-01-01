/**
 * #10653 (D10653 part 2) — the period close tabs and the LP's statements, mounted
 * on what the real Worker answers for the synthetic close fixture. Run with:
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/fund_close_10653.test.mjs
 */
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { mountContracts } from './_contracts_dom.mjs';
import FundClosePanel from '../src/pages/FundClosePanels.jsx';
import { MyCloseStatements } from '../src/pages/investor/fund/CloseStatements.jsx';
import FundReportPeriodPage from '../src/pages/FundReportPeriodPage.jsx';
import { closeBlocked, holdSentence, issueBlocked, money, signedMoney, stopsOf, versionPair } from '../src/lib/fundCloseModel.js';
import {
  ALL_HELD, FUND, GP, LP_A, PERIOD, POS, REVIEWER, END, closeAndIssue, closeWorlds, mark, period, prepare, world,
} from '../../cloudflare-worker/test/_fund_close_fixture_10653.ts';

afterEach(closeWorlds);

/** Lets every read land, inside act: a round waits until no Worker call is open, and another round runs while an update asked for more. */
let open = 0; let asked = 0;
const settled = async () => {
  for (let before = -1; before !== asked;) {
    before = asked;
    await React.act(async () => { for (let quiet = 0; quiet < 12; quiet = open ? 0 : quiet + 1) await new Promise((r) => { setImmediate(r); }); });
  }
};

/** The page's client, answered by the Worker's own router. */
function clientOf(w, who = GP, calls = []) {
  const ask = async (path, method, body) => {
    calls.push([method ?? 'GET', path, body]);
    open += 1; asked += 1; const r = await w.request(path, who, method, body).finally(() => { open -= 1; });
    if (r.status >= 300) throw Object.assign(new Error(r.body.message), { status: r.status, code: r.body.error });
    return r.body;
  };
  const at = (f, p) => `/${f}/periods/${p}`;
  return { calls,
    checklist: (f, p) => ask(at(f, p)), corrections: (f, p) => ask(`${at(f, p)}/corrections`), statements: (f, lp) => ask(`/${f}/statements/${lp}`), myStatements: () => ask('/my-statements'),
    assignOwner: (f, p, body) => ask(`${at(f, p)}/owner`, 'PUT', body), close: (f, p, digest) => ask(`${at(f, p)}/close`, 'POST', { digest }),
    approve: (f, p, digest) => ask(`${at(f, p)}/approve`, 'POST', { digest }), issue: (f, p, digest) => ask(`${at(f, p)}/issue`, 'POST', { digest }) };
}
async function mount(api, tab = 'checklist', id = PERIOD, search = '') {
  const m = await mountContracts(React.createElement(FundClosePanel, { fundId: FUND, periodId: id, tab, api }), `/funds/${FUND}/reporting/${id}?tab=${tab}${search}`);
  const settle = settled; await settle();
  const find = (test_) => m.nodes().filter((n) => test_(m.props(n) ?? {}));
  const words = (node) => (node.childNodes?.length ? node.childNodes.map(words).join('') : node.textContent ?? '');
  const button = (label) => find((p) => typeof p.onClick === 'function' || p['aria-disabled']).find((n) => words(n) === label || m.props(n)['aria-label'] === label);
  return { ...m, settle, find, words, button, byId: (t) => find((p) => p['data-testid'] === t), press: async (label) => { const n = button(label); assert.ok(n, `no button ${label}: ${m.text()}`); await React.act(async () => { m.props(n).onClick?.({ preventDefault() {} }); }); await settle(); } };
}

test('the checklist names each held item, its amount in its own currency and its owner, and blocks close and issue with a reason', async () => {
  const w = await prepare(world(ALL_HELD)); const m = await mount(clientOf(w));
  try {
    const rows = m.byId('close-hold').map(m.words);
    for (const want of [/Cindermoor Labs: no price at 31 Dec 2024 · \$250,000\.00 at cost, outside NAV.*missing price.*Invented Partner/, /Alderbank Robotics: the recorded shares and the custodian’s count differ by 500.*Invented Fund Administrator/,
      /\$200,000\.00 on bank line bank-604 matches no recorded receipt.*Invented Fund Administrator/, /Follow-on reserve for Eskerfield Energy: amount not recorded/, /Carry split of \$180,000\.00 · the fund’s hurdle and its treatment of executed events are not confirmed \(D10399\)/]) {
      assert.ok(rows.some((r) => want.test(r)), `${want} in ${rows.join('\n')}`);
    }
    for (const label of ['Close Q4 2024', 'Issue LP statements']) {
      const node = m.button(label); assert.equal(m.props(node)['aria-disabled'], 'true'); assert.equal(m.props(node).onClick, undefined);
      const why = m.find((p) => p.id && p.id === m.props(node)['aria-describedby']); assert.match(m.words(why[0]), /held|closed period/);
    }
    const text = m.text();
    assert.match(text, /5 of 10/); assert.match(text, /\$1,428,333\.83/); assert.match(text, /€480,000\.00/); assert.match(text, /no conversion rule is recorded/);
    assert.match(text, /Rehearsal on synthetic records/); assert.match(text, /No payment actions here/);
    assert.doesNotMatch(text, /\$0\.00|NaN|undefined|null/);
    // The NAV card and the held amount are two figures; their sum is not drawn.
    assert.doesNotMatch(text, /\$1,678,333\.83/);
    assert.equal(m.find((p) => /pay|wire|send notice/i.test(p['aria-label'] ?? '')).length, 0);
  } finally { await m.unmount(); }
});

test('the reconciliation shows one entity and one currency at a time, moved by the arrow keys', async () => {
  const w = await prepare(world({ price: true })); const m = await mount(clientOf(w), 'reconciliation');
  try {
    assert.match(m.words(m.byId('close-line-distributions')[0]), /\$450,000\.00\$450,000\.0045,000,000\$0\.00.*Matched/);
    assert.match(m.words(m.byId('close-line-nav')[0]), /\$1,428,333\.83\$1,678,333\.83.*Not compared.*Held · missing price.*Invented Partner/);
    assert.match(m.text(), /DPI0\.3000×0\.3000×.*Matched/); assert.match(m.text(), /Gross XIRR8\.81%Held/); assert.match(m.text(), /Every event sent twice2\$0\.00/);
    assert.doesNotMatch(m.text(), /€/);
    const radios = () => m.find((p) => p.role === 'radio'); assert.deepEqual(radios().map((n) => m.props(n).tabIndex), [0, -1]);
    await React.act(async () => { m.props(m.find((p) => p.role === 'radiogroup')[0]).onKeyDown({ key: 'ArrowRight', preventDefault() {} }); });
    assert.deepEqual(radios().map((n) => m.props(n)['aria-checked']), [false, true]);
    assert.match(m.text(), /Showing Invented Golden Parallel \(EUR\), EUR\./); assert.match(m.text(), /€480,000\.00/); assert.doesNotMatch(m.text(), /\$/);
  } finally { await m.unmount(); }
});

test('a held carry split names what is not confirmed, never the carry policy the owner has decided', async () => {
  const m = await mount(clientOf(await prepare(world({ waterfall: true }))), 'reconciliation');
  try { assert.match(m.words(m.byId('close-line-waterfall')[0]), /Held: the fund’s hurdle and its treatment of executed events are not confirmed \(D10399\)/); assert.doesNotMatch(m.text(), /#10399|open owner decision/); } finally { await m.unmount(); }
});

test('an owner is saved with a note; a refused save keeps the choice and offers Retry, and changed records ask for a refresh', async () => {
  const w = await prepare(world({ price: true })); const api = clientOf(w); const good = api.assignOwner; const m = await mount(api);
  const select = () => m.find((p) => p.value !== undefined && p.onChange && p.maxLength === undefined)[0];
  try {
    await m.press('Open held item: missing price, Cindermoor Labs');
    assert.match(m.text(), /What this holds.*NAV.*Each LP’s NAV share and TVPI.*Closing the period.*Issuing LP statements/);
    await React.act(async () => { m.props(select()).onChange({ target: { value: 'fund_admin' } }); });
    api.assignOwner = async () => { throw Object.assign(new Error('Down.'), { status: 503, code: 'fund_close_unreadable' }); };
    await m.press('Save owner');
    assert.match(m.text(), /Not saved\. Down\./); assert.equal(m.props(select()).value, 'fund_admin');
    api.assignOwner = good; await m.press('Retry');
    assert.match(m.text(), /Owner saved\. Invented Fund Administrator owns the missing price for Cindermoor Labs\./);
    assert.match(m.words(m.byId('close-hold')[0]), /Invented Fund Administrator/);
    await m.press('Open held item: missing price, Cindermoor Labs');
    mark(w.db, POS.cindermoor, END, 25_000_000);
    await m.press('Save owner');
    assert.match(m.text(), /Stale\. The records changed after this page was read\. Nothing was saved\./); assert.equal(Boolean(m.button('Retry')), false, 'a stale save is not offered again');
  } finally { await m.unmount(); }
});

test('a clear period closes, then issues only after the confirmation, with no notice and no payment', async () => {
  const w = await prepare(world()); const api = clientOf(w); const m = await mount(api);
  const writes = () => api.calls.filter(([method]) => method !== 'GET').map(([, path]) => path.split('/').at(-1));
  try {
    assert.match(m.text(), /Provisional · nothing held/); assert.equal(m.props(m.button('Issue LP statements'))['aria-disabled'], 'true');
    await m.press('Close Q4 2024'); assert.match(m.text(), /Closed .* by Invented Partner/);
    await m.press('Issue LP statements'); assert.deepEqual(writes(), ['close']); assert.match(m.text(), /No notice is sent and nothing is paid/);
    await m.press('Issue statements'); assert.deepEqual(writes(), ['close', 'issue']); assert.match(m.text(), /Issued/);
  } finally { await m.unmount(); }
});

async function correctedWorld() {
  const w = await prepare(world()); await closeAndIssue(w);
  mark(w.db, POS.dunlowe, END, 43_333_333);
  for (const [kind, value] of Object.entries({ nav: 177_833_383, rvpi_bps: 11_856, tvpi_bps: 14_856, xirr_bps: 997 })) {
    const last = w.db.prepare('SELECT MAX(id) AS id FROM fund_close_records WHERE fund_id = ? AND kind = ?').get(FUND, kind).id;
    assert.equal((await w.request(`/${FUND}/records`, GP, 'POST', { uid: `revised-${kind}`, entity_id: FUND, period_end: END, kind, value, currency: 'USD', source: 'Invented working', supersedes_id: last })).status, 201);
  }
  period(w.db, 101, 'Q4 2024 correction', PERIOD);
  return w;
}
test('a correction shows as issued beside revised with its approval history, and only an admin is offered the approval', async () => {
  const w = await correctedWorld(); const { digest } = await clientOf(w).checklist(FUND, 101); await clientOf(w).close(FUND, 101, digest);
  const gp = await mount(clientOf(w), 'checklist', 101);
  assert.equal(Boolean(gp.button('Approve Q4 2024 correction')), false); assert.match(gp.text(), /An Axal admin who did not prepare this correction has to approve it first/); await gp.unmount();
  const reviewer = await mount(clientOf(w, REVIEWER), 'checklist', 101); await reviewer.press('Approve Q4 2024 correction');
  assert.match(reviewer.text(), /Approved .* by Invented Reviewer/); await reviewer.unmount();
  await clientOf(w).issue(FUND, 101, digest);
  const m = await mount(clientOf(w), 'corrections', 101);
  try {
    assert.match(m.text(), /Superseded · still readable.*Current · revised/); assert.match(m.text(), /NAV\$1,678,333\.83\$1,778,333\.83\+\$100,000\.00Dunlowe Freight\$333,333\.33\$433,333\.33/);
    assert.match(m.text(), /Called\$1,500,000\.00\$1,500,000\.00No change/); assert.match(m.text(), /Approved by the reviewer · Q4 2024 correctionInvented Reviewer/);
  } finally { await m.unmount(); }
});

test('the LP reads both versions of its own statement, and no owner, history or fund total', async () => {
  const w = await correctedWorld(); await closeAndIssue(w, 101, true); const api = clientOf(w, LP_A);
  const m = await mountContracts(React.createElement(MyCloseStatements, { load: api.myStatements }), '/spinout-lab/investor-workspace');
  try {
    await settled();
    const text = m.text();
    assert.match(text, /Q4 2024 correction.*Current.*Q4 2024.*Superseded/); assert.match(text, /NAV share at 31 Dec 2024\$1,007,000\.30\$1,067,000\.30\+\$60,000\.00/);
    assert.doesNotMatch(text, /Download|Approved|Invented Partner|Invented Reviewer|LP B|\$1,778,333\.83|\$1,678,333\.83|\$2,000,000|Preview as/);
  } finally { await m.unmount(); }
});

test('an LP provisional statement marks the held lines; an account with none sees nothing, and a failed read says Unavailable', async () => {
  const held = await prepare(world({ price: true }));
  const show = async (load) => { const m = await mountContracts(React.createElement(MyCloseStatements, { load }), '/x'); await settled(); const t = m.text(); await m.unmount(); return t; };
  const text = await show(clientOf(held, LP_A).myStatements);
  assert.match(text, /Provisional: this may change before Q4 2024 is issued\. 1 position in the fund has no price at 31 Dec 2024, so your NAV share and TVPI are held\. A held figure is not zero\./);
  assert.match(text, /Held amount · your share\$150,000\.00/); assert.match(text, /TVPI‖?Held · needs NAV/); assert.doesNotMatch(text, /Cindermoor/);
  assert.equal(await show(async () => ({ statements: [] })), '');
  assert.match(await show(async () => { throw new Error('x'); }), /Unavailable.*Your period statements could not be read/);
  assert.equal(await show(async () => { throw Object.assign(new Error('x'), { status: 403 }); }), '');
});

test('a line the checklist holds reads Held on the LP statement, with no figure and no wrong reason', async () => {
  // `‖` is where the mounted text wraps a tag; the words are what is asserted.
  const show = async (w) => { const m = await mountContracts(React.createElement(MyCloseStatements, { load: clientOf(w, LP_A).myStatements }), '/x'); await settled(); const t = m.text().replaceAll('‖', ''); await m.unmount(); return t; };
  const undated = await prepare(world());
  undated.db.exec("INSERT INTO fund_distributions (id, fund_id, lp_id, amount_cents, distribution_type, status, distributed_at, created_at) VALUES (900, 10, 30, 9000000, 'exit_proceeds', 'paid', NULL, '2024-12-01 00:00:00')");
  const paid = await show(undated);
  assert.match(paid, /not issued · figures held/); assert.match(paid, /The lines marked Held are waiting on the fund team’s reconciliation\. A held figure is not zero\./);
  assert.match(paid, /Distributed to 31 Dec 2024Held · not reconciled/); assert.match(paid, /TVPIHeldDPIHeld/); assert.match(paid, /NAV share\$1,007,000\.30/);
  assert.doesNotMatch(paid, /270,000|0\.3000|1\.4189|nothing called|no price/);

  const differs = async (kind) => { const w = await prepare(world()); const last = w.db.prepare('SELECT MAX(id) AS id FROM fund_close_records WHERE fund_id = ? AND kind = ?').get(FUND, kind).id;
    assert.equal((await w.request(`/${FUND}/records`, GP, 'POST', { uid: `other-${kind}`, entity_id: FUND, period_end: END, kind, value: 1, currency: 'USD', source: 'Invented working', supersedes_id: last })).status, 201); return show(w); };
  assert.match(await differs('calls_issued'), /Called to 31 Dec 2024Held · not reconciledUncalled · Commitment − CalledHeld · not reconciledDistributed to 31 Dec 2024\$270,000\.00/);
  assert.match(await differs('fees'), /Management fee for the period · your shareHeldthe fund team has not reconciled this figure yet\./);
  const nav = await differs('nav');
  assert.match(nav, /NAV shareHeldthe fund team has not reconciled this figure yet\./); assert.match(nav, /TVPIHeld · needs NAV/); assert.doesNotMatch(nav, /Held amount|no price|priced positions/);

  const euro = await prepare(world()); euro.db.exec(`UPDATE portfolio_positions SET currency = 'EUR' WHERE id = ${POS.dunlowe}`);
  const foreign = await show(euro);
  assert.match(foreign, /Held amount · your shareHelda position is recorded in EUR, and this statement is in USD\. ?Held · another currency/);
  assert.doesNotMatch(foreign, /missing price|no price|until the price|\$0\.00/);
});

test('a fund that is not a rehearsal says so, a failed read shows no figure, and an LP on a GP tab is pointed at its own statements', async () => {
  const plain = await mount({ checklist: async () => ({ rehearsal: false }) }); assert.match(plain.text(), /This fund is not marked, so its reports are drafted and issued from the Letter tab, as before/); await plain.unmount();
  const down = await mount({ checklist: async () => { throw Object.assign(new Error('x'), { status: 503 }); } }); assert.match(down.text(), /Unavailable/); assert.doesNotMatch(down.text(), /\d/); await down.unmount();
  const refused = await mount({ checklist: async () => { throw Object.assign(new Error('x'), { status: 403 }); } }); assert.match(refused.text(), /Refused.*Open your own statements in Reports/); assert.doesNotMatch(refused.text(), /Unavailable/); await refused.unmount();
  const lp = await mountContracts(React.createElement(FundReportPeriodPage, { reading: { loading: false, data: null, error: { status: 404 }, reload() {} } }), '/funds/10/reporting/100?tab=checklist');
  await settled(); assert.match(lp.text(), /Open your own statements in Reports/); assert.doesNotMatch(lp.text(), /Close checklist/); await lp.unmount();
});

test('the model keeps currencies apart and never reads a missing figure as zero', () => {
  assert.equal(money(null, 'USD'), null); assert.equal(money(5, 'EUR'), '€0.05'); assert.equal(money(1235, 'JPY'), '¥1,235'); assert.equal(signedMoney(-116_822, 'USD'), '−$1,168.22'); assert.equal(signedMoney(0, 'USD'), 'No change');
  assert.deepEqual(stopsOf({ holds: ['units'] }), ['Share counts', 'Closing the period', 'Issuing LP statements']);
  assert.match(holdSentence({ kind: 'unknown_reserve', subject: null }, END), /no reserve of zero either/);
  const c = { frozen: false, holds: [], close: { closed_at: '2026-01-01', approved_at: null }, records_changed: false, period: { corrects_period_id: 1 } };
  assert.match(issueBlocked(c), /has to approve it first/); assert.equal(issueBlocked({ ...c, period: { corrects_period_id: null } }), null); assert.match(issueBlocked({ ...c, records_changed: true }), /Close it again/);
  assert.equal(closeBlocked({ ...c, records_changed: true }), null);
  // A correction on another fund never pairs with this one's statement.
  const v = (period_id, corrects_period_id, fund) => ({ period_id, corrects_period_id, statement: { fund: { id: fund } } });
  assert.equal(versionPair([v(2, 1, 10), v(1, null, 11)]), null); assert.ok(versionPair([v(2, 1, 10), v(1, null, 10)]));
});
