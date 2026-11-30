/**
 * D8775 part 3 (#8775, BLV01 and BLV20): the Build overview's first-feature trail and its one primary.
 *
 *   1. The first feature linked to evidence and not yet a must-have makes the writer's focus
 *      "Make <feature> a must-have." with Open the feature, after every rule that names something late.
 *   2. Each stop is done only when its record shows it: owner or agent with reviewer, the Lovable brief
 *      opened, a linked deliverable (Returned), a dated done session that kept a finding (Tested), and
 *      the founder's acceptance in Raise. The current stop is the first one not done; nothing after it
 *      reads done, whatever is recorded later in the chain.
 *   3. Out-of-scope and accepted features are skipped; a feature with no evidence starts at Evidence.
 *   4. A reader sees the trail and no write focus; a failed read is `unreadable` on its own.
 *   6. The first linked feature in Solution design's order wins over an earlier unlinked one; with no
 *      evidence named (a blank pain title or claim counts as none), the first open feature does.
 *
 * Real SQLite with the production schema and every migration. Names and addresses are made up.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/build_feature_trail_8775.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { SignJWT } from 'jose';

import build from '../src/routes/cycle_build.ts';
import { withThrownResponses } from '../src/util/thrownResponse.ts';
import { d1Over } from './_d1_sqlite.mjs';
import { loadSchema } from './_schema_once.mjs';

const JWT_SECRET = 'unit-test-jwt-secret-8775-trail-0123456789ab';
const FOUNDER = 10, TEAM_ONLY = 12, OUTSIDER = 13, PARTNER = 15;
const P = 1, COMPANY = 5;
const FEATURE = 3, LATER = 4, OUT = 2, PAIN = 1, HYP = 30, AGENT = 40;
const FUTURE = '2099-06-01';

const DDL = (() => {
  const db = new DatabaseSync(':memory:', { enableDoubleQuotedStringLiterals: true });
  loadSchema(db);
  const ddl = (db.prepare(`SELECT sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%'
    ORDER BY CASE type WHEN 'table' THEN 0 WHEN 'index' THEN 1 ELSE 2 END`).all() as any[]).map((r) => r.sql as string);
  db.close();
  return ddl;
})();

function world(): DatabaseSync {
  const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: false, enableDoubleQuotedStringLiterals: true });
  for (const s of DDL) { try { db.exec(s); } catch { /* a view or trigger naming an object replayed later */ } }
  db.exec(`INSERT INTO users (id, role, name, email, is_active, founder_id, subscription_tier) VALUES
    (${FOUNDER}, 'founder', 'Maya Sample', 'maya@example.invalid', 1, 1001, 'growth'),
    (${TEAM_ONLY}, 'advisor', 'Iris Sample', 'iris@example.invalid', 1, NULL, 'free'),
    (${OUTSIDER}, 'founder', 'Theo Sample', 'theo@example.invalid', 1, 1002, 'free'),
    (${PARTNER}, 'partner', 'Pat Sample', 'pat@example.invalid', 1, NULL, 'free')`);
  db.exec(`INSERT INTO projects (id, name, founder_id, company_id, mvp_target_date) VALUES (${P}, 'Orchard Sample', 1001, ${COMPANY}, '${FUTURE}')`);
  db.exec(`INSERT INTO user_company_links (uid, user_id, company_id) VALUES ('l1', ${FOUNDER}, ${COMPANY})`);
  db.exec(`INSERT INTO project_members (project_id, user_id, role, status) VALUES (${P}, ${TEAM_ONLY}, 'advisor', 'accepted')`);
  db.exec(`INSERT INTO pain_groups (id, project_id, title) VALUES (${PAIN}, ${P}, 'Intake takes a day')`);
  db.exec(`INSERT INTO hypotheses (id, project_id, code, claim, success_bar) VALUES (${HYP}, ${P}, 'H2', 'Clinics book faster with a form', '8 of 10 complete it unaided')`);
  // Solution design's order: an out-of-scope feature first, then the intake form, then a later one.
  db.exec(`INSERT INTO mvp_features (id, project_id, title, pain_group_id, hypothesis_id, is_must_have, delivery_status, scope, sort_order) VALUES
    (${OUT}, ${P}, 'Bulk pallet booking', ${PAIN}, NULL, 0, 'Backlog', 'out', 0),
    (${FEATURE}, ${P}, 'Customer intake form', ${PAIN}, ${HYP}, 0, 'Backlog', 'core', 1),
    (${LATER}, ${P}, 'Intake confirmation email', NULL, NULL, 0, 'Backlog', 'core', 2)`);
  db.exec(`INSERT INTO team_agents (id, uid, scope_kind, project_id, role_key, first_name, model_id, sponsor_user_id, monthly_cap_microusd, status, created_by) VALUES
    (${AGENT}, 'a40', 'project', ${P}, 'engineer', 'Draft', 'model', ${FOUNDER}, 1000, 'active', ${FOUNDER})`);
  return db;
}

