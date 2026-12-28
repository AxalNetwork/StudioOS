// #4622 (Studio audit 4/5): the investor Studio's two record reads are independent. The real hook is mounted
// with deferred responses; a probe component exposes what the page would draw from it.
//   · both reads start together and each lands when it settles, not when the other has;
//   · one source failing keeps the other's answer on the page, and a retry asks again only for the failed one;
//   · a calendar that answered incompletely is retried too (it has no entry in `failures`);
//   · a read a newer one has superseded is dropped;
//   · an admin previewing reads nothing and is withheld.
// D11055 (#11055): the first load and a refresh are ONE request for all nine (`sourcesClient`), each answer landing as
// it arrives; a retry asks the failed source's own route. `t.first[key]` answers a source of the first request.
import test from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { h, mountForm } from './_form_d695.mjs';
import { useInvestorSources } from '../src/pages/investor/useInvestorSources.js';

const deferred = () => { let resolve; let reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };

function setup(props = {}) {
  // D6129 (#6129): the inbox count, founder updates and the deal flow (Thesis fit's first read) joined them.
  const calls = { portfolio: [], events: [], fund: [], notices: [], trust: [], booklet: [], inbox: [], updates: [], deals: [] };
  const read = (key) => (...args) => { const d = { ...deferred(), args }; calls[key].push(d); return d.promise; };
  const client = {
    positionsAnalytics: read('portfolio'),
    listCalendarEvents: read('events'),
    fundsLpPortal: read('fund'),
    trustMe: read('trust'),
    notificationsUnreadCount: read('inbox'),
    portfolioUpdatesLatest: read('updates'),
  };
  const noticesClient = { mine: read('notices') };
  const bookletClient = { mine: read('booklet') };
  const flowClient = { flow: read('deals') };
  const fitCalls = [];
  const fitClient = { fit: (ids) => { fitCalls.push(ids); return Promise.resolve({ items: [] }); } };
  const together = [];
  const sourcesClient = { read: (onSource, { signal } = {}) => { const d = { ...deferred(), onSource, signal }; together.push(d); return d.promise; } };
  const first = Object.fromEntries(Object.keys(calls).map((key) => [key, {
    resolve: (value, n = 0) => together[n].onSource(key, null, value), reject: (error, n = 0) => together[n].onSource(key, error),
  }]));
  const seen = { current: null };
  const Probe = (p) => { seen.current = useInvestorSources({ client, noticesClient, bookletClient, flowClient, fitClient, sourcesClient, ...p }); return null; };
  return { calls, fitCalls, together, first, seen, mount: () => mountForm(h(Probe, props)) };
}
const settle = async (m) => { await m.flush(); await m.flush(); };
const act2 = async (m, fn) => { await act(async () => { fn(); }); await settle(m); };

test('both reads start together, and each is on the page the moment it settles', async () => {
  const t = setup();
  const m = await t.mount(); await settle(m);
  assert.equal(t.together.length, 1, 'one request asks for all of them');
  assert.ok(Object.values(t.calls).every((calls) => calls.length === 0), 'and no source is asked on its own');
  assert.deepEqual(t.seen.current.records, Object.fromEntries(Object.keys(t.calls).map(key => [key, undefined])));
  await act2(m, () => t.first.portfolio.resolve({ total: 3 }));
  assert.deepEqual(t.seen.current.records, { ...Object.fromEntries(Object.keys(t.calls).map(key => [key, undefined])), portfolio: { total: 3 } }, 'the portfolio is drawn while the other sources are still loading');
  await act2(m, () => t.first.events.resolve([{ id: 1 }]));
  assert.deepEqual(t.seen.current.records.events, [{ id: 1 }]);
  await m.unmount();
});

