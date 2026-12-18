/**
 * D5836 part 3 (#5836; Raise v2 Accounting Ledger RA-38, RA-39, RA-47): the QuickBooks connector page's Worker side.
 *
 *  1. The sign-in returns with its venture: to the connector page (`return_to=quickbooks_connector`) or to Use of
 *     funds (`quickbooks_raise`), the venture from the signed state; any other task, or another provider's, does not.
 *  2. Owner's Q4 A: connecting the one connection to another venture moves it in place. Connected on stays; the old
 *     venture's last complete sync is cleared; reconnecting the same venture keeps it.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs --test cloudflare-worker/test/quickbooks_connector_5836.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { Hono } from 'hono';
import { SignJWT } from 'jose';
import { AUTH_ERROR_STATUSES } from '../src/util/authErrors.ts';
import integrations from '../src/routes/integrations.ts';
import { pilotReturn } from '../src/integrations/pilotReturn.ts';
// Registers the QuickBooks provider (registerProvider), as the Worker's index does.
import '../src/integrations/providers/quickbooks.ts';
import { _clearOauthCredsCache } from '../src/services/providerOauthKeys.ts';
import { TOKEN_URL } from '../src/integrations/quickbooksOAuth.ts';
import { personalFixture } from './_mercury_personal_d713.ts';

// The same instant as quickbooks_connect_5834: the state store compares it with the stored expiry.
const CLOCK = Date.UTC(2026, 10, 23, 12);
const clock = (ctx: any) => ctx.mock.timers.enable({ apis: ['Date'], now: CLOCK });
const COMPANY = 77;
const KEY = 'quickbooks';
const REALM = '9130350000000001';

/** Intuit's token endpoint only: every code issues a fresh pair. */
const intuit = (async (input: any) => {
  if (String(input) !== TOKEN_URL) throw new Error(`unexpected host ${input}`);
  return Response.json({ access_token: 'qb-access-1', refresh_token: 'qb-refresh-1', token_type: 'bearer', expires_in: 3600, x_refresh_token_expires_in: 8_726_400 });
}) as typeof globalThis.fetch;

function memoryKv() {
  const m = new Map<string, string>();
  return { get: async (k: string) => m.get(k) ?? null, put: async (k: string, v: string) => { m.set(k, v); }, delete: async (k: string) => { m.delete(k); } };
}

async function setup() {
  _clearOauthCredsCache();
  const { db, env } = await personalFixture();
  db.exec('ALTER TABLE projects ADD COLUMN deleted_at TEXT');
  db.exec(`UPDATE projects SET company_id = ${COMPANY}`);
  db.exec(`INSERT INTO user_company_links (user_id, company_id) VALUES (10, ${COMPANY})`);
  Object.assign(env, {
    RATE_LIMITS: memoryKv(), OAUTH_CALLBACK_BASE_URL: 'https://app.example.test',
    QUICKBOOKS_APP_APPROVED: '1', QUICKBOOKS_CLIENT_ID: 'fixture-intuit-client', QUICKBOOKS_CLIENT_SECRET: 'fixture-intuit-secret',
  });
  const app = new Hono<any>();
  app.route('/api/connectors', integrations);
  app.onError((e: any, c) => c.json({ detail: e.message }, AUTH_ERROR_STATUSES[e.message] || 500));
  return { db, env, app };
}
type T = Awaited<ReturnType<typeof setup>>;

async function req(t: T, path: string) {
  const jwt = await new SignJWT({ user_id: 10, role: 'founder' })
    .setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(t.env.JWT_SECRET));
  const real = globalThis.fetch;
  globalThis.fetch = intuit;
  try {
    const res = await t.app.request(path, { headers: { Authorization: `Bearer ${jwt}`, 'X-Company-Id': String(COMPANY) } }, t.env);
    const text = await res.text();
    let body: any = null;
    try { body = JSON.parse(text); } catch { /* a redirect */ }
    return { status: res.status, body, text, location: res.headers.get('Location') };
  } finally { globalThis.fetch = real; }
}

