/**
 * #10459 (D10459) — the closing workspace, list and export read an envelope's state through the same table as the
 * Worker (`cloudflare-worker/src/services/closingStatus.ts`):
 *
 *   · `rejected` reads Rejected and `void` reads Voided even when a signature was recorded (main said Partly signed);
 *   · `partially_signed` keeps its remaining signatures outstanding on the list strip (main counted only `sent`);
 *   · the frontend's status list equals the Worker mapping's, status by status.
 *
 * Every figure here is invented.
 *
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/closing_final_statuses.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ENVELOPE_STATUS_STATE, paperState, paperRows } from '../src/pages/investor/deals/closingWorkspaceModel.js';
import { outstandingOf, paperWord } from '../src/pages/investor/deals/closingListModel.js';

const WORKER = readFileSync(new URL('../../cloudflare-worker/src/services/closingStatus.ts', import.meta.url), 'utf8');

/** The Worker's `ENVELOPE_STATUS_STATE` literal, read from its source as `status: 'state'` pairs. */
function workerTable() {
  const body = WORKER.match(/export const ENVELOPE_STATUS_STATE[^=]*=\s*Object\.freeze\(\{([\s\S]*?)\}\)/);
  assert.ok(body, 'closingStatus.ts declares ENVELOPE_STATUS_STATE as a frozen literal');
  const out = {};
  for (const [, k, v] of body[1].matchAll(/([a-z_]+):\s*'([a-z_]+)'/g)) out[k] = v;
  return out;
}

test('a rejected or void envelope reads as final even with a signature recorded', () => {
  assert.equal(paperState({ status: 'rejected', signed_count: 1 }).word, 'Rejected');
  assert.equal(paperState({ status: 'declined', signed_count: 2 }).word, 'Rejected');
  assert.equal(paperState({ status: 'void', signed_count: 1 }).word, 'Voided');
  assert.equal(paperState({ status: 'voided', signed_count: 1 }).word, 'Voided');
  assert.equal(paperState({ status: 'partially_signed', signed_count: 1 }).word, 'Partly signed');
  assert.equal(paperState({ status: 'sent', signed_count: 0 }).word, 'Sent');
  assert.equal(paperState({ status: 'expired', signed_count: 0 }).key, 'unrecognised', 'an unknown status is never Sent');
});

test('the Paper tab counts rejected and void paper as final', () => {
  const read = { state: 'ready', value: [
    { id: 1, deal_id: 9, status: 'rejected', signed_count: 1, recipient_count: 2 },
    { id: 2, deal_id: 9, status: 'void', signed_count: 1, recipient_count: 2 },
    { id: 3, deal_id: 9, status: 'partially_signed', signed_count: 1, recipient_count: 2 },
  ] };
  const p = paperRows(read, 9);
  assert.deepEqual([p.rejected, p.voided, p.partly, p.executed], [1, 1, 1, 0]);
});

test('the list strip keeps a partly signed envelope\'s remaining signatures outstanding', () => {
  assert.deepEqual(outstandingOf([
    { status: 'partially_signed', recipient_count: 2, signed_count: 1 },
    { status: 'rejected', recipient_count: 2, signed_count: 1 },
    { status: 'void', recipient_count: 3, signed_count: 0 },
    { status: 'partially_signed', recipient_count: 0, signed_count: 0 },
  ]), { outstanding: 1, unrecorded: 1 });
});

test('the list and the export name every stored status in the lifecycle\'s words', () => {
  assert.equal(paperWord('partially_signed'), 'Partly signed');
  assert.equal(paperWord('rejected'), 'Declined');
  assert.equal(paperWord('declined'), 'Declined');
  assert.equal(paperWord('void'), 'Voided');
  assert.equal(paperWord('voided'), 'Voided');
  assert.equal(paperWord('expired'), 'Not recorded');
});

test('the frontend table equals the Worker mapping, status by status', () => {
  const worker = workerTable();
  assert.ok(Object.keys(worker).length >= 8, 'the Worker table was read');
  assert.deepEqual({ ...ENVELOPE_STATUS_STATE }, worker);
});
