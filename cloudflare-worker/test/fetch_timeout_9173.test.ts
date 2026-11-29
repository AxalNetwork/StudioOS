// From cloudflare-worker/test/README.md (moved by #6472): D9173 checks a
// stalled transport and caller cancellation.

import assert from 'node:assert/strict';
import test from 'node:test';
import { fetchWithTimeout, providerFetch } from '../src/util/fetchWithTimeout';
import { DeadlineExceeded } from '../src/util/deadline';

test('a stalled provider gets aborted and its caller receives the deadline error', { timeout: 2000 }, async t => {
  let signal: AbortSignal | undefined;
  t.mock.method(globalThis, 'fetch', (_input, init) => {
    signal = init.signal;
    return new Promise(() => {});
  });
  // Node unrefs AbortSignal.timeout's timer. Keep the isolate alive for the deadline.
  const keepAlive = setTimeout(() => {}, 2000);
  try {
    await assert.rejects(fetchWithTimeout('https://provider.invalid', {}, 10),
      error => error instanceof DeadlineExceeded && error.ms === 10);
    assert.equal(signal?.aborted, true);
  } finally {
    clearTimeout(keepAlive);
  }
});

test('a cancelled Request preserves the caller reason', async t => {
  const transport = t.mock.method(globalThis, 'fetch');
  const reason = new Error('cancelled by caller');
  const request = new Request('https://provider.invalid', { signal: AbortSignal.abort(reason) });
  await assert.rejects(fetchWithTimeout(request), error => error === reason);
  assert.equal(transport.mock.callCount(), 0);
});

test('an adapter with its own deadline keeps that signal at the transport', async t => {
  const controller = new AbortController();
  const response = new Response('ok');
  const transport = t.mock.method(globalThis, 'fetch', async (_input, init) => {
    assert.equal(init.signal, controller.signal);
    return response;
  });
  assert.equal(await providerFetch('https://provider.invalid', { signal: controller.signal }), response);
  assert.equal(transport.mock.callCount(), 1);
});
