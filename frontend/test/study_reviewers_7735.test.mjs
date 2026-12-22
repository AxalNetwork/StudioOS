/**
 * D7735 part 3 (#7735, canvas D7703-p4 RST-26 to RST-26F) — the owner names a teammate on one report version, removes
 * one and reads the verdicts. The fixtures copy the shapes `research_study_reviews.ts` answers: `shares` and `reviews`
 * newest first with `limit` on the read only, `candidates` with `user_id` and `name`, and the Worker's refusal codes
 * and sentences. Every name and note is made up.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import { readFileSync } from 'node:fs';
import ReportAndMonitoring from '../src/pages/research/study/sections/ReportAndMonitoring.jsx';
import StudyReviewers from '../src/pages/research/study/StudyReviewers.jsx';
import { researchStudyReviewsApi } from '../src/lib/api/researchStudyReviews.js';
import { researchStudyReportsApi } from '../src/lib/api/researchStudyReports.js';
import { researchStudyStatusApi } from '../src/lib/api/researchStudyStatus.js';
import { candidatesView, reviewersView, rowAfterRemove, verdictWords } from '../src/pages/research/study/studyReportRead.js';
import { installDocument } from './_contracts_dom.mjs';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';

const WORKER = readFileSync(new URL('../../cloudflare-worker/src/routes/research_study_reviews.ts', import.meta.url), 'utf8');
const textOf = (n) => (!n ? '' : n.childNodes?.length ? n.childNodes.map(textOf).join('') : n.textContent || '');
const refusal = (status, code, message) => Object.assign(new Error(message), { status, code });
const share = (uid, id, name, over = {}) => ({ uid, reviewer_user_id: id, reviewer_name: name, named_by: 'Founder A',
  named_at: '2026-12-10 09:00:00', removed_at: null, live: true, can_read: true, ...over });
const B = share('sb', 2, 'Cofounder B');
const C = share('sc', 3, 'Cofounder C', { named_at: '2026-12-12 09:00:00' });
const gone = (s) => ({ ...s, live: false, can_read: false, removed_at: '2026-12-13 08:00:00' });
const review = (uid, id, name, verdict, note, at) => ({ uid, share_uid: 's', reviewer_user_id: id, reviewer_name: name, verdict, note, recorded_at: at });
const REVIEWS = [
  review('r3', 2, 'Cofounder B', 'approved', 'The sizing holds.', '2026-12-12 10:00:00'),
  review('r2', 3, 'Cofounder C', 'changes_requested', null, '2026-12-11 12:00:00'),
  review('r1', 2, 'Cofounder B', 'changes_requested', 'No source for the count.', '2026-12-11 10:00:00'),
];
const board = (shares = [], reviews = []) => ({ version: 2, limit: 20, shares, reviews });
/** A write's answer: the same lists, with no limit (the Worker sends it on the read only). */
const answer = (shares, reviews = []) => ({ version: 2, shares, reviews });
const PEOPLE = { version: 2, candidates: [{ user_id: 2, name: 'Cofounder B', named: false }, { user_id: 3, name: 'Cofounder C', named: false }] };
const VENTURE = { linked: true, state: 'readable', id: 81, name: 'Polar Freight' };

