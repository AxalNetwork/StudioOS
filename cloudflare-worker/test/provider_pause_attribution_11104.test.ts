/**
 * D11104 (#11104): a pause is never recorded or shown as the member's own fault.
 *
 * Every request goes through the real Worker (`src/index.ts`) on the migrated schema, with one connected account per
 * provider. For each path that opens a connection outside the shared integrations routes: with the provider's switch
 * thrown the answer is 503 `provider_paused`, no request leaves, and the connection, the synced form and the post keep
 * exactly what they held. With the switch released the same call gets past the gate.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs --test cloudflare-worker/test/provider_pause_attribution_11104.test.ts
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { SignJWT } from 'jose';
import worker from '../src/index.ts';
import { d1Over } from './_d1_sqlite.mjs';
import { memKV } from './_mem_kv.mjs';
import { publishFake } from './_publish_fake.mjs';
import { migratedDatabase, removeMigratedDatabases } from './_storage_schema.ts';
import { encryptCredentials } from '../src/integrations/secrets.ts';
import { registerProvider } from '../src/integrations/registry.ts';
import { registerPublishTarget } from '../src/integrations/publishTargets.ts';
import { createAndSendEnvelope } from '../src/routes/esign.ts';
import { vercelSignature } from '../src/routes/vercel_webhook.ts';
import { CSRF_COOKIE } from '../src/routes/connector_mcp_oauth.ts';
import { issueOauthState } from '../src/integrations/oauth.ts';
import { createBeehiivDraft, previewDraft } from '../src/services/beehiiv/drafts.ts';
import { syncAllTiktokIntegrations } from '../src/services/tiktok/daily.ts';
import { emergencyKey } from '../src/services/emergencySwitches.ts';
import { ProviderPausedError, providerSwitchKey } from '../src/services/providerPause.ts';

after(removeMigratedDatabases);

const JWT_SECRET = 'fixture-signing-seed-'.repeat(3);
const FOUNDER = 10; const INVESTOR = 11; const ADMIN = 12;
const COMPANY = 77; const PROJECT = 41; const FORM = 'FrmPause1';
const ctx: any = { waitUntil() {}, passThroughOnException() {} };

const fake = publishFake();
registerProvider(fake.impl as any); registerPublishTarget(fake.target as any);

async function world() {
  const db = migratedDatabase();
  db.exec(`INSERT INTO founders (id, name, email) VALUES (100, 'F', 'f@example.test');
    INSERT INTO company_profiles (id, uid, company_name) VALUES (${COMPANY}, 'co-77', 'Synthetic company');
    INSERT INTO users (id, email, name, role, is_active, founder_id, subscription_tier, subscription_status) VALUES
      (${FOUNDER}, 'founder@example.test', 'Synthetic founder', 'founder', 1, 100, 'studio', 'active'),
      (${INVESTOR}, 'investor@example.test', 'Synthetic investor', 'investor', 1, NULL, 'studio', 'active'),
      (${ADMIN}, 'admin@example.test', 'Synthetic admin', 'admin', 1, NULL, 'studio', 'active');
    INSERT INTO projects (id, uid, name, company_id, founder_id) VALUES (${PROJECT}, 'p-41', 'Synthetic venture', ${COMPANY}, 100);
    INSERT INTO user_company_links (uid, company_id, user_id, is_primary_admin) VALUES ('ucl-1', ${COMPANY}, ${FOUNDER}, 1);`);
  const TOKENS = memKV();
  const env: any = {
    DB: d1Over(db), JWT_SECRET, ENVIRONMENT: 'development', KEK_PII: 'fixture-cipher-key-'.repeat(4), TOKENS, RATE_LIMITS: memKV(),
    TYPEFORM_APP_APPROVED: '1', QUICKBOOKS_APP_APPROVED: '1', TIKTOK_CLIENT_KEY: 'k', TIKTOK_CLIENT_SECRET: 's', APP_URL: 'https://app.example.test',
  };
  return { db, env, TOKENS };
}
type W = Awaited<ReturnType<typeof world>>;

async function connect(w: W, provider: string, user = FOUNDER, extra: { auth?: string; creds?: any; config?: any; scopes?: string[]; account?: string } = {}) {
  const uid = `pause-${provider}`;
  const enc = await encryptCredentials(w.env, uid, { access_token: 'at', refresh_token: 'rt', api_key: 'ak', expires_at: 4_070_908_800_000, ...extra.creds } as any);
  w.db.prepare(`INSERT INTO integrations (uid, user_id, provider_key, status, auth_type, credentials_enc, config_json, scopes_json, external_account_id)
    VALUES (?, ?, ?, 'active', ?, ?, ?, ?, ?)`)
    .run(uid, user, provider, extra.auth ?? 'oauth2', enc, JSON.stringify(extra.config ?? {}), JSON.stringify(extra.scopes ?? []), extra.account ?? 'acct-1');
  const row = connection(w, provider);
  w.db.prepare('INSERT INTO integration_companies (integration_id, company_id, enabled) VALUES (?, ?, 1)').run(row.id, COMPANY);
  return row;
}
const connection = (w: W, provider: string) => ({ ...(w.db.prepare('SELECT * FROM integrations WHERE uid = ?').get(`pause-${provider}`) as any) });

/** The switch in its KV copy, on a fresh database handle: readings are kept per handle for thirty seconds. */
function pause(w: W, provider: string) {
  (w.TOKENS as any).put(emergencyKey(providerSwitchKey(provider)), JSON.stringify({ thrown: true, revision: 1, set_at: '' }));
  w.env.DB = d1Over(w.db);
}
function release(w: W, provider: string) {
  (w.TOKENS as any).delete(emergencyKey(providerSwitchKey(provider)));
  w.env.DB = d1Over(w.db);
}

