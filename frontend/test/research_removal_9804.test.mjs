/**
 * D9804 (#9804): the words and rules behind the three removes — a market
 * reading, a reading's link to a proposal, and an Ours note on Client prep.
 * The browser journey is `tests/visual/research_removal_9804.spec.mjs`; this
 * file holds what must stay true of the words without a browser.
 *
 *   1. Every confirm ends "This cannot be undone." (Q1 A: no Undo), and only a
 *      fresh link says "Attaching again makes a new link." before it.
 *   2. A Founder-sourced row is never removable; an Ours row is only with a uid.
 *   3. The proposals line never claims "none" while its read is loading or
 *      failed.
 *   4. A failed notes read is Unavailable, a 404 is the grant ending, and a
 *      remove's 404 is "already gone", never a failure.
 * Sample names are bracketed and invented.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test, { mock } from 'node:test';
import {
  CANNOT_UNDO, attachmentReattach, attachmentStays, attachmentSubLine, briefEnded, focusAfterNote, notesReadState,
  proposalsLine, proposeRemoval, readingGoes, readingStays, readingStillThere, readingSubLine, removableRow, removeOutcome,
} from '../src/pages/research/marketRemoval.js';

// A fixed clock: `daysSince` reads `Date.now()`, so the ages below are exact.
const NOW = Date.parse('2026-12-05T12:00:00Z');
mock.timers.enable({ apis: ['Date'], now: NOW });
test.after(() => mock.timers.reset());
const daysAgo = (n) => new Date(NOW - n * 86400000).toISOString();
const reading = (days, extra = {}) => ({
  uid: 'mr-sample', metric: '[Retainer, monthly]', ran_at: daysAgo(days), comparable_count: 7,
  range_low_cents: 425000, range_high_cents: 680000, scope: '[Seed SaaS, EU]', offering_uid: 'off-1', ...extra,
});
const link = (name) => ({ uid: `att-${name}`, proposal_name: name, created_at: '2026-10-14 09:00:00' });

test('every confirm in the component ends with the same "cannot be undone" line', () => {
  const src = readFileSync(new URL('../src/pages/research/MarketRemoval.jsx', import.meta.url), 'utf8');
  assert.equal(CANNOT_UNDO, 'This cannot be undone.');
  // One warning line, drawn once in RemoveConfirm, after the optional lead.
  assert.equal((src.match(/\{CANNOT_UNDO\}/g) || []).length, 1);
  assert.ok(src.indexOf('{lead}') < src.indexOf('{CANNOT_UNDO}'), 'the lead sits above the warning');
});

test('only a fresh link says that attaching again makes a new link', () => {
  assert.equal(attachmentReattach(reading(10)), 'Attaching again makes a new link.');
  assert.equal(attachmentReattach(reading(91)), null, 'a stale reading cannot be attached again');
  assert.equal(attachmentReattach({ ran_at: null }), null);
  assert.match(attachmentStays(reading(91), link('[Proposal A]')), /past ninety days, so it cannot be attached again/);
  assert.match(attachmentStays(reading(10), link('[Proposal A]')), /^The reading stays on your list\. \[Proposal A\] stays as it is\. You can attach/);
  assert.match(attachmentSubLine(reading(91), link('[Proposal A]')), /· Stale$/);
  assert.doesNotMatch(attachmentSubLine(reading(10), link('[Proposal A]')), /Stale/);
});

test('a Founder-sourced row is never removable', () => {
  assert.equal(removableRow({ source: 'ours', uid: 'bn-1' }), true);
  assert.equal(removableRow({ source: 'founder', uid: 'bn-1' }), false);
  assert.equal(removableRow({ source: 'ours' }), false, 'no uid, nothing to delete');
  assert.equal(removableRow(null), false);
});

test('the proposals line says loading or unreadable, never "not attached", until the read answers', () => {
  assert.deepEqual(proposalsLine({ phase: 'loading' }), { kind: 'loading', text: 'Reading attachments…' });
  assert.equal(proposalsLine(undefined).kind, 'loading');
  assert.equal(proposalsLine({ phase: 'error' }).kind, 'unreadable');
  assert.match(proposalsLine({ phase: 'error' }).text, /could not be read/);
  assert.deepEqual(proposalsLine({ phase: 'ready', items: [] }), { kind: 'none', count: 0, text: 'Not attached to a proposal.' });
  assert.equal(proposalsLine({ phase: 'ready', items: [link('[Proposal A]')] }).text, 'It comes off 1 proposal: [Proposal A].');
  assert.equal(
    proposalsLine({ phase: 'ready', items: [link('[Proposal B]'), { uid: 'att-x', proposal_name: null }] }).text,
    'It comes off 2 proposals: [Proposal B], a proposal not named on the quote.',
  );
  assert.equal(readingStillThere({ phase: 'ready', items: [link('a'), link('b')] }), 'The reading, its range and its 2 proposal links are still in place.');
  assert.equal(readingStillThere({ phase: 'error' }), 'The reading and its range are still in place.');
});

test('the reading confirm names the range, its age band and what stays', () => {
  assert.match(readingSubLine(reading(48)), /· 48 d old · Ageing$/);
  assert.match(readingSubLine(reading(95)), /· Stale$/);
  assert.equal(readingSubLine({ ran_at: null }), 'Run date not recorded');
  const goes = readingGoes(reading(48));
  assert.equal(goes.range, '$4,250.00 – $6,800.00');
  assert.match(goes.rest, /^from 7 comparables, ran /);
  assert.equal(goes.scope, '[Seed SaaS, EU]');
  assert.equal(readingGoes({ comparable_count: 1 }).range, 'Not recorded');
  assert.match(readingGoes({ comparable_count: 1 }).rest, /^from 1 comparable, ran on a date not recorded$/);
  assert.match(readingStays(reading(48)), /^The service line \[Retainer, monthly\] stays in your catalog\./);
  assert.match(readingStays(reading(48, { offering_uid: null })), /is not a service line, so nothing in your catalog changes/);
});

test('a failed notes read is Unavailable; a 404 ends the grant; a remove 404 is already gone', () => {
  assert.equal(notesReadState(null), 'ready');
  assert.equal(notesReadState({ status: 500 }), 'unavailable');
  assert.equal(notesReadState({}), 'unavailable', 'an error with no status is still not an empty list');
  assert.equal(notesReadState({ status: 404 }), 'ended');
  assert.equal(briefEnded({ status: 404 }), true);
  assert.equal(briefEnded({ status: 403 }), false);
  assert.equal(removeOutcome({ status: 404 }), 'gone');
  assert.equal(removeOutcome({ status: 500 }), 'failed');
  assert.equal(removeOutcome(new Error('network')), 'failed');
});

test('focus after a note goes to the next note, or the heading after the last', () => {
  assert.equal(focusAfterNote(['a', 'b', 'c'], 'a'), 'b');
  assert.equal(focusAfterNote(['a', 'b', 'c'], 'c'), null);
  assert.equal(focusAfterNote(['a'], 'z'), null);
});

test('Eadwyn proposes a removal only for a reading with no service line behind it', () => {
  assert.equal(proposeRemoval(reading(10, { offering_uid: null })), true);
  assert.equal(proposeRemoval(reading(10)), false);
  assert.equal(proposeRemoval({ offering_uid: null }), false, 'no uid, nothing to propose');
});
