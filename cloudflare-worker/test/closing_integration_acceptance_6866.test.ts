/**
 * #6866 (D6866, D6866 part 2, D9072, D6158 Q1 = A) — acceptance of the Deals ›
 * Closing workspace's boundaries as main serves them, over one invented
 * closing room (`_closingAcceptanceFixture_6866.ts`).
 *
 * The workspace reads, per tab (ClosingWorkspace.jsx):
 *   Checklist  GET  /api/deals/:id/closing-checklist           (loadDealForRead)
 *   Paper      GET  /api/legal/esign, GET /api/legal/esign/:id  (esignEnvelopeScope)
 *   Conditions GET  /api/ic/conditions                          (icDecisionScope, D461)
 *   Transfer   GET  /api/deals/:id/transfers                    (loadDealForRead, D1213)
 *              GET  /api/deals/:id/transfer-gate                (Admin only, D1155)
 *   Audit      GET  /api/deals/:id/closing-checklist/events     (loadDealForRead + closingWorkspaceRefusal, D9072)
 *   Close      GET  /api/closings/:uid                          (reachOf, D1215)
 * and writes:
 *   PATCH /api/deals/:id/closing-checklist/items/:uid, POST …/items   (canMoveRound, D4631/D6156)
 *   POST  /api/deals/:id/transfers                                    (Admin only, D1215; IC gate D467)
 *   PUT   /api/closings/:uid/lines/:line/route                        (Admin only, D1215)
 *
 * Every assertion is what the code on main does; nothing here changes it.
 * Every name, email and figure is invented; `fetch` throws and is counted.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/closing_integration_acceptance_6866.test.ts
 */
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { CX, seedClosingRoom, closingAcceptanceApp, callAs, rows } from './_closingAcceptanceFixture_6866.ts';
import { NOT_YOUR_CLOSING, CLOSING_SUPPORT_REFUSED } from '../src/services/dealClosingAccess.ts';
import { NOT_YOUR_ROUND } from '../src/services/dealStudioLens.ts';

const app = closingAcceptanceApp();

let fetches = 0;
const realFetch = globalThis.fetch;
beforeEach(() => { fetches = 0; globalThis.fetch = (async () => { fetches += 1; throw new Error('no network in #6866 acceptance'); }) as any; });
afterEach(() => { globalThis.fetch = realFetch; assert.equal(fetches, 0, 'fetch was called'); });

const D = CX.DEAL;
const P = {
  checklist: `/api/deals/${D}/closing-checklist`,
  events: `/api/deals/${D}/closing-checklist/events`,
  transfers: `/api/deals/${D}/transfers`,
  gate: `/api/deals/${D}/transfer-gate`,
  paper: '/api/legal/esign',
  conditions: '/api/ic/conditions',
  closing: `/api/closings/${CX.CLOSING_UID}`,
  closings: '/api/closings',
};

type Who = { label: string; id: number; support?: boolean };
const PERSONAS: Who[] = [
  { label: 'admin', id: CX.ADMIN },
  { label: 'lead OP', id: CX.LEAD },
  { label: 'lead OP (support session)', id: CX.LEAD, support: true },
  { label: 'investor', id: CX.INVESTOR },
  { label: 'unrelated investor', id: CX.UNRELATED },
  { label: 'non-member partner', id: CX.NON_MEMBER },
  { label: 'founder', id: CX.FOUNDER },
];

const get = (db: any, path: string, who: Who) => callAs(app, db, 'GET', path, who.id, undefined, { support: who.support });
const count = (db: any, sql: string, ...b: any[]) => Number(rows(db, sql, ...b)[0].n);
const eventCount = (db: any) => count(db, 'SELECT COUNT(*) AS n FROM deal_closing_checklist_events');
const closingEventCount = (db: any) => count(db, 'SELECT COUNT(*) AS n FROM closing_events');
const transferCount = (db: any) => count(db, 'SELECT COUNT(*) AS n FROM deal_transfers');
const transferAudits = (db: any) => rows(db, "SELECT action, user_id, entity_type, entity_id, details FROM activity_logs WHERE action = 'deal_transfer_recorded'");

// ---------------------------------------------------------------- the role boundary, every tab's read

