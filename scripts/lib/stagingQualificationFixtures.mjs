/**
 * D7149 (#7149): a fake staging for `stagingQualification.test.mjs` — the
 * release file #7148 would write, an in-memory `magic_link_tokens` table, the
 * Worker's health, version, magic-link and `/me` answers, and the three child
 * scripts' outputs. Synthetic, not a recording: each answer copies the shape
 * the real route or script produces (`routes/auth.ts`, `index.ts`'s
 * `/api/health`, `check-spa-live.mjs`, `check-baseline-drift.mjs`,
 * `migrate-d1.mjs`). Every knob breaks one thing, so a test can show the probe
 * that catches it.
 */
import { createHash } from 'node:crypto';

export const SHA = 'a'.repeat(40);
export const OLD_SHA = 'b'.repeat(40);
export const VERSION_ID = '0123abcd-4567-89ab-cdef-0123456789ab';
export const BASE = 'https://studioos-preview.axal-test.workers.dev';
export const RUN = 'stg20261201';

export const release = (over = {}) => ({
  sha: SHA,
  worker_version_id: VERSION_ID,
  base_url: BASE,
  d1_name: 'studioos-db-preview',
  fixture_run: RUN,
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
  };
}

const SPA_PASS = '[spa-live] PASS  https://x/api/health (API reaches Worker, limiter EXEMPT)\n[spa-live] PASS  https://x/login (SPA shell + security headers)\n';
const SPA_FAIL = '[spa-live] FAIL  https://x/login — missing security header x-frame-options (docs/_headers not applied)\n';
const DRIFT_PASS = '✓ check-baseline-drift: baseline + 120 post-cutoff migration(s) reproduces production exactly (900 objects and 9000 columns).\n';
const DRIFT_FAIL = '✖ check-baseline-drift: the committed baseline no longer matches production.\n\n  On production, absent from cloudflare-worker/sql/schema_baseline.sql (2):\n';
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
 */
export function fakeStaging(knobs = {}) {
  const k = { servedSha: SHA, healthStatus: [], startStatus: 202, writeRow: true, meEmail: null, verifyLocation: '/onboarding/chat?magic=ok', verifyCookies: true, pending: 0, d1Down: false, ...knobs };
  const tokens = [];
  const sessions = new Map();
  const calls = { fetch: [], d1: [], run: [] };
  let nextId = 41;

  async function fetch(url, init = {}) {
    calls.fetch.push(url);
    const u = new URL(url);
    if (u.origin !== BASE) throw new Error(`fake staging: a request left staging: ${u.origin}`);
    if (u.pathname === '/api/health') {
      const status = k.healthStatus.length ? k.healthStatus.shift() : 200;
      return response(status, status === 200 ? { status: 'ok', app: 'StudioOS API', bindings: { db: true, kv_tokens: true } } : { error: 'down' });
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
      return response(302, '', { location: `${BASE}${k.verifyLocation}` }, k.verifyCookies === false ? [] : [
        `axal_auth=${jwt}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=604800`,
        'axal_csrf=c1; Secure; SameSite=Lax; Path=/; Max-Age=604800',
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
  return { effects, calls, tokens };
}

export const outputs = { SPA_PASS, SPA_FAIL, DRIFT_PASS, DRIFT_FAIL, dryRun };
