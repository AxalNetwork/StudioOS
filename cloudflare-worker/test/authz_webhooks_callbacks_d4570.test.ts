// #4570 slice 26 — the webhook receivers and OAuth callbacks the ledger left `unreviewed`, on the Worker's own routers
// and the full migrated schema. Every person, secret, code and token below is invented. Run:
//   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
//     --test cloudflare-worker/test/authz_webhooks_callbacks_d4570.test.ts
//
// None of these routes takes a session: the provider's redirect or delivery carries no Authorization header, so the
// state or the signature is the whole authority. For each route the suite proves:
//   * the signature, shared secret or OAuth state is checked before anything is read or written, and a missing, forged,
//     foreign, expired or replayed one changes nothing, makes no outbound request and names nothing;
//   * a good callback binds to the account its own state names: a session sent with it, and a `user_id` in its query,
//     are ignored.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { SignJWT } from 'jose';
import { Hono } from 'hono';
import channels from '../src/routes/channels.ts';
import { zoomWebhook } from '../src/routes/founder_validate_meetings.ts';
import vercelWebhook, { vercelSignature } from '../src/routes/vercel_webhook.ts';
import calendar from '../src/routes/calendar.ts';
import linkedin from '../src/routes/linkedin.ts';
import mailAccounts from '../src/routes/mail_accounts.ts';
import adminEventSyndication from '../src/routes/admin_event_syndication.ts';
import { handleZoomWebhook } from '../src/services/channels/zoom.ts';
import { clearSyndicationChannelsForTest } from '../src/services/eventSyndication/channels.ts';
import { _clearOauthCredsCache } from '../src/services/providerOauthKeys.ts';
import { AUTH_ERROR_STATUSES } from '../src/util/authErrors.ts';
import { fakeAdapter } from './_syndication_fake.ts';
import { d1Over } from './_d1_sqlite.mjs';
import { memKV } from './_mem_kv.mjs';
import { migratedDatabase, removeMigratedDatabases } from './_storage_schema.ts';

const THIS_TEST = 'cloudflare-worker/test/authz_webhooks_callbacks_d4570.test.ts';
// Fixture keys, built so no scanner reads them as credentials. None is a service credential.
const fx = (...parts: string[]) => ['d4570', 'p26', ...parts, 'fixture'].join('-');
const SECRET = fx('session', 'signing', 'key', 'long', 'enough');
const KEYS = {
  TELEGRAM_CHANNEL_WEBHOOK_SECRET: fx('telegram'), WHATSAPP_VERIFY_TOKEN: fx('whatsapp'), WHATSAPP_APP_SECRET: fx('whatsapp', 'app'),
  ZOOM_WEBHOOK_SECRET_TOKEN: fx('zoom'), VERCEL_CLIENT_SECRET: fx('vercel'), GOOGLE_CAL_CLIENT_SECRET: fx('google'),
  MICROSOFT_CLIENT_SECRET: fx('microsoft'), LINKEDIN_CLIENT_SECRET: fx('linkedin'), MAIL_MICROSOFT_CLIENT_SECRET: fx('mail'),
};

// The parties. A and B are members; SUPER is the Super Admin, ADMIN an ordinary admin.
const SUPER = 1, A = 2, B = 3, ADMIN = 4;
const LEAKS = ['Quokka', 'quokka'];

const ROUTES: Record<string, string[]> = {
  channels: ['GET /api/channels/whatsapp/webhook', 'POST /api/channels/telegram/webhook', 'POST /api/channels/zoom/webhook'],
  connectors: ['POST /api/connectors/webhook/vercel'],
  calendar: ['GET /api/calendar/google/callback', 'GET /api/calendar/microsoft/callback'],
  linkedin: ['GET /api/linkedin/oauth/callback'],
  mail: ['GET /api/mail/accounts/oauth/callback'],
  admin: ['GET /api/admin/event-syndication/oauth/:channel/callback'],
};

// A fixed clock (D5614). Product code stamps its own rows; the suite reads no clock.
const FIXED_NOW = Date.parse('2026-11-20T12:00:00.000Z');
const ZOOM_TS = String(FIXED_NOW);
const STALE_TS = '1500000000';

