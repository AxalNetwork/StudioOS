/**
 * D5458-p3 (#5458, ADP-04 of #5453) — the reviewed release of a private deal preparation, end to end over the
 * migrated schema: the one review record, the atomic publish, withdraw and archive, the separate notice and its
 * delivery states, the preview and the investor read through one projection, and the Approvals lane that counts
 * the same record. Each `AC<n>` test is the issue's acceptance scenario of that number. Synthetic data only.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/deal_release_5458.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { SignJWT } from 'jose';
import { Hono } from 'hono';
import { SCHEMA_OPTIONS, loadSchema } from './_schema_once.mjs';
import { d1Over } from './_d1_sqlite.mjs';
import adminDealPreparations from '../src/routes/admin_deal_preparations.ts';
import { AUTH_ERROR_STATUSES } from '../src/util/authErrors.ts';
import { dealHiddenFrom, EDITORIAL_DEAL_COLUMNS, type PreparationCapability } from '../src/services/dealPreparation.ts';
import { createPreparationDraft } from '../src/services/dealDraftStore.ts';
import { canonicalJson } from '../src/services/dealPackageManifest.ts';
import { OWNER_RELEASE_POLICY } from '../src/services/dealReleasePolicy.ts';
import {
  RELEASE_EDITORIAL_COLUMNS, decideReview, dispatchNotices, endRelease, previewRelease, pressNotice, publishRelease, readReleaseForReader, readReviewHistory,
  reopenForEditing, submitForReview,
} from '../src/services/dealReleaseStore.ts';
import { APPROVAL_SOURCES } from '../src/services/approvalSources.ts';
import { DECISION_LANES } from '../src/services/approvalDecisions.ts';

const JWT_SECRET = 'unit-test-jwt-secret-0123456789-abcdef';
// 1 writes every revision; 6 reviews; 7 and 8 are Super Admins (8 also writes in AC1's self-publish case).
const AUTHOR = 1, REVIEWER = 6, SUPER = 7, SUPER_AUTHOR = 8, PARTNER = 2;
const IVY = 20, IAN = 21, UNA = 22;
const ROLE: Record<number, string> = { 1: 'admin', 6: 'admin', 7: 'admin', 8: 'admin', 2: 'partner', 20: 'investor', 21: 'investor', 22: 'investor', 30: 'founder' };
const SUPERS = new Set([SUPER, SUPER_AUTHOR]);
const CO = 70, CO_OTHER = 71, PROJ = 10;
const ALL: ReadonlySet<PreparationCapability> = new Set(['read', 'create', 'edit', 'submit', 'review', 'publish', 'withdraw']);
const NOW = new Date('2026-12-04T12:00:00.000Z');
const deps = (extra: Record<string, unknown> = {}) => ({ capabilities: ALL, now: () => NOW, ...extra }) as any;

const BASE = {
  title: 'Harbor Ledger Seed', summary: 'Ledger tooling for harbours.', description: 'A seed round for Harbor Ledger.', sector: 'fintech',
  instrument: 'SAFE', currency: 'USD', target_raise: 1000000, minimum_check: 25000, internal_notes: 'PRIVATE-NOTE do not show',
};
const AUDIENCE = { audience: 'invited', recipients: [IVY, IAN] };

function freshDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:', SCHEMA_OPTIONS);
  loadSchema(db);
  db.exec(`
    INSERT INTO users (id, role, name, email, is_active, founder_id) VALUES
      (1, 'admin', 'Ada Author', 'ada@example.test', 1, NULL), (6, 'admin', 'Bea Reviewer', 'bea@example.test', 1, NULL),
      (7, 'admin', 'Cy Super', 'cy@example.test', 1, NULL), (8, 'admin', 'Dee Super', 'dee@example.test', 1, NULL),
      (2, 'partner', 'Pia Partner', 'pia@example.test', 1, NULL),
      (20, 'investor', 'Ivy Investor', 'ivy@example.test', 1, NULL), (21, 'investor', 'Ian Investor', 'ian@example.test', 1, NULL),
      (22, 'investor', 'Una Outsider', 'una@example.test', 1, NULL), (30, 'founder', 'Fay Founder', 'fay@example.test', 1, 300);
    INSERT INTO super_admins (user_id) VALUES (7), (8);
    INSERT INTO founders (id, name, email) VALUES (300, 'Fay Founder', 'fay@example.test');
    INSERT INTO company_profiles (id, uid, company_name) VALUES (70, 'co-70', 'Harbor Ledger Inc'), (71, 'co-71', 'Other Issuer Inc');
    INSERT INTO projects (id, name, company_id, sector, founder_id) VALUES (10, 'Harbor Ledger', 70, 'fintech', 300);
    INSERT INTO pairwise_ndas (party_a_user_id, party_b_user_id, status) VALUES (30, 20, 'active');
  `);
  return db;
}

const env = (db: DatabaseSync, extra: Record<string, unknown> = {}) => ({ DB: d1Over(db), ...extra }) as any;
const user = (id: number, extra: Record<string, unknown> = {}) => ({ id, role: ROLE[id], email: `${id}@example.test`, is_super_admin: SUPERS.has(id) ? 1 : 0, ...extra }) as any;
/** A registry licence that is no longer active, for an account whose role is investor. */
const suspend = (db: DatabaseSync, id: number) => db.exec(`INSERT INTO licences (uid, licence_ref, licence_family, licence_type, holder_type, holder_id, status, created_at)
  VALUES ('lic-${id}', 'LIC-${id}', 'user', 'investor', 'user', '${id}', 'suspended', datetime('now'))`);
const count = (db: DatabaseSync, sql: string, ...args: any[]) => Number((db.prepare(sql).get(...args) as any).n);
const row = (db: DatabaseSync, sql: string, ...args: any[]) => db.prepare(sql).get(...args) as any;
let seq = 0;
const key = (tag = 'op') => `${tag}-${String(++seq).padStart(6, '0')}`;

