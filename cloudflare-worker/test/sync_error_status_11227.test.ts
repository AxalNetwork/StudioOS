/**
 * #11227 (D11227): a failed sync keeps its connection on.
 *
 * `status = 'error'` stops the scheduled sync, the webhook route and autopush, so only a failure that needs a new
 * sign-in may set it. The route, the crons, the column cipher and the real Calendly provider run on SQLite; only
 * `fetch` is replaced.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { SignJWT } from 'jose';
import integrations from '../src/routes/integrations.ts';
import { ensureIntegrationsSchema, registerProvider } from '../src/integrations/registry.ts';
import { encryptCredentials, encryptWebhookSecret } from '../src/integrations/secrets.ts';
import { ConnectorError } from '../src/integrations/contract.ts';
import { needsNewSignIn } from '../src/integrations/syncFailure.ts';
import { syncAllCalendlyIntegrations } from '../src/integrations/providers/calendly.ts';
import { syncAllHubspotIntegrations } from '../src/integrations/providers/hubspot.ts';
import { syncAllSalesforceIntegrations } from '../src/integrations/providers/salesforce.ts';
import { syncAllCartaIntegrations } from '../src/integrations/providers/carta.ts';
import { connectionWhy, latestSyncFailed, systemsPart } from '../src/services/operatingSystemsView.ts';
import { projectBinding } from '../src/services/connectorBinding.ts';
import { d1Over } from './_d1_sqlite.mjs';
import { memKV } from './_mem_kv.mjs';

const JWT_SECRET = 'k'.repeat(64); // synthetic fixture key
const NOW = Date.parse('2027-01-02T12:00:00Z');
const SIGNING_KEY = 'calendly-fixture-signing-key';
const CL = 'https://api.calendly.com';
const sqlFile = (name: string) => readFileSync(`cloudflare-worker/sql/migrations/${name}`, 'utf8');
function calendarEventsDdl(): string {
  const src = sqlFile('018_calendly_integration.sql');
  const i = src.indexOf('CREATE TABLE IF NOT EXISTS calendar_events (');
  assert.ok(i >= 0);
  return src.slice(i, src.indexOf(');', i) + 2);
}

const app = new Hono<any>();
app.route('/api/connectors', integrations);

async function fixture() {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE users(id INTEGER PRIMARY KEY, role TEXT, name TEXT, email TEXT, is_active INTEGER DEFAULT 1, jwt_min_iat INTEGER DEFAULT 0, subscription_tier TEXT DEFAULT 'free');
    CREATE TABLE user_recovery_state(user_id INTEGER PRIMARY KEY, cooling_off_until TEXT, step_up_due_at TEXT);
    CREATE TABLE company_profiles(id INTEGER PRIMARY KEY, archived_at TEXT, company_name TEXT);
    CREATE TABLE user_company_links(user_id INTEGER, company_id INTEGER);
    INSERT INTO users(id, role, name, email) VALUES (1, 'founder', 'First', 'first@example.test');
    INSERT INTO company_profiles(id) VALUES (10);
    INSERT INTO user_company_links VALUES (1, 10);`);
  db.exec(calendarEventsDdl());
  const env = {
    DB: d1Over(db), JWT_SECRET, ENVIRONMENT: 'development', RATE_LIMITS: memKV(),
    HUBSPOT_CLIENT_ID: 'id', HUBSPOT_CLIENT_SECRET: 'fixture', SALESFORCE_CLIENT_ID: 'id', SALESFORCE_CLIENT_SECRET: 'fixture',
    CALENDLY_CLIENT_ID: 'id', CALENDLY_CLIENT_SECRET: 'fixture', CARTA_CLIENT_ID: 'id', CARTA_CLIENT_SECRET: 'fixture',
  } as any;
  await ensureIntegrationsSchema(env);
  db.exec(sqlFile('435_connector_companies.sql'));
  return { db, env };
}

async function connect(db: DatabaseSync, env: any, provider: string, creds: Record<string, unknown> = {
  access_token: 'fixture-pat', token_type: 'Bearer', auth_method: 'pat', user_uri: `${CL}/users/U1`, organization_uri: `${CL}/organizations/O1`,
}) {
  const uid = `${provider}11`.padEnd(32, '0');
  db.prepare(`INSERT INTO integrations (id, uid, user_id, provider_key, status, auth_type, credentials_enc, webhook_secret_enc)
    VALUES (11, ?, 1, ?, 'active', 'oauth2', ?, ?)`)
    .run(uid, provider, await encryptCredentials(env, uid, creds as any), await encryptWebhookSecret(env, uid, SIGNING_KEY));
  db.exec('INSERT INTO integration_companies (integration_id, company_id, enabled) VALUES (11, 10, 1)');
  return uid;
}
const row = (db: DatabaseSync) => db.prepare('SELECT status, last_error, last_error_at FROM integrations WHERE id = 11').get() as any;

async function api(env: any, method: string, path: string) {
  const token = await new SignJWT({ user_id: 1, role: 'founder' }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h')
    .sign(new TextEncoder().encode(JWT_SECRET));
  const res = await app.request(path, { method, headers: { Authorization: `Bearer ${token}`, 'X-Company-Id': '10' } }, env);
  return { status: res.status, body: await res.json() as any };
}

/** Every outbound call answers `status` with `body` until the test ends. */
function answer(t: any, status: number, body: unknown = {}) {
  const real = globalThis.fetch;
  const calls: string[] = [];
  globalThis.fetch = (async (input: any) => {
    calls.push(String(typeof input === 'string' ? input : input.url ?? input));
    return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  t.after(() => { globalThis.fetch = real; });
  return calls;
}

async function delivery(env: any, uid: string) {
  const body = JSON.stringify({ event: 'routing_form_submission.created', payload: {} });
  const ts = String(Math.floor(NOW / 1000));
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(SIGNING_KEY), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = Buffer.from(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${ts}.${body}`))).toString('hex');
  return (await app.request(`/api/connectors/webhook/calendly/${uid}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'Calendly-Webhook-Signature': `t=${ts},v1=${mac}` }, body,
  }, env)).status;
}

