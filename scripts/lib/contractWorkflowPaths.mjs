// #10279, #10265 (owner answer B): the supplemental `*-contracts.yml` workflows start on a path filter. Each filter must
// select every test its workflow runs and every `src` file those tests (or, for billing, its route) import directly.
// Shared entry points stay off the filters on purpose: they would start every job on almost any pull request.
// A runner that runs a named test in place of `node --test` (#10266's run-counted-tests.mjs) and the files it reads
// directly decide the job's result too, so they are inputs like the test itself.
import { readFileSync, existsSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, posix } from 'node:path';
import { parse } from 'yaml';

/** Shared files that never start a contract job (owner answer B on #10279, 2026-12-13). Each needs its reason. */
export const SHARED = Object.freeze({
  'cloudflare-worker/src/index.ts': 'the Worker entry; every Worker change would start every job',
  'cloudflare-worker/src/auth.ts': 'the session check every authenticated route calls',
  'cloudflare-worker/src/util/authErrors.ts': 'the auth error table every route test maps errors with',
  'frontend/src/ui/index.js': 'the shared UI barrel most frontend pages import',
});

const SRC = /^(?:frontend|cloudflare-worker|meeting-bot)\/src\//;
const TEST = /(?:^|[\s'"])((?:frontend|cloudflare-worker|meeting-bot|scripts)\/[\w./-]*?\.test\.(?:mjs|ts|js))\b/g;
const IS_TEST = (word) => /\.test\.(?:mjs|ts|js)$/.test(word);

/**
 * A GitHub `paths` pattern as a matcher: `**` crosses folders, `*` and `?` do not. GitHub gives `[`, `]` and `+` a
 * meaning this reader does not model, so a pattern that uses one throws instead of being read as literal text.
 * The pattern is walked one token at a time over the set of positions reached so far, so no pattern becomes a regular
 * expression and the work is at most (pattern length x path length), however many wildcards it holds.
 */
export function pathMatcher(glob) {
  if (/[[\]+]/.test(glob)) throw new Error(`path pattern ${glob}: [ ] and + are not modelled by contractWorkflowPaths.mjs`);
  const tokens = [];
  for (let i = 0; i < glob.length; i++) {
    if (glob.startsWith('**/', i)) { tokens.push('**/'); i += 2; }
    else if (glob.startsWith('**', i)) { tokens.push('**'); i += 1; }
    else tokens.push(glob[i]);
  }
  return { test: (file) => tokens.reduce((at, token) => advance(at, token, file), start(file))[file.length] };
}

/** Position 0 of the path is reached; no other is. */
const start = (file) => Array.from({ length: file.length + 1 }, (_, i) => i === 0);

/** The positions one pattern token reaches from the positions in `at`. */
function advance(at, token, file) {
  const next = at.map(() => false);
  let open = false; // a wildcard that began at or before this position can still take characters
  for (let i = 0; i <= file.length; i++) {
    if (token === '**' || token === '*') {
      if (token === '*' && file[i - 1] === '/') open = false;
      open ||= at[i];
      next[i] = open;
    } else if (token === '**/') {
      next[i] = at[i] || (open && file[i - 1] === '/');
      open ||= at[i];
    } else if (i > 0) {
      next[i] = at[i - 1] && (token === '?' ? file[i - 1] !== '/' : file[i - 1] === token);
    }
  }
  return next;
}

/** GitHub's rule: patterns apply in order, a later `!pattern` unselects a file an earlier pattern selected. */
export function matchedBy(patterns, file) {
  let hit = false;
  for (const p of patterns) {
    if (p.startsWith('!')) { if (hit && pathMatcher(p.slice(1)).test(file)) hit = false; }
    else if (pathMatcher(p).test(file)) hit = true;
  }
  return hit;
}

/** The contract workflows under `.github/workflows`, as repository paths. */
export const contractWorkflows = (root) => readdirSync(join(root, '.github/workflows'))
  .filter((f) => f.endsWith('-contracts.yml')).sort().map((f) => `.github/workflows/${f}`);

/** `node` flags whose value is the next word, so that word is not the script node runs. */
const VALUE_FLAGS = new Set(['--import', '--require', '-r', '--loader', '--experimental-loader', '--env-file', '--conditions', '-C']);

/**
 * The script `node` runs in one shell command, when it is given a named test to run: a counted runner such as
 * `node scripts/ci/run-counted-tests.mjs <test>` (#10266). `node --test <test>` has no runner script, a command that
 * names no test is not a test runner, and `--import` loaders are not runners.
 */
export function testRunner(command) {
  const words = command.trim().split(/\s+/);
  if (words[0] !== 'node') return null;
  for (let i = 1; i < words.length; i++) {
    const word = words[i];
    if (VALUE_FLAGS.has(word)) { i++; continue; }
    if (word.startsWith('-')) continue;
    if (IS_TEST(word) || !/\.(?:mjs|cjs|js)$/.test(word)) return null;
    return words.slice(i + 1).some(IS_TEST) ? word.replace(/^\.\//, '') : null;
  }
  return null;
}

/** One workflow's pull-request `paths` and `paths-ignore`, the tests its `run:` steps name, and the runners of those tests. */
export function readWorkflow(root, file) {
  const doc = parse(readFileSync(join(root, file), 'utf8'));
  const paths = doc?.on?.pull_request?.paths ?? [];
  const pathsIgnore = doc?.on?.pull_request?.['paths-ignore'] ?? [];
  const tests = new Set();
  const runners = new Set();
  for (const job of Object.values(doc?.jobs ?? {})) {
    for (const step of job?.steps ?? []) {
      if (typeof step?.run !== 'string') continue;
      for (const m of step.run.matchAll(TEST)) tests.add(m[1]);
      for (const command of step.run.split(/\n|&&|\|\||;|\|/)) {
        const runner = testRunner(command);
        if (runner) runners.add(runner);
      }
    }
  }
  return { file, paths, pathsIgnore, tests: [...tests].sort(), runners: [...runners].sort() };
}

const EXTS = ['', '.ts', '.tsx', '.js', '.jsx', '.mjs', '/index.ts', '/index.js'];
function resolveLocal(root, fromFile, spec) {
  const base = resolve(root, dirname(fromFile), spec);
  for (const ext of EXTS) {
    const p = base + ext;
    if (existsSync(p) && statSync(p).isFile()) return relative(root, p).split('\\').join('/');
  }
  return null;
}

/** Whether a `/` after this code opens a regular expression literal rather than dividing. */
function regexMayFollow(code) {
  const tail = code.trimEnd();
  return tail === '' || /[(,=:[!&|?{};+\-*%<>~^]$/.test(tail) || /\b(?:return|typeof|case|do|else|in|of|void|yield|await)$/.test(tail);
}

/**
 * Code without comments, so an import named in prose is not read as one. String, template and regular expression
 * literals are copied whole: a `//` or `/*` inside one is not a comment, and nothing after it is lost.
 */
export function stripComments(src) {
  let out = '';
  let i = 0;
  const copyLiteral = (isEnd, stopAtNewline) => {
    const start = i++;
    let inClass = false;
    while (i < src.length && !(stopAtNewline && src[i] === '\n') && (inClass || !isEnd(src[i]))) {
      if (src[i] === '\\') i++;
      else if (src[i] === '[' && isEnd('/')) inClass = true;
      else if (src[i] === ']') inClass = false;
      i++;
    }
    out += src.slice(start, ++i);
  };
  while (i < src.length) {
    const ch = src[i];
    const next = src[i + 1];
    if (ch === '/' && next === '/') {
      while (i < src.length && src[i] !== '\n') i++;
      out += ' ';
    } else if (ch === '/' && next === '*') {
      const end = src.indexOf('*/', i + 2);
      i = end < 0 ? src.length : end + 2;
      out += ' ';
    } else if (ch === "'" || ch === '"') copyLiteral((c) => c === ch, true);
    else if (ch === '`') copyLiteral((c) => c === '`', false);
    else if (ch === '/' && regexMayFollow(out)) copyLiteral((c) => c === '/', true);
    else { out += ch; i++; }
  }
  return out;
}

/**
 * The local files one source file reads directly: literal relative `import`/`export … from`, `import('…')`
 * (static and dynamic) and `new URL('…', import.meta.url)`. A template literal counts only with no `${…}` in it.
 * Bare packages and computed paths are not followed.
 */
export function directImports(root, file) {
  const src = stripComments(readFileSync(join(root, file), 'utf8'));
  const specs = new Set();
  const forms = [
    /\b(?:import|export)\s[^'"`;]*?\bfrom\s*['"](\.{1,2}\/[^'"]+)['"]/g,
    /\bimport\s*['"](\.{1,2}\/[^'"]+)['"]/g,
    /\bimport\(\s*(['"`])(\.{1,2}\/[^'"`$]+)\1\s*\)/g,
    /\bnew URL\(\s*(['"`])(\.{1,2}\/[^'"`$]+)\1\s*,\s*import\.meta\.url\s*\)/g,
  ];
  for (const re of forms) for (const m of src.matchAll(re)) specs.add(m[m.length - 1]);
  const out = new Set();
  for (const spec of specs) {
    const hit = resolveLocal(root, file, spec);
    if (hit) out.add(hit);
  }
  return [...out].sort();
}

/** The `src` files a list of tests reads directly. */
export const directSrcInputs = (root, tests) =>
  [...new Set(tests.flatMap((t) => (existsSync(join(root, t)) ? directImports(root, t) : [])).filter((f) => SRC.test(f)))].sort();

/**
 * What a workflow's filter misses: named tests no pattern selects; the runner of a named test and the files it reads
 * directly; and direct `src` inputs no pattern selects that are not on the shared allow-list. A named test or runner
 * that does not exist is reported too. `paths` stands in for the workflow's own list, to ask what a removal misses.
 */
export function gaps(root, file, { inputs, paths } = {}) {
  const wf = readWorkflow(root, file);
  const list = paths ?? wf.paths;
  const missingTests = wf.tests.filter((t) => !existsSync(join(root, t)));
  const missingRunners = wf.runners.filter((r) => !existsSync(join(root, r)));
  const runnerInputs = [...new Set(wf.runners.flatMap((r) => (existsSync(join(root, r)) ? [r, ...directImports(root, r)] : [r])))].sort();
  const unselectedTests = wf.tests.filter((t) => !matchedBy(list, t));
  const unselectedRunners = runnerInputs.filter((f) => !matchedBy(list, f));
  const srcInputs = inputs ?? directSrcInputs(root, wf.tests);
  const unselectedSrc = srcInputs.filter((f) => !SHARED[f] && !matchedBy(list, f));
  return { ...wf, paths: list, missingTests, missingRunners, runnerInputs, unselectedTests, unselectedRunners, unselectedSrc, srcInputs };
}

export const toPosix = (p) => p.split(posix.sep).join('/');
