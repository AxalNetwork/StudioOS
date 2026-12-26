/**
 * D7846 (#7846): the partnership prospect tables on the canonical migrated schema — the closed sets, the basis
 * each partnership state needs, one row per owner, venture or none, company and objective, http or https links,
 * and no column that holds a person.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs --test cloudflare-worker/test/research_partnership_prospects_schema_7846.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { loadSchema, SCHEMA_OPTIONS } from './_schema_once.mjs';
import { PARTNERSHIP_STATES, PROSPECT_OBJECTIVES } from '../src/services/researchPartnershipProspects.ts';

const OWNER = 784691;

function fixture() {
  const db = new DatabaseSync(':memory:', SCHEMA_OPTIONS);
  loadSchema(db);
  db.exec(`INSERT INTO users(id,email,name,role,is_active) VALUES (${OWNER},'7846-schema@example.invalid','Synthetic owner','founder',1)`);
  return db;
}
let n = 0;
const insert = (db: DatabaseSync, over: Record<string, unknown> = {}) => {
  n += 1;
  const row: Record<string, unknown> = {
    uid: `pp_schema_${String(n).padStart(6, '0')}`, owner_user_id: OWNER, venture_project_id: null, company_uid: 'co-schema',
    company_saved_name: 'Synthetic Schema Co', objective: 'referral', created_at: '2026-12-15T00:00:00Z',
    updated_at: '2026-12-15T00:00:00Z', ...over,
  };
  const keys = Object.keys(row);
  return db.prepare(`INSERT INTO research_partnership_prospects (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`)
    .run(...(keys.map((k) => row[k]) as any[]));
};

test('the closed sets in the store match the service', () => {
  const db = fixture();
  try {
    const sql = (db.prepare(`SELECT sql FROM sqlite_master WHERE name='research_partnership_prospects'`).get() as any).sql as string;
    for (const o of PROSPECT_OBJECTIVES) assert.match(sql, new RegExp(`'${o}'`));
    for (const s of PARTNERSHIP_STATES) assert.match(sql, new RegExp(`'${s}'`));
    assert.throws(() => insert(db, { objective: 'customer' }), /CHECK/);
    assert.throws(() => insert(db, { partnership_state: 'relationship' }), /CHECK/);
    assert.throws(() => insert(db, { status: 'won' }), /CHECK/);
  } finally {
    db.close();
  }
});

test('defaults: proposed, open, version 1', () => {
  const db = fixture();
  try {
    insert(db);
    const row = db.prepare('SELECT partnership_state, status, version, closed_on FROM research_partnership_prospects').get() as any;
    assert.deepEqual({ ...row }, { partnership_state: 'proposed', status: 'open', version: 1, closed_on: null });
  } finally {
    db.close();
  }
});

test('other needs its description and only other has one; closed needs its date and only closed has one', () => {
  const db = fixture();
  try {
    assert.throws(() => insert(db, { objective: 'other' }), /CHECK/);
    assert.throws(() => insert(db, { objective: 'referral', objective_other: 'x' }), /CHECK/);
    insert(db, { objective: 'other', objective_other: 'Joint research' });
    assert.throws(() => insert(db, { status: 'closed', company_uid: 'co-2' }), /CHECK/);
    assert.throws(() => insert(db, { closed_on: '2026-12-15', company_uid: 'co-3' }), /CHECK/);
    assert.throws(() => insert(db, { status: 'closed', closed_on: '2026-12-15T10:00', company_uid: 'co-4' }), /CHECK/);
    insert(db, { status: 'closed', closed_on: '2026-12-15', company_uid: 'co-5' });
    assert.throws(() => insert(db, { next_action_due: '15/12/2026', company_uid: 'co-6' }), /CHECK/);
  } finally {
    db.close();
  }
});

test('publicly reported needs link and passage; privately confirmed needs a note; links are http or https', () => {
  const db = fixture();
  try {
    assert.throws(() => insert(db, { partnership_state: 'publicly_reported', state_basis_url: 'https://a.example' }), /CHECK/);
    assert.throws(() => insert(db, { partnership_state: 'publicly_reported', state_basis_passage: 'p' }), /CHECK/);
    assert.throws(() => insert(db, { partnership_state: 'publicly_reported', state_basis_url: 'ftp://a.example', state_basis_passage: 'p' }), /CHECK/);
    insert(db, { partnership_state: 'publicly_reported', state_basis_url: 'https://a.example', state_basis_passage: 'p' });
    assert.throws(() => insert(db, { partnership_state: 'privately_confirmed', company_uid: 'co-2' }), /CHECK/);
    insert(db, { partnership_state: 'privately_confirmed', state_basis_note: 'Confirmed.', company_uid: 'co-2' });
    const id = (db.prepare('SELECT id FROM research_partnership_prospects LIMIT 1').get() as any).id;
    const link = db.prepare(`INSERT INTO research_partnership_prospect_links (prospect_id, url, added_on, added_by) VALUES (?, ?, ?, ?)`);
    for (const bad of ['javascript:alert(1)', 'ftp://a.example', 'data:text/html,x', 'a.example'])
      assert.throws(() => link.run(id, bad, '2026-12-15', OWNER), /CHECK/, bad);
    assert.throws(() => link.run(id, 'https://a.example', '2026-12-15T00:00', OWNER), /CHECK/);
    link.run(id, 'http://a.example', '2026-12-15', OWNER);
  } finally {
    db.close();
  }
});

test('one per owner, venture or none, company and objective; other is one objective whatever its description', () => {
  const db = fixture();
  try {
    insert(db);
    assert.throws(() => insert(db), /UNIQUE/);
    insert(db, { venture_project_id: 7 });
    assert.throws(() => insert(db, { venture_project_id: 7 }), /UNIQUE/);
    insert(db, { objective: 'integration' });
    insert(db, { objective: 'other', objective_other: 'A' });
    assert.throws(() => insert(db, { objective: 'other', objective_other: 'B' }), /UNIQUE/);
  } finally {
    db.close();
  }
});

test('deleting the owner removes their prospects and links; no column names a person or a relationship', () => {
  const db = fixture();
  try {
    insert(db);
    const id = (db.prepare('SELECT id FROM research_partnership_prospects').get() as any).id;
    db.prepare(`INSERT INTO research_partnership_prospect_links (prospect_id, url, added_on, added_by) VALUES (?, 'https://a.example', '2026-12-15', ?)`).run(id, OWNER);
    db.exec("PRAGMA foreign_keys = ON"); // D1 enforces foreign keys; the local schema loader leaves them off.
    db.exec(`DELETE FROM users WHERE id=${OWNER}`);
    assert.equal((db.prepare('SELECT COUNT(*) AS n FROM research_partnership_prospects').get() as any).n, 0);
    assert.equal((db.prepare('SELECT COUNT(*) AS n FROM research_partnership_prospect_links').get() as any).n, 0);
    for (const table of ['research_partnership_prospects', 'research_partnership_prospect_links']) {
      const cols = (db.prepare(`PRAGMA table_info(${table})`).all() as any[]).map((c) => c.name as string);
      for (const c of cols) assert.doesNotMatch(c, /relationship|person|contact|email|phone|network/i, `${table}.${c}`);
    }
  } finally {
    db.close();
  }
});
