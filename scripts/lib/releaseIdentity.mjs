/**
 * D10206 (#10206): do both production hosts serve the release the smoke expects, and may a request carry the release
 * token? The pure half of `../check-spa-live.mjs`'s release check and of `../production-expected-sha.mjs`.
 *
 * No network, no git, no clock: what each host served and what the commit graph says are passed in. Anything that was
 * not read is `null`, and nothing here turns a `null` into a pass.
 */

/** The only origins the release token is ever sent to. Also the hosts one release must be served by. */
export const PRODUCTION_ORIGINS = Object.freeze(['https://axal.vc', 'https://app.axal.vc']);

/**
 * `release`: the deploy's smoke, which expects the commit it just shipped. `monitor`: the schedule, which expects the
 * release production last recorded. Blank keeps the per-host check of `deployProvenance.mjs`.
 */
export const RELEASE_MODES = Object.freeze(['release', 'monitor']);

const SHA = /^[0-9a-f]{40}$/;
const short = (sha) => sha.slice(0, 12);

/** The origin of a URL that carries no user information, or null. */
function plainOrigin(url) {
  try {
    const u = new URL(url);
    return u.username || u.password ? null : u.origin;
  } catch { return null; }
}

/** Whether a request to `url` may carry the release token: https, a production host, its default port, no user info. */
export function mayCarryReleaseToken(url) {
  return PRODUCTION_ORIGINS.includes(plainOrigin(url));
}

/**
 * Which commits a space-separated list names, or null when one of them is not a full commit sha.
 */
export function shaList(text) {
  const all = String(text ?? '').trim().toLowerCase().split(/\s+/).filter(Boolean);
  return all.every((sha) => SHA.test(sha)) ? all : null;
}

/**
 * One verdict for the whole release.
 *
 * @param {object} o
 * @param {string} o.mode       `release` or `monitor`
 * @param {string} o.expected   the commit both hosts should serve
 * @param {{ host: string, sha: string|null, reason?: string|null }[]} o.served  what each host's version route named
 * @param {string|null} [o.mainTip]  main's tip, or null when it is not known
 * @param {string} [o.rolledBack]    commits automatic rollback took off production, space separated
 * @param {(ancestor: string, descendant: string) => boolean|null} [o.isAncestor]  null when git could not say
 * @returns {{ ok: boolean, kind: string, sha: string|null, reason: string|null, warning: string|null, note: string|null, setup: boolean }}
 *   `setup` marks a failure of the check's own configuration, which says nothing about the live site.
 */
export function releaseVerdict({ mode, expected, served, mainTip = null, rolledBack = '', isAncestor = () => null }) {
  const out = (kind, extra) => ({ ok: false, kind, sha: null, reason: null, warning: null, note: null, setup: false, ...extra });
  if (!RELEASE_MODES.includes(mode)) return out('unknown_mode', { setup: true, reason: 'SMOKE_RELEASE_MODE is not `release`, `monitor` or blank' });
  const want = String(expected ?? '').trim().toLowerCase();
  if (!SHA.test(want)) {
    return out('no_expectation', { setup: true, reason: `no expected commit (SMOKE_EXPECT_SHA is ${want ? 'not a full commit sha' : 'empty'}), so the served release cannot be judged` });
  }
  const undone = shaList(rolledBack);
  if (!undone) return out('no_expectation', { setup: true, reason: 'the list of rolled-back commits is malformed' });

  const answers = Array.isArray(served) ? served : [];
  const missing = PRODUCTION_ORIGINS.filter((origin) => !answers.some((a) => plainOrigin(a.host) === origin));
  if (missing.length) return out('host_missing', { setup: true, reason: `the release is judged on both production hosts, and ${missing.join(' and ')} was not checked` });
  const silent = answers.filter((a) => !SHA.test(a.sha ?? ''));
  if (silent.length) return out('unreadable_host', { reason: silent.map((a) => `${a.host} named no commit: ${a.reason || 'no reason given'}`).join('; ') });
  if (new Set(answers.map((a) => a.sha)).size !== 1) {
    return out('split', { reason: `the hosts serve different commits: ${answers.map((a) => `${a.host} ${short(a.sha)}`).join(', ')}` });
  }

  const [{ sha }] = answers;
  const versus = `both hosts serve ${short(sha)}, not the expected ${short(want)}`;
  if (sha === want) {
    const note = mode === 'monitor' && undone.length ? `${undone.map(short).join(', ')} was published later and rolled back` : null;
    return out(note ? 'rolled_back' : 'matching', { ok: true, sha, note });
  }
  if (undone.includes(sha)) return out('unverified', { sha, reason: `${versus}: that commit was rolled back and is live again` });
  if (undone.includes(want)) return out('rolled_back', { sha, reason: `${versus}: the expected release was rolled back` });
  if (isAncestor(sha, want) === true) return out('stale', { sha, reason: `${versus}: it is an older commit, so the build is stale or was rolled back` });
  if (isAncestor(want, sha) !== true) return out('unverified', { sha, reason: `${versus}, and the commit graph does not show that it is newer` });
  if (!SHA.test(mainTip ?? '')) return out('unverified', { sha, reason: `${versus}: it is newer, but main's tip is not known, so it cannot be shown to be on main` });
  if (sha !== mainTip && isAncestor(sha, mainTip) !== true) return out('unverified', { sha, reason: `${versus}: it is newer, but main does not contain it` });
  return out('superseded', { ok: true, sha, warning: `${versus}: a newer release that main contains has replaced it` });
}

/** The note the schedule prints when main has moved past the recorded release, or null. `gap` is a commit count. */
export function gapNote(verdict, gap) {
  if (!verdict.ok) return null;
  if (!Number.isSafeInteger(gap)) return 'how far main is ahead of production could not be read';
  return gap > 0 ? `main is ${gap} commit(s) ahead of production` : null;
}

const time = (value) => (typeof value === 'string' && value ? Date.parse(value) : NaN);

/**
 * Whether a publish was taken off production by the automatic rollback: one of its commit's `release-rolled-back-*`
 * markers was written after it finished. A commit published again after its rollback is not rolled back. Null when
 * the markers or a time could not be read.
 */
export function wasRolledBack({ markers, publishedAt }) {
  if (!Array.isArray(markers)) return null;
  if (!markers.length) return false;
  const at = time(publishedAt);
  const marked = markers.map((m) => time(m?.created_at));
  if (!Number.isFinite(at) || !marked.every(Number.isFinite)) return null;
  return marked.some((t) => t > at);
}
