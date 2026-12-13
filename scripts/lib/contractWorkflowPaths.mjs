// #10279, #10265 (owner answer B): the supplemental `*-contracts.yml` workflows start on a path filter. Each filter must
// select every test its workflow runs and every `src` file those tests (or, for billing, its route) import directly.
// Shared entry points stay off the filters on purpose: they would start every job on almost any pull request.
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

/** A GitHub `paths` pattern as a RegExp: `**` crosses folders, `*` and `?` do not. */
export function globToRegExp(glob) {
  let out = '';
  for (let i = 0; i < glob.length; i++) {
    const ch = glob[i];
    if (ch === '*' && glob[i + 1] === '*') { out += glob[i + 2] === '/' ? '(?:.*/)?' : '.*'; i += glob[i + 2] === '/' ? 2 : 1; }
    else if (ch === '*') out += '[^/]*';
    else if (ch === '?') out += '[^/]';
    else out += ch.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${out}$`);
}

/** GitHub's rule: patterns apply in order, a later `!pattern` unselects a file an earlier pattern selected. */
export function matchedBy(patterns, file) {
  let hit = false;
  for (const p of patterns) {
    if (p.startsWith('!')) { if (hit && globToRegExp(p.slice(1)).test(file)) hit = false; }
    else if (globToRegExp(p).test(file)) hit = true;
  }
  return hit;
}

/** The contract workflows under `.github/workflows`, as repository paths. */
export const contractWorkflows = (root) => readdirSync(join(root, '.github/workflows'))
  .filter((f) => f.endsWith('-contracts.yml')).sort().map((f) => `.github/workflows/${f}`);

/** One workflow's pull-request `paths` and the test files its `run:` steps name. */
export function readWorkflow(root, file) {
  const doc = parse(readFileSync(join(root, file), 'utf8'));
  const paths = doc?.on?.pull_request?.paths ?? [];
  const tests = new Set();
  for (const job of Object.values(doc?.jobs ?? {})) {
    for (const step of job?.steps ?? []) {
      if (typeof step?.run !== 'string') continue;
      for (const m of step.run.matchAll(TEST)) tests.add(m[1]);
    }
  }
  return { file, paths, tests: [...tests].sort() };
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

/** Code without comments, so an import named in prose is not read as one. Strings are kept intact. */
function stripComments(src) {
  return src.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/^\s*\/\/.*$/gm, ' ');
}

/**
 * The local files one source file reads directly: literal relative `import`/`export … from`, `import('…')`
 * (static and dynamic) and `new URL('…', import.meta.url)`. Bare packages and computed paths are not followed.
 */
export function directImports(root, file) {
  const src = stripComments(readFileSync(join(root, file), 'utf8'));
  const specs = new Set();
  const forms = [
    /\b(?:import|export)\s[^'"`;]*?\bfrom\s*['"](\.{1,2}\/[^'"]+)['"]/g,
    /\bimport\s*['"](\.{1,2}\/[^'"]+)['"]/g,
    /\bimport\(\s*['"](\.{1,2}\/[^'"]+)['"]\s*\)/g,
    /\bnew URL\(\s*['"](\.{1,2}\/[^'"]+)['"]\s*,\s*import\.meta\.url\s*\)/g,
  ];
  for (const re of forms) for (const m of src.matchAll(re)) specs.add(m[1]);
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
 * What a workflow's filter misses: named tests no pattern selects, and direct `src` inputs no pattern selects that
 * are not on the shared allow-list. A named test that does not exist is reported too.
 */
export function gaps(root, file, { inputs } = {}) {
  const wf = readWorkflow(root, file);
  const missingTests = wf.tests.filter((t) => !existsSync(join(root, t)));
  const unselectedTests = wf.tests.filter((t) => !matchedBy(wf.paths, t));
  const srcInputs = inputs ?? directSrcInputs(root, wf.tests);
  const unselectedSrc = srcInputs.filter((f) => !SHARED[f] && !matchedBy(wf.paths, f));
  return { ...wf, missingTests, unselectedTests, unselectedSrc, srcInputs };
}

export const toPosix = (p) => p.split(posix.sep).join('/');
