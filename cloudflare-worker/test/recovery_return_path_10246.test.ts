/**
 * D10246 (#10246): the Account recovery email link keeps the page the person
 * started from, when it is a local path, so the recovery page can return them
 * there (owner answer B). Anything else is dropped and the link is the one it
 * was before. Gmail is stubbed at fetch; no email leaves.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/recovery_return_path_10246.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import recover, { recoveryReturnPath } from '../src/routes/auth_recover.ts';
import { d1Over } from './_d1_sqlite.mjs';
import { loadSchema } from './_schema_once.mjs';

let mail: string[] = [];
const realFetch = globalThis.fetch;
const realError = console.error, realLog = console.log, realWarn = console.warn;
globalThis.fetch = (async (input: any, init?: any) => {
  let host = '';
  try { host = new URL(String(input?.url ?? input)).hostname; } catch { /* not a URL */ }
  if (host === 'oauth2.googleapis.com') return new Response(JSON.stringify({ access_token: 'stub-access' }), { status: 200 });
  if (host === 'gmail.googleapis.com') {
    const raw = Buffer.from(String(JSON.parse(String(init?.body ?? '{}')).raw).replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
    const parts = [...raw.matchAll(/Content-Transfer-Encoding: base64\r?\n\r?\n([A-Za-z0-9+/=\r\n]+)/g)]
      .map((m) => Buffer.from(m[1].replace(/\s+/g, ''), 'base64').toString('utf8'));
    mail.push(parts.join('\n') + '\n' + raw);
    return new Response(JSON.stringify({ id: `gm-${mail.length}` }), { status: 200 });
  }
  throw new Error(`unexpected request to ${host || 'a non-URL'}`);
}) as typeof fetch;
console.error = console.log = console.warn = () => {};
test.after(() => { globalThis.fetch = realFetch; console.error = realError; console.log = realLog; console.warn = realWarn; });
test.beforeEach(() => { mail = []; });

const GMAIL = { GMAIL_CLIENT_ID: 'test-client', GMAIL_CLIENT_SECRET: 'test-secret-not-real', GMAIL_REFRESH_TOKEN: 'test-refresh-not-real' };
function kv() {
  const m = new Map<string, string>();
  return { get: async (k: string) => m.get(k) ?? null, put: async (k: string, v: string) => { m.set(k, v); }, delete: async (k: string) => { m.delete(k); } };
}
function envOf() {
  const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: false, enableDoubleQuotedStringLiterals: true });
  loadSchema(db);
  db.prepare('INSERT INTO users (id, role, name, email, is_active, email_verified) VALUES (?, ?, ?, ?, 1, 1)')
    .run(10246, 'founder', 'Robin Holder', 'holder@example.test');
  return { APP_URL: 'https://axal.vc', PUBLIC_BASE_URL: 'https://axal.vc', ENVIRONMENT: 'development', JWT_SECRET: 'unit-test-jwt-secret-10246-0123456789abcdef', DB: d1Over(db), RATE_LIMITS: kv(), ...GMAIL } as any;
}
/** The link in the one email that carries it, read the way a mail client reads it (an HTML `&amp;` is `&`). */
async function linkFor(body: Record<string, unknown>): Promise<URL> {
  const res = await recover.request('/email/start', {
    method: 'POST', headers: { 'content-type': 'application/json', 'cf-connecting-ip': '203.0.113.46' },
    body: JSON.stringify({ email: 'holder@example.test', ...body }),
  }, envOf());
  assert.equal(res.status, 200);
  // The link email, and the "recovery started" notice to every channel, which carries no link.
  const RE = /https:\/\/axal\.vc\/auth\/recover\/email\?[^\s"<>]+/;
  const withLink = mail.filter((t) => RE.test(t));
  assert.equal(withLink.length, 1, 'one email carries the recovery link');
  const m = RE.exec(withLink[0])!;
  return new URL(m[0].replace(/&amp;/g, '&'));
}

// The same table as `frontend/test/recovery_return_path_10246.test.mjs` gives the page's `sanitizeNextPath`.
test('recoveryReturnPath keeps a local path and drops everything else', () => {
  for (const ok of ['/grow/update', '/grow/update?project_id=8537', '/account#security', '/a', '/' + 'x'.repeat(199)]) {
    assert.equal(recoveryReturnPath(ok), ok, ok);
  }
  for (const bad of [
    undefined, null, 42, ['/grow'], '', 'grow/update', 'https://example.com/x', '//example.com/x', '/\\example.com/x',
    '/\texample.com', '/\nx', '/x\u0000', '/x\u007f', '/' + 'x'.repeat(200),
  ]) {
    assert.equal(recoveryReturnPath(bad), null, JSON.stringify(bad));
  }
});

test('the recovery link carries a kept local `next` after its token and ticket', async () => {
  // Its own `&` and `#` stay inside `next` (encoded), never split the link's query or become its fragment.
  const kept = '/grow/update?project_id=8537&step=2#draft';
  const url = await linkFor({ next: kept });
  assert.equal(url.pathname, '/auth/recover/email');
  assert.equal(url.hash, '');
  assert.deepEqual([...url.searchParams.keys()], ['token', 'ticket', 'next']);
  assert.equal(url.searchParams.get('next'), kept);
  // The link shape every earlier reader matches (D8536 part 3) still holds.
  assert.match(url.href, /\/auth\/recover\/email\?token=[A-Za-z0-9_-]+&ticket=\d+&next=/);
});

test('the recovery link drops a `next` that is not a local path, and is the link it was before', async () => {
  for (const next of [undefined, 'https://example.com/x', '//example.com/x', '/\\example.com/x', '/\tx', 7]) {
    mail = [];
    const url = await linkFor(next === undefined ? {} : { next });
    assert.deepEqual([...url.searchParams.keys()], ['token', 'ticket'], JSON.stringify(next));
  }
});