// The Worker's mounts (index.ts order): the Zoom receiver before the channels router, both on /api/channels.
const app = new Hono<any>();
app.route('/api/channels', zoomWebhook);
app.route('/api/channels', channels);
app.route('/api/connectors/webhook/vercel', vercelWebhook);
app.route('/api/calendar', calendar);
app.route('/api/linkedin', linkedin);
app.route('/api/mail', mailAccounts);
app.route('/api/admin/event-syndication', adminEventSyndication);
app.onError((err: any, c) => {
  if (err instanceof Response) return err;
  const mapped = AUTH_ERROR_STATUSES[String(err?.message ?? '')];
  return mapped ? c.json({ detail: err.message }, mapped) : c.json({ detail: 'Internal server error', why: String(err?.message) }, 500);
});
const pending: Promise<unknown>[] = [];
const ctx: any = { waitUntil(p: Promise<unknown>) { pending.push(p); }, passThroughOnException() {} };

// Every outbound request is recorded; the providers answer with invented tokens and identities.
const outbound: string[] = [];
let realFetch: typeof fetch;
const quiet = { log: console.log, warn: console.warn, error: console.error, info: console.info };
before(() => {
  realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: any) => {
    const url = String(input instanceof Request ? input.url : input);
    outbound.push(url);
    const j = (body: unknown) => Response.json(body);
    if (url.startsWith('https://oauth2.googleapis.com/token')) {
      return j({ access_token: fx('g', 'access'), refresh_token: fx('g', 'refresh'), expires_in: 3600,
        scope: 'openid email https://www.googleapis.com/auth/calendar.events https://www.googleapis.com/auth/calendar.readonly' });
    }
    if (url.startsWith('https://www.googleapis.com/oauth2/v2/userinfo')) return j({ id: 'g-sub-a', email: 'a@example.test', verified_email: true });
    if (url.startsWith('https://login.microsoftonline.com/')) {
      return j({ access_token: fx('ms', 'access'), refresh_token: fx('ms', 'refresh'), expires_in: 3600,
        scope: 'openid offline_access User.Read Calendars.ReadWrite Mail.Send' });
    }
    if (url.startsWith('https://graph.microsoft.com/v1.0/me')) return j({ id: 'ms-sub-a', mail: 'a@example.test', displayName: 'Ada Member' });
    if (url.startsWith('https://www.linkedin.com/oauth/v2/accessToken')) return j({ access_token: fx('li', 'access'), scope: 'openid,profile,email', expires_in: 3600 });
    if (url.startsWith('https://api.linkedin.com/v2/userinfo')) return j({ sub: 'li-sub-a', email: 'a@example.test', name: 'Ada Member' });
    throw new Error('no network in this suite');
  }) as typeof fetch;
  for (const k of ['log', 'warn', 'error', 'info'] as const) (console as any)[k] = () => {};
});
after(() => {
  globalThis.fetch = realFetch;
  Object.assign(console, quiet);
  clearSyndicationChannelsForTest();
  removeMigratedDatabases();
});

const jwt = (who: number) => new SignJWT({ user_id: who, jti: `jti-${who}` }).setProtectedHeader({ alg: 'HS256' })
  .setIssuedAt().setExpirationTime('30m').sign(new TextEncoder().encode(SECRET));
const b64url = (buf: Buffer) => buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
/** The calendar and LinkedIn state construction: `<nonce>.<base64url HMAC-SHA256(key, nonce)>`. */
const signState = (nonce: string, key = SECRET) => `${nonce}.${b64url(createHmac('sha256', key).update(nonce).digest())}`;
const zoomSign = (body: string, ts = ZOOM_TS, key = KEYS.ZOOM_WEBHOOK_SECRET_TOKEN) =>
  `v0=${createHmac('sha256', key).update(`v0:${ts}:${body}`).digest('hex')}`;

