/**
 * CI audit, 10 Dec 2026: D1 backup success evidence is reliable.
 *
 * Runs the real steps of .github/workflows/backup-d1.yml, from the key it names to the independent copy's
 * heartbeat, in order and under the shell the workflow declares (GitHub's implicit shell is `bash -e {0}`:
 * no pipefail). Every provider is a local fake: wrangler and aws keep a "bucket" in a temporary directory,
 * age writes a marked file, sudo does nothing. No network, no Cloudflare, no outside account, no restore.
 *
 * It checks that:
 *   - an independent-copy upload that exits nonzero fails the job, emits no recovery point and moves no
 *     heartbeat, even though its output runs through `tee`;
 *   - a verified upload moves only its own database's pointers: `heartbeat-d1.json` and
 *     `heartbeat-d1-independent.json` stay the production database's (the Worker, dr-drill.sh and
 *     restore-d1.sh read them), and another database's run writes `d1/<db>/…` instead;
 *   - a legacy production pointer (no `database`, a flat key, no `exported_at`) is read and moved forward;
 *   - a run that completes after a newer one never moves a pointer back, and an unreadable pointer is never
 *     overwritten blind;
 *   - the primary export is still read back and compared before anything is published;
 *   - each heartbeat says what it proves (an upload read back), and none claims a restore;
 *   - the pointer script itself refuses a heartbeat from another database, or a key outside its own prefix,
 *     and a pointer that already names another database; it leaves no temporary file behind either way;
 *   - a run killed part-way (the primary upload mid-transfer, the pointer write, the independent copy
 *     between its daily and monthly puts) moves no pointer, its own database's or another's, and the next
 *     attempt moves it forward. A retried copy's own correctness is #10260 and #10261, not this file.
 *
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/d1_backup_pointer_evidence.test.mjs
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const YAML = createRequire(join(ROOT, 'cloudflare-worker', 'package.json'))('yaml');
const workflow = YAML.parse(readFileSync(join(ROOT, '.github/workflows/backup-d1.yml'), 'utf8'));
const JOB = workflow.jobs.backup;
const STEPS = JOB.steps;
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
  'Independent encrypted copy (D4558)',
  "Write the independent copy's heartbeat",
].map(step);

/**
 * The shell GitHub gives a step: its own `shell:`, else the job's, else the workflow's `defaults.run.shell`,
 * else the implicit `bash -e {0}`. Named `bash` is `bash --noprofile --norc -eo pipefail {0}`.
 */
function shellOf(s) {
  const named = s.shell ?? JOB.defaults?.run?.shell ?? workflow.defaults?.run?.shell;
  if (named === undefined) return ['bash', '-e', '-c'];
  assert.equal(named, 'bash', `step "${s.name}" uses a shell this harness does not model: ${named}`);
  return ['bash', '--noprofile', '--norc', '-eo', 'pipefail', '-c'];
}

const TOKEN = 'synthetic-backup-credential';
const ACCOUNT = 'fedcba9876543210'.repeat(2);
const TOKEN_ID = '0123456789abcdef'.repeat(2);
const COPY_KEY_ID = 'synthetic-copy-writer';
const BUCKET = 'studioos-backups';
const RECIPIENT = `age1${'q'.repeat(58)}`;
const PROD = 'studioos-db';
const OTHER = 'studioos-preview-db';

const FAKE_DATE = `#!/usr/bin/env node
const now = new Date(process.env.FAKE_NOW || Date.now());
const f = process.argv.slice(2).find((x) => x.startsWith('+'));
const iso = now.toISOString().replace(/\\.\\d{3}Z$/, 'Z');
if (f === '+%F') console.log(iso.slice(0, 10));
else if (f === '+%FT%TZ') console.log(iso);
else if (f === '+%s') console.log(Math.floor(now.getTime() / 1000));
else { console.error('fake date: unexpected ' + process.argv.slice(2).join(' ')); process.exit(64); }
`;

