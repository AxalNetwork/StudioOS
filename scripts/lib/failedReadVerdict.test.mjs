// #10243: the --fail-reads verdict of check-workspace-frames, judged per region. The DOM cases (controls, nested
// regions, previews, split claims) run in Chromium as REGION_FIXTURES inside the check itself; these are the pure parts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { failedReadVerdict, claimOf, assembleRegions, ratchetKnown, knownDefectProblems, REGION_FIXTURES } from './failedReadVerdict.mjs';

const fails = (regions, extra = {}) => failedReadVerdict({ regions, ...extra }).failures;

test('the acceptance cases from #10243', () => {
  assert.equal(fails(['Funds No records']).length, 1);
  assert.equal(fails(['Funds $0']).length, 1);
  assert.equal(fails(['Funds No records', 'Retry mail sync']).length, 1, 'a Retry in another region does not excuse it');
  assert.deepEqual(fails(['Funds could not be read. Retry']), []);
  assert.deepEqual(fails(['Funds', 'Institutional add-on. Your plan does not include fund analytics.']), []);
});

test('re-review F3: each claim is judged on its own; a read receipt is not a stated failure', () => {
  const v = failedReadVerdict({ regions: ['Statements export not built yet. No records. Funds $0'] });
  assert.deepEqual(v.findings.map((f) => f.claim), ['zero'], 'the boundary excuses the empty claim, never the zero');
  assert.equal(fails(['Fund balance $0. Inbox message not read']).length, 1);
  assert.deepEqual(fails(['Sources 0 not read yet']), []);
  assert.equal(failedReadVerdict({ regions: ['No records. Funds $0'] }).findings.length, 2, 'both claims are reported');
});

test('a page need not mention the failure at all', () => {
  assert.deepEqual(fails(['Overview', 'Open the Deals zone to see your pipeline.']), []);
});

test('review: a notice answers for its own region, never for the page', () => {
  assert.equal(fails(['Explore the add-on catalog', 'Funds $0']).length, 1, 'a lowercase "the add-on" is not a lock');
  assert.equal(fails(['Institutional add-on', 'Funds No records']).length, 1, 'a lock in one panel does not excuse another');
  // Re-review F5: lock wording excuses nothing; the lock is found by its own element in the check.
  assert.equal(fails(['Explore the Calendar add-on catalog. No records']).length, 1);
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
    'Range 0 - 5', 'Ratio 0.25x', 'Scale 0%–100%', 'Band $0 - $5', 'Fee 0bps–25bps']) {
    assert.equal(claimOf(t), null, t);
  }
});

test('regions are assembled from their own fragments, in order; help text is no figure', () => {
  assert.deepEqual(assembleRegions([{ text: 'No', region: 0 }, { text: 'Mail', region: 1 }, { text: 'records', region: 0 }]),
    [{ text: 'No records', fragments: ['No', 'records'], figures: ['No', 'records'] },
      { text: 'Mail', fragments: ['Mail'], figures: ['Mail'] }]);
  assert.deepEqual(assembleRegions([]), []);
  const helped = assembleRegions([{ text: 'Cohorts', region: 0 }, { text: 'shows $0.', region: 0, help: true }]);
  assert.deepEqual(helped[0].figures, ['Cohorts']);
  assert.deepEqual(failedReadVerdict({ regions: helped }).failures, []);
  const emptyInHelp = assembleRegions([{ text: 'No records yet', region: 0, help: true }]);
  assert.equal(failedReadVerdict({ regions: emptyInHelp }).failures.length, 1, 'help text still makes empty claims');
});

test('a skeleton is its own failure, never a finding', () => {
  const v = failedReadVerdict({ regions: ['Institutional add-on'], skeletons: 2 });
  assert.deepEqual(v.findings, []);
  assert.equal(v.skeletonFailures.length, 1);
  assert.equal(v.failures.length, 1);
});

test('statesOverviewFailure needs THIS bucket\'s overview to be stated unreadable, and no false answer', () => {
  assert.equal(failedReadVerdict({ regions: ['The Build overview could not be read.'] }).statesOverviewFailure('Build'), true);
  // Re-review F5: another read of the same bucket failing is no reason for a board without links.
  assert.equal(failedReadVerdict({ regions: ['Build market feed could not be read'] }).statesOverviewFailure('Build'), false);
  assert.equal(failedReadVerdict({ regions: ['Mail could not be read.'] }).statesOverviewFailure('Build'), false);
  assert.equal(failedReadVerdict({ regions: ['Deals No records', 'The Build overview could not be read.'] })
    .statesOverviewFailure('Build'), false);
});

