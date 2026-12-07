/** D9206: a stable empty DOM must not end the real route renderer's wait early. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { settleRailRender } from './_airailRender.mjs';

test('rail rendering waits for readiness and settles promptly once ready', async () => {
  let ticks = 0;
  await settleRailRender(() => ({ signature: 'stable', pending: 0, fallback: false, ready: ticks >= 7 }), async () => { ticks++; });
  assert.ok(ticks >= 7, 'stable placeholders must not settle before the rail or standalone page is ready');
  ticks = 0;
  await settleRailRender(() => ({ signature: 'stable', pending: 0, fallback: false, ready: true }), async () => { ticks++; });
  assert.ok(ticks < 20, 'a ready page settles without exhausting the wait budget');
});
