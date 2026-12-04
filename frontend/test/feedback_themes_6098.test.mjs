/**
 * D6098 (#6098), rebuilt to Grow v2 · Feedback Themes (D6099-p3, GR-43 to
 * GR-50): Rename or merge a theme from the Feedback tab's selected theme
 * heading. A new name renames; a name already in use is a merge, asked first
 * with both themes and both counts (the Worker's own on a 409); refusals keep
 * the typed name; a name that differs only in capitals is a note, not a merge;
 * unreadable counts offer no Rename and show no 0; a reader sees nothing of
 * it; the new name stays selected. Every theme below is made up.
 *
 * Run with:  node --import ./frontend/test/_deck-loader.mjs --test frontend/test/feedback_themes_6098.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { act, createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';

import ThemeHeading, { RenamedNotice, caseTwin, countsLine, doneLine, failureOf, mergeQuestion, themeChange } from '../src/pages/cycles/FeedbackThemes.jsx';
import FeedbackTab, { addFeedbackAction, writesFeedback } from '../src/pages/cycles/FeedbackTab.jsx';
import { adaptRecords } from '../src/pages/cycles/adapters/index.js';
import { makeCycleWrites } from '../src/lib/api/cycleWrites.js';
import { mountContracts } from './_contracts_dom.mjs';

const THEMES = [
  { theme: 'Export', feedback: 9, roadmap_items: 2 },
  { theme: 'Exprot', feedback: 6, roadmap_items: 1 },
  { theme: 'Onboarding', feedback: 4, roadmap_items: 0 },
];
const wrap = (el) => h(MemoryRouter, { initialEntries: ['/grow/product-improvement?project_id=7'] }, el);
const text = (el) => renderToStaticMarkup(wrap(el)).replace(/<[^>]+>/g, ' ')
  .replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/\s+/g, ' ');
const refused = (status, message, data = null) => Object.assign(new Error(message), { status, data });

test('a new name is a rename; a name in use is a merge; matching is exact, case included', () => {
  assert.deepEqual(themeChange(THEMES, 'Exprot', ' CSV export '), { kind: 'rename', to: 'CSV export', feedback: 6, roadmapItems: 1 });
  assert.deepEqual(themeChange(THEMES, 'Exprot', 'Export'), { kind: 'merge', to: 'Export', feedback: 6, roadmapItems: 1 });
  assert.equal(themeChange(THEMES, 'Exprot', 'export').kind, 'rename', 'another case is another theme, as the Worker matches');
  assert.equal(themeChange(THEMES, 'Exprot', '').kind, 'empty');
  assert.equal(themeChange(THEMES, 'Exprot', '   ').sentence, 'A theme needs a name.');
  assert.equal(themeChange(THEMES, 'Exprot', ' Exprot ').sentence, 'The new name is the same as the old one.');
  assert.equal(themeChange(THEMES, 'Exprot', 'x'.repeat(90)).to.length, 80, 'cut to 80 as the Worker cuts');
});

test('the case-only note names the other theme, and only when no theme matches exactly', () => {
  assert.equal(caseTwin(THEMES, 'Exprot', 'export'), 'Export');
  assert.equal(caseTwin(THEMES, 'Exprot', 'Export'), null, 'an exact match is a merge, not a note');
  assert.equal(caseTwin(THEMES, 'Exprot', 'exprot'), null, 'recasing the theme itself is a plain rename');
  assert.equal(caseTwin(THEMES, 'Exprot', 'CSV export'), null);
  assert.equal(caseTwin(THEMES, 'Exprot', ''), null);
});

test('the words: counts with a measured 0, the merge question, the result line', () => {
  assert.equal(countsLine(THEMES[1]), '6 feedback rows · 1 roadmap item');
  assert.equal(countsLine(THEMES[2]), '4 feedback rows · 0 roadmap items');
  assert.deepEqual(mergeQuestion('Exprot', 'Export', 6, 1), {
    title: 'Merge “Exprot” into “Export”?',
    body: 'This moves 6 feedback rows and 1 roadmap item to “Export”, and “Exprot” is gone.',
  });
  assert.equal(doneLine({ merged: true, feedback: 6, roadmap_items: 1 }), 'Merged: 6 feedback rows and 1 roadmap item moved.');
  assert.equal(doneLine({ merged: false, feedback: 1, roadmap_items: 0 }), 'Renamed: 1 feedback row and 0 roadmap items updated.');
});

test('a failed write: 409 is the merge question with the Worker\'s counts; 404, 403, 400 and a network failure each say so', () => {
  assert.deepEqual(failureOf(refused(409, 'That theme already exists', { merge_needed: true, feedback: 7, roadmap_items: 1 })), { kind: 'merge', feedback: 7, roadmapItems: 1 });
  assert.deepEqual(failureOf(refused(404, 'No feedback has that theme')), { kind: 'gone', text: 'No feedback has that theme any more.' });
  assert.equal(failureOf(refused(403, 'You can read this venture but not change it')).text,
    'You can read this venture but not change it. The venture’s founder can give you edit access in Team.');
  assert.deepEqual(failureOf(refused(400, 'A theme needs a name')), { kind: 'refused', text: 'A theme needs a name.' });
  assert.deepEqual(failureOf(new TypeError('Failed to fetch')), { kind: 'failed', text: 'This could not be saved. Try again.' });
});

test('GR-43: the heading names the theme and its counts with a quiet Rename; 0 roadmap items is measured', () => {
  const t = text(h(ThemeHeading, { theme: 'Exprot', themes: THEMES, items: 6, onRename: async () => ({}) }));
  assert.match(t, /Exprot 6 feedback rows · 1 roadmap item Rename/);
  assert.match(renderToStaticMarkup(wrap(h(ThemeHeading, { theme: 'Exprot', themes: THEMES, onRename: async () => ({}) }))), /aria-label="Rename theme Exprot"/);
  assert.match(text(h(ThemeHeading, { theme: 'Onboarding', themes: THEMES, items: 4, onRename: async () => ({}) })), /4 feedback rows · 0 roadmap items measured Rename/);
  assert.doesNotMatch(text(h(ThemeHeading, { theme: 'Exprot', themes: THEMES, items: 6 })), /Rename/, 'no write, no Rename');
});

test('GR-47 B: unreadable counts replace Rename with words and Try again, and nothing reads 0', () => {
  const t = text(h(ThemeHeading, { theme: 'Exprot', themes: null, items: 6, onRename: async () => ({}), onReload() {} }));
  assert.match(t, /Exprot · 6 items counted from the list · roadmap items not shown/);
  assert.match(t, /Unreadable Rename is unavailable: theme counts could not be read\. Try again/);
  assert.doesNotMatch(t, /Rename theme|\b0\b/);
});

test('GR-43 B: the open form, its merge list with counts, the note, and the counter from 70', () => {
  const t = text(h(ThemeHeading, { theme: 'Exprot', themes: THEMES, onRename: async () => ({}), initial: { name: 'Exprot' } }));
  assert.match(t, /New name for Exprot/);
  assert.match(t, /Save Cancel/);
  assert.match(t, /Or merge into an existing theme Export 9 feedback rows · 2 roadmap items Onboarding 4 feedback rows · 0 roadmap items measured/);
  assert.doesNotMatch(t, /Or merge into an existing theme.*Exprot 6/, 'the theme itself is not a merge target');
  assert.match(t, /Every feedback row and roadmap item with this theme changes\. Other ventures are never touched\./);
  assert.doesNotMatch(t, /characters/);
  assert.match(text(h(ThemeHeading, { theme: 'Exprot', themes: THEMES, onRename: async () => ({}), initial: { name: 'x'.repeat(74) } })), /74 \/ 80 characters/);
  assert.doesNotMatch(text(h(ThemeHeading, { theme: 'Exprot', themes: THEMES, onRename: async () => ({}), initial: { name: 'x'.repeat(69) } })), /characters/);
  assert.match(renderToStaticMarkup(wrap(h(ThemeHeading, { theme: 'Exprot', themes: THEMES, onRename: async () => ({}), initial: { name: 'Exprot' } }))), /maxLength="80"/);
  const saving = text(h(ThemeHeading, { theme: 'Exprot', themes: THEMES, onRename: async () => ({}), initial: { name: 'CSV export', busy: true } }));
  assert.match(saving, /Saving… Cancel/);
});

test('GR-45: the case-only note before Save; refusals under the field', () => {
  const t = text(h(ThemeHeading, { theme: 'Exprot', themes: THEMES, onRename: async () => ({}), initial: { name: 'export' } }));
  assert.match(t, /“Export” exists with other capitals\. Saving makes a separate theme; to combine them, choose “Export” from the list\./);
  const gone = text(h(ThemeHeading, { theme: 'Exprot', themes: THEMES, onRename: async () => ({}), onReload() {}, initial: { name: 'Export files', msg: failureOf(refused(404, 'x')) } }));
  assert.match(gone, /No feedback has that theme any more\. Reload themes/);
});

async function mountHeading(props) {
  const m = await mountContracts(h(ThemeHeading, { theme: 'Exprot', themes: THEMES, items: 6, ...props }), '/grow/product-improvement?project_id=7');
  const submit = async () => {
    const form = m.nodes().find((n) => n.tagName === 'FORM');
    await act(async () => { m.props(form).onSubmit({ preventDefault() {} }); });
    await m.flush();
  };
  const name = () => m.props(m.nodes().find((n) => n.tagName === 'INPUT')).value;
  return { ...m, submit, name };
}

test('a rename sends the write once, with no question, and hands its answer back', async () => {
  const calls = []; const done = [];
  const m = await mountHeading({ onRename: async (b) => { calls.push(b); return { from: 'Exprot', to: 'CSV export', merged: false, feedback: 6, roadmap_items: 1 }; }, onRenamed: (o) => done.push(o) });
  try {
    await m.click('Rename');
    await m.fill('New name for Exprot', 'CSV export');
    await m.submit();
    assert.deepEqual(calls, [{ from: 'Exprot', to: 'CSV export' }]);
    assert.equal(done.length, 1);
    assert.deepEqual([done[0].to, done[0].merged, done[0].feedback], ['CSV export', false, 6]);
    assert.doesNotMatch(m.text(), /Merge “/);
  } finally { await m.unmount(); }
});

test('GR-44: a name in use asks first, naming both themes and counts; only Merge moves anything', async () => {
  const calls = [];
  const m = await mountHeading({ onRename: async (b) => { calls.push(b); return { merged: true, feedback: 6, roadmap_items: 1 }; } });
  try {
    await m.click('Rename');
    await m.fill('New name for Exprot', 'Export');
    await m.submit();
    assert.equal(calls.length, 0, 'nothing is sent before the question is answered');
    assert.match(m.text(), /Merge “Exprot” into “Export”\?\s*This moves 6 feedback rows and 1 roadmap item to “Export”, and “Exprot” is gone\.\s*Merge\s*Cancel/);
    assert.doesNotMatch(m.text(), /Save/, 'the question replaces Save');
    await m.click('Merge');
    await m.flush();
    assert.deepEqual(calls, [{ from: 'Exprot', to: 'Export', merge: true }]);
  } finally { await m.unmount(); }
});

test('GR-44: choosing a theme from the list asks the same question; Cancel sends nothing', async () => {
  const calls = [];
  const m = await mountHeading({ onRename: async (b) => { calls.push(b); return {}; } });
  try {
    await m.click('Rename');
    const pick = m.nodes().find((n) => n.tagName === 'BUTTON' && m.props(n)?.['aria-pressed'] === 'false' && /Onboarding/.test(m.props(n)?.children?.[0]?.props?.children ?? ''));
    await act(async () => { m.props(pick).onClick(); });
    assert.match(m.text(), /Merge “Exprot” into “Onboarding”\?\s*This moves 6 feedback rows and 1 roadmap item/);
    assert.equal(m.name(), 'Onboarding');
    await m.click('Cancel');
    assert.equal(calls.length, 0);
    assert.match(m.text(), /^Exprot\s*6 feedback rows · 1 roadmap item\s*Rename$/);
  } finally { await m.unmount(); }
});

test('GR-44 B: a stale list gets the Worker\'s 409 counts in the same question', async () => {
  const calls = [];
  const m = await mountHeading({ themes: [THEMES[1]], onRename: async (b) => {
    calls.push(b);
    if (!b.merge) throw refused(409, 'That theme already exists', { merge_needed: true, feedback: 7, roadmap_items: 1 });
    return { merged: true, feedback: 7, roadmap_items: 1 };
  } });
  try {
    await m.click('Rename');
    await m.fill('New name for Exprot', 'Export');
    await m.submit();
    assert.match(m.text(), /This moves 7 feedback rows and 1 roadmap item to “Export”.*The counts changed since this page loaded\./);
    await m.click('Merge');
    await m.flush();
    assert.deepEqual(calls.map((c) => c.merge === true), [false, true]);
  } finally { await m.unmount(); }
});

test('GR-45 / GR-47: refusals and a failed save keep the typed name; Try again resends it', async () => {
  let fail = 'network'; const calls = [];
  const m = await mountHeading({ onReload() {}, onRename: async (b) => {
    calls.push(b);
    if (fail === 'network') throw new TypeError('Failed to fetch');
    if (fail === 'gone') throw refused(404, 'No feedback has that theme');
    return { feedback: 6, roadmap_items: 1 };
  } });
  try {
    await m.click('Rename');
    await m.fill('New name for Exprot', '  ');
    await m.submit();
    assert.match(m.text(), /A theme needs a name\./);
    assert.equal(calls.length, 0, 'an empty name is refused before any request');
    await m.fill('New name for Exprot', 'Exprot');
    await m.submit();
    assert.match(m.text(), /The new name is the same as the old one\./);
    await m.fill('New name for Exprot', 'CSV export');
    await m.submit();
    assert.match(m.text(), /This could not be saved\. Try again\.\s*Try again/);
    assert.equal(m.name(), 'CSV export', 'the typed name is kept');
    fail = 'gone';
    await m.click('Try again');
    await m.flush();
    assert.deepEqual(calls.map((c) => c.to), ['CSV export', 'CSV export']);
    assert.match(m.text(), /No feedback has that theme any more\.\s*Reload themes/);
    assert.equal(m.name(), 'CSV export');
  } finally { await m.unmount(); }
});

const ROWS = [
  { uid: 'f1', body: 'A file each Friday', source: 'customer', theme: 'Exprot', status: 'open', from_name: 'Ann', contact: null, origin: 'typed', created_at: '2026-11-12 10:00:00' },
  { uid: 'f2', body: 'Export the schedule', source: 'customer', theme: 'Export', status: 'planned', from_name: 'Ben', contact: null, origin: 'typed', created_at: '2026-11-09 10:00:00' },
  { uid: 'f3', body: 'Slow map', source: 'team', theme: null, status: 'open', from_name: null, contact: null, origin: 'typed', created_at: '2026-11-10 10:00:00' },
];
const COUNTS = { items: 3, open_items: 2, themes: 2, shipped_not_told: 0, period: 'all feedback recorded on this venture' };
const records = (rows) => adaptRecords('grow', 'product-improvement', { cols: ['Feedback', 'Source', 'Theme', 'Roadmap item', 'Status'], rows });
const TAB_THEMES = [{ theme: 'Export', feedback: 1, roadmap_items: 0 }, { theme: 'Exprot', feedback: 1, roadmap_items: 1 }];
const tab = (parts, api = null) => h(FeedbackTab, { data: { parts: { counts: COUNTS, ...parts } }, records: records(ROWS), recordsStatus: 'ready', projectId: 7, search: '?project_id=7', api });

test('in the tab: a writer\'s heading carries Rename; a reader gets the plain heading; null counts are a writer\'s unreadable read', () => {
  const api = makeCycleWrites(async () => ({}));
  assert.match(text(tab({ themes: TAB_THEMES }, api)), /Export 1 feedback row · 0 roadmap items measured Rename/);
  const reader = text(tab({}, api));
  assert.doesNotMatch(reader, /Rename|roadmap items not shown/);
  assert.match(reader, /You can read this venture’s feedback\./);
  const unreadable = text(tab({ themes: null }, api));
  assert.doesNotMatch(unreadable, /You can read this venture’s feedback/, 'an unreadable count read is still a writer');
  assert.match(unreadable, /Rename is unavailable: theme counts could not be read\./);
  assert.equal(writesFeedback({ parts: { themes: null } }), true);
  assert.equal(writesFeedback({ parts: {} }), false);
  assert.equal(writesFeedback({ parts: { themes: [], can_write: false } }), false);
  assert.deepEqual(addFeedbackAction({ parts: { counts: COUNTS, themes: null } }, '?project_id=7')?.label, 'Add feedback');
});

test('GR-50: after the write the new name stays selected, with the result line, even before the re-read arrives', async () => {
  const sent = [];
  const api = { grow: { feedbackTheme: async (pid, b) => { sent.push([pid, b]); return { from: b.from, to: b.to, merged: false, feedback: 1, roadmap_items: 1 }; } } };
  const m = await mountContracts(tab({ themes: TAB_THEMES }, api), '/grow/product-improvement?project_id=7');
  try {
    const pickExprot = m.nodes().find((n) => n.tagName === 'BUTTON' && m.props(n)?.['aria-current'] === undefined && /^Exprot/.test(String(m.props(n)?.children?.[0]?.props?.children?.[0] ?? '')));
    await act(async () => { m.props(pickExprot).onClick(); });
    await m.click('Rename');
    await m.fill('New name for Exprot', 'CSV export');
    const form = m.nodes().find((n) => n.tagName === 'FORM');
    await act(async () => { m.props(form).onSubmit({ preventDefault() {} }); });
    await m.flush();
    assert.deepEqual(sent, [[7, { from: 'Exprot', to: 'CSV export' }]]);
    const t = m.text();
    assert.match(t, /CSV export · 1 item/, 'the new name is the selection while the list still holds the old one');
    assert.match(t, /Renamed: 1 feedback row and 1 roadmap item updated\. “Exprot” is now “CSV export”; it stays selected\./);
    assert.match(t, /A file each Friday/, 'its items stay on screen');
    assert.match(t, /Not built yet: a venture-wide activity list, and moving Eadwyn’s placements to the new name/);
  } finally { await m.unmount(); }
});

test('the merge result line, and the page no longer draws the interim part', () => {
  assert.match(text(h(RenamedNotice, { out: { from: 'Exprot', to: 'Export', merged: true, feedback: 6, roadmap_items: 1 } })),
    /Merged: 6 feedback rows and 1 roadmap item moved\. “Exprot” is gone; “Export” is selected\./);
  const src = readFileSync(new URL('../src/pages/cycles/FeedbackThemes.jsx', import.meta.url), 'utf8');
  for (const m of src.matchAll(/'([^']*\b(bg-white|border-axal-hairline)\b[^']*)'/g)) assert.match(m[1], /dark:(bg|border)-/, m[1]);
  assert.doesNotMatch(src, /Feedback themes<\/h2>/);
});

test('the client method sends PATCH /cycles/grow/feedback/themes with the venture in the body', async () => {
  const calls = [];
  const w = makeCycleWrites((path, opts) => { calls.push({ path, opts }); return Promise.resolve({}); });
  await w.grow.feedbackTheme(7, { from: 'Exprot', to: 'Export', merge: true });
  assert.equal(calls[0].path, '/cycles/grow/feedback/themes');
  assert.equal(calls[0].opts.method, 'PATCH');
  assert.deepEqual(JSON.parse(calls[0].opts.body), { from: 'Exprot', to: 'Export', merge: true, project: 7 });
});
