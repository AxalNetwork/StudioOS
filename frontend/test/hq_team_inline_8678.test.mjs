/**
 * D8678 (#8678) — HQ › Team: the people list leads, and each governed action explains itself where it
 * is pressed. Canvas "HQ Team Inline Instructions" (boards HTM01 to HTM20); owner answers ⚑ Q1 A and
 * ⚑ Q2 A (2026-12-04).
 *
 * Mounted and driven, with every read and write stubbed (synthetic people, no network):
 *   · scenario A, HQ only (HTM01, HTM01B): scope first, one sentence for branch actions, a closed
 *     disclosure, and no paragraph explaining actions that cannot appear;
 *   · scenario B, an eligible branch account (HTM02 to HTM06C): row actions with their own names,
 *     Move's destinations limited to the branches that answered, Review before Send, refusals in
 *     words, the unknown outcome, Open Support instead, and focus back on the initiating row;
 *   · scenario C, an interrupted invitation (HTM07 to HTM07C): Retry invitation explains itself first.
 *
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/hq_team_inline_8678.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import { mountForm, textOf } from './_form_d695.mjs';
import { api } from '../src/lib/api.js';
import { hqAccountMovesApi } from '../src/lib/api/hqAccountMoves.js';
import HqTeamTable, { MoveHit } from '../src/pages/hq/HqTeamTable.jsx';
import { scopeFacts, readAtText } from '../src/pages/hq/HqTeamTable.jsx';
import OpenAccountMoves from '../src/pages/hq/AccountMoveRecovery.jsx';
import {
  moveDestinations, rowActionLabel, totpSentence, TOTP_SENTENCE, movePrereqs, unbindConsequences, supportConsequences,
} from '../src/pages/hq/team/actionCopy.js';

const h = React.createElement;
const ADMIN = { user_id: 7, name: '[Iris Chen]', email: 'iris@example.com', is_active: 1, rung: 'clear', super_admin: 1, licence: null };
const ADMIN2 = { user_id: 8, name: '[Tom Becker]', email: 'tom@example.com', is_active: 1, rung: 'clear', super_admin: 0, licence: null };
const MEMBER = { id: 51, name: '[Jonas Weber]', email: 'jonas@example.com', role: 'advisor', is_active: 1, kyc_status: 'approved' };
const BR_ADMIN = { id: 41, name: '[Paul Weber]', email: 'paul@example.com', role: 'admin', is_active: 1, kyc_status: 'approved' };
const REASON = 'Relocated to Madrid; joins the advisor bench';

const ok = (code, results) => ({ code, binding: `BRANCH_${code.toUpperCase()}`, status: 'ok', data: { results, truncated: false }, as_of: '2026-11-27T09:14:00Z' });
const HQ_ONLY = { items: [ADMIN, ADMIN2], total: 2, active: 2, ladder_readable: true, licences_available: true, registry_available: true, no_branches: true, searched: false, branches: [] };
const READY = {
  ...HQ_ONLY, no_branches: false,
  branches: [{ code: 'fr', status: 'not_asked' }, { code: 'de', status: 'not_asked' }],
  branches_coverage: { total: 2, asked: 0, answered: 0, complete: false, unreadable: [], not_deployed: [], not_asked: ['fr', 'de'] },
};
const SEARCHED = {
  ...HQ_ONLY, no_branches: false, searched: true,
  branches: [ok('fr', [MEMBER]), ok('de', [BR_ADMIN]), ok('ib', []), { code: 'ng', status: 'unreadable', reason: 'ng did not answer.' }],
  branches_coverage: { total: 4, asked: 4, answered: 3, complete: false, unreadable: ['ng'], not_deployed: [], not_asked: [] },
};

function stub(obj, name, fn) { const was = obj[name]; obj[name] = fn; return () => { obj[name] = was; }; }
const isInside = (node, ancestor) => { for (let p = node; p; p = p.parentNode) if (p === ancestor) return true; return false; };
const buttons = (page) => page.nodes().filter((n) => n.tagName === 'BUTTON');
const labelled = (page, label) => buttons(page).find((n) => page.props(n)['aria-label'] === label);
const focused = (page) => page.doc.activeElement;
async function press(page, node) { assert.ok(node, 'the button is not drawn'); await act(async () => { await page.props(node).onClick(); }); await page.flush(); }
async function type(page, node, value) { await act(async () => page.props(node).onChange({ target: { value } })); }
async function submit(page, form) { await act(async () => page.props(form).onSubmit({ preventDefault() {} })); await page.flush(); }
const refusal = (status, message) => Object.assign(new Error(message), { status, data: { message } });

async function mountTable(payload) {
  const restore = [stub(api, 'hqAdmins', async () => payload), stub(hqAccountMovesApi, 'open', async () => ({ items: [] }))];
  const page = await mountForm(h(HqTeamTable, {}), { modal: true });
  await page.flush();
  return { page, restore: () => restore.forEach((r) => r()) };
}

/* ── Scenario A: HQ only (HTM01, HTM01B) ─────────────────────────────────── */

