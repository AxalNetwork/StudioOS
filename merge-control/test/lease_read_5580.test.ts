/** D5580 part 9: GET /claims reads named issues' leases, opens to the read token alone, and writes nothing. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { RepoControl } from '../src/repoControl.ts';
import worker from '../src/index.ts';
import type { Env } from '../src/types.ts';

function setup(secrets: Partial<Env> = { OWNER_TOKEN: 'fixture-owner', LEASE_READ_TOKEN: 'fixture-read' }) {
  const db = new DatabaseSync(':memory:'), kv = new Map<string, unknown>();
  let writes = 0;
  const storage = {
    sql: { exec(query: string, ...values: (string | number | null)[]) { const rows = db.prepare(query).all(...values); return { toArray: () => rows, one: () => rows[0] }; } },
    async get(key: string) { return structuredClone(kv.get(key)); },
    async put(key: string, value: unknown) { writes++; kv.set(key, structuredClone(value)); },
  };
  const control = new RepoControl({ storage } as unknown as DurableObjectState, {} as Env);
  const env = { REPOSITORY: 'example/repo', ...secrets, REPO_CONTROL: { getByName: () => control } } as unknown as Env;
  const audits = () => Number(db.prepare('SELECT COUNT(*) AS n FROM audit').get()?.n);
  const call = (path: string, token?: string, init: RequestInit = {}) => worker.fetch(
    new Request(`https://local${path}`, { ...init, headers: token ? { authorization: `Bearer ${token}` } : {} }), env);
  return { control, call, audits, writes: () => writes };
}

test('the read token reads the asked leases with their fences, in one answer, and changes nothing', async () => {
  const { control, call, audits, writes } = setup();
  await control.claim(7, { operation: 'acquire', holder: 'S14/agent' });
  await control.claim(8, { operation: 'acquire', holder: 'S07/agent' });
  await control.claim(8, { operation: 'release', holder: 'S07/agent', fence: 1 });
  const before = [writes(), audits()];
  const res = await call('/claims?issues=7,8,9,7', 'fixture-read');
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  const body = await res.json() as { at: number; claims: { issue: number; counter: number; lease: { holder: string; fence: number; expiresAt: number } | null }[] };
  assert.ok(Number.isSafeInteger(body.at));
  assert.deepEqual(body.claims.map(c => [c.issue, c.counter, c.lease?.holder ?? null, c.lease?.fence ?? null]), [[7, 1, 'S14/agent', 1], [8, 1, null, null], [9, 0, null, null]]);
  assert.ok((body.claims[0].lease?.expiresAt ?? 0) > body.at);
  assert.deepEqual([writes(), audits()], before);
  assert.equal((await call('/claims?issues=7', 'fixture-owner')).status, 200);
});

test('the read token opens no other route', async () => {
  const { control, call } = setup();
  for (const [path, method, body] of [['/status', 'GET'], ['/switch', 'POST', '{"on":false}'], ['/claims', 'POST', '{"issue":7,"operation":"acquire","holder":"S14"}'], ['/signoff', 'POST', '{}']]) {
    assert.equal((await call(path, 'fixture-read', { method, body })).status, 401, `${method} ${path}`);
  }
  assert.equal((await control.status()).killSwitch, true);
  assert.equal((await control.leases([7])).claims[0].counter, 0);
});

test('a missing, wrong or unset token gets 401', async () => {
  const { call } = setup();
  assert.equal((await call('/claims?issues=7')).status, 401);
  assert.equal((await call('/claims?issues=7', 'wrong')).status, 401);
  const unset = setup({});
  assert.equal((await unset.call('/claims?issues=7', 'undefined')).status, 401);
  assert.equal((await unset.call('/claims?issues=7')).status, 401);
});

test('issues must be 1 to 50 positive numbers', async () => {
  const { call } = setup();
  const list = (n: number) => Array.from({ length: n }, (_, i) => i + 1).join(',');
  for (const bad of ['', '?issues=', '?issues=0', '?issues=7,', '?issues=x', '?issues=-1', '?issues=1e3', `?issues=${list(51)}`]) assert.equal((await call(`/claims${bad}`, 'fixture-read')).status, 400, bad);
  assert.equal((await call(`/claims?issues=${list(50)}`, 'fixture-read')).status, 200);
});