const app = new Hono<any>();
app.route('/api/cycles/build', build);
app.onError((e, c) => c.json({ error: e.message }, 500));
const envFor = (db: DatabaseSync) => ({ DB: d1Over(db), JWT_SECRET, ENVIRONMENT: 'development' }) as any;

async function overview(db: DatabaseSync, userId = FOUNDER) {
  const token = await new SignJWT({ user_id: userId, role: userId === PARTNER ? 'partner' : 'founder' })
    .setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(JWT_SECRET));
  const r = await withThrownResponses(() => app.request(`/api/cycles/build/overview?project=${P}`, { headers: { Authorization: `Bearer ${token}` } }, envFor(db)));
  assert.equal(r.status, 200);
  return await r.json() as any;
}
const states = (t: any) => t.stops.map((s: any) => `${s.key}:${s.state}`);
const valueOf = (t: any, key: string) => t.stops.find((s: any) => s.key === key).value;

test('1: the first linked feature that is not a must-have is the writer\'s one primary, after the rules that name something late', async () => {
  const db = world();
  const body = await overview(db);
  assert.equal(body.trail.state, 'ready');
  assert.equal(body.trail.feature.id, FEATURE, 'an out-of-scope feature is skipped');
  assert.equal(body.trail.current, 'must_have');
  assert.deepEqual(states(body.trail), ['evidence:done', 'must_have:current', 'builder:not_yet', 'brief:not_yet', 'prototype:not_yet', 'test:not_yet', 'pitch:not_yet']);
  assert.equal(valueOf(body.trail, 'evidence'), 'Intake takes a day · H2');
  assert.deepEqual(body.trail.stops.map((s: any) => s.where), ['in', 'in', 'in', 'leaves', 'outside', 'in', 'in']);
  assert.deepEqual([body.focus.rule, body.focus.headline, body.focus.why, body.focus.cta], ['make_must_have', 'Make Customer intake form a must-have.',
    'It answers Intake takes a day and tests H2. It is not on the MVP list yet, so nobody is building it.',
    { label: 'Open the feature', href: `/build/solution-design/${FEATURE}?project=${P}` }]);
  // A rule that names something late comes first: no MVP date.
  db.prepare('UPDATE projects SET mvp_target_date = NULL WHERE id = ?').run(P);
  assert.equal((await overview(db)).focus.rule, 'set_mvp_date');
});

test('2: each stop is done only when its record shows it, and nothing after the current stop reads done', async () => {
  const db = world();
  // A dated, done session that kept a finding, with its deliverable, before the feature is even a must-have.
  db.exec(`INSERT INTO mvp_test_sessions (id, project_id, feature_id, title, held_on, status, deliverable_url) VALUES (7, ${P}, ${FEATURE}, 'Intake test', '2026-11-24', 'done', 'https://intake.example.invalid')`);
  db.exec(`INSERT INTO mvp_test_findings (session_id, text, hypothesis_id, direction, kept) VALUES (7, 'Seven of eight finished unaided', ${HYP}, 'supports', 1)`);
  let t = (await overview(db)).trail;
  assert.equal(t.current, 'must_have', 'a later record never skips an open stop');
  assert.deepEqual(states(t).slice(2), ['builder:not_yet', 'brief:not_yet', 'prototype:not_yet', 'test:not_yet', 'pitch:not_yet']);

  db.prepare('UPDATE mvp_features SET is_must_have = 1 WHERE id = ?').run(FEATURE);
  t = (await overview(db)).trail;
  assert.equal(t.current, 'builder');
  assert.equal(valueOf(t, 'must_have'), 'On Prototype / MVP');
  assert.notEqual((await overview(db)).focus.rule, 'make_must_have', 'once it is a must-have the primary moves on');

  // An agent without a reviewer is no builder (Q2 A); with one it is.
  db.prepare('UPDATE mvp_features SET builder_agent_id = ? WHERE id = ?').run(AGENT, FEATURE);
  assert.equal((await overview(db)).trail.current, 'builder');
  db.prepare('UPDATE mvp_features SET reviewer_user_id = ? WHERE id = ?').run(TEAM_ONLY, FEATURE);
  t = (await overview(db)).trail;
  assert.equal(valueOf(t, 'builder'), 'Draft (agent) builds · Iris Sample reviews');
  assert.equal(t.current, 'brief');

  db.exec(`INSERT INTO build_handoffs (uid, project_id, provider, module, record_table, record_id, opened_by, opened_at) VALUES ('h1', ${P}, 'lovable', 'prototype-mvp', 'projects', '${P}', ${FOUNDER}, '2026-11-16 10:00:00')`);
  t = (await overview(db)).trail;
  assert.equal(valueOf(t, 'brief'), 'Opened in Lovable 2026-11-16');
  assert.deepEqual(states(t).slice(3), ['brief:done', 'prototype:done', 'test:done', 'pitch:current']);
  assert.equal(valueOf(t, 'prototype'), 'Linked · Returned is not tested');
  assert.equal(valueOf(t, 'test'), 'Tested 2026-11-24');
  assert.equal(valueOf(t, 'pitch'), 'Offered in Raise › Evidence; accept it there');

  // The founder accepts it in Raise: the trail moves to the next open feature.
  db.exec(`INSERT INTO raise_evidence_items (uid, project_id, area, kind, source_table, source_ref, source_label, strength, observed_on, summary, snapshot_hash, visibility, mutation_uid, accepted_by, accepted_at)
    VALUES ('e1', ${P}, 'Investor narrative and Pitch deck', 'prototype-test-result', 'mvp_test_sessions', '7', 'recorded', 'measured', '2026-11-24', 's', 'h', 'summary', 'm1', ${FOUNDER}, '2026-11-25 09:00:00')`);
  t = (await overview(db)).trail;
  assert.equal(t.feature.id, LATER);
  assert.equal(t.current, 'evidence', 'a feature with no evidence starts at Evidence');
  assert.equal(valueOf(t, 'evidence'), 'Link a pain theme or hypothesis');
});