test('the known-defect ratchet: one entry per finding, exact text for zeros, and it fails once they are gone', () => {
  const zero = (text) => ({ claim: 'zero', text, message: `shows a zero when the read failed ("${text}")` });
  const empty = (text) => ({ claim: 'empty', text, message: `claims "no records" when the read failed ("${text}")` });
  const known = new Map([['partner /x', { issue: 10342, findings: [
    { claim: 'zero', text: 'MADE 0 outcome recorded' }, { claim: 'zero', text: '0' },
    { claim: 'empty', includes: 'No runs of this yet' },
  ] }]]);
  const listed = ratchetKnown('partner /x', [zero('Made 0 outcome recorded'), zero('0'), empty('Note for May No runs of this yet.')], known);
  assert.deepEqual(listed.failures, []);
  assert.match(listed.known, /#10342/);
  // Re-review F4: a fourth bare "0" is one finding too many; a new zero in a known region changes its text.
  const fourth = ratchetKnown('partner /x', [zero('Made 0 outcome recorded'), zero('0'), zero('0'), empty('No runs of this yet')], known);
  assert.equal(fourth.failures.length, 1, fourth.failures.join('\n'));
  const widened = ratchetKnown('partner /x', [zero('Made 0 outcome recorded Balance $0'), zero('0'), empty('No runs of this yet')], known);
  assert.equal(widened.failures.length, 2, 'the changed region fails and its entry is left unused');
  // A phrase names an empty claim only: a zero in that region does not match it.
  const zeroInPhrase = ratchetKnown('partner /x', [zero('Made 0 outcome recorded'), zero('0'), zero('No runs of this yet. Spend $0')], known);
  assert.equal(zeroInPhrase.failures.length, 2);
  const cleaned = ratchetKnown('partner /x', [], known);
  assert.equal(cleaned.failures.length, 3);
  assert.match(cleaned.failures[0], /remove it from KNOWN_FAILED_READ_DEFECTS\["partner \/x"\]/);
  assert.deepEqual(ratchetKnown('partner /y', [zero('0')], known), { failures: [zero('0').message], known: null });
});

test('the DOM fixtures cover the review\'s cases both ways', () => {
  assert.ok(REGION_FIXTURES.some((x) => x.pass) && REGION_FIXTURES.some((x) => !x.pass));
  assert.ok(REGION_FIXTURES.some((x) => /<button>Retry mail sync<\/button><\/section>/.test(x.html) && !x.pass));
  assert.ok(REGION_FIXTURES.some((x) => /<strong>records<\/strong>/.test(x.html) && !x.pass));
  // Re-review F1/F2: inline child mid-claim, clickable Cards, unmarked prose and a non-field count.
  for (const shape of [/No <strong>data<\/strong> right now/, /<button type="button" class="rounded-axal-lg">/,
    /<a href="#x"><div class="rounded-axal-lg">/, /cash balance is \$0\./, /OCR extraction returned 0 of 200/]) {
    assert.ok(REGION_FIXTURES.some((x) => shape.test(x.html) && !x.pass), String(shape));
  }
});

test('check-workspace-frames judges failed reads through this module, not page-wide text', () => {
  const src = readFileSync(new URL('../check-workspace-frames.mjs', import.meta.url), 'utf8');
  assert.match(src, /import \{[^}]*failedReadVerdict[^}]*\} from '\.\/lib\/failedReadVerdict\.mjs'/);
  assert.match(src, /page\.evaluate\(collectFragments, '\[data-app-main\]'\)/);
  assert.match(src, /REGION_FIXTURES/);
  assert.doesNotMatch(src, /claimsEmpty|statesFailure: \/|region\.innerText/, 'no whole-page or innerText judgement is left');
  assert.match(src, /retryPressed/, 'only a read after Retry may succeed in the recovery case');
  // Re-review F6: only a read the Retry click itself started is answered.
  assert.match(src, /x-frame-check-retry/);
  assert.match(src, /no read was started by the Retry click itself/);
  // Re-review F5: the lock is its own element, the root excuse is the bucket's own overview.
  assert.match(src, /locked: !!document\.querySelector\('\[data-testid="investor-fund-locked"\]'\)/);
  assert.match(src, /reads\.statesOverviewFailure\(root\.label\)/);
  assert.doesNotMatch(src, /signatures:/, 'known defects are listed per finding, not by substring signature');
});

