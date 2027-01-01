/**
 * D5043 (#5043) — HQ Team can finish a move whose destination invitation did not land.
 *
 *   - a partial move keeps its result on screen: source and destination, the records note and
 *     Retry invitation, and never the Move control again for that account;
 *   - Retry invitation sends the operation id and nothing else;
 *   - after a retry, "invitation created", "email sent" and "email not sent" are separate lines,
 *     with the manual next step (and the link) when the mail did not leave, and nothing claims the
 *     person was contacted;
 *   - a refresh finds the move again, from HQ's record (`GET /api/admin/account-moves`), and a
 *     failed read of that record says so.
 *
 * The components are mounted over stubbed clients; no network. Run:
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/hq_team_move_recovery_5043.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import { mountForm } from './_form_d695.mjs';
import { api } from '../src/lib/api.js';
import { hqAccountMovesApi } from '../src/lib/api/hqAccountMoves.js';
import OpenAccountMoves, { MoveOutcome } from '../src/pages/hq/AccountMoveRecovery.jsx';
import { MoveHit } from '../src/pages/hq/HqTeamTable.jsx';
import { applyRetryError, invitationLines, moveView } from '../src/pages/hq/accountMoveModel.js';

const h = React.createElement;
const UID = 'mvop_0123456789abcdef0123';

const item = (over = {}) => ({
  uid: UID, from: 'fr', to: 'dach', branch_user_id: 51,
  target: { name: 'Remy Blanc', email: 'remy@fr.example', role: 'founder' },
  status: 'invite_failed', state: 'invitation_failed', moved_out: true, attempts: 1,
  last_error_code: 'destination_unreachable',
  last_error: 'The account was closed on fr and the invitation on dach did not land: the branch could not be reached.',
  invitation: null, updated_at: '2026-11-09 12:00:00',
  records_note: 'Projects, deals and documents stay with fr and are readable by HQ. This is a re-invite, not a record migration.',
  ...over,
});
const landed = (invited) => ({
  operation: item({ status: 'invited', state: invited.email_sent ? 'invitation_sent' : 'invitation_not_sent', last_error_code: null, last_error: null,
    invitation: { uid: 'inv_1', stored: true, email_sent: invited.email_sent, email_reason: invited.reason || null } }),
  retried: true,
  invited: { ok: true, stored: true, uid: 'inv_1', ...invited },
});
const buttons = (page) => page.nodes().filter((n) => n.tagName === 'BUTTON').map((n) => n.textContent?.trim() || '').concat(
  page.nodes().filter((n) => n.tagName === 'BUTTON').map((n) => (n.childNodes || []).map((c) => c.textContent || '').join('').trim()),
);
// A claim that the person WAS reached. "nobody has been told" is the honest opposite, and allowed.
const NEVER_TOLD = /\b(?:was|were) (?:contacted|told|notified)\b|(?<!nobody )\bha(?:s|ve) been (?:contacted|told|notified)\b/i;

/* ------------------------------------------------------------------ *
 * The model                                                           *
 * ------------------------------------------------------------------ */

test('stored, sent and not sent are three lines, and none claims the person was contacted', () => {
  const view = moveView(item());
  assert.deepEqual(invitationLines(view).map((l) => l.state), ['not_created']);

  const sent = moveView(landed({ email_sent: true }).operation);
  assert.deepEqual(invitationLines(sent).map((l) => l.state), ['created', 'sent']);

  const notSent = { ...moveView(item()), invitation: { stored: true, email_sent: false, reason: 'This branch has no mail sender configured.', link: 'https://dach.axal.vc/join/invt_abc' } };
  const lines = invitationLines(notSent);
  assert.deepEqual(lines.map((l) => l.state), ['created', 'not_sent', 'manual']);
  assert.equal(lines[2].link, 'https://dach.axal.vc/join/invt_abc');
  assert.match(lines[2].text, /pass this invitation link to remy@fr\.example yourself/);

  const unreported = { ...moveView(item()), invitation: { stored: true, email_sent: null } };
  assert.deepEqual(invitationLines(unreported).map((l) => l.state), ['created', 'not_reported', 'manual']);

  for (const v of [sent, notSent, unreported]) {
    for (const l of invitationLines(v)) assert.doesNotMatch(l.text, NEVER_TOLD, l.text);
  }
});

