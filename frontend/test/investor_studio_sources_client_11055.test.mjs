// D11055 (#11055): the client of the Investor Studio's combined read. Each line reaches the page as it arrives, a
// refusal is the error `request()` gives (message, status, code) and a plan's refusal still opens the plan window.
import test from 'node:test';
import assert from 'node:assert/strict';
import { h, mountForm } from './_form_d695.mjs';
import { investorStudioSourcesApi } from '../src/lib/api/investorStudioSources.js';

const text = new TextEncoder();
const page = () => mountForm(h('div'));
const streamed = (chunks, init) => new Response(new ReadableStream({ start(c) { chunks.forEach((x) => c.enqueue(text.encode(x))); c.close(); } }), init);
async function reading(t, responses) {
  const asked = [];
  const previous = globalThis.fetch;
  globalThis.fetch = async (url, options) => { asked.push({ url, options }); return responses[asked.length - 1](); };
  t.after(() => { globalThis.fetch = previous; });
  const got = [];
  const run = () => investorStudioSourcesApi.read((source, error, value) => got.push([source, error && { message: error.message, status: error.status, code: error.code }, value]));
  return { asked, got, run };
}

test('each line is one answer, however the bytes are cut', async (t) => {
  const m = await page(); t.after(() => m.unmount());
  const whole = '{"source":"inbox","status":200,"body":{"count":2}}\n{"source":"booklet","status":404,"body":{"error":"not_found","message":"No booklet yet"}}\n';
  const r = await reading(t, [() => streamed([whole.slice(0, 20), whole.slice(20, 61), whole.slice(61)])]);
  await r.run();
  assert.equal(r.asked.length, 1);
  assert.equal(r.asked[0].url, '/api/investor-studio/sources');
  assert.equal(r.asked[0].options.credentials, 'include');
  assert.deepEqual(r.got, [['inbox', null, { count: 2 }], ['booklet', { message: 'No booklet yet', status: 404, code: 'not_found' }, undefined]]);
});

test('a plan\'s refusal opens the plan window once, as an automatic one', async (t) => {
  const m = await page(); t.after(() => m.unmount());
  const seen = [];
  const previous = globalThis.window;
  globalThis.window = { ...(previous || {}) };
  window.dispatchEvent = (e) => { if (e.type === 'studioos:tier_required') seen.push(e.detail); return true; };
  t.after(() => { globalThis.window = previous; });
  const r = await reading(t, [() => streamed(['{"source":"deals","status":402,"body":{"error":"tier_required","required":"professional","message":"Needs Professional"}}\n{"source":"inbox","status":500,"body":{"required":"no"}}\n'])]);
  await r.run();
  assert.deepEqual(seen, [{ required: 'professional', message: 'Needs Professional', source: 'auto' }]);
  assert.equal(r.got[0][1].status, 402);
});

test('a refused request throws its status; a short rate limit is waited for once', async (t) => {
  const m = await page(); t.after(() => m.unmount());
  const refused = await reading(t, [() => Response.json({ error: 'Unauthorized' }, { status: 401 })]);
  await assert.rejects(refused.run(), (e) => e.status === 401);
  const limited = () => Response.json({ error: 'rate_limited' }, { status: 429, headers: { 'Retry-After': '0' } });
  const once = await reading(t, [limited, () => streamed(['{"source":"inbox","status":200,"body":{"count":0}}\n'])]);
  await once.run();
  assert.equal(once.asked.length, 2);
  assert.deepEqual(once.got, [['inbox', null, { count: 0 }]]);
  const twice = await reading(t, [limited, limited]);
  await assert.rejects(twice.run(), (e) => e.status === 429);
  assert.equal(twice.asked.length, 2, 'never a third time');
  const long = await reading(t, [() => Response.json({}, { status: 429, headers: { 'Retry-After': '60' } })]);
  await assert.rejects(long.run(), (e) => e.status === 429);
  assert.equal(long.asked.length, 1, 'a long wait is left to Try again');
});