/** Everything that would leave is recorded and answered 500. */
async function outbound<T>(run: () => Promise<T>): Promise<{ out: T; sent: string[] }> {
  const real = globalThis.fetch; const sent: string[] = [];
  const said = { error: console.error, warn: console.warn };
  globalThis.fetch = (async (u: any) => { sent.push(String(u?.url ?? u)); return new Response('{}', { status: 500 }); }) as any;
  console.error = () => {}; console.warn = () => {};
  try { return { out: await run(), sent }; } finally { globalThis.fetch = real; Object.assign(console, said); }
}
async function call(w: W, method: string, path: string, body?: unknown, as = { id: FOUNDER, role: 'founder' }) {
  const jwt = await new SignJWT({ user_id: as.id, role: as.role }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(JWT_SECRET));
  const { out, sent } = await outbound(async () => {
    const res = await worker.fetch(new Request(`https://unit.test${path}`, {
      method, headers: { Authorization: `Bearer ${jwt}`, 'Content-Type': 'application/json', 'X-Company-Id': String(COMPANY) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }), w.env, ctx);
    return { status: res.status, body: await res.json().catch(() => null) as any };
  });
  return { ...out, sent };
}

/** Paused: refused as paused, nothing sent, the connection's row unchanged. Released: the provider is reached. */
async function pausedThenReached(w: W, provider: string, go: () => Promise<{ status: number; body: any; sent: string[] }>) {
  const before = connection(w, provider);
  pause(w, provider);
  const off = await go();
  assert.deepEqual([off.status, off.body?.error], [503, 'provider_paused'], `${provider}: ${JSON.stringify(off.body)}`);
  assert.equal(off.body.provider_key, provider);
  assert.match(off.body.message, /^Axal has paused .*Nothing is wrong with your connection/);
  assert.deepEqual(off.sent, [], `${provider} was asked while off`);
  assert.deepEqual(connection(w, provider), before, `${provider}: the connection keeps its status and last error`);
  release(w, provider);
  const on = await go();
  assert.notEqual(on.body?.error, 'provider_paused');
  assert.ok(on.sent.length > 0, `${provider}: the same call does reach the provider when it is on: ${on.status} ${JSON.stringify(on.body)}`);
}

test('Crunchbase, QuickBooks, Carta and the Stripe ledger: paused is said, never a broken connection', async () => {
  const w = await world();
  await connect(w, 'crunchbase');
  await pausedThenReached(w, 'crunchbase', () => call(w, 'GET', '/api/crunchbase/search?q=synthetic'));

  const qb = await connect(w, 'quickbooks', FOUNDER, { config: { project_id: PROJECT, environment: 'sandbox' }, account: '9130350000000001' });
  await pausedThenReached(w, 'quickbooks', () => call(w, 'POST', `/api/quickbooks/connection/${qb.id}/sync`,
    { project_id: PROJECT, basis: 'accrual', statements: [{ report: 'balance_sheet', period: { as_of: '2026-09-30' } }] }));

  await connect(w, 'carta', INVESTOR, { config: { audience: 'investor', is_demo: true },
    scopes: ['read_investor_firms', 'read_investor_funds', 'read_investor_investments', 'read_investor_securities', 'read_investor_capitalizationtables'] });
  await pausedThenReached(w, 'carta', () => call(w, 'GET', '/api/carta/investor/firms', undefined, { id: INVESTOR, role: 'investor' }));

  await connect(w, 'stripe');
  await pausedThenReached(w, 'stripe', () => call(w, 'POST', `/api/revenue/projects/${PROJECT}/entries/import-stripe`));
});

test('TikTok: the member\'s sync is refused as paused, and a pause that lands mid-pass marks nothing failed', async () => {
  const w = await world();
  const row = await connect(w, 'tiktok', FOUNDER, { creds: { open_id: 'open-1' }, scopes: ['user.info.basic', 'user.info.stats', 'video.list'] });
  await pausedThenReached(w, 'tiktok', () => call(w, 'POST', '/api/cycles/grow/tiktok/sync', { project: PROJECT }));

  assert.equal(Number((w.db.prepare('SELECT COUNT(*) AS n FROM tiktok_account_links WHERE integration_id = ?').get(row.id) as any).n), 1);
  const before = connection(w, 'tiktok');
  const totals = await syncAllTiktokIntegrations(w.env, Date.UTC(2099, 0, 1), async () => { throw new ProviderPausedError('tiktok'); });
  assert.deepEqual([totals.scanned, totals.failed, totals.skipped], [0, 0, 1]);
  assert.deepEqual(connection(w, 'tiktok'), before);
});

test('Typeform: a paused import and a paused deletion check store nothing on the form', async () => {
  const w = await world();
  const row = await connect(w, 'typeform', FOUNDER, { creds: { region: 'eu' } });
  w.db.prepare("INSERT INTO typeform_form_bindings (uid, integration_id, project_id, form_id, fields_json, bound_by) VALUES ('bind-1', ?, ?, ?, '[]', ?)").run(row.id, PROJECT, FORM, FOUNDER);
  const forms = () => (w.db.prepare('SELECT * FROM typeform_form_syncs').all() as any[]).map((r) => ({ ...r }));
  const go = () => call(w, 'POST', '/api/typeform/sync', { project: PROJECT });
  await pausedThenReached(w, 'typeform', go);
  const [form] = forms();
  assert.ok(form, 'the released run follows the form');

  w.db.prepare("UPDATE typeform_form_syncs SET sync_state = 'ok'").run();
  pause(w, 'typeform');
  const again = await go();
  assert.deepEqual([again.status, again.body.error], [503, 'provider_paused']);
  assert.deepEqual(forms().map((f) => f.sync_state), ['ok'], 'never access_revoked');

  const check = await call(w, 'POST', '/api/typeform/sync/reconcile', { project: PROJECT });
  assert.deepEqual([check.status, check.body.error, check.sent], [503, 'provider_paused', []]);
  assert.deepEqual(forms().map((f) => f.sync_state), ['ok']);
});

test('Publishing: a paused place refuses the confirm before a post is stored, and the same post goes out after', async () => {
  const w = await world();
  await connect(w, 'fakepub');
  const place = (await call(w, 'POST', `/api/publish/destinations/refresh/pause-fakepub`, { project: PROJECT }));
  assert.equal(place.status, 200, JSON.stringify(place.body));
  const dest = (await call(w, 'GET', `/api/publish/destinations?project=${PROJECT}`)).body.connections.find((x: any) => x.uid === 'pause-fakepub').destinations[0];
  await call(w, 'PUT', `/api/publish/destinations/${dest.uid}?project=${PROJECT}`, { enabled: true });
  const draft = (await call(w, 'POST', '/api/publish/drafts', { project_id: PROJECT, module: 'product-improvement', text: 'Shipped: bulk CSV import.' })).body.draft;
  const preview = (await call(w, 'POST', `/api/publish/drafts/${draft.uid}/preview`, { destination_uids: [dest.uid] })).body.previews[0];
  const confirm = (key: string) => call(w, 'POST', `/api/publish/drafts/${draft.uid}/confirm`, { destination_uid: dest.uid, envelope_hash: preview.envelope_hash, idempotency_key: key });
  const sends = () => (w.db.prepare('SELECT uid, status, error_code FROM publish_sends ORDER BY id').all() as any[]).map((r) => ({ ...r }));

  const paused = (r: any) => { assert.deepEqual([r.status, r.body.error], [503, 'provider_paused']); assert.match(r.body.message, /Nothing was sent/); };
  pause(w, 'fakepub');
  paused(await confirm('key-aaaaaaaa'));
  assert.deepEqual(sends(), []); assert.equal(fake.publishes(), 0);
  release(w, 'fakepub');
  assert.equal((await confirm('key-aaaaaaaa')).status, 201, 'the same key is still free');

  // A post whose outcome is unknown and one that is out: the check and the delete wait, and neither post changes.
  const [{ uid }] = sends();
  pause(w, 'fakepub');
  paused(await call(w, 'POST', `/api/publish/sends/${uid}/retract`, { reason: 'Synthetic reason.' }));
  assert.equal(sends()[0].status, 'sent');
  w.db.prepare("UPDATE publish_sends SET status = 'unknown', error_code = 'outcome_unknown'").run();
  paused(await call(w, 'POST', `/api/publish/sends/${uid}/check`));
  w.db.prepare("UPDATE publish_sends SET status = 'failed', error_code = 'validation'").run();
  paused(await call(w, 'POST', `/api/publish/sends/${uid}/retry`));
  assert.deepEqual(sends().map((s) => [s.status, s.error_code]), [['failed', 'validation']]);
  assert.equal(fake.state.calls.filter((c: any) => ['retract', 'findPublished'].includes(c.fn)).length, 0);
  release(w, 'fakepub');

  // Thrown between the confirm and the credentials: known not to have left, so it can be tried again.
  const publish = fake.impl.publish;
  fake.impl.publish = async () => { throw new ProviderPausedError('fakepub'); };
  try { await call(w, 'POST', `/api/publish/sends/${uid}/retry`); } finally { fake.impl.publish = publish; }
  assert.deepEqual(sends().map((s) => [s.status, s.error_code]), [['failed', 'provider_paused']]);
});

test('Beehiiv: a paused draft is a pause, not a lost sign-in', async () => {
  const w = await world();
  const row = await connect(w, 'beehiiv', FOUNDER, { auth: 'oauth_mcp', creds: { client_key: 'fixture-client' } });
  const input: any = { text: 'Title\n\nBody of a synthetic post.', media_r2_keys: [], destination: { external_account_id: 'pub_00000000-0000-0000-0000-000000000001', display_name: 'Synthetic', audience_label: null } };
  pause(w, 'beehiiv');
  const { sent } = await outbound(async () => {
    await assert.rejects(createBeehiivDraft(w.env, row, { input, preview: previewDraft(input) }), (e) => e instanceof ProviderPausedError);
  });
  assert.deepEqual(sent, []);
});

test('DocuSign: a paused send is refused as paused, nothing is sent and no agreement is left behind', async () => {
  const w = await world();
  await connect(w, 'docusign', ADMIN, { config: { base_uri: 'https://demo.docusign.example', account_id: 'acct-1' } });
  const send = () => createAndSendEnvelope(w.env, {
    adminUserId: ADMIN, adminName: 'Synthetic admin', recipientUserId: null, recipientEmail: 'signer@example.test', recipientName: 'Synthetic signer',
    documentType: 'nda', appUrl: 'https://app.example.test', viaProvider: 'docusign', renderedBody: { title: 'Synthetic NDA', body: 'Synthetic body.' },
  } as any);
  const agreements = () => Number((w.db.prepare('SELECT COUNT(*) AS n FROM esign_envelopes').get() as any).n);
  pause(w, 'docusign');
  const off = await outbound(() => assert.rejects(send(), (e) => e instanceof ProviderPausedError));
  assert.deepEqual([off.sent, agreements()], [[], 0]);
  release(w, 'docusign');
  const on = await outbound(() => assert.rejects(send(), /^Error: docusign_/));
  assert.ok(on.sent.length > 0, 'the same send reaches DocuSign when it is on');
});

test('Notion: a paused search says who paused it', async () => {
  const w = await world();
  await connect(w, 'notion', FOUNDER, { auth: 'oauth_mcp', creds: { client_key: 'fixture-client' } });
  const search = () => call(w, 'GET', `/api/connectors/notion/search?project=${PROJECT}&q=plan`);
  pause(w, 'notion');
  const off = await search();
  assert.deepEqual([off.status, off.body.error, off.sent], [503, 'provider_paused', []]);
  assert.match(off.body.detail, /^Axal has paused Notion .*Nothing is wrong with your connection/);
  release(w, 'notion');
  assert.ok((await search()).sent.length > 0, 'the same search reaches Notion when it is on');
});

test('a signed Vercel event is refused while Vercel is off, before it changes anything', async () => {
  const w = await world();
  const row = await connect(w, 'vercel');
  Object.assign(w.env, { VERCEL_CLIENT_ID: 'fixture-id', VERCEL_CLIENT_SECRET: 'fixture-pass' });
  w.db.prepare("INSERT INTO vercel_installations (configuration_id, integration_id, account_kind) VALUES ('icfg_1', ?, 'personal')").run(row.id);
  const body = JSON.stringify({ type: 'integration-configuration.removed', payload: { configuration: { id: 'icfg_1' } } });
  const send = async () => (await outbound(async () => (await worker.fetch(new Request('https://unit.test/api/connectors/webhook/vercel', {
    method: 'POST', headers: { 'x-vercel-signature': await vercelSignature('fixture-pass', body) }, body,
  }), w.env, ctx)).status)).out;
  pause(w, 'vercel');
  assert.equal(await send(), 503);
  assert.equal(connection(w, 'vercel').status, 'active');
  release(w, 'vercel');
  assert.equal(await send(), 200);
  assert.equal(connection(w, 'vercel').status, 'error', 'the same event is applied when Vercel is on');
});

test('coming back from a sign-in while the provider is off: the page is told, and no code is exchanged', async () => {
  const w = await world();
  Object.assign(w.env, { CALENDLY_CLIENT_ID: 'fixture-id', CALENDLY_CLIENT_SECRET: 'fixture-pass' });
  const back = async (path: string, cookie = '') => {
    const jwt = await new SignJWT({ user_id: FOUNDER, role: 'founder' }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(JWT_SECRET));
    const { out, sent } = await outbound(() => worker.fetch(new Request(`https://unit.test${path}`, { redirect: 'manual',
      headers: { Authorization: `Bearer ${jwt}`, 'X-Company-Id': String(COMPANY), ...(cookie ? { Cookie: cookie } : {}) } }), w.env, ctx));
    return { to: new URL(out.headers.get('location') ?? '/', 'https://app.example.test').searchParams, sent };
  };
  const oauth = async () => back(`/api/integrations/oauth/calendly/callback?code=c&state=${encodeURIComponent(await issueOauthState(w.env, FOUNDER, 'calendly', 'v', { company_id: COMPANY }))}`);
  const csrf = 'synthetic-browser-value';
  const digest = [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(csrf)))].map((b) => b.toString(16).padStart(2, '0')).join('');
  const mcp = async () => back(`/api/integrations/mcp/notion/callback?code=c&state=${encodeURIComponent(await issueOauthState(w.env, FOUNDER, 'mcp_notion', 'v',
    { csrf: digest, issuer: 'https://mcp.notion.com', resource: 'https://mcp.notion.com/mcp', client_key: 'k' }))}`, `${CSRF_COOKIE}=${csrf}`);
  for (const [provider, go] of [['calendly', oauth], ['notion', mcp]] as const) {
    pause(w, provider);
    const off = await go();
    assert.deepEqual([off.to.get('oauth'), off.to.get('provider'), off.to.get('reason'), off.sent], ['error', provider, 'provider_paused', []]);
    release(w, provider);
    const on = await go();
    assert.notEqual(on.to.get('reason'), 'provider_paused');
    assert.ok(on.sent.length > 0, `${provider}: the same return does call out when it is on (${on.to})`);
  }
});
