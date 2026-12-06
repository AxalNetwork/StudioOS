/**
 * D9786 (#9786, D4839-p2 PS-14 and PS-15): proof behind a shared figure.
 *
 *   · The Share dialog's seventh row, "Proof from the data room", starts off, is held off without the NDA, for a
 *     typed investor and for a prospect with no email on record, and the link is written with exactly that.
 *   · The investor's viewer shows "See the proof" only on a figure the share read sent with a data-room
 *     `proof_ref`. The sheet names the page before it asks anything; Open asks only the proof route, for that ref,
 *     and opens only that file at that page. Each refusal and the unavailable store say their own words.
 *
 * Every investor, venture, document and figure below is made up.
 *
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/pitch_proof_9786.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { installDocument } from './_contracts_dom.mjs';
import ShareDialog from '../src/pages/raise/pitch/ShareDialog.jsx';
import { FigureSources } from '../src/pages/raise/pitch/ShareViewerParts.jsx';
import { DEFAULT_SHARE, TYPED, figureChips, shareBody } from '../src/pages/raise/pitch/shareModel.js';
import {
  PROOF_NEEDS_NDA, PROOF_NEEDS_PROSPECT, PROOF_PREVIEW_OFF, PROOF_PREVIEW_ON, PROOF_WHY,
  proofFailure, proofHref, proofIncluded, proofPage, proofPillLabel, proofRefOf, proofRowState, secondsLeft,
} from '../src/pages/raise/pitch/proofModel.js';

const h = React.createElement;
const response = (body, status = 200) => ({ ok: status < 400, status, headers: { get: () => 'application/json' }, json: async () => body, text: async () => JSON.stringify(body) });
const REF = 'dataroom:fi-synth01:v3:p4';
const REF_NO_PAGE = 'dataroom:fi-synth02:v1:p0';
const PROOF_NOW = Date.parse('2026-09-30T12:00:00Z');
const PROSPECTS = [
  { value: '7', label: '[Pat Partner] · [Fund A]', email_recorded: true },
  { value: '8', label: '[No Email]', email_recorded: false },
  { value: '9', label: '[Flag Unsent]' },
];
const grid = (binding, cells = [{ label: 'ARR', value: '[$1.2M]' }]) => ({ key: 'kpis', kind: 'metric_grid', source: 'data', binding, value: cells });
const SLIDES = [
  { title: 'Title', fields: [{ key: 'headline', kind: 'title', value: '[Synthetic Venture]' }] },
  { title: 'Team', fields: [grid({ grade: 'Stated', as_of: '2026-09-30' }, [{ label: 'Hires', value: '[4]' }])] },
  { title: 'Traction', fields: [grid({ grade: 'Measured', as_of: '2026-09-30', proof_ref: REF })] },
];

/* ------------------------------------------------------------------ *
 * The model
 * ------------------------------------------------------------------ */

test('PS-15: the switch is held off without the NDA, for a typed investor, and for a prospect with no email on record', () => {
  const on = { ...DEFAULT_SHARE, investor: '7', include: { ...DEFAULT_SHARE.include, evidence: true } };
  assert.equal(DEFAULT_SHARE.include.evidence, undefined, 'a new link starts with proof off');
  assert.deepEqual(proofRowState(on, PROSPECTS), { disabled: false, kind: null, reason: null });
  assert.deepEqual(proofRowState({ ...on, ndaRequired: false }, PROSPECTS), { disabled: true, kind: 'nda', reason: PROOF_NEEDS_NDA });
  assert.deepEqual(proofRowState({ ...on, investor: TYPED, label: '[Typed]' }, PROSPECTS), { disabled: true, kind: 'prospect', reason: PROOF_NEEDS_PROSPECT });
  assert.equal(proofRowState({ ...on, investor: '8' }, PROSPECTS).kind, 'prospect', 'no email on record');
  assert.equal(proofRowState({ ...on, investor: '9' }, PROSPECTS).kind, 'prospect', 'a flag the read did not send is no email');
  assert.equal(proofRowState({ ...on, investor: '' }, PROSPECTS).kind, 'investor');

  assert.equal(proofIncluded(on, PROSPECTS), true);
  assert.equal(proofIncluded({ ...on, include: DEFAULT_SHARE.include }, PROSPECTS), false, 'off until the founder turns it on');
  assert.equal(proofIncluded({ ...on, ndaRequired: false }, PROSPECTS), false, 'a stale on is written off once the NDA is off');
  const deck = { id: 40, version: 4 };
  assert.equal(shareBody(on, deck, PROSPECTS).include.evidence, true);
  assert.equal(shareBody({ ...on, investor: '8' }, deck, PROSPECTS).include.evidence, false);
  assert.equal(shareBody(on, deck).include.evidence, false, 'without the prospects read, never on');
});