/** A fresh, seeded Worker. Every person and record is synthetic. */
function fixture(extra: Record<string, unknown> = {}) {
  _clearOauthCredsCache();
  clearSyndicationChannelsForTest();
  const db = migratedDatabase();
  db.exec(`INSERT INTO users (id, uid, name, email, role, founder_id, is_active) VALUES
    (${SUPER},'u-sup','Sue Super','sue@example.test','admin',NULL,1),
    (${A},'u-a','Ada Member','a@example.test','founder',101,1),
    (${B},'u-b','Ben Member','b@example.test','founder',102,1),
    (${ADMIN},'u-adm','Abe Admin','abe@example.test','admin',NULL,1);
  INSERT INTO super_admins (user_id) VALUES (${SUPER});
  INSERT INTO user_sessions (user_id, jti, factor, assurance_level) VALUES
    (${SUPER}, 'jti-${SUPER}', 'totp', 'totp'), (${ADMIN}, 'jti-${ADMIN}', 'totp', 'totp'),
    (${A}, 'jti-${A}', 'password', 'password'), (${B}, 'jti-${B}', 'password', 'password');
  INSERT INTO integrations (id, uid, user_id, provider_key, status, auth_type, external_account_id, external_account_name)
    VALUES (500, 'int-zoom-b', ${B}, 'zoom', 'active', 'oauth2', 'zoom-user-quokka', 'Quokka Zoom');`);
  const kv = memKV();
  const env: any = {
    DB: d1Over(db), JWT_SECRET: SECRET, ENVIRONMENT: 'development', RATE_LIMITS: kv, TOKENS: memKV(), KEK_PII: fx('kek', 'pii', 'at', 'least', 'thirty', 'two', 'bytes'),
    APP_URL: 'https://unit.test', PUBLIC_BASE_URL: 'https://unit.test', OAUTH_CALLBACK_BASE_URL: 'https://unit.test',
    ...KEYS,
    VERCEL_CLIENT_ID: 'oac_unit', VERCEL_INTEGRATION_SLUG: 'axal-unit',
    GOOGLE_CAL_CLIENT_ID: 'g-cal-client', MICROSOFT_CLIENT_ID: 'ms-cal-client',
    MICROSOFT_CALENDAR_REDIRECT_URI: 'https://unit.test/api/calendar/microsoft/callback',
    LINKEDIN_CLIENT_ID: 'li-client', MAIL_MICROSOFT_CLIENT_ID: 'mail-ms-client', MAIL_GMAIL_ENABLED: 'false',
    ...extra,
  };
  async function call(who: number | null, method: string, path: string, body?: string, headers: Record<string, string> = {}) {
    const h: Record<string, string> = { ...headers };
    if (who) {
      const t = await jwt(who);
      h.authorization = `Bearer ${t}`;
      h.cookie = `studioos_auth=${t}`;
    }
    if (body !== undefined && !h['content-type']) h['content-type'] = 'application/json';
    const res = await app.fetch(new Request(`https://unit.test${path}`, { method, headers: h, body }), env, ctx);
    await Promise.all(pending.splice(0));
    const text = await res.text();
    let json: any = null;
    try { json = JSON.parse(text); } catch { json = null; }
    return { status: res.status, text, json, location: res.headers.get('location') || '' };
  }
  const tableExists = (t: string) => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name = ?").get(t);
  const rows = (t: string) => (tableExists(t) ? db.prepare(`SELECT * FROM ${t} ORDER BY rowid`).all() : []);
  /** Everything a refused webhook or callback could have changed. */
  const snapshot = () => JSON.stringify([
    rows('integrations'), rows('vercel_installations'), rows('vercel_projects'), rows('integration_logs'),
    rows('google_oauth_tokens'), rows('microsoft_oauth_tokens'), rows('oauth_state_tokens'), rows('user_google_links'),
    rows('linkedin_connections'), rows('mail_accounts'), rows('mail_nonces'),
    rows('event_channel_accounts'), rows('event_syndication_log'),
    rows('channel_events'), rows('channel_links'),
    db.prepare('SELECT COUNT(*) AS n FROM admin_audit_log').get(),
    db.prepare("SELECT COUNT(*) AS n FROM activity_logs WHERE action NOT LIKE 'http\\_%' ESCAPE '\\'").get(),
  ]);
  return { db, env, kv, call, snapshot, rows };
}
type F = ReturnType<typeof fixture>;

/** A refusal changed nothing, asked no provider, and named nothing. */
async function refusesQuietly(f: F, label: string, run: () => Promise<{ status: number; text: string; location: string }>, expect: (r: any) => void) {
  const was = f.snapshot();
  outbound.length = 0;
  const r = await run();
  expect(r);
  assert.equal(f.snapshot(), was, `${label}: a refusal changed nothing`);
  assert.deepEqual(outbound, [], `${label}: a refusal asks no provider`);
  for (const leak of LEAKS) assert.ok(!r.text.includes(leak) && !r.location.includes(leak), `${label}: names nothing`);
  return r;
}

test('#4570 slice 26: the suite covers every webhook and OAuth callback route it verifies in the ledger', () => {
  for (const [family, routes] of Object.entries(ROUTES)) {
    const ledger = JSON.parse(readFileSync(new URL(`../../scripts/baselines/auth-inventory/%252Fapi%252F${family}.json`, import.meta.url), 'utf8'));
    const mine = Object.entries<any>(ledger).filter(([, e]) => e.test === THIS_TEST).map(([k]) => k).sort();
    assert.deepEqual(mine, [...routes].sort(), family);
    for (const key of routes) assert.equal(ledger[key].state, 'verified', key);
  }
  // No webhook receiver or OAuth callback is left unreviewed outside the sign-in class (`/api/auth`).
  const left: string[] = [];
  const dir = new URL('../../scripts/baselines/auth-inventory/', import.meta.url);
  for (const family of Object.keys(ROUTES)) {
    const ledger = JSON.parse(readFileSync(new URL(`%252Fapi%252F${family}.json`, dir), 'utf8'));
    for (const [k, e] of Object.entries<any>(ledger)) if (e.state === 'unreviewed' && /^(webhook|oauth_callback)$/.test(e.kind)) left.push(k);
  }
  assert.deepEqual(left, []);
});

