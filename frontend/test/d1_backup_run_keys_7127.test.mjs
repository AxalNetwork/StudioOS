/**
 * D7127 (#7127): a same-day backup run never touches the recovery point the heartbeat already advertises.
 *
 * Runs the real steps of .github/workflows/backup-d1.yml, from the key it names to the heartbeat, in order,
 * against fake wrangler, aws and curl binaries that keep a local "bucket" in a temporary directory. No
 * network, no R2, no Cloudflare credential. Each case first publishes a verified point, then runs again the
 * same day with one fault injected (a multipart failure, a wrong upload, a short or corrupt readback, a
 * failed manifest write, a key that already exists) and checks that the heartbeat still names the earlier
 * point, and that the earlier object and manifest still verify with scripts/d1-backup-manifest.mjs.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const YAML = createRequire(join(ROOT, 'cloudflare-worker', 'package.json'))('yaml');
const workflow = YAML.parse(readFileSync(join(ROOT, '.github/workflows/backup-d1.yml'), 'utf8'));
const STEPS = workflow.jobs.backup.steps;
const step = (name) => {
  const s = STEPS.find((x) => x.name === name);
  assert.ok(s, `backup-d1.yml has a step named "${name}"`);
  return s;
};
const SEQUENCE = [
  'Compute backup filename',
  'Record the Time Travel bookmark before the export',
  'Export D1 → SQL',
  "Build the backup's manifest",
  'Upload to R2 (studioos-backups)',
  'Read the upload back and check it, then upload the manifest',
  'Write D1 heartbeat marker',
].map(step);

const TOKEN = 'synthetic-backup-credential';
const ACCOUNT = 'fedcba9876543210'.repeat(2);
const TOKEN_ID = '0123456789abcdef'.repeat(2);
const BUCKET = 'studioos-backups';

const FAKE_WRANGLER = `#!/usr/bin/env node
const fs = require('node:fs'); const path = require('node:path');
const a = process.argv.slice(2); const flag = (n) => a[a.indexOf(n) + 1];
const bucket = process.env.FAKE_BUCKET; const fault = process.env.FAULT || '';
const obj = (bk) => path.join(bucket, encodeURIComponent(bk.slice(bk.indexOf('/') + 1)));
if (a[0] === 'd1' && a[1] === 'time-travel') { console.log(JSON.stringify({ bookmark: '00000085-0000024c-00004c6d-8e61117bf38d7adb71b934ebbf891683' })); process.exit(0); }
if (a[0] === 'd1' && a[1] === 'export') { fs.copyFileSync(process.env.FAKE_EXPORT, flag('--output')); console.log('Downloaded to ' + flag('--output')); process.exit(0); }
if (a[0] === 'r2' && a[1] === 'object' && a[2] === 'get') {
  const f = obj(a[3]); if (!fs.existsSync(f)) { console.error('The specified key does not exist.'); process.exit(1); }
  let b = fs.readFileSync(f);
  if (fault === 'short-readback') b = b.subarray(0, b.length - 7);
  if (fault === 'corrupt-readback') { b = Buffer.from(b); b[0] ^= 0xff; }
  fs.writeFileSync(flag('--file'), b); process.exit(0);
}
if (a[0] === 'r2' && a[1] === 'object' && a[2] === 'put') {
  if (fault === 'manifest-put' && a[3].endsWith('.manifest.json')) { console.error('put refused'); process.exit(1); }
  fs.copyFileSync(flag('--file'), obj(a[3])); process.exit(0);
}
console.error('fake wrangler: unexpected ' + a.join(' ')); process.exit(64);
`;

const FAKE_CURL = `#!/usr/bin/env node
const fs = require('node:fs');
if (fs.readFileSync(0, 'utf8').trim() !== 'Authorization: Bearer ${TOKEN}') process.exit(65);
console.log(JSON.stringify({ success: true, result: { status: 'active', id: '${TOKEN_ID}' } }));
`;

const FAKE_AWS = `#!/usr/bin/env node
const fs = require('node:fs'); const path = require('node:path');
const a = process.argv.slice(2); const flag = (n) => a[a.indexOf(n) + 1];
const bucket = process.env.FAKE_BUCKET; const fault = process.env.FAULT || '';
if (process.env.AWS_ACCESS_KEY_ID !== '${TOKEN_ID}' || process.env.CLOUDFLARE_API_TOKEN) process.exit(67);
if (a[0] === 's3api' && a[1] === 'head-object') {
  if (fs.existsSync(path.join(bucket, encodeURIComponent(flag('--key'))))) { console.log('{}'); process.exit(0); }
  console.error('An error occurred (404) when calling the HeadObject operation: Not Found'); process.exit(254);
}
if (a[0] === 's3' && a[1] === 'cp') {
  const dest = a[3].replace('s3://${BUCKET}/', '');
  // A multipart transfer that fails before CompleteMultipartUpload leaves no object at the key.
  if (fault === 'part-failure') { console.error('upload failed: part 12 rejected'); process.exit(1); }
  let b = fs.readFileSync(a[2]);
  if (fault === 'wrong-upload') { b = Buffer.from(b); b[b.length - 2] ^= 0x01; }
  fs.writeFileSync(path.join(bucket, encodeURIComponent(dest)), b); process.exit(0);
}
console.error('fake aws: unexpected ' + a.join(' ')); process.exit(64);
`;

function sqlExport(day, rows) {
  const lines = ['PRAGMA defer_foreign_keys=TRUE;', 'CREATE TABLE users (id INTEGER PRIMARY KEY, email TEXT);'];
  for (let i = 1; i <= rows; i += 1) lines.push(`INSERT INTO "users" ("id","email") VALUES(${i},'member${i}.${day}@example.test');`);
  return lines.join('\n') + '\n';
}

function harness(t) {
  const dir = mkdtempSync(join(tmpdir(), 'backup-7127-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const bin = join(dir, 'bin');
  const bucket = join(dir, 'bucket');
  mkdirSync(bin); mkdirSync(bucket);
  writeFileSync(join(bin, 'wrangler'), FAKE_WRANGLER, { mode: 0o755 });
  writeFileSync(join(bin, 'aws'), FAKE_AWS, { mode: 0o755 });
  writeFileSync(join(bin, 'curl'), FAKE_CURL, { mode: 0o755 });

  /** One workflow run in its own fresh workspace, as a hosted runner gives it. */
  function run({ runId, attempt = '1', rows = 3, fault = '' } = {}) {
    const ws = mkdtempSync(join(dir, 'ws-'));
    symlinkSync(join(ROOT, 'scripts'), join(ws, 'scripts'));
    const exportFile = join(ws, '..', `export-${runId}-${attempt}.sql`);
    writeFileSync(exportFile, sqlExport(`${runId}-${attempt}`, rows));
    const outputs = {};
    const evaluate = (v) => String(v)
      .replace(/\$\{\{\s*steps\.(\w+)\.outputs\.(\w+)\s*\}\}/g, (_, s, k) => outputs[s]?.[k] ?? '')
      .replace(/\$\{\{\s*secrets\.CLOUDFLARE_API_TOKEN\s*\}\}/g, TOKEN)
      .replace(/\$\{\{\s*secrets\.CLOUDFLARE_ACCOUNT_ID\s*\}\}/g, ACCOUNT);
    for (const s of SEQUENCE) {
      const out = join(ws, 'github_output');
      writeFileSync(out, '');
      const env = {
        PATH: `${bin}:${process.env.PATH}`, HOME: ws, FAKE_BUCKET: bucket, FAKE_EXPORT: exportFile, FAULT: fault,
        GITHUB_OUTPUT: out, GITHUB_RUN_ID: runId ?? '', GITHUB_RUN_ATTEMPT: attempt,
        TARGET_DB: 'studioos-db', BACKUP_BUCKET: BUCKET,
        // The workspace's scripts/ is a link to this checkout's; keep its path so the main-module check holds.
        NODE_OPTIONS: '--preserve-symlinks --preserve-symlinks-main',
      };
      for (const [k, v] of Object.entries(s.env || {})) env[k] = evaluate(v);
      // GitHub's default bash shell: `bash --noprofile --norc -eo pipefail {0}`.
      const r = spawnSync('bash', ['--noprofile', '--norc', '-eo', 'pipefail', '-c', s.run], { cwd: ws, env, encoding: 'utf8' });
      assert.ifError(r.error);
      const text = r.stdout + r.stderr;
      assert.ok(!text.includes(TOKEN), 'the credential never reaches the log');
      if (r.status !== 0) return { ok: false, failedAt: s.name, outputs, text };
      if (s.id) {
        outputs[s.id] = {};
        for (const line of readFileSync(out, 'utf8').split('\n')) {
          const i = line.indexOf('=');
          if (i > 0) outputs[s.id][line.slice(0, i)] = line.slice(i + 1);
        }
      }
    }
    return { ok: true, outputs, key: outputs.name.key };
  }

  const object = (key) => join(bucket, encodeURIComponent(key));
  const read = (key) => (existsSync(object(key)) ? readFileSync(object(key)) : null);
  const heartbeat = () => JSON.parse(read('heartbeat-d1.json').toString('utf8'));
  const keys = () => readdirSync(bucket).map(decodeURIComponent).sort();
  /** The pair the heartbeat advertises, checked the way restore-d1.sh and the drill check it. */
  function advertisedPointRestores() {
    const hb = heartbeat();
    const sql = join(dir, 'restore.sql');
    const manifest = join(dir, 'restore.manifest.json');
    writeFileSync(sql, read(hb.key));
    writeFileSync(manifest, read(hb.manifest_key));
    const r = spawnSync(process.execPath, [join(ROOT, 'scripts/d1-backup-manifest.mjs'), 'verify', sql, manifest,
      '--key', hb.key, '--migrations', join(ROOT, 'cloudflare-worker/sql/migrations')], { encoding: 'utf8' });
    return { status: r.status, out: r.stdout + r.stderr, hb };
  }
  return { run, read, heartbeat, keys, advertisedPointRestores };
}