test('PS-14: only a figure the share read sent with a data-room proof_ref offers proof; the page is read from the ref', () => {
  assert.equal(proofRefOf({ binding: { proof_ref: REF } }), REF);
  assert.equal(proofRefOf({ binding: { proof_ref: 'metrics:arr:v1:p1' } }), null, 'not a data-room citation');
  assert.equal(proofRefOf({ binding: { proof_ref: `${REF}/../x` } }), null);
  assert.equal(proofRefOf({ binding: { grade: 'Measured' } }), null);
  assert.equal(proofRefOf({}), null);
  assert.equal(proofPage(REF), 4);
  assert.equal(proofPage(REF_NO_PAGE), null, 'p0 names no page');

  const rows = figureChips(SLIDES);
  assert.deepEqual(rows.map((r) => [r.label, r.proofRef ?? null]), [['Hires', null], ['ARR', REF]]);
  assert.equal(rows[1].asOf, '2026-09-30');
  assert.equal(proofPillLabel(rows[1]), 'See the proof for ARR, [$1.2M], as of 30 Sep 2026');
  assert.equal(figureChips([{ fields: [grid({ proof_ref: REF }, [{ label: 'ARR', value: '' }])] }])[0].proofRef, undefined, 'a figure nobody recorded proves nothing');
});

test('PPV20D: each refusal in its own words, with its next step; the store or the network failing is "unavailable"', () => {
  const r = (status, code) => proofFailure({ status, data: code ? { code } : {} }, '[Atlas Orchard]');
  assert.deepEqual(r(401), { kind: 'sign_in', line: 'Sign in with the email this link was sent to.', next: null, action: 'sign_in' });
  assert.equal(r(403, 'not_the_investor').action, 'sign_in');
  assert.deepEqual(r(403, 'nda_required'), { kind: 'nda', line: 'Accept the NDA on this link first.', next: null, action: 'accept_nda' });
  assert.deepEqual(r(403, 'no_grant'), { kind: 'no_grant', line: '[Atlas Orchard] has not opened its data room to you.', next: 'Ask [Atlas Orchard].', action: null });
  assert.deepEqual(r(403, 'file_nda_required'), { kind: 'file_nda', line: 'This file needs a signed NDA with [Atlas Orchard].', next: 'Ask [Atlas Orchard].', action: null });
  assert.deepEqual(r(403, 'forwarding_off'), { kind: 'forwarded', line: 'This link was sent to someone else.', next: 'Ask the founder who sent it for your own link.', action: null });
  assert.equal(r(404, 'no_evidence').line, 'There is no proof for this figure on this link.');
  assert.equal(r(404, 'not_found').line, 'There is no proof for this figure on this link.');
  assert.equal(r(410, 'link_closed').line, 'This link is no longer open.');
  assert.equal(r(403, 'support_read_required').line, 'Use an audited support read to open this room.');
  for (const e of [{ status: 503, data: { code: 'storage_not_configured' } }, { status: 500 }, new TypeError('Failed to fetch')]) {
    assert.deepEqual(proofFailure(e, '[Atlas Orchard]'), { kind: 'unavailable', line: 'Files are not available right now.', next: 'The deck stays open.', action: null });
  }
  assert.equal(proofFailure({ status: 403, data: { code: 'no_grant' } }).line, 'The venture has not opened its data room to you.');
});

test('only the proof route\'s own download path is opened, at the cited page; the countdown never goes below 0', () => {
  assert.equal(proofHref({ url: '/api/files/dl/eyJhIjoxfQ.c2ln' }, 4), '/api/files/dl/eyJhIjoxfQ.c2ln#page=4');
  assert.equal(proofHref({ url: '/api/files/dl/eyJhIjoxfQ.c2ln' }, null), '/api/files/dl/eyJhIjoxfQ.c2ln');
  assert.equal(proofHref({ url: 'https://elsewhere.invalid/x' }, 4), null);
  assert.equal(proofHref({ url: '/api/files/dl/a/../../x' }, 4), null);
  assert.equal(secondsLeft('2026-12-05T10:02:00Z', Date.parse('2026-12-05T10:00:00Z')), 120);
  assert.equal(secondsLeft('2026-12-05T10:00:00Z', Date.parse('2026-12-05T10:05:00Z')), 0);
});

