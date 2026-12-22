/**
 * #10717 — a step-up that no prompt could take does not block the next one.
 *
 * `requestStepUp()` in `lib/api.js` shares one prompt between concurrent 403s. With nothing listening it
 * settled before it was stored, so the settled refusal stayed and every later action was refused unasked.
 *
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/step_up_retry_10717.test.mjs
 */
import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';

const EVENT = 'studioos:step_up_required';
const store = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.localStorage ??= store;
globalThis.sessionStorage ??= store;
const { request } = await import('../src/lib/api.js');

let verified; let sent;
beforeEach(() => {
  verified = false; sent = 0;
  globalThis.window = Object.assign(new EventTarget(), {
    location: { pathname: '/hq/network/access', search: '', hash: '' }, localStorage, sessionStorage,
  });
  globalThis.fetch = async () => {
    sent += 1;
    return verified ? Response.json({ ok: true })
      : Response.json({ code: 'step_up_required', error: 'Step-up required' }, { status: 403 });
  };
});

const act = () => request('/synthetic/governed', { method: 'POST', body: '{}' });
const refused = (e) => e.code === 'step_up_required';
function prompt(answer) {
  const asked = [];
  window.addEventListener(EVENT, ({ detail }) => { detail.ack = true; asked.push(detail); answer?.(detail); });
  return asked;
}
const confirm = (detail) => { verified = true; detail.done(true); };

test('after a step-up nobody could take, the next action asks and goes through', async () => {
  await assert.rejects(act(), refused);
  assert.equal(sent, 1, 'a missed prompt surfaces the 403 without a retry');
  const asked = prompt((d) => setTimeout(confirm, 0, d));
  assert.deepEqual(await act(), { ok: true });
  assert.equal(asked.length, 1);
  assert.equal(sent, 3, 'the second action is sent, refused, confirmed and sent once more');
});

test('a prompt answered at once is not kept for the next action either', async () => {
  const asked = prompt((d) => d.done(false));
  await assert.rejects(act(), refused);
  await assert.rejects(act(), refused);
  assert.equal(asked.length, 2);
});

test('two actions refused together still share one prompt', async () => {
  const asked = prompt();
  const both = Promise.all([act(), act()]);
  for (let turn = 0; turn < 50; turn += 1) await new Promise((r) => { setImmediate(r); });
  assert.equal(sent, 2, 'both were refused before the prompt is answered');
  assert.equal(asked.length, 1);
  confirm(asked[0]);
  assert.deepEqual(await both, [{ ok: true }, { ok: true }]);
});
