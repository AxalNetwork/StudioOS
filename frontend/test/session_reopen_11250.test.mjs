/**
 * #11250 (D11250): Practice › Sessions. A blocked hour reopens from its card, a blocked range from the Block form.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { h, mountForm, textOf } from './_form_d695.mjs';
import SessionsZone from '../src/pages/advisor/practice/SessionsZone.jsx';

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const SLOTS = [
  { id: 1, starts_at: '2027-03-02T10:00:00.000Z', ends_at: '2027-03-02T11:00:00.000Z', capacity: 1, taken: 0, is_cancelled: false, blocked_reason: 'Away', recording_state: 'none', payment_state: 'none' },
  { id: 2, starts_at: '2027-03-03T10:00:00.000Z', ends_at: '2027-03-03T11:00:00.000Z', capacity: 1, taken: 0, is_cancelled: false, blocked_reason: null, recording_state: 'none', payment_state: 'none' },
];

async function zone(t, unblock = () => json({ reopened: 1 })) {
  const sent = [];
  let reads = 0;
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (u, o = {}) => {
    const path = new URL(String(u), 'http://localhost').pathname;
    if (o.method === 'POST' && path.startsWith('/api/advisors/')) sent.push([path, JSON.parse(o.body)]);
    if (path.endsWith('/me/slots/unblock')) return unblock();
    if (path.endsWith('/me/slots')) { reads += 1; return json({ items: SLOTS }); }
    return json({ items: [] });
  };
  const v = await mountForm(h(SessionsZone));
  t.after(async () => { await v.unmount(); globalThis.fetch = realFetch; });
  for (let i = 0; i < 8; i += 1) await v.flush();
  const press = async (id) => { await act(async () => v.props(v.by(id)).onClick({ preventDefault() {}, stopPropagation() {} })); for (let i = 0; i < 4; i += 1) await v.flush(); };
  const fill = async (id, value) => act(async () => v.props(v.by(id)).onChange({ target: { value } }));
  const button = (label) => v.nodes().find((n) => n.tagName === 'BUTTON' && textOf(n).trim() === label);
  const openForm = async () => { const b = button('Block time') ?? button('Block a date range'); await act(async () => v.props(b).onClick({ preventDefault() {} })); await v.flush(); };
  return { ...v, sent, press, fill, button, openForm, reads: () => reads };
}

test('a blocked slot offers Reopen, an open one does not, and the calendar is read again', async (t) => {
  const v = await zone(t);
  assert.ok(v.by('slot-reopen-1'), 'no Reopen on the blocked slot');
  assert.ok(!v.by('slot-reopen-2'), 'Reopen on an open slot');
  const before = v.reads();
  await v.press('slot-reopen-1');
  assert.deepEqual(v.sent, [['/api/advisors/me/slots/unblock', { slot_id: 1 }]]);
  assert.match(v.text(), /Reopened 1 slot\./);
  assert.ok(v.reads() > before, 'the calendar was not read again');
});

test('the Block form reopens the same range it would block, and says when nothing was blocked', async (t) => {
  const v = await zone(t, () => json({ reopened: 0 }));
  await v.openForm();
  await v.click('Reopen blocked slots');
  assert.match(v.text(), /Choose the first day and the day after the last/);
  assert.deepEqual(v.sent, []);
  await v.fill('advisor-block-from', '2027-03-01');
  await v.fill('advisor-block-until', '2027-03-08');
  await v.click('Reopen blocked slots');
  for (let i = 0; i < 4; i += 1) await v.flush();
  assert.deepEqual(v.sent, [['/api/advisors/me/slots/unblock', { from: '2027-03-01T00:00:00.000Z', until: '2027-03-08T00:00:00.000Z' }]]);
  assert.match(v.text(), /No blocked slot was found there\./);
  assert.ok(!v.by('advisor-block-form'), 'the form stayed open');
});

test('a refused reopen is said, never shown as done', async (t) => {
  const v = await zone(t, () => json({ error: 'x', message: 'The slot could not be reopened now.' }, 500));
  await v.press('slot-reopen-1');
  assert.doesNotMatch(v.text(), /Reopened/);
  assert.match(v.text(), /could not be reopened|Nothing was reopened|went wrong|try again/i);
});
