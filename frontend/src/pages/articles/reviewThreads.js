// D9806 (#9806): the Review comments sheet's model (canvas D9091, boards AR7 to AR11).
// Pure: it reads the comment rows of GET /api/articles/draft/:id and the
// refusals of POST /api/articles/:id/comments/:cid/replies, and says what the
// sheet draws. No request, no React.

import { refusalMessage } from './articleCanvas.js';

export const REPLY_MAX = 5000;
// AR7 a11y: the counter is announced at 4,800 and at 5,000.
export const REPLY_WARN = 4800;

const byTime = (a, b) => {
  const t = String(a.created_at || '').localeCompare(String(b.created_at || ''));
  return t || (Number(a.id) - Number(b.id));
};

/**
 * Threads from the flat comment list, oldest first. A thread is a comment with
 * no `parent_id`; its replies are every row whose chain of `parent_id`s leads
 * to it. The reply routes only answer a first comment, so a chain is one step
 * long, but a reply to a reply (an older row) still stays with its root, in
 * time order, rather than vanishing. A reply whose chain does not reach a
 * comment in the list (removed with its thread), or loops, is dropped, never
 * shown as a thread of its own.
 */
export function buildThreads(comments) {
  const rows = Array.isArray(comments) ? comments.filter((c) => c && c.id != null) : [];
  const byId = new Map(rows.map((c) => [Number(c.id), c]));
  const rootOf = (row) => {
    const seen = new Set();
    let at = row;
    while (at && at.parent_id != null) {
      if (seen.has(Number(at.id))) return null;
      seen.add(Number(at.id));
      at = byId.get(Number(at.parent_id));
    }
    return at ? Number(at.id) : null;
  };
  const tops = rows.filter((c) => c.parent_id == null).sort(byTime);
  return tops.map((c, i) => ({
    n: i + 1,
    id: c.id,
    comment: c,
    open: !c.resolved_at,
    general: !c.anchor,
    replies: rows.filter((r) => r.parent_id != null && rootOf(r) === Number(c.id)).sort(byTime),
  }));
}

/** The filter's counts: every thread is Open or Resolved, so they add up to the total. */
export function threadCounts(threads) {
  const open = threads.filter((t) => t.open).length;
  return { open, resolved: threads.length - open, total: threads.length };
}

export function filterThreads(threads, show) {
  return threads.filter((t) => (t.open ? show.open : show.resolved));
}

const isMine = (row, authorId) => authorId != null && row.author_id != null && Number(row.author_id) === Number(authorId);

/**
 * AR7B: "n of m open comments answered" counts open threads that have a reply
 * from the article's author. An admin's reply does not count, and resolved
 * threads are not counted.
 */
export function answeredCount(threads, authorId) {
  const open = threads.filter((t) => t.open);
  return { answered: open.filter((t) => t.replies.some((r) => isMine(r, authorId))).length, open: open.length };
}

export { isMine };

/**
 * The quoted passage. `anchor` is the passage text the reviewer quoted (up to
 * 120 characters, admin_articles.ts). A null anchor is a general comment.
 */
export function passageOf(anchor, body) {
  const a = typeof anchor === 'string' ? anchor.trim() : '';
  if (!a) return { kind: 'general' };
  return { kind: String(body || '').includes(a) ? 'found' : 'changed', text: a };
}

/**
 * S26's receipt contract for #9808 (2026-12-09, amended 12-10): an absent key is
 * not recorded, so nothing is drawn (the canvas draws Seen by only as ◇); null is
 * not seen yet, so nothing is drawn; a time is "Seen by {name}", or "Seen by the
 * reviewer" when the name is null. Never inferred from `resolved_at`.
 */
export function seenLine(reply) {
  if (!reply || !Object.prototype.hasOwnProperty.call(reply, 'seen_at')) return null;
  if (!reply.seen_at) return null;
  return reply.seen_by_name ? `Seen by ${reply.seen_by_name}` : 'Seen by the reviewer';
}

