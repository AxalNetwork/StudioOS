/**
 * #5047 (the owner's answer A of 2026-12-10, test only) — a program agreement that is `partially_signed` is on its
 * way to signature and never legally ready. Before this file, no test put a `licence_program_agreements` row in
 * that status, although five readers name it beside `sent`:
 *
 *   1. Entitlements (D5059) read it as awaiting signature: the program stays blocked, with the version named, and
 *      an executed version of the same slot still wins.
 *   2. The program's legal state (D5048) reads it as sent and in flight, not executed and not in force.
 *   3. At the database it holds the slot's one in-flight place, a person can only void it, and the envelope's
 *      completion executes it once, with its history reading partially_signed → executed.
 *
 * The database is the baseline plus every migration (schema only, `_schema_once.mjs`). Every studio, person and
 * date is made up.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/licence_partially_signed_5047.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';

import { evaluateEntitlements, type Rule } from '../src/services/programEntitlements.ts';
import {
  AGREEMENT_STATUSES, IN_FLIGHT, TRANSITIONS, agreementSignedStatements, programLegalState, transitionStatements,
} from '../src/services/programAgreements.ts';
import { d1Over } from './_d1_sqlite.mjs';
import { loadSchema, SCHEMA_OPTIONS } from './_schema_once.mjs';

const DAY = '2026-11-20';
const LIC = 'lic_sample';
const SIGNED_AT = '2026-11-21T10:00:00Z';

// ─────────────────────────────────────────────── 1. entitlements

const rule = { uid: 'r', program_key: 'spinout-lab', licence_type: 'founder', version: 1, eligible: true, agreement_required: true, effective_from: '2026-01-01' } as Rule;
const licence = { uid: 'ul_sample', licence_ref: 'UL-FND-0001', licence_type: 'founder', status: 'active', revision: 1, user_id: 1 };
const granted = { uid: 'g', user_id: 1, program_key: 'spinout-lab', state: 'granted', revision: 1, created_at: '', updated_at: '' };
const evaluate = (rows: Array<{ uid: string; status: string; licence_uid?: string }>) => evaluateEntitlements({
  licences: [licence as any], rules: [rule], grants: [granted as any], day: DAY, programName: (k) => k,
  agreements: { state: 'read', rows: rows.map((r) => ({ licence_uid: 'ul_sample', slot_key: 'program_licence:spinout-lab', ...r })) as any },
})[0];

test('1. entitlements: partially signed is awaiting signature, never in force, and names the version', () => {
  const e = evaluate([{ uid: 'a-part', status: 'partially_signed' }]);
  assert.equal(e.in_force, false);
  assert.deepEqual(e.blockers.map((b) => b.code), ['agreement_awaiting_signature']);
  assert.equal(e.blockers[0].sentence, "spinout-lab's program licence agreement on UL-FND-0001 is awaiting signature.");
  assert.deepEqual([e.sources[0].agreement.state, e.sources[0].agreement.agreement_uid], ['awaiting_signature', 'a-part']);
  // The same as sent: one signature more is still not a signed agreement.
  const sent = evaluate([{ uid: 'a-sent', status: 'sent' }]);
  assert.deepEqual([sent.in_force, sent.blockers.map((b) => b.code)], [false, ['agreement_awaiting_signature']]);
  // An executed version of the slot wins over a newer one part-way through signing.
  const both = evaluate([{ uid: 'a-part', status: 'partially_signed' }, { uid: 'a-exec', status: 'executed' }]);
  assert.deepEqual([both.in_force, both.blockers, both.sources[0].agreement.agreement_uid], [true, [], 'a-exec']);
  // Partially signed on another licence counts for nothing on this one.
  const theirs = evaluate([{ uid: 'a-theirs', status: 'partially_signed', licence_uid: 'ul_other' }]);
  assert.deepEqual(theirs.blockers.map((b) => b.code), ['agreement_missing']);
});

// ─────────────────────────────────────────────── 2. the legal state

test('2. legal state: partially signed is sent and in flight, not executed, not legally in force', () => {
  const row = { uid: 'v-part', slot_key: 'program_schedule:learning', status: 'partially_signed', sent_at: '2026-11-10T09:00:00Z' } as any;
  const s = programLegalState({ program_key: 'learning', state: 'granted', requires_signed_schedule: 1 }, [row], { grantInForce: true });
  assert.deepEqual(
    [s.agreement_required, s.agreement_sent, s.agreement_executed, s.legally_in_force, s.in_flight_agreement_uid, s.executed_agreement_uid],
    [true, true, false, false, 'v-part', null],
  );
  assert.ok(IN_FLIGHT.includes('partially_signed'));
});

// ─────────────────────────────────────────────── 3. the database

function fixture() {
  const db = new DatabaseSync(':memory:', { ...SCHEMA_OPTIONS });
  loadSchema(db);
  db.prepare('INSERT INTO territory_licences (id, uid, licence_ref, legal_entity_name, brand_name, status, renews_on) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(1, LIC, 'AXL-901', '[Sample Studio SAS]', '[Sample Studio]', 'active', '2027-10-31');
  return db;
}
const insert = (db: DatabaseSync, uid: string, status: string, envelope: string | null) =>
  db.prepare(`INSERT INTO licence_program_agreements (uid, licence_uid, agreement_kind, slot_key, program_key, template_slug, status, envelope_uuid, created_at, sent_at)
              VALUES (?, ?, 'program_schedule', 'program_schedule:learning', 'learning', 'program_schedule', ?, ?, '2026-11-01', ?)`)
    .run(uid, LIC, status, envelope, envelope ? '2026-11-10T09:00:00Z' : null);
const one = (db: DatabaseSync, uid: string) => ({ ...(db.prepare('SELECT status, revision, signed_at, voided_at FROM licence_program_agreements WHERE uid = ?').get(uid) as any) });
const events = (db: DatabaseSync, uid: string) =>
  (db.prepare('SELECT action, from_status, to_status, revision FROM licence_agreement_events WHERE agreement_uid = ? ORDER BY id').all(uid) as any[]).map((e) => ({ ...e }));

test('3a. the status machine: sent may become partially signed, which a person can only void', () => {
  assert.ok(AGREEMENT_STATUSES.includes('partially_signed'));
  assert.ok(TRANSITIONS.sent.includes('partially_signed'));
  assert.deepEqual([...TRANSITIONS.partially_signed].sort(), ['executed', 'voided']);
  for (const [from, to] of Object.entries(TRANSITIONS)) {
    if (from !== 'sent') assert.ok(!to.includes('partially_signed'), `${from} never becomes partially signed`);
  }
  const env = { DB: d1Over(fixture()) } as any;
  for (const to of ['draft', 'ready', 'sent', 'superseded'] as const) {
    assert.throws(() => transitionStatements(env, { uid: 'x', fromRevision: 0, from: 'partially_signed', to, actorId: 1, at: SIGNED_AT }), /cannot become/,
      `partially signed never goes back to ${to}`);
  }
});

test('3b. at the database: it holds the slot\'s one in-flight place, and voiding it is history', async () => {
  const db = fixture();
  const env = { DB: d1Over(db) } as any;
  insert(db, 'v-part', 'partially_signed', 'env-part');
  assert.throws(() => insert(db, 'v-next', 'draft', null), /UNIQUE|constraint/i, 'a second version in flight on the same slot is refused');
  const voided = transitionStatements(env, { uid: 'v-part', fromRevision: 0, from: 'partially_signed', to: 'voided', actorId: 1, at: SIGNED_AT });
  await env.DB.batch([voided.update, voided.event]);
  assert.deepEqual(one(db, 'v-part'), { status: 'voided', revision: 1, signed_at: null, voided_at: SIGNED_AT });
  assert.deepEqual(events(db, 'v-part'), [{ action: 'voided', from_status: 'partially_signed', to_status: 'voided', revision: 1 }]);
  db.close();
});

test('3c. the envelope\'s completion executes a partially signed version once, with its history', async () => {
  const db = fixture();
  const env = { DB: d1Over(db) } as any;
  insert(db, 'v-part', 'partially_signed', 'env-part');
  await env.DB.batch(agreementSignedStatements(env, 'env-part', SIGNED_AT));
  assert.deepEqual(one(db, 'v-part'), { status: 'executed', revision: 1, signed_at: SIGNED_AT, voided_at: null });
  assert.deepEqual(events(db, 'v-part'), [{ action: 'executed', from_status: 'partially_signed', to_status: 'executed', revision: 1 }]);
  // A second completion of the same envelope changes nothing.
  await env.DB.batch(agreementSignedStatements(env, 'env-part', '2026-11-22T10:00:00Z'));
  assert.deepEqual(one(db, 'v-part'), { status: 'executed', revision: 1, signed_at: SIGNED_AT, voided_at: null });
  assert.equal(events(db, 'v-part').length, 1);
  // Executed now, the same program reads as legally in force.
  const row = { uid: 'v-part', slot_key: 'program_schedule:learning', status: 'executed', sent_at: '2026-11-10T09:00:00Z' } as any;
  assert.equal(programLegalState({ program_key: 'learning', state: 'granted', requires_signed_schedule: 1 }, [row], { grantInForce: true }).legally_in_force, true);
  db.close();
});
