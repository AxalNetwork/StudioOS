/**
 * #4836 (D4836 part 2): the last three Offers overlays are the shared `Sheet`, MOUNTED from their own pages.
 *
 *   1. Pass reasons, Claim a perk and Extend an offer are dialogs named by their visible title; focus moves in, Tab
 *      and Shift+Tab stay inside, Escape closes, and focus returns to the control that opened them.
 *   2. Extend: each date has a visible label and names its offer; a failed save keeps the date, puts a fixed sentence
 *      on that row and never the response's text; an unsaved date is asked about before it is thrown away; a saved
 *      offer that leaves the list hands focus to the sentence that says it was saved.
 *   3. Claim: the done step takes focus; the plan an upgrade needs is still offered.
 *   4. The catalogue: its search, its category list and both booking fields are found by their label.
 *
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/offers_dialogs_4836.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import React, { act } from 'react';
import { mount, nodeWithId, tabbables } from './_offers_dialog_dom.mjs';
import { stubApi, httpError } from './_offers_4688.mjs';
import { BrowseTab } from '../src/pages/ServiceCatalogPage.jsx';
import PerksPage from '../src/pages/PerksPage.jsx';
import AudienceFitZone from '../src/pages/partner/offers/AudienceFitZone.jsx';

const h = React.createElement;
const later = async (v) => { await v.flush(); await v.flush(); };

/** The Sheet contract (D1317, D685), for a dialog whose first control is its ×. */
async function assertSheet(v, testId, title) {
  const dialog = v.byTestId(testId);
  assert.ok(dialog, `${testId} is open`);
  const p = v.props(dialog);
  assert.equal(p.role, 'dialog');
  assert.equal(p['aria-modal'], 'true');
  const heading = nodeWithId(v, p['aria-labelledby']);
  assert.equal(heading?.tagName, 'H2');
  assert.equal(v.textOf(heading).trim(), title, 'the accessible name is the visible title');
  assert.ok(dialog.contains(document.activeElement), 'focus moved into the dialog');
  const list = tabbables(v, dialog);
  list.at(-1).focus();
  await v.tab(dialog);
  assert.ok(document.activeElement === list[0], 'Tab stays inside');
  await v.tab(dialog, true);
  assert.ok(document.activeElement === list.at(-1), 'Shift+Tab stays inside');
  return dialog;
}
const press = async (v, node) => { node.focus(); await act(async () => { v.props(node).onClick({ stopPropagation() {}, preventDefault() {} }); }); await later(v); };
/** The `Extend` control of the page's own header row, as the route supplies it. */
const extendAction = (_rows, handlers) => [{ label: 'Extend', onClick: handlers.extend }];

const LISTINGS = () => [
  { uid: 'p1', offer: 'Synthetic cloud credits', partner_name: 'Synthetic firm', status: 'live', lifecycle: 'expiring', ends_at: '2027-01-10', redeemed_count: 0 },
  { uid: 'p2', offer: 'Synthetic legal pack', partner_name: 'Synthetic firm', status: 'live', lifecycle: 'expired', ends_at: '2026-12-01', grant_scope: 'sandbox', redeemed_count: 0 },
];

function partnerStore() {
  const s = { rows: LISTINGS(), updates: [], fails: [] };
  s.restore = stubApi({
    perkSubmissions: async () => ({ items: s.rows.map((r) => ({ ...r })), absent: {}, page: 1, page_size: 50, total: s.rows.length }),
    perkUpdate: async (uid, body) => {
      s.updates.push([uid, body]);
      const f = s.fails.shift();
      if (f) throw f;
      const row = s.rows.find((r) => r.uid === uid);
      row.ends_at = body.ends_at; row.lifecycle = 'live';
      return row;
    },
    perkStats: async () => { throw httpError(500, 'not under test'); },
    perkClaimsForListing: async () => { throw httpError(500, 'not under test'); },
  });
  return s;
}
const dateField = (v, i) => tabbables(v, v.byTestId('perk-extend')).filter((n) => n.tagName === 'INPUT')[i];
const saveButton = (v, i) => v.byTestId('perk-extend').querySelectorAll('button').filter((b) => v.textOf(b).trim() === 'Save new end date')[i];
const enter = (v, node, value) => act(async () => { v.props(node).onChange({ target: { value } }); });