test('Calendly answers 503 to Sync: the row stays active with its error, the cron still scans it and a signed delivery is accepted', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: NOW });
  const { db, env } = await fixture();
  const uid = await connect(db, env, 'calendly');
  answer(t, 503);
  const out = await api(env, 'POST', `/api/connectors/${uid}/sync`);
  assert.equal(out.status, 502);
  assert.equal(out.body.error, 'sync_failed');
  const failed = row(db);
  assert.equal(failed.status, 'active');
  assert.match(failed.last_error, /^calendly_\w+_failed: 503/);
  assert.ok(failed.last_error_at);
  const progress = await api(env, 'GET', `/api/connectors/${uid}/sync-status`);
  assert.equal(progress.body.last_error, 'The last sync did not complete.', 'the failure still shows');

  assert.deepEqual(await syncAllCalendlyIntegrations(env), { scanned: 1, ok: 0, failed: 1 });
  assert.equal(row(db).status, 'active', 'the cron keeps it on too');
  assert.equal(await delivery(env, uid), 200);

  answer(t, 200, { collection: [], pagination: {} });
  assert.deepEqual(await syncAllCalendlyIntegrations(env), { scanned: 1, ok: 1, failed: 0 });
  assert.deepEqual({ ...row(db) }, { status: 'active', last_error: null, last_error_at: null });
  assert.equal((await api(env, 'GET', `/api/connectors/${uid}/sync-status`)).body.last_error, null);
});

