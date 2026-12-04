/** D9206: the browser splits static API imports without changing client bindings or transport state. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { rolldown } from 'rolldown';
import { apiEntryPlugin } from '../apiEntryPlugin.mjs';

test('static imports omit unused domains; lazy compatibility imports share synchronous helpers and one session', async (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 's30-api-entry-')));
  t.after(() => { delete globalThis.__s30ApiEntryLoads; rmSync(root, { recursive: true, force: true }); });
  const src = join(root, 'frontend/src'); mkdirSync(join(src, 'lib/api'), { recursive: true });
  const put = (name, code) => writeFileSync(join(src, name), code);
  put('lib/api.js', `export * from './apiModules.generated.js';
    globalThis.__s30ApiEntryLoads.push('core'); let company = null;
    export function setActiveCompanyId(value) { company = value; }
    export function request() { return Promise.resolve(company); }
    export const api = { current: () => company };`);
  put('lib/api/alpha.js', `import { request } from '../api.js';
    globalThis.__s30ApiEntryLoads.push('alpha');
    export const alphaApi = { url: () => '/alpha', get: () => request() };`);
  put('lib/api/beta.js', `globalThis.__s30ApiEntryLoads.push('beta'); export const betaApi = { url: () => '/beta' }; export const api = { shadow: true };`);
  put('lib/apiModules.generated.js', `export * from './api/alpha.js'; export * from './api/beta.js';`);
  put('entry.js', `// UTF-16 positions: 🧭 sûreté
    import { api, request, setActiveCompanyId } from './lib/api';
    import { alphaApi as first, alphaApi as café } from './lib/api.js';
    export { first, api, request, setActiveCompanyId, café as unicodeAlias }; export { alphaApi as alias } from './lib/api';
    export const open = () => import('./lazy.js');
    export const openAlpha = () => import('./lib/api').then(({ alphaApi }) => alphaApi);
    export const openRest = () => import('./lib/api').then(({ alphaApi, ...rest }) => ({ alphaApi, rest }));
    export const openUnknown = () => import('./lib/api').then(({ missing }) => missing);`);
  put('lazy.js', `import * as clients from './lib/api.js'; export { clients };`);
  const bundle = await rolldown({ input: join(src, 'entry.js'), plugins: [apiEntryPlugin(root)] });
  t.after(() => bundle.close());
  await bundle.write({ dir: join(root, 'out'), format: 'es', entryFileNames: 'entry.mjs', chunkFileNames: '[name]-[hash].mjs' });
  globalThis.__s30ApiEntryLoads = [];
  const entry = await import(pathToFileURL(join(root, 'out/entry.mjs')).href);
  assert.deepEqual(globalThis.__s30ApiEntryLoads, ['core', 'alpha']);
  assert.equal(entry.first.url(), '/alpha', 'URL helpers remain synchronous');
  assert.equal(entry.alias, entry.first, 're-export aliases retain the actual API object');
  assert.equal(entry.unicodeAlias, entry.first, 'valid Unicode local import aliases preserve the API binding');
  entry.setActiveCompanyId(23);
  assert.equal(await entry.first.get(), 23);
  assert.equal(await entry.openAlpha(), entry.first);
  assert.deepEqual(globalThis.__s30ApiEntryLoads, ['core', 'alpha'], 'a named dynamic consumer does not load unrelated domains');
  const { clients } = await entry.open();
  assert.deepEqual(globalThis.__s30ApiEntryLoads, ['core', 'alpha', 'beta']);
  assert.equal((await entry.openRest()).rest.betaApi, clients.betaApi);
  assert.equal(await entry.openUnknown(), undefined);
  assert.equal(clients.api, entry.api);
  assert.equal(clients.alphaApi, entry.first);
  assert.equal(await clients.request(), 23, 'the compatibility barrel shares the shell transport state');
  const original = entry.first.get;
  entry.first.get = () => 'stubbed';
  assert.equal(clients.alphaApi.get(), 'stubbed', 'existing test/caller method replacement still works');
  entry.first.get = original;
  assert.equal(await entry.request(), 23);
});