test('role boundary: each persona’s status on each tab’s read', async () => {
  const db = seedClosingRoom();
  const matrix: Record<string, Record<string, number>> = {};
  for (const who of PERSONAS) {
    matrix[who.label] = {};
    for (const [tab, path] of Object.entries(P)) matrix[who.label][tab] = (await get(db, path, who)).status;
  }
  assert.deepEqual(matrix, {
    'admin':                     { checklist: 200, events: 200, transfers: 200, gate: 200, paper: 200, conditions: 200, closing: 200, closings: 200 },
    'lead OP':                   { checklist: 200, events: 200, transfers: 200, gate: 403, paper: 200, conditions: 200, closing: 404, closings: 200 },
    'lead OP (support session)': { checklist: 200, events: 403, transfers: 200, gate: 403, paper: 200, conditions: 200, closing: 404, closings: 200 },
    'investor':                  { checklist: 200, events: 200, transfers: 200, gate: 403, paper: 200, conditions: 200, closing: 200, closings: 200 },
    'unrelated investor':        { checklist: 403, events: 403, transfers: 403, gate: 403, paper: 200, conditions: 200, closing: 404, closings: 200 },
    'non-member partner':        { checklist: 200, events: 403, transfers: 200, gate: 403, paper: 200, conditions: 200, closing: 404, closings: 200 },
    'founder':                   { checklist: 200, events: 200, transfers: 200, gate: 403, paper: 200, conditions: 403, closing: 200, closings: 200 },
  });
});

test('role boundary: the refusals are the house refusals and carry no data', async () => {
  const db = seedClosingRoom();
  const deal = 'Forbidden: you do not own this deal';
  for (const path of [P.checklist, P.events, P.transfers]) {
    const r = await get(db, path, { label: 'unrelated', id: CX.UNRELATED });
    assert.deepEqual(r.body, { detail: deal }, `${path}: the deal read rule refuses an investor of another deal`);
  }
  const nm = await get(db, P.events, { label: 'non-member', id: CX.NON_MEMBER });
  assert.deepEqual([nm.body.error, nm.body.message, nm.body.events], ['not_your_closing', NOT_YOUR_CLOSING.message, undefined]);
  const sup = await get(db, P.events, { label: 'support', id: CX.LEAD, support: true });
  assert.deepEqual([sup.body.error, sup.body.message, sup.body.events], ['support_session_refused', CLOSING_SUPPORT_REFUSED.message, undefined]);
  for (const id of [CX.LEAD, CX.UNRELATED, CX.NON_MEMBER]) {
    const r = await get(db, P.closing, { label: 'x', id });
    assert.equal(r.body.error, 'closing_not_found', `${id}: a closing the caller cannot read is the 404 of one that does not exist`);
    assert.doesNotMatch(r.text, /cx6866-line|amount_cents|total_cents/);
    const list = await get(db, P.closings, { label: 'x', id });
    assert.deepEqual(list.body, { closings: [] }, `${id}: the closings list names no closing`);
  }
  for (const id of [CX.LEAD, CX.INVESTOR, CX.UNRELATED, CX.NON_MEMBER, CX.FOUNDER]) {
    assert.deepEqual((await get(db, P.gate, { label: 'x', id })).body, { detail: 'Forbidden' }, `${id}: the transfer gate is an Admin’s`);
  }
  assert.deepEqual((await get(db, P.conditions, { label: 'f', id: CX.FOUNDER })).body, { detail: 'Forbidden' });
});

// ---------------------------------------------------------------- the legal-document boundary