test('Calendly answers 401 to Sync: the sign-in is refused, so the connection stops until the member signs in again', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: NOW });
  const { db, env } = await fixture();
  const uid = await connect(db, env, 'calendly');
  answer(t, 401);
  assert.equal((await api(env, 'POST', `/api/connectors/${uid}/sync`)).status, 502);
  assert.equal(row(db).status, 'error');
  assert.match(row(db).last_error, /401/);
  assert.deepEqual(await syncAllCalendlyIntegrations(env), { scanned: 0, ok: 0, failed: 0 });
  assert.equal(await delivery(env, uid), 404);
});

test('a good Sync puts a stopped connection back on', async (t) => {
  const { db, env } = await fixture();
  const uid = await connect(db, env, 'calendly');
  db.exec("UPDATE integrations SET status = 'error', last_error = 'calendly_refresh_failed: 400', last_error_at = '2026-12-01 00:00:00'");
  answer(t, 200, { collection: [], pagination: {} });
  assert.equal((await api(env, 'POST', `/api/connectors/${uid}/sync`)).status, 200);
  assert.deepEqual({ ...row(db) }, { status: 'active', last_error: null, last_error_at: null });
});

test('a status the provider set while it synced is kept', async () => {
  const { db, env } = await fixture();
  const uid = await connect(db, env, 'notion', {});
  registerProvider({
    key: 'notion', async connect() { return { credentials: {}, scopes: [] }; },
    async sync(c: any) {
      await c.env.DB.prepare("UPDATE integrations SET status = 'error' WHERE id = 11").run();
      throw new Error('carta_scope_overreach');
    },
  });
  assert.equal((await api(env, 'POST', `/api/connectors/${uid}/sync`)).status, 502);
  assert.deepEqual([row(db).status, row(db).last_error], ['error', 'carta_scope_overreach']);
});

for (const [provider, cron] of [['calendly', syncAllCalendlyIntegrations], ['carta', syncAllCartaIntegrations]] as const) {
  test(`${provider} cron: a renewal the provider could not answer (503) keeps the connection on, a refused one (400) stops it`, async (t) => {
    for (const [status, want] of [[503, 'active'], [400, 'error']] as const) {
      const { db, env } = await fixture();
      await connect(db, env, provider, { access_token: 'old', refresh_token: 'spent', expires_at: 1, user_uri: `${CL}/users/U1` });
      const real = globalThis.fetch;
      t.after(() => { globalThis.fetch = real; });
      // The old token is refused; the renewal then answers `status`.
      globalThis.fetch = (async (_input: any, init: any) => new Response('{}', { status: String(init?.body).includes('grant_type=refresh_token') ? status : 401 })) as typeof fetch;
      assert.deepEqual(await cron(env), { scanned: 1, ok: 0, failed: 1 }, `${provider} ${status}`);
      assert.match(row(db).last_error, new RegExp(`^${provider}_refresh_failed: ${status}`));
      assert.equal(row(db).status, want, `${provider} ${status}`);
    }
  });
}

// These two count a provider's refusal instead of throwing it, so what reaches their cron is a failure of our own.
for (const [provider, cron] of [['hubspot', syncAllHubspotIntegrations], ['salesforce', syncAllSalesforceIntegrations]] as const) {
  test(`${provider} cron: a failed run is recorded and the connection stays on`, async (t) => {
    const { db, env } = await fixture(); // this fixture has no deals table
    await connect(db, env, provider);
    answer(t, 503);
    assert.deepEqual(await cron(env), { scanned: 1, ok: 0, failed: 1 });
    assert.match(row(db).last_error, /no such table: deals/);
    assert.ok(row(db).last_error_at);
    assert.equal(row(db).status, 'active');
  });
}

