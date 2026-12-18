/**
 * D9801 (#9801, split from #9089): a co-founder connection's mutual NDA on Team › Co-founders (canvas TMN00–TMN09). The words and
 * choices (cofounderNdaModel.js), the drawer from each read (CofounderNdaDrawer.jsx), the connection cards
 * (CofounderMatchingPanel.jsx), signing through the real container, and the links into and out of the tab.
 *
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/cofounder_nda_drawer_9801.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { act } from 'react';
import { mountContracts } from './_contracts_dom.mjs';
import { codeOnly } from './_codeOnly.mjs';
import {
  NDA_TITLE, PLAIN, SIGN_WHY, canOpenAgreement, cardActions, closeReason, closedLine, invitePath, ndaSections, ndaTitle,
  partyOf, partyParam, projectsOf, readFailure, signFailure, signReady,
} from '../src/pages/founder/cofounderNdaModel.js';
import CofounderNdaDrawer, { CofounderNdaView } from '../src/pages/founder/CofounderNdaDrawer.jsx';
import { CofounderMatchingView, CloseConnectionDialog } from '../src/pages/founder/CofounderMatchingPanel.jsx';
import { cofounderNdaApi } from '../src/lib/api/cofounderNda.js';

const html = (el) => renderToStaticMarkup(h(MemoryRouter, null, el));
const words = (markup) => {
  let out = '';
  let inTag = false;
  for (const ch of String(markup)) {
    if (ch === '<') { inTag = true; out += ' '; } else if (ch === '>' && inTag) inTag = false;
    else if (!inTag) out += ch;
  }
  const htmlEntities = { '&#x27;': "'", '&#39;': "'", '&amp;': '&', '&quot;': '"' };
  return out.replace(/&#x27;|&#39;|&amp;|&quot;/g, (entity) => htmlEntities[entity]).replace(/\s+/g, ' ').trim();
};
const src = (p) => codeOnly(readFileSync(new URL(`../src/${p}`, import.meta.url), 'utf8'));
const err = (status, body = {}) => Object.assign(new Error(body.message || body.detail || 'x'), { status, code: body.error, data: body });

const BODY = `CO-FOUNDER MUTUAL NON-DISCLOSURE AGREEMENT

This Mutual Non-Disclosure Agreement (the "Agreement") is entered into
between Avery Stone ("Recipient") and Jordan Reyes
("Discloser"), each a "Party", effective as of 2026-11-24.

1. PURPOSE. The Parties wish to evaluate a potential co-founder
   relationship and the formation of a startup (the "Purpose").

5. NO LICENCE; NO PARTNERSHIP. Nothing in this Agreement grants either
   Party any right.

Signed: Avery Stone (avery@example.com)
Date:   2026-11-24
`;
const DOC = { title: 'Co-founder Mutual Non-Disclosure Agreement — c-1a2b', body: BODY, status: 'draft', document_id: 4812 };
const WAIT = {
  uid: 'c-1', status: 'pending_nda', created_at: '2026-11-24 10:00:00', i_am_party: true, i_signed_at: null, they_signed_at: null,
  i_signed_name: null, they_signed_name: null, closed_at: null, closed_reason: null,
  counterparty: { name: 'Jordan Reyes', email: null, email_withheld: 'until_both_sign', profile: { looking_for: 'a technical co-founder' } },
};
const SIGNED_ME = { ...WAIT, i_signed_at: '2026-11-26 09:00:00', i_signed_name: 'Avery Stone' };
const ACTIVE = { ...SIGNED_ME, uid: 'c-2', status: 'active', they_signed_at: '2026-11-27 09:00:00', they_signed_name: 'Jordan Reyes',
  counterparty: { name: 'Jordan Reyes', email: 'j.reyes@example.com', profile: null } };
const CLOSED = { ...WAIT, uid: 'c-3', status: 'closed', i_signed_at: '2026-11-04 09:00:00', closed_at: '2026-11-28 12:00:00',
  closed_reason: 'We are looking for different stages', counterparty: { name: 'Riley Chen', email: null } };
const ADMIN = { ...WAIT, i_am_party: false, i_signed_at: null, they_signed_at: '2026-11-26 09:00:00',
  counterparty: { name: 'Avery Stone', email: 'avery@example.com', profile: null } };
const ready = (value) => ({ kind: 'ready', value });
const drawer = (props) => html(h(CofounderNdaView, { conn: ready(WAIT), nda: ready(DOC), form: { ticked: false, name: '' }, onClose() {}, onRetryConnection() {}, onRetryNda() {}, ...props }));

test('the model: title without its uid, the card action, Sign ready, and the reason sent', () => {
  // Mutation checked: ndaTitle returning the stored title → the "— c-1a2b" assert fails.
  assert.equal(ndaTitle(DOC.title), NDA_TITLE);
  assert.equal(ndaTitle(''), NDA_TITLE);
  assert.deepEqual(cardActions(WAIT).nda, { key: 'sign', label: 'Read and sign the NDA', primary: true });
  assert.equal(cardActions(SIGNED_ME).nda.label, 'View your signed NDA');
  assert.equal(cardActions(ACTIVE).nda.label, 'View signed NDA');
  assert.equal(cardActions(CLOSED).nda.label, 'View NDA');
  // An admin who is not a party never gets the sign action or Close (Q-C A).
  assert.deepEqual([cardActions(WAIT, { party: false }).nda.key, cardActions(WAIT, { party: false }).canClose], ['view', false]);
  assert.equal(cardActions(CLOSED).canClose, false);
  assert.equal(cardActions(WAIT).canClose, true);
  assert.equal(signReady(true, 'Avery'), true);
  assert.equal(signReady(false, 'Avery'), false);
  assert.equal(signReady(true, '   '), false);
  assert.equal(signReady(true, 'x'.repeat(201)), false);
  assert.equal(closeReason(`  ${'r'.repeat(250)} `).length, 200);
  assert.equal(closeReason('   '), '');
  assert.equal(invitePath(7, 'c 2'), '/projects/7/settings/team?invite=match&connection=c%202');
  assert.deepEqual(projectsOf({ projects: [{ id: 1, company_uid: 'co-a' }, { id: 2, company_uid: 'co-b' }, { id: null }] }, 'co-a').map((p) => p.id), [1]);
  assert.deepEqual(projectsOf(null, 'co-a'), []);
  assert.equal(canOpenAgreement({ role: 'admin' }), true);
  assert.equal(canOpenAgreement({ role: 'founder', spinout_lab_active: 1 }), true);
  assert.equal(canOpenAgreement({ role: 'founder', spinout_lab_active: 0 }), false);
  assert.equal(canOpenAgreement(null), false);
});

test('the model: each refusal in the canvas words, and a 404 NDA is still being prepared', () => {
  // Mutation checked: signFailure ignoring connection_closed → the generic words come back and the first assert fails.
  assert.equal(signFailure(err(400, { error: 'connection_closed', message: 'closed' })).kind, 'closed');
  assert.equal(signFailure(err(403, { error: 'not_a_party' })).kind, 'not_party');
  assert.deepEqual(signFailure(err(400, { detail: 'You must affirmatively accept the NDA terms' }), { accepted: false }),
    { kind: 'tick', field: 'tick', text: 'Tick the box to accept the NDA before you sign.' });
  assert.equal(signFailure(err(400, { detail: 'signer_name 1..200 chars required' })).field, 'name');
  assert.equal(signFailure(err(500)).text, 'We could not record your signature. Nothing was signed. Try again.');
  assert.equal(signFailure(new Error('Network error')).kind, 'failed');
  assert.equal(readFailure(err(404, { detail: 'NDA document not found' }), 'nda').kind, 'preparing');
  assert.equal(readFailure(err(500), 'nda').kind, 'unavailable');
  assert.equal(readFailure(err(403, { detail: 'Not a party to this connection' })).kind, 'not_party');
  assert.equal(readFailure(err(403, { detail: 'Co-founder matching is for founder accounts' })).kind, 'no_licence');
  assert.equal(readFailure(err(404, { detail: 'Connection not found' })).kind, 'missing');
});

test('the NDA text: a heading per clause, and the Signed and Date lines kept', () => {
  const parts = ndaSections(BODY);
  assert.equal(parts[0].text, 'CO-FOUNDER MUTUAL NON-DISCLOSURE AGREEMENT');
  assert.deepEqual([parts[2].heading, parts[2].text.slice(0, 28)], ['1. Purpose', 'The Parties wish to evaluate']);
  assert.equal(parts[3].heading, '5. No licence; no partnership');
  assert.deepEqual([parts[4].lines, parts[4].text], [true, 'Signed: Avery Stone (avery@example.com)\nDate: 2026-11-24']);
});

test('TMN01: the reader, your copy, who has signed, the plain note, the text, and Sign off until both are filled', () => {
  const markup = drawer();
  const w = words(markup);
  assert.match(w, /Co-founders · your copy · document 4812 Co-founder Mutual Non-Disclosure Agreement Between you and Jordan Reyes/);
  assert.doesNotMatch(w, /c-1a2b/, 'the stored title is shown without its uid');
  assert.match(w, /▸ Ready to sign/);
  assert.match(w, /You have not signed Jordan Reyes has not signed/);
  assert.ok(w.includes(PLAIN));
  assert.match(markup, /role="document" aria-label="NDA text" tabindex="0"/);
  assert.match(markup, /<h4[^>]*>1\. Purpose<\/h4>/);
  assert.match(markup, /aria-disabled="true" aria-describedby="nda-sign-why" data-testid="nda-sign">Sign the NDA</);
  assert.ok(w.includes(SIGN_WHY));
  assert.match(markup, /data-testid="nda-name" class="[^"]*min-h-\[44px\][^"]*"/, 'a 44 px name field on a phone');
  assert.match(markup, /dark:bg-gray-900/);
  // No email anywhere before both have signed (D610).
  assert.doesNotMatch(w, /j\.reyes@/);
  const on = drawer({ form: { ticked: true, name: 'Avery Stone' } });
  assert.match(on, /type="submit"[^>]*data-testid="nda-sign">Sign the NDA</);
  assert.doesNotMatch(words(on), new RegExp(SIGN_WHY));
});

test('TMN02A, TMN06E: Signing… locks the form; a failure keeps the tick and the name, tied to its control', () => {
  const busy = drawer({ form: { ticked: true, name: 'Avery Stone', busy: true } });
  assert.match(busy, /<form aria-busy="true"/);
  assert.match(busy, /aria-disabled="true" data-testid="nda-sign">Signing…</);
  assert.match(busy, /disabled=""[^>]*data-testid="nda-name"[^>]*value="Avery Stone"/);
  const failed = drawer({ form: { ticked: true, name: 'Avery Stone', error: signFailure(err(500)) } });
  assert.match(failed, /checked=""/);
  assert.match(failed, /value="Avery Stone"/);
  assert.match(failed, /role="alert"[^>]*data-testid="nda-sign-error">.*We could not record your signature\. Nothing was signed\. Try again\./);
  const name = drawer({ form: { ticked: true, name: '', error: signFailure(err(400, { detail: 'signer_name 1..200 chars required' })) } });
  assert.match(name, /aria-describedby="nda-name-hint nda-sign-error" aria-invalid="true"/);
});

test('TMN02B, TMN06K: signed and waiting is a receipt with no second form; the notice is Not recorded', () => {
  // Mutation checked: the receipt drawn without its Not recorded line → the notice assert fails.
  const w = words(drawer({ conn: ready(SIGNED_ME) }));
  assert.match(w, /✓ Signed 26 Nov 2026/);
  assert.match(w, /You signed 26 Nov 2026 as Avery Stone Jordan Reyes has not signed/);
  assert.match(w, /You signed 26 Nov 2026 Jordan Reyes sees this next time they open Co-founders\. Their email appears here once they sign\./);
  assert.match(w, /◌ Not recorded: no message is sent to Jordan Reyes when you sign\./);
  assert.doesNotMatch(w, /I have read this NDA/);
  assert.match(drawer({ conn: ready(SIGNED_ME) }), /role="status"[^>]*data-testid="nda-receipt"/);
});

test('TMN02C: the other founder has signed; your own copy says so and asks you to sign', () => {
  const w = words(drawer({ conn: ready({ ...WAIT, they_signed_at: '2026-11-26 09:00:00', they_signed_name: 'Jordan R' }) }));
  assert.match(w, /✓ Jordan Reyes signed 26 Nov 2026\. Sign to see each other’s email\./);
  assert.match(w, /Jordan Reyes signed 26 Nov 2026 as Jordan R/);
  assert.match(w, /I have read this NDA and accept its terms/);
});

test('TMN06F, TMN05B: a closed connection refuses signing, keeps the text, and says when and why', () => {
  const w = words(drawer({ conn: ready({ ...CLOSED, i_signed_at: null }) }));
  assert.match(w, /■ Closed/);
  assert.match(w, /⊘ Refused This connection is closed, so its NDA can no longer be signed\. The NDA stays readable\./);
  assert.match(w, /Closed · 28 Nov 2026 · We are looking for different stages/);
  assert.doesNotMatch(w, /I have read this NDA/);
  assert.match(w, /1\. Purpose/);
});

test('TMN06J: an admin who is not a party reads Founder A or B, read only, with no form and no Close', () => {
  // Mutation checked: `admin = relation === false` turned into `relation !== true` → the unknown case below loses its
  // own notice and fails; the A/B rows swapped → the signature assert fails.
  const markup = drawer({ conn: ready(ADMIN), relation: false });
  const w = words(markup);
  assert.match(w, /Co-founder connection · admin view/);
  assert.match(w, /⧗ Waiting for both NDAs ⊘ Read only/);
  assert.match(w, /You are viewing as an admin\. Only the two founders can sign\./);
  assert.match(w, /Founder A: Avery Stone ?\. Founder B’s name is not in this reply\. Founder A’s email: avery@example\.com/);
  // The Worker reads an admin as side B: they_* is Founder A, i_* Founder B.
  assert.match(w, /Founder A \(Avery Stone\) signed 26 Nov 2026 Founder B has not signed/);
  assert.match(markup, /aria-pressed="true"[^>]*data-testid="nda-copy-b"/);
  assert.match(markup, /aria-pressed="false"[^>]*data-testid="nda-copy-a"/);
  assert.match(w, /Founder B’s copy/);
  assert.match(words(drawer({ conn: ready(ADMIN), relation: false, copy: 'a' })), /Founder A’s copy/);
  assert.match(w, /Read only · no sign form/);
  assert.doesNotMatch(w, /I have read this NDA|Sign the NDA|Close this connection/);
});

test('TMN06J: an admin whose relation could not be read gets no sign form and says so', () => {
  const w = words(drawer({ conn: ready({ ...ADMIN, i_am_party: undefined }), relation: null }));
  assert.match(w, /We could not tell whether you are one of the two founders, so this NDA opens read only\. Nothing was signed\./);
  assert.match(w, /Read only · no sign form/);
  assert.doesNotMatch(w, /I have read this NDA|Sign the NDA|You are viewing as an admin|Founder A’s email/);
});

// Today's Worker (before #9802): no i_am_party, no typed names, no closed_at or closed_reason.
const TODAY = (c) => {
  const out = { ...c };
  for (const k of ['i_am_party', 'i_signed_name', 'they_signed_name', 'closed_at', 'closed_reason']) delete out[k];
  return out;
};

test('the model against today’s reply: who is a party, which copy, and a close line that is never a guess', () => {
  // Mutation checked: partyOf returning true for an admin with no list → the null assert fails; closedLine reading a
  // missing closed_reason as "no reason given" → the "reason not recorded" assert fails.
  assert.equal(partyOf(WAIT, { admin: true, listed: [] }), true, 'i_am_party decides once #9802 ships');
  assert.equal(partyOf(ADMIN, { admin: true, listed: ['c-1'] }), false);
  assert.equal(partyOf(TODAY(WAIT), { admin: false }), true, 'a founder only reads their own connections');
  assert.equal(partyOf(TODAY(WAIT), { admin: true, listed: ['c-1'] }), true);
  assert.equal(partyOf(TODAY(WAIT), { admin: true, listed: ['c-9'] }), false);
  assert.equal(partyOf(TODAY(WAIT), { admin: true, listed: null }), null);
  assert.deepEqual(['a', 'A', 'b', '', null, 'x'].map(partyParam), ['a', 'a', 'b', 'b', 'b', 'b']);
  assert.equal(closedLine(CLOSED), 'Closed · 28 Nov 2026 · We are looking for different stages');
  assert.equal(closedLine({ ...CLOSED, closed_reason: null }), 'Closed · 28 Nov 2026 · no reason given');
  assert.equal(closedLine(TODAY(CLOSED)), 'Closed · date not recorded · reason not recorded');
});

test('the drawer against today’s reply: an admin’s own list decides the form, and the copy follows ?party', async () => {
  // Mutation checked: the list read skipped → the listed admin loses the sign form; nda read without the copy → the
  // ['c-1', 'a'] assert fails.
  const run = async ({ list, copy }) => {
    const ndaCalls = [];
    let listCalls = 0;
    const client = {
      connection: async () => TODAY(WAIT),
      list: async () => { listCalls += 1; return list(); },
      nda: async (uid, party) => { ndaCalls.push([uid, party]); return DOC; },
    };
    const m = await mountContracts(h(CofounderNdaDrawer, { uid: 'c-1', client, admin: true, copy, onClose() {} }), '/build/team');
    await m.flush(); await m.flush(); await m.flush();
    const text = m.text();
    await m.unmount();
    return { text, ndaCalls, listCalls };
  };
  const mine = await run({ list: async () => ({ items: [{ uid: 'c-1' }] }) });
  assert.equal(mine.listCalls, 1);
  assert.match(mine.text, /Ready to sign/);
  assert.match(mine.text, /I have read this NDA/);
  assert.deepEqual(mine.ndaCalls, [['c-1', null]]);
  const theirs = await run({ list: async () => ({ items: [{ uid: 'c-9' }] }), copy: 'a' });
  assert.match(theirs.text, /admin view/);
  assert.doesNotMatch(theirs.text, /I have read this NDA/);
  assert.deepEqual(theirs.ndaCalls, [['c-1', 'a']]);
  const lost = await run({ list: async () => { throw err(500); } });
  assert.match(lost.text, /We could not tell whether you are one of the two founders/);
  assert.doesNotMatch(lost.text, /I have read this NDA/);
  assert.deepEqual(lost.ndaCalls, [['c-1', null]]);
});

test('the drawer against today’s reply: a founder who is not an admin signs without reading the list', async () => {
  let listCalls = 0;
  const client = { connection: async () => TODAY(WAIT), list: async () => { listCalls += 1; return { items: [] }; }, nda: async () => DOC };
  const m = await mountContracts(h(CofounderNdaDrawer, { uid: 'c-1', client, onClose() {} }), '/build/team');
  try {
    await m.flush(); await m.flush();
    assert.equal(listCalls, 0);
    assert.match(m.text(), /I have read this NDA/);
  } finally { await m.unmount(); }
});

test('TMN06A, TMN06D, TMN06G: loading, the NDA unavailable or still being prepared, and not your connection', () => {
  assert.match(words(drawer({ conn: { kind: 'loading' } })), /⋯ Reading the connection…/);
  const opening = words(drawer({ nda: { kind: 'loading' } }));
  assert.match(opening, /⋯ Opening the NDA… .*Sign the NDA The sign form opens once the NDA text has loaded\./);
  const prep = words(drawer({ nda: { kind: 'failed', failure: readFailure(err(404, { detail: 'NDA document not found' }), 'nda') } }));
  assert.match(prep, /⋯ Being prepared This NDA is still being prepared\. Try again in a moment\./);
  assert.doesNotMatch(prep, /I have read this NDA/, 'no text to accept, so no form');
  const down = words(drawer({ nda: { kind: 'failed', failure: readFailure(err(500), 'nda') } }));
  assert.match(down, /! Unavailable We could not open this NDA\. The card and who has signed stay as they were\. Nothing was signed\. Try again/);
  const refused = words(drawer({ conn: { kind: 'failed', failure: readFailure(err(403, { detail: 'Not a party to this connection' })) } }));
  assert.match(refused, /⊘ Refused This connection is between two other founders\. No names, no status and no NDA text are shown\. Back to Co-founders/);
  assert.doesNotMatch(refused, /Jordan|Avery/);
  const licence = words(drawer({ conn: { kind: 'failed', failure: readFailure(err(403, { detail: 'Co-founder matching is for founder accounts' })) } }));
  assert.match(licence, /Co-founder matching is for founder accounts\./);
});

const panel = (read, props = {}) => html(h(CofounderMatchingView, {
  read: { kind: 'ready', me: { uid: 'p', listed: true }, sent: [], connections: [], ...read },
  onBrowse() {}, onRetry() {}, onOpen() {}, onCloseConnection() {}, onInvite() {}, ...props,
}));
const card = (markup, uid) => {
  const at = markup.indexOf(`data-testid="connection-${uid}"`);
  const next = markup.indexOf('data-testid="connection-c-', at + 10);
  return markup.slice(at, next < 0 ? undefined : next);
};

test('TMN00: Read and sign is the one primary; signed cards view; a party closes from the menu, an admin never', () => {
  // Mutation checked: CardMenu drawn whatever cardActions.canClose says → the closed card shows a menu and fails.
  const markup = panel({ connections: [WAIT, ACTIVE, CLOSED, { ...ADMIN, uid: 'c-4' }] });
  const wait = card(markup, 'c-1');
  assert.match(wait, /class="min-h-\[44px\] w-full rounded-lg bg-violet-600[^"]*"[^>]*>Read and sign the NDA</);
  assert.match(words(wait), /Jordan Reyes Status: Waiting for both NDAs Connection opened 24 Nov 2026/);
  assert.match(wait, /data-testid="connection-menu-c-1"/);
  assert.match(words(card(markup, 'c-2')), /View signed NDA/);
  const closed = card(markup, 'c-3');
  assert.match(words(closed), /Closed · 28 Nov 2026 · We are looking for different stages .*View NDA/);
  assert.doesNotMatch(closed, /connection-menu-/);
  const admin = card(markup, 'c-4');
  assert.doesNotMatch(admin, /connection-menu-|Read and sign/);
});

test('TMN03, TMN03B: an Active card has Copy, Invite to the project, the Agreement only for Lab members, and two Not recorded items', () => {
  const lab = panel({ connections: [ACTIVE] }, { agreement: true, invite: { kind: 'ready', projects: [{ id: 7, name: 'Atlas Pilot' }] } });
  const w = words(lab);
  assert.match(w, /Email: j\.reyes@example\.com Copy/);
  assert.match(lab, /aria-label="Copy j\.reyes@example\.com"/);
  assert.match(w, /Next step Invite Jordan Reyes to Atlas Pilot as a co-founder Open the Co-founder Agreement/);
  assert.match(lab, /href="\/spinout-lab\/cofounder-agreement"/);
  assert.match(w, /◇ Needs backend work Download signed NDA \(PDF\): no PDF is produced yet\./);
  assert.match(w, /◇ Needs backend work Draft a first message with Eadwyn \(D5130\): not a control yet, no draft is made\. Eadwyn never sends\./);
  // The Eadwyn item is drawn, never a working control, until the D5130 backend exists.
  assert.doesNotMatch(lab, /<button[^>]*>[^<]*Draft a first message/);
  // Mutation checked: the Agreement link drawn whatever `agreement` says → this assert fails.
  const outside = panel({ connections: [ACTIVE] }, { agreement: false, invite: { kind: 'ready', projects: [{ id: 7, name: 'Atlas Pilot' }] } });
  assert.doesNotMatch(outside, /cofounder-agreement|Co-founder Agreement/);
  assert.match(words(panel({ connections: [ACTIVE] }, { invite: { kind: 'failed' } })), /! Unavailable · Your projects could not be read, so Invite is not offered\./);
  assert.match(words(panel({ connections: [ACTIVE] }, { invite: { kind: 'ready', projects: [] } })), /No project of yours to invite Jordan Reyes into yet\./);
  // One company, one startup (#181, check-inline-project-pickers): no in-body chooser; Invite names the active company's project.
  const two = panel({ connections: [ACTIVE] }, { invite: { kind: 'ready', projects: [{ id: 1, name: 'A' }, { id: 2, name: 'B' }] } });
  assert.match(words(two), /Invite Jordan Reyes to A as a co-founder/);
  assert.doesNotMatch(two, /connection-invite-choose|Invite Jordan Reyes to B/);
  // A closed card keeps a shared email but offers no Copy (TMN05C); a waiting card has no next step.
  const closedBoth = panel({ connections: [{ ...ACTIVE, uid: 'c-5', status: 'closed', closed_at: '2026-11-28 12:00:00' }] });
  assert.match(words(closedBoth), /Email: j\.reyes@example\.com/);
  assert.doesNotMatch(closedBoth, /connection-copy|Next step/);
  assert.doesNotMatch(panel({ connections: [WAIT] }), /Next step/);
});

test('TMN06C, TMN04: one failed read keeps the other sections; a confirmed empty list offers Browse co-founders', () => {
  // Mutation checked: the container setting kind unreadable on any one failure → the listing would vanish; here the
  // view draws the listing next to the failed connections.
  const w = words(panel({ failed: { connections: 'Network down.' } }));
  assert.match(w, /Your listing Listed/);
  assert.match(w, /Connections ! Unavailable · We could not load your connections\. Your listing and the interest you sent still work\. This is not an empty list\. Nothing is drawn from a guess\. Network down\. Try again/);
  assert.doesNotMatch(w, /No connection yet/);
  const empty = words(panel({}));
  assert.match(empty, /No connection yet\. One opens when interest is mutual\. One opens when you and another founder both send interest\..*Browse co-founders/);
  const listing = words(panel({ failed: { listing: '' } }));
  assert.match(listing, /Your listing ! Unavailable · We could not load your listing\./);
  assert.doesNotMatch(listing, /You have no co-founder profile yet/);
});

test('TMN05A: the close review starts on Keep it, takes an optional reason, and says what closing does', () => {
  const w = words(html(h(CloseConnectionDialog, { conn: WAIT, onKeep() {}, onConfirm() {} })));
  assert.match(w, /Review Close your connection with Jordan Reyes\?/);
  assert.match(w, /Neither of you can sign this NDA afterwards, and you cannot send interest to each other again\. If you have not both signed, emails stay hidden\./);
  assert.match(w, /Reason \(only you and the platform see it\) Optional · up to 200 characters · 0 \/ 200 Keep it Close connection/);
});

test('TMN05A: Close sends the optional reason, trimmed, and nothing when it is left empty', async () => {
  // Mutation checked: onConfirm called with the raw text instead of closeReason(reason) → the trimmed assert fails.
  const sent = [];
  const m = await mountContracts(h(CloseConnectionDialog, { conn: WAIT, onKeep() {}, onConfirm: (r) => sent.push(r) }), '/build/team?tab=cofounders');
  try {
    const byId = (id) => m.nodes().find((n) => m.props(n)?.['data-testid'] === id);
    await act(async () => { m.props(byId('close-connection-confirm')).onClick(); });
    await act(async () => { m.props(byId('close-connection-reason')).onChange({ target: { value: '  We are looking for different stages  ' } }); });
    await act(async () => { m.props(byId('close-connection-confirm')).onClick(); });
    assert.deepEqual(sent, ['', 'We are looking for different stages']);
  } finally { await m.unmount(); }
});

test('signing through the drawer: the name is sent, the receipt replaces the form, and the page is told', async () => {
  // Mutation checked: sign() not passing the typed name → the sent name assert fails.
  const sent = [];
  let changed = null;
  const client = {
    connection: async () => WAIT,
    nda: async () => DOC,
    sign: async (uid, name) => { sent.push([uid, name]); return { ...SIGNED_ME, i_signed_name: name }; },
  };
  const m = await mountContracts(h(CofounderNdaDrawer, { uid: 'c-1', client, onClose() {}, onChanged: (c) => { changed = c; } }), '/build/team?tab=cofounders&connection=c-1');
  try {
    await m.flush(); await m.flush();
    assert.match(m.text(), /Ready to sign/);
    const byId = (id) => m.nodes().find((n) => m.props(n)?.['data-testid'] === id);
    await act(async () => { m.props(byId('nda-accept')).onChange({ target: { checked: true } }); });
    await m.fill('Your full name', 'Avery Stone');
    await act(async () => { m.props(byId('nda-sign-form')).onSubmit({ preventDefault() {} }); });
    await m.flush();
    assert.deepEqual(sent, [['c-1', 'Avery Stone']]);
    assert.equal(changed?.i_signed_name, 'Avery Stone');
    assert.match(m.text(), /You signed 26 Nov 2026/);
    assert.doesNotMatch(m.text(), /I have read this NDA/);
  } finally { await m.unmount(); }
});

test('a failed sign keeps the form and its values; a closed refusal re-reads the connection', async () => {
  let reads = 0;
  const client = {
    connection: async () => { reads += 1; return reads > 1 ? { ...WAIT, status: 'closed', closed_at: '2026-11-28 12:00:00' } : WAIT; },
    nda: async () => DOC,
    sign: async () => { throw err(400, { error: 'connection_closed', message: 'closed' }); },
  };
  const m = await mountContracts(h(CofounderNdaDrawer, { uid: 'c-1', client, onClose() {} }), '/build/team');
  try {
    await m.flush(); await m.flush();
    const byId = (id) => m.nodes().find((n) => m.props(n)?.['data-testid'] === id);
    await act(async () => { m.props(byId('nda-accept')).onChange({ target: { checked: true } }); });
    await m.fill('Your full name', 'Avery Stone');
    await act(async () => { m.props(byId('nda-sign-form')).onSubmit({ preventDefault() {} }); });
    await m.flush(); await m.flush();
    assert.equal(reads, 2);
    assert.match(m.text(), /This connection is closed, so its NDA can no longer be signed\./);
  } finally { await m.unmount(); }
});

test('the client: connection, NDA, sign and close call the mounted Worker routes', () => {
  const api = readFileSync(new URL('../src/lib/api/cofounderNda.js', import.meta.url), 'utf8');
  assert.match(api, /request\(`\/cofounder\/connections\/\$\{encodeURIComponent\(uid\)\}\/nda\/sign`, \{\s*method: 'POST', body: JSON\.stringify\(\{ accepted: true, signer_name:/);
  assert.match(api, /\?reason=\$\{encodeURIComponent\(why\)\}/);
  assert.match(api, /method: 'DELETE'/);
  assert.equal(typeof cofounderNdaApi.connection, 'function');
  assert.match(api, /list: \(\) => request\('\/cofounder\/connections'\)/);
  assert.match(api, /\/nda\$\{party \? `\?party=\$\{encodeURIComponent\(party\)\}` : ''\}/);
  const worker = readFileSync(new URL('../../cloudflare-worker/src/routes/cofounder.ts', import.meta.url), 'utf8');
  for (const r of ["cofounder.get('/connections'", "cofounder.get('/connections/:uid'", "cofounder.get('/connections/:uid/nda'", "cofounder.post('/connections/:uid/nda/sign'", "cofounder.delete('/connections/:uid'"]) {
    assert.ok(worker.includes(r), `${r} is mounted`);
  }
});

test('the links: a direct link opens the drawer with no company, Continue to Connections, and the invite hand-off', () => {
  const team = src('pages/founder/FounderTeamPage.jsx');
  // Mutation checked: the drawer mounted only inside the cofounders tab → the no-company branch loses it and fails.
  const noCompany = team.slice(team.indexOf('if (!company) {'), team.indexOf('const data = team.phase'));
  assert.match(noCompany, /\{ndaDrawer\}/);
  assert.match(team, /const connectionUid = searchParams\.get\('connection'\);/);
  assert.match(team, /<CofounderNdaDrawer uid=\{connectionUid\} admin=\{String\(viewer\?\.role \|\| ''\)\.toLowerCase\(\) === 'admin'\}\s*copy=\{searchParams\.get\('party'\)\} onCopy=\{pickCopy\}/);
  assert.match(team, /if \(k === 'a'\) next\.set\('party', 'a'\); else next\.delete\('party'\);/);
  assert.match(team, /tab === 'cofounders'\s*\? 'inline-flex items-center gap-1 rounded-lg border/, 'Invite teammate is secondary on this tab');
  const match = src('pages/SpinoutLabCofounderMatchPage.jsx');
  assert.match(match, /\{interestMsg\.mutual \? \(\s*<Link to="\/build\/team\?tab=cofounders"[^>]*data-testid="continue-to-connections">\s*Continue to Connections →/);
  const sheet = src('pages/team/InviteSheet.jsx');
  assert.match(sheet, /useState\(connection \? 'match' : 'email'\)/);
  assert.match(sheet, /useState\(connection \|\| ''\)/);
  assert.match(sheet, /!matches\.some\(\(c\) => c\.uid === pick\)\) setPick\(''\)/);
  const page = src('pages/team/TeamAgentsPage.jsx');
  assert.match(page, /q\.get\('invite'\) === 'match' && q\.get\('connection'\)/);
  assert.match(page, /if \(handoff && kind === 'project' && canEdit && !lock\)/);
  assert.match(page, /connection=\{sheet\.connection \|\| null\}/);
});
