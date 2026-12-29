/**
 * #10556 (D10556): the OAuth refresh lease and the Calendly and DocuSign setup locks have one holder at a time, held in
 * the AiGovernor Durable Object, and still end on their own after 60 seconds. Every provider call is a stubbed `fetch`.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/refresh_lease_holder_10556.test.ts
 */
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { d1Over } from './_d1_sqlite.mjs';
import { memKV } from './_mem_kv.mjs';
import { governorNamespace } from './_ai_governor_fixture.ts';
import { REFRESH_LEASE_TTL_S, acquireLease, acquireRefreshLease } from '../src/integrations/refreshLease.ts';
import { decryptCredentials, encryptCredentials } from '../src/integrations/secrets.ts';
import { ensureWebhookSubscription, getActiveAccessToken } from '../src/integrations/providers/calendly.ts';
import { postConnect } from '../src/integrations/providers/docusign.ts';
import { CRON_LEASE_NAME, cronLeaseObjectName, namedLeaseObjectName, releaseNamedLease, takeCronLease } from '../src/services/atomicLease.ts';

const START = Date.parse('2026-12-23T00:00:00Z');
const clock = (t: TestContext) => t.mock.timers.enable({ apis: ['Date'], now: START });
const unusedKv = new Proxy({}, { get: (_t, name) => { throw new Error(`KV was asked: ${String(name)}`); } });

test('one holder of many at once; the loser’s release changes nothing; the winner’s frees it', async () => {
  const gov = governorNamespace();
  const env = { RATE_LIMITS: unusedKv, AI_GOVERNOR: gov.ns } as any;
  const leases = await Promise.all(Array.from({ length: 5 }, () => acquireRefreshLease(env, 'hubspot', 'uid-1')));
  assert.equal(leases.filter((l) => l.acquired).length, 1);
  for (const lease of leases.filter((l) => !l.acquired)) await lease.release();
  assert.equal((await acquireRefreshLease(env, 'hubspot', 'uid-1')).acquired, false, 'still held');
  assert.equal((await acquireRefreshLease(env, 'hubspot', 'uid-2')).acquired, true, 'another connection is another lease');
  assert.equal((await acquireRefreshLease(env, 'carta', 'uid-1')).acquired, true, 'and so is another provider');
  await leases.find((l) => l.acquired)!.release();
  assert.equal(gov.stores.get(namedLeaseObjectName('hubspot:refresh:uid-1'))!.size, 0, 'nothing is left stored');
  assert.equal((await acquireRefreshLease(env, 'hubspot', 'uid-1')).acquired, true);
});

test('a holder that never releases loses the lease after 60 seconds, and its late release does not end the next one', async (t) => {
  clock(t);
  const env = { RATE_LIMITS: unusedKv, AI_GOVERNOR: governorNamespace().ns } as any;
  const dead = await acquireLease(env, 'k');
  t.mock.timers.setTime(START + REFRESH_LEASE_TTL_S * 1000 - 1);
  assert.equal((await acquireLease(env, 'k')).acquired, false);
  t.mock.timers.setTime(START + REFRESH_LEASE_TTL_S * 1000);
  const next = await acquireLease(env, 'k');
  assert.equal(next.acquired, true);
  await dead.release();
  assert.equal((await acquireLease(env, 'k')).acquired, false, 'the next holder still has it');
});

test('a lease that cannot be asked for is not acquired, never falls back to KV, and its release never throws', async () => {
  const broken = { idFromName: (n: string) => n, get: () => ({ fetch: async () => { throw new Error('unavailable'); } }) };
  const lease = await acquireLease({ RATE_LIMITS: unusedKv, AI_GOVERNOR: broken } as any, 'k');
  assert.deepEqual([lease.acquired, lease.unavailable], [false, true]);
  await lease.release();
  const gov = governorNamespace();
  const env = { RATE_LIMITS: unusedKv, AI_GOVERNOR: gov.ns } as any;
  const held = await acquireLease(env, 'k');
  assert.deepEqual([held.unavailable, (await acquireLease(env, 'k')).unavailable], [false, false], 'held by someone else is an answer');
  env.AI_GOVERNOR = broken;
  await held.release();
});

test('the cron lease keeps its own object: a lease of the same name does not hold it', async () => {
  const gov = governorNamespace();
  const env = { RATE_LIMITS: unusedKv, AI_GOVERNOR: gov.ns } as any;
  assert.equal((await acquireLease(env, CRON_LEASE_NAME)).acquired, true);
  assert.deepEqual(await takeCronLease(env, 'tick'), { taken: true });
  assert.equal(await releaseNamedLease(env, CRON_LEASE_NAME, 'tick'), false);
  assert.ok(gov.stores.get(cronLeaseObjectName(CRON_LEASE_NAME))!.size > 0);
});

