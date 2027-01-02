/**
 * D10507 (#10507): the connector inventory guard, run as `npm run test:guards` runs it, over synthetic modules in a temporary tree.
 *
 * The tree holds one invented provider, its shared route and a feed list. No
 * case names a real finding, and nothing here reads a credential.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { GUARDS } from '../../scripts/lib/guardCatalog.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');
const SCRIPT = join(ROOT, 'scripts/build-connector-inventory.mjs');

const PROVIDER = `import { decryptCredentials } from '../secrets';
// decryptCredentials( in a comment is not a call.
const API = 'https://api.sample-provider.com';
export async function token(env: Env, row: Row): Promise<string> {
  const creds = await decryptCredentials(env, row.uid, row.credentials_enc);
  return creds!.token as string;
}
export async function read(env: Env, row: Row) { return providerFetch(\`\${API}/v1/me\`, await token(env, row)); }
`;
const ROUTE = `const integrations = new Hono<{ Bindings: Env }>();
async function loadRow(env: Env, uid: string, userId: number) {
  return env.DB.prepare('SELECT * FROM integrations WHERE uid = ? AND user_id = ?').bind(uid, userId).first();
}
integrations.post('/:uid/sync', async (c) => {
  const row = await loadRow(c.env, c.req.param('uid'), c.get('user').id);
  await logEvent(c.env, { integration_id: row.id });
});
integrations.post('/:uid/push', async (c) => {
  const row = await loadRow(c.env, c.req.param('uid'), c.get('user').id);
});
`;
const READER = `import { decryptCredentials } from '../integrations/secrets';
export const LIMIT = 5;
export async function readerFor(env: Env, r: Row) { return decryptCredentials(env, r.uid, r.enc); }
`;
const row = () => ({
  status: 'reviewed', scope: 'user',
  credential: [{ file: 'integrations/providers/sample.ts', line: 5, call: 'decryptCredentials(', in: 'token' }],
  check: [{ file: 'routes/integrations.ts', line: 6, call: 'loadRow(', in: 'post /:uid/sync' }],
  hosts: ['api.sample-provider.com'], links: [],
  audit: [{ file: 'routes/integrations.ts', line: 7, call: 'logEvent(', in: 'post /:uid/sync' }],
});

function tree(t) {
  const root = mkdtempSync(join(tmpdir(), 'connector-inventory-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const put = (path, text) => { mkdirSync(dirname(join(root, path)), { recursive: true }); writeFileSync(join(root, path), text); };
  const src = (path, text) => put(`cloudflare-worker/src/${path}`, text);
  src('integrations/providers/sample.ts', PROVIDER);
  src('integrations/sampleFeeds.ts', "export const FEEDS = Object.freeze(['runway']);\n");
  src('integrations/labels.ts', "export const LABELS = { runway: 'Runway' };\n");
  src('routes/integrations.ts', ROUTE);
  const ledger = (modules) => put('scripts/connector-inventory-ledger.json', JSON.stringify({ modules }));
  const sound = { 'providers/sample.ts': row(), 'sampleFeeds.ts': { status: 'reviewed', handles: 'nothing' } };
  ledger(sound);
  const run = (flag = '--check') => {
    const r = spawnSync(process.execPath, ['--no-warnings', SCRIPT, flag, '--root', root], { encoding: 'utf8' });
    return { status: r.status, out: r.stdout + r.stderr };
  };
  const refuses = (words) => { const r = run(); assert.equal(r.status, 1, r.out); assert.match(r.out, words); };
  return { root, src, ledger, sound, run, refuses, saved: () => JSON.parse(readFileSync(join(root, 'scripts/connector-inventory-ledger.json'), 'utf8')).modules };
}

test('a complete ledger passes, and a support module outside the rule needs no row', (t) => {
  const r = tree(t).run();
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /2 modules, 2 reviewed \(1 handle nothing\), 0 unreviewed/);
});

test('a module with no ledger row is refused by name, at any depth and whatever form its import takes', (t) => {
  for (const [path, text] of [
    ['providers/planted.ts', 'export const x = 1;\n'],
    ['providers/sample/part.ts', 'export const x = 1;\n'],
    ['plantedOAuth.ts', 'export const x = 1;\n'],
    ['plantedMcp.ts', 'export const x = 1;\n'],
    ['plantedHelper.ts', 'export const f = (env, r) => decryptCredentials(env, r.uid, r.enc);\n'],
    ['plantedCaller.ts', "import { read } from './providers/sample';\nexport const f = read;\n"],
    ['planted/client.ts', 'export const f = (env, r) => decryptCredentials(env, r.uid, r.enc);\n'],
    ['mappings/planted.ts', "export const f = () => fetch('/x');\n"],
    ['planted/caller.ts', "import { read } from '../providers/sample';\nexport const f = read;\n"],
    ['plantedRename.ts', "import { decryptCredentials as open } from './secrets';\nexport const f = (env, r) => open(env, r.uid, r.enc);\n"],
    ['plantedHandOn.ts', "import { decryptCredentials } from './secrets';\nexport const f = (run) => run(decryptCredentials);\n"],
    ['plantedLazyRename.ts', "export const f = async (env, r) => { const { decryptCredentials: d } = await import('./secrets'); return d(env, r.uid, r.enc); };\n"],
    ['plantedSpaceRename.ts', "import * as box from './secrets';\nconst { decryptCredentials: d } = box;\nexport const f = (env, r) => d(env, r.uid, r.enc);\n"],
    ['plantedCipher.ts', 'export const f = (key, iv, bytes) => crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, bytes);\n'],
    ['plantedRegister.ts', 'registerProvider({ key: 1 });\n'],
    ['plantedAdapter.ts', 'registerConnectorAdapter({ key: 1 });\n'],
    ['plantedLazy.ts', "export const f = () => import('./providers/sample');\n"],
    ['plantedBarrel.ts', "export * from './providers/sample';\n"],
    ['plantedNamed.ts', "export { read } from './providers/sample';\n"],
    ['plantedService.ts', "import { readerFor } from '../services/reader';\nexport const f = readerFor;\n"],
    ['plantedServiceAll.ts', "import * as reader from '../services/reader';\nexport const f = reader;\n"],
  ]) {
    const w = tree(t);
    w.src('services/reader.ts', READER);
    w.src(`integrations/${path}`, text);
    w.refuses(new RegExp(`${path.replaceAll('.', '\\.')}: no ledger row`));
  }
});

test('a module that uses none of these needs no row, wherever it is', (t) => {
  const w = tree(t);
  w.src('services/reader.ts', READER);
  w.src('integrations/mappings/stages.ts', "export const STAGES = { won: 'Won' };\n");
  w.src('integrations/limits.ts', "import { LIMIT } from '../services/reader';\nexport const MAX = LIMIT;\n");
  w.src('integrations/registry.ts', 'export function registerProvider(impl: unknown): void {}\nexport const asset = (c) => c.fetch;\n');
  w.src('index.ts', '// registerProvider( runs when each provider is imported.\nexport const x = 1;\n');
  const r = w.run();
  assert.equal(r.status, 0, r.out);
});

test('a provider registered elsewhere in the Worker needs a row, named by its path from integrations/', (t) => {
  for (const text of ['registerProvider({ key: 1 });\n', "import { registerProvider as add } from '../../integrations/registry';\nadd({ key: 1 });\n"]) {
    const w = tree(t);
    w.src('services/channels/planted.ts', text);
    w.refuses(/\.\.\/services\/channels\/planted\.ts: no ledger row/);
    w.ledger({ ...w.sound, '../services/channels/planted.ts': { status: 'unreviewed' } });
    const r = w.run();
    assert.equal(r.status, 0, r.out);
  }
});

test('a script the inventory cannot read is refused', (t) => {
  for (const path of ['providers/planted.js', 'providers/planted.mts', 'planted/view.tsx', 'planted.cjs']) {
    const w = tree(t);
    w.src(`integrations/${path}`, 'export const x = 1;\n');
    w.refuses(new RegExp(`${path.replaceAll('.', '\\.')}: the inventory reads \\.ts modules only`));
  }
});

test('a row for a module that no longer exists is refused', (t) => {
  const w = tree(t);
  rmSync(join(w.root, 'cloudflare-worker/src/integrations/providers/sample.ts'));
  w.refuses(/providers\/sample\.ts: the ledger names a module that no longer exists/);
});

test('a reviewed row must cite a line that holds the call, in the function it names', (t) => {
  const change = (fn) => { const w = tree(t); const r = row(); fn(r); w.ledger({ ...w.sound, 'providers/sample.ts': r }); return w; };
  change((r) => { r.credential[0].line = 2; }).refuses(/credential integrations\/providers\/sample\.ts:2 does not hold decryptCredentials\(/);
  change((r) => { r.check[0].line = 3; }).refuses(/check routes\/integrations\.ts:3 does not hold loadRow\(/);
  // Line 10 does hold a loadRow( call, but it is /push's.
  change((r) => { r.check[0].line = 10; }).refuses(/check routes\/integrations\.ts:10 does not hold loadRow\( in post \/:uid\/sync/);
  change((r) => { r.audit[0].line = 1; }).refuses(/audit routes\/integrations\.ts:1 does not hold logEvent\(/);
  change((r) => { r.check = []; }).refuses(/check needs at least one citation/);
  change((r) => { r.credential[0].file = 'integrations/gone.ts'; }).refuses(/names a file that does not exist/);
  change((r) => { r.credential[0] = { file: 'routes/integrations.ts', line: 6, call: 'loadRow(', in: 'post /:uid/sync' }; }).refuses(/which is not a decrypt call/);
  change((r) => { r.scope = 'everyone'; }).refuses(/scope must be one of/);
  // A check made in SQL is cited by its condition.
  const sql = change((r) => { r.check = [{ file: 'routes/integrations.ts', line: 3, call: 'user_id = ?', in: 'loadRow' }]; }).run();
  assert.equal(sql.status, 0, sql.out);
  // An audit row written in SQL is cited by its insert, and only as an audit.
  const insert = { file: 'integrations/writer.ts', line: 1, call: 'INSERT INTO integration_logs', in: 'log' };
  for (const [field, ok] of [['audit', true], ['check', false]]) {
    const w = change((r) => { r[field] = [insert]; });
    w.src('integrations/writer.ts', "export const log = (env) => env.DB.prepare('INSERT INTO integration_logs (id) VALUES (?)');\n");
    if (ok) { const r = w.run(); assert.equal(r.status, 0, r.out); } else w.refuses(/cites "INSERT INTO integration_logs", which is not a call/);
  }
});

test('a reviewed row covers every decryption and every host in its module', (t) => {
  let w = tree(t);
  w.src('integrations/providers/sample.ts', `${PROVIDER}export const again = async (env, r) => decryptCredentials(env, r.uid, r.enc);\n`);
  w.refuses(/decrypts a credential at line 9, in again, that the row does not cite/);
  w = tree(t);
  for (const scheme of ['https', 'http', 'wss']) {
    w.src('integrations/providers/sample.ts', `${PROVIDER}const MORE = '${scheme}://uploads.sample-provider.com/v2';\n`);
    w.refuses(/names uploads\.sample-provider\.com, which is in neither hosts nor links/);
  }
  for (const host of ['staging.internal', '10.0.0.1', 'sample.workers.dev']) {
    w = tree(t);
    w.ledger({ ...w.sound, 'providers/sample.ts': { ...row(), hosts: ['api.sample-provider.com', host] } });
    w.refuses(/is not a provider's public host/);
  }
  w = tree(t);
  w.ledger({ ...w.sound, 'providers/sample.ts': { ...row(), credential: 'none' } });
  w.refuses(/says it holds no credential, but it decrypts one/);
});

test('a reviewed row covers a decryption under another name, and refuses one it cannot cite', (t) => {
  const w = tree(t);
  const renamed = PROVIDER.replace('{ decryptCredentials }', '{ decryptCredentials as open }').replace('await decryptCredentials(', 'await open(');
  w.src('integrations/providers/sample.ts', renamed);
  let r = w.run();
  assert.equal(r.status, 0, r.out);
  w.src('integrations/providers/sample.ts', `${renamed}export const again = async (env, r) => open(env, r.uid, r.enc);\n`);
  w.refuses(/decrypts a credential at line 9, in again, that the row does not cite/);
  w.src('integrations/providers/sample.ts', `${PROVIDER}export const open = decryptCredentials;\n`);
  w.refuses(/names decryptCredentials at line 9 without calling it/);
  const lazy = (names, call) => `${PROVIDER}export const lazy = async (env, r) => { const { ${names} } = await import('../secrets'); return ${call}(env, r.uid, r.enc); };\n`;
  for (const text of [lazy('decryptCredentials: d', 'd'), lazy('decryptCredentials', 'decryptCredentials')]) {
    w.src('integrations/providers/sample.ts', text);
    const { out } = w.run();
    assert.match(out, /decrypts a credential at line 9, in lazy, that the row does not cite/);
    assert.doesNotMatch(out, /without calling it/);
  }
});

test('a reviewed module that builds a host when it runs says so in its row', (t) => {
  const w = tree(t);
  const hosts = (more) => w.ledger({ ...w.sound, 'providers/sample.ts': { ...row(), hosts: ['api.sample-provider.com', ...more] } });
  for (const text of ['const at = (h) => `https://${h}/v1`;\n', "const at = (h) => 'https://' + h;\n",
    'const at = (h) => `https://api.${h}.com/v1`;\n', "const at = (h) => 'https://api.' + h + '/v1';\n"]) {
    w.src('integrations/providers/sample.ts', PROVIDER + text);
    hosts([]);
    w.refuses(/builds a host at line 9/);
    for (const named of ['member-supplied', '*.sample-provider.com']) {
      hosts([named]);
      const r = w.run();
      assert.equal(r.status, 0, r.out);
    }
  }
  // A whole host is named, whatever follows it, and is not built.
  hosts([]);
  for (const text of ["const at = 'https://u@api.other-provider.com/x';\n", "const at = 'https://api.other-provider.com#x';\n"]) {
    w.src('integrations/providers/sample.ts', PROVIDER + text);
    w.refuses(/names api\.other-provider\.com, which is in neither hosts nor links/);
  }
  w.src('integrations/providers/sample.ts', `${PROVIDER}const at = 'http://203.0.113.4/x';\n`);
  w.refuses(/names 203\.0\.113\.4, which is in neither hosts nor links/);
  for (const text of ['const at = (p) => `https://api.sample-provider.com${p}`;\n', 'const at = (p) => `https://api.sample-provider.com:${p}/x`;\n']) {
    w.src('integrations/providers/sample.ts', PROVIDER + text);
    const whole = w.run();
    assert.equal(whole.status, 0, whole.out);
  }
  // Reading an address is not building one.
  w.src('integrations/providers/sample.ts', `${PROVIDER}export const safe = (u) => u.startsWith('https://');\n`);
  const r = w.run();
  assert.equal(r.status, 0, r.out);
});

test('a row that holds a credential cites the places that decrypt every connection, and an owner filter can be cited', (t) => {
  const w = tree(t);
  w.src('routes/integrations.ts', `${ROUTE}const listMine = async (c) => {
  const rows = await sql\`SELECT * FROM integrations WHERE user_id = \${c.get('user').id}\`;
  return rows.map((r) => decryptCredentials(c.env, r.uid, r.enc));
};
`);
  w.src('services/columnCipherRewrap.ts', 'export async function rewrapColumn(env, r) {\n  return decryptColumn(env, r.uid, r.enc);\n}\n');
  const list = { file: 'routes/integrations.ts', line: 14, call: 'decryptCredentials(', in: 'listMine' };
  const rewrap = { file: 'services/columnCipherRewrap.ts', line: 2, call: 'decryptColumn(', in: 'rewrapColumn' };
  const save = (more, filter = 13) => {
    const r = row();
    r.credential.push(...more);
    r.check.push({ file: 'routes/integrations.ts', line: filter, call: 'user_id = ${', in: 'listMine' });
    w.ledger({ ...w.sound, 'providers/sample.ts': r });
  };
  save([rewrap]);
  w.refuses(/does not cite listMine in routes\/integrations\.ts/);
  save([list]);
  w.refuses(/does not cite rewrapColumn in services\/columnCipherRewrap\.ts/);
  save([list, rewrap], 14);
  w.refuses(/check routes\/integrations\.ts:14 does not hold user_id = \$\{ in listMine/);
  save([list, rewrap]);
  const r = w.run();
  assert.equal(r.status, 0, r.out);
});

test('an unreviewed row passes and says nothing but its status', (t) => {
  const w = tree(t);
  w.ledger({ ...w.sound, 'providers/sample.ts': { status: 'unreviewed' } });
  const r = w.run();
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /1 unreviewed/);
  w.ledger({ ...w.sound, 'providers/sample.ts': { status: 'unreviewed', question: 'x' } });
  w.refuses(/says nothing but its status/);
  w.ledger({ ...w.sound, 'providers/sample.ts': { status: 'probably fine' } });
  w.refuses(/status must be reviewed or unreviewed/);
});

test('"handles nothing" is proved, not taken on trust', (t) => {
  for (const text of [
    'export async function f(env) { return env.X; }\n',
    "export const f = () => fetch('/x');\n",
    'registerProvider({ key: 1 });\n',
    'export const f = (e, r) => decryptCredentials(e, r.uid, r.enc);\n',
    "export { read } from './providers/sample';\n",
    "export const f = () => import('./labels');\n",
  ]) {
    const w = tree(t);
    w.src('integrations/sampleFeeds.ts', text);
    w.refuses(/sampleFeeds\.ts: the ledger says it handles nothing/);
  }
  const w = tree(t);
  w.src('integrations/sampleFeeds.ts', "export const HOST = 'https://mcp.sample-provider.com/mcp';\n");
  w.refuses(/handles nothing, but it names mcp\.sample-provider\.com/);
});

test('--relocate follows a call whose lines moved, and gives up on one that is gone', (t) => {
  const w = tree(t);
  w.src('routes/integrations.ts', `// one\n// two\n${ROUTE}`);
  assert.equal(w.run().status, 1);
  const moved = w.run('--relocate');
  assert.equal(moved.status, 0, moved.out);
  assert.equal(w.saved()['providers/sample.ts'].check[0].line, 8);
  assert.equal(w.run().status, 0);
  // The sync route loses its check: the push route's own loadRow( is not borrowed.
  w.src('routes/integrations.ts', ROUTE.replace("const row = await loadRow(c.env, c.req.param('uid'), c.get('user').id);\n  await", 'const row = {};\n  await'));
  const gone = w.run('--relocate');
  assert.equal(gone.status, 1, gone.out);
  assert.match(gone.out, /not found, review again: providers\/sample\.ts: check loadRow\( in post \/:uid\/sync/);
  assert.equal(w.run().status, 1);
});

test('the repository passes its own guard, which test:guards runs', () => {
  const r = spawnSync(process.execPath, ['--no-warnings', SCRIPT, '--check'], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.ok(GUARDS.some((g) => g.command.join(' ').includes('scripts/build-connector-inventory.mjs --check')), 'in guard-commands.json');
});