const FAKE_WRANGLER = `#!/usr/bin/env node
const fs = require('node:fs'); const path = require('node:path');
const a = process.argv.slice(2); const flag = (n) => a[a.indexOf(n) + 1];
const bucket = process.env.FAKE_BUCKET; const fault = process.env.FAULT || '';
const obj = (bk) => path.join(bucket, encodeURIComponent(bk.slice(bk.indexOf('/') + 1)));
const isPointer = (bk) => /(^|\\/)heartbeat-d1(-independent)?\\.json$/.test(bk.slice(bk.indexOf('/') + 1));
if (a[0] === 'd1' && a[1] === 'time-travel') { console.log(JSON.stringify({ bookmark: '00000085-0000024c-00004c6d-8e61117bf38d7adb71b934ebbf891683' })); process.exit(0); }
if (a[0] === 'd1' && a[1] === 'export') { fs.copyFileSync(process.env.FAKE_EXPORT, flag('--output')); console.log('Downloaded to ' + flag('--output')); process.exit(0); }
if (a[0] === 'r2' && a[1] === 'object' && a[2] === 'get') {
  if (fault === 'pointer-unreadable' && isPointer(a[3])) { console.error('Authentication error [code: 10000]'); process.exit(1); }
  const f = obj(a[3]); if (!fs.existsSync(f)) { console.error('The specified key does not exist.'); process.exit(1); }
  let b = fs.readFileSync(f);
  if (fault === 'corrupt-readback' && !isPointer(a[3])) { b = Buffer.from(b); b[0] ^= 0xff; }
  if (a.includes('--pipe')) process.stdout.write(b); else fs.writeFileSync(flag('--file'), b);
  process.exit(0);
}
// An interrupted pointer write: the runner dies before the PUT lands (an R2 PUT is all or nothing).
if (a[0] === 'r2' && a[1] === 'object' && a[2] === 'put' && fault === 'pointer-put-killed' && isPointer(a[3])) process.kill(process.pid, 'SIGKILL');
if (a[0] === 'r2' && a[1] === 'object' && a[2] === 'put') { fs.copyFileSync(flag('--file'), obj(a[3])); process.exit(0); }
console.error('fake wrangler: unexpected ' + a.join(' ')); process.exit(64);
`;

const FAKE_CURL = `#!/usr/bin/env node
const fs = require('node:fs');
if (fs.readFileSync(0, 'utf8').trim() !== 'Authorization: Bearer ${TOKEN}') process.exit(65);
console.log(JSON.stringify({ success: true, result: { status: 'active', id: '${TOKEN_ID}' } }));
`;

/** One fake for both stores: the R2 S3 endpoint (d1-backup-upload.sh) and the outside account (dr-second-copy.sh). */
const FAKE_AWS = `#!/usr/bin/env node
const fs = require('node:fs'); const path = require('node:path');
const a = process.argv.slice(2); const flag = (n) => a[a.indexOf(n) + 1];
const fault = process.env.FAULT || '';
const outside = process.env.AWS_ACCESS_KEY_ID === '${COPY_KEY_ID}';
if (outside && process.env.CLOUDFLARE_API_TOKEN) process.exit(67);
if (!outside && process.env.AWS_ACCESS_KEY_ID !== '${TOKEN_ID}') process.exit(67);
const bucket = outside ? process.env.FAKE_OUTSIDE : process.env.FAKE_BUCKET;
const file = (k) => path.join(bucket, encodeURIComponent(k));
if (a[0] === 's3api' && a[1] === 'head-object') {
  const k = flag('--key'); if (!fs.existsSync(file(k))) { console.error('An error occurred (404) when calling the HeadObject operation: Not Found'); process.exit(254); }
  if (!outside) { console.log('{}'); process.exit(0); }
  const meta = JSON.parse(fs.readFileSync(file(k) + '.meta', 'utf8'));
  console.log(JSON.stringify({ ContentLength: fs.statSync(file(k)).size, Metadata: meta })); process.exit(0);
}
if (a[0] === 's3api' && a[1] === 'put-object' && outside) {
  const k = flag('--key');
  // Killed after the daily point is stored, during the monthly put: no readback, no recovery point printed.
  if (fault === 'copy-killed-monthly' && k.includes('/monthly/')) process.kill(process.pid, 'SIGKILL');
  if (fault === 'copy-put') { console.error('An error occurred (InternalError) when calling the PutObject operation: We encountered an internal error.'); process.exit(254); }
  if (fs.existsSync(file(k))) { console.error('An error occurred (PreconditionFailed) when calling the PutObject operation (412)'); process.exit(254); }
  const meta = Object.fromEntries(flag('--metadata').split(',').map((p) => p.split('=')));
  fs.copyFileSync(flag('--body'), file(k)); fs.writeFileSync(file(k) + '.meta', JSON.stringify(meta));
  console.log('{}'); process.exit(0);
}
if (a[0] === 's3' && a[1] === 'cp' && !outside) {
  // Killed mid-transfer: half the bytes reach the key, then the process dies.
  if (fault === 'primary-cp-killed') { const b = fs.readFileSync(a[2]); fs.writeFileSync(file(a[3].replace('s3://${BUCKET}/', '')), b.subarray(0, b.length >> 1)); process.kill(process.pid, 'SIGKILL'); }
  fs.writeFileSync(file(a[3].replace('s3://${BUCKET}/', '')), fs.readFileSync(a[2])); process.exit(0);
}
console.error('fake aws: unexpected ' + a.join(' ')); process.exit(64);
`;