test('paper: an Admin reads every envelope; everyone else reads only the paper they sent, are named on, or sign', async () => {
  const db = seedClosingRoom();
  const seen = async (id: number) => ((await get(db, P.paper, { label: 'x', id })).body.envelopes as any[]).map((e) => e.id).sort();
  assert.deepEqual(await seen(CX.ADMIN), [CX.ENV_SIGNED, CX.ENV_AWAITING]);
  assert.deepEqual(await seen(CX.LEAD), [CX.ENV_AWAITING], 'the lead reads the envelope they sent, not the Admin’s');
  assert.deepEqual(await seen(CX.INVESTOR), [CX.ENV_SIGNED], 'the investor reads their own signed paper only');
  assert.deepEqual(await seen(CX.CO_INVESTOR), [CX.ENV_AWAITING], 'the co-investor reads the paper awaiting their signature only');
  assert.deepEqual(await seen(CX.UNRELATED), [], 'an investor of another deal reads no paper on this deal');
  assert.deepEqual(await seen(CX.NON_MEMBER), [], 'a partner who is not on the round reads no paper');
  assert.deepEqual(await seen(CX.FOUNDER), [], 'the founder is on neither envelope');

  // The deal filter narrows inside the scope; it never widens it.
  const filtered = await get(db, `${P.paper}?deal_id=${D}`, { label: 'u', id: CX.UNRELATED });
  assert.deepEqual(filtered.body, { envelopes: [] });
  const signed = (await get(db, P.paper, { label: 'a', id: CX.ADMIN })).body.envelopes.find((e: any) => e.id === CX.ENV_SIGNED);
  assert.deepEqual([signed.status, signed.recipient_count, signed.signed_count], ['completed', 1, 1]);
  const awaiting = (await get(db, P.paper, { label: 'a', id: CX.ADMIN })).body.envelopes.find((e: any) => e.id === CX.ENV_AWAITING);
  assert.deepEqual([awaiting.status, awaiting.recipient_count, awaiting.signed_count], ['sent', 1, 0]);
});

test('paper: an envelope outside the caller’s scope is a 404, the same as one that does not exist', async () => {
  const db = seedClosingRoom();
  const detail = async (id: number, env: number) => (await get(db, `${P.paper}/${env}`, { label: 'x', id }));
  const status: Record<string, number[]> = {};
  for (const [label, id] of [['admin', CX.ADMIN], ['lead', CX.LEAD], ['investor', CX.INVESTOR], ['co-investor', CX.CO_INVESTOR],
    ['unrelated', CX.UNRELATED], ['non-member', CX.NON_MEMBER]] as const) {
    status[label] = [(await detail(id, CX.ENV_SIGNED)).status, (await detail(id, CX.ENV_AWAITING)).status];
  }
  assert.deepEqual(status, {
    'admin': [200, 200], 'lead': [404, 200], 'investor': [200, 404], 'co-investor': [404, 200], 'unrelated': [404, 404], 'non-member': [404, 404],
  });
  const refused = await detail(CX.UNRELATED, CX.ENV_SIGNED);
  assert.deepEqual(refused.body, { error: 'Envelope not found' });
  assert.deepEqual((await detail(CX.UNRELATED, 999999)).body, { error: 'Envelope not found' }, 'indistinguishable from a missing id');
  const own = await detail(CX.INVESTOR, CX.ENV_SIGNED);
  assert.equal(own.body.can_manage, false, 'the signer reads their paper and does not manage it');
  assert.equal((await detail(CX.LEAD, CX.ENV_AWAITING)).body.can_manage, true, 'the sender manages their own envelope');
});

test('closing room: an investor reads their own line and the round total, never another investor’s line or the events', async () => {
  const db = seedClosingRoom();
  const inv = await get(db, P.closing, { label: 'i', id: CX.INVESTOR });
  assert.equal(inv.status, 200);
  assert.equal(inv.body.reach, 'own');
  assert.deepEqual(inv.body.lines.map((l: any) => [l.uid, l.investor_user_id, l.amount_cents]), [[CX.LINE_INVESTOR, CX.INVESTOR, CX.AMOUNT_INVESTOR * 100]]);
  assert.equal(inv.body.total_cents, (CX.AMOUNT_INVESTOR + CX.AMOUNT_CO_INVESTOR) * 100, 'the round total is every reader’s');
  assert.equal(inv.body.events, null, 'an investor reads no closing events');
  assert.ok(!inv.text.includes(CX.LINE_CO_INVESTOR) && !inv.text.includes(String(CX.AMOUNT_CO_INVESTOR * 100)), 'no trace of the co-investor’s line');
  assert.ok(!/Corin Fixture-CoInvestor/.test(inv.text));
  assert.equal(inv.body.for_investor?.unreadable, undefined, 'the investor’s own part reads');

  const admin = await get(db, P.closing, { label: 'a', id: CX.ADMIN });
  assert.equal(admin.body.reach, 'all');
  assert.deepEqual(admin.body.lines.map((l: any) => l.uid), [CX.LINE_INVESTOR, CX.LINE_CO_INVESTOR]);
  assert.equal(admin.body.for_investor, null);
  const founder = await get(db, P.closing, { label: 'f', id: CX.FOUNDER });
  assert.equal(founder.body.reach, 'all', 'the venture’s founder reads every line');
});

