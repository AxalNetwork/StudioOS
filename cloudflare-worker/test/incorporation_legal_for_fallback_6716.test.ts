/**
 * D6716 part 1 (#6716) — `legalFor` logs each fallback hit.
 *
 * #6716 removes JURISDICTION_MAP only after one release with no
 * `formation_catalogue_fallback` hits. `legalFor` was the one reader that fell
 * back to the array without a log line, so its hits could not be counted.
 * Over the full migrated schema (catalogue version 1 seeded), pinned:
 *   - version 1 answers every legacy id: no line;
 *   - a form the current version lacks, a form with no family,
 *     no current version, and a failed read each log one line with
 *     `reader: 'legal_for'`, its reason and the form key, and still return
 *     the array's answer;
 *   - an id neither the catalogue nor the array holds logs nothing.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/incorporation_legal_for_fallback_6716.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';

import { d1Over } from './_d1_sqlite.mjs';
import { SCHEMA_OPTIONS, loadSchema } from './_schema_once.mjs';
import { legalFor, JURISDICTION_MAP } from '../src/services/incorporationCompany.ts';
import { FALLBACK_EVENT } from '../src/services/formationCatalogueReaders.ts';

const ADMIN = 1;

function fixture() {
  const db = new DatabaseSync(':memory:', SCHEMA_OPTIONS);
  loadSchema(db);
  db.prepare('INSERT INTO users (id, role, name, email, is_active) VALUES (?, ?, ?, ?, 1)').run(ADMIN, 'admin', 'Hq Admin', 'hq@axal.example');
  return { db, env: { DB: d1Over(db) } as any };
}

/** Runs `fn` with console.warn captured; returns its value and the fallback lines. */
async function logged<T>(fn: () => Promise<T>): Promise<{ value: T; lines: any[] }> {
  const w = console.warn;
  const lines: any[] = [];
  console.warn = (...a: unknown[]) => {
    try { const o = JSON.parse(String(a[0])); if (o?.event === FALLBACK_EVENT) lines.push(o); } catch { /* not a fallback line */ }
  };
  try { return { value: await fn(), lines }; } finally { console.warn = w; }
}

/** Version 2 beside the seed (#6694's shape): Delaware LLC with a family, UK Ltd with none; no Wyoming. The schema requires a country, so only the family can be empty. */
function publishVersionTwo(db: DatabaseSync) {
  db.exec(`UPDATE formation_catalogue_versions SET is_current = 0 WHERE is_current = 1;
    INSERT INTO formation_catalogue_versions (id, version, status, is_current) VALUES (9001, 2, 'draft', 0);
    INSERT INTO formation_jurisdictions (id, version_id, country, subdivision) VALUES (9011, 9001, 'US', 'DE'), (9012, 9001, 'GB', NULL);
    INSERT INTO formation_entity_forms (id, version_id, jurisdiction_id, form_key, label, offer_mode, legal_form_family, legacy_gate) VALUES
      (9021, 9001, 9011, 'us_de_llc', 'Delaware LLC', 'orderable', 'llc', '1'),
      (9022, 9001, 9012, 'uk_ltd', 'UK Ltd', 'orderable', NULL, '1');
    UPDATE formation_catalogue_versions SET status = 'published', is_current = 1, published_by = ${ADMIN}, published_at = '2026-12-15T00:00:00Z' WHERE id = 9001;`);
}

// Mutation checked: the no_form hit not logged (fails); a hit logged for an unknown id (fails on 'nowhere').
test('version 1 answers every legacy id with no fallback line', async () => {
  const { env } = fixture();
  for (const id of Object.keys(JURISDICTION_MAP)) {
    const { value, lines } = await logged(() => legalFor(env, id));
    assert.deepEqual(value, JURISDICTION_MAP[id], id);
    assert.deepEqual(lines, [], `${id}: the catalogue answered`);
  }
});

// Mutation checked: the missing_field hit not logged (fails); `fields` dropped from the line (fails).
test('a form the version lacks, or a field it leaves empty, logs one line and returns the array answer', async () => {
  const { db, env } = fixture();
  publishVersionTwo(db);
  const lacks = await logged(() => legalFor(env, 'us_wy_ccorp'));
  assert.deepEqual(lacks.value, { jurisdiction: 'US-WY', legal_form: 'c_corp' });
  assert.deepEqual(lacks.lines, [{ event: FALLBACK_EVENT, reader: 'legal_for', reason: 'no_form', form_key: 'us_wy_ccorp' }]);

  const noFamily = await logged(() => legalFor(env, 'uk_ltd'));
  assert.deepEqual(noFamily.value, { jurisdiction: 'GB', legal_form: 'ltd' });
  assert.deepEqual(noFamily.lines, [{ event: FALLBACK_EVENT, reader: 'legal_for', reason: 'missing_field', form_key: 'uk_ltd', fields: ['legal_form'] }]);

  const full = await logged(() => legalFor(env, 'us_de_llc'));
  assert.deepEqual(full.value, { jurisdiction: 'US-DE', legal_form: 'llc' });
  assert.deepEqual(full.lines, [], 'a complete form is not a hit');
});

// Mutation checked: the no_version hit not logged (fails); read_failed reported as no_version (fails).
test('no current version, or a failed read, logs one line and returns the array answer', async () => {
  const { db, env } = fixture();
  db.exec('UPDATE formation_catalogue_versions SET is_current = 0');
  const none = await logged(() => legalFor(env, 'sg_pte'));
  assert.deepEqual(none.value, { jurisdiction: 'SG', legal_form: 'ltd' });
  assert.deepEqual(none.lines, [{ event: FALLBACK_EVENT, reader: 'legal_for', reason: 'no_version', form_key: 'sg_pte' }]);

  const broken: any = { DB: { prepare() { throw new Error('D1 unavailable'); } } };
  const failed = await logged(() => legalFor(broken, 'ee_oy'));
  assert.deepEqual(failed.value, { jurisdiction: 'EE', legal_form: 'ltd' });
  assert.deepEqual(failed.lines, [{ event: FALLBACK_EVENT, reader: 'legal_for', reason: 'read_failed', form_key: 'ee_oy' }]);
});

test('an id neither source holds, or no id, logs nothing', async () => {
  const { db, env } = fixture();
  db.exec('UPDATE formation_catalogue_versions SET is_current = 0');
  for (const id of ['nowhere', null]) {
    const r = await logged(() => legalFor(env, id));
    assert.deepEqual(r.value, { jurisdiction: null, legal_form: null });
    assert.deepEqual(r.lines, [], String(id));
  }
});
