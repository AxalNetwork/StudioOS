/**
 * D9821 (#9821, part 1) — "Your security reports" on /help/tickets, to the Help Center v2 Security Reports canvas
 * (HC17 to HC21). The fixtures below have the exact shape main's `GET /api/help/security-reports/mine` returns
 * (captured through the real route on main `6bb787cf28`); every name and sentence in them is invented.
 *
 * Run with:  node --import ./frontend/test/_deck-loader.mjs --test frontend/test/security_reports_section_9821.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';

import {
  MEMBER_STATUS, memberStatus, timeline, dayOf, lastChanged, givenText,
  sectionFromRead, sectionFromError, followHref, reportFromSearch,
} from '../src/lib/securityReportsView.js';
import { SecurityReportsView, ReportDrawer, Timeline } from '../src/pages/docs/v2/SecurityReportsSection.jsx';
import { HelpTicketSheetView } from '../src/pages/docs/v2/HelpTicketSheet.jsx';

const row = (over) => ({
  uid: 'sec_aaaaaaaaaaaaaaaaaaaa', affected: '[Sample page: Invite link]', status: 'open', severity: null,
  what_happened: '[An invite link I revoked still let a former contractor join.]', how_to_reproduce: null, unreadable: false,
  created_at: '2026-11-27 09:14:00', updated_at: '2026-11-27 09:14:00', acknowledged_at: null, resolved_at: null,
  hq_note: null, hq_note_at: null, hq_note_unreadable: false, ...over,
});
const RECEIVED = row({});
const LOOKING = row({ uid: 'sec_bbbbbbbbbbbbbbbbbbbb', affected: '[Sample page: Data room activity log]', status: 'acknowledged', created_at: '2026-11-18 10:00:00', acknowledged_at: '2026-11-19 08:30:00', updated_at: '2026-11-19 08:30:00' });
const FIXED = row({ uid: 'sec_cccccccccccccccccccc', affected: '[Sample feature: Deck share link]', status: 'resolved', how_to_reproduce: '[Open a deck share link in a private window.]', created_at: '2026-11-10 12:00:00', acknowledged_at: '2026-11-10 13:00:00', resolved_at: '2026-11-14 16:00:00', updated_at: '2026-11-14 16:00:00' });
const CLOSED_STRAIGHT = row({ uid: 'sec_dddddddddddddddddddd', status: 'closed', resolved_at: '2026-11-28 09:00:00', updated_at: '2026-11-28 09:00:00' });
const MINE = { items: [RECEIVED, LOOKING, FIXED], submitted_last_24h: 1, submission_limit: 5 };

const draw = (el, path = '/help/tickets') => renderToStaticMarkup(h(MemoryRouter, { initialEntries: [path] }, el));
const view = (section, extra = {}) => draw(h(SecurityReportsView, { section, onOpen() {}, onRetry() {}, onReport() {}, ...extra }));

test('the four member words map from each HQ status, each with its one sentence (Q4 A)', () => {
  assert.deepEqual(Object.fromEntries(Object.entries(MEMBER_STATUS).map(([k, v]) => [k, v.word])),
    { open: 'Received', acknowledged: 'Being looked at', resolved: 'Fixed', closed: 'Closed' });
  assert.equal(memberStatus('closed').line, 'Closed without a fix, for example not a security issue.');
  assert.equal(memberStatus('triaged').word, 'Status not recognised', 'an unknown status is said as such, never mapped to a word');
  const html = view(sectionFromRead({ items: [RECEIVED, LOOKING, FIXED, CLOSED_STRAIGHT], submitted_last_24h: 0, submission_limit: 5 }));
  for (const w of ['Received', 'Being looked at', 'Fixed', 'Closed']) assert.match(html, new RegExp(`>${w}<`));
  assert.match(html, /The security team is looking at it\./);
});

test('the timeline shows recorded dates only; a missing date reads Not yet, never inferred from the status', () => {
  assert.deepEqual(timeline(RECEIVED).map((s) => [s.label, s.date]),
    [['Filed', '27 Nov 2026'], ['Looked at', null], ['Fixed or closed', null], ['Last changed', '27 Nov 2026']]);
  // Closed straight from Received: no acknowledged date was recorded, so Looked at stays Not yet.
  assert.deepEqual(timeline(CLOSED_STRAIGHT).map((s) => s.date), ['27 Nov 2026', null, '28 Nov 2026', '28 Nov 2026']);
  const html = draw(h(Timeline, { report: LOOKING }));
  assert.match(html, /data-step="looked" data-recorded="yes"/);
  assert.match(html, /data-step="done" data-recorded="no"[^]*?Not yet/);
  assert.equal(dayOf('not a date'), null);
  assert.equal(dayOf('2026-13-01 00:00:00'), null);
  assert.equal(lastChanged(row({ updated_at: null })), '27 Nov 2026');
});

test('the drawer: the text as written, Not given for a blank field, an unreadable report keeps its status, no reply area', () => {
  const blank = draw(h(ReportDrawer, { report: RECEIVED, onClose() {}, onReport() {} }));
  assert.match(blank, /role="dialog" aria-modal="true" aria-labelledby="sr-drawer-title"/);
  assert.match(blank, /An invite link I revoked still let a former contractor join\./);
  assert.match(blank, /data-testid="sr-not-given"/);
  assert.match(blank, /aria-label="Close report"/);
  assert.doesNotMatch(blank, /<textarea/, 'no reply area (◇ #9095)');
  const given = draw(h(ReportDrawer, { report: FIXED, onClose() {} }));
  assert.match(given, /Open a deck share link in a private window\./);
  assert.doesNotMatch(given, /sr-not-given/);
  assert.equal(givenText('   '), null);
  const unread = draw(h(ReportDrawer, { report: row({ unreadable: true, what_happened: null, status: 'resolved' }), onClose() {} }));
  assert.match(unread, /This report’s text could not be opened\./);
  assert.match(unread, />Fixed</, 'its status is still shown');
  assert.doesNotMatch(unread, /What happened/);
});

test('the section states never look alike: loading, empty, a failed read, refusals and the cap', () => {
  assert.match(view({ kind: 'loading' }), /data-testid="sr-loading"/);
  const empty = view(sectionFromRead({ items: [], submitted_last_24h: 0, submission_limit: 5 }));
  assert.match(empty, /You have not sent a security report\./);
  assert.match(empty, /Report a security concern/);
  // A reply that is not a list is a failed read, never "none sent".
  for (const bad of [null, {}, { items: 'x' }]) {
    const html = view(sectionFromRead(bad));
    assert.match(html, /data-state="unavailable"/);
    assert.match(html, /Your security reports could not be read\./);
    assert.match(html, /Try again/);
    assert.doesNotMatch(html, /You have not sent a security report/);
  }
  assert.deepEqual(sectionFromError({ status: 401 }), { kind: 'signed_out' });
  assert.equal(sectionFromError({ status: 409, code: 'hq_only', message: 'Security reports go to Axal VC HQ. Report it by email to security@axal.vc.' }).kind, 'branch');
  assert.equal(sectionFromError({ status: 403, code: 'support_session_refused' }).kind, 'support_session');
  assert.deepEqual(sectionFromError({ status: 500 }), { kind: 'unavailable' });
  const branch = view(sectionFromError({ status: 409, code: 'hq_only', message: 'Security reports go to Axal VC HQ. Report it by email to security@axal.vc, or with a private advisory on our code repository.' }));
  assert.match(branch, /data-testid="sr-refused"/);
  assert.match(branch, /private advisory on our code repository/);
  assert.doesNotMatch(branch, /You have not sent/);
  assert.doesNotMatch(branch, /Report another issue/, 'a branch cannot file one');
  const out = view(sectionFromError({ status: 401 }));
  assert.match(out, /Sign in to see your security reports\./);
  assert.match(out, /href="\/login\?next=%2Fhelp%2Ftickets%23security-reports"/);
  assert.match(view(sectionFromError({ status: 403, code: 'support_session_refused' })), /Use your own sign-in to read your private security reports\./);
  const cap = view(sectionFromRead({ ...MINE, submitted_last_24h: 5 }));
  assert.match(cap, /You have sent 5 reports in the last 24 hours\. Email security@axal\.vc for anything more\./);
  assert.doesNotMatch(cap, /Report another issue/, 'the cap reached hides the second filing action');
  assert.doesNotMatch(view(sectionFromRead(MINE)), /data-testid="sr-cap"/);
});

test('rows: newest first as read, one control per report at each width, the count, and a private heading', () => {
  const html = view(sectionFromRead(MINE));
  assert.match(html, /aria-labelledby="sr-title"/);
  assert.match(html, /Private: read only by HQ’s security team and you\./);
  assert.match(html, /3 sent/);
  const order = [...html.matchAll(/<tr data-report="(sec_[a-z]+)"/g)].map((m) => m[1]);
  assert.deepEqual(order, [RECEIVED.uid, LOOKING.uid, FIXED.uid], 'the table keeps the read order');
  for (const r of [RECEIVED, LOOKING, FIXED]) {
    assert.equal(html.split(`data-report-open="${r.uid}"`).length - 1, 2, 'a table button (md and up) and a card (phone)');
  }
  assert.match(html, /class="[^"]*min-h-\[44px\][^"]*"[^>]*>|min-h-\[44px\]/, 'phone targets are at least 44px');
  assert.doesNotMatch(html, /severity|HQ note/i, '◇ #9095: not drawn (D4957-p3); see D9821');
});

test('Follow it lands on the section with that report highlighted, and only a well-formed reference counts', () => {
  assert.equal(followHref(FIXED.uid), `/help/tickets?report=${FIXED.uid}#security-reports`);
  assert.equal(followHref('sec_x"><script>'), '/help/tickets#security-reports');
  assert.equal(followHref(null), '/help/tickets#security-reports');
  assert.equal(reportFromSearch(`?report=${LOOKING.uid}`), LOOKING.uid);
  assert.equal(reportFromSearch('?report=../x'), null);
  const lit = view(sectionFromRead(MINE), { highlight: LOOKING.uid });
  assert.equal((lit.match(/data-highlight="yes"/g) || []).length, 2, 'highlighted at both widths');
  assert.match(lit, /Just sent/);
  assert.equal((view(sectionFromRead(MINE)).match(/data-highlight/g) || []).length, 0);
  // HC7's sent result gains the one line, carrying the reference the send returned.
  const sheet = draw(h(HelpTicketSheetView, {
    from: null,
    state: { kind: 'security', ticket: {}, security: { affected: '', what: '', how: '' }, errors: {}, busy: false, failed: null, done: { kind: 'security', uid: FIXED.uid } },
    onKind() {}, onTicket() {}, onSecurity() {}, onSubmit() {}, onClose() {},
  }));
  assert.match(sheet, new RegExp(`href="/help/tickets\\?report=${FIXED.uid}#security-reports"[^>]*>\\s*Follow it in Your security reports`));
});

test('wiring: the page mounts the section under the tickets, and both sent results carry the reference', () => {
  const read = (p) => readFileSync(resolve(import.meta.dirname, '..', p), 'utf8');
  const page = read('src/pages/TicketsPage.jsx');
  assert.match(page, /<TicketList isAdmin=\{isAdmin\} \/>\s*<div[^>]*>\s*<SecurityReportsSection/);
  assert.match(read('src/pages/docs/v2/HelpTicketSheet.jsx'), /done: \{ kind: 'security', uid: sent\?\.uid \|\| null \}/);
  const trust = read('src/pages/site/TrustCenter.jsx');
  assert.match(trust, /setDone\(\{ uid: sent\?\.uid \|\| null \}\)/);
  assert.match(trust, /followHref\(done\.uid\)/);
});

test('a well-formed reference that is not one of mine highlights nothing and keeps the list (task 018)', () => {
  const absent = 'sec_zzzzzzzzzzzzzzzzzzzz';
  assert.equal(reportFromSearch(`?report=${absent}`), absent, 'well-formed, so it is read');
  const out = view(sectionFromRead(MINE), { highlight: absent });
  assert.equal((out.match(/data-highlight="yes"/g) || []).length, 0);
  assert.doesNotMatch(out, /Just sent/);
  assert.equal((out.match(new RegExp(`data-report-open="${LOOKING.uid}"`, 'g')) || []).length, 2, 'every report still listed at both widths');
  assert.doesNotMatch(out, /role="dialog"/, 'no drawer opens on its own');
});

test('the drawer never draws the note from HQ or the severity, even when the read carries them (HC17/HC18 ◇, task 029)', () => {
  const withHq = row({ status: 'acknowledged', severity: 'high', hq_note: '[Sample HQ-only note]', hq_note_at: '2026-11-19 09:00:00', hq_note_by_name: '[Sample admin]' });
  const out = draw(h(ReportDrawer, { report: withHq, onClose() {} }));
  assert.doesNotMatch(out, /Sample HQ-only note/);
  assert.doesNotMatch(out, /Sample admin/);
  assert.doesNotMatch(out, /\bhigh\b/i);
  assert.doesNotMatch(view(sectionFromRead({ ...MINE, items: [withHq] })), /Sample HQ-only note|\bhigh\b/i);
});
