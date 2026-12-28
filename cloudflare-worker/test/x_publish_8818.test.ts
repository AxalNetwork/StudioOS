/**
 * D8818 (#8818, X part 4) — Publish to X, driven through the real publish
 * routes (`routes/publish.ts`, D1319) against a fake X API on `fetch`.
 * Nothing reaches the network; every account and post is synthetic.
 *
 * WHAT IT HOLDS:
 *  1. The place: the connection's own account, "Public · Can be deleted
 *     later", arriving switched off, and only when the sign-in granted
 *     `tweet.write`; a read-only connection offers no place.
 *  2. The preview is the send: the text and X's weighted count, built with no
 *     request; over 280, images, nothing to post or another account keep
 *     Send off.
 *  3. Confirm posts ONCE: one POST /2/tweets with exactly the previewed text
 *     and nothing else; a repeated key posts nothing; the send links the post.
 *  4. Refused before any request: publishing not granted (even with a
 *     destination already on), a tampered envelope, an unreadable token.
 *  5. After the request: X's refusal (401, 403, 429 with its wait) is
 *     `failed`; a 5xx, no answer or no post id is `unknown`, never re-sent.
 *  6. Retract deletes the post at X, once; the target row and the record agree.
 *  7. Held back from #10213 (D8818-p2): a draft changed after its preview posts nothing; the privacy check blocks a
 *     founder and has no override; retract reads the grant as it is now and only takes a post id; a timeout is
 *     `unknown` and a 429 keeps X's wait; only the provider imports `services/x/publish.ts`; the daily cap is the
 *     only limit on posts, and no post touches the monthly X read budget.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/x_publish_8818.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { Hono } from 'hono';
import { SignJWT } from 'jose';
import { migratedDatabase, removeMigratedDatabases } from './_storage_schema.ts';
import { d1Over } from './_d1_sqlite.mjs';
import publishRoutes from '../src/routes/publish.ts';
import '../src/integrations/providers/x.ts';
import { encryptCredentials } from '../src/integrations/secrets.ts';
import { getProviderImpl, CONNECTOR_METADATA, PUBLISHERS } from '../src/integrations/registry.ts';
import { PUBLISH_DAILY_CAP, publishTarget } from '../src/integrations/publishTargets.ts';
import { PUBLISH_MODULES } from '../src/integrations/publishSources.ts';
import { X_AUDIENCE, X_PROBLEMS, X_TEXT_LIMIT, previewPost, publishPost, retractPost } from '../src/services/x/publish.ts';
import { AUTH_ERROR_STATUSES } from '../src/util/authErrors.ts';

test.after(() => removeMigratedDatabases());

const SECRET = 's'.repeat(40); // in-memory test signing seed only
const FOUNDER = 1, COFOUNDER = 2;
const P = 702;
const X_USER = '900000000000000001';
const HANDLE = 'fixture_founder';
const POST_ID = '1860000000000000001';
const WRITE = ['tweet.read', 'users.read', 'offline.access', 'tweet.write', 'media.write'];
const READ = ['tweet.read', 'users.read', 'offline.access'];

const app = new Hono<any>();
app.route('/api/publish', publishRoutes);
app.onError((err, c) => c.json({ error: err.message }, (AUTH_ERROR_STATUSES[err.message] || 500) as any));

type Mode = 'accept' | 'unauthorized' | 'duplicate' | 'rate_limited' | 'server_error' | 'network' | 'timeout' | 'no_id';

/** The fake X API: records every request; `mode` answers the post as X would refuse or fail it. */
function xApi() {
  const s = { mode: 'accept' as Mode, posts: [] as any[], deletes: [] as string[], requests: [] as string[] };
  const fetch = async (input: string, init: RequestInit = {}) => {
    const url = new URL(String(input));
    assert.equal(url.origin, 'https://api.x.com', 'only X is called');
    const method = (init.method || 'GET').toUpperCase();
    s.requests.push(`${method} ${url.pathname}`);
    if (method === 'POST' && url.pathname === '/2/tweets') {
      s.posts.push({ auth: (init.headers as any)?.authorization, body: JSON.parse(String(init.body)) });
      if (s.mode === 'network') throw new TypeError('fetch failed');
      if (s.mode === 'timeout') throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
      if (s.mode === 'unauthorized') return new Response('{}', { status: 401 });
      if (s.mode === 'duplicate') return new Response(JSON.stringify({ detail: 'You are not allowed to create a Tweet with duplicate content.' }), { status: 403 });
      if (s.mode === 'rate_limited') return new Response('{}', { status: 429, headers: { 'retry-after': '120' } });
      if (s.mode === 'server_error') return new Response('{}', { status: 503 });
      if (s.mode === 'no_id') return Response.json({ data: { text: 'x' } });
      return Response.json({ data: { id: POST_ID, text: JSON.parse(String(init.body)).text } }, { status: 201 });
    }
    if (method === 'DELETE' && url.pathname.startsWith('/2/tweets/')) {
      s.deletes.push(url.pathname.split('/').pop()!);
      return Response.json({ data: { deleted: true } });
    }
    return new Response('{}', { status: 404 });
  };
  return { s, fetch };
}

