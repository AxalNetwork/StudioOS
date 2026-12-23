/**
 * D8732 part 4 (#8732, SAV02) — the Calendar drawer's Preparation on an advisor
 * session. The drawer runs against a stubbed fetch through the real clients;
 * the sessions are synthetic. Run:
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/calendar_booking_preparation_8732.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { act } from 'react';
import { h, mountForm, sourceModule } from './_form_d695.mjs';

const read = (p) => readFileSync(new URL('../../' + p, import.meta.url), 'utf8');
const response = (body, status = 200) => ({ ok: status < 400, status, statusText: String(status), headers: { get: () => 'application/json' }, json: async () => body, text: async () => JSON.stringify(body) });
const spaced = (n) => (!n ? '' : n.nodeType === 3 ? n.textContent || '' : n.childNodes?.length ? n.childNodes.map(spaced).join(' ') : n.textContent || '');

const session = (over = {}) => ({
  id: 'advisor_booking:60', kind: 'advisor_booking', source_id: 60, title: 'Advisor session — Pricing',
  start_at: '2026-12-03T10:00:00.000Z', end_at: '2026-12-03T11:00:00.000Z', status: 'confirmed', location_kind: 'video', location_uri: null, notes: null,
  family: 'meetings', my_role: { code: 'giving', words: 'You give this session' }, can: { rsvp: false, reschedule: false, cancel: false, copy: false },
  all_day: false, href: null, cancel_reason: null, deal_name: null, project_name: null, time_zone: null, pushed_to: [], my_rsvp: null,
  people: [{ name: 'Ada Founder', profile: 'Founder', stands: 'Founder', answer: null }], ...over,
});
const PREP = { state: 'recorded', questions: 'How should we price the pilot?', materials: [{ label: 'Pilot deck', url: 'https://example.invalid/deck' }, { label: 'Old', url: 'http://example.invalid/old' }], revision: 1, updated_at: '2026-12-01 09:00:00' };
const NONE = { state: 'not_recorded', questions: null, materials: null, revision: 2, updated_at: '2026-12-01 09:00:00' };

/** `answer(id)` gives the preparation read's response, or a promise of it. */
async function open(item, answer) {
  const previous = globalThis.fetch;
  const asked = [];
  globalThis.fetch = async (url) => {
    const u = String(url);
    const p = /\/api\/advisors\/bookings\/(\d+)\/preparation$/.exec(u);
    if (p) { asked.push(Number(p[1])); return answer(Number(p[1]), asked.length); }
    const i = /\/api\/calendar\/item\/[a-z_]+\/(\d+)/.exec(u);
    return i ? response({ item: { ...item, source_id: Number(i[1]) } }) : response({ detail: 'Not found' }, 404);
  };
  const { default: Drawer } = await sourceModule(read('frontend/src/pages/CalendarItemDrawer.jsx'), 'pages/CalendarItemDrawer.jsx');
  const at = (id) => h(Drawer, { kind: item.kind, id: String(id), onClose() {} });
  const ui = await mountForm(at(item.source_id), { modal: true });
  const settle = async () => { for (let i = 0; i < 6; i += 1) await act(async () => { await ui.flush(); }); };
  await settle();
  const byId = (id) => ui.nodes().filter((n) => ui.props(n)['data-testid'] === id);
  return { ui, asked, settle, at, byId, text: (id) => byId(id).map((n) => spaced(n).replace(/\s+/g, ' ').trim()).join('|'), close: async () => { await ui.unmount(); globalThis.fetch = previous; } };
}

test('an advisor session reads its own preparation and shows the questions, the safe links and whose they are', async () => {
  const d = await open(session(), (id) => response({ booking_id: id, preparation: PREP }));
  try {
    assert.deepEqual(d.asked, [60]);
    assert.equal(d.text('cal-item-preparation-questions'), 'How should we price the pilot?');
    assert.match(d.text('cal-item-preparation-link'), /^Pilot deck · example\.invalid$/);
    const a = d.ui.nodes().find((n) => d.ui.props(n)?.href === 'https://example.invalid/deck');
    assert.ok(a, 'the link opens its address');
    assert.equal(d.ui.props(a).rel, 'noopener noreferrer');
    assert.equal(d.text('cal-item-preparation-withheld'), '1 link could not be shown.');
    assert.match(d.text('cal-item-preparation-whose'), /^What Ada Founder prepared for this session\./);
    assert.equal(d.byId('cal-item-preparation-ended').length, 0);
  } finally { await d.close(); }
});

