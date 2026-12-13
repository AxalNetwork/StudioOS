/**
 * D9786 (#9786, PS-15): the Share dialog's prospects say whether each has an email on record, never the address.
 * "Proof from the data room" stays off for a prospect without one, because the proof route refuses every request
 * on such a link (`routes/deck_proof.ts`, `not_the_investor`). Synthetic data over the migrated schema.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/pitch_proof_prospects_9786.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { SignJWT } from 'jose';
import { createCycleRecords } from '../src/routes/cycle_records.ts';
import { withThrownResponses } from '../src/util/thrownResponse.ts';
import { d1Over } from './_d1_sqlite.mjs';
import { loadSchema } from './_schema_once.mjs';

const JWT_SECRET = 'unit-test-jwt-secret-0123456789-abcdef';
const FOUNDER = 10, P = 1, PB = 2;

function fixture() {
  const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: false, enableDoubleQuotedStringLiterals: true });
  loadSchema(db);
  db.prepare('INSERT INTO users (id, role, name, email, is_active, founder_id, subscription_tier) VALUES (?, ?, ?, ?, 1, ?, ?)')
    .run(FOUNDER, 'founder', '[Fay Founder]', 'fay@example.invalid', 1001, 'studio');
  db.exec(`INSERT INTO projects (id, uid, name, founder_id) VALUES (${P}, 'p-synth', '[Synthetic Venture]', 1001), (${PB}, 'p-other', '[Other Venture]', 1002)`);
  db.exec(`INSERT INTO raise_prospects (id, uid, project_id, name, firm, email, stage) VALUES
           (5, 'p5', ${P}, '[Pat Partner]', '[Fund A]', 'pat@example.invalid', 'meeting'),
           (6, 'p6', ${P}, '[No Email]', NULL, NULL, 'meeting'),
           (7, 'p7', ${P}, '[Blank Email]', NULL, '   ', 'meeting'),
           (9, 'p9', ${PB}, '[Elsewhere]', NULL, 'else@example.invalid', 'meeting')`);
  return db;
}

const app = new Hono<any>();
app.route('/api/cycles', createCycleRecords());
app.onError((err: any, c) => c.json({ detail: String(err?.message || '') }, 500));

async function formOptions(db: DatabaseSync) {
  const token = await new SignJWT({ user_id: FOUNDER, role: 'founder' }).setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(JWT_SECRET));
  const res = await withThrownResponses(() => app.request(`/api/cycles/raise/modules/pitch-deck/form-options?project=${P}`, {
    headers: { Authorization: `Bearer ${token}` },
  }, { JWT_SECRET, ENVIRONMENT: 'development', DB: d1Over(db) } as any));
  assert.equal(res.status, 200, await res.clone().text());
  return res.json() as Promise<any>;
}

test('each prospect says whether an email is on record, and the address never leaves', async () => {
  const body = await formOptions(fixture());
  assert.deepEqual(body.prospects.map((x: any) => [x.value, x.email_recorded]), [['5', true], ['6', false], ['7', false]],
    'a blank address is no address; another venture\'s prospect is not listed');
  const raw = JSON.stringify(body);
  assert.doesNotMatch(raw, /@example\.invalid/, 'no address in the answer');
  for (const x of body.prospects) assert.deepEqual(Object.keys(x).sort(), ['email_recorded', 'label', 'value']);
});