async function mount(t, over = {}, props = {}, { phone = false, before, element } = {}) {
  const calls = { board: 0, people: 0, name: [], remove: [] };
  const mock = (name, impl) => t.mock.method(researchStudyReviewsApi, name, impl);
  mock('reviewers', async (uid, v) => { calls.board += 1; assert.equal(uid, 'study-one'); return over.board ? over.board(calls.board, v) : board(); });
  mock('candidates', async (uid, v) => { calls.people += 1; return over.people ? over.people(calls.people, v) : PEOPLE; });
  mock('nameReviewer', async (uid, v, id) => { calls.name.push([uid, v, id]); return over.name(id, calls.name.length); });
  mock('removeReviewer', async (uid, v, s) => { calls.remove.push([uid, v, s]); return over.remove(s); });
  const restore = installDocument('', { focus: true });
  const oldMatch = globalThis.matchMedia;
  globalThis.matchMedia = (query) => ({ matches: phone && query === '(max-width: 1023px)', addEventListener() {}, removeEventListener() {} });
  before?.();
  const container = document.createElement('div'); document.body.appendChild(container);
  const root = createRoot(container);
  const el = element ?? React.createElement(StudyReviewers, { projectUid: 'study-one', version: 2, venture: VENTURE, archived: false, ...props });
  const settle = async () => { for (let i = 0; i < 6; i += 1) await act(async () => { await new Promise((r) => setImmediate(r)); }); };
  await act(async () => { root.render(React.createElement(MemoryRouter, null, el)); });
  await settle();
  let up = true;
  const unmount = async () => { if (up) { up = false; await act(async () => root.unmount()); } };
  t.after(async () => { await unmount(); globalThis.matchMedia = oldMatch; restore(); });
  const nodes = () => { const walk = (n) => [n, ...(n.childNodes || []).flatMap(walk)]; return walk(document.body); };
  const propsOf = (n) => Object.entries(n).find(([k]) => k.startsWith('__reactProps$'))?.[1];
  const byTid = (id) => nodes().find((n) => propsOf(n)?.['data-testid'] === id) || null;
  const act1 = async (node, event, arg = {}) => { await act(async () => { propsOf(node)[event]({ preventDefault() {}, stopPropagation() {}, ...arg }); }); await settle(); };
  const press = async (id) => { const n = byTid(id); assert.ok(n, id); assert.ok(!propsOf(n).disabled, `${id} is disabled`); await act1(n, 'onClick'); };
  const pick = async (id) => { const n = byTid(`reviewer-pick-${id}`); assert.ok(n && !propsOf(n).disabled, `pick ${id}`); await act1(n, 'onChange', { target: { checked: true } }); };
  const focused = () => propsOf(document.activeElement ?? {})?.['data-testid'] ?? propsOf(document.activeElement ?? {})?.id ?? null;
  return { calls, byTid, propsOf, nodes, press, pick, act1, settle, focused, unmount, text: (id) => textOf(byTid(id)), all: () => textOf(document.body) };
}

// ── The pure reading ──────────────────────────────────────────────────────────────────

test('who is named: live rows count, removed rows stay with their date, a departed teammate cannot open it', () => {
  const v = reviewersView({ status: 'ok', value: board([C, { ...B, can_read: false }, gone(share('sd', 4, 'Cofounder D'))]) });
  assert.deepEqual([v.count, v.limit], [2, 20]);
  assert.deepEqual(v.rows.map((r) => [r.name, r.live, r.canRead, r.named, r.removed]), [
    ['Cofounder C', true, true, 'Named by Founder A on 12 Dec 2026', null],
    ['Cofounder B', true, false, 'Named by Founder A on 10 Dec 2026', null],
    ['Cofounder D', false, false, 'Named by Founder A on 10 Dec 2026', 'Removed on 13 Dec 2026'],
  ]);
  assert.equal(reviewersView({ status: 'ok', value: board([share('x', 5, 'E', { named_by: null, named_at: null })]) }).rows[0].named, 'Named · date not recorded');
});

test('verdicts keep the Worker’s order; an earlier one is that person’s, not another’s; an unknown word is kept', () => {
  const v = reviewersView({ status: 'ok', value: board([B], REVIEWS) });
  assert.deepEqual(v.verdicts.map((r) => [r.uid, r.words, r.earlier]), [['r3', 'Approved', false], ['r2', 'Changes requested', false], ['r1', 'Changes requested', true]]);
  assert.equal(verdictWords('needs_more_work'), 'needs more work');
  // The two words are the two the Worker takes.
  assert.match(WORKER, /REVIEW_VERDICTS = \['approved', 'changes_requested'\]/);
});

test('a failed or shapeless read is Unavailable, never nobody; the two refusals are told apart by code', () => {
  assert.equal(reviewersView({ status: 'failed' }).state, 'unavailable');
  assert.equal(reviewersView({ status: 'ok', value: { shares: [] } }).state, 'unavailable');
  assert.equal(candidatesView({ status: 'failed', error: refusal(500, null, 'x') }).state, 'unavailable');
  assert.equal(candidatesView({ status: 'ok', value: {} }).state, 'unavailable');
  assert.equal(candidatesView({ status: 'failed', error: refusal(409, 'study_has_no_venture', 'x') }).state, 'no_venture');
  assert.deepEqual(candidatesView({ status: 'failed', error: refusal(403, 'venture_not_readable', 'No.') }), { state: 'refused', message: 'No.' });
  for (const code of ['study_has_no_venture', 'venture_not_readable', 'support_read_only']) assert.ok(WORKER.includes(`'${code}'`), code);
  assert.equal(candidatesView({ status: 'ok', value: { candidates: [] } }).state, 'none');
});

