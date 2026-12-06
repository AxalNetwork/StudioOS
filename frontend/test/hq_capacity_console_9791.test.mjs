/**
 * D9791 (#9791) — HQ › Platform › Capacity, boards PL-13 to PL-16 of
 * `design/incoming/Platform v2 Capacity and Incidents Page.dc.html`.
 *
 *   · The trend window is one of 7, 30, 90 or 365 days and round-trips through `?days=`: the page reads the window
 *     from the URL, asks the history for it, and a pick writes it back.
 *   · A day with no reading, or one that could not be read, is a gap: no value, a break in the line, a hollow marker,
 *     and "Gap" in the table. Never 0.
 *   · The mute goes through the two-step check (the global StepUpModal, reached through `request()`'s 403
 *     `step_up_required`), and every refusal keeps the sheet open with the hours and reason as typed.
 *   · An Admin who is not a Super Admin sees the refusal, and so does a branch.
 *   · An unreadable figure makes the level Unknown; an empty queue says "No message waiting", never 0 s; an unreadable
 *     alerts read is not an empty list.
 *
 * Synthetic figures and bracketed reasons only. Every read and write is a local stub; nothing leaves the process.
 *
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/hq_capacity_console_9791.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { installDocument } from './_contracts_dom.mjs';
import CapacityConsole, { DailyChart } from '../src/pages/hq/CapacityConsole.jsx';
import { capacitySummary } from '../src/pages/hq/CapacityOverviewRow.jsx';
import {
  dailyPoints, figure, gapDays, levelBand, muteCheck, muteFailure, parseWindow, projectionWords, refusalOf, windowSearch,
} from '../src/pages/hq/capacityModel.js';

const h = React.createElement;
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const raw = (p) => readFileSync(resolve(process.cwd(), p), 'utf8');

/* ── sample payloads, shaped as `routes/admin_platform.ts` sends them ───── */

const T_AGE = { warning: 900, critical: 3600, hysteresis: 0.1, basis: 'HQ policy' };
const metric = (key, label, unit, value, o = {}) => ({
  key, label, unit, source: '[source]', scope: 'deployment', value, availability: 'measured', reason: null, level: 'ok',
  thresholds: null, last_success_at: '2026-11-29T14:20:00Z', ...o,
});
function reading(o = {}) {
  const metrics = [
    metric('d1.size_bytes', 'D1 database size', 'bytes', 5.19e9, { level: 'warning', thresholds: { warning: 5e9, critical: 7.5e9, hysteresis: 0.02, basis: 'HQ policy' } }),
    metric('queue.job.backlog_messages', 'Job queue backlog', 'messages', 1830),
    metric('queue.job.backlog_bytes', 'Job queue backlog size', 'bytes', 2.41e6),
    metric('queue.job.oldest_age_seconds', 'Job queue oldest message age', 'seconds', 2520, { level: 'warning', thresholds: T_AGE }),
    metric('queue.agent.backlog_messages', 'Agent queue backlog', 'messages', 0),
    metric('queue.agent.backlog_bytes', 'Agent queue backlog size', 'bytes', 0),
    metric('queue.agent.oldest_age_seconds', 'Agent queue oldest message age', 'seconds', null, { availability: 'none_waiting', reason: 'No message is waiting.', thresholds: T_AGE }),
    metric('dr.restore.last_verified_age_seconds', 'Last verified restore age', 'seconds', 33 * 86400, { level: 'warning', thresholds: { warning: 32 * 86400, critical: 64 * 86400 } }),
    metric('ai.settlement.without_usage_row', 'Settled AI charges without a usage row', 'count', 0),
    ...(o.metrics || []),
  ].filter((m) => !(o.drop || []).includes(m.key)).map((m) => ({ ...m, ...(o.patch?.[m.key] || {}) }));
  return {
    observed_at: '2026-11-29T14:22:00Z', scope: 'hq', level: 'warning', d1_limit_bytes: 10e9, d1_limit_basis: 'plan limit',
    d1_policy_note: '[note]', metrics, bindings: [{ name: 'DB', kind: 'D1', present: true }, { name: 'JOB_QUEUE', kind: 'Queue', present: true }],
    not_read_here: Array.from({ length: 11 }, (_, i) => ({ key: `[key.${i}]`, reason: `[reason ${i}]` })),
  };
}
const ALERT = { id: 7, metric_key: 'd1.size_bytes', severity: 'warning', state: 'open', opened_at: '2026-11-24T04:11:00Z', last_seen_at: '2026-11-29T14:11:00Z', last_value: 5.19e9, cleared_at: null, muted_until: null, mute_reason: null, muted: false };
const MUTED = { ...ALERT, id: 8, metric_key: 'dr.restore.last_verified_age_seconds', last_value: 33 * 86400, muted: true, muted_until: '2026-12-04T14:00:00Z', mute_reason: '[Next drill booked]' };
const alertsOk = (o = {}) => ({ state: 'ok', open: [ALERT, MUTED], cleared: [], ...o });
function historyOk(days, o = {}) {
  const to = '2026-11-29';
  const from = new Date(Date.parse(`${to}T00:00:00Z`) - (days - 1) * 86_400_000).toISOString().slice(0, 10);
  return {
    state: 'ok', window_days: days, from, to,
    series: [{ key: 'd1.size_bytes', unit: 'bytes', last_measured_at: '2026-11-29T04:11:00Z', points: [] }],
    d1_projection: { state: 'insufficient', points_used: 0, window_days: days, basis: '[basis]' }, ...o,
  };
}

