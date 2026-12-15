/**
 * D8676 (#8676) — a plain /register asks who you are; a remembered role is confirmed, never assumed; a `?lane=` link
 * wins; Change role and browser Back move through history with focus and the visible role kept right.
 *
 *   · the model (`roleEntry`, `registerSearchFor`, `planFitsLane`, `chosenAgo`) and the five answers;
 *   · the role step mounted under a MemoryRouter with local registration fixtures (a fake device storage and clock):
 *     Founder → generic, Advisor → generic, a conflicting link, Back, and focus after switching;
 *   · LP sign in keeps its destination into the LP form;
 *   · RegisterPage is wired to the same hook and components (it reads `import.meta.env` and cannot be imported here).
 *
 * Run with:
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/register_role_8676.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom';
import { installDocument } from './_contracts_dom.mjs';
import {
  INTENT_TTL_MS, LANE_COPY, LANES, ROLE_CHOICES, ROLE_ORDER, ROLE_QUESTION, chosenAgo, planFitsLane, registerSearchFor,
  roleEntry,
} from '../src/lib/registerCopy.js';
import { RoleChip, RoleQuestion, useFocusRequest, useRegisterRole } from '../src/components/auth/RegisterRole.jsx';
import { destinationArea, signInContextFor } from '../src/lib/pendingNext.js';

const h = React.createElement;
const NOW = Date.UTC(2026, 11, 5, 12);
const HOUR = 60 * 60 * 1000;
const text = (n) => (n?.nodeType === 3 ? n.textContent : (n?.childNodes || []).map(text).join('') || n?.textContent || '');
const walk = (n) => [n, ...(n.childNodes || []).flatMap(walk)];
const props = (n) => Object.entries(n).find(([k]) => k.startsWith('__reactProps$'))?.[1] || {};
const settle = async () => { for (let i = 0; i < 4; i += 1) await act(async () => { await new Promise((r) => setImmediate(r)); }); };

// ------------------------------------------------------------------- model

test('the five answers keep Investor and LP apart, cover every lane, and say who is signing up', () => {
  assert.deepEqual([...ROLE_ORDER].sort(), [...LANES].sort());
  assert.notEqual(ROLE_CHOICES.investor.q, ROLE_CHOICES.lp.q);
  assert.match(ROLE_CHOICES.lp.q, /LP in an Axal VC fund/);
  assert.match(ROLE_CHOICES.investor.d, /companies/);
  assert.match(ROLE_CHOICES.lp.d, /commitment, calls and distributions/);
  assert.deepEqual(ROLE_ORDER.map((k) => ROLE_CHOICES[k].who), ['a founder', 'an investor', 'an LP', 'an operating partner', 'an advisor']);
});

test('roleEntry: a valid link is the form; anything else is the question, pre-selecting only a fresh remembered role', () => {
  const advisor = { lane: 'advisor', ts: NOW - 3 * HOUR };
  assert.deepEqual(roleEntry('', null, NOW), { step: 'question', lane: null, remembered: null }, 'fresh arrival: nothing selected');
  assert.deepEqual(roleEntry('', advisor, NOW), { step: 'question', lane: null, remembered: { lane: 'advisor', ago: '3 hours ago' } },
    'repeat arrival: the question, with the remembered role pre-selected, never its form');
  assert.deepEqual(roleEntry('?lane=investor', advisor, NOW), { step: 'form', lane: 'investor', remembered: null }, 'the link wins');
  assert.deepEqual(roleEntry('?lane=bogus', advisor, NOW), { step: 'question', lane: null, remembered: null }, 'an unknown lane asks fresh');
  assert.equal(roleEntry('', { lane: 'advisor', ts: NOW - INTENT_TTL_MS }, NOW).remembered, null, 'expired at 24 hours');
  assert.equal(roleEntry('', { lane: 'advisor', ts: NOW + HOUR }, NOW).remembered, null, 'a future time is not trusted');
  assert.equal(roleEntry('', { lane: 'advisor' }, NOW).remembered, null, 'no time, no memory');
  assert.equal(roleEntry('', { lane: 'nobody', ts: NOW }, NOW).remembered, null);
  assert.equal(roleEntry('', 'garbage', NOW).remembered, null);
});

test('chosenAgo says when on this device, in minutes or hours', () => {
  assert.equal(chosenAgo(NOW - 20_000, NOW), 'just now');
  assert.equal(chosenAgo(NOW - 60_000, NOW), '1 minute ago');
  assert.equal(chosenAgo(NOW - 59 * 60_000, NOW), '59 minutes ago');
  assert.equal(chosenAgo(NOW - HOUR, NOW), '1 hour ago');
  assert.equal(chosenAgo(NOW - 23 * HOUR, NOW), '23 hours ago');
});

test('registerSearchFor keeps the other parameters and drops a plan chosen for another role (owner Q3 A)', () => {
  const s = '?lane=advisor&plan=advisor%3Apro&interval=yearly&next=%2Flp-portal&product=spinout-lab';
  assert.equal(registerSearchFor(s, 'lp'), '?lane=lp&next=%2Flp-portal&product=spinout-lab', 'Advisor Pro never follows the LP');
  assert.equal(registerSearchFor(s, 'advisor'), '?lane=advisor&plan=advisor%3Apro&interval=yearly&next=%2Flp-portal&product=spinout-lab');
  assert.equal(registerSearchFor('?plan=founder%3Agrowth', 'founder'), '?lane=founder&plan=founder%3Agrowth');
  assert.equal(registerSearchFor(s, null), '?plan=advisor%3Apro&interval=yearly&next=%2Flp-portal&product=spinout-lab', 'the question keeps it until a role is chosen');
  assert.equal(registerSearchFor('?lane=founder', null), '');
  assert.equal(planFitsLane('investor:professional', 'investor'), true);
  assert.equal(planFitsLane('investor:professional', 'lp'), false, 'an LP buys no plan');
  assert.equal(planFitsLane('founder:growth', 'advisor'), false);
  assert.equal(planFitsLane('founder:growth', null), false);
});

// ------------------------------------------------------------- mounted flow

/** The role step as RegisterPage wires it, with the name and email the visitor types. */
function Flow({ storage, now, nav }) {
  const [form, setForm] = React.useState({ name: '', email: '' });
  const role = useRegisterRole({ storage, now: () => now, hasValues: !!(form.name || form.email) });
  const headingRef = React.useRef(null);
  useFocusRequest(() => headingRef.current, role.focusTarget === 'heading', role.clearFocus);
  nav.navigate = useNavigate();
  nav.location = useLocation();
  if (role.step === 'question') {
    return h(RoleQuestion, { preselect: role.preselect, remembered: role.remembered, focusChoice: role.focusTarget === 'choice',
      onFocused: role.clearFocus, onContinue: role.choose });
  }
  return h('div', null,
    h(RoleChip, { lane: role.lane, onChange: role.changeRole }),
    role.announcement ? h('p', { role: 'status', 'data-testid': 'register-role-changed' }, role.announcement) : null,
    h('h1', { ref: headingRef, tabIndex: -1, 'data-testid': 'register-title' }, LANE_COPY[role.lane].title),
    h('input', { 'data-testid': 'register-name', value: form.name, onChange: (e) => setForm((f) => ({ ...f, name: e.target.value })) }));
}

