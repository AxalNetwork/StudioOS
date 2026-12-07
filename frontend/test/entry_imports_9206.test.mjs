/** D9206 (#9206): App's eager imports contain shell/auth helpers, not page models. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseSync } from 'rolldown/utils';

test('App statically imports all auth pages and no connector, narrative or HQ page model', () => {
  const code = readFileSync(new URL('../src/App.jsx', import.meta.url), 'utf8');
  const imports = parseSync('App.jsx', code).program.body.filter(n => n.type === 'ImportDeclaration').map(n => n.source.value);
  assert.deepEqual(imports.filter(path => /(?:connectorsModel|narrativeModel|platformOverviewModel)(?:\.js)?$/.test(path)), []);
  for (const page of ['LoginPage', 'RegisterPage', 'RecoverPage']) {
    assert.ok(imports.some(path => path.endsWith(`/${page}`) || path.endsWith(`/${page}.jsx`)), `${page} must remain eager`);
  }
});
