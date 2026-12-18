/**
 * D5918 (#5918, the Deals › Closing slice) — the decision matrices for Eadwyn's owner/due proposals, through the
 * router over the migrated schema, with the room in `_closing_rail_world_5918.ts`. Synthetic people only.
 *
 *   M1  keep/discard by state: every decision (accept, edit, discard) against every state a proposal can be in when
 *       it is decided — fresh, stale on each basis field, its item removed, already accepted, already discarded,
 *       superseded by a rerun — gives one answer, one proposal status and one count of item writes and events
 *   M2  concurrency: two keeps, a keep and a discard, two items at once, and writes that land between the route's
 *       read and its guarded batch (a workspace edit, a discard, a rerun) — never two events, never a half write
 *   M3  workspace consistency: after every decision the item row, its latest event, the proposal's decided payload,
 *       the response and the workspace's own reads (`GET /api/deals/:id/closing-checklist` and `…/events`) agree
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/closing_rail_matrix_5918.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { decideRail, getRail } from '../src/services/railProposals.ts';
import { OWNER_DUE_OPTION, PAPER_OPTION } from '../src/services/closingRail.ts';
import { ADMIN, LEAD, DEAL, world, ownerDue, proposed } from './_closing_rail_world_5918.ts';

type W = ReturnType<typeof world>;
const BASIS = { owner_user_id: null, owner_label: null, due_date: null };
const PROPOSED = { owner_user_id: LEAD, owner_label: null, due_date: '2026-12-18' };
const EDITED = { owner_user_id: null, owner_label: '[Outside counsel]', due_date: '2026-12-22' };
const events = (w: W) => w.n('SELECT COUNT(*) AS n FROM deal_closing_checklist_events');
const status = async (w: W, uid: string) => (await getRail(w.env, LEAD, uid))?.status;
const decide = (w: W, uid: string, decision: string) =>
  w.call(LEAD, `/closing/proposals/${uid}`, decision === 'edit' ? { decision, edited: EDITED } : { decision });

/** Each state a proposal can be in when someone decides it, and how to reach it from a fresh proposal on it-11. */
const STATES: Record<string, (w: W, uid: string) => Promise<void> | void> = {
  fresh: () => {},
  'stale owner': (w) => { w.db.exec(`UPDATE deal_closing_checklist_items SET owner_user_id = ${ADMIN} WHERE uid = 'it-11'`); },
  'stale label': (w) => { w.db.exec("UPDATE deal_closing_checklist_items SET owner_label = '[Counsel]' WHERE uid = 'it-11'"); },
  'stale due': (w) => { w.db.exec("UPDATE deal_closing_checklist_items SET due_date = '2026-12-30' WHERE uid = 'it-11'"); },
  'item removed': (w) => { w.db.exec("DELETE FROM deal_closing_checklist_items WHERE uid = 'it-11'"); },
  'already accepted': async (w, uid) => { assert.equal((await decide(w, uid, 'accept')).status, 200); },
  'already discarded': async (w, uid) => { assert.equal((await decide(w, uid, 'discard')).status, 200); },
  superseded: async (w) => { assert.equal((await w.call(LEAD, '/run', { option: OWNER_DUE_OPTION, deal_id: DEAL, item_uid: 'it-11' })).status, 200); },
};

/** [state, decision] → [HTTP status, code or proposal status, item writes, new events]. */
const EXPECT: Record<string, Record<string, [number, string, boolean, number]>> = {
  fresh: { accept: [200, 'accepted', true, 1], edit: [200, 'edited', true, 1], discard: [200, 'discarded', false, 0] },
  'stale owner': { accept: [409, 'closing_proposal_stale', false, 0], edit: [409, 'closing_proposal_stale', false, 0], discard: [200, 'discarded', false, 0] },
  'stale label': { accept: [409, 'closing_proposal_stale', false, 0], edit: [409, 'closing_proposal_stale', false, 0], discard: [200, 'discarded', false, 0] },
  'stale due': { accept: [409, 'closing_proposal_stale', false, 0], edit: [409, 'closing_proposal_stale', false, 0], discard: [200, 'discarded', false, 0] },
  'item removed': { accept: [404, 'closing_item_not_found', false, 0], edit: [404, 'closing_item_not_found', false, 0], discard: [200, 'discarded', false, 0] },
  'already accepted': { accept: [409, 'proposal_decided', false, 0], edit: [409, 'proposal_decided', false, 0], discard: [409, 'proposal_decided', false, 0] },
  'already discarded': { accept: [409, 'proposal_decided', false, 0], edit: [409, 'proposal_decided', false, 0], discard: [409, 'proposal_decided', false, 0] },
  superseded: { accept: [409, 'proposal_decided', false, 0], edit: [409, 'proposal_decided', false, 0], discard: [409, 'proposal_decided', false, 0] },
};

