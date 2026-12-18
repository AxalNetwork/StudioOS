/**
 * #10459 (D10459) — the closing overview counts envelopes through one status mapping (`services/closingStatus.ts`).
 *
 *   · a document stored as `partially_signed` still waits on its other signatures (main counted only `sent`);
 *   · completed, rejected and void paper adds no outstanding signature, whatever its counts;
 *   · an awaiting envelope with no recipient is `uncounted`, never 0;
 *   · every stored status, both spellings of void and rejected included, maps to its state; anything else is
 *     `unrecognised`, never `sent`.
 *
 * Every figure here is invented.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/closing_outstanding_signatures.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { envelopesPart } from '../src/routes/deal_closing_overview.ts';
import { ENVELOPE_STATUS_STATE, closingStateOf, outstandingOn } from '../src/services/closingStatus.ts';

test('a partly signed envelope keeps its remaining signature outstanding', () => {
  const part = envelopesPart([{ status: 'partially_signed', recipient_count: 2, signed_count: 1 }]);
  assert.equal(part.signatures_outstanding, 1, 'two recipients, one signed: one signature is still to come');
  assert.equal(part.uncounted, 0);
  assert.equal(part.executed, 0);
});

test('completed, rejected and void envelopes add no outstanding signature, whatever their counts', () => {
  const part = envelopesPart([
    { status: 'completed', recipient_count: 2, signed_count: 2 },
    { status: 'rejected', recipient_count: 3, signed_count: 1 },
    { status: 'declined', recipient_count: 2, signed_count: 0 },
    { status: 'void', recipient_count: 2, signed_count: 0 },
    { status: 'voided', recipient_count: 4, signed_count: 1 },
  ]);
  assert.deepEqual(part, {
    state: 'recorded', executed: 1, total: 5, signatures_outstanding: 0, uncounted: 0,
    rejected: 2, void: 2, unrecognised: 0,
  });
});

test('an awaiting envelope with no recipient is uncounted, not 0; a final one with none is simply final', () => {
  const part = envelopesPart([
    { status: 'partially_signed', recipient_count: 0, signed_count: 0 },
    { status: 'sent', recipient_count: null as any, signed_count: 0 },
    { status: 'void', recipient_count: 0, signed_count: 0 },
  ]);
  assert.equal(part.uncounted, 2);
  assert.equal(part.signatures_outstanding, 0);
  assert.equal(part.void, 1);
  assert.deepEqual(outstandingOn({ status: 'partially_signed', recipient_count: 0, signed_count: 0 }),
    { awaiting: true, counted: false, outstanding: 0 });
});

test('a mixed deal: sent and partly signed paper both count, the final ones do not', () => {
  const part = envelopesPart([
    { status: 'sent', recipient_count: 3, signed_count: 0 },
    { status: 'partially_signed', recipient_count: 3, signed_count: 2 },
    { status: 'rejected', recipient_count: 2, signed_count: 1 },
    { status: 'draft', recipient_count: 2, signed_count: 0 },
  ]);
  assert.equal(part.signatures_outstanding, 4);
  assert.equal(part.rejected, 1);
});

test('every stored status maps to its state; an invented one is unrecognised and adds nothing', () => {
  const expected: Record<string, string> = {
    draft: 'draft', sent: 'sent', partially_signed: 'partly_signed', completed: 'executed',
    rejected: 'rejected', declined: 'rejected', void: 'void', voided: 'void',
  };
  assert.deepEqual({ ...ENVELOPE_STATUS_STATE }, expected, 'the table holds exactly the statuses the signing paths store');
  for (const [status, state] of Object.entries(expected)) {
    assert.equal(closingStateOf({ status, signed_count: 0 }), state, status);
  }
  assert.equal(closingStateOf({ status: 'sent', signed_count: 1 }), 'partly_signed', 'a sent envelope with a signature is partly signed');
  for (const status of ['rejected', 'declined', 'void', 'voided', 'completed']) {
    assert.notEqual(closingStateOf({ status, signed_count: 1 }), 'partly_signed', `${status} is final whatever its count`);
  }
  for (const status of ['expired', 'SENT', '', 'constructor', 'toString']) {
    assert.equal(closingStateOf({ status, signed_count: 0 }), 'unrecognised', JSON.stringify(status));
  }
  assert.equal(closingStateOf(null), 'unrecognised');
  const part = envelopesPart([{ status: 'expired', recipient_count: 2, signed_count: 0 }]);
  assert.equal(part.signatures_outstanding, 0, 'an unknown status is never read as sent');
  assert.equal(part.unrecognised, 1);
});
