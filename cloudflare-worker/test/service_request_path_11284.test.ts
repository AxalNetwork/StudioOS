/**
 * D11284 (#11284): booking a catalogue service keeps the founder's note and venture, tells the firm, and both ends can
 * read the request. The real Worker runs over the full migrated schema; every account and venture is invented.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/service_request_path_11284.test.ts
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { SignJWT } from 'jose';
import worker from '../src/index.ts';
import { d1Over } from './_d1_sqlite.mjs';
import { memKV } from './_mem_kv.mjs';
import { migratedDatabase, removeMigratedDatabases } from './_storage_schema.ts';

const SECRET = 'test'.repeat(16);
const WHO = { hq: 1, firm: 2, otherFirm: 3, founder: 4, otherFounder: 5, advisor: 6 } as const;
const VENTURE = 31; const THEIRS = 32; const TRASHED = 33;
const SPRINT = 71; const AUDIT = 72; const HQ_OFFER = 73;
after(() => removeMigratedDatabases());

async function world() {
  const db: any = migratedDatabase(); db.exec('PRAGMA foreign_keys = OFF');
  for (const [id, role] of [[1, 'admin'], [2, 'partner'], [3, 'partner'], [4, 'founder'], [5, 'founder'], [6, 'founder']] as const) {
    db.prepare(`INSERT INTO users (id, uid, name, email, role, is_active, email_verified, partner_id, founder_id, subscription_tier, subscription_renews_at)
      VALUES (?, ?, ?, ?, ?, 1, 1, ?, ?, 'studio', '2999-01-01 00:00:00')`)
      .run(id, `u-${id}`, `Person ${id}`, `p${id}@example.test`, role, role === 'partner' ? 20 + id : null, role === 'founder' ? 10 + id : null);
  }
  const venture = db.prepare('INSERT INTO projects (id, uid, name, founder_id, deleted_at) VALUES (?, ?, ?, ?, ?)');
  venture.run(VENTURE, 'p-31', 'Synthetic Orchard', 14, null);
  venture.run(THEIRS, 'p-32', 'Synthetic Harbour', 15, null);
  venture.run(TRASHED, 'p-33', 'Synthetic Attic', 14, '2026-01-01 00:00:00');
  db.prepare("INSERT INTO project_members (project_id, user_id, role, status) VALUES (?, ?, 'advisor', 'accepted')").run(VENTURE, WHO.advisor);
  const offer = db.prepare('INSERT INTO service_offerings (id, uid, owner_user_id, title, price_usd, price_cents, is_active, company_id) VALUES (?, ?, ?, ?, ?, ?, 1, ?)');
  offer.run(SPRINT, 'o-71', WHO.firm, 'Synthetic sprint', 1200, 120000, 901);
  offer.run(AUDIT, 'o-72', WHO.firm, 'Synthetic audit', null, null, 902);
  offer.run(HQ_OFFER, 'o-73', WHO.hq, 'Synthetic clinic', null, null, null);
  for (const company of [901, 902]) db.prepare('INSERT INTO user_company_links (uid, company_id, user_id) VALUES (?, ?, ?)').run(`l-${company}`, company, WHO.firm);
  db.prepare("INSERT INTO user_company_links (uid, company_id, user_id) VALUES ('l-903', 903, ?)").run(WHO.founder);
  const env: any = { DB: d1Over(db), JWT_SECRET: SECRET, ENVIRONMENT: 'development', TOKENS: memKV(), RATE_LIMITS: memKV(), APP_URL: 'https://axal.vc' };
  const call = async (who: number, path: string, body?: unknown, company?: number) => {
    db.prepare("INSERT OR IGNORE INTO user_sessions (user_id, jti, factor, created_at, last_step_up_at) VALUES (?, ?, 'totp', datetime('now'), datetime('now'))").run(who, `j-${who}`);
    const token = await new SignJWT({ user_id: who, jti: `j-${who}` }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(SECRET));
    const headers: Record<string, string> = { Authorization: `Bearer ${token}`, 'content-type': 'application/json' };
    if (company) headers['X-Company-Id'] = String(company);
    const res = await worker.fetch(new Request(`https://unit.test/api/services${path}`, { method: body ? 'POST' : 'GET', headers, body: body ? JSON.stringify(body) : undefined }), env, { waitUntil() {}, passThroughOnException() {} } as any);
    return { status: res.status, json: await res.json() as any };
  };
  const stored = () => db.prepare('SELECT uid, offering_id, requester_user_id, owner_user_id, note, project_id, status FROM service_engagements ORDER BY id').all().map((r: any) => ({ ...r }));
  const notices = () => db.prepare("SELECT user_id, title, body, link, category, channel FROM notifications_inbox WHERE type = 'service_requested' ORDER BY id").all().map((r: any) => ({ ...r }));
  return { db, env, call, stored, notices };
}

test('a booking keeps the note and the venture, answers its reference and status, and tells the firm once', async () => {
  const w = await world();
  try {
    const r = await w.call(WHO.founder, `/offerings/${SPRINT}/engage`, { project_id: VENTURE, notes: '  We launch in May.  ' });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    const [row, ...more] = w.stored();
    assert.deepEqual(more, []);
    assert.deepEqual(row, { uid: r.json.uid, offering_id: SPRINT, requester_user_id: WHO.founder, owner_user_id: WHO.firm, note: 'We launch in May.', project_id: VENTURE, status: 'pending' });
    assert.deepEqual(r.json, { ok: true, uid: row.uid, status: 'pending', project_id: VENTURE });
    assert.deepEqual(w.notices(), [{
      user_id: WHO.firm, title: 'New service request: Synthetic sprint',
      body: 'Person 4 asked for this service for Synthetic Orchard. Open your catalog to read the request.',
      link: '/offers/catalog', category: 'deals', channel: 'in_app,email',
    }]);
    assert.ok(!JSON.stringify(w.notices()).includes('May'), 'the note stays on the page');
  } finally { w.db.close(); }
});

test('an older caller’s note is kept, and a booking with no venture or note stores neither', async () => {
  const w = await world();
  try {
    assert.equal((await w.call(WHO.founder, `/offerings/${SPRINT}/engage`, { note: 'x'.repeat(2100) })).status, 200);
    const bare = await w.call(WHO.founder, `/offerings/${HQ_OFFER}/engage`, { notes: '   ' });
    assert.equal(bare.json.project_id, null);
    assert.deepEqual(w.stored().map((r: any) => [r.note?.length ?? null, r.project_id]), [[2000, null], [null, null]]);
    assert.deepEqual(w.notices().map((n: any) => [n.link, n.body]), [
      ['/offers/catalog', 'Person 4 asked for this service. Open your catalog to read the request.'],
      ['/build/marketplace?tab=offerings', 'Person 4 asked for this service. Open your catalog to read the request.'],
    ], 'an admin is sent to the page an admin can open');
  } finally { w.db.close(); }
});

test('a venture that is not the caller’s to book for is refused, and nothing is stored or sent', async () => {
  const w = await world();
  try {
    for (const [who, project_id] of [[WHO.founder, THEIRS], [WHO.founder, TRASHED], [WHO.founder, 999], [WHO.founder, 'abc'], [WHO.founder, 1.5], [WHO.advisor, VENTURE]] as const) {
      const r = await w.call(who, `/offerings/${SPRINT}/engage`, { project_id, notes: 'n' });
      assert.deepEqual([r.status, r.json.error], [404, 'project_not_found'], `${who} ${project_id}`);
    }
    assert.deepEqual(w.stored(), []);
    assert.deepEqual(w.notices(), []);
  } finally { w.db.close(); }
});

test('each end reads the request, and nobody else does', async () => {
  const w = await world();
  try {
    const sent = await w.call(WHO.founder, `/offerings/${SPRINT}/engage`, { project_id: VENTURE, notes: 'We launch in May.' });
    const own = await w.call(WHO.founder, '/requests?side=sent');
    const firm = await w.call(WHO.firm, '/requests?side=received');
    assert.deepEqual([own.status, firm.status], [200, 200]);
    const { created_at, ...item } = firm.json.items[0];
    assert.match(created_at, /^\d{4}-/);
    assert.deepEqual(item, {
      uid: sent.json.uid, status: 'pending', note: 'We launch in May.', quoted_price_cents: 120000, quoted_currency: 'USD',
      offering_id: SPRINT, offering_title: 'Synthetic sprint', project_id: VENTURE, project_name: 'Synthetic Orchard',
      requester_name: 'Person 4', owner_name: 'Person 2',
    });
    assert.deepEqual(own.json, firm.json);
    for (const [who, side] of [[WHO.founder, 'received'], [WHO.firm, 'sent'], [WHO.otherFirm, 'received'], [WHO.otherFounder, 'sent'], [WHO.hq, 'received'], [WHO.hq, 'sent']] as const) {
      const r = await w.call(who, `/requests?side=${side}`);
      assert.deepEqual([r.status, r.json.items, r.json.total], [200, [], 0], `${who} ${side}`);
    }
    for (const q of ['', '?side=all']) assert.deepEqual((await w.call(WHO.firm, `/requests${q}`)).json.error, 'side_required');
    for (const page of ['0', '1.5', 'x']) assert.deepEqual((await w.call(WHO.firm, `/requests?side=sent&page=${page}`)).json.error, 'invalid_page');
  } finally { w.db.close(); }
});

test('the firm’s list follows the agency it acts for, the founder’s does not, and both page newest first', async () => {
  const w = await world();
  try {
    const add = w.db.prepare("INSERT INTO service_engagements (uid, offering_id, requester_user_id, owner_user_id, created_at) VALUES (?, ?, 4, 2, ?)");
    for (let i = 0; i < 51; i += 1) add.run(`s-${i}`, SPRINT, `2026-01-01 00:00:${String(i).padStart(2, '0')}`);
    add.run('a-0', AUDIT, '2026-02-01 00:00:00');
    const read = async (who: number, q: string, company?: number) => (await w.call(who, `/requests?${q}`, undefined, company)).json;
    const sprint = await read(WHO.firm, 'side=received', 901);
    assert.deepEqual([sprint.total, sprint.items.length, sprint.has_more, sprint.items[0].uid], [51, 50, true, 's-50']);
    const last = await read(WHO.firm, 'side=received&page=2', 901);
    assert.deepEqual([last.items.map((r: any) => r.uid), last.has_more, last.page], [['s-0'], false, 2]);
    assert.deepEqual((await read(WHO.firm, 'side=received', 902)).items.map((r: any) => r.uid), ['a-0']);
    assert.equal((await read(WHO.founder, 'side=sent', 903)).total, 52);
  } finally { w.db.close(); }
});

test('a request survives the loss of its venture, without the venture', async () => {
  const w = await world();
  try {
    await w.call(WHO.founder, `/offerings/${SPRINT}/engage`, { project_id: VENTURE });
    const fk = w.db.prepare("SELECT \"table\", on_delete FROM pragma_foreign_key_list('service_engagements') WHERE \"from\" = 'project_id'").get();
    assert.deepEqual({ ...fk }, { table: 'projects', on_delete: 'SET NULL' });
    w.db.prepare('DELETE FROM projects WHERE id = ?').run(VENTURE);
    const [item] = (await w.call(WHO.firm, '/requests?side=received')).json.items;
    assert.equal(item.project_name, null);
  } finally { w.db.close(); }
});
