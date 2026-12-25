/**
 * D7149 (#7149): a fake staging for `stagingQualification.test.mjs` — the
 * release file #7148 would write, an in-memory `magic_link_tokens` table, the
 * Worker's health, version, magic-link and `/me` answers, the headshot write
 * and read over an in-memory R2 bucket, the Last Active stamp over an in-memory
 * KV namespace and `users` table (D7149-p2), and the three child scripts'
 * outputs. Synthetic, not a recording: each answer copies the shape the real
 * route, middleware or script produces (`routes/auth.ts`, `routes/settings.ts`,
 * `middleware/csrf.ts`, `middleware/lastActive.ts`, `index.ts`'s `/api/health`,
 * `check-spa-live.mjs`, `check-baseline-drift.mjs`, `migrate-d1.mjs`). Every
 * knob breaks one thing, so a test can show the probe that catches it.
 */
import { PHASES, buildRecord } from './stagingShadow.mjs';
import { createHash } from 'node:crypto';

export const SHA = 'a'.repeat(40);
export const OLD_SHA = 'b'.repeat(40);
export const VERSION_ID = '0123abcd-4567-89ab-cdef-0123456789ab';
export const BASE = 'https://studioos-preview.axal-test.workers.dev';
export const RUN = 'stg20261201';

/** A release as #7148's own `buildRecord` writes it; `phases` and `deployLog` make the ones it calls failed. */
export const release = (over = {}, { phases = {}, deployLog = `${BASE}\nCurrent Version ID: ${VERSION_ID}\n` } = {}) => ({
  ...buildRecord({
    sha: SHA, startedAt: '2026-12-01T10:00:00Z', finishedAt: '2026-12-01T10:06:00Z',
    phases: { ...Object.fromEntries(PHASES.map((p) => [p, 'success'])), ...phases }, deployLog, fixtureRun: RUN,
  }),
  ...over,
});

/** What the CLI reads from wrangler.toml's [env.production]. */
export const production = () => ({
  d1Names: new Set(['studioos-db']),
  d1Ids: new Set(['16a23acd-c82e-4ff1-a6c0-408e3eb014c8']),
  hosts: new Set(['axal.vc', 'app.axal.vc']),
});

const sha256 = (s) => createHash('sha256').update(s).digest('hex');

