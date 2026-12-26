// D5580 part 9 (#5580): the read-only #5618 lease adapter. Synthetic answers only; no request leaves the process.
import test from 'node:test';
import assert from 'node:assert/strict';
import { holderSlot, joinLeases, leaseConfig, leaseOf, MAX_LEASE_ISSUES, parseLeases, readLeases } from './leaseRead.mjs';
import { deriveIntents, recommend, workInFlightText } from './workIntent.mjs';

const AT = Date.parse('2026-11-14T12:00:00Z'), HOUR = 3600000;
const URL_OK = 'https://merge-control.example', TOKEN = 'fixture-read-token';
const row = (issue, counter, lease = null) => ({ issue, counter, lease });
const live = (holder, fence, ms = HOUR) => ({ holder, fence, expiresAt: AT + ms });
const answer = (...claims) => ({ at: AT, claims });
/** A fetch double that records each call and answers once. */
const fake = (body, status = 200) => {
  const calls = [];
  return { calls, fetchImpl: async (url, init) => { calls.push({ url, init }); return { status, text: async () => typeof body === 'string' ? body : JSON.stringify(body) }; } };
};
const intents = (...issues) => deriveIntents({ now: AT, records: issues.map(issue => ({ issue, issueRow: { number: issue, state: 'open', labels: [{ name: 'state:in-progress' }, { name: 'slot:S14' }] } })) }).intents;
const asReport = (list, leases) => ({ status: 'read', partial: false, intents: recommend(list, {}), refused: [], notes: [], leases });

test('not configured: no address or no token makes no request, and the reason names what is missing', async () => {
  for (const [settings, reason] of [
    [{}, /^MERGE_CONTROL_URL and MERGE_CONTROL_LEASE_READ_TOKEN not set, so Merge Control was not asked$/],
    [{ url: URL_OK, token: '' }, /^MERGE_CONTROL_LEASE_READ_TOKEN not set/],
    [{ url: '', token: TOKEN }, /^MERGE_CONTROL_URL not set/],
  ]) {
    const f = fake(answer(row(1, 0)));
    const got = await readLeases([1], { ...settings, fetchImpl: f.fetchImpl });
    assert.equal(got.status, 'not configured');
    assert.match(got.reason, reason);
    assert.equal(f.calls.length, 0);
  }
});

test('the token goes only to a bare https origin', () => {
  assert.deepEqual(leaseConfig({ url: `${URL_OK}/`, token: TOKEN }), { ok: true, origin: URL_OK });
  for (const url of ['http://merge-control.example', 'https://user@merge-control.example', 'https://:pw@merge-control.example', `${URL_OK}/x`, `${URL_OK}/?a=1`, `${URL_OK}/#a`, 'nonsense']) {
    const got = leaseConfig({ url, token: TOKEN });
    assert.equal(got.ok, false, url);
    assert.doesNotMatch(got.reason, /example|nonsense/, 'the reason never repeats the address');
  }
});

test('one read-only GET asks for each claimed issue once and refuses redirects', async () => {
  const f = fake(answer(row(7, 0), row(9, 0)));
  const got = await readLeases([7, 9, 7, 0, 1.5], { url: URL_OK, token: TOKEN, fetchImpl: f.fetchImpl });
  assert.equal(got.status, 'read');
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].url, `${URL_OK}/claims?issues=7,9`);
  assert.deepEqual([f.calls[0].init.method, f.calls[0].init.redirect, f.calls[0].init.headers.authorization, f.calls[0].init.body], ['GET', 'error', `Bearer ${TOKEN}`, undefined]);
  const none = fake(answer());
  assert.equal((await readLeases([], { url: URL_OK, token: TOKEN, fetchImpl: none.fetchImpl })).status, 'not read');
  assert.equal(none.calls.length, 0);
});

test('unreadable: a refusal, a failure and an unknown shape each say so, without the address, token or body', async () => {
  const read = f => readLeases([7], { url: URL_OK, token: TOKEN, fetchImpl: f.fetchImpl });
  assert.deepEqual(await read(fake('no', 401)), { status: 'unreadable', reason: 'Merge Control refused the lease read token' });
  assert.deepEqual(await read(fake('no', 503)), { status: 'unreadable', reason: 'Merge Control answered HTTP 503' });
  assert.deepEqual(await read({ fetchImpl: async () => { throw new Error(`${URL_OK} ${TOKEN}`); } }), { status: 'unreadable', reason: 'Merge Control did not answer' });
  const shape = { status: 'unreadable', reason: 'Merge Control answered in a shape the scan does not know' };
  assert.deepEqual(await read(fake('<html>')), shape);
  assert.deepEqual(await read(fake('null')), shape);
  assert.deepEqual(await read(fake(JSON.stringify(answer(row(7, 0))) + ' '.repeat(70000))), shape);
});

