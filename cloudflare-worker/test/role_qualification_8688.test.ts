// D8688 (#8688) — the role qualification, run as a test: the five role scenarios (Admin on a branch's
//
// From cloudflare-worker/test/README.md (moved by #6472): D8688: the five role
// scenarios and a pending-review control, run through the real Worker on local
// synthetic data with a second tenant each. Their scenarios and fail-closed
// fixture are in `_role_qualification_8688.ts`, which
// `scripts/qualification/role-matrix.mjs` also runs.
// test territory, Founder, Investor, Advisor, Operating Partner) and the pending-review control, through
// the real Worker on migrated local SQLite, each with its second synthetic tenant. Every API step of
// every role passes; the pending-review control saves a draft under review and is activated through the
// signed binding agreement (part 3); no request leaves the process; nothing in the matrix names an address, link or
// token; and the fixture refuses a database that is not an isolated one. The matrix CLI
// (`scripts/qualification/role-matrix.mjs`) runs the same scenarios and writes the table.
//
//   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
//     --test cloudflare-worker/test/role_qualification_8688.test.ts
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { runQualification, guard, recorder, type Row } from './_role_qualification_8688.ts';
import { migratedDatabase, removeMigratedDatabases } from './_storage_schema.ts';
import { ROLES, ROW_IDS, STEPS, rowResult, unpublishable, syntheticEmail } from '../../scripts/lib/roleQualification.mjs';

after(removeMigratedDatabases);

const failing = (row: Row) => STEPS.filter((s) => row.steps[s]?.result !== 'pass').map((s) => `${s}: ${row.steps[s]?.evidence}`);

test('every role completes start, draft, reload, next action and the second-tenant check through the real Worker', async () => {
  const run = await runQualification();
  const byRole = new Map(run.rows.map((r) => [r.intended_role, r]));
  // Mutation checked: requireOwnCohort's assignment lookup dropped → Advisor's scope step fails here;
  // linkedIds' ownedRow check dropped → Founder's scope step fails; fundListRow always 'gp' → Investor's reload fails;
  // branch B given branch A's signing key → Admin's scope step fails.
  for (const role of ROLES) {
    const row = byRole.get(role);
    assert.ok(row, `${role} has no row`);
    assert.equal(rowResult(row.steps), 'pass', `${role}: ${failing(row).join(' | ')}`);
    assert.equal(row.preview_only, false, `${role} is an actual-role result, not a preview`);
  }
  // The session's own role, read back through /api/auth/me, is the intended one.
  assert.deepEqual(ROLES.map((r) => byRole.get(r)!.authenticated_role.split(' ')[0]), ['admin', 'founder', 'investor', 'advisor', 'partner']);
  // The control (D8688 part 3): a pending member reaches no role surface, saves its wizard draft under review, reads
  // it back, and is activated only after it signs the binding agreement itself.
  // Mutation checked: assign-role's envelope status gate dropped → next action fails (409 expected before signature);
  // enforceFlowMatch's suggested-role branch dropped → draft fails (the wizard refuses an Exploring member).
  const pending = run.rows.find((r) => r.id === 'pending')!;
  assert.deepEqual(STEPS.map((s) => pending.steps[s].result), ['pass', 'pass', 'pass', 'pass', 'pass'], failing(pending).join(' | '));
  assert.match(pending.authenticated_role, /^exploring → investor\b/);
  assert.deepEqual(pending.missing_steps, []);
  // D10244: strict mode reads these, not the evidence sentence.
  assert.deepEqual(pending.refusals, [{ surface: 'deal flow', status: 403 }, { surface: "another venture's Build", status: 403 }]);
  assert.deepEqual(run.rows.map((r) => r.id), [...ROW_IDS], 'the run has the strict verdict\'s rows, once each');
  assert.equal(run.outside_requests, 0, 'a scenario attempted a request outside the process');
  assert.deepEqual(unpublishable(run.rows), [], 'the matrix carries an address, a link or a token-like value');
});

test('the fixture refuses a production environment and a database holding a non-synthetic account', () => {
  const db = migratedDatabase();
  try {
    assert.doesNotThrow(() => guard(db, 'development'));
    // Mutation checked: targetRefusals' production branch removed → this stops throwing.
    assert.throws(() => guard(db, 'production'), /production_environment/);
    assert.throws(() => guard(db, ''), /environment_unset/);
    db.prepare("INSERT INTO users (name, email, role, is_active) VALUES ('Synthetic', ?, 'founder', 1)").run(syntheticEmail('control'));
    assert.doesNotThrow(() => guard(db, 'development'), 'a synthetic account is allowed');
    // Not an address at all: anything outside the synthetic domain counts as a real account.
    db.prepare("INSERT INTO users (name, email, role, is_active) VALUES ('Imported', 'imported-member-row', 'founder', 1)").run();
    assert.throws(() => guard(db, 'development'), /non_synthetic_accounts/);
  } finally { db.close(); }
});

test('a step that failed stays failed: neither a thrown error nor a later "missing" hides it (D10244)', async () => {
  const r = recorder();
  await r.step('start', async () => { throw new TypeError('the scenario broke'); });
  r.missing('start', 'no product route');
  assert.equal(r.steps.start.result, 'fail');
  assert.match(r.steps.start.evidence, /TypeError: the scenario broke/);
  r.missing('draft', 'no product route');
  assert.equal(r.steps.draft.result, 'missing');
  assert.equal(rowResult(r.steps), 'fail', 'the row is failed, not incomplete, with three steps never reached');
});
