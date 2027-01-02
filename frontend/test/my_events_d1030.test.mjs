// D1030 (#2387) — My events: Upcoming, Hosting, Discover and Past, each at its
// own address, drawn from the reads that exist. Fixtures are worked out by hand
// from `GET /api/events`, `/suggested` and `GET /api/public/events`.
import test, { after, before, mock } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { act } from 'react';
import { Navigate, Routes, Route } from 'react-router-dom';
import { h, mountForm, sourceModule } from './_form_d695.mjs';
import {
  JOIN_NOTE, joinState, seatSourceLabel, isMyEventsPath, TABS, discoverAction, goingGroups, hostAction, hostingGroups, isExplorer, isPast, needsYou, nextEvent, pastRows, placeOf,
  priceOf, splitTickets, statusOf, tabCounts, tabOf, tabsFor, whereOf,
} from '../src/pages/events/myEventsModel.js';

const read = (p) => readFileSync(new URL('../../' + p, import.meta.url), 'utf8');
const pagePath = 'pages/events/MyEventsPage.jsx';
const page = read('frontend/src/' + pagePath);
const NOW = Date.parse('2026-11-10T12:00:00Z');
// The pages read the clock, and the fixture's events sit days after NOW: from 2026-11-12 18:00 UTC the real clock
// passes the next event and Upcoming, Hosting and Past change. So the clock is NOW (D5398: a test never depends on the
// day it runs; found by the +7-day run).
before(() => mock.timers.enable({ apis: ['Date'], now: NOW }));
after(() => mock.timers.reset());
const at = (iso) => ({ starts_at: iso, ends_at: null, timezone: 'UTC' });

const ATTENDING = [
  { id: 1, title: 'Pricing Workshop', ...at('2026-11-12T18:00:00Z'), location_kind: 'virtual', location_url: 'https://example.test/join', reg_status: 'confirmed', payment_status: 'none', comp: true, checkin_code: 'K7Q2-9X4M' },
  { id: 2, title: 'Operators Social', ...at('2026-11-28T18:00:00Z'), location_kind: 'in_person', location_text: 'Rua Exemplo 10', reg_status: 'waitlisted', reg_waitlist_position: 3, comp: false, checkin_code: null },
  { id: 3, title: 'Climate Roundtable', ...at('2027-01-20T18:00:00Z'), location_kind: 'hybrid', reg_status: 'registered', comp: false, checkin_code: null },
  { id: 4, title: 'Founder Breakfast', ...at('2026-10-01T08:00:00Z'), reg_status: 'attended', comp: false, checkin_code: 'OLD-CODE' },
];
const HOSTING = [
  { id: 10, title: 'LP Briefing', ...at('2026-11-20T15:00:00Z'), status: 'rejected', visibility: 'public' },
  { id: 11, title: 'Old Draft', ...at('2026-11-01T15:00:00Z'), status: 'draft', visibility: 'private' },
  { id: 12, title: 'Fresh Draft', ...at('2026-12-01T15:00:00Z'), status: 'draft', visibility: 'unlisted' },
  { id: 13, title: 'Demo Day', ...at('2026-11-15T15:00:00Z'), status: 'published', visibility: 'public' },
  { id: 14, title: 'Waiting Workshop', ...at('2026-11-16T15:00:00Z'), status: 'pending_review', visibility: 'public' },
  { id: 15, title: 'Cancelled Social', ...at('2026-11-18T15:00:00Z'), status: 'cancelled', visibility: 'public' },
  { id: 16, title: 'Past Office Hours', ...at('2026-09-01T15:00:00Z'), status: 'published', visibility: 'public' },
];

/* ------------------------------------------------------------------ *
 * The model
 * ------------------------------------------------------------------ */

test('the tabs and their addresses; an Explorer has no Hosting', () => {
  assert.deepEqual(TABS.map((t) => t.key), ['upcoming', 'hosting', 'discover', 'past']);
  assert.equal(tabOf('/my/events'), 'upcoming');
  assert.equal(tabOf('/my/events/hosting/'), 'hosting');
  assert.equal(tabOf('/my/events/past'), 'past');
  assert.equal(tabOf('/my/events/nonsense'), 'upcoming');
  assert.ok(isExplorer({ role: 'exploring' }) && !isExplorer({ role: 'founder' }));
  assert.deepEqual(tabsFor({ role: 'exploring' }).map((t) => t.key), ['upcoming', 'discover', 'past']);
  assert.equal(tabsFor({ role: 'admin' }).length, 4);
});