test('after Remove: the next row still named, else the previous one, else none', () => {
  const rows = [{ uid: 'a', live: true }, { uid: 'b', live: false }, { uid: 'c', live: false }, { uid: 'd', live: true }];
  assert.equal(rowAfterRemove(rows, 'b'), 'd');
  assert.equal(rowAfterRemove(rows.slice(0, 3), 'c'), 'a');
  assert.equal(rowAfterRemove([{ uid: 'b', live: false }], 'b'), null);
});

// ── RST-26, RST-26B: naming ───────────────────────────────────────────────────────────

test('nobody named: no count, no verdicts card; the picker opens from the button and takes focus', async (t) => {
  const m = await mount(t);
  assert.match(m.text('reviewer-nobody'), /Nobody is reviewing version 2\./);
  assert.doesNotMatch(m.all(), /\b0 (of|reviewers)/);
  assert.equal(m.byTid('report-verdicts'), null);
  assert.equal(m.byTid('reviewer-picker'), null);
  await m.press('reviewer-open-picker');
  assert.equal(m.focused(), 'reviewer-names');
});

test('naming: nobody is chosen in advance, the id sent is the chosen person’s, and the row, the mark, the words and focus follow', async (t) => {
  const m = await mount(t, { board: () => board([B]), name: () => answer([C, B]) });
  assert.equal(m.propsOf(m.byTid('reviewer-name')).disabled, true);
  assert.equal(m.propsOf(m.byTid('reviewer-pick-3')).checked, false);
  assert.equal(m.propsOf(m.byTid('reviewer-pick-2')).disabled, true);
  await m.pick(3);
  await m.press('reviewer-name');
  assert.deepEqual(m.calls.name, [['study-one', 2, 3]]);
  assert.equal(m.propsOf(m.byTid('reviewer-pick-3')).disabled, true);
  assert.match(m.text('reviewer-row-sc'), /Cofounder C.*Named by Founder A on 12 Dec 2026.*Can open it/);
  // The write's answer carries no limit: the one read stays.
  assert.match(m.text('report-reviewers'), /On this version · 2 of 20/);
  assert.equal(m.text('reviewer-said'), 'Cofounder C named on version 2');
  assert.equal(m.focused(), 'reviewer-names');
});

test('no field for an email address or an id: the picker’s only inputs are the names', async (t) => {
  const m = await mount(t, { board: () => board([B]) });
  const inputs = m.nodes().filter((n) => ['INPUT', 'TEXTAREA', 'SELECT'].includes(n.tagName));
  assert.deepEqual(inputs.map((n) => m.propsOf(n).type), ['radio', 'radio']);
});

test('a refused name: the Worker’s sentence under the picker, and both reads taken again', async (t) => {
  for (const [status, code, message] of [[403, 'not_a_teammate', 'Name only the venture’s founder or an accepted co-founder.'],
    [409, 'reviewer_limit', 'A version can have at most 20 reviewers. Remove one first.'], [409, 'study_changed', 'This study or its project changed. Read it again before saving.']]) {
    await t.test(code, async (tt) => {
      const m = await mount(tt, { board: () => board([B]), name: () => { throw refusal(status, code, message); } });
      await m.pick(3);
      await m.press('reviewer-name');
      assert.equal(m.text('reviewer-name-error'), message);
      assert.equal(m.propsOf(m.byTid('reviewer-name-error')).role, 'alert');
      assert.equal(m.propsOf(m.byTid('reviewer-names'))['aria-describedby'], m.propsOf(m.byTid('reviewer-name-error')).id);
      assert.deepEqual([m.calls.board, m.calls.people], [2, 2]);
      assert.equal(m.text('reviewer-said'), '');
    });
  }
});

test('an answer that was lost: the rows show what the Worker holds, and the person is no longer a choice', async (t) => {
  const m = await mount(t, { board: (n) => board(n === 1 ? [B] : [C, B]), name: () => { throw new Error('The request timed out.'); }, remove: () => answer([gone(C), B]) });
  await m.pick(3);
  await m.press('reviewer-name');
  assert.ok(m.byTid('reviewer-row-sc'));
  assert.equal(m.text('reviewer-name-error'), 'The request timed out.');
  assert.equal(m.propsOf(m.byTid('reviewer-name')).disabled, true);
  assert.equal(m.focused(), 'reviewer-names');
  // Removed again, that person is free but not already chosen: nobody is chosen in advance.
  await m.press('reviewer-remove-sc');
  await m.press('reviewer-remove-confirm-sc');
  assert.equal(m.propsOf(m.byTid('reviewer-pick-3')).disabled, false);
  assert.equal(m.propsOf(m.byTid('reviewer-pick-3')).checked, false);
});

