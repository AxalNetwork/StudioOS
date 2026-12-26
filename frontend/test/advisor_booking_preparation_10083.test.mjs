/**
 * #10083 (D10083 part 2) — the advisor reads a booking's preparation through the Worker's own route, and the pages
 * stop reading `client_message` / `questions`, which the Worker's `bookingDto` sends only as copies of `notes`.
 *
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/advisor_booking_preparation_10083.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { preparationView } from '../src/pages/advisor/advisory/bookingPreparationModel.js';
import { bookingView } from '../src/pages/advisor/advisory/kit.jsx';
import BookingPreparation from '../src/pages/advisor/advisory/BookingPreparation.jsx';

const read = (p) => readFileSync(resolve(process.cwd(), p), 'utf8');
const code = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n');
const LINK = { label: 'Pricing model', url: 'https://example.invalid/pricing' };

// Mutation checked: 404 shown as unavailable (fails); a failed read shown as not_recorded (fails); a not_recorded
// read shown with an empty list (fails); a non-https link kept (fails).
test('the view follows the Worker: loading, unavailable, hidden, not recorded and recorded', () => {
  assert.deepEqual(preparationView({ loading: true }), { state: 'loading' });
  assert.deepEqual(preparationView({ error: Object.assign(new Error('x'), { status: 503 }) }), { state: 'unavailable' });
  assert.deepEqual(preparationView({ error: new Error('network') }), { state: 'unavailable' });
  assert.deepEqual(preparationView({ error: Object.assign(new Error('x'), { status: 404 }) }), { state: 'hidden' });
  assert.deepEqual(preparationView({ data: { preparation: { state: 'not_recorded', questions: null, materials: null, revision: 0 } } }),
    { state: 'not_recorded' });
  assert.deepEqual(preparationView({ data: {} }), { state: 'not_recorded' });
  assert.deepEqual(preparationView({ data: { preparation: {
    state: 'recorded', questions: 'How should we price the pilot?',
    materials: [LINK, { label: 'Plain', url: 'http://example.invalid/a' }, null], updated_at: '2026-12-09 10:00:00',
  } } }), {
    state: 'recorded', questions: 'How should we price the pilot?', materials: [LINK], updatedAt: '2026-12-09 10:00:00',
  });
  // Links only: questions read as none, never as an invented sentence.
  assert.equal(preparationView({ data: { preparation: { state: 'recorded', questions: null, materials: [LINK] } } }).questions, null);
});

// Mutation checked: the fallback restored in bookingView (fails).
test('a booking note is the booking-time note only; the redundant fallbacks are gone', () => {
  assert.equal(bookingView({ notes: 'Booking-time note', client_message: 'not read', questions: 'not read' }).note, 'Booking-time note');
  assert.equal(bookingView({ client_message: 'not read', questions: 'not read' }).note, null);
  for (const f of ['frontend/src/pages/advisor/advisory/kit.jsx', 'frontend/src/pages/advisor/advisory/ClientsPage.jsx']) {
    const s = code(read(f));
    assert.ok(!/client_message/.test(s), `${f} still reads client_message`);
    assert.ok(!/\bb\.questions\b/.test(s), `${f} still reads b.questions`);
  }
});

// Mutation checked: the block removed from the session history (fails); the module path changed (fails).
test('the Clients session history shows each booking\'s preparation through the Worker route', () => {
  const clients = read('frontend/src/pages/advisor/advisory/ClientsPage.jsx');
  assert.match(clients, /<BookingPreparation bookingId=\{b\.id\} \/>/);
  const mod = read('frontend/src/lib/api/advisorPreparation.js');
  assert.match(mod, /request\(`\/advisors\/bookings\/\$\{encodeURIComponent\(bookingId\)\}\/preparation`\)/);
  assert.match(mod, /method: 'PUT'/);
  const block = read('frontend/src/pages/advisor/advisory/BookingPreparation.jsx');
  assert.match(block, /advisorPreparationApi\.readBookingPreparation\(bookingId\)/);
  assert.match(block, /Not recorded:/);
  assert.match(block, /Unavailable:/);
  assert.match(block, /rel="noopener noreferrer"/);
});

test('before the read answers, the block says it is loading and shows no preparation', () => {
  const html = renderToStaticMarkup(React.createElement(BookingPreparation, { bookingId: 501 }));
  assert.match(html, /Loading the preparation/);
  assert.ok(!/Not recorded|No questions recorded/.test(html));
});