/* ── the harness: a stub fetch, the real `request()`, a router ─────────── */

let where = null;
function Where() { where = useLocation(); return null; }

async function mount({ url = '/admin/platform/capacity', routes = [] } = {}) {
  const restoreDoc = installDocument('', { focus: true });
  const listeners = new Map();
  const prevDispatch = globalThis.dispatchEvent;
  globalThis.addEventListener = (t, fn) => { listeners.set(t, [...(listeners.get(t) || []), fn]); };
  globalThis.removeEventListener = (t, fn) => { listeners.set(t, (listeners.get(t) || []).filter((f) => f !== fn)); };
  globalThis.dispatchEvent = (ev) => { for (const fn of listeners.get(ev.type) || []) fn(ev); return true; };
  const previous = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (u, o = {}) => {
    const path = String(u); const method = o.method || 'GET'; const body = o.body ? JSON.parse(o.body) : null;
    calls.push({ path, method, body });
    for (const [re, answer] of routes) if (re.test(`${method} ${path}`)) return answer(path, body, calls);
    return json({ detail: 'no stub' }, 500);
  };
  const container = document.createElement('div'); document.body.appendChild(container);
  const root = createRoot(container);
  const settle = async () => { for (let i = 0; i < 10; i += 1) await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };
  await act(async () => root.render(h(MemoryRouter, { initialEntries: [url] }, h(Where), h(CapacityConsole, { now: Date.parse('2026-11-29T14:22:00Z') }))));
  await settle();
  const props = (n) => Object.entries(n).find(([k]) => k.startsWith('__reactProps$'))?.[1] || {};
  const nodes = () => { const walk = (n) => [n, ...(n.childNodes || []).flatMap(walk)]; return walk(document.body); };
  const all = (id) => nodes().filter((n) => props(n)['data-testid'] === id);
  const by = (id) => all(id)[0];
  const text = (n) => (n?.nodeType === 3 ? n.textContent : (n?.childNodes || []).map(text).join('') || n?.textContent || '');
  return {
    calls, by, all, props, settle, listeners, text: (n) => text(n ?? document.body),
    press: async (n) => { assert.ok(n, 'no such node'); await act(async () => { await props(n).onClick?.({ preventDefault() {}, currentTarget: n }); }); await settle(); },
    change: async (n, value) => { assert.ok(n, 'no such node'); await act(async () => { props(n).onChange?.({ target: { value } }); }); await settle(); },
    async unmount() {
      await act(async () => root.unmount());
      globalThis.fetch = previous; globalThis.dispatchEvent = prevDispatch; restoreDoc();
    },
  };
}

const READ = [/GET \/api\/admin\/platform\/capacity$/, () => json(reading())];
const ALERTS = [/GET \/api\/admin\/platform\/capacity\/alerts$/, () => json(alertsOk())];
const HISTORY = [/GET \/api\/admin\/platform\/capacity\/history\?days=(\d+)$/, (p) => json(historyOk(Number(p.match(/days=(\d+)/)[1])))];
const historyCalls = (calls) => calls.filter((c) => c.path.includes('/capacity/history')).map((c) => Number(c.path.match(/days=(\d+)/)[1]));