test('needsNewSignIn: only a refused or missing sign-in, by each adapter’s own words', () => {
  for (const message of [
    'hubspot_credentials_missing', 'stripe_credentials_incomplete', 'docusign_refresh_token_missing', 'github_sign_in_expired: Sign in to GitHub again.',
    'vercel_reconnect_required', 'carta_reconnect_required', 'crunchbase_unauthorized', 'hubspot_access_token_missing',
    'hubspot_refresh_failed: 400 {"status":"BAD_REFRESH_TOKEN"}', 'docusign_refresh_failed: 401 ', 'carta_refresh_failed: 403', 'github_refresh_failed: unauthorized',
    'calendly_list_events_failed: 401 ', 'stripe_api_failed /v1/charges: 401 ', 'stripe_api_failed /v1/charges: 403 ', 'github_api_failed: 401 /user/repos',
  ]) assert.equal(needsNewSignIn(new Error(message)), true, message);
  for (const message of [
    'hubspot_refresh_failed: 429 ', 'hubspot_refresh_failed: 500 401', 'hubspot_refresh_invalid_json', 'github_refresh_busy: Axal is renewing this GitHub sign-in.',
    'github_refresh_unavailable: GitHub did not answer the renewal of this sign-in.', 'github_api_failed: 403 /user/repos', 'github_api_failed: 404 /repos/a/401',
    'calendly_list_events_failed: 429 ', 'stripe_api_failed /v1/charges: 500 401', 'stripe_api_failed /v1/charges: 500 403', 'github_no_repositories', 'vercel_no_projects: choose projects first.',
    'crunchbase_rate_limited', 'vercel_api_failed', 'The operation was aborted due to timeout', '',
  ]) assert.equal(needsNewSignIn(new Error(message)), false, message);
  assert.equal(needsNewSignIn('calendly_list_events_failed: 401'), false, 'not an error');
});

test('a ConnectorError is read by its category, not its words', () => {
  const at = (category: any) => needsNewSignIn(Object.assign(Object.create(ConnectorError.prototype), { category, message: 'x_credentials_missing' }));
  assert.equal(at('auth'), true);
  assert.equal(at('transient'), false);
});

test('Build says the last sync failed on a connection that is still on', () => {
  const on = { id: 1, user_id: 1, provider_key: 'hubspot', status: 'active', last_synced_at: '2026-12-01 08:00:00', last_error_at: '2026-12-02 08:00:00', last_error: 'hubspot_pipelines_failed: 503' };
  const good = { ...on, last_error_at: null, last_error: null };
  assert.equal(latestSyncFailed(on), true);
  assert.equal(latestSyncFailed(good), false);
  assert.equal(latestSyncFailed({ ...on, status: 'revoked' }), false);
  assert.ok(connectionWhy(on, 'connected', true));
  assert.equal(connectionWhy(on, 'connected', false), 'The last sync did not complete.');
  assert.equal(connectionWhy(good, 'connected', true), null);
  const line = (c: any) => {
    const r = systemsPart([{ kind: 'crm', label: 'CRM', workspace: false, connection: c }], 1, true, 100).rows[0];
    return [r.state, r.line, r.action?.intent];
  };
  assert.deepEqual(line(on), ['connected', 'Connected · the last sync failed 2 Dec · last good sync 1 Dec', 'manage']);
  assert.deepEqual(line({ ...on, last_synced_at: null }), ['connected', 'Connected · the last sync failed 2 Dec · no good sync recorded', 'manage']);
  assert.deepEqual(line(good), ['connected', 'Last good sync 1 Dec', 'manage']);

  const bind = (latest: boolean) => projectBinding({
    providerKey: 'github', status: 'active', latestSyncFailed: latest, companyId: 10, companyEnabled: true, projectId: 100,
    configJson: '{"project_id":100,"repositories":["acme/web"]}', fedTotal: 3, sees: true, now: Date.parse('2026-12-02T10:00:00Z'),
    lastGoodRead: { at: '2026-12-02 08:00:00', source: 'sync', repositories: null, partial: false },
  });
  assert.equal(bind(false).state, 'healthy');
  assert.deepEqual([bind(true).state, bind(true).scopes.account, bind(true).reason], ['failing', 'connected', 'The latest sync failed. What is shown is from the last good read.']);
});