/* ------------------------------------------------------------------ *
 * Mounted: the dialog and the viewer
 * ------------------------------------------------------------------ */

async function mount(element, handle, { open = null } = {}) {
  const restore = installDocument();
  localStorage.setItem('user', JSON.stringify({ id: 1, role: 'founder', name: '[Fay Founder]' }));
  const previous = globalThis.fetch;
  const previousOpen = globalThis.open;
  if (open) globalThis.open = open;
  const seen = [];
  globalThis.fetch = async (u, init = {}) => {
    const path = new URL(String(u), 'http://x').pathname;
    const key = `${(init.method || 'GET').toUpperCase()} ${path}`;
    seen.push([key, typeof init.body === 'string' ? JSON.parse(init.body) : null]);
    const hit = handle[key] || Object.entries(handle).find(([k]) => k.endsWith('*') && key.startsWith(k.slice(0, -1)))?.[1];
    return (hit || (() => response({ ok: true })))(init);
  };
  const container = document.createElement('div'); document.body.appendChild(container);
  const root = createRoot(container);
  const settle = async () => { for (let i = 0; i < 12; i += 1) await act(async () => { await new Promise((r) => setImmediate(r)); }); };
  await act(async () => root.render(h(MemoryRouter, null, element)));
  await settle();
  const walk = (n) => [n, ...(n.childNodes || []).flatMap(walk)];
  const textOf = (n) => (!n ? '' : n.nodeType === 3 ? n.textContent || '' : n.childNodes?.length ? n.childNodes.map(textOf).join('') : n.textContent || '');
  const props = (n) => Object.entries(n).find(([k]) => k.startsWith('__reactProps$'))?.[1];
  const all = (id) => walk(document.body).filter((n) => props(n)?.['data-testid'] === id);
  const byId = (id) => all(id)[0];
  return {
    seen, settle, has: (id) => Boolean(byId(id)), count: (id) => all(id).length, props: (id) => props(byId(id)),
    text: (id) => textOf(id ? byId(id) : document.body),
    click: async (id, i = 0) => { const n = all(id)[i]; assert.ok(n, `no ${id}`); await act(async () => { await props(n).onClick({ preventDefault() {}, currentTarget: n }); }); await settle(); },
    toggle: async (id, checked) => { await act(async () => { props(byId(id)).onChange({ target: { checked, value: checked } }); }); await settle(); },
    select: async (id, value) => { await act(async () => { props(byId(id)).onChange({ target: { value } }); }); await settle(); },
    async close() { await act(async () => root.unmount()); globalThis.fetch = previous; globalThis.open = previousOpen; restore(); },
  };
}

const DECK = { id: 6, version: 3, title: '[Synthetic deck]', created_at: '2026-10-21 09:00:00' };
const card = (text) => ({ title: 'Synthetic card', layout: 'title', blocks: [{ id: 'b1', kind: 'text', style: 'paragraph', grid: { c1: 1, c2: 12, r1: 1, r2: 2 }, text }] });
const DIALOG_READS = {
  'GET /api/decks/6/investor-links': () => response({ links: [] }),
  'GET /api/cycles/raise/modules/pitch-deck/form-options': () => response({ prospects: PROSPECTS }),
  'GET /api/decks/6/variants': () => response({ variants: [] }),
  'GET /api/decks/6/approval': () => response({ pending: [], approvers: [] }),
  'GET /api/decks/6/recordings': () => response({ error: 'not_switched_on' }, 404),
  'POST /api/decks/6/preflight/link-cards': () => response({ deck_id: 6, version: 3, theme: null, slides: [card('Synthetic one')] }),
  'POST /api/cycles/raise/deck-links': () => response({ id: 21, share_path: '/share/deck/tok-new' }, 201),
};

