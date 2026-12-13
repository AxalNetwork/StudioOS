// #10243: the --fail-reads verdict of check-workspace-frames, judged per region. The DOM cases (controls, nested
// regions, previews, split claims) run in Chromium as REGION_FIXTURES inside the check itself; these are the pure parts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { failedReadVerdict, claimOf, assembleRegions, ratchetKnown, REGION_FIXTURES } from './failedReadVerdict.mjs';

const fails = (regions, extra = {}) => failedReadVerdict({ regions, ...extra }).failures;

test('the acceptance cases from #10243', () => {
  assert.equal(fails(['Funds No records']).length, 1);
  assert.equal(fails(['Funds $0']).length, 1);
  assert.equal(fails(['Funds No records', 'Retry mail sync']).length, 1, 'a Retry in another region does not excuse it');
  assert.deepEqual(fails(['Funds could not be read. Retry']), []);
  assert.deepEqual(fails(['Funds', 'Institutional add-on. Your plan does not include fund analytics.']), []);
});

test('a page need not mention the failure at all', () => {
  assert.deepEqual(fails(['Overview', 'Open the Deals zone to see your pipeline.']), []);
});

test('review: a notice answers for its own region, never for the page', () => {
  assert.equal(fails(['Explore the add-on catalog', 'Funds $0']).length, 1, 'a lowercase "the add-on" is not a lock');
  assert.equal(fails(['Institutional add-on', 'Funds No records']).length, 1, 'a lock in one panel does not excuse another');
  assert.deepEqual(fails(['Build There is no venture to show yet. No records yet']), []);
  assert.deepEqual(fails(['Organizations No store behind this yet']), []);
  assert.deepEqual(fails(['Accounts · Accounts has no page yet.']), []);
  assert.equal(fails(['Statements export not built yet. Funds $0']).length, 1, 'a boundary explains emptiness, not a zero');
  assert.equal(fails(['Accounts has no page yet.', 'Deals 0']).length, 1);
});

test('review: "error" alone is not a stated failed read', () => {
  assert.equal(fails(['Funds No records. Error budget: healthy']).length, 1);
  assert.deepEqual(fails(['Funds No records. Error loading funds.']), []);
});

test('every zero form and empty state counts as an answer', () => {
  for (const t of ['Balance $0', 'Balance $0.00', 'Balance $-0.00', 'Win rate 0%', '0 records', 'Deals 0', '€ 0',
    'Spread 0bps', 'TVPI 0x', 'Raised 0k']) {
    assert.equal(claimOf(t), 'zero', t);
  }
  for (const t of ['No data', 'No results', 'No deals yet', 'None yet', 'No records found']) assert.equal(claimOf(t), 'empty', t);
  for (const t of ['Q4 2026', 'Deals 10', 'Rate 0.5%', 'Due 2026-01-05', 'Opens 10:00', '1/0', '$1,000', 'Scale 0–100',
    'Range 0 - 5', 'Ratio 0.25x']) {
    assert.equal(claimOf(t), null, t);
  }
});

test('regions are assembled from their own fragments, in order', () => {
  assert.deepEqual(assembleRegions([{ text: 'No', region: 0 }, { text: 'Mail', region: 1 }, { text: 'records', region: 0 }]),
    [{ text: 'No records', fragments: ['No', 'records'] }, { text: 'Mail', fragments: ['Mail'] }]);
  assert.deepEqual(assembleRegions([]), []);
});

test('a skeleton is its own failure, never a finding', () => {
  const v = failedReadVerdict({ regions: ['Institutional add-on'], skeletons: 2 });
  assert.deepEqual(v.findings, []);
  assert.equal(v.skeletonFailures.length, 1);
  assert.equal(v.failures.length, 1);
});

test('statesFailure needs a stated failure, no false answer, and the named label when given', () => {
  assert.equal(failedReadVerdict({ regions: ['The Build overview could not be read.'] }).statesFailure('Build'), true);
  assert.equal(failedReadVerdict({ regions: ['Mail could not be read.'] }).statesFailure('Build'), false);
  assert.equal(failedReadVerdict({ regions: ['Deals No records', 'Mail could not be read. Retry'] }).statesFailure(), false);
  assert.equal(failedReadVerdict({ regions: ['Overview'] }).statesFailure(), false);
});

test('the known-defect ratchet matches named claims only and fails once they are gone', () => {
  const known = new Map([['partner /x', { issue: 10342, signatures: ['MADE 0', '=0'] }]]);
  const f = (text) => ({ text, message: `shows a zero when the read failed ("${text}")` });
  const listed = ratchetKnown('partner /x', [f('MADE 0 outcome recorded'), f('0')], known);
  assert.deepEqual(listed.failures, []);
  assert.match(listed.known, /#10342/);
  const extra = ratchetKnown('partner /x', [f('MADE 0 outcome recorded'), f('Balance $0'), f('10 0')], known);
  assert.equal(extra.failures.length, 2, 'a new false answer on a listed route still fails');
  const cleaned = ratchetKnown('partner /x', [], known);
  assert.equal(cleaned.failures.length, 1);
  assert.match(cleaned.failures[0], /remove "partner \/x" from KNOWN_FAILED_READ_DEFECTS/);
  assert.deepEqual(ratchetKnown('partner /y', [f('0')], known), { failures: [f('0').message], known: null });
});

test('the DOM fixtures cover the review\'s cases both ways', () => {
  assert.ok(REGION_FIXTURES.some((x) => x.pass) && REGION_FIXTURES.some((x) => !x.pass));
  assert.ok(REGION_FIXTURES.some((x) => /<button>Retry mail sync<\/button><\/section>/.test(x.html) && !x.pass));
  assert.ok(REGION_FIXTURES.some((x) => /<strong>records<\/strong>/.test(x.html) && !x.pass));
});

test('check-workspace-frames judges failed reads through this module, not page-wide text', () => {
  const src = readFileSync(new URL('../check-workspace-frames.mjs', import.meta.url), 'utf8');
  assert.match(src, /import \{[^}]*failedReadVerdict[^}]*\} from '\.\/lib\/failedReadVerdict\.mjs'/);
  assert.match(src, /page\.evaluate\(collectFragments, '\[data-app-main\]'\)/);
  assert.match(src, /REGION_FIXTURES/);
  assert.doesNotMatch(src, /claimsEmpty|statesFailure: \/|region\.innerText/, 'no whole-page or innerText judgement is left');
  assert.match(src, /retryPressed/, 'only a read after Retry may succeed in the recovery case');
});

test('a zero in prose or a character counter is not a figure; "not read yet" states the non-read', () => {
  const region = (fragments) => ({ text: fragments.join(' '), fragments });
  assert.deepEqual(fails([region(['Vintage cohorts', 'A cohort with nothing distributed shows $0.'])]), []);
  assert.deepEqual(fails([region(['Draft text', '0 of 200 characters'])]), []);
  assert.equal(fails([region(['Balance', '$0'])]).length, 1);
  assert.equal(fails([region(['Balance shows $0'])]).length, 1, 'a short label is not prose');
  assert.deepEqual(fails(['No source not read yet']), []);
});

test('ratchet signatures ignore case, since CSS text-transform is not in the DOM text', () => {
  const known = new Map([['a /b', { issue: 1, signatures: ['BOOKED 0'] }]]);
  assert.deepEqual(ratchetKnown('a /b', [{ text: 'Booked 0 0 paid', message: 'm' }], known).failures, []);
});
