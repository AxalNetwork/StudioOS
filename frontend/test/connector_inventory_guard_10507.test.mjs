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

test('a module with no ledger row is refused by name: a provider, a nested one, a sign-in module and one that only decrypts', (t) => {
  for (const [path, text] of [
    ['providers/planted.ts', 'export const x = 1;\n'],
    ['providers/sample/part.ts', 'export const x = 1;\n'],
    ['plantedOAuth.ts', 'export const x = 1;\n'],
    ['plantedMcp.ts', 'export const x = 1;\n'],
    ['plantedHelper.ts', 'export const f = (env, r) => decryptCredentials(env, r.uid, r.enc);\n'],
    ['plantedCaller.ts', "import { read } from './providers/sample';\nexport const f = read;\n"],
  ]) {
    const w = tree(t);
    w.src(`integrations/${path}`, text);
    w.refuses(new RegExp(`${path.replaceAll('.', '\\.')}: no ledger row`));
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
  w.src('integrations/providers/sample.ts', `${PROVIDER}const MORE = 'https://uploads.sample-provider.com/v2';\n`);
  w.refuses(/names uploads\.sample-provider\.com, which is in neither hosts nor links/);
  for (const host of ['staging.internal', '10.0.0.1', 'sample.workers.dev']) {
    w = tree(t);
    w.ledger({ ...w.sound, 'providers/sample.ts': { ...row(), hosts: ['api.sample-provider.com', host] } });
    w.refuses(/is not a provider's public host/);
  }
  w = tree(t);
  w.ledger({ ...w.sound, 'providers/sample.ts': { ...row(), credential: 'none' } });
  w.refuses(/says it holds no credential, but it decrypts one/);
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