test('conditions: decision-scoped (D461) — the Admin and the lead who voted read all three; no one else reads one', async () => {
  const db = seedClosingRoom();
  const seen = async (id: number) => ((await get(db, P.conditions, { label: 'x', id })).body.items as any[])
    .map((c) => [c.uid, c.status, c.deal_id]).sort((a, b) => String(a[0]).localeCompare(String(b[0])));
  const all = [[CX.COND_MET, 'met', D], [CX.COND_OPEN, 'open', D], [CX.COND_WAIVED, 'waived', D]];
  assert.deepEqual(await seen(CX.ADMIN), all);
  assert.deepEqual(await seen(CX.LEAD), all, 'the lead voted on the decision');
  for (const id of [CX.INVESTOR, CX.CO_INVESTOR, CX.UNRELATED, CX.NON_MEMBER]) assert.deepEqual(await seen(id), [], `reader ${id}`);
});

// ---------------------------------------------------------------- the transfer boundary

test('transfers: staff and the founder read every transfer; an investor reads only the ones they are party to; another deal\'s investor reads no amount', async () => {
  const db = seedClosingRoom();
  for (const id of [CX.ADMIN, CX.LEAD, CX.NON_MEMBER, CX.FOUNDER]) {
    const r = await get(db, P.transfers, { label: 'x', id });
    assert.equal(r.status, 200, `reader ${id}`);
    assert.deepEqual(r.body.items.map((t: any) => [t.uid, t.amount_cents]), [[CX.TRANSFER_UID, CX.TRANSFER_CENTS]], `reader ${id}`);
    assert.equal(r.body.scope, 'deal', `reader ${id}`);
  }
  // D6866-p3 (owner, 2026-12-10): each investor reads only the transfers recorded against their own closing line.
  const own = await get(db, P.transfers, { label: 'i', id: CX.INVESTOR });
  assert.deepEqual([own.status, own.body.items.map((t: any) => [t.uid, t.amount_cents]), own.body.scope], [200, [[CX.TRANSFER_UID, CX.TRANSFER_CENTS]], 'own']);
  const co = await get(db, P.transfers, { label: 'c', id: CX.CO_INVESTOR });
  assert.deepEqual([co.status, co.body.items, co.body.scope], [200, [], 'own'], 'the co-investor is not party to CX.INVESTOR\'s transfer');
  assert.ok(!co.text.includes(String(CX.TRANSFER_CENTS)) && !co.text.includes(CX.TRANSFER_UID));
  for (const [id, expected] of [[CX.INVESTOR, [CX.TRANSFER_UID]], [CX.CO_INVESTOR, []]] as const) {
    const wires = await get(db, '/api/deals/transfers', { label: 'w', id });
    assert.equal(wires.status, 200);
    assert.deepEqual(wires.body.items.map((t: any) => t.uid), expected, `the Wires list for ${id}`);
  }
  // A transfer recorded with no closing line names no investor: staff read it, no investor does.
  db.prepare(`INSERT INTO deal_transfers (uid, deal_id, amount_cents, phone_verified, recorded_by, recorded_at) VALUES ('cx6866-unlinked', ?, 1234500, 0, ?, '2026-11-26T10:00:00Z')`).run(CX.DEAL, CX.ADMIN);
  assert.equal((await get(db, P.transfers, { label: 'a', id: CX.ADMIN })).body.items.length, 2);
  for (const id of [CX.INVESTOR, CX.CO_INVESTOR]) assert.ok(!(await get(db, P.transfers, { label: 'n', id })).text.includes('cx6866-unlinked'), `investor ${id}`);
  const u = await get(db, P.transfers, { label: 'u', id: CX.UNRELATED });
  assert.equal(u.status, 403);
  assert.ok(!u.text.includes(String(CX.TRANSFER_CENTS)) && !u.text.includes(CX.TRANSFER_UID));
  // The cross-deal list (the Wires view) gives an investor their own deals' transfers only.
  const list = await get(db, '/api/deals/transfers', { label: 'u', id: CX.UNRELATED });
  assert.equal(list.status, 200);
  assert.deepEqual(list.body.items, []);
  assert.ok(!list.text.includes(String(CX.TRANSFER_CENTS)));
  // The gate tells the Admin a hold and its count; it carries no amount.
  const gate = await get(db, P.gate, { label: 'a', id: CX.ADMIN });
  assert.deepEqual(gate.body, { held: true, open_conditions: 1 });
});