const sha = (b) => createHash('sha256').update(b).digest('hex');

test('the workflow names one key per run: the date, the run id and the attempt', () => {
  const run = step('Compute backup filename').run;
  assert.match(run, /RUN="\$\{GITHUB_RUN_ID\}-\$\{GITHUB_RUN_ATTEMPT\}"/);
  assert.match(run, /key=d1\/\$\{TARGET_DB\}\/backup-\$\{DATE\}-\$\{RUN\}\.sql/);
});

test('two runs on the same day write two objects, and the heartbeat moves only to the newer verified one', (t) => {
  const h = harness(t);
  const first = h.run({ runId: '47809707458' });
  assert.ok(first.ok, `${first.failedAt}: ${first.text}`);
  const firstBytes = h.read(first.key);
  const second = h.run({ runId: '47809707459', rows: 5 });
  assert.ok(second.ok, second.text);
  assert.notEqual(first.key, second.key);
  assert.match(first.key, /^d1\/studioos-db\/backup-\d{4}-\d{2}-\d{2}-47809707458-1\.sql$/);
  assert.match(second.key, /^d1\/studioos-db\/backup-\d{4}-\d{2}-\d{2}-47809707459-1\.sql$/);
  assert.equal(h.heartbeat().key, second.key);
  assert.equal(sha(h.read(first.key)), sha(firstBytes), 'the earlier point is untouched');
  assert.ok(h.read(first.key.replace(/\.sql$/, '.manifest.json')), 'the earlier manifest is kept');
  const r = h.advertisedPointRestores();
  assert.equal(r.status, 0, r.out);
});