/* ── the trend window and the URL ───────────────────────────────────────── */

test('the trend window round-trips through ?days=: read, asked for, written back on a pick', async () => {
  assert.equal(parseWindow('?days=30'), 30);
  assert.equal(parseWindow('?days=365&alert=7'), 365);
  assert.equal(parseWindow(''), 90, 'no window is the default 90');
  for (const bad of ['?days=12', '?days=0', '?days=abc', '?days=', '?days=90.5']) assert.equal(parseWindow(bad), 90, bad);
  assert.equal(windowSearch('?alert=7&days=30', 7), '?alert=7&days=7', 'a pick keeps every other parameter');
  assert.equal(parseWindow(windowSearch('', 365)), 365);

  const m = await mount({ url: '/admin/platform/capacity?days=30', routes: [READ, ALERTS, HISTORY] });
  try {
    assert.deepEqual(historyCalls(m.calls), [30], 'the history is asked for the window in the URL');
    assert.equal(m.props(m.by('cap-window-30'))['aria-checked'], true);
    assert.equal(m.props(m.by('cap-window-90'))['aria-checked'], false);
    assert.equal(m.props(m.by('cap-trend'))['data-days'], 30);
    await m.press(m.by('cap-window-365'));
    assert.equal(where.search, '?days=365', 'a pick writes the window to the URL');
    assert.deepEqual(historyCalls(m.calls), [30, 365], 'and the history is read again for it');
    assert.equal(m.props(m.by('cap-window-365'))['aria-checked'], true);
  } finally { await m.unmount(); }

  const d = await mount({ url: '/admin/platform/capacity?days=12', routes: [READ, ALERTS, HISTORY] });
  try { assert.deepEqual(historyCalls(d.calls), [90], 'a window that is not offered reads as 90, never as sent'); } finally { await d.unmount(); }
});

/* ── gaps, never zeros ──────────────────────────────────────────────────── */

test('an unreadable day, or a day with no snapshot, is a gap, never 0', () => {
  const hist = historyOk(7, {
    series: [{ key: 'd1.size_bytes', unit: 'bytes', last_measured_at: null, points: [
      { day: '2026-11-23', value: 4.9e9, availability: 'measured', level: 'ok' },
      { day: '2026-11-24', value: null, availability: 'unavailable', level: 'unknown' },
      // 25 Nov has no row at all
      { day: '2026-11-26', value: 5.0e9, availability: 'measured', level: 'warning' },
      { day: '2026-11-27', value: 0, availability: 'unavailable', level: 'unknown' },
      { day: '2026-11-28', value: 5.1e9, availability: 'measured', level: 'warning' },
      { day: '2026-11-29', value: 5.19e9, availability: 'measured', level: 'warning' },
    ] }],
  });
  const pts = dailyPoints(hist, 'd1.size_bytes');
  assert.equal(pts.length, 7, 'one point a day across the whole window');
  assert.deepEqual(gapDays(pts), ['2026-11-24', '2026-11-25', '2026-11-27']);
  for (const p of pts.filter((x) => x.gap)) assert.equal(p.value, null, `${p.day} carries no value`);
  assert.equal(pts.find((p) => p.day === '2026-11-27').value, null, 'an unavailable row that sent 0 is still a gap');
  assert.equal(pts[0].value, 4.9e9);

  const svg = renderToStaticMarkup(h(DailyChart, { points: pts, max: 10e9, fmt: String, label: '[D1]', testid: 'c' }));
  const d = svg.match(/data-testid="c-path" d="([^"]+)"/)?.[1] || svg.match(/d="([^"]+)"[^>]*data-testid="c-path"/)?.[1];
  assert.ok(d, 'the line is drawn');
  assert.equal((d.match(/M/g) || []).length, 3, 'the line breaks at each gap: three runs, no stroke through them');
  assert.equal((svg.match(/data-gap=/g) || []).length, 3, 'each gap has its hollow marker');
  const baseline = 220 - 24; // the chart's own baseline (H − pb)
  for (const seg of d.trim().split(/(?=[ML])/)) {
    const y = Number(seg.trim().split(' ')[1]);
    assert.notEqual(Math.round(y), baseline, 'no measured point is drawn at 0');
  }
});