/** A device: what localStorage holds between visits. */
function device(entries = {}) {
  const store = new Map(Object.entries(entries).map(([k, v]) => [k, JSON.stringify(v)]));
  return { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k),
    intent: () => JSON.parse(store.get('gvpn:intent') || 'null') };
}

async function visit(url, storage, now = NOW) {
  const restore = installDocument('', { focus: true });
  const nav = {};
  const container = document.createElement('div'); document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => root.render(h(MemoryRouter, { initialEntries: [url] }, h(Flow, { storage, now, nav }))));
  await settle();
  const all = () => walk(container);
  const by = (id) => all().find((n) => props(n)['data-testid'] === id);
  const radio = (k) => walk(by(`register-role-${k}`)).find((n) => n.tagName === 'INPUT');
  const m = {
    nav, by, radio,
    has: (id) => !!by(id),
    text: (id) => text(by(id)),
    selected: () => ROLE_ORDER.filter((k) => by(`register-role-${k}`) && props(radio(k)).checked),
    // What has focus, by name: a node in this fake DOM is cyclic, so comparing nodes in an assert would print forever.
    focused: () => { const f = document.activeElement; if (!f) return null; const p = props(f);
      return p['data-testid'] || (p.name === 'register-role' ? `radio:${p.value}` : f.tagName); },
    url: () => nav.location.pathname + nav.location.search,
    pick: async (k) => { await act(async () => props(radio(k)).onChange({ target: { value: k } })); },
    continue: async () => { await act(async () => props(by('register-role-question')).onSubmit({ preventDefault() {} })); await settle(); },
    change: async () => { await act(async () => props(by('register-role-change')).onClick()); await settle(); },
    type: async (v) => { await act(async () => props(by('register-name')).onChange({ target: { value: v } })); },
    back: async () => { await act(async () => nav.navigate(-1)); await settle(); },
    close: async () => { await act(async () => root.unmount()); restore(); },
  };
  return m;
}

