/**
 * #10278 — the site-Worker files the meeting-bot Worker bundles, and whether both of its workflows watch them.
 *
 * The bot Worker (`wrangler.meeting-bot.toml`, `main = meeting-bot/worker/index.ts`) imports files from
 * `cloudflare-worker/src/`. A change to one of them must run the PR image check (`meeting-bot-image.yml`,
 * `pull_request.paths`) and redeploy the bot (`meeting-bot-deploy.yml`, `push.paths`); otherwise the site Worker
 * ships the new code and the bot keeps the old, or the bot redeploys with nothing checked on the PR.
 *
 * `sharedFiles` walks the relative imports from the bot's entry and returns every file outside `meeting-bot/`. A value
 * import is followed, since its file is bundled. A type-only import (`import type …`, `export type …`) is listed but
 * not followed: the file changes what the bot typechecks against, while its own imports are never bundled into the
 * bot. Following them would pull the whole site Worker in through `types.ts`. `filterPaths` reads one event's `paths:` list from a
 * workflow, and `matchesFilter` applies it with GitHub's glob rules. Reads files only; never runs anything.
 */
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';

export const BOT_ENTRY = 'meeting-bot/worker/index.ts';
export const DEPLOY_WORKFLOW = '.github/workflows/meeting-bot-deploy.yml';
export const IMAGE_WORKFLOW = '.github/workflows/meeting-bot-image.yml';