test('HQ only: the scope summary, search and people come first, and one sentence covers branch actions', async () => {
  const { page, restore } = await mountTable(HQ_ONLY);
  try {
    const text = page.text();
    assert.ok(page.by('hq-team-scope'), 'no scope summary');
    assert.match(text, /HQ-held2 administrators, 2 active/);
    assert.match(text, /BranchesNone provisioned/);
    assert.match(text, /this is the whole team\. Move, Support and Unbind act on accounts that live on a branch, so none of them applies here\./);
    // The order: scope, search, the people.
    const at = (re) => text.search(re);
    assert.ok(at(/HQ-held2 administrators/) < at(/Find a person/) && at(/Find a person/) < at(/\[Iris Chen\]/), 'the scope, search and people are not in that order');
    // The disclosure is drawn closed; its content is there for whoever opens it.
    const details = page.by('hq-team-branch-actions');
    assert.equal(details.tagName, 'DETAILS');
    assert.ok(!page.props(details).open, 'How branch actions work is open by default');
    assert.match(text, /How branch actions work/);
    // The retired paragraph and every branch action are absent.
    assert.doesNotMatch(text, /Moving an account between branches closes it where it lives/);
    assert.doesNotMatch(text, /Move appears on a branch hit only when/);
    for (const id of ['hq-team-move-toggle', 'hq-team-support-toggle', 'hq-team-unbind-toggle']) assert.equal(page.by(id), undefined, `${id} is drawn with no branch`);
    // Sign out has the row's own accessible name.
    assert.ok(labelled(page, 'Sign out [Tom Becker] everywhere'), 'Sign out has no row-specific name');
  } finally { await page.unmount(); restore(); }
});

test('branches not yet asked: one "Ready to search" line, not an idle group per branch', async () => {
  const { page, restore } = await mountTable(READY);
  try {
    assert.ok(page.by('hq-team-branch-idle'));
    assert.match(page.text(), /Ready to search: fr, de\./);
    assert.equal(page.nodes().filter((n) => page.props(n)['data-testid'] === 'hq-team-group-branch').length, 0);
    assert.match(page.text(), /Search by name or email to ask the branches/);
    assert.doesNotMatch(page.text(), /none of them applies here/, 'the HQ-only sentence is drawn while branches exist');
  } finally { await page.unmount(); restore(); }
});

/* ── Scenario B: an eligible branch account (HTM02 to HTM06C) ────────────── */

test('search answered: each row action has its own name, only the actions that apply are drawn, and silent branches say so', async () => {
  const { page, restore } = await mountTable(SEARCHED);
  try {
    assert.ok(labelled(page, 'Support [Jonas Weber] on fr'));
    assert.ok(labelled(page, 'Move [Jonas Weber] from fr'));
    assert.ok(labelled(page, 'Support [Paul Weber] on de'));
    assert.ok(labelled(page, 'Unbind [Paul Weber] from de'));
    assert.equal(labelled(page, 'Move [Paul Weber] from de'), undefined, 'Move is drawn on an administrator');
    assert.equal(labelled(page, 'Unbind [Jonas Weber] from fr'), undefined, 'Unbind is drawn on a member');
    assert.match(page.text(), /On branches/);
    assert.match(page.text(), /Nothing matched on ib\./);
    assert.match(page.text(), /ng did not answer/);
  } finally { await page.unmount(); restore(); }
});

