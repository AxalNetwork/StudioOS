// #10280: deck-visual.yml must select the files its harness imports, and stop selecting the
// top-level tests/visual/*.spec.mjs files that only ci.yml's visual jobs run (owner decision A).
// The guard reads the workflow's pull_request paths, every relative import of harness.jsx and of
// the specs the deck config runs, and checks each against GitHub's ordered path-filter rule.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, posix } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const WORKFLOW = '.github/workflows/deck-visual.yml';
const VISUAL = 'frontend/tests/visual';
const read = (path) => readFileSync(join(ROOT, path), 'utf8');

// The pull_request `paths:` list, in order.
export function pullRequestPaths(yaml) {
  const lines = yaml.split('\n');
  const start = lines.findIndex((line, i) => /^\s+paths:\s*$/.test(line) && lines.slice(0, i).some(l => /^\s+pull_request:/.test(l)));
  assert.ok(start > 0, `${WORKFLOW} has no pull_request paths`);
  const out = [];
  for (const line of lines.slice(start + 1)) {
    if (/^\s*#/.test(line)) continue;
    const m = line.match(/^\s+-\s+['"]?([^'"]+?)['"]?\s*$/);
    if (!m) break;
    out.push(m[1]);
  }
  return out;
}

// One path segment against one glob segment: `*` is any run of characters, `?` one character,
// everything else literal. Compared directly, never compiled to a RegExp (GOTCHAS.md:
// detect-non-literal-regexp gets fixed, not suppressed).
function segmentMatches(glob, name, g = 0, n = 0) {
  if (g === glob.length) return n === name.length;
  if (glob[g] === '*') {
    for (let k = n; k <= name.length; k++) if (segmentMatches(glob, name, g + 1, k)) return true;
    return false;
  }
  if (n === name.length) return false;
  return (glob[g] === '?' || glob[g] === name[n]) && segmentMatches(glob, name, g + 1, n + 1);
}

// GitHub's filter glob, segment by segment: a `**` segment spans zero or more folders, while
// `*` and `?` stay inside one segment.
export function globMatches(glob, file) {
  const gs = glob.split('/');
  const fs = file.split('/');
  const walk = (g, f) => {
    if (g === gs.length) return f === fs.length;
    if (gs[g] === '**') {
      for (let k = f; k <= fs.length; k++) if (walk(g + 1, k)) return true;
      return false;
    }
    return f < fs.length && segmentMatches(gs[g], fs[f]) && walk(g + 1, f + 1);
  };
  return walk(0, 0);
}

// A file is selected by the last pattern that matches it: a later `!pattern` drops an earlier match.
export function fileSelected(file, patterns) {
  let selected = false;
  for (const pattern of patterns) {
    const negated = pattern.startsWith('!');
    if (globMatches(negated ? pattern.slice(1) : pattern, file)) selected = !negated;
  }
  return selected;
}

// A pull request runs the workflow when any changed file is selected.
export const runSelected = (files, patterns) => files.some(file => fileSelected(file, patterns));

// Repository paths of a source file's relative imports (`import x from './y'` and `import './y'`).
export function relativeImports(source, fromFile) {
  const specs = [...source.matchAll(/^\s*import\s+(?:[^'"]*?\s+from\s+)?['"](\.{1,2}\/[^'"]+)['"]/gm)].map(m => m[1]);
  return specs.map(spec => posix.normalize(posix.join(posix.dirname(fromFile), spec)));
}

export const unmatchedImports = (source, fromFile, patterns) =>
  relativeImports(source, fromFile).filter(file => !fileSelected(file, patterns));

// The specs frontend/playwright.visual.config.js runs: its testMatch under its testDir. The config's
// testMatch is pinned to this literal, so a change there fails here instead of being compiled.
const DECK_TEST_MATCH = /.*\.visual\.spec\.js$/;
function deckSpecs() {
  const config = read('frontend/playwright.visual.config.js');
  const testDir = config.match(/testDir:\s*'([^']+)'/)[1];
  assert.equal(config.match(/testMatch:\s*(\/.+\/),/)[1], String(DECK_TEST_MATCH),
    'frontend/playwright.visual.config.js changed its testMatch; update DECK_TEST_MATCH here to the same literal');
  const dir = posix.join('frontend', testDir);
  const walk = (d) => readdirSync(join(ROOT, d), { withFileTypes: true })
    .flatMap(e => e.isDirectory() ? walk(posix.join(d, e.name)) : [posix.join(d, e.name)]);
  return walk(dir).filter(file => DECK_TEST_MATCH.test(file));
}

const PATTERNS = pullRequestPaths(read(WORKFLOW));
const HARNESS = `${VISUAL}/harness.jsx`;

test('the path matcher follows GitHub\'s ordered rule, including a later negation', () => {
  const p = ['a/**', '!a/*.mjs', 'a/keep.mjs'];
  assert.equal(fileSelected('a/x.js', p), true);
  assert.equal(fileSelected('a/x.mjs', p), false);
  assert.equal(fileSelected('a/sub/x.mjs', p), true, '`*` does not cross a folder');
  assert.equal(fileSelected('a/keep.mjs', p), true, 'a later positive pattern re-selects');
  assert.equal(fileSelected('b/x.js', p), false);
  assert.equal(fileSelected('a/x.mjs', ['!a/*.mjs', 'a/**']), true, 'order matters');
  assert.equal(fileSelected('frontend/src/index.css', ['frontend/src/index.css']), true);
  assert.equal(fileSelected('frontend/src/indexXcss', ['frontend/src/index.css']), false, 'a dot is literal');
  assert.equal(globMatches('a/**/b.js', 'a/b.js'), true);
  assert.equal(globMatches('a/**/b.js', 'a/x/y/b.js'), true);
  assert.equal(globMatches('a/*', 'a/x/y'), false);
  assert.equal(globMatches('m/*core_systems*', 'm/0042_core_systems.sql'), true);
  assert.equal(globMatches('a/?.js', 'a/xy.js'), false);
  assert.equal(globMatches('a/?.js', 'a/x.js'), true);
});

test('every relative import of the harness and of the deck specs is selected', () => {
  const sources = [HARNESS, ...deckSpecs()];
  assert.ok(sources.includes(`${VISUAL}/deck_editor.visual.spec.js`), sources.join(', '));
  const unmatched = sources.flatMap(file => unmatchedImports(read(file), file, PATTERNS));
  assert.deepEqual(unmatched, [], `${WORKFLOW} does not select these imports:\n${unmatched.join('\n')}`);
  const imports = relativeImports(read(HARNESS), HARNESS);
  assert.ok(imports.length >= 13, `expected the harness's 13 relative imports, found ${imports.length}`);
  // Every resolved import, of the harness and of each deck spec, is a file that exists: a guard that
  // only matched paths would pass on a pattern for a file that was renamed away.
  const missing = sources.flatMap(file => relativeImports(read(file), file).filter(dep => !existsSync(join(ROOT, dep))).map(dep => `${file} -> ${dep}`));
  assert.deepEqual(missing, [], `imports of missing files:\n${missing.join('\n')}`);
});

test('a new relative harness import with no pattern makes the guard fail', () => {
  const source = `${read(HARNESS)}\nimport { newApi } from '../../src/lib/api/notListed10280.js';\n`;
  assert.deepEqual(unmatchedImports(source, HARNESS, PATTERNS), ['frontend/src/lib/api/notListed10280.js']);
  const sideEffect = "import '../../src/styles/notListed10280.css';\n";
  assert.deepEqual(unmatchedImports(sideEffect, HARNESS, PATTERNS), ['frontend/src/styles/notListed10280.css']);
});

test('the deck run\'s own specs, fixtures and baselines stay selected; ci.yml\'s top-level specs do not', () => {
  const kept = [
    ...deckSpecs(),
    `${VISUAL}/harness.jsx`, `${VISUAL}/harness.html`, `${VISUAL}/harnessData.js`, `${VISUAL}/fixture.json`,
    ...readdirSync(join(ROOT, VISUAL, 'fonts')).map(f => `${VISUAL}/fonts/${f}`),
    ...readdirSync(join(ROOT, VISUAL, '__screenshots__')).slice(0, 5).map(f => `${VISUAL}/__screenshots__/${f}`),
    `${VISUAL}/__screenshots__/new-baseline-10280.png`,
    'frontend/playwright.visual.config.js', WORKFLOW,
  ];
  assert.deepEqual(kept.filter(file => !fileSelected(file, PATTERNS)), []);
  const topSpecs = readdirSync(join(ROOT, VISUAL)).filter(f => f.endsWith('.spec.mjs')).map(f => `${VISUAL}/${f}`);
  assert.ok(topSpecs.length > 0);
  assert.deepEqual(topSpecs.filter(file => fileSelected(file, PATTERNS)), []);
  // A file the deck config would run is never one the negation drops.
  assert.deepEqual(deckSpecs().filter(file => file.endsWith('.spec.mjs')), []);
});

test('#10280 acceptance: path-match fixtures for a pull request\'s changed files', () => {
  const cases = [
    [['frontend/tests/visual/research_index_6000.spec.mjs'], false],
    [['frontend/tests/visual/research_index_6000.spec.mjs', 'frontend/tests/visual/billing_settings.spec.mjs'], false],
    [['frontend/tests/visual/deck_editor.visual.spec.js'], true],
    [['frontend/tests/visual/harness.jsx'], true],
    [['frontend/src/lib/api/deckGrid.js'], true],
    [['frontend/src/hooks/useAuthSync.jsx'], true],
    [['frontend/src/lib/api.js'], true],
    [['frontend/tests/visual/research_index_6000.spec.mjs', 'frontend/src/pages/raise/pitch/PitchEditor.jsx'], true],
    [['frontend/tests/visual/nested/thing.spec.mjs'], true],
    [['frontend/src/lib/api/notDeck.js'], false],
    [['frontend/src/pages/raise/Other.jsx'], false],
  ];
  for (const [files, expected] of cases) assert.equal(runSelected(files, PATTERNS), expected, files.join(' + '));
});

test('the guard reads the real workflow: the negation follows the folder pattern', () => {
  const folder = PATTERNS.indexOf('frontend/tests/visual/**');
  const negation = PATTERNS.indexOf('!frontend/tests/visual/*.spec.mjs');
  assert.ok(folder >= 0 && negation > folder, PATTERNS.join('\n'));
});
