/**
 * D11104 (#11104): one Super Admin switch per connected provider.
 *
 *  1. While a provider's switch is thrown, its stored credentials cannot be opened and nothing any of its methods does
 *     leaves for the network. Driven over every provider the switch list names, read from the folder that registers
 *     them, so a provider added later is in the test without a line here. Another provider keeps working.
 *  2. Google, Microsoft, Zoom, mailboxes and fund sheets, whose tokens are made outside `integrations`.
 *  3. Only `decryptCredentials` opens a connection's credentials.
 *  4. The member's routes: refused as paused, never as the member's error; disconnect still works.
 *  5. The operator's route: who, a reason, the revision, one audit row, a throw with D1 down.
 *  6. What happens when the stores cannot be read.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs --test cloudflare-worker/test/provider_pause_11104.test.ts
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { SignJWT } from 'jose';
import { AUTH_ERROR_STATUSES } from '../src/util/authErrors.ts';
import integrations from '../src/routes/integrations.ts';
import platform from '../src/routes/admin_platform.ts';
import connectorMcp from '../src/routes/connector_mcp_oauth.ts';
import mercuryOauth from '../src/routes/mercury_oauth.ts';
import { ensureIntegrationsSchema, getProviderImpl, REGISTRY } from '../src/integrations/registry.ts';
import { scheduledConnectorEnabled } from '../src/integrations/companyScope.ts';
import { decryptCredentials, encryptCredentials } from '../src/integrations/secrets.ts';
import { ProviderPausedError, providerPaused, providerSwitchKey } from '../src/services/providerPause.ts';
import { emergencyKey } from '../src/services/emergencySwitches.ts';
import { switchableProviders } from '../src/services/platformSwitches.ts';
import {
  exchangeGoogleCode, exchangeMicrosoftCode, refreshGoogleAccessToken, refreshMicrosoftAccessTokenFor,
} from '../src/services/calendar.ts';
import { exchangeSheetsCode, refreshSheetsAccessToken } from '../src/services/fundSheets.ts';
import { exchangeCode, gmailAdapter, outlookAdapter } from '../src/services/mail/adapters/oauth.ts';
import calendar, { buildGoogleOAuthStartResponse, buildMicrosoftOAuthStartResponse } from '../src/routes/calendar.ts';
import '../src/services/channels/zoom.ts';
import { migratedDatabase, removeMigratedDatabases } from './_storage_schema.ts';

const PROVIDERS_DIR = 'cloudflare-worker/src/integrations/providers';
for (const f of readdirSync(PROVIDERS_DIR).filter((n) => n.endsWith('.ts'))) await import(`../src/integrations/providers/${f}`);
after(removeMigratedDatabases);

const JWT_SECRET = 'unit-test-jwt-secret-0123456789-abcdef';
const HOLDER = 801; const PLAIN = 802; const MEMBER = 10; const COMPANY = 77;
const REASON = 'The provider reported a breach this morning.';

const plain = (a: unknown[]) => a.map((v) => (v === undefined ? null : v === true ? 1 : v === false ? 0 : v)) as any[];
function d1(db: DatabaseSync, state = { fail: false }) {
  const stmt = (sql: string) => {
    let b: any[] = [];
    const up = () => { if (state.fail) throw new Error('D1 is down'); };
    const api: any = {
      bind: (...x: unknown[]) => { b = plain(x); return api; },
      first: async (col?: string) => { up(); const r = db.prepare(sql).get(...b) as any; return r ? (col ? r[col] : r) : null; },
      all: async () => { up(); return { results: db.prepare(sql).all(...b), success: true, meta: {} }; },
      run: async () => { up(); const r = db.prepare(sql).run(...b); return { success: true, meta: { last_row_id: Number(r.lastInsertRowid), changes: Number(r.changes) } }; },
    };
    return api;
  };
  return {
    prepare: stmt,
    exec: async (sql: string) => { db.exec(sql); return { count: 0, duration: 0 }; },
    batch: async (list: any[]) => { const out = []; for (const s of list) out.push(await s.run()); return out; },
  };
}
function kv() {
  const m = new Map<string, string>();
  const store = { m, fail: false, get: async (k: string) => { if (store.fail) throw new Error('kv down'); return m.get(k) ?? null; }, put: async (k: string, v: string) => { m.set(k, v); }, delete: async (k: string) => { m.delete(k); } };
  return store;
}

async function world() {
  const db = migratedDatabase();
  const state = { fail: false };
  const TOKENS = kv();
  const env: any = {
    DB: d1(db, state), TOKENS, RATE_LIMITS: kv(), JWT_SECRET, ENVIRONMENT: 'development', KEK_PII: 'fixture-cipher-key-'.repeat(4),
    OAUTH_CALLBACK_BASE_URL: 'https://app.example.test',
    GOOGLE_CLIENT_ID: 'id', GOOGLE_CLIENT_SECRET: 's', GOOGLE_CALENDAR_CLIENT_ID: 'id', GOOGLE_CALENDAR_CLIENT_SECRET: 's',
    GOOGLE_SHEETS_CLIENT_ID: 'id', GOOGLE_SHEETS_CLIENT_SECRET: 's', MICROSOFT_CLIENT_ID: 'id', MICROSOFT_CLIENT_SECRET: 's',
    MAIL_GMAIL_ENABLED: 'true', MAIL_GMAIL_CLIENT_ID: 'id', MAIL_GMAIL_CLIENT_SECRET: 's',
  };
  await ensureIntegrationsSchema(env);
  const user = db.prepare('INSERT INTO users (id, role, name, email, subscription_tier) VALUES (?, ?, ?, ?, ?)');
  user.run(HOLDER, 'admin', 'Holder', 'holder@example.test', 'free');
  user.run(PLAIN, 'admin', 'Plain', 'plain@example.test', 'free');
  user.run(MEMBER, 'founder', 'Member', 'member@example.test', 'studio');
  db.prepare('INSERT INTO super_admins (user_id) VALUES (?)').run(HOLDER);
  const s = db.prepare("INSERT INTO user_sessions (user_id, jti, factor, created_at) VALUES (?, ?, 'totp', datetime('now'))");
  s.run(HOLDER, 'totp-holder'); s.run(PLAIN, 'totp-plain');
  return { db, env, state, TOKENS };
}
type W = Awaited<ReturnType<typeof world>>;

async function connection(w: W, provider: string) {
  const uid = `uid-${provider}`;
  const enc = await encryptCredentials(w.env, uid, {
    access_token: 'at', refresh_token: 'rt', api_key: 'ak', client_key: 'ck', stripe_user_id: 'acct_1', url: 'https://hooks.example.test/x',
    expires_at: '2099-01-01T00:00:00.000Z', webhook_uri: 'https://api.example.test/hook', scopes: [], instance_url: 'https://x.example.test',
  } as any);
  w.db.prepare("INSERT INTO integrations (uid, user_id, provider_key, display_name, status, auth_type, credentials_enc, config_json) VALUES (?, ?, ?, ?, 'active', 'oauth2', ?, '{}')")
    .run(uid, MEMBER, provider, provider, enc);
  return w.db.prepare('SELECT * FROM integrations WHERE uid = ?').get(uid) as any;
}

/** Counts what leaves. Nothing real is called: every request is answered 500 here. */
async function sent(run: () => Promise<unknown>): Promise<string[]> {
  const real = globalThis.fetch; const calls: string[] = [];
  globalThis.fetch = (async (u: any) => { calls.push(String(u?.url ?? u)); return new Response('{}', { status: 500 }); }) as any;
  try { await run(); } finally { globalThis.fetch = real; }
  return calls;
}
const quiet = async (f: () => unknown) => { try { await f(); } catch { /* the refusal is asserted elsewhere */ } };