test('the D1 table view says Gap for a day with no reading, and the trend states are told apart', async () => {
  const gapped = [/GET \/api\/admin\/platform\/capacity\/history/, () => json(historyOk(7, {
    series: [{ key: 'd1.size_bytes', unit: 'bytes', last_measured_at: '2026-11-29T04:11:00Z', points: [{ day: '2026-11-29', value: 5.19e9, availability: 'measured', level: 'warning' }] }],
  }))];
  const m = await mount({ url: '/admin/platform/capacity?days=7', routes: [READ, ALERTS, gapped] });
  try {
    await m.press(m.by('cap-d1-table-toggle'));
    const table = m.text(m.by('cap-d1-table'));
    assert.equal((table.match(/Gap/g) || []).length, 6, 'six days with no row read Gap');
    assert.match(table, /2026-11-29.*5\.19 GB/);
    assert.doesNotMatch(table, /\b0 B\b/, 'a gap is never 0');
    assert.match(m.text(m.by('cap-d1-gaps')), /Not readable that day \(6 days\)/);
  } finally { await m.unmount(); }

  const nr = await mount({ routes: [READ, ALERTS, [/history/, () => json({ ...historyOk(90), state: 'not_recorded', series: [] })]] });
  try { assert.match(nr.text(nr.by('cap-trend-not-recorded')), /No daily reading is stored yet\./); } finally { await nr.unmount(); }

  const un = await mount({ routes: [READ, ALERTS, [/history/, () => json({ state: 'unreadable', reason: '[r]', detail: '[r]' }, 503)]] });
  try {
    const box = un.text(un.by('cap-trend-unreadable'));
    assert.match(box, /The capacity history could not be read\./);
    assert.match(box, /HTTP 503/);
    assert.equal(un.by('cap-d1-chart'), undefined, 'no line is drawn, flat or otherwise');
    assert.ok(un.by('cap-level'), 'the live reading still shows');
  } finally { await un.unmount(); }
});

test('the projection names a month only when projected, and always says it is a trend, not a forecast', () => {
  const p = projectionWords({ state: 'projected', projected_month: '2027-04', confidence: 'medium', growth_bytes_per_day: 38e6, r2: 0.97, points_used: 87, window_days: 90, basis: '[b]' }, 10e9);
  assert.equal(p.month, '2027-04');
  assert.match(p.body, /At the growth of the last 87 measured days, D1 reaches 10 GB in 2027-04\. Confidence: Medium\. Growth 38 MB a day, R² 0\.97\./);
  for (const s of ['insufficient', 'not_growing', 'at_limit', 'beyond_horizon']) assert.equal(projectionWords({ state: s, points_used: 4 }, 10e9).month, null, s);
  assert.match(projectionWords({ state: 'insufficient', points_used: 4 }, 10e9).detail, /^Has 4\./);
});

/* ── the reading ────────────────────────────────────────────────────────── */

test('an unreadable figure makes the level Unknown; an empty queue is "No message waiting", never 0 s', async () => {
  const r = reading({ patch: { 'd1.size_bytes': { value: null, availability: 'unavailable', reason: '[D1 did not answer]', level: 'unknown' } } });
  const band = levelBand(r, { state: 'ok', open: [] });
  assert.equal(band.level, 'unknown', 'never OK while a figure is unreadable');
  assert.equal(band.note, "Can't be judged while 1 figure is unreadable. Don't treat this as OK.");
  assert.deepEqual(band.line[0], ['D1', 'Unreadable']);
  assert.equal(figure(r.metrics[0]).text, null, 'an unreadable figure has no number');
  assert.equal(figure(reading().metrics.find((m) => m.key === 'queue.agent.oldest_age_seconds')).text, 'No message waiting');

  const m = await mount({ routes: [[/GET \/api\/admin\/platform\/capacity$/, () => json(r)], ALERTS, HISTORY] });
  try {
    assert.equal(m.props(m.by('cap-level'))['data-level'], 'unknown');
    assert.match(m.text(m.by('cap-db-unreadable')), /D1 size could not be read\. \[D1 did not answer\] This is not 0 and not OK\./);
    assert.match(m.text(m.by('cap-queue.agent-oldest')), /No message waiting/);
    assert.doesNotMatch(m.text(m.by('cap-queue.agent-oldest')), /0 s/);
  } finally { await m.unmount(); }
});