// ─────────────────────────────────────────────────────────────── webhooks

test('#4570 slice 26: the Telegram receiver refuses a missing or wrong secret header before it reads the body', async () => {
  const f = fixture();
  const update = JSON.stringify({ update_id: 1, message: { chat: { id: 555 }, text: 'Quokka' } });
  const hook = (secret?: string) => f.call(null, 'POST', '/api/channels/telegram/webhook', update,
    secret === undefined ? {} : { 'X-Telegram-Bot-Api-Secret-Token': secret });
  await refusesQuietly(f, 'no header', () => hook(), (r) => assert.equal(r.status, 401));
  await refusesQuietly(f, 'wrong secret', () => hook(fx('not', 'telegram')), (r) => assert.equal(r.status, 401));
  await refusesQuietly(f, 'same length, one character off', () => hook(KEYS.TELEGRAM_CHANNEL_WEBHOOK_SECRET.replace(/.$/, 'X')), (r) => assert.equal(r.status, 401));
  // A member's session is not the secret.
  await refusesQuietly(f, 'a session instead', () => f.call(A, 'POST', '/api/channels/telegram/webhook', update), (r) => assert.equal(r.status, 401));
  const off = fixture({ TELEGRAM_CHANNEL_WEBHOOK_SECRET: '' });
  await refusesQuietly(off, 'unconfigured', () => off.call(null, 'POST', '/api/channels/telegram/webhook', update,
    { 'X-Telegram-Bot-Api-Secret-Token': KEYS.TELEGRAM_CHANNEL_WEBHOOK_SECRET }), (r) => assert.equal(r.status, 503));
});

test('#4570 slice 26: the WhatsApp challenge echoes only for the verify token, and reads or writes nothing', async () => {
  const f = fixture();
  const q = (mode: string, token: string | null, challenge = 'ch-123') =>
    `/api/channels/whatsapp/webhook?hub.mode=${mode}${token === null ? '' : `&hub.verify_token=${encodeURIComponent(token)}`}&hub.challenge=${challenge}`;
  for (const [label, path] of [
    ['no token', q('subscribe', null)], ['wrong token', q('subscribe', fx('not', 'whatsapp'))],
    ['one character off', q('subscribe', KEYS.WHATSAPP_VERIFY_TOKEN.replace(/.$/, 'X'))],
    ['another mode', q('unsubscribe', KEYS.WHATSAPP_VERIFY_TOKEN)], ['an unsafe challenge', q('subscribe', KEYS.WHATSAPP_VERIFY_TOKEN, '%3Cscript%3E')],
  ] as const) {
    await refusesQuietly(f, label, () => f.call(A, 'GET', path), (r) => { assert.equal(r.status, 403, label); assert.ok(!r.text.includes('ch-123')); });
  }
  await refusesQuietly(f, 'the verify token', () => f.call(null, 'GET', q('subscribe', KEYS.WHATSAPP_VERIFY_TOKEN)),
    (r) => assert.deepEqual([r.status, r.text], [200, 'ch-123']));
  const off = fixture({ WHATSAPP_VERIFY_TOKEN: '' });
  await refusesQuietly(off, 'unconfigured', () => off.call(null, 'GET', q('subscribe', KEYS.WHATSAPP_VERIFY_TOKEN)), (r) => assert.equal(r.status, 503));
});

