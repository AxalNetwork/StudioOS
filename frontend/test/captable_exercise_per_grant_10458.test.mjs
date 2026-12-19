/**
 * #10458 (D10458) — on the Option pool tab an exercise shows against the grant
 * it came from, or once for the holder when the record does not say which.
 *
 * WHAT IS PINNED (the pure models the tab and the History dialog draw from):
 *   - one holder, two grants, one exercise of 25 linked to the second grant:
 *     only that grant reads "Exercised 25"; the other reads "Not exercised";
 *   - the same exercise with no link: neither grant claims it (both read Not
 *     recorded) and it is listed once for the holder, "Exercised 25 · grant not
 *     recorded"; on main both grants read "Exercised 25";
 *   - the pool tiles are identical with and without the link;
 *   - the exercise form links the holder's only grant without asking, offers a
 *     choice when there are two, and posts the choice as `related_uid`.
 * Synthetic venture only.
 *
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/captable_exercise_per_grant_10458.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { grantRows, poolTiles, unallocatedExercises } from '../src/pages/raise/captable/poolModel.js';
import { exerciseGrants, exerciseGrantUid, issuanceBody } from '../src/pages/raise/captable/historyModel.js';

const HOLDER = { holder_id: 7, name: 'Bo Employee' };
const grant = (uid, shares, on) => ({ uid, kind: 'grant', status: 'recorded', holder: HOLDER, class_uid: 'pool-1', shares, issued_on: on, price_per_share_micros: 100000, currency: 'USD' });
function record(link) {
  return {
    currency: { code: 'USD' },
    by_holder: { available: true, rows: [{ holder_id: 7, name: 'Bo Employee', kind: 'employee' }] },
    classes: { available: true, rows: [{ uid: 'pool-1', name: '2026 Plan', kind: 'option_pool', authorized_shares: 1000 }, { uid: 'common', name: 'Common', kind: 'common' }] },
    by_class: { available: true, rows: [{ uid: 'pool-1', name: '2026 Plan', kind: 'option_pool', authorized_shares: 1000, options_granted: 135, options_exercised: 25, unallocated: 840 }] },
    issuances: { available: true, rows: [
      grant('g-1', 100, '2026-02-01'),
      grant('g-2', 60, '2026-05-01'),
      { uid: 'x-1', kind: 'exercise', status: 'recorded', holder: HOLDER, class_uid: 'common', from_class_uid: 'pool-1', shares: 25, issued_on: '2026-08-01', related_uid: link },
    ] },
  };
}
const plan = { grants: [
  { id: 1, holder_id: 7, issuance_uid: 'g-1', total_shares: 100, vested_shares: 50, unvested_shares: 50, total_months: 48, cliff_months: 12, start_date: '2026-02-01' },
  { id: 2, holder_id: 7, issuance_uid: 'g-2', total_shares: 60, vested_shares: 0, unvested_shares: 60, total_months: 48, cliff_months: 12, start_date: '2026-05-01' },
] };
const exerciseOf = (rows) => rows.map((r) => [r.key, r.exercise]);

test('#10458 a linked exercise shows only on its own grant', () => {
  assert.deepEqual(exerciseOf(grantRows(plan, record('g-2'))), [[1, 'Not exercised'], [2, 'Exercised 25']]);
  assert.deepEqual(unallocatedExercises(record('g-2')), []);
});

test('#10458 an unlinked exercise is the holder\'s, once; neither grant claims it', () => {
  assert.deepEqual(exerciseOf(grantRows(plan, record(null))), [[1, 'Not recorded'], [2, 'Not recorded']]);
  assert.deepEqual(unallocatedExercises(record(null)), [{ key: '7', holder: 'Bo Employee', exercise: 'Exercised 25 · grant not recorded' }]);
  // A link to something that is not a recorded grant is no link.
  assert.deepEqual(unallocatedExercises(record('g-gone')).map((u) => u.exercise), ['Exercised 25 · grant not recorded']);
});

test('#10458 the pool tiles are the same with and without the link', () => {
  assert.deepEqual(poolTiles(record('g-2'), plan), poolTiles(record(null), plan));
});

test('#10458 the exercise form: one grant is linked without asking; two are a choice posted as related_uid', () => {
  const rec = record(null);
  const two = exerciseGrants(rec, { id: 7 }, 'pool-1');
  assert.deepEqual(two.map((g) => g.uid), ['g-1', 'g-2']);
  const base = { kind: 'exercise', holder: { id: 7 }, pool_uid: 'pool-1', class_uid: 'common', shares: '25', price: '', date: '2026-08-01' };
  assert.equal(exerciseGrantUid(base, two), '', 'two grants and no choice: unallocated, never guessed');
  assert.equal(exerciseGrantUid({ ...base, grant_uid: 'g-2' }, two), 'g-2');
  assert.equal(exerciseGrantUid({ ...base, grant_uid: 'g-zz' }, two), '', 'a stale choice is dropped');
  const one = two.slice(0, 1);
  assert.equal(exerciseGrantUid(base, one), 'g-1');
  const body = issuanceBody({ ...base, grant_uid: exerciseGrantUid({ ...base, grant_uid: 'g-2' }, two) });
  assert.deepEqual([body.missing, body.body.related_uid, body.body.from_class_uid], [[], 'g-2', 'pool-1']);
  const none = issuanceBody({ ...base, grant_uid: '' });
  assert.equal('related_uid' in none.body, false);
  assert.deepEqual(exerciseGrants(rec, { name: 'Typed Only' }, 'pool-1'), [], 'a holder typed by name has no grant to pick');
  assert.deepEqual(exerciseGrants(rec, { id: 7 }, 'other-pool'), []);
});