const row = (t: T) => t.db.prepare('SELECT * FROM integrations WHERE user_id = 10 AND provider_key = ?').get(KEY) as any;
/** Start (with the venture and the return task, if any), then Intuit's callback; the redirect's address. */
async function signIn(t: T, project: number, returnTo?: string) {
  const s = await req(t, `/api/connectors/oauth/${KEY}/start?project_id=${project}${returnTo ? `&return_to=${returnTo}` : ''}`);
  assert.equal(s.status, 200, `${s.status} ${s.text}`);
  const back = await req(t, `/api/connectors/oauth/${KEY}/callback?code=fixture-code&state=${encodeURIComponent(s.body.state)}&realmId=${REALM}`);
  assert.equal(back.status, 302, back.text);
  return back.location ?? '';
}

test('1. D5836 p3: the sign-in returns with its venture to the connector page or to Use of funds, and nowhere else', async (ctx) => {
  clock(ctx);
  assert.deepEqual(pilotReturn('quickbooks', 'quickbooks_connector', '7'), { path: '/account/connectors/quickbooks', projectId: 7 });
  assert.deepEqual(pilotReturn('quickbooks', 'quickbooks_raise', 7), { path: '/raise/use-of-funds', projectId: 7 });
  assert.equal(pilotReturn('typeform', 'quickbooks_connector', 7), null, 'a task is its own provider\'s');
  assert.equal(pilotReturn('quickbooks', 'validate_research', 7), null);
  assert.equal(pilotReturn('quickbooks', 'quickbooks_raise', 0), null);
  assert.equal(pilotReturn('quickbooks', 'toString', 7), null);

  const t = await setup();
  assert.equal(await signIn(t, 1, 'quickbooks_connector'), '/account/connectors/quickbooks?oauth=ok&provider=quickbooks&project_id=1');
  assert.equal(await signIn(t, 1, 'quickbooks_raise'), '/raise/use-of-funds?oauth=ok&provider=quickbooks&project_id=1');
  assert.equal(await signIn(t, 1), '/integrations?oauth=ok&provider=quickbooks', 'no task: the old return, with no venture');
  assert.equal(await signIn(t, 1, 'grow_results'), '/integrations?oauth=ok&provider=quickbooks');
  assert.equal(JSON.parse(row(t).config_json).project_id, 1, 'the venture bound is the state\'s');
});

test('2. D5836 p3 Q4 A: connecting another venture moves the one connection; Connected on stays, the old sync is cleared', async (ctx) => {
  clock(ctx);
  const t = await setup();
  await signIn(t, 1, 'quickbooks_connector');
  t.db.prepare("UPDATE integrations SET created_at = '2026-11-12 08:00:00', last_synced_at = '2026-11-26 09:14:00' WHERE id = ?").run(row(t).id);

  await signIn(t, 1, 'quickbooks_connector');
  assert.equal(row(t).last_synced_at, '2026-11-26 09:14:00', 'the same venture keeps its last complete sync');

  await signIn(t, 2, 'quickbooks_connector');
  const moved = row(t);
  assert.equal(JSON.parse(moved.config_json).project_id, 2);
  assert.equal(moved.last_synced_at, null, 'the new venture never shows the old one\'s sync');
  assert.equal(moved.created_at, '2026-11-12 08:00:00', 'Connected on stays');
  assert.equal((t.db.prepare('SELECT COUNT(*) AS n FROM integrations WHERE user_id = 10 AND provider_key = ?').get(KEY) as any).n, 1, 'still one connection');

  t.db.prepare("UPDATE integrations SET config_json = 'not json', last_synced_at = '2026-11-30 10:00:00' WHERE id = ?").run(moved.id);
  await signIn(t, 2, 'quickbooks_connector');
  assert.equal(row(t).last_synced_at, null, 'an unreadable binding is not this venture\'s');
});
