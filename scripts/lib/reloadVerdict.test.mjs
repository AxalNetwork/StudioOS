// #10249: check-reload-loop's verdicts. Zero reloads, an unarmed page, a navigation that is not the update
// reload, stale or malformed attempt evidence and a worker that never takes control each fail; one marked
// reload onto a new document, recorded against the build that reloaded, passes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { RELOAD_CEILING, attemptProblem, isMarkedReload, reloadVerdict, updateVerdict } from './reloadVerdict.mjs';

const OLD = '/assets/index-a.js';
const storm = { documents: 1, navigations: 1, markedNavigations: 1, stored: `1@${OLD}`, oldBuild: OLD, booted: true };

test('#10249 acceptance: no reload fails, one marked reload passes, six fail', () => {
  const none = reloadVerdict({ ...storm, documents: 0, navigations: 0, markedNavigations: 0, stored: null });
  assert.equal(none.length, 1);
  assert.match(none[0], /produced no new document/);
  assert.deepEqual(reloadVerdict(storm), []);
  const six = reloadVerdict({ ...storm, documents: 6, navigations: 6, markedNavigations: 6, stored: null });
  assert.ok(six.some((f) => /produced 6 navigations \(ceiling 3\)/.test(f)), six.join('\n'));
  assert.ok(six.some((f) => /recorded the attempt nowhere/.test(f)), six.join('\n'));
});

test('an unarmed page fails even when the count looks right', () => {
  assert.deepEqual(reloadVerdict({ ...storm, booted: false }),
    ['the reloaded page never set __axalBooted, so the update listener was never shown to be armed']);
});

test('review: an unrelated navigation is not the update reload', () => {
  const f = reloadVerdict({ ...storm, markedNavigations: 0 });
  assert.ok(f.some((x) => /no navigation carried __swreload/.test(x)), f.join('\n'));
  assert.equal(isMarkedReload('http://h/login/?__swreload=1'), true);
  assert.equal(isMarkedReload('http://h/login/?__swreload='), false);
  assert.equal(isMarkedReload('http://h/login/?__swreload=0'), false);
  assert.equal(isMarkedReload('http://h/login/?x__swreload=1'), false);
  assert.equal(isMarkedReload('http://h/login/'), false);
});

test('review: zero, empty, malformed or another build\'s attempt is not evidence', () => {
  assert.match(attemptProblem({ stored: '0', oldBuild: OLD }), /not a positive count/);
  assert.match(attemptProblem({ stored: '', oldBuild: OLD }), /not a positive count/);
  assert.match(attemptProblem({ stored: 'x@/assets/index-a.js', oldBuild: OLD }), /not a positive count/);
  assert.match(attemptProblem({ stored: '1@/assets/index-z.js', oldBuild: OLD }), /another build/);
  assert.match(attemptProblem({ stored: null, url: '?__swreload=' }), /not a positive count/);
  assert.match(attemptProblem({ stored: null, url: '?__swreload=0' }), /not a positive count/);
  assert.match(attemptProblem({ stored: null, url: '?x__swreload=1' }), /recorded the attempt nowhere/);
  assert.equal(attemptProblem({ stored: null, url: '?a=b&__swreload=1' }), null, 'storage refused: the URL marker carries it');
  assert.equal(attemptProblem({ stored: '1', oldBuild: OLD }), null, 'no build known when it was written');
  assert.equal(reloadVerdict({ ...storm, stored: '0' }).length, 1);
});

test('counts and the ceiling', () => {
  assert.deepEqual(reloadVerdict({ ...storm, navigations: RELOAD_CEILING }), []);
  assert.equal(reloadVerdict({ ...storm, navigations: RELOAD_CEILING + 1 }).length, 1);
  assert.equal(reloadVerdict({ ...storm, navigations: Number.NaN }).length, 1);
});

const NEW = '/assets/index-av2.js';
const healthy = {
  firstVisitNavigations: 0, preStored: null, controlled: true, controllerVersion: 'v2',
  cacheNames: ['studioos-precache-v2', 'studioos-static-v2'], oldVersion: 'v1', newVersion: 'v2',
  build: NEW, newBuild: NEW, oldBuild: OLD, booted: true, newBuildExecuted: true, assetStatus: 200,
  documents: 1, navigations: 1, markedNavigations: 1, stored: `1@${OLD}`,
};

test('two versions: the tab ends on version 2 within the bound', () => {
  assert.deepEqual(updateVerdict(healthy), []);
  assert.deepEqual(updateVerdict({ ...healthy, navigations: 2, stored: null, url: '?__swreload=1' }), []);
});

test('two versions: each way of not reaching version 2 fails on its own', () => {
  const one = (change, pattern) => {
    const failures = updateVerdict({ ...healthy, ...change });
    assert.ok(failures.length >= 1 && failures.some((f) => pattern.test(f)), `${JSON.stringify(change)}: ${failures.join(' | ')}`);
  };
  one({ cacheNames: ['studioos-precache-v1'] }, /version 2 \(v2\) never installed/);
  one({ cacheNames: ['studioos-precache-v1', 'studioos-precache-v2'] }, /version 1 \(v1\) still holds its precache/);
  one({ controlled: false }, /no service worker controls the tab/);
  one({ controllerVersion: 'v1' }, /controller answers "v1", not version 2's "v2"/);
  one({ controllerVersion: null }, /controller answers nothing/);
  one({ assetStatus: 404 }, /renamed asset answered 404/);
  one({ build: OLD }, /runs \/assets\/index-a\.js, not version 2's/);
  // Review: version 2's module tag present and served, but its script threw before booting.
  one({ booted: false }, /never set __axalBooted — version 2 did not boot/);
  one({ newBuildExecuted: false }, /in the page but never executed/);
  one({ documents: 0, navigations: 0, markedNavigations: 0 }, /never reloaded onto version 2/);
  one({ markedNavigations: 0 }, /no navigation carried __swreload/);
  one({ navigations: 4 }, /4 navigations \(ceiling 3\)/);
  one({ stored: null, url: '' }, /recorded the attempt nowhere/);
  one({ stored: '0' }, /not a positive count/);
  one({ stored: '1@/assets/index-z.js' }, /another build/);
  one({ preStored: `1@${OLD}` }, /already recorded before the update/);
  // Review: a first-install reload counted from the very first document.
  one({ firstVisitNavigations: 1 }, /a first visit reloaded 1 time/);
});

test('check-reload-loop decides through these verdicts and runs the two-version case', () => {
  const src = readFileSync(new URL('../check-reload-loop.mjs', import.meta.url), 'utf8');
  assert.match(src, /from '\.\/lib\/reloadVerdict\.mjs'/);
  assert.match(src, /reloadVerdict\(\{/);
  assert.match(src, /updateVerdict\(\{/);
  assert.match(src, /registration\.update\(\)|reg\.update\(\)/);
  assert.match(src, /AXAL_VERSION_CHECK/, 'the controller is identified by a handshake, not by cache names');
  assert.match(src, /const firstVisitNavigations = tabDocuments - 1;/, 'the first visit is counted from its first document');
  assert.doesNotMatch(src, /\|\| state \|\|/, 'an unreadable final state is never replaced by an earlier snapshot');
  assert.doesNotMatch(src, /__axalBooted[^\n]*\.catch\(\(\) => \{\}\)/, 'a boot timeout is not swallowed');
  assert.doesNotMatch(src, /if \(navigations > CEILING\)/, 'the ceiling-only verdict is gone');
});