test('transfers: only an Admin records one; every other role is refused and nothing is written or audited', async () => {
  const db = seedClosingRoom();
  const before = transferCount(db);
  const body = { amount_cents: 2468000, reference: 'CX-WIRE-0002' };
  const refusals: Record<string, [number, string]> = {};
  for (const [label, id] of [['lead', CX.LEAD], ['non-member', CX.NON_MEMBER], ['investor', CX.INVESTOR],
    ['unrelated', CX.UNRELATED], ['founder', CX.FOUNDER]] as const) {
    const r = await callAs(app, db, 'POST', P.transfers, id, body);
    refusals[label] = [r.status, r.body.error ?? r.body.detail];
  }
  assert.deepEqual(refusals, {
    'lead': [403, 'admin_records_transfers'],
    'non-member': [403, 'admin_records_transfers'],
    'investor': [403, 'Forbidden'],
    'unrelated': [403, 'Forbidden'],
    'founder': [403, 'Forbidden'],
  });
  assert.equal(transferCount(db), before);
  assert.deepEqual(transferAudits(db), []);

  // The Admin is held by the open condition: 409 with its count, nothing written.
  const held = await callAs(app, db, 'POST', P.transfers, CX.ADMIN, body);
  assert.deepEqual([held.status, held.body.error, held.body.open_conditions], [409, 'open_conditions_block_transfer', 1]);
  assert.equal(transferCount(db), before);
  assert.deepEqual(transferAudits(db), []);
});

// ---------------------------------------------------------------- the audit boundary

test('audit: a recorded transfer leaves one activity row naming the Admin', async () => {
  const db = seedClosingRoom();
  db.prepare("UPDATE ic_conditions SET status = 'met', resolved_by = ?, resolved_at = '2026-12-01 09:00:00' WHERE uid = ?").run(CX.ADMIN, CX.COND_OPEN);
  const r = await callAs(app, db, 'POST', P.transfers, CX.ADMIN, { amount_cents: 2468000, reference: 'CX-WIRE-0002' });
  assert.equal(r.status, 201, r.text);
  const audits = transferAudits(db);
  assert.equal(audits.length, 1);
  assert.deepEqual([audits[0].user_id, audits[0].entity_type, audits[0].entity_id], [CX.ADMIN, 'deal', String(D)]);
  assert.deepEqual(JSON.parse(audits[0].details).transfer_uid, r.body.item.uid);
  assert.equal(JSON.parse(audits[0].details).amount_cents, 2468000);
});