test('M1 · keep/discard matrix: every decision against every proposal state gives one answer and one write count', async () => {
  const seen: string[] = [];
  for (const [state, reach] of Object.entries(STATES)) {
    for (const decision of ['accept', 'edit', 'discard']) {
      const w = world(() => ownerDue());
      try {
        const uid = await proposed(w);
        await reach(w, uid);
        const before = { item: w.item('it-11'), events: events(w), status: await status(w, uid) };
        const r = await decide(w, uid, decision);
        const [code, label, writes, added] = EXPECT[state][decision];
        const tag = `${state} × ${decision}`;
        assert.equal(r.status, code, `${tag}: ${JSON.stringify(r.body)}`);
        if (code === 200) assert.equal(await status(w, uid), label, `${tag}: proposal status`);
        else {
          assert.equal(r.body.code, label, `${tag}: refusal code`);
          assert.equal(await status(w, uid), before.status, `${tag}: a refusal leaves the proposal as it was`);
        }
        assert.equal(events(w) - before.events, added, `${tag}: events written`);
        if (writes) assert.deepEqual(w.item('it-11'), decision === 'edit' ? EDITED : PROPOSED, `${tag}: the item holds the kept values`);
        else assert.deepEqual(w.item('it-11'), before.item, `${tag}: the item is unchanged`);
        seen.push(tag);
      } finally { w.db.close(); }
    }
  }
  assert.equal(seen.length, Object.keys(STATES).length * 3);
});

test('M1 · the paper summary is never decided through the owner/due route, whatever the decision', async () => {
  const w = world(() => ({ text: '[Synthetic summary]' }));
  try {
    const run = await w.call(ADMIN, '/run', { option: PAPER_OPTION, deal_id: DEAL });
    const uid = run.body.proposals[0].uid;
    for (const decision of ['accept', 'edit', 'discard']) {
      const r = await w.call(ADMIN, `/closing/proposals/${uid}`, { decision, edited: EDITED });
      assert.deepEqual([r.status, r.body.code], [404, 'proposal_not_found'], decision);
    }
    assert.equal((await getRail(w.env, ADMIN, uid))?.status, 'proposed');
    assert.equal(events(w), 0);
  } finally { w.db.close(); }
});

test('M2 · two keeps of one proposal at once: one is kept, the other is told it was decided, one event', async () => {
  for (const pair of [['accept', 'accept'], ['accept', 'edit'], ['edit', 'edit']]) {
    const w = world(() => ownerDue());
    try {
      const uid = await proposed(w);
      const out = await Promise.all(pair.map((d) => decide(w, uid, d)));
      const codes = out.map((r) => r.status).sort();
      assert.deepEqual(codes, [200, 409], `${pair}: ${JSON.stringify(out.map((r) => r.body))}`);
      assert.equal(out.find((r) => r.status === 409)!.body.code, 'proposal_decided', `${pair}`);
      assert.equal(events(w), 1, `${pair}: exactly one event`);
      const won = out.find((r) => r.status === 200)!.body.proposal.status;
      assert.deepEqual(w.item('it-11'), won === 'edited' ? EDITED : PROPOSED, `${pair}: the winner's values`);
    } finally { w.db.close(); }
  }
});

