// #10249: the verdicts of scripts/check-reload-loop.mjs, as pure functions so they have unit tests
// (scripts/lib/reloadVerdict.test.mjs). The browser run only measures; these decide pass or fail.
//
// reloadVerdict judges the controllerchange storm. It holds a LOWER bound as well as the ceiling:
// zero navigations used to pass, so a build whose update listener was removed or never armed was
// reported healthy. updateVerdict judges the two-version case, where a real second service-worker
// version is installed from the same server and the tab must end on it.
//
// WHAT COUNTS AS THE UPDATE RELOAD. Not any navigation: a redirect or a history push is not it. The reload
// (`reloadWithinBudget` in frontend/src/lib/reloadGuard.js) records `<n>@<build>` in sessionStorage and
// navigates to the same URL with `__swreload=<n>`. So the evidence is a NEW document whose own URL, read when the
// document is created, carries a positive `__swreload` (a history.replaceState onto the marker followed by some
// other document is not it), and an attempt recorded against the build that reloaded, within the budget, agreeing
// with the URL. A zero, empty or malformed marker, one over the budget, or one recorded against another build or
// without the build that was known, is not evidence.

/** A reload may land as more than one `framenavigated`; the budget is one (MAX_SW_RELOADS in lib/pwa.js). */
export const RELOAD_CEILING = 3;

const positive = (s) => /^\d+$/.test(String(s)) && Number(s) >= 1;

/**
 * The `__swreload` value a URL or search string carries, or null. Parsed with `URL`, as reloadGuard.js reads and
 * writes it, so a fragment is never part of the value and a `?` inside a fragment is never a query.
 */
export function reloadMarker(url) {
  const s = String(url || '');
  try { return new URL(s, 'http://reload.invalid/').searchParams.get('__swreload'); } catch { return null; }
}

/** Whether a document's URL is the update reload's: it carries a positive `__swreload`. */
export const isMarkedReload = (url) => positive(reloadMarker(url));

/**
 * Whether the attempt is recorded where the next document reads it, as `reloadWithinBudget` writes it.
 * @param {{ stored?: string|null, url?: string, oldBuild?: string|null, storageWritable?: boolean, budget?: number }} o
 *   stored: `axal:sw-reload-attempts`; url: the search string; oldBuild: the entry script of the document that
 *   reloaded; storageWritable: whether the page's sessionStorage accepts a write (only where it refuses may the URL
 *   marker carry the attempt alone); budget: MAX_SW_RELOADS in frontend/src/lib/pwa.js.
 * @returns {string|null} why the evidence is not valid, or null when it is
 */
export function attemptProblem({ stored = null, url = '', oldBuild = null, storageWritable = true, budget = 1 }) {
  const marker = reloadMarker(url);
  if (marker != null && !positive(marker)) return `the URL marker __swreload="${marker}" is not a positive count`;
  if (marker != null && Number(marker) > budget) return `the URL marker __swreload=${marker} exceeds the budget of ${budget}`;
  if (stored != null) {
    const m = /^(\d+)(?:@(.+))?$/.exec(String(stored));
    if (!m || !positive(m[1])) return `the stored attempt "${stored}" is not a positive count`;
    // recordAttempt writes `<n>@<build>` whenever a build is known, so a bare count there is not its write.
    if (oldBuild && m[2] !== oldBuild) {
      return m[2] ? `the stored attempt "${stored}" belongs to another build, not ${oldBuild}`
        : `the stored attempt "${stored}" carries no build, but ${oldBuild} was known when it was written`;
    }
    if (Number(m[1]) > budget) return `the stored attempt "${stored}" exceeds the budget of ${budget}`;
    if (marker != null && Number(marker) !== Number(m[1])) {
      return `the stored attempt "${stored}" and the URL marker __swreload=${marker} disagree`;
    }
    return null;
  }
  if (storageWritable !== false) {
    return 'the page reloaded but sessionStorage, which accepts writes here, holds no attempt';
  }
  if (marker == null) return 'the page reloaded but recorded the attempt nowhere — the next document has a fresh budget';
  return null;
}