const FAULTS = [
  ['part-failure', 'Upload to R2 (studioos-backups)', 'a multipart transfer that fails before it completes'],
  ['wrong-upload', 'Read the upload back and check it, then upload the manifest', 'an upload whose bytes differ from the export (digest mismatch)'],
  ['short-readback', 'Read the upload back and check it, then upload the manifest', 'a short readback'],
  ['corrupt-readback', 'Read the upload back and check it, then upload the manifest', 'a corrupt readback'],
  ['manifest-put', 'Read the upload back and check it, then upload the manifest', 'a failed manifest write'],
];

for (const [fault, failsAt, what] of FAULTS) {
  test(`a same-day retry with ${what} leaves the advertised point restorable`, (t) => {
    const h = harness(t);
    const first = h.run({ runId: '47809707458' });
    assert.ok(first.ok, first.text);
    const before = { hb: h.heartbeat(), sql: sha(h.read(first.key)), manifest: sha(h.read(first.key.replace(/\.sql$/, '.manifest.json'))) };

    // The retry: the same run's second attempt, as "Re-run failed jobs" makes it.
    const retry = h.run({ runId: '47809707458', attempt: '2', rows: 4, fault });
    assert.equal(retry.ok, false, `the retry must fail on ${fault}`);
    assert.equal(retry.failedAt, failsAt);

    assert.deepEqual(h.heartbeat(), before.hb, 'the heartbeat still names the earlier point');
    assert.equal(sha(h.read(first.key)), before.sql, 'the advertised object is untouched');
    assert.equal(sha(h.read(first.key.replace(/\.sql$/, '.manifest.json'))), before.manifest, 'its manifest is untouched');
    assert.equal(h.read(retry.outputs.name.key.replace(/\.sql$/, '.manifest.json')), null, 'nothing vouches for the failed attempt');
    const r = h.advertisedPointRestores();
    assert.equal(r.status, 0, r.out);
  });
}

