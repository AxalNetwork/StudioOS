/**
 * #6865 (D6865, GR-26 → GR-26B): after Mark told, its result stays on screen — "Marked N told", who has no
 * email, the refused rows, and one Write email link per person told — while the theme's weight is re-read in
 * place and the page refreshes without unmounting the tab. Every name and figure here is made up.
 *
 * Run with:  node --import ./frontend/test/_deck-loader.mjs --test frontend/test/feedback_mark_told_6865.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { act, createElement as h } from 'react';
import { ThemeWeightPanel } from '../src/pages/cycles/FeedbackLoop.jsx';
import { mountContracts } from './_contracts_dom.mjs';

const weight = (loop) => ({
  theme: '[Sample theme]', items: 2, by_status: { open: 0, planned: 0, shipped: 2 }, distinct_people: 2, not_named: 0,
  people: [], revenue: { window_days: 60, since: '2026-10-01', by_currency: [], companies_with_revenue: 0, companies_named: 0, not_recorded: [] },
  roadmap_items: [], loop,
});
const DUE = [
  { uid: 'f1', name: '[Sample A]', has_email: true, status: 'shipped', state: 'due', reason: null },
  { uid: 'f2', name: '[Sample B]', has_email: false, status: 'shipped', state: 'due', reason: null },
];
const TOLD = DUE.map((r) => ({ ...r, state: 'told', told_at: '2026-12-03T10:00:00Z', told_via: 'email' }));

test('Mark told keeps its result and Write email links on screen; the weight is re-read in place and the page refreshed once', async () => {
  const reads = [];
  const marks = [];
  let reloads = 0;
  const api = {
    feedbackWeight: async (project, theme) => { reads.push([project, theme]); return weight(reads.length === 1 ? DUE : TOLD); },
    feedbackTold: async (project, uids, via) => {
      marks.push([project, uids, via]);
      return { told_via: 'email', told: [{ uid: 'f1', name: '[Sample A]', mailto: 'mailto:a@example.test' }, { uid: 'f2', name: '[Sample B]', no_email: true }], refused: [] };
    },
  };
  const m = await mountContracts(h(ThemeWeightPanel, { theme: '[Sample theme]', projectId: 7, api, reload: () => { reloads += 1; } }), '/grow/product-improvement?project_id=7');
  try {
    await m.flush();
    const boxes = m.nodes().filter((n) => n.tagName === 'INPUT' && m.props(n)?.type === 'checkbox' && m.props(n)?.['data-testid'] !== 'feedback-choose-all');
    assert.equal(boxes.length, 2);
    for (const b of boxes) await act(async () => { m.props(b).onChange(); });
    await m.click('Mark 2 told');
    await m.flush(); await m.flush();
    assert.deepEqual(marks, [[7, ['f1', 'f2'], 'email']]);
    const t = m.text();
    assert.match(t, /Marked 2 people told/);
    assert.match(t, /No email recorded for \[Sample B\]: tell them another way\./);
    const links = m.nodes().filter((n) => n.tagName === 'A' && String(m.props(n)?.href || '').startsWith('mailto:'));
    assert.deepEqual(links.map((n) => m.props(n).href), ['mailto:a@example.test'], 'one Write email link per person told with an email');
    assert.match(String(m.props(links[0]).className), /min-h-\[44px\] items-center/, 'the Write email link is a 44px target on a phone');
    assert.equal(reads.length, 2, 'the weight is read again after Mark told');
    assert.doesNotMatch(t, /Reading this theme/, 'the panel is not put back into loading');
    assert.match(t, /Told · 2026-12-03/, 'the re-read rows are drawn');
    assert.equal(reloads, 1, 'the page refreshes once');
  } finally { await m.unmount(); }
});

test('the Feedback tab refreshes without unmounting after Mark told (keepParts), and its phone targets are 44px', () => {
  const route = readFileSync(new URL('../src/pages/cycles/CycleRoute.jsx', import.meta.url), 'utf8');
  assert.match(route, /reloadKeep: \(\) => reloadPart\(\{ keepParts: true \}\)/);
  assert.match(readFileSync(new URL('../src/pages/cycles/defs/grow.jsx', import.meta.url), 'utf8'), /<FeedbackTab [^>]*reloadKeep=\{ctx\.reloadKeep\}/);
  const tab = readFileSync(new URL('../src/pages/cycles/FeedbackTab.jsx', import.meta.url), 'utf8');
  assert.match(tab, /<ThemeWeightPanel [^>]*reload=\{reloadKeep \?\? reload\}/);
  assert.match(tab, /<Link to=\{f\.href\} className="flex min-h-\[44px\] items-center/);
  const sheet = readFileSync(new URL('../src/pages/cycles/FeedbackSheet.jsx', import.meta.url), 'utf8');
  assert.match(sheet, /className="flex flex-col gap-3 p-5" data-testid=\{`\$\{testId\}-body`\}/, 'the sheet body is padded (Sheet leaves it to the caller)');
  assert.equal((sheet.match(/inline-flex min-h-\[44px\] items-center text-\[12\.5px\] font-semibold underline sm:min-h-0" to=\{itemHref\(state\.uid\)\}>Open item/g) || []).length, 2);
});

test('on a phone, Feedback draws the Customers row (Pipeline · Accounts · Feedback, with its count) and its own Add feedback', async () => {
  const { renderToStaticMarkup } = await import('react-dom/server');
  const { MemoryRouter } = await import('react-router-dom');
  const { default: PhoneModulePage } = await import('../src/pages/cycles/PhoneModulePage.jsx');
  const data = { module: { slug: 'product-improvement', name: 'Feedback' }, card: null, records: { cols: [], rows: [] }, parts: { counts: { items: 4 } } };
  const page = (props) => renderToStaticMarkup(h(MemoryRouter, { initialEntries: ['/grow/product-improvement?project_id=7'] },
    h(PhoneModulePage, { cycle: 'grow', slug: 'product-improvement', data, search: '?project_id=7', home: () => h('p', null, '[home body]'), ...props })));
  const html = page({ ownAction: { label: 'Add feedback', href: '/grow/product-improvement?project_id=7&add=feedback' } });
  assert.match(html, /data-testid="grow-subsections"/);
  assert.match(html, /Pipeline/); assert.match(html, /Accounts/);
  assert.match(html, /aria-current="page"[^>]*>Feedback<span[^>]*data-testid="grow-subsection-count-product-improvement">4</);
  const action = html.match(/<a [^>]*data-testid="phone-module-action"[^>]*>Add feedback<\/a>/);
  assert.ok(action, 'Add feedback is in the phone header');
  assert.match(action[0], /href="\/grow\/product-improvement\?project_id=7&amp;add=feedback"/);
  assert.match(action[0], /min-h-\[44px\]/);
  assert.doesNotMatch(page({}), /phone-module-action/, 'no own action, no header button');
  // A Grow module in no group draws no area row.
  const markets = renderToStaticMarkup(h(MemoryRouter, null, h(PhoneModulePage, { cycle: 'grow', slug: 'market-expansion', data: { ...data, module: { slug: 'market-expansion', name: 'Markets' } }, home: () => null })));
  assert.doesNotMatch(markets, /grow-subsections/);
  // CycleRoute hands the phone only a home's own action, never the generic one.
  assert.match(readFileSync(new URL('../src/pages/cycles/CycleRoute.jsx', import.meta.url), 'utf8'),
    /ownAction=\{phone && !companyReadOnly && home && Object\.hasOwn\(home, 'action'\) \? home\.action : null\}/);
});

test("the shared Lightbox's close button is 44px on a phone and keeps its 36px from sm up (the placement review at 390)", async () => {
  const { default: Lightbox } = await import('../src/ui/Lightbox.jsx');
  let closed = 0;
  const m = await mountContracts(h(Lightbox, { label: '[Sample review]', title: '[Sample review]', onClose: () => { closed += 1; }, testId: 'sample-box' }, h('p', null, '[body]')), '/grow');
  try {
    await m.flush();
    const btn = m.nodes().find((n) => m.props(n)?.['data-testid'] === 'sample-box-close');
    assert.ok(btn, 'the close button is drawn');
    const cls = m.props(btn).className.split(/\s+/);
    for (const c of ['h-11', 'w-11', 'sm:h-9', 'sm:w-9']) assert.ok(cls.includes(c), `close has ${c}`);
    assert.ok(!cls.includes('h-9') && !cls.includes('w-9'), 'no 36px below sm');
    await act(async () => m.props(btn).onClick());
    assert.equal(closed, 1);
  } finally { await m.unmount(); }
});

test('a failed Mark told is Refused (a 4xx, its own sentence, no retry) or Unavailable (with Try again), and a nameless person reads the same everywhere', async () => {
  const { CloseTheLoop } = await import('../src/pages/cycles/FeedbackLoop.jsx');
  const { markToldError, NO_NAME } = await import('../src/pages/cycles/feedbackLoopModel.js');
  const err = (status, message) => Object.assign(new Error(message), { status });
  assert.deepEqual(markToldError(err(403, 'You cannot write to this venture.')), { state: 'refused', claim: 'You cannot write to this venture. Nothing was changed.', access: true });
  assert.equal(markToldError(err(400, '')).claim, 'Mark told was refused. Nothing was changed.');
  assert.equal(markToldError(err(400, 'x')).access, false);
  for (const e of [err(500, 'boom'), err(429, 'slow'), err(408, 't'), new TypeError('Failed to fetch')]) assert.equal(markToldError(e).state, 'unavailable');
  assert.equal(NO_NAME, 'No name recorded');

  const rows = [{ uid: 'f1', name: '', has_email: true, status: 'shipped', state: 'due', reason: null }];
  let calls = 0;
  const failWith = (e) => async () => { calls += 1; throw e; };
  const run = async (e) => {
    const m = await mountContracts(h(CloseTheLoop, { rows, onMark: failWith(e), initialPicked: ['f1'] }), '/grow');
    await m.flush();
    await m.click('Mark 1 told');
    await m.flush();
    return m;
  };
  const refused = await run(err(403, 'You cannot write to this venture.'));
  try {
    const text = refused.text();
    assert.match(text, /No name recorded/, 'the nameless row reads No name recorded');
    assert.doesNotMatch(text, /Unnamed/);
    assert.ok(refused.nodes().some((n) => refused.props(n)?.['data-testid'] === 'feedback-told-refused'), 'drawn as Refused');
    assert.match(text, /Refused\./); assert.match(text, /You cannot write to this venture\. Nothing was changed\./);
    assert.match(text, /Ask the venture’s founder for write access\./);
    assert.doesNotMatch(text, /Try again/, 'a refusal is an answer: no retry');
  } finally { await refused.unmount(); }
  const down = await run(err(503, 'Service Unavailable'));
  try {
    assert.ok(down.nodes().some((n) => down.props(n)?.['data-testid'] === 'feedback-told-unavailable'), 'drawn as Unavailable');
    assert.match(down.text(), /Mark told could not be saved\. Nothing was changed\./);
    const before = calls;
    const txt = (n) => (n.nodeType === 3 ? n.textContent || '' : (n.childNodes || []).map(txt).join(''));
    const retry = down.nodes().find((n) => n.tagName === 'BUTTON' && /Try again/.test(txt(n)));
    assert.ok(retry, 'Try again is drawn');
    await act(async () => down.props(retry).onClick({}));
    assert.equal(calls, before + 1, 'Try again marks again');
  } finally { await down.unmount(); }
});