/**
 * @param {{
 *   documents: number, navigations: number, markedDocuments: number, stored?: string|null, url?: string,
 *   oldBuild?: string|null, booted?: boolean, storageWritable?: boolean, budget?: number, dispatches?: number,
 *   ceiling?: number,
 * }} o
 *   documents: new main-frame documents the storm created (counted when each is created, not when it finishes
 *   parsing); navigations: every main-frame navigation (for the ceiling); markedDocuments: new documents whose own
 *   URL carried a positive `__swreload`; stored: `axal:sw-reload-attempts`;
 *   url: the search string after the storm; oldBuild: the entry the armed page ran; booted: whether it set `__axalBooted`.
 * @returns {string[]} failures, empty when the storm reloaded within its bound and recorded the attempt
 */
export function reloadVerdict({
  documents, navigations, markedDocuments, stored = null, url = '', oldBuild = null,
  booted = true, storageWritable = true, budget = 1, dispatches = 6, ceiling = RELOAD_CEILING,
}) {
  const failures = [];
  if (booted === false) {
    failures.push('the reloaded page never set __axalBooted, so the update listener was never shown to be armed');
  }
  for (const [name, n] of [['navigation', navigations], ['document', documents], ['marked document', markedDocuments]]) {
    if (!Number.isInteger(n) || n < 0) {
      failures.push(`the ${name} count is not a count (${n})`);
      return failures;
    }
  }
  if (documents === 0) {
    failures.push(`${dispatches} controllerchange events produced no new document — the update reload never happened `
      + '(its listener is missing or was never armed)');
  } else if (markedDocuments === 0) {
    failures.push('a new document loaded, but none was created at a URL carrying __swreload=<n> — it was not the update reload');
  }
  if (navigations > ceiling) {
    failures.push(`${dispatches} controllerchange events produced ${navigations} navigations `
      + `(ceiling ${ceiling}) — the reload is not bounded across reloads`);
  }
  if (documents > 0) {
    const problem = attemptProblem({ stored, url, oldBuild, storageWritable, budget });
    if (problem) failures.push(problem);
  }
  return failures;
}

/**
 * @param {{
 *   firstVisitNavigations: number, preStored?: string|null, controlled: boolean, controllerVersion?: string|null,
 *   cacheNames: string[], oldVersion: string, newVersion: string, build: string|null, newBuild: string, oldBuild?: string|null,
 *   booted?: boolean, newBuildExecuted?: boolean, loginReady?: boolean, pageErrors?: string[], assetStatus: number,
 *   documents: number, navigations: number, markedDocuments: number, stored?: string|null, url?: string,
 *   storageWritable?: boolean, budget?: number, ceiling?: number,
 * }} o
 *   firstVisitNavigations: documents the first visit loaded beyond its own, before it was deliberately reloaded (must
 *   be 0); preStored: the attempt record just before the update (must be empty, so the evidence after it is fresh);
 *   controllerVersion: the VERSION the tab's own controller answers with; cacheNames: install evidence;
 *   build, booted, newBuildExecuted: the final document's entry, its boot flag and version 2's executed marker;
 *   loginReady: the login screen rendered on that document; pageErrors: uncaught errors after the update began.
 * @returns {string[]} failures, empty when version 2 controls the tab and the tab reloaded onto it within the bound
 */
