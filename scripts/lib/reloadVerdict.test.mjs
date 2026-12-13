// #10249: check-reload-loop's verdicts. Zero navigations, an unarmed page and a worker that never takes
// control each fail; a reload within the budget, recorded in storage or in the URL, passes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { RELOAD_CEILING, reloadVerdict, updateVerdict } from './reloadVerdict.mjs';

test('#10249 acceptance: zero navigations fails, one recorded reload passes, six fail', () => {
  assert.equal(reloadVerdict({ navigations: 0, stored: null, booted: true }).length, 1);
  assert.match(reloadVerdict({ navigations: 0, stored: null, booted: true })[0], /produced no navigation/);
  assert.deepEqual(reloadVerdict({ navigations: 1, stored: '1' }), []);
  const six = reloadVerdict({ navigations: 6 });
  assert.ok(six.some(f => /produced 6 navigations \(ceiling 3\)/.test(f)), six.join('\n'));
  assert.ok(six.some(f => /recorded the attempt nowhere/.test(f)), six.join('\n'));
});

test('an unarmed page fails even when the count looks right', () => {
  assert.deepEqual(reloadVerdict({ navigations: 1, stored: '1@/assets/index-a.js', booted: false }),
    ['the reloaded page never set __axalBooted, so the update listener was never shown to be armed']);
});

test('the attempt may be recorded in storage or in the URL marker, but somewhere', () => {
  assert.deepEqual(reloadVerdict({ navigations: 2, stored: null, url: '?__swreload=1' }), []);
  assert.deepEqual(reloadVerdict({ navigations: 2, stored: null, url: '?a=b&__swreload=1' }), []);
  assert.deepEqual(reloadVerdict({ navigations: 2, stored: null, url: '?x__swreload=1' }),
    ['the page reloaded but recorded the attempt nowhere — the next document has a fresh budget']);
  assert.deepEqual(reloadVerdict({ navigations: RELOAD_CEILING, stored: '1' }), []);
  assert.equal(reloadVerdict({ navigations: RELOAD_CEILING + 1, stored: '1' }).length, 1);
  assert.equal(reloadVerdict({ navigations: Number.NaN, stored: '1' }).length, 1);
});

const healthy = {
  firstVisitNavigations: 0, controlled: true, cacheNames: ['studioos-precache-v2', 'studioos-static-v2'],
  oldVersion: 'v1', newVersion: 'v2', build: '/assets/index-b.js', newBuild: '/assets/index-b.js',
  assetStatus: 200, navigations: 1, stored: '1@/assets/index-a.js',
};

test('two versions: the tab ends on version 2 within the bound', () => {
  assert.deepEqual(updateVerdict(healthy), []);
  assert.deepEqual(updateVerdict({ ...healthy, navigations: 2, stored: null, url: '?__swreload=1' }), []);
});

test('two versions: each way of not reaching version 2 fails on its own', () => {
  const one = (change, pattern) => {
    const failures = updateVerdict({ ...healthy, ...change });
    assert.ok(failures.length >= 1 && failures.some(f => pattern.test(f)), `${JSON.stringify(change)}: ${failures.join(' | ')}`);
  };
  one({ cacheNames: ['studioos-precache-v1'] }, /version 2 \(v2\) never took control/);
  one({ cacheNames: ['studioos-precache-v1', 'studioos-precache-v2'] }, /version 1 \(v1\) still holds its precache/);
  one({ controlled: false }, /no service worker controls the tab/);
  one({ assetStatus: 404 }, /renamed asset answered 404/);
  one({ build: '/assets/index-a.js' }, /runs \/assets\/index-a\.js, not version 2's/);
  one({ navigations: 0 }, /never reloaded onto version 2/);
  one({ navigations: 4 }, /4 navigations \(ceiling 3\)/);
  one({ stored: null, url: '' }, /recorded its attempt nowhere/);
  one({ firstVisitNavigations: 1 }, /a first visit reloaded 1 time/);
});

test('check-reload-loop decides through these verdicts and runs the two-version case', () => {
  const src = readFileSync(new URL('../check-reload-loop.mjs', import.meta.url), 'utf8');
  assert.match(src, /from '\.\/lib\/reloadVerdict\.mjs'/);
  assert.match(src, /reloadVerdict\(\{/);
  assert.match(src, /updateVerdict\(\{/);
  assert.match(src, /registration\.update\(\)|reg\.update\(\)/);
  assert.doesNotMatch(src, /__axalBooted[^\n]*\.catch\(\(\) => \{\}\)/, 'a boot timeout is not swallowed');
  assert.doesNotMatch(src, /if \(navigations > CEILING\)/, 'the ceiling-only verdict is gone');
});