test('a place in the canvas\'s words: Going, Waiting for the host, Waitlist · #n, Checked in', () => {
  assert.equal(placeOf({ reg_status: 'confirmed' }).label, 'Going');
  assert.equal(placeOf({ reg_status: 'registered' }).label, 'Waiting for the host', 'registered is approval-pending');
  assert.equal(placeOf({ reg_status: 'waitlisted', reg_waitlist_position: 3 }).label, 'Waitlist · #3');
  assert.equal(placeOf({ reg_status: 'waitlisted' }).label, 'Waitlist');
  assert.equal(placeOf({ reg_status: 'attended' }).label, 'Checked in');
  assert.equal(placeOf({ reg_status: 'published' }).label, 'Not recorded', 'an event status is never a place');
  assert.equal(statusOf({ status: 'rejected' }).label, 'Sent back');
  assert.equal(whereOf({ location_kind: 'virtual' }), 'Online');
  assert.equal(whereOf({}), 'Not recorded');
  assert.equal(priceOf({ price_cents: 4000, currency: 'eur' }), '€40');
  assert.equal(priceOf({ price_cents: 0 }), 'Free');
});

test('Upcoming: the next event, the groups by when, and Needs you from what the reads hold', () => {
  const { upcoming, past } = splitTickets(ATTENDING, NOW);
  assert.deepEqual(upcoming.map((t) => t.id), [1, 2, 3]);
  assert.deepEqual(past.map((t) => t.id), [4]);
  assert.equal(nextEvent(upcoming).id, 1);
  assert.equal(nextEvent([{ reg_status: 'waitlisted' }]), null, 'a waitlist place is not your next event');
  const groups = goingGroups(upcoming.slice(1), NOW);
  assert.deepEqual(groups.map((g) => [g.label, g.rows.map((t) => t.id)]), [['Later this month', [2]], ['Later', [3]]]);
  assert.deepEqual(needsYou(HOSTING).map((n) => n.action.to), ['/events/10/edit']);
  assert.ok(isPast({ starts_at: '2026-11-01T00:00:00Z' }, NOW) && !isPast({ starts_at: '2026-11-11T00:00:00Z' }, NOW));
});

test('Hosting: grouped by what each needs, hidden when empty, searched from two characters', () => {
  const g = hostingGroups(HOSTING, NOW);
  assert.deepEqual(g.map((x) => [x.key, x.rows.map((e) => e.id)]), [
    ['needs', [11, 10]], ['draft', [12]], ['review', [14]], ['published', [16, 13]], ['cancelled', [15]],
  ]);
  assert.equal(hostingGroups(HOSTING, NOW, 'd').length, 5, 'one character does not filter');
  assert.deepEqual(hostingGroups(HOSTING, NOW, 'demo').map((x) => x.rows.map((e) => e.id)), [[13]]);
  assert.deepEqual(hostAction({ id: 10, status: 'rejected' }), { label: 'Edit and resend', to: '/events/10/edit' });
  assert.deepEqual(hostAction({ id: 13, status: 'published' }), { label: 'Manage', to: '/events/13/manage' });
  assert.equal(hostAction({ id: 14, status: 'pending_review' }).label, null);
});

test('Past, the counts and Discover\'s action', () => {
  const rows = pastRows(splitTickets(ATTENDING, NOW).past, HOSTING, NOW);
  // The draft whose date passed (11) never ran: it stays in Hosting's Needs you, not on Past.
  assert.deepEqual(rows.map((r) => [r.key, r.result]), [['t-4', 'Checked in'], ['h-16', 'Hosted']]);
  assert.deepEqual(tabCounts({ attending: ATTENDING, hosting: HOSTING, ok: true }, NOW), { upcoming: 3, hosting: 7, past: 2 });
  assert.deepEqual(tabCounts({ attending: [], hosting: [], ok: false }, NOW), { upcoming: null, hosting: null, past: null }, 'a failed read is a dash, never 0');
  // D1035: a place you hold opens its ticket (MEV8's "Show ticket").
  assert.deepEqual(discoverAction({ id: 1, slug: 's' }, new Set([1])), { label: 'Show ticket', to: '/my/events/ticket/1' });
  assert.deepEqual(discoverAction({ id: 9, slug: 'demo-day' }, new Set()), { label: 'Open event', to: '/events/demo-day' });
});

