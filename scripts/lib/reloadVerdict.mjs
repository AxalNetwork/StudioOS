// #10249: the verdicts of scripts/check-reload-loop.mjs, as pure functions so they have unit tests
// (scripts/lib/reloadVerdict.test.mjs). The browser run only measures; these decide pass or fail.
//
// reloadVerdict judges the controllerchange storm. It holds a LOWER bound as well as the ceiling:
// zero navigations used to pass, so a build whose update listener was removed or never armed was
// reported healthy. updateVerdict judges the two-version case, where a real second service-worker
// version is installed from the same server and the tab must end on it.

/** A reload may land as more than one `framenavigated`; the budget is one (MAX_SW_RELOADS in lib/pwa.js). */
export const RELOAD_CEILING = 3;

const recorded = (stored, url) => !!stored || /(?:^|[?&])__swreload=/.test(String(url || ''));

/**
 * @param {{ navigations: number, stored?: string|null, url?: string, booted?: boolean, dispatches?: number, ceiling?: number }} o
 *   navigations: main-frame navigations the storm produced; stored: `axal:sw-reload-attempts`;
 *   url: the page's search string after the storm; booted: whether the armed reload set `__axalBooted`.
 * @returns {string[]} failures, empty when the storm reloaded within its bound and recorded the attempt
 */
export function reloadVerdict({ navigations, stored = null, url = '', booted = true, dispatches = 6, ceiling = RELOAD_CEILING }) {
  const failures = [];
  if (booted === false) {
    failures.push('the reloaded page never set __axalBooted, so the update listener was never shown to be armed');
  }
  if (!Number.isInteger(navigations) || navigations < 0) {
    failures.push(`the navigation count is not a count (${navigations})`);
    return failures;
  }
  if (navigations === 0) {
    failures.push(`${dispatches} controllerchange events produced no navigation — the update reload never happened `
      + '(its listener is missing or was never armed)');
  }
  if (navigations > ceiling) {
    failures.push(`${dispatches} controllerchange events produced ${navigations} navigations `
      + `(ceiling ${ceiling}) — the reload is not bounded across reloads`);
  }
  if (navigations > 0 && !recorded(stored, url)) {
    failures.push('the page reloaded but recorded the attempt nowhere — the next document has a fresh budget');
  }
  return failures;
}

/**
 * @param {{
 *   firstVisitNavigations: number, controlled: boolean, cacheNames: string[], oldVersion: string, newVersion: string,
 *   build: string|null, newBuild: string, assetStatus: number, navigations: number, stored?: string|null, url?: string,
 *   ceiling?: number,
 * }} o
 *   firstVisitNavigations: navigations after the first visit's worker took control (must be 0);
 *   cacheNames: `caches.keys()` once the update settled; build: the entry script the tab runs afterwards;
 *   assetStatus: the status of a request for version 2's renamed asset; navigations: after `registration.update()`.
 * @returns {string[]} failures, empty when version 2 took control and the tab reloaded onto it within the bound
 */
export function updateVerdict({
  firstVisitNavigations, controlled, cacheNames, oldVersion, newVersion,
  build, newBuild, assetStatus, navigations, stored = null, url = '', ceiling = RELOAD_CEILING,
}) {
  const failures = [];
  if (firstVisitNavigations !== 0) {
    failures.push(`a first visit reloaded ${firstVisitNavigations} time(s) when the worker installed — a new visitor must not be reloaded`);
  }
  const names = Array.isArray(cacheNames) ? cacheNames : [];
  const has = (version) => names.includes(`studioos-precache-${version}`);
  if (!controlled) failures.push('no service worker controls the tab after the update');
  if (!has(newVersion)) failures.push(`version 2 (${newVersion}) never took control: its precache is absent`);
  if (has(oldVersion)) failures.push(`version 1 (${oldVersion}) still holds its precache: version 2 never activated`);
  if (assetStatus !== 200) failures.push(`version 2's renamed asset answered ${assetStatus}, not 200`);
  if (build !== newBuild) failures.push(`the tab runs ${build || 'no entry script'}, not version 2's ${newBuild}`);
  if (!Number.isInteger(navigations) || navigations < 1) {
    failures.push('the tab never reloaded onto version 2');
  } else {
    if (navigations > ceiling) failures.push(`the update produced ${navigations} navigations (ceiling ${ceiling})`);
    if (!recorded(stored, url)) failures.push('the update reload recorded its attempt nowhere');
  }
  return failures;
}
