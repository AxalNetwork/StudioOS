/**
 * D8794 (#8794) — the public Trust incident history, as the browser retest
 * measured it (documentation/architecture/decisions/D8794.md).
 *
 * Until part 4 the strip drew one fixed 3 px mark per day with a 2 px gap and
 * never shrank them, so 90 days needed 448 px whatever the card's width, and
 * at 390 and 320 px the settled document grew to 483 px. Part 3 builds the
 * canvas the owner approved on 2026-12-04 (TRU21 to TRU29, every question A,
 * D8794-p4): below 640 px each day is one equal column of the card; from
 * 640 px the 90 marks of 3 px stay; the strip is one slider whose day line
 * names the chosen day and the incident that covers it. The check that
 * pinned the overflowing 448 px strip is replaced on purpose by the checks
 * below; the browser width check is
 * frontend/tests/visual/trust_incident_history_8794.spec.mjs.
 *
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/trust_incident_history_8794.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { installDocument } from './_contracts_dom.mjs';
import { readCounter, waitForAct } from './_waitUntil.mjs';
import TrustCenter from '../src/pages/site/TrustCenter.jsx';
import { incidentSpans, spanWord, statusStrip, stripDay, stripIndexAt, stripKey, weekdayWord } from '../src/pages/site/trustCenterModel.js';

const DAY = 86400000;
const START = Date.UTC(2026, 7, 30); // 90 days ending 2026-11-27
/** One monitored service's fictional history: `recorded` of the 90 days recorded, the rest before records began. */
function read(recorded, incidentEvery = 23) {
  const history = Array.from({ length: 90 }, (_, i) => ({
    day: new Date(START + i * DAY).toISOString().slice(0, 10),
    status: i < 90 - recorded ? 'not_recorded' : (i % incidentEvery === 0 ? 'degraded' : 'no_incident'),
  }));
  const since = history.find((d) => d.status !== 'not_recorded')?.day ?? null;
  return { status: 'ready', data: { services: [{ key: 'api', label: 'API', monitoring: 'monitored', records_since: since, history }] } };
}

test('loading and unreadable draw no marks, so the page width is the same as before history arrives', () => {
  assert.deepEqual(statusStrip({ status: 'loading', data: null }), { state: 'loading' });
  assert.deepEqual(statusStrip({ status: 'error', data: null }), { state: 'unreadable' });
});

test('partial history: 90 marks, the first 60 Not recorded, and a summary that says so in words', () => {
  const s = statusStrip(read(30));
  assert.equal(s.state, 'ready');
  assert.equal(s.cells.length, 90, 'an unrecorded day is still a mark: it is never dropped or drawn as a good day');
  assert.equal(s.cells.filter((c) => c.status === 'not_recorded').length, 60);
  assert.equal(s.line, 'Days with no incident reported: 29 of 30 days recorded');
  assert.equal(s.alt, 'Incident history: no incident reported on 29 of 30 days recorded; the 60 days before records began are not recorded.');
  assert.match(s.title, /^Status · records began on /);
});

test('complete history: 90 recorded marks and the same kind of summary', () => {
  const s = statusStrip(read(90));
  assert.equal(s.cells.length, 90);
  assert.equal(s.cells.some((c) => c.status === 'not_recorded'), false);
  assert.equal(s.alt, 'Incident history: no incident reported on 86 of 90 days recorded.');
  assert.equal(s.title, 'Status');
});