/** Everything a release writes, to prove a refusal wrote none of it. */
const releaseWrites = (db: DatabaseSync) => ({
  deals: count(db, 'SELECT COUNT(*) AS n FROM deals'),
  releases: count(db, 'SELECT COUNT(*) AS n FROM deal_preparation_releases'),
  published: count(db, "SELECT COUNT(*) AS n FROM deal_preparations WHERE released_revision_id IS NOT NULL OR publication_state <> 'unreleased' OR deal_id IS NOT NULL"),
  audit: count(db, "SELECT COUNT(*) AS n FROM admin_audit_log WHERE action = 'deal_preparation_published'"),
  ops: count(db, "SELECT COUNT(*) AS n FROM deal_release_operations WHERE action = 'publish'"),
});
const NO_RELEASE = { deals: 0, releases: 0, published: 0, audit: 0, ops: 0 };

/** A private draft by `who`, then a revision carrying `content` (the audience manifest is S10's #5456 editor's to write; inserted here). */
async function preparation(db: DatabaseSync, content: Record<string, unknown> = { ...BASE, audience_manifest: AUDIENCE }, who = AUTHOR, newRound = false) {
  const c: any = await createPreparationDraft(env(db), user(who), { company_id: CO, project_id: PROJ, content: { title: BASE.title }, new_round: newRound, operation_key: key('c') }, deps());
  assert.equal(c.ok, true, JSON.stringify(c));
  revise(db, c.preparation_uid, content, who);
  return c.preparation_uid as string;
}