/** The token lease's KV (`refreshLease.ts`), in memory. */
function kv() {
  const m = new Map<string, string>();
  return { get: async (k: string) => m.get(k) ?? null, put: async (k: string, v: string) => { m.set(k, v); }, delete: async (k: string) => { m.delete(k); } };
}

let NEXT_ID = 60; // a fresh integration per fixture, so the client's per-account breaker never carries over
async function fixture(opts: { scopes?: string[] } = {}) {
  const db = migratedDatabase();
  db.exec(`
    INSERT INTO founders(id,name,email) VALUES (101,'F','f@example.invalid'),(202,'C','c@example.invalid');
    INSERT INTO users(id,name,email,role,founder_id,is_active) VALUES
      (1,'Founder','founder@example.invalid','founder',101,1),(2,'Cofounder','co@example.invalid','founder',202,1);
    INSERT INTO company_profiles(id,uid,company_name) VALUES (1,'co-1','Fixture Data');
    INSERT INTO projects(id,uid,name,founder_id,company_id) VALUES (${P},'p-1','Fixture',101,1);
    INSERT INTO user_company_links(uid,company_id,user_id,is_primary_admin) VALUES ('l1',1,1,1),('l2',1,2,0);
  `);
  const env: any = { DB: d1Over(db), RATE_LIMITS: kv(), JWT_SECRET: SECRET, ENVIRONMENT: 'development', KEK_PII: 'fixture-cipher-key-'.repeat(4) };
  const x = xApi();
  const id = NEXT_ID++;
  const uid = `int-x-${id}`;
  const scopes = opts.scopes ?? WRITE;
  const enc = await encryptCredentials(env, uid, { access_token: 'fixture-access', refresh_token: 'fixture-refresh', scope: scopes.join(' '), expires_at: Date.now() + 3_600_000 } as any); // clock-ok: deadline
  db.prepare(`INSERT INTO integrations (id, uid, user_id, provider_key, status, auth_type, credentials_enc, scopes_json, config_json, external_account_id)
    VALUES (?, ?, ?, 'x', 'active', 'oauth2', ?, ?, ?, ?)`)
    .run(id, uid, FOUNDER, enc, JSON.stringify(scopes),
      JSON.stringify({ x_user_id: X_USER, handle: HANDLE, granted_scopes: scopes, publish_on: scopes.includes('tweet.write') }), X_USER);
  db.prepare('INSERT INTO integration_companies (integration_id, company_id, enabled) VALUES (?, 1, 1)').run(id);

  async function call(who: number, method: string, path: string, body?: unknown, extra: Record<string, unknown> = {}) {
    const token = await new SignJWT({ user_id: who, ...extra }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('5m').sign(new TextEncoder().encode(SECRET));
    const real = globalThis.fetch;
    globalThis.fetch = x.fetch as any;
    try {
      const res = await app.request(`https://unit.test${path}`, { method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }, env);
      return { status: res.status, body: await res.json().catch(() => null) as any };
    } finally { globalThis.fetch = real; }
  }
  const setScopes = (next: string[]) => db.prepare('UPDATE integrations SET config_json = ? WHERE id = ?')
    .run(JSON.stringify({ x_user_id: X_USER, handle: HANDLE, granted_scopes: next, publish_on: next.includes('tweet.write') }), id);
  return { db, env, call, x, id, uid, setScopes };
}
type F = Awaited<ReturnType<typeof fixture>>;

async function places(f: F) {
  assert.equal((await f.call(FOUNDER, 'POST', `/api/publish/destinations/refresh/${f.uid}`, { project: P })).status, 200);
  return (await f.call(FOUNDER, 'GET', `/api/publish/destinations?project=${P}`)).body.connections.find((c: any) => c.uid === f.uid)?.destinations ?? [];
}

/** Refresh the place, switch it on, write a draft and preview it. */
async function ready(f: F, text = 'Shipped: bulk CSV import. Looking for a design partner in logistics.') {
  const [dest] = await places(f);
  assert.ok(dest, 'the account is a place');
  assert.equal((await f.call(FOUNDER, 'PUT', `/api/publish/destinations/${dest.uid}?project=${P}`, { enabled: true })).status, 200);
  const draft = (await f.call(FOUNDER, 'POST', '/api/publish/drafts', { project_id: P, module: 'updates', text })).body.draft;
  const preview = (await f.call(FOUNDER, 'POST', `/api/publish/drafts/${draft.uid}/preview`, { destination_uids: [dest.uid] })).body.previews[0];
  return { dest, draft, preview };
}
const confirm = (f: F, draft: any, dest: any, hash: string, key: string) =>
  f.call(FOUNDER, 'POST', `/api/publish/drafts/${draft.uid}/confirm`, { destination_uid: dest.uid, envelope_hash: hash, idempotency_key: key });

const DEST = { external_account_id: X_USER, display_name: `@${HANDLE}`, audience_label: X_AUDIENCE };
const ROW = { id: 1, config_json: JSON.stringify({ x_user_id: X_USER, handle: HANDLE, granted_scopes: WRITE }) };

test('1. the place is the account itself, public, arriving off, and only when publishing was granted', async () => {
  const f = await fixture();
  const dests = await places(f);
  assert.deepEqual(dests.map((d: any) => [d.account, d.external_account_id, d.audience, d.enabled, d.retract]), [[`@${HANDLE}`, X_USER, X_AUDIENCE, false, 'delete']]);
  assert.deepEqual(f.x.s.requests, [], 'listing the place makes no request');

  const r = await fixture({ scopes: READ });
  assert.deepEqual(await places(r), [], 'a read-only sign-in offers no place');
  assert.deepEqual(r.x.s.requests, []);
});

test('2. the preview is what is sent: the text and X\'s count, built with no request; problems keep Send off', async () => {
  const f = await fixture();
  const { preview } = await ready(f, '  Shipped: bulk CSV import.\r\nhttps://example.com/changelog  ');
  assert.equal(preview.sendable, true, JSON.stringify(preview.problems));
  assert.equal(preview.audience, X_AUDIENCE);
  assert.equal(preview.retract, 'delete');
  assert.equal(preview.preview.fields.find((x: any) => x.name === 'text').value, 'Shipped: bulk CSV import.\nhttps://example.com/changelog');
  // X counts a link as 23, whatever its length.
  assert.deepEqual(preview.preview.counts, [{ name: 'characters', used: 26 + 23, limit: X_TEXT_LIMIT }]);
  assert.deepEqual(f.x.s.requests, [], 'a preview makes no request');

  const p = (text: string, more: any = {}) => previewPost(ROW, { text, media_r2_keys: [], alt_texts: [], destination: DEST, ...more }).problems;
  assert.deepEqual(p('  \n '), [X_PROBLEMS.empty]);
  assert.deepEqual(p('a'.repeat(X_TEXT_LIMIT)), [], 'exactly 280 is sendable');
  assert.deepEqual(p('a'.repeat(X_TEXT_LIMIT + 1)), [`${X_TEXT_LIMIT + 1} of ${X_TEXT_LIMIT} characters: shorten the post.`], 'nothing is cut');
  assert.deepEqual(p('一'.repeat(141)), [`282 of ${X_TEXT_LIMIT} characters: shorten the post.`], 'X\'s weighted count, not the string length');
  assert.deepEqual(p('ok', { media_r2_keys: ['r2/a.png'], alt_texts: ['a'] }), [X_PROBLEMS.media]);
  assert.deepEqual(p('ok', { destination: { ...DEST, external_account_id: '900000000000000002' } }), [X_PROBLEMS.not_this_account]);
});

test('3. confirm posts once: exactly the previewed text, nothing else; a repeated key posts nothing', async () => {
  const f = await fixture();
  const { dest, draft, preview } = await ready(f);
  const first = await confirm(f, draft, dest, preview.envelope_hash, 'key-x-00001');
  assert.equal(first.status, 201, JSON.stringify(first.body));
  assert.deepEqual([first.body.send.status, first.body.send.external_post_id, first.body.send.external_url],
    ['sent', POST_ID, `https://x.com/${HANDLE}/status/${POST_ID}`]);
  assert.equal(f.x.s.posts.length, 1, 'one post request');
  assert.deepEqual(f.x.s.posts[0].body, { text: 'Shipped: bulk CSV import. Looking for a design partner in logistics.' }, 'the text only: no reply, no media');
  assert.equal(f.x.s.posts[0].auth, 'Bearer fixture-access');
  const again = await confirm(f, draft, dest, preview.envelope_hash, 'key-x-00001');
  assert.equal(again.body.repeated, true);
  assert.equal(f.x.s.posts.length, 1, 'the same key never posts twice');
  const log = f.db.prepare("SELECT response_summary, external_id, payload_json FROM integration_logs WHERE provider_key = 'x' AND event_type = 'publish'").all() as any[];
  assert.deepEqual(log.map((l) => [l.response_summary, l.external_id, l.payload_json]), [['sent', POST_ID, null]], 'codes only: never the text');
});

test('4. refused before any request: publishing not granted, a tampered envelope, an unreadable token', async () => {
  const f = await fixture();
  const { dest, draft, preview } = await ready(f);
  // The place was on; publishing was later taken away. Nothing is posted.
  f.setScopes(READ);
  const r = await confirm(f, draft, dest, preview.envelope_hash, 'key-x-00002');
  assert.deepEqual([r.body.send?.status, r.body.send?.error_code], ['failed', 'x_publish_not_granted'], JSON.stringify(r.body));
  assert.deepEqual(f.x.s.requests, [], 'X is never called');

  const g = await fixture();
  const input = { text: 'Shipped.', media_r2_keys: [], alt_texts: [], destination: DEST };
  const p = previewPost(ROW, input);
  const token = async () => 'fixture-access';
  const real = globalThis.fetch;
  globalThis.fetch = g.x.fetch as any;
  try {
    for (const envelope of [
      { input: { ...input, text: 'Something else.' }, preview: p },
      { input, preview: { ...p, fields: [{ name: 'text', value: 'Shipped. And more.' }] } },
      { input: { ...input, destination: { ...DEST, external_account_id: '900000000000000002' } }, preview: p },
      { input: { ...input, media_r2_keys: ['r2/a.png'] }, preview: p },
    ]) {
      await assert.rejects(publishPost(ROW, envelope as any, token), (e: any) => e.kind === 'not_created' && ['content_changed', 'preview_problems'].includes(e.code));
    }
    await assert.rejects(publishPost(ROW, { input, preview: p }, async () => { throw new Error('unreadable'); }), (e: any) => e.kind === 'not_created' && e.code === 'unauthorized');
  } finally { globalThis.fetch = real; }
  assert.deepEqual(g.x.s.requests, [], 'refused before any request');

  // Through the route: a token that cannot be read posts nothing and is not an unknown outcome.
  const h = await fixture();
  const ready2 = await ready(h);
  h.db.prepare("UPDATE integrations SET credentials_enc = 'v1.not-a-blob' WHERE id = ?").run(h.id);
  const u = await confirm(h, ready2.draft, ready2.dest, ready2.preview.envelope_hash, 'key-x-00003');
  assert.deepEqual([u.body.send.status, u.body.send.error_code], ['failed', 'unauthorized']);
  assert.deepEqual(h.x.s.requests, []);
});

test('5. after the request: a refusal or a 429 is failed; a 5xx, no answer or no post id is unknown and never re-sent', async () => {
  for (const [mode, status, code] of [
    ['unauthorized', 'failed', 'unauthorized'], ['duplicate', 'failed', 'duplicate'], ['rate_limited', 'failed', 'rate_limited'],
    ['server_error', 'unknown', 'outcome_unknown'], ['network', 'unknown', 'outcome_unknown'], ['timeout', 'unknown', 'outcome_unknown'], ['no_id', 'unknown', 'outcome_unknown'],
  ] as const) {
    const f = await fixture();
    f.x.s.mode = mode;
    const { dest, draft, preview } = await ready(f);
    const r = await confirm(f, draft, dest, preview.envelope_hash, `key-x-${mode}`);
    assert.deepEqual([r.body.send.status, r.body.send.error_code], [status, code], mode);
    assert.equal(r.body.send.retry_after, mode === 'rate_limited' ? '120' : null, `${mode}: only a 429 carries X's wait`);
    if (status === 'unknown') {
      const retry = await f.call(FOUNDER, 'POST', `/api/publish/sends/${r.body.send.uid}/retry`);
      assert.equal(retry.body.error, 'outcome_unknown', `${mode}: an unknown outcome is never sent again`);
    }
    assert.equal(f.x.s.posts.length, 1, `${mode}: one post request`);
  }
});

test('6. retract deletes the post at X once; only the founder\'s confirm posts; the target row and the record agree', async () => {
  const f = await fixture();
  const { dest, draft, preview } = await ready(f);
  // A support session and a co-founder are refused before any request.
  assert.equal((await f.call(FOUNDER, 'POST', `/api/publish/drafts/${draft.uid}/confirm`, { destination_uid: dest.uid, envelope_hash: preview.envelope_hash, idempotency_key: 'key-x-supp1' }, { impersonated_by: 3 })).body.error, 'support_session');
  assert.equal((await f.call(COFOUNDER, 'POST', `/api/publish/drafts/${draft.uid}/confirm`, { destination_uid: dest.uid, envelope_hash: preview.envelope_hash, idempotency_key: 'key-x-co001' })).body.error, 'publish_not_allowed');
  assert.equal(f.x.s.posts.length, 0);

  const sent = (await confirm(f, draft, dest, preview.envelope_hash, 'key-x-00006')).body.send;
  const gone = await f.call(FOUNDER, 'POST', `/api/publish/sends/${sent.uid}/retract`, { reason: 'too early' });
  assert.equal(gone.status, 200, JSON.stringify(gone.body));
  assert.deepEqual(f.x.s.deletes, [POST_ID], 'one delete, of the post it made');

  const target = publishTarget('x')!;
  assert.deepEqual([...target.modules], [...PUBLISH_MODULES], 'all nine places');
  assert.deepEqual([target.retract, target.media_limit, target.text_limit, target.audience, target.verified_on], ['delete', 0, X_TEXT_LIMIT, X_AUDIENCE, null]);
  assert.ok(PUBLISHERS.has('x'));
  assert.deepEqual(CONNECTOR_METADATA.x.publishes, [{ what: 'A post on your X account', target: 'x' }]);
  assert.deepEqual(CONNECTOR_METADATA.x.sends, [], 'a post is never a sends row');
  const impl = getProviderImpl('x')!;
  assert.equal(impl.findPublished, undefined, 'no Check: X is not searched for the post');
});

test('7. a draft changed after its preview posts nothing; a preview of the new text posts it', async () => {
  const f = await fixture();
  const { dest, draft, preview } = await ready(f);
  assert.equal((await f.call(FOUNDER, 'PUT', `/api/publish/drafts/${draft.uid}`, { text: 'Shipped: CSV import, with column mapping.' })).status, 200);
  const stale = await confirm(f, draft, dest, preview.envelope_hash, 'key-x-chg01');
  assert.deepEqual([stale.status, stale.body.error], [409, 'content_changed']);
  assert.deepEqual(f.x.s.requests, [], 'X is never called');
  const next = (await f.call(FOUNDER, 'POST', `/api/publish/drafts/${draft.uid}/preview`, { destination_uids: [dest.uid] })).body.previews[0];
  assert.equal((await confirm(f, draft, dest, next.envelope_hash, 'key-x-chg02')).status, 201);
  assert.deepEqual(f.x.s.posts.map((p) => p.body), [{ text: 'Shipped: CSV import, with column mapping.' }]);
});

test('8. the privacy check blocks the founder too, and nothing in the request overrides it (owner answer 5)', async () => {
  const f = await fixture();
  const { dest, draft, preview } = await ready(f, 'We are hiring. Write to person@example.invalid to apply.');
  assert.deepEqual([preview.sendable, preview.lint.ok, preview.lint.kinds], [false, false, ['email']]);
  const r = await f.call(FOUNDER, 'POST', `/api/publish/drafts/${draft.uid}/confirm`,
    { destination_uid: dest.uid, envelope_hash: preview.envelope_hash, idempotency_key: 'key-x-pii01', override: true, override_lint: true, force: true });
  assert.deepEqual([r.status, r.body.error], [422, 'lint_blocked']);
  assert.deepEqual(f.x.s.requests, [], 'X is never called');
  assert.equal((f.db.prepare('SELECT COUNT(*) AS n FROM publish_sends').get() as any).n, 0, 'no send is recorded');
});

test('9. retract reads the grant as it is now, and takes only a post id', async () => {
  const f = await fixture();
  const { dest, draft, preview } = await ready(f);
  const sent = (await confirm(f, draft, dest, preview.envelope_hash, 'key-x-rtr01')).body.send;
  assert.equal(sent.status, 'sent');
  f.setScopes(READ);
  await f.call(FOUNDER, 'POST', `/api/publish/sends/${sent.uid}/retract`, { reason: 'too early' });
  const kept = f.db.prepare('SELECT status, retract_error FROM publish_sends WHERE uid = ?').get(sent.uid) as any;
  assert.deepEqual([kept.status, kept.retract_error], ['sent', 'x_publish_not_granted'], 'the row stays sent, with why');
  assert.deepEqual(f.x.s.deletes, [], 'no delete without the grant');
  f.setScopes(WRITE);
  assert.equal((await f.call(FOUNDER, 'POST', `/api/publish/sends/${sent.uid}/retract`, { reason: 'too early' })).status, 200);
  assert.deepEqual(f.x.s.deletes, [POST_ID]);

  let tokens = 0;
  const real = globalThis.fetch;
  globalThis.fetch = f.x.fetch as any;
  try {
    for (const bad of ['', '../users/me', `${POST_ID}/x`, `${POST_ID}x`, '1'.repeat(26)]) {
      await assert.rejects(retractPost({ id: f.id }, bad, async () => { tokens += 1; return 'fixture-access'; }),
        (e: any) => e.kind === 'not_created' && e.code === 'not_a_post', bad);
    }
  } finally { globalThis.fetch = real; }
  assert.equal(tokens, 0, 'refused before the token is read');
  assert.deepEqual(f.x.s.deletes, [POST_ID], 'no request for anything that is not a post id');
});

test('10. only the X provider imports services/x/publish.ts: no sync, cron or Eadwyn path reaches it', () => {
  const walk = (dir: URL): URL[] => readdirSync(dir, { withFileTypes: true })
    .flatMap((e) => (e.isDirectory() ? walk(new URL(`${e.name}/`, dir)) : /\.ts$/.test(e.name) ? [new URL(e.name, dir)] : []));
  const root = new URL('../src/', import.meta.url);
  // `x/publish` from anywhere, or `./publish` from beside it.
  const names = (u: URL) => (u.pathname.includes('/services/x/') ? /['"](?:\.\/|[^'"]*\/x\/)publish(?:\.ts)?['"]/ : /['"][^'"]*\/x\/publish(?:\.ts)?['"]/);
  const importers = walk(root).filter((u) => names(u).test(readFileSync(u, 'utf8'))).map((u) => u.pathname.slice(root.pathname.length));
  assert.deepEqual(importers, ['integrations/providers/x.ts']);
});

test('11. owner answer A: the daily cap is the only limit on posts; no post is counted against the X read budget', async () => {
  const f = await fixture();
  const { dest, draft, preview } = await ready(f);
  const usage = () => (f.db.prepare('SELECT COUNT(*) AS n FROM x_founder_usage').get() as any).n;
  assert.equal((await confirm(f, draft, dest, preview.envelope_hash, 'key-x-cap01')).body.send.status, 'sent');
  assert.equal(usage(), 0, 'a post reserves nothing from the monthly reads');
  assert.equal(PUBLISH_DAILY_CAP, 10);
  assert.equal((await f.call(FOUNDER, 'PUT', `/api/publish/destinations/${dest.uid}?project=${P}`, { enabled: true, daily_cap: 1 })).status, 200);
  const second = await confirm(f, draft, dest, preview.envelope_hash, 'key-x-cap02');
  assert.deepEqual([second.status, second.body.error], [429, 'daily_cap_reached']);
  assert.equal(f.x.s.posts.length, 1, 'the founder\'s lower cap holds and X is not called again');
  assert.equal((await f.call(FOUNDER, 'PUT', `/api/publish/destinations/${dest.uid}?project=${P}`, { enabled: true, daily_cap: PUBLISH_DAILY_CAP + 1 })).body.error, 'invalid', 'no cap above ten');
});
