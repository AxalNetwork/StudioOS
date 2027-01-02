/**
 * #10615 part 5 (D10615, HQA-12 to HQA-18): the Follow-up answers list and one account's page, rendered from reads
 * whose shape `cloudflare-worker/test/follow_up_answers_10615.test.ts` covers. The browser flow is
 * `tests/visual/follow_up_answers_10615.spec.mjs`. Every person, venture and count is invented.
 *
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/follow_up_answers_10615.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { FollowUpList, FollowUpsWait, failureOf } from '../src/pages/hq/FollowUps.jsx';
import { OneAccount } from '../src/pages/hq/FollowUpAccount.jsx';
import FollowUpAnswer from '../src/pages/hq/FollowUpAnswer.jsx';
import { AcceptedWorkBody } from '../src/pages/hq/AcceptedWork.jsx';
import { placeOf } from '../src/pages/hq/acceptedWorkModel.js';
import { countsLine, followUpCoverage, inView, totals, viewOf } from '../src/pages/hq/followUpsModel.js';
import { hqAcceptedWorkApi } from '../src/lib/api/hqAcceptedWork.js';
import { list, one, WAITING } from './_followUps_10615.mjs';
import { accepted } from './_acceptedWork_10615.mjs';

const noop = () => {};
const html = (el) => renderToStaticMarkup(h(MemoryRouter, null, el));
const text = (el) => html(el).replace(/<[^>]+>/g, ' ').replace(/&#x27;|&rsquo;/g, "'").replace(/&amp;/g, '&').replace(/\s+/g, ' ');
const listed = (view, data = list(), over = {}) => text(h(FollowUpList, { data, view, phone: false, onSaved: noop, onView: noop, ...over }));

test('To answer holds no answer and Unknown; Answered holds yes and no; the rest wait for day 14', () => {
  assert.deepEqual(totals(list().cohorts), { open: 3, answered: 1, early: 1 });
  const t = listed('open');
  assert.match(t, /To answer · 3 Answered · 1 Before day 14 · 1/);
  assert.match(t, /Week of 23 Nov 2026 window closes 5 Jan 2027 1 of 3 answered/);
  assert.match(t, /Sample founder 1 Sample venture 1 8 Dec 2026 2 packets sent, latest 11 Dec 2026 Not recorded/);
  assert.match(t, /Sample founder 2 Not recorded .* No packet sent \? Unknown 10 Dec 2026 · Second operator/);
  assert.doesNotMatch(t, /Sample founder [34]/);
  assert.match(listed('answered'), /Sample founder 3 Sample venture 3 10 Dec 2026 1 packet sent, 12 Dec 2026 ✓ Yes 13 Dec 2026 · you Change answer/);
  const early = listed('early');
  assert.match(early, /Week of 7 Dec 2026 no account has reached day 14 .* Sample founder 4 .* 22 Dec 2026 Not there yet .* Follow-up starts on 22 Dec 2026/);
  assert.doesNotMatch(early, /Save|0 of 0/);
});

test('a saved row stays under To answer until the view changes', () => {
  const [, c] = list().cohorts;
  assert.equal(inView(c.accounts[2], 'open'), false);
  assert.equal(inView(c.accounts[2], 'open', new Set([3])), true);
  assert.equal(inView(WAITING, 'open', new Set([4])), false);
});

test('a closed window still takes an answer, and says how it counts', () => {
  assert.match(listed('open'), /Week of 26 Oct 2026 window closed 9 Dec 2026 .* This window closed on 9 Dec 2026\. An answer is still taken\. It counts from the next snapshot and is listed as a correction/);
  assert.equal((listed('open').match(/This window closed/g) || []).length, 1);
});

test('nothing left, nobody to ask yet and nobody at all are three different sentences', () => {
  const done = list(); done.cohorts = [{ ...done.cohorts[1], accounts: [done.cohorts[1].accounts[2]] }];
  assert.match(listed('open', done), /Nothing left to answer Every account past day 14 has a yes or a no/);
  assert.match(listed('answered', done), /✓ Complete · 1 of 1 answered/);
  assert.match(listed('early', done), /No account is waiting for day 14/);
  const early = list(); early.cohorts = [early.cohorts[0]];
  assert.match(listed('open', early), /Nobody to ask yet\. The first account reaches day 14 on 22 Dec 2026/);
  assert.match(listed('answered', early), /No account has a yes or a no yet/);
  assert.match(listed('open', list({ cohorts: [] })), /Nobody to ask yet\. No founder has sent a packet/);
});

test('Save says why it is not ready, and a support session draws no control', () => {
  const [, c] = list().cohorts;
  const draw = (account, over) => html(h(FollowUpAnswer, { account, canRecord: true, nextSnapshot: '2026-12-21', onSaved: noop, ...over }));
  const fresh = draw(c.accounts[0]);
  assert.match(fresh, /<legend[^>]*>Did Sample founder 1 come back\?/);
  assert.match(fresh, /aria-disabled="true"/);
  assert.match(fresh, /Choose an answer first/);
  assert.doesNotMatch(fresh, /checked/);
  assert.match(draw(c.accounts[2], { folded: true }), /aria-label="Change answer for Sample founder 3"/);
  const support = listed('open', list({ can_record: false }));
  assert.match(support, /You are in a support session, so nothing can be recorded/);
  assert.doesNotMatch(support, /Save/);
});

test('loading, refused, unreadable and missing are told apart', () => {
  const wait = (state, tries = 1) => text(h(FollowUpsWait, { state, tries, onRetry: noop }));
  assert.match(wait({ kind: 'loading' }), /Reading the accounts/);
  assert.match(wait({ kind: 'refused' }), /Only a Super Admin can open this page, and no account is named to other admins/);
  assert.match(wait({ kind: 'failed' }, 2), /The accounts could not be read\. This does not mean there are none\. Recorded answers are safe\. Still unreadable after 2 tries/);
  assert.deepEqual([403, 404, 503, undefined].map((status) => failureOf({ status }).kind), ['refused', 'missing', 'failed', 'failed']);
});

test('one account: its record, every answer and the snapshots each counts in', () => {
  const t = text(h(OneAccount, { data: one(), onSaved: noop }));
  assert.match(t, /Did they come back\? ✕ No Recorded 15 Dec 2026 by you\. Change answer/);
  assert.match(t, /First request 24 Nov 2026 Reached day 14 8 Dec 2026 Packets sent since day 14 2 Latest packet sent 11 Dec 2026/);
  assert.match(t, /3 recorded · none can be edited or removed/);
  assert.match(t, /✕ No 15 Dec 2026 you From snapshot 21 Dec 2026, the next one \? Unknown 9 Dec 2026 an account that was deleted Snapshot 14 Dec 2026 ✓ Yes 8 Dec 2026 Second operator No weekly snapshot counts it/);
  assert.match(t, /Ask Eadwyn for a draft question Eadwyn drafts; you send\./);
  assert.match(t, /If the account is deleted, its answers go with it/);
  const early = text(h(OneAccount, { data: one({ account: WAITING, answers: [] }), onSaved: noop }));
  assert.match(early, /Follow-up starts 14 days after the first request: 22 Dec 2026/);
  assert.match(early, /No answer is recorded yet/);
  assert.doesNotMatch(early, /Save|Ask Eadwyn|Packets sent since/);
  assert.doesNotMatch(text(h(OneAccount, { data: one({ can_record: false }), onSaved: noop })), /Ask Eadwyn|Change answer/);
  const spans = (first, last) => countsLine({ counts: { first, last } }, '2026-12-21');
  assert.deepEqual([spans('2026-12-07', '2026-12-14'), spans('2026-12-14', null)], ['Snapshots 7 Dec 2026 to 14 Dec 2026', 'Every snapshot from 14 Dec 2026']);
});

test('the rail reads back counts and no name; an unknown view opens To answer', () => {
  assert.deepEqual(followUpCoverage(list().cohorts), ['Week of 23 Nov 2026: 1 of 3 accounts answered', 'Week of 26 Oct 2026: 0 of 1 account answered']);
  assert.deepEqual(['', 'show=answered', 'show=zzz'].map((s) => viewOf(new URLSearchParams(s))), ['open', 'answered', 'open']);
});

test('Accepted work opens the page with the number to answer, and no number when there is none or it is unread', () => {
  const tab = (toAnswer) => text(h(AcceptedWorkBody, { state: { kind: 'ready', read: accepted(), toAnswer }, place: placeOf(new URLSearchParams()), tries: 1, onRetry: noop, onPick: noop }));
  assert.match(tab(3), /Record answers · 3 to answer/);
  for (const n of [0, null]) { assert.match(tab(n), /Follow-up answers/); assert.doesNotMatch(tab(n), /to answer/); }
});

test('the client asks for the four addresses the Worker serves', async (t) => {
  const asked = [];
  const had = globalThis.localStorage;
  globalThis.localStorage = { getItem: () => null, setItem: noop, removeItem: noop };
  t.after(() => { globalThis.localStorage = had; });
  t.mock.method(globalThis, 'fetch', async (url, init) => { asked.push([init?.method || 'GET', String(url).replace(/^.*\/api/, ''), init?.body ?? null]); return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } }); });
  await hqAcceptedWorkApi.followUps();
  await hqAcceptedWorkApi.followUp('7/x');
  await hqAcceptedWorkApi.recordFollowUp({ account_user_id: 7, answer: 'no' });
  await hqAcceptedWorkApi.draftFollowUp(7, { estimate: true });
  await hqAcceptedWorkApi.draftFollowUp(7, {});
  const at = '/admin/hq/analytics/follow-ups';
  assert.deepEqual(asked, [['GET', at, null], ['GET', `${at}/7%2Fx`, null], ['POST', at, '{"account_user_id":7,"answer":"no"}'], ['POST', `${at}/7/draft`, '{"estimate":true}'], ['POST', `${at}/7/draft`, '{}']]);
});

test('both addresses are HQ pages behind the admin guard', () => {
  const routes = readFileSync(new URL('../src/routes/hqFollowUps.jsx', import.meta.url), 'utf8');
  assert.equal((routes.match(/guard\(\['admin'\], hqOnly\(/g) || []).length, 2);
});
