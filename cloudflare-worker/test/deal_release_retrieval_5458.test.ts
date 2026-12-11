/**
 * D5458 part 5 (#5458, ADP-04 of #5453, row 5) — the investor's retrieval route, `GET /api/deal-releases/:dealId`
 * (`routes/deal_release_reader.ts`), over the migrated schema with real authentication and the real release store.
 * A preparation is written, submitted, approved and published through the store; each case then changes one source
 * or one fact of the reader's standing and reads again through the route. Synthetic people and documents only.
 *
 *   R1  after publish, the reader with a grant and an NDA is served the investor projection with every package item
 *   R2  each of these drops exactly its own items from `content.evidence` on the next read: a revoked grant, an
 *       expired grant, a trashed file, a folder taken out of the grant's scope, unpinned evidence
 *   R3  an NDA revocation downgrades the reader to the teaser; a deactivated reader reads nothing (401 at sign-in;
 *       the release itself answers not_found)
 *   R4  a reader the release does not admit, a deal with no live release and a missing deal answer the same 404
 *       body; a failed read is 503 `unreadable`, never an empty view
 *   R5  the response is the store's view and the preview's for the same facts; no file name, ref or withheld count
 *       leaks; nothing is written
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/deal_release_retrieval_5458.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { SignJWT } from 'jose';
import { Hono } from 'hono';
import { SCHEMA_OPTIONS, loadSchema } from './_schema_once.mjs';
import { d1Over } from './_d1_sqlite.mjs';
import { mount } from '../src/routes/deal_release_reader.ts';
import { AUTH_ERROR_STATUSES } from '../src/util/authErrors.ts';
import type { PreparationCapability } from '../src/services/dealPreparation.ts';
import { createPreparationDraft } from '../src/services/dealDraftStore.ts';
import { canonicalJson } from '../src/services/dealPackageManifest.ts';
import { decideReview, previewRelease, publishRelease, readReleaseForReader, submitForReview } from '../src/services/dealReleaseStore.ts';

const JWT_SECRET = 'unit-test-jwt-secret-0123456789-abcdef';
const AUTHOR = 1, REVIEWER = 6, SUPER = 7, PARTNER = 2, FOUNDER = 30;
const IVY = 20, IAN = 21, UNA = 22;
const ROLE: Record<number, string> = { 1: 'admin', 6: 'admin', 7: 'admin', 2: 'partner', 20: 'investor', 21: 'investor', 22: 'investor', 30: 'founder' };
const CO = 70, PROJ = 10;
const ALL: ReadonlySet<PreparationCapability> = new Set(['read', 'create', 'edit', 'submit', 'review', 'publish', 'withdraw']);
const NOW = new Date('2026-12-04T12:00:00.000Z');
const deps = () => ({ capabilities: ALL, now: () => NOW }) as any;

const BASE = {
  title: 'Harbor Ledger Seed', summary: 'Ledger tooling for harbours.', description: 'A seed round for Harbor Ledger.', sector: 'fintech',
  instrument: 'SAFE', currency: 'USD', target_raise: 1000000, minimum_check: 25000, internal_notes: 'PRIVATE-NOTE do not show',
};
const ITEMS = [
  { kind: 'data_room_file', ref: 'f-company', version: 1, purpose: 'publication_attachment' },
  { kind: 'data_room_file', ref: 'f-model', version: 1, purpose: 'valuation' },
  { kind: 'raise_evidence_item', ref: 'e-revenue', version: 1, purpose: 'claim_support' },
];
const CONTENT = { ...BASE, audience_manifest: { audience: 'invited', recipients: [IVY, IAN] }, package_items: ITEMS };
/** What `content.evidence` lists for each item: kind, source word, date and purpose (never a ref or a name). */
const SHOWN: Record<string, Record<string, unknown>> = {
  'f-company': { kind: 'data_room_file', category: 'document', as_of: '2026-10-01', purpose: 'publication_attachment' },
  'f-model': { kind: 'data_room_file', category: 'connector', as_of: '2026-10-02', purpose: 'valuation' },
  'e-revenue': { kind: 'raise_evidence_item', category: 'connector', as_of: '2026-10-10', purpose: 'claim_support' },
};
const NAMES = ['Harbor overview.pdf', 'Harbor model.xlsx', 'Harbor monthly revenue', 'f-company', 'f-model', 'e-revenue', 'withheld'];

function freshDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:', SCHEMA_OPTIONS);
  loadSchema(db);
  db.exec(`
    INSERT INTO users (id, role, name, email, is_active, founder_id) VALUES
      (1, 'admin', 'Ada Author', 'ada@example.test', 1, NULL), (6, 'admin', 'Bea Reviewer', 'bea@example.test', 1, NULL),
      (7, 'admin', 'Cy Super', 'cy@example.test', 1, NULL), (2, 'partner', 'Pia Partner', 'pia@example.test', 1, NULL),
      (20, 'investor', 'Ivy Investor', 'ivy@example.test', 1, NULL), (21, 'investor', 'Ian Investor', 'ian@example.test', 1, NULL),
      (22, 'investor', 'Una Outsider', 'una@example.test', 1, NULL), (30, 'founder', 'Fay Founder', 'fay@example.test', 1, 300);
    INSERT INTO super_admins (user_id) VALUES (7);
    INSERT INTO founders (id, name, email) VALUES (300, 'Fay Founder', 'fay@example.test');
    INSERT INTO company_profiles (id, uid, company_name) VALUES (70, 'co-70', 'Harbor Ledger Inc');
    INSERT INTO projects (id, name, company_id, sector, founder_id) VALUES (10, 'Harbor Ledger', 70, 'fintech', 300);
    INSERT INTO pairwise_ndas (party_a_user_id, party_b_user_id, status) VALUES (30, 20, 'active');
    INSERT INTO data_room_folders (id, uid, project_id, name, visibility) VALUES (300, 'fo-company', 10, 'Company', 'open'), (301, 'fo-data', 10, 'Data', 'open');
    INSERT INTO data_room_files (id, uid, project_id, folder_id, name, r2_key, visibility, access_tier, access_expires_at, source_kind, removed_at, updated_at) VALUES
      (401, 'f-company', 10, 300, 'Harbor overview.pdf', 'k1', 'open', 'invited', NULL, 'document', NULL, '2026-10-01 09:00:00'),
      (402, 'f-model', 10, 301, 'Harbor model.xlsx', 'k2', 'open', 'invited', NULL, 'connector', NULL, '2026-10-02 09:00:00');
    INSERT INTO data_room_grants (id, uid, project_id, investor_user_id, granted_by_user_id, status, folders_scoped) VALUES
      (601, 'g-ivy', 10, 20, 30, 'active', 1), (602, 'g-ian', 10, 21, 30, 'active', 0);
    INSERT INTO data_room_grant_folders (grant_id, folder_id) VALUES (601, 300), (601, 301);
  `);
  db.prepare(`INSERT INTO raise_evidence_items (uid, project_id, area, kind, source_table, source_ref, source_label, strength,
    observed_on, summary, snapshot_hash, state, visibility, private_reason, version, mutation_uid)
    VALUES ('e-revenue', 10, 'Data room', 'revenue', 'synthetic', 's1', 'connector', 'measured', '2026-10-10', 'Harbor monthly revenue', 'h', 'pinned', 'summary', NULL, 1, 'm1')`).run();
  return db;
}

const env = (db: DatabaseSync) => ({ DB: d1Over(db), JWT_SECRET, ENVIRONMENT: 'development' }) as any;
const user = (id: number) => ({ id, role: ROLE[id], email: `${id}@example.test`, is_super_admin: id === SUPER ? 1 : 0 }) as any;
const row = (db: DatabaseSync, sql: string, ...args: any[]) => db.prepare(sql).get(...args) as any;
const count = (db: DatabaseSync, sql: string) => Number((db.prepare(sql).get() as any).n);
let seq = 0;
const key = (tag: string) => `${tag}-${String(++seq).padStart(6, '0')}`;
const lock = (db: DatabaseSync, uid: string) => Number(row(db, 'SELECT lock_version AS n FROM deal_preparations WHERE uid = ?', uid).n);
const working = (db: DatabaseSync, uid: string) => String(row(db, 'SELECT r.uid AS u FROM deal_preparations p JOIN deal_preparation_revisions r ON r.id = p.working_revision_id WHERE p.uid = ?', uid).u);

/** A private draft, a revision carrying the package, submitted by the author, approved, published by a Super Admin. */
async function released(db: DatabaseSync, content: Record<string, unknown> = CONTENT) {
  const c: any = await createPreparationDraft(env(db), user(AUTHOR), { company_id: CO, project_id: PROJ, content: { title: BASE.title }, new_round: false, operation_key: key('c') }, deps());
  assert.equal(c.ok, true, JSON.stringify(c));
  const uid = c.preparation_uid as string;
  const p = row(db, 'SELECT id, company_id, project_id FROM deal_preparations WHERE uid = ?', uid);
  const json = canonicalJson(content);
  db.prepare(`INSERT INTO deal_preparation_revisions (uid, preparation_id, revision_no, company_id, project_id, content_json, content_sha256, created_by_user_id)
    VALUES (?, ?, 2, ?, ?, ?, ?, ?)`).run(`rev-${uid.slice(0, 8)}-2`, p.id, p.company_id, p.project_id, json, createHash('sha256').update(json).digest('hex'), AUTHOR);
  db.prepare(`UPDATE deal_preparations SET working_revision_id = (SELECT id FROM deal_preparation_revisions WHERE uid = ?), lock_version = lock_version + 1 WHERE id = ?`).run(`rev-${uid.slice(0, 8)}-2`, p.id);
  const s: any = await submitForReview(env(db), user(AUTHOR), uid, { expected_revision: lock(db, uid), operation_key: key('s') }, deps());
  assert.equal(s.ok, true, JSON.stringify(s));
  const a: any = await decideReview(env(db), user(REVIEWER), uid, { decision: 'approve', revision_uid: working(db, uid), operation_key: key('a') }, deps());
  assert.equal(a.ok, true, JSON.stringify(a));
  const out: any = await publishRelease(env(db), user(SUPER), uid, { revision_uid: working(db, uid), operation_key: key('p') }, deps());
  assert.equal(out.ok, true, JSON.stringify(out));
  return { uid, dealId: Number(row(db, 'SELECT deal_id AS n FROM deal_preparations WHERE uid = ?', uid).n) };
}