test('M2 · a keep and a discard at once: whichever wins, the item, the events and the proposal agree', async () => {
  for (const order of [['accept', 'discard'], ['discard', 'accept']]) {
    const w = world(() => ownerDue());
    try {
      const uid = await proposed(w);
      const out = await Promise.all(order.map((d) => decide(w, uid, d)));
      assert.equal(out.filter((r) => r.status === 200).length, 1, `${order}: one decision wins: ${JSON.stringify(out.map((r) => r.body))}`);
      const final = await status(w, uid);
      if (final === 'accepted') assert.deepEqual([w.item('it-11'), events(w)], [PROPOSED, 1], `${order}`);
      else assert.deepEqual([final, w.item('it-11'), events(w)], ['discarded', BASIS, 0], `${order}`);
    } finally { w.db.close(); }
  }
});

test('M2 · keeps of two items at once both land, each with its own event', async () => {
  const w = world(() => ownerDue());
  try {
    const a = await proposed(w, LEAD, 'it-11');
    const b = await proposed(w, LEAD, 'it-12');
    const out = await Promise.all([decide(w, a, 'accept'), decide(w, b, 'edit')]);
    assert.deepEqual(out.map((r) => r.status), [200, 200], JSON.stringify(out.map((r) => r.body)));
    assert.deepEqual([w.item('it-11'), w.item('it-12'), events(w)], [PROPOSED, EDITED, 2]);
  } finally { w.db.close(); }
});

/** A write committed after the route read the item and the proposal, and before its guarded batch runs. */
const BETWEEN: Record<string, [string, string, string]> = {
  'a workspace edit of the due date': ["UPDATE deal_closing_checklist_items SET due_date = '2026-12-30' WHERE uid = 'it-11'", 'closing_proposal_stale', 'proposed'],
  'a workspace edit of the owner': [`UPDATE deal_closing_checklist_items SET owner_user_id = ${ADMIN} WHERE uid = 'it-11'`, 'closing_proposal_stale', 'proposed'],
  'a discard in another tab': ["UPDATE ai_rail_proposals SET status = 'discarded' WHERE rail_option = 'closing:owner-due'", 'proposal_decided', 'discarded'],
  'a rerun superseding it': ["UPDATE ai_rail_proposals SET status = 'withdrawn' WHERE rail_option = 'closing:owner-due'", 'proposal_decided', 'withdrawn'],
};

test('M2 · a write landing between the read and the guarded batch: nothing half-written, and the right refusal', async () => {
  for (const [what, [sql, code, left]] of Object.entries(BETWEEN)) {
    for (const decision of ['accept', 'edit']) {
      let armed = false;
      const w = world(() => ownerDue(), () => {}, { batch: (db) => { if (armed) { armed = false; db.exec(sql); } } });
      try {
        const uid = await proposed(w);
        const item = w.item('it-11');
        armed = true;
        const r = await decide(w, uid, decision);
        assert.deepEqual([r.status, r.body.code], [409, code], `${what} × ${decision}: ${JSON.stringify(r.body)}`);
        assert.equal(armed, false, `${what}: the write did land inside the window`);
        assert.equal(events(w), 0, `${what} × ${decision}: no event`);
        assert.equal(await status(w, uid), left, `${what} × ${decision}: the proposal is as the other writer left it`);
        const now = w.item('it-11');
        assert.notDeepEqual(now, decision === 'edit' ? EDITED : PROPOSED, `${what} × ${decision}: the kept values were not written`);
        if (code === 'proposal_decided') assert.deepEqual(now, item, `${what}: the item is untouched`);
        const row = w.db.prepare('SELECT decided_payload_json AS p FROM ai_rail_proposals WHERE uid = ?').get(uid) as any;
        assert.equal(row.p, null, `${what} × ${decision}: no decided payload was stored`);
      } finally { w.db.close(); }
    }
  }
});

