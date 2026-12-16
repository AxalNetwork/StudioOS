/**
 * D10449 (#10449): the Deck Reviewer says when only part of a deck was read.
 *
 * A `partial` review names how much was read; a failed and an empty extraction get different sentences; a review
 * with no coverage (written before D10449, or one nothing cut) carries no claim either way.
 *
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/deck_reviewer_coverage_10449.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import DeckReviewerPage, { extractionNotice } from '../src/pages/DeckReviewerPage.jsx';
import { api } from '../src/lib/api.js';
import { mountContracts } from './_contracts_dom.mjs';

const textOf = (n) => (n.nodeType === 3 ? n.textContent || '' : n.childNodes?.length ? n.childNodes.map(textOf).join('') : n.textContent || '');

const CUT = { chars_converted: 61234, chars_kept: 40000, blocks_found: 260, blocks_kept: 200, blocks_shortened: 1, cut: true };

test('a partial extraction names how much was read', () => {
  const n = extractionNotice({ extraction_status: 'partial', extraction_coverage: CUT });
  assert.equal(n.tone, 'warn');
  assert.match(n.text, /Only part of this deck was read/);
  assert.match(n.text, /40,000 of 61,234 characters/);
  assert.match(n.text, /200 of 260 passages/);
  assert.match(n.text, /1 passage shortened/);
  assert.match(n.text, /beyond the size limit/);
});

test('a partial extraction cut only by characters names only the characters', () => {
  const n = extractionNotice({ extraction_status: 'partial', extraction_coverage: { ...CUT, blocks_found: 90, blocks_kept: 90, blocks_shortened: 0 } });
  assert.match(n.text, /40,000 of 61,234 characters\./);
  assert.doesNotMatch(n.text, /passage/);
});

test('a partial status with no coverage still says it was cut, without inventing numbers', () => {
  const n = extractionNotice({ extraction_status: 'partial', extraction_coverage: null });
  assert.equal(n.tone, 'warn');
  assert.match(n.text, /^Only part of this deck was read\. /);
  assert.doesNotMatch(n.text, /\d/);
});

test('empty and failed render different sentences', () => {
  const failed = extractionNotice({ extraction_status: 'failed', status: 'needs_manual' });
  const empty = extractionNotice({ extraction_status: 'empty', status: 'needs_manual' });
  assert.equal(failed.tone, 'error');
  assert.equal(empty.tone, 'error');
  assert.notEqual(failed.text, empty.text);
  assert.match(failed.text, /extraction failed/);
  assert.match(empty.text, /No text was found/);
  assert.doesNotMatch(empty.text, /failed/);
});

test('an ok extraction, or an old row with no coverage, makes no claim of completeness', () => {
  assert.equal(extractionNotice({ extraction_status: 'ok', extraction_coverage: { ...CUT, cut: false, chars_kept: 61234 } }), null);
  assert.equal(extractionNotice({ extraction_status: 'ok' }), null);
  assert.equal(extractionNotice({}), null);
  assert.equal(extractionNotice(null), null);
});

async function openReview(row) {
  const original = { list: api.listProjects, dr: api.deckReviewer };
  api.listProjects = async () => [];
  api.deckReviewer = {
    ...original.dr,
    list: async () => ({ reviews: [{ id: row.id, title: row.title, status: 'complete', source: 'upload', updated_at: '2026-12-15 10:00:00' }] }),
    get: async () => row,
  };
  const m = await mountContracts(React.createElement(DeckReviewerPage, { embedded: true }), '/raise/pitch/review');
  for (let i = 0; i < 4; i += 1) await m.flush();
  const past = m.nodes().find((n) => n.tagName === 'BUTTON' && textOf(n).includes(row.title));
  assert.ok(past, 'the past review is listed');
  await act(async () => { m.props(past).onClick({ preventDefault() {}, stopPropagation() {} }); });
  for (let i = 0; i < 4; i += 1) await m.flush();
  const restore = async () => { api.listProjects = original.list; api.deckReviewer = original.dr; await m.unmount(); };
  return { m, restore };
}

const base = { status: 'complete', source: 'upload', sections: [], review: { overall_score: 60, summary: 'Synthetic review.' } };

test('opening a cut review shows the notice with the counts', async () => {
  const { m, restore } = await openReview({ ...base, id: 'r-cut', title: 'Long deck', extraction_status: 'partial', extraction_coverage: CUT });
  try {
    const notice = m.nodes().find((n) => (m.props(n) || {})['data-testid'] === 'deck-extraction-partial');
    assert.ok(notice, 'the partial notice is shown');
    assert.match(textOf(notice), /40,000 of 61,234 characters/);
  } finally { await restore(); }
});

test('opening a review written before coverage existed shows no notice', async () => {
  const { m, restore } = await openReview({ ...base, id: 'r-old', title: 'Old deck', extraction_status: 'ok', extraction_coverage: null });
  try {
    assert.equal(m.nodes().find((n) => (m.props(n) || {})['data-testid'] === 'deck-extraction-partial'), undefined);
    const all = m.text();
    assert.doesNotMatch(all, /fully read|whole deck was read|complete extraction/i);
  } finally { await restore(); }
});