test('a failed source keeps the other\'s answer, and retry asks again only for the failed one', async () => {
  const t = setup();
  const m = await t.mount(); await settle(m);
  await act2(m, () => t.first.portfolio.resolve({ total: 3 }));
  await act2(m, () => t.first.events.reject(new Error('calendar down')));
  assert.equal(t.seen.current.failures.events, 'calendar down');
  assert.deepEqual(t.seen.current.records.portfolio, { total: 3 }, 'a failed calendar did not blank the portfolio');
  assert.equal(t.seen.current.failures.portfolio, undefined);
  await act2(m, () => t.seen.current.retryFailed());
  assert.equal(t.together.length, 1, 'the nine were not asked again');
  assert.equal(t.calls.portfolio.length, 0, 'the portfolio was not asked again');
  assert.equal(t.calls.events.length, 1, 'the calendar was, by its own read');
  assert.equal(t.seen.current.failures.events, undefined, 'the retry clears the failure while it loads');
  assert.equal(t.seen.current.records.events, undefined);
  assert.deepEqual(t.seen.current.records.portfolio, { total: 3 });
  await act2(m, () => t.calls.events[0].resolve([]));
  assert.deepEqual(t.seen.current.records.events, []);
  await m.unmount();
});

test('a calendar that answered incompletely is retried too, and nothing else is', async () => {
  const t = setup();
  const m = await t.mount(); await settle(m);
  await act2(m, () => { t.first.portfolio.resolve({}); t.first.events.resolve({ sources: [{ ok: false }] }); });
  assert.deepEqual(t.seen.current.failures, {}, 'a partial answer is not a failure');
  await act2(m, () => t.seen.current.retryFailed(false));
  assert.deepEqual([t.calls.portfolio.length, t.calls.events.length], [0, 0], 'nothing failed, so nothing is asked');
  await act2(m, () => t.seen.current.retryFailed(true));
  assert.deepEqual([t.calls.portfolio.length, t.calls.events.length], [0, 1], 'a partial calendar is asked again, the portfolio is not');
  await m.unmount();
});

test('a read that a newer one has superseded is dropped', async () => {
  const t = setup();
  const m = await t.mount(); await settle(m);
  await act2(m, () => t.seen.current.read('portfolio'));
  assert.equal(t.calls.portfolio.length, 1);
  await act2(m, () => t.calls.portfolio[0].resolve({ total: 'new' }));
  await act2(m, () => t.first.portfolio.resolve({ total: 'old' }));
  assert.deepEqual(t.seen.current.records.portfolio, { total: 'new' }, 'the older answer did not overwrite the newer one');
  await m.unmount();
});

test('an admin previewing reads nothing, and is withheld; refresh asks for both again', async () => {
  const t = setup({ previewing: true });
  const m = await t.mount(); await settle(m);
  assert.ok(Object.values(t.calls).every(calls => calls.length === 0));
  assert.equal(t.together.length, 0);
  assert.deepEqual(t.seen.current.records, Object.fromEntries(Object.keys(t.calls).map(key => [key, null])));
  await m.unmount();
  const live = setup();
  const m2 = await live.mount(); await settle(m2);
  await act2(m2, () => live.seen.current.readAll());
  assert.equal(live.together.length, 2, 'refresh asks again for every source, in one request');
  assert.ok(Object.values(live.calls).every(calls => calls.length === 0));
  await m2.unmount();
});


test('fund and booklet settle independently and only the failed notice is retried', async () => {
  const t = setup();
  const m = await t.mount(); await settle(m);
  assert.equal(t.together.length, 1);
  await act2(m, () => {
    t.first.fund.resolve({ lp_holdings: [] });
    t.first.notices.reject(new Error('notices unavailable'));
    t.first.booklet.reject(Object.assign(new Error('not found'), { status: 404 }));
  });
  assert.deepEqual(t.seen.current.records.fund, { lp_holdings: [] });
  assert.equal(t.seen.current.records.booklet, null);
  assert.equal(t.seen.current.records.trust, undefined);
  assert.deepEqual(t.seen.current.failures, { notices: 'notices unavailable' });
  await act2(m, () => t.seen.current.retryFailed());
  for (const [key, calls] of Object.entries(t.calls)) assert.equal(calls.length, key === 'notices' ? 1 : 0);
  await m.unmount();
});