/** One connection, and two places whose KV writes the other cannot see yet. */
async function connection(t: TestContext, creds: Record<string, unknown>, provider = 'calendly', config = '{}') {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(`CREATE TABLE integrations(id INTEGER PRIMARY KEY, uid TEXT, user_id INTEGER, provider_key TEXT, status TEXT, auth_type TEXT,
    credentials_enc TEXT, webhook_secret_enc TEXT, config_json TEXT, last_error TEXT, last_error_at TEXT, updated_at TEXT)`);
  const kv: any = memKV({ visibilityDelayMs: 60_000 });
  const gov = governorNamespace();
  const place = (name: string) => ({ DB: d1Over(db), RATE_LIMITS: kv.location(name), AI_GOVERNOR: gov.ns, ENVIRONMENT: 'development',
    JWT_SECRET: 'refresh-lease-holder-fixture-signing-secret-0123456789', FRONTEND_URL: 'https://fixture.example',
    CALENDLY_CLIENT_ID: 'cl-fixture', CALENDLY_CLIENT_SECRET: 'cl-fixture-secret' }) as any;
  const here = place('here'); const there = place('there');
  const enc = await encryptCredentials(here, 'conn-1', creds as any);
  db.prepare("INSERT INTO integrations(id, uid, user_id, provider_key, status, auth_type, credentials_enc, config_json) VALUES (1, 'conn-1', 1, ?, 'active', 'oauth2', ?, ?)").run(provider, enc, config);
  const row = { id: 1, uid: 'conn-1', user_id: 1, provider_key: provider, auth_type: 'oauth2', credentials_enc: enc, config_json: config } as any;
  const calls: string[] = [];
  const callers = { expected: 2 };
  t.mock.method(globalThis, 'fetch', async (input: any, init?: RequestInit) => {
    const url = new URL(String(input?.url ?? input));
    calls.push(`${init?.method ?? 'GET'} ${url.host}${url.pathname}`);
    // The provider answers only once every caller has asked for a lease, so the calls do overlap. Bounded, not timed.
    for (let turn = 0; turn < 5_000 && gov.calls.filter((c) => c.endsWith('/cron-lease/take')).length < callers.expected; turn += 1) await new Promise((r) => setImmediate(r));
    if (url.pathname === '/oauth/token') return Response.json({ access_token: 'new-access', refresh_token: 'new-refresh', token_type: 'Bearer', expires_in: 3600 });
    if (url.pathname.endsWith('/connect')) return Response.json({ connectId: '77' }, { status: 201 });
    if (url.pathname.endsWith('/connect/77/hmac')) return Response.json({});
    assert.equal(url.pathname, '/webhook_subscriptions');
    return Response.json({ resource: { uri: 'https://api.calendly.com/webhook_subscriptions/fixture', signing_key: 'fixture-signing-key' } }, { status: 201 });
  });
  return { db, gov, here, there, row, calls, callers, stored: () => db.prepare('SELECT credentials_enc, webhook_secret_enc, config_json FROM integrations').get() as any };
}

test('two places reading one expired Calendly token make one token call', async (t) => {
  const f = await connection(t, { access_token: 'old', refresh_token: 'old-refresh', token_type: 'Bearer', expires_at: Date.now() - 3_600_000 });
  const tokens = await Promise.all([getActiveAccessToken(f.here, f.row), getActiveAccessToken(f.there, f.row)]);
  assert.deepEqual(tokens, ['new-access', 'new-access']);
  assert.deepEqual(f.calls, ['POST auth.calendly.com/oauth/token']);
  assert.equal((await decryptCredentials(f.here, 'conn-1', f.stored().credentials_enc))?.refresh_token, 'new-refresh');
});

test('two places syncing one Calendly connection create one webhook subscription', async (t) => {
  const f = await connection(t, { access_token: 'live', refresh_token: 'r', token_type: 'Bearer', expires_at: Date.now() + 3_600_000,
    user_uri: 'https://api.calendly.com/users/fixture', organization_uri: 'https://api.calendly.com/organizations/fixture' });
  await Promise.all([ensureWebhookSubscription(f.here, f.row), ensureWebhookSubscription(f.there, f.row)]);
  assert.deepEqual(f.calls, ['POST api.calendly.com/webhook_subscriptions']);
  assert.ok(f.stored().webhook_secret_enc);
  assert.equal(f.gov.stores.get(namedLeaseObjectName('calendly:wh_provision:conn-1'))!.size, 0, 'the lock was released');
});

const DOCUSIGN = [{ access_token: 'live', refresh_token: 'r', token_type: 'Bearer', expires_at: Date.now() + 3_600_000 }, 'docusign',
  JSON.stringify({ account_id: 'acct-1', base_uri: 'https://demo.docusign.net' })] as const;
const CONNECT = 'POST demo.docusign.net/restapi/v2.1/accounts/acct-1/connect';

test('two callbacks for one DocuSign connection create one Connect configuration', async (t) => {
  const f = await connection(t, ...DOCUSIGN);
  await Promise.all([postConnect({ env: f.here } as any, {} as any, f.row), postConnect({ env: f.there } as any, {} as any, f.row)]);
  assert.deepEqual(f.calls, [CONNECT, `${CONNECT}/77/hmac`]);
  assert.equal(JSON.parse(f.stored().config_json).connect_id, '77');
  assert.equal(f.gov.stores.get(namedLeaseObjectName('docusign:connect_provision:conn-1'))!.size, 0, 'the lock was released');
});

test('DocuSign setup still runs when the lease cannot be asked for', async (t) => {
  const f = await connection(t, ...DOCUSIGN);
  const AI_GOVERNOR = { idFromName: (n: string) => n, get: () => ({ fetch: async () => { throw new Error('unavailable'); } }) };
  f.callers.expected = 0;
  await postConnect({ env: { ...f.here, AI_GOVERNOR } } as any, {} as any, f.row);
  assert.equal(JSON.parse(f.stored().config_json).connect_id, '77');
});