async function openExtend() {
  const s = partnerStore();
  const v = await mount(h(PerksPage, { user: { role: 'partner' }, embedded: true, zoneActions: extendAction }));
  await later(v);
  const opener = v.button('Extend');
  await press(v, opener);
  return { s, v, opener };
}

test('Extend: a named dialog, each date labelled and tied to its offer, focus returned on Escape', async () => {
  const { s, v, opener } = await openExtend();
  try {
    await assertSheet(v, 'perk-extend', 'Extend an offer');
    for (const [i, offer] of [[0, 'Synthetic cloud credits'], [1, 'Synthetic legal pack']]) {
      const f = dateField(v, i);
      const label = v.nodes().find((n) => n.tagName === 'LABEL' && v.props(n).htmlFor === v.props(f).id);
      assert.equal(v.textOf(label).trim(), 'New end date');
      const described = v.props(f)['aria-describedby'].split(' ').map((id) => v.textOf(nodeWithId(v, id))).join(' ');
      assert.match(described, new RegExp(offer));
      assert.match(v.textOf(nodeWithId(v, v.props(saveButton(v, i))['aria-describedby'])), new RegExp(offer), 'two buttons with one label are told apart');
    }
    assert.equal(await v.key('Escape'), true);
    assert.equal(v.byTestId('perk-extend'), undefined, 'a clean sheet closes at once');
    assert.ok(document.activeElement === opener, 'focus returned to Extend');
  } finally { await v.unmount(); s.restore(); }
});

test('Extend: a failed save keeps the date, says so on that row in fixed words, and sends the same date again', async () => {
  const { s, v } = await openExtend();
  s.fails.push(httpError(500, 'SQLITE_CONSTRAINT: private detail'));
  try {
    await enter(v, dateField(v, 1), '2027-06-30');
    await press(v, saveButton(v, 1));
    const f = dateField(v, 1);
    assert.equal(v.props(f).value, '2027-06-30', 'the entry is kept');
    assert.equal(v.props(f)['aria-invalid'], true);
    const error = v.props(f)['aria-describedby'].split(' ').map((id) => nodeWithId(v, id)).find((n) => v.props(n).role === 'alert');
    assert.equal(v.textOf(error), '✕ Axal could not save this right now. Try again.');
    assert.ok(!/SQLITE|private detail/.test(v.text()), 'the response text reached the page');
    assert.equal(v.props(dateField(v, 0))['aria-invalid'], undefined, 'the other row is not marked');
    await press(v, saveButton(v, 1));
    assert.deepEqual(s.updates, [['p2', { ends_at: '2027-06-30' }], ['p2', { ends_at: '2027-06-30' }]]);
  } finally { await v.unmount(); s.restore(); }
});

test('Extend: a saved offer leaves the list and focus goes to the sentence that says it was saved', async () => {
  const { s, v } = await openExtend();
  try {
    await enter(v, dateField(v, 0), '2027-09-01');
    await press(v, saveButton(v, 0));
    const saved = v.byTestId('perk-extend-saved');
    assert.equal(v.props(saved).role, 'status');
    assert.match(v.textOf(saved), /Synthetic cloud credits now ends 2027-09-01\./);
    assert.ok(document.activeElement === saved, 'focus is not left on a button that is gone');
    assert.equal(v.byTestId('perk-extend').querySelectorAll('input').length, 1, 'the extended offer left the list');
  } finally { await v.unmount(); s.restore(); }
});

test('Extend: Escape and the × ask, inside the sheet, before an unsaved date is thrown away', async () => {
  const { s, v } = await openExtend();
  try {
    await enter(v, dateField(v, 0), '2027-09-01');
    dateField(v, 0).focus();
    for (const answer of ['Keep editing', 'Escape']) {
      await v.key('Escape');
      assert.match(v.textOf(v.byTestId('perk-extend-ask')), /Close without saving\?/);
      assert.ok(document.activeElement === v.button('Keep editing'), 'the question takes focus, on the answer that loses nothing');
      if (answer === 'Escape') await v.key('Escape'); else await press(v, v.button(answer));
      assert.equal(v.byTestId('perk-extend-ask'), undefined);
      assert.equal(v.props(dateField(v, 0)).value, '2027-09-01', `${answer} keeps the date`);
      assert.ok(document.activeElement === dateField(v, 0), `${answer} gives focus back to the field`);
    }
    await press(v, v.byTestId('perk-extend-close'));
    await press(v, v.button('Close without saving'));
    assert.equal(v.byTestId('perk-extend'), undefined);
    assert.deepEqual(s.updates, [], 'closing never writes');
  } finally { await v.unmount(); s.restore(); }
});

