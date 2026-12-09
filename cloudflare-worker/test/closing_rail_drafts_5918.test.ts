/**
 * D5918 (#5918, the Deals › Closing slice) — Eadwyn's paper summary (DX17) and owner/due-date proposals (DX21) on
 * the proposal-only rail, through the router over the migrated schema. Only the model and its quote are injected;
 * authentication, SQL and proposal storage are real. Synthetic people and documents only.
 *
 *   R1  the paper summary: one draft from the deal's own envelopes and who each waits on; it writes nothing else
 *   R2  owner/due: one proposal per item, made from the item's current owner and due date; an owner outside the
 *       candidates, a past date or a no-change proposal is dropped; a second run supersedes the first
 *   R3  scope: only an admin or the round's lead runs or keeps; another deal's item is not found; an investor and a
 *       partner on someone else's round are refused; records that move during the run propose nothing
 *   K1  keep: accept writes the item and one audit event and decides the proposal, all at once; it persists; a second
 *       keep and the rail's generic keep write nothing
 *   K2  stale: an item whose owner or due date changed after the proposal is not written; the proposal stays open and
 *       can be discarded
 *   K3  edit: the member's values are validated as the item PATCH validates; a bad owner or date writes nothing
 *   K4  another member cannot keep or discard my proposal; a lead who no longer leads the round cannot keep it
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/closing_rail_drafts_5918.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { SignJWT } from 'jose';
import { Hono } from 'hono';
import { SCHEMA_OPTIONS, loadSchema } from './_schema_once.mjs';
import { d1Over } from './_d1_sqlite.mjs';
import { closingRailRoutes } from '../src/routes/closing_rail_run.ts';
import { decideRail, getRail } from '../src/services/railProposals.ts';
import { PAPER_OPTION, OWNER_DUE_OPTION } from '../src/services/closingRail.ts';
import { __resetForTest } from '../src/services/aiRouter.ts';
import { AUTH_ERROR_STATUSES } from '../src/util/authErrors.ts';

const secret = 'unit-test-jwt-secret-0123456789-abcdef';
const ADMIN = 1, LEAD = 2, OTHER_PARTNER = 3, INVESTOR = 4, ADMIN_B = 5, DEAL = 40, OTHER_DEAL = 41;
const TODAY = '2026-12-09';

function world(output: () => unknown = () => ({}), hook: () => void = () => {}) {
  __resetForTest();
  const db = new DatabaseSync(':memory:', SCHEMA_OPTIONS);
  loadSchema(db);
  db.exec(`
    INSERT INTO users (id, role, name, email, is_active) VALUES
      (1, 'admin', '[Sample Admin]', 'a@example.invalid', 1), (2, 'partner', '[Sample Lead]', 'l@example.invalid', 1),
      (3, 'partner', '[Other Partner]', 'o@example.invalid', 1), (4, 'investor', '[Sample Investor]', 'i@example.invalid', 1),
      (5, 'admin', '[Second Admin]', 'b@example.invalid', 1);
    INSERT INTO projects (id, name) VALUES (9, '[Sample Venture]'), (8, '[Other Venture]');
    INSERT INTO deals (id, project_id, status, lead_partner_id) VALUES (40, 9, 'active', 2), (41, 8, 'active', 3);
    INSERT INTO esign_envelopes (id, envelope_uuid, user_id, deal_id, document_type, document_title, document_body, body_sha256, created_by, status) VALUES
      (1, 'env-a', 1, 40, 'safe', '[SAFE for Sample Investor]', '[synthetic]', 'x', 1, 'partially_signed'),
      (2, 'env-b', 1, 40, 'side_letter', '[Side letter]', '[synthetic]', 'x', 1, 'voided'),
      (3, 'env-x', 1, 41, 'nda', '[OTHER DEAL NDA]', '[synthetic]', 'x', 1, 'sent');
    INSERT INTO esign_recipients (envelope_id, recipient_email, recipient_name, signing_token, token_expires_at, status, signed_at) VALUES
      (1, 'i@example.invalid', '[Sample Investor]', 't1', '2027-01-01', 'pending', NULL), (1, 'l@example.invalid', '[Sample Lead]', 't2', '2027-01-01', 'signed', '2026-12-01');
    INSERT INTO deal_closing_checklists (id, uid, deal_id, template_slug, applied_by) VALUES (5, 'cl-5', 40, 'safe', 1), (6, 'cl-6', 41, 'safe', 1);
    INSERT INTO deal_closing_checklist_items (id, uid, checklist_id, label, state, sort) VALUES
      (11, 'it-11', 5, '[Board consent]', 'pending', 1), (12, 'it-12', 5, '[KYC on all investors]', 'blocked', 2),
      (21, 'it-21', 6, '[OTHER DEAL ITEM]', 'pending', 1);
  `);
  for (const id of [1, 2, 3, 4, 5]) db.prepare('INSERT INTO ai_topup_accounts (user_id, balance_microusd) VALUES (?, 5000000)').run(id);
  const seen: any[] = [];
  const app = new Hono();
  app.route('/api/ai/rail', closingRailRoutes({
    quote: async () => ({ ok: true, model: 'synthetic-model', hold_microusd: 100 }) as any,
    run: async (_env: any, input: any) => { seen.push(input); hook(); return { ok: true, output: JSON.stringify(output()), usage: { model: 'synthetic-model' } } as any; },
    today: () => TODAY,
  }));
  app.post('/api/ai/rail/run', (c) => c.json({ fell_through: true }));
  app.onError((err: any, c) => c.json({ detail: err.message }, (AUTH_ERROR_STATUSES[err?.message ?? ''] ?? 500) as any));
  const env: any = { DB: d1Over(db), JWT_SECRET: secret, ENVIRONMENT: 'development' };
  async function call(who: number, path: string, body: unknown) {
    const token = await new SignJWT({ user_id: who }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(secret));
    const res = await app.request(`/api/ai/rail${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify(body) }, env);
    return { status: res.status, body: await res.json() as any };
  }
  const item = (uid: string) => ({ ...(db.prepare('SELECT owner_user_id, owner_label, due_date FROM deal_closing_checklist_items WHERE uid = ?').get(uid) as any) });
  const n = (sql: string) => Number((db.prepare(sql).get() as any).n);
  return { db, env, call, seen, item, n };
}

const ownerDue = (owner_user_id: number | null = LEAD, due_date: string | null = '2026-12-18') => ({ owner_user_id, owner_label: null, due_date, reason: '[synthetic]' });

test('R1 · the paper summary is one draft from this deal\'s envelopes and who they wait on, and writes nothing else', async () => {
  const w = world(() => ({ text: '[Synthetic] The SAFE waits on [Sample Investor]; the side letter was voided.' }));
  try {
    const r = await w.call(ADMIN, '/run', { option: PAPER_OPTION, deal_id: DEAL });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.proposals.length, 1);
    assert.deepEqual(r.body.proposals[0].envelopes, ['env-a', 'env-b'], 'only this deal\'s envelopes');
    const sent = JSON.stringify(w.seen[0].messages);
    assert.match(sent, /\[SAFE for Sample Investor\]/);
    assert.match(sent, /waiting_on.*\[Sample Investor\]/);
    assert.doesNotMatch(sent, /Sample Lead/, 'a recipient who signed is not waited on');
    assert.doesNotMatch(sent, /OTHER DEAL|l@example|i@example/, 'no other deal, no email addresses');
    assert.match(w.seen[0].messages[0].content, /never decide an investment/);
    assert.deepEqual([w.n('SELECT COUNT(*) AS n FROM deal_notes'), w.n('SELECT COUNT(*) AS n FROM deal_closing_checklist_events')], [0, 0]);
    const p = await getRail(w.env, ADMIN, r.body.proposals[0].uid);
    assert.deepEqual([p?.status, p?.kind, p?.rail_option], ['proposed', 'draft', PAPER_OPTION]);
    const wrongRoute = await w.call(ADMIN, `/closing/proposals/${p!.uid}`, { decision: 'accept' });
    assert.deepEqual([wrongRoute.status, wrongRoute.body.code], [404, 'proposal_not_found'], 'the owner/due keep route takes no other option');
    // A summary is a plain draft: the rail's own keep and discard work on it.
    assert.equal((await decideRail(w.env, ADMIN, p!.uid, 'accept'))?.status, 'accepted');
  } finally { w.db.close(); }
});

test('R1 · a deal with no envelope proposes nothing and runs no model', async () => {
  const w = world(() => ({ text: 'x' }));
  try {
    w.db.exec('DELETE FROM esign_recipients; DELETE FROM esign_envelopes WHERE deal_id = 40');
    const r = await w.call(ADMIN, '/run', { option: PAPER_OPTION, deal_id: DEAL });
    assert.deepEqual([r.status, r.body.reason, w.seen.length], [200, 'no_envelopes', 0]);
  } finally { w.db.close(); }
});

test('R2 · owner/due: one proposal per item from its current values; invalid or no-change replies are dropped; a rerun supersedes', async () => {
  let reply = ownerDue();
  const w = world(() => reply);
  try {
    const first = await w.call(LEAD, '/run', { option: OWNER_DUE_OPTION, deal_id: DEAL, item_uid: 'it-11' });
    assert.equal(first.status, 200, JSON.stringify(first.body));
    const p = first.body.proposals[0];
    assert.deepEqual([p.item_uid, p.owner_user_id, p.due_date], ['it-11', LEAD, '2026-12-18']);
    assert.deepEqual(p.basis, { owner_user_id: null, owner_label: null, due_date: null }, 'made from the item as it stands');
    assert.deepEqual(w.item('it-11'), { owner_user_id: null, owner_label: null, due_date: null }, 'a proposal writes nothing into the item');
    const candidates = JSON.parse(w.seen[0].messages[1].content.replace(/^[\s\S]*?(\{[\s\S]*\})[\s\S]*$/, '$1')).candidates.map((x: any) => x.id);
    assert.deepEqual(candidates.sort(), [ADMIN, LEAD, ADMIN_B].sort(), 'candidates are the admins and this round\'s lead');
    for (const [bad, why] of [[ownerDue(INVESTOR), 'not a candidate'], [ownerDue(LEAD, '2026-12-01'), 'past date'], [ownerDue(LEAD, '2026-02-30'), 'not a date'], [ownerDue(null, null), 'no change']] as const) {
      reply = bad as any;
      const r = await w.call(LEAD, '/run', { option: OWNER_DUE_OPTION, deal_id: DEAL, item_uid: 'it-11' });
      assert.deepEqual([r.body.proposals.length, r.body.dropped?.[0]?.why], [0, 'invalid_draft'], why);
    }
    reply = ownerDue(ADMIN, '2026-12-20');
    const second = await w.call(LEAD, '/run', { option: OWNER_DUE_OPTION, deal_id: DEAL, item_uid: 'it-11' });
    assert.equal((await getRail(w.env, LEAD, p.uid))?.status, 'withdrawn', 'the earlier proposal for the item is superseded');
    assert.equal((await getRail(w.env, LEAD, second.body.proposals[0].uid))?.status, 'proposed');
  } finally { w.db.close(); }
});

test('R3 · only an admin or the round\'s lead runs; another deal\'s item is not found; moving records propose nothing', async () => {
  const w = world(() => ownerDue());
  try {
    assert.deepEqual([(await w.call(OTHER_PARTNER, '/run', { option: OWNER_DUE_OPTION, deal_id: DEAL, item_uid: 'it-11' })).body.code], ['not_your_round']);
    assert.equal((await w.call(INVESTOR, '/run', { option: PAPER_OPTION, deal_id: DEAL })).status, 403);
    assert.deepEqual([(await w.call(LEAD, '/run', { option: OWNER_DUE_OPTION, deal_id: DEAL, item_uid: 'it-21' })).body.code], ['closing_item_not_found']);
    assert.deepEqual([(await w.call(ADMIN, '/run', { option: PAPER_OPTION, deal_id: 999 })).body.code], ['deal_not_found']);
    assert.deepEqual((await w.call(ADMIN, '/run', { option: 'dd:summary' })).body, { fell_through: true }, 'other options reach the next router');
    assert.equal(w.seen.length, 0, 'no refused run reached the model');
  } finally { w.db.close(); }
  let w2: ReturnType<typeof world> | null = null;
  w2 = world(() => ownerDue(), () => w2!.db.exec("UPDATE deal_closing_checklist_items SET due_date = '2026-12-31' WHERE uid = 'it-11'"));
  try {
    const r = await w2.call(LEAD, '/run', { option: OWNER_DUE_OPTION, deal_id: DEAL, item_uid: 'it-11' });
    assert.deepEqual([r.body.proposals.length, r.body.dropped?.[0]?.why], [0, 'record_changed']);
    assert.equal(w2.n('SELECT COUNT(*) AS n FROM ai_rail_proposals'), 0);
  } finally { w2.db.close(); }
});

test('R3 · a deal a private preparation manages is not found here, as routes/deals.ts answers it (D5454)', async () => {
  const w = world(() => ownerDue());
  try {
    const cols = (w.db.prepare('PRAGMA table_info(deal_preparations)').all() as any[]).filter((c) => c.notnull && c.dflt_value == null && !c.pk).map((c) => c.name);
    const values: Record<string, unknown> = { uid: 'prep-1', deal_id: DEAL, origin: 'new_round', publication_state: 'unreleased', company_id: 1, project_id: 9, created_by_user_id: ADMIN, scope_code: 'synthetic' };
    for (const c of cols) if (!(c in values)) values[c] = 'synthetic';
    // The CHECK that a never-released preparation owns no deal stops this state; forced here to prove the route fails closed.
    w.db.exec('PRAGMA ignore_check_constraints = 1; PRAGMA foreign_keys = 0');
    w.db.prepare(`INSERT INTO deal_preparations (${Object.keys(values).join(', ')}) VALUES (${Object.keys(values).map(() => '?').join(', ')})`).run(...Object.values(values) as any[]);
    for (const body of [{ option: PAPER_OPTION, deal_id: DEAL }, { option: OWNER_DUE_OPTION, deal_id: DEAL, item_uid: 'it-11' }]) {
      const r = await w.call(ADMIN, '/run', body);
      assert.deepEqual([r.status, r.body.code], [404, 'deal_not_found'], body.option);
    }
    assert.equal(w.seen.length, 0);
  } finally { w.db.close(); }
});

async function proposed(w: ReturnType<typeof world>, who = LEAD) {
  const r = await w.call(who, '/run', { option: OWNER_DUE_OPTION, deal_id: DEAL, item_uid: 'it-11' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body.proposals[0].uid as string;
}

test('K1 · accept writes the item and one audit event and decides the proposal together; it persists; nothing keeps twice', async () => {
  const w = world(() => ownerDue());
  try {
    const uid = await proposed(w);
    assert.equal(await decideRail(w.env, LEAD, uid, 'accept'), null, 'the rail\'s generic keep cannot write this option');
    const kept = await w.call(LEAD, `/closing/proposals/${uid}`, { decision: 'accept' });
    assert.equal(kept.status, 200, JSON.stringify(kept.body));
    assert.deepEqual(w.item('it-11'), { owner_user_id: LEAD, owner_label: null, due_date: '2026-12-18' });
    const ev = w.db.prepare("SELECT actor_user_id, from_state, to_state, owner_user_id, due_date FROM deal_closing_checklist_events").all() as any[];
    assert.deepEqual(ev.map((e) => ({ ...e })), [{ actor_user_id: LEAD, from_state: 'pending', to_state: 'pending', owner_user_id: LEAD, due_date: '2026-12-18' }]);
    assert.equal((await getRail(w.env, LEAD, uid))?.status, 'accepted');
    const again = await w.call(LEAD, `/closing/proposals/${uid}`, { decision: 'accept' });
    assert.deepEqual([again.status, again.body.code], [409, 'proposal_decided']);
    assert.equal(w.n('SELECT COUNT(*) AS n FROM deal_closing_checklist_events'), 1);
  } finally { w.db.close(); }
});

test('K2 · a proposal made before the item changed writes nothing, stays open, and can be discarded', async () => {
  const w = world(() => ownerDue());
  try {
    const uid = await proposed(w);
    w.db.exec("UPDATE deal_closing_checklist_items SET owner_label = '[Counsel]' WHERE uid = 'it-11'");
    const r = await w.call(LEAD, `/closing/proposals/${uid}`, { decision: 'accept' });
    assert.deepEqual([r.status, r.body.code], [409, 'closing_proposal_stale']);
    assert.deepEqual(w.item('it-11'), { owner_user_id: null, owner_label: '[Counsel]', due_date: null });
    assert.equal(w.n('SELECT COUNT(*) AS n FROM deal_closing_checklist_events'), 0);
    assert.equal((await getRail(w.env, LEAD, uid))?.status, 'proposed');
    const d = await w.call(LEAD, `/closing/proposals/${uid}`, { decision: 'discard' });
    assert.deepEqual([d.status, (await getRail(w.env, LEAD, uid))?.status], [200, 'discarded']);
  } finally { w.db.close(); }
});

test('K3 · an edit keeps the member\'s values, validated as the item PATCH validates', async () => {
  const w = world(() => ownerDue());
  try {
    const uid = await proposed(w);
    for (const [edited, code] of [[{ owner_user_id: 999, due_date: '2026-12-18' }, 'checklist_owner_unknown'], [{ owner_user_id: LEAD, due_date: '18/12/2026' }, 'checklist_due_date_invalid']] as const) {
      const r = await w.call(LEAD, `/closing/proposals/${uid}`, { decision: 'edit', edited });
      assert.deepEqual([r.status, r.body.code], [400, code]);
    }
    assert.deepEqual(w.item('it-11'), { owner_user_id: null, owner_label: null, due_date: null });
    const r = await w.call(LEAD, `/closing/proposals/${uid}`, { decision: 'edit', edited: { owner_user_id: null, owner_label: '[Outside counsel]', due_date: '2026-12-22' } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(w.item('it-11'), { owner_user_id: null, owner_label: '[Outside counsel]', due_date: '2026-12-22' });
    assert.equal((await getRail(w.env, LEAD, uid))?.status, 'edited');
  } finally { w.db.close(); }
});

test('K4 · another member cannot keep or discard my proposal; a lead who no longer leads cannot keep it', async () => {
  const w = world(() => ownerDue());
  try {
    const uid = await proposed(w);
    for (const who of [ADMIN_B, OTHER_PARTNER]) {
      for (const decision of ['accept', 'discard']) {
        assert.deepEqual([(await w.call(who, `/closing/proposals/${uid}`, { decision })).body.code], ['proposal_not_found'], `${who} ${decision}`);
      }
    }
    w.db.exec('UPDATE deals SET lead_partner_id = 3 WHERE id = 40');
    assert.deepEqual([(await w.call(LEAD, `/closing/proposals/${uid}`, { decision: 'accept' })).body.code], ['not_your_round']);
    assert.deepEqual(w.item('it-11'), { owner_user_id: null, owner_label: null, due_date: null });
    assert.equal((await getRail(w.env, LEAD, uid))?.status, 'proposed');
  } finally { w.db.close(); }
});
