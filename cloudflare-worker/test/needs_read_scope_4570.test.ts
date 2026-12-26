// #4570 — who may read a founder's need, on the real Worker and the full schema. A need carries a budget and an RFP, so
// it is read by its founder, by the partners and investors it is offered to while it is open, by a firm that quoted on
// it, and by HQ. Every account and need here is synthetic.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { SignJWT } from 'jose';
import worker from '../src/index.ts';
import { d1Over } from './_d1_sqlite.mjs';
import { memKV } from './_mem_kv.mjs';
import { migratedDatabase, removeMigratedDatabases } from './_storage_schema.ts';

const SECRET = ['d4570', 'needs', 'fixture', 'only', 'key'].join('-'); // A fixture key; never a service credential.
const AT = '2026-01-01 00:00:00';
const OPEN = 1, REVIEW = 2, AWARDED = 3, QUOTED = 4, CANCELLED = 5; // needs of founder 11; QUOTED is awarded, and firm 21 quoted on it
const WHO = { hq: 1, owner: 2, founder: 3, partner: 4, rival: 5, investor: 6, advisor: 7, exploring: 8, both: 9, unlinked: 10 } as const;
after(() => removeMigratedDatabases());

async function world() {
  const db: any = migratedDatabase(); db.exec('PRAGMA foreign_keys = OFF');
  const user = db.prepare('INSERT INTO users (id, uid, name, email, role, is_active, email_verified, founder_id, partner_id) VALUES (?, ?, ?, ?, ?, 1, 1, ?, ?)');
  const add = (id: number, role: string, founder: number | null = null, partner: number | null = null) => user.run(id, `u-${id}`, `Person ${id}`, `p${id}@example.test`, role, founder, partner);
  add(WHO.hq, 'admin'); add(WHO.owner, 'founder', 11); add(WHO.founder, 'founder', 12); add(WHO.partner, 'partner', null, 21); add(WHO.rival, 'partner', null, 22);
  add(WHO.investor, 'investor'); add(WHO.advisor, 'advisor'); add(WHO.exploring, 'exploring'); add(WHO.both, 'founder', 13, 23); add(WHO.unlinked, 'founder');
  db.prepare("INSERT INTO account_licences (user_id, licence, source) VALUES (?, 'partner', 'grant')").run(WHO.both);
  const need = db.prepare(`INSERT INTO founder_needs (id, uid, project_id, founder_id, category, title, description, budget_min, budget_max, status, created_at, updated_at)
    VALUES (?, ?, 1, 11, 'legal', 'Synthetic need', 'Synthetic', 1000, 2000, ?, ?, ?)`);
  for (const [id, status] of [[OPEN, 'open'], [REVIEW, 'in_review'], [AWARDED, 'awarded'], [QUOTED, 'awarded'], [CANCELLED, 'cancelled']] as const) need.run(id, `n-${id}`, status, AT, AT);
  db.prepare("INSERT INTO quotes (uid, need_id, partner_id, price, deliverables, status, created_at, updated_at) VALUES ('q-1', ?, 21, 1500, 'Synthetic', 'accepted', ?, ?)").run(QUOTED, AT, AT);
  const env: any = { DB: d1Over(db), JWT_SECRET: SECRET, ENVIRONMENT: 'development', TOKENS: memKV(), RATE_LIMITS: memKV(), APP_URL: 'https://axal.vc' };
  const get = async (who: number | null, path: string) => {
    const headers: Record<string, string> = {};
    if (who) {
      db.prepare("INSERT OR IGNORE INTO user_sessions (user_id, jti, factor, created_at, last_step_up_at) VALUES (?, ?, 'totp', datetime('now'), datetime('now'))").run(who, `j-${who}`);
      headers.Authorization = `Bearer ${await new SignJWT({ user_id: who, jti: `j-${who}` }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(SECRET))}`;
    }
    const res = await worker.fetch(new Request(`https://unit.test/api/needs${path}`, { headers }), env, { waitUntil() {}, passThroughOnException() {} } as any);
    return { status: res.status, body: await res.json() as any };
  };
  return { db, get };
}

const ALL = [OPEN, REVIEW, AWARDED, QUOTED, CANCELLED];
/** Who opens which need by its number, and what the list shows them. */
const MATRIX: [keyof typeof WHO, number[], number[]][] = [
  ['hq', ALL, ALL],
  ['owner', ALL, ALL],
  ['founder', [], []],
  ['partner', [OPEN, REVIEW, QUOTED], [OPEN, REVIEW]],
  ['rival', [OPEN, REVIEW], [OPEN, REVIEW]],
  ['investor', [OPEN, REVIEW], [OPEN, REVIEW]],
  ['advisor', [], []],
  ['exploring', [], []],
  ['both', [OPEN, REVIEW], []],
  ['unlinked', [], []],
];

test('a need is read by its founder, those it is offered to, a firm that quoted on it, and HQ; to anyone else it does not exist', async () => {
  const { db, get } = await world();
  try {
    for (const [who, opens, lists] of MATRIX) {
      const opened: number[] = [];
      for (const id of ALL) {
        const r = await get(WHO[who], `/${id}`);
        if (r.status === 200) { opened.push(id); assert.equal(r.body.budget_max, 2000); }
        else assert.deepEqual([r.status, r.body], [404, { detail: 'Need not found' }], `${who} ${id}`);
      }
      assert.deepEqual(opened, opens, `${who} opens`);
      const list = await get(WHO[who], '');
      assert.deepEqual([list.status, list.body.items.map((n: any) => n.id).sort()], [200, lists], `${who} lists`);
    }
    assert.deepEqual([(await get(null, '')).status, (await get(null, '/1')).status], [401, 401]);
    assert.equal((await get(WHO.hq, '/99')).status, 404);
  } finally { db.close(); }
});

test('a filter only narrows the list: naming a closed status or another project opens nothing', async () => {
  const { db, get } = await world();
  try {
    for (const who of ['partner', 'investor', 'exploring', 'founder'] as const)
      assert.deepEqual((await get(WHO[who], '?status=cancelled')).body.items, [], who);
    assert.deepEqual((await get(WHO.founder, '?project_id=1')).body.items, []);
    assert.deepEqual((await get(WHO.owner, '?status=cancelled')).body.items.map((n: any) => n.id), [CANCELLED]);
  } finally { db.close(); }
});
