/**
 * #10615 (D10615, HQA-01 to HQA-11): HQ Analytics' Accepted work tab, rendered from a read whose shape the
 * Worker's own test holds (`cloudflare-worker/test/accepted_work_10615.test.ts`). The browser flow is `tests/visual/accepted_work_10615.spec.mjs`. Every count is made up.
 *
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/accepted_work_10615.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { AcceptedWorkBody } from '../src/pages/hq/AcceptedWork.jsx';
import { acceptedCoverage, hrefOf, placeOf, utcDay } from '../src/pages/hq/acceptedWorkModel.js';
import { hqAcceptedWorkApi } from '../src/lib/api/hqAcceptedWork.js';
import { accepted, followedUp, NEWER, OLDER } from './_acceptedWork_10615.mjs';

const noop = () => {};
const text = (state, search = '', tries = 1) => {
  const place = placeOf(new URLSearchParams(search));
  const html = renderToStaticMarkup(h(MemoryRouter, null, h(AcceptedWorkBody, { state, place, tries, onRetry: noop, onPick: noop })));
  return html.replace(/<[^>]+>/g, ' ').replace(/&#x27;|&rsquo;/g, "'").replace(/&amp;/g, '&').replace(/\s+/g, ' ');
};
const ready = (over) => ({ kind: 'ready', read: accepted(over) });

test('each measure shows its own denominator, and an immature window is not a zero', () => {
  const t = text(ready());
  assert.match(t, /Week of 23 Nov 2026 8 accounts · 1 excluded 9 accepted packets 2 resubmissions counted once · days 0 to 14/);
  assert.match(t, /First acceptance 4 of 8 accounts, days 0 to 7 Different packet 3 of 8 accounts, days 7 to 14 Verdict in 7 days 7 of 7 mature requests/);
  assert.match(t, /Different packet ∅ Not mature yet 0 of 8 accounts have reached day 14 · first on 22 Dec 2026/);
  assert.match(t, /days 0 to 14 so far/);
  assert.match(t, /3 accounts have not reached day 7 and 8 have not reached day 14\. An account that is not mature is left out/);
});

test('minutes, follow-up and purchases nobody recorded say so, with the reason, and never 0', () => {
  const t = text(ready());
  assert.match(t, /Median human review Not recorded Not recorded/);
  assert.match(t, /Machine time, median Not recorded Not recorded/);
  assert.match(t, /14 reviews have no minutes recorded, and no median counts them as zero/);
  assert.match(t, /Yes Not recorded Not recorded No Not recorded Not recorded Unknown Not recorded Not recorded Rate Not recorded Not recorded/);
  assert.match(t, /Purchase decisions Institutional buyers only: .* Not recorded · No record holds what an institutional buyer/);
  assert.match(t, /Reviews with rework 2 of 7 2 of 7/);
  assert.doesNotMatch(t, /0 min/);
});

test('with answers recorded, all three counts show and an incomplete follow-up withholds the rate', () => {
  const t = text(ready({ compared: [{ ...NEWER, continuation: followedUp(3, 1, 8) }, { ...OLDER, continuation: followedUp(3, 2, 5) }] }));
  assert.match(t, /Yes 3 3 No 1 2 Unknown 4 0 Rate ◐ Rate withheld 3 of 5/);
  assert.match(t, /Rate withheld for Week of 7 Dec 2026\. Follow-up is incomplete: 4 of 8 answered\. The window closes on 12 Jan 2027/);
  assert.doesNotMatch(t, /Rate withheld for Week of 23 Nov 2026/);
});

test('exclusions, maturity and revisions: reasons and counts, each against its snapshot', () => {
  const t = text(ready(), 'panel=exclusions');
  assert.match(t, /Days 0 to 7 5 of 8 mature next on 17 Dec 2026 8 of 8 mature/);
  assert.match(t, /Request to verdict, 7 days 6 of 9 requests 7 of 7 requests/);
  assert.match(t, /Withdrew before a first request No record names one\. Not recorded Not recorded/);
  assert.match(t, /Excluded in all 1 1/);
  assert.match(t, /10 Dec 2026 First acceptance, Week of 23 Nov 2026 AW1-2026-12-07 5 of 8 4 of 8 A verdict was reopened/);
  assert.match(text(ready({ revisions: [] }), 'panel=exclusions'), /None yet\. No acceptance, verdict, review or came-back figure of these cohorts has moved since a stored snapshot\. Exclusion counts are not checked\./);
});

test('one state at a time: loading, refused, unreadable, bad address, empty and stale', () => {
  assert.match(text({ kind: 'loading' }), /Reading the snapshot/);
  assert.match(text({ kind: 'refused' }), /Refused\. Only a Super Admin can open HQ Analytics/);
  const failed = text({ kind: 'failed', reason: 'The dated verdicts could not be read.' }, '', 2);
  assert.match(failed, /The verdicts could not be read\. This is not a claim that there are none\. Account activity still works\. Still unreadable after 2 tries\. The Worker's reason: The dated/);
  assert.doesNotMatch(text({ kind: 'failed' }), /Still unreadable|reason:/);
  assert.match(text({ kind: 'bad', reason: 'Choose one from its list.' }), /Choose one from its list\. Open the latest snapshot/);
  const young = { ...NEWER, first_acceptance: { ...NEWER.first_acceptance, numerator: 0, denominator: 0, immature: 8 } };
  const early = text(ready({ compared: [young] }));
  assert.match(early, /∅ No account in these cohorts has reached day 7 yet\. .* on 17 Dec 2026\. Nothing is shown as zero/);
  assert.doesNotMatch(early, /accepted packets/);
  const none = text(ready({ cohorts: [], compared: [], revisions: [] }));
  assert.match(none, /No founder has sent a packet for review yet/);
  const stale = text(ready({ snapshot: { ...accepted().snapshot, id: 'AW1-2026-12-10', stale: true } }));
  assert.match(stale, /Stale You are reading an earlier snapshot\. AW1-2026-12-15 is newer\. Open AW1-2026-12-15/);
});

test('the address keeps the cutoff, the pair and the detail, and the client asks for the same', async () => {
  const place = { cutoff: '2026-12-10', cohorts: ['2026-12-07', '2026-11-23'], panel: 'exclusions' };
  assert.deepEqual(placeOf(new URL(hrefOf(place), 'https://x.example').searchParams), place);
  assert.equal(placeOf(new URLSearchParams('panel=people')).panel, null);
  const was = [globalThis.fetch, globalThis.localStorage]; let asked;
  globalThis.localStorage = { getItem: () => null, setItem: noop, removeItem: noop };
  globalThis.fetch = async (url) => { asked = String(url); return new Response('{}', { headers: { 'Content-Type': 'application/json' } }); };
  try { await hqAcceptedWorkApi.read(place); } finally { [globalThis.fetch, globalThis.localStorage] = was; }
  assert.match(asked, /\/api\/admin\/hq\/analytics\?view=accepted-work&cutoff=2026-12-10&cohorts=2026-12-07%2C2026-11-23$/);
});

test('days are read in UTC, and the rail reads back only what was counted', () => {
  assert.equal(utcDay('2026-12-15T00:00:00.000Z'), '15 Dec 2026');
  assert.equal(utcDay('2026-12-01'), '1 Dec 2026');
  assert.deepEqual(acceptedCoverage(null), []);
  assert.deepEqual(acceptedCoverage(accepted({ compared: [] })), []);
  assert.ok(acceptedCoverage(accepted()).includes('Week of 23 Nov 2026: 4 of 8 mature accounts had a first acceptance in days 0 to 7'));
});

test('a stored snapshot says so; a day counted now says it is not stored and links to the latest that is', () => {
  const now = text(ready());
  assert.match(now, /Follow-up window Days 14 to 42/);
  assert.match(now, /Counted now and not stored: each Monday.s counts are\. Open AW1-2026-12-14, the latest stored/);
  const kept = text(ready({ snapshot: { ...accepted().snapshot, stored_at: '2026-12-15T03:25:00.000Z' } }));
  assert.match(kept, /Stored on 15 Dec 2026\. These counts do not change/);
  assert.doesNotMatch(kept, /Counted now|the latest stored/);
  assert.doesNotMatch(text(ready({ snapshot: { ...accepted().snapshot, latest_stored: null } })), /the latest stored/);
});

test('recorded minutes show their median beside what is missing, and a figure nobody had recorded says so', () => {
  const t = text(ready({ compared: [{ ...OLDER, review: { ...OLDER.review, median_human_min: 34, human_missing: 1 } }] }));
  assert.match(t, /Median human review 34 min/);
  assert.match(t, /1 review has no minutes recorded, and no median counts it as zero/);
  const first = { ...accepted().revisions[0], measure: 'Came back, yes', was: { value: null, of: null }, now: { value: 0, of: 3 }, why: 'A follow-up answer was recorded after this snapshot.' };
  assert.match(text(ready({ revisions: [first] }), 'panel=exclusions'), /Came back, yes, Week of 23 Nov 2026 AW1-2026-12-07 Not recorded 0 of 3 A follow-up answer/);
});