test('M3 · after each decision the item, its event, the proposal, the response and the workspace reads agree', async () => {
  for (const [decision, state] of [['accept', 'fresh'], ['edit', 'fresh'], ['discard', 'fresh'], ['accept', 'stale due']] as const) {
    const w = world(() => ownerDue(), () => {}, { deals: true });
    try {
      const uid = await proposed(w);
      await STATES[state](w, uid);
      const r = await decide(w, uid, decision);
      const item = w.item('it-11');
      const proposal = await getRail(w.env, LEAD, uid);
      const list = await w.req(LEAD, 'GET', `/api/deals/${DEAL}/closing-checklist`);
      assert.equal(list.status, 200, list.text);
      const log = await w.req(ADMIN, 'GET', `/api/deals/${DEAL}/closing-checklist/events`);
      assert.equal(log.status, 200, log.text);
      const rows: any[] = (log.body.events ?? log.body.items ?? log.body.rows ?? []);
      const tag = `${decision} (${state})`;
      if (r.status === 200 && decision !== 'discard') {
        const kept = decision === 'edit' ? EDITED : PROPOSED;
        assert.deepEqual(item, kept, `${tag}: item`);
        assert.deepEqual({ owner_user_id: r.body.item.owner_user_id, owner_label: r.body.item.owner_label, due_date: r.body.item.due_date }, kept, `${tag}: response`);
        const decided = proposal?.decided_payload as any;
        assert.deepEqual({ owner_user_id: decided.owner_user_id, owner_label: decided.owner_label, due_date: decided.due_date }, kept, `${tag}: decided payload`);
        const ev = w.db.prepare("SELECT e.actor_user_id, e.owner_user_id, e.owner_label, e.due_date FROM deal_closing_checklist_events e JOIN deal_closing_checklist_items i ON i.id = e.item_id WHERE i.uid = 'it-11' ORDER BY e.id DESC LIMIT 1").get() as any;
        assert.deepEqual({ ...ev }, { actor_user_id: LEAD, ...kept }, `${tag}: the latest event`);
        const shownKept = (list.body?.checklist?.items ?? []).find((i: any) => i.uid === 'it-11');
        assert.deepEqual({ owner_user_id: shownKept?.owner_user_id, owner_label: shownKept?.owner_label, due_date: shownKept?.due_date }, kept, `${tag}: the workspace checklist read`);
        assert.equal(rows.filter((e) => e.item_uid === 'it-11' && e.due_date === kept.due_date && e.actor_user_id === LEAD).length, 1, `${tag}: the audit tab shows the keep once`);
      } else {
        assert.equal(events(w), 0, `${tag}: no event`);
        assert.equal(rows.length, 0, `${tag}: the audit tab is empty`);
        // Read the item's own fields, not the whole response: the checklist's applied_at is today's
        // clock, so a date pattern over the JSON failed on the day it named (2026-12-18).
        const shown = (list.body?.checklist?.items ?? []).find((i: any) => i.uid === 'it-11');
        assert.ok(shown, `${tag}: the workspace checklist lists it-11`);
        const fields = { owner_user_id: shown.owner_user_id, owner_label: shown.owner_label, due_date: shown.due_date };
        assert.notDeepEqual(fields, PROPOSED, `${tag}: the workspace never shows the proposed values`);
        assert.notDeepEqual(fields, EDITED, `${tag}: the workspace never shows the edited values`);
        assert.ok(![PROPOSED.due_date, EDITED.due_date].includes(shown.due_date), `${tag}: the workspace never shows a proposed due date`);
        assert.equal((proposal as any)?.decided_payload ?? null, null, `${tag}: no decided payload`);
      }
    } finally { w.db.close(); }
  }
});

test('M4 · older proposals: a rerun supersedes the open one, an older one cannot be kept, and the latest keeps after a reload', async () => {
  let due = '2026-12-18';
  const w = world(() => ({ owner_user_id: LEAD, owner_label: null, due_date: due, reason: '[synthetic]' }));
  try {
    const older = await proposed(w);
    due = '2026-12-19';
    const newer = await proposed(w);
    assert.deepEqual([await status(w, older), await status(w, newer)], ['withdrawn', 'proposed'], 'one open proposal per item');
    for (const d of ['accept', 'edit', 'discard']) {
      assert.deepEqual([(await decide(w, older, d)).body.code], ['proposal_decided'], `the older proposal cannot be ${d}ed`);
    }
    // A reload: the store is read again from the database, as a fresh request would.
    const reread = await getRail(w.env, LEAD, newer);
    assert.deepEqual([reread?.status, (reread?.payload as any)?.due_date, (reread?.payload as any)?.item_uid], ['proposed', '2026-12-19', 'it-11']);
    assert.equal((await decide(w, newer, 'accept')).status, 200);
    assert.deepEqual(w.item('it-11'), { owner_user_id: LEAD, owner_label: null, due_date: '2026-12-19' }, 'the latest proposal, not the older one');
    assert.equal(events(w), 1);
  } finally { w.db.close(); }
});