test('the strip fits its card: one equal column per day below 640 px, the 90 marks of 3 px from 640 px', () => {
  const src = readFileSync(resolve(process.cwd(), 'frontend/src/pages/site/TrustCenter.jsx'), 'utf8');
  const reader = src.slice(src.indexOf('function DayReader'), src.indexOf('function IncidentDays'));
  // Mutation checked: the grid without `minmax(0, 1fr)` columns, or marks that keep `flex-none` below sm, widens the page again.
  assert.match(reader, /gridTemplateColumns: `repeat\(\$\{n\}, minmax\(0, 1fr\)\)`/, 'phone: one shrinkable column per day');
  assert.match(reader, /className="grid h-11 min-w-0 [^"]*gap-x-px[^"]*sm:flex sm:h-8 sm:w-fit sm:gap-\[2px\]/, 'grid with 1 px gaps, then the fixed strip from sm');
  assert.match(reader, /block h-7 min-w-0 rounded-\[1px\] sm:h-6 sm:w-\[3px\] sm:flex-none sm:rounded-sm/, 'a mark shrinks on a phone and is 3 px from sm');
  assert.doesNotMatch(reader, /className=\{`inline-block h-6 w-\[3px\] flex-none/, 'no mark is a fixed 3 px at every width any more');
  assert.match(reader, /role="slider" tabIndex=\{0\} aria-label="Incident history, one day at a time" aria-describedby="trust-status-summary"/);
  // A Not recorded day keeps its own mark on a phone: a 1 px dashed line, never a good day (Q3 A).
  assert.match(src, /not_recorded: 'w-px justify-self-center bg-\[repeating-linear-gradient/);
  // Previous day / Next day are 44 px on a phone and with a coarse pointer, 32 px with a fine pointer from sm.
  assert.match(src, /const NAV_BTN = 'grid h-11 w-11 [^']*sm:h-8 sm:w-8 [^']*pointer-coarse:h-11 pointer-coarse:w-11/);
  // The text summary, legend in words and Status page link stay.
  assert.match(src, /data-testid="trust-status-count">\{s\.line\}/);
  for (const word of ['No incident reported', 'Incident reported', 'Outage reported']) assert.ok(src.includes(`'${word}'`), word);
  assert.match(src, /<Link to="\/status" className=\{LINK\}>Status page ›<\/Link>/);
});

const iso = (i) => new Date(Date.UTC(2026, 8, 1) + i * DAY).toISOString().slice(0, 10); // i = 0 is Tue 1 Sep 2026
/** 90 days from 1 Sep 2026: the canvas's three incidents, and optionally records beginning on 31 Oct. */
function canvasRead({ partial = false, incidents = true } = {}) {
  const at = (d, m) => Math.round((Date.UTC(2026, m - 1, d) - Date.UTC(2026, 8, 1)) / DAY);
  const since = partial ? at(31, 10) : 0;
  const paint = { [at(14, 9)]: 'degraded', [at(15, 9)]: 'degraded', [at(8, 10)]: 'down', [at(12, 11)]: 'degraded' };
  const history = Array.from({ length: 90 }, (_, i) => ({ day: iso(i), status: i < since ? 'not_recorded' : (paint[i] || 'no_incident') }));
  const list = [
    { title: '[Slow sign-in for some members]', status: 'resolved', severity: 'minor', created_at: `${iso(at(12, 11))} 09:00:00`, resolved_at: `${iso(at(12, 11))} 11:00:00` },
    { title: '[Data room downloads unavailable]', status: 'resolved', severity: 'critical', created_at: `${iso(at(8, 10))} 07:00:00`, resolved_at: `${iso(at(8, 10))} 09:30:00` },
    { title: '[Delayed email notifications]', status: 'resolved', severity: 'minor', created_at: `${iso(at(14, 9))} 22:00:00`, resolved_at: `${iso(at(15, 9))} 06:00:00` },
  ];
  return { status: 'ready', data: { services: [{ key: 'api', label: 'API', monitoring: 'monitored', records_since: iso(since), history }], ...(incidents ? { incidents: list } : {}) } };
}

test('incidentSpans: each incident runs from its first day through resolved_at; an open one through the last day; no list is null', () => {
  // Mutations checked: `to` taken from created_at → the second day of the email incident is not covered;
  // a missing list read as [] → "none" is claimed; an open incident ending on its first day → `open` spans one day.
  const s = statusStrip(canvasRead());
  assert.deepEqual(s.incidents.map((x) => [x.from, x.to, x.status, x.severity]), [
    ['2026-11-12', '2026-11-12', 'degraded', 'Minor'], ['2026-10-08', '2026-10-08', 'down', 'Critical'], ['2026-09-14', '2026-09-15', 'degraded', 'Minor'],
  ]);
  assert.equal(statusStrip(canvasRead({ incidents: false })).incidents, null, 'a read without the list never says "none"');
  const open = canvasRead();
  open.data.incidents = [{ title: 'Search slow', status: 'investigating', severity: 'major', created_at: `${iso(88)} 08:00:00`, resolved_at: null }];
  open.data.services[0].history[88].status = 'degraded';
  open.data.services[0].history[89].status = 'degraded';
  assert.deepEqual(incidentSpans(open, statusStrip(open).cells).map((x) => [x.from, x.to, x.open]), [[iso(88), iso(89), true]]);
  // An incident that paints none of the strip's days (another service, or before the window) is left out.
  const elsewhere = canvasRead();
  elsewhere.data.incidents = [{ title: 'Elsewhere', status: 'resolved', severity: 'minor', created_at: `${iso(20)} 08:00:00`, resolved_at: `${iso(20)} 09:00:00` }];
  assert.deepEqual(statusStrip(elsewhere).incidents, []);
});

test('stripDay: the line names the day, its word, and each incident covering it, the second day by resolved_at', () => {
  // Mutations checked: "began this day" on every day → the 15 Sep line changes; a Not recorded day read as no incident → its word changes.
  const s = statusStrip(canvasRead({ partial: true }));
  const idx = (day) => s.cells.findIndex((c) => c.day === day);
  assert.deepEqual(stripDay(s, idx('2026-11-12')), {
    day: '2026-11-12', label: 'Thu 12 Nov 2026', status: 'degraded', word: 'Incident reported',
    notes: ['[Slow sign-in for some members] · Minor · began this day'], valueText: '12 Nov 2026: Incident reported',
  });
  assert.deepEqual(stripDay(s, idx('2026-10-03')).notes, ['Before records began on 31 Oct 2026.']);
  assert.equal(stripDay(s, idx('2026-10-03')).word, 'Not recorded');
  const full = statusStrip(canvasRead());
  const day15 = stripDay(full, full.cells.findIndex((c) => c.day === '2026-09-15'));
  assert.deepEqual(day15.notes, ['[Delayed email notifications] · began 14 Sep 2026'], 'the second day of an incident is named exactly');
  assert.deepEqual(stripDay(full, 0).notes, [], 'a clear day has no second row');
  assert.equal(stripDay(full, 90), null);
  assert.equal(weekdayWord('2026-09-01'), 'Tue 1 Sep 2026');
  assert.deepEqual([spanWord('2026-09-14', '2026-09-15'), spanWord('2026-09-30', '2026-10-02'), spanWord('2026-10-08', '2026-10-08')],
    ['14–15 Sep 2026', '30 Sep – 2 Oct 2026', '8 Oct 2026']);
});

test('stripKey and stripIndexAt: the keys of TRU25C and the day under a finger', () => {
  // Mutations checked: Page Up/Down moving one day → the 7-day asserts fail; the first press not choosing the last day.
  assert.equal(stripKey('ArrowLeft', null, 90), 89, 'the first press chooses the last day');
  assert.equal(stripKey('ArrowRight', null, 90), 89);
  assert.equal(stripKey('ArrowLeft', 10, 90), 9);
  assert.equal(stripKey('ArrowRight', 89, 90), 89, 'never past the last day');
  assert.equal(stripKey('PageUp', 20, 90), 13);
  assert.equal(stripKey('PageDown', 85, 90), 89);
  assert.equal(stripKey('Home', 40, 90), 0);
  assert.equal(stripKey('End', 0, 90), 89);
  assert.equal(stripKey('Enter', 4, 90), undefined, 'a key the strip does not take is left to the page');
  assert.equal(stripIndexAt(0, 320, 90), 0);
  assert.equal(stripIndexAt(319.9, 320, 90), 89);
  assert.equal(stripIndexAt(160, 320, 90), 45);
  assert.equal(stripIndexAt(-4, 320, 90), 0, 'a drag past the edge keeps the first day');
  assert.equal(stripIndexAt(10, 0, 90), null);
});

async function mountTrust(read) {
  const restore = installDocument();
  const meta = { getAttribute: () => '', setAttribute() {}, remove() {} };
  document.head = { querySelector: () => meta, appendChild() {} };
  document.getElementById = () => null;
  document.documentElement = { dataset: {}, classList: { contains: () => false, add() {}, remove() {} } };
  const previous = { fetch: globalThis.fetch, matchMedia: globalThis.matchMedia };
  const json = (b) => new Response(JSON.stringify(b), { status: 200, headers: { 'Content-Type': 'application/json' } });
  const reads = readCounter();
  globalThis.fetch = reads.wrap(async (u) => (new URL(String(u), 'http://x').pathname === '/api/public/status' ? json(read.data) : new Response('{}', { status: 404 })));
  globalThis.matchMedia = () => ({ matches: true, addEventListener() {}, removeEventListener() {} });
  if (globalThis.window) window.matchMedia = globalThis.matchMedia;
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => { root.render(React.createElement(MemoryRouter, { initialEntries: ['/trust'] }, React.createElement(TrustCenter, {}))); });
  const walk = (n) => [n, ...(n.childNodes || []).flatMap(walk)];
  const textOf = (n) => (n?.nodeType === 3 ? n.textContent || '' : n?.childNodes?.length ? n.childNodes.map(textOf).join('') : n?.textContent || '');
  const props = (n) => Object.entries(n).find(([k]) => k.startsWith('__reactProps$'))?.[1] || {};
  const byId = (id) => walk(container).find((n) => props(n)['data-testid'] === id);
  const byLabel = (label) => walk(container).find((n) => props(n)['aria-label'] === label);
  // D5614: wait for the status read to answer and the strip to draw, not for a number of turns.
  await waitForAct(() => reads.out === 0 && Boolean(byId('trust-status-cells')), { label: 'the Trust center status strip' });
  return {
    textOf: (id) => textOf(byId(id)), props: (id) => props(byId(id)),
    key: (key) => act(async () => { props(byId('trust-status-cells')).onKeyDown({ key, preventDefault() {} }); }),
    press: (label) => act(async () => { props(byLabel(label)).onClick({ preventDefault() {} }); }),
    disabled: (label) => props(byLabel(label)).disabled,
    async close() { await act(async () => root.unmount()); globalThis.fetch = previous.fetch; globalThis.matchMedia = previous.matchMedia; restore(); },
  };
}

test('the page: keys and Previous/Next choose a day, the line says it, and Days with an incident lists each in words', async () => {
  // Mutations checked: onKeyDown not wired → the line keeps the hint; Next day not disabled on the last day; the
  // incident list dropped → its testid is missing.
  const v = await mountTrust(canvasRead());
  try {
    assert.match(v.textOf('trust-status-day'), /Tap or drag the history to read one day/);
    assert.equal(v.props('trust-status-cells')['aria-valuetext'], 'No day chosen');
    await v.key('End');
    assert.match(v.textOf('trust-status-day'), /^Sun 29 Nov 2026●No incident reported/);
    assert.equal(v.props('trust-status-cells')['aria-valuenow'], 90);
    assert.equal(v.disabled('Next day'), true, 'Next day is disabled on the last day');
    await v.key('Home');
    assert.equal(v.disabled('Previous day'), true);
    for (let i = 0; i < 13; i += 1) await v.press('Next day');
    assert.match(v.textOf('trust-status-day'), /^Mon 14 Sep 2026▲Incident reported\[Delayed email notifications\] · Minor · began this day‹›$/);
    await v.key('ArrowRight');
    assert.match(v.textOf('trust-status-day'), /\[Delayed email notifications\] · began 14 Sep 2026‹›$/);
    assert.equal(v.props('trust-status-cells')['aria-valuetext'], '15 Sep 2026: Incident reported');
    const list = v.textOf('trust-status-incidents');
    assert.match(list, /^Days with an incident12 Nov 2026▲Incident reported\[Slow sign-in for some members\]8 Oct 2026✕Outage reported/);
    assert.match(list, /14–15 Sep 2026▲Incident reported\[Delayed email notifications\]$/);
  } finally { await v.close(); }
});
