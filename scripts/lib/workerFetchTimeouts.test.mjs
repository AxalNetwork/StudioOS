// D9173: distinguish global HTTP transports from service bindings and local callbacks.
import assert from 'node:assert/strict';
import test from 'node:test';
import { checkSource } from '../check-worker-fetch-timeouts.mjs';

test('unbounded global calls and aliases are reported', () => {
  for (const source of [
    'fetch(url)', 'globalThis.fetch(url)', "self['fetch'](url)", 'const alias = fetch',
    'const {fetch: transport} = globalThis', 'fetch(url, {signal: undefined})',
  ]) assert.equal(checkSource(source).length, 1, source);
});

test('explicit signals, bindings and local callbacks are accepted', () => {
  for (const source of [
    'fetch(url, {signal})', 'env.ASSETS.fetch(url)', 'function local(fetch) { return fetch(url) }',
  ]) assert.deepEqual(checkSource(source), [], source);
});