test('a move answer and an open-moves item read the same; a retry that got no answer is unknown, not refused', () => {
  const fromMove = moveView({
    from: 'fr', to: 'dach', moved_out: true, target: item().target,
    invited: { ok: false, code: 'destination_unreachable', reason: 'did not land' },
    operation: { uid: UID, recoverable: true }, records_note: item().records_note,
  });
  const fromList = moveView(item());
  for (const k of ['uid', 'from', 'to', 'who', 'email', 'recoverable', 'invitation', 'recordsNote']) {
    assert.deepEqual(fromMove[k], fromList[k], k);
  }
  const unknown = applyRetryError(fromList, new TypeError('Failed to fetch'));
  assert.equal(unknown.unknown, true);
  assert.match(unknown.failure.message, /not known/);
});

/* ------------------------------------------------------------------ *
 * The list a refresh reads                                            *
 * ------------------------------------------------------------------ */

/** Presses the button with this test id and waits for what it started. */
async function press(page, id) {
  const node = page.by(id);
  assert.ok(node, `${id} is not drawn`);
  await act(async () => { await page.props(node).onClick(); });
  await page.flush();
}

test('a refresh finds the partial move: both branches, the records note, Retry invitation, and no Move', async () => {
  hqAccountMovesApi.open = async () => ({ items: [item()] });
  const page = await mountForm(h(OpenAccountMoves, {}));
  await page.flush();
  const text = page.text();
  assert.match(text, /Moves to finish/);
  assert.match(text, /Remy Blanc: fr → dach/);
  assert.match(text, /Closed on fr/);
  assert.match(text, /stay with fr/);
  assert.match(text, /did not land/);
  assert.ok(page.by('hq-team-move-retry'), 'Retry invitation is not offered');
  assert.ok(!buttons(page).some((b) => /^Move/.test(b)), 'the normal Move control is drawn for a move that already closed the account');
  await page.unmount();
});

test('Retry invitation sends the operation id alone, then says created and not sent apart, with the link', async () => {
  hqAccountMovesApi.open = async () => ({ items: [item()] });
  const calls = [];
  hqAccountMovesApi.retryInvitation = async (...args) => {
    calls.push(args);
    return landed({ email_sent: false, reason: 'This branch has no mail sender configured, so the invitation exists and nobody has been told about it.', invite_link: 'https://dach.axal.vc/join/invt_abc' });
  };
  const page = await mountForm(h(OpenAccountMoves, {}));
  await page.flush();
  // D8678 (HTM07B): Retry invitation first says what it needs and what it does; only its own button sends.
  await press(page, 'hq-team-move-retry');
  assert.deepEqual(calls, [], 'opening the explanation sent the retry');
  assert.match(page.text(), /Before you confirm/);
  assert.match(page.text(), /HQ recorded that fr closed the account/);
  assert.match(page.text(), /A retry cannot create a second/);
  await press(page, 'hq-team-move-retry-send');
  assert.deepEqual(calls, [[UID]], 'the retry sent more than the operation id');
  const text = page.text();
  assert.match(text, /Invitation created on dach/);
  assert.match(text, /Email not sent/);
  assert.match(text, /pass this invitation link/);
  assert.ok(page.by('hq-team-move-link'), 'the link the destination handed over is not shown');
  assert.match(text, /https:\/\/dach\.axal\.vc\/join\/invt_abc/);
  assert.doesNotMatch(text, NEVER_TOLD);
  assert.ok(!page.by('hq-team-move-retry'), 'Retry invitation is still offered after the invitation landed');
  await page.unmount();
});

test('a refused retry keeps the card, says the destination\'s reason and leaves Retry invitation', async () => {
  hqAccountMovesApi.open = async () => ({ items: [item()] });
  hqAccountMovesApi.retryInvitation = async () => {
    const e = new Error('dach already has an active account for this person, so no invitation was created.');
    e.status = 409;
    e.code = 'destination_active';
    e.data = { error: 'destination_active', message: e.message, operation: item({ last_error_code: 'destination_active', last_error: e.message }) };
    throw e;
  };
  const page = await mountForm(h(OpenAccountMoves, {}));
  await page.flush();
  await press(page, 'hq-team-move-retry');
  await press(page, 'hq-team-move-retry-send');
  assert.equal(page.props(page.by('hq-team-move-failure'))['data-code'], 'destination_active');
  assert.match(page.text(), /already has an active account/);
  assert.doesNotMatch(page.text(), /Invitation created/);
  assert.ok(page.by('hq-team-move-retry'));
  await page.unmount();
});