const throwIn = (w: W, provider: string) => w.TOKENS.m.set(emergencyKey(providerSwitchKey(provider)), JSON.stringify({ thrown: true, revision: 1, set_at: '' }));

function app() {
  const a = new Hono<any>();
  a.route('/api/integrations/mercury/oauth', mercuryOauth);
  a.route('/api/integrations/mcp', connectorMcp);
  a.route('/api/integrations', integrations);
  a.route('/api/calendar', calendar);
  a.route('/api/admin/platform', platform);
  a.onError((e: any, c) => c.json({ detail: e.message }, AUTH_ERROR_STATUSES[e.message] || 500));
  return a;
}
async function call(w: W, method: string, path: string, body?: unknown, as: { id: number; role: string; jti?: string } = { id: MEMBER, role: 'founder' }) {
  const jwt = await new SignJWT({ user_id: as.id, role: as.role, ...(as.jti ? { jti: as.jti } : {}) })
    .setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(JWT_SECRET));
  const res = await app().request(path, {
    method, headers: { Authorization: `Bearer ${jwt}`, 'Content-Type': 'application/json', 'X-Company-Id': String(COMPANY) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  }, w.env, { waitUntil: () => {}, passThroughOnException: () => {} } as any);
  return { status: res.status, body: await res.json().catch(() => null) as any, location: res.headers.get('location') };
}
const HQ = { id: HOLDER, role: 'admin', jti: 'totp-holder' };
const flip = (w: W, provider: string, body: Record<string, unknown>, as = HQ) =>
  call(w, 'POST', `/api/admin/platform/switches/${encodeURIComponent(providerSwitchKey(provider))}`, body, as);

