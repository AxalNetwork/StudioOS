// D9787 (#9787, PS-16, PS-19, PS-20) — New variant from the Decks tile.
//
//   1. Accept sends no `slide_order`, so the Worker keeps the Lead marks; the sheet
//      shows them and says so.
//   2. Edit sends the founder's order and Discard the version's order; both drop the
//      Lead marks, and the sheet strikes them.
//   3. Nothing is sent before a choice, or without a name; a refusal is the Worker's
//      sentence and keeps every entry; a failure offers Try again.
//   4. The saved variant appears on the Decks tile, with a toast; the empty, reading,
//      unread and read-only states.
//   5. The match chips come from the page's copy of the rule and the venture's record.
//
//   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/pitch_variant_sheet_9787.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { installDocument } from './_contracts_dom.mjs';
import DecksTile from '../src/pages/raise/pitch/DecksTile.jsx';
import { addChip, keptLine, leadLine, moveCard, orderFor, orderRows, saveRefusal, suggestedLine, variantBody } from '../src/pages/raise/pitch/variantSheetModel.js';
import { cleanThesis } from '../src/pages/raise/pitch/variantRule.js';

const h = React.createElement;
const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const card = (title, text = '') => ({ title, blocks: [{ kind: 'text', style: 'body', text }] });
// Twelve cards, as the canvas: 4 ("Market") and 12 ("The ask") mention [Agtech] or [Seed].
const SLIDES = [
  card('[Atlas Orchard]'), card('Problem'), card('Solution'), card('Market', 'An [Agtech] market'), card('Why now'), card('Product'),
  card('Traction'), card('Team'), card('Business model'), card('Competition'), card('Financials'), card('The ask', 'A [Seed] round'),
];
const V7 = { id: 70, version: 7, title: '[Atlas Orchard] deck', is_current: 1, created_at: '2026-11-25 16:40:00', by: { name: '[Maya Ruiz]' } };
const VENTURE = { id: 7, name: '[Atlas Orchard]', sector: '[Agtech]', stage: '[Seed]' };
const THESIS = { sectors: ['[Agtech]'], anti_sectors: ['[Crypto]'], stages: ['[Seed]'] };
const PROSPECTS = { prospects: [{ value: 31, label: '[Lena Sato] · [North Pier Fund]' }] };
const SAVED = (body) => ({ variant: { uid: 'var-new', name: body.name, slide_order: body.slide_order || [0, 3, 11, 1, 2, 4, 5, 6, 7, 8, 9, 10], created_at: '2026-12-05 12:00:00' } });

