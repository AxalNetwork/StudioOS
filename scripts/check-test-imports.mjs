#!/usr/bin/env node
/**
 * #10257: fail when a test file imports another test file. `node --test` runs
 * each file in its own process, so a `*.test.*` / `*.spec.*` file imported by
 * another registers its `test(...)` calls again there and runs them twice
 * (91 extra runs per full suite before #10257). Shared helpers belong in an
 * underscore-prefixed module beside the tests (`_mcp_server_d666_fixture.ts`).
 *
 * Imports are parsed, not grepped: TypeScript is stripped with Node's
 * `stripTypeScriptTypes` and the source is parsed with acorn, so a specifier
 * inside a string literal or a template is never read as an import. Flagged
 * forms: `import … from`, a bare `import '…'`, `export … from`,
 * `import('…')` with a literal specifier, and `require('…')`.
 *
 * One form is allowed: a bare side-effect `import '…'` from `frontend/test/`
 * of a test under `scripts/`. Those wrappers are the only route by which the
 * suites run those scripts tests (#9035, `scripts/check-test-collection.mjs`),
 * and each runs them once.
 *
 *   node scripts/check-test-imports.mjs     check (runs in test:guards)
 */
import { readFileSync } from 'node:fs';
import { posix, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stripTypeScriptTypes } from 'node:module';
import { Parser } from 'acorn';
import jsx from 'acorn-jsx';
import { listFiles } from './check-test-collection.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const JsxParser = Parser.extend(jsx());

/** A JS/TS test file by name. */
export const isJsTestFile = (path) => /\.(test|spec)\.[cm]?[jt]sx?$/.test(posix.basename(path));

function parse(source, path) {
  let code = source;
  if (/\.[cm]?tsx?$/.test(path)) {
    try { code = stripTypeScriptTypes(source, { mode: 'strip' }); } catch { code = stripTypeScriptTypes(source, { mode: 'transform' }); }
  }
  const opts = { ecmaVersion: 'latest', sourceType: 'module', locations: true, allowHashBang: true, allowAwaitOutsideFunction: true, allowReturnOutsideFunction: true };
  return (/x$/.test(path) || /\.m?js$/.test(path) ? JsxParser : Parser).parse(code, opts);
}

const literal = (node) => node?.type === 'Literal' && typeof node.value === 'string' ? node.value
  : node?.type === 'TemplateLiteral' && node.expressions.length === 0 ? node.quasis[0].value.cooked : null;

/** Every module specifier a source loads: { spec, line, kind, sideEffect }. */
export function importsOf(source, path = 'file.mjs') {
  const out = [];
  const walk = (node) => {
    if (!node || typeof node.type !== 'string') return;
    if (node.type === 'ImportDeclaration') out.push({ spec: node.source.value, line: node.loc.start.line, kind: 'import', sideEffect: node.specifiers.length === 0 });
    else if ((node.type === 'ExportNamedDeclaration' || node.type === 'ExportAllDeclaration') && node.source) out.push({ spec: node.source.value, line: node.loc.start.line, kind: 'export from', sideEffect: false });
    else if (node.type === 'ImportExpression' && literal(node.source) !== null) out.push({ spec: literal(node.source), line: node.loc.start.line, kind: 'import()', sideEffect: false });
    else if (node.type === 'CallExpression' && node.callee.type === 'Identifier' && node.callee.name === 'require' && literal(node.arguments[0]) !== null) out.push({ spec: literal(node.arguments[0]), line: node.loc.start.line, kind: 'require', sideEffect: false });
    for (const key of Object.keys(node)) {
      if (key === 'loc' || key === 'start' || key === 'end') continue;
      const v = node[key];
      if (Array.isArray(v)) v.forEach(walk); else if (v && typeof v === 'object') walk(v);
    }
  };
  walk(parse(source, path));
  return out;
}

/** The repo path a relative specifier names, or null for a package or URL. */
export function target(importer, spec) {
  if (!spec.startsWith('./') && !spec.startsWith('../')) return null;
  return posix.normalize(posix.join(posix.dirname(importer), spec.split(/[?#]/)[0]));
}

/** True for the allowed wrapper form: a bare import from frontend/test/ of a scripts/** test. */
export const allowedWrapper = (importer, to, ref) => ref.sideEffect && ref.kind === 'import' && importer.startsWith('frontend/test/') && to.startsWith('scripts/');

/** Findings for a map of { path: source }: "importer:line imports test file target (kind)". */
export function checkTestImports(files) {
  const errors = [];
  for (const [path, source] of Object.entries(files)) {
    if (!isJsTestFile(path)) continue;
    let refs;
    try { refs = importsOf(source, path); } catch (e) { errors.push(`${path}: could not be parsed (${e.message})`); continue; }
    for (const ref of refs) {
      const to = target(path, ref.spec);
      if (!to || !isJsTestFile(to) || allowedWrapper(path, to, ref)) continue;
      errors.push(`${path}:${ref.line} imports test file ${to} (${ref.kind}); move what it shares into an _-prefixed helper module`);
    }
  }
  return errors;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const files = Object.fromEntries(listFiles(ROOT).filter(isJsTestFile).filter((f) => !f.split('/').includes('node_modules'))
    .map((f) => [f, readFileSync(posix.join(ROOT, f), 'utf8')]));
  const errors = checkTestImports(files);
  for (const e of errors) console.error(e);
  console.log(`check-test-imports: ${Object.keys(files).length} test files, ${errors.length} test-file import(s)`);
  process.exitCode = errors.length ? 1 : 0;
}
