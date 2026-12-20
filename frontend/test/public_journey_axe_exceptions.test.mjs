/** #10247: shared HTML and selector fragments used to hide unrelated axe findings. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkAxeExceptions, publicJourneyExceptions } from '../tests/e2e/_axe-exceptions.js';

const today = '2026-12-14';
const contrast = { rule: 'color-contrast', where: 'Grow, Share an update', target: ['#period'], max: 1, issue: 8537, expires: today };
const tabs = { ...contrast, target: ['[data-testid="link-mobile-tab-grow"]'] };
const steps = { ...contrast, rule: 'scrollable-region-focusable', target: ['ol[aria-label="Steps"]'] };

test('reports the new checkout element, tab and recovery list despite shared HTML or selector text', () => {
  const findings = [
    { rule: 'color-contrast', where: "Pricing, the chosen plan's checkout", target: ['#checkout-total'], html: '<p class="text-axal-faint">' },
    { rule: 'color-contrast', where: 'sign-in for Grow', target: ['[data-testid="link-mobile-tab-newthing"]'] },
    { rule: 'scrollable-region-focusable', where: 'sign-in after the session ended', target: ['ol'], html: '<ol aria-label="Steps">' },
  ];
  const exceptions = [
    { rule: 'color-contrast', where: 'Register, a refused field', target: ['#register-error'], max: 1, issue: 10331, expires: today },
  ];

  assert.deepEqual(checkAxeExceptions(exceptions, findings, today).unexpected, findings);
  assert.deepEqual(checkAxeExceptions([
    { rule: 'scrollable-region-focusable', where: 'Grow, after recovery', target: ['ol'], max: 1, issue: 10331, expires: today },
  ], [
    { rule: 'scrollable-region-focusable', where: 'Grow, after recovery', target: ['ol'] },
  ], today).unexpected, []);
});

test('the public journey lists no axe exception, because #10331 fixed those findings', () => {
  for (const width of [1440, 390]) {
    for (const list of Object.values(publicJourneyExceptions[width])) assert.deepEqual(list, []);
  }
});

test('requires the exact rule, screen state and nested axe selector', () => {
  const entry = { ...contrast, target: ['iframe', ['app-widget', '#period']] };
  const wrong = [
    { ...entry, rule: 'label-content-name-mismatch' },
    { ...entry, where: 'Grow, Share an update, step 2' },
    { ...entry, target: ['iframe', 'app-widget', '#period'] },
    { ...entry, target: ['iframe', ['#period', 'app-widget']] },
    { ...entry, target: ['iframe', ['app-widget', '#period-other']] },
  ];
  const matching = { ...entry, target: ['iframe', ['app-widget', '#period']] };
  const { unexpected, unused } = checkAxeExceptions([entry], [...wrong, matching], today);

  assert.deepEqual(unexpected, wrong);
  assert.deepEqual(unused, []);
});

test('accepts existing matches through the expiry day and reports occurrences over the maximum', () => {
  const entry = { ...contrast, max: 2 };
  const third = { ...contrast, html: '<span id="period">Extra</span>' };
  const findings = [contrast, { ...contrast }, third];

  assert.deepEqual(checkAxeExceptions([entry], findings.slice(0, 2), today), { unexpected: [], unused: [], expired: [] });
  assert.deepEqual(checkAxeExceptions([entry], findings, today).unexpected, [third]);
});

test('reports stale entries for both a clean checkpoint and a checkpoint never reached', () => {
  const { unused } = checkAxeExceptions([contrast, tabs, { ...steps, where: 'checkpoint removed' }], [contrast], today);

  assert.deepEqual(unused, [tabs, { ...steps, where: 'checkpoint removed' }]);
});

test('reports expired entries even when no corresponding finding exists, and never excuses their findings', () => {
  const expired = { ...contrast, expires: '2026-12-13' };
  const expiredWithoutFinding = { ...tabs, expires: '2026-12-13' };

  assert.deepEqual(checkAxeExceptions([expired, expiredWithoutFinding], [contrast], today), {
    unexpected: [contrast], unused: [], expired: [expired, expiredWithoutFinding],
  });
});

test('rejects duplicate identities and invalid exception metadata', () => {
  assert.throws(() => checkAxeExceptions([contrast, { ...contrast, max: 3 }], [], today), /Duplicate axe exception/);
  for (const change of [{ issue: 0 }, { max: 0 }, { max: 1.5 }, { expires: '2026-02-31' }, { target: [] }]) {
    assert.throws(() => checkAxeExceptions([{ ...contrast, ...change }], [], today), /Invalid axe exception/);
  }
});
