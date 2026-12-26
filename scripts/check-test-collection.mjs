#!/usr/bin/env node
/**
 * #9035: fail on a test file or browser spec that nothing runs. #10240: a
 * mention is not a run. A file counts as run when it is:
 *
 *   · executed by a `run:` step in `.github/workflows/*.yml` whose job and step
 *     `if:` is not the literal false: named or globbed by a command that runs
 *     tests (`node --test`, `node <file>`, `playwright test` and its config's
 *     testDir and testMatch, `python -m unittest` including `discover -s <dir>
 *     -p <pattern>`, `python -m pytest`, `pytest`, `vitest`), or by the
 *     package.json script the step reaches through `npm run`, `npm test` (with
 *     their pre and post scripts) or a repository runner listed in RUNNERS
 *     (`node scripts/test-drift-parts.mjs` runs test:drift). `echo`, `ls`,
 *     `cat`, `grep`, `test -f` and shell comments run nothing;
 *   · collected by a package.json script on BY_HAND, which names the scripts
 *     meant to be run by hand, each with its reason;
 *   · imported by a file that is run (the `frontend/test` wrappers that import
 *     `scripts/**` tests), read from tokens so an import in a comment or a
 *     string is not one; or, for a Python test, started by a run JS test that
 *     calls python with its path, or its module name and folder.
 *
 * The summary line counts each way a file was credited, so a fall in "run by a
 * workflow step" shows.
 *
 * Anything else must be listed in `scripts/baselines/test-collection.json`
 * with a one-line reason, keys in order (D4134). A listed file that no longer
 * exists, or that something now runs, fails as stale, so the list only holds
 * files that really run nowhere.
 *
 * Test files are `*.test.*` and `*.spec.*` (JS/TS) and `test_*.py` and
 * `*_test.py`, as git lists them (tracked and untracked, not ignored).
 *
 *   node scripts/check-test-collection.mjs           check (runs in test:guards)
 *   node scripts/check-test-collection.mjs --unrun   print every file nothing runs, listed or not
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { posix, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { RE2JS } from 're2js';
import { createRequire } from 'node:module';

export const LIST = 'scripts/baselines/test-collection.json';
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'coverage', 'test-results', 'playwright-report', '.wrangler', '__pycache__']);

/** A test file by name: JS/TS `*.test.*` / `*.spec.*`, Python `test_*.py` / `*_test.py`. */
export function isTestFile(path) {
  const base = posix.basename(path);
  return /\.(test|spec)\.[cm]?[jt]sx?$/.test(base) || /^test_[^/]*\.py$/.test(base) || /_test\.py$/.test(base);
}

/** Every file under root: git's list (tracked and untracked, ignores applied) in a checkout, else a walk. */
export function listFiles(root) {
  const top = spawnSync('git', ['rev-parse', '--show-toplevel'], { cwd: root, encoding: 'utf8' });
  if (top.status === 0 && resolve(top.stdout.trim()) === resolve(root)) {
    const r = spawnSync('git', ['ls-files', '-co', '--exclude-standard', '-z'], { cwd: root, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
    if (r.status === 0) return r.stdout.split('\0').filter(Boolean).filter((f) => existsSync(posix.join(root, f)));
  }
  const out = [];
  const walk = (rel) => {
    for (const name of readdirSync(posix.join(root, rel))) {
      if (SKIP_DIRS.has(name)) continue;
      const path = rel ? `${rel}/${name}` : name;
      const st = statSync(posix.join(root, path));
      if (st.isDirectory()) walk(path);
      else out.push(path);
    }
  };
  walk('');
  return out;
}

/** A glob (`*`, `**`, `?`, `{a,b}`) as an anchored RegExp over a posix path. */
export function globToRegExp(glob) {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*') {
      if (glob[i + 1] === '*') {
        i++;
        if (glob[i + 1] === '/') { i++; re += '(?:.*/)?'; } else re += '.*';
      } else re += '[^/]*';
    } else if (c === '?') re += '[^/]';
    else if (c === '{') {
      const end = glob.indexOf('}', i);
      if (end < 0) { re += '\\{'; continue; }
      re += `(?:${glob.slice(i + 1, end).split(',').map((p) => p.replace(/[.+^$()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*')).join('|')})`;
      i = end;
    } else re += c.replace(/[.+^$()|[\]\\]/g, '\\$&');
  }
  return RE2JS.compile(`^${re}$`);
}

