/**
 * D7149 (#7149): the staging qualification probes' decisions — what the
 * staging release (#7148) hands over, which targets the probes refuse, one
 * retry per probe with both attempts kept, each probe's verdict, the sign-in
 * round trip over staging's own D1, storage reachability through that
 * session (D7149-p2), and the one `staging qualification` result with its
 * rows. Every effect (fetch, D1, a child process, the clock) is passed in, so
 * `stagingQualification.test.mjs` drives it from fixtures and makes no live
 * call. `../staging-qualification.mjs` is the CLI that wires the real ones. No
 * workflow runs it yet.
 */
import { crc32 } from 'node:zlib';
import { versionVerdict, VERSION_PATH } from './deployProvenance.mjs';
import { SYNTHETIC_DOMAIN, runId } from './agentSyntheticFixtures.mjs';
import { validateRecord } from './stagingShadow.mjs';

/** The one result name the release reads (issue 6 of #7144 gates on it). */
export const RESULT_NAME = 'staging qualification';

/**
 * The probes, in the order they run. `storage_reachability` follows the sign-in
 * round trip because it signs in with that probe's session (D7149-p2).
 */
export const PROBES = Object.freeze(['api_health', 'shell_routes', 'sign_in_round_trip', 'storage_reachability', 'schema_parity']);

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
 * among the record's other fields (D7148 §4). The whole record goes through
 * #7148's own `validateRecord`, never a copy of its rules, and only a
 * `published` one is probed: a hand run must not probe a release that failed.
 *
 * Returns `{ ok: true, release }` or `{ ok: false, problems }`, naming each
 * field that is missing or malformed. A field is never guessed.
 */
export function readRelease(raw) {
  const r = raw && typeof raw === 'object' ? raw : {};
  const problems = validateRecord(r).map((why) => `record: ${why}`);
  if (r.outcome !== 'published') problems.push(`outcome is ${JSON.stringify(r.outcome ?? null)}, not "published"`);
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
    // #10473: the storage probe says whether this run's Last Active baseline stood (`written`, `kept`, `unconfirmed`).
    if (typeof out?.baseline === 'string') rec.baseline = out.baseline;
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
  return problems.length ? { ok: false, servesCandidate: v.ok, detail: problems.join('; ') } : { ok: true, servesCandidate: true, detail: `health ok; serves ${sha.slice(0, 12)}` };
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
  const found = driftDifferences(text);
  return { ok: false, detail: `check-baseline-drift exited ${status}${found.length ? `; ${found.join(', ')}` : ''}` };
}

/**
 * The check's own section headings, each with its count, in staging's words. The script says "production" for
 * whichever database it read. Only a heading counts: DDL it prints below one, such as `VARCHAR(255)`, does not.
 */
const DRIFT_HEADINGS = [
  [/^ {2}On production, absent from .+ \((\d+)\):$/gm, 'object(s) on staging only'],
  [/^ {2}In .+, absent from production \((\d+)\):$/gm, 'object(s) missing from staging'],
  [/^ {2}Columns on production, absent from .+ \((\d+)\) —$/gm, 'column(s) on staging only'],
  [/^ {2}Columns in .+, absent from production \((\d+)\):$/gm, 'column(s) missing from staging'],
  [/^ {2}Columns whose declared type differs \((\d+)\):$/gm, 'column type(s) differ'],
  [/^ {2}Production tables whose columns could not be read, so were not compared \((\d+)\):$/gm, 'table(s) not compared'],
];

export function driftDifferences(text) {
  return DRIFT_HEADINGS.flatMap(([re, what]) => [...String(text).matchAll(re)].map((m) => `${m[1]} ${what}`));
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
 * The CSRF token to mirror into `X-CSRF-Token` on a cookie-authenticated write:
 * the value of the session's CSRF cookie (`studioos_csrf`, or a branch's
 * `studioos_csrf_<code>`), as the SPA's api.js mirrors it. `null` when the
 * session set none.
 */
export function csrfToken(setCookies = []) {
  for (const c of setCookies) {
    const pair = String(c).split(';')[0].trim();
    const eq = pair.indexOf('=');
    if (eq > 0 && /csrf/i.test(pair.slice(0, eq)) && pair.slice(eq + 1)) return pair.slice(eq + 1);
  }
  return null;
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
 *
 * A pass also returns `session: { cookie, csrf }`, which the storage probe
 * signs its requests with. `withOneRetry` keeps only `detail`, so the session
 * never reaches the evidence rows.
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
  return {
    ok: true,
    detail: `signed in as the probe address through ${landed.pathname}`,
    session: { cookie, csrf: csrfToken(verify.headers.getSetCookie?.() ?? []) },
  };
}

