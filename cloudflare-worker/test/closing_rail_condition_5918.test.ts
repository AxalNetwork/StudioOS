/**
 * D5918 (#5918) — Eadwyn's condition-evidence note on Deals › Closing. The owner chose on 10 December that a kept
 * note stays on the rail, like the paper summary: `ic_conditions` is never written, and met or waived stays the
 * member's decision. Through the router over the migrated schema; only the model and its quote are injected.
 *
 *   N1  one draft per condition from the condition and this deal's checklist; it writes nothing else, and the rail's
 *       own keep keeps it without touching the condition
 *   N2  scope: a condition on another deal is not found and runs no model; a missing condition uid is refused; an
 *       investor or a partner on someone else's round is refused
 *   N3  an empty or over-long reply is dropped; a condition that changes while the model runs proposes nothing;
 *       a second run supersedes the first
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/closing_rail_condition_5918.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { decideRail, getRail } from '../src/services/railProposals.ts';
import { CONDITION_OPTION } from '../src/services/closingRail.ts';
import { ADMIN, LEAD, OTHER_PARTNER, INVESTOR, DEAL, world } from './_closing_rail_world_5918.ts';

const NOTE = '[Synthetic] KYC on all investors is blocked on the checklist.';
const cond = (w: ReturnType<typeof world>) => ({ ...(w.db.prepare("SELECT body, status, resolved_at, resolved_by FROM ic_conditions WHERE uid = 'cond-81'").get() as any) });

test('N1 · one draft per condition from this deal\'s records; it writes nothing, and keeping it leaves the condition untouched', async () => {
  const w = world(() => ({ text: NOTE }));
  try {
    const before = cond(w);
    const r = await w.call(LEAD, '/run', { option: CONDITION_OPTION, deal_id: DEAL, condition_uid: 'cond-81' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(r.body.proposals.map((p: any) => [p.condition_uid, p.text]), [['cond-81', NOTE]]);
    const sent = JSON.stringify(w.seen[0].messages);
    assert.match(sent, /KYC complete for every investor/);
    assert.match(sent, /KYC on all investors.*blocked/);
    assert.doesNotMatch(sent, /OTHER DEAL|@example/, 'no other deal, no email addresses');
    assert.match(w.seen[0].messages[0].content, /Do not say the condition is met or waived/);
    assert.equal(w.seen[0].rail.record, 'ic-condition:cond-81');
    const p = await getRail(w.env, LEAD, r.body.proposals[0].uid);
    assert.deepEqual([p?.status, p?.kind, p?.rail_option, p?.record_ref], ['proposed', 'draft', CONDITION_OPTION, 'ic-condition:cond-81']);
    const wrongRoute = await w.call(LEAD, `/closing/proposals/${p!.uid}`, { decision: 'accept' });
    assert.deepEqual([wrongRoute.status, wrongRoute.body.code], [404, 'proposal_not_found'], 'the owner/due keep route takes no condition note');
    assert.equal((await decideRail(w.env, LEAD, p!.uid, 'accept'))?.status, 'accepted', 'kept on the rail');
    assert.deepEqual(cond(w), before, 'the condition text, status and resolution are untouched');
    assert.deepEqual([w.n('SELECT COUNT(*) AS n FROM deal_notes'), w.n('SELECT COUNT(*) AS n FROM deal_closing_checklist_events')], [0, 0]);
  } finally { w.db.close(); }
});

test('N2 · another deal\'s condition is not found; a missing uid is refused; only the round\'s writers run it', async () => {
  const w = world(() => ({ text: NOTE }));
  try {
    const other = await w.call(ADMIN, '/run', { option: CONDITION_OPTION, deal_id: DEAL, condition_uid: 'cond-82' });
    assert.deepEqual([other.status, other.body.code], [404, 'closing_condition_not_found']);
    const missing = await w.call(ADMIN, '/run', { option: CONDITION_OPTION, deal_id: DEAL });
    assert.deepEqual([missing.status, missing.body.code], [400, 'closing_input_invalid']);
    for (const who of [INVESTOR, OTHER_PARTNER]) {
      const r = await w.call(who, '/run', { option: CONDITION_OPTION, deal_id: DEAL, condition_uid: 'cond-81' });
      assert.ok(r.status === 403, `user ${who}: ${r.status} ${JSON.stringify(r.body)}`);
    }
    assert.equal(w.seen.length, 0, 'no model run for a refused or out-of-scope request');
    assert.equal(w.n('SELECT COUNT(*) AS n FROM ai_rail_proposals'), 0);
  } finally { w.db.close(); }
});

test('N3 · empty or over-long replies are dropped; a condition that moves mid-run proposes nothing; a rerun supersedes', async () => {
  let reply: unknown = { text: '   ' };
  let hook = () => {};
  const w = world(() => reply, () => hook());
  try {
    const body = { option: CONDITION_OPTION, deal_id: DEAL, condition_uid: 'cond-81' };
    for (const bad of [{ text: '   ' }, { text: 'x'.repeat(2001) }, { nope: 1 }]) {
      reply = bad;
      const r = await w.call(LEAD, '/run', body);
      assert.deepEqual([r.body.proposals.length, r.body.dropped?.[0]?.why], [0, 'invalid_draft'], JSON.stringify(bad).slice(0, 40));
    }
    reply = { text: NOTE };
    hook = () => { w.db.exec("UPDATE ic_conditions SET status = 'met' WHERE uid = 'cond-81'"); };
    const moved = await w.call(LEAD, '/run', body);
    assert.deepEqual([moved.body.proposals.length, moved.body.dropped?.[0]?.why], [0, 'record_changed']);
    hook = () => {};
    const first = await w.call(LEAD, '/run', body);
    const second = await w.call(LEAD, '/run', body);
    assert.equal((await getRail(w.env, LEAD, first.body.proposals[0].uid))?.status, 'withdrawn');
    assert.equal((await getRail(w.env, LEAD, second.body.proposals[0].uid))?.status, 'proposed');
  } finally { w.db.close(); }
});