test('a run whose key already holds an object stops before uploading and changes nothing', (t) => {
  const h = harness(t);
  const first = h.run({ runId: '47809707458' });
  assert.ok(first.ok, first.text);
  const before = { keys: h.keys(), sql: sha(h.read(first.key)), hb: h.heartbeat() };
  const again = h.run({ runId: '47809707458', rows: 9 }); // the same run id and attempt
  assert.equal(again.ok, false);
  assert.equal(again.failedAt, 'Upload to R2 (studioos-backups)');
  assert.match(again.text, /already exists; a backup is never written over/);
  assert.deepEqual(h.keys(), before.keys);
  assert.equal(sha(h.read(first.key)), before.sql);
  assert.deepEqual(h.heartbeat(), before.hb);
});

test('a run without a run id names no key and uploads nothing', (t) => {
  const h = harness(t);
  const r = h.run({ runId: '' });
  assert.equal(r.ok, false);
  assert.equal(r.failedAt, 'Compute backup filename');
  assert.deepEqual(h.keys(), []);
});

/** The key pattern a script accepts, read from the script itself and run by bash. */
function accepts(script, key) {
  const src = readFileSync(join(ROOT, script), 'utf8');
  const m = src.match(/\[\[ "\$\{LATEST_KEY\}" =~ (\^d1\/[^\s]+\$) \]\]/);
  assert.ok(m, `${script} checks the backup key with a pattern`);
  const r = spawnSync('bash', ['-c', `[[ "$1" =~ ${m[1]} ]]`, '_', key]);
  return r.status === 0;
}

for (const script of ['scripts/dr-drill.sh', 'scripts/restore-d1.sh']) {
  test(`${script} accepts a per-run key and every older shape, and nothing else`, () => {
    for (const key of ['d1/studioos-db/backup-2026-12-08-47809707458-1.sql', 'd1/studioos-db/backup-2026-12-07.sql', 'd1/backup-2026-09-14.sql']) {
      assert.ok(accepts(script, key), key);
    }
    for (const key of ['d1/studioos-db/backup-2026-12-08-abc-1.sql', 'd1/studioos-db/backup-2026-12-08-1.sql',
      'd1/studioos-db/backup-2026-12-08-1-1.sql.manifest.json', 'heartbeat-d1.json', 'd1/studioos-db/backup-2026-12-08-1-1.sql/../x.sql']) {
      assert.ok(!accepts(script, key), key);
    }
  });
}
