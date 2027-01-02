/**
 * D5841 part 3 (#5841, #5673, #5676): Search Console, the Cloudflare deployment read and the archive check must make
 * requests the Workers runtime will send.
 *
 * Without the `fetch_redirect_error` flag or a compatibility date of 2026-12-22, the runtime throws on
 * `redirect: 'error'` before sending. Node accepts it, so other tests could not see that. The transport here refuses
 * what the deployed runtime refuses, read from `wrangler.toml`. No request leaves the process.
 *
 *   1. Each call is sent, and its answer is read.
 *   2. A redirect is refused by every one, never followed.
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Hono } from 'hono';
import { SignJWT } from 'jose';
import { d1Over } from './_d1_sqlite.mjs';
import { migratedDatabase, removeMigratedDatabases } from './_storage_schema.ts';
import { exchangeSearchConsoleCode, refreshSearchConsoleToken, revokeSearchConsoleToken, listSearchConsoleSites } from '../src/integrations/searchConsoleOAuth.ts';
import { syncSearchConsole } from '../src/services/searchConsoleSync.ts';
import { cfReadApi } from '../src/services/cloudflareDeployments.ts';
import archiveCanary from '../src/routes/admin_archive_canary.ts';

const TOML = readFileSync(new URL('../../wrangler.toml', import.meta.url), 'utf8');
const date = /^compatibility_date\s*=\s*"([\d-]+)"/m.exec(TOML)![1];
const flags = /^compatibility_flags\s*=\s*\[([^\]]*)\]/m.exec(TOML)![1];
const allowsError = (date >= '2026-12-22' && !flags.includes('"no_fetch_redirect_error"')) || flags.includes('"fetch_redirect_error"');

const db = migratedDatabase();
after(() => { db.close(); removeMigratedDatabases(); });
db.exec(`INSERT INTO users(id,name,email,role,is_active,founder_id) VALUES (66,'Hq','hq@example.test','admin',1,NULL),(1,'Synthetic founder','one@example.test','founder',1,11);
  INSERT INTO super_admins(user_id) VALUES (66);
  INSERT INTO projects (id, uid, name, founder_id) VALUES (10, 'p10', 'Synthetic venture', 11);
  INSERT INTO search_console_selections (project_id, user_id, site_url, property_kind, permission_level) VALUES (10, 1, 'sc-domain:example.test', 'domain', 'siteOwner');
  INSERT INTO user_sessions(jti,user_id,factor,created_at,last_step_up_at) VALUES ('synthetic-jti',66,'totp',datetime('now'),datetime('now'));`);
const JWT = 'synthetic-signing-key'.repeat(3);

/** The deployed runtime's rule for the option, over a provider that gives `answer`. */
function workersFetch(answer: (url: string) => Response) {
  const sent: string[] = [];
  const fetcher = (async (input: any, init: any = {}) => {
    const mode = init.redirect ?? 'follow';
    if (mode !== 'follow' && mode !== 'manual' && !(mode === 'error' && allowsError)) throw new TypeError('Invalid redirect value');
    sent.push(String(input));
    const res = answer(String(input));
    if (res.status >= 300 && res.status < 400 && mode === 'follow') { sent.push(res.headers.get('location')!); return answer('followed'); }
    if (res.status >= 300 && res.status < 400 && mode === 'error') throw new TypeError('redirect refused');
    return res;
  }) as unknown as typeof fetch;
  return { sent, fetcher };
}
async function withGlobal<T>(fetcher: typeof fetch, run: () => Promise<T>): Promise<T> {
  const real = globalThis.fetch;
  globalThis.fetch = fetcher;
  try { return await run(); } finally { globalThis.fetch = real; }
}

const APP = { id: 'client-x', secret: 'synthetic-secret' };
const TOKENS = { access_token: 'synthetic-access', refresh_token: 'synthetic-refresh', expires_in: 3600, scope: 'synthetic-scope' };
const ok = (url: string): Response => {
  if (url.endsWith('/token')) return Response.json(TOKENS);
  if (url.endsWith('/revoke')) return new Response('{}');
  if (url.endsWith('/sites')) return Response.json({ siteEntry: [{ siteUrl: 'sc-domain:example.test', permissionLevel: 'siteOwner' }] });
  if (url.includes('searchAnalytics')) return Response.json({ rows: [] });
  if (url.includes('/webmasters/v3/sites/')) return Response.json({ siteUrl: 'sc-domain:example.test', permissionLevel: 'siteOwner' });
  if (url.includes('api.cloudflare.com')) return Response.json({ success: true, result: { deployments: [] } });
  return Response.json({ accepted: true });
};
const env = (extra = {}) => ({ JWT_SECRET: JWT, ENVIRONMENT: 'development', DB: d1Over(db), ...extra }) as any;

/** Every call this part covers: it resolves only when the provider's answer was read. */
const CALLS: Record<string, (f: typeof fetch) => Promise<unknown>> = {
  'code exchange': (f) => withGlobal(f, () => exchangeSearchConsoleCode(APP, 'synthetic-code', 'https://app.example.test/cb')),
  'token refresh': (f) => withGlobal(f, () => refreshSearchConsoleToken(APP, 'synthetic-refresh')),
  revoke: (f) => withGlobal(f, () => revokeSearchConsoleToken('synthetic-access')),
  'property list': (f) => withGlobal(f, () => listSearchConsoleSites('synthetic-access')),
  sync: (f) => syncSearchConsole(env(), { id: 1, role: 'founder', founder_id: 11 } as any, 10,
    { fetcher: f, accessToken: async () => 'synthetic-access', now: () => new Date('2026-11-15T20:00:00Z'), sleep: async () => {}, limits: { initialWeeks: 1, chunkWeeks: 1 } } as any)
    .then((r: any) => { if (r.status !== 'ok') throw new Error(`sync ${r.status} ${r.error_code}`); return r; }),
  'Cloudflare deployments': (f) => cfReadApi('a'.repeat(32), 'synthetic-token', f)('/workers/scripts/studioos/deployments', { page: 1 }),
  'archive check': async (f) => {
    const app = new Hono<any>();
    app.route('/canary', archiveCanary);
    const jwt = await new SignJWT({ user_id: 66 }).setProtectedHeader({ alg: 'HS256' }).setJti('synthetic-jti').setIssuedAt().setExpirationTime('5m').sign(new TextEncoder().encode(JWT));
    const r = await app.request('https://unit.test/canary', { method: 'POST', headers: { Authorization: `Bearer ${jwt}` } },
      env({ ARCHIVE_CANARY_ENABLED: 'on', ARCHIVE_PRODUCER_SECRET: 's'.repeat(40), ARCHIVE_OBSERVER: { fetch: f } }));
    if (r.status !== 200) throw new Error(`canary ${r.status} ${await r.text()}`);
  },
};

for (const [name, call] of Object.entries(CALLS)) {
  test(`${name}: it is sent and read; a redirect is refused and never followed`, async () => {
    // Mutation checked: `redirect: 'error'` put back → never sent; the option removed → the redirect is followed.
    const w = workersFetch(ok);
    await call(w.fetcher);
    assert.ok(w.sent.length > 0, 'the runtime refused the request before sending it');
    for (const status of [302, 307]) {
      const r = workersFetch(() => new Response(null, { status, headers: { location: 'https://elsewhere.example.test/private-path' } }));
      await assert.rejects(() => call(r.fetcher), (e: any) => !/private-path/.test(String(e?.message)));
      assert.equal(r.sent.length, 1, `${status}: a credential followed a redirect, or the call was tried again`);
    }
  });
}