test('D6129: Thesis fit reads the flow, then the fit of its first six live deals only; a passed deal is not asked', async () => {
  const t = setup();
  const m = await t.mount(); await settle(m);
  await act2(m, () => { t.seen.current.read('deals'); });
  const items = [{ deal_id: 1, stage: 'passed' }, ...[2, 3, 4, 5, 6, 7, 8].map((id) => ({ deal_id: id, stage: 'screening' }))];
  await act2(m, () => t.calls.deals[0].resolve({ items }));
  assert.deepEqual(t.fitCalls, [[2, 3, 4, 5, 6, 7]]);
  assert.deepEqual(t.seen.current.records.deals, { flow: { items }, fit: { items: [] } });
  await m.unmount();
  const none = setup();
  const m2 = await none.mount(); await settle(m2);
  await act2(m2, () => { none.seen.current.read('deals'); });
  await act2(m2, () => none.calls.deals[0].resolve({ items: [{ deal_id: 1, stage: 'passed' }] }));
  assert.deepEqual(none.fitCalls, [], 'no live deal: the fit read is not asked');
  assert.deepEqual(none.seen.current.records.deals.fit, { items: [] });
  await m2.unmount();
});

test('D11055: the request failing fails only what had not answered; an ended session goes through one own read', async () => {
  const t = setup();
  const m = await t.mount(); await settle(m);
  await act2(m, () => { t.first.portfolio.resolve({ total: 3 }); t.together[0].reject(new Error('connection lost')); });
  assert.deepEqual(t.seen.current.records.portfolio, { total: 3 }, 'what had arrived stays');
  assert.deepEqual(t.seen.current.failures, Object.fromEntries(Object.keys(t.calls).filter((k) => k !== 'portfolio').map((k) => [k, 'connection lost'])));
  assert.ok(Object.values(t.calls).every((calls) => calls.length === 0), 'and nothing is asked again by itself');
  await m.unmount();
  const ended = setup();
  const m2 = await ended.mount(); await settle(m2);
  await act2(m2, () => ended.together[0].reject(Object.assign(new Error('Unauthorized'), { status: 401 })));
  assert.equal(Object.values(ended.calls).flat().length, 1, 'one own read, which takes the member to sign in');
  await m2.unmount();
});

test('D11055: an answer that ends early fails the sources it left out; leaving the page stops the request', async () => {
  const t = setup();
  const m = await t.mount(); await settle(m);
  await act2(m, () => { t.first.inbox.resolve({ count: 0 }); t.together[0].resolve(); });
  assert.equal(t.seen.current.failures.events, 'Source unavailable');
  assert.equal(t.seen.current.failures.inbox, undefined);
  assert.equal(t.together[0].signal.aborted, false);
  await m.unmount();
  assert.equal(t.together[0].signal.aborted, true);
});

test('D11055: a plan\'s refusal is drawn as a failure of its section, and is not reported as a client error', async (t) => {
  const reported = [];
  const previous = console.error;
  console.error = (_format, scope) => { reported.push(scope); };
  t.after(() => { console.error = previous; });
  const s = setup();
  const m = await s.mount(); await settle(m);
  await act2(m, () => {
    s.first.deals.reject(Object.assign(new Error('Needs Professional'), { status: 402 }));
    s.first.updates.reject(Object.assign(new Error('down'), { status: 503 }));
  });
  assert.deepEqual(s.seen.current.failures, { deals: 'Needs Professional', updates: 'down' });
  assert.deepEqual(reported.filter((scope) => String(scope).startsWith('InvestorStudio:')), ['InvestorStudio:updates']);
  await m.unmount();
});