/* ------------------------------------------------------------------ *
 * The page, mounted on stubbed reads
 * ------------------------------------------------------------------ */

const key = '__myEventsD1030';
function prepare({ user = { id: 2, role: 'founder' }, list, publicList, suggested } = {}) {
  // A stable toast, as the real hook's: a new showToast each render would re-run the page's load without end.
  globalThis[key] = {
    user,
    toast: { toast: null, showToast: () => {} },
    calls: [],
    api: {
      // D1034: Past is its own list in the reply (D1032), with an exact total.
      list: list || (async () => ({ hosting: HOSTING, attending: ATTENDING, past: { places: [{ ...ATTENDING[3], outcome: 'attended' }], total: 1 } })),
      // D1034: the tabs' own reads. Each answers empty unless a test says otherwise.
      invitations: async () => ({ invitations: [] }),
      feedStatus: async () => ({ subscribed: false, created_at: null, last_used_at: null }),
      calendarLinks: async () => ({ google: null, outlook: null, ics: null }),
      eligibility: async () => { throw new Error('not stubbed'); },
      suggested: suggested || (async () => ({ events: [{ id: 30, slug: 'pricing', title: 'Suggested Talk', ...at('2026-12-02T10:00:00Z'), suggestion_reason: 'Matches your track' }] })),
      icsUrl: (id) => `/api/events/${id}/ics`,
    },
    publicApi: { list: publicList || (async (p) => { globalThis[key].calls.push(p); return { events: [{ id: 1, slug: 'pricing-workshop', title: 'Pricing Workshop', ...at('2026-11-12T18:00:00Z'), price_cents: 0 }, { id: 31, slug: 'demo-day', title: 'Demo Day · Cohort 6', ...at('2026-11-30T18:00:00Z'), price_cents: 4000, currency: 'usd' }] }; }) },
  };
}
function stub(source) {
  return source
    .replace(/import \{ eventsApi \} from [^;]+;/, `const eventsApi = globalThis.${key}.api;`)
    .replace(/import \{ eventsPublic \} from [^;]+;/, `const eventsPublic = globalThis.${key}.publicApi;`)
    .replace(/import \{ eventDecisionsApi \} from [^;]+;/, 'const eventDecisionsApi = { briefs: async () => ({ briefs: [] }), followups: async () => ({ followups: [] }) };')
    .replace(/import \{ useAuth \} from [^;]+;/, `const useAuth = () => ({ user: globalThis.${key}.user });`)
    .replace(/import \{ useToast \} from [^;]+;/, `const useToast = () => globalThis.${key}.toast;`)
    // #4738: the recommendation reads are their own tests'; here they answer "not available", so the Suggested card is what the page draws.
    .replace(/import \* as recommendations from [^;]+;/, "const recommendations = new Proxy({}, { get: () => async () => ({ available: false, reason: 'Recommendations aren’t available right now.' }) });")
    .replace(/import PageExplainer[^;]+;/, 'const PageExplainer = () => null;')
    .replace(/import EventQRCode[^;]+;/, 'const EventQRCode = ({ value }) => <canvas data-ticket-code={value} />;')
    .replace(/import \{ usePhoneWidth \} from [^;]+;/, 'const usePhoneWidth = () => false;');
}
async function mount(url, source = page) {
  const Page = (await sourceModule(stub(source), pagePath)).default;
  const ui = await mountForm(h(Routes, { location: url }, h(Route, { path: '/my/events/*', element: h(Page) }), h(Route, { path: '/my/events', element: h(Page) })));
  await ui.flush();
  const ids = () => ui.nodes().map((n) => ui.props(n)['data-testid']).filter(Boolean);
  return { ...ui, ids, count: (id) => ids().filter((x) => x === id).length, hrefs: () => ui.nodes().map((n) => ui.props(n).to || ui.props(n).href).filter(Boolean) };
}

