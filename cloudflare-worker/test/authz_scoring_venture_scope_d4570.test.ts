// #4570 — deal memos answer for a venture only to HQ and to someone on that venture (D889), and the scoring queue is
// HQ's, on the real Worker and the full schema. Every account and venture here is synthetic.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { SignJWT } from 'jose';
import worker from '../src/index.ts';
import { d1Over } from './_d1_sqlite.mjs';
import { memKV } from './_mem_kv.mjs';
import { migratedDatabase, removeMigratedDatabases } from './_storage_schema.ts';

const SECRET = ['d4570', 'scoring', 'fixture', 'only', 'key'].join('-'); // A fixture key; never a service credential.
const WHO = { hq: 1, partner: 2, investor: 3, member: 4, removed: 5, advisor: 6, exploring: 7 } as const;
after(() => removeMigratedDatabases());

async function world() {
  const db: any = migratedDatabase(); db.exec('PRAGMA foreign_keys = OFF');
  const user = db.prepare('INSERT INTO users (id, uid, name, email, role, is_active, email_verified) VALUES (?, ?, ?, ?, ?, 1, 1)');
  for (const [who, role] of [['hq', 'admin'], ['partner', 'partner'], ['investor', 'investor'], ['member', 'partner'], ['removed', 'partner'], ['advisor', 'partner'], ['exploring', 'exploring']] as const)
    user.run(WHO[who], `u-${who}`, who, `${who}@example.test`, role);
  for (const id of [1, 2]) {
    db.prepare("INSERT INTO projects (id, uid, name, founder_id, status) VALUES (?, ?, ?, 11, 'intake')").run(id, `p-${id}`, `Venture ${id}`);
    db.prepare("INSERT INTO deal_memos (project_id, startup_name, founders, total_score, tier, decision) VALUES (?, ?, 'Synthetic', 50, 'TIER_2', 'CONDITIONAL')").run(id, `Venture ${id}`);
  }
  const seat = db.prepare('INSERT INTO project_members (project_id, user_id, role, status) VALUES (1, ?, ?, ?)');
  seat.run(WHO.member, 'cofounder', 'accepted'); seat.run(WHO.removed, 'cofounder', 'removed'); seat.run(WHO.advisor, 'advisor', 'accepted');
  const env: any = { DB: d1Over(db), JWT_SECRET: SECRET, ENVIRONMENT: 'development', TOKENS: memKV(), RATE_LIMITS: memKV(), APP_URL: 'https://axal.vc' };
  const call = async (who: keyof typeof WHO, method: string, path: string) => {
    const id = WHO[who];
    db.prepare("INSERT OR IGNORE INTO user_sessions (user_id, jti, factor, created_at, last_step_up_at) VALUES (?, ?, 'totp', datetime('now'), datetime('now'))").run(id, `j-${id}`);
    const token = await new SignJWT({ user_id: id, jti: `j-${id}` }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(SECRET));
    const res = await worker.fetch(new Request(`https://unit.test/api/scoring${path}`, { method, headers: { Authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: method === 'POST' ? '{}' : undefined }), env, { waitUntil() {}, passThroughOnException() {} } as any);
    return { status: res.status, body: await res.json() as any };
  };
  return { db, call };
}

test('a venture’s memos open to HQ and to a member of it; to any other partner or investor it does not exist', async () => {
  const { db, call } = await world();
  try {
    for (const who of ['hq', 'member', 'advisor'] as const) {
      const r = await call(who, 'GET', '/deal-memos/1');
      assert.deepEqual([r.status, r.body.length, r.body[0].startup_name], [200, 1, 'Venture 1'], who);
    }
    for (const who of ['partner', 'investor', 'removed'] as const) assert.deepEqual(await call(who, 'GET', '/deal-memos/1'), { status: 404, body: { error: 'Project not found' } }, who);
    for (const id of [2, 99]) assert.equal((await call('member', 'GET', `/deal-memos/${id}`)).status, 404);
    assert.equal((await call('exploring', 'GET', '/deal-memos/1')).status, 403);
  } finally { db.close(); }
});

test('a memo is written only by HQ or an editor of the venture', async () => {
  const { db, call } = await world();
  try {
    for (const who of ['partner', 'investor', 'removed', 'advisor'] as const) assert.deepEqual(await call(who, 'POST', '/score/1/deal-memo'), { status: 404, body: { error: 'Project not found' } }, who);
    // Those two get past the venture check, to the next one: this venture has no approved score yet.
    for (const who of ['hq', 'member'] as const) assert.match((await call(who, 'POST', '/score/1/deal-memo')).body.error, /No approved official score/, who);
    assert.match((await call('member', 'POST', '/score/2/deal-memo')).body.error, /Project not found/);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM deal_memos').get().n, 2);
  } finally { db.close(); }
});

test('the scoring queue is HQ’s', async () => {
  const { db, call } = await world();
  try {
    assert.deepEqual((await call('hq', 'GET', '/queue')).body.map((p: any) => p.id).sort(), [1, 2]);
    for (const who of ['partner', 'investor', 'member', 'advisor', 'exploring'] as const) assert.equal((await call(who, 'GET', '/queue')).status, 403, who);
  } finally { db.close(); }
});