test('PS-15 mounted: the seventh row starts off, says why when held, and the link is written with what it shows', async () => {
  const v = await mount(h(ShareDialog, { projectId: 5, deck: DECK, onClose() {} }), DIALOG_READS);
  try {
    assert.equal(v.props('pitch-share-include-evidence').checked, false, 'off by default');
    assert.equal(v.props('pitch-share-include-evidence').disabled, false, 'a prospect with an email, the NDA on');
    assert.match(v.text('pitch-share-proof'), new RegExp(PROOF_WHY.slice(0, 60).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    assert.equal(v.text('pitch-share-preview-proof'), PROOF_PREVIEW_OFF);
    assert.strictEqual(v.seen.find(([k]) => k === 'POST /api/decks/6/preflight/link-cards')?.[1].include.evidence, false, 'the preview reads the link as it would be written: proof off, said');

    await v.toggle('pitch-share-include-evidence', true);
    assert.equal(v.props('pitch-share-include-evidence').checked, true);
    assert.equal(v.text('pitch-share-preview-proof'), PROOF_PREVIEW_ON);

    await v.toggle('pitch-share-nda', false);
    assert.equal(v.props('pitch-share-include-evidence').disabled, true);
    assert.equal(v.props('pitch-share-include-evidence').checked, false, 'shown off while held');
    assert.equal(v.props('pitch-share-include-evidence')['aria-describedby'], 'pitch-share-proof-why');
    assert.match(v.text('pitch-share-proof'), /Needs the NDA on this link\./);
    assert.equal(v.props('pitch-share-proof')['data-state'], 'off-nda');
    await v.toggle('pitch-share-nda', true);

    await v.select('pitch-share-investor', '8');
    assert.equal(v.props('pitch-share-include-evidence').disabled, true, 'a prospect with no email on record');
    assert.match(v.text('pitch-share-proof'), /email on record/);
    assert.equal(v.has('pitch-share-proof-pick'), false, 'already a prospect: no Pick button');

    await v.select('pitch-share-investor', TYPED);
    assert.equal(v.props('pitch-share-include-evidence').disabled, true, 'a typed investor');
    await v.click('pitch-share-proof-pick');
    assert.equal(v.props('pitch-share-investor').value, '7', 'Pick from your prospects picks one with an email');
    assert.equal(v.props('pitch-share-include-evidence').checked, true, 'the founder\'s choice comes back once it can');

    for (let i = 0; i < 200 && v.props('pitch-share-create')?.disabled; i += 1) await v.settle();
    await v.click('pitch-share-create');
    const write = v.seen.find(([k]) => k === 'POST /api/cycles/raise/deck-links')?.[1];
    assert.ok(write, 'the link was written');
    assert.equal(write.include.evidence, true);
    assert.equal(write.nda_required, true);
    const reads = v.seen.filter(([k]) => k === 'POST /api/decks/6/preflight/link-cards').map(([, b]) => b);
    assert.deepEqual(reads.at(-1).include, write.include, 'the preview read what the link is written with');
  } finally { await v.close(); }
});

function fakeWindow() {
  const w = { opener: 'x', closed: false, location: { href: '' }, close() { this.closed = true; } };
  const opened = [];
  return { opened, open: (...a) => { opened.push(a); return w; }, w };
}
const viewer = (slides = SLIDES) => h(FigureSources, { slides, token: 'tok-synth', venture: '[Atlas Orchard]' });

test('PS-14 mounted: one pill, on the proof-carrying figure only; the sheet names the page before asking anything', async () => {
  const v = await mount(viewer(), {});
  try {
    assert.equal(v.count('share-proof-pill'), 1);
    assert.equal(v.props('share-proof-pill')['aria-label'], 'See the proof for ARR, [$1.2M], as of 30 Sep 2026');
    assert.doesNotMatch(v.text('share-proof-pill'), /Measured|Stated|Sourced/, 'no grade on the pill');
    await v.click('share-proof-pill');
    assert.ok(v.has('share-proof-sheet'));
    assert.match(v.text(), /Proof behind this figure/);
    assert.match(v.text(), /Card 03 · ARR/);
    assert.equal(v.text('share-proof-page'), 'Page 4');
    assert.equal(v.text('share-proof-link-line'), 'The link: Opens for 2 minutes');
    assert.equal(v.text('share-proof-log'), '[Atlas Orchard] sees in its data room that you opened this file.');
    assert.equal(v.text('share-proof-open'), 'Open at page 4');
    assert.equal(v.seen.length, 0, 'opening the sheet asks nothing: no file, no log');
  } finally { await v.close(); }
  const none = await mount(viewer([SLIDES[0], SLIDES[1]]), {});
  try { assert.equal(none.has('share-proof-pill'), false, 'PPV19: no proof-carrying figure, no control'); } finally { await none.close(); }
  const noToken = await mount(h(FigureSources, { slides: SLIDES }), {});
  try { assert.equal(noToken.has('share-proof-pill'), false, 'a studio preview without a link token offers none'); } finally { await noToken.close(); }
});

test('PS-14 mounted: Open asks only the proof route for that ref, and opens only that file at that page', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: PROOF_NOW });
  const win = fakeWindow();
  const v = await mount(viewer(), {
    'GET /api/decks/share/tok-synth/proof/*': () => response({ url: '/api/files/dl/eyJrIjoxfQ.c2ln', expires_at: new Date(PROOF_NOW + 120_000).toISOString(), name: '[Synthetic board pack].pdf', page: 4 }),
  }, { open: win.open });
  try {
    await v.click('share-proof-pill');
    await v.click('share-proof-open');
    assert.deepEqual(v.seen.map(([k]) => k), [`GET /api/decks/share/tok-synth/proof/${encodeURIComponent(REF)}`], 'one request, the proof route, this ref');
    assert.equal(win.opened.length, 1);
    assert.equal(win.w.location.href, '/api/files/dl/eyJrIjoxfQ.c2ln#page=4');
    assert.equal(win.w.opener, null);
    assert.equal(v.text('share-proof-name'), '[Synthetic board pack].pdf', 'the cited file, once the route names it');
    assert.match(v.text('share-proof-link-line'), /^The link: Open · 1[12]\d s left$/);
    assert.equal(v.has('share-proof-open'), false);
  } finally { await v.close(); }
});

