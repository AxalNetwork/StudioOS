/**
 * D9806 (#9806) — the Review comments sheet, to the Article Authoring Review Replies canvas (D9091, AR7 to AR11).
 * The comment rows have the exact shape main's `GET /api/articles/draft/:id` returns (articles.ts, the comment
 * SELECT: id, author_id, body, anchor, resolved_at, created_at, parent_id, edited_at, author_name, author_role,
 * resolved_by_name). Every name and sentence is bracketed sample content.
 *
 * Run with:  node --import ./frontend/test/_deck-loader.mjs --test frontend/test/article_review_replies_9806.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import {
  REPLY_MAX, buildThreads, threadCounts, filterThreads, answeredCount, passageOf, seenLine, whoOf,
  replyCheck, counterAnnouncement, sendRefusal, stamp, entryCount, draftRefusal, placeDraft,
} from '../src/pages/articles/reviewThreads.js';
import ArticleReviewSheet, { ReplyBox, CommentRow, EadwynProposal } from '../src/pages/articles/ArticleReviewSheet.jsx';

const AUTHOR = 7;
const BODY = '[Intro paragraph.]\n\n[Most first hires fail within a year, one study says.]\n\n[Closing section.]';
const cmt = (over) => ({
  id: 0, author_id: 3, body: '', anchor: null, resolved_at: null, created_at: '2026-10-21 14:05:00',
  parent_id: null, edited_at: null, author_name: '[Rae Reviewer]', author_role: 'admin', resolved_by_name: null, ...over,
});
const C1 = cmt({ id: 101, body: '[Which study is this from?]', anchor: '[Most first hires fail within a year' });
const C2 = cmt({ id: 102, body: '[The closing section stops short.]', created_at: '2026-10-21 14:09:00', edited_at: '2026-10-21 14:20:00' });
const C3 = cmt({ id: 103, body: '[Spell out “ops” the first time.]', anchor: '[our ops lead owned payroll', created_at: '2026-10-21 14:11:00', resolved_at: '2026-10-22 08:00:00', resolved_by_name: '[Rae Reviewer]' });
const R_ADMIN = cmt({ id: 104, parent_id: 102, author_id: 4, author_name: '[Tom Becker]', body: '[Agree. One paragraph.]', created_at: '2026-10-22 09:30:00' });
const R_MINE = cmt({ id: 105, parent_id: 101, author_id: AUTHOR, author_name: '[Ada Example]', author_role: 'member', body: '[It is the Sample Labour Survey 2025.]', created_at: '2026-10-23 10:00:00' });
const ORPHAN = cmt({ id: 106, parent_id: 999, body: '[reply to a removed thread]', created_at: '2026-10-23 11:00:00' });
// Out of order on purpose: the sheet sorts oldest first itself.
const ROWS = [R_ADMIN, C3, C1, ORPHAN, C2];
const ARTICLE = { id: 41, title: '[Hiring your first operator]', status: 'changes_requested', author_user_id: AUTHOR, body_markdown: BODY, rejection_reason: '[Tighten the sources before this goes out.]', submitted_at: '2026-11-03 09:00:00' };

const sheet = (over = {}) => renderToStaticMarkup(h(ArticleReviewSheet, {
  article: ARTICLE, comments: ROWS, viewer: { readOnly: false }, loading: false, refreshFailed: null,
  onRetryRefresh() {}, onReply: async () => {}, onJump() {}, onClose() {}, onSendForReview() {}, sentIds: new Set(), phone: false, ...over,
}));
const count = (html, re) => (html.match(re) || []).length;

test('threads nest by parent_id, oldest first, and a reply whose thread is gone is dropped', () => {
  const t = buildThreads(ROWS);
  assert.deepEqual(t.map((x) => [x.n, x.id]), [[1, 101], [2, 102], [3, 103]]);
  assert.deepEqual(t[1].replies.map((r) => r.id), [104]);
  assert.deepEqual(t[0].replies, []);
  assert.ok(!t.some((x) => x.id === 106) && !t.some((x) => x.replies.some((r) => r.id === 106)), 'the orphan is not drawn');
  assert.equal(t[1].general, true);
  assert.equal(t[0].general, false);
  assert.deepEqual(buildThreads(null), []);
});

test('the filter counts add up, and "answered" counts only open threads with a reply from the author', () => {
  const t = buildThreads([...ROWS, R_MINE]);
  const c = threadCounts(t);
  assert.deepEqual(c, { open: 2, resolved: 1, total: 3 });
  assert.equal(c.open + c.resolved, c.total);
  assert.deepEqual(filterThreads(t, { open: true, resolved: false }).map((x) => x.id), [101, 102]);
  assert.deepEqual(filterThreads(t, { open: false, resolved: true }).map((x) => x.id), [103]);
  // Comment 2 has only an admin's reply, so it is not answered; comment 1 has the author's.
  assert.deepEqual(answeredCount(t, AUTHOR), { answered: 1, open: 2 });
  assert.deepEqual(answeredCount(buildThreads(ROWS), AUTHOR), { answered: 0, open: 2 });
  const mineOnResolved = cmt({ id: 107, parent_id: 103, author_id: AUTHOR, created_at: '2026-10-24 10:00:00' });
  assert.deepEqual(answeredCount(buildThreads([...ROWS, mineOnResolved]), AUTHOR), { answered: 0, open: 2 }, 'resolved threads are not counted');
  assert.equal(entryCount({ loading: true, threads: t }), '…', 'no count while reading');
  assert.equal(entryCount({ loading: false, threads: [] }), '0 comments');
  assert.equal(entryCount({ loading: false, threads: t }), '2 open');
});

test('Send is disabled while empty or blank and over 5,000; the counter says why in words', () => {
  assert.equal(REPLY_MAX, 5000);
  for (const s of ['', '   ', '\n\t']) assert.equal(replyCheck(s).canSend, false, JSON.stringify(s));
  assert.equal(replyCheck('').why, 'Write a reply first');
  assert.deepEqual([replyCheck('a').canSend, replyCheck('a'.repeat(5000)).canSend], [true, true]);
  const over = replyCheck('a'.repeat(5212));
  assert.equal(over.canSend, false);
  assert.equal(over.counter, '5,212 / 5,000 · too long');
  assert.equal(over.why, 'Shorten the reply to 5,000 characters');
  assert.equal(replyCheck('a'.repeat(85)).counter, '85 / 5,000');
  assert.equal(counterAnnouncement(4799), '');
  assert.equal(counterAnnouncement(4800), '4,800 of 5,000 characters');
  assert.equal(counterAnnouncement(5001), '5,001 of 5,000 characters, too long');
});

test('each refusal keeps the text and says nothing was posted (AR9E to AR9J)', () => {
  const cases = [
    [{ status: 404, code: 'not_found' }, 'article_gone', 'This article was removed. Nothing was posted.'],
    [{ status: 404, code: 'comment_not_found' }, 'comment_gone', 'That comment was removed. Nothing was posted.'],
    [{ status: 400, code: 'empty' }, 'empty', 'Write a reply first. Nothing was posted.'],
    [{ status: 403, code: 'not_your_article' }, 'not_yours', 'Only the article’s author replies here. Nothing was posted.'],
    [{ status: 401, code: 'unauthorized' }, 'signed_out', 'Your session ended. Sign in again; your reply is kept.'],
    [new TypeError('Failed to fetch'), 'failed', 'Couldn’t send. Nothing was posted.'],
    [{ status: 500, code: 'internal' }, 'failed', 'Couldn’t send. Nothing was posted.'],
  ];
  for (const [e, kind, text] of cases) assert.deepEqual([sendRefusal(e).kind, sendRefusal(e).text], [kind, text], kind);
  assert.equal(sendRefusal({ status: 404, code: 'comment_not_found' }).copy, true);
  assert.equal(sendRefusal({ status: 500 }).retry, true);
});

test('the passage, Not recorded names and the Seen by receipt follow S26’s #9808 contract', () => {
  assert.deepEqual(passageOf(C1.anchor, BODY), { kind: 'found', text: C1.anchor });
  assert.deepEqual(passageOf(C3.anchor, BODY), { kind: 'changed', text: C3.anchor });
  assert.deepEqual(passageOf(null, BODY), { kind: 'general' });
  assert.deepEqual(whoOf({ author_name: null, author_role: 'admin' }), { name: 'A reviewer', admin: false, gone: true });
  // Absent keys: not recorded (before #9808). Null: not seen yet. Never from resolved_at.
  assert.equal(seenLine(R_MINE), null);
  assert.equal(seenLine({ ...R_MINE, resolved_at: '2026-10-25 10:00:00' }), null);
  assert.equal(seenLine({ ...R_MINE, seen_at: null, seen_by_name: null }), null);
  assert.equal(seenLine({ ...R_MINE, seen_at: '2026-10-24 09:00:00', seen_by_name: '[Rae Reviewer]' }), 'Seen by [Rae Reviewer]');
  assert.equal(seenLine({ ...R_MINE, seen_at: '2026-10-24 09:00:00', seen_by_name: null }), 'Seen by the reviewer');
  const mine = renderToStaticMarkup(h(CommentRow, { row: { ...R_MINE, seen_at: '2026-10-24 09:00:00', seen_by_name: null }, authorId: AUTHOR, reply: true }));
  assert.match(mine, />you</);
  assert.match(mine, /Seen by the reviewer/);
  const theirs = renderToStaticMarkup(h(CommentRow, { row: { ...R_ADMIN, seen_at: '2026-10-24 09:00:00', seen_by_name: '[X]' }, authorId: AUTHOR, reply: true }));
  assert.doesNotMatch(theirs, /Seen by|>you</, 'only the author’s own replies carry a receipt');
  assert.equal(stamp('2026-10-21 14:05:00'), '21 Oct 2026, 14:05');
});

test('AR7: the author sees the note without a reply box, the filter, three threads and Reply on each', () => {
  const html = sheet();
  assert.match(html, /role="dialog"[^>]*aria-labelledby="review-sheet-title"/);
  assert.match(html, /Sent back with this note/);
  assert.match(html, /Tighten the sources before this goes out/);
  assert.match(html, /The note is not a comment, so it has no reply box\./);
  assert.match(html, /Open <span[^>]*>\(2\)<\/span>/);
  assert.match(html, /Resolved <span[^>]*>\(1\)<\/span>/);
  assert.deepEqual([...html.matchAll(/aria-label="(Comment \d, \w+)"/g)].map((m) => m[1]), ['Comment 1, open', 'Comment 2, open', 'Comment 3, resolved']);
  assert.match(html, /Jump to passage/);
  assert.match(html, /General comment/);
  assert.match(html, /Edited 21 Oct 2026, 14:20/);
  assert.equal(count(html, /data-testid="review-reply-open"/g), 2, 'Reply on each open thread; the resolved one is collapsed');
  assert.match(html, /0 of 2<\/b> open comments answered/);
  assert.doesNotMatch(html, /review-read-only/);
  // A resolved thread, opened, still takes a reply, with the reopen line (owner Q2 A).
  const resolvedOnly = sheet({ comments: [C3] });
  assert.match(resolvedOnly, /Show ›/);
});

test('an admin on someone else’s article reads every thread and gets no reply control (403 not_your_article)', () => {
  const html = sheet({ viewer: { readOnly: true } });
  assert.match(html, /Read-only here/);
  assert.match(html, /Admins reply in the review panel/);
  assert.match(html, /href="\/admin\/articles\/41"/);
  assert.equal(count(html, /data-testid="review-reply-open"/g), 0);
  assert.equal(count(html, /data-testid="review-reply-box"/g), 0);
  assert.doesNotMatch(html, /review-footer/);
  assert.equal(count(html, /data-testid="review-thread"/g), 3);
});

test('the reply box: the no-edit rule before Send, Send disabled while empty, a sent reply marked Sent', () => {
  const box = renderToStaticMarkup(h(ReplyBox, { toName: '[Rae Reviewer]', draftKey: 'k', onSend: async () => {}, onCancel() {}, signInHref: '/login' }));
  assert.match(box, /aria-label="Reply to \[Rae Reviewer\]"/);
  assert.match(box, /You can’t edit or delete a reply after you send it\./);
  assert.match(box, /0 \/ 5,000/);
  assert.match(box, /<button[^>]*disabled=""[^>]*data-testid="review-reply-send"/);
  assert.match(box, /Write a reply first/);
  const sent = sheet({ comments: [...ROWS, R_MINE], sentIds: new Set([105]) });
  assert.match(sent, /Sent · just now/);
  assert.match(sent, /1 of 2<\/b> open comments answered/);
  assert.match(sent, /No reply from you yet/);
});

test('AR8 and AR9A: empty with Send for review, in review since its date, and loading with no counts', () => {
  const empty = sheet({ comments: [] });
  assert.match(empty, /No review comments on this article/);
  assert.match(empty, />Send for review</);
  const inReview = sheet({ comments: [], article: { ...ARTICLE, status: 'in_review', rejection_reason: null } });
  assert.match(inReview, /In review since <span[^>]*>3 Nov 2026<\/span>/);
  assert.doesNotMatch(inReview, />Send for review</);
  const loading = sheet({ comments: [], loading: true });
  assert.match(loading, /Reading review comments…/);
  assert.doesNotMatch(loading, /\(0\)|0 open|No review comments/);
});

test('the article page shows the sheet and drops the newest-comment banner and the flat list', () => {
  const src = readFileSync(resolve('frontend/src/pages/ArticleAuthorPage.jsx'), 'utf8');
  assert.doesNotMatch(src, /reviewerNote/);
  assert.doesNotMatch(src, /comments\.map\(\(c\) =>/);
  assert.match(src, /api\.replyToComment\(article\.id, cid, text\)/);
  assert.match(src, /<ArticleReviewSheet/);
  assert.match(src, /Reviewer asked for changes\.<\/b> Reply on the review comments\./);
  assert.match(src, /Reply sent\. \$\{whoOf\(parent\)\.name\} gets a notice; your text stays here\./);
});

test('AR7C: Eadwyn proposes into the box; Accept keeps typed text, and only Send posts', () => {
  assert.equal(placeDraft('', '  [Draft text.]  '), '[Draft text.]');
  assert.equal(placeDraft('[Mine first.]\n', '[Draft text.]'), '[Mine first.]\n\n[Draft text.]', 'typed text is kept, never replaced');
  assert.equal(placeDraft('[Mine.]', ''), '[Mine.]');
  assert.equal(draftRefusal({ status: 404, code: 'comment_not_found' }).text, 'That comment was removed. Nothing was drafted or charged.');
  assert.equal(draftRefusal({ status: 404, code: 'not_found_or_forbidden' }).text, 'Only the article’s author can draft a reply here.');
  assert.equal(draftRefusal({ status: 402, code: 'budget_exhausted' }).topUp, true, 'D1409’s refusals still apply');
  const card = renderToStaticMarkup(h(EadwynProposal, { n: 1, to: C1.body, text: '[It is the Sample Labour Survey 2025.]', cost: { charged_microusd: 2000 }, hold: 4000, onAccept() {}, onEdit() {}, onDiscard() {} }));
  assert.match(card, /aria-label="Proposal from Eadwyn: a reply to comment 1"/);
  assert.match(card, /Accept into the reply box/);
  assert.match(card, /Edit in the box/);
  assert.match(card, />Discard</);
  assert.match(card, /Charged \$0\.002 of \$0\.004 held · the rest is released/);
  assert.match(card, /Nothing is posted until you press Send there\. Eadwyn never sends a reply\./);
  assert.doesNotMatch(card, />Send</, 'the proposal has no Send of its own');
  const noCharge = renderToStaticMarkup(h(EadwynProposal, { n: 1, to: '', text: 'x', cost: { charged_microusd: null }, hold: 4000, onAccept() {}, onEdit() {}, onDiscard() {} }));
  assert.match(noCharge, /Charge not recorded yet/, 'an unread charge is never $0');
  const props = { toName: '[Rae Reviewer]', draftKey: 'k', onSend: async () => {}, onCancel() {}, signInHref: '/login' };
  assert.match(renderToStaticMarkup(h(ReplyBox, { ...props, eadwyn: { quote() {}, draft() {}, decide() {} } })), /Draft a reply with Eadwyn/);
  assert.doesNotMatch(renderToStaticMarkup(h(ReplyBox, props)), /Draft a reply with Eadwyn/, 'no control without the author’s draft route');
  const src = readFileSync(resolve('frontend/src/pages/ArticleAuthorPage.jsx'), 'utf8');
  assert.match(src, /draftWith=\{article\.status !== 'published' && Number\(article\.author_user_id\) === Number\(user\?\.id\)/);
  assert.match(src, /articleAuthoringApi\.draftReply\(article\.id, cid, railPressHeaders\('draft:article-reply'\)\)/);
});

test('043: the box counts as the Worker cuts (UTF-16 units, slice(0, 5000)); it refuses rather than cut', () => {
  const astral = '😀'.repeat(2500); // 5,000 UTF-16 units: exactly what the Worker keeps
  assert.equal(replyCheck(astral).len, 5000);
  assert.equal(replyCheck(astral).canSend, true);
  assert.equal(replyCheck(astral + 'a').canSend, false, 'one unit more would be cut by the Worker, so Send is off');
  assert.equal(replyCheck('a'.repeat(4999) + ' ').canSend, true);
});

// ─────────────────────────────────────────────── continuation (11 Dec)

test('a reply to a reply stays with its root thread, in time order; a broken or looping chain is dropped', () => {
  // The reply routes answer a first comment only (articles.ts, parent_id IS NULL), so these are older rows.
  const NESTED = cmt({ id: 120, parent_id: 104, author_id: AUTHOR, author_name: '[Ada Example]', author_role: 'member', body: '[Will do.]', created_at: '2026-10-22 10:00:00' });
  const DEEPER = cmt({ id: 121, parent_id: 120, body: '[Thanks.]', created_at: '2026-10-22 11:00:00' });
  const LOOP_A = cmt({ id: 130, parent_id: 131, created_at: '2026-10-23 12:00:00' });
  const LOOP_B = cmt({ id: 131, parent_id: 130, created_at: '2026-10-23 12:01:00' });
  const t = buildThreads([DEEPER, ...ROWS, NESTED, LOOP_A, LOOP_B]);
  assert.deepEqual(t.map((x) => x.id), [101, 102, 103], 'no reply becomes a thread of its own');
  assert.deepEqual(t[1].replies.map((r) => r.id), [104, 120, 121], 'every reply under comment 2, oldest first');
  assert.ok(!t.some((x) => x.replies.some((r) => [106, 130, 131].includes(r.id))), 'orphans and loops are not drawn');
  // The author's reply two steps down still answers the thread.
  assert.deepEqual(answeredCount(t, AUTHOR), { answered: 1, open: 2 });
  const html = sheet({ comments: [...ROWS, NESTED, DEEPER] });
  assert.match(html, /aria-label="Replies to comment 2"[^]*\[Agree\. One paragraph\.\][^]*\[Will do\.\][^]*\[Thanks\.\]/);
});

test('the counts follow a thread that changes status: resolved, then reopened', () => {
  const resolved = ROWS.map((r) => (r.id === 101 ? { ...r, resolved_at: '2026-10-25 09:00:00', resolved_by_name: '[Rae Reviewer]' } : r));
  const withMine = [...resolved, R_MINE];
  assert.deepEqual(threadCounts(buildThreads(withMine)), { open: 1, resolved: 2, total: 3 });
  assert.deepEqual(answeredCount(buildThreads(withMine), AUTHOR), { answered: 0, open: 1 }, 'an answer on a resolved thread no longer counts');
  assert.equal(entryCount({ loading: false, threads: buildThreads(withMine) }), '1 open');
  const html = sheet({ comments: withMine });
  assert.match(html, /Open <span[^>]*>\(1\)<\/span>/);
  assert.match(html, /Resolved <span[^>]*>\(2\)<\/span>/);
  assert.match(html, /aria-label="Comment 1, resolved"/);
  // The reviewer reopens it: back to two open, and the author's reply counts again.
  const reopened = withMine.map((r) => (r.id === 101 ? { ...r, resolved_at: null, resolved_by_name: null } : r));
  assert.deepEqual(threadCounts(buildThreads(reopened)), { open: 2, resolved: 1, total: 3 });
  assert.deepEqual(answeredCount(buildThreads(reopened), AUTHOR), { answered: 1, open: 2 });
});

test('the landed #9808 read (#10172): every row carries seen_at and seen_by_name; only the author’s seen replies say so', () => {
  // The shape of GET /api/articles/draft/:id on main after #10172: both keys on every row, null where nothing was seen.
  const landed = [...ROWS, R_MINE].map((r) => ({ ...r, seen_at: null, seen_by_name: null }));
  landed[landed.length - 1] = { ...landed[landed.length - 1], seen_at: '2026-10-24 09:00:00', seen_by_name: null };
  const html = sheet({ comments: landed });
  assert.equal(count(html, /Seen by/g), 1, 'one receipt: the author’s seen reply');
  assert.match(html, /Seen by the reviewer/, 'the name is null when that account is gone; the time is kept');
  assert.equal(seenLine(landed.find((r) => r.id === 104)), null, 'an admin’s reply has no receipt');
});

test('composing: Send in the box is the one filled action; Send for review again stays outlined until a reply is sent', () => {
  const composing = sheet({ comments: ROWS });
  assert.match(composing, /class="[^"]*border-slate-300[^"]*"[^>]*data-testid="review-send-again"/);
  const answered = sheet({ comments: [...ROWS, R_MINE] });
  assert.match(answered, /class="[^"]*bg-violet-600[^"]*"[^>]*data-testid="review-send-again"/);
});