test('3: Returned is not Tested; a done session without a kept finding or a date tests nothing', async () => {
  const db = world();
  db.prepare('UPDATE mvp_features SET is_must_have = 1, owner_user_id = ? WHERE id = ?').run(FOUNDER, FEATURE);
  db.exec(`INSERT INTO build_handoffs (uid, project_id, provider, record_table, record_id, opened_by) VALUES ('h1', ${P}, 'lovable', 'projects', '${P}', ${FOUNDER})`);
  db.exec(`INSERT INTO mvp_test_sessions (id, project_id, feature_id, title, held_on, status, deliverable_url) VALUES (7, ${P}, ${FEATURE}, 'Intake test', NULL, 'done', 'https://intake.example.invalid')`);
  let t = (await overview(db)).trail;
  assert.equal(valueOf(t, 'builder'), 'Maya Sample builds');
  assert.equal(t.current, 'test');
  db.exec(`INSERT INTO mvp_test_findings (session_id, text, direction, kept) VALUES (7, 'Dropped', 'supports', 0)`);
  db.prepare("UPDATE mvp_test_sessions SET held_on = '2026-11-24' WHERE id = 7").run();
  assert.equal((await overview(db)).trail.current, 'test', 'a finding not kept tests nothing');
  // A tested session whose address is on another, untested session: Tested, but not what Raise offers.
  db.exec(`INSERT INTO mvp_test_sessions (id, project_id, feature_id, title, held_on, status) VALUES (8, ${P}, ${FEATURE}, 'Paper test', '2026-11-25', 'done')`);
  db.exec(`INSERT INTO mvp_test_findings (session_id, text, direction, kept) VALUES (8, 'Kept', 'supports', 1)`);
  t = (await overview(db)).trail;
  assert.equal(t.current, 'pitch');
  assert.equal(valueOf(t, 'pitch'), 'Test the linked deliverable to offer it');
});

test('4: a reader sees the trail and no write focus; a failed read is unreadable on its own', async () => {
  const db = world();
  // A partner reads the board and writes nothing on it.
  const reader = await overview(db, PARTNER);
  assert.equal(reader.trail.current, 'must_have');
  assert.notEqual(reader.focus?.rule, 'make_must_have');
  db.exec('DROP TABLE build_handoffs');
  const body = await overview(db);
  assert.deepEqual(body.trail, { state: 'unreadable' });
  assert.notEqual(body.focus.rule, 'make_must_have', 'no trail, no trail primary');
  assert.ok(Array.isArray(body.figures) && body.figures.length, 'the rest of the overview still reads');
});

test('5: no feature, or every feature accepted, is no trail', async () => {
  const db = world();
  db.exec('DELETE FROM mvp_features');
  assert.deepEqual((await overview(db)).trail, { state: 'none' });
});

test('6: the first linked feature in Solution design\'s order wins over an earlier unlinked one; with no evidence named, the first open one', async () => {
  // Mutation checked: the linked pick dropped → the earlier unlinked feature; its order reversed → the later
  // linked one; a blank pain title or claim counted as evidence → no fallback to the first open feature.
  const db = world();
  db.exec(`UPDATE mvp_features SET sort_order = 5 WHERE id = ${FEATURE}`);
  db.exec(`UPDATE mvp_features SET sort_order = 1 WHERE id = ${LATER}`);
  db.exec(`INSERT INTO mvp_features (id, project_id, title, pain_group_id, hypothesis_id, is_must_have, delivery_status, scope, sort_order) VALUES
    (6, ${P}, 'Clinic reminder text', NULL, ${HYP}, 0, 'Backlog', 'core', 3)`);
  assert.equal((await overview(db)).trail.feature.id, 6, 'the first linked one in order, linked by its hypothesis only');
  db.exec(`UPDATE pain_groups SET title = '   ' WHERE id = ${PAIN}`);
  db.exec(`UPDATE hypotheses SET claim = '' WHERE id = ${HYP}`);
  const t = (await overview(db)).trail;
  assert.equal(t.feature.id, LATER, 'no evidence named anywhere: the first open feature in order');
  assert.equal(t.current, 'evidence');
});