test('re-review F2: no zero hides in prose or a counter-shaped phrase; only marked help and field help are exempt', () => {
  const region = (fragments) => ({ text: fragments.join(' '), fragments });
  assert.equal(fails([region(['Your available cash balance is $0.'])]).length, 1);
  assert.equal(fails([region(['OCR extraction returned 0 of 200 characters'])]).length, 1);
  assert.equal(fails([region(['Balance', '$0'])]).length, 1);
  const src = readFileSync(new URL('./failedReadVerdict.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /const (PROSE|COUNTER|LOCKED) =/, 'no wording-based exemption for prose, counters or locks');
  assert.match(src, /aria-describedby/, 'a field\'s own help is found by the field that names it');
});

test('ratchet entries ignore case, since CSS text-transform is not in the DOM text', () => {
  const known = new Map([['a /b', { issue: 1, findings: [{ claim: 'zero', text: 'BOOKED 0 0 PAID' }] }]]);
  assert.deepEqual(ratchetKnown('a /b', [{ claim: 'zero', text: 'Booked 0 0 paid', message: 'm' }], known).failures, []);
});

test('every known-defect entry names its tracking issue and well-formed findings', () => {
  const ok = { issue: 10342, findings: [{ claim: 'zero', text: 'Made 0 outcome recorded' }, { claim: 'empty', includes: 'No runs of this yet' }] };
  assert.deepEqual(knownDefectProblems(new Map([['partner /x', ok]])), []);
  const one = (key, entry, re) => {
    const problems = knownDefectProblems(new Map([[key, entry]]));
    assert.equal(problems.length, 1, problems.join('\n'));
    assert.match(problems[0], re);
  };
  one('partner /x', { ...ok, issue: undefined }, /names no tracking issue/);
  one('partner /x', { ...ok, issue: 0 }, /names no tracking issue/);
  one('partner /x', { ...ok, issue: '10342' }, /names no tracking issue/);
  one('partner /x', { issue: 10342, findings: [] }, /lists no finding/);
  one('partner /x', { issue: 10342 }, /lists no finding/);
  one('/x', ok, /is not "<role> <route>"/);
  one('partner /x', { issue: 1, findings: [{ claim: 'blank', text: 'x' }] }, /is not "empty" or "zero"/);
  one('partner /x', { issue: 1, findings: [{ claim: 'zero' }] }, /exactly one of text or includes/);
  one('partner /x', { issue: 1, findings: [{ claim: 'empty', text: 'a', includes: 'a' }] }, /exactly one of text or includes/);
  one('partner /x', { issue: 1, findings: [{ claim: 'zero', text: '  ' }] }, /text is empty/);
  one('partner /x', { issue: 1, findings: [{ claim: 'zero', includes: 'Spend' }] }, /includes names an empty claim only/);
  assert.deepEqual(knownDefectProblems([]), ['the known-defect table is not a Map']);
});

test('the boundary and bucket-root fixtures are present both ways', () => {
  const overview = REGION_FIXTURES.filter((x) => x.overview);
  assert.ok(overview.some((x) => x.overview[1]) && overview.some((x) => !x.overview[1]));
  assert.ok(REGION_FIXTURES.some((x) => !/<(section|article)|rounded-axal-lg|role=/.test(x.html) && x.pass));
  assert.ok(REGION_FIXTURES.some((x) => !/<(section|article)|rounded-axal-lg|role=/.test(x.html) && !x.pass));
  // The rule itself, without a browser: wording about another bucket or another read never names this overview.
  assert.equal(failedReadVerdict({ regions: ['The Raise overview could not be read.'] }).statesOverviewFailure('Build'), false);
  assert.equal(failedReadVerdict({ regions: ['The Build overview could not be read.'] }).statesOverviewFailure('Build'), true);
});
