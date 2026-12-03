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
    const boxes = m.nodes().filter((n) => n.tagName === 'INPUT' && m.props(n)?.type === 'checkbox');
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