const FAKE_AGE = `#!/usr/bin/env node
const fs = require('node:fs'); const a = process.argv.slice(2);
fs.writeFileSync(a[a.indexOf('-o') + 1], Buffer.concat([Buffer.from('age-synthetic\\n'), fs.readFileSync(a[a.length - 1])]));
`;

function sqlExport(tag, rows) {
  const lines = ['PRAGMA defer_foreign_keys=TRUE;', 'CREATE TABLE users (id INTEGER PRIMARY KEY, email TEXT);'];
  for (let i = 1; i <= rows; i += 1) lines.push(`INSERT INTO "users" ("id","email") VALUES(${i},'member${i}.${tag}@example.test');`);
  return lines.join('\n') + '\n';
}

function harness(t) {
  const dir = mkdtempSync(join(tmpdir(), 'backup-evidence-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const bin = join(dir, 'bin');
  const bucket = join(dir, 'bucket');
  const outside = join(dir, 'outside');
  mkdirSync(bin); mkdirSync(bucket); mkdirSync(outside);
  for (const [name, body] of [['wrangler', FAKE_WRANGLER], ['aws', FAKE_AWS], ['curl', FAKE_CURL], ['age', FAKE_AGE], ['date', FAKE_DATE], ['sudo', '#!/bin/sh\nexit 0\n']]) {
    writeFileSync(join(bin, name), body, { mode: 0o755 });
  }

  /** One workflow run in its own fresh workspace. Returns where it stopped and what it published. */
  function run({ runId, attempt = 1, db = PROD, now, fault = '', copy = true }) {
    const ws = mkdtempSync(join(dir, 'ws-'));
    symlinkSync(join(ROOT, 'scripts'), join(ws, 'scripts'));
    const exportFile = join(dir, `export-${runId}.sql`);
    writeFileSync(exportFile, sqlExport(`${db}-${runId}`, 3));
    const outputs = {};
    const vars = { DR_SECOND_COPY_ENABLED: copy ? 'true' : '', DR_COPY_ENDPOINT: 'https://outside.example.test', DR_COPY_BUCKET: 'outside-recovery', DR_COPY_REGION: 'auto', DR_AGE_RECIPIENT: RECIPIENT };
    const secrets = { CLOUDFLARE_API_TOKEN: TOKEN, CLOUDFLARE_ACCOUNT_ID: ACCOUNT, DR_COPY_ACCESS_KEY_ID: COPY_KEY_ID, DR_COPY_SECRET_ACCESS_KEY: 'synthetic-copy-secret' };
    const evaluate = (v) => String(v)
      .replace(/\$\{\{\s*steps\.(\w+)\.outputs\.(\w+)\s*\}\}/g, (_, s, k) => outputs[s]?.[k] ?? '')
      .replace(/\$\{\{\s*secrets\.(\w+)\s*\}\}/g, (_, k) => secrets[k] ?? '')
      .replace(/\$\{\{\s*vars\.(\w+)\s*\}\}/g, (_, k) => vars[k] ?? '');
    const ran = [];
    for (const s of SEQUENCE) {
      if (s.if !== undefined) {
        assert.equal(s.if, "vars.DR_SECOND_COPY_ENABLED == 'true'", `step "${s.name}" has a condition this harness does not model`);
        if (!copy) continue;
      }
      const out = join(ws, 'github_output');
      writeFileSync(out, '');
      const env = {
        PATH: `${bin}:${process.env.PATH}`, HOME: ws, FAKE_BUCKET: bucket, FAKE_OUTSIDE: outside, FAKE_EXPORT: exportFile,
        FAKE_NOW: now, FAULT: fault, GITHUB_OUTPUT: out, GITHUB_RUN_ID: String(runId), GITHUB_RUN_ATTEMPT: String(attempt),
        TARGET_DB: db, BACKUP_BUCKET: BUCKET, NODE_OPTIONS: '--preserve-symlinks --preserve-symlinks-main',
      };
      for (const [k, v] of Object.entries(s.env || {})) env[k] = evaluate(v);
      const [sh, ...args] = shellOf(s);
      const r = spawnSync(sh, [...args, s.run], { cwd: ws, env, encoding: 'utf8' });
      assert.ifError(r.error);
      const text = r.stdout + r.stderr;
      assert.ok(!text.includes(TOKEN), 'the credential never reaches the log');
      ran.push(s.name);
      if (s.id) {
        outputs[s.id] = {};
        for (const line of readFileSync(out, 'utf8').split('\n')) {
          const i = line.indexOf('=');
          if (i > 0) outputs[s.id][line.slice(0, i)] = line.slice(i + 1);
        }
      }
      if (r.status !== 0) return { ok: false, failedAt: s.name, outputs, text, ran };
    }
    return { ok: true, outputs, key: outputs.name.key, ran };
  }

  const object = (key) => join(bucket, encodeURIComponent(key));
  const json = (key) => (existsSync(object(key)) ? JSON.parse(readFileSync(object(key), 'utf8')) : null);
  const put = (key, body) => writeFileSync(object(key), JSON.stringify(body));
  const outsideKeys = () => readdirSync(outside).filter((n) => !n.endsWith('.meta')).map(decodeURIComponent).sort();
  /** The pointer script alone, with its own empty TMPDIR so a leftover temporary file is visible. */
  function pointer(key, body, { fault = '' } = {}) {
    const tmp = mkdtempSync(join(dir, 'tmp-'));
    const hb = join(dir, `hb-${Math.random().toString(36).slice(2)}.json`);
    writeFileSync(hb, JSON.stringify(body));
    const r = spawnSync('bash', [join(ROOT, 'scripts/d1-heartbeat-pointer.sh'), key, hb], {
      encoding: 'utf8',
      env: { PATH: `${bin}:${process.env.PATH}`, FAKE_BUCKET: bucket, FAULT: fault, BACKUP_BUCKET: BUCKET, TMPDIR: tmp, NODE_OPTIONS: '--preserve-symlinks --preserve-symlinks-main' },
    });
    return { status: r.status, text: r.stdout + r.stderr, leftovers: readdirSync(tmp) };
  }
  return { run, json, put, outsideKeys, pointer };
}

const T = (h) => `2026-12-${String(h).padStart(2, '0')}T02:10:00Z`;

test('a failed independent-copy upload fails the job through tee: no recovery point, no heartbeat moved', (t) => {
  const h = harness(t);
  const good = h.run({ runId: 1, now: T(8) });
  assert.ok(good.ok, good.text);
  const before = h.json('heartbeat-d1-independent.json');
  assert.match(before.key, /^d1\/studioos-db\/daily\/2026-12-08T02-10-00Z$/);

  const r = h.run({ runId: 2, now: T(9), fault: 'copy-put' });
  assert.equal(r.ok, false, 'the job fails');
  assert.equal(r.failedAt, 'Independent encrypted copy (D4558)', r.text);
  assert.equal(r.outputs.second_copy?.point ?? '', '', 'no recovery point is emitted');
  assert.ok(!r.ran.includes("Write the independent copy's heartbeat"), 'the heartbeat step never runs');
  assert.deepEqual(h.json('heartbeat-d1-independent.json'), before, 'the independent heartbeat still names the last copy that was made');
  assert.ok(!h.outsideKeys().some((k) => k.includes('2026-12-09')), 'nothing for the failed point is in the outside store');
});

test('a verified upload moves only its own database: alternating runs never touch the other database\'s pointers', (t) => {
  const h = harness(t);
  const runs = [[1, PROD, 1], [2, OTHER, 2], [3, PROD, 3], [4, OTHER, 4]];
  for (const [runId, db, day] of runs) {
    const r = h.run({ runId, db, now: T(day) });
    assert.ok(r.ok, `${db} run ${runId}: ${r.text}`);
  }
  const prod = h.json('heartbeat-d1.json');
  assert.equal(prod.key, `d1/${PROD}/backup-2026-12-03-3-1.sql`, 'the production pointer names production\'s newest backup');
  assert.equal(prod.database, PROD);
  assert.equal(prod.exported_at, T(3));
  const other = h.json(`d1/${OTHER}/heartbeat-d1.json`);
  assert.equal(other.key, `d1/${OTHER}/backup-2026-12-04-4-1.sql`);
  assert.equal(other.database, OTHER);
  assert.equal(h.json('heartbeat-d1-independent.json').key, `d1/${PROD}/daily/2026-12-03T02-10-00Z`);
  assert.equal(h.json(`d1/${OTHER}/heartbeat-d1-independent.json`).key, `d1/${OTHER}/daily/2026-12-04T02-10-00Z`);
  assert.equal(h.json(`d1/${PROD}/heartbeat-d1.json`), null, 'production keeps its legacy pointer, not a second one');

  // The production pointer is still what its readers accept (dr-drill.sh's own pattern, read from the script).
  const drill = readFileSync(join(ROOT, 'scripts/dr-drill.sh'), 'utf8');
  const pattern = drill.match(/if ! \[\[ "\$\{LATEST_KEY\}" =~ (\^d1\/\S+\$) \]\]/)?.[1];
  assert.ok(pattern, 'dr-drill.sh still states the key pattern it accepts');
  const check = spawnSync('bash', ['-c', `[[ "$1" =~ ${pattern} ]]`, '_', prod.key]);
  assert.equal(check.status, 0, `the drill accepts ${prod.key}`);
});

test('a legacy production pointer is read and moved forward', (t) => {
  const h = harness(t);
  // As written before D7127 and before this change: a flat key, no database, and (older still) no exported_at.
  const legacies = [
    { schema_version: 1, at: '2026-09-14T02:11:00Z', source: 'gha', kind: 'd1', key: 'd1/backup-2026-09-14.sql', size_bytes: 10, exported_at: '2026-09-14T02:10:00Z' },
    { at: '2026-08-01T02:11:00Z', source: 'gha', kind: 'd1', key: 'd1/backup-2026-08-01.sql', size_bytes: 10 },
  ];
  for (const [i, legacy] of legacies.entries()) {
    h.put('heartbeat-d1.json', legacy);
    const r = h.run({ runId: 70 + i, now: T(10 + i), copy: false });
    assert.ok(r.ok, r.text);
    assert.equal(h.json('heartbeat-d1.json').key, `d1/${PROD}/backup-2026-12-${10 + i}-${70 + i}-1.sql`);
  }
});

test('out-of-order completion: an older run finishing last never moves a pointer back', (t) => {
  const h = harness(t);
  // Run 21 exported first but finishes after run 22, which exported later.
  assert.ok(h.run({ runId: 22, now: T(6) }).ok);
  const late = h.run({ runId: 21, now: T(5) });
  assert.ok(late.ok, `the older run still succeeds: its backup is verified and kept (${late.text})`);
  assert.equal(h.json('heartbeat-d1.json').key, `d1/${PROD}/backup-2026-12-06-22-1.sql`);
  assert.equal(h.json('heartbeat-d1.json').exported_at, T(6));
  assert.equal(h.json('heartbeat-d1-independent.json').exported_at, T(6));
  assert.ok(h.outsideKeys().some((k) => k.includes('2026-12-05')), 'the older point is still copied outside');
});

test('a pointer that cannot be read is never overwritten blind', (t) => {
  const h = harness(t);
  assert.ok(h.run({ runId: 1, now: T(1), copy: false }).ok);
  const before = h.json('heartbeat-d1.json');
  const r = h.run({ runId: 2, now: T(2), copy: false, fault: 'pointer-unreadable' });
  assert.equal(r.ok, false);
  assert.equal(r.failedAt, 'Write D1 heartbeat marker', r.text);
  assert.deepEqual(h.json('heartbeat-d1.json'), before);
});

test('the primary export is still read back first: a corrupt readback publishes no manifest and moves nothing', (t) => {
  const h = harness(t);
  assert.ok(h.run({ runId: 1, now: T(1) }).ok);
  const before = [h.json('heartbeat-d1.json'), h.json('heartbeat-d1-independent.json')];
  const r = h.run({ runId: 2, now: T(2), fault: 'corrupt-readback' });
  assert.equal(r.ok, false);
  assert.equal(r.failedAt, 'Read the upload back and check it, then upload the manifest');
  assert.equal(h.json(`d1/${PROD}/backup-2026-12-02-2-1.manifest.json`), null);
  assert.deepEqual([h.json('heartbeat-d1.json'), h.json('heartbeat-d1-independent.json')], before);
});

test('each heartbeat says it proves an upload that was read back, and none claims a restore', (t) => {
  const h = harness(t);
  assert.ok(h.run({ runId: 1, now: T(1) }).ok);
  const d1 = h.json('heartbeat-d1.json');
  const ind = h.json('heartbeat-d1-independent.json');
  assert.equal(d1.evidence, 'upload_read_back_sha256');
  assert.equal(ind.evidence, 'upload_head_sha256');
  for (const hb of [d1, ind]) {
    assert.equal(hb.database, PROD);
    assert.ok(!Object.keys(hb).some((k) => /restor|drill/i.test(k)), `no restore claim in ${JSON.stringify(hb)}`);
  }
});

test('the tee step fails closed by three separate guards, and a malformed target_db names no key', (t) => {
  // Each guard alone stops a failed copy from becoming evidence (the run above removes all three at once).
  assert.equal(JOB.defaults?.run?.shell, 'bash', 'the job runs every step with pipefail');
  const copy = step('Independent encrypted copy (D4558)').run;
  assert.match(copy, /^set -o pipefail$/m, 'the copy step sets pipefail itself');
  assert.match(copy, /if \[\[ ! "\$\{POINT\}" =~ \^\[A-Za-z0-9\._\/-\]\+\/daily\//, 'only a daily recovery-point line becomes `point`');
  const h = harness(t);
  for (const db of ['../studioos-db', 'Studioos-DB', 'db;rm', '']) {
    const r = h.run({ runId: 9, db, now: T(9), copy: false });
    assert.equal(r.ok, false, `target_db ${JSON.stringify(db)} is refused`);
    assert.equal(r.failedAt, 'Compute backup filename');
    assert.equal(h.json('heartbeat-d1.json'), null);
  }
});

test('interrupted: the primary upload killed mid-transfer moves no pointer, and the re-run attempt does', (t) => {
  const h = harness(t);
  assert.ok(h.run({ runId: 1, now: T(1) }).ok);
  const before = [h.json('heartbeat-d1.json'), h.json('heartbeat-d1-independent.json')];
  const r = h.run({ runId: 2, now: T(2), fault: 'primary-cp-killed' });
  assert.equal(r.ok, false, 'the job fails');
  assert.equal(r.failedAt, 'Upload to R2 (studioos-backups)', r.text);
  assert.equal(h.json(`d1/${PROD}/backup-2026-12-02-2-1.manifest.json`), null, 'no manifest names the half-written key');
  assert.deepEqual([h.json('heartbeat-d1.json'), h.json('heartbeat-d1-independent.json')], before, 'both pointers still name run 1');
  assert.ok(!h.outsideKeys().some((k) => k.includes('2026-12-02')), 'nothing is copied outside for the interrupted run');

  const again = h.run({ runId: 2, attempt: 2, now: T(2) });
  assert.ok(again.ok, again.text);
  assert.equal(h.json('heartbeat-d1.json').key, `d1/${PROD}/backup-2026-12-02-2-2.sql`, 'the re-run writes its own key, never the half-written one');
  assert.equal(h.json('heartbeat-d1-independent.json').exported_at, T(2));
});

test('interrupted: a pointer write killed before it lands leaves the old pointer whole, and the re-run moves it', (t) => {
  const h = harness(t);
  assert.ok(h.run({ runId: 1, now: T(1) }).ok);
  const before = h.json('heartbeat-d1.json');
  const r = h.run({ runId: 2, now: T(2), fault: 'pointer-put-killed' });
  assert.equal(r.ok, false);
  assert.equal(r.failedAt, 'Write D1 heartbeat marker', r.text);
  assert.deepEqual(h.json('heartbeat-d1.json'), before, 'the pointer still parses and names run 1');
  assert.ok(h.json(`d1/${PROD}/backup-2026-12-02-2-1.manifest.json`), 'the verified backup and its manifest are kept');
  assert.ok(!r.ran.includes('Independent encrypted copy (D4558)'), 'no independent copy follows a failed pointer write');

  const again = h.run({ runId: 2, attempt: 2, now: T(2) });
  assert.ok(again.ok, again.text);
  assert.equal(h.json('heartbeat-d1.json').exported_at, T(2));
});

test('interrupted: an independent copy killed between its daily and monthly puts moves no pointer of any database', (t) => {
  const h = harness(t);
  assert.ok(h.run({ runId: 1, db: PROD, now: T(1) }).ok);
  assert.ok(h.run({ runId: 2, db: OTHER, now: T(1) }).ok);
  const snapshot = () => [
    h.json('heartbeat-d1.json'), h.json('heartbeat-d1-independent.json'),
    h.json(`d1/${OTHER}/heartbeat-d1.json`), h.json(`d1/${OTHER}/heartbeat-d1-independent.json`),
  ];
  const before = snapshot();
  // A new month, so the copy has a monthly put to be killed in.
  const r = h.run({ runId: 3, db: OTHER, now: '2027-01-02T02:10:00Z', fault: 'copy-killed-monthly' });
  assert.equal(r.ok, false, 'the job fails although the daily point was stored');
  assert.equal(r.failedAt, 'Independent encrypted copy (D4558)', r.text);
  assert.equal(r.outputs.second_copy?.point ?? '', '', 'no recovery point is emitted');
  assert.ok(h.outsideKeys().some((k) => k.startsWith(`d1/${OTHER}/daily/2027-01-02`)), 'the daily put had landed before the kill');
  const after = snapshot();
  assert.deepEqual(after[0], before[0], "production's pointer is untouched");
  assert.deepEqual(after[1], before[1], "production's independent pointer is untouched");
  assert.deepEqual(after[3], before[3], "the interrupted database's independent pointer still names its last verified copy");
  assert.equal(after[2].exported_at, '2027-01-02T02:10:00Z', 'its primary pointer moved: that upload was read back before the copy began');
});

const hb = (db, day, extra = {}) => ({ schema_version: 1, kind: 'd1', database: db, key: `d1/${db}/backup-2026-12-${String(day).padStart(2, '0')}-${day}-1.sql`, exported_at: T(day), evidence: 'upload_read_back_sha256', ...extra });

test("isolation: the pointer script refuses another database's heartbeat for a pointer, whoever calls it", (t) => {
  const h = harness(t);
  h.put('heartbeat-d1.json', hb(PROD, 1));
  h.put(`d1/${OTHER}/heartbeat-d1.json`, hb(OTHER, 1));
  const before = [h.json('heartbeat-d1.json'), h.json(`d1/${OTHER}/heartbeat-d1.json`)];
  const refused = [
    ['heartbeat-d1.json', hb(OTHER, 5), "another database's heartbeat on production's pointer"],
    ['heartbeat-d1-independent.json', { ...hb(OTHER, 5), kind: 'd1_independent', key: `d1/${OTHER}/daily/2026-12-05T02-10-00Z` }, "another database's copy on production's independent pointer"],
    [`d1/${OTHER}/heartbeat-d1.json`, hb(PROD, 5), "production's heartbeat on another database's pointer"],
    ['heartbeat-d1.json', hb(PROD, 5, { key: `d1/${OTHER}/backup-2026-12-05-5-1.sql` }), "production's name on another database's key"],
    ['heartbeat-d1.json', hb(PROD, 5, { database: undefined }), 'a heartbeat that names no database'],
    [`d1/${OTHER}/heartbeat-d1.json`, hb(OTHER, 5, { key: `d1/${OTHER}-x/backup.sql` }), 'a key under a look-alike prefix'],
  ];
  for (const [key, body, why] of refused) {
    const r = h.pointer(key, body);
    assert.equal(r.status, 1, `${why} is refused: ${r.text}`);
    assert.match(r.text, /It is not moved/);
    assert.deepEqual(r.leftovers, [], `${why}: no temporary file is left`);
  }
  assert.deepEqual([h.json('heartbeat-d1.json'), h.json(`d1/${OTHER}/heartbeat-d1.json`)], before, 'neither pointer moved');

  const ok = h.pointer(`d1/${OTHER}/heartbeat-d1.json`, hb(OTHER, 5));
  assert.equal(ok.status, 0, ok.text);
  assert.equal(h.json(`d1/${OTHER}/heartbeat-d1.json`).exported_at, T(5), 'its own heartbeat still moves it');
  assert.deepEqual(h.json('heartbeat-d1.json'), before[0], "and production's is untouched");
});

test('isolation: a pointer that already names another database is left for a person, not overwritten', (t) => {
  const h = harness(t);
  h.put('heartbeat-d1.json', hb(OTHER, 1));   // written wrongly by an older build of the workflow
  const r = h.pointer('heartbeat-d1.json', hb(PROD, 2));
  assert.equal(r.status, 1, r.text);
  assert.match(r.text, /already names database 'studioos-preview-db'/);
  assert.equal(h.json('heartbeat-d1.json').database, OTHER, 'it is left as found');
});

test('cleanup: the pointer script leaves no temporary file when it moves, keeps, or refuses', (t) => {
  const h = harness(t);
  const cases = [
    ['moved', () => h.pointer('heartbeat-d1.json', hb(PROD, 3)), 0],
    ['kept (older)', () => h.pointer('heartbeat-d1.json', hb(PROD, 2)), 0],
    ['refused (unreadable)', () => h.pointer('heartbeat-d1.json', hb(PROD, 4), { fault: 'pointer-unreadable' }), 1],
    // wrangler is killed mid-PUT: the step fails with the child's signal status (137), and the trap still runs.
    ['killed while writing', () => h.pointer('heartbeat-d1.json', hb(PROD, 4), { fault: 'pointer-put-killed' }), 'nonzero'],
  ];
  for (const [label, go, status] of cases) {
    const r = go();
    if (status === 'nonzero') assert.notEqual(r.status, 0, `${label}: ${r.text}`);
    else assert.equal(r.status, status, `${label}: ${r.text}`);
    assert.deepEqual(r.leftovers, [], `${label}: TMPDIR is empty afterwards`);
  }
  assert.equal(h.json('heartbeat-d1.json').exported_at, T(3), 'only the newer heartbeat moved it');
});