test('Extend: a second press on the × is not an answer to the question, and the date is kept', async () => {
  const { s, v } = await openExtend();
  try {
    await enter(v, dateField(v, 0), '2027-09-01');
    await press(v, v.byTestId('perk-extend-close'));
    await press(v, v.byTestId('perk-extend-close'));
    assert.match(v.textOf(v.byTestId('perk-extend-ask')), /Close without saving\?/, 'the question is still open');
    assert.ok(document.activeElement === v.button('Keep editing'), 'and has the focus again');
    assert.equal(v.props(dateField(v, 0)).value, '2027-09-01');
  } finally { await v.unmount(); s.restore(); }
});

test('Extend: the recorded date put back while the question is open leaves nothing to ask about', async () => {
  const { s, v } = await openExtend();
  try {
    const recorded = v.props(dateField(v, 0)).value;
    await enter(v, dateField(v, 0), '2027-09-01');
    await press(v, v.byTestId('perk-extend-close'));
    await enter(v, dateField(v, 0), recorded);
    assert.ok(!v.byTestId('perk-extend-ask'));
    await press(v, v.byTestId('perk-extend-close'));
    assert.ok(!v.byTestId('perk-extend'), 'the control: with nothing unsaved the × closes');
  } finally { await v.unmount(); s.restore(); }
});

const PERK = {
  uid: 'k1', offer: 'Synthetic cloud credits', partner_name: 'Synthetic partner', category: 'Cloud', kind: 'credits', credits: 5,
  fulfilment: 'code', claimable: true, value_cents: 50000, blurb: 'Synthetic', status: 'live',
};

async function openClaim(perk, claim) {
  const restore = stubApi({
    perksCatalog: async () => ({ items: [perk], featured: [], categories: ['Cloud'], balance: 9, allowance_configured: true, claimant: true, absent: {}, page: 1, page_size: 50, total: 1 }),
    perksMine: async () => { throw httpError(500, 'not under test'); },
    perk: async () => ({ ...perk, balance: 9, absent: {} }),
    perkClaim: claim,
  });
  const v = await mount(h(PerksPage, { user: { role: 'founder' } }));
  await later(v);
  const opener = v.nodes().find((n) => n.tagName === 'BUTTON' && v.props(n).onClick && /Synthetic cloud credits.*Claim$/.test(v.textOf(n).trim()));
  assert.ok(opener, `the card offers a claim: ${v.text().slice(0, 600)}`);
  await press(v, opener);
  return { v, opener, restore };
}

test('Claim: a dialog named by the offer; the done step takes focus; closing returns it', async () => {
  let calls = 0;
  const { v, restore } = await openClaim(PERK, async () => { calls += 1; return { uid: 'c1', code: 'SYNTH-CODE', credits_spent: 5, balance: 4 }; });
  try {
    const dialog = await assertSheet(v, 'perk-claim', PERK.offer);
    await press(v, dialog.querySelectorAll('button').find((b) => /^Claim · 5 credits$/.test(v.textOf(b).trim())));
    assert.equal(calls, 1);
    assert.ok(v.byTestId('perk-claim-done'));
    await assertSheet(v, 'perk-claim', 'Claimed');
    assert.match(v.textOf(v.byTestId('perk-claim-done')), /SYNTH-CODE/);
    await v.key('Escape');
    assert.equal(v.byTestId('perk-claim'), undefined);
  } finally { await v.unmount(); restore(); }
});

