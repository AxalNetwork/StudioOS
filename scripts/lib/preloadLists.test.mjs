/** D11052 (#11052): a page's preload list names a script the entry already loaded once per file, then never again. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { shorterPreloadLists } from './preloadLists.mjs';

const chunk = (fileName, imports = [], extra = {}) => ({ type: 'chunk', fileName, imports, dynamicImports: [], isEntry: false, ...extra });
const bundle = Object.fromEntries([
  chunk('assets/index.js', ['assets/vendor.js'], { isEntry: true, dynamicImports: ['assets/page.js'] }),
  chunk('assets/vendor.js', ['assets/runtime.js']), chunk('assets/runtime.js', ['assets/vendor.js']),
  chunk('assets/page.js', ['assets/vendor.js', 'assets/shared.js']), chunk('assets/shared.js'),
  { type: 'asset', fileName: 'assets/index.css' },
].map((c) => [c.fileName, c]));
const built = () => { const lists = shorterPreloadLists(); lists.plugin.generateBundle({}, bundle); return lists; };
const page = ['assets/page.js', 'assets/vendor.js', 'assets/runtime.js', 'assets/shared.js'];
const from = (hostId, hostType = 'js') => ({ hostId, hostType });

test('a script the entry loads, directly or through another, is named once per file and then left out', () => {
  const { resolveDependencies: list } = built();
  assert.deepEqual(list('assets/page.js', page, from('assets/index.js')), page);
  assert.deepEqual(list('assets/page.js', page, from('assets/index.js')), ['assets/page.js', 'assets/shared.js']);
  assert.deepEqual(list('assets/page.js', page, from('assets/page.js')), page, 'another file keeps its own first naming');
});

test('the preloads in index.html are never shortened', () => {
  const { resolveDependencies: list } = built();
  for (let i = 0; i < 2; i += 1) assert.deepEqual(list('assets/index.js', page, from('index.html', 'html')), page);
});

test('a second build starts again', () => {
  const lists = built();
  lists.resolveDependencies('assets/page.js', page, from('assets/index.js'));
  lists.plugin.generateBundle({}, { 'assets/index.js': chunk('assets/index.js', ['assets/shared.js'], { isEntry: true }) });
  assert.deepEqual(lists.resolveDependencies('assets/page.js', page, from('assets/index.js')), page);
  assert.deepEqual(lists.resolveDependencies('assets/page.js', page, from('assets/index.js')), ['assets/page.js', 'assets/vendor.js', 'assets/runtime.js']);
  lists.plugin.generateBundle({}, bundle);
  assert.deepEqual(lists.resolveDependencies('assets/page.js', page, from('assets/index.js')), page, 'the first build named these; this one has not');
});

test('only a file that holds lists gets a new name', () => {
  const { plugin } = shorterPreloadLists();
  assert.equal(typeof plugin.augmentChunkHash(bundle['assets/index.js']), 'string');
  assert.equal(plugin.augmentChunkHash(bundle['assets/shared.js']), undefined);
});