test('a fresh generic arrival chooses a role: nothing is selected, and Continue with none asks for one', async () => {
  const m = await visit('/register', device());
  try {
    assert.equal(m.text('register-role-title'), 'What brings you to Axal VC?');
    assert.equal(m.text('register-role-sub'), ROLE_QUESTION.fresh);
    assert.deepEqual(m.selected(), []);
    assert.equal(m.has('register-role-remembered'), false);
    assert.equal(m.text('register-role-continue'), 'Continue');
    await m.continue();
    assert.equal(m.text('register-role-error'), 'Choose the role you’re signing up for.');
    assert.equal(m.url(), '/register', 'no role was assumed');
    await m.pick('lp');
    assert.equal(m.text('register-role-continue'), 'Continue as an LP');
    await m.continue();
    assert.equal(m.url(), '/register?lane=lp');
    assert.equal(m.text('register-title'), 'Open your LP Account');
    assert.match(m.text('register-role-chip'), /Signing up as\s*an LP/);
  } finally { await m.close(); }
});

test('Founder → generic: the founder link is remembered, and a later plain /register asks with Founder pre-selected', async () => {
  const phone = device();
  let m = await visit('/register?lane=founder', phone, NOW);
  try { assert.equal(m.text('register-title'), 'Create your founder account'); } finally { await m.close(); }
  assert.deepEqual(phone.intent(), { lane: 'founder', ts: NOW });

  m = await visit('/register', phone, NOW + HOUR);
  try {
    assert.equal(m.has('register-title'), false, 'the remembered role never opens its form by itself');
    assert.deepEqual(m.selected(), ['founder']);
    assert.equal(m.text('register-role-sub'), 'Earlier on this device you chose Founder. Continue, or choose another role before you sign up.');
    assert.equal(m.text('register-role-remembered'), 'Chosen on this device 1 hour ago');
    assert.ok(m.by('register-role-founder').childNodes.some((n) => text(n).includes('Chosen on this device')), 'the tag is on the founder answer');
    assert.equal(m.text('register-role-continue'), 'Continue as a founder');
    await m.continue();
    assert.equal(m.url(), '/register?lane=founder');
    assert.match(m.text('register-role-chip'), /Signing up as\s*a founder/);
  } finally { await m.close(); }
});

test('Advisor → generic: the remembered Advisor can be changed before anything is sent', async () => {
  const phone = device();
  let m = await visit('/register?lane=advisor', phone, NOW);
  await m.close();
  m = await visit('/register', phone, NOW + 3 * HOUR);
  try {
    assert.deepEqual(m.selected(), ['advisor']);
    assert.equal(m.text('register-role-remembered'), 'Chosen on this device 3 hours ago');
    await m.pick('investor');
    assert.deepEqual(m.selected(), ['investor']);
    assert.equal(m.text('register-role-continue'), 'Continue as an investor');
    await m.continue();
    assert.equal(m.url(), '/register?lane=investor');
    assert.equal(m.text('register-title'), 'Create your investor account');
    assert.equal(phone.intent().lane, 'investor', 'the new choice replaces the remembered one');
  } finally { await m.close(); }
});

test('a conflicting explicit link wins with no prompt, and the chip says which role is used', async () => {
  const phone = device({ 'gvpn:intent': { lane: 'advisor', ts: NOW - HOUR } });
  const m = await visit('/register?lane=investor', phone, NOW);
  try {
    assert.equal(m.has('register-role-question'), false);
    assert.equal(m.text('register-title'), 'Create your investor account');
    assert.match(m.text('register-role-chip'), /Signing up as\s*an investor/);
    assert.deepEqual(phone.intent(), { lane: 'investor', ts: NOW });
  } finally { await m.close(); }
  const odd = await visit('/register?lane=bogus', device({ 'gvpn:intent': { lane: 'advisor', ts: NOW - HOUR } }), NOW);
  try { assert.deepEqual(odd.selected(), [], 'an unknown lane asks with nothing selected'); } finally { await odd.close(); }
});

