/**
 * D5456 part 3 (#5456, ADP-02) — the D5457 manifest list in a draft, the proposed lead, the project and lead pickers,
 * and the operation ledger's UNIQUE key. Real `node:sqlite` over the fresh schema; every company, venture, person and
 * figure is invented.
 *
 * What it proves:
 *   P1  a draft saved with ADP-02's field evidence AND a `package_items` manifest passes readiness's `manifest_valid`:
 *       the two shapes no longer reject each other (the 2026-12-04 audit's probe failed here).
 *   P2  a malformed manifest (ADP-02's own item shape, a forbidden kind, not a list) is a field error carrying the
 *       parser's code, and nothing is written; it is never stored as an empty list.
 *   P3  a lead must be an active admin or partner; an investor, an inactive partner or an unknown id is refused; a
 *       blank lead is null, not 0.
 *   P4  the pickers page past the first page by cursor, search on the server with LIKE wildcards escaped, leave out
 *       deleted projects, flag an archived issuer, and give a lead's id and name only (no email, no investor).
 *   P5  through the router: a partner is refused; a failed read is 503 `picker_unavailable`, never an empty page.
 *   P6  the ledger's UNIQUE (scope, actor, action, target, key) refuses a second row for one key, and two concurrent
 *       `new_round` creates under one key open ONE preparation (the in-code lookup alone cannot stop the race).
 *
 * MUTATION CHECKS (each was run; each turns at least one test here red):
 *   Q1  parseManifest reads `evidence_refs` again                      → P1 (manifest_valid fails on ADP-02 evidence)
 *   Q2  `package_items` stored without `parseManifest`                 → P2
 *   Q3  drop the store's lead eligibility check                       → P3
 *   Q4  the pickers ignore `cursor`                                    → P4 (page two repeats page one)
 *   Q5  LIKE without escaping                                         → P4 (`%` matches every project)
 *   Q6  the route answers `{items: []}` on a failed read               → P5
 *   Q7  drop `UNIQUE (scope_code, actor_user_id, action, target_uid, op_key)` from migration
 *       202611271043_5456_deal_preparation_operations.sql             → P6 (both assertions)
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/deal_drafts_5456_p3.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { SignJWT } from 'jose';
import { Hono } from 'hono';
import { SCHEMA_OPTIONS, loadSchema } from './_schema_once.mjs';
import { d1Over } from './_d1_sqlite.mjs';
import adminDealPreparations from '../src/routes/admin_deal_preparations.ts';
import { AUTH_ERROR_STATUSES } from '../src/util/authErrors.ts';
import { REVISION_CONTENT_KEYS, type PreparationCapability } from '../src/services/dealPreparation.ts';
import { createPreparationDraft, savePreparationDraft } from '../src/services/dealDraftStore.ts';
import { validateChanges } from '../src/services/dealDraftValidation.ts';
import { readPackageReadiness } from '../src/services/dealPackageReadiness.ts';
import { PICKER_PAGE_MAX, likePattern, pickPreparationLeads, pickPreparationProjects } from '../src/services/dealPreparationPickers.ts';

const JWT_SECRET = 'unit-test-jwt-secret-0123456789-abcdef';
const ADMIN = 1, PARTNER = 2, INVESTOR = 3, PARTNER_OFF = 4;
const ROLE: Record<number, string> = { 1: 'admin', 2: 'partner', 3: 'investor', 4: 'partner' };
const CO = 70, PROJ = 10;
const ALL: ReadonlySet<PreparationCapability> = new Set(['read', 'create', 'edit']);
const NOW = new Date('2026-12-04T12:00:00.000Z');
const deps = () => ({ capabilities: ALL, now: () => NOW }) as any;

function freshDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:', SCHEMA_OPTIONS);
  loadSchema(db);
  db.exec(`
    INSERT INTO users (id, role, name, email, is_active) VALUES
      (1, 'admin', 'Ada Admin', 'ada@example.test', 1), (2, 'partner', 'Pia Partner', 'pia@example.test', 1),
      (3, 'investor', 'Ivo Investor', 'ivo@example.test', 1), (4, 'partner', 'Old Partner', 'old@example.test', 0);
    INSERT INTO company_profiles (id, uid, company_name) VALUES (70, 'co-70', 'Harbor Ledger Inc'), (72, 'co-72', 'Archived Issuer Inc');
    UPDATE company_profiles SET archived_at = '2026-10-01 00:00:00' WHERE id = 72;
    INSERT INTO projects (id, name, company_id, sector) VALUES
      (10, 'Harbor Ledger', 70, 'fintech'), (11, 'Unincorporated Idea', NULL, 'health'), (14, 'Archived Venture', 72, 'retail'),
      (16, 'Gone Venture', 70, 'retail'), (17, '100% Organic', 70, 'food');
    UPDATE projects SET deleted_at = '2026-11-01 00:00:00' WHERE id = 16;
  `);
  return db;
}

const env = (db: DatabaseSync) => ({ DB: d1Over(db) }) as any;
const user = (id: number) => ({ id, role: ROLE[id], email: `${id}@example.test` }) as any;
const count = (db: DatabaseSync, sql: string) => Number((db.prepare(sql).get() as any).n);
let seq = 0;
const key = (tag = 'op') => `${tag}-${String(++seq).padStart(6, '0')}`;

async function created(db: DatabaseSync, content: Record<string, unknown>) {
  const out: any = await createPreparationDraft(env(db), user(ADMIN), { company_id: CO, project_id: PROJ, content, operation_key: key('c') }, deps());
  assert.equal(out.ok, true, JSON.stringify(out));
  return out;
}

const manifestItem = (ref: string, purpose = 'claim_support') => ({ kind: 'data_room_file', ref, version: 1, purpose });

test('P1 · a draft carrying field evidence and a package manifest passes readiness\'s manifest check', async () => {
  const db = freshDb();
  try {
    assert.ok((REVISION_CONTENT_KEYS as readonly string[]).includes('package_items'));
    const out = await created(db, {
      title: 'Harbor Ledger Seed',
      evidence_refs: [{ field: 'valuation_cap', kind: 'quoted', source: 'Term sheet v2, page 1' }],
      package_items: [manifestItem('f-open', 'publication_attachment')],
    });
    const read: any = await readPackageReadiness(env(db), user(ADMIN), out.preparation_uid, { writesFrozen: false, now: NOW.getTime() });
    assert.equal(read.ok, true, JSON.stringify(read));
    const check = read.result.checks.find((c: any) => c.id === 'manifest_valid');
    assert.ok(check, 'readiness reports a manifest_valid check');
    assert.equal(check.state, 'pass', JSON.stringify(check));
    // The stored manifest is the parser's normalised items, nothing more.
    const row: any = db.prepare('SELECT content_json FROM deal_preparation_revisions WHERE uid = ?').get(out.revision_uid);
    assert.deepEqual(JSON.parse(row.content_json).package_items, [manifestItem('f-open', 'publication_attachment')]);
  } finally { db.close(); }
});

test('P2 · a malformed manifest is a field error with the parser\'s code, and nothing is written', async () => {
  const cases: Array<[unknown, string]> = [
    [[{ field: 'target_raise', kind: 'typed', source: null, url: null }], 'item_unknown_field'],
    [[{ kind: 'bank_balance', ref: 'x', version: 1, purpose: 'valuation' }], 'kind_forbidden'],
    ['f-open', 'manifest_not_list'],
    [[manifestItem('f-open'), manifestItem('f-open')], 'item_duplicate'],
  ];
  for (const [raw, code] of cases) {
    const { values, errors } = validateChanges({ package_items: raw });
    assert.equal(errors.package_items, code, JSON.stringify(raw));
    assert.ok(!('package_items' in values), 'a refused manifest is never kept, not even as []');
  }
  const blank = validateChanges({ package_items: null });
  assert.equal(blank.values.package_items, null, 'blank means not recorded');
  const db = freshDb();
  try {
    const out: any = await createPreparationDraft(env(db), user(ADMIN), {
      company_id: CO, project_id: PROJ, content: { package_items: [{ kind: 'mercury_fact', ref: 'acct', version: 1, purpose: 'valuation' }] }, operation_key: key('c'),
    }, deps());
    assert.equal(out.ok, false);
    assert.equal(out.code, 'invalid_fields');
    assert.deepEqual(out.extra.fields, { package_items: 'kind_forbidden' });
    assert.equal(count(db, 'SELECT COUNT(*) AS n FROM deal_preparations'), 0);
  } finally { db.close(); }
});

test('P3 · a lead is an active admin or partner; anyone else is refused, and blank is null', async () => {
  const db = freshDb();
  try {
    const out = await created(db, { title: 'Harbor Ledger Seed', lead_partner_id: PARTNER });
    let revision = out.revision;
    for (const [lead, code] of [[INVESTOR, 'lead_not_eligible'], [PARTNER_OFF, 'lead_not_eligible'], [999, 'lead_not_eligible']] as const) {
      const r: any = await savePreparationDraft(env(db), user(ADMIN), out.preparation_uid, { expected_revision: revision, operation_key: key('s'), changes: { lead_partner_id: lead } }, deps());
      assert.equal(r.ok, false, `lead ${lead}`);
      assert.deepEqual(r.extra.fields, { lead_partner_id: code });
    }
    assert.equal(validateChanges({ lead_partner_id: 0 }).errors.lead_partner_id, 'invalid_user_id');
    assert.equal(validateChanges({ lead_partner_id: 'two' }).errors.lead_partner_id, 'invalid_user_id');
    assert.equal(validateChanges({ lead_partner_id: '2' }).values.lead_partner_id, 2);
    const ok: any = await savePreparationDraft(env(db), user(ADMIN), out.preparation_uid, { expected_revision: revision, operation_key: key('s'), changes: { lead_partner_id: ADMIN } }, deps());
    assert.equal(ok.ok, true, JSON.stringify(ok));
    revision = ok.revision;
    const cleared: any = await savePreparationDraft(env(db), user(ADMIN), out.preparation_uid, { expected_revision: revision, operation_key: key('s'), changes: { lead_partner_id: '' } }, deps());
    assert.equal(cleared.ok, true);
    const row: any = db.prepare('SELECT content_json FROM deal_preparation_revisions WHERE uid = ?').get(cleared.revision_uid);
    assert.equal(JSON.parse(row.content_json).lead_partner_id, null, 'a cleared lead is null, never 0');
  } finally { db.close(); }
});

test('P4 · pickers: every page is reachable by cursor, search is on the server and escaped, nothing extra is shown', async () => {
  const db = freshDb();
  try {
    for (let i = 0; i < 60; i += 1) db.prepare('INSERT INTO projects (id, name, company_id, sector) VALUES (?, ?, 70, ?)').run(100 + i, `Batch Venture ${i}`, 'saas');
    const seen: number[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const page = await pickPreparationProjects(env(db), { q: 'Batch', cursor, limit: 20 });
      seen.push(...page.items.map((p) => p.id));
      cursor = page.next_cursor;
      pages += 1;
    } while (cursor && pages < 10);
    assert.equal(pages, 3);
    assert.equal(seen.length, 60);
    assert.equal(new Set(seen).size, 60, 'no project repeats across pages');
    const all = await pickPreparationProjects(env(db), { limit: 500 });
    assert.equal(all.items.length, PICKER_PAGE_MAX, 'the page size is bounded');
    const first = await pickPreparationProjects(env(db), {});
    assert.ok(!first.items.some((p) => p.id === 16), 'a deleted project is not offered');
    const archived = first.items.find((p) => p.id === 14)!;
    assert.deepEqual(archived, { id: 14, name: 'Archived Venture', company_id: 72, company_name: 'Archived Issuer Inc', company_archived: true });
    assert.equal(first.items.find((p) => p.id === 11)!.company_id, null, 'an issuer-less project says so');
    const pct = await pickPreparationProjects(env(db), { q: '%' });
    assert.deepEqual(pct.items.map((p) => p.id), [17], '`%` is a character, not a wildcard');
    assert.equal(likePattern('  '), null);
    assert.equal(likePattern('a_b'), '%a\\_b%');
    const leads = await pickPreparationLeads(env(db), {});
    assert.deepEqual(leads.items, [{ id: 1, name: 'Ada Admin' }, { id: 2, name: 'Pia Partner' }], 'no investor, no inactive partner, no email');
    const onePage = await pickPreparationLeads(env(db), { limit: 1 });
    const next = await pickPreparationLeads(env(db), { limit: 1, cursor: onePage.next_cursor });
    assert.deepEqual(next.items.map((l) => l.id), [2]);
    assert.equal(next.next_cursor, null);
  } finally { db.close(); }
});

const app = (() => {
  const a = new Hono();
  a.route('/api/admin/deals', adminDealPreparations as any);
  a.onError((err: any, c) => {
    const st = AUTH_ERROR_STATUSES[err?.message ?? ''];
    return st ? c.json({ detail: err.message }, st) : c.json({ detail: 'Internal server error' }, 500);
  });
  return a;
})();

/** A D1 over `db` whose statements matching `failOn` throw, as a lost or failed read does. */
function failingD1(db: DatabaseSync, failOn: RegExp) {
  const inner = d1Over(db) as any;
  return {
    ...inner,
    prepare(sql: string) {
      if (failOn.test(sql)) {
        const boom = async () => { throw new Error('synthetic read failure'); };
        const api: any = { bind: () => api, all: boom, first: boom, run: boom };
        return api;
      }
      return inner.prepare(sql);
    },
  };
}