test('Move (⚑ Q2 A): only branches that answered are offered; the one that did not is listed, disabled, with why', async () => {
  const { page, restore } = await mountTable(SEARCHED);
  try {
    await press(page, labelled(page, 'Move [Jonas Weber] from fr'));
    const radios = page.nodes().filter((n) => n.tagName === 'INPUT' && page.props(n).type === 'radio');
    assert.deepEqual(radios.filter((n) => !page.props(n).disabled).map((n) => page.props(n).value), ['de', 'ib']);
    assert.deepEqual(radios.filter((n) => page.props(n).disabled).map((n) => page.props(n).value), ['ng']);
    assert.match(page.text(), /Did not answer this search, so it is not offered\./);
  } finally { await page.unmount(); restore(); }
});

test('Move: prerequisites and consequences come before the fields; Review comes before Send; Back sends nothing', async () => {
  const calls = [];
  const restoreMove = stub(api, 'hqMoveAccount', async (...a) => { calls.push(a); throw Object.assign(new Error('TOTP required'), { status: 403, data: { error: 'TOTP required' } }); });
  const page = await mountForm(h('ul', null, h(MoveHit, { hit: MEMBER, from: 'fr', destinations: ['ib'], withheld: ['ng'], onMoved() {} })), { modal: true });
  try {
    await press(page, page.by('hq-team-move-toggle'));
    const detail = page.by('hq-team-move-detail');
    const text = page.text();
    assert.ok(text.indexOf('Before you confirm') < text.indexOf('What the move does') && text.indexOf('What the move does') < text.indexOf('Reason (at least 10'),
      'the prerequisites and consequences are not before the fields');
    assert.match(text, /Closes the account on fr\./);
    assert.match(text, /Invites jonas@example\.com on the destination, as advisor\./);
    assert.match(text, /When you confirmYour authenticator code and a fresh step-up/);
    assert.match(text, /To doA reason of at least 10 characters/);
    assert.ok(focused(page) === page.nodes().find((n) => n.tagName === 'H3' && isInside(n, detail)), 'focus is not on the detail heading');
    const review = page.by('hq-team-move-review');
    assert.equal(page.props(review).disabled, true, 'Review is allowed with no reason');
    await type(page, page.nodes().find((n) => n.tagName === 'TEXTAREA'), REASON);
    assert.match(page.text(), /MetA reason of at least 10 characters/);
    await submit(page, page.by('hq-team-move'));
    const dialog = page.by('hq-team-move-dialog');
    assert.equal(page.props(dialog).role, 'dialog');
    assert.match(page.text(), /Move \[Jonas Weber\] from fr to ib\?/);
    await press(page, page.by('hq-team-move-dialog-back'));
    assert.equal(page.by('hq-team-move-dialog'), undefined);
    assert.deepEqual(calls, [], 'Back sent the move');
    // HTM06: the bare TOTP refusal reads as the one thing to do, and says nothing moved.
    await submit(page, page.by('hq-team-move'));
    await press(page, page.by('hq-team-move-dialog-confirm'));
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0].slice(0, 2), ['fr', 51]);
    assert.deepEqual(calls[0][2], { destination_code: 'ib', reason: REASON });
    const refused = page.by('hq-team-move-refused');
    assert.equal(page.props(refused).role, 'alert');
    assert.match(page.text(), /signed in with your authenticator app\. Sign out and back in with a code, then try again\. Nothing was moved\./);
    assert.ok(focused(page) === refused, 'focus did not move to the refusal');
  } finally { await page.unmount(); restoreMove(); }
});