// `import … from '…'`, `export … from '…'`, `import '…'` and `import('…')`; type-only forms included.
const IMPORT_RE = /(?:^|[\s;])(?:import|export)\s+(?:type\s+)?(?:[\w*{}\s,$]+?\s+from\s+)?['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)/gm;
const EXTENSIONS = ['', '.ts', '.tsx', '.mts', '.js', '.mjs', '/index.ts', '/index.js'];

/**
 * The relative specifiers a source file imports (bare package names are left out), each with `typeOnly` when the
 * whole statement is `import type` or `export type`. `import { x, type Y }` is a value import.
 */
export function importsOf(source) {
  const out = [];
  const text = String(source).replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  for (const m of text.matchAll(IMPORT_RE)) {
    const spec = m[1] ?? m[2];
    if (!spec || !(spec.startsWith('./') || spec.startsWith('../'))) continue;
    out.push({ spec, typeOnly: m[1] != null && /^\s*;?\s*(?:import|export)\s+type\s/.test(m[0]) });
  }
  return out;
}

function resolveSpec(root, fromFile, spec) {
  const base = resolve(root, dirname(fromFile), spec);
  for (const ext of EXTENSIONS) {
    const p = base + ext;
    if (existsSync(p) && statSync(p).isFile()) return relative(root, p).split('\\').join('/');
  }
  return null;
}

/**
 * Every repository file the entry reaches through relative value imports, plus the files its type-only imports name
 * (not followed further). An import that resolves to no file is reported
 * in `missing`, so a renamed shared file fails loudly instead of dropping out of the list.
 */
export function importClosure(root, entry = BOT_ENTRY) {
  const seen = new Set();
  const leaves = new Set();
  const missing = [];
  const queue = [entry];
  while (queue.length) {
    const file = queue.shift();
    if (seen.has(file)) continue;
    seen.add(file);
    leaves.delete(file);
    for (const { spec, typeOnly } of importsOf(readFileSync(join(root, file), 'utf8'))) {
      const hit = resolveSpec(root, file, spec);
      if (!hit) missing.push(`${file} → ${spec}`);
      else if (!typeOnly) queue.push(hit);
      else if (!seen.has(hit)) leaves.add(hit);
    }
  }
  return { files: [...new Set([...seen, ...leaves])].sort(), missing };
}

/** The files outside `meeting-bot/` that the bot Worker bundles or typechecks against. */
export function sharedFiles(root, entry = BOT_ENTRY) {
  const { files, missing } = importClosure(root, entry);
  return { shared: files.filter((f) => !f.startsWith('meeting-bot/')), missing };
}

/**
 * The `paths:` list under one trigger (`push` or `pull_request`) of a workflow, read as text: the indented
 * `- 'glob'` lines after `<event>:` and its `paths:` key, up to the next key at the trigger's level or above.
 */
export function filterPaths(workflow, event) {
  const lines = String(workflow).split('\n');
  // A string compare, not a regex built from `event`: an indented line that is exactly `<event>:`.
  const start = lines.findIndex((l) => /^\s/.test(l) && l.trim() === `${event}:`);
  if (start < 0) return null;
  const eventIndent = lines[start].search(/\S/);
  const out = [];
  let inPaths = false;
  let pathsIndent = -1;
  for (let i = start + 1; i < lines.length; i += 1) {
    const l = lines[i];
    if (!l.trim() || l.trim().startsWith('#')) continue;
    const indent = l.search(/\S/);
    if (indent <= eventIndent) break;
    if (/^\s*paths:\s*$/.test(l)) { inPaths = true; pathsIndent = indent; continue; }
    if (inPaths) {
      const item = l.match(/^\s*-\s*['"]?([^'"#]+?)['"]?\s*(?:#.*)?$/);
      if (item && indent >= pathsIndent) { out.push(item[1].trim()); continue; }
      if (indent <= pathsIndent) inPaths = false;
    }
  }
  return out;
}

/**
 * GitHub's filter-pattern rules for `paths:`: `*` matches any run of characters except `/`, `**` any run including
 * `/`, `?` one character except `/`; anything else is literal. A pattern starting with `!` excludes.
 */
export function ghGlob(pattern) {
  return { test: (path) => globMatch(String(pattern), String(path)) };
}

/**
 * Matches without building a RegExp from the pattern. `*` and `?` stop at `/`; a double star crosses it, and a
 * double star followed by a slash may also match nothing. Memoised over (pattern index, path index), so the work is bounded by their product.
 */
function globMatch(pattern, path) {
  const memo = new Map();
  const at = (pi, si) => {
    const key = pi * (path.length + 1) + si;
    if (memo.has(key)) return memo.get(key);
    let ok;
    if (pi === pattern.length) ok = si === path.length;
    else if (pattern[pi] === '*' && pattern[pi + 1] === '*') {
      const next = pattern[pi + 2] === '/' ? pi + 3 : pi + 2;
      ok = false;
      // Trying k = si first is what lets a double star followed by a slash match no folder.
      for (let k = si; k <= path.length && !ok; k += 1) ok = at(next, k);
    } else if (pattern[pi] === '*') {
      // Try each end point from si up to the next `/` or the path's end; never index past the end.
      for (let k = si; ; k += 1) {
        ok = at(pi + 1, k);
        if (ok || k >= path.length || path[k] === '/') break;
      }
    } else if (pattern[pi] === '?') ok = si < path.length && path[si] !== '/' && at(pi + 1, si + 1);
    else ok = si < path.length && path[si] === pattern[pi] && at(pi + 1, si + 1);
    memo.set(key, ok);
    return ok;
  };
  return at(0, 0);
}

/** Whether a push or pull request changing `files` passes a `paths:` filter (any file matched, last pattern wins). */
export function matchesFilter(patterns, files) {
  return files.some((file) => {
    let hit = false;
    for (const p of patterns) {
      if (p.startsWith('!')) { if (ghGlob(p.slice(1)).test(file)) hit = false; } else if (ghGlob(p).test(file)) hit = true;
    }
    return hit;
  });
}

/** Each shared file a workflow's filter misses, as one sentence naming the file and the workflow. */
export function pathGaps(shared, { deploy, image }) {
  const gaps = [];
  for (const file of shared) {
    if (!matchesFilter(deploy, [file])) gaps.push(`${file} is not matched by the deploy filter (${DEPLOY_WORKFLOW} push.paths)`);
    if (!matchesFilter(image, [file])) gaps.push(`${file} is not matched by the image filter (${IMAGE_WORKFLOW} pull_request.paths)`);
  }
  return gaps;
}