test('the switch list is every provider with a sign-in or a key, and every provider with code', () => {
  const keys = switchableProviders().map((p) => p.key);
  assert.equal(new Set(keys).size, keys.length);
  for (const p of REGISTRY) assert.equal(keys.includes(p.key), p.auth_type !== 'none', p.key);
  assert.ok(keys.includes('linear'), 'a connector registered in code without a registry row is listed too');
  assert.ok(keys.length >= 25);
});

test('every provider: switched off, its credentials stay shut and none of its methods sends anything', async () => {
  const w = await world();
  const user = w.db.prepare('SELECT * FROM users WHERE id = ?').get(MEMBER) as any;
  const reached: string[] = [];
  for (const { key } of switchableProviders()) {
    const row = await connection(w, key);
    assert.equal((await decryptCredentials(w.env, row.uid, row.credentials_enc))?.access_token, 'at', `${key} opens while its switch is off`);
    const impl = getProviderImpl(key) as any;
    const c: any = { env: w.env, req: { method: 'GET', url: 'https://app.example.test/', header: () => undefined, query: () => undefined, json: async () => ({}) }, header: () => {} };
    const drive = async (r: any) => {
      await quiet(() => impl?.sync?.(c, user, r));
      await quiet(() => impl?.push?.(c, user, r, { project_id: 1, text: 'x', title: 'x', name: 'x' }));
      for (const name of ['list_pages', 'projects', 'list_pipelines', 'accounts']) await quiet(() => impl?.action?.(c, user, r, name, {}));
      await quiet(() => impl?.listDestinations?.(w.env, r));
      await quiet(() => impl?.retract?.(w.env, r, '1'));
    };
    if ((await sent(() => drive(row))).length) reached.push(key);
    throwIn(w, key);
    // A new env on a new database handle: the readings are kept per binding for thirty seconds.
    w.env.DB = d1(w.db, w.state); c.env = w.env;
    await assert.rejects(decryptCredentials(w.env, row.uid, row.credentials_enc), (e) => e instanceof ProviderPausedError, key);
    const fresh = w.db.prepare('SELECT * FROM integrations WHERE uid = ?').get(row.uid) as any;
    assert.deepEqual(await sent(() => drive({ ...row, ...fresh, credentials_enc: row.credentials_enc })), [], `${key} sent something while off`);
    assert.deepEqual(await sent(() => quiet(() => impl?.disconnect?.(c, user, { ...row, credentials_enc: null }))), [], `${key}'s disconnect sent something while off`);
    w.TOKENS.m.clear(); w.env.DB = d1(w.db, w.state);
  }
  assert.ok(reached.length >= 5, `the same calls do reach a provider that is on: ${reached.join(', ')}`);
});

