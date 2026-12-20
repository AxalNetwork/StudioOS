// D10227: the one list of directly run node:test suites. The selector (`select-tests.mjs` testFiles()) and the
// tracer (`ci/merge-test-deps.mjs` EXPECTED) both read it, so a suite added to `test:drift` is in both or neither.
//
// The list is derived from package.json: every step of `test:drift`, and of each script it reaches with
// `npm run <script>`, that runs `node … --test <globs>`. Steps are split on ` && `; only the globs after ` --test `
// in a step are suite files, so a script that runs two `node --test` commands contributes both. A step that names a
// script package.json does not define, or a script that reaches itself, is an error: a silently skipped step would
// drop its suites from both inventories at once, where no comparison between them could see it.
import { readFileSync, globSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

export function packageScripts() {
  return JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8')).scripts;
}

const steps = (cmd) => cmd.split(' && ').map((s) => s.trim()).filter(Boolean);
const npmRun = (step) => /^npm run ([\w:.-]+)(?:\s|$)/.exec(step)?.[1] ?? null;
const globsOf = (step) => {
  const at = step.indexOf(' --test ');
  if (at < 0) return [];
  return (step.slice(at + 8).match(/'[^']*'|"[^"]*"|\S+/g) || []).map((p) => p.replace(/^['"]|['"]$/g, ''));
};

function scriptOf(scripts, name) {
  if (typeof scripts?.[name] !== 'string') throw new Error(`test:drift reaches "npm run ${name}", which package.json does not define`);
  return scripts[name];
}

/** The --test globs of one command, following `npm run` steps into the scripts they name. */
function collect(scripts, cmd, path) {
  return steps(cmd).flatMap((step) => {
    const name = npmRun(step);
    if (!name) return globsOf(step);
    if (path.includes(name)) throw new Error(`package.json script "${name}" reaches itself: ${[...path, name].join(' -> ')}`);
    return collect(scripts, scriptOf(scripts, name), [...path, name]);
  });
}

function drift(scripts) {
  const cmd = scripts?.['test:drift'];
  if (typeof cmd !== 'string') throw new Error('package.json has no test:drift script');
  return cmd;
}

/** The `npm run` steps of `test:drift` that run node:test files, in drift order. */
export function driftSuites(scripts = packageScripts()) {
  return steps(drift(scripts)).map(npmRun).filter(Boolean)
    .filter((name) => collect(scripts, scriptOf(scripts, name), ['test:drift', name]).length > 0);
}

/** The file globs `test:drift` passes to `--test`, through its scripts or directly, quotes removed. */
export function suiteGlobs(scripts = packageScripts()) {
  return [...new Set(collect(scripts, drift(scripts), ['test:drift']))];
}

/** Every test file those globs match, sorted, relative to the repository root. */
export function suiteFiles(scripts = packageScripts(), cwd = root) {
  return [...new Set(globSync(suiteGlobs(scripts), { cwd }))].sort();
}
