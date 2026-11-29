/**
 * D7014 (#7014): `newsletterApi.freshLink` posts `{ email, turnstileToken, hp }`
 * to the Worker's `POST /api/newsletter/fresh-link`
 * (`cloudflare-worker/src/routes/newsletter_fresh_link.ts`), and nothing else.
 *
 * Run with:
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/newsletter_fresh_link_7014.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';

const store = new Map();
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k), clear: () => store.clear(),
};
const { newsletterApi } = await import('../src/lib/api/newsletter.js');

test('freshLink posts the address, the challenge and the honeypot to the fresh-link route', async () => {
  const seen = [];
  const orig = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    seen.push([init.method || 'GET', String(url).replace(/^.*?\/api\//, '/api/'), init.body ?? null]);
    return new Response(JSON.stringify({ ok: true, message: 'm' }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  try {
    const answer = await newsletterApi.freshLink({ email: 'a@example.test', turnstileToken: 'tt' });
    assert.deepEqual(answer, { ok: true, message: 'm' });
    await newsletterApi.freshLink({ email: 'b@example.test', turnstileToken: 'tt', hp: 'x' });
  } finally { globalThis.fetch = orig; }
  assert.deepEqual(seen, [
    ['POST', '/api/newsletter/fresh-link', JSON.stringify({ email: 'a@example.test', turnstileToken: 'tt', hp: '' })],
    ['POST', '/api/newsletter/fresh-link', JSON.stringify({ email: 'b@example.test', turnstileToken: 'tt', hp: 'x' })],
  ]);
});