test('one provider off leaves the others working', async () => {
  const w = await world();
  const off = await connection(w, 'hubspot'); const on = await connection(w, 'calendly');
  throwIn(w, 'hubspot');
  await assert.rejects(decryptCredentials(w.env, off.uid, off.credentials_enc), ProviderPausedError);
  assert.equal((await decryptCredentials(w.env, on.uid, on.credentials_enc))?.access_token, 'at');
});

test('Google and Microsoft: no token is made while either is off, and Google\'s two rows share one switch', async () => {
  const token = { kind: 'oauth', refresh_token: 'rt' } as any;
  const msg = { to: 'a@example.test', subject: 's', body: 'b', from: 'm@example.test' } as any;
  const google = (env: any): [string, () => Promise<unknown>][] => [
    ['refresh', () => refreshGoogleAccessToken(env, 'rt')], ['exchange', () => exchangeGoogleCode(env, 'c')],
    ['sheets refresh', () => refreshSheetsAccessToken(env, 'rt')], ['sheets exchange', () => exchangeSheetsCode(env, 'c')],
    ['gmail send', () => gmailAdapter.send(env, token, msg)], ['gmail exchange', () => exchangeCode(env, 'gmail', 'c', 'https://app.example.test/cb')],
  ];
  const microsoft = (env: any): [string, () => Promise<unknown>][] => [
    ['refresh', () => refreshMicrosoftAccessTokenFor(env, MEMBER, { raw: 'rt', wasPlaintext: false })], ['exchange', () => exchangeMicrosoftCode(env, 'c')],
    ['outlook send', () => outlookAdapter.send(env, token, msg)], ['outlook exchange', () => exchangeCode(env, 'outlook', 'c', 'https://app.example.test/cb')],
  ];
  for (const [key, calls] of [['google_calendar', google], ['google_workspace', google], ['microsoft_365', microsoft]] as const) {
    const on = await world(); const off = await world(); throwIn(off, key);
    for (const [name, run] of calls(on.env)) assert.equal((await sent(() => quiet(run))).length > 0, true, `${key} ${name} calls out while on`);
    for (const [name, run] of calls(off.env)) assert.deepEqual(await sent(() => quiet(run)), [], `${key} ${name}`);
  }
});

test('Google and Microsoft: the sign-in is refused before it leaves, and the status says Axal paused it', async () => {
  for (const [path, key, start] of [
    ['google', 'google_workspace', buildGoogleOAuthStartResponse], ['microsoft', 'microsoft_365', buildMicrosoftOAuthStartResponse],
  ] as const) {
    const on = await world();
    assert.equal((await call(on, 'GET', `/api/calendar/${path}/status`)).body.paused_by_axal, false);
    assert.notEqual((await start(on.env, MEMBER)).body?.error?.code, 'provider_paused');
    const off = await world(); throwIn(off, key);
    const status = await call(off, 'GET', `/api/calendar/${path}/status`);
    assert.equal(status.status, 200);
    assert.equal(status.body.paused_by_axal, true);
    assert.match(status.body.paused_message, /^Axal has paused/);
    const refused = await start(off.env, MEMBER);
    assert.equal(refused.status, 503);
    assert.equal(refused.body.error.code, 'provider_paused');
  }
});