test('audit: each checklist write leaves one event with its actor; a refused write leaves none', async () => {
  const db = seedClosingRoom();
  const base = eventCount(db);
  // Refused: a partner who does not lead the round, an investor, an investor of another deal.
  const refused: Record<string, [number, string]> = {};
  for (const [label, id] of [['non-member', CX.NON_MEMBER], ['investor', CX.INVESTOR], ['unrelated', CX.UNRELATED]] as const) {
    const r = await callAs(app, db, 'PATCH', `${P.checklist}/items/${CX.ITEM_CONSENT}`, id, { state: 'done' });
    refused[label] = [r.status, r.body.code ?? r.body.detail];
  }
  assert.deepEqual(refused, {
    'non-member': [403, NOT_YOUR_ROUND.code],
    'investor': [403, 'Forbidden'],
    'unrelated': [403, 'Forbidden'],
  });
  const add = await callAs(app, db, 'POST', `${P.checklist}/items`, CX.NON_MEMBER, { label: 'Fixture: should not land' });
  assert.deepEqual([add.status, add.body.code], [403, NOT_YOUR_ROUND.code]);
  assert.equal(eventCount(db), base, 'no refused write left an event');
  assert.equal(rows(db, 'SELECT state FROM deal_closing_checklist_items WHERE uid = ?', CX.ITEM_CONSENT)[0].state, 'pending');

  // The lead ticks an item: one event, actor the lead, pending → done.
  const tick = await callAs(app, db, 'PATCH', `${P.checklist}/items/${CX.ITEM_CONSENT}`, CX.LEAD, { state: 'done' });
  assert.equal(tick.status, 200, tick.text);
  assert.equal(eventCount(db), base + 1);
  const last = () => rows(db, `SELECT e.actor_user_id, e.from_state, e.to_state, e.owner_user_id, e.due_date, i.uid AS item
                                 FROM deal_closing_checklist_events e JOIN deal_closing_checklist_items i ON i.id = e.item_id
                                ORDER BY e.id DESC LIMIT 1`)[0];
  assert.deepEqual(last(), { actor_user_id: CX.LEAD, from_state: 'pending', to_state: 'done', owner_user_id: CX.LEAD, due_date: '2026-12-01', item: CX.ITEM_CONSENT });

  // The Admin moves a due date: one event, actor the Admin, state unchanged, the new date recorded.
  const due = await callAs(app, db, 'PATCH', `${P.checklist}/items/${CX.ITEM_SAFE}`, CX.ADMIN, { due_date: '2027-01-22' });
  assert.equal(due.status, 200, due.text);
  assert.equal(eventCount(db), base + 2);
  assert.deepEqual(last(), { actor_user_id: CX.ADMIN, from_state: 'pending', to_state: 'pending', owner_user_id: null, due_date: '2027-01-22', item: CX.ITEM_SAFE });

  // The Admin adds an item: one event, its first.
  const added = await callAs(app, db, 'POST', `${P.checklist}/items`, CX.ADMIN, { label: 'Fixture: side letter filed', owner_label: 'Fixture counsel', due_date: '2027-01-25' });
  assert.equal(added.status, 201, added.text);
  assert.equal(eventCount(db), base + 3);
  const first = last();
  assert.deepEqual([first.actor_user_id, first.from_state, first.to_state, first.due_date], [CX.ADMIN, null, 'pending', '2027-01-25']);

  // The Audit tab reads them, actor named, to those it admits.
  const ev = await get(db, P.events, { label: 'lead', id: CX.LEAD });
  assert.equal(ev.body.events.length, base + 3);
  assert.deepEqual(ev.body.events.slice(-3).map((e: any) => [e.actor_user_id, e.actor_name]),
    [[CX.LEAD, 'Lumen Fixture-Lead'], [CX.ADMIN, 'Aster Fixture-Admin'], [CX.ADMIN, 'Aster Fixture-Admin']]);
});

test('audit: a closing-record write leaves one closing event naming the Admin; a refused one leaves none; only reach-all reads them', async () => {
  const db = seedClosingRoom();
  const base = closingEventCount(db);
  const route = `${P.closing}/lines/${CX.LINE_CO_INVESTOR}/route`;
  const refused: Record<string, [number, string]> = {};
  for (const [label, id] of [['lead', CX.LEAD], ['non-member', CX.NON_MEMBER], ['investor', CX.INVESTOR], ['co-investor', CX.CO_INVESTOR]] as const) {
    const r = await callAs(app, db, 'PUT', route, id, { route: 'direct' });
    refused[label] = [r.status, r.body.error];
  }
  assert.deepEqual(refused, {
    'lead': [403, 'closings_refused'], 'non-member': [403, 'closings_refused'],
    'investor': [403, 'closings_refused'], 'co-investor': [403, 'closings_refused'],
  });
  assert.equal(closingEventCount(db), base);

  const ok = await callAs(app, db, 'PUT', route, CX.ADMIN, { route: 'direct' });
  assert.equal(ok.status, 200, ok.text);
  assert.equal(closingEventCount(db), base + 1);
  const admin = await get(db, P.closing, { label: 'a', id: CX.ADMIN });
  assert.deepEqual(admin.body.events.map((e: any) => [e.event, e.actor_user_id, e.actor_name]), [
    ['opened', CX.ADMIN, 'Aster Fixture-Admin'],
    ['route_set', CX.ADMIN, 'Aster Fixture-Admin'],
    ['route_set', CX.ADMIN, 'Aster Fixture-Admin'],
  ]);
  for (const id of [CX.INVESTOR, CX.CO_INVESTOR]) {
    const r = await get(db, P.closing, { label: 'i', id });
    assert.equal(r.body.events, null, `${id} reads no closing event`);
    assert.doesNotMatch(r.text, /Aster Fixture-Admin/);
  }
});

