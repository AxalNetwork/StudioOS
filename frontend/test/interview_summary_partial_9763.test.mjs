/**
 * D9763 (#9763): what the founder's session page says about a partial
 * interview and a withdrawn one. The Worker sends `summary.partial`
 * (`interviewProcessing.ts` `partialOf`) and `withdrawal`
 * (`founder_validate_sessions.ts`); the page draws the platform's Partial
 * chip with the reason, and the withdrawal's sentence where it would
 * otherwise read "Not recorded".
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { partialView } from '../src/pages/founder/summaryPartial.js';

const src = (p) => readFileSync(new URL(`../src/pages/founder/${p}`, import.meta.url), 'utf8');

test('a complete interview draws nothing', () => {
  assert.equal(partialView(null), null);
  assert.equal(partialView({ reasons: [], missing_parts: [], asked: 3, planned: 3 }), null);
});

test('a missing part and questions not reached are both named', () => {
  assert.deepEqual(partialView({ reasons: ['missing_part', 'questions_not_reached'], missing_parts: [3], asked: 2, planned: 3 }), {
    chip: 'Partial · 2 of 3 questions',
    reason: 'Part 3 of the recording never arrived. 2 of 3 questions were asked. The summary covers only what was said.',
  });
  assert.equal(
    partialView({ reasons: ['missing_part'], missing_parts: [2, 4, 5], asked: 3, planned: 3 }).reason,
    'Parts 2, 4 and 5 of the recording never arrived. The summary covers only what was said.',
  );
  assert.equal(partialView({ reasons: ['missing_part'], missing_parts: [2], asked: 3, planned: 3 }).chip, 'Partial');
});

test('a founder who stopped early: every part arrived, fewer questions asked', () => {
  assert.deepEqual(partialView({ reasons: ['questions_not_reached'], missing_parts: [], asked: 1, planned: 3 }), {
    chip: 'Partial · 1 of 3 questions',
    reason: '1 of 3 questions were asked. The summary covers only what was said.',
  });
  assert.equal(partialView({ reasons: ['questions_not_reached'] }).chip, 'Partial', 'no counts, no invented ones');
});

test('both summary views draw the chip; the withdrawal replaces "Not recorded" on the summary and the transcript', () => {
  const summary = src('SessionSummary.jsx');
  assert.match(summary, /<StateChip kind="partial" label=\{view\.chip\}/);
  assert.match(summary, /\{summary && <PartialNote partial=\{summary\.partial\} \/>\}/);
  assert.match(summary, /<PartialNote partial=\{partial\} \/>/, 'the digest view too');
  assert.match(summary, /withdrawn\s*\n?\s*\/\/[^\n]*\n\s*\? <p[^>]*data-testid="summary-withdrawn">\{withdrawn\}<\/p>/);
  assert.match(summary, /!summary && canSummarise && !withdrawn/, 'no Summarise once consent is withdrawn');
  const page = src('InterviewSessionPage.jsx');
  assert.match(page, /partial=\{data\.summary\?\.partial \?\? null\}/);
  assert.match(page, /withdrawn=\{data\.withdrawal\?\.text \?\? null\}/);
  assert.match(page, /empty=\{data\.withdrawal\?\.text \|\|/);
  assert.match(src('InterviewReviewPage.jsx'), /withdrawn=\{detail\.withdrawal\?\.text \?\? null\}/);
});