test('an unreadable alerts read is not an empty list; no alert at all says None open', async () => {
  const m = await mount({ routes: [READ, [/alerts$/, () => json({ state: 'unreadable', reason: '[r]', detail: '[r]' }, 503)], HISTORY] });
  try {
    assert.match(m.text(m.by('cap-alerts-unreadable')), /The capacity alerts could not be read\. This is not an empty list\./);
    assert.equal(m.by('cap-alerts-none'), undefined);
    assert.equal(m.by('cap-open-alerts'), undefined, 'no strip and no count are drawn');
    assert.match(m.text(m.by('cap-level')), /Open alerts Unreadable/);
  } finally { await m.unmount(); }
  const n = await mount({ routes: [READ, [/alerts$/, () => json(alertsOk({ open: [], cleared: [] }))], HISTORY] });
  try { assert.match(n.text(n.by('cap-alerts-none')), /No capacity alert has opened\./); } finally { await n.unmount(); }
});

test('who muted is ◇ until the read returns it, and the Eadwyn controls are ◇, never working', async () => {
  const m = await mount({ routes: [READ, ALERTS, HISTORY] });
  try {
    assert.match(m.text(m.by('cap-muted-by-8')), /◇ who muted · not returned yet/);
    for (const id of ['cap-correlate']) {
      const b = m.by(id);
      assert.equal(m.props(b)['aria-disabled'], 'true');
      assert.match(m.text(b), /◇/);
    }
    assert.ok(m.by('cap-mute-7'), 'the open, unmuted alert offers Mute');
    assert.equal(m.by('cap-mute-8'), undefined, 'a muted alert does not');
  } finally { await m.unmount(); }
  const w = await mount({ routes: [READ, [/alerts$/, () => json(alertsOk({ open: [{ ...MUTED, muted_by_name: '[Ada Super]' }] }))], HISTORY] });
  try { assert.match(w.text(w.by('cap-muted-by-8')), /muted by \[Ada Super\]/); } finally { await w.unmount(); }
});

/* ── the mute ───────────────────────────────────────────────────────────── */

const MUTE = /POST \/api\/admin\/platform\/capacity\/alerts\/7\/mute$/;
const REASON = '[Growth is steady; a review is planned]';
// The modal answers after the event, as StepUpModal does; `request()` keeps one check in flight across callers.

async function openSheet(m, { hours = '24', reason = REASON } = {}) {
  await m.press(m.by('cap-mute-7'));
  assert.ok(m.by('cap-mute-sheet'), 'the sheet opens');
  if (hours !== null) await m.press(m.by(`cap-mute-dur-${hours}`));
  await m.change(m.by('cap-mute-reason'), reason);
}
const posts = (m) => m.calls.filter((c) => c.method === 'POST');
function keptOpen(m, hours, why) {
  assert.ok(m.by('cap-mute-sheet'), `${why}: the sheet stays open`);
  assert.equal(m.props(m.by('cap-mute-reason')).value, REASON, `${why}: the reason is kept`);
  assert.equal(m.props(m.by(`cap-mute-dur-${hours}`))['aria-checked'], true, `${why}: the hours are kept`);
}

test('the mute asks for the two-step check; a cancelled check saves nothing and keeps the sheet open', async () => {
  const m = await mount({ routes: [READ, ALERTS, HISTORY, [MUTE, () => json({ detail: 'Step-up required', code: 'step_up_required', ttl_minutes: 15 }, 403)]] });
  try {
    let asked = 0;
    m.listeners.set('studioos:step_up_required', [(ev) => { asked += 1; ev.detail.ack = true; setTimeout(() => ev.detail.done(false), 0); }]);
    await openSheet(m);
    await m.press(m.by('cap-mute-save'));
    assert.equal(asked, 1, 'the two-step check was asked for');
    assert.equal(posts(m).length, 1, 'nothing is retried after a cancel');
    assert.deepEqual(posts(m)[0].body, { hours: 24, reason: REASON });
    assert.equal(m.text(m.by('cap-mute-banner')), '!Not muted. The two-step check was not completed.');
    keptOpen(m, 24, 'cancelled check');
    assert.equal(m.by('cap-toast'), undefined);
  } finally { await m.unmount(); }
});