test('M4 · duplicate submissions: the same run twice leaves one open proposal; the same keep twice writes once', async () => {
  const w = world(() => ownerDue());
  try {
    const [a, b] = await Promise.all([proposed(w), proposed(w)]);
    const open = (w.db.prepare("SELECT uid FROM ai_rail_proposals WHERE rail_option = 'closing:owner-due' AND status = 'proposed'").all() as any[]).map((r) => r.uid);
    assert.equal(open.length, 1, `one open proposal after two runs (${a}, ${b})`);
    const uid = open[0];
    assert.equal((await decide(w, uid, 'accept')).status, 200);
    const again = await decide(w, uid, 'accept');
    assert.deepEqual([again.status, again.body.code], [409, 'proposal_decided']);
    assert.equal(events(w), 1);
  } finally { w.db.close(); }
});

test('M4 · a kept paper summary is retained on the rail (D5918 option B): a rerun and a reload leave it kept, and no note is written', async () => {
  let text = '[Synthetic summary one]';
  const w = world(() => ({ text }));
  try {
    const first = await w.call(ADMIN, '/run', { option: PAPER_OPTION, deal_id: DEAL });
    const uid = first.body.proposals[0].uid;
    assert.equal((await decideRail(w.env, ADMIN, uid, 'accept'))?.status, 'accepted');
    text = '[Synthetic summary two]';
    const second = await w.call(ADMIN, '/run', { option: PAPER_OPTION, deal_id: DEAL });
    assert.equal(second.status, 200);
    const kept = await getRail(w.env, ADMIN, uid);
    assert.equal(kept?.status, 'accepted', 'a later run does not undo a kept summary');
    assert.match(JSON.stringify(kept), /Synthetic summary one/, 'its text is retained');
    assert.equal((await getRail(w.env, ADMIN, second.body.proposals[0].uid))?.status, 'proposed', 'the new summary is its own draft');
    assert.equal(w.n('SELECT COUNT(*) AS n FROM deal_notes'), 0, 'deal_notes, the investor firm\'s own, is never written');
  } finally { w.db.close(); }
});

test('M5 · a keep touches only its own item, and dates stay calendar dates (no timezone) end to end', async () => {
  const w = world(() => ownerDue(LEAD, '2026-12-31'));
  try {
    const others = () => w.db.prepare("SELECT uid, owner_user_id, owner_label, due_date, state FROM deal_closing_checklist_items WHERE uid <> 'it-11' ORDER BY uid").all().map((r: any) => ({ ...r }));
    const before = others();
    const uid = await proposed(w);
    const r = await decide(w, uid, 'accept');
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(others(), before, 'it-12 on this deal and it-21 on another deal are unchanged');
    assert.equal(r.body.item.due_date, '2026-12-31', 'the response carries the calendar date as proposed');
    assert.match(String(w.item('it-11').due_date), /^\d{4}-\d{2}-\d{2}$/, 'stored as YYYY-MM-DD, with no time or offset');
    const ev = w.db.prepare("SELECT due_date, at FROM deal_closing_checklist_events ORDER BY id DESC LIMIT 1").get() as any;
    assert.equal(ev.due_date, '2026-12-31');
    assert.ok(!Number.isNaN(Date.parse(ev.at)) && /Z$/.test(ev.at), 'the event time is an ISO instant in UTC');
    // An edit with a time or an offset is refused, as the item PATCH refuses it.
    const uid2 = await proposed(w, LEAD, 'it-12');
    for (const due_date of ['2026-12-31T00:00:00Z', '2026-12-31+02:00', '31/12/2026']) {
      const e = await w.call(LEAD, `/closing/proposals/${uid2}`, { decision: 'edit', edited: { owner_user_id: LEAD, due_date } });
      assert.deepEqual([e.status, e.body.code], [400, 'checklist_due_date_invalid'], due_date);
    }
  } finally { w.db.close(); }
});