test('Cancel returns focus to the initiating row and announces that nothing changed (HTM06C)', async () => {
  const page = await mountForm(h('ul', null, h(MoveHit, { hit: MEMBER, from: 'fr', destinations: ['ib'], onMoved() {} })), { modal: true });
  try {
    await press(page, page.by('hq-team-move-toggle'));
    await press(page, buttons(page).find((n) => page.props(n)['aria-label'] === 'Close, back to [Jonas Weber]'));
    assert.equal(page.by('hq-team-move-detail'), undefined);
    assert.ok(focused(page) === page.by('hq-team-move-toggle'), 'focus did not return to Move');
    assert.equal(page.props(page.by('hq-team-action-closed')).role, 'status');
    assert.match(page.text(), /Move closed\. Nothing was changed\./);
    // Escape, pressed with focus on the detail's heading, closes it the same way.
    await press(page, page.by('hq-team-move-toggle'));
    const ev = { key: 'Escape', defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, stopPropagation() {} };
    await act(async () => { page.props(page.by('hq-team-move-detail')).onKeyDown(ev); });
    await page.flush();
    assert.equal(page.by('hq-team-move-detail'), undefined, 'Escape did not close the detail');
    assert.ok(focused(page) === page.by('hq-team-move-toggle'), 'focus did not return to Move after Escape');
  } finally { await page.unmount(); }
});

test('Support and Unbind read apart: Support changes nothing, Unbind removes access, with Open Support instead', async () => {
  const page = await mountForm(h('ul', null, h(MoveHit, { hit: BR_ADMIN, from: 'de', destinations: [], onUnbound() {} })), { modal: true });
  try {
    await press(page, page.by('hq-team-support-toggle'));
    assert.match(page.text(), /Changes nothing on the account/);
    assert.match(page.text(), /de sends the person a security notice/);
    assert.doesNotMatch(page.text(), /Removes access/);
    await press(page, buttons(page).find((n) => page.props(n)['aria-label'] === 'Close, back to [Paul Weber]'));
    await press(page, page.by('hq-team-unbind-toggle'));
    assert.match(page.text(), /Removes access/);
    assert.match(page.text(), /Their role on de becomes Exploring\./);
    assert.match(page.text(), /No security notice is sent\./);
    assert.doesNotMatch(page.text(), /Changes nothing on the account\./);
    await press(page, page.by('hq-team-unbind-support-instead'));
    assert.ok(page.by('hq-team-support-detail'), 'Open Support instead did not open Support');
    assert.equal(page.by('hq-team-unbind-detail'), undefined);
  } finally { await page.unmount(); }
});

test('Unbind with no answer (HTM06B): outcome unknown, never done or refused; Review is locked and Close is offered', async () => {
  const restore = stub(api, 'hqUnbindAdmin', async () => { throw Object.assign(new Error('network'), { status: 0 }); });
  const searched = [];
  const page = await mountForm(h('ul', null, h(MoveHit, { hit: BR_ADMIN, from: 'de', destinations: [], onUnbound() {}, onRetry: () => searched.push(1) })), { modal: true });
  try {
    await press(page, page.by('hq-team-unbind-toggle'));
    await type(page, page.nodes().find((n) => n.tagName === 'TEXTAREA'), 'Left the branch on 20 Nov; owner asked');
    await submit(page, page.by('hq-team-unbind'));
    assert.equal(page.props(page.by('hq-team-unbind-dialog')).role, 'alertdialog');
    await press(page, page.by('hq-team-unbind-dialog-confirm'));
    assert.ok(page.by('hq-team-unbind-unknown'));
    assert.match(page.text(), /Outcome unknown\./);
    assert.match(page.text(), /Search de for \[Paul Weber\] before trying again\./);
    assert.equal(page.by('hq-team-unbound'), undefined, 'an unknown outcome was drawn as done');
    assert.equal(page.props(page.by('hq-team-unbind-review')).disabled, true);
    await press(page, buttons(page).find((n) => /^Search de again$/.test(textOf(n))));
    assert.equal(searched.length, 1);
    assert.ok(buttons(page).some((n) => textOf(n) === 'Close'));
  } finally { await page.unmount(); restore(); }
});

/* ── Scenario C: an interrupted invitation (HTM07 to HTM07C) ─────────────── */

const MOVE = {
  uid: 'mvop_8678', from: 'fr', to: 'ib', status: 'invite_failed', moved_out: true, attempts: 1,
  target: { name: '[Maya Ruiz]', email: 'maya@example.com', role: 'founder' },
  last_error_code: 'destination_unreachable', last_error: 'ib could not be reached, so nothing was done there.',
  invitation: null, records_note: 'Records stay on fr.', updated_at: '2026-11-26 16:40:00',
};

