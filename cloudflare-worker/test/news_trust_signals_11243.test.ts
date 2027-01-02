/**
 * #11243 (D11243): the news trust score awards its KYB, partner-deal and Spin-Out Lab points from the stores that
 * record them, over the full migrated schema, and each of the three is refused on its own near miss. Synthetic people.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/news_trust_signals_11243.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { canAuthor, computeAuthorTrust } from '../src/services/newsTrust.ts';
import { SCHEMA_OPTIONS, loadSchema } from './_schema_once.mjs';
import { d1Over } from './_d1_sqlite.mjs';

const AUTHOR = 3, OTHER = 4;
// The Lab's graduation rule (D4659): nine required steps and one of week 3's pair.
const LAB_STEPS = ['project_created', 'customer_interview_logged_1', 'customer_interview_logged_2', 'customer_interview_logged_3', 'okrs_created',
  'brand_basics_filled', 'pitch_deck_drafted', 'scoring_run_completed', 'incorporation_completed', 'advisor_meeting_booked'];

/** An author with no points but the base 50: a new account, no verified email. */
function world() {
  const db = new DatabaseSync(':memory:', SCHEMA_OPTIONS);
  loadSchema(db);
  const user = db.prepare("INSERT INTO users (id, role, name, email, is_active, email_verified, kyc_status, created_at) VALUES (?, 'partner', ?, ?, 1, 0, 'pending', '2999-01-01 00:00:00')");
  user.run(AUTHOR, 'Ada Author', 'ada@example.test'); user.run(OTHER, 'Otto Other', 'otto@example.test');
  const env: any = { DB: d1Over(db) };
  return { db, env, trust: () => computeAuthorTrust(env, AUTHOR) };
}
type World = ReturnType<typeof world>;

const entity = (w: World, userId = AUTHOR) => w.db.prepare("INSERT INTO corporate_profiles (user_id, entity_name) VALUES (?, 'Author Ltd')").run(userId);
const kybCase = (w: World, { uid = `account-${AUTHOR}`, linked = null as number | null } = {}) =>
  w.db.prepare(`INSERT INTO kyb_cases (uid, studio_code, status, linked_user_id, source_revision, reviewed_at, expires_at)
    SELECT uid, 'hq', 'approved', ?, source_revision, '2026-01-01', '2999-01-01' FROM kyb_business_sources WHERE uid = ?`).run(linked, uid);
const deal = (w: World, status: string, userId: number | null = AUTHOR) => w.db.prepare("INSERT INTO partner_deals (user_id, deal_type, proposal_json, status) VALUES (?, 'custom', '{}', ?)").run(userId, status);
const milestones = (w: World, keys: readonly string[]) => keys.forEach((k) => w.db.prepare("INSERT INTO spinout_lab_milestones (user_id, week, milestone_key, completed_at) VALUES (?, 1, ?, '2026-01-01 00:00:00')").run(AUTHOR, k));

test('#11243 an author with an approved KYB case, a signed partner deal and a finished Lab gets all three, and may author', async () => {
  const w = world();
  assert.deepEqual(await w.trust(), { score: 50, signals: { base: 50 } });
  assert.equal(await canAuthor(w.env, AUTHOR), false);
  entity(w); kybCase(w); deal(w, 'active'); milestones(w, LAB_STEPS);
  assert.deepEqual(await w.trust(), { score: 85, signals: { base: 50, kyb_verified: 15, partner_deal_signed: 10, spinout_grad: 10 } });
  assert.equal(await canAuthor(w.env, AUTHOR), true);
  assert.deepEqual((await computeAuthorTrust(w.env, OTHER)).signals, { base: 50 }, 'another account earns none of it');
});