function app() {
  const a = new Hono();
  a.route(mount.path, mount.router);
  a.onError((err: any, c) => c.json({ detail: err.message }, (AUTH_ERROR_STATUSES[err?.message ?? ''] ?? 500) as any));
  return a;
}

async function get(e: any, who: number, dealId: number | string) {
  const token = await new SignJWT({ user_id: who }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(JWT_SECRET));
  const res = await app().request(`/api/deal-releases/${dealId}`, { headers: { Authorization: `Bearer ${token}` } }, e);
  const text = await res.text();
  return { status: res.status, body: JSON.parse(text), text };
}

const shown = (...refs: string[]) => refs.map((r) => SHOWN[r]);

/** Every table a read could plausibly touch, to prove the route wrote nothing. */
const marks = (db: DatabaseSync) => Object.fromEntries(['deal_preparations', 'deal_preparation_releases', 'deal_release_operations', 'deal_release_notice_intents',
  'notifications', 'data_room_grants', 'data_room_files', 'raise_evidence_items', 'pairwise_ndas', 'admin_audit_log', 'deals']
  .map((t) => [t, count(db, `SELECT COUNT(*) AS n FROM ${t}`)]));

test('R1 · after publish, the reader with a grant and an NDA is served the investor projection with every package item', async () => {
  const db = freshDb();
  try {
    const { dealId } = await released(db);
    const ivy = await get(env(db), IVY, dealId);
    assert.equal(ivy.status, 200, ivy.text);
    assert.equal(ivy.body.projection, 'investor');
    assert.deepEqual(ivy.body.view.content.evidence, shown('f-company', 'f-model', 'e-revenue'));
    assert.equal(ivy.body.view.content.target_raise, 1000000);
    // IAN has a grant but no NDA: the teaser, which carries no evidence and no terms.
    const ian = await get(env(db), IAN, dealId);
    assert.deepEqual([ian.status, ian.body.projection, ian.body.view.content.evidence, ian.body.view.content.target_raise], [200, 'marketplace_teaser', undefined, undefined]);
  } finally { db.close(); }
});

test('R2 · each revocation drops exactly its own items on the next read', async () => {
  const cases: Array<[string, string, string[]]> = [
    ['revoked grant', `UPDATE data_room_grants SET status = 'revoked' WHERE id = 601`, []],
    ['expired grant', `UPDATE data_room_grants SET expires_at = '2026-01-01 00:00:00' WHERE id = 601`, []],
    ['trashed file', `UPDATE data_room_files SET removed_at = '2026-11-01 09:00:00' WHERE uid = 'f-company'`, ['f-model', 'e-revenue']],
    ['folder out of scope', `DELETE FROM data_room_grant_folders WHERE grant_id = 601 AND folder_id = 301`, ['f-company', 'e-revenue']],
    ['unpinned evidence', `UPDATE raise_evidence_items SET state = 'unpinned' WHERE uid = 'e-revenue'`, ['f-company', 'f-model']],
  ];
  for (const [label, revoke, left] of cases) {
    const db = freshDb();
    try {
      const { dealId } = await released(db);
      assert.equal((await get(env(db), IVY, dealId)).body.view.content.evidence.length, 3, label);
      db.exec(revoke);
      const after = await get(env(db), IVY, dealId);
      assert.deepEqual([after.status, after.body.projection], [200, 'investor'], label);
      assert.deepEqual(after.body.view.content.evidence, shown(...left), label);
      for (const name of NAMES) assert.ok(!after.text.includes(name), `${label}: ${name} must not appear`);
    } finally { db.close(); }
  }
});