test('an answer counts only when it covers exactly the issues asked, with whole rows', () => {
  assert.ok(parseLeases(answer(row(7, 0)), [7]));
  assert.ok(parseLeases(answer(row(7, 3, live('S14', 3))), [7]));
  for (const [name, body] of Object.entries({
    'missing issue': answer(), 'other issue': answer(row(8, 0)), 'extra issue': answer(row(7, 0), row(8, 0)), 'twice': answer(row(7, 0), row(7, 1)),
    'no clock': { claims: [row(7, 0)] }, 'no lease field': answer({ issue: 7, counter: 0 }), 'fence behind the counter': answer(row(7, 4, live('S14', 3))),
    'fence zero': answer(row(7, 0, live('S14', 0))), 'no expiry': answer(row(7, 3, { holder: 'S14', fence: 3 })), 'no holder': answer(row(7, 3, { ...live('', 3) })),
    'expiry out of range': answer(row(7, 3, { holder: 'S14', fence: 3, expiresAt: 9e15 })), 'negative counter': answer(row(7, -1)),
  })) assert.equal(parseLeases(body, [7]), null, name);
});

test('none, expired, held and fenced are distinct, judged on Merge Control\'s clock', () => {
  const of = (r, slot = 'S14') => leaseOf(r, slot, AT);
  assert.deepEqual(of(row(7, 0)), { status: 'none', reason: 'no lease was ever taken on this issue', lastFence: null });
  assert.deepEqual(of(row(7, 4)), { status: 'none', reason: 'released; the last fence was 4', lastFence: 4 });
  assert.deepEqual(of(row(7, 3, live('S14/agent', 3))), { status: 'held', reason: 'S14 holds the live lease', fence: 3, expiresAt: '2026-11-14T13:00:00.000Z', holderSlot: 'S14' });
  assert.deepEqual(of(row(7, 3, live('S07/agent', 3))), { status: 'fenced', reason: 'S07 holds the live lease, so S14 is fenced out', fence: 3, expiresAt: '2026-11-14T13:00:00.000Z', holderSlot: 'S07' });
  assert.equal(of(row(7, 3, live('S14', 3, 0))).status, 'expired', 'expired from the instant of expiry, as D5618 decides it');
  assert.equal(of(row(7, 3, live('S14', 3, 1))).status, 'held');
  assert.equal(of(row(7, 3, live('S07', 3, -1))).status, 'expired', 'an expired lease fences nobody out');
  const unnamed = of(row(7, 3, live('someone@example.invalid', 3)));
  assert.deepEqual([unnamed.status, unnamed.holderSlot], ['held', null]);
  assert.match(unnamed.reason, /names no slot, so it was not compared/);
  assert.doesNotMatch(JSON.stringify(unnamed), /someone/, 'the raw holder is never copied');
});

test('holderSlot reads a leading slot and nothing that only looks like one', () => {
  assert.deepEqual(['S14', 's7 agent', 'slot:S14/agent', 'S14:x', 'ChatGPTPro/x'].map(holderSlot), ['S14', 'S07', 'S14', 'S14', 'chatgptpro']);
  assert.deepEqual(['session-39', 'S14x', 'agent S14', 'S14@example.invalid', 'S00', '', null].map(holderSlot), Array(7).fill(null));
});

test('joining: a fenced claim is told to wait; every other state leaves the advice alone', () => {
  const list = intents(7, 8, 9, 10);
  const leases = joinLeases(list, { status: 'read', ...parseLeases(answer(row(7, 2, live('S07', 2)), row(8, 1, live('S14', 1)), row(9, 1, live('S07', 1, -1)), row(10, 0)), [7, 8, 9, 10]) });
  assert.deepEqual(leases, { status: 'read', reason: null, at: '2026-11-14T12:00:00.000Z' });
  recommend(list, {});
  assert.deepEqual(list.map(i => [i.issue, i.lease.status, i.recommendation.action]), [[7, 'fenced', 'wait'], [8, 'held', 'proceed'], [9, 'expired', 'proceed'], [10, 'none', 'proceed']]);
  assert.deepEqual(list[0].recommendation.reasons, [{ action: 'wait', with: 'S07', rule: 'holds the live #5618 lease (fence 2)', path: null }]);
  const text = workInFlightText(asReport(list, leases));
  assert.match(text, /- #7 .* · lease fenced \(S07 holds the live lease, so S14 is fenced out; fence 2, expires 2026-11-14T13:00:00\.000Z\) → \*\*wait\*\*/);
  assert.match(text, /nothing is blocked\. #5618 leases read at 2026-11-14T12:00:00\.000Z\.$/);
});

test('not configured and unreadable leave every recommendation as it was, and the section says which', () => {
  const before = recommend(intents(7), {}).map(i => i.recommendation);
  for (const status of ['not configured', 'unreadable']) {
    const list = intents(7);
    const leases = joinLeases(list, { status, reason: 'because <b>' });
    assert.deepEqual(list[0].lease, { status, reason: 'because <b>' });
    assert.deepEqual(recommend(list, {}).map(i => i.recommendation), before);
    const text = workInFlightText(asReport(list, leases));
    assert.match(text, new RegExp(`#5618 leases ${status}: because &lt;b&gt;\\.$`));
    assert.doesNotMatch(text, /· lease /);
  }
});

test('an issue past the read\'s bound is not read, never none', async () => {
  const issues = Array.from({ length: MAX_LEASE_ISSUES + 1 }, (_, n) => n + 1);
  const f = fake(answer(...issues.slice(0, MAX_LEASE_ISSUES).map(n => row(n, 0))));
  const got = await readLeases(issues, { url: URL_OK, token: TOKEN, fetchImpl: f.fetchImpl });
  const list = intents(1, MAX_LEASE_ISSUES + 1);
  joinLeases(list, got);
  assert.deepEqual(list.map(i => i.lease.status), ['none', 'not read']);
});