test('the sentence is still said when the read after a refusal takes the picker away', async (t) => {
  const m = await mount(t, { board: () => board([B]), name: () => { throw refusal(403, 'venture_not_readable', 'You cannot read the linked venture now.'); },
    people: (n) => { if (n > 1) throw new Error('down'); return PEOPLE; } });
  await m.pick(3);
  await m.press('reviewer-name');
  assert.equal(m.byTid('reviewer-picker'), null);
  assert.equal(m.text('reviewer-write-error'), 'You cannot read the linked venture now.');
  assert.equal(m.focused(), 'report-reviewers-h');
});

test('a second press while naming sends nothing more', async (t) => {
  let release;
  const m = await mount(t, { board: () => board([B]), name: () => new Promise((r) => { release = () => r(answer([C, B])); }) });
  await m.pick(3);
  await m.press('reviewer-name');
  assert.equal(m.text('reviewer-name'), 'Naming…');
  await m.press('reviewer-name');
  assert.equal(m.calls.name.length, 1);
  release(); await m.settle();
  assert.ok(m.byTid('reviewer-row-sc'));
});

test('no one to name, no venture, a venture the owner cannot read, and a failed read: four answers, no picker', async (t) => {
  await t.test('no one', async (tt) => {
    const m = await mount(tt, { people: () => ({ version: 2, candidates: [] }) });
    assert.match(m.text('reviewer-no-one'), /Polar Freight has no co-founder to name\./);
    assert.ok(m.nodes().some((n) => n.tagName === 'A' && m.propsOf(n).href === '/projects/81/settings/team'));
    assert.equal(m.byTid('reviewer-picker') ?? m.byTid('reviewer-open-picker'), null);
  });
  await t.test('no venture', async (tt) => {
    const m = await mount(tt, { people: () => { throw refusal(409, 'study_has_no_venture', 'Link this study to a venture before you name a reviewer.'); } }, { venture: null });
    assert.match(m.text('reviewer-no-venture'), /Link a venture on Scope before you ask for a review\./);
    assert.ok(m.nodes().some((n) => n.tagName === 'A' && m.propsOf(n).href === '/research/projects/study-one/study/scope'));
  });
  await t.test('refused', async (tt) => {
    const m = await mount(tt, { board: () => board([C, B]), people: () => { throw refusal(403, 'venture_not_readable', 'You cannot read the linked venture now, so you cannot name its teammates.'); } }, { venture: null });
    assert.match(m.text('reviewer-refused'), /You cannot read the linked venture now.*stay listed below/);
    assert.ok(m.byTid('reviewer-remove-sb'), 'a named reviewer can still be removed');
    assert.equal(m.byTid('reviewer-picker'), null);
  });
  await t.test('failed', async (tt) => {
    const m = await mount(tt, { board: () => board([B]), people: () => { throw new Error('down'); } });
    assert.match(m.text('report-reviewers'), /Who can be named could not be read\./);
    assert.doesNotMatch(m.text('report-reviewers'), /no co-founder to name/);
    assert.ok(m.byTid('reviewer-row-sb'));
  });
});

test('the reviewers could not be read: Unavailable with Try again, never nobody; Try again reads both', async (t) => {
  const m = await mount(t, { board: (n) => { if (n === 1) throw new Error('down'); return board([B]); } });
  assert.match(m.text('report-reviewers'), /The reviewers could not be read\./);
  assert.doesNotMatch(m.all(), /Nobody is reviewing/);
  assert.equal(m.byTid('reviewer-open-picker'), null);
  const again = m.nodes().find((n) => n.tagName === 'BUTTON' && /Try again/.test(textOf(n)));
  await m.act1(again, 'onClick');
  assert.ok(m.byTid('reviewer-row-sb'));
  assert.deepEqual([m.calls.board, m.calls.people], [2, 2]);
  assert.equal(m.focused(), 'report-reviewers-h');
});

// ── Removing ──────────────────────────────────────────────────────────────────────────

