// #10249: check-reload-loop's verdicts. Zero reloads, an unarmed page, a navigation that is not the update
// reload, stale or malformed attempt evidence and a worker that never takes control each fail; one marked
// reload onto a new document, recorded against the build that reloaded, passes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { RELOAD_CEILING, attemptProblem, isMarkedReload, reloadVerdict, typingVerdict, updateVerdict } from './reloadVerdict.mjs';

const OLD = '/assets/index-a.js';
const storm = { documents: 1, navigations: 1, markedDocuments: 1, stored: `1@${OLD}`, url: '?__swreload=1', oldBuild: OLD, booted: true };

test('#10249 acceptance: no reload fails, one marked reload passes, six fail', () => {
  const none = reloadVerdict({ ...storm, documents: 0, navigations: 0, markedDocuments: 0, stored: null });
  assert.equal(none.length, 1);
  assert.match(none[0], /produced no new document/);
  assert.deepEqual(reloadVerdict(storm), []);
  const six = reloadVerdict({ ...storm, documents: 6, navigations: 6, markedDocuments: 6, stored: null, url: '' });
  assert.ok(six.some((f) => /produced 6 navigations \(ceiling 3\)/.test(f)), six.join('\n'));
  assert.ok(six.some((f) => /holds no attempt/.test(f)), six.join('\n'));
});

test('an unarmed page fails even when the count looks right', () => {
  assert.deepEqual(reloadVerdict({ ...storm, booted: false }),
    ['the reloaded page never set __axalBooted, so the update listener was never shown to be armed']);
});

test('review: an unrelated navigation is not the update reload', () => {
  const f = reloadVerdict({ ...storm, markedDocuments: 0 });
  assert.ok(f.some((x) => /none was created at a URL carrying __swreload/.test(x)), f.join('\n'));
  assert.equal(isMarkedReload('http://h/login/?__swreload=1'), true);
  assert.equal(isMarkedReload('http://h/login/?__swreload='), false);
  assert.equal(isMarkedReload('http://h/login/?__swreload=0'), false);
  assert.equal(isMarkedReload('http://h/login/?x__swreload=1'), false);
  assert.equal(isMarkedReload('http://h/login/'), false);
  // Re-review R1: the marker is a query parameter, never part of a fragment.
  assert.equal(isMarkedReload('http://h/login/?__swreload=1#panel'), true);
  assert.equal(isMarkedReload('http://h/login/#panel?__swreload=1'), false);
  assert.equal(isMarkedReload('?__swreload=1'), true);
});

test('re-review R1: the evidence is what reloadWithinBudget writes, within the budget, agreeing with the URL', () => {
  // A bare count where the build was known is not recordAttempt's write.
  assert.match(attemptProblem({ stored: '1', oldBuild: OLD }), /carries no build/);
  // Over the budget of one, in storage or in the URL.
  assert.match(attemptProblem({ stored: `2@${OLD}`, oldBuild: OLD, url: '?__swreload=2' }), /exceeds the budget of 1/);
  assert.match(attemptProblem({ stored: null, url: '?__swreload=2', storageWritable: false }), /exceeds the budget of 1/);
  // Storage and URL disagree.
  assert.match(attemptProblem({ stored: `1@${OLD}`, oldBuild: OLD, url: '?__swreload=2', budget: 2 }), /disagree/);
  // URL-only evidence only where storage refuses writes.
  assert.match(attemptProblem({ stored: null, url: '?__swreload=1' }), /accepts writes here, holds no attempt/);
  assert.equal(attemptProblem({ stored: null, url: '?__swreload=1', storageWritable: false }), null);
  assert.equal(attemptProblem({ stored: `1@${OLD}`, oldBuild: OLD, url: '?__swreload=1' }), null);
  // The replaceState-then-unrelated-document shape: one document, none created at the marker.
  const f = reloadVerdict({ ...storm, navigations: 2, markedDocuments: 0, url: '' });
  assert.ok(f.some((x) => /none was created at a URL carrying __swreload/.test(x)), f.join('\n'));
});