test('Change role and Back: the question has the current role selected and focused; the new form keeps values, announces and focuses its heading', async () => {
  const m = await visit('/register', device(), NOW);
  try {
    await m.pick('founder');
    await m.continue();
    assert.equal(m.url(), '/register?lane=founder');
    assert.equal(m.has('register-role-changed'), false, 'a first choice is not a change');
    assert.equal(m.focused(), 'register-title', 'focus moves to the form heading after choosing');
    await m.type('[Maya Ruiz]');

    await m.change();
    assert.equal(m.url(), '/register', 'Change role is its own history entry');
    assert.deepEqual(m.selected(), ['founder'], 'the current role is selected');
    assert.equal(m.focused(), 'radio:founder', 'and focused');
    assert.equal(m.has('register-role-remembered'), false, 'this visit\'s own choice needs no tag');

    await m.pick('investor');
    await m.continue();
    assert.equal(m.url(), '/register?lane=investor');
    assert.equal(m.text('register-role-changed'), 'Role changed to investor. Your name and email are kept.');
    assert.equal(props(m.by('register-name')).value, '[Maya Ruiz]', 'the typed name is kept');
    assert.equal(m.focused(), 'register-title');
    assert.match(m.text('register-role-chip'), /an investor/);

    await m.back();
    assert.equal(m.url(), '/register', 'browser Back returns to the question');
    assert.deepEqual(m.selected(), ['investor'], 'with the role just used selected');
    assert.equal(m.focused(), 'radio:investor');

    await m.back();
    assert.equal(m.url(), '/register?lane=founder', 'and then to the founder form');
    assert.equal(m.text('register-title'), 'Create your founder account');
    assert.match(m.text('register-role-chip'), /a founder/, 'the visible role follows Back');
    assert.equal(m.text('register-role-changed'), 'Role changed to founder. Your name and email are kept.');
    assert.equal(props(m.by('register-name')).value, '[Maya Ruiz]');
    assert.equal(m.focused(), 'register-title');
  } finally { await m.close(); }
});

// ------------------------------------------------------------ LP destination

test('LP sign in keeps its destination: the sign-up link opens the LP form and returns to the LP workspace', () => {
  const ctx = signInContextFor('/lp-portal');
  assert.equal(ctx.registerHref, '/register?lane=lp&next=%2Flp-portal');
  assert.equal(ctx.area.name, 'the LP workspace');
  assert.equal(ctx.area.registerLabel, 'Create an LP account');
  assert.equal(destinationArea('/lp-portal').who, 'You need an LP account.');
  assert.equal(signInContextFor('/grow').registerHref, '/register?next=%2Fgrow', 'other areas are unchanged');
  assert.equal(signInContextFor('https://evil.example/lp-portal'), null, 'an unsafe next names no area');
  assert.equal(roleEntry(new URL(ctx.registerHref, 'https://x.test').search, { lane: 'advisor', ts: NOW - HOUR }, NOW).lane, 'lp',
    'the owner\'s 26 Nov sequence: a remembered Advisor does not head the LP sign-up');
});

// -------------------------------------------------------- RegisterPage wiring

test('RegisterPage is wired to the role step: the question, the chip, focus, the LP alternative and the steps below the actions', () => {
  const page = readFileSync(new URL('../src/pages/RegisterPage.jsx', import.meta.url), 'utf8');
  assert.match(page, /const role = useRegisterRole\(\{ hasValues: !!\(form\.name\.trim\(\) \|\| form\.email\.trim\(\)\) \}\);/);
  assert.match(page, /const lane = role\.lane;/);
  assert.doesNotMatch(page, /laneForVisit/, 'a remembered lane no longer heads the form');
  assert.match(page, /step === 1 && role\.step === 'question' && \(\s*<RoleQuestion preselect=\{role\.preselect\} remembered=\{role\.remembered\} focusChoice=\{role\.focusTarget === 'choice'\}/);
  assert.match(page, /<RoleChip lane=\{lane\} onChange=\{role\.changeRole\} \/>/);
  assert.match(page, /useFocusRequest\(\(\) => headingRef\.current, role\.focusTarget === 'heading', role\.clearFocus\)/);
  // #10245 (D10245): the form's title is the page's <h1>, and the page focuses it on arrival too.
  assert.match(page, /<h1 ref=\{headingRef\} tabIndex=\{-1\}/);
  assert.match(page, /useArrivalFocus\(\(\) => headingRef\.current\);/);
  assert.match(page, /LinkComponent=\{Link\} titleRef=\{headingRef\}/);
  assert.match(page, /const planIntent = chosenPlan && lane && planFitsLane\(chosenPlan\.planKey, lane\) \? chosenPlan : null;/);
  assert.match(page, /lane === 'lp' && \([\s\S]*?role\.choose\('investor'\)[\s\S]*?ROLE_QUESTION\.lpAlternativeAction/);
  const form = page.indexOf('<form noValidate className="space-y-4"');
  const steps = page.indexOf('data-testid="register-membership-steps"');
  const name = page.indexOf('id="register-name"');
  assert.ok(form > 0 && steps > form, 'the membership steps sit below the form, in the disclosure');
  assert.ok(page.indexOf('>What happens after you sign up</b>') > form, 'the disclosure is below the form');
  assert.ok(page.indexOf('data-testid="register-short"') < name, 'one short line above the first field');
  const login = readFileSync(new URL('../src/pages/LoginPage.jsx', import.meta.url), 'utf8');
  assert.match(login, /\{context\?\.area\.registerLabel \|\| 'Create an account'\}/);
});
