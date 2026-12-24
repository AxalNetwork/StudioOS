// PATCH /:uid/config saves only settings a connector declares. A provider with
// no `validateConfig` takes the two common settings and nothing else, so what
// its connection was made with changes only by connecting again. Every value
// here is a synthetic fixture.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { SignJWT } from 'jose';
import integrations from '../src/routes/integrations.ts';
import '../src/integrations/providers/docusign.ts';
import '../src/integrations/providers/hubspot.ts';
import { getProviderImpl } from '../src/integrations/registry.ts';
import { d1Over } from './_d1_sqlite.mjs';

const JWT_SECRET = 'x'.repeat(64); // synthetic fixture key
const DOCUSIGN = { account_id: 'acct-fixture', base_uri: 'https://demo.docusign.net', is_demo: true };
const CUSTOM = { pattern: 'mcp', url: 'https://tools.example.test/mcp', hosts: ['tools.example.test'], approved: {} };

function fixture() {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE users(id INTEGER PRIMARY KEY, role TEXT, name TEXT, email TEXT, is_active INTEGER DEFAULT 1, jwt_min_iat INTEGER DEFAULT 0, subscription_tier TEXT DEFAULT 'free');
    CREATE TABLE super_admins(user_id INTEGER PRIMARY KEY);
    CREATE TABLE mi_pro_subscriptions(user_id INTEGER PRIMARY KEY, status TEXT, subscription_id TEXT, plan TEXT, period_end TEXT, stripe_customer_id TEXT);
    CREATE TABLE user_recovery_state(user_id INTEGER PRIMARY KEY, cooling_off_until TEXT, step_up_due_at TEXT);
    CREATE TABLE company_profiles(id INTEGER PRIMARY KEY, archived_at TEXT, company_name TEXT);
    CREATE TABLE user_company_links(user_id INTEGER, company_id INTEGER);
    CREATE TABLE projects(id INTEGER PRIMARY KEY, company_id INTEGER, deleted_at TEXT);
    CREATE TABLE activity_logs(id INTEGER PRIMARY KEY, user_id INTEGER, actor TEXT, action TEXT, details TEXT);
    CREATE TABLE integrations(id INTEGER PRIMARY KEY, uid TEXT UNIQUE, user_id INTEGER, provider_key TEXT, status TEXT DEFAULT 'active', auth_type TEXT,
      display_name TEXT, credentials_enc TEXT, webhook_secret_enc TEXT, config_json TEXT, capabilities_json TEXT, scopes_json TEXT,
      external_account_id TEXT, external_account_name TEXT, last_synced_at TEXT, last_error TEXT, last_error_at TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP, UNIQUE(user_id, provider_key));
    CREATE TABLE integration_logs(id INTEGER PRIMARY KEY, integration_id INTEGER, user_id INTEGER, provider_key TEXT, direction TEXT,
      event_type TEXT, status TEXT, http_status INTEGER, request_summary TEXT, response_summary TEXT, external_id TEXT,
      payload_json TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE integration_waitlist(id INTEGER PRIMARY KEY, user_id INTEGER, provider_key TEXT, notes TEXT, notified_at TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(user_id, provider_key));
    INSERT INTO users(id, role, name, email, subscription_tier) VALUES (1, 'founder', 'First', 'first@example.test', 'growth');
    INSERT INTO company_profiles (id) VALUES (10);
    INSERT INTO user_company_links VALUES (1, 10);`);
  db.exec(readFileSync('cloudflare-worker/sql/migrations/435_connector_companies.sql', 'utf8'));
  const add = db.prepare("INSERT INTO integrations(uid, user_id, provider_key, auth_type, config_json) VALUES (?, 1, ?, 'oauth2', ?)");
  add.run('ds1', 'docusign', JSON.stringify(DOCUSIGN));
  add.run('mcp1', 'custom:fixture', JSON.stringify(CUSTOM));
  add.run('hs1', 'hubspot', '{}');
  return { db, env: { DB: d1Over(db), JWT_SECRET, ENVIRONMENT: 'development' } as any };
}

const app = new Hono<any>();
app.route('/api/connectors', integrations);
app.route('/api/integrations', integrations);
async function patch(env: any, uid: string, body: unknown, mount = 'connectors') {
  const token = await new SignJWT({ user_id: 1, role: 'founder' }).setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(JWT_SECRET));
  const res = await app.request(`/api/${mount}/${uid}/config`, {
    method: 'PATCH',
    headers: { Authorization: `Bearer ${token}`, 'X-Company-Id': '10', 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }, env);
  return { status: res.status, body: await res.json() as any };
}
const stored = (db: DatabaseSync, uid: string) =>
  JSON.parse(db.prepare('SELECT config_json FROM integrations WHERE uid = ?').get(uid)?.config_json as string);

test('a connector that declares no settings refuses every other key on both mounts and saves nothing', async () => {
  const { db, env } = fixture();
  assert.equal(getProviderImpl('docusign')?.validateConfig, undefined, 'the case under test');
  const refused = async (uid: string, before: object, body: object, mount: string) => {
    const r = await patch(env, uid, body, mount);
    assert.equal(r.status, 400, JSON.stringify(body));
    assert.equal(r.body.error, 'unknown_config_key');
    assert.deepEqual(stored(db, uid), before, 'nothing saved');
  };
  for (const mount of ['connectors', 'integrations']) {
    for (const [uid, before] of [['ds1', DOCUSIGN], ['mcp1', CUSTOM]] as const) {
      // Every value the connection was made with, and one it never had.
      for (const key of [...Object.keys(before), 'something_else']) {
        await refused(uid, before, { [key]: 'changed' }, mount);
        await refused(uid, before, { sync_frequency: 'daily', [key]: 'changed' }, mount);
      }
    }
  }
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM integration_logs WHERE event_type = 'config_update'").get()?.n, 0);
  db.close();
});

test('the common settings still save, and leave the connection as it was made', async () => {
  const { db, env } = fixture();
  assert.equal((await patch(env, 'ds1', { sync_frequency: 'daily' })).status, 200);
  assert.deepEqual(stored(db, 'ds1'), { ...DOCUSIGN, sync_frequency: 'daily' });
  db.close();
});

test('a connector that declares its settings still takes them and refuses the rest', async () => {
  const { db, env } = fixture();
  assert.equal((await patch(env, 'hs1', { pipeline_id: 'p1' })).status, 200);
  assert.deepEqual(stored(db, 'hs1'), { pipeline_id: 'p1' });
  assert.equal((await patch(env, 'hs1', { something_else: 'changed' })).status, 400);
  assert.deepEqual(stored(db, 'hs1'), { pipeline_id: 'p1' });
  db.close();
});
