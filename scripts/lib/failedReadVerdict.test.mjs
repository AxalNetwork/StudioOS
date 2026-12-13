// #10243: the --fail-reads verdict of check-workspace-frames, judged per region.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { failedReadVerdict, claimOf, ratchetKnown } from './failedReadVerdict.mjs';

const fails = (regions, extra = {}) => failedReadVerdict({ regions, ...extra }).failures;

test('the acceptance cases from #10243', () => {
  assert.equal(fails(['Funds No records']).length, 1);
  assert.equal(fails(['Funds $0']).length, 1);
  assert.equal(fails(['Funds No records', 'Retry mail sync']).length, 1, 'a Retry in another region does not excuse it');
  assert.deepEqual(fails(['Funds could not be read. Retry']), []);
  assert.deepEqual(fails(['Funds', 'Institutional add-on. Your plan does not include fund analytics.']), []);
});

test('the no-venture notice is a complete answer', () => {
  assert.deepEqual(fails(['Build', 'There is no venture to show yet. Build fills in once you have one.', 'Revenue $0']), []);
});

test('a page need not mention the failure at all', () => {
  assert.deepEqual(fails(['Overview', 'Open the Deals zone to see your pipeline.']), []);
});

test('every zero form counts as an answer', () => {
  for (const t of ['Balance $0', 'Balance $0.00', 'Win rate 0%', '0 records', 'Deals 0', '€ 0']) {
    assert.equal(claimOf(t), 'zero', t);
  }
  for (const t of ['Q4 2026', 'Deals 10', 'Rate 0.5%', 'Due 2026-01-05', 'Opens 10:00', '1/0', '$1,000', 'Fund 0x']) {
    assert.equal(claimOf(t), null, t);
  }
});

test('a skeleton still up fails even behind a lock', () => {
  assert.equal(fails(['Institutional add-on'], { skeletons: 2 }).length, 1);
});

test('statesFailure needs a stated failure and no false answer anywhere', () => {
  assert.equal(failedReadVerdict({ regions: ['Funds could not be read. Retry'] }).statesFailure, true);
  assert.equal(failedReadVerdict({ regions: ['Deals No records', 'Mail could not be read. Retry'] }).statesFailure, false);
  assert.equal(failedReadVerdict({ regions: ['Overview'] }).statesFailure, false);
});

test('check-workspace-frames judges failed reads through this module, not page-wide regexes', () => {
  const src = readFileSync(new URL('../check-workspace-frames.mjs', import.meta.url), 'utf8');
  assert.match(src, /import \{[^}]*failedReadVerdict[^}]*\} from '\.\/lib\/failedReadVerdict\.mjs'/);
  assert.doesNotMatch(src, /claimsEmpty/, 'the whole-page empty regex is gone');
  assert.doesNotMatch(src, /statesFailure: \//, 'the whole-page failure regex is gone');
});

test('a stated boundary answers for its own region only', () => {
  assert.deepEqual(fails(['Organizations No store behind this yet']), []);
  assert.deepEqual(fails(['Accounts · Accounts has no page yet.']), []);
  assert.equal(fails(['Accounts has no page yet.', 'Deals 0']).length, 1);
});

test('the known-defect ratchet reports a listed route and fails once it is clean', () => {
  const known = new Map([['partner /x', 10342]]);
  const listed = ratchetKnown('partner /x', ['shows a zero when the read failed ("0")'], known);
  assert.deepEqual(listed.failures, []);
  assert.match(listed.known, /#10342/);
  const cleaned = ratchetKnown('partner /x', [], known);
  assert.equal(cleaned.failures.length, 1);
  assert.match(cleaned.failures[0], /remove "partner \/x" from KNOWN_FAILED_READ_DEFECTS/);
  assert.deepEqual(ratchetKnown('partner /y', ['f'], known), { failures: ['f'], known: null });
});