// ---------------------------------------------------------------- a failed read is the route's error

test('a failed read answers the route’s error, never an empty list or a zero', async () => {
  // The transfer gate: unreadable conditions are 503, never "nothing holds it".
  let db = seedClosingRoom();
  db.exec('DROP TABLE ic_conditions');
  const gate = await get(db, P.gate, { label: 'a', id: CX.ADMIN });
  assert.deepEqual([gate.status, gate.body.error, gate.body.held], [503, 'transfer_gate_unreadable', undefined]);
  // …and the record refuses rather than letting the transfer through.
  const before = transferCount(db);
  const post = await callAs(app, db, 'POST', P.transfers, CX.ADMIN, { amount_cents: 1000 });
  assert.deepEqual([post.status, post.body.error], [503, 'transfer_gate_unreadable']);
  assert.equal(transferCount(db), before);
  assert.deepEqual(transferAudits(db), []);
  // Conditions: the list is a 500, never `{ items: [] }`.
  const cond = await get(db, P.conditions, { label: 'a', id: CX.ADMIN });
  assert.equal(cond.status, 500);
  assert.equal(cond.body.items, undefined);

  // The closing record: 503 closings_unreadable, never an empty room.
  db = seedClosingRoom();
  db.exec('DROP TABLE closing_lines');
  const closing = await get(db, P.closing, { label: 'a', id: CX.ADMIN });
  assert.deepEqual([closing.status, closing.body.error], [503, 'closings_unreadable']);
  assert.equal(closing.body.lines, undefined);

  // The Audit history and the transfers: a server error, never `[]`.
  db = seedClosingRoom();
  db.exec('DROP TABLE deal_closing_checklist_events');
  const ev = await get(db, P.events, { label: 'a', id: CX.ADMIN });
  assert.equal(ev.status, 500);
  assert.equal(ev.body.events, undefined);
  db = seedClosingRoom();
  db.exec('DROP TABLE deal_transfers');
  const tr = await get(db, P.transfers, { label: 'a', id: CX.ADMIN });
  assert.equal(tr.status, 500);
  assert.equal(tr.body.items, undefined);
});

// ---------------------------------------------------------------- the fixture itself

test('the fixture: one room, synthetic people on .invalid addresses, the seed the workspace reads', () => {
  const db = seedClosingRoom();
  const emails = rows(db, 'SELECT email FROM users').map((r) => String(r.email));
  assert.ok(emails.length >= 7 && emails.every((e) => e.endsWith('@closing-6866.invalid')));
  assert.equal(count(db, 'SELECT COUNT(*) AS n FROM closings'), 1);
  assert.deepEqual(rows(db, 'SELECT status FROM esign_envelopes ORDER BY id').map((r) => r.status), ['completed', 'sent']);
  assert.ok(rows(db, 'SELECT owner_user_id, owner_label, due_date FROM deal_closing_checklist_items')
    .every((r) => (r.owner_user_id != null || r.owner_label != null) && r.due_date != null), 'every item has an owner and a due date');
  assert.deepEqual(rows(db, 'SELECT status FROM ic_conditions ORDER BY id').map((r) => r.status), ['open', 'met', 'waived']);
  assert.equal(rows(db, 'SELECT lead_partner_id FROM deals WHERE id = ?', D)[0].lead_partner_id, CX.LEAD);
});

test('the fixture: the rail opt-in (#5918) adds the rail tables and two balances, and the default room has neither', () => {
  const tables = (d: ReturnType<typeof seedClosingRoom>) =>
    new Set(rows(d, "SELECT name FROM sqlite_master WHERE type = 'table'").map((r) => r.name));
  const plain = seedClosingRoom();
  assert.equal(tables(plain).has('ai_rail_proposals'), false, 'the default room carries no rail table');
  const rail = seedClosingRoom({ rail: true });
  assert.ok(tables(rail).has('ai_rail_proposals'), 'the opt-in adds the proposals table');
  assert.deepEqual(rows(rail, 'SELECT user_id FROM ai_topup_accounts ORDER BY user_id').map((r) => r.user_id),
    [CX.ADMIN, CX.LEAD].sort((a, b) => a - b), 'only the admin and the lead hold a balance');
  plain.close(); rail.close();
});
