/**
 * #11103: the acceptance contract in `_upload_refusal_contract.ts` sees each way a refusal can go wrong.
 *
 * The routes and imports here are samples made for this test, except in test 6, which runs a route that ships today.
 * One sample carries the mark on the venture and one on the person: the contract is the same for both, and this file
 * does not say which the owner will choose.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { SignJWT } from 'jose';
import { Hono } from 'hono';
import { makeD1 } from './_d1_sqlite.mjs';
import { tableFromBaseline, stripForeignKeys } from './_baseline.mjs';
import brand from '../src/routes/brand.ts';
import {
  CASES, entryName, importFaults, routeFaults, uncased, untouchableBody,
  type ImportEntry, type Mark, type Qualification, type RouteEntry, type RouteWorld,
} from './_upload_refusal_contract.ts';

const CODE = 'uploads_off_for_pilot';
const read = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8');

/** What a sample does wrong. Each one breaks one rule. */
type Flaw = 'reads_first' | 'stores_first' | 'counts_first' | 'queues_first' | 'fails_open' | 'expired_passes' | 'instant_passes'
  | 'mark_unreadable_passes' | 'two_codes' | 'two_sentences' | 'server_error' | 'before_access' | 'marks_accepted' | 'refuses_valid' | 'first_part_only'
  | 'outsider_told' | 'refuses_all';

const SCHEMA = `CREATE TABLE members (id INTEGER PRIMARY KEY, venture_id INTEGER, pilot TEXT);
  CREATE TABLE ventures (id INTEGER PRIMARY KEY, pilot TEXT);
  CREATE TABLE qualification (expires_at TEXT);
  CREATE TABLE files (id INTEGER PRIMARY KEY, name TEXT, note TEXT); CREATE TABLE usage (bytes INTEGER);
  CREATE TABLE refused_files (name TEXT, at TEXT);
  INSERT INTO ventures VALUES (1, 'off'); INSERT INTO members VALUES (1, 1, 'off'), (2, NULL, 'off');`;
/** The samples' own clock, so that `expires_now` is exact however slow the run is. */
const NOW = `'2026-01-01 00:00:00'`;
const EXPIRES: Record<Qualification, string | null> = {
  valid: `datetime(${NOW}, '+1 day')`, missing: null, expired: `datetime(${NOW}, '-1 day')`, expires_now: NOW,
  malformed: `'soon'`, read_failed: null,
};

function sampleDb(carrier: 'venture' | 'person', mark: Mark, qualification: Qualification) {
  const { DB, db } = makeD1(SCHEMA);
  const table = carrier === 'venture' ? 'ventures' : 'members';
  const set = (value: string) => db.exec(`UPDATE ${table} SET pilot = '${value}' WHERE id = 1`);
  if (mark !== 'not_set') set(mark === 'set' ? 'on' : '?');
  if (EXPIRES[qualification]) db.exec(`INSERT INTO qualification VALUES (${EXPIRES[qualification]})`);
  if (qualification === 'read_failed') db.exec('DROP TABLE qualification');
  return { DB, db, set };
}

/** The sample check: true when the upload is refused. */
async function refuses(DB: any, carrier: 'venture' | 'person', flaw?: Flaw): Promise<boolean> {
  const row = await DB.prepare(carrier === 'venture'
    ? 'SELECT v.pilot FROM members m JOIN ventures v ON v.id = m.venture_id WHERE m.id = 1' : 'SELECT pilot FROM members WHERE id = 1').first();
  if (row?.pilot === 'off') return flaw === 'refuses_all';
  if (row?.pilot !== 'on') return flaw !== 'mark_unreadable_passes';
  if (flaw === 'refuses_valid') return true;
  const live = flaw === 'expired_passes' ? 'expires_at IS NOT NULL' : flaw === 'instant_passes' ? `datetime(expires_at) >= datetime(${NOW})` : `datetime(expires_at) > datetime(${NOW})`;
  try {
    // The sample's own mistake lives in `live`, so the statement is joined rather than bound.
    return !(await DB.prepare('SELECT 1 AS ok FROM qualification WHERE ' + live).first());
  } catch { return flaw !== 'fails_open'; }
}