/** Writes the next revision as `who` and points the working revision at it (an editor save, with the manifest). */
function revise(db: DatabaseSync, uid: string, content: Record<string, unknown>, who = AUTHOR) {
  const p = row(db, 'SELECT id, company_id, project_id FROM deal_preparations WHERE uid = ?', uid);
  const no = count(db, 'SELECT COALESCE(MAX(revision_no), 0) AS n FROM deal_preparation_revisions WHERE preparation_id = ?', p.id) + 1;
  const json = canonicalJson(content);
  const revUid = `rev-${uid.slice(0, 8)}-${no}`;
  db.prepare(`INSERT INTO deal_preparation_revisions (uid, preparation_id, revision_no, company_id, project_id, content_json, content_sha256, created_by_user_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(revUid, p.id, no, p.company_id, p.project_id, json, createHash('sha256').update(json).digest('hex'), who);
  db.prepare(`UPDATE deal_preparations SET working_revision_id = (SELECT id FROM deal_preparation_revisions WHERE uid = ?), lock_version = lock_version + 1 WHERE id = ?`).run(revUid, p.id);
  return revUid;
}

const lock = (db: DatabaseSync, uid: string) => Number(row(db, 'SELECT lock_version AS n FROM deal_preparations WHERE uid = ?', uid).n);
const working = (db: DatabaseSync, uid: string) => String(row(db, 'SELECT r.uid AS u FROM deal_preparations p JOIN deal_preparation_revisions r ON r.id = p.working_revision_id WHERE p.uid = ?', uid).u);
const stateOf = (db: DatabaseSync, uid: string) => row(db, 'SELECT preparation_state, publication_state, deal_id FROM deal_preparations WHERE uid = ?', uid);

async function submit(db: DatabaseSync, uid: string, who = AUTHOR) {
  const out: any = await submitForReview(env(db), user(who), uid, { expected_revision: lock(db, uid), operation_key: key('s') }, deps());
  assert.equal(out.ok, true, JSON.stringify(out));
  return out;
}
async function approve(db: DatabaseSync, uid: string, who = REVIEWER, extra: Record<string, unknown> = {}) {
  const out: any = await decideReview(env(db), user(who), uid, { decision: 'approve', revision_uid: working(db, uid), operation_key: key('a') }, deps(extra));
  assert.equal(out.ok, true, JSON.stringify(out));
  return out;
}
const publish = (db: DatabaseSync, uid: string, who = SUPER, opts: { key?: string; revision_uid?: string; extra?: Record<string, unknown>; envExtra?: any } = {}) =>
  publishRelease(opts.envExtra ?? env(db), user(who), uid, { revision_uid: opts.revision_uid ?? working(db, uid), operation_key: opts.key ?? key('p') }, deps(opts.extra)) as Promise<any>;

/** Submitted by the author, approved by the reviewer, published by a Super Admin. */
async function released(db: DatabaseSync, content?: Record<string, unknown>) {
  const uid = await preparation(db, content);
  await submit(db, uid);
  await approve(db, uid);
  const out = await publish(db, uid);
  assert.equal(out.ok, true, JSON.stringify(out));
  return { uid, release: out };
}

// ------------------------------------------------------------------------------------------------ AC1

test('AC1 · r1 submitted, changes requested, r2 needs its own approval; stale, withdrawn and unauthorised approvals publish nothing', async () => {
  const db = freshDb();
  try {
    const uid = await preparation(db);
    const r1 = working(db, uid);
    await submit(db, uid);
    // The author cannot review their own revision, approve or request changes.
    const self: any = await decideReview(env(db), user(AUTHOR), uid, { decision: 'approve', revision_uid: r1, operation_key: key() }, deps());
    assert.deepEqual([self.status, self.code], [403, 'self_approval']);
    const noReason: any = await decideReview(env(db), user(REVIEWER), uid, { decision: 'request_changes', revision_uid: r1, operation_key: key() }, deps());
    assert.deepEqual([noReason.status, noReason.code], [400, 'reason_required']);
    const changes: any = await decideReview(env(db), user(REVIEWER), uid, { decision: 'request_changes', revision_uid: r1, reason: 'Fix the raise.', operation_key: key() }, deps());
    assert.equal(changes.ok, true, JSON.stringify(changes));
    assert.equal(stateOf(db, uid).preparation_state, 'changes_requested');
    // r1 cannot be published: it has no approval.
    const r1pub = await publish(db, uid, SUPER, { revision_uid: r1 });
    assert.deepEqual([r1pub.status, r1pub.code], [409, 'no_approval']);

    const r2 = revise(db, uid, { ...BASE, target_raise: 1200000, audience_manifest: AUDIENCE });
    await submit(db, uid);
    // An approval of r1 is stale now that r2 is under review.
    const stale: any = await decideReview(env(db), user(REVIEWER), uid, { decision: 'approve', revision_uid: r1, operation_key: key() }, deps());
    assert.deepEqual([stale.status, stale.code], [409, 'stale_revision']);
    const beforeApproval = await publish(db, uid, SUPER, { revision_uid: r2 });
    assert.deepEqual([beforeApproval.status, beforeApproval.code], [409, 'no_approval']);
    // No recorded policy: review refused, drafting unaffected.
    const noPolicy: any = await decideReview(env(db), user(REVIEWER), uid, { decision: 'approve', revision_uid: r2, operation_key: key() }, deps({ policy: null }));
    assert.deepEqual([noPolicy.status, noPolicy.code], [403, 'policy_missing']);

    await approve(db, uid);
    assert.equal(stateOf(db, uid).preparation_state, 'approved');
    // Unauthorised publishers: an ordinary admin, the reviewer, a support session, a policy that moved on.
    for (const [who, extra, code] of [
      [REVIEWER, {}, 'not_super_admin'], [SUPER, { support_session: true }, 'support_session'],
    ] as const) {
      const out: any = await publishRelease(env(db), user(who, extra), uid, { revision_uid: r2, operation_key: key() }, deps());
      assert.deepEqual([out.status, out.code], [403, code], `${who}`);
    }
    const superseded = await publish(db, uid, SUPER, { extra: { policy: { ...OWNER_RELEASE_POLICY, version: 3 } } });
    assert.deepEqual([superseded.status, superseded.code], [409, 'approval_policy_superseded']);
    assert.deepEqual(releaseWrites(db), NO_RELEASE);

    // A withdrawn approval: reopening takes the approval away, and publishing it then fails.
    const reopen: any = await reopenForEditing(env(db), user(AUTHOR), uid, { revision_uid: r2, reason: 'One more change.', operation_key: key() }, deps());
    assert.equal(reopen.ok, true, JSON.stringify(reopen));
    const withdrawn = await publish(db, uid, SUPER, { revision_uid: r2 });
    assert.deepEqual([withdrawn.status, withdrawn.code], [409, 'no_approval']);
    assert.deepEqual(releaseWrites(db), NO_RELEASE);
    // The review record keeps all of it, newest first.
    const history: any = await readReviewHistory(env(db), uid, deps());
    assert.deepEqual(history.reviews.map((r: any) => [r.action, r.revision_uid]), [
      ['reopen', r2], ['approve', r2], ['submit', r2], ['request_changes', r1], ['submit', r1],
    ]);
    // The table refuses a self-approval even if a caller skipped the policy.
    assert.throws(() => db.exec(`INSERT INTO deal_preparation_reviews (preparation_id, revision_id, action, actor_user_id, author_user_id, content_digest, manifest_digest, policy_version)
      SELECT p.id, p.working_revision_id, 'approve', 1, 1, '${'a'.repeat(64)}', '${'b'.repeat(64)}', 2 FROM deal_preparations p WHERE p.uid = '${uid}'`), /dpr_no_self_approval/);
  } finally { db.close(); }
});

test('AC1 · a Super Admin who wrote the revision cannot publish it; a second Super Admin does', async () => {
  const db = freshDb();
  try {
    const uid = await preparation(db, undefined, SUPER_AUTHOR);
    await submit(db, uid, SUPER_AUTHOR);
    await approve(db, uid, REVIEWER);
    const self = await publish(db, uid, SUPER_AUTHOR);
    assert.deepEqual([self.status, self.code], [403, 'self_publish']);
    assert.deepEqual(releaseWrites(db), NO_RELEASE);
    const ok = await publish(db, uid, SUPER);
    assert.equal(ok.ok, true, JSON.stringify(ok));
  } finally { db.close(); }
});

// ------------------------------------------------------------------------------------------------ AC2

test('AC2 · concurrent publishes, replayed keys and a timeout after commit give one release', async () => {
  const db = freshDb();
  try {
    const uid = await preparation(db);
    await submit(db, uid);
    await approve(db, uid);
    const [a, b] = await Promise.all([publish(db, uid, SUPER), publish(db, uid, SUPER)]);
    const wins = [a, b].filter((o) => o.ok);
    assert.equal(wins.length, 1, JSON.stringify([a, b]));
    const lost = [a, b].find((o) => !o.ok);
    assert.equal(lost.status, 409, JSON.stringify(lost));
    assert.deepEqual({ ...releaseWrites(db), published: 1 }, { deals: 1, releases: 1, published: 1, audit: 1, ops: 1 });
    // The same key again is the same release, not a second one; the same key for another revision is refused.
    const opKey = String(row(db, "SELECT op_key FROM deal_release_operations WHERE action = 'publish'").op_key);
    const again = await publish(db, uid, SUPER, { key: opKey, revision_uid: wins[0].revision_uid });
    assert.deepEqual([again.ok, again.replayed, again.release_uid], [true, true, wins[0].release_uid]);
    const reused = await publish(db, uid, SUPER, { key: opKey, revision_uid: 'rev-unknown-99' });
    assert.deepEqual([reused.status, reused.code], [409, 'operation_key_reused']);
    assert.equal(count(db, 'SELECT COUNT(*) AS n FROM deal_preparation_releases'), 1);
  } finally { db.close(); }
});

test('AC2 · a batch that commits and then times out is answered from the ledger, and its retry finds the same release', async () => {
  const db = freshDb();
  try {
    const uid = await preparation(db);
    await submit(db, uid);
    await approve(db, uid);
    const base = d1Over(db);
    const flaky = { DB: { ...base, prepare: base.prepare.bind(base), batch: async (s: any[]) => { await base.batch(s); throw new Error('network timeout'); } } };
    const k = key('t');
    const first = await publish(db, uid, SUPER, { key: k, envExtra: flaky });
    assert.deepEqual([first.ok, first.replayed], [true, false], JSON.stringify(first));
    const retry = await publish(db, uid, SUPER, { key: k, revision_uid: first.revision_uid });
    assert.deepEqual([retry.ok, retry.replayed, retry.release_uid], [true, true, first.release_uid]);
    assert.equal(count(db, 'SELECT COUNT(*) AS n FROM deal_preparation_releases'), 1);
    assert.equal(count(db, 'SELECT COUNT(*) AS n FROM deals'), 1);
  } finally { db.close(); }
});

test('AC2 · when the ledger cannot be read after the batch, the answer says the outcome is unknown, and the same key finds it', async () => {
  for (const commits of [true, false]) {
    const db = freshDb();
    try {
      const uid = await preparation(db);
      await submit(db, uid); await approve(db, uid);
      const base = env(db).DB; let ran = false;
      const lost = { DB: { ...base,
        prepare: (sql: string) => { if (ran && /FROM deal_release_operations/.test(sql)) throw new Error('D1_ERROR: network connection lost'); return base.prepare(sql); },
        batch: async (s: any[]) => { ran = true; if (!commits) throw new Error('network timeout'); return base.batch(s); } } };
      const k = key('pub'); const rev = working(db, uid);
      const out: any = await publish(db, uid, SUPER, { key: k, envExtra: lost });
      assert.deepEqual([out.ok, out.status, out.code], [false, 503, 'action_outcome_unknown'], JSON.stringify(out));
      assert.equal(count(db, 'SELECT COUNT(*) AS n FROM deal_preparation_releases'), commits ? 1 : 0);
      const again: any = await publish(db, uid, SUPER, { key: k, revision_uid: rev });
      assert.deepEqual([again.ok, again.replayed], [true, commits], JSON.stringify(again));
      assert.equal(count(db, 'SELECT COUNT(*) AS n FROM deal_preparation_releases'), 1);
    } finally { db.close(); }
  }
});

test('AC2 · a replayed notice press and a second dispatch deliver once, with the provider\'s answer as the evidence', async () => {
  const db = freshDb();
  try {
    const { uid } = await released(db);
    const k = key('n');
    const press: any = await pressNotice(env(db), user(SUPER), uid, { recipients: [IAN, IVY, IVY], operation_key: k }, deps());
    assert.equal(press.ok, true, JSON.stringify(press));
    assert.deepEqual(press.recipients, [IVY, IAN]);
    const replay: any = await pressNotice(env(db), user(SUPER), uid, { recipients: [IVY, IAN], operation_key: k }, deps());
    assert.deepEqual([replay.ok, replay.replayed], [true, true]);
    assert.equal(count(db, 'SELECT COUNT(*) AS n FROM deal_release_notice_intents'), 2);
    // Publishing notified nobody; the press sent nothing either.
    assert.equal(count(db, 'SELECT COUNT(*) AS n FROM notifications'), 0);
    const sent: number[] = [];
    const send = async (_e: any, n: any) => { sent.push(n.userId); return 9000 + n.userId; };
    const first: any = await dispatchNotices(env(db), user(SUPER), uid, {}, deps({ send }));
    assert.deepEqual(first.results.map((r: any) => [r.recipient_user_id, r.state]), [[IVY, 'accepted'], [IAN, 'accepted']]);
    const second: any = await dispatchNotices(env(db), user(SUPER), uid, { retry_unknown: true }, deps({ send }));
    assert.deepEqual(second.results, []);
    assert.deepEqual(sent, [IVY, IAN]);
    assert.deepEqual(first.deliveries.map((d: any) => [d.recipient_user_id, d.state, d.has_provider_ref]).sort(), [[IVY, 'accepted', true], [IAN, 'accepted', true]].sort());
  } finally { db.close(); }
});

// ------------------------------------------------------------------------------------------------ AC3

test('AC3 · a failed audit write aborts the publication: no deal, no release, no pointer, and a retry then succeeds', async () => {
  const db = freshDb();
  try {
    const uid = await preparation(db);
    await submit(db, uid);
    await approve(db, uid);
    const before = stateOf(db, uid);
    db.exec(`CREATE TRIGGER t_fail_audit BEFORE INSERT ON admin_audit_log WHEN NEW.action = 'deal_preparation_published'
      BEGIN SELECT RAISE(ABORT, 'audit store down'); END;`);
    const k = key('f');
    const out = await publish(db, uid, SUPER, { key: k });
    assert.deepEqual([out.status, out.code], [503, 'action_not_committed'], JSON.stringify(out));
    assert.deepEqual(releaseWrites(db), NO_RELEASE);
    assert.deepEqual(stateOf(db, uid), before);
    db.exec('DROP TRIGGER t_fail_audit');
    const retry = await publish(db, uid, SUPER, { key: k });
    assert.deepEqual([retry.ok, retry.replayed], [true, false], JSON.stringify(retry));
  } finally { db.close(); }
});

test('AC3 · a failed durable-intent write aborts the press; a failed or unknown delivery leaves the release published with a safe retry', async () => {
  const db = freshDb();
  try {
    const { uid } = await released(db);
    db.exec(`CREATE TRIGGER t_fail_intent BEFORE INSERT ON deal_release_notice_intents WHEN NEW.recipient_user_id = ${IAN}
      BEGIN SELECT RAISE(ABORT, 'outbox down'); END;`);
    const k = key('n');
    const failed: any = await pressNotice(env(db), user(SUPER), uid, { recipients: [IVY, IAN], operation_key: k }, deps());
    assert.deepEqual([failed.status, failed.code], [503, 'action_not_committed'], JSON.stringify(failed));
    assert.equal(count(db, 'SELECT COUNT(*) AS n FROM deal_release_notice_intents'), 0);
    assert.equal(count(db, "SELECT COUNT(*) AS n FROM deal_release_operations WHERE action = 'notice'"), 0);
    db.exec('DROP TRIGGER t_fail_intent');
    assert.equal((await pressNotice(env(db), user(SUPER), uid, { recipients: [IVY, IAN], operation_key: k }, deps()) as any).ok, true);

    const sent: number[] = [];
    let mode: 'bad' | 'good' = 'bad';
    const send = async (_e: any, n: any) => {
      sent.push(n.userId);
      if (mode === 'good') return 7000 + n.userId;
      if (n.userId === IVY) throw new Error('provider timeout');
      return null;
    };
    const first: any = await dispatchNotices(env(db), user(SUPER), uid, {}, deps({ send }));
    assert.deepEqual(first.results.map((r: any) => [r.recipient_user_id, r.state]), [[IVY, 'unknown'], [IAN, 'failed']]);
    assert.equal(stateOf(db, uid).publication_state, 'published');
    // A plain retry resends only the refused one; the unknown one is retried only when asked, since it may have arrived.
    mode = 'good';
    const retry: any = await dispatchNotices(env(db), user(SUPER), uid, {}, deps({ send }));
    assert.deepEqual(retry.results.map((r: any) => [r.recipient_user_id, r.state]), [[IAN, 'accepted']]);
    const unknown: any = await dispatchNotices(env(db), user(SUPER), uid, { retry_unknown: true }, deps({ send }));
    assert.deepEqual(unknown.results.map((r: any) => [r.recipient_user_id, r.state]), [[IVY, 'accepted']]);
    assert.deepEqual(sent, [IVY, IAN, IAN, IVY]);
    // Settled stays settled.
    assert.throws(() => db.exec(`UPDATE deal_release_notice_intents SET state = 'queued'`), /settled deal notice/);
    // Only the release's own audience can be noticed.
    const outside: any = await pressNotice(env(db), user(SUPER), uid, { recipients: [UNA], operation_key: key('n') }, deps());
    assert.deepEqual([outside.status, outside.code], [422, 'recipient_not_in_audience']);
  } finally { db.close(); }
});

// ------------------------------------------------------------------------------------------------ AC4

test('AC4 · the preview of an audience is what that reader is served; private fields never leave', async () => {
  const db = freshDb();
  try {
    const uid = await preparation(db);
    await submit(db, uid);
    await approve(db, uid);
    const candidate: any = await previewRelease(env(db), uid, { audience: 'nda_authorised', which: 'candidate' }, deps());
    const marks = {
      notifications: count(db, 'SELECT COUNT(*) AS n FROM notifications'), grants: count(db, 'SELECT COUNT(*) AS n FROM data_room_grants'),
      ops: count(db, 'SELECT COUNT(*) AS n FROM deal_release_operations'), deals: count(db, 'SELECT COUNT(*) AS n FROM deals'),
    };
    const out = await publish(db, uid);
    assert.equal(out.ok, true);
    const dealId = Number(stateOf(db, uid).deal_id);
    const ndaPreview: any = await previewRelease(env(db), uid, { audience: 'nda_authorised' }, deps());
    const teaserPreview: any = await previewRelease(env(db), uid, { audience: 'invited_without_nda' }, deps());
    const ivy: any = await readReleaseForReader(env(db), user(IVY), dealId);
    const ian: any = await readReleaseForReader(env(db), user(IAN), dealId);
    assert.deepEqual([ivy.projection, ian.projection], ['investor', 'marketplace_teaser']);
    assert.deepEqual(ndaPreview.view, ivy.view);
    assert.deepEqual(teaserPreview.view, ian.view);
    // The candidate preview was the same content before it was released; it had no deal id yet, and said so.
    assert.deepEqual(candidate.view.content, ivy.view.content);
    assert.deepEqual([candidate.view.deal_id, ivy.view.deal_id], [null, dealId]);
    assert.deepEqual([candidate.simulated, ndaPreview.simulated, candidate.which, ndaPreview.which], [true, true, 'candidate', 'live']);
    assert.equal(ivy.view.content.target_raise, 1000000);
    assert.equal(ian.view.content.target_raise, undefined);
    for (const v of [ivy, ian, ndaPreview, teaserPreview, candidate]) {
      const text = JSON.stringify(v);
      for (const secret of ['PRIVATE-NOTE', 'internal_notes', 'audience_manifest', 'evidence_refs', 'recipients']) assert.ok(!text.includes(secret), secret);
    }
    // Not in the audience, or not an investor at all: nothing, exactly as for a deal that does not exist.
    for (const who of [UNA, PARTNER]) assert.deepEqual(await readReleaseForReader(env(db), user(who), dealId), { ok: false, code: 'not_found' });
    const none: any = await previewRelease(env(db), uid, { audience: 'not_eligible' }, deps());
    assert.equal(none.view, null);
    // The candidate preview had no side effect: nothing sent, granted or recorded.
    assert.deepEqual({ ...marks, ops: marks.ops + 1, deals: marks.deals + 1 }, {
      notifications: count(db, 'SELECT COUNT(*) AS n FROM notifications'), grants: count(db, 'SELECT COUNT(*) AS n FROM data_room_grants'),
      ops: count(db, 'SELECT COUNT(*) AS n FROM deal_release_operations'), deals: count(db, 'SELECT COUNT(*) AS n FROM deals'),
    });
  } finally { db.close(); }
});

// ------------------------------------------------------------------------------------------------ AC5

test('AC5 · a reviewer who loses authority, a moved issuer or an ineligible recipient between approval and publication publishes nothing', async () => {
  const cases: Array<[string, string, (db: DatabaseSync) => void]> = [
    ['reviewer revoked', 'reviewer_revoked', (db) => db.exec(`UPDATE users SET role = 'partner' WHERE id = ${REVIEWER}`)],
    ['reviewer deactivated', 'reviewer_revoked', (db) => db.exec(`UPDATE users SET is_active = 0 WHERE id = ${REVIEWER}`)],
    ['issuer moved', 'issuer_moved', (db) => db.exec(`UPDATE projects SET company_id = ${CO_OTHER} WHERE id = ${PROJ}`)],
    ['recipient deactivated', 'release_not_ready', (db) => db.exec(`UPDATE users SET is_active = 0 WHERE id = ${IAN}`)],
    ['recipient without the investor licence', 'release_not_ready', (db) => db.exec(`UPDATE users SET role = 'partner' WHERE id = ${IAN}`)],
    ['recipient licence suspended', 'release_not_ready', (db) => suspend(db, IAN)],
  ];
  for (const [label, code, revoke] of cases) {
    const db = freshDb();
    try {
      const uid = await preparation(db);
      await submit(db, uid);
      await approve(db, uid);
      revoke(db);
      const out = await publish(db, uid);
      assert.deepEqual([out.status, out.code], [409, code], `${label}: ${JSON.stringify(out)}`);
      if (code === 'release_not_ready') assert.deepEqual(out.extra.blocking, ['recipient_access']);
      assert.deepEqual(releaseWrites(db), NO_RELEASE, label);
    } finally { db.close(); }
  }
});

test('AC5 · a person or the issuer that changes after the checks and before the write publishes nothing', async () => {
  const cases: Array<[string, string]> = [
    ['reviewer', `UPDATE users SET is_active = 0 WHERE id = ${REVIEWER}`], ['publisher', `UPDATE users SET role = 'partner' WHERE id = ${SUPER}`],
    ['publisher no longer a Super Admin', `DELETE FROM super_admins WHERE user_id = ${SUPER}`],
    ['issuer', `UPDATE projects SET company_id = ${CO_OTHER} WHERE id = ${PROJ}`], ['project', `UPDATE projects SET deleted_at = '2026-12-04' WHERE id = ${PROJ}`],
    ['company', `UPDATE company_profiles SET archived_at = '2026-12-04' WHERE id = (SELECT company_id FROM projects WHERE id = ${PROJ})`],
    ['recipient', `UPDATE users SET is_active = 0 WHERE id = ${IAN}`],
  ];
  for (const [label, change] of cases) {
    const db = freshDb();
    try {
      const uid = await preparation(db);
      await submit(db, uid);
      await approve(db, uid);
      const base = env(db).DB;
      let changed = false;
      const late = { DB: { ...base, batch: async (list: any[]) => { if (!changed) { changed = true; db.exec(change); } return base.batch(list); } } };
      const out: any = await publish(db, uid, SUPER, { envExtra: late });
      assert.equal(changed, true, label);
      assert.deepEqual([out.status, out.code, out.extra?.blocking], [409, 'release_not_ready', ['changed_while_publishing']], `${label}: ${JSON.stringify(out)}`);
      assert.deepEqual(releaseWrites(db), NO_RELEASE, label);
    } finally { db.close(); }
  }
});

test('AC5 · a recipient without the investor licence blocks until it is back; a granted licence counts; an unreadable licence never passes', async () => {
  const db = freshDb();
  try {
    const uid = await preparation(db);
    await submit(db, uid);
    await approve(db, uid);
    db.exec(`UPDATE users SET role = 'partner' WHERE id = ${IAN}`);
    const refused: any = await publish(db, uid);
    assert.deepEqual([refused.code, refused.extra.blocking], ['release_not_ready', ['recipient_access']]);

    db.exec(`INSERT INTO account_licences (user_id, licence, source) VALUES (${IAN}, 'investor', 'admin')`);
    const base = env(db).DB;
    const unread = { DB: { ...base, prepare: (sql: string) => { if (/FROM account_licences g/.test(sql)) throw new Error('D1_ERROR'); return base.prepare(sql); } } };
    const failed: any = await publish(db, uid, SUPER, { envExtra: unread });
    assert.deepEqual([failed.code, failed.extra.blocking], ['release_not_ready', ['recipient_access']], 'a licence that cannot be read is not a licence');
    assert.deepEqual(releaseWrites(db), NO_RELEASE);

    const out: any = await publish(db, uid);
    assert.equal(out.ok, true, JSON.stringify(out));
    // Losing the licence after the release changes nothing here: the owner has not been asked about that.
    db.exec(`UPDATE account_licences SET revoked_at = datetime('now') WHERE user_id = ${IAN}`);
    const dealId = Number(stateOf(db, uid).deal_id);
    assert.equal((await readReleaseForReader(env(db), user(IAN), dealId)).ok, true);
  } finally { db.close(); }
});

test('AC5 · retrieval decides again: a revoked NDA reads the teaser, a deactivated reader reads nothing', async () => {
  const db = freshDb();
  try {
    await released(db);
    const dealId = Number(row(db, 'SELECT deal_id AS n FROM deal_preparations').n);
    assert.equal((await readReleaseForReader(env(db), user(IVY), dealId) as any).projection, 'investor');
    db.exec(`UPDATE pairwise_ndas SET status = 'revoked' WHERE party_b_user_id = ${IVY}`);
    assert.equal((await readReleaseForReader(env(db), user(IVY), dealId) as any).projection, 'marketplace_teaser');
    db.exec(`UPDATE users SET is_active = 0 WHERE id = ${IVY}`);
    assert.deepEqual(await readReleaseForReader(env(db), user(IVY), dealId), { ok: false, code: 'not_found' });
    // An unreadable fact is never served as an empty view.
    const broken = { DB: { ...d1Over(db), prepare: (sql: string) => (/FROM users u WHERE u.id IN/.test(sql) ? { bind: () => ({ all: async () => { throw new Error('read failed'); } }) } : d1Over(db).prepare(sql)) } };
    assert.deepEqual(await readReleaseForReader(broken as any, user(IAN), dealId), { ok: false, code: 'unreadable' });
  } finally { db.close(); }
});

// ------------------------------------------------------------------------------------------------ AC6

test('AC6 · a published r1 and a private r2 coexist; a later release keeps the commitment and its terms untouched', async () => {
  const db = freshDb();
  try {
    const { uid, release: first } = await released(db);
    const dealId = Number(stateOf(db, uid).deal_id);
    db.exec(`INSERT INTO commitments (uid, deal_id, investor_user_id, amount, status, notes) VALUES ('cm-1', ${dealId}, ${IVY}, 50000, 'confirmed', 'signed under r1')`);
    const commitment = row(db, 'SELECT * FROM commitments WHERE uid = ?', 'cm-1');
    const dealStatus = row(db, 'SELECT status FROM deals WHERE id = ?', dealId).status;
    // The author writes r2 while r1 stays live.
    revise(db, uid, { ...BASE, title: 'Harbor Ledger Seed (r2)', target_raise: 1500000, audience_manifest: AUDIENCE });
    const live: any = await readReleaseForReader(env(db), user(IVY), dealId);
    assert.deepEqual([live.view.content.title, live.view.content.target_raise, live.release_uid], [BASE.title, 1000000, first.release_uid]);
    await submit(db, uid);
    const candidate: any = await previewRelease(env(db), uid, { audience: 'nda_authorised', which: 'candidate' }, deps());
    const current: any = await previewRelease(env(db), uid, { audience: 'nda_authorised', which: 'live' }, deps());
    assert.deepEqual([candidate.view.content.title, current.view.content.title], ['Harbor Ledger Seed (r2)', BASE.title]);
    assert.notEqual(candidate.revision_no, current.revision_no);
    await approve(db, uid);
    const second = await publish(db, uid);
    assert.equal(second.ok, true, JSON.stringify(second));
    assert.equal(Number(stateOf(db, uid).deal_id), dealId, 'the canonical deal id does not change');
    assert.deepEqual(row(db, 'SELECT * FROM commitments WHERE uid = ?', 'cm-1'), commitment);
    assert.equal(row(db, 'SELECT status FROM deals WHERE id = ?', dealId).status, dealStatus);
    assert.equal(row(db, 'SELECT target_raise FROM deals WHERE id = ?', dealId).target_raise, 1500000);
    assert.deepEqual(db.prepare('SELECT uid, state FROM deal_preparation_releases ORDER BY id').all().map((r: any) => [r.uid, r.state]),
      [[first.release_uid, 'superseded'], [second.release_uid, 'published']]);
    assert.throws(() => db.exec(`UPDATE deal_preparation_releases SET content_digest = '${'c'.repeat(64)}'`), /identity is immutable/);
    // The literal column list the release writes is D5454's editorial set, in order.
    assert.deepEqual([...RELEASE_EDITORIAL_COLUMNS], [...EDITORIAL_DEAL_COLUMNS]);
  } finally { db.close(); }
});

// ------------------------------------------------------------------------------------------------ AC7

test('AC7 · withdrawal by a Super Admin with a reason ends discovery, keeps history, replays and never reopens', async () => {
  const db = freshDb();
  try {
    const { uid, release } = await released(db);
    const dealId = Number(stateOf(db, uid).deal_id);
    db.exec(`INSERT INTO commitments (uid, deal_id, investor_user_id, amount, status) VALUES ('cm-2', ${dealId}, ${IVY}, 30000, 'confirmed')`);
    const base = { action: 'withdraw', release_uid: release.release_uid, reason: 'Round paused by the issuer.' };
    const notSuper: any = await endRelease(env(db), user(REVIEWER), uid, { ...base, operation_key: key('w') }, deps());
    assert.deepEqual([notSuper.status, notSuper.code], [403, 'not_super_admin']);
    const noReason: any = await endRelease(env(db), user(SUPER), uid, { ...base, reason: '  ', operation_key: key('w') }, deps());
    assert.deepEqual([noReason.status, noReason.code], [400, 'reason_required']);
    const k = key('w');
    const out: any = await endRelease(env(db), user(SUPER), uid, { ...base, operation_key: k }, deps());
    assert.deepEqual([out.ok, out.state], [true, 'withdrawn'], JSON.stringify(out));
    assert.equal(await dealHiddenFrom(env(db), dealId, 'discovery'), true);
    assert.equal(await dealHiddenFrom(env(db), dealId, 'transactional'), false, 'the investor\'s own commitment stays reachable');
    assert.deepEqual(await readReleaseForReader(env(db), user(IVY), dealId), { ok: false, code: 'not_found' });
    assert.equal(count(db, "SELECT COUNT(*) AS n FROM commitments WHERE uid = 'cm-2'"), 1);
    assert.equal(count(db, "SELECT COUNT(*) AS n FROM deal_preparation_releases WHERE state = 'withdrawn' AND end_reason = 'Round paused by the issuer.'"), 1);
    assert.equal(count(db, "SELECT COUNT(*) AS n FROM admin_audit_log WHERE action = 'deal_release_withdrawn' AND admin_user_id = ?", SUPER), 1);
    // A retry with the same key is the same answer; with a new key there is nothing live to end; archive likewise.
    const replay: any = await endRelease(env(db), user(SUPER), uid, { ...base, operation_key: k }, deps());
    assert.deepEqual([replay.ok, replay.replayed, replay.state], [true, true, 'withdrawn']);
    for (const action of ['withdraw', 'archive']) {
      const again: any = await endRelease(env(db), user(SUPER), uid, { ...base, action, operation_key: key('w') }, deps());
      assert.deepEqual([again.status, again.code], [409, 'not_published'], action);
    }
    // Nothing reopens it: not the table, not a second publish of the same revision, not a notice.
    assert.throws(() => db.exec(`UPDATE deal_preparation_releases SET state = 'published'`), /cannot change state/);
    assert.throws(() => db.exec('DELETE FROM deal_preparation_releases'), /kept/);
    const republish = await publish(db, uid, SUPER, { revision_uid: release.revision_uid });
    assert.deepEqual([republish.status, republish.code], [409, 'revision_already_released']);
    const notice: any = await pressNotice(env(db), user(SUPER), uid, { recipients: [IVY], operation_key: key('n') }, deps());
    assert.deepEqual([notice.status, notice.code], [409, 'not_published']);
  } finally { db.close(); }
});

test('AC7 · archive is a Super Admin\'s too, and queued notices of an ended release are skipped, not sent', async () => {
  const db = freshDb();
  try {
    const { uid, release } = await released(db);
    assert.equal((await pressNotice(env(db), user(SUPER), uid, { recipients: [IVY], operation_key: key('n') }, deps()) as any).ok, true);
    const out: any = await endRelease(env(db), user(SUPER), uid, { action: 'archive', release_uid: release.release_uid, reason: 'Closed.', operation_key: key('x') }, deps());
    assert.deepEqual([out.ok, out.state], [true, 'archived']);
    assert.equal(stateOf(db, uid).publication_state, 'archived');
    const sent: number[] = [];
    const res: any = await dispatchNotices(env(db), user(SUPER), uid, {}, deps({ send: async (_e: any, n: any) => { sent.push(n.userId); return 1; } }));
    assert.deepEqual(res.results, [{ recipient_user_id: IVY, state: 'skipped', reason: 'release_ended' }]);
    assert.deepEqual(sent, []);
  } finally { db.close(); }
});

// ------------------------------------------------------------------------------------------------ AC8

test('AC8 · the Approvals lane counts, its decision history lists, and the workspace shows the same review record', async () => {
  const db = freshDb();
  try {
    const lane = APPROVAL_SOURCES.find((s) => s.key === 'deal_reviews')!;
    const decisions = DECISION_LANES.find((l) => l.key === 'deal_reviews') as any;
    const e = env(db);
    const laneCount = () => Number((db.prepare(lane.countSql).get(...lane.bindings!(e)) as any).n);
    const laneRows = () => db.prepare(lane.rowsSql).all(...lane.bindings!(e), 50) as any[];
    const decided = () => db.prepare(decisions.sql).all(...decisions.bindings(e)) as any[];

    const a = await preparation(db);
    const b = await preparation(db, { ...BASE, title: 'Second', audience_manifest: AUDIENCE }, AUTHOR, true);
    assert.deepEqual([laneCount(), decided().length], [0, 0]);
    await submit(db, a);
    await submit(db, b);
    assert.equal(laneCount(), 2);
    assert.deepEqual(laneRows().map((r) => r.what), ['Deal release review · Harbor Ledger Inc', 'Deal release review · Harbor Ledger Inc']);
    await approve(db, a);
    const rc: any = await decideReview(env(db), user(REVIEWER), b, { decision: 'request_changes', revision_uid: working(db, b), reason: 'Add the team.', operation_key: key() }, deps());
    assert.equal(rc.ok, true);
    assert.equal(laneCount(), 0);
    const log = decided();
    const ids = Object.fromEntries([a, b].map((u) => [u, Number(row(db, 'SELECT id FROM deal_preparations WHERE uid = ?', u).id)]));
    assert.deepEqual(log.map((r) => [r.item_id, r.outcome, r.outcome_word, r.decided_by_id, r.who, r.note]).sort(), [
      [ids[a], 'approved', 'Approved', REVIEWER, 'Ada Author', null],
      [ids[b], 'other', 'Changes requested', REVIEWER, 'Ada Author', 'Add the team.'],
    ].sort());
    for (const r of log) assert.ok(r.arrived_at, 'each decision arrived with its submit');
    // The workspace reads the very rows the lane counted and listed.
    for (const u of [a, b]) {
      const h: any = await readReviewHistory(env(db), u, deps());
      const reviews = db.prepare(`SELECT v.action FROM deal_preparation_reviews v JOIN deal_preparations p ON p.id = v.preparation_id WHERE p.uid = ? ORDER BY v.id DESC`).all(u).map((r: any) => r.action);
      assert.deepEqual(h.reviews.map((r: any) => r.action), reviews);
    }
    // Another deployment's rows are not this lane's.
    const branch = { ...e, BRANCH_CODE: 'north' };
    db.exec(`UPDATE deal_preparations SET preparation_state = 'in_review' WHERE uid = '${b}'`);
    assert.equal(Number((db.prepare(lane.countSql).get(...lane.bindings!(branch)) as any).n), 0);
    assert.equal(laneCount(), 1);
  } finally { db.close(); }
});

// ------------------------------------------------------------------------------------------------ R through the router

const app = (() => {
  const a = new Hono();
  a.route('/api/admin/deals', adminDealPreparations as any);
  a.onError((err: any, c) => {
    const st = AUTH_ERROR_STATUSES[err?.message ?? ''];
    return st ? c.json({ detail: err.message }, st) : c.json({ detail: 'Internal server error', m: String(err?.message) }, 500);
  });
  return a;
})();

async function call(db: DatabaseSync, who: number, path: string, body?: unknown) {
  const tok = await new SignJWT({ user_id: who, role: ROLE[who] }).setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(JWT_SECRET));
  const res = await app.fetch(new Request(`http://x/api/admin/deals${path}`, {
    method: body === undefined ? 'GET' : 'POST', headers: { 'content-type': 'application/json', Authorization: `Bearer ${tok}` },
    body: body === undefined ? undefined : JSON.stringify(body),
  }), { JWT_SECRET, ENVIRONMENT: 'development', DB: d1Over(db) } as any);
  const text = await res.text();
  let parsed: any = null;
  try { parsed = JSON.parse(text); } catch { /* asserted on text */ }
  return { status: res.status, body: parsed, text };
}

