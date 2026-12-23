/**
 * D7847 (#7847): the prospect people table on the canonical migrated schema — a reference and a decision only, the two
 * book kinds, one row per prospect and book row, and removal with the owner or the prospect.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs --test cloudflare-worker/test/research_partnership_prospect_people_schema_7847.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { loadSchema, SCHEMA_OPTIONS } from './_schema_once.mjs';
import { POINTER_BOOK_KINDS } from '../src/services/researchPartnershipProspectPeople.ts';

const OWNER = 784791;
const TABLE = 'research_partnership_prospect_people';

function fixture() {
  const db = new DatabaseSync(':memory:', SCHEMA_OPTIONS);
  loadSchema(db);
  db.exec(`INSERT INTO users(id,email,name,role,is_active) VALUES (${OWNER},'7847-schema@example.invalid','Synthetic owner','founder',1)`);
  const prospect = db.prepare(`INSERT INTO research_partnership_prospects (id,uid,owner_user_id,company_uid,company_saved_name,objective,created_at,updated_at)
    VALUES (?,?,${OWNER},?,'Synthetic Schema Co','referral','2026-12-23T00:00:00Z','2026-12-23T00:00:00Z')`);
  prospect.run(1, 'pp_schema_1', 'co-1');
  prospect.run(2, 'pp_schema_2', 'co-2');
  return db;
}
const insert = (db: DatabaseSync, over: Record<string, unknown> = {}) => {
  const row: Record<string, unknown> = {
    prospect_id: 1, owner_user_id: OWNER, book_kind: 'network_connections', book_record_id: '7', state: 'confirmed',
    decided_by_user_id: OWNER, decided_at: '2026-12-23T00:00:00Z', ...over,
  };
  const keys = Object.keys(row);
  return db.prepare(`INSERT INTO ${TABLE} (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`).run(...(keys.map((k) => row[k]) as any[]));
};
const count = (db: DatabaseSync) => (db.prepare(`SELECT COUNT(*) AS n FROM ${TABLE}`).get() as any).n;

test('the columns are a reference and a decision: no name, address, person uid, source or organisation', () => {
  const db = fixture();
  try {
    const cols = (db.prepare(`PRAGMA table_info(${TABLE})`).all() as any[]).map((c) => c.name);
    assert.deepEqual(cols, ['id', 'prospect_id', 'owner_user_id', 'book_kind', 'book_record_id', 'state', 'decided_by_user_id', 'decided_at']);
  } finally {
    db.close();
  }
});

test('the book kinds are the two the service names; partner_book_contacts and any other kind or state is refused', () => {
  const db = fixture();
  try {
    for (const kind of POINTER_BOOK_KINDS) insert(db, { book_kind: kind });
    for (const kind of ['partner_book_contacts', 'person', '']) assert.throws(() => insert(db, { book_kind: kind }), /CHECK/, kind);
    assert.throws(() => insert(db, { state: 'suggested', book_record_id: '8' }), /CHECK/);
    assert.throws(() => insert(db, { book_record_id: '' }), /CHECK/);
  } finally {
    db.close();
  }
});

test('one row per prospect and book row; two prospects each keep their own', () => {
  const db = fixture();
  try {
    insert(db);
    assert.throws(() => insert(db, { state: 'dismissed' }), /UNIQUE/);
    insert(db, { prospect_id: 2 });
    assert.equal(count(db), 2);
  } finally {
    db.close();
  }
});

test('deleting the prospect removes its rows, and deleting the owner removes the rest', () => {
  const db = fixture();
  try {
    insert(db);
    insert(db, { prospect_id: 2 });
    db.exec('PRAGMA foreign_keys = ON'); // D1 enforces foreign keys; the local schema loader leaves them off.
    db.exec('DELETE FROM research_partnership_prospects WHERE id = 1');
    assert.equal(count(db), 1);
    const cascades = (db.prepare(`PRAGMA foreign_key_list(${TABLE})`).all() as any[]).map((f) => [f.from, f.table, f.on_delete]).sort();
    assert.deepEqual(cascades, [['owner_user_id', 'users', 'CASCADE'], ['prospect_id', 'research_partnership_prospects', 'CASCADE']]);
    db.exec(`DELETE FROM users WHERE id = ${OWNER}`);
    assert.equal(count(db), 0);
  } finally {
    db.close();
  }
});
