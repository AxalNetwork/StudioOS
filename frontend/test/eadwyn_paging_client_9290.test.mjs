/**
 * D9290 (#9290): the Eadwyn client pages a conversation with `before=` and carries an ask's run id, so a retried
 * question is a replay. The Worker side is `cloudflare-worker/test/eadwyn_turn_lifecycle_d9290.test.ts`.
 *
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/eadwyn_paging_client_9290.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';

const store = new Map();
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k), clear: () => store.clear(),
};
const { eadwynApi } = await import('../src/lib/api/eadwyn.js');

test('the detail read pages with before= and limit=, and the plain call is unchanged', async () => {
  const seen = [];
  const orig = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    seen.push([init.method || 'GET', String(url).replace(/^.*?\/api\//, '/api/'), init.body ? JSON.parse(init.body) : null]);
    return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
  };
  try {
    await eadwynApi.conversation('c1');
    await eadwynApi.conversation('c1', { before: 451 });
    await eadwynApi.conversation('c1', { before: 451, limit: 100 });
    await eadwynApi.ask('c1', { question: 'Why?', runId: 'run-0123456789abcdef' });
    await eadwynApi.ask('c1', { question: 'Why?' });
  } finally { globalThis.fetch = orig; }
  assert.deepEqual(seen.slice(0, 3).map(([m, p]) => [m, p]), [
    ['GET', '/api/eadwyn/conversations/c1'],
    ['GET', '/api/eadwyn/conversations/c1?before=451'],
    ['GET', '/api/eadwyn/conversations/c1?before=451&limit=100'],
  ]);
  assert.equal(seen[3][2].run_id, 'run-0123456789abcdef', 'the run id was not sent');
  assert.equal('run_id' in seen[4][2], false, 'an ask without a run id sent one');
});