function sampleRoute(carrier: 'venture' | 'person', flaw?: Flaw): RouteEntry {
  return {
    code: CODE,
    open(mark, qualification) {
      const { DB, db, set } = sampleDb(carrier, mark, qualification);
      let part = 0;
      const app = new Hono<any>();
      app.onError((_e, c) => c.json({ error: 'Something went wrong.' }, 500));
      app.post('/files', async (c) => {
        const env = c.env as any;
        const check = async () => {
          if (flaw === 'first_part_only' && part++ > 0) return null;
          if (!(await refuses(env.DB, carrier, flaw))) return null;
          const unmarked = mark === 'unreadable';
          return c.json({ code: flaw === 'two_codes' && unmarked ? 'mark_unreadable' : CODE, error: flaw === 'two_sentences' && unmarked ? 'Try again.' : 'Uploads are off.' },
            flaw === 'server_error' ? 503 : 403);
        };
        if (flaw === 'before_access') { const no = await check(); if (no) return no; }
        if (c.req.header('x-member') !== '1') return c.json({ error: flaw === 'outsider_told' && mark === 'set' ? 'Not here.' : 'Not found.' }, 404);
        if (flaw === 'reads_first') await c.req.arrayBuffer();
        if (flaw === 'stores_first') await env.FILES.put('early', 'x');
        if (flaw === 'queues_first') await env.JOBS.send({});
        if (flaw === 'counts_first') await env.DB.prepare('INSERT INTO usage VALUES (1)').run();
        const no = await check();
        if (no) return no;
        const bytes = await c.req.arrayBuffer();
        if (!(await env.FILES.put('file', bytes))) return c.json({ error: 'Not stored.' }, 500);
        await env.DB.prepare('INSERT INTO files (name) VALUES (?)').bind('a.pdf').run();
        if (flaw === 'marks_accepted' && mark === 'set') await env.JOBS.send({});
        return c.json({ ok: true }, 201);
      });
      const post = (who: string) => (env: any, body: BodyInit = 'file bytes') =>
        app.request('/files', { method: 'POST', headers: { 'x-member': who }, body, duplex: 'half' } as RequestInit, env) as Promise<Response>;
      return { env: { DB, FILES: { put: async () => ({}) }, JOBS: { send: async () => {} } }, db, send: post('1'), outsider: post('9'), setMark: () => set('on') };
    },
  };
}

type ImportFlaw = 'fetches' | 'silent' | 'retries' | 'webhook_fails' | 'wrong_name' | 'stores' | 'records_all' | 'throws' | 'no_time' | 'stores_object';
function sampleImport(flaw?: ImportFlaw): ImportEntry {
  return {
    name: 'signed.pdf',
    open(mark, qualification) {
      const { DB, db } = sampleDb('venture', mark, qualification);
      const record = (env: any) => env.DB.prepare(`INSERT INTO refused_files VALUES (?, ?)`).bind(flaw === 'wrong_name' ? '' : 'signed.pdf', flaw === 'no_time' ? '' : '2026-01-01T00:00:00Z').run();
      return {
        env: { DB, FILES: { put: async () => {} } }, db, mayWrite: ['refused_files'], file: () => new Response('bytes'),
        async run(env, fetcher) {
          if (await refuses(env.DB, 'venture')) {
            if (flaw === 'throws') throw new Error('refused');
            if (flaw === 'fetches') await fetcher('https://provider.invalid/file');
            if (flaw === 'stores') await env.DB.prepare(`INSERT INTO files (name) VALUES ('x')`).run();
            if (flaw === 'stores_object') await env.FILES.put('file', '');
            if (flaw !== 'silent') await record(env);
            return { status: flaw === 'webhook_fails' ? 500 : 200, retried: flaw === 'retries' };
          }
          await env.FILES.put('file', await (await fetcher('https://provider.invalid/file')).arrayBuffer());
          if (flaw === 'records_all') await record(env);
          return { status: 200 };
        },
        refused: () => db.prepare('SELECT name, at FROM refused_files').all() as Array<{ name: string; at: string }>,
      };
    },
  };
}

test('1. the table: with no mark all go through, with a mark only a valid scan does, and an unreadable mark refuses', () => {
  const through = CASES.filter((c) => !c.refused).map((c) => `${c.mark}/${c.qualification}`);
  assert.equal(CASES.length, 18);
  assert.deepEqual(through, ['not_set/valid', 'not_set/missing', 'not_set/expired', 'not_set/expires_now', 'not_set/malformed', 'not_set/read_failed', 'set/valid']);
});

test('2. a route that keeps the contract has no fault, whichever carries the mark', async () => {
  assert.deepEqual(await routeFaults(sampleRoute('venture')), []);
  assert.deepEqual(await routeFaults(sampleRoute('person')), []);
});