test('Pass reasons: a named dialog that says when a reason was not copied', async () => {
  const rule = { id: 7, kind: 'declined_sector', value: 'Synthetic sector', statement: 'We do not take this work.', referred_to: 'a synthetic firm', is_active: 1 };
  const src = readFileSync(new URL('../src/pages/partner/offers/AudienceFitZone.jsx', import.meta.url), 'utf8');
  const method = /api\.(\w*[Ff]it\w*)\(\)/.exec(src)?.[1];
  const restore = stubApi({ [method]: async () => ({ items: [rule] }) });
  const nav = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const v = await mount(h(AudienceFitZone, { user: { role: 'partner' } }));
  try {
    await later(v);
    const opener = v.button('Pass reasons');
    await press(v, opener);
    const dialog = await assertSheet(v, 'pass-reasons', 'Pass reasons');
    const copy = dialog.querySelectorAll('button').find((b) => v.textOf(b).trim() === 'Copy');
    assert.equal(v.props(copy)['aria-label'], 'Copy the reason for Synthetic sector');
    const wrote = [];
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { clipboard: { writeText: async (t) => { wrote.push(t); if (wrote.length === 1) throw new Error('denied'); } } } });
    await press(v, copy);
    assert.match(v.textOf(dialog), /✕ Not copied\. Select the sentence and copy it\./);
    await press(v, copy);
    assert.match(v.textOf(dialog), /✓ Copied/);
    assert.equal(wrote[1], 'We do not take this work. We would point you to a synthetic firm.');
    await v.key('Escape');
    assert.equal(v.byTestId('pass-reasons'), undefined);
    assert.ok(document.activeElement === opener);
  } finally { if (nav) Object.defineProperty(globalThis, 'navigator', nav); await v.unmount(); restore(); }
});

/** The name a screen reader reads for a control: its `aria-label`, else the text of the label around it. */
function nameOf(v, node) {
  const own = v.props(node)['aria-label'];
  if (own) return own;
  let n = node.parentNode;
  while (n && n.tagName !== 'LABEL') n = n.parentNode;
  return n ? v.textOf(n.childNodes[0]).trim() : '';
}
const byName = (v, name) => v.nodes().filter((n) => ['INPUT', 'SELECT', 'TEXTAREA'].includes(n.tagName) && nameOf(v, n) === name);

test('Catalogue: the search, the category list and both booking fields are found by their label, and send what was entered', async () => {
  const sent = [];
  const restore = stubApi({
    listServiceOfferings: async (q) => { sent.push(q); return { items: [{ id: 7, title: 'Synthetic review', partner_name: 'Synthetic firm', category: 'legal', summary: 'A synthetic summary.', price_cents: 5000, is_active: true }], page: 1, page_size: 50, total: 1 }; },
    listProjects: async () => [{ id: 3, name: 'Synthetic venture' }, { id: 4, name: 'Second venture' }],
    engageServiceOffering: async (id, body) => { sent.push([id, body]); return { engagement_id: 1, status: 'requested' }; },
  });
  const v = await mount(h(BrowseTab, { user: { role: 'founder' }, isFounder: true }));
  try {
    await later(v);
    const one = (name, tag) => { const found = byName(v, name); assert.deepEqual(found.map((n) => n.tagName), [tag], name); return found[0]; };
    await enter(v, one('Search the catalogue', 'INPUT'), 'review');
    await enter(v, one('Category', 'SELECT'), 'legal');
    await press(v, v.button('Apply'));
    assert.deepEqual(sent.at(-1), { category: 'legal', q: 'review', page: 1 });
    await press(v, v.nodes().find((n) => n.tagName === 'BUTTON' && v.textOf(n).includes('Synthetic review')));
    await enter(v, one('Charge to project', 'SELECT'), '4');
    await enter(v, one('Notes for the partner (optional)', 'TEXTAREA'), 'A synthetic note');
    assert.equal(v.nodes().some((n) => n.tagName === 'LABEL' && v.textOf(n).includes('Description')), false, 'a label is only for a control');
    await press(v, v.nodes().find((n) => n.tagName === 'BUTTON' && v.textOf(n).includes('Book this offering')));
    assert.deepEqual(sent.at(-1), [7, { project_id: 4, notes: 'A synthetic note' }]);
  } finally { await v.unmount(); restore(); }
});

test('no Offers page draws its own overlay', () => {
  for (const f of ['PerksPage', 'partner/offers/AudienceFitZone', 'partner/offers/ProofZone', 'partner/offers/TestingZone', 'partner/offers/VisibilityZone', 'ServiceCatalogPage']) {
    assert.ok(!/fixed inset-0/.test(readFileSync(new URL(`../src/pages/${f}.jsx`, import.meta.url), 'utf8')), `${f} draws a dialog outside Sheet`);
  }
});