test('removing asks first; Keep and Escape change nothing and return to that row', async (t) => {
  const m = await mount(t, { board: () => board([C, B]) });
  await m.press('reviewer-remove-sc');
  assert.match(m.text('reviewer-ask-sc'), /Remove Cofounder C\? They can no longer open version 2\. Their verdicts stay here\./);
  assert.equal(m.focused(), 'reviewer-ask-sc');
  await m.press('reviewer-keep-sc');
  assert.equal(m.focused(), 'reviewer-remove-sc');
  await m.press('reviewer-remove-sb');
  await m.act1(m.byTid('reviewer-ask-sb'), 'onKeyDown', { key: 'Escape' });
  assert.equal(m.byTid('reviewer-ask-sb'), null);
  assert.equal(m.focused(), 'reviewer-remove-sb');
  assert.deepEqual(m.calls.remove, []);
});

test('removed: the row stays with its date and no Remove, the count drops, the verdicts stay, focus goes to the next row', async (t) => {
  const m = await mount(t, { board: () => board([C, B], REVIEWS), remove: () => answer([gone(C), B], REVIEWS) });
  await m.press('reviewer-remove-sc');
  await m.press('reviewer-remove-confirm-sc');
  assert.deepEqual(m.calls.remove, [['study-one', 2, 'sc']]);
  assert.match(m.text('reviewer-row-sc'), /Removed on 13 Dec 2026.*Removed/);
  assert.equal(m.byTid('reviewer-remove-sc'), null);
  assert.match(m.text('report-reviewers'), /1 of 20/);
  assert.ok(m.byTid('report-verdict-r2'));
  assert.equal(m.text('reviewer-said'), 'Cofounder C removed');
  assert.equal(m.focused(), 'reviewer-remove-sb');
  assert.equal(m.propsOf(m.byTid('reviewer-pick-3')).disabled, false, 'a removed person can be named again');
});

test('the last one removed: focus goes to where a reviewer is named, never the page top', async (t) => {
  const m = await mount(t, { board: () => board([B]), remove: () => answer([gone(B)]) });
  await m.press('reviewer-remove-sb');
  await m.press('reviewer-remove-confirm-sb');
  assert.match(m.text('reviewer-nobody'), /Nobody is reviewing version 2/);
  assert.equal(m.focused(), 'reviewer-open-picker');
});

test('already removed elsewhere: the sentence is under that row, which now reads Removed', async (t) => {
  const m = await mount(t, { board: (n) => board(n === 1 ? [C, B] : [gone(C), B]), remove: () => { throw refusal(409, 'reviewer_removed', 'That person was already removed from this version.'); } });
  await m.press('reviewer-remove-sc');
  await m.press('reviewer-remove-confirm-sc');
  assert.equal(m.text('reviewer-error-sc'), 'That person was already removed from this version.');
  assert.match(m.text('reviewer-row-sc'), /Removed on 13 Dec 2026/);
  assert.equal(m.text('reviewer-said'), '');
});

// ── Verdicts, read-only, phone ────────────────────────────────────────────────────────

test('verdicts: newest first with note or No note, history kept, and the three words told apart', async (t) => {
  const m = await mount(t, { board: () => board([C, B], REVIEWS) });
  assert.match(m.text('report-verdict-r3'), /Cofounder B.*✓Approved.*“The sizing holds\.”.*12 Dec 2026$/);
  assert.match(m.text('report-verdict-r2'), /Changes requested.*No note.*11 Dec 2026$/);
  assert.match(m.text('report-verdict-r1'), /earlier, kept as history/);
  assert.match(m.text('report-verdicts'), /It is not Reviewed by you, and not Needs review\./);
});

test('archived and support sessions read only, each saying which; nothing asks who can be named', async (t) => {
  await t.test('archived', async (tt) => {
    const m = await mount(tt, { board: () => board([B], REVIEWS) }, { archived: true });
    assert.match(m.text('reviewer-read-only'), /This study is archived\./);
    assert.equal(m.calls.people, 0);
    for (const id of ['reviewer-picker', 'reviewer-open-picker', 'reviewer-remove-sb']) assert.equal(m.byTid(id), null, id);
    assert.ok(m.byTid('report-verdict-r3'));
  });
  await t.test('support session', async (tt) => {
    const m = await mount(tt, { board: () => board([B]) }, {}, { before: () => localStorage.setItem('supportSession', JSON.stringify({ expires_at: '2999-01-01T00:00:00Z' })) });
    assert.match(m.text('reviewer-read-only'), /Support session · read-only/);
    assert.equal(m.byTid('reviewer-remove-sb'), null);
    assert.equal(m.calls.people, 0);
  });
  await t.test('a support session only the Worker knew of', async (tt) => {
    const m = await mount(tt, { board: () => board([B]), name: () => { throw refusal(403, 'support_read_only', 'Support sessions cannot change research studies.'); } });
    await m.pick(3);
    await m.press('reviewer-name');
    assert.match(m.text('reviewer-read-only'), /Support session · read-only/);
    assert.equal(m.byTid('reviewer-picker'), null);
  });
});