async function mount({ variants = [{ variants: [] }], save = (body) => json(SAVED(body), 201), prospects = () => json(PROSPECTS), props = {} } = {}) {
  const restore = installDocument('', { focus: true });
  const previous = globalThis.fetch;
  const calls = [];
  const vq = [...variants];
  globalThis.fetch = async (u, o = {}) => {
    const url = String(u); const method = o.method || 'GET'; const body = o.body ? JSON.parse(o.body) : null;
    calls.push({ url, method, body });
    if (method === 'GET' && /\/decks\/70\/variants$/.test(url)) { const v = vq.length > 1 ? vq.shift() : vq[0]; return typeof v === 'function' ? v() : json(v); }
    if (method === 'POST' && /\/decks\/70\/variants$/.test(url)) return save(body);
    if (/\/decks\/70\/investor-links$/.test(url)) return json({ links: [] });
    if (/\/cycles\/raise\/modules\/pitch-deck\/form-options/.test(url)) return prospects();
    return json({ detail: 'Not found' }, 404);
  };
  const container = document.createElement('div'); document.body.appendChild(container);
  const root = createRoot(container);
  const settle = async () => { for (let i = 0; i < 8; i += 1) await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };
  await act(async () => root.render(h(MemoryRouter, null, h(DecksTile, {
    projectId: 7, versions: [V7], current: V7, cardCount: 12, slides: SLIDES, venture: VENTURE, readOnly: false, ...props,
  }))));
  await settle();
  const walk = (n) => [n, ...(n.childNodes || []).flatMap(walk)];
  const pr = (n) => Object.entries(n).find(([k]) => k.startsWith('__reactProps$'))?.[1] || {};
  const all = (id) => walk(document.body).filter((n) => pr(n)['data-testid'] === id);
  const by = (id) => all(id)[0];
  const text = (n) => (!n ? '' : n.nodeType === 3 ? n.textContent || '' : (n.childNodes || []).map(text).join('') || n.textContent || '');
  const m = {
    calls, by, all, pr, settle, text: (n) => text(n ?? container),
    posts: () => calls.filter((c) => c.method === 'POST' && /\/decks\/70\/variants$/.test(c.url)),
    reports: () => calls.filter((c) => /\/client-error$/.test(c.url)).length,
    async press(id) { const n = typeof id === 'string' ? by(id) : id; assert.ok(n, `no ${id}`); await act(async () => { await pr(n).onClick?.({ preventDefault() {} }); }); await settle(); },
    async type(id, value) { const n = by(id); assert.ok(n, `no ${id}`); await act(async () => { pr(n).onChange?.({ target: { value } }); }); await settle(); },
    async enter(id, value) {
      await m.type(id, value);
      await act(async () => { pr(by(id)).onKeyDown?.({ key: 'Enter', preventDefault() {} }); }); await settle();
    },
    async fill({ name = 'For [Lena Sato]', thesis = THESIS } = {}) {
      await m.press('decks-tile-new-variant-empty');
      if (name) await m.type('variant-name', name);
      for (const [field, values] of Object.entries(thesis)) for (const v of values) await m.enter(`variant-thesis-input-${field}`, v);
    },
    rows: () => all('variant-order-row').map((n) => Number(pr(n)['data-card'])),
    async unmount() { await act(async () => root.unmount()); globalThis.fetch = previous; restore(); },
  };
  return m;
}