/** AR9B: a missing account reads "A reviewer", with no Admin tag. */
export function whoOf(row) {
  if (!row || !row.author_name) return { name: 'A reviewer', admin: false, gone: true };
  return { name: row.author_name, admin: row.author_role === 'admin', gone: false };
}

const fmt = (n) => n.toLocaleString('en-GB');

/** The reply box: Send is disabled while empty or only spaces, and over 5,000. */
export function replyCheck(text) {
  const s = String(text || '');
  const len = s.length;
  const empty = !s.trim();
  const over = len > REPLY_MAX;
  return {
    len,
    empty,
    over,
    canSend: !empty && !over,
    why: empty ? 'Write a reply first' : over ? `Shorten the reply to ${fmt(REPLY_MAX)} characters` : '',
    counter: `${fmt(len)} / ${fmt(REPLY_MAX)}${over ? ' · too long' : ''}`,
  };
}

/** The words the counter's polite live region says, only at 4,800 and at 5,000. */
export function counterAnnouncement(len) {
  if (len > REPLY_MAX) return `${fmt(len)} of ${fmt(REPLY_MAX)} characters, too long`;
  if (len >= REPLY_WARN) return `${fmt(len)} of ${fmt(REPLY_MAX)} characters`;
  return '';
}

/**
 * AR9E to AR9J: what a refused or failed send says. Every refusal keeps the
 * typed text in the box; none of them says it was posted.
 */
export function sendRefusal(e) {
  const status = e && e.status;
  const code = e && (e.code || e.error);
  if (status === 401) return { kind: 'signed_out', text: 'Your session ended. Sign in again; your reply is kept.' };
  if (status === 403) return { kind: 'not_yours', text: 'Only the article’s author replies here. Nothing was posted.' };
  if (status === 404 && code === 'comment_not_found') return { kind: 'comment_gone', text: 'That comment was removed. Nothing was posted.', copy: true };
  if (status === 404) return { kind: 'article_gone', text: 'This article was removed. Nothing was posted.', copy: true };
  if (status === 400 && code === 'empty') return { kind: 'empty', text: 'Write a reply first. Nothing was posted.' };
  return { kind: 'failed', text: 'Couldn’t send. Nothing was posted.', retry: true };
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const parse = (v) => {
  if (!v) return null;
  const s = String(v);
  const d = new Date(/[zZ]|[+-]\d\d:?\d\d$/.test(s) ? s : s.replace(' ', 'T') + 'Z');
  return Number.isNaN(d.getTime()) ? null : d;
};

/** "21 Oct 2026, 14:05" (UTC, as the Worker stores it), or null. */
export function stamp(v) {
  const d = parse(v);
  if (!d) return null;
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}, ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`;
}

/** "22 Oct 2026", or null. */
export function day(v) {
  const d = parse(v);
  return d ? `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}` : null;
}

/** The toolbar entry: "Review comments · 2 open", "· …" while reading, never a 0 it has not read. */
export function entryCount({ loading, threads }) {
  if (loading || !threads) return '…';
  if (!threads.length) return '0 comments';
  return `${threadCounts(threads).open} open`;
}

/**
 * AR7C (#9806 part 2): what a refused "Draft a reply with Eadwyn" says. The
 * reply option's own refusals first (article_assist.ts), then D1409's.
 */
export function draftRefusal(e) {
  const code = e?.data?.error || e?.data?.code || e?.code || '';
  if (code === 'comment_not_found') return { code, text: 'That comment was removed. Nothing was drafted or charged.' };
  if (code === 'not_found_or_forbidden') return { code, text: 'Only the article’s author can draft a reply here.' };
  if (code === 'support_session_refused') return { code, text: 'A support session cannot run Eadwyn on a member’s article.' };
  return refusalMessage(e);
}

/**
 * Accept puts Eadwyn's text in the box. Text already typed is kept: the
 * proposal goes after it, never over it.
 */
export function placeDraft(current, draft) {
  const d = String(draft || '').trim();
  const c = String(current || '');
  if (!c.trim()) return d;
  return d ? `${c.replace(/\s+$/, '')}\n\n${d}` : c;
}
