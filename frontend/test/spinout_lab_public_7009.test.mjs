/**
 * D7009 (#7009): the signed-out Spin-Out Lab page, built to the #6979 canvas (WB-01, WB-02, WB-05, WB-07, WB-08).
 * Each state the canvas draws, the exact copy the owner approved (D6979), keyboard selection of a starting point,
 * and tools that are not links (D38).
 *
 * Run with:
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/spinout_lab_public_7009.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { renderedText } from './_renderedText.mjs';
import LabPublic, {
  CohortCard, Graduates, StartingPoints, START_POINTS, FEATURED_TOOLS, MORE_TOOLS,
  EQUITY_LINE, PROMISE_COPY, BRIEF_LABEL, cohortStateOf, applyLabel,
} from '../src/components/spinout/LabPublic.jsx';
import { cohortRecordFromBrief } from '../src/lib/spinoutLab.js';
import { LAB_TOOLS, LAB_TRACKS } from '../src/lib/spinoutLabArsenal.js';

const h = React.createElement;
const html = (el) => renderToStaticMarkup(h(MemoryRouter, null, el));
const text = (el) => renderedText(html(el).replace(/></g, '> <')).replace(/\s+/g, ' ');

const BRIEF = {
  applications_open: true, zone: 'America/New_York', places_unreadable: false,
  cohort: { name: 'March 2031', start_date: '2031-03-01T05:00:00Z', end_date: '2031-03-29T04:00:00Z', close_at: '2031-02-23T04:59:00Z', places: 17 },
};
const ok = (b) => ({ status: 'ok', cohort: cohortRecordFromBrief(b), retry() {} });
const OPEN = ok(BRIEF);
const CLOSED = ok({ applications_open: false, zone: 'America/New_York', cohort: null });
const BLANK = ok({ ...BRIEF, cohort: { name: 'March 2031', start_date: null, end_date: null, close_at: null, places: null } });
const PLACES_UNREAD = ok({ ...BRIEF, places_unreadable: true, cohort: { ...BRIEF.cohort, places: null } });
const FAILED = { status: 'error', cohort: null, retry() {} };
const LOADING = { status: 'loading', cohort: null, retry() {} };
const page = (read, grads = { status: 'ok', list: [] }, track = 'fit') =>
  text(h(LabPublic, { read, graduates: grads, track, onTrack() {}, applyHref: '/register?x' }));

test('a closed brief is its own record, not a failed read (the cohort card\'s closed board, WB-02)', () => {
  assert.equal(cohortStateOf(CLOSED), 'closed');
  assert.equal(cohortStateOf(FAILED), 'unavailable');
  assert.equal(cohortStateOf(LOADING), 'loading');
  assert.equal(cohortStateOf(OPEN), 'open');
  // Mutation checked: return null for a closed brief → the closed state reads as unavailable.
  assert.equal(cohortRecordFromBrief(null), null, 'an unreadable brief stays unreadable');
});

test('open: the card prints the record\'s name, start, deadline, places and zone; the action names the cohort', () => {
  const t = text(h(CohortCard, { read: OPEN }));
  assert.match(t, /Cohort March 2031/);
  assert.match(t, /Places 17/);
  assert.match(t, /Apply by February 2\d, 2031/);
  assert.match(t, /Applications close at 23:59 New York time\./);
  assert.equal(applyLabel(OPEN), 'Apply to March 2031 →');
});

test('blank fields say Not recorded, unread places say Unavailable; neither prints a number', () => {
  const blank = text(h(CohortCard, { read: BLANK }));
  assert.match(blank, /Apply by\s*\S*\s*Not recorded/);
  assert.match(blank, /Places\s*\S*\s*Not recorded/);
  assert.doesNotMatch(blank, /Applications close at/, 'no closing time without a deadline');
  // Mutation checked: ignore places_unreadable → an unread count reads "Not recorded", as if none were set.
  const unread = text(h(CohortCard, { read: PLACES_UNREAD }));
  assert.match(unread, /Places\s*\S*\s*Unavailable/);
  assert.doesNotMatch(unread, /Places \d/);
});

test('a failed read says Unavailable with Try again, and that it is no statement that applications are closed', () => {
  const t = text(h(CohortCard, { read: FAILED }));
  assert.match(t, /Unavailable/);
  assert.match(t, /This is not a statement that applications are closed\./);
  assert.match(t, /Try again/);
  assert.doesNotMatch(t, /Applications are closed\./);
  assert.match(html(h(CohortCard, { read: LOADING })), /aria-busy="true"/);
});

test('with no open cohort, the first and only hero action is the brief; otherwise apply leads and the brief follows', () => {
  const closed = page(CLOSED);
  const first = closed.indexOf(BRIEF_LABEL);
  assert.ok(first >= 0);
  assert.doesNotMatch(closed, /Apply to (the next cohort|March 2031) →/);
  assert.match(closed, /Applications are closed\. The next cohort date is not set yet\./);
  const open = page(OPEN);
  assert.ok(open.indexOf('Apply to March 2031 →') < open.indexOf(BRIEF_LABEL));
  // A failed read does not hide the apply action and does not invent a cohort name.
  assert.match(page(FAILED), /Apply to the next cohort →/);
});

test('the owner\'s approved sentences are printed exactly (D6979)', () => {
  const t = page(OPEN);
  assert.equal(EQUITY_LINE, 'Axal VC takes no equity for a place on the programme.');
  assert.equal(PROMISE_COPY, 'The programme lasts four weeks. Incorporation, revenue and funding are not guaranteed. When a company is registered depends on eligibility and the jurisdiction.');
  assert.ok(t.includes(EQUITY_LINE));
  assert.ok(t.includes(PROMISE_COPY));
  assert.doesNotMatch(t, /\barsenal\b|\bgates?\b/i);
});

test('starting points are the stored tracks, in order; the chosen one says Selected in words', () => {
  assert.deepEqual(START_POINTS.map((p) => p.id), LAB_TRACKS.map((t) => t.id));
  const markup = html(h(StartingPoints, { track: 'line', onTrack() {} }));
  assert.equal((markup.match(/aria-checked="true"/g) || []).length, 1);
  assert.match(markup, /data-track="line"[^>]*>.*?Selected/s);
  assert.equal((renderedText(markup).match(/Selected/g) || []).length, 1);
  assert.match(page(OPEN, undefined, 'line'), /Starting point: Company running, testing a new product/);
});

test('arrow keys move the choice between starting points (WB-08, selected by keyboard)', () => {
  const picked = [];
  const tree = StartingPoints({ track: 'form', onTrack: (id) => picked.push(id) });
  const buttons = [];
  const walk = (n) => {
    if (!n || typeof n !== 'object') return;
    if (Array.isArray(n)) return n.forEach(walk);
    if (n.props?.role === 'radio') buttons.push(n);
    walk(n.props?.children);
  };
  walk(tree);
  assert.equal(buttons.length, 3);
  const key = (b, k) => b.props.onKeyDown({ key: k, preventDefault() {}, currentTarget: { parentElement: null } });
  key(buttons[0], 'ArrowRight');
  key(buttons[0], 'ArrowLeft');
  key(buttons[2], 'ArrowDown');
  key(buttons[1], 'Tab');
  // Mutation checked: drop the wrap-around → ArrowLeft from the first card selects nothing.
  assert.deepEqual(picked, ['fit', 'line', 'form']);
  assert.equal(buttons.filter((b) => b.props.tabIndex === 0).length, 1, 'one tab stop for the group');
});

test('every tool is listed once, as a card or under "Also in StudioOS", and none is a link (D38)', () => {
  assert.equal(FEATURED_TOOLS.length + MORE_TOOLS.length, LAB_TOOLS.length);
  assert.ok(FEATURED_TOOLS.every((t) => t.pub.art && t.pub.line));
  const markup = html(h(LabPublic, { read: OPEN, graduates: { status: 'ok', list: [] }, track: 'fit', onTrack() {}, applyHref: '/r' }));
  const section = markup.slice(markup.indexOf('id="psl-tl-h"'), markup.indexOf('id="psl-pr-h"'));
  assert.doesNotMatch(section, /<a\s/, 'a tool card links somewhere');
  assert.match(renderedText(section), new RegExp(`${LAB_TOOLS.length} tools, all in StudioOS\\.`));
});

test('graduates: a list with each cohort, none yet, or unavailable; never an empty list for a failed read', () => {
  const list = text(h(Graduates, { read: { status: 'ok', list: [{ id: 1, name: 'Synthetic Co', cohort: 'January 2031' }] } }));
  assert.match(list, /Synthetic Co · January 2031/);
  assert.match(text(h(Graduates, { read: { status: 'ok', list: [] } })), /No graduates yet\./);
  const failed = text(h(Graduates, { read: { status: 'error', list: null, retry() {} } }));
  assert.match(failed, /Unavailable/);
  assert.match(failed, /not a statement that there are none/);
  assert.doesNotMatch(failed, /No graduates yet/);
});

test('the signed-out page renders in the site frame and keeps no light-only Tailwind class', () => {
  const src = readFileSync(new URL('../src/pages/SpinoutLabMarketingPage.jsx', import.meta.url), 'utf8');
  assert.match(src, /<SitePage title="Spin-Out Lab" path="\/spinout-lab">/);
  const body = readFileSync(new URL('../src/components/spinout/LabPublic.jsx', import.meta.url), 'utf8');
  assert.doesNotMatch(body, /className="[^"]*\b(bg-white|text-gray-[789]00)\b/);
});