test('Upcoming: the tabs with counts, the next event with its code, Going, Needs you, Hosting soon and suggestions', async () => {
  prepare();
  const ui = await mount('/my/events');
  try {
    const ids = ui.ids();
    for (const id of ['my-events-tabs', 'my-events-tab-hosting', 'my-events-new', 'my-events-next', 'my-events-ticket', 'my-events-going', 'my-events-needs', 'my-events-hosting-soon', 'my-events-suggested']) assert.ok(ids.includes(id), id);
    const text = ui.text();
    assert.match(text, /Pricing Workshop/);
    assert.match(text, /Free seat/);
    assert.equal(ui.count('my-events-presenting'),0);
    assert.match(text, /K7Q2-9X4M/);
    assert.match(text, /Waitlist · #3/);
    assert.match(text, /Waiting for the host/);
    assert.match(text, /LP Briefing was sent back by an admin\./);
    assert.equal(ui.nodes().filter((n) => ui.props(n)['data-ticket-code']).length, 1, 'only the next event shows its code');
    assert.ok(!text.includes('OLD-CODE'), 'a past ticket is not on Upcoming');
    assert.ok(ui.hrefs().includes('/api/events/1/ics'));
    assert.ok(!ui.hrefs().some(href => href === 'https://example.test/join'), 'Join is quiet before its window');
    assert.match(text,/The join link opens 15 minutes before the start/);
    assert.ok(ui.hrefs().includes('/my/events/discover'));
  } finally { await ui.unmount(); }
});

test('an Explorer: no Hosting tab, no New event, the line, and no hosted events anywhere', async () => {
  prepare({ user: { id: 3, role: 'exploring' } });
  const ui = await mount('/my/events/hosting');
  try {
    const ids = ui.ids();
    assert.ok(!ids.includes('my-events-tab-hosting') && !ids.includes('my-events-new'));
    assert.ok(ids.includes('my-events-explorer-line'));
    assert.match(ui.text(), /Hosting opens once your profile is set\./);
    assert.ok(!ids.includes('my-events-hosting-soon') && !ids.includes('my-events-needs'));
  } finally { await ui.unmount(); }
});

test('Hosting: the groups, each row\'s one action, and the review desk line for an admin only', async () => {
  prepare();
  const ui = await mount('/my/events/hosting');
  try {
    for (const g of ['needs', 'draft', 'review', 'published', 'cancelled']) assert.ok(ui.ids().includes(`my-events-group-${g}`), g);
    // D1034: "When: Upcoming" is the default, so the past published event waits under Past or Any time.
    assert.equal(ui.count('my-events-hosted-row'), 6);
    assert.ok(ui.hrefs().includes('/events/13/manage') && ui.hrefs().includes('/events/10/edit'));
    assert.ok(!ui.ids().includes('my-events-review-line'));
  } finally { await ui.unmount(); }
  prepare({ user: { id: 1, role: 'admin' } });
  const admin = await mount('/my/events/hosting');
  try {
    assert.ok(admin.ids().includes('my-events-review-line'));
    assert.ok(admin.hrefs().includes('/admin/events/review'));
  } finally { await admin.unmount(); }
});

test('Discover reads the public calendar from now, marks what you hold, and answers alone when it fails', async () => {
  prepare();
  const ui = await mount('/my/events/discover');
  try {
    assert.equal(ui.count('my-events-discover-row'), 2);
    // D1034: the month's list is one read of up to 100; the month chips' counts are reads of one.
    const month = globalThis[key].calls.find((c) => c.limit === 100);
    assert.ok(month && month.from, 'only upcoming events, from now');
    assert.match(ui.text(), /Show ticket/, 'D1035: the place you hold opens its ticket');
    assert.match(ui.text(), /\$40/);
    assert.ok(ui.hrefs().includes('/events/demo-day'));
  } finally { await ui.unmount(); }
  prepare({ publicList: async () => { throw new Error('boom'); }, list: async () => { throw new Error('list down'); } });
  const failed = await mount('/my/events/discover');
  try {
    assert.ok(failed.ids().includes('my-events-discover-unreadable'));
    assert.ok(!failed.ids().includes('my-events-discover-none'), 'a failed read is not "nothing on"');
  } finally { await failed.unmount(); }
});

test('Past: places and hosted events, newest first, with Replay "Not recorded"; a failed list is never "none"', async () => {
  prepare();
  const ui = await mount('/my/events/past');
  try {
    assert.equal(ui.count('my-events-past-row'), 2);
    assert.match(ui.text(), /Checked in/);
    assert.match(ui.text(), /Replay · Not recorded/, 'D1034: the canvas\'s words (MEV9)');
  } finally { await ui.unmount(); }
  prepare({ list: async () => { throw new Error('down'); } });
  const failed = await mount('/my/events/past');
  try {
    assert.ok(failed.ids().includes('my-events-unreadable'));
    assert.ok(!failed.ids().includes('my-events-past-none'));
    assert.match(failed.text(), /That is not the same as having none\./);
    assert.match(failed.text(), /—/, 'the counts are dashes');
  } finally { await failed.unmount(); }
});

/* ------------------------------------------------------------------ *
 * The source
 * ------------------------------------------------------------------ */

test('the wiring: four routes under one guard with Explorers in, MEV18 on a phone, and the canvas in incoming', () => {
  const app = read('frontend/src/App.jsx');
  for (const p of ['/my/events', '/my/events/hosting', '/my/events/discover', '/my/events/past']) {
    assert.ok(app.split('\n').some((line) => line.trim() === `<Route path="${p}" element={guard(['admin', 'founder', 'partner', 'investor', 'advisor', 'exploring'], <MyEventsPage />)} />`), p);
  }
  // D1037 (#2878): the phone part replaced A7m with MEV18 (MyEventsPhone.jsx).
  assert.match(page, /if \(phone\) \{[\s\S]*?<PhoneBar back=\{\{ label: 'Back' \}\}[\s\S]*?\{nav\}[\s\S]*?\{body\}/, 'the phone draws the account bar, the tabs and the tab');
  assert.doesNotMatch(page, /EventsPhoneView|AccountPhonePage /, 'A7m is retired on this page');
  assert.doesNotMatch(page, /\b(alert|confirm)\(/);
  for (const f of ['My Events Page.dc.html', 'My Events · Boards.dc.html']) {
    const src = read(`design/incoming/${f}`);
    assert.match(src, /<script src="\.\/support\.js"><\/script>/, f);
    assert.doesNotMatch(src, /@font-face|__claude_design_branding/, f);
  }
  assert.match(read('design/incoming/My Events · Boards.dc.html'), /dc-import name="My Events Page"/);
  assert.ok(existsSync(new URL('../../documentation/architecture/decisions/D1030.md', import.meta.url)));
});


test('D1131: Join opens exactly 15 minutes before start and requires the existing seat entitlement',()=>{
  const start=Date.parse('2026-11-10T12:00:00Z');const ticket={starts_at:'2026-11-10 12:00:00',ends_at:'2026-11-10T13:00:00Z',reg_status:'confirmed',payment_status:'paid',location_url:'https://example.test/join'};
  assert.deepEqual(joinState(ticket,start-900001),{available:false,note:JOIN_NOTE});
  assert.equal(joinState(ticket,start-900000).available,true);assert.equal(joinState(ticket,start+3600000).available,false);
  for(const payment_status of ['pending','refunded',null,'unknown']) assert.equal(joinState({...ticket,payment_status},start).available,false);
  for(const payment_status of ['none','free','paid']) assert.equal(joinState({...ticket,payment_status},start).available,true);
  assert.equal(joinState({...ticket,reg_status:'waitlisted'},start).available,false);
  assert.equal(joinState({...ticket,status:'cancelled'},start).available,false);
  assert.equal(joinState({...ticket,starts_at:null},start).available,false);
  assert.equal(joinState({...ticket,location_url:null},start).available,false);
});

test('D1131: only stored seat sources are named; account Current respects the path boundary',()=>{
  assert.equal(seatSourceLabel({comp:true,comp_source:'startup_founder'}),'Free seat · Startup founder');
  assert.equal(seatSourceLabel({comp:true,comp_source:'official_partner'}),'Free seat · Official partner');
  assert.equal(seatSourceLabel({comp:true,role:'founder'}),'Free seat · Source not recorded');assert.equal(seatSourceLabel({comp:false,comp_source:'startup_founder'}),null);
  for(const path of ['/my/events','/my/events/hosting','/my/events/past','/my/events/ticket/1']) assert.equal(isMyEventsPath(path),true);
  for(const path of ['/events','/my/events-other','/calendar']) assert.equal(isMyEventsPath(path),false);
});

test('D1131: a durable promotion makes the off-waitlist row; a current status alone never does',()=>{
  const t={...ATTENDING[0],registration_id:21,promoted_at:'2026-11-09T12:00:00Z'};
  const rows=needsYou([],[t],NOW);assert.equal(rows[0].pill,'Off the waitlist');assert.match(rows[0].text,/A seat opened at Pricing Workshop.*You’re going/);assert.equal(rows[0].action.to,'/events/1');
  assert.equal(needsYou([],[{...t,promoted_at:null}],NOW).length,0);
  // Migration 611 stamps SQLite text (datetime('now')), read as UTC.
  assert.equal(needsYou([],[{...t,promoted_at:'2026-11-09 12:00:00'}],NOW)[0].pill,'Off the waitlist');
  assert.equal(needsYou([],[{...t,reg_status:'cancelled'}],NOW).length,0);
  assert.equal(needsYou([],[{...t,status:'cancelled'}],NOW).length,0);
  assert.equal(needsYou([],[{...t,starts_at:'2020-01-01T00:00:00Z'}],NOW).length,0);
  assert.match(needsYou([],[{...t,payment_status:'pending'}],NOW)[0].text,/Pay to confirm/);
  assert.match(needsYou([],[{...t,reg_status:'registered'}],NOW)[0].text,/Waiting for the host/);
  assert.equal(needsYou([],[{...t,reg_status:'registered',payment_status:'pending'}],NOW)[0].action.label,'View ticket','approval still precedes payment');
});

test('D1131: the desktop join control, speaker and seat-source pills use the recorded fields',async()=>{
  const original=Date.now;const start=Date.parse('2026-11-12T18:00:00Z');
  for(const offset of [-900001,-900000]){
    Date.now=()=>start+offset;
    prepare({list:async()=>({hosting:[],attending:[{...ATTENDING[0],ends_at:'2026-11-12T19:00:00Z',comp_source:'startup_founder',is_speaker:true}]})});
    const ui=await mount('/my/events');
    try{
      assert.equal(ui.count('my-events-presenting'),1);assert.match(ui.text(),/Free seat · Startup founder/);
      assert.equal(ui.hrefs().some(href => href === 'https://example.test/join'),offset===-900000);
      if(offset===-900001) assert.match(ui.text(),/The join link opens 15 minutes before the start/);
    }finally{await ui.unmount();Date.now=original;}
  }
});

test('D1131: Hosting and Hosting soon show Check in only on the published event’s own day',async()=>{
  const original=Date.now;Date.now=()=>Date.parse('2026-11-15T12:00:00Z');
  try{
    for(const path of ['/my/events','/my/events/hosting']){
      prepare();const ui=await mount(path);
      try{assert.ok(ui.hrefs().includes('/events/13/manage/check-in'));assert.match(ui.text(),/Check in/);assert.ok(!ui.hrefs().includes('/events/10/manage/check-in'));}finally{await ui.unmount();}
    }
    const event={id:99,status:'published',starts_at:'2026-11-10T16:00:00Z',timezone:'Asia/Tokyo'};
    assert.equal(hostAction(event,Date.parse('2026-11-10T15:00:00Z')).label,'Check in');
    assert.equal(hostAction(event,Date.parse('2026-11-10T14:59:59Z')).label,'Manage');
  }finally{Date.now=original;}
});

test('D1131: Explorer suggestions separate closed, eligible and unknown; failures keep the next event readable',async()=>{
  prepare({user:{role:'exploring'},suggested:async()=>({events:[{id:40,title:'Closed',registration_eligible:false,suggestion_reason:'Popular with new members'},{id:41,title:'Open',registration_eligible:true,suggestion_reason:'Popular with new members'},{id:42,title:'Unknown'}]})});
  const ui=await mount('/my/events');
  try{assert.equal(ui.count('my-events-suggested-closed'),1);assert.equal(ui.count('my-events-suggested-register'),1);assert.match(ui.text(),/Not open to Explorers/);assert.match(ui.text(),/The host opened this event to selected profiles/);assert.match(ui.text(),/Popular with new members/);assert.match(ui.text(),/Eligibility not recorded/);}finally{await ui.unmount();}
  let reads=0;prepare({suggested:async()=>{reads++;if(reads===1)throw Error('synthetic');return {events:[]};}});
  const failed=await mount('/my/events');
  try{assert.match(failed.text(),/Suggested events/);assert.ok(!failed.text().includes('Nothing to suggest right now.'));assert.equal(failed.count('my-events-next'),1);await failed.click('Retry');await failed.flush();assert.equal(reads,2);assert.match(failed.text(),/Nothing to suggest right now/);}finally{await failed.unmount();}
});

test('D10645: a new brief whose decision fails keeps the sheet, the choice and the reason, though its address changed', async () => {
  prepare();
  const opt = { money_minor: null, days: null, resolves: null, access: null, note: null };
  const saved = { uid: 'b9', event_id: null, title: 'Example summit', questions: [{ index: 0, text: 'Q?' }], access: {}, rights: {}, date: { state: 'unconfirmed' }, reminder: { allowed: false, reason: 'date_not_verified' }, alternative: null, currency: null, options: { in_person: opt, remote: opt, host: opt, decline: opt }, decision: null, revision: 1, notes: [], followups: [], organisations: [], notes_per_question: [] };
  globalThis[key].decisions = { briefs: async () => ({ briefs: [] }), followups: async () => ({ followups: [] }), brief: async () => ({ brief: saved }), create: async () => ({ brief: saved }), decide: async () => { throw new Error('The connection was lost.'); } };
  const source = stub(page).replace(/const eventDecisionsApi = [^\n]+/, `const eventDecisionsApi = globalThis.${key}.decisions;`);
  const Page = (await sourceModule(source, pagePath)).default;
  const ui = await mountForm(h(Routes, null, h(Route, { path: '/my/events', element: h(Page) }), h(Route, { path: '*', element: h(Navigate, { to: '/my/events?brief=new', replace: true }) })), { modal: true });
  const all = (id) => ui.nodes().filter((n) => ui.props(n)['data-testid'] === id);
  const settle = async () => { for (let i = 0; i < 8; i += 1) { await ui.flush(); await act(async () => { await new Promise((r) => setImmediate(r)); }); } };
  const type = (id, value) => act(async () => ui.props(all(id)[0]).onChange({ target: { value } }));
  try {
    for (let i = 0; i < 50 && !all('event-sheet-title').length; i += 1) await settle();
    await type('event-sheet-title', 'Example summit'); await type('event-sheet-primary', 'Q?');
    await act(async () => ui.props(all('event-choice-remote')[0]).onChange({}));
    await act(async () => { ui.props(all('event-sheet-decide')[0]).onClick(); });
    await settle();
    assert.equal(all('event-sheet-refusal').length, 1, 'the failed decision is said');
    assert.match(ui.text(), /Your draft was saved\. The decision was not: The connection was lost\./);
    assert.equal(ui.props(all('event-choice-remote')[0]).checked, true);
  } finally { await ui.unmount(); }
});

test('D10645: a founder whose ventures could not be read is told so on their field notes and on Past, and Retry reads them', async () => {
  prepare();
  const past = { uid: 'b1', event_id: null, title: 'Example fair', questions: [], date: { state: 'verified', starts_at: '2026-09-10 09:00:00', ends_at: null, timezone: 'UTC' }, decision: { choice: 'remote', decided_at: '2026-08-14 09:00:00' }, notes: [{ uid: 'n1', kind: 'observation', body: 'Seen', organisation: null, org_key: null, question: null, happened_at: '2026-09-10 10:00:00', timezone: 'UTC', permission: null, sharing: { state: 'private' } }], followups: [], organisations: [], notes_per_question: [] };
  globalThis[key].decisions = { briefs: async () => ({ briefs: [past] }), brief: async () => ({ brief: past }), followups: async () => ({ followups: [] }), shared: async () => ({ notes: [] }) };
  for (const [url, there] of [['/my/events/past?brief=b1&view=notes', 'Share with your team'], ['/my/events/past', 'Field notes your team shared']]) {
    let reads = 0;
    globalThis[key].site = { listProjects: async () => { reads += 1; if (reads === 1) throw new Error('500'); return [{ id: 5, name: 'Example Labs' }]; } };
    const source = page.replace(/import \{ api as siteApi \} from [^;]+;/, `const siteApi = globalThis.${key}.site;`).replace(/import \{ eventDecisionsApi \} from [^;]+;/, `const eventDecisionsApi = globalThis.${key}.decisions;`);
    const ui = await mount(url, source);
    const settle = async (id) => { for (let i = 0; i < 80 && !ui.count(id) && !ui.text().includes(there); i += 1) { await ui.flush(); await act(async () => { await new Promise((r) => setImmediate(r)); }); } };
    try {
      await settle('event-ventures-unread');
      assert.equal(ui.count('event-ventures-unread'), 1, url); assert.ok(!ui.text().includes(there), url);
      await ui.click('Retry');
      for (let i = 0; i < 8; i += 1) await ui.flush();
      assert.deepEqual([reads, ui.count('event-ventures-unread')], [2, 0]); assert.ok(ui.text().includes(there), url);
    } finally { await ui.unmount(); }
  }
});