/** Normalise `dir/token` to a repo path, or null when it leaves the repository. */
function repoPath(dir, token) {
  const p = posix.normalize(posix.join(dir || '.', token));
  return p.startsWith('..') || p.startsWith('/') ? null : p.replace(/^\.\//, '');
}

/** The shell words of a script that look like a file path or glob. */
function pathTokens(text) {
  return text.split(/[\s;&|()<>]+/)
    .map((t) => t.replace(/^['"]+|['"]+$/g, '').replace(/^--?[\w-]+=/, ''))
    .filter((t) => t && !t.startsWith('-') && !t.includes('${') && !t.includes('$(') && /[./*]/.test(t) && !/^[a-z]+:\/\//.test(t));
}

/**
 * Script text with `\` continuations joined, whole-line shell comments dropped and here-document bodies dropped
 * (#10240: `cat <<EOF` text is data, not commands), unless the document feeds a shell, whose body it runs.
 */
const shellText = (text) => {
  const out = [];
  let doc = null;
  for (const raw of String(text).replace(/\\\r?\n/g, ' ').split('\n')) {
    if (doc) {
      if (raw.trim() === doc.tag) doc = null;
      else if (doc.shell && !/^\s*#/.test(raw)) out.push(dropShellComment(raw));
      continue;
    }
    if (/^\s*#/.test(raw)) continue;
    const line = dropShellComment(raw);
    out.push(line);
    const here = /<<-?\s*(['"]?)([A-Za-z_][\w-]*)\1/.exec(line.replace(/<<</g, '   '));
    if (here) doc = { tag: here[2], shell: SHELLS.has(posix.basename(programWords(line.slice(0, here.index))[0] ?? '')) };
  }
  return out.join('\n');
};
const SHELLS = new Set(['bash', 'sh', 'zsh', 'dash']);

/** #10240: a command without its redirections; `> out.test.mjs` writes a file and `< in` feeds one, neither runs it. */
const withoutRedirects = (text) => text.replace(/(?:\d+|&)?(?:>>?|<)(?!\()&?\s*(?:'[^']*'|"[^"]*"|[^\s;&|()<>'"]+)/g, ' ');

/** #10240: a line without its trailing ` # comment`, outside quotes. */
function dropShellComment(line) {
  let quote = null;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quote) { if (c === quote) quote = null; else if (c === '\\' && quote === '"') i++; continue; }
    if (c === "'" || c === '"') quote = c;
    else if (c === '\\') i++;
    else if (c === '#' && (i === 0 || /\s/.test(line[i - 1]))) return line.slice(0, i);
  }
  return line;
}

/**
 * #10240 part 2: shell text split at its operators outside quotes. `list` splits commands at newlines, `;`, `&&`, `||`
 * and a background `&` (not the `&` of `2>&1`, `&>` or `|&`); `pipe` splits one command at `|` and `|&`. A separator
 * inside quotes is text (`echo "done; node --test t/x.test.mjs"` runs echo alone).
 */
export function splitShell(text, mode) {
  const out = [];
  let cur = '';
  let quote = null;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote) { cur += c; if (c === quote) quote = null; else if (c === '\\' && quote === '"') cur += text[++i] ?? ''; continue; }
    if (c === '\\') { cur += c + (text[++i] ?? ''); continue; }
    if (c === "'" || c === '"') { quote = c; cur += c; continue; }
    const two = text.slice(i, i + 2);
    let cut = 0;
    if (mode === 'list') {
      if (c === '\n' || c === ';') cut = 1;
      else if (two === '&&' || two === '||') cut = 2;
      else if (c === '&' && !/[<>&|]/.test(text[i - 1] ?? '') && text[i + 1] !== '>') cut = 1;
    } else if (c === '|' && text[i + 1] !== '|' && text[i - 1] !== '|') cut = text[i + 1] === '&' ? 2 : 1;
    if (mode === 'pipe' && two === '||') { cur += two; i++; continue; }
    if (cut) { out.push(cur); cur = ''; i += cut - 1; continue; }
    cur += c;
  }
  out.push(cur);
  return out;
}

/** Test files a path or glob token names, read relative to the command's directory and to the root. */
function matchTokens(text, dir, tests) {
  const hit = new Set();
  for (const token of pathTokens(text)) {
    for (const base of new Set([dir, '.'])) {
      const p = repoPath(base, token);
      if (!p) continue;
      if (/[*?{]/.test(p)) {
        const re = globToRegExp(p);
        for (const f of tests) if (re.test(f)) hit.add(f);
      } else if (tests.has(p)) hit.add(p);
    }
  }
  return hit;
}

/** #10239: full-file pytest runs only. Selective/collection-only runs earn no credit. */
export function pytestCollect(command, dir, tests) {
  const run = /^\s*(?:python(?:3(?:\.\d+)?)?\s+-m\s+pytest|pytest)\s+(.+)$/.exec(String(command).trim());
  if (!run) return null;
  const words = run[1].trim().split(/\s+/);
  const paths = [];
  for (let i = 0; i < words.length; i++) {
    const word = words[i].replace(/^['"]|['"]$/g, '');
    // Only harmless reporting/plugin switches are supported. Unknown options fail closed.
    if (/^(?:-q|-v|-vv|--strict-config|--strict-markers)$/.test(word)) continue;
    if (/^--(?:junitxml|audit-report)=\S+$/.test(word)) continue;
    if (['--junitxml', '--audit-report', '-p'].includes(word)) { if (!words[++i]) return new Set(); continue; }
    if (word.startsWith('-') || word.includes('::') || /[\$`]/.test(word)) return new Set();
    paths.push(word);
  }
  const hit = new Set();
  for (const token of paths) {
    const path = repoPath(dir, token);
    if (path == null) continue;
    for (const file of tests) {
      if (!/(?:^test_.*|.*_test)\.py$/.test(posix.basename(file))) continue;
      if (file === path || path === '.' || file.startsWith(`${path.replace(/\/$/, '')}/`)) hit.add(file);
    }
  }
  return hit;
}

/** Playwright's own config default names, in its lookup order. */
const PW_CONFIGS = ['playwright.config.ts', 'playwright.config.js', 'playwright.config.mjs', 'playwright.config.cjs', 'playwright.config.mts', 'playwright.config.cts'];

/** Specs a `playwright test` run collects from its config's testDir/testMatch/testIgnore (literals only). */
export function playwrightCollect(root, configPath, tests) {
  if (!configPath || !existsSync(posix.join(root, configPath))) return new Set();
  const src = readFileSync(posix.join(root, configPath), 'utf8');
  const dir = posix.dirname(configPath);
  const testDir = repoPath(dir, /testDir\s*:\s*['"]([^'"]+)['"]/.exec(src)?.[1] ?? '.') ?? dir;
  const patterns = new Map();
  for (const entry of src.matchAll(/\b(testMatch|testIgnore)\s*:\s*(?:\/((?:\\\/|[^/\n])+)\/([a-z]*)|['"]([^'"]+)['"])/g)) {
    const [, key, source, flags, glob] = entry;
    if (patterns.has(key)) continue;
    if (source != null) {
      if (/[^dgimsu]/.test(flags)) throw new Error(`Unsupported Playwright regexp flags in ${configPath}: ${flags}`);
      const options = (flags.includes('i') ? RE2JS.CASE_INSENSITIVE : 0)
        | (flags.includes('m') ? RE2JS.MULTILINE : 0)
        | (flags.includes('s') ? RE2JS.DOTALL : 0);
      const filter = RE2JS.compile(source.replaceAll('\\/', '/'), options);
      patterns.set(key, (path) => filter.test(path));
    } else {
      const filter = globToRegExp(glob.includes('/') ? glob : `**/${glob}`);
      patterns.set(key, (path) => filter.test(path.slice(testDir === '.' ? 0 : testDir.length + 1)));
    }
  }
  const match = patterns.get('testMatch') ?? ((p) => /\.(test|spec)\.[cm]?[jt]sx?$/.test(p));
  const ignore = patterns.get('testIgnore') ?? (() => false);
  const prefix = testDir === '.' ? '' : `${testDir}/`;
  return new Set([...tests].filter((f) => f.startsWith(prefix) && match(f) && !ignore(f)));
}

/** Test files one shell script collects when run from `dir` (workflow steps; package scripts the step runs). */
function collectScript(ctx, text, dir, depth = 0) {
  const hit = new Set();
  let cwd = dir;
  // One command at a time, so a `cd frontend` earlier in the step moves the paths after it.
  for (const command of splitShell(shellText(text), 'list')) {
    const cd = /^\s*\(?\s*cd\s+['"]?([^\s'")]+)/.exec(command);
    if (cd) { cwd = repoPath(cwd, cd[1]) ?? cwd; continue; }
    for (const f of collectCommand(ctx, command, cwd, depth)) hit.add(f);
  }
  return hit;
}

/**
 * #10240: the repository's own test runners, which a step starts with `node <runner>` and which then run package
 * scripts themselves. Each entry names the package scripts it runs and the literal its source must still contain, so a
 * runner that stops running them fails here instead of crediting files nothing runs.
 */
export const RUNNERS = Object.freeze({
  'scripts/test-drift-parts.mjs': { pkg: '.', scripts: ['test:drift'], proof: "scripts['test:drift']", why: 'D4130: runs every `npm run` step of test:drift, the shards and the rest part' },
});

/**
 * #10240: package scripts meant to be run by hand, credited although no workflow step reaches them. Keep this short;
 * each entry says why nothing in CI runs it.
 */
export const BY_HAND = Object.freeze({
  '.': {},
});

/** Words that start a command without being the program: assignments, wrappers and shell keywords. */
const WRAPPERS = new Set(['if', 'then', 'elif', 'else', 'do', 'while', 'until', '!', '{', '(', 'time', 'exec', 'command', 'nice', 'sudo', 'env', 'stdbuf']);
const WITH_VALUE = { timeout: /^\d/, 'xvfb-run': null };

/** A command's words, quotes kept per word, with leading wrappers removed: `timeout 5m npx playwright test` -> `playwright test`. */
function programWords(command) {
  const words = command.trim().match(/'[^']*'|"[^"]*"|\S+/g) || [];
  let i = 0;
  for (;;) {
    const w = words[i];
    if (w == null) return [];
    if (WRAPPERS.has(w) || /^[A-Za-z_][A-Za-z0-9_]*=/.test(w) || (w.startsWith('-') && i > 0 && ['env', 'sudo', 'stdbuf', 'nice', 'xvfb-run', 'timeout', 'npx'].includes(words[i - 1]))) { i++; continue; }
    if (w === 'timeout') { i++; while (words[i]?.startsWith('-')) i++; if (WITH_VALUE.timeout.test(words[i] ?? '')) i++; continue; }
    if (w === 'xvfb-run' || w === 'npx') { i++; while (words[i]?.startsWith('-')) i++; continue; }
    break;
  }
  return words.slice(i).map((w) => w.replace(/^\(+/, ''));
}

/** Options of node that take the next word as their value, so the script is not mistaken for it. */
const NODE_VALUE_OPTIONS = new Set(['--import', '-r', '--require', '--loader', '--experimental-loader', '--env-file', '--test-reporter', '--test-reporter-destination', '--test-name-pattern', '--test-skip-pattern', '--test-shard', '--test-concurrency', '--conditions', '-C', '--input-type', '--test-timeout']);
/** #10240: the value options whose module node loads and runs; the others' values (a reporter file, a name pattern) run nothing. */
const NODE_LOADS = new Set(['--import', '-r', '--require', '--loader', '--experimental-loader']);
/** #10240: per runner, the options that list or syntax-check tests without running them. */
const LISTS_ONLY = { node: ['--check', '-c'], tsx: ['--check', '-c'], playwright: ['--list'], jest: ['--listTests'], pytest: ['--collect-only', '--co'], vitest: ['list'] };

/**
 * #10240 part 2: per runner, the options whose next word is a value that runs nothing: a file it skips (`--ignore`,
 * `--exclude`, `--deselect`), a report it writes (`--junitxml`, `--output`, `--outputFile`), a name filter or a
 * setting. Their `--option=value` form is dropped whole, like every `--option=value` but the ones in RUNNER_KEEPS.
 */
const RUNNER_VALUE_OPTIONS = {
  pytest: ['--ignore', '--ignore-glob', '--deselect', '--junitxml', '--junit-xml', '--basetemp', '--rootdir', '-c', '--config-file', '--confcutdir', '-o', '--override-ini', '-k', '-m', '-p', '--log-file', '--html', '--cov', '--cov-report', '--result-log', '--tb', '-n', '--maxfail', '--durations', '-W'],
  playwright: ['--grep', '-g', '--grep-invert', '--output', '--reporter', '--project', '--config', '-c', '--shard', '--workers', '-j', '--retries', '--timeout', '--max-failures', '--repeat-each', '--trace', '--global-timeout', '--test-list', '--test-list-invert'],
  vitest: ['--exclude', '--outputFile', '--reporter', '--config', '-c', '--root', '-r', '--dir', '--project', '--shard', '-t', '--testNamePattern', '--environment', '--pool'],
  jest: ['--testPathIgnorePatterns', '--outputFile', '--config', '-c', '--rootDir', '--reporters', '-t', '--testNamePattern', '--testPathPattern', '--coverageDirectory', '--shard', '--selectProjects'],
  mocha: ['--ignore', '--exclude', '--reporter', '-R', '--reporter-option', '--reporter-options', '-O', '--config', '--grep', '-g', '--fgrep', '-f', '--require', '-r', '--timeout', '-t', '--ui', '-u', '--package', '--extension'],
  unittest: ['-k'],
};
/** #10240 part 2: `--option=value` forms whose value names test files the runner does run. */
const RUNNER_KEEPS = { mocha: ['--spec', '--file'] };

/** #10240 part 2: a non-node runner's words without the values of options that run nothing (`pytest --ignore t/x.py`). */
function runnerText(words, runner) {
  const values = new Set(RUNNER_VALUE_OPTIONS[runner] ?? []);
  const keeps = new Set(RUNNER_KEEPS[runner] ?? []);
  const kept = [];
  for (let k = 0; k < words.length; k++) {
    const w = words[k].replace(/^['"]|['"]$/g, '');
    if (values.has(w)) { k++; continue; }
    const eq = /^(--?[\w.-]+)=/.exec(w);
    if (eq && !keeps.has(eq[1])) continue;
    kept.push(words[k]);
  }
  return kept.join(' ');
}

/** #10240 part 2: the runner a `paths` command starts, for RUNNER_VALUE_OPTIONS (`python -m pytest` is pytest). */
function runnerOf(words) {
  const program = posix.basename((words[0] ?? '').replace(/^['"]|['"]$/g, ''));
  if (/^python(?:3(?:\.\d+)?)?$/.test(program)) { const m = words.indexOf('-m'); return m >= 0 ? words[m + 1] : program; }
  return program;
}

/** #10240: a `node --test` command's words without the values of options that run nothing (`--test-name-pattern x`). */
function nodeTestText(words) {
  const kept = [];
  for (let k = 0; k < words.length; k++) {
    const w = words[k].replace(/^['"]|['"]$/g, '');
    if (NODE_VALUE_OPTIONS.has(w) && !NODE_LOADS.has(w)) { k++; continue; }
    const eq = /^(--?[\w-]+)=/.exec(w);
    if (eq && NODE_VALUE_OPTIONS.has(eq[1]) && !NODE_LOADS.has(eq[1])) continue;
    kept.push(words[k]);
  }
  return kept.join(' ');
}

/**
 * #10240: what a command does to tests. `paths` means its path and glob tokens are test files it runs; `direct` is a
 * single test file run as a script; `runner` is a RUNNERS entry; null means it runs no test (`echo`, `cat`, `grep`, `ls`,
 * `test -f`, a script the check does not know). An npm command is followed separately.
 */
export function testExecution(command) {
  const words = programWords(command);
  if (!words.length) return null;
  const program = posix.basename(words[0].replace(/^['"]|['"]$/g, ''));
  const args = words.slice(1).map((w) => w.replace(/^['"]|['"]$/g, ''));
  if (program === 'xargs') {
    let k = 0;
    while (args[k]?.startsWith('-')) k += /^-[EILnPs]$/.test(args[k]) ? 2 : 1;
    const inner = testExecution(args.slice(k).join(' '));
    return inner && { ...inner, xargs: true };
  }
  const runner = /^python(?:3(?:\.\d+)?)?$/.test(program) && args[args.indexOf('-m') + 1] === 'pytest' ? 'pytest' : program;
  if (LISTS_ONLY[runner]?.some((a) => args.includes(a))) return null;
  if (program === 'node' || program === 'tsx') {
    if (args.includes('--test')) return { kind: 'paths', text: nodeTestText(words) };
    for (let k = 0; k < args.length; k++) {
      if (NODE_VALUE_OPTIONS.has(args[k])) { k++; continue; }
      if (args[k].startsWith('-')) { if (args[k] === '-e' || args[k] === '--eval' || args[k] === '-p' || args[k] === '--print') return null; continue; }
      const script = posix.normalize(args[k]).replace(/^\.\//, '');
      return { kind: 'script', script };
    }
    return null;
  }
  if (program === 'playwright') return args[0] === 'test' ? { kind: 'paths' } : null;
  if (/^python(?:3(?:\.\d+)?)?$/.test(program)) {
    const m = args.indexOf('-m');
    if (m >= 0) return ['unittest', 'pytest'].includes(args[m + 1]) ? { kind: 'paths' } : null;
    if (args.includes('-c')) return null; // #10240: `python -c '…'` runs a command string, not a file
    const script = args.find((a) => !a.startsWith('-'));
    return script ? { kind: 'script', script: posix.normalize(script).replace(/^\.\//, '') } : null;
  }
  if (['pytest', 'vitest', 'jest', 'mocha'].includes(program)) return { kind: 'paths' };
  return null;
}

/** The words after `npm` when a command runs npm, past any `NAME=value` in front of it; null when it runs something else. */
export function npmWords(command) {
  const words = command.trim().split(/\s+/);
  const at = words.findIndex((w) => w.indexOf('=', 1) < 0);
  return words[at] === 'npm' && words.length > at + 1 ? words.slice(at + 1) : null;
}

/** Test files one command collects: the tests it executes, its playwright config, unittest discovery, a runner, or the npm script it runs. */
function collectCommand(ctx, command, dir, depth) {
  const { root, tests } = ctx;
  const hit = new Set();
  // A pipeline runs each part; `find … | xargs node --test` runs what the parts before it print.
  const parts = splitShell(command, 'pipe');
  parts.forEach((part, k) => {
    const run = testExecution(part);
    if (!run) return;
    if (run.kind === 'paths') {
      const own = run.text ?? (() => { const words = programWords(part); return runnerText(words, runnerOf(words)); })();
      const text = withoutRedirects(run.xargs ? [...parts.slice(0, k), own].join(' ') : own);
      // #10239: a full-file pytest run is credited by pytestCollect, which refuses a selective run.
      // Read the original command: runnerText drops `-m pytest` because `-m` is a pytest value option.
      const pytestHit = pytestCollect(withoutRedirects(part), dir, tests);
      if (pytestHit !== null) { for (const f of pytestHit) hit.add(f); return; }
      for (const f of matchTokens(text, dir, tests)) hit.add(f);
      return;
    }
    // A script started directly: a test file runs itself; a declared runner runs its package scripts.
    const script = repoPath(dir, run.script);
    if (script && tests.has(script)) { hit.add(script); return; }
    const runner = script && Object.hasOwn(ctx.runners, script) ? ctx.runners[script] : null;
    if (runner && depth < 8) {
      const src = existsSync(posix.join(root, script)) ? readFileSync(posix.join(root, script), 'utf8') : '';
      if (!src.includes(runner.proof)) throw new Error(`check-test-collection: RUNNERS says ${script} runs ${runner.scripts.join(', ')}, but its source no longer contains ${runner.proof}; update RUNNERS (#10240)`);
      for (const name of runner.scripts) for (const f of runScript(ctx, runner.pkg, name, depth + 1)) hit.add(f);
    }
  });
  const pw = /\bplaywright\s+test\b(.*)/.exec(command);
  if (pw && testExecution(command)?.kind === 'paths' && !matchTokens(pw[1], dir, tests).size) { // a run that names specs runs only those
    const c = /(?:^|\s)(?:-c|--config)(?:\s+|=)['"]?([^\s'"]+)/.exec(pw[1])?.[1];
    const config = c ? repoPath(dir, c) : PW_CONFIGS.map((n) => repoPath(dir, n)).find((p) => p && existsSync(posix.join(root, p)));
    for (const f of playwrightCollect(root, config, tests)) hit.add(f);
  }
  const ud = /\bunittest\s+discover\b(.*)/.exec(command);
  if (ud && testExecution(command)?.kind === 'paths') {
    const start = /(?:^|\s)(?:-s|--start-directory)\s+['"]?([^\s'"]+)/.exec(ud[1])?.[1] ?? '.';
    const pattern = /(?:^|\s)(?:-p|--pattern)\s+['"]?([^\s'"]+)/.exec(ud[1])?.[1] ?? 'test*.py';
    const base = repoPath(dir, start);
    const re = globToRegExp(pattern);
    for (const f of tests) if (base != null && (base === '.' || f.startsWith(`${base}/`)) && re.test(posix.basename(f))) hit.add(f);
  }
  const words = npmWords(programWords(command).join(' '));
  if (words && depth < 8) {
    const prefix = /--prefix[ =](\S+)/.exec(words.join(' '))?.[1];
    const pkgDir = repoPath(dir, prefix ?? '.');
    const at = words.findIndex((w) => ['run', 'run-script', 'test', 't', 'ci', 'install', 'i'].includes(w));
    if (at >= 0) {
      const verb = words[at];
      // #10240 part 2: `--ignore-scripts` (before any `--`) runs no lifecycle script and no pre/post hook; `npm run`
      // and `npm test` still run the named script itself.
      const npmFlags = words.slice(0, words.includes('--') ? words.indexOf('--') : words.length);
      const ignoreScripts = npmFlags.some((w) => w === '--ignore-scripts' || w === '--ignore-scripts=true');
      if (verb === 'run' || verb === 'run-script') {
        const name = words.slice(at + 1).find((w) => !w.startsWith('-'));
        if (name) for (const f of runScript(ctx, pkgDir, name, depth + 1, !ignoreScripts)) hit.add(f);
      } else if (verb === 'test' || verb === 't') {
        for (const f of runScript(ctx, pkgDir, 'test', depth + 1, !ignoreScripts)) hit.add(f);
      } else if (!ignoreScripts) {
        // npm ci / install runs the install lifecycle scripts.
        for (const name of ['preinstall', 'install', 'postinstall', 'prepare']) for (const f of runScript(ctx, pkgDir, name, depth + 1, false)) hit.add(f);
      }
    }
  }
  return hit;
}

/** Test files `npm run <name>` collects in `pkgDir`, with its `pre` and `post` scripts. */
function runScript(ctx, pkgDir, name, depth, hooks = true) {
  const scripts = ctx.packages.get(pkgDir) ?? {};
  const hit = new Set();
  for (const step of hooks ? [`pre${name}`, name, `post${name}`] : [name]) {
    const script = Object.hasOwn(scripts, step) ? scripts[step] : null;
    if (typeof script !== 'string') continue;
    ctx.reached.add(`${pkgDir}\u0000${step}`);
    for (const f of collectScript(ctx, script, pkgDir, depth)) hit.add(f);
  }
  return hit;
}

/**
 * #10240: the relative modules a JS/TS source imports: `import … from '…'`, `export … from '…'`, `import '…'`,
 * `import('…')` and `require('…')`. Read from tokens, so an import in a comment, a string or a template (a fixture's
 * source written by a test) is not one.
 */
export function importsOf(src) {
  const out = [];
  const tokens = jsTokens(src);
  for (let k = 0; k < tokens.length; k++) {
    const t = tokens[k];
    if (t.type !== 'string') continue;
    const prev = tokens[k - 1];
    const prev2 = tokens[k - 2];
    const next = tokens[k + 1];
    const dynamic = prev?.value === '(' && (prev2?.value === 'import' || prev2?.value === 'require') && tokens[k - 3]?.value !== '.' && next?.value === ')';
    const bare = prev?.value === 'import' && tokens[k - 2]?.value !== '.';
    let from = false;
    if (prev?.value === 'from') {
      // `from '…'` closes an import or export statement that starts at an `import` or `export` keyword. A TypeScript
      // `import type …` or `export type …` is erased before it runs (`import type from` is a default import named type).
      for (let j = k - 2; j >= 0 && tokens[j].value !== ';'; j--) {
        if ((tokens[j].value === 'import' || tokens[j].value === 'export') && tokens[j].type === 'name') {
          from = !(tokens[j + 1]?.value === 'type' && !['from', ',', '='].includes(tokens[j + 2]?.value));
          break;
        }
        if (tokens[j].type === 'string' || tokens[j].value === '=' || tokens[j].value === '=>') break;
      }
    }
    if ((dynamic || bare || from) && t.value.startsWith('.')) out.push(t.value);
  }
  return out;
}

/** JS/TS tokens: names, strings (with their text), templates and punctuation. Comments and regex literals are dropped. */
function jsTokens(src) {
  const tokens = [];
  let i = 0;
  const regexAllowed = () => {
    const prev = tokens.at(-1);
    if (!prev) return true;
    if (prev.type === 'name') return ['return', 'typeof', 'instanceof', 'in', 'of', 'new', 'delete', 'void', 'throw', 'case', 'do', 'else', 'yield', 'await'].includes(prev.value);
    if (prev.type !== 'punct') return false;
    return ![')', ']', '}'].includes(prev.value);
  };
  const skipTemplate = (j) => {
    // From after the opening backtick to after the closing one, skipping `${ … }` with its own strings and templates.
    while (j < src.length) {
      const c = src[j];
      if (c === '\\') { j += 2; continue; }
      if (c === '`') return j + 1;
      if (c === '$' && src[j + 1] === '{') {
        let depth = 1;
        j += 2;
        while (j < src.length && depth) {
          const d = src[j];
          if (d === '{') depth++;
          else if (d === '}') depth--;
          else if (d === '`') { j = skipTemplate(j + 1); continue; }
          else if (d === '"' || d === "'") { j = skipString(j, d).end; continue; }
          j++;
        }
        continue;
      }
      j++;
    }
    return j;
  };
  const skipString = (j, quote) => {
    let value = '';
    let k = j + 1;
    while (k < src.length && src[k] !== quote && src[k] !== '\n') {
      if (src[k] === '\\') { value += src[k + 1] ?? ''; k += 2; continue; }
      value += src[k++];
    }
    return { value, end: k + 1 };
  };
  while (i < src.length) {
    const c = src[i];
    if (/\s/.test(c)) { i++; continue; }
    if (c === '/' && src[i + 1] === '/') { while (i < src.length && src[i] !== '\n') i++; continue; }
    if (c === '/' && src[i + 1] === '*') { const end = src.indexOf('*/', i + 2); i = end < 0 ? src.length : end + 2; continue; }
    if (c === '"' || c === "'") { const { value, end } = skipString(i, c); tokens.push({ type: 'string', value }); i = end; continue; }
    if (c === '`') {
      const end = skipTemplate(i + 1);
      const body = src.slice(i + 1, end - 1);
      // A template with no substitution is a string (`import(`./x.test.mjs`)`); one with a substitution is opaque.
      tokens.push(body.includes('${') ? { type: 'template' } : { type: 'string', value: body });
      i = end;
      continue;
    }
    if (c === '/' && regexAllowed()) {
      let j = i + 1;
      let inClass = false;
      for (; j < src.length && src[j] !== '\n'; j++) {
        if (src[j] === '\\') { j++; continue; }
        if (src[j] === '[') inClass = true;
        else if (src[j] === ']') inClass = false;
        else if (src[j] === '/' && !inClass) break;
      }
      i = j + 1;
      while (i < src.length && /[a-z]/i.test(src[i])) i++;
      tokens.push({ type: 'regex' });
      continue;
    }
    const name = /^[\p{ID_Start}$_#][\p{ID_Continue}$]*/u.exec(src.slice(i, i + 256));
    if (name) { tokens.push({ type: 'name', value: name[0] }); i += name[0].length; continue; }
    const num = /^\d[\w.]*/.exec(src.slice(i, i + 64));
    if (num) { tokens.push({ type: 'num', value: num[0] }); i += num[0].length; continue; }
    const punct = /^(?:=>|\?\.|\.\.\.|[^\s\w])/.exec(src.slice(i, i + 3))[0];
    tokens.push({ type: 'punct', value: punct });
    i += punct.length;
  }
  return tokens;
}

/** JS source with block and line comments removed (approximate: enough to ignore a path a comment cites). */
const withoutComments = (src) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1');

/** Every test file something runs, with how. */
export function collect(root, files, { runners = RUNNERS, byHand = BY_HAND } = {}) {
  const tests = new Set(files.filter(isTestFile));
  const packages = new Map();
  for (const f of files) {
    if (posix.basename(f) !== 'package.json' || f.includes('node_modules/')) continue;
    try { packages.set(posix.dirname(f), JSON.parse(readFileSync(posix.join(root, f), 'utf8')).scripts ?? {}); } catch { /* not ours to judge */ }
  }
  const ctx = { root, tests, packages, runners, reached: new Set() };
  const how = new Map();
  const category = new Map();
  const mark = (f, why, kind) => { if (!how.has(f)) { how.set(f, why); category.set(f, kind); } };

  // #10240: a workflow step credits a test only when it executes it, directly or through the npm scripts and runners
  // it starts. A job or step whose `if:` is the literal false never runs.
  const YAML = createRequire(posix.join(ROOT, 'package.json'))('yaml');
  const wfDir = '.github/workflows';
  for (const f of files.filter((p) => posix.dirname(p) === wfDir && /\.ya?ml$/.test(p)).sort()) {
    let doc;
    try { doc = YAML.parse(readFileSync(posix.join(root, f), 'utf8')); } catch { continue; }
    const wfWd = doc?.defaults?.run?.['working-directory'];
    const dead = deadJobs(doc?.jobs ?? {});
    for (const [jobName, job] of Object.entries(doc?.jobs ?? {})) {
      if (dead.has(jobName)) continue;
      const jobWd = job?.defaults?.run?.['working-directory'] ?? wfWd;
      for (const step of job?.steps ?? []) {
        if (typeof step?.run !== 'string' || neverRuns(step.if)) continue;
        const wd = String(step['working-directory'] ?? jobWd ?? '.').replace(/\$\{\{\s*github\.workspace\s*\}\}\/?/, '') || '.';
        for (const t of collectScript(ctx, step.run, wd)) mark(t, `${posix.basename(f)} › ${jobName} › ${step.name ?? 'run'}`, 'step');
      }
    }
  }

  // #10240: a package.json script no step reaches credits nothing, unless it is on BY_HAND with its reason.
  for (const [dir, names] of Object.entries(byHand)) {
    for (const [name, why] of Object.entries(names)) {
      if (typeof packages.get(dir)?.[name] !== 'string') throw new Error(`check-test-collection: BY_HAND names ${dir}/package.json ${name}, which does not exist (#10240)`);
      for (const t of runScript(ctx, dir, name, 0)) mark(t, `${dir === '.' ? '' : `${dir}/`}package.json ${name} (run by hand: ${why})`, 'hand');
    }
  }

  // Imports and python launches from run JS/TS tests, to a fixed point.
  const python = [...tests].filter((t) => t.endsWith('.py'));
  const queue = [...how.keys()];
  const seen = new Set();
  while (queue.length) {
    const f = queue.shift();
    if (seen.has(f) || f.endsWith('.py')) continue;
    seen.add(f);
    let src;
    try { src = readFileSync(posix.join(root, f), 'utf8'); } catch { continue; }
    for (const spec of importsOf(src)) {
      const target = repoPath(posix.dirname(f), spec);
      if (target && tests.has(target) && !how.has(target)) { mark(target, `imported by ${f}`, 'import'); queue.push(target); }
    }
    const code = withoutComments(src);
    if (!/\bpython3?\b/.test(code)) continue;
    for (const py of python) {
      if (how.has(py)) continue;
      const stem = posix.basename(py, '.py');
      const folder = posix.basename(posix.dirname(py));
      const named = [stem, `${stem}.py`].some((name) => code.includes(`'${name}'`) || code.includes(`"${name}"`));
      if (code.includes(py) || (named && code.includes(`${folder}/`))) mark(py, `started by ${f}`, 'python');
    }
  }
  return { tests, how, category };
}

/**
 * #10240: jobs that never run: an `if:` that is the literal false, or a `needs:` on a job that never runs, which skips
 * this one too unless its `if:` calls always(), failure() or cancelled().
 */
export function deadJobs(jobs) {
  const dead = new Set();
  for (let grew = true; grew;) {
    grew = false;
    for (const [name, job] of Object.entries(jobs)) {
      if (dead.has(name)) continue;
      const needs = [].concat(job?.needs ?? []);
      const keepsGoing = /\b(?:always|failure|cancelled)\s*\(/.test(String(job?.if ?? ''));
      if (neverRuns(job?.if) || (needs.some((n) => dead.has(n)) && !keepsGoing)) { dead.add(name); grew = true; }
    }
  }
  return dead;
}

/** A job or step `if:` that is the literal false: `false`, 'false' or `${{ false }}`. Any real expression may run. */
export const neverRuns = (cond) => cond === false || (typeof cond === 'string' && /^\s*(?:\$\{\{\s*false\s*\}\}|false)\s*$/.test(cond));

/** Compare the unrun files with the reviewed list: unlisted, stale and out-of-order entries. */
export function compare(tests, how, list) {
  const errors = [];
  const entries = list && typeof list.files === 'object' && list.files ? list.files : {};
  const keys = Object.keys(entries);
  const sorted = [...keys].sort();
  const bad = keys.findIndex((k, i) => k !== sorted[i]);
  if (bad >= 0) errors.push(`${LIST}: "${keys[bad]}" is out of key order (D4134); insert each entry at its place`);
  for (const k of keys) {
    if (!tests.has(k)) errors.push(`${LIST}: stale entry "${k}": no such test file any more — delete the entry`);
    else if (how.has(k)) errors.push(`${LIST}: stale entry "${k}": now run (${how.get(k)}) — delete the entry`);
    if (typeof entries[k] !== 'string' || !entries[k].trim()) errors.push(`${LIST}: "${k}" has no reason`);
  }
  const unrun = [...tests].filter((t) => !how.has(t)).sort();
  for (const t of unrun) {
    if (!Object.hasOwn(entries, t)) errors.push(`${t} is run by no workflow step, run test or hand-run script — wire it in (a frontend/test wrapper import, a suite glob a step runs, or a named step) or list it in ${LIST} with a reason`);
  }
  return { errors, unrun };
}

export function main(root = ROOT, argv = []) {
  const files = listFiles(root);
  const { tests, how, category } = collect(root, files);
  const listPath = posix.join(root, LIST);
  const list = existsSync(listPath) ? JSON.parse(readFileSync(listPath, 'utf8')) : { files: {} };
  const { errors, unrun } = compare(tests, how, list);
  if (argv.includes('--unrun')) {
    for (const t of unrun) console.log(t);
    return 0;
  }
  if (errors.length) {
    for (const e of errors) console.error(`✗ ${e}`);
    console.error(`check-test-collection: ${errors.length} problem(s) (#9035).`);
    return 1;
  }
  const n = (kind) => [...category.values()].filter((k) => k === kind).length;
  console.log(`✓ check-test-collection: ${tests.size} test files; ${n('step')} run by a workflow step (directly or through the npm scripts and runners it starts), ${n('import')} imported by a run test, ${n('python')} started by a run test, ${n('hand')} by a script run by hand; ${unrun.length} listed with a reason in ${LIST}.`);
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(ROOT, process.argv.slice(2));
}