test('R · submit, review, publish, notice and withdraw through the router; the Super Admin comes from the table, never the token', async () => {
  const db = freshDb();
  try {
    const uid = await preparation(db);
    const sub = await call(db, AUTHOR, `/${uid}/submit`, { expected_revision: lock(db, uid), operation_key: key('rs') });
    assert.equal(sub.status, 200, sub.text);
    const partner = await call(db, PARTNER, `/${uid}/review`, { decision: 'approve', revision_uid: working(db, uid), operation_key: key('rr') });
    assert.equal(partner.status, 403, partner.text);
    const rev = await call(db, REVIEWER, `/${uid}/review`, { decision: 'approve', revision_uid: working(db, uid), operation_key: key('rr') });
    assert.equal(rev.status, 200, rev.text);
    const pv = await call(db, REVIEWER, `/${uid}/preview?audience=nda_authorised&which=candidate`);
    assert.deepEqual([pv.status, pv.body.simulated], [200, true], pv.text);
    const notSuper = await call(db, REVIEWER, `/${uid}/publish`, { revision_uid: working(db, uid), operation_key: key('rp') });
    assert.deepEqual([notSuper.status, notSuper.body.error], [403, 'not_super_admin'], notSuper.text);
    assert.match(notSuper.body.message, /Super Admin/);
    const pub = await call(db, SUPER, `/${uid}/publish`, { revision_uid: working(db, uid), operation_key: key('rp') });
    assert.equal(pub.status, 201, pub.text);
    const notice = await call(db, SUPER, `/${uid}/notices`, { recipients: [IVY], operation_key: key('rn') });
    assert.equal(notice.status, 201, notice.text);
    const history = await call(db, REVIEWER, `/${uid}/reviews`);
    assert.deepEqual(history.body.reviews.map((r: any) => r.action), ['approve', 'submit']);
    assert.deepEqual(history.body.deliveries.map((d: any) => d.state), ['queued']);
    const end = await call(db, SUPER, `/${uid}/end`, { action: 'withdraw', release_uid: pub.body.release_uid, reason: 'Paused.', operation_key: key('re') });
    assert.equal(end.status, 200, end.text);
    assert.equal(stateOf(db, uid).publication_state, 'withdrawn');
  } finally { db.close(); }
});
