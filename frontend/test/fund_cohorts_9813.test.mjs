/**
 * D9813 (#9813): Axal VC Fund › Cohorts, the investor side of Investor cohort access (canvas VF-19 to VF-26,
 * D6127-p3). The words and choices (fundCohortsModel.js), each board from its read (FundCohortsSection.jsx), the
 * request through the real container, the client paths, and the page wiring.
 *
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/fund_cohorts_9813.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createElement as h, act } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { mountContracts } from './_contracts_dom.mjs';
import { codeOnly } from './_codeOnly.mjs';
import {
  CARD_FIELDS, cardOf, cohortHash, countLine, daysLeft, grantRow, introFailure, introState, messageCheck, readProblem,
  weekCell, weekSummary,
} from '../src/pages/investor/fund/fundCohortsModel.js';
import FundCohortsSection, {
  CohortsListView, CohortVenturesView, IntroSheet, VentureCard,
} from '../src/pages/investor/fund/FundCohortsSection.jsx';
import { investorCohortsMeApi } from '../src/lib/api/investorCohortsMe.js';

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
const err = (status, code) => Object.assign(new Error(code || 'x'), { status, code, data: { error: code } });

const TODAY = '2026-11-29';
const G1 = { uid: 'g-1', cohort: { id: 12, label: '[October 2026] cohort' }, state: 'active', nda_state: 'signed', scope: ['summary', 'weekly_progress'], granted_at: '2026-10-01 09:00:00', ends_at: '2027-03-31' };
const G2 = { uid: 'g-2', cohort: { id: 15, label: '[January 2027] cohort' }, state: 'waits_for_nda', nda_state: 'sent', scope: ['summary'], granted_at: '2026-11-24 09:00:00', ends_at: '2027-06-30' };
const W = (s) => s.split('').map((x, i) => ({ week: i + 1, status: { P: 'passed', G: 'grace', F: 'failed', N: 'pending' }[x], deliverables_done: 2, deliverables_required: 4 }));
const VA = { founder_user_id: 101, founder_name: '[Founder A]', venture: { name: '[Venture A]', tagline: '[Scheduling for field teams]', sector: '[Workflow automation]', stage: 'Build' }, weeks: W('PPPGPPN'), intro: { uid: 'i-1', state: 'pending' } };
const VB = { founder_user_id: 102, founder_name: '[Founder B]', venture: { name: '[Venture B]', tagline: null, sector: null, stage: 'Validate' }, weeks: W('PPPPPFN'), intro: null };
const VD = { founder_user_id: 104, founder_name: '[Founder D]', venture: null, weeks: W('PPFGPPN'), intro: null };
const VEN = { cohort: { id: 12, label: '[October 2026] cohort' }, scope: ['summary', 'weekly_progress'], ventures: [VA, VB, VD] };

test('the model: each refusal in the canvas words with who can fix it, 503 and a bad link apart from them', () => {
  // Mutation checked: nda_required mapped to the not_assigned words → the nda title assert fails.
  const cases = [
    ['not_verified', 403, 'Cohort access is for verified investors', 'You fix it: finish verification in Account › Trust', 'Open Trust'],
    ['program_entitlement_required', 403, 'Investor cohort access is not in force on your account', 'HQ fixes it · see Program access in Account', 'Program access'],
    ['not_assigned', 403, 'Your access to this cohort has ended', 'HQ can give a new grant', 'Contact HQ'],
    ['nda_required', 403, 'Sign the cohort NDA before you read this cohort', 'You fix it: check your email', null],
  ];
  for (const [code, status, title, who, action] of cases) {
    const p = readProblem(err(status, code));
    assert.deepEqual([p.kind, p.title, p.who, p.action?.label ?? null], ['refused', title, who, action], code);
  }
  assert.doesNotMatch(readProblem(err(403, 'program_entitlement_required')).title, /access access/);
  const u = readProblem(err(503, 'program_entitlement_unavailable'));
  assert.deepEqual([u.kind, u.title], ['unavailable', 'Access could not be checked']);
  assert.match(u.detail, /This is not a refusal/);
  assert.deepEqual([readProblem(err(400, 'bad_cycle_id')).kind, readProblem(err(400, 'bad_cycle_id')).title], ['invalid', 'This cohort link is not valid']);
  assert.equal(readProblem(err(500)).title, 'Your cohorts could not be read');
  assert.equal(readProblem(err(500), 'ventures').title, 'The ventures could not be read');
  assert.deepEqual(cohortHash('#cohorts/12'), { view: 'cohort', cycleId: '12' });
  assert.deepEqual(cohortHash('#cohorts'), { view: 'list', cycleId: null });
  assert.deepEqual(cohortHash('#fund'), { view: 'list', cycleId: null });
});

test('the model: a grant row, the days left counted with the last day in, and the week words', () => {
  const a = grantRow(G1, TODAY);
  assert.deepEqual([a.label, a.state.text, a.nda.text, a.shares, a.granted, a.last, a.left, a.open],
    ['[October 2026] cohort', 'Active', 'Signed', ['Summary', 'Weekly progress'], '1 Oct 2026', '31 Mar 2027', '122 days left', true]);
  const b = grantRow(G2, TODAY);
  assert.deepEqual([b.state.text, b.nda.text, b.open], ['Waiting for your NDA signature', 'Sent · check your email', false]);
  assert.match(b.waitText, /Check your email for the NDA/);
  assert.equal(grantRow({ ...G2, nda_state: 'not_sent' }, TODAY).waitText, 'HQ has not sent the NDA yet. HQ sends it.');
  assert.equal(daysLeft('2026-11-29', TODAY), 0);
  assert.equal(grantRow({ ...G1, ends_at: TODAY }, TODAY).left, 'last day today');
  assert.equal(grantRow({ ...G1, ends_at: null }, TODAY).last, null, 'never a guessed day');
  assert.deepEqual(weekCell({ week: 4, status: 'grace', deliverables_done: 2, deliverables_required: 4 }).name, 'Week 4, Grace, 2 of 4 deliverables');
  assert.equal(weekCell({ week: 7, status: 'pending', deliverables_done: 0, deliverables_required: 4 }).of, '0 of 4 deliverables', 'a recorded 0');
  assert.equal(weekSummary(W('PPPGPPN')), 'Weeks: 5 passed · 1 grace · 1 pending');
  assert.equal(countLine([VA, VB]), '2 founders in this cohort you can read');
  assert.deepEqual([introState(null).ask, introState({ state: 'pending' }).ask, introState({ state: 'accepted' }).text, introState({ state: 'declined' }).text],
    [true, false, 'Accepted · the founder will write to you', 'Declined']);
});

test('the model: the counter refuses over 1,000, and each failed request keeps or closes the sheet', () => {
  // Mutation checked: `n > NOTE_MAX` turned into `n >= NOTE_MAX` → the 1,000 exactly assert fails.
  assert.deepEqual([messageCheck('').count, messageCheck('').over], ['0 / 1,000', 0]);
  assert.deepEqual([messageCheck('x'.repeat(1000)).over, messageCheck('x'.repeat(1000)).error], [0, null]);
  const over = messageCheck('x'.repeat(1046));
  assert.deepEqual([over.count, over.over, over.error], ['1,046 / 1,000', 46, 'The message is over 1,000 characters. Shorten it by 46.']);
  assert.deepEqual([introFailure(err(409, 'already_requested')).kind, introFailure(err(409, 'already_requested')).close], ['already', true]);
  assert.deepEqual([introFailure(err(404, 'founder_not_in_cohort')).kind, introFailure(err(404, 'founder_not_in_cohort')).close], ['gone', true]);
  assert.deepEqual([introFailure(err(500)).kind, introFailure(err(500)).close, introFailure(err(500)).title], ['failed', false, 'Your request was not sent']);
  assert.match(introFailure(err(500)).detail, /Your message is kept here/);
  assert.equal(introFailure(err(400, 'message_too_long')).close, false);
});

test('no field that would reveal a hidden founder or an email is ever drawn', () => {
  // Mutation checked: cardOf copying every key → the email and the hidden flag reach the markup and fail.
  const leaky = { ...VB, founder_email: 'b@example.com', email: 'b@example.com', phone: '+1 555 0100', hidden: true, hidden_from_you: 1,
    venture: { ...VB.venture, email: 'v@example.com' }, intro: { uid: 'i', state: 'pending', investor_email: 'me@example.com' } };
  assert.deepEqual(Object.keys(cardOf(leaky)).sort(), [...CARD_FIELDS].sort());
  const markup = html(h(VentureCard, { v: leaky, scope: ['summary', 'weekly_progress'] }));
  assert.doesNotMatch(markup, /@example\.com|555 0100/);
  assert.doesNotMatch(words(markup), /hidden|\bhid\b/i);
  const page = words(html(h(CohortVenturesView, { grant: G1, read: { kind: 'ready', value: { ...VEN, ventures: [leaky] } }, today: TODAY })));
  assert.doesNotMatch(page, /@|hid|hidden|chose not/i);
  const empty = words(html(h(CohortVenturesView, { grant: G1, read: { kind: 'ready', value: { ...VEN, ventures: [] } }, today: TODAY })));
  assert.match(empty, /No ventures to show in this cohort yet Ventures appear once their founders start Week 1\./);
  assert.doesNotMatch(empty, /hid|hidden/i);
});

test('VF-19, VF-22: the grants, Open ventures as the primary, the NDA wait, and the empty state with Contact HQ', () => {
  const markup = html(h(CohortsListView, { read: { kind: 'ready', items: [G1, G2] }, today: TODAY }));
  const w = words(markup);
  assert.match(w, /Cohorts shared with you HQ shares a Lab cohort with you\. You read what the grant shares after you sign its NDA\./);
  assert.match(w, /\[October 2026\] cohort ✓ Active Cohort dates ◇ read change NDA ✓ Signed Signed on ◇ read change Shares Summary · Weekly progress Access granted 1 Oct 2026 Last day 31 Mar 2027 inclusive · 122 days left Ventures shown after opening ◇ count on \/me Open ventures/);
  assert.match(markup, /href="#cohorts\/12"[^>]*data-testid="cohort-open-12">Open ventures</);
  assert.doesNotMatch(markup, /cohort-open-15/);
  assert.match(w, /\[January 2027\] cohort ◷ Waiting for your NDA signature .*NDA ◷ Sent · check your email .*✉ Check your email for the NDA\. The ventures open after it is signed\./);
  assert.match(w, /What a grant never shares\. A founder’s email address or phone/);
  assert.match(w, /◇ ended grants on \/me/);
  const empty = words(html(h(CohortsListView, { read: { kind: 'ready', items: [] }, today: TODAY })));
  assert.match(empty, /No cohort is shared with you yet HQ shares a Lab cohort with verified investors\. Contact HQ/);
  assert.match(html(h(CohortsListView, { read: { kind: 'ready', items: [] }, today: TODAY })), /href="\/help"/);
});

test('VF-23, VF-23B: each refusal shows its words and who can fix it; a failed read is Unavailable, never none', () => {
  const refused = words(html(h(CohortsListView, { read: { kind: 'failed', problem: readProblem(err(403, 'program_entitlement_required')) }, today: TODAY })));
  assert.match(refused, /Refused Investor cohort access is not in force on your account HQ grants the program, or an Investor licence makes your account eligible\. Your fund workspace is not affected\. HQ fixes it · see Program access in Account Program access/);
  assert.doesNotMatch(refused, /No cohort is shared|What a grant never shares/);
  const nda = words(html(h(CohortVenturesView, { grant: G2, read: { kind: 'failed', problem: readProblem(err(403, 'nda_required'), 'ventures') }, today: TODAY })));
  assert.match(nda, /Refused Sign the cohort NDA before you read this cohort HQ emailed the NDA\. The ventures open once it is signed\. You fix it: check your email ◇ sign link/);
  const down = words(html(h(CohortsListView, { read: { kind: 'failed', problem: readProblem(err(500)) }, today: TODAY, onRetry() {} })));
  assert.match(down, /Unavailable Your cohorts could not be read Not “no cohort shared”\. The rest of the workspace still works\. Try again/);
  const bad = words(html(h(CohortVenturesView, { read: { kind: 'failed', problem: readProblem(err(400, 'bad_cycle_id'), 'ventures') }, today: TODAY })));
  assert.match(bad, /Refused This cohort link is not valid .*← Back to Cohorts/);
  assert.doesNotMatch(bad, /Try again/);
});

test('VF-20, VF-20B, VF-23C: the cards, Not recorded beside Not in this grant, and loading holds the count and Ask back', () => {
  const markup = html(h(CohortVenturesView, { grant: G1, read: { kind: 'ready', value: VEN }, today: TODAY }));
  const w = words(markup);
  assert.match(w, /← Cohorts \[October 2026\] cohort Shares Summary · Weekly progress · last day of access 31 Mar 2027 \(122 days left\) 3 founders in this cohort you can read/);
  assert.match(w, /\[Founder A\] \[Venture A\] \[Scheduling for field teams\] Sector \[Workflow automation\] Stage Build/);
  assert.match(markup, /role="list" aria-label="Weekly progress, Week 1 to Week 7"/);
  assert.match(markup, /aria-label="Week 4, Grace, 2 of 4 deliverables"/);
  assert.match(w, /Weeks: 5 passed · 1 grace · 1 pending · Week 1 → Week 7 recorded/);
  assert.match(w, /◷ Asked, waiting for the founder Asked on ◇ read change: not on the ventures read · one request per founder/);
  assert.match(w, /\[Founder B\] \[Venture B\] Tagline not recorded Sector Not recorded Stage Validate/);
  assert.match(w, /\[Founder D\] Venture not recorded yet The founder has no venture on the platform yet\./);
  assert.match(markup, /data-testid="ask-102"[^>]*>Ask for an introduction</);
  assert.doesNotMatch(markup, /data-testid="ask-101"/);
  const sumOnly = words(html(h(VentureCard, { v: VB, scope: ['summary'] })));
  assert.match(sumOnly, /Weekly progress is not in this grant/);
  assert.doesNotMatch(sumOnly, /Not recorded Weekly|Weeks:/);
  const weekOnly = words(html(h(VentureCard, { v: { ...VB, venture: undefined }, scope: ['weekly_progress'] })));
  assert.match(weekOnly, /Founder \[Founder B\] Summary is not in this grant/);
  assert.doesNotMatch(weekOnly, /Venture not recorded/);
  assert.match(words(html(h(VentureCard, { v: { ...VB, weeks: [] }, scope: ['weekly_progress'] }))), /No week recorded yet/);
  const loading = html(h(CohortVenturesView, { grant: G1, read: { kind: 'loading' }, today: TODAY }));
  assert.match(words(loading), /Reading the ventures…/);
  assert.doesNotMatch(loading, /cohort-count|Ask for an introduction|0 founders/);
});

test('VF-21: the sheet says contact goes one way, counts to 1,000, draws the Eadwyn draft as ◇ only, and Send is off over the limit', () => {
  const at = (form) => html(h(IntroSheet, { cohortLabel: '[October 2026] cohort', founder: VB, form, onText() {}, onSend() {}, onClose() {} }));
  const fresh = at({ text: '', busy: false, error: null });
  const w = words(fresh);
  assert.match(w, /Introduction request · \[October 2026\] cohort Ask \[Founder B\] for an introduction/);
  assert.match(w, /Your email address goes to them only if they accept, and they write first\. You never receive their address here\./);
  assert.match(w, /One request per founder on this grant\. 0 \/ 1,000/);
  assert.match(w, /Eadwyn · draft a message ◇ Eadwyn draft route Not a control yet/);
  assert.doesNotMatch(fresh, /<button[^>]*>[^<]*(Accept|Discard)</, 'the draft has no working control');
  const over = at({ text: 'x'.repeat(1046), busy: false, error: null });
  assert.match(words(over), /1,046 \/ 1,000 .*The message is over 1,000 characters\. Shorten it by 46\./);
  assert.match(over, /<button[^>]*disabled=""[^>]*data-testid="intro-send"/);
  const sending = at({ text: 'Hello', busy: true, error: null });
  assert.match(sending, /disabled=""[^>]*data-testid="intro-send">Sending…</);
});

test('the request through the container: the message is sent, the card changes after the 201, and a failure keeps the text', async () => {
  // Mutation checked: the catch clearing form.text → the kept-text assert fails; askIntro without the message → the sent assert fails.
  const sent = [];
  let fail = true;
  const client = {
    grants: async () => ({ items: [G1] }),
    ventures: async () => VEN,
    askIntro: async (id, founder, message) => { sent.push([id, founder, message]); if (fail) throw err(500); return { intro: { uid: 'i-9', founder_user_id: founder, state: 'pending' } }; },
  };
  const m = await mountContracts(h(FundCohortsSection, { client, now: () => TODAY }), '/spinout-lab/investor-workspace#cohorts/12');
  try {
    await m.flush(); await m.flush();
    assert.match(m.text(), /3 founders in this cohort you can read/);
    await m.click('Ask for an introduction');
    const byId = (id) => m.nodes().find((n) => m.props(n)?.['data-testid'] === id);
    await act(async () => { m.props(byId('intro-message')).onChange({ target: { value: 'Hello from [Investor A]' } }); });
    await m.click('Send request');
    await m.flush();
    assert.deepEqual(sent, [['12', 102, 'Hello from [Investor A]']]);
    assert.match(m.text(), /Your request was not sent.*Your message is kept here\. Nothing reached the founder\./);
    assert.equal(m.props(byId('intro-message')).value, 'Hello from [Investor A]');
    fail = false;
    await m.click('Send request');
    await m.flush();
    assert.equal(sent.length, 2);
    assert.match(m.text(), /Request sent to \[Founder B\]\./);
    assert.doesNotMatch(m.text(), /Ask \[Founder B\] for an introduction/);
    assert.equal(m.nodes().some((n) => m.props(n)?.['data-testid'] === 'ask-102'), false);
  } finally { await m.unmount(); }
});

test('the request through the container: 409 closes the sheet and reads the cohort again; over 1,000 never sends', async () => {
  let reads = 0;
  const sent = [];
  const client = {
    grants: async () => ({ items: [G1] }),
    ventures: async () => { reads += 1; return reads > 1 ? { ...VEN, ventures: [VA, { ...VB, intro: { uid: 'i-2', state: 'pending' } }, VD] } : VEN; },
    askIntro: async (...a) => { sent.push(a); throw err(409, 'already_requested'); },
  };
  const m = await mountContracts(h(FundCohortsSection, { client, now: () => TODAY }), '/spinout-lab/investor-workspace#cohorts/12');
  try {
    await m.flush(); await m.flush();
    await m.click('Ask for an introduction');
    const byId = (id) => m.nodes().find((n) => m.props(n)?.['data-testid'] === id);
    await act(async () => { m.props(byId('intro-message')).onChange({ target: { value: 'x'.repeat(1001) } }); });
    assert.equal(m.props(byId('intro-send')).disabled, true);
    await act(async () => { m.props(byId('intro-send')).onClick(); });
    assert.equal(sent.length, 0, 'over the limit nothing is sent');
    await act(async () => { m.props(byId('intro-message')).onChange({ target: { value: 'Hello' } }); });
    await m.click('Send request');
    await m.flush(); await m.flush();
    assert.equal(sent.length, 1);
    assert.equal(reads, 2);
    assert.match(m.text(), /You already asked this founder\. Your earlier request stands\./);
    assert.equal(m.nodes().some((n) => m.props(n)?.['data-testid'] === 'intro-sheet'), false);
  } finally { await m.unmount(); }
});

test('the list through the container: the grants read, and a refusal on the ventures keeps the Cohorts link', async () => {
  const client = { grants: async () => ({ items: [G1, G2] }), ventures: async () => { throw err(403, 'not_assigned'); }, askIntro: async () => ({}) };
  const list = await mountContracts(h(FundCohortsSection, { client, now: () => TODAY }), '/spinout-lab/investor-workspace#cohorts');
  try {
    await list.flush();
    assert.match(list.text(), /\[October 2026\] cohort.*\[January 2027\] cohort/);
  } finally { await list.unmount(); }
  const one = await mountContracts(h(FundCohortsSection, { client, now: () => TODAY }), '/spinout-lab/investor-workspace#cohorts/12');
  try {
    await one.flush(); await one.flush();
    assert.match(one.text(), /← Cohorts.*Your access to this cohort has ended.*HQ can give a new grant/);
    assert.doesNotMatch(one.text(), /founders in this cohort/);
  } finally { await one.unmount(); }
});

test('the client calls the mounted investor routes; the page keeps the program gate and hides the section from admins', () => {
  const api = readFileSync(new URL('../src/lib/api/investorCohortsMe.js', import.meta.url), 'utf8');
  assert.match(api, /const BASE = '\/investor-cohorts\/me';/);
  assert.match(api, /request\(`\$\{BASE\}\/\$\{enc\(String\(cycleId\)\)\}\/ventures`\)/);
  assert.match(api, /method: 'POST',\s*body: JSON\.stringify\(text \? \{ founder_user_id: founderUserId, message: text \} : \{ founder_user_id: founderUserId \}\)/);
  assert.equal(typeof investorCohortsMeApi.askIntro, 'function');
  const worker = readFileSync(new URL('../../cloudflare-worker/src/routes/investor_cohorts.ts', import.meta.url), 'utf8');
  for (const r of ["r.get('/me'", "r.get('/me/:cycleId/ventures'", "r.post('/me/:cycleId/intros'"]) assert.ok(worker.includes(r), `${r} is mounted`);
  // #5059: investors cannot reach the program while it is notready; this build keeps that gate.
  assert.match(src('lib/programGrants.js'), /\{ key: 'investor-cohorts', name: 'Investor cohort access', group: 'Access', grant: 'notready', note: 'Not built yet' \}/);
  const page = src('pages/SpinoutLabLpWorkspacePage.jsx');
  assert.match(page, /\{!isAdmin \? <FundCohortsSection \/> : null\}/);
  assert.match(page, /showCohorts=\{!isAdmin\}/);
  assert.match(page, /const anchor = hash && hash\.startsWith\('#cohorts\/'\) \? '#cohorts' : hash;/);
  const nav = src('pages/investor/fund/FundWorkspaceNavigation.jsx');
  assert.match(nav, /\.\.\.\(showCohorts \? \[\['#cohorts', 'Cohorts'\]\] : \[\]\)/);
  assert.match(nav, /'#history', '#cohorts',/);
  // No Eadwyn rail on this route (D6127, Q2 A): the section draws no rail of its own.
  assert.doesNotMatch(src('pages/investor/fund/FundCohortsSection.jsx'), /EadwynRail|AiRail/);
});