export function updateVerdict({
  firstVisitNavigations, preStored = null, controlled, controllerVersion = null, cacheNames, oldVersion, newVersion,
  build, newBuild, oldBuild = null, booted = false, newBuildExecuted = false, loginReady = false, pageErrors = [],
  assetStatus, documents, navigations, markedDocuments, stored = null, url = '', storageWritable = true, budget = 1,
  ceiling = RELOAD_CEILING,
}) {
  const failures = [];
  if (firstVisitNavigations !== 0) {
    failures.push(`a first visit reloaded ${firstVisitNavigations} time(s) when the worker installed — a new visitor must not be reloaded`);
  }
  if (preStored != null) failures.push(`an attempt ("${preStored}") was already recorded before the update, so the evidence after it is not fresh`);
  if (!controlled) failures.push('no service worker controls the tab after the update');
  else if (controllerVersion !== newVersion) {
    failures.push(`the tab's controller answers ${controllerVersion == null ? 'nothing' : `"${controllerVersion}"`}, not version 2's "${newVersion}"`);
  }
  const names = Array.isArray(cacheNames) ? cacheNames : [];
  const has = (version) => names.includes(`studioos-precache-${version}`);
  if (!has(newVersion)) failures.push(`version 2 (${newVersion}) never installed: its precache is absent`);
  if (has(oldVersion)) failures.push(`version 1 (${oldVersion}) still holds its precache: version 2 never activated`);
  if (assetStatus !== 200) failures.push(`version 2's renamed asset answered ${assetStatus}, not 200`);
  if (build !== newBuild) failures.push(`the tab runs ${build || 'no entry script'}, not version 2's ${newBuild}`);
  else if (!newBuildExecuted) failures.push(`version 2's ${newBuild} is in the page but never executed`);
  if (!booted) failures.push('the document after the update never set __axalBooted — version 2 did not boot');
  // __axalBooted is set before React mounts (main.jsx), so a throw after it would still look booted.
  else if (!loginReady) failures.push('version 2 booted but the login screen never rendered');
  for (const e of Array.isArray(pageErrors) ? pageErrors : []) failures.push(`an uncaught error after the update: ${e}`);
  const counts = [documents, navigations, markedDocuments];
  if (!counts.every((n) => Number.isInteger(n) && n >= 0)) {
    failures.push(`the update's counts are not counts (${counts.join(', ')})`);
  } else if (documents < 1) {
    failures.push('the tab never reloaded onto version 2');
  } else {
    if (markedDocuments < 1) failures.push('the tab reloaded, but no document was created at a URL carrying __swreload=<n> — it was not the update reload');
    if (navigations > ceiling) failures.push(`the update produced ${navigations} navigations (ceiling ${ceiling})`);
    const problem = attemptProblem({ stored, url, oldBuild, storageWritable, budget });
    if (problem) failures.push(`the update reload: ${problem}`);
  }
  return failures;
}

/**
 * #10249: a tab with typing in a field when version 2 takes control. It must hold still, keep the text, and move
 * once the typing is gone.
 *
 * @param {{
 *   typed: string, controllerWhileTyping?: string|null, newVersion: string, documentsWhileTyping: number,
 *   valueWhileTyping?: string|null, documentsAfter: number, markedAfter: number, buildAfter?: string|null, newBuild: string,
 * }} o
 *   controllerWhileTyping: the version controlling the tab while the text was there, so the hold is shown to have
 *   outlasted the update and not merely preceded it; documentsAfter, markedAfter: counted from when the field was cleared.
 * @returns {string[]} failures, empty when the text survived the update and the reload followed once it was cleared
 */
export function typingVerdict({
  typed, controllerWhileTyping = null, newVersion, documentsWhileTyping, valueWhileTyping = null,
  documentsAfter, markedAfter, buildAfter = null, newBuild,
}) {
  const failures = [];
  if (controllerWhileTyping !== newVersion) {
    failures.push(`version 2 never controlled the tab while it held typing (controller answers ${controllerWhileTyping ?? 'nothing'}), so nothing was held back`);
  }
  if (documentsWhileTyping !== 0) failures.push(`the tab reloaded ${documentsWhileTyping} time(s) while a field held typing`);
  if (!typed || valueWhileTyping !== typed) failures.push('the typed text was lost when version 2 took control');
  if (!(documentsAfter >= 1)) failures.push('the tab never reloaded once the typing was gone: the update is held for ever');
  else {
    if (!(markedAfter >= 1)) failures.push('the tab reloaded after the typing was gone, but not through the update reload');
    if (buildAfter !== newBuild) failures.push(`the tab runs ${buildAfter || 'no entry script'} after the typing was gone, not version 2's ${newBuild}`);
  }
  return failures;
}