test('#4570 slice 26: the Zoom receiver trusts only Zoom\'s signature over the exact body, inside its window', async () => {
  const f = fixture();
  // A deauthorization naming the active Zoom account of member B: only a good signature may act on it.
  const deauth = JSON.stringify({ event: 'app_deauthorized', event_ts: FIXED_NOW, payload: { user_id: 'zoom-user-quokka', account_id: '', client_id: '' } });
  const hdr = (sig: string | null, ts: string | null) => new Headers({ ...(sig ? { 'x-zm-signature': sig } : {}), ...(ts ? { 'x-zm-request-timestamp': ts } : {}) });
  // Through the route: nothing signed, and a signature far outside any window.
  await refusesQuietly(f, 'route, unsigned', () => f.call(null, 'POST', '/api/channels/zoom/webhook', deauth),
    (r) => assert.deepEqual([r.status, r.json?.error], [401, 'signature_missing']));
  await refusesQuietly(f, 'route, a session instead', () => f.call(B, 'POST', '/api/channels/zoom/webhook', deauth),
    (r) => assert.deepEqual([r.status, r.json?.error], [401, 'signature_missing']));
  await refusesQuietly(f, 'route, stale', () => f.call(null, 'POST', '/api/channels/zoom/webhook', deauth,
    { 'x-zm-signature': zoomSign(deauth, STALE_TS), 'x-zm-request-timestamp': STALE_TS }),
  (r) => assert.deepEqual([r.status, r.json?.error], [401, 'signature_stale']));
  // The handler, on the fixed clock.
  const direct = async (label: string, body: string, headers: Headers, status: number, error?: string) => {
    const was = f.snapshot();
    outbound.length = 0;
    const r = await handleZoomWebhook(f.env, body, headers, FIXED_NOW);
    assert.equal(r.status, status, label);
    if (error) assert.equal(r.body.error, error, label);
    assert.equal(f.snapshot(), was, `${label}: changed nothing`);
    assert.deepEqual(outbound, [], label);
  };
  await direct('another key', deauth, hdr(zoomSign(deauth, ZOOM_TS, fx('not', 'zoom')), ZOOM_TS), 401, 'signature_mismatch');
  await direct('the body changed after signing', `${deauth} `, hdr(zoomSign(deauth), ZOOM_TS), 401, 'signature_mismatch');
  await direct('the timestamp changed after signing', deauth, hdr(zoomSign(deauth), String(FIXED_NOW + 1000)), 401, 'signature_mismatch');
  await direct('six minutes old', deauth, hdr(zoomSign(deauth, String(FIXED_NOW - 6 * 60_000)), String(FIXED_NOW - 6 * 60_000)), 401, 'signature_stale');
  await direct('no timestamp', deauth, hdr(zoomSign(deauth), null), 401, 'signature_missing');
  // The challenge is answered only when signed, with the HMAC of Zoom's own token.
  const challenge = JSON.stringify({ event: 'endpoint.url_validation', payload: { plainToken: 'plain-token-1' } });
  await direct('an unsigned challenge', challenge, hdr(null, ZOOM_TS), 401, 'signature_missing');
  const ok = await handleZoomWebhook(f.env, challenge, hdr(zoomSign(challenge), ZOOM_TS), FIXED_NOW);
  assert.deepEqual(ok, { status: 200, body: { plainToken: 'plain-token-1',
    encryptedToken: createHmac('sha256', KEYS.ZOOM_WEBHOOK_SECRET_TOKEN).update('plain-token-1').digest('hex') } });
  assert.equal((f.db.prepare('SELECT status FROM integrations WHERE id = 500').get() as any).status, 'active', 'B\'s Zoom stays connected');
  // Unconfigured: 503 before anything.
  const off = fixture({ ZOOM_WEBHOOK_SECRET_TOKEN: '' });
  await refusesQuietly(off, 'unconfigured', () => off.call(null, 'POST', '/api/channels/zoom/webhook', deauth,
    { 'x-zm-signature': zoomSign(deauth), 'x-zm-request-timestamp': ZOOM_TS }), (r) => assert.equal(r.status, 503));
});