test('Retry invitation explains itself, Cancel returns focus, and the answer keeps created, email and link apart', async () => {
  const sent = [];
  const restore = [
    stub(hqAccountMovesApi, 'open', async () => ({ items: [MOVE] })),
    stub(hqAccountMovesApi, 'retryInvitation', async (uid) => { sent.push(uid); return { operation: { ...MOVE, status: 'invited', attempts: 2 }, invited: { ok: true, stored: true, uid: 'inv_1', email_sent: false, reason: null, invite_link: 'https://ib.example/invite/[k7q2]' } }; }),
  ];
  const page = await mountForm(h(OpenAccountMoves, {}), { modal: true });
  try {
    await page.flush();
    assert.match(page.text(), /Moves to finish1 open/);
    const opener = page.by('hq-team-move-retry');
    assert.equal(page.props(opener)['aria-label'], 'Retry invitation for [Maya Ruiz] on ib');
    await press(page, opener);
    assert.deepEqual(sent, [], 'opening Retry invitation sent it');
    assert.match(page.text(), /Retry the invitation for \[Maya Ruiz\] on ib/);
    assert.match(page.text(), /attempt 2/);
    assert.match(page.text(), /MetHQ recorded that fr closed the account/);
    assert.match(page.text(), /MetNo other retry is running for this move/);
    assert.match(page.text(), /A retry cannot create a second\./);
    await press(page, buttons(page).find((n) => textOf(n) === 'Cancel'));
    assert.ok(focused(page) === page.by('hq-team-move-retry'), 'focus did not return to Retry invitation');
    assert.match(page.text(), /Retry invitation closed\. Nothing was changed\./);
    await press(page, page.by('hq-team-move-retry'));
    await press(page, page.by('hq-team-move-retry-send'));
    assert.deepEqual(sent, ['mvop_8678']);
    assert.match(page.text(), /Invitation created on ib\./);
    assert.match(page.text(), /Email not sent/);
    assert.ok(page.by('hq-team-move-link'));
    assert.ok(focused(page) === page.by('hq-team-move-outcome'), 'focus did not move to the outcome');
  } finally { await page.unmount(); restore.forEach((r) => r()); }
});

/* ── The pure readings ───────────────────────────────────────────────────── */

test('the readings: destinations, row names, the TOTP sentence and the scope facts', () => {
  assert.deepEqual(moveDestinations(SEARCHED.branches, 'fr'), { offered: ['de', 'ib'], withheld: ['ng'] });
  assert.deepEqual(moveDestinations([{ code: 'fr', status: 'ok' }], 'fr'), { offered: [], withheld: [] });
  assert.equal(rowActionLabel('unbind', '[Paul Weber]', 'de'), 'Unbind [Paul Weber] from de');
  assert.equal(totpSentence(new Error('TOTP required')), TOTP_SENTENCE);
  assert.equal(totpSentence(Object.assign(new Error('x'), { data: { error: 'TOTP required' } })), TOTP_SENTENCE);
  assert.equal(totpSentence(new Error('The branch refused.')), null);
  assert.deepEqual(movePrereqs({ from: 'fr', reasonOk: false, min: 10, destinations: 0 }).map((r) => r[0]), ['met', 'met', 'met', 'no', 'todo', 'ask']);
  assert.match(unbindConsequences({ from: 'de' }).map((r) => `${r.strong || ''} ${r.rest}`).join(' '), /No security notice is sent/);
  assert.match(supportConsequences({ from: 'fr' }).map((r) => `${r.strong || ''} ${r.rest}`).join(' '), /Changes nothing on the account/);
  assert.deepEqual(scopeFacts(HQ_ONLY, new Date('2026-11-27T09:14:00Z')), [['HQ-held', '2 administrators, 2 active'], ['Branches', 'None provisioned'], ['Read', '2026-11-27 09:14 UTC']]);
  assert.equal(scopeFacts({ registry_available: false }, null)[1][1], 'Deployment registry: unreadable, so the set of branches is not established');
  assert.equal(scopeFacts({}, null)[0][1], 'Not recorded');
  assert.equal(readAtText(null), 'Not recorded');
});