test('review: zero, empty, malformed or another build\'s attempt is not evidence', () => {
  assert.match(attemptProblem({ stored: '0', oldBuild: OLD }), /not a positive count/);
  assert.match(attemptProblem({ stored: '', oldBuild: OLD }), /not a positive count/);
  assert.match(attemptProblem({ stored: 'x@/assets/index-a.js', oldBuild: OLD }), /not a positive count/);
  assert.match(attemptProblem({ stored: '1@/assets/index-z.js', oldBuild: OLD }), /another build/);
  assert.match(attemptProblem({ stored: null, url: '?__swreload=' }), /not a positive count/);
  assert.match(attemptProblem({ stored: null, url: '?__swreload=0' }), /not a positive count/);
  assert.match(attemptProblem({ stored: null, url: '?x__swreload=1', storageWritable: false }), /recorded the attempt nowhere/);
  assert.equal(attemptProblem({ stored: null, url: '?a=b&__swreload=1', storageWritable: false }), null, 'storage refused: the URL marker carries it');
  assert.equal(attemptProblem({ stored: '1', oldBuild: null }), null, 'no build known when it was written');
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
  build: NEW, newBuild: NEW, oldBuild: OLD, booted: true, newBuildExecuted: true, loginReady: true, pageErrors: [], assetStatus: 200,
  documents: 1, navigations: 1, markedDocuments: 1, stored: `1@${OLD}`,
};

test('two versions: the tab ends on version 2 within the bound', () => {
  assert.deepEqual(updateVerdict(healthy), []);
  assert.deepEqual(updateVerdict({ ...healthy, navigations: 2, url: '?__swreload=1' }), []);
  assert.deepEqual(updateVerdict({ ...healthy, stored: null, url: '?__swreload=1', storageWritable: false }), []);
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
  // Re-review R3: both flags set, then a throw before the login screen mounts.
  one({ loginReady: false }, /login screen never rendered/);
  one({ pageErrors: ['boom after boot'] }, /an uncaught error after the update: boom after boot/);
  one({ documents: 0, navigations: 0, markedDocuments: 0 }, /never reloaded onto version 2/);
  one({ markedDocuments: 0 }, /no document was created at a URL carrying __swreload/);
  one({ navigations: 4 }, /4 navigations \(ceiling 3\)/);
  one({ stored: null, url: '' }, /holds no attempt/);
  one({ stored: null, url: '', storageWritable: false }, /recorded the attempt nowhere/);
  one({ stored: '0' }, /not a positive count/);
  one({ stored: '1@/assets/index-z.js' }, /another build/);
  one({ preStored: `1@${OLD}` }, /already recorded before the update/);
  // Review: a first-install reload counted from the very first document.
  one({ firstVisitNavigations: 1 }, /a first visit reloaded 1 time/);
});

test('#10249: typing holds the update reload, survives it, and releases it', () => {
  const healthy = {
    typed: 'a', controllerWhileTyping: 'v2', newVersion: 'v2', documentsWhileTyping: 0, valueWhileTyping: 'a',
    documentsAfter: 1, markedAfter: 1, buildAfter: '/assets/b.js', newBuild: '/assets/b.js',
  };
  assert.deepEqual(typingVerdict(healthy), []);
  const one = (change, pattern) => assert.ok(typingVerdict({ ...healthy, ...change }).some((f) => pattern.test(f)), JSON.stringify(change));
  one({ controllerWhileTyping: 'v1' }, /never controlled the tab while it held typing/);
  one({ documentsWhileTyping: 1 }, /reloaded 1 time\(s\) while a field held typing/);
  one({ valueWhileTyping: null }, /typed text was lost/);
  one({ typed: '', valueWhileTyping: '' }, /typed text was lost/);
  one({ documentsAfter: 0, markedAfter: 0 }, /held for ever/);
  one({ markedAfter: 0 }, /not through the update reload/);
  one({ buildAfter: '/assets/a.js' }, /not version 2's/);
});

test('check-reload-loop decides through these verdicts and runs the two-version case', () => {
  const src = readFileSync(new URL('../check-reload-loop.mjs', import.meta.url), 'utf8');
  assert.match(src, /from '\.\/lib\/reloadVerdict\.mjs'/);
  assert.match(src, /reloadVerdict\(\{/);
  assert.match(src, /updateVerdict\(\{/);
  assert.match(src, /typingVerdict\(\{/);
  assert.match(src, /registration\.update\(\)|reg\.update\(\)/);
  assert.match(src, /AXAL_VERSION_CHECK/, 'the controller is identified by a handshake, not by cache names');
  assert.match(src, /const firstVisitNavigations = tabCounts\.documents - 1;/, 'the first visit is counted from its first document');
  assert.match(src, /addInitScript\(/, 're-review R2: documents are counted when created, not at DOMContentLoaded');
  assert.doesNotMatch(src, /on\('domcontentloaded'/, 're-review R2: DOMContentLoaded is not the document count');
  assert.match(src, /const MAX_SW_RELOADS = \(\\d\+\);/, 'the budget is read from pwa.js');
  assert.doesNotMatch(src, /const NAVIGATING = [^\n]*(navigat\||Target closed)/, 're-review R4: only a replaced context is retried');
  assert.doesNotMatch(src, /\|\| state \|\|/, 'an unreadable final state is never replaced by an earlier snapshot');
  assert.doesNotMatch(src, /__axalBooted[^\n]*\.catch\(\(\) => \{\}\)/, 'a boot timeout is not swallowed');
  assert.doesNotMatch(src, /if \(navigations > CEILING\)/, 'the ceiling-only verdict is gone');
});