/** What the storage probe writes over the probe user's `users.last_active_at` (D7149-p2). */
export const LAST_ACTIVE_SENTINEL = '2000-01-01 00:00:00';
/**
 * What it writes there before its first request, so only a stamp this run's request caused can replace it: a
 * timestamp left by an earlier run of the same commit is never read as this run's KV write (D7149-p2).
 */
export const LAST_ACTIVE_BEFORE = '1999-01-01 00:00:00';

const PNG_SIGNATURE = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
// A 1x1 8-bit greyscale image: IHDR's body, and IDAT's zlib stream for one white pixel.
const IHDR_BODY = Uint8Array.from([0, 0, 0, 1, 0, 0, 0, 1, 8, 0, 0, 0, 0]);
const IDAT_BODY = Uint8Array.from([0x78, 0x9c, 0x63, 0xf8, 0x0f, 0x00, 0x01, 0x01, 0x01, 0x00]);

function pngChunk(type, body) {
  const typed = new Uint8Array(4 + body.length);
  typed.set(new TextEncoder().encode(type), 0);
  typed.set(body, 4);
  const out = new Uint8Array(8 + body.length + 4);
  const view = new DataView(out.buffer);
  view.setUint32(0, body.length);
  out.set(typed, 4);
  view.setUint32(8 + body.length, crc32(typed) >>> 0);
  return out;
}

/**
 * The image the storage probe uploads: a valid 1x1 PNG whose `tEXt` chunk names
 * the commit and the attempt, so the bytes read back can only be this write's.
 */
export function probePng(sha, attempt = 1) {
  const text = new TextEncoder().encode(`Comment\0studioos staging qualification ${String(sha).slice(0, 40)} attempt ${attempt}`);
  const parts = [PNG_SIGNATURE, pngChunk('IHDR', IHDR_BODY), pngChunk('tEXt', text), pngChunk('IDAT', IDAT_BODY), pngChunk('IEND', new Uint8Array(0))];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}

const HEADSHOT_PATH_RE = /^\/api\/settings\/headshot\/[A-Za-z0-9_-]{1,64}$/;

/**
 * Storage reachability: one write and one read of staging's R2 bucket and of
 * its KV namespace, through routes the Worker already serves, signed in with
 * the sign-in probe's session (the owner's answer A, 2026-12-04). No route,
 * header or flag is added for it (D7149-p2).
 *
 * R2 (`FILES`, `studioos-files-preview`):
 *   1. `POST /api/settings/headshot` with a probe PNG answers 200 and names the
 *      read path. The route puts the bytes in R2 (services/r2.ts).
 *   2. `GET` that path answers 200 with the same bytes (SHA-256 equal), read
 *      back from R2 by the route.
 *
 * KV (`RATE_LIMITS`): the Last Active middleware (middleware/lastActive.ts)
 * runs after every authenticated, rate-limited `/api/*` request. It reads
 * `last_active:<user>` from KV; on a miss it stamps `users.last_active_at` in
 * D1 and writes the key for five minutes; on a hit it does nothing.
 *   0. Before step 1 of each attempt whose baseline is not yet confirmed
 *      (#10473) the probe writes `LAST_ACTIVE_BEFORE` over the probe user's
 *      `last_active_at` (one row), so a stamp an earlier run left there cannot
 *      stand in for this run's.
 *   3. Step 1 was such a request, so `last_active_at` gets stamped (polled
 *      from staging D1 for up to `stampWaitMs`) and the key gets written. Only
 *      a value other than `LAST_ACTIVE_BEFORE` counts, which only this run
 *      can have written. With none, the KV half
 *      is not established and the probe cannot run: a key an earlier request
 *      left (five-minute TTL) and a middleware that did not run look the same.
 *   4. The probe overwrites `last_active_at` with `LAST_ACTIVE_SENTINEL`
 *      (one row, the probe address).
 *   5. `GET /api/settings` with the session answers 200. After `settleMs`
 *      `last_active_at` still holds the sentinel: the middleware read the key
 *      step 1 wrote. Had the write or the read failed, it would have stamped
 *      again (it catches its KV errors and falls through to the stamp).
 *
 * effects: as `signInRoundTrip`, plus `sleep(ms)` and `now()`; responses also
 * need `arrayBuffer()`; `sha256Hex` takes bytes.
 */
