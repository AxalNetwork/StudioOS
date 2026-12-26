/**
 * D10402 (#10402) — `documentation/architecture/IMPORT_EXPORT_MATRIX.md` lists every Worker route that answers a CSV
 * or a file download, or accepts an import upload, and every row it lists still exists.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/import_export_matrix.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const MATRIX = join(ROOT, 'documentation/architecture/IMPORT_EXPORT_MATRIX.md');

/** The CSV helpers in `services/csv.ts`; a handler that calls one, or an exporter built on one, answers a CSV. */
const HELPERS = ['csvResponse', 'toCsv', 'toSafeCsv', 'csvRow'];
const HANDLER = /\b([A-Za-z_$][\w$]*)\.(get|post|put|patch|delete|all)\(\s*(['"`])([^'"`]*)\3/g;
const callsAny = (names: Iterable<string>) => {
  const wanted = new Set(names);
  return { test: (text: string) => [...text.matchAll(/\b(\w+)\(/g)].some((m) => wanted.has(m[1])) };
};

type Found = { file: string; method: string; path: string };

/** Every export and import handler under `<src>/routes`, by the rule the matrix's header states. */
function detect(src: string): Found[] {
  const routes = join(src, 'routes');
  const exporters = new Set(HELPERS);
  for (const [dir, keep] of [[join(src, 'services'), () => true], [routes, (n: string) => n.startsWith('_') || n.includes('.helpers.')]] as const) {
    if (!existsSync(dir)) continue;
    for (const n of readdirSync(dir).filter((f) => f.endsWith('.ts') && (keep as (n: string) => boolean)(f))) {
      const text = readFileSync(join(dir, n), 'utf8');
      if (n === 'csv.ts') continue;
      const decls = [...text.matchAll(/^export (?:async )?function (\w+)|^export const (\w+)\s*=/gm)];
      decls.forEach((m, i) => {
        const seg = text.slice(m.index, i + 1 < decls.length ? decls[i + 1].index : text.length);
        if (callsAny(HELPERS).test(seg)) exporters.add(m[1] || m[2]);
      });
    }
  }
  const exporterCall = callsAny(exporters);
  const out: Found[] = [];
  for (const file of readdirSync(routes).filter((n) => n.endsWith('.ts') && !n.startsWith('_')).sort()) {
    const text = readFileSync(join(routes, file), 'utf8');
    const hits = [...text.matchAll(HANDLER)].filter((m) => m[4].startsWith('/') || m[4] === '');
    hits.forEach((m, i) => {
      const next = i + 1 < hits.length ? hits[i + 1].index! : text.length;
      const close = text.indexOf('\n});', m.index);
      const body = text.slice(m.index, close >= 0 && close < next ? close : next);
      const csv = /text\/csv/.test(body) || exporterCall.test(body);
      const attachment = /attachment;?\s*filename|['"`]attachment/.test(body);
      const imports = /import/i.test(m[4]) && ['post', 'put'].includes(m[2]);
      if (csv || attachment || imports) out.push({ file, method: m[2].toUpperCase(), path: m[4] });
    });
  }
  return out;
}

type Row = { method: string; route: string; file: string };
function rows(markdown: string): Row[] {
  return [...markdown.matchAll(/^\| `(GET|POST|PUT|PATCH|DELETE|ALL) ([^`]+)` \|.*\| `cloudflare-worker\/src\/routes\/([\w.]+)` \|$/gm)]
    .map((m) => ({ method: m[1], route: m[2], file: m[3] }));
}
const ends = (route: string, path: string) => route.split(' / ').some((r) => (path === '/' || path === '' ? true : r.endsWith(path)));

/** Detected handlers with no row, and rows whose file or handler no longer exists. */
function check(src: string, markdown: string) {
  const listed = rows(markdown);
  const missing = detect(src).filter((d) => !listed.some((r) => r.file === d.file && r.method === d.method && ends(r.route, d.path)));
  const stale = listed.filter((r) => {
    const p = join(src, 'routes', r.file);
    if (!existsSync(p)) return true;
    const text = readFileSync(p, 'utf8');
    return ![...text.matchAll(HANDLER)].some((m) => m[2].toUpperCase() === r.method && ends(r.route, m[4]));
  });
  return { missing, stale, listed };
}

test('every export and import handler on main has a row, and every row names a handler that exists', () => {
  const { missing, stale, listed } = check(join(ROOT, 'cloudflare-worker/src'), readFileSync(MATRIX, 'utf8'));
  assert.deepEqual(missing.map((d) => `${d.method} ${d.path} (${d.file})`), [], 'handlers with no row in IMPORT_EXPORT_MATRIX.md');
  assert.deepEqual(stale.map((r) => `${r.method} ${r.route} (${r.file})`), [], 'rows whose file or handler no longer exists');
  assert.ok(listed.length >= 100, `the matrix lists ${listed.length} routes`);
});

test('every frontend file the browser-built section cites exists', () => {
  const cited = [...readFileSync(MATRIX, 'utf8').matchAll(/`(frontend\/src\/[\w/.-]+)`/g)].map((m) => m[1]);
  assert.ok(cited.length > 0);
  assert.deepEqual(cited.filter((f) => !existsSync(join(ROOT, f))), []);
});

test('the interchange rows are the three #10402 names and the member\'s contacts (#10555), and nothing claims a supported re-import', () => {
  const md = readFileSync(MATRIX, 'utf8');
  const interchange = rows(md.split('## Supported interchange')[1].split('\n## ')[0]);
  assert.deepEqual(interchange.map((r) => r.route).sort(), [
    '/api/captable/record/:projectId/export.csv', '/api/captable/register/:projectId/export.csv', '/api/contacts/book/export.csv', '/api/financials/:projectId/export.csv',
  ]);
  for (const line of md.split('\n').filter((l) => l.startsWith('| `'))) {
    const cells = line.split(' | ');
    assert.ok(['unsupported', '—'].includes(cells[5]), `re-import column: ${line}`);
  }
});

/** A temporary source tree with one direct CSV route, one through an exporter, and one import. */
function fixtureTree() {
  const dir = mkdtempSync(join(tmpdir(), 'd10402-'));
  mkdirSync(join(dir, 'routes'));
  mkdirSync(join(dir, 'services'));
  writeFileSync(join(dir, 'services/fixtureExport.ts'), "import { toCsv } from './csv';\nexport function fixtureRows() { return toCsv(['a'], []); }\n");
  writeFileSync(join(dir, 'routes/fixture_files.ts'), [
    "fixture.get('/direct.csv', async (c) => {",
    "  return new Response('a', { headers: { 'Content-Type': 'text/csv' } });",
    '});',
    "fixture.get('/via-exporter', async (c) => {",
    '  return c.text(fixtureRows());',
    '});',
    "fixture.post('/import', async (c) => {",
    '  return c.json({ ok: true });',
    '});',
    "fixture.get('/plain', async (c) => {",
    "  return c.json({ ok: true });",
    '});',
    '',
  ].join('\n'));
  return dir;
}

test('a CSV route, an exporter call or an import with no row fails, naming it; a plain route does not', () => {
  const dir = fixtureTree();
  try {
    const { missing } = check(dir, '');
    assert.deepEqual(missing.map((d) => `${d.method} ${d.path}`).sort(), ['GET /direct.csv', 'GET /via-exporter', 'POST /import']);
    const listed = [
      '| `GET /api/fixture/direct.csv` | report | CSV | — | — | unsupported | `cloudflare-worker/src/routes/fixture_files.ts` |',
      '| `GET /api/fixture/via-exporter` | report | CSV | — | — | unsupported | `cloudflare-worker/src/routes/fixture_files.ts` |',
      '| `POST /api/fixture/import` | import | upload | — | — | — | `cloudflare-worker/src/routes/fixture_files.ts` |',
    ].join('\n');
    assert.deepEqual(check(dir, listed).missing, [], 'listed, they pass');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a row whose file or handler is gone fails, naming it', () => {
  const dir = fixtureTree();
  try {
    const md = [
      '| `GET /api/fixture/direct.csv` | report | CSV | — | — | unsupported | `cloudflare-worker/src/routes/fixture_files.ts` |',
      '| `GET /api/fixture/removed.csv` | report | CSV | — | — | unsupported | `cloudflare-worker/src/routes/fixture_files.ts` |',
      '| `GET /api/gone/export.csv` | report | CSV | — | — | unsupported | `cloudflare-worker/src/routes/gone.ts` |',
    ].join('\n');
    assert.deepEqual(check(dir, md).stale.map((r) => r.route), ['/api/fixture/removed.csv', '/api/gone/export.csv']);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
