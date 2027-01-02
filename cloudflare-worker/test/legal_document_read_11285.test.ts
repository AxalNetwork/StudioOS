/**
 * D11285 (#11285): a deal's legal document can be read by the people who run
 * the spin-out wizard on it. The real Worker runs over the full schema; every
 * account, venture and term is invented, and nothing calls a model.
 *
 *   · the text read is the exact text a recorded signature applies to, before and after it;
 *   · another role gets 403, and a partner or investor outside the deal gets 404;
 *   · lists and the wizard's status never carry the text;
 *   · a signature that names a draft other than the current one is refused.
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { SignJWT } from 'jose';
import worker from '../src/index.ts';
import { d1Over } from './_d1_sqlite.mjs';
import { memKV } from './_mem_kv.mjs';
import { migratedDatabase, removeMigratedDatabases } from './_storage_schema.ts';

const SECRET = 'test'.repeat(16);
const WHO = { hq: 1, outsider: 2, investor: 3, member: 4, founder: 5 } as const;
after(() => removeMigratedDatabases());

async function world() {
  const db: any = migratedDatabase(); db.exec('PRAGMA foreign_keys = OFF');
  for (const [id, role] of [[1, 'admin'], [2, 'partner'], [3, 'investor'], [4, 'partner'], [5, 'founder']] as const) {
    db.prepare('INSERT INTO users (id, uid, name, email, role, is_active, email_verified, partner_id) VALUES (?, ?, ?, ?, ?, 1, 1, ?)')
      .run(id, `u-${id}`, `Person ${id}`, `p${id}@example.test`, role, role === 'partner' ? 20 + id : null);
  }
  db.prepare("UPDATE users SET subscription_tier = 'studio', subscription_renews_at = '2999-01-01 00:00:00' WHERE id = ?").run(WHO.founder);
  for (const id of [1, 2]) {
    db.prepare("INSERT INTO projects (id, uid, name, founder_id, status, stage) VALUES (?, ?, ?, 11, 'spinout', 'launch')").run(id, `p-${id}`, `Venture ${id}`);
    db.prepare('INSERT INTO subsidiaries (deal_id, subsidiary_name) VALUES (?, ?)').run(id, `Venture ${id} Inc`);
  }
  const seat = db.prepare("INSERT INTO project_members (project_id, user_id, role, status) VALUES (1, ?, 'cofounder', 'accepted')");
  seat.run(WHO.member); seat.run(WHO.founder);
  const env: any = { DB: d1Over(db), JWT_SECRET: SECRET, ENVIRONMENT: 'development', TOKENS: memKV(), RATE_LIMITS: memKV(), APP_URL: 'https://axal.vc' };
  const call = async (who: number, path: string, body?: unknown) => {
    db.prepare("INSERT OR IGNORE INTO user_sessions (user_id, jti, factor, created_at, last_step_up_at) VALUES (?, ?, 'totp', datetime('now'), datetime('now'))").run(who, `j-${who}`);
    const token = await new SignJWT({ user_id: who, jti: `j-${who}` }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(SECRET));
    const res = await worker.fetch(new Request(`https://unit.test/api/legalcap${path}`, { method: body ? 'POST' : 'GET', headers: { Authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }), env, { waitUntil() {}, passThroughOnException() {} } as any);
    const raw = await res.text();
    return { status: res.status, headers: res.headers, raw, json: () => JSON.parse(raw) };
  };
  const draft = async (deal = 1) => {
    const r = await call(WHO.hq, '/spinout/ip-transfer', { deal_id: deal });
    assert.equal(r.status, 200, r.raw);
    return r.json().draft_doc_id as number;
  };
  const stored = (id: number) => JSON.parse(db.prepare('SELECT content FROM legal_documents WHERE id = ?').get(id).content).body as string;
  const reads = () => db.prepare("SELECT user_id, entity_id FROM activity_logs WHERE action = 'legal_document_read' ORDER BY id").all().map((r: any) => `${r.user_id}:${r.entity_id}`);
  return { db, call, draft, stored, reads };
}

test('the draft is read exactly as it will be signed, and reads the same once its signature is recorded', async () => {
  const w = await world();
  try {
    const id = await w.draft();
    const before = (await w.call(WHO.hq, '/spinout/status/1')).json();
    assert.equal(before.ip_draft_doc_id, id, 'the wizard finds the draft on a later visit');
    const r = await w.call(WHO.hq, `/legal/docs/1/${id}/text`);
    assert.equal(r.status, 200, r.raw);
    assert.equal(r.raw, w.stored(id));
    assert.match(r.raw, /INTELLECTUAL PROPERTY ASSIGNMENT[\s\S]+Venture 1/);
    assert.equal(r.headers.get('content-type'), 'text/plain; charset=utf-8');
    assert.equal(r.headers.get('content-disposition'), `attachment; filename="ip-license-${id}-v1.txt"`);
    assert.equal(r.headers.get('cache-control'), 'no-store');

    const signed = await w.call(WHO.hq, '/spinout/ip-transfer', { deal_id: 1, signed: { signed_by_name: 'Synthetic Signer', signed_on: '2026-11-05', document_id: id } });
    assert.equal(signed.status, 200, signed.raw);
    assert.equal((await w.call(WHO.hq, `/legal/docs/1/${id}/text`)).raw, r.raw);
    w.db.prepare("INSERT INTO legal_documents (deal_id, type, status) VALUES (1, 'IP_license', 'generated')").run(); // a later draft awaits no signature
    const after = (await w.call(WHO.hq, '/spinout/status/1')).json();
    assert.deepEqual([after.ip_draft_doc_id, after.subsidiary.ip_license_doc_id], [null, id]);
    assert.deepEqual(w.reads(), [`1:${id}`, `1:${id}`], 'each read is logged');
  } finally { w.db.close(); }
});

test('only the wizard’s roles on that deal can read it, and a document answers only under its own deal', async () => {
  const w = await world();
  try {
    const mine = await w.draft(1), other = await w.draft(2);
    assert.equal((await w.call(WHO.member, `/legal/docs/1/${mine}/text`)).status, 200);
    assert.equal((await w.call(WHO.founder, `/legal/docs/1/${mine}/text`)).status, 403);
    for (const who of [WHO.outsider, WHO.investor]) assert.equal((await w.call(who, `/legal/docs/1/${mine}/text`)).status, 404);
    assert.equal((await w.call(WHO.member, `/legal/docs/2/${other}/text`)).status, 404);
    for (const id of [String(other), '9999', 'x', `${mine}x`]) {
      const r = await w.call(WHO.member, `/legal/docs/1/${id}/text`);
      assert.deepEqual([r.status, r.json().error], [404, 'document_not_found'], id);
    }
    assert.deepEqual(w.reads(), [`${WHO.member}:${mine}`], 'a refused read is not logged as one');
  } finally { w.db.close(); }
});

test('no list carries the text, and a document with no stored text says so', async () => {
  const w = await world();
  try {
    const id = await w.draft();
    w.db.prepare("INSERT INTO legal_documents (deal_id, type, status) VALUES (1, 'SAFE', 'draft')").run();
    const empty = Number(w.db.prepare('SELECT MAX(id) AS id FROM legal_documents').get().id);
    const list = await w.call(WHO.hq, '/legal/docs/1');
    const founders = await w.call(WHO.founder, '/legal/docs/1');
    for (const r of [list, founders, await w.call(WHO.hq, '/spinout/status/1')]) assert.doesNotMatch(r.raw, /INTELLECTUAL PROPERTY/);
    assert.deepEqual(Object.fromEntries(list.json().map((d: any) => [d.id, d.content_available])), { [id]: true, [empty]: false });
    assert.ok(founders.json().every((d: any) => d.content_available === false), 'a reader without the text is not told to fetch it');
    const r = await w.call(WHO.hq, `/legal/docs/1/${empty}/text`);
    assert.deepEqual([r.status, r.json().error], [404, 'document_has_no_text']);
  } finally { w.db.close(); }
});

test('a signature that names another draft is refused and records nothing', async () => {
  const w = await world();
  try {
    const first = await w.draft();
    const sign = (document_id: unknown) => w.call(WHO.hq, '/spinout/ip-transfer', { deal_id: 1, signed: { signed_by_name: 'Synthetic Signer', signed_on: '2026-11-05', document_id } });
    w.db.prepare("INSERT INTO legal_documents (deal_id, type, status, content) SELECT deal_id, type, status, content FROM legal_documents WHERE id = ?").run(first);
    const r = await sign(first);
    assert.deepEqual([r.status, r.json().error], [409, 'ip_draft_changed']);
    assert.equal(w.db.prepare("SELECT COUNT(*) AS n FROM legal_documents WHERE status = 'signed'").get().n, 0);
    const now = (await w.call(WHO.hq, '/spinout/status/1')).json().ip_draft_doc_id;
    assert.notEqual(now, first);
    assert.equal((await sign(now)).status, 200);

    // With no draft at all, a named one is not replaced by a new text nobody has read.
    const none = await w.call(WHO.hq, '/spinout/ip-transfer', { deal_id: 2, signed: { signed_by_name: 'Synthetic Signer', signed_on: '2026-11-05', document_id: first } });
    assert.equal(none.status, 409);
    assert.equal(w.db.prepare('SELECT COUNT(*) AS n FROM legal_documents WHERE deal_id = 2').get().n, 0);
  } finally { w.db.close(); }
});