export async function storageReachability({
  base, address, session, sha, attempt = 1, fetch, d1, sha256Hex, sleep, now,
  stampWaitMs = 15_000, settleMs = 5_000, pollMs = 1_000, baseline = { confirmed: false, attempt: null },
}) {
  const cookie = session?.cookie;
  if (!cookie) return { cannotRun: true, detail: 'no session: sign_in_round_trip did not pass' };
  if (!session.csrf) return { ok: false, detail: 'the sign-in session set no CSRF cookie, so no write can be signed' };

  const readStamp = async () => {
    const r = await d1('SELECT last_active_at FROM users WHERE email = ?', [address]);
    if (!r.ok) return r;
    if (!r.rows?.length) return { ok: false, why: 'no users row for the probe address' };
    return { ok: true, value: r.rows[0].last_active_at ?? null };
  };
  const d1Fail = (step, r) => (r.cannotRun ? { cannotRun: true, detail: `${step}: ${r.why}` } : { ok: false, detail: `${step}: ${r.why}` });

  // #10473: the baseline is this run's, confirmed once across both attempts (`baseline` outlives an attempt).
  // While it is unconfirmed, this attempt writes it and needs exactly one changed row before anything else, whatever
  // its attempt number: a first attempt whose baseline write errored, threw or changed another count leaves it
  // unconfirmed, and the retry writes it again instead of reading a stamp an earlier run left as fresh. A confirmed
  // baseline is kept on the retry: the first attempt's request already wrote the throttle key (it lives five
  // minutes), so the retry's own request cannot stamp, and the stamp the first attempt caused, after this run's
  // baseline, is the evidence the retry reads the key against. A baseline confirmed on neither attempt ends the probe
  // `fail` (the write changed another count, or threw) or `cannot_run` (staging D1 refused the credential), never
  // `pass` or `pass_after_retry`: every pass is behind this gate.
  if (!baseline.confirmed) {
    const before = await d1('UPDATE users SET last_active_at = ? WHERE email = ?', [LAST_ACTIVE_BEFORE, address]);
    if (!before.ok) return d1Fail('D1 write', before);
    if (before.changes !== 1) return { ok: false, detail: `the Last Active baseline write changed ${before.changes} row(s), not 1` };
    baseline.confirmed = true;
    baseline.attempt = attempt;
  }

  const png = probePng(sha, attempt);
  const put = await fetch(`${base}/api/settings/headshot`, {
    method: 'POST',
    headers: { cookie, 'content-type': 'application/json', 'x-csrf-token': session.csrf },
    body: JSON.stringify({ data_uri: `data:image/png;base64,${Buffer.from(png).toString('base64')}` }),
  });
  let putBody = null;
  try { putBody = JSON.parse(await put.text()); } catch { /* below */ }
  if (put.status !== 200 || putBody?.ok !== true) {
    return { ok: false, detail: `R2 write: POST /api/settings/headshot answered HTTP ${put.status}${putBody?.code ? ` ${putBody.code}` : ''}` };
  }
  const readPath = String(putBody.headshot_url ?? '');
  if (!HEADSHOT_PATH_RE.test(readPath)) return { ok: false, detail: 'R2 write: the route named no headshot read path' };

  const got = await fetch(`${base}${readPath}`);
  if (got.status !== 200) return { ok: false, detail: `R2 read: GET /api/settings/headshot/:uid answered HTTP ${got.status}` };
  const back = new Uint8Array(await got.arrayBuffer());
  if (await sha256Hex(back) !== await sha256Hex(png)) {
    return { ok: false, detail: `R2 read: ${back.length} bytes came back, not the ${png.length} written` };
  }

  // Anything but the baseline was written after this run's baseline: the Worker's stamp, or the sentinel an earlier
  // attempt of this run wrote once it had seen that stamp.
  const fresh = (v) => v != null && v !== LAST_ACTIVE_BEFORE;
  const deadline = now() + stampWaitMs;
  let stamp = await readStamp();
  while (stamp.ok && !fresh(stamp.value) && now() < deadline) {
    await sleep(pollMs);
    stamp = await readStamp();
  }
  if (!stamp.ok) return d1Fail('D1 read', stamp);
  if (!fresh(stamp.value)) {
    return {
      cannotRun: true,
      detail: `KV not established: no fresh Last Active stamp within ${stampWaitMs} ms of this run's request `
        + '(a throttle key an earlier request left, or a Last Active middleware that did not run); R2 passed',
    };
  }

  const set = await d1('UPDATE users SET last_active_at = ? WHERE email = ? AND last_active_at IS NOT NULL', [LAST_ACTIVE_SENTINEL, address]);
  if (!set.ok) return d1Fail('D1 write', set);
  if (set.changes !== 1) return { ok: false, detail: `the Last Active sentinel write changed ${set.changes} row(s), not 1` };

  const again = await fetch(`${base}/api/settings`, { headers: { cookie } });
  if (again.status !== 200) return { ok: false, detail: `KV read: GET /api/settings with the session answered HTTP ${again.status}` };
  await sleep(settleMs);
  const after = await readStamp();
  if (!after.ok) return d1Fail('D1 read', after);
  if (after.value !== LAST_ACTIVE_SENTINEL) {
    return { ok: false, detail: 'KV read: the Worker stamped Last Active again, so the throttle key written one request earlier was not read back' };
  }
  return { ok: true, detail: `R2: ${png.length} bytes written and read back; KV: throttle key written and read back` };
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
 * `storage` overrides the storage probe's waits (the tests pass zeros).
 */
export async function runQualification({ release, production = {}, effects, retryMs = 5000, storage = {} }) {
  const { d1, run, sha256Hex, randomToken, now = () => Date.now(), sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = effects;
  const startedAt = new Date(now()).toISOString();
  const refused = targetProblems(release, production);
  if (refused.length) return { refused, exit: 2, result: RESULT_NAME, verdict: 'cannot_run' };
  const base = release.base_url;
  // A probe asks the staging host and nothing else. A followed redirect could carry the sign-in address to another
  // host, or let another host answer as the release. The magic link's own redirect is read by hand (`manual`).
  const fetch = (url, init = {}) => effects.fetch(url, { redirect: 'error', ...init });
  const opts = { now, sleep, retryMs };
  const rows = [];
  // Whether staging named the candidate on the last health attempt. The two signed-in probes write to staging D1 and
  // R2, so they run only against the build they would be recorded for.
  let servesCandidate = false;
  const NOT_CANDIDATE = { cannotRun: true, detail: 'staging does not serve the release\'s commit, so nothing was written to it' };

  rows.push(await withOneRetry('api_health', async () => {
    const read = async (path) => { const r = await fetch(`${base}${path}`); return { status: r.status, body: await r.text() }; };
    servesCandidate = false;
    const verdict = apiHealthVerdict({ health: await read('/api/health'), version: await read(VERSION_PATH), sha: release.sha });
    servesCandidate = verdict.servesCandidate;
    return verdict;
  }, opts));

  rows.push(await withOneRetry('shell_routes', async () => spaLiveVerdict(
    await run('scripts/check-spa-live.mjs', [base], { SMOKE_EXPECT_SHA: release.sha, SMOKE_RETRIES: '1', SMOKE_HOSTS: '', GITHUB_STEP_SUMMARY: '' }),
  ), opts));

  const address = probeAddress(release.fixture_run, release.sha);
  let session = null;
  rows.push(await withOneRetry('sign_in_round_trip', async () => {
    if (!servesCandidate) return NOT_CANDIDATE;
    if (!d1) return { cannotRun: true, detail: 'no staging D1 credential (CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID)' };
    const out = await signInRoundTrip({ base, address, fetch, d1, sha256Hex, randomToken });
    if (out?.ok === true) session = out.session;
    return out;
  }, opts));

  // #10473: one baseline for both attempts; each attempt record says whether it stood (no address or stamp value).
  const baseline = { confirmed: false, attempt: null };
  rows.push(await withOneRetry('storage_reachability', async (attempt) => {
    if (!servesCandidate) return NOT_CANDIDATE;
    if (!d1) return { cannotRun: true, detail: 'no staging D1 credential (CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID)' };
    let out;
    try { out = await storageReachability({ base, address, session, sha: release.sha, attempt, fetch, d1, sha256Hex, sleep, now, ...storage, baseline }); }
    catch (error) { out = { ok: false, detail: `threw: ${String(error?.message || error)}` }; }
    const stood = !baseline.confirmed ? 'unconfirmed' : baseline.attempt === attempt ? 'written' : 'kept';
    return { ...out, baseline: stood };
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