test('#4570 slice 26: the Vercel receiver answers one 404 to every unsigned, foreign or altered delivery, and acts only on the installation it names', async () => {
  const f = fixture();
  // A's Vercel installation, held under configuration icfg_held.
  f.db.exec(`INSERT INTO integrations (id, uid, user_id, provider_key, status, auth_type, external_account_name)
      VALUES (510, 'int-vercel-a', ${A}, 'vercel', 'active', 'oauth2', 'Quokka Vercel');
    INSERT INTO vercel_installations (integration_id, configuration_id, team_id, account_kind) VALUES (510, 'icfg_held', NULL, 'personal');`);
  const removed = (id: string) => JSON.stringify({ type: 'integration-configuration.removed', payload: { configuration: { id } } });
  const event = removed('icfg_held');
  const sig = await vercelSignature(KEYS.VERCEL_CLIENT_SECRET, event);
  const hook = (body: string, s?: string, who: number | null = null) =>
    f.call(who, 'POST', '/api/connectors/webhook/vercel', body, s === undefined ? {} : { 'x-vercel-signature': s });
  const notFound = (r: any) => assert.equal(r.status, 404);
  await refusesQuietly(f, 'unsigned', () => hook(event), notFound);
  await refusesQuietly(f, 'unsigned, with a session', () => hook(event, undefined, A), notFound);
  await refusesQuietly(f, 'not a SHA-1 hex', () => hook(event, 'quokka'), notFound);
  await refusesQuietly(f, 'one character off', () => hook(event, sig.replace(/^./, sig[0] === 'a' ? 'b' : 'a')), notFound);
  await refusesQuietly(f, 'another key', async () => hook(event, await vercelSignature(fx('not', 'vercel'), event)), notFound);
  await refusesQuietly(f, 'the body changed after signing', () => hook(`${event} `, sig), notFound);
  // A good signature binds only to an installation Axal holds under that configuration id.
  const nobody = removed('icfg_nobody');
  await refusesQuietly(f, 'signed, an installation Axal does not hold', async () => hook(nobody, await vercelSignature(KEYS.VERCEL_CLIENT_SECRET, nobody)), notFound);
  // The signed removal acts on the installation it names, and only that one.
  assert.equal((f.db.prepare('SELECT status FROM integrations WHERE id = 510').get() as any).status, 'active');
  const good = await hook(event, sig);
  assert.equal(good.status, 200, good.text);
  assert.equal((f.db.prepare('SELECT status FROM integrations WHERE id = 510').get() as any).status, 'error');
  assert.equal((f.db.prepare('SELECT status FROM integrations WHERE id = 500').get() as any).status, 'active', 'B\'s Zoom is untouched');
  // Unset, the receiver refuses even a delivery signed with the old key.
  const off = fixture({ VERCEL_CLIENT_SECRET: '' });
  await refusesQuietly(off, 'unconfigured', () => off.call(null, 'POST', '/api/connectors/webhook/vercel', event, { 'x-vercel-signature': sig }), notFound);
});

// ─────────────────────────────────────────────────────────────── calendar

for (const provider of ['google', 'microsoft'] as const) {
  const other = provider === 'google' ? 'microsoft' : 'google';
  const cb = (q: string) => `/api/calendar/${provider}/callback?${q}`;
  const invalid = (r: any) => {
    assert.equal(r.status, 302);
    assert.match(r.location, new RegExp(`[?&]${provider}=error&reason=invalid_state`));
  };
  /** A state started by A on the real start route. */
  async function startAs(f: F, who: number) {
    const s = await f.call(who, 'POST', `/api/calendar/${provider}/connect`, '{}');
    assert.equal(s.status, 200, s.text);
    const state = new URL(s.json.auth_url || s.json.url).searchParams.get('state')!;
    assert.ok(state.includes('.'));
    return state;
  }

  test(`#4570 slice 26: the ${provider} calendar callback refuses a missing, forged, foreign, expired or replayed state before any write`, async () => {
    const f = fixture();
    const state = await startAs(f, A);
    const nonce = state.slice(0, state.indexOf('.'));
    await refusesQuietly(f, 'no state', () => f.call(null, 'GET', cb('code=c1')), invalid);
    await refusesQuietly(f, 'no code', () => f.call(null, 'GET', cb(`state=${encodeURIComponent(state)}`)), invalid);
    // A forged signature on a live nonce: the nonce's row is not even spent.
    await refusesQuietly(f, 'forged signature', () => f.call(B, 'GET', cb(`code=c1&state=${nonce}.${'A'.repeat(43)}`)), invalid);
    await refusesQuietly(f, 'signed with another key', () => f.call(B, 'GET', cb(`code=c1&state=${encodeURIComponent(signState(nonce, fx('not', 'jwt')))}`)), invalid);
    await refusesQuietly(f, 'no signature', () => f.call(B, 'GET', cb(`code=c1&state=${nonce}`)), invalid);
    // A good signature over a nonce no start route issued.
    await refusesQuietly(f, 'a signed, unknown nonce', () => f.call(B, 'GET', cb(`code=c1&state=${encodeURIComponent(signState('quokka-nonce'))}`)), invalid);
    // The other provider's live state: its row stays for its own callback.
    const fOther = await f.call(B, 'POST', `/api/calendar/${other}/connect`, '{}');
    const otherState = new URL(fOther.json.auth_url || fOther.json.url).searchParams.get('state')!;
    await refusesQuietly(f, 'the other provider\'s state', () => f.call(B, 'GET', cb(`code=c1&state=${encodeURIComponent(otherState)}`)), invalid);
    // A signed state whose row has lapsed: spent, and refused before the provider is asked.
    f.db.prepare("INSERT INTO oauth_state_tokens (state, user_id, provider, expires_at) VALUES ('lapsed-nonce', ?, ?, '2000-01-01T00:00:00.000Z')").run(A, provider);
    outbound.length = 0;
    const tokens = `${provider}_oauth_tokens`;
    const lapsed = await f.call(null, 'GET', cb(`code=c1&state=${encodeURIComponent(signState('lapsed-nonce'))}`));
    invalid(lapsed);
    assert.deepEqual(outbound, [], 'a lapsed state asks no provider');
    assert.deepEqual(f.rows(tokens), [], 'and stores no token');
  });

  test(`#4570 slice 26: a good ${provider} calendar callback binds to the account its state names; a session or a query user is ignored`, async () => {
    const f = fixture();
    const state = await startAs(f, A);
    outbound.length = 0;
    // B's session, and B's id in the query, ride along with A's state.
    const r = await f.call(B, 'GET', cb(`code=c1&user_id=${B}&state=${encodeURIComponent(state)}`));
    assert.equal(r.status, 302);
    assert.match(r.location, new RegExp(`[?&]${provider}=connected`), r.location);
    const owners = (f.rows(`${provider}_oauth_tokens`) as any[]).map((row) => row.user_id);
    assert.deepEqual(owners, [A], 'the tokens are A\'s');
    assert.ok(outbound.length >= 1);
    // The same state again: spent.
    await refusesQuietly(f, 'replayed', () => f.call(A, 'GET', cb(`code=c1&state=${encodeURIComponent(state)}`)), invalid);
  });
}

