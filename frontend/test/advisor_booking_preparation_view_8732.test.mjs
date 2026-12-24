/**
 * D8732 part 3 (#8732) — the drawer's preparation states for a booked advisor
 * session, from the route's `{ booking_id, preparation }` (D10083). Synthetic sessions only. Run:
 *   node --test frontend/test/advisor_booking_preparation_view_8732.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { preparationView } from '../src/pages/advisor/bookingPreparationView.js';

const ok = (preparation, booking_id = 60) => ({ status: 'ok', body: { booking_id, preparation } });
const FOUNDER = { id: 60, founder: 'Ada Founder', status: 'confirmed' };

test('loading and a missing read draw a skeleton, never a state', () => {
  assert.deepEqual(preparationView({ status: 'loading' }, FOUNDER), { state: 'loading' });
  assert.deepEqual(preparationView(undefined, FOUNDER), { state: 'loading' });
});

test('a 404 hides the section; any other failure is unreadable', () => {
  assert.deepEqual(preparationView({ status: 'error', httpStatus: 404 }, FOUNDER), { state: 'hidden' });
  for (const httpStatus of [503, 500, 403, undefined]) {
    const v = preparationView({ status: 'error', httpStatus }, FOUNDER);
    assert.equal(v.state, 'unreadable', `status ${httpStatus}`);
    assert.match(v.line, /could not be read/);
  }
});

test('not_recorded says the founder gave nothing, never an empty list', () => {
  const v = preparationView(ok({ state: 'not_recorded', questions: null, materials: null, revision: 0 }), FOUNDER);
  assert.equal(v.state, 'not_recorded');
  assert.equal(v.line, 'Ada Founder has not added questions or material for this session.');
  assert.equal(v.links, undefined);
  // A recorded row that is empty in fact reads the same.
  assert.equal(preparationView(ok({ state: 'recorded', questions: '  ', materials: [] }), FOUNDER).state, 'not_recorded');
});

test('recorded shows the questions and each https link, and says whose', () => {
  const v = preparationView(ok({
    state: 'recorded',
    questions: '  How should we price the pilot?\nWho signs?  ',
    materials: [{ label: 'Pilot deck', url: 'https://example.invalid/deck' }],
    revision: 2,
  }), FOUNDER);
  assert.equal(v.state, 'recorded');
  assert.equal(v.questions, 'How should we price the pilot?\nWho signs?');
  assert.equal(v.questionsLine, null);
  assert.deepEqual(v.links, [{ label: 'Pilot deck', url: 'https://example.invalid/deck', host: 'example.invalid' }]);
  assert.equal(v.withheldLine, null);
  assert.equal(v.whose, 'What Ada Founder prepared for this session. Nothing from their venture is shown here.');
});

test('links only: no questions says so; a non-https or nameless link is withheld and counted', () => {
  const v = preparationView(ok({
    state: 'recorded',
    questions: null,
    materials: [
      { label: 'Model', url: 'https://example.invalid/model' },
      { label: 'Old', url: 'http://example.invalid/old' },
      { label: 'Script', url: 'javascript:alert(1)' },
      { label: '', url: 'https://example.invalid/blank' },
    ],
  }), FOUNDER);
  assert.equal(v.state, 'recorded');
  assert.equal(v.questions, null);
  assert.equal(v.questionsLine, 'Ada Founder added no questions.');
  assert.deepEqual(v.links.map((l) => l.label), ['Model']);
  assert.equal(v.withheldLine, '3 links could not be shown.');
  // Every link withheld still says something was shared.
  const all = preparationView(ok({ state: 'recorded', questions: null, materials: [{ label: 'X', url: 'ftp://example.invalid/x' }] }), FOUNDER);
  assert.equal(all.state, 'recorded');
  assert.deepEqual(all.links, []);
  assert.equal(all.withheldLine, '1 link could not be shown.');
});

test('an unknown shape is unreadable, not a guess', () => {
  for (const body of [null, 'x', { state: 'draft' }, { state: 'recorded', materials: 'https://example.invalid' }]) {
    assert.equal(preparationView(ok(body), FOUNDER).state, 'unreadable', JSON.stringify(body));
  }
});

test('a blank founder name reads "The founder"', () => {
  assert.equal(preparationView(ok({ state: 'not_recorded' }), { id: 60, founder: '  ' }).line, 'The founder has not added questions or material for this session.');
});

test('an answer for another booking, or without its envelope, is unreadable', () => {
  const prep = { state: 'recorded', questions: 'How do we price it?', materials: [] };
  assert.equal(preparationView(ok(prep, 60), FOUNDER).state, 'recorded');
  assert.equal(preparationView(ok(prep, 61), FOUNDER).state, 'unreadable');
  assert.equal(preparationView({ status: 'ok', body: prep }, FOUNDER).state, 'unreadable', 'the bare preparation is not the route\'s answer');
  assert.equal(preparationView({ status: 'ok', body: { booking_id: 60, ...prep } }, FOUNDER).state, 'unreadable', 'its state is read inside `preparation` only');
  assert.equal(preparationView({ status: 'ok', body: null }, FOUNDER).state, 'unreadable');
});

test('only a completed session says its preparation no longer changes', () => {
  const prep = { state: 'recorded', questions: 'How do we price it?', materials: [] };
  assert.equal(preparationView(ok(prep), { ...FOUNDER, status: 'completed' }).endedLine, 'This session is completed, so its preparation no longer changes.');
  for (const status of ['pending', 'confirmed', undefined]) assert.equal(preparationView(ok(prep), { ...FOUNDER, status }).endedLine, null, String(status));
});