test('nothing but decryptCredentials opens a connection\'s credentials', () => {
  const files = readdirSync('cloudflare-worker/src', { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.ts'));
  const opens = files.filter((f) => /decryptColumn\(\s*[\w.]+,\s*(?:'integrations'|TABLE,\s*'credentials_enc')/.test(readFileSync(`cloudflare-worker/src/${f}`, 'utf8'))).sort();
  // The re-wrap job re-encrypts under a new key and sends nothing.
  assert.deepEqual(opens, ['integrations/secrets.ts', 'services/columnCipherRewrap.ts']);
});

test('the member\'s routes say Axal paused it, store no error, and let them disconnect', async () => {
  const w = await world();
  w.db.prepare('INSERT INTO user_company_links (uid, user_id, company_id) VALUES (?, ?, ?)').run('l1', MEMBER, COMPANY);
  const row = await connection(w, 'calendly');
  w.db.prepare('INSERT INTO integration_companies (integration_id, company_id, enabled) VALUES (?, ?, 1)').run(row.id, COMPANY);
  assert.equal(await scheduledConnectorEnabled(w.env, row), true);
  throwIn(w, 'calendly'); throwIn(w, 'notion'); throwIn(w, 'mercury'); w.env.DB = d1(w.db, w.state);
  assert.equal(await scheduledConnectorEnabled(w.env, row), false, 'a scheduled sync skips it');

  const calls = await sent(async () => {
    for (const [method, path, body] of [
      ['POST', '/api/integrations/connect', { provider_key: 'calendly', oauth_code: 'c' }],
      ['GET', '/api/integrations/mcp/notion/start', undefined],
      ['GET', '/api/integrations/mercury/oauth/start', undefined],
      ['POST', `/api/integrations/${row.uid}/sync`, {}],
      ['GET', `/api/integrations/${row.uid}/action/event_types`, undefined],
    ] as const) {
      const r = await call(w, method, path, body);
      assert.equal(r.status, 503, `${method} ${path} ${JSON.stringify(r.body)}`);
      assert.equal(r.body.error, 'provider_paused', path);
      assert.match(r.body.message, /^Axal has paused .+ for every customer\. Nothing is wrong with your connection/, path);
    }
    const kept = w.db.prepare('SELECT status, last_error, credentials_enc FROM integrations WHERE id = ?').get(row.id) as any;
    assert.deepEqual({ ...kept }, { status: 'active', last_error: null, credentials_enc: row.credentials_enc });

    const list = await call(w, 'GET', '/api/integrations');
    assert.equal(list.body.items[0].paused_by_axal, true);
    assert.match(list.body.items[0].paused_message, /^Axal has paused Calendly/);
    assert.equal(list.body.items[0].status, 'active');

    const hook = await app().request('/api/integrations/webhook/hubspot/none', { method: 'POST', body: '{}' }, w.env);
    assert.equal(hook.status, 404, 'an unknown connection is still unknown');
    w.db.prepare("UPDATE integrations SET webhook_secret_enc = 'x' WHERE id = ?").run(row.id);
    const paused = await app().request(`/api/integrations/webhook/calendly/${row.uid}`, { method: 'POST', body: '{}' }, w.env);
    assert.equal(paused.status, 503);

    w.db.prepare("INSERT INTO calendar_events (uid, user_id, source, external_uri, title, start_at, end_at) VALUES ('e1', ?, 'calendly', 'u', 'Call', '2026-01-01', '2026-01-01')").run(MEMBER);
    const gone = await call(w, 'DELETE', `/api/integrations/${row.uid}`);
    assert.equal(gone.status, 200);
    assert.equal(gone.body.provider_told, false);
    assert.match(gone.body.message, /Calendly was not told: remove Axal in your Calendly settings too/);
    assert.equal((w.db.prepare('SELECT COUNT(*) n FROM integrations').get() as any).n, 0);
    assert.equal((w.db.prepare("SELECT COUNT(*) n FROM calendar_events WHERE source = 'calendly'").get() as any).n, 0, 'what Axal holds from it goes too');
  });
  assert.deepEqual(calls, []);
});

test('throwing and releasing: a Super Admin, a reason, the revision, and one audit row each', async () => {
  const w = await world();
  const audits = () => w.db.prepare("SELECT * FROM admin_audit_log WHERE action LIKE 'platform_switch_%' ORDER BY id").all() as any[];
  assert.equal((await flip(w, 'hubspot', { action: 'throw', reason: REASON }, { id: PLAIN, role: 'admin', jti: 'totp-plain' })).status, 403);
  assert.equal((await flip(w, 'hubspot', { action: 'throw', reason: 'short' })).body.code, 'reason_required');
  assert.equal((await flip(w, 'nosuch', { action: 'throw', reason: REASON })).status, 404);
  assert.equal((await flip(w, 'lovable', { action: 'throw', reason: REASON })).status, 404, 'nobody signs in to it, so a switch would stop nothing');
  assert.equal(audits().length, 0);
  assert.equal(await providerPaused(w.env, 'hubspot'), false);

  const thrown = await flip(w, 'hubspot', { action: 'throw', reason: REASON });
  assert.equal(thrown.status, 200);
  assert.equal(thrown.body.switch.state, 'on');
  assert.equal(thrown.body.switch.operator.revision, 1);
  assert.doesNotMatch(JSON.stringify(thrown.body), /Eadwyn/);
  assert.equal(await providerPaused(w.env, 'hubspot'), true);
  assert.equal(await providerPaused(w.env, 'calendly'), false);
  assert.equal((await flip(w, 'hubspot', { action: 'throw', reason: REASON })).status, 409);

  const page = await call(w, 'GET', '/api/admin/platform/switches', undefined, HQ);
  assert.deepEqual(page.body.items.map((i: any) => i.key), ['eadwyn_off'], 'Eadwyn\'s list is unchanged');
  assert.deepEqual(page.body.providers.filter((p: any) => p.state === 'on').map((p: any) => p.key), ['provider_off:hubspot']);
  assert.equal(page.body.providers.length, switchableProviders().length);
  assert.match(page.body.providers_reach, /branch/);

  assert.equal((await flip(w, 'hubspot', { action: 'release', reason: REASON })).body.code, 'revision_required');
  assert.equal((await flip(w, 'hubspot', { action: 'release', reason: REASON, revision: 0 })).body.code, 'stale_revision');
  assert.equal((await flip(w, 'hubspot', { action: 'release', reason: REASON, revision: 1 })).status, 200);
  assert.equal(await providerPaused(w.env, 'hubspot'), false);
  assert.deepEqual(audits().map((a) => a.action), ['platform_switch_thrown', 'platform_switch_released']);
  for (const a of audits()) assert.match(JSON.stringify(a), /provider_off:hubspot/);
});

test('two operators at once: one throw and one release take effect, each with one audit row', async () => {
  const w = await world();
  const count = (action: string) => (w.db.prepare('SELECT COUNT(*) n FROM admin_audit_log WHERE action = ?').get(action) as any).n;
  const throws = await Promise.all([1, 2, 3].map(() => flip(w, 'hubspot', { action: 'throw', reason: REASON })));
  assert.deepEqual(throws.map((r) => r.status).sort(), [200, 409, 409], JSON.stringify(throws.map((r) => r.body)));
  assert.deepEqual([await providerPaused(w.env, 'hubspot'), count('platform_switch_thrown')], [true, 1]);
  const releases = await Promise.all([1, 2, 3].map(() => flip(w, 'hubspot', { action: 'release', reason: REASON, revision: 1 })));
  assert.deepEqual(releases.map((r) => r.status).sort(), [200, 409, 409], JSON.stringify(releases.map((r) => r.body)));
  w.env.DB = d1(w.db, w.state);
  assert.deepEqual([await providerPaused(w.env, 'hubspot'), count('platform_switch_released')], [false, 1]);
});

test('the store in D1 alone holds a throw, and a throw in KV holds with D1 down', async () => {
  const w = await world();
  w.db.prepare("INSERT INTO platform_switches (switch_key, thrown, reason, set_at, revision) VALUES ('provider_off:slack', 1, 'x', datetime('now'), 1)").run();
  assert.equal(await providerPaused(w.env, 'slack'), true);

  const v = await world();
  const row = await connection(v, 'hubspot');
  await decryptCredentials(v.env, row.uid, row.credentials_enc); // the connection's provider is known here
  throwIn(v, 'hubspot'); v.env.DB = d1(v.db, v.state); v.state.fail = true;
  assert.equal(await providerPaused(v.env, 'hubspot'), true);
});

test('unreadable stores: a provider nobody could be seen to stop keeps working; a connection nobody can place does not', async () => {
  const w = await world();
  w.TOKENS.fail = true;
  const row = await connection(w, 'hubspot');
  w.db.exec('DROP TABLE platform_switches');
  assert.equal(await providerPaused(w.env, 'hubspot'), false);
  assert.equal((await decryptCredentials(w.env, row.uid, row.credentials_enc))?.access_token, 'at');
  w.env.DB = d1(w.db, w.state); w.state.fail = true;
  await assert.rejects(decryptCredentials(w.env, row.uid, row.credentials_enc), /D1 is down/);
});
