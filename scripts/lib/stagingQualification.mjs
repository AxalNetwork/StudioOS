/**
 * D7149 (#7149): the staging qualification probes' decisions — what the
 * staging release (#7148) hands over, which targets the probes refuse, one
 * retry per probe with both attempts kept, each probe's verdict, the sign-in
 * round trip over staging's own D1, and the one `staging qualification`
 * result with its rows. Every effect (fetch, D1, a child process, the clock)
 * is passed in, so `stagingQualification.test.mjs` drives it from fixtures
 * and makes no live call. `../staging-qualification.mjs` is the CLI that
 * wires the real ones. No workflow runs it yet.
 */
import { versionVerdict, VERSION_PATH } from './deployProvenance.mjs';
import { SYNTHETIC_DOMAIN, runId } from './agentSyntheticFixtures.mjs';

/** The one result name the release reads (issue 6 of #7144 gates on it). */
export const RESULT_NAME = 'staging qualification';

/** The probes, in the order they run. Storage reachability is not here yet (D7149). */
export const PROBES = Object.freeze(['api_health', 'shell_routes', 'sign_in_round_trip', 'schema_parity']);

/** Staging is the `[env.preview]` Worker and its database (D7147 decision B1). */
export const STAGING_WORKER = 'studioos-preview';
export const STAGING_D1 = 'studioos-db-preview';

/**
 * Staging has no custom domain (`routes = []`), so its only host is
 * `studioos-preview.<account subdomain>.workers.dev`. Anything else, the
 * production hosts above all, is refused before a request is made.
 */
export const STAGING_HOST_RE = /^studioos-preview\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.workers\.dev$/;