test('an unreadable moves record says so with a retry, never "nothing to finish"; an empty one draws nothing', async () => {
  hqAccountMovesApi.open = async () => { const e = new Error('Request failed'); e.status = 500; throw e; };
  const page = await mountForm(h(OpenAccountMoves, {}));
  await page.flush();
  assert.ok(page.by('hq-team-moves-unreadable'));
  assert.match(page.text(), /not a claim that there are none/);
  await page.unmount();

  hqAccountMovesApi.open = async () => ({ items: [] });
  const empty = await mountForm(h(OpenAccountMoves, {}));
  await empty.flush();
  assert.equal(empty.text().trim(), '');
  await empty.unmount();
});

/* ------------------------------------------------------------------ *
 * The branch hit, right after the move                                *
 * ------------------------------------------------------------------ */

test('after a partial move the hit keeps the result with Retry invitation, and Move is gone', async () => {
  api.hqMoveAccount = async () => ({
    from: 'fr', to: 'dach', moved_out: true,
    target: { id: 51, name: 'Remy Blanc', email: 'remy@fr.example', role: 'founder' },
    invited: { ok: false, code: 'destination_unreachable', reason: 'The account was closed on fr and the invitation on dach did not land: the branch could not be reached. Retry the invitation alone — moving them out again would be refused, correctly.' },
    operation: { uid: UID, recoverable: true },
    records_note: item().records_note,
  });
  const hit = { id: 51, name: 'Remy Blanc', email: 'remy@fr.example', role: 'founder', is_active: 1 };
  const page = await mountForm(h('ul', null, h(MoveHit, { hit, from: 'fr', destinations: ['dach'], onMoved: () => {} })));
  await page.click('Move');
  await act(async () => page.props(page.nodes().find((n) => n.tagName === 'TEXTAREA')).onChange({ target: { value: 'Founder relocated to DACH, ticket 902' } }));
  await act(async () => page.props(page.by('hq-team-move')).onSubmit({ preventDefault() {} }));
  // D8678 (HTM03B): Review move opens the review; only its "Move to dach" sends.
  await press(page, 'hq-team-move-dialog-confirm');
  assert.ok(page.by('hq-team-move-outcome'), 'the move result is not on screen');
  assert.match(page.text(), /fr → dach/);
  assert.match(page.text(), /stay with fr/);
  assert.ok(page.by('hq-team-move-retry'));
  assert.ok(!buttons(page).some((b) => b === 'Move'), 'Move is drawn again for an account the move already closed');
  await page.unmount();
});

test('a move whose invitation landed without its email says not sent, with the next step', async () => {
  const view = moveView({
    from: 'fr', to: 'dach', moved_out: true, target: item().target,
    invited: { ok: true, stored: true, uid: 'inv_1', email_sent: false, reason: 'no mail sender configured', invite_link: 'https://dach.axal.vc/join/invt_x' },
    operation: { uid: UID, recoverable: true }, records_note: item().records_note,
  });
  const page = await mountForm(h(MoveOutcome, { view }));
  const states = page.nodes().filter((n) => page.props(n)['data-state']).map((n) => page.props(n)['data-state']);
  assert.deepEqual(states, ['created', 'not_sent', 'manual']);
  assert.ok(!page.by('hq-team-move-retry'));
  assert.doesNotMatch(page.text(), NEVER_TOLD);
  await page.unmount();
});

/* ------------------------------------------------------------------ *
 * D11265: an invitation that never left or ended, and a lost answer    *
 * ------------------------------------------------------------------ */

const stored = (inv, over = {}) => item({
  status: 'invited', state: 'invitation_not_sent', last_error_code: null, last_error: null, can_retry: true,
  invitation: { uid: 'inv_1', stored: true, email_sent: false, email_reason: null, expired: false, accepted: false, checked: true, ...inv }, ...over,
});