// ─────────────────────────────────────────────────────────────── LinkedIn

test('#4570 slice 26: the LinkedIn callback checks the state\'s signature before its stored record, and binds to the state\'s member', async () => {
  const f = fixture();
  const start = await f.call(A, 'POST', '/api/linkedin/oauth/start', '{}');
  assert.equal(start.status, 200, start.text);
  const state = new URL(start.json.authorize_url).searchParams.get('state')!;
  const nonce = state.split('.')[0];
  const invalid = (r: any) => { assert.equal(r.status, 302); assert.match(r.location, /linkedin=error/); assert.match(r.location, /state_invalid/); };
  const cb = (q: string, who: number | null = null) => f.call(who, 'GET', `/api/linkedin/oauth/callback?${q}`);
  await refusesQuietly(f, 'no state', () => cb('code=c1'), invalid);
  await refusesQuietly(f, 'no code', () => cb(`state=${encodeURIComponent(state)}`), invalid);
  await refusesQuietly(f, 'forged signature', () => cb(`code=c1&state=${nonce}.${'A'.repeat(43)}`, B), invalid);
  await refusesQuietly(f, 'signed with another key', () => cb(`code=c1&state=${encodeURIComponent(signState(nonce, fx('not', 'jwt')))}`, B), invalid);
  // The live record survives every forged attempt: the signature is checked before it is read.
  assert.ok(await f.kv.get(`linkedin:state:${nonce}`), 'a forged state spends nothing');
  await refusesQuietly(f, 'a signed, unknown nonce', () => cb(`code=c1&state=${encodeURIComponent(signState('quokkanonce'))}`, B), invalid);
  outbound.length = 0;
  const good = await cb(`code=c1&user_id=${B}&state=${encodeURIComponent(state)}`, B);
  assert.equal(good.status, 302);
  assert.match(good.location, /linkedin=connected/, good.location);
  assert.deepEqual((f.rows('linkedin_connections') as any[]).map((row) => row.user_id), [A], 'the connection is A\'s');
  await refusesQuietly(f, 'replayed', () => cb(`code=c1&state=${encodeURIComponent(state)}`, A), invalid);
});

// ─────────────────────────────────────────────────────────────── mail

test('#4570 slice 26: the mailbox callback spends a one-use state before anything, and binds to the state\'s member', async () => {
  const f = fixture();
  const start = await f.call(A, 'POST', '/api/mail/accounts/start/outlook', '{}');
  assert.equal(start.status, 200, start.text);
  const state = new URL(start.json.authorize_url).searchParams.get('state')!;
  const expired = (r: any) => assert.deepEqual([r.status, r.location], [302, '/email?mail=expired']);
  const cb = (q: string, who: number | null = null) => f.call(who, 'GET', `/api/mail/accounts/oauth/callback?${q}`);
  await refusesQuietly(f, 'no state', () => cb('code=c1', B), expired);
  await refusesQuietly(f, 'a guessed state', () => cb(`code=c1&state=${'q'.repeat(43)}`, B), expired);
  await refusesQuietly(f, 'too short', () => cb('code=c1&state=quokka', B), expired);
  await refusesQuietly(f, 'too long', () => cb(`code=c1&state=${'q'.repeat(101)}`, B), expired);
  // A second state of A's, lapsed: refused, and left unspent.
  const second = await f.call(A, 'POST', '/api/mail/accounts/start/outlook', '{}');
  const lapsedState = new URL(second.json.authorize_url).searchParams.get('state')!;
  f.db.prepare("UPDATE mail_nonces SET expires_at = '2000-01-01T00:00:00.000Z' WHERE kind = 'oauth' AND rowid = (SELECT MAX(rowid) FROM mail_nonces)").run();
  await refusesQuietly(f, 'lapsed', () => cb(`code=c1&state=${encodeURIComponent(lapsedState)}`, A), expired);
  outbound.length = 0;
  const good = await cb(`code=c1&user_id=${B}&state=${encodeURIComponent(state)}`, B);
  assert.deepEqual([good.status, good.location], [302, '/email?mail=connected']);
  assert.deepEqual((f.rows('mail_accounts') as any[]).map((row) => row.user_id), [A], 'the mailbox is A\'s');
  await refusesQuietly(f, 'replayed', () => cb(`code=c1&state=${encodeURIComponent(state)}`, A), expired);
});