const SHA_RE = /^[0-9a-f]{40}$/;
const VERSION_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * The file #7148's staging job writes after its publish, `staging-release.json`:
 *
 *   { "sha": <40-hex commit it published>,
 *     "worker_version_id": <the Worker version wrangler reported>,
 *     "base_url": "https://studioos-preview.<subdomain>.workers.dev",
 *     "d1_name": "studioos-db-preview",
 *     "fixture_run": <the RUN recorded on #7147, 6-20 [a-z0-9]> }
 *
 * Returns `{ ok: true, release }` or `{ ok: false, problems }`, naming each
 * field that is missing or malformed. A field is never guessed.
 */
export function readRelease(raw) {
  const problems = [];
  const r = raw && typeof raw === 'object' ? raw : {};
  const sha = String(r.sha ?? '').trim().toLowerCase();
  if (!SHA_RE.test(sha)) problems.push('sha is not a 40-character commit sha');
  const versionId = String(r.worker_version_id ?? '').trim().toLowerCase();
  if (!VERSION_ID_RE.test(versionId)) problems.push('worker_version_id is not a Worker version id');
  let base = null;
  try {
    const u = new URL(String(r.base_url ?? ''));
    if (u.protocol !== 'https:' || u.username || u.password || (u.pathname !== '/' && u.pathname !== '') || u.search || u.hash) {
      problems.push('base_url must be a bare https origin');
    } else base = u.origin;
  } catch { problems.push('base_url is not a URL'); }
  const d1Name = String(r.d1_name ?? '').trim();
  if (!d1Name) problems.push('d1_name is missing');
  let fixtureRun = null;
  try { fixtureRun = runId(r.fixture_run); } catch { problems.push('fixture_run is not a fixture run id (6-20 [a-z0-9])'); }
  if (problems.length) return { ok: false, problems };
  return { ok: true, release: { sha, worker_version_id: versionId, base_url: base, d1_name: d1Name, fixture_run: fixtureRun } };
}

/**
 * Why the probes must not run against this release's target, or `[]`. The
 * sign-in probe writes to the database it is given, so production is refused
 * by host, by database name and by database id, each on its own.
 *
 * `production` is `{ d1Names: Set, d1Ids: Set, hosts: Set }`, read by the CLI
 * from `wrangler.toml`'s `[env.production]` (previewIsolation's
 * `productionIdentities`) and its routes.
 */
export function targetProblems(release, production = {}) {
  const problems = [];
  const host = new URL(release.base_url).hostname.toLowerCase();
  if (production.hosts?.has(host)) problems.push(`base_url ${host} is a production host`);
  else if (!STAGING_HOST_RE.test(host)) problems.push(`base_url ${host} is not the ${STAGING_WORKER} workers.dev host`);
  if (production.d1Names?.has(release.d1_name)) problems.push(`d1_name ${release.d1_name} is a production database`);
  else if (release.d1_name !== STAGING_D1) problems.push(`d1_name ${release.d1_name} is not ${STAGING_D1}`);
  return problems;
}

/** A resolved database id the probes may write to: never one production declares. */
export function databaseIdProblem(uuid, production = {}) {
  if (!VERSION_ID_RE.test(String(uuid ?? ''))) return 'the staging D1 id is not a UUID';
  if (production.d1Ids?.has(uuid)) return 'the staging D1 resolved to a production database id';
  return null;
}

/**
 * The address the sign-in probe signs in as: a fixture address of the run
 * (`syn-<run>-…@synthetic.invalid`), so the fixtures' `residual` and `cleanup`
 * count and remove it, and one per commit, so consecutive releases do not share
 * `/magic/start`'s per-address limit (3 in 15 minutes).
 */
export function probeAddress(run, sha) {
  return `syn-${runId(run)}-qual${String(sha).slice(0, 8)}@${SYNTHETIC_DOMAIN}`;
}

/**
 * Run one probe with one retry. An attempt resolves to `{ ok: true, detail }`,
 * `{ ok: false, detail }` or `{ cannotRun: true, detail }`; a throw is a
 * failed attempt. A failed first attempt is retried once after `retryMs`; a
 * cannot-run is not, because a missing credential does not come back. Both
 * attempts are kept, so a pass on the retry says so (`pass_after_retry`) and a
 * real failure shows twice.
 */
export async function withOneRetry(probe, attempt, { now = () => Date.now(), sleep = () => Promise.resolve(), retryMs = 5000 } = {}) {
  const attempts = [];
  for (let n = 1; n <= 2; n++) {
    const t0 = now();
    let out;
    try { out = await attempt(n); } catch (error) { out = { ok: false, detail: `threw: ${String(error?.message || error)}` }; }
    const rec = { attempt: n, duration_ms: Math.max(0, now() - t0), detail: String(out?.detail ?? '') };
    if (out?.cannotRun) {
      attempts.push({ ...rec, outcome: 'cannot_run' });
      return row(probe, 'cannot_run', attempts);
    }
    attempts.push({ ...rec, outcome: out?.ok === true ? 'pass' : 'fail' });
    if (out?.ok === true) return row(probe, n === 1 ? 'pass' : 'pass_after_retry', attempts);
    if (n === 1) await sleep(retryMs);
  }
  return row(probe, 'fail', attempts);
}

function row(probe, status, attempts) {
  return { probe, status, duration_ms: attempts.reduce((s, a) => s + a.duration_ms, 0), attempts };
}

/**
 * API health. `GET /api/health` answers 200 JSON with `status: "ok"`, and
 * `GET /api/public/version` names the commit just published — proof the probes
 * read this build and not the one before (D8073's verdict). D9191 (#9191): the
 * public probe no longer lists bindings, so the D1 binding is proven by
 * `sign_in_round_trip`, which has the Worker write and read a row in staging's D1.
 */
export function apiHealthVerdict({ health, version, sha }) {
  const problems = [];
  let body = null;
  try { body = JSON.parse(String(health?.body ?? '')); } catch { /* reported below */ }
  if (health?.status !== 200) problems.push(`/api/health answered HTTP ${health?.status ?? 'nothing'}`);
  else if (!body || body.status !== 'ok') problems.push('/api/health did not answer status "ok"');
  const v = versionVerdict(version?.status, version?.body, sha);
  if (!v.ok) problems.push(`${VERSION_PATH}: ${v.reason}`);
  return problems.length ? { ok: false, detail: problems.join('; ') } : { ok: true, detail: `health ok; serves ${sha.slice(0, 12)}` };
}

/**
 * Shell routes and headers: `check-spa-live.mjs`, unchanged, run against the
 * staging host with `SMOKE_EXPECT_SHA` set. Its exit code is the verdict; the
 * FAIL lines become the detail. It retries its own requests, so the CLI runs
 * it with `SMOKE_RETRIES=1` and this retry is the only one.
 */
export function spaLiveVerdict({ status, stdout = '', stderr = '' }) {
  const fails = `${stdout}\n${stderr}`.split('\n').filter((l) => /\[spa-live\] FAIL /.test(l));
  const passes = `${stdout}\n${stderr}`.split('\n').filter((l) => /\[spa-live\] PASS /.test(l)).length;
  if (status === 0) {
    if (passes === 0) return { ok: false, detail: 'check-spa-live exited 0 and reported no PASS line' };
    return { ok: true, detail: `${passes} checks passed` };
  }
  if (status == null) return { cannotRun: true, detail: 'check-spa-live did not start' };
  const first = fails.slice(0, 3).map((l) => l.replace(/^.*\[spa-live\] FAIL\s+/, '')).join(' | ');
  return { ok: false, detail: `check-spa-live exited ${status}: ${fails.length} FAIL line(s)${first ? `: ${first}` : ''}` };
}

/**
 * Schema parity, half one: `check-baseline-drift.mjs`, unchanged, with
 * `DRIFT_D1_NAME=studioos-db-preview`. Exit 0 matches, 1 differs, 2 could not
 * read the database (never a pass).
 */
export function driftVerdict({ status, stdout = '', stderr = '' }) {
  const text = `${stdout}\n${stderr}`;
  if (status === 0 && /✓ check-baseline-drift/.test(text)) return { ok: true, detail: 'fresh build of the committed files matches staging D1' };
  if (status === 2 || status == null) return { cannotRun: true, detail: 'check-baseline-drift could not read staging D1 (exit 2)' };
  const counts = [...text.matchAll(/\((\d+)\)/g)].map((m) => Number(m[1]));
  return { ok: false, detail: `check-baseline-drift exited ${status}${counts.length ? `; ${counts.reduce((a, b) => a + b, 0)} difference(s)` : ''}` };
}

/**
 * Schema parity, half two: `migrate-d1.mjs --preview --dry-run` must report
 * nothing pending. Its summary line is
 * `[migrate-d1] preview: N migration(s), A already applied, P pending (mode=apply).`
 */
export function dryRunVerdict({ status, stdout = '' }) {
  const m = /\[migrate-d1\] preview: (\d+) migration\(s\), (\d+) already applied, (\d+) pending/.exec(String(stdout));
  if (status !== 0 && !m) return { cannotRun: true, detail: `migrate-d1 --dry-run exited ${status ?? 'without starting'} with no plan` };
  if (!m) return { ok: false, detail: 'migrate-d1 --dry-run printed no plan line' };
  const pending = Number(m[3]);
  if (status !== 0) return { ok: false, detail: `migrate-d1 --dry-run exited ${status}` };
  if (pending !== 0) return { ok: false, detail: `${pending} migration(s) pending on staging after the release applied them` };
  return { ok: true, detail: `${m[2]} applied, 0 pending` };
}

/** The two halves as one probe: both must pass; a cannot-run wins over a fail. */
export function schemaParityVerdict(drift, dryRun) {
  const parts = [drift, dryRun];
  const detail = parts.map((p) => p.detail).join('; ');
  if (parts.some((p) => p.cannotRun)) return { cannotRun: true, detail };
  return { ok: parts.every((p) => p.ok === true), detail };
}

/** The `name=value` pairs of a response's Set-Cookie lines, as one Cookie header. */
export function cookieHeader(setCookies = []) {
  return setCookies.map((c) => String(c).split(';')[0].trim()).filter((p) => /^[^=\s]+=.+/.test(p)).join('; ');
}

/**
 * The sign-in round trip, over staging's own D1, with no mail and no new route.
 *
 *   1. `POST /api/auth/magic/start` for the probe address answers 202. Staging
 *      has no mail provider (#7147), so the queued mail is never sent.
 *   2. The token row it wrote is read from staging D1 by the address.
 *   3. Its `token_hash` is replaced with the SHA-256 of a token this probe made
 *      (the raw token the route generated is never stored, so it cannot be read
 *      back). The UPDATE names the row id, the address and `used_at IS NULL`,
 *      and must change exactly one row.
 *   4. `GET /api/auth/magic/verify?token=<that token>` redirects with `magic=ok`
 *      and sets the session cookies.
 *   5. `GET /api/auth/me` with those cookies answers the probe address.
 *
 * The production route is exercised exactly as a person would; what stands in
 * for the inbox is a write only a holder of staging's D1 credential can make,
 * and the target checks refuse to make it anywhere else.
 *
 * effects: `fetch(url, init)` → `{ status, headers: { get, getSetCookie }, text() }`;
 * `d1(sql, params)` → `{ ok, rows, changes } | { ok: false, cannotRun, why }`;
 * `sha256Hex(s)`; `randomToken()`.
 */
export async function signInRoundTrip({ base, address, fetch, d1, sha256Hex, randomToken }) {
  const start = await fetch(`${base}/api/auth/magic/start`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: address }),
  });
  if (start.status !== 202) return { ok: false, detail: `/magic/start answered HTTP ${start.status}, not 202` };

  const found = await d1(
    'SELECT id FROM magic_link_tokens WHERE email = ? AND used_at IS NULL ORDER BY id DESC LIMIT 1',
    [address],
  );
  if (!found.ok) return found.cannotRun ? { cannotRun: true, detail: `D1 read: ${found.why}` } : { ok: false, detail: `D1 read: ${found.why}` };
  const id = Number(found.rows?.[0]?.id);
  if (!Number.isInteger(id) || id <= 0) return { ok: false, detail: '/magic/start answered 202 but wrote no token row for the address' };

  const raw = randomToken();
  const swapped = await d1(
    'UPDATE magic_link_tokens SET token_hash = ? WHERE id = ? AND email = ? AND used_at IS NULL',
    [await sha256Hex(raw), id, address],
  );
  if (!swapped.ok) return swapped.cannotRun ? { cannotRun: true, detail: `D1 write: ${swapped.why}` } : { ok: false, detail: `D1 write: ${swapped.why}` };
  if (swapped.changes !== 1) return { ok: false, detail: `the token row swap changed ${swapped.changes} row(s), not 1` };

  const verify = await fetch(`${base}/api/auth/magic/verify?token=${encodeURIComponent(raw)}`, { redirect: 'manual' });
  const location = verify.headers.get('location') || '';
  if (verify.status !== 302) return { ok: false, detail: `/magic/verify answered HTTP ${verify.status}, not 302` };
  let landed;
  try { landed = new URL(location, base); } catch { return { ok: false, detail: '/magic/verify redirected to an unreadable location' }; }
  const err = landed.searchParams.get('magic_error');
  if (err) return { ok: false, detail: `/magic/verify refused the link: magic_error=${err}` };
  if (landed.searchParams.get('magic') !== 'ok') return { ok: false, detail: `/magic/verify redirected to ${landed.pathname} without magic=ok` };
  const cookie = cookieHeader(verify.headers.getSetCookie?.() ?? []);
  if (!cookie) return { ok: false, detail: '/magic/verify set no session cookie' };

  const me = await fetch(`${base}/api/auth/me`, { headers: { cookie } });
  if (me.status !== 200) return { ok: false, detail: `/api/auth/me with the new session answered HTTP ${me.status}` };
  let who = null;
  try { who = JSON.parse(await me.text()); } catch { /* below */ }
  if (String(who?.email ?? '').toLowerCase() !== address) return { ok: false, detail: '/api/auth/me answered a different account' };
  return { ok: true, detail: `signed in as the probe address through ${landed.pathname}` };
}