test('#11243 KYB: only an approved, current case of the author\'s own entity in this studio', async () => {
  const kyb = async (w: World) => (await w.trust()).signals.kyb_verified;
  const w = world(); entity(w); kybCase(w);
  assert.equal(await kyb(w), 15);
  for (const status of ['not_started', 'in_review', 'needs_info', 'rejected', 'expired', 'dismissed']) {
    w.db.prepare('UPDATE kyb_cases SET status = ?').run(status);
    assert.equal(await kyb(w), undefined, status);
  }
  w.db.exec("UPDATE kyb_cases SET status = 'approved', expires_at = '2026-01-02'");
  assert.equal(await kyb(w), undefined, 'an approval past its date');
  w.db.exec("UPDATE kyb_cases SET expires_at = '2999-01-01', studio_code = 'lisbon'");
  assert.equal(await kyb(w), undefined, "another studio's case");
  w.env.BRANCH_CODE = 'lisbon';
  assert.equal(await kyb(w), 15, 'on that studio it counts');
  w.db.exec("UPDATE corporate_profiles SET entity_name = 'Renamed Ltd'");
  assert.equal(await kyb(w), undefined, 'the entity changed after the approval');

  const imported = world();
  imported.db.exec("INSERT INTO kyc_partner_imports (id, user_id, legal_name, jurisdiction) VALUES (1, 4, 'Imported Ltd', 'PT')");
  kybCase(imported, { uid: 'import-1', linked: AUTHOR });
  assert.equal(await kyb(imported), 15, 'an imported partner linked to the author');
  imported.db.exec('DELETE FROM kyb_cases');
  imported.db.exec("INSERT INTO company_profiles (id, uid, company_name) VALUES (1, 'cp1', 'Company One')");
  kybCase(imported, { uid: 'company-1', linked: AUTHOR });
  assert.equal(await kyb(imported), undefined, "a company's own record is not the author's entity");
});

test('#11243 partner deal: only an active one that names the author', async () => {
  const signed = async (w: World) => (await w.trust()).signals.partner_deal_signed;
  const w = world(); deal(w, 'active', OTHER); deal(w, 'active', null);
  for (const status of ['proposed', 'awaiting_signature', 'terminated', 'expired', 'voided']) deal(w, status);
  assert.equal(await signed(w), undefined);
  deal(w, 'active');
  assert.equal(await signed(w), 10);
});

test('#11243 Spin-Out Lab: every required step, or an issued certificate; being in a cohort is not graduating', async () => {
  const grad = async (w: World) => (await w.trust()).signals.spinout_grad;
  const w = world();
  w.db.exec(`INSERT INTO cohort_applicants (application_id, user_id, cohort_cycle_id, status) VALUES (1, ${AUTHOR}, 1, 'activated')`);
  milestones(w, LAB_STEPS.slice(1));
  assert.equal(await grad(w), undefined, 'one step short');
  milestones(w, LAB_STEPS.slice(0, 1));
  assert.equal(await grad(w), 10);

  // D4659: an issued certificate from before the rule keeps its holder a graduate; a revoked one does not.
  w.db.exec('DELETE FROM spinout_lab_milestones');
  w.db.exec(`INSERT INTO spinout_certificates (credential_id, user_id, public_name, public_issued_on, status) VALUES ('C-1', ${AUTHOR}, 'Ada Author', '2026-01-01', 'issued')`);
  assert.equal(await grad(w), 10);
  w.db.exec("UPDATE spinout_certificates SET status = 'revoked'");
  assert.equal(await grad(w), undefined);
});

test('#11243 a signal that cannot be read adds nothing and is logged, and the others still count', async (t) => {
  const logged: unknown[][] = [];
  t.mock.method(console, 'error', (...a: unknown[]) => { logged.push(a); });
  const w = world(); entity(w); kybCase(w); deal(w, 'active'); milestones(w, LAB_STEPS);
  await w.trust();
  assert.equal(logged.length, 0, 'every signal reads a real table and column on the migrated schema');
  w.db.exec('DROP VIEW spinout_lab_graduates; ALTER TABLE partner_deals RENAME TO partner_deals_gone');
  assert.deepEqual((await w.trust()).signals, { base: 50, kyb_verified: 15 });
  assert.equal(logged.length, 2);
  assert.ok(logged.every(([m]) => m === '[news-trust] a signal could not be read'));
});
