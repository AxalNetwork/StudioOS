/**
 * D7736 (#7736, canvas D7703-p4 RST-27 to RST-27H) — a named teammate's list and page: what is shared with them, one
 * frozen version, and their verdict. The fixtures copy the shapes `research_study_reviews.ts` answers. The addresses,
 * the sign-in gate and the two account menus are checked where they are declared. Every name and note is made up.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import { readFileSync } from 'node:fs';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, Route, Routes, useNavigate } from 'react-router-dom';
import StudyReviewList from '../src/pages/research/study/StudyReviewList.jsx';
import StudyReviewPage from '../src/pages/research/study/StudyReviewPage.jsx';
import researchStudyReviewsRoutes from '../src/routes/researchStudyReviews.jsx';
import { researchStudyReviewsApi } from '../src/lib/api/researchStudyReviews.js';
import { accountRowsFor } from '../src/ui/phone/AccountSheet.jsx';
import { KEY } from '../src/lib/supportSession.js';
import { REPORT_PARTS } from '../src/pages/research/study/studyReportRead.js';
import { NOTE_MAX, byLine, noteLength, reviewView, sentVerdict, sharedView } from '../src/pages/research/study/studyReviewRead.js';
import { installDocument } from './_contracts_dom.mjs';

const src = (p) => readFileSync(new URL(`../src/${p}`, import.meta.url), 'utf8');
const WORKER = readFileSync(new URL('../../cloudflare-worker/src/routes/research_study_reviews.ts', import.meta.url), 'utf8');
const textOf = (n) => (!n ? '' : n.childNodes?.length ? n.childNodes.map(textOf).join('') : n.textContent || '');
const refusal = (status, code, message = 'refused') => Object.assign(new Error(message), { status, code });
const GONE = () => refusal(404, 'review_not_found', 'No report version is shared with you here.');
const row = (share, version, my_verdict = null, over = {}) => ({ share, study_title: 'Sample cold-chain study', version, taken_at: '2026-12-10 09:00:00',
  named_by: 'Founder A', named_at: '2026-12-11 09:00:00', my_verdict, ...over });
const verdict = (uid, word, note, at = '2026-12-12 10:00:00') => ({ uid, verdict: word, note, recorded_at: at });
const OLD = verdict('v1', 'changes_requested', 'No source for the count.');
const PARTS = Object.fromEntries(REPORT_PARTS.map(([k]) => [k, k === 'needs_review' ? { recorded: true, references: [], findings_question_changed: [] } : { state: 'recorded', items: [{ uid: 'x', document_uid: null }] }]));
const version = (over = {}) => ({ share: 's3', study_title: 'Sample cold-chain study', version: 3, taken_at: '2026-12-10 09:00:00', taken_by: 'Founder A',
  named_by: 'Founder A', named_at: '2026-12-11 09:00:00', later_version_exists: false, can_record: true, parts: PARTS, verdicts: [], ...over });

async function mount(t, path, { shared, review, send, phone = false, support = false } = {}) {
  const calls = { shared: 0, review: [], send: [] };
  t.mock.method(researchStudyReviewsApi, 'shared', async () => { calls.shared += 1; return shared(calls.shared); });
  t.mock.method(researchStudyReviewsApi, 'review', async (s) => { calls.review.push(s); return review(calls.review.length, s); });
  t.mock.method(researchStudyReviewsApi, 'recordVerdict', async (...a) => { calls.send.push(a); return send(calls.send.length, ...a); });
  const restore = installDocument('', { focus: true });
  const old = { match: globalThis.matchMedia, store: Object.getOwnPropertyDescriptor(globalThis, 'localStorage') };
  let narrow = phone; const watchers = new Set();
  globalThis.matchMedia = (query) => ({ get matches() { return narrow && query === '(max-width: 1023px)'; }, addEventListener: (_, f) => watchers.add(f), removeEventListener: (_, f) => watchers.delete(f) });
  const resize = async (to) => { narrow = to; await act(async () => { for (const f of [...watchers]) f(); }); await settle(); };
  const kept = support ? { [KEY]: JSON.stringify({ expires_at: '2999-01-01T00:00:00Z' }) } : {};
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: (k) => kept[k] ?? null, setItem() {}, removeItem() {} } });
  let navigate; const Nav = () => { navigate = useNavigate(); return null; };
  const container = document.createElement('div'); document.body.appendChild(container);
  const root = createRoot(container);
  const settle = async () => { for (let i = 0; i < 6; i += 1) await act(async () => { await new Promise((r) => setImmediate(r)); }); };
  await act(async () => {
    root.render(React.createElement(MemoryRouter, { initialEntries: [path] }, React.createElement(Nav), React.createElement(Routes, null,
      React.createElement(Route, { path: '/research/reviews', element: React.createElement(StudyReviewList) }),
      React.createElement(Route, { path: '/research/reviews/:uid', element: React.createElement(StudyReviewPage) }))));
  });
  await settle();
  t.after(async () => {
    await act(async () => root.unmount());
    globalThis.matchMedia = old.match;
    if (old.store) Object.defineProperty(globalThis, 'localStorage', old.store); else delete globalThis.localStorage;
    restore();
  });
  const nodes = () => { const walk = (n) => [n, ...(n.childNodes || []).flatMap(walk)]; return walk(document.body); };
  const propsOf = (n) => Object.entries(n).find(([k]) => k.startsWith('__reactProps$'))?.[1];
  const byTid = (id) => nodes().find((n) => propsOf(n)?.['data-testid'] === id) || null;
  const fire = async (node, event, arg = {}) => { await act(async () => { propsOf(node)[event]({ preventDefault() {}, stopPropagation() {}, ...arg }); }); await settle(); };
  const press = async (id) => { const n = byTid(id); assert.ok(n, id); await fire(n, 'onClick'); };
  const choose = (word) => fire(byTid(`review-choice-${word}`), 'onChange', { target: { checked: true } });
  const write = (value) => fire(byTid('review-note'), 'onChange', { target: { value } });
  // The small DOM keeps a removed node as the active element, so what has focus must also still be on the page.
  const focused = () => (!nodes().includes(document.activeElement) ? 'nothing on the page' : null) ?? propsOf(document.activeElement ?? {})?.['data-testid'] ?? textOf(document.activeElement);
  const links = () => nodes().map((n) => propsOf(n)?.href).filter(Boolean);
  const h1 = () => nodes().filter((n) => n.tagName === 'H1').map(textOf);
  const go = async (to) => { await act(async () => { navigate(to); }); await settle(); };
  return { calls, resize, go, byTid, propsOf, nodes, press, choose, write, settle, focused, links, h1, text: (id) => textOf(byTid(id)), all: () => textOf(document.body) };
}

// ── The pure reading ──────────────────────────────────────────────────────────────────

test('a row says its version, who named the reader and when, and their latest verdict or that there is none', () => {
  const v = sharedView({ status: 'ok', value: { reviews: [row('s3', 3, { verdict: 'approved', recorded_at: '2026-12-12 10:00:00' }), row('s2', 2, null, { named_by: null, named_at: null, taken_at: null })] } });
  assert.deepEqual(v.rows.map((r) => [r.share, r.taken, r.named, r.verdictLine]), [
    ['s3', 'taken on 10 Dec 2026', 'Named by Founder A on 11 Dec 2026', 'Your verdict: Approved on 12 Dec 2026'],
    ['s2', 'date taken not recorded', 'Named · date not recorded', 'No verdict yet'],
  ]);
  assert.equal(byLine('Taken', 'A', '2026-12-10 09:00:00'), 'Taken by A on 10 Dec 2026');
});

test('none, a failed read and an answer with no list are three readings, and only the first is None', () => {
  assert.equal(sharedView({ status: 'ok', value: { reviews: [] } }).state, 'none');
  assert.equal(sharedView({ status: 'failed', error: refusal(500) }).state, 'unavailable');
  assert.equal(sharedView({ status: 'ok', value: {} }).state, 'unavailable');
  assert.equal(sharedView(null).state, 'loading');
});

test('only the Worker’s 404 is the refusal; every other failure, and a broken answer, is Unavailable', () => {
  assert.equal(reviewView({ status: 'failed', error: GONE() }).state, 'refused');
  for (const e of [refusal(500), refusal(403, 'forbidden'), new Error('network')]) assert.equal(reviewView({ status: 'failed', error: e }).state, 'unavailable');
  for (const over of [{ parts: null }, { verdicts: null }, { version: null }]) assert.equal(reviewView({ status: 'ok', value: version(over) }).state, 'unavailable');
  // The one code the Worker answers for a stranger, a removed reader, an unlinked study and a missing version.
  assert.match(WORKER, /const notShared = .*404.*code: 'review_not_found'/);
});

test('a note is counted as the Worker counts it, trimmed, against the Worker’s limit', () => {
  assert.equal(noteLength('  ab  '), 2);
  assert.match(WORKER, new RegExp(`REVIEW_NOTE_MAX = ${NOTE_MAX.toLocaleString('en-US').replace(',', '_?')}`));
});

test('a verdict is found again only when it is new and the same word and note', () => {
  const list = [verdict('v2', 'approved', 'Holds.'), OLD];
  assert.equal(sentVerdict(list, new Set(['v1']), 'approved', 'Holds.').uid, 'v2');
  assert.equal(sentVerdict(list, new Set(['v1', 'v2']), 'approved', 'Holds.'), null);
  assert.equal(sentVerdict(list, new Set(['v1']), 'approved', null), null);
  assert.equal(sentVerdict(list, new Set(['v1']), 'changes_requested', 'Holds.'), null);
});

// ── The list ──────────────────────────────────────────────────────────────────────────

for (const phone of [false, true]) {
  test(`the list opens a version only: the study title is no link (${phone ? 'phone' : 'desk'})`, async (t) => {
    const ui = await mount(t, '/research/reviews', { phone, shared: () => ({ reviews: [row('s3', 3, { verdict: 'changes_requested', recorded_at: '2026-12-12 10:00:00' }), row('s2', 2)] }) });
    assert.deepEqual(ui.h1(), ['Asked to review']);
    assert.match(ui.text('review-row-s3'), /Version 3.*taken on 10 Dec 2026.*Named by Founder A on 11 Dec 2026.*Your verdict: Changes requested on 12 Dec 2026/);
    assert.match(ui.text('review-row-s2'), /No verdict yet/);
    assert.deepEqual(ui.links(), ['/account', '/research/reviews/s3', '/research/reviews/s2']);
    assert.equal(ui.propsOf(ui.byTid('review-open-s3'))['aria-label'], 'Open Sample cold-chain study, version 3');
    assert.equal(ui.nodes().some((n) => n.tagName === 'TABLE'), !phone);
  });
}

test('nothing shared is one sentence with no count and no table', async (t) => {
  const ui = await mount(t, '/research/reviews', { shared: () => ({ reviews: [] }) });
  assert.match(ui.text('review-list-none'), /Nothing has been shared with you for review\./);
  assert.doesNotMatch(ui.all(), /\b0\b/);
  assert.ok(!ui.byTid('review-list-rows'));
});

test('a failed list says it is not the same as nothing shared, and Try again reads it again', async (t) => {
  const ui = await mount(t, '/research/reviews', { shared: (n) => { if (n === 1) throw refusal(500); return { reviews: [row('s3', 3)] }; } });
  assert.match(ui.all(), /The versions shared with you could not be read\..*not the same as nothing shared with you/);
  assert.ok(!ui.byTid('review-list-none'));
  const again = ui.nodes().find((n) => n.tagName === 'BUTTON' && /Try again/.test(textOf(n)));
  await act(async () => { ui.propsOf(again).onClick({}); }); await ui.settle();
  assert.ok(ui.byTid('review-row-s3'));
  assert.equal(ui.focused(), 'Asked to review');
});

// ── The page ──────────────────────────────────────────────────────────────────────────

test('the page draws the frozen version read-only, and nothing on it opens the owner’s project or a file', async (t) => {
  const ui = await mount(t, '/research/reviews/s3', { review: () => version({ verdicts: [OLD] }) });
  assert.deepEqual(ui.calls.review, ['s3']);
  assert.deepEqual(ui.h1(), ['Sample cold-chain study']);
  assert.match(ui.all(), /Version 3 · Taken by Founder A on 10 Dec 2026 · Named by Founder A on 11 Dec 2026/);
  assert.match(ui.text('review-report'), /Version 3 · frozen/);
  for (const [k] of REPORT_PARTS) assert.ok(ui.byTid(`report-part-${k}`), k);
  assert.deepEqual(ui.links(), ['/research/reviews']);
  assert.doesNotMatch(ui.nodes().filter((n) => n.tagName === 'BUTTON').map(textOf).join('|'), /download|take version|export/i);
  assert.ok(!ui.byTid('review-later'));
  assert.match(ui.text('your-verdict-v1'), /Changes requested.*“No source for the count\.”.*12 Dec 2026$/);
});

test('a later version is said once, only when the Worker says so, with no number', async (t) => {
  const ui = await mount(t, '/research/reviews/s3', { review: () => version({ later_version_exists: true }) });
  assert.match(ui.text('review-later'), /A later version exists\.You are reviewing version 3/);
  assert.ok(!ui.byTid('report-later-version'));
});

test('tab order: the later line, the report, then the verdict and the history', async (t) => {
  const ui = await mount(t, '/research/reviews/s3', { review: () => version({ later_version_exists: true, verdicts: [OLD] }) });
  const stops = ui.nodes().filter((n) => ui.propsOf(n)?.tabIndex === 0 || ['INPUT', 'TEXTAREA', 'BUTTON'].includes(n.tagName)).map((n) => ui.propsOf(n)['data-testid']);
  assert.deepEqual(stops, ['review-later', 'review-report', 'review-choice-approved', 'review-choice-changes_requested', 'review-note', 'review-record', 'your-verdicts']);
});

test('every refusal is the same page and names nothing; a failed read is another page', async (t) => {
  const ui = await mount(t, '/research/reviews/s3', { review: () => { throw GONE(); } });
  assert.deepEqual(ui.h1(), ['No report version is shared with you here.']);
  assert.deepEqual(ui.links(), ['/research/reviews', '/research/reviews']);
  assert.doesNotMatch(ui.all(), /removed|revoked|owner|Sample|version 3|request access/i);
});

test('a failed read is Unavailable with Try again, never the refusal; focus follows to the version', async (t) => {
  let answer;
  const ui = await mount(t, '/research/reviews/s3', { review: async (n) => { if (n === 1) throw refusal(503); await new Promise((r) => { answer = r; }); return version(); } });
  assert.match(ui.all(), /This report version could not be read\./);
  assert.ok(!ui.byTid('review-refused'));
  const again = ui.nodes().find((n) => n.tagName === 'BUTTON' && /Try again/.test(textOf(n)));
  await act(async () => { ui.propsOf(again).onClick({}); }); await ui.settle();
  assert.equal(ui.focused(), 'Report version');
  await act(async () => { answer(); }); await ui.settle();
  assert.ok(ui.byTid('review-panel'));
  assert.equal(ui.focused(), 'Sample cold-chain study');
});

// ── The verdict ───────────────────────────────────────────────────────────────────────

test('a verdict is sent once with its trimmed note, joins the history at the top, and focus stays on Record', async (t) => {
  let answer;
  const ui = await mount(t, '/research/reviews/s3', { review: () => version({ verdicts: [OLD] }), send: () => new Promise((r) => { answer = r; }) });
  await ui.choose('approved'); await ui.write('  Holds.  ');
  await ui.press('review-record'); await ui.press('review-record');
  assert.equal(ui.text('review-record'), 'Recording…');
  assert.equal(ui.focused(), 'review-record');
  await act(async () => { answer({ uid: 'v2', verdict: 'approved', verdicts: [verdict('v2', 'approved', 'Holds.', '2026-12-13 10:00:00'), OLD] }); }); await ui.settle();
  assert.deepEqual(ui.calls.send, [['s3', 'approved', 'Holds.']]);
  assert.equal(ui.text('review-said'), 'Verdict recorded: Approved');
  assert.match(ui.text('review-recorded'), /Verdict recorded/);
  assert.match(ui.text('your-verdicts'), /Approved.*“Holds\.”.*Changes requested.*earlier, kept as history/);
  assert.doesNotMatch(ui.text('your-verdict-v2'), /earlier/);
  assert.equal(ui.focused(), 'review-record');
  assert.equal(ui.calls.review.length, 1);
  await ui.write('Another');
  assert.ok(!ui.byTid('review-recorded'));
});

test('nothing is chosen in advance, and Record without a choice asks for one and sends nothing', async (t) => {
  const ui = await mount(t, '/research/reviews/s3', { review: () => version() });
  for (const w of ['approved', 'changes_requested']) assert.equal(ui.propsOf(ui.byTid(`review-choice-${w}`)).checked, false);
  await ui.press('review-record');
  assert.equal(ui.text('review-choice-error'), 'Choose Approved or Changes requested.');
  assert.equal(ui.focused(), 'review-choice-approved');
  assert.equal(ui.calls.send.length, 0);
  assert.ok(!ui.byTid('your-verdicts'));
});

test('a note over the limit is refused beside the note, with its count, and exactly the limit is sent', async (t) => {
  const ui = await mount(t, '/research/reviews/s3', { review: () => version(), send: (n, s, w, note) => ({ verdicts: [verdict('v2', w, note)] }) });
  await ui.choose('approved'); await ui.write('x'.repeat(NOTE_MAX + 14));
  await ui.press('review-record');
  assert.equal(ui.text('review-note-error'), 'Keep the note under 2,000 characters.');
  assert.equal(ui.text('review-note-count'), '2,014 / 2,000');
  assert.equal(ui.focused(), 'review-note');
  assert.equal(ui.calls.send.length, 0);
  await ui.write('x'.repeat(NOTE_MAX)); await ui.press('review-record');
  assert.equal(ui.calls.send.length, 1);
});

test('an error answer is checked: a verdict the Worker holds is recorded, not offered again', async (t) => {
  const ui = await mount(t, '/research/reviews/s3', { review: (n) => version({ verdicts: n === 1 ? [] : [verdict('v2', 'approved', null)] }), send: () => { throw refusal(500); } });
  await ui.choose('approved'); await ui.press('review-record');
  assert.equal(ui.text('review-said'), 'Verdict recorded: Approved');
  assert.ok(!ui.byTid('review-failed'));
  assert.ok(ui.byTid('your-verdict-v2'));
});

test('a verdict the Worker does not hold is Not recorded; the choice and the note are kept and Try again sends them', async (t) => {
  const ui = await mount(t, '/research/reviews/s3', { review: () => version(), send: (n, s, w, note) => { if (n === 1) throw refusal(500); return { verdicts: [verdict('v2', w, note)] }; } });
  await ui.choose('changes_requested'); await ui.write('Cite the count.');
  await ui.press('review-record');
  assert.match(ui.text('review-failed'), /Not recorded\. Your verdict and note are kept\./);
  assert.equal(ui.propsOf(ui.byTid('review-choice-changes_requested')).checked, true);
  assert.equal(ui.propsOf(ui.byTid('review-note')).value, 'Cite the count.');
  await ui.press('review-again');
  assert.deepEqual(ui.calls.send[1], ['s3', 'changes_requested', 'Cite the count.']);
  assert.ok(!ui.byTid('review-failed'));
  assert.equal(ui.focused(), 'review-record');
});

test('when the check fails too the page says it does not know, and Check again reads without sending', async (t) => {
  const ui = await mount(t, '/research/reviews/s3', { review: (n) => { if (n === 2) throw refusal(503); return version({ verdicts: n === 1 ? [] : [verdict('v2', 'approved', null)] }); }, send: () => { throw new Error('network'); } });
  await ui.choose('approved'); await ui.press('review-record');
  assert.match(ui.text('review-unknown'), /It is not known whether this was recorded\./);
  assert.ok(ui.byTid('review-report'), 'the report stays');
  // Nothing can be sent or changed until it is settled, so it cannot be recorded twice or under other words.
  assert.ok(!ui.byTid('review-record'));
  assert.equal(ui.propsOf(ui.byTid('review-note')).disabled, true);
  assert.equal(ui.propsOf(ui.nodes().find((n) => n.tagName === 'FIELDSET')).disabled, true);
  assert.equal(ui.focused(), 'review-again');
  await ui.press('review-again');
  assert.equal(ui.calls.send.length, 1);
  assert.equal(ui.text('review-said'), 'Verdict recorded: Approved');
  assert.equal(ui.focused(), 'review-record');
});

test('a write with no answer that the first check does not find may still land: not known, then Not recorded', async (t) => {
  let answer;
  const ui = await mount(t, '/research/reviews/s3', { review: async (n) => { if (n === 3) await new Promise((r) => { answer = r; }); return version(); }, send: () => { throw Object.assign(new Error('slow'), { code: 'timeout' }); } });
  await ui.choose('approved'); await ui.press('review-record');
  assert.ok(ui.byTid('review-unknown'));
  await ui.press('review-again');
  assert.equal(ui.text('review-record'), 'Checking…');
  await act(async () => { answer(); }); await ui.settle();
  assert.ok(ui.byTid('review-failed'));
  assert.equal(ui.focused(), 'review-record');
  assert.equal(ui.calls.send.length, 1);
});

test('an earlier verdict with the same word and note is not taken for the one that failed', async (t) => {
  const ui = await mount(t, '/research/reviews/s3', { review: () => version({ verdicts: [OLD] }), send: () => { throw refusal(500); } });
  await ui.choose(OLD.verdict); await ui.write(OLD.note); await ui.press('review-record');
  assert.ok(ui.byTid('review-failed'));
  assert.equal(ui.text('review-said'), '');
});

test('a note the Worker finds too long is said beside the note', async (t) => {
  const long = await mount(t, '/research/reviews/s3', { review: () => version(), send: () => { throw refusal(400, 'note_too_long'); } });
  await long.choose('approved'); await long.press('review-record');
  assert.ok(long.byTid('review-note-error'));
  assert.equal(long.focused(), 'review-note');
  assert.equal(long.calls.review.length, 1);
});
test('an answer with no list is checked, not guessed', async (t) => {
  const ui = await mount(t, '/research/reviews/s3', { review: (n) => version({ verdicts: n === 1 ? [] : [verdict('v2', 'approved', null)] }), send: () => ({}) });
  await ui.choose('approved'); await ui.press('review-record');
  assert.equal(ui.calls.review.length, 2);
  assert.equal(ui.text('review-said'), 'Verdict recorded: Approved');
});
test('archived by the time of the check: the reason replaces the form and takes focus', async (t) => {
  const ui = await mount(t, '/research/reviews/s3', { review: (n) => version({ can_record: n === 1 }), send: () => { throw refusal(500); } });
  await ui.choose('approved'); await ui.press('review-record');
  assert.equal(ui.focused(), 'review-locked');
});

test('another version starts from its own read, choice and note, and a late answer never reaches it', async (t) => {
  let answer;
  const ui = await mount(t, '/research/reviews/s3', { review: (n, s) => version({ share: s, version: s === 's3' ? 3 : 2 }), send: () => new Promise((r) => { answer = r; }) });
  await ui.choose('approved'); await ui.write('Holds.'); await ui.press('review-record');
  await ui.go('/research/reviews/s2');
  await act(async () => { answer({ verdicts: [verdict('v9', 'approved', 'Holds.')] }); }); await ui.settle();
  assert.match(ui.text('review-report'), /Version 2 · frozen/);
  assert.equal(ui.propsOf(ui.byTid('review-note')).value, '');
  assert.equal(ui.propsOf(ui.byTid('review-choice-approved')).checked, false);
  assert.ok(!ui.byTid('your-verdicts'));
  assert.equal(ui.text('review-said'), '');
});

for (const [name, opts] of [['the write is refused', { send: () => { throw GONE(); }, review: () => version() }],
  ['the check after a lost answer is refused', { send: () => { throw new Error('network'); }, review: (n) => { if (n > 1) throw GONE(); return version(); } }]]) {
  test(`removed while the page is open (${name}): the one refusal page, and nothing of the report stays`, async (t) => {
    const ui = await mount(t, '/research/reviews/s3', opts);
    await ui.choose('approved'); await ui.press('review-record');
    assert.deepEqual(ui.h1(), ['No report version is shared with you here.']);
    assert.equal(ui.focused(), 'No report version is shared with you here.');
    assert.doesNotMatch(ui.all(), /Sample|version 3|Founder A/i);
  });
}

for (const [code, status, words] of [['support_read_only', 403, 'Support sessions cannot record a verdict.'], ['project_archived', 409, 'This study is archived, so no verdict can be recorded on it.']]) {
  test(`${code}: said when the page opens and when a write meets it; the report and the verdicts stay`, async (t) => {
    assert.ok(WORKER.includes(words), 'the Worker’s own sentence');
    const opened = await mount(t, '/research/reviews/s3', { support: code === 'support_read_only', review: () => version({ can_record: false, verdicts: [OLD] }) });
    assert.match(opened.text('review-locked'), new RegExp(words));
    assert.ok(!opened.byTid('review-form'));
    assert.ok(opened.byTid('your-verdict-v1') && opened.byTid('review-report'));
  });
  test(`${code} met by a write replaces the form and takes focus`, async (t) => {
    const ui = await mount(t, '/research/reviews/s3', { review: () => version({ verdicts: [OLD] }), send: () => { throw refusal(status, code); } });
    await ui.choose('approved'); await ui.press('review-record');
    assert.match(ui.text('review-locked'), new RegExp(words));
    assert.ok(!ui.byTid('review-form'));
    assert.equal(ui.focused(), 'review-locked');
    assert.ok(ui.byTid('your-verdict-v1') && ui.byTid('review-report'));
  });
}

// ── The phone ─────────────────────────────────────────────────────────────────────────

test('phone: the form is a sheet; Cancel keeps what was written; a recorded verdict closes it and says so', async (t) => {
  const ui = await mount(t, '/research/reviews/s3', { phone: true, review: () => version(), send: (n, s, w, note) => ({ verdicts: [verdict('v2', w, note)] }) });
  assert.ok(!ui.byTid('review-form'));
  await ui.press('review-open-sheet');
  await ui.choose('approved'); await ui.write('Holds.');
  await ui.press('review-cancel');
  assert.ok(!ui.byTid('review-form'));
  await ui.press('review-open-sheet');
  assert.equal(ui.propsOf(ui.byTid('review-note')).value, 'Holds.');
  await ui.press('review-record');
  assert.ok(!ui.byTid('review-form'));
  assert.match(ui.text('review-bar'), /Verdict recorded/);
  assert.equal(ui.focused(), 'review-open-sheet');
});

test('phone: a sheet closed while the write runs opens again when it was not recorded', async (t) => {
  let fail;
  const ui = await mount(t, '/research/reviews/s3', { phone: true, review: () => version(), send: () => new Promise((_, no) => { fail = no; }) });
  await ui.press('review-open-sheet'); await ui.choose('approved'); await ui.press('review-record'); await ui.press('review-cancel');
  await act(async () => { fail(refusal(500)); }); await ui.settle();
  assert.ok(ui.byTid('review-failed'));
});

test('a window widened with the sheet open keeps what was written, and narrowing it opens nothing', async (t) => {
  const ui = await mount(t, '/research/reviews/s3', { phone: true, review: () => version(), send: () => { throw refusal(500); } });
  await ui.press('review-open-sheet'); await ui.choose('approved'); await ui.write('Holds.');
  await ui.resize(false);
  assert.equal(ui.propsOf(ui.byTid('review-note')).value, 'Holds.');
  assert.equal(ui.focused(), 'review-record');
  await ui.press('review-record');
  assert.ok(ui.byTid('review-failed'));
  await ui.resize(true);
  assert.ok(!ui.byTid('review-form'));
});

test('phone: when nothing can be recorded there is no Record button, and the reason is above the report', async (t) => {
  const ui = await mount(t, '/research/reviews/s3', { phone: true, review: () => version({ can_record: false }) });
  assert.ok(!ui.byTid('review-bar'));
  const order = ui.nodes().map((n) => ui.propsOf(n)?.['data-testid']);
  assert.ok(order.includes('review-locked'));
  assert.ok(order.indexOf('review-locked') < order.indexOf('review-report'));
});

// ── Where it is reached from ──────────────────────────────────────────────────────────

test('both addresses are signed-in only, whatever the licence, and both account menus open the list', () => {
  const gated = [];
  const tree = researchStudyReviewsRoutes({ authOnly: (el) => { gated.push(el); return el; } });
  assert.deepEqual(tree.props.children.map((r) => r.props.path), ['/research/reviews', '/research/reviews/:uid']);
  assert.equal(gated.length, 2);
  for (const u of [{ role: 'founder' }, { role: 'partner', licences: ['partner'] }, { role: 'admin' }]) {
    assert.ok(accountRowsFor(u).some(([w, to]) => w === 'Asked to review' && to === '/research/reviews'), u.role);
  }
  assert.match(src('App.jsx'), /<Link to="\/research\/reviews"[\s\S]{0,420}?role="menuitem">\s*Asked to review\s*<\/Link>/);
});