/**
 * Every probe against one release, each with its one retry, in `PROBES` order.
 *
 * effects:
 *   fetch(url, init)            the network, for the API and sign-in probes
 *   d1(sql, params)             staging D1 (see signInRoundTrip); absent: the sign-in probe cannot run
 *   run(script, args, env)      a repo script as a child → { status, stdout, stderr }
 *   sha256Hex(s), randomToken() for the sign-in probe
 *   now(), sleep(ms)            the clock
 *
 * The target is checked first: a refused target runs no probe and is exit 2.
 */
export async function runQualification({ release, production = {}, effects, retryMs = 5000 }) {
  const { fetch, d1, run, sha256Hex, randomToken, now = () => Date.now(), sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = effects;
  const startedAt = new Date(now()).toISOString();
  const refused = targetProblems(release, production);
  if (refused.length) return { refused, exit: 2, result: RESULT_NAME, verdict: 'cannot_run' };
  const base = release.base_url;
  const opts = { now, sleep, retryMs };
  const rows = [];

  rows.push(await withOneRetry('api_health', async () => {
    const read = async (path) => { const r = await fetch(`${base}${path}`); return { status: r.status, body: await r.text() }; };
    return apiHealthVerdict({ health: await read('/api/health'), version: await read(VERSION_PATH), sha: release.sha });
  }, opts));

  rows.push(await withOneRetry('shell_routes', async () => spaLiveVerdict(
    await run('scripts/check-spa-live.mjs', [base], { SMOKE_EXPECT_SHA: release.sha, SMOKE_RETRIES: '1', SMOKE_HOSTS: '', GITHUB_STEP_SUMMARY: '' }),
  ), opts));

  rows.push(await withOneRetry('sign_in_round_trip', async () => {
    if (!d1) return { cannotRun: true, detail: 'no staging D1 credential (CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID)' };
    return signInRoundTrip({ base, address: probeAddress(release.fixture_run, release.sha), fetch, d1, sha256Hex, randomToken });
  }, opts));

  rows.push(await withOneRetry('schema_parity', async () => schemaParityVerdict(
    driftVerdict(await run('scripts/check-baseline-drift.mjs', [], { DRIFT_D1_NAME: release.d1_name, DRIFT_D1_CONFIG: '../wrangler.toml' })),
    dryRunVerdict(await run('scripts/migrate-d1.mjs', ['--preview', '--dry-run'], {})),
  ), opts));

  return qualificationResult({ release, rows, startedAt, finishedAt: new Date(now()).toISOString() });
}

/**
 * The one `staging qualification` result. Exit 0 when every row passed (on its
 * first attempt or its retry), 2 when any could not run and none failed, else 1.
 * A cannot-run is never a pass, and a missing row is a failure.
 */
export function qualificationResult({ release, rows, startedAt, finishedAt }) {
  const byProbe = new Map(rows.map((r) => [r.probe, r]));
  const missing = PROBES.filter((p) => !byProbe.has(p));
  const failed = rows.filter((r) => r.status === 'fail');
  const cannot = rows.filter((r) => r.status === 'cannot_run');
  const verdict = missing.length || failed.length ? 'fail' : cannot.length ? 'cannot_run' : 'pass';
  return {
    result: RESULT_NAME,
    verdict,
    exit: verdict === 'pass' ? 0 : verdict === 'cannot_run' ? 2 : 1,
    sha: release.sha,
    worker_version_id: release.worker_version_id,
    base_url: release.base_url,
    started_at: startedAt,
    finished_at: finishedAt,
    missing,
    rows: PROBES.filter((p) => byProbe.has(p)).map((p) => byProbe.get(p)),
  };
}

// Backslashes first, so a detail's own `\|` cannot un-escape the pipe that follows it.
const MD_CELL = (s) => String(s).replace(/\\/g, '\\\\').replace(/\|/g, '\\|').replace(/\n/g, ' ');

/** The job summary: one table row per probe, each attempt's duration and detail. */
export function summaryMarkdown(result) {
  const lines = [
    `### ${RESULT_NAME}: ${result.verdict}`,
    '',
    `Commit \`${result.sha.slice(0, 12)}\` · staging version \`${result.worker_version_id}\` · ${result.base_url}`,
    '',
    '| Probe | Result | Attempt 1 | Attempt 2 |',
    '| --- | --- | --- | --- |',
  ];
  for (const r of result.rows) {
    const cell = (a) => (a ? MD_CELL(`${a.outcome}, ${a.duration_ms} ms: ${a.detail}`) : '—');
    lines.push(`| ${r.probe} | ${r.status} | ${cell(r.attempts[0])} | ${cell(r.attempts[1])} |`);
  }
  for (const p of result.missing) lines.push(`| ${p} | missing | — | — |`);
  lines.push('', 'Staging holds synthetic data only: a pass says this build answers, not that it works on production data.', '');
  return lines.join('\n');
}
