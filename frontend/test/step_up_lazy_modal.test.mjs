/**
 * The step-up prompt still opens when the lazy modal's listener mounts after
 * the 403. `request()` used to treat a missed `ack` as "no modal" and cancel
 * at once, so a grant on HQ Network access stayed on the review sheet.
 *
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/step_up_lazy_modal.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { request } from '../src/lib/api.js';

globalThis.localStorage ??= { getItem: () => null, setItem: () => {}, removeItem: () => {} };
globalThis.document ??= { cookie: '' };

const json = (body, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: { 'content-type': 'application/json' },
});

async function withWindow(win, fn) {
  const had = Object.prototype.hasOwnProperty.call(globalThis, 'window');
  const prior = globalThis.window;
  globalThis.window = win;
  try { return await fn(); }
  finally {
    if (had) globalThis.window = prior;
    else delete globalThis.window;
  }
}

test('a step-up listener that mounts after the 403 still answers, and the write is sent again', async () => {
  const calls = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    const path = new URL(String(url), 'http://x').pathname;
    calls.push(path);
    if (path.endsWith('/intro-requests/operator/grants/102') && calls.filter((p) => p.endsWith('/grants/102')).length === 1) {
      return json({ code: 'step_up_required', error: 'Step-up required', ttl_minutes: 15 }, 403);
    }
    return json({ ok: true });
  };
  const listeners = [];
  const win = {
    location: { hostname: 'localhost', pathname: '/hq/network/access' },
    setInterval: (...args) => setInterval(...args),
    clearInterval: (id) => clearInterval(id),
    dispatchEvent(ev) {
      for (const fn of listeners) fn(ev);
      return true;
    },
  };
  const mount = setTimeout(() => {
    listeners.push((ev) => {
      if (ev.type !== 'studioos:step_up_required') return;
      ev.detail.ack = true;
      ev.detail.done(true);
    });
  }, 40);
  try {
    const body = await withWindow(win, () => request('/intro-requests/operator/grants/102', { method: 'POST', body: '{}' }));
    assert.deepEqual(body, { ok: true });
    assert.equal(calls.filter((p) => p.endsWith('/grants/102')).length, 2, 'the write was not retried after the late prompt');
  } finally {
    clearTimeout(mount);
    globalThis.fetch = realFetch;
  }
});

test('after a missed prompt a later write still asks, once a listener is mounted', async () => {
  const calls = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    const path = new URL(String(url), 'http://x').pathname;
    calls.push(path);
    const n = calls.filter((p) => p.endsWith('/grants/102')).length;
    if (path.endsWith('/intro-requests/operator/grants/102') && n !== 3) {
      return json({ code: 'step_up_required', error: 'Step-up required', ttl_minutes: 15 }, 403);
    }
    return json({ ok: true });
  };
  const listeners = [];
  const win = {
    location: { hostname: 'localhost', pathname: '/hq/network/access' },
    setInterval: (...args) => setInterval(...args),
    clearInterval: (id) => clearInterval(id),
    dispatchEvent(ev) {
      for (const fn of listeners) fn(ev);
      return true;
    },
  };
  try {
    const first = await withWindow(win, () => request('/intro-requests/operator/grants/102', { method: 'POST', body: '{}' }).then(
      () => assert.fail('a missed prompt was answered as a success'),
      (e) => e,
    ));
    assert.equal(first.status, 403);
    assert.equal(first.code, 'step_up_required');
    assert.equal(calls.filter((p) => p.endsWith('/grants/102')).length, 1, 'a missed prompt retried the first write');
    listeners.push((ev) => {
      if (ev.type !== 'studioos:step_up_required') return;
      ev.detail.ack = true;
      ev.detail.done(true);
    });
    const body = await withWindow(win, () => request('/intro-requests/operator/grants/102', { method: 'POST', body: '{}' }));
    assert.deepEqual(body, { ok: true });
    assert.equal(calls.filter((p) => p.endsWith('/grants/102')).length, 3, 'the later write never asked again after the missed prompt');
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('with no listener at all the original step-up refusal is still what the caller receives', async () => {
  let fetches = 0;
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => {
    fetches += 1;
    return json({ code: 'step_up_required', error: 'Step-up required', message: 'Confirm it is you.' }, 403);
  };
  const win = {
    location: { hostname: 'localhost', pathname: '/hq/network/access' },
    setInterval: (...args) => setInterval(...args),
    clearInterval: (id) => clearInterval(id),
    dispatchEvent() { return true; },
  };
  try {
    const err = await withWindow(win, () => request('/intro-requests/operator/grants/102', { method: 'POST', body: '{}' }).then(
      () => assert.fail('a step-up refusal was answered as a success'),
      (e) => e,
    ));
    assert.equal(err.status, 403);
    assert.equal(err.code, 'step_up_required');
    assert.equal(fetches, 1, 'a missing prompt retried the write');
  } finally {
    globalThis.fetch = realFetch;
  }
});
