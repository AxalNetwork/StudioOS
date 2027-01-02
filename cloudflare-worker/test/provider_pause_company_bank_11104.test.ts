/**
 * D11104 (#11104): Mercury's switch also covers the bank connections of Axal's own four entities (D710), whose tokens
 * live in `mercury_entity_connections`. While it is off, no token is opened, nothing is sent, and no error is stored.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/provider_pause_company_bank_11104.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { d1Over } from './_d1_sqlite.mjs';
import { emergencyKey } from '../src/services/emergencySwitches.ts';
import { ProviderPausedError, providerSwitchKey } from '../src/services/providerPause.ts';
import { decryptToken } from '../src/services/mercury/store.ts';
import { syncAllMercuryEntityConnections, syncConnection } from '../src/services/mercury/sync.ts';
import { JTI, SUPER, TOKEN, account, appFor, call, envFor, freshDb, mercuryStub, one, settled, withRegistry } from './_mercury_fixture.ts';

async function world() {
  const db = freshDb();
  withRegistry(db, [['gp', 'checking', '1111']]);
  const stub = mercuryStub({ accounts: [account('acc-gp', 'checking', '1111')], org: { id: 'org-1', legalBusinessName: 'Axal VC GP LLC' }, txns: { 'acc-gp': [] } });
  const kv = new Map<string, string>();
  const env = envFor(db, { TOKENS: { get: async (k: string) => kv.get(k) ?? null, put: async (k: string, v: string) => { kv.set(k, v); }, delete: async (k: string) => { kv.delete(k); } } });
  const app = appFor({ fetcher: stub.fetcher });
  const connect = () => call(app, env, 'PUT', '/connections/gp', SUPER, { jti: JTI.superFresh, body: { api_token: TOKEN, confirm_read_only: true } });
  assert.equal((await connect()).status, 200);
  await settled(db);
  stub.calls.length = 0;
  const flip = (key: string, thrown: boolean) => { kv.set(emergencyKey(providerSwitchKey(key)), JSON.stringify({ thrown, revision: 1, set_at: '' })); env.DB = d1Over(db); };
  const conn = () => ({ ...one(db, 'SELECT * FROM mercury_entity_connections') });
  const runs = () => one(db, 'SELECT COUNT(*) AS n FROM mercury_sync_runs').n;
  return { db, env, app, stub, connect, conn, runs, off: (k: string) => flip(k, true), on: (k: string) => flip(k, false) };
}

test('with Mercury off the hourly read, a sync and a connect send nothing, open no token and store no error', async () => {
  const w = await world();
  const before = w.conn(), runs = w.runs();
  w.off('mercury');
  await assert.rejects(decryptToken(w.env, { uid: before.uid, credentials_enc: 'not-ciphertext' }), ProviderPausedError);
  assert.deepEqual(await syncAllMercuryEntityConnections(w.env, { fetcher: w.stub.fetcher }), { scanned: 0, ok: 0, failed: 0 });
  assert.deepEqual(await syncConnection(w.env, before.id, 'connect', { fetcher: w.stub.fetcher }), { status: 'error', run_id: null, code: 'provider_paused' });
  for (const r of [await w.connect(), await call(w.app, w.env, 'POST', '/connections/gp/sync', SUPER, { jti: JTI.superFresh })]) {
    assert.deepEqual([r.status, r.body.code], [503, 'provider_paused'], r.text);
    assert.match(r.body.detail, /switched off/);
  }
  assert.deepEqual([w.stub.calls.length, w.runs()], [0, runs]);
  assert.deepEqual(w.conn(), before, 'the connection, its status, last error and the sync-now allowance are unchanged');
  // Back on, it reads again.
  w.on('mercury');
  assert.deepEqual(await syncAllMercuryEntityConnections(w.env, { fetcher: w.stub.fetcher }), { scanned: 1, ok: 1, failed: 0 });
  assert.ok(w.stub.calls.length > 0);
});

test('disconnecting works while Mercury is off, and another provider\'s switch does not stop Mercury', async () => {
  const w = await world();
  w.off('hubspot');
  assert.equal((await syncAllMercuryEntityConnections(w.env, { fetcher: w.stub.fetcher })).ok, 1);
  w.stub.calls.length = 0;
  w.off('mercury');
  const r = await call(w.app, w.env, 'DELETE', '/connections/gp', SUPER, { jti: JTI.superFresh, body: { reason: 'Synthetic disconnect reason' } });
  assert.equal(r.status, 200, r.text);
  assert.deepEqual([w.conn().status, w.conn().credentials_enc, w.stub.calls.length], ['disconnected', null, 0]);
});

test('every place that opens a stored provider token is known, and says how a switch reaches it', () => {
  // A new file here must ask the switch before it opens a token, or say why no switch covers it.
  const KNOWN: Record<string, string> = {
    'integrations/mcpClient.ts': 'Axal\'s own client secret; a member\'s token comes from decryptCredentials',
    'integrations/secrets.ts': 'decryptCredentials asks; the event-channel accounts are HQ\'s own and have no switch',
    'services/calendar.ts': 'loadRefreshToken asks',
    'services/channels/threads.ts': 'message text and names; the bot credential comes from decryptCredentials',
    'services/columnCipherRewrap.ts': 're-encrypts under a new key and sends nothing',
    'services/fundSheets.ts': 'accessTokenFor asks',
    'services/mail/accounts.ts': 'openCreds asks',
    'services/mercury/oauth.ts': 'Axal\'s own client secret; a member\'s token comes from decryptCredentials',
    'services/mercury/store.ts': 'decryptToken asks',
    'services/xTokens.ts': 'HQ\'s own X account, not a customer connection',
  };
  const root = 'cloudflare-worker/src';
  const files = (readdirSync(root, { recursive: true }) as string[]).filter((f) => f.endsWith('.ts')).map((f) => f.replaceAll('\\', '/'));
  const opens = files.filter((f) => {
    const s = readFileSync(`${root}/${f}`, 'utf8');
    if (!/\bdecrypt(?:Column|String)\(/.test(s) || /^services\/(?:columnCipher|cryptoBox)\.ts$/.test(f)) return false;
    return /credentials_enc|refresh_token|access_token|COLUMN = 'credentials'/.test(s);
  }).sort();
  assert.deepEqual(opens, Object.keys(KNOWN).sort());
});