async function call(DB: unknown, who: number, path: string) {
  const tok = await new SignJWT({ user_id: who, role: ROLE[who] }).setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(JWT_SECRET));
  const res = await app.fetch(new Request(`http://x/api/admin/deals${path}`, { headers: { Authorization: `Bearer ${tok}` } }),
    { JWT_SECRET, ENVIRONMENT: 'development', DB } as any);
  return { status: res.status, body: await res.json().catch(() => null) as any };
}

test('P5 · the picker routes: admin only, and a failed read is unavailable, never an empty list', async () => {
  const db = freshDb();
  try {
    const ok = await call(d1Over(db), ADMIN, '/pickers/projects?q=Harbor');
    assert.equal(ok.status, 200);
    assert.deepEqual(ok.body.items.map((p: any) => p.id), [10]);
    const leads = await call(d1Over(db), ADMIN, '/pickers/leads');
    assert.equal(leads.status, 200);
    assert.ok(leads.body.items.every((l: any) => !('email' in l)));
    assert.equal((await call(d1Over(db), PARTNER, '/pickers/projects')).status, 403);
    assert.equal((await call(d1Over(db), INVESTOR, '/pickers/leads')).status, 403);
    const broken = await call(failingD1(db, /FROM projects p LEFT JOIN company_profiles/), ADMIN, '/pickers/projects');
    assert.equal(broken.status, 503);
    assert.equal(broken.body.error, 'picker_unavailable', JSON.stringify(broken.body));
    assert.ok(!Array.isArray(broken.body.items), 'no empty list stands in for a failed read');
    const brokenLeads = await call(failingD1(db, /SELECT id, name FROM users/), ADMIN, '/pickers/leads');
    assert.equal(brokenLeads.status, 503);
  } finally { db.close(); }
});