test('R3 · an NDA revocation downgrades the reader to the teaser; a deactivated reader reads nothing', async () => {
  const db = freshDb();
  try {
    const { dealId } = await released(db);
    db.exec(`UPDATE pairwise_ndas SET status = 'revoked' WHERE party_b_user_id = ${IVY}`);
    const teaser = await get(env(db), IVY, dealId);
    assert.deepEqual([teaser.status, teaser.body.projection, teaser.body.view.content.evidence], [200, 'marketplace_teaser', undefined]);
    db.exec(`UPDATE users SET is_active = 0 WHERE id = ${IVY}`);
    const gone = await get(env(db), IVY, dealId);
    // A deactivated account is refused by sign-in (`requireAuth`) before the route runs: 401, nothing of the deal.
    // The release's own decision for the same reader is not_found, which the route answers as 404.
    assert.deepEqual([gone.status, gone.body], [401, { detail: 'Unauthorized' }]);
    assert.deepEqual(await readReleaseForReader(env(db), user(IVY), dealId), { ok: false, code: 'not_found' });
  } finally { db.close(); }
});

test('R4 · not admitted, not released and missing all answer the same 404; a failed read is 503 unreadable', async () => {
  const db = freshDb();
  try {
    const { dealId } = await released(db);
    const missing = await get(env(db), UNA, 999999);
    assert.equal(missing.status, 404);
    assert.deepEqual(missing.body.error, 'not_found');
    for (const [who, id] of [[UNA, dealId], [PARTNER, dealId], [FOUNDER, dealId], [IVY, 999999], [IVY, '0'], [IVY, '12abc']] as const) {
      const r = await get(env(db), who, id);
      assert.deepEqual([r.status, r.body], [404, missing.body], `user ${who} deal ${id}`);
    }
    db.exec(`UPDATE deal_preparations SET publication_state = 'withdrawn'`);
    const withdrawn = await get(env(db), IVY, dealId);
    assert.deepEqual([withdrawn.status, withdrawn.body], [404, missing.body], 'a withdrawn release reads as missing');
    db.exec(`UPDATE deal_preparations SET publication_state = 'published'`);
    // The reader's standing cannot be read: 503, never an empty view or a 404.
    const e = env(db);
    const inner = e.DB;
    e.DB = { ...inner, prepare: (sql: string) => (/FROM users u WHERE u.id IN/.test(sql) ? { bind: () => ({ all: async () => { throw new Error('read failed'); } }) } : inner.prepare(sql)) };
    const broken = await get(e, IVY, dealId);
    assert.deepEqual([broken.status, broken.body.error], [503, 'unreadable'], broken.text);
    assert.ok(!broken.text.includes('read failed'), 'the exception text never reaches the body');
    // The store itself throwing is also 503.
    const thrower = env(db);
    const real = thrower.DB;
    thrower.DB = { ...real, prepare: (sql: string) => (/FROM deal_preparations WHERE deal_id = \?/.test(sql) ? { bind: () => ({ first: async () => { throw new Error('boom'); } }) } : real.prepare(sql)) };
    const thrown = await get(thrower, IVY, dealId);
    assert.deepEqual([thrown.status, thrown.body.error], [503, 'unreadable'], thrown.text);
  } finally { db.close(); }
});

test('R5 · the response is the store\'s view and the preview\'s for the same facts, leaks nothing, and writes nothing', async () => {
  const db = freshDb();
  try {
    const { uid, dealId } = await released(db);
    const before = marks(db);
    const ivy = await get(env(db), IVY, dealId);
    const ian = await get(env(db), IAN, dealId);
    const store: any = await readReleaseForReader(env(db), user(IVY), dealId);
    assert.deepEqual(ivy.body, JSON.parse(JSON.stringify({ projection: store.projection, release_uid: store.release_uid, view: store.view })));
    // The preview's synthetic readers hold no grant, so they match a reader with none: the teaser, and an NDA reader
    // whose grant was revoked (no item delivered).
    const teaserPreview: any = await previewRelease(env(db), uid, { audience: 'invited_without_nda' }, deps());
    assert.deepEqual(ian.body.view, JSON.parse(JSON.stringify(teaserPreview.view)));
    db.exec(`UPDATE data_room_grants SET status = 'revoked' WHERE id = 601`);
    const noGrant = await get(env(db), IVY, dealId);
    const ndaPreview: any = await previewRelease(env(db), uid, { audience: 'nda_authorised' }, deps());
    assert.deepEqual(noGrant.body.view, JSON.parse(JSON.stringify(ndaPreview.view)));
    db.exec(`UPDATE data_room_grants SET status = 'active' WHERE id = 601`);
    for (const r of [ivy, ian, noGrant]) {
      for (const secret of [...NAMES, 'PRIVATE-NOTE', 'internal_notes', 'audience_manifest', 'package_items', 'recipients']) {
        assert.ok(!r.text.includes(secret), secret);
      }
    }
    assert.deepEqual(marks(db), before, 'a read writes nothing');
  } finally { db.close(); }
});
