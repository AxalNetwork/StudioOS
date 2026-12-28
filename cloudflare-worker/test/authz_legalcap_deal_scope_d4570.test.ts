// #4570 — the legal and capital routes answer for a venture only to HQ and to someone on that venture (D889), on the
// real Worker and the full schema. Every account, venture and record here is synthetic; nothing calls a model.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { SignJWT } from 'jose';
import worker from '../src/index.ts';
import { d1Over } from './_d1_sqlite.mjs';
import { memKV } from './_mem_kv.mjs';
import { migratedDatabase, removeMigratedDatabases } from './_storage_schema.ts';

const SECRET = ['d4570', 'legalcap', 'fixture', 'only', 'key'].join('-'); // A fixture key; never a service credential.
const WHO = { hq: 1, partner: 2, investor: 3, member: 4, removed: 5, advisor: 6 } as const;
const OUTSIDE = ['partner', 'investor', 'removed'] as const;
after(() => removeMigratedDatabases());

async function world() {
  const db: any = migratedDatabase(); db.exec('PRAGMA foreign_keys = OFF');
  const user = db.prepare('INSERT INTO users (id, uid, name, email, role, is_active, email_verified, partner_id) VALUES (?, ?, ?, ?, ?, 1, 1, ?)');
  const add = (id: number, role: string, partner: number | null = null) => user.run(id, `u-${id}`, `Person ${id}`, `p${id}@example.test`, role, partner);
  add(WHO.hq, 'admin'); add(WHO.partner, 'partner', 21); add(WHO.investor, 'investor'); add(WHO.member, 'partner', 22); add(WHO.removed, 'partner', 23); add(WHO.advisor, 'partner', 24);
  for (const id of [1, 2]) {
    db.prepare("INSERT INTO projects (id, uid, name, founder_id, status, stage) VALUES (?, ?, ?, 11, 'spinout', 'launch')").run(id, `p-${id}`, `Venture ${id}`);
    db.prepare("INSERT INTO diligence_checklists (deal_id, checklist_type, items) VALUES (?, 'legal', '[]')").run(id);
    db.prepare("INSERT INTO compliance_records (deal_id, type) VALUES (?, 'kyc')").run(id);
    db.prepare("INSERT INTO legal_documents (deal_id, type) VALUES (?, 'SAFE')").run(id);
    db.prepare('INSERT INTO subsidiaries (deal_id, subsidiary_name) VALUES (?, ?)').run(id, `Venture ${id} Inc`);
  }
  const seat = db.prepare('INSERT INTO project_members (project_id, user_id, role, status) VALUES (1, ?, ?, ?)');
  seat.run(WHO.member, 'cofounder', 'accepted'); seat.run(WHO.removed, 'cofounder', 'removed'); seat.run(WHO.advisor, 'advisor', 'accepted');
  const env: any = { DB: d1Over(db), JWT_SECRET: SECRET, ENVIRONMENT: 'development', TOKENS: memKV(), RATE_LIMITS: memKV(), APP_URL: 'https://axal.vc' };
  const call = async (who: number, path: string, body?: unknown) => {
    db.prepare("INSERT OR IGNORE INTO user_sessions (user_id, jti, factor, created_at, last_step_up_at) VALUES (?, ?, 'totp', datetime('now'), datetime('now'))").run(who, `j-${who}`);
    const token = await new SignJWT({ user_id: who, jti: `j-${who}` }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(SECRET));
    const res = await worker.fetch(new Request(`https://unit.test/api/legalcap${path}`, { method: body ? 'POST' : 'GET', headers: { Authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }), env, { waitUntil() {}, passThroughOnException() {} } as any);
    return { status: res.status, body: await res.json() as any };
  };
  /** Everything these routes write, so a refusal can be shown to have changed nothing. */
  const stored = () => JSON.stringify(['projects', 'project_stages', 'subsidiaries', 'spinout_events', 'legal_documents', 'compliance_records', 'diligence_checklists']
    .map((t) => db.prepare(`SELECT * FROM ${t} ORDER BY id`).all()));
  return { db, call, stored };
}

const NONE = { status: 404, body: { error: 'Deal not found' } };
const READS = ['/diligence', '/compliance', '/subsidiaries', '/legal/docs', '/spinout/status'];
const WRITES: [string, Record<string, unknown>][] = [
  ['/legal/generate', { type: 'SAFE' }], ['/diligence/review', { checklist_type: 'legal' }], ['/subsidiary/spinout', {}], ['/spinout/execute', {}],
  ['/spinout/ip-transfer', {}], ['/spinout/equity-allocate', {}], ['/spinout/stripe-atlas', {}], ['/spinout/go-independent', {}], ['/spinout/iterate', {}],
];

test('a venture’s records open to HQ and to a member of it; to any other partner or investor it does not exist', async () => {
  const { db, call } = await world();
  try {
    for (const path of READS) {
      for (const who of ['hq', 'member', 'advisor'] as const) assert.equal((await call(WHO[who], `${path}/1`)).status, 200, `${who} ${path}`);
      for (const who of OUTSIDE) assert.deepEqual(await call(WHO[who], `${path}/1`), NONE, `${who} ${path}`);
      // A seat on one venture opens no other, and a venture that is not there reads the same as one that is not theirs.
      for (const id of ['2', '99', 'x']) assert.deepEqual(await call(WHO.member, `${path}/${id}`), NONE, `member ${path}/${id}`);
      assert.equal((await call(WHO.hq, `${path}/2`)).status, 200);
      assert.deepEqual(await call(WHO.hq, `${path}/99`), NONE);
    }
  } finally { db.close(); }
});

test('no step runs on a venture for someone outside it, nor for its advisor, and a refusal changes nothing', async () => {
  const { db, call, stored } = await world();
  try {
    await call(WHO.hq, '/diligence/1'); // the runtime schema, before the snapshot
    const before = stored();
    for (const [path, body] of WRITES) {
      for (const who of [...OUTSIDE, 'advisor'] as const) assert.deepEqual(await call(WHO[who], path, { deal_id: 1, ...body }), NONE, `${who} ${path}`);
      assert.deepEqual(await call(WHO.member, path, { deal_id: 2, ...body }), NONE, `member ${path} elsewhere`);
    }
    assert.equal(stored(), before);
    // The same step still runs for the two who may take it.
    for (const who of ['member', 'hq'] as const) assert.equal((await call(WHO[who], '/spinout/iterate', { deal_id: 1 })).status, 200, who);
    assert.equal(db.prepare('SELECT stage FROM projects WHERE id = 1').get().stage, 'mvp');
    assert.equal(db.prepare('SELECT stage FROM projects WHERE id = 2').get().stage, 'launch');
  } finally { db.close(); }
});

test('the list of independent companies holds only the ventures the reader may open', async () => {
  const { db, call } = await world();
  try {
    await call(WHO.hq, '/diligence/1');
    db.exec('UPDATE subsidiaries SET independent_scaling_enabled = 1');
    for (const [who, deals] of [['hq', [1, 2]], ['member', [1]], ['partner', []], ['investor', []], ['removed', []]] as const) {
      const r = await call(WHO[who], '/spinout/independent');
      assert.deepEqual([r.status, r.body.map((s: any) => s.deal_id).sort()], [200, deals], who);
    }
  } finally { db.close(); }
});