test('PS-14 mounted: the link that ran out says so and Open again asks afresh', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: PROOF_NOW });
  const win = fakeWindow();
  let n = 0;
  const v = await mount(viewer(), {
    'GET /api/decks/share/tok-synth/proof/*': () => { n += 1; return response({ url: '/api/files/dl/eyJrIjoxfQ.c2ln', expires_at: new Date(PROOF_NOW - 1000).toISOString(), name: '[Doc].pdf', page: 4 }); },
  }, { open: win.open });
  try {
    await v.click('share-proof-pill');
    await v.click('share-proof-open');
    assert.ok(v.has('share-proof-expired'));
    assert.match(v.text('share-proof-expired'), /This link to the file has run out\.It opened for 2 minutes\. Open again asks for a new one, with the same checks\./);
    await v.click('share-proof-open-again');
    assert.equal(n, 2, 'a new link, through the same checks');
  } finally { await v.close(); }
});

test('PS-14 mounted: refused and unavailable replace the sheet\'s body, close the opened tab, and keep the deck', async () => {
  const cases = [
    [403, { code: 'no_grant' }, 'no_grant', /\[Atlas Orchard\] has not opened its data room to you\.Ask \[Atlas Orchard\]\./, null],
    [403, { code: 'nda_required' }, 'nda', /Accept the NDA on this link first\./, 'share-proof-accept-nda'],
    [401, { detail: 'Not authenticated' }, 'sign_in', /Sign in with the email this link was sent to\./, 'share-proof-sign-in'],
    [403, { code: 'forwarding_off' }, 'forwarded', /This link was sent to someone else\.Ask the founder who sent it for your own link\./, null],
    [403, { code: 'file_nda_required' }, 'file_nda', /This file needs a signed NDA with \[Atlas Orchard\]\./, null],
    [503, { code: 'storage_not_configured' }, 'unavailable', /Files are not available right now\.The deck stays open\./, null],
  ];
  for (const [status, body, kind, words, action] of cases) {
    const win = fakeWindow();
    const v = await mount(viewer(), { 'GET /api/decks/share/tok-synth/proof/*': () => response(body, status) }, { open: win.open });
    try {
      await v.click('share-proof-pill');
      await v.click('share-proof-open');
      assert.equal(v.props('share-proof-refused')?.role, 'alert', kind);
      assert.equal(v.props('share-proof-refused')['data-kind'], kind);
      assert.match(v.text('share-proof-refused'), words, kind);
      assert.equal(v.has('share-proof-file'), false, `${kind}: the answer replaces the body`);
      assert.equal(win.w.closed, true, `${kind}: the blank tab is closed, nothing opened`);
      assert.equal(win.w.location.href, '', `${kind}: no file`);
      if (action) assert.ok(v.has(action), `${kind}: ${action}`);
      assert.ok(v.has('share-figure-sources'), `${kind}: the deck stays`);
    } finally { await v.close(); }
  }
});