test('the model: Accept sends no order, Edit and Discard send one, and nothing is sent before a choice', () => {
  const thesis = cleanThesis(THESIS);
  const base = { name: '  For [Lena Sato] ', prospectId: '31', thesis, count: 12 };
  assert.deepEqual(variantBody({ ...base, mode: 'accepted' }), { name: 'For [Lena Sato]', prospect_id: 31, thesis });
  assert.equal('slide_order' in variantBody({ ...base, mode: 'accepted' }), false, 'Accept sent an order and the Lead marks would drop');
  assert.deepEqual(variantBody({ ...base, mode: 'edited', edited: [0, 2, 1, 3, 4, 5, 6, 7, 8, 9, 10, 11] }).slide_order, [0, 2, 1, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
  assert.deepEqual(variantBody({ ...base, mode: 'discarded' }).slide_order, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
  assert.equal(variantBody({ ...base, mode: 'proposed' }), null);
  assert.equal(variantBody({ ...base, prospectId: '', mode: 'accepted' }).prospect_id, undefined);
  // The suggestion the page draws: title, the two Lead cards, then the rest.
  const acc = orderFor('accepted', SLIDES, thesis);
  assert.deepEqual(acc.order, [0, 3, 11, 1, 2, 4, 5, 6, 7, 8, 9, 10]);
  assert.deepEqual(orderRows(acc.order, SLIDES.map((s) => s.title), acc.emphasis, acc.lead).filter((r) => r.lead).map((r) => [r.card, r.moved]), [[4, 'was 4'], [12, 'was 12']]);
  assert.equal(leadLine(acc.emphasis), 'Lead marks kept on cards 4 and 12.');
  assert.equal(suggestedLine(thesis, 'v7'), 'Suggested by rule, no charge: title first, then cards that mention [Agtech] or [Seed] (Lead), then the rest.');
  assert.equal(keptLine(acc.order, 12, 'v7'), 'Every card of v7 is kept: 12 of 12.');
  const dis = orderFor('discarded', SLIDES, thesis);
  assert.equal(orderRows(dis.order, [], acc.emphasis, dis.lead).some((r) => r.lead), false);
  assert.deepEqual(moveCard([0, 1, 2, 3], 2, 1), [0, 2, 1, 3]);
  assert.deepEqual(moveCard([0, 1, 2], 0, -1), [0, 1, 2], 'a move off the end changes nothing');
  assert.deepEqual(addChip(['Agtech'], ' agtech '), ['Agtech'], 'a repeat is not added');
  assert.deepEqual(addChip([], 'x'.repeat(90)), ['x'.repeat(60)]);
  assert.equal(addChip(Array.from({ length: 20 }, (_, i) => `s${i}`), 'more').length, 20);
  assert.deepEqual(saveRefusal({ status: 400, data: { error: 'order_invalid', message: 'The order must list this version\'s own cards, each once.' } }),
    { kind: 'refused', code: 'order_invalid', title: 'The order must list this version\'s own cards, each once.', note: 'Your order is kept; Reset to the version’s order.' });
  assert.equal(saveRefusal({ status: 403 }).title, 'Only the venture’s founders can do this.');
  assert.equal(saveRefusal({ status: 503 }).kind, 'failed');
  // D5070: a refusal code whose text is an internal, not a sentence, never reaches the page.
  assert.deepEqual(saveRefusal({ status: 400, data: { error: 'order_invalid', message: 'D1_ERROR: constraint failed: deck_variants.slide_order' } }),
    { kind: 'failed', title: 'The variant was not saved.', note: saveRefusal({ status: 503 }).note });
  assert.equal(saveRefusal({ status: 404, data: { error: 'prospect_not_found', message: 'prospect_not_found', detail: 'That investor is not one of this venture\'s.' } }).title,
    'That investor is not one of this venture\'s.', 'the first field that is a sentence is the one shown');
});

test('Accept saves with no explicit order, shows the Lead marks it keeps, and the variant appears on the Decks tile', async () => {
  const m = await mount({ variants: [{ variants: [] }, { variants: [{ uid: 'var-new', name: 'For [Lena Sato]', slide_order: [0, 3, 11, 1, 2, 4, 5, 6, 7, 8, 9, 10], created_at: '2026-12-05 12:00:00' }] }] });
  try {
    assert.match(m.text(m.by('decks-tile-variants-empty')), /^No variants of v7 yet/);
    await m.fill();
    // The proposal: Suggested, the rule's line, the order with Lead on 4 and 12.
    assert.equal(m.pr(m.by('variant-order'))['data-mode'], 'proposed');
    assert.match(m.text(m.by('variant-suggested')), /cards that mention \[Agtech\] or \[Seed\] \(Lead\)/);
    assert.deepEqual(m.rows(), [1, 4, 12, 2, 3, 5, 6, 7, 8, 9, 10, 11]);
    assert.equal(m.all('variant-lead').length, 2);
    assert.match(m.text(m.by('variant-match')), /\[Agtech\] is in their thesis.*\[Seed\] is a stage they invest at/);
    // Save before a choice: nothing is sent.
    await m.press('variant-save');
    assert.equal(m.posts().length, 0, 'a pending suggestion was saved');
    assert.equal(m.text(m.by('variant-problem')), 'Accept, Edit or Discard the suggested order first.');
    await m.press('variant-accept');
    assert.match(m.text(m.by('variant-accepted')), /Lead marks kept on cards 4 and 12\./);
    assert.equal(m.all('variant-lead').length, 2);
    await m.press('variant-save');
    const [post] = m.posts();
    assert.equal(post.url.endsWith('/decks/70/variants'), true);
    assert.equal('slide_order' in post.body, false, 'Accept sent an explicit order');
    assert.deepEqual(post.body, { name: 'For [Lena Sato]', thesis: THESIS });
    // The sheet closes; the tile reads its variants again and draws the new one.
    assert.equal(m.by('variant-sheet'), undefined);
    assert.equal(m.calls.filter((c) => c.method === 'GET' && /\/variants$/.test(c.url)).length, 2, 'the tile did not read its variants again');
    assert.match(m.text(m.by('decks-tile-card-v:var-new')), /For \[Lena Sato\].*Variant.*v7.*12 cards/);
    assert.equal(m.text(m.by('decks-tile-variant-saved')), '✓ Variant saved: For [Lena Sato] · v7 · 12 cards. Share it from its card or from Share › Version or variant.');
    assert.equal(m.by('decks-tile-variants-empty'), undefined);
  } finally { await m.unmount(); }
});

test('Edit sends the founder\'s order and drops the Lead marks', async () => {
  const m = await mount();
  try {
    await m.fill({ thesis: { sectors: ['[Agtech]'], stages: ['[Seed]'] } });
    await m.press('variant-edit');
    assert.equal(m.pr(m.by('variant-order'))['data-mode'], 'edited');
    assert.match(m.text(m.by('variant-lead-dropped')), /Lead marks are kept only with the suggested order\./);
    assert.equal(m.all('variant-lead').length, 0, 'Lead still shown after Edit');
    assert.equal(m.all('variant-lead-struck').length, 2);
    // Move card 12 (third) down one: 1, 4, 2, 12, …
    await m.press(m.all('variant-move-down')[2]);
    assert.deepEqual(m.rows(), [1, 4, 2, 12, 3, 5, 6, 7, 8, 9, 10, 11]);
    assert.equal(m.pr(m.all('variant-move-up')[0])['aria-disabled'], 'true', 'the first card can move up');
    await m.press('variant-save');
    assert.deepEqual(m.posts()[0].body.slide_order, [0, 3, 1, 11, 2, 4, 5, 6, 7, 8, 9, 10]);
  } finally { await m.unmount(); }
});

test('Discard sends the version\'s own order and drops the Lead marks', async () => {
  const m = await mount();
  try {
    await m.fill();
    await m.press('variant-discard');
    assert.deepEqual(m.rows(), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
    assert.equal(m.all('variant-lead').length, 0);
    assert.match(m.text(m.by('variant-lead-dropped')), /^v7’s order\./);
    await m.press('variant-save');
    assert.deepEqual(m.posts()[0].body.slide_order, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
  } finally { await m.unmount(); }
});

test('no name, a refusal and a failure: nothing lost, the Worker\'s words, Try again', async () => {
  let answer = () => json({ error: 'prospect_not_found', message: 'That investor is not one of this venture\'s.', detail: 'That investor is not one of this venture\'s.' }, 404);
  const m = await mount({ save: (body) => answer(body) });
  try {
    await m.fill({ name: '' });
    await m.press('variant-accept');
    await m.press('variant-save');
    assert.equal(m.posts().length, 0, 'a variant with no name was sent');
    assert.equal(m.text(m.by('variant-problem')), 'Name the variant, for example the investor it is for.');
    assert.equal(document.activeElement, m.by('variant-name'), 'focus did not go to Name');
    await m.type('variant-name', 'For [Lena Sato]');
    await m.type('variant-investor', '31');
    await m.press('variant-save');
    assert.equal(m.posts()[0].body.prospect_id, 31);
    assert.match(m.text(m.by('variant-problem')), /^That investor is not one of this venture's\.Pick again from your prospects, or leave Investor empty\.$/);
    answer = () => json({ detail: 'Unavailable' }, 503);
    await m.press('variant-save');
    assert.match(m.text(m.by('variant-problem')), /^The variant was not saved\.Your name, thesis and order are kept\.$/);
    assert.equal(m.text(m.by('variant-save')), 'Try again');
    assert.equal(m.pr(m.by('variant-name')).value, 'For [Lena Sato]');
    assert.equal(m.pr(m.by('variant-order'))['data-mode'], 'accepted', 'the choice was lost');
    answer = (body) => json(SAVED(body), 201);
    await m.press('variant-save');
    assert.equal(m.by('variant-sheet'), undefined, 'Try again did not save');
    assert.equal(m.posts().length, 3);
    assert.equal(m.reports(), 1, 'a refusal was reported as a fault, or a failure was not');
  } finally { await m.unmount(); }
});

test('the tile\'s states: reading, unread, read-only, and prospects that could not be read', async () => {
  const pending = await mount({ variants: [() => new Promise(() => {})] });
  try { assert.match(pending.text(pending.by('decks-tile-variants-loading')), /Reading variants…/); } finally { await pending.unmount(); }
  const unread = await mount({ variants: [() => json({ detail: 'x' }, 503)] });
  try {
    assert.equal(unread.text(unread.by('decks-tile-variants-unread')), 'Your variants could not be read. This version can still be shared.');
    assert.equal(unread.by('decks-tile-variants-empty'), undefined, 'a failed read drawn as no variants');
  } finally { await unread.unmount(); }
  const ro = await mount({ props: { readOnly: true } });
  try {
    const btn = ro.by('decks-tile-new-variant-empty');
    assert.equal(ro.pr(btn)['aria-disabled'], 'true');
    assert.equal(ro.pr(btn)['aria-describedby'], 'decks-tile-founders-only');
    await ro.press(btn);
    assert.equal(ro.by('variant-sheet'), undefined, 'a read-only member opened New variant');
  } finally { await ro.unmount(); }
  const np = await mount({ prospects: () => json({ detail: 'x' }, 503) });
  try {
    await np.press('decks-tile-new-variant-empty');
    assert.equal(np.pr(np.by('variant-investor')).disabled, true);
    assert.match(np.text(np.by('variant-prospects-unread')), /^Your prospects could not be read\. Name the variant yourself\./);
  } finally { await np.unmount(); }
});

test('the match chips read the venture\'s record against what was typed, with a glyph on each', async () => {
  const m = await mount({ props: { venture: { name: '[Atlas Orchard]', sector: '[Fintech]', stage: null } } });
  try {
    await m.fill({ thesis: { anti_sectors: ['[fintech]'] } });
    assert.equal(m.pr(m.by('variant-match-sector'))['data-state'], 'conflict');
    assert.equal(m.text(m.by('variant-match-sector')), '⊘Their thesis excludes [Fintech]');
    assert.equal(m.text(m.by('variant-match-stage')), '–Stage: Not recorded');
    assert.match(m.text(m.by('variant-suggested')), /then the rest in v7’s order\. Type a sector or stage to find Lead cards\./);
    // Draft with Eadwyn is drawn ◇: off, never a working control.
    assert.equal(m.pr(m.by('variant-draft-eadwyn'))['aria-disabled'], 'true');
    await m.press('variant-draft-eadwyn');
    assert.equal(m.posts().length, 0);
  } finally { await m.unmount(); }
});

test('Pitch Studio passes the version\'s cards and the venture to the tile; the sheet never calls a model', () => {
  const home = read('frontend/src/pages/raise/pitch/StudioHome.jsx');
  assert.match(home, /slides=\{reads\.deck\.status === 'ok' && Array\.isArray\(reads\.deck\.data\?\.slides\) \? reads\.deck\.data\.slides : null\} venture=\{reads\.project\}/);
  const sheet = read('frontend/src/pages/raise/pitch/VariantSheet.jsx');
  assert.match(sheet, /deckInvestorLinksApi\.createDeckVariant\(deck\.id, body\)/);
  assert.doesNotMatch(sheet, /from '[^']*(eadwyn|agentEngine|deckInstruct|railPage)[^']*'/i, 'the sheet imports a model or Eadwyn client');
});