test('archived in another tab: the first refusal turns the section read only', async (t) => {
  const locked = () => { throw refusal(409, 'project_archived', 'Restore this project before changing its study.'); };
  for (const write of ['name', 'remove']) {
    await t.test(write, async (tt) => {
      const m = await mount(tt, { board: () => board([B]), name: locked, remove: locked });
      if (write === 'name') { await m.pick(3); await m.press('reviewer-name'); }
      else { await m.press('reviewer-remove-sb'); await m.press('reviewer-remove-confirm-sb'); }
      assert.match(m.text('reviewer-read-only'), /This study is archived\./);
      assert.equal(m.byTid('reviewer-picker') ?? m.byTid('reviewer-remove-sb'), null);
      assert.equal(m.focused(), 'report-reviewers-h');
    });
  }
});

test('phone: the picker is a sheet that closes on Name; earlier verdicts open on request', async (t) => {
  const m = await mount(t, { board: () => board([B], REVIEWS), name: () => answer([C, B], REVIEWS) }, {}, { phone: true });
  assert.equal(m.byTid('reviewer-picker'), null);
  await m.press('reviewer-open-picker');
  const dialog = m.nodes().find((n) => m.propsOf(n)?.role === 'dialog');
  assert.match(textOf(dialog), /Name a reviewer.*the founder and co-founders of Polar Freight, by name/);
  await m.pick(3);
  await m.press('reviewer-name');
  assert.equal(m.byTid('reviewer-picker'), null);
  assert.ok(m.byTid('reviewer-row-sc'));
  assert.equal(m.focused(), 'reviewer-open-picker');
  assert.equal(m.byTid('report-verdict-r1'), null);
  assert.equal(m.text('report-verdicts-earlier'), '1 earlier verdict');
  await m.press('report-verdicts-earlier');
  assert.ok(m.byTid('report-verdict-r1'));
});

// ── In the Report tab ─────────────────────────────────────────────────────────────────

test('the live assembly has no reviewers; each version asks for its own, and a late answer never lands on another version', async (t) => {
  const PARTS = { scope: { state: 'recorded' } };
  t.mock.method(researchStudyReportsApi, 'versions', async () => ({ versions: [{ uid: 'v2', version: 2, taken_at: '2026-12-10 00:00:00', taken_by: 'A' }, { uid: 'v1', version: 1, taken_at: '2026-12-01 00:00:00', taken_by: 'A' }] }));
  t.mock.method(researchStudyReportsApi, 'live', async () => ({ version: null, parts: PARTS }));
  t.mock.method(researchStudyReportsApi, 'version', async (uid, n) => ({ version: n, parts: PARTS, taken_at: '2026-12-01 00:00:00' }));
  t.mock.method(researchStudyStatusApi, 'needsReview', async () => ({ recorded: true, references: [], findings_question_changed: [] }));
  t.mock.method(researchStudyStatusApi, 'reviewHistory', async () => ({ reviews: [], total: 0 }));
  const asked = []; let late;
  const m = await mount(t, { board: (n, v) => { asked.push(v); return v === 2 ? new Promise((r) => { late = () => r(board([C])); }) : { ...board([B]), version: 1 }; },
    people: () => ({ version: 1, candidates: [] }) }, {},
  { element: React.createElement(ReportAndMonitoring, { projectUid: 'study-one', archived: false, data: { venture: VENTURE } }) });
  assert.ok(m.byTid('report-reviewers-live'));
  assert.deepEqual(asked, []);
  await m.press('report-open-2');
  await m.press('report-open-1');
  late(); await m.settle();
  assert.deepEqual(asked, [2, 1]);
  assert.ok(m.byTid('reviewer-row-sb'));
  assert.equal(m.byTid('reviewer-row-sc'), null);
  assert.match(m.text('reviewer-no-one'), /Polar Freight has no co-founder/);
  // Back to version 2, whose read is still out: version 1's reviewer is not shown under it meanwhile.
  await m.press('report-open-2');
  assert.equal(m.byTid('reviewer-row-sb'), null);
  late(); await m.settle();
  assert.ok(m.byTid('reviewer-row-sc'));
});
