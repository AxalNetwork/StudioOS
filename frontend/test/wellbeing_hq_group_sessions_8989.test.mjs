// D8989 part 3 (#8989, canvas `Wellness Member Home Facilitator Sessions`, WFS-07, WFS-07B, WFS-08): HQ's Group
// sessions tab in the Wellbeing console. The list carries counts only; who reserved is read one session at a time,
// on request, through the recorded read; HQ cancels with the facilitator's flow and never schedules.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { hqCancelledBy, facilitatorNote } from '../src/pages/admin/consoles/WellbeingGroupSessionsConsole.jsx';

const src = (p) => readFileSync(new URL(`../src/${p}`, import.meta.url), 'utf8');
const panel = src('pages/admin/consoles/WellbeingGroupSessionsConsole.jsx');
const list = panel.slice(panel.indexOf('export function WellbeingGroupSessionsPanel'), panel.indexOf('export function WellbeingGroupSessionPanel'));
const one = panel.slice(panel.indexOf('export function WellbeingGroupSessionPanel'));

test('HQ reads who cancelled as the facilitator or Axal HQ, and nothing for a session cancelled before it was kept', () => {
  assert.equal(hqCancelledBy({ state: 'cancelled', cancelled_by: 'facilitator' }), 'The facilitator');
  assert.equal(hqCancelledBy({ state: 'cancelled', cancelled_by: 'hq' }), 'Axal HQ');
  assert.equal(hqCancelledBy({ state: 'cancelled', cancelled_by: null }), null);
  assert.equal(hqCancelledBy({ state: 'open', cancelled_by: 'hq' }), null);
});

test('the facilitator cell says when members can’t reserve, and why', () => {
  assert.equal(facilitatorNote({ facilitator: { listed: false, hidden_by_hq: true } }), 'Hidden by HQ · members can’t reserve');
  assert.equal(facilitatorNote({ facilitator: { listed: false, hidden_by_hq: false } }), 'Not listed · members can’t reserve');
  assert.equal(facilitatorNote({ facilitator: { listed: true, hidden_by_hq: false } }), null);
});

test('the list reads counts only: it never asks for names, and says how names are read', () => {
  assert.match(list, /wellbeingGroupSessionsApi\.hqList\(\{ state, facilitator \}\)/);
  assert.doesNotMatch(list, /hqAttendees|attendees|\.email/);
  assert.match(list, /The list carries counts only\. Who reserved is read one session at a time, behind “Show who reserved”\. HQ does not schedule sessions\./);
  assert.match(list, /<ConsoleUnreadable what="Group sessions" onRetry=\{load\} \/>/, 'a failed read is said, never drawn as an empty list');
  assert.doesNotMatch(panel, /schedule\(|ScheduleFlow/, 'HQ never schedules for a facilitator (Q2 A)');
});

test('one session: names only after Show who reserved, through the recorded read, and hidden again on Hide', () => {
  // The read is made only in `show`, which only the Show button calls.
  assert.equal([...one.matchAll(/wellbeingGroupSessionsApi\.hqAttendees\(uid\)/g)].length, 1);
  assert.match(one, /const show = async \(\) => \{[\s\S]*?wellbeingGroupSessionsApi\.hqAttendees\(uid\)/);
  assert.match(one, /onClick=\{show\}[^>]*data-testid="hq-gs-show"/);
  assert.match(one, /useEffect\(\(\) => \{ load\(\); setNames\(\{ status: 'hidden', value: null, error: null \}\); \}, \[load\]\);/, 'a new session opens with names hidden');
  assert.match(one, /names\.status === 'shown' \? \(/);
  assert.match(one, /Recorded: \{names\.value\.recorded\?\.by\?\.name \|\| 'you'\} viewed who reserved/);
  assert.match(one, /attendee_read_not_recorded'\s*\n?\s*\? 'Who reserved could not be shown, because the read could not be recorded\. Nothing was shown\. Try again\.'/);
  assert.match(one, /onClick=\{\(\) => setNames\(\{ status: 'hidden', value: null, error: null \}\)\}/, 'Hide names forgets them');
  assert.match(one, /\{canCancel\(s\) && \(/, 'Cancel only before the start');
  assert.match(one, /<CancelFlow session=\{s\} hq backTo="\/admin\/wellbeing\/group-sessions"/);
});

test('the routes are admin-only, and Wellbeing’s tabs name all three', () => {
  const routes = src('routes/adminWellbeingGroupSessions.jsx');
  assert.match(routes, /<Route path="\/admin\/wellbeing\/group-sessions" element=\{guard\(\['admin'\], <AdminWellbeingGroupSessionsPage \/>\)\} \/>/);
  assert.match(routes, /<Route path="\/admin\/wellbeing\/group-sessions\/:uid" element=\{guard\(\['admin'\], <AdminWellbeingGroupSessionPage \/>\)\} \/>/);
  const pages = src('pages/admin/ConsolePages.jsx');
  assert.match(pages, /<HeaderTab to="\/admin\/wellbeing" data-testid="wellbeing-tab-experts">Experts<\/HeaderTab>/);
  assert.match(pages, /<HeaderTab to="\/admin\/wellbeing\/group-sessions" end=\{false\} data-testid="wellbeing-tab-group-sessions">Group sessions<\/HeaderTab>/);
  assert.match(pages, /<HeaderTab to="\/admin\/wellbeing\/resources" data-testid="wellbeing-tab-library">Resource library<\/HeaderTab>/);
  // The HQ cancel review says the facilitator is told too (part 1 tells them).
  const flow = src('pages/wellbeing/FacilitatorGroupSessions.jsx');
  assert.match(flow, /\{hq && <p [^>]*data-testid="cancel-hq-facilitator">\{session\.facilitator\?\.name \|\| 'The facilitator'\} is told too, on their own/);
});