test('a completed two-step check retries the mute once, closes the sheet and says until when', async () => {
  let n = 0;
  const m = await mount({ routes: [READ, ALERTS, HISTORY, [MUTE, () => (++n === 1
    ? json({ detail: 'Step-up required', code: 'step_up_required' }, 403)
    : json({ ok: true, muted_until: '2026-12-02T14:22:00Z' }))]] });
  try {
    m.listeners.set('studioos:step_up_required', [(ev) => { ev.detail.ack = true; setTimeout(() => ev.detail.done(true), 0); }]);
    await openSheet(m, { hours: '72' });
    await m.press(m.by('cap-mute-save'));
    assert.equal(posts(m).length, 2, 'the original mute is sent again after the check');
    assert.equal(m.by('cap-mute-sheet'), undefined, 'a saved mute closes the sheet');
    assert.equal(m.text(m.by('cap-toast')), '✓Notices for D1 database size are muted until Wed 2 Dec 14:22 UTC.');
    assert.equal(m.calls.filter((c) => c.path.endsWith('/capacity/alerts')).length, 2, 'the alerts are read again');
  } finally { await m.unmount(); }
});

test('each refused mute keeps the sheet open with what was typed', async () => {
  const cases = [
    [404, { detail: 'Alert not found, or it has already cleared.' }, 'This alert has already cleared. Nothing to mute.', 'cap-mute-banner'],
    [503, { detail: 'The alert could not be muted. Nothing changed.' }, 'The alert could not be muted. Nothing changed.', 'cap-mute-banner'],
    [400, { detail: 'Say why this alert is muted (5 to 500 characters).' }, 'Say why this alert is muted (5 to 500 characters).', 'cap-mute-reason-error'],
    [400, { detail: 'hours must be a whole number from 1 to 168.' }, 'Enter whole hours from 1 to 168.', 'cap-mute-hours-error'],
    [403, { detail: 'Two-factor sign-in required', code: 'factor_required' }, 'Not muted. Two-factor sign-in required', 'cap-mute-banner'],
  ];
  for (const [status, body, words, where] of cases) {
    const m = await mount({ routes: [READ, ALERTS, HISTORY, [MUTE, () => json(body, status)]] });
    try {
      await openSheet(m, { hours: '4' });
      await m.press(m.by('cap-mute-save'));
      assert.equal(posts(m).length, 1, `${status}: sent once`);
      assert.match(m.text(m.by(where)), new RegExp(words.replace(/[.()]/g, '\\$&')), `${status}: ${words}`);
      keptOpen(m, 4, `${status} ${where}`);
      assert.equal(m.props(m.by('cap-mute-save')).disabled, status === 404, `${status}: Mute is ${status === 404 ? 'off: nothing to mute' : 'still offered'}`);
    } finally { await m.unmount(); }
  }
  // A dropped connection is a failure too, never a silent close.
  const net = await mount({ routes: [READ, ALERTS, HISTORY, [MUTE, () => { throw new TypeError('Failed to fetch'); }]] });
  try {
    await openSheet(net, { hours: '4' });
    await net.press(net.by('cap-mute-save'));
    assert.match(net.text(net.by('cap-mute-banner')), /The alert could not be muted\. Nothing changed\./);
    keptOpen(net, 4, 'network');
  } finally { await net.unmount(); }
});

test('hours outside 1 to 168 and a short reason are refused before anything is sent', async () => {
  assert.deepEqual(muteCheck('200', REASON), { hours: 'Enter whole hours from 1 to 168.' });
  assert.deepEqual(muteCheck('1.5', REASON), { hours: 'Enter whole hours from 1 to 168.' });
  assert.deepEqual(muteCheck('', REASON), { hours: 'Enter whole hours from 1 to 168.' });
  assert.deepEqual(muteCheck('168', 'abcd'), { reason: 'Say why this alert is muted (5 to 500 characters).' });
  assert.deepEqual(muteCheck('1', '  abcde  '), {});
  assert.deepEqual(muteCheck('1', 'x'.repeat(501)), { reason: 'Say why this alert is muted (5 to 500 characters).' });
  assert.equal(muteFailure({ status: 403, code: 'step_up_required' }).kind, 'step_up');

  const m = await mount({ routes: [READ, ALERTS, HISTORY, [MUTE, () => json({ ok: true, muted_until: '2026-12-02T14:22:00Z' })]] });
  try {
    await openSheet(m, { hours: null });
    await m.change(m.by('cap-mute-hours'), '200');
    await m.press(m.by('cap-mute-save'));
    assert.equal(posts(m).length, 0, 'nothing is sent');
    assert.match(m.text(m.by('cap-mute-hours-error')), /Enter whole hours from 1 to 168\./);
    assert.equal(m.props(m.by('cap-mute-hours')).value, '200', 'the hours as typed are kept');
    assert.equal(m.props(m.by('cap-mute-reason')).value, REASON);
    await m.change(m.by('cap-mute-hours'), '12');
    await m.change(m.by('cap-mute-reason'), 'abc');
    await m.press(m.by('cap-mute-save'));
    assert.equal(posts(m).length, 0);
    assert.match(m.text(m.by('cap-mute-reason-error')), /Say why this alert is muted/);
    assert.equal(m.by('cap-mute-hours-error'), undefined);
  } finally { await m.unmount(); }
});