// ─────────────────────────────────────────────────────────── event syndication

test('#4570 slice 26: the event-syndication callback refuses a missing, forged, foreign or replayed state, and records the Super Admin who started it', async () => {
  const f = fixture();
  const exchanged: string[] = [];
  fakeAdapter('eventbrite', {
    auth: 'oauth',
    authorizeUrl: (_env, state) => `https://oauth.example.test/authorize?state=${encodeURIComponent(state)}`,
    exchangeCode: async (_env, code) => {
      exchanged.push(code);
      return { external_account_id: 'org-1', display_name: 'Axal events (made up)', credentials: { access_token: fx('eb') }, scopes: [], expires_at: null };
    },
  });
  const connect = async () => {
    const r = await f.call(SUPER, 'POST', '/api/admin/event-syndication/channels/eventbrite/connect', '{}');
    assert.equal(r.status, 200, r.text);
    return new URL(r.json.authorize_url).searchParams.get('state')!;
  };
  const bad = (r: any) => assert.deepEqual([r.status, r.json?.error ?? r.json?.code], [400, 'bad_state']);
  const cb = (channel: string, q: string, who: number | null = null) => f.call(who, 'GET', `/api/admin/event-syndication/oauth/${channel}/callback?${q}`);
  // The connect itself is the Super Admin's: an admin or a member cannot start one.
  for (const who of [ADMIN, A]) {
    const r = await f.call(who, 'POST', '/api/admin/event-syndication/channels/eventbrite/connect', '{}');
    assert.ok([401, 403].includes(r.status), `connect by ${who}: ${r.status}`);
  }
  await refusesQuietly(f, 'no state', () => cb('eventbrite', 'code=c1', SUPER), bad);
  await refusesQuietly(f, 'no signature', () => cb('eventbrite', 'code=c1&state=quokka', SUPER), bad);
  await refusesQuietly(f, 'an unknown nonce', () => cb('eventbrite', `code=c1&state=quokka.${'a'.repeat(64)}`, SUPER), bad);
  await refusesQuietly(f, 'not a channel', async () => cb('quokka', `code=c1&state=${encodeURIComponent(await connect())}`, SUPER), bad);
  let state = await connect();
  await refusesQuietly(f, 'forged signature', () => cb('eventbrite', `code=c1&state=${state.split('.')[0]}.${'a'.repeat(64)}`, SUPER), bad);
  state = await connect();
  await refusesQuietly(f, 'another channel', () => cb('luma', `code=c1&state=${encodeURIComponent(state)}`, SUPER), bad);
  state = await connect();
  await refusesQuietly(f, 'no code', () => cb('eventbrite', `state=${encodeURIComponent(state)}`, SUPER), bad);
  assert.deepEqual(exchanged, [], 'no refusal reached the provider');
  // A good state, carried with an admin's session and the admin's id in the query, binds to the Super Admin who started it.
  state = await connect();
  const good = await cb('eventbrite', `code=c1&user_id=${ADMIN}&state=${encodeURIComponent(state)}`, ADMIN);
  assert.deepEqual([good.status, good.location], [302, '/admin/platform/event-syndication?connected=eventbrite']);
  assert.deepEqual((f.rows('event_channel_accounts') as any[]).map((row) => [row.channel, row.owner_kind, row.connected_by]), [['eventbrite', 'hq', SUPER]]);
  assert.deepEqual(exchanged, ['c1']);
  await refusesQuietly(f, 'replayed', () => cb('eventbrite', `code=c1&state=${encodeURIComponent(state)}`, SUPER), bad);
});