test('3. each way a route can break the contract is named', async () => {
  const seen: Record<Flaw, [RegExp, number]> = {
    reads_first: [/the body was read/, 12], stores_first: [/called FILES\.put/, 12], queues_first: [/called JOBS\.send/, 12], counts_first: [/wrote usage/, 12],
    fails_open: [/^mark set, qualification read_failed: the body was read/, 1], expired_passes: [/^mark set, qualification expired: the body was read/, 1],
    instant_passes: [/^mark set, qualification expires_now: the body was read/, 1], mark_unreadable_passes: [/^mark unreadable, .*: the body was read/, 6],
    two_codes: [/the code is mark_unreadable/, 6], two_sentences: [/^the refusals differ/, 1], server_error: [/answered 503, not a refusal/, 12],
    before_access: [/an outsider is told about the pilot/, 11], marks_accepted: [/^an accepted upload differs/, 1],
    refuses_valid: [/^mark set, qualification valid: a valid file answered 403/, 1], first_part_only: [/^mark set between two parts: the body was read/, 1],
    outsider_told: [/^an outsider is answered differently/, 1], refuses_all: [/^first part: answered 403/, 1],
  };
  for (const [flaw, [words, times]] of Object.entries(seen) as Array<[Flaw, [RegExp, number]]>) {
    const faults = await routeFaults(sampleRoute('venture', flaw));
    assert.equal(faults.filter((f) => words.test(f)).length, times, `${flaw}: ${faults.join('\n')}`);
  }
});

test('4. an import that keeps the contract has no fault, and each way to break it is named', async () => {
  assert.deepEqual(await importFaults(sampleImport()), []);
  const seen: Record<ImportFlaw, RegExp> = {
    fetches: /the file was fetched/, silent: /not on record/, retries: /retried as a fault/, webhook_fails: /the webhook answered 500/,
    wrong_name: /not on record/, stores: /wrote files/, records_all: /a fetched file is on record as refused/, throws: /threw refused/, no_time: /not on record/, stores_object: /called FILES\.put/,
  };
  for (const [flaw, words] of Object.entries(seen) as Array<[ImportFlaw, RegExp]>) {
    const faults = await importFaults(sampleImport(flaw));
    assert.ok(faults.some((f) => words.test(f)), `${flaw}: ${faults.join('\n')}`);
  }
  const never: ImportEntry = { ...sampleImport(), open: async (m, q) => ({ ...(await sampleImport().open(m, q)), run: async () => ({}), refused: () => [] }) };
  assert.ok((await importFaults(never)).includes('mark not_set, qualification valid: the file was not fetched'));
});

test('5. a covered entry with no case is named, and so is a case for an entry that is not covered', () => {
  const ledger = JSON.parse(read('../../scripts/baselines/upload-intake.json'));
  const covered = [...ledger.routes, ...ledger.provider_files].filter((e: any) => e.class === 'covered').map(entryName);
  assert.equal(new Set(covered).size, covered.length, 'two covered entries share a name');
  assert.deepEqual(uncased(ledger, covered), { missing: [], unknown: [] });
  assert.deepEqual(uncased(ledger, [...covered.slice(1), 'routes/none.ts | POST /x | form']), { missing: [covered[0]], unknown: ['routes/none.ts | POST /x | form'] });
});

test('6. on a route that ships today, the contract sees that nothing is refused yet', async () => {
  const baseline = read('../sql/schema_baseline.sql').replace(/--[^\n]*/g, '');
  const secret = 'd11103-unit-test-secret-0123456789-abcdef';
  const app = new Hono();
  app.onError((e: any, c: any) => c.json({ error: String(e?.message) }, 500));
  app.route('/api/brand', brand);
  const token = await new SignJWT({ user_id: 1, role: 'founder' }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(secret));
  const { DB, db } = makeD1('');
  for (const t of ['users', 'user_sessions']) db.exec(stripForeignKeys(tableFromBaseline(baseline, t)));
  db.exec(`INSERT INTO users (id, email, name, role, is_active) VALUES (1, 'synthetic1@example.test', 'Made Up', 'founder', 1)`);
  const body = untouchableBody();
  assert.equal(body.read(), false, 'making the body reads nothing');
  const send: RouteWorld['send'] = async (env, stream) => app.request('/api/brand/logo/upload', {
    method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'multipart/form-data; boundary=x' }, body: stream, duplex: 'half',
  } as RequestInit, env, { waitUntil() {}, passThroughOnException() {} } as any);
  await send({ DB, JWT_SECRET: secret, ENVIRONMENT: 'development' }, body.stream);
  assert.equal(body.read(), true, 'POST /logo/upload reads the file today, so a case for it fails until the check is there');
});