function response(status, body = '', headers = {}, setCookies = []) {
  const h = new Map(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  return {
    status,
    headers: { get: (n) => h.get(n.toLowerCase()) ?? null, getSetCookie: () => setCookies },
    text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
    arrayBuffer: async () => {
      const bytes = body instanceof Uint8Array ? body : new TextEncoder().encode(typeof body === 'string' ? body : JSON.stringify(body));
      return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    },
  };
}

const SPA_PASS = '[spa-live] PASS  https://x/api/health (API reaches Worker, limiter EXEMPT)\n[spa-live] PASS  https://x/login (SPA shell + security headers)\n';
const SPA_FAIL = '[spa-live] FAIL  https://x/login — missing security header x-frame-options (docs/_headers not applied)\n';
const DRIFT_PASS = '✓ check-baseline-drift: baseline + 120 post-cutoff migration(s) reproduces production exactly (900 objects and 9000 columns).\n';
const DRIFT_FAIL = '✖ check-baseline-drift: the committed baseline no longer matches production.\n\n  On production, absent from cloudflare-worker/sql/schema_baseline.sql (2):\n    table:a\n    table:b\n\n  Their DDL on production — the body of the migration that declares them,\n  if they are meant to exist (schema only, no rows):\n\n    CREATE TABLE a (name VARCHAR(255));\n\n  In cloudflare-worker/sql/schema_baseline.sql, absent from production (1):\n    index:c\n';
const dryRun = (pending) => `\n[migrate-d1] preview: 903 migration(s), ${903 - pending} already applied, ${pending} pending (mode=apply).\n`;

/**
 * A staging that behaves. Knobs (each breaks one probe):
 *   servedSha       what /api/public/version names (OLD_SHA: the previous build)
 *   healthStatus    an array, consumed per /api/health request (a blip is [503, 200])
 *   startStatus     /magic/start's status
 *   writeRow        false: /magic/start answers 202 and writes nothing
 *   meEmail         who /api/auth/me says the session is
 *   verifyLocation  where /magic/verify sends a good link (default /onboarding/chat?magic=ok)
 *   verifyCookies   false: /magic/verify sets no cookie
 *   spa, drift, dry { status, stdout } for the three child scripts
 *   pending         migrations the dry run reports
 *   d1Down          the D1 API refuses (a missing permission)
 *   csrfCookie      false: /magic/verify sets the session cookie but no CSRF cookie
 *   r2PutStatus     the headshot write's status (503: storage not configured)
 *   r2Corrupt       true: the headshot read answers other bytes than were written
 *   r2GetStatus     the headshot read's status
 *   kvLosesWrites   true: KV accepts the Last Active key and keeps nothing
 *   kvReadThrows    true: every KV read throws (the middleware falls through to the stamp)
 *   stampDelayReads D1 reads of last_active_at that still see null after the stamp (waitUntil lag)
 *   noStamp         true: the middleware never stamps
 *   priorStamp      a Last Active stamp the probe user already carries (an earlier run of the same commit)
 *   kvPrimed        true: the throttle key is already in KV (an earlier request within its five minutes)
 *   settingsStatus  GET /api/settings's status
 */
export function fakeStaging(knobs = {}) {
  const k = {
    servedSha: SHA, healthStatus: [], startStatus: 202, writeRow: true, meEmail: null, verifyLocation: '/onboarding/chat?magic=ok',
    verifyCookies: true, pending: 0, d1Down: false, csrfCookie: true, r2PutStatus: 200, r2Corrupt: false, r2GetStatus: 200,
    kvLosesWrites: false, kvReadThrows: false, stampDelayReads: 0, noStamp: false, priorStamp: null, kvPrimed: false,
    settingsStatus: 200, ...knobs,
  };
  const tokens = [];
  const sessions = new Map();
  const calls = { fetch: [], d1: [], run: [] };
  let nextId = 41;
  // The Worker's own state behind the routes: R2's FILES, KV's RATE_LIMITS, D1's users.
  const r2 = new Map();
  const kv = new Map();
  const users = new Map(); // email → { id, uid, headshot_r2_key, last_active_at }
  let delayReads = 0;
  const userOf = (email) => {
    if (!users.has(email)) {
      const id = 700 + users.size;
      users.set(email, { id, uid: `u${users.size}abc`, email, headshot_r2_key: null, last_active_at: k.priorStamp });
      if (k.kvPrimed) kv.set(`last_active:${id}`, '1');
    }
    return users.get(email);
  };
  const sessionUser = (init) => {
    const jwt = /axal_auth=([^;]+)/.exec(init.headers?.cookie || '')?.[1];
    const email = sessions.get(jwt);
    return email ? userOf(email) : null;
  };
  // middleware/lastActive.ts, after an authenticated, rate-limited /api/* request.
  const lastActive = (user) => {
    const key = `last_active:${user.id}`;
    let seen = null;
    try { if (k.kvReadThrows) throw new Error('kv down'); seen = kv.get(key) ?? null; } catch { /* falls through */ }
    if (seen) return;
    if (k.noStamp) return;
    user.last_active_at = `2026-12-01 10:00:${String(users.size).padStart(2, '0')}`;
    delayReads = k.stampDelayReads;
    if (!k.kvLosesWrites) kv.set(key, '1');
  };

  async function fetch(url, init = {}) {
    calls.fetch.push(url);
    const u = new URL(url);
    if (u.origin !== BASE) throw new Error(`fake staging: a request left staging: ${u.origin}`);
    if (u.pathname === '/api/settings/headshot' && init.method === 'POST') {
      const user = sessionUser(init);
      if (!user) return response(401, { error: 'Not authenticated' });
      const csrf = /axal_csrf=([^;]+)/.exec(init.headers?.cookie || '')?.[1];
      if (!csrf || init.headers?.['x-csrf-token'] !== csrf) return response(403, { error: 'CSRF token missing or invalid', code: 'csrf_failed' });
      if (k.r2PutStatus !== 200) { lastActive(user); return response(k.r2PutStatus, { error: 'Headshot storage not configured in this environment' }); }
      const dataUri = JSON.parse(init.body).data_uri;
      const bytes = Uint8Array.from(Buffer.from(dataUri.slice(dataUri.indexOf(',') + 1), 'base64'));
      const key = `headshots/${user.id}/${r2.size}.png`;
      r2.set(key, bytes);
      user.headshot_r2_key = key;
      lastActive(user);
      return response(200, { ok: true, headshot_url: `/api/settings/headshot/${user.uid}` });
    }
    if (u.pathname.startsWith('/api/settings/headshot/')) {
      const uid = u.pathname.split('/').pop();
      const user = [...users.values()].find((x) => x.uid === uid);
      if (!user?.headshot_r2_key) return response(404, { error: 'Not found' });
      if (k.r2GetStatus !== 200) return response(k.r2GetStatus, { error: 'Storage unavailable' });
      const bytes = r2.get(user.headshot_r2_key);
      return response(200, k.r2Corrupt ? Uint8Array.from([...bytes].reverse()) : bytes, { 'content-type': 'image/png' });
    }
    if (u.pathname === '/api/settings') {
      const user = sessionUser(init);
      if (!user) return response(401, { error: 'Not authenticated' });
      lastActive(user);
      return response(k.settingsStatus, { email: user.email });
    }
    if (u.pathname === '/api/health') {
      const status = k.healthStatus.length ? k.healthStatus.shift() : 200;
      return response(status, status === 200 ? { status: 'ok', app: 'StudioOS API', runtime: 'Cloudflare Workers' } : { error: 'down' });
    }
    if (u.pathname === '/api/public/version') return response(200, { sha: k.servedSha });
    if (u.pathname === '/api/auth/magic/start' && init.method === 'POST') {
      if (k.startStatus !== 202) return response(k.startStatus, { error: 'Too many requests.' });
      const email = JSON.parse(init.body).email;
      // The route stores only the hash of a token it never shows anyone.
      if (k.writeRow) tokens.push({ id: nextId++, email, token_hash: sha256(`unseen-${nextId}`), used_at: null });
      return response(202, { ok: true });
    }
    if (u.pathname === '/api/auth/magic/verify') {
      const hash = sha256(u.searchParams.get('token') || '');
      const row = tokens.find((t) => t.token_hash === hash && t.used_at === null);
      if (!row) return response(302, '', { location: `${BASE}/login?magic_error=expired` });
      row.used_at = 'now';
      const jwt = `jwt-${row.id}`;
      sessions.set(jwt, row.email);
      userOf(row.email); // the redeemed link signs the account in: its users row exists from here on
      return response(302, '', { location: `${BASE}${k.verifyLocation}` }, k.verifyCookies === false ? [] : [
        `axal_auth=${jwt}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=604800`,
        ...(k.csrfCookie ? ['axal_csrf=c1; Secure; SameSite=Lax; Path=/; Max-Age=604800'] : []),
      ]);
    }
    if (u.pathname === '/api/auth/me') {
      const jwt = /axal_auth=([^;]+)/.exec(init.headers?.cookie || '')?.[1];
      const email = sessions.get(jwt);
      if (!email) return response(401, { error: 'Not authenticated' });
      return response(200, { id: 7, email: k.meEmail ?? email, role: 'exploring' });
    }
    return response(404, { detail: 'Not found' });
  }

  async function d1(sql, params) {
    calls.d1.push(sql);
    if (k.d1Down) return { ok: false, cannotRun: true, why: 'HTTP 403' };
    if (/^SELECT id FROM magic_link_tokens/.test(sql)) {
      const [email] = params;
      const rows = tokens.filter((t) => t.email === email && t.used_at === null).sort((a, b) => b.id - a.id).slice(0, 1).map((t) => ({ id: t.id }));
      return { ok: true, rows, changes: 0 };
    }
    if (/^UPDATE magic_link_tokens SET token_hash/.test(sql)) {
      const [hash, id, email] = params;
      const hit = tokens.filter((t) => t.id === id && t.email === email && t.used_at === null);
      for (const t of hit) t.token_hash = hash;
      return { ok: true, rows: [], changes: hit.length };
    }
    if (/^SELECT last_active_at FROM users WHERE email = \?$/.test(sql)) {
      const user = users.get(params[0]);
      if (!user) return { ok: true, rows: [], changes: 0 };
      if (delayReads > 0) { delayReads -= 1; return { ok: true, rows: [{ last_active_at: null }], changes: 0 }; }
      return { ok: true, rows: [{ last_active_at: user.last_active_at }], changes: 0 };
    }
    if (/^UPDATE users SET last_active_at = \? WHERE email = \?$/.test(sql)) {
      const [value, email] = params;
      const user = users.get(email);
      if (!user) return { ok: true, rows: [], changes: 0 };
      user.last_active_at = value;
      return { ok: true, rows: [], changes: 1 };
    }
    if (/^UPDATE users SET last_active_at = \? WHERE email = \? AND last_active_at IS NOT NULL$/.test(sql)) {
      const [value, email] = params;
      const user = users.get(email);
      if (!user || user.last_active_at == null) return { ok: true, rows: [], changes: 0 };
      user.last_active_at = value;
      return { ok: true, rows: [], changes: 1 };
    }
    return { ok: false, why: `fake staging: unexpected SQL ${sql}` };
  }

  async function run(script, args, env) {
    calls.run.push({ script, args, env });
    if (script === 'scripts/check-spa-live.mjs') return k.spa ?? { status: 0, stdout: SPA_PASS, stderr: '' };
    if (script === 'scripts/check-baseline-drift.mjs') return k.drift ?? { status: 0, stdout: DRIFT_PASS, stderr: '' };
    if (script === 'scripts/migrate-d1.mjs') return k.dry ?? { status: 0, stdout: dryRun(k.pending), stderr: '' };
    return { status: null, stdout: '', stderr: 'unknown script' };
  }

  let clock = Date.parse('2026-12-01T10:00:00Z');
  const effects = {
    fetch, d1, run,
    sha256Hex: async (s) => sha256(s),
    randomToken: () => 'probe-token-0123456789abcdefghijklmnopqrstuv',
    now: () => (clock += 25),
    sleep: async () => {},
  };
  return { effects, calls, tokens, r2, kv, users };
}

export const outputs = { SPA_PASS, SPA_FAIL, DRIFT_PASS, DRIFT_FAIL, dryRun };