test('nothing prepared, or prepared and cleared, says so by the founder\'s name', async () => {
  const d = await open(session(), (id) => response({ booking_id: id, preparation: NONE }));
  try { assert.equal(d.text('cal-item-preparation-none'), 'Ada Founder has not added questions or material for this session.'); } finally { await d.close(); }
});

test('a completed session keeps its preparation and says it no longer changes', async () => {
  const d = await open(session({ status: 'completed' }), (id) => response({ booking_id: id, preparation: PREP }));
  try {
    assert.equal(d.text('cal-item-preparation-questions'), 'How should we price the pilot?');
    assert.equal(d.text('cal-item-preparation-ended'), 'This session is completed, so its preparation no longer changes.');
  } finally { await d.close(); }
});

test('a cancelled session and any other kind of item never ask for a preparation', async () => {
  for (const item of [session({ status: 'cancelled' }), session({ kind: 'partner_office_hour' })]) {
    const d = await open(item, (id) => response({ booking_id: id, preparation: PREP }));
    try {
      assert.equal(d.byId('cal-item-when').length > 0, true, 'the drawer itself is drawn');
      assert.deepEqual(d.asked, []);
      assert.equal(d.byId('cal-item-preparation').length, 0);
    } finally { await d.close(); }
  }
});

test('a 404 shows no Preparation section; the rest of the session stays', async () => {
  const d = await open(session(), () => response({ error: 'booking_not_found', message: 'That booking is not available to you.' }, 404));
  try {
    assert.deepEqual(d.asked, [60]);
    assert.equal(d.byId('cal-item-preparation').length, 0);
    assert.equal(d.byId('cal-item-when').length > 0, true);
  } finally { await d.close(); }
});

test('a failed read says so, never "not added", and Try again reads once more', async () => {
  const d = await open(session(), (id, n) => (n === 1 ? response({ error: 'preparation_unavailable', message: 'Try again.' }, 503) : response({ booking_id: id, preparation: PREP })));
  try {
    assert.equal(d.byId('cal-item-preparation-unreadable').length, 1);
    assert.equal(d.byId('cal-item-preparation-none').length, 0);
    const box = d.byId('cal-item-preparation-unreadable')[0];
    const within = (n) => { for (let x = n; x; x = x.parentNode) if (x === box) return true; return false; };
    const again = d.ui.nodes().find((n) => String(n.tagName).toLowerCase() === 'button' && within(n));
    assert.ok(again, 'the failed read offers a button');
    await act(async () => { await d.ui.props(again).onClick({ preventDefault() {}, stopPropagation() {} }); });
    await d.settle();
    assert.deepEqual(d.asked, [60, 60]);
    assert.equal(d.text('cal-item-preparation-questions'), 'How should we price the pilot?');
  } finally { await d.close(); }
});

test('a slow answer for the session that was open before never lands on the next one', async () => {
  let release;
  const slow = new Promise((r) => { release = r; });
  const previous = globalThis.fetch;
  globalThis.fetch = async (url) => (/\/60\/preparation$/.test(String(url)) ? slow : response({ booking_id: 61, preparation: { ...PREP, questions: 'The second session.', materials: [] } }));
  const { default: Prep } = await sourceModule(read('frontend/src/pages/CalendarBookingPreparation.jsx'), 'pages/CalendarBookingPreparation.jsx');
  const Switch = () => { const [id, set] = Switch.React.useState(60); Switch.set = set; return h(Prep, { bookingId: id, founder: 'Ada Founder', status: 'confirmed' }); };
  Switch.React = await import('react');
  const ui = await mountForm(h(Switch), {});
  const settle = async () => { for (let i = 0; i < 6; i += 1) await act(async () => { await ui.flush(); }); };
  const said = (id) => ui.nodes().filter((n) => ui.props(n)['data-testid'] === id).map((n) => spaced(n).trim()).join('|');
  try {
    await settle();
    assert.equal(said('cal-item-preparation-loading'), 'Reading…');
    await act(async () => { Switch.set(61); });
    await settle();
    assert.equal(said('cal-item-preparation-questions'), 'The second session.');
    release(response({ booking_id: 60, preparation: PREP }));
    await settle();
    assert.equal(said('cal-item-preparation-questions'), 'The second session.');
  } finally { await ui.unmount(); globalThis.fetch = previous; }
});