test('P6 · the ledger\'s UNIQUE key: one row per (scope, actor, action, target, key), and one preparation per raced key', async () => {
  const db = freshDb();
  try {
    const out = await created(db, { title: 'Harbor Ledger Seed' });
    const prep: any = db.prepare('SELECT id, working_revision_id FROM deal_preparations WHERE uid = ?').get(out.preparation_uid);
    const insert = db.prepare(`INSERT INTO deal_preparation_operations (scope_code, actor_user_id, action, target_uid, op_key, payload_sha256, preparation_id, revision_id, lock_version)
      VALUES ('hq', 1, 'save', ?, 'dup-key-0001', ?, ?, ?, 1)`);
    insert.run(out.preparation_uid, 'a'.repeat(64), prep.id, prep.working_revision_id);
    assert.throws(() => insert.run(out.preparation_uid, 'b'.repeat(64), prep.id, prep.working_revision_id), /UNIQUE constraint failed/);
    // The same key on another target or by another actor is a different operation.
    insert.run('other-target-01', 'c'.repeat(64), prep.id, prep.working_revision_id);

    // Two `new_round` creates racing on one key: both pass the lookup before either commits; only the constraint
    // stops the second batch, which then reads the first one's outcome.
    const raced = key('race');
    const input = { company_id: CO, project_id: PROJ, new_round: true, content: { title: 'Second round' }, operation_key: raced };
    const before = count(db, 'SELECT COUNT(*) AS n FROM deal_preparations');
    const [a, b]: any[] = await Promise.all([
      createPreparationDraft(env(db), user(ADMIN), input, deps()),
      createPreparationDraft(env(db), user(ADMIN), input, deps()),
    ]);
    assert.equal(a.ok && b.ok, true, JSON.stringify([a, b]));
    assert.equal(a.preparation_uid, b.preparation_uid, 'both answers name the one preparation');
    assert.equal(count(db, 'SELECT COUNT(*) AS n FROM deal_preparations') - before, 1, 'one key opened one preparation');
  } finally { db.close(); }
});