/* ── refusals ───────────────────────────────────────────────────────────── */

test('an Admin who is not a Super Admin sees the refusal, and so does a branch', async () => {
  // The route: HQ only, so a plain admin gets the shared Super Admin card before any read.
  const routes = raw('frontend/src/routes/hqCapacity.jsx');
  assert.match(routes, /<Route path="\/admin\/platform\/capacity" element=\{guard\(\['admin'\], hqOnly\(<CapacityConsole \/>\)\)\} \/>/);
  assert.equal(refusalOf({ status: 403, message: 'Super admin required' }), 'admin');
  assert.equal(refusalOf({ status: 403, message: 'HQ only' }), 'branch');
  assert.equal(refusalOf({ status: 503 }), null, 'a failed read is not a refusal');

  // The page: a 403 from the read draws the refusal and nothing of the reading.
  const deny = (detail) => [/GET \/api\/admin\/platform\/capacity/, () => json({ detail }, 403)];
  const a = await mount({ routes: [deny('Super admin required')] });
  try {
    assert.match(a.text(a.by('cap-refused')), /Capacity is for HQ Super Admins\. Ask a Super Admin to add you\./);
    for (const id of ['cap-level', 'cap-open-alerts', 'cap-trend', 'cap-alerts', 'cap-refresh']) assert.equal(a.by(id), undefined, `${id} is not drawn`);
  } finally { await a.unmount(); }
  const b = await mount({ routes: [deny('HQ only')] });
  try {
    assert.equal(b.props(b.by('cap-refused'))['data-kind'], 'branch');
    assert.match(b.text(b.by('cap-refused')), /HQ only\. Capacity is read on HQ\./);
    assert.equal(b.by('cap-mute-7'), undefined, 'no Mute on a branch');
  } finally { await b.unmount(); }
});

/* ── loading, and the overview row ──────────────────────────────────────── */

test('while reading, the page says so in the real layout', async () => {
  const never = () => new Promise(() => {});
  const m = await mount({ routes: [[/capacity/, never]] });
  try {
    assert.equal(m.props(m.by('cap-level'))['data-level'], 'reading');
    assert.match(m.text(m.by('cap-level-word')), /Reading…/);
    assert.equal(m.text(m.by('cap-loading')), 'Reading capacity…');
  } finally { await m.unmount(); }
});

test('the overview row: the level and "D1 5.19 GB of 10 GB · n open alerts", never OK or 0 from a failed read', () => {
  assert.deepEqual(capacitySummary(reading(), alertsOk()), { level: 'warning', text: 'D1 5.19 GB of 10 GB · 2 open alerts' });
  assert.deepEqual(capacitySummary(reading(), null), { level: 'warning', text: 'D1 5.19 GB of 10 GB · alerts unreadable' });
  assert.equal(capacitySummary(null, null).level, 'unknown');
  assert.equal(capacitySummary(undefined, undefined).level, 'reading');
  const overview = raw('frontend/src/pages/hq/PlatformOverview.jsx');
  assert.match(overview, /<CapacityOverviewRow KV=\{KV\}/, 'the row sits in the Infrastructure block');
  assert.match(raw('frontend/src/pages/hq/platformOverviewModel.js'), /\['Capacity', '\/admin\/platform\/capacity'\]/, 'and in Detailed consoles');
});
