/**
 * #5571 (D5571 part 4): the D1 start-reservation store the three disabled executor adapters share, on the migrated
 * schema (`loadSchema`) through the D1 binding shim that runs the real SQL. No provider account, no binding.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/executor_start_reservations_5571.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { SCHEMA_OPTIONS, loadSchema } from './_schema_once.mjs';
import { d1Over } from './_d1_sqlite.mjs';
import { createD1StartReservations, RESERVATION_KEY_MAX } from '../src/services/agents/executorStartReservations.ts';
import { createAzureJobsExecutor, type ArmRequest, type ArmResponse, type AzureJobsConfig } from '../src/services/agents/azureJobsExecutor.ts';
import { specFixture } from './_workspace_fake_5565.ts';

function world() {
  const db = new DatabaseSync(':memory:', SCHEMA_OPTIONS);
  loadSchema(db);
  return { db, DB: d1Over(db) as any };
}
const rows = (db: DatabaseSync) => db.prepare('SELECT provider, reservation_key, state, refused_at IS NOT NULL AS refused_set FROM executor_start_reservations ORDER BY provider, reservation_key').all().map(r => ({ ...r }));

test('the migration builds the table with its key, checks and defaults', () => {
  const { db } = world();
  const cols = db.prepare("SELECT name, \"notnull\" AS nn, dflt_value AS d, pk FROM pragma_table_info('executor_start_reservations') ORDER BY cid").all().map(r => ({ ...r }));
  assert.deepEqual(cols, [
    { name: 'provider', nn: 1, d: null, pk: 1 },
    { name: 'reservation_key', nn: 1, d: null, pk: 2 },
    { name: 'state', nn: 1, d: "'pending'", pk: 0 },
    { name: 'reserved_at', nn: 1, d: "datetime('now')", pk: 0 },
    { name: 'refused_at', nn: 0, d: null, pk: 0 },
  ]);
  assert.throws(() => db.exec("INSERT INTO executor_start_reservations (provider, reservation_key) VALUES ('ibm', 'k')"), /CHECK/);
  assert.throws(() => db.exec("INSERT INTO executor_start_reservations (provider, reservation_key) VALUES ('aws', '')"), /CHECK/);
  assert.throws(() => db.exec("INSERT INTO executor_start_reservations (provider, reservation_key, state) VALUES ('aws', 'k', 'released')"), /CHECK/);
});

test('reserve: the first call acquires, later calls read the held state back; providers keep apart', async () => {
  const { db, DB } = world();
  const azure = createD1StartReservations({ db: DB, provider: 'azure' });
  const aws = createD1StartReservations({ db: DB, provider: 'aws' });
  assert.equal(await azure.reserve('job:t.r.1.1'), 'acquired');
  assert.equal(await azure.reserve('job:t.r.1.1'), 'pending');
  assert.equal(await createD1StartReservations({ db: DB, provider: 'azure' }).reserve('job:t.r.1.1'), 'pending', 'a new instance sees the same row');
  assert.equal(await aws.reserve('job:t.r.1.1'), 'acquired', 'the same key under another provider is its own reservation');
  await azure.refuse('job:t.r.1.1');
  assert.equal(await azure.reserve('job:t.r.1.1'), 'refused');
  assert.equal(await aws.reserve('job:t.r.1.1'), 'pending');
  assert.deepEqual(rows(db), [
    { provider: 'aws', reservation_key: 'job:t.r.1.1', state: 'pending', refused_set: 0 },
    { provider: 'azure', reservation_key: 'job:t.r.1.1', state: 'refused', refused_set: 1 },
  ]);
});

test('concurrent reservers: exactly one of twenty acquires', async () => {
  const { db, DB } = world();
  const answers = await Promise.all(Array.from({ length: 20 }, () => createD1StartReservations({ db: DB, provider: 'gcp' }).reserve('jobs/j:t.r.1.1')));
  assert.equal(answers.filter(a => a === 'acquired').length, 1);
  assert.equal(answers.filter(a => a === 'pending').length, 19);
  assert.equal(rows(db).length, 1);
});

test('refuse: a key nobody reserved throws; a repeated refuse is accepted and keeps the first time', async () => {
  const { db, DB } = world();
  const s = createD1StartReservations({ db: DB, provider: 'aws' });
  await assert.rejects(s.refuse('never'), /No start reservation to refuse/);
  assert.equal(rows(db).length, 0, 'refusing does not create a row');
  await s.reserve('k');
  await s.refuse('k');
  const at = () => (db.prepare("SELECT refused_at FROM executor_start_reservations WHERE reservation_key = 'k'").get() as any).refused_at;
  const first = at();
  assert.match(first, /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/);
  await s.refuse('k');
  assert.equal(at(), first, 'a repeated refusal keeps the first time (the schema refuses moving it)');
});

test('reservations never release: delete, un-refuse, re-key and moving refused_at are refused by the schema', async () => {
  const { db, DB } = world();
  const s = createD1StartReservations({ db: DB, provider: 'azure' });
  await s.reserve('a'); await s.reserve('b'); await s.refuse('b');
  assert.throws(() => db.exec("DELETE FROM executor_start_reservations WHERE reservation_key = 'a'"), /never release/);
  assert.throws(() => db.exec("UPDATE executor_start_reservations SET state = 'pending' WHERE reservation_key = 'b'"), /only move from pending to refused/);
  assert.throws(() => db.exec("UPDATE executor_start_reservations SET reservation_key = 'c' WHERE reservation_key = 'a'"), /only move from pending to refused/);
  assert.throws(() => db.exec("UPDATE executor_start_reservations SET provider = 'aws' WHERE reservation_key = 'a'"), /only move from pending to refused/);
  assert.throws(() => db.exec("UPDATE executor_start_reservations SET reserved_at = '2020-01-01' WHERE reservation_key = 'a'"), /only move from pending to refused/);
  assert.throws(() => db.exec("UPDATE executor_start_reservations SET refused_at = '2020-01-01' WHERE reservation_key = 'b'"), /only move from pending to refused/);
  assert.equal(await s.reserve('a'), 'pending');
  assert.equal(await s.reserve('b'), 'refused');
});

test('bad input and a failing database throw, so an adapter refuses before any start', async () => {
  const { DB } = world();
  assert.throws(() => createD1StartReservations({ db: DB, provider: 'ibm' as any }), /Unknown start reservation provider/);
  assert.throws(() => createD1StartReservations({ db: undefined as any, provider: 'aws' }), /Missing start reservation database/);
  const s = createD1StartReservations({ db: DB, provider: 'aws' });
  await assert.rejects(s.reserve(''), /Invalid start reservation key/);
  await assert.rejects(s.reserve('x'.repeat(RESERVATION_KEY_MAX + 1)), /Invalid start reservation key/);
  assert.equal(await s.reserve('x'.repeat(RESERVATION_KEY_MAX)), 'acquired');
  const broken = createD1StartReservations({ db: { prepare() { throw new Error('D1 down'); } } as any, provider: 'aws' });
  await assert.rejects(broken.reserve('k'), /D1 down/);
  // A conflict whose row then cannot be read is never taken as a free key.
  const lost = createD1StartReservations({ provider: 'aws', db: { prepare: (sql: string) => ({ bind: () => ({
    run: async () => ({ meta: { changes: 0 } }), first: async () => (sql.startsWith('SELECT') ? null : undefined) }) }) } as any });
  await assert.rejects(lost.reserve('k'), /unreadable/);
});

// The Azure adapter (part 1) over this store: an ambiguous start across twelve adapters starts once, and a definite
// refusal answers start_generation_refused on the next try.
const SUB = '00000000-0000-4000-8000-000000000001';
const JOB = `/subscriptions/${SUB}/resourceGroups/rg-synthetic/providers/Microsoft.App/jobs/job-synthetic`;
const azureConfig: AzureJobsConfig = { enabled: true, subscription_id: SUB, resource_group: 'rg-synthetic', job_name: 'job-synthetic',
  registry_repository: 'synthetic.azurecr.io/workspace', regions: ['weur'], replica_timeout_s: 600, cpu_max: 2, memory_mb_max: 4096,
  disk_mb_max: 4096, concurrency_max: 5, enforced_network_modes: ['deny'], untrusted_code: true, checkpoint_restore: false, rates: null };
const azureSpec = (patch = {}) => specFixture({ allowed_providers: ['azure'], ...patch });
function arm(startStatus: number) {
  let starts = 0;
  return { get starts() { return starts; }, transport: { async request(req: ArmRequest): Promise<ArmResponse> {
    const path = req.path.split('?')[0];
    if (req.method === 'POST' && path === `${JOB}/start`) { starts++; return { status: startStatus, body: null }; }
    if (req.method === 'GET' && path === `${JOB}/executions`) return { status: 200, body: { value: [] } };
    return { status: 400, body: null };
  } } };
}

test('Azure adapters sharing the D1 store send one ambiguous start per generation', async () => {
  const { db, DB } = world();
  const a = arm(202);
  const adapter = () => createAzureJobsExecutor({ config: azureConfig, transport: a.transport, starts: createD1StartReservations({ db: DB, provider: 'azure' }) });
  const results = await Promise.all(Array.from({ length: 12 }, () => adapter().create(azureSpec())));
  assert.ok(results.every(r => r.ok && r.value.state === 'unknown'), JSON.stringify(results[0]));
  assert.equal(a.starts, 1);
  const again = await adapter().create(azureSpec());
  assert.ok(again.ok && again.value.failure_code === 'start_ambiguous');
  assert.equal(a.starts, 1, 'a restarted adapter and an empty list do not permit another start');
  assert.deepEqual(rows(db).map(r => r.state), ['pending']);
});

test('a definite Azure refusal is recorded in D1 and the retry is start_generation_refused', async () => {
  const { db, DB } = world();
  const a = arm(429);
  const adapter = () => createAzureJobsExecutor({ config: azureConfig, transport: a.transport, starts: createD1StartReservations({ db: DB, provider: 'azure' }) });
  const first = await adapter().create(azureSpec());
  assert.ok(!first.ok && first.code === 'provider_quota', JSON.stringify(first));
  const retry = await adapter().create(azureSpec());
  assert.ok(!retry.ok && retry.code === 'start_generation_refused', JSON.stringify(retry));
  assert.equal(a.starts, 1);
  assert.deepEqual(rows(db).map(r => [r.provider, r.state]), [['azure', 'refused']]);
});
