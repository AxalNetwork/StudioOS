// D10227: the one list of directly run node:test suites. The selector (`select-tests.mjs` testFiles()) and the
// tracer (`ci/merge-test-deps.mjs` EXPECTED) both read it, so a suite added to `test:drift` is in both or neither.
//
// The list is derived from package.json: every `npm run <script>` step of `test:drift` whose command runs
// `node … --test <globs>`. Only the globs between ` --test ` and the next ` && ` are suite files.
import { readFileSync, globSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

export function packageScripts() {
  return JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8')).scripts;
}

/** The `npm run` steps of `test:drift` that run node:test files directly, in drift order. */
export function driftSuites(scripts = packageScripts()) {
  const drift = scripts['test:drift'];
  if (typeof drift !== 'string') throw new Error('package.json has no test:drift script');
  const steps = [...drift.matchAll(/npm run ([\w:.-]+)/g)].map((m) => m[1]);
  return steps.filter((name) => typeof scripts[name] === 'string' && scripts[name].includes(' --test '));
}

/** The file globs those steps pass to `--test`, quotes removed. */
export function suiteGlobs(scripts = packageScripts()) {
  return [...new Set(driftSuites(scripts).flatMap((name) => {
    const cmd = scripts[name];
    const part = cmd.slice(cmd.indexOf(' --test ') + 8).split(' && ')[0];
    return (part.match(/'[^']*'|"[^"]*"|\S+/g) || []).map((p) => p.replace(/^['"]|['"]$/g, ''));
  }))];
}

/** Every test file those globs match, sorted, relative to the repository root. */
export function suiteFiles(scripts = packageScripts(), cwd = root) {
  return [...new Set(globSync(suiteGlobs(scripts), { cwd }))].sort();
}
