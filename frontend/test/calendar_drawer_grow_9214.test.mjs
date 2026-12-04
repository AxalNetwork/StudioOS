// #9214 (D9214) — the Calendar item drawer showed a Grow item's raw kind
// ("grow_campaign") and wrote an all-day campaign from 3 to 21 December as
// "00:00–00:00 · 25920 min". The drawer now says each Grow kind in the Worker
// registry's own words and gives an all-day item its dates. Synthetic items only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { act } from 'react';
import { h, mountForm, sourceModule } from './_form_d695.mjs';
import { KIND_WORDS, allDayOf, allDayRange, dateRangeWords, kindWordOf, whenLine } from '../src/pages/calendarItemModel.js';

const read = (p) => readFileSync(new URL('../../' + p, import.meta.url), 'utf8');
const response = (body, status = 200) => ({ ok: status < 400, status, statusText: String(status), headers: { get: () => 'application/json' }, json: async () => body, text: async () => JSON.stringify(body) });
const LISBON = 'Europe/Lisbon';

/** The Grow kinds the Worker's registry puts in the `grow` family, with its own label for each. */
function growLabels() {
  const src = read('cloudflare-worker/src/services/calendar/registry.ts');
  return [...src.matchAll(/^\s+(\w+): \{ family: 'grow', module: '[^']*', label: '([^']+)'/gm)].map((m) => [m[1], m[2]]);
}

test('#9214: every Grow kind the calendar reads has a word, the registry\'s own label', () => {
  const grow = growLabels();
  assert.deepEqual(grow.map(([k]) => k).sort(), ['ad_flight', 'content_planned', 'grow_campaign', 'newsletter_send', 'publish_send', 'sequence_step']);
  for (const [kind, label] of grow) {
    assert.equal(KIND_WORDS[kind], label, kind);
    assert.equal(kindWordOf({ kind }), label, kind);
  }
  assert.equal(kindWordOf({ kind: 'grow_campaign' }), 'Campaign');
  assert.equal(kindWordOf({ kind: 'ad_flight' }), 'Ad flight');
  assert.equal(kindWordOf({ kind: 'newsletter_send' }), 'Newsletter send');
  assert.equal(kindWordOf({ kind: 'sequence_step' }), 'Sequence step');
});

test('#9214: an unknown kind takes the served label, else its own words, never snake_case', () => {
  assert.equal(kindWordOf({ kind: 'grow_new_thing', source: { label: 'New thing' } }), 'New thing');
  assert.equal(kindWordOf({ kind: 'grow_new_thing' }), 'Grow new thing');
  assert.equal(kindWordOf({ kind: '' }), 'Calendar item');
  assert.equal(kindWordOf({ kind: 'ic_meeting', source: { label: 'Other' } }), 'IC meeting', 'the page\'s own word wins');
});

test('#9214: a single all-day day says its date and All day, no clock or minutes', () => {
  const day = { kind: 'grow_campaign', all_day: true, start_at: '2026-12-03', end_at: '2026-12-04' };
  assert.equal(whenLine(day, LISBON), 'Thu 3 Dec 2026 · All day.');
  assert.equal(whenLine(day, 'America/Los_Angeles'), 'Thu 3 Dec 2026 · All day.', 'a date is read as written (D5204), not shifted west');
  assert.equal(whenLine({ ...day, end_at: '2026-12-03' }, LISBON), 'Thu 3 Dec 2026 · All day.', 'an end on the same day is still one day');
});

test('#9214: a multi-day all-day campaign says its date range', () => {
  const campaign = { kind: 'grow_campaign', all_day: true, start_at: '2026-12-03', end_at: '2026-12-22' };
  assert.equal(whenLine(campaign, LISBON), '3–21 Dec 2026 · All day · 19 days.');
  assert.deepEqual(allDayRange(campaign, LISBON), { first: '2026-12-03', last: '2026-12-21' }, 'the end on the wire is exclusive');
  assert.equal(whenLine({ ...campaign, start_at: '2026-11-28', end_at: '2026-12-05' }, LISBON), '28 Nov – 4 Dec 2026 · All day · 7 days.');
  assert.equal(whenLine({ ...campaign, start_at: '2026-12-28', end_at: '2027-01-05' }, LISBON), '28 Dec 2026 – 4 Jan 2027 · All day · 8 days.');
  assert.equal(dateRangeWords('2026-12-03', '2026-12-21'), '3–21 Dec 2026');
  for (const zone of [LISBON, 'Asia/Tokyo']) assert.doesNotMatch(whenLine(campaign, zone), /\d\d:\d\d|min/);
});

test('#9214: whole days are read from the flag, a bare date, or midnight to midnight in the reader\'s zone', () => {
  assert.equal(allDayOf({ all_day: true, start_at: '2026-12-03T09:00:00Z', end_at: '2026-12-03T10:00:00Z' }, LISBON), true);
  assert.equal(allDayOf({ start_at: '2026-12-03', end_at: '2026-12-04' }, LISBON), true);
  const midnights = { start_at: '2026-12-03T00:00:00Z', end_at: '2026-12-05T00:00:00Z' };
  assert.equal(allDayOf(midnights, LISBON), true);
  assert.equal(whenLine(midnights, LISBON), '3–4 Dec 2026 · All day · 2 days.');
  assert.equal(allDayOf(midnights, 'Asia/Tokyo'), false, 'not midnight where the reader is');
  assert.equal(allDayOf({ start_at: '2026-12-03T00:00:00Z', end_at: '2026-12-03T00:00:00Z' }, LISBON), false, 'a point at midnight is not a day');
  assert.equal(allDayOf({ start_at: '2026-12-03', end_at: '2026-12-04' }, 'Asia/Tokyo'), true, 'a bare date is a day wherever the reader is');
  assert.equal(allDayOf({ start_at: '2026-12-03T09:00:00Z', end_at: '2026-12-04T00:00:00Z' }, LISBON), false, 'only the end at midnight');
  assert.equal(allDayOf({ start_at: '2026-12-03T00:00:00Z', end_at: '2026-12-03T09:00:00Z' }, LISBON), false, 'only the start at midnight');
});

test('#9214: the dates do not move in a browser west of UTC', () => {
  const was = process.env.TZ;
  process.env.TZ = 'America/Los_Angeles';
  try {
    assert.equal(dateRangeWords('2026-12-03', '2026-12-21'), '3–21 Dec 2026');
    assert.equal(whenLine({ all_day: true, start_at: '2026-12-03', end_at: '2026-12-04' }, 'America/Los_Angeles'), 'Thu 3 Dec 2026 · All day.');
  } finally {
    if (was === undefined) delete process.env.TZ; else process.env.TZ = was;
  }
});

test('#9214: a timed item is unchanged', () => {
  const at = { kind: 'ic_meeting', start_at: '2026-11-12T14:00:00Z', end_at: '2026-11-12T15:00:00Z' };
  assert.equal(whenLine(at, LISBON), 'Thu 12 Nov · 14:00–15:00 · 60 min · Lisbon time (UTC+0).');
  assert.equal(allDayOf(at, LISBON), false);
  const send = { kind: 'newsletter_send', start_at: '2026-11-12T09:00:00Z', end_at: '2026-11-12T09:00:00Z' };
  assert.equal(whenLine(send, LISBON), 'Thu 12 Nov · 09:00 · its end is not recorded · Lisbon time (UTC+0).');
});

test('#9214: a timed item crossing midnight names the day it ends', () => {
  const late = { kind: 'founder_checkin', start_at: '2026-11-12T22:00:00Z', end_at: '2026-11-13T01:00:00Z' };
  assert.equal(whenLine(late, LISBON), 'Thu 12 Nov · 22:00 – Fri 13 Nov · 01:00 · 180 min · Lisbon time (UTC+0).');
  assert.equal(whenLine(late, 'America/New_York'), 'Thu 12 Nov · 17:00–20:00 · 180 min · New York time (UTC-5).', 'the same day where the reader is');
  const long = { kind: 'event_ticket', start_at: '2026-11-12T09:00:00Z', end_at: '2026-11-14T17:00:00Z' };
  assert.equal(whenLine(long, LISBON), 'Thu 12 Nov · 09:00 – Sat 14 Nov · 17:00 · Lisbon time (UTC+0).', 'no minute count from a day on');
});

/** The drawer for one item, through the real client with a stubbed fetch: its head and When. */
async function drawerOf(item) {
  const previous = globalThis.fetch;
  globalThis.fetch = async (url) => (/\/api\/calendar\/item\//.test(String(url)) ? response({ item }) : response({ detail: 'Not found' }, 404));
  const { default: Drawer } = await sourceModule(read('frontend/src/pages/CalendarItemDrawer.jsx'), 'pages/CalendarItemDrawer.jsx');
  const ui = await mountForm(h(Drawer, { kind: item.kind, id: String(item.source_id), onClose() {} }), { modal: true });
  try {
    for (let i = 0; i < 5; i += 1) await act(async () => { await ui.flush(); });
    const by = (id) => ui.nodes().find((n) => ui.props(n)['data-testid'] === id);
    const say = (n) => (!n ? '' : n.nodeType === 3 ? n.textContent || '' : n.childNodes?.length ? n.childNodes.map(say).join(' ') : n.textContent || '');
    return { all: say(by('cal-item-drawer')).replace(/\s+/g, ' ').trim(), when: say(by('cal-item-when')).replace(/\s+/g, ' ').trim() };
  } finally { await ui.unmount(); globalThis.fetch = previous; }
}

const CAMPAIGN = {
  id: 'grow_campaign:camp-9214', kind: 'grow_campaign', source_id: 1, source_uid: 'camp-9214', title: 'Campaign · Launch push',
  start_at: '2026-12-03', end_at: '2026-12-22', all_day: true, status: 'scheduled', location_kind: null, location_uri: null, notes: null,
  family: 'grow', source: { family: 'grow', module: 'Grow › Campaigns', label: 'Campaign', account: null },
  my_role: { code: 'venture_team', words: 'Your venture’s team' }, can: { rsvp: false, reschedule: false, cancel: false, copy: false },
  href: null, cancel_reason: null, deal_name: null, project_name: 'Fixture venture', time_zone: null, pushed_to: [], my_rsvp: null, people: [],
};

test('#9214: the drawer heads a Grow campaign "Campaign" and gives its dates', async () => {
  const d = await drawerOf(CAMPAIGN);
  assert.equal(d.when, 'When 3–21 Dec 2026 · All day · 19 days.');
  assert.match(d.all, /Campaign Campaign/, 'eyebrow and pill');
  assert.doesNotMatch(d.all, /grow_campaign|00:00|\bmin\b/);
  const step = await drawerOf({ ...CAMPAIGN, kind: 'sequence_step', all_day: false, start_at: '2026-12-03T09:00:00Z', end_at: '2026-12-03T09:00:00Z' });
  assert.match(step.all, /Sequence step Sequence step/);
  assert.doesNotMatch(step.all, /sequence_step/);
});