test('D11265: after a refresh an unsent invitation offers Retry, which says the old link stops working', async () => {
  hqAccountMovesApi.open = async () => ({ items: [stored({})] });
  const page = await mountForm(h(OpenAccountMoves, {}));
  await page.flush();
  assert.match(page.text(), /Retry invitation gives you a new one/);
  await press(page, 'hq-team-move-retry');
  assert.match(page.text(), /the old link stops working/);
  hqAccountMovesApi.retryInvitation = async () => ({
    operation: stored({}), retried: true,
    invited: { ok: true, stored: true, uid: 'inv_1', email_sent: false, invite_link: 'https://dach.axal.vc/join/invt_new' },
  });
  await press(page, 'hq-team-move-retry-send');
  assert.match(page.text(), /invt_new/);
  assert.ok(!page.by('hq-team-move-retry'), 'Retry is offered beside a link it would stop');
  await page.unmount();
});

test('D11265: an ended invitation says whether the destination confirmed it was unused', () => {
  const last = (checked) => invitationLines(moveView(stored({ email_sent: true, expired: true, checked }))).at(-1);
  assert.equal(last(true).state, 'expired');
  assert.match(last(true).text, /ended and was not used/);
  for (const c of [false, null]) {
    assert.match(last(c).text, /has not said whether it was used/);
    assert.doesNotMatch(last(c).text, /was not used\. Retry/);
  }
  const used = invitationLines(moveView(stored({ email_sent: true, expired: true, accepted: true })));
  assert.deepEqual(used.map((l) => l.state), ['created', 'sent']);
  assert.match(used[0].text, /already accepted/);
});

test('D11265: a failed second attempt shows the failure and the invitation that still exists', async () => {
  const view = moveView(stored({}, { last_error_code: 'destination_unreachable', last_error: 'dach could not be reached.' }));
  const page = await mountForm(h(MoveOutcome, { view }));
  assert.equal(page.props(page.by('hq-team-move-failure'))['data-code'], 'destination_unreachable');
  assert.match(page.text(), /Invitation created on dach/);
  assert.ok(page.by('hq-team-move-retry'));
  await page.unmount();
});

test('D11265: a move the source never answered for is checked, and never called closed', async () => {
  const lost = (can_retry) => item({
    status: 'started', state: 'not_moved_out', moved_out: false, can_retry, last_error_code: null, last_error: 'the source did not answer',
    target: { name: null, email: null, role: null },
  });
  const early = await mountForm(h(MoveOutcome, { view: moveView(lost(false)), onRefresh() {} }));
  assert.ok(!early.by('hq-team-move-retry'));
  assert.ok(early.by('hq-team-move-refresh'));
  assert.match(early.text(), /two minutes/);
  await early.unmount();

  const page = await mountForm(h(MoveOutcome, { view: moveView(lost(true)) }));
  assert.match(page.text(), /Account 51: fr → dach/);
  assert.match(page.text(), /Not confirmed as closed on fr/);
  assert.doesNotMatch(page.text(), /Closed on fr\./);
  assert.ok(!page.by('hq-team-move-unrecoverable'));
  await press(page, 'hq-team-move-retry');
  assert.match(page.text(), /Asks fr whether this move closed the account/);
  assert.doesNotMatch(page.text(), /HQ recorded that fr closed/);
  await page.unmount();
});

test('D11265: a move that got no answer reads Moves to finish again', async () => {
  let asked = 0;
  api.hqMoveAccount = async () => { const e = new Error('no answer'); e.status = 502; e.data = { error: 'branch_unreachable', message: 'fr did not answer.' }; throw e; };
  const page = await mountForm(h(MoveHit, {
    hit: { id: 51, name: 'Remy Blanc', email: 'remy@fr.example', role: 'founder', is_active: 1 }, from: 'fr', destinations: ['dach'], onUnanswered: () => { asked += 1; },
  }));
  await press(page, 'hq-team-move-toggle');
  const area = page.nodes().find((n) => n.tagName === 'TEXTAREA');
  await act(async () => page.props(area).onChange({ target: { value: 'Relocated to DACH, ticket 902' } }));
  await act(async () => page.props(page.by('hq-team-move')).onSubmit({ preventDefault() {} }));
  await press(page, 'hq-team-move-dialog-confirm');
  await page.flush();
  assert.ok(page.by('hq-team-move-unknown'));
  assert.equal(asked, 1);
  await page.unmount();
});
