import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2, Loader2, MessageSquare, X } from 'lucide-react';
import { useEscapeClose } from '../../components/useEscapeClose.js';
import {
  answeredCount, buildThreads, counterAnnouncement, day, filterThreads, isMine,
  passageOf, replyCheck, seenLine, sendRefusal, stamp, threadCounts, whoOf,
} from './reviewThreads.js';

// ---------------------------------------------------------------------------
// D9806 (#9806): the Review comments sheet, built to the Article Authoring
// Review Replies canvas (D9091, boards AR7 to AR11).
//   AR7   the sent-back note (no reply box), Open · Resolved filter, threads by
//         parent_id, the quoted passage, the reply box (5,000, the no-edit rule,
//         Send disabled while empty), the "answered" footer;
//   AR7B  after Send: "you · Sent · just now", the toast, the footer opening
//         Publish… (AR5); Seen by only from S26's #9808 receipt keys;
//   AR8   empty, with Send for review or "In review since";
//   AR9   loading, Not recorded, refresh failed, each refusal keeping the text,
//         Sending…, a failed send, over 5,000; an admin reads, never replies;
//   AR10  phone: a bottom sheet, 44px targets; AR11 dark.
// ◇ Draft a reply with Eadwyn (AR7C) is not in this part: #9806 part 2.
// ---------------------------------------------------------------------------

const readDraft = (k) => { try { return window.sessionStorage.getItem(k) || ''; } catch { return ''; } };
const writeDraft = (k, v) => { try { if (v) window.sessionStorage.setItem(k, v); else window.sessionStorage.removeItem(k); } catch { /* storage off */ } };

const chip = 'inline-flex items-center gap-1 min-h-[22px] px-2 rounded-full text-[11.5px] font-bold whitespace-nowrap';
const btnSecondary = 'inline-flex items-center justify-center gap-1.5 min-h-[44px] md:min-h-[38px] px-3 rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 text-sm font-semibold text-slate-900 dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-slate-800';
const btnPrimary = 'inline-flex items-center justify-center gap-1.5 min-h-[44px] md:min-h-[38px] px-3 rounded-lg bg-violet-600 text-white text-sm font-semibold hover:bg-violet-700 disabled:opacity-50 disabled:cursor-not-allowed';
const btnGhost = 'inline-flex items-center justify-center min-h-[44px] md:min-h-[38px] px-3 rounded-lg text-sm font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800';
const link = 'inline-flex items-center min-h-[44px] md:min-h-0 text-[12.5px] font-semibold text-violet-700 dark:text-violet-300 hover:underline';

function OpenChip() {
  return <span className={`${chip} border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-900/30 text-amber-800 dark:text-amber-200`}><span aria-hidden="true" className="w-2 h-2 rounded-full border-[1.5px] border-current" />Open</span>;
}
function ResolvedChip({ at }) {
  const d = day(at);
  return <span className={`${chip} bg-emerald-100 dark:bg-emerald-900/40 text-emerald-800 dark:text-emerald-200`}><CheckCircle2 aria-hidden="true" className="w-3 h-3" />Resolved{d ? <> · <span className="font-mono font-semibold">{d}</span></> : null}</span>;
}
function SentChip({ pending }) {
  return <span className={`${chip} border border-violet-200 dark:border-violet-700 bg-violet-50 dark:bg-violet-900/30 text-violet-800 dark:text-violet-200`}><span aria-hidden="true">↗</span>{pending ? 'Sending…' : 'Sent · just now'}</span>;
}

function Avatar({ name, gone }) {
  if (gone) return <span aria-hidden="true" className="w-[26px] h-[26px] flex-none rounded-full border-[1.5px] border-dotted border-slate-400 dark:border-slate-500 grid place-items-center text-xs text-slate-500 dark:text-slate-400">?</span>;
  const ini = String(name).replace(/[^\p{L}\s]/gu, '').split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase();
  return <span aria-hidden="true" className="w-[26px] h-[26px] flex-none rounded-full bg-slate-200 dark:bg-slate-700 grid place-items-center text-[11px] font-bold text-slate-700 dark:text-slate-200">{ini}</span>;
}

/** One comment or reply: who, Admin, you, Sent, Posted, Edited, the text, Seen by. */
export function CommentRow({ row, authorId, reply, sent }) {
  const who = whoOf(row);
  const you = reply && isMine(row, authorId);
  const posted = stamp(row.created_at);
  const edited = stamp(row.edited_at);
  const seen = you ? seenLine(row) : null;
  return (
    <div className={`flex gap-2.5 items-start ${reply ? `pl-3.5 border-l-2 ${you ? 'border-violet-300 dark:border-violet-600' : 'border-slate-300 dark:border-slate-600'}` : ''}`} data-testid={reply ? 'review-reply' : 'review-comment'}>
      <Avatar name={who.name} gone={who.gone} />
      <div className="flex-1 min-w-0 flex flex-col gap-1">
        <div className="flex items-center gap-1.5 flex-wrap text-xs text-slate-500 dark:text-slate-400">
          <span className="text-[13px] font-bold text-slate-900 dark:text-slate-100">{who.name}</span>
          {who.admin && <span className={`${chip} border border-slate-300 dark:border-slate-600 text-slate-700 dark:text-slate-300`}>Admin</span>}
          {you && <span className={`${chip} bg-violet-100 dark:bg-violet-900/40 text-violet-800 dark:text-violet-200`}>you</span>}
          {sent && <SentChip />}
          {posted && <span className="font-mono">Posted {posted}</span>}
          {edited && <><span aria-hidden="true">·</span><span className="font-mono">Edited {edited}</span></>}
        </div>
        <div className="text-[13.5px] leading-relaxed text-slate-900 dark:text-slate-100 whitespace-pre-wrap break-words">{row.body}</div>
        {seen && <span className="text-xs text-slate-500 dark:text-slate-400" data-testid="review-seen">{seen}</span>}
      </div>
    </div>
  );
}

/** AR7's reply box, with every AR9 refusal keeping the typed text. */
export function ReplyBox({ toName, label, draftKey, onSend, onCancel, signInHref }) {
  const [text, setText] = useState(() => readDraft(draftKey));
  const [sending, setSending] = useState(false);
  const [error, setError] = useState(null);
  const [copied, setCopied] = useState(false);
  const areaRef = useRef(null);
  const actionRef = useRef(null);
  const ids = useId();
  const check = replyCheck(text);
  const dead = error && (error.kind === 'comment_gone' || error.kind === 'article_gone' || error.kind === 'not_yours');
  const canSend = check.canSend && !sending && !dead && !(error && error.kind === 'signed_out');
  const why = dead ? 'Nothing can be posted here' : error && error.kind === 'signed_out' ? 'Sign in again first' : check.why;

  useEffect(() => { areaRef.current?.focus(); }, []);
  useEffect(() => { if (error && (error.copy || error.kind === 'signed_out')) actionRef.current?.focus(); }, [error]);

  const send = async () => {
    if (!canSend) { if (check.empty) setError(sendRefusal({ status: 400, code: 'empty' })); return; }
    setSending(true);
    setError(null);
    try {
      await onSend(text);
      writeDraft(draftKey, '');
    } catch (e) {
      const r = sendRefusal(e);
      if (r.kind === 'signed_out') writeDraft(draftKey, text);
      setError(r);
      setSending(false);
    }
  };
  const copy = async () => {
    try { await navigator.clipboard.writeText(text); setCopied(true); } catch { areaRef.current?.select(); }
  };

  return (
    <div className="flex flex-col gap-2" data-testid="review-reply-box">
      {label && <span className="font-mono text-[10.5px] font-bold tracking-widest uppercase text-slate-500 dark:text-slate-400">{label}</span>}
      <textarea
        ref={areaRef}
        value={text}
        readOnly={sending}
        onChange={(e) => { setText(e.target.value); if (error && error.kind === 'empty') setError(null); }}
        aria-label={`Reply to ${toName}`}
        aria-describedby={`${ids}-rules`}
        placeholder={`Reply to ${toName}`}
        rows={4}
        className={`w-full min-h-[88px] rounded-lg px-3 py-2 text-base md:text-[13.5px] leading-relaxed bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 placeholder:text-slate-500 dark:placeholder:text-slate-400 border ${check.over || (error && !error.retry) ? 'border-red-400 dark:border-red-600' : 'border-slate-300 dark:border-slate-600'} focus:outline-none focus:ring-2 focus:ring-violet-500`}
        data-testid="review-reply-text"
      />
      <div id={`${ids}-rules`} className="flex items-center gap-2 flex-wrap">
        <span className="text-xs text-slate-500 dark:text-slate-400">You can’t edit or delete a reply after you send it.</span>
        <span className={`ml-auto inline-flex items-center gap-1 font-mono text-[11.5px] ${check.over ? 'font-bold text-red-700 dark:text-red-300' : 'text-slate-500 dark:text-slate-400'}`} data-testid="review-reply-counter">
          {check.over && <AlertTriangle aria-hidden="true" className="w-3.5 h-3.5" />}{check.counter}
        </span>
      </div>
      <span className="sr-only" aria-live="polite">{counterAnnouncement(check.len)}</span>
      <span className="sr-only" aria-live="polite">{sending ? 'Sending…' : ''}</span>
      {error && (
        <div role="alert" className="flex gap-2 items-start px-3 py-2 rounded-lg border border-red-300 dark:border-red-800 bg-red-50 dark:bg-red-900/20 text-[12.5px] leading-normal text-slate-900 dark:text-slate-100" data-testid="review-reply-error">
          <AlertTriangle aria-hidden="true" className="w-4 h-4 mt-px text-red-600 dark:text-red-400 flex-none" />
          <span className="flex-1">{error.text}</span>
          {error.copy && <button ref={actionRef} type="button" onClick={copy} className={btnSecondary}>{copied ? 'Copied' : 'Copy your text'}</button>}
          {error.retry && <button type="button" onClick={send} className={btnSecondary}>Try again</button>}
          {error.kind === 'signed_out' && <a ref={actionRef} href={signInHref} className={btnSecondary}>Sign in</a>}
        </div>
      )}
      <div className="flex items-center gap-2 flex-wrap">
        {!canSend && why && <span id={`${ids}-why`} className="text-xs text-slate-500 dark:text-slate-400">{why}</span>}
        <span className="ml-auto flex gap-1.5 items-center">
          {!dead && <button type="button" onClick={onCancel} disabled={sending} className={btnGhost}>Cancel</button>}
          <button type="button" onClick={send} disabled={!canSend} aria-describedby={!canSend && why ? `${ids}-why` : undefined} className={btnPrimary} data-testid="review-reply-send">
            {sending ? <><Loader2 aria-hidden="true" className="w-4 h-4 animate-spin" />Sending…</> : 'Send'}
          </button>
        </span>
      </div>
    </div>
  );
}

function Thread({ thread, ctx }) {
  const { authorId, body, readOnly, replyTo, setReplyTo, sentIds, onJump, refreshFailed, onRetryRefresh, phone, renderBox, openerRef } = ctx;
  const [expanded, setExpanded] = useState(thread.open);
  const passage = passageOf(thread.comment.anchor, body);
  const who = whoOf(thread.comment);
  const boxOpen = replyTo === thread.id;
  const replyBtnRef = useRef(null);
  const label = `Comment ${thread.n}, ${thread.open ? 'open' : 'resolved'}`;
  const head = (
    <div className="flex items-center gap-2 flex-wrap">
      <h3 className="m-0 font-mono text-[12.5px] font-bold tracking-wide uppercase text-slate-500 dark:text-slate-400">Comment {thread.n}</h3>
      {thread.open ? <OpenChip /> : <ResolvedChip at={thread.comment.resolved_at} />}
      {passage.kind === 'general' && <span className="text-xs text-slate-500 dark:text-slate-400">General comment</span>}
      {!thread.open && (
        <button type="button" onClick={() => setExpanded((v) => !v)} aria-expanded={expanded} className={`ml-auto ${link}`}>
          {expanded ? 'Hide' : thread.replies.length ? `${thread.replies.length} ${thread.replies.length === 1 ? 'reply' : 'replies'} ›` : 'Show ›'}
        </button>
      )}
    </div>
  );
  if (!expanded) {
    return (
      <article aria-label={label} className="rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3.5 py-3 flex flex-col gap-2" data-testid="review-thread" data-thread-open={thread.open ? 'yes' : 'no'}>
        {head}
        <div className="text-[13px] truncate text-slate-700 dark:text-slate-300"><b className="text-slate-900 dark:text-slate-100">{who.name}</b> · {thread.comment.body}</div>
      </article>
    );
  }
  return (
    <article aria-label={label} className={`rounded-xl border ${boxOpen ? 'border-violet-300 dark:border-violet-600 ring-2 ring-violet-100 dark:ring-violet-900/50' : 'border-slate-200 dark:border-slate-700'} bg-white dark:bg-slate-900 p-3.5 flex flex-col gap-3`} data-testid="review-thread" data-thread-open={thread.open ? 'yes' : 'no'}>
      {head}
      {passage.kind !== 'general' && (
        <div className="flex flex-col gap-1.5">
          <blockquote className="m-0 py-1.5 pl-3 border-l-[3px] border-amber-300 dark:border-amber-600 text-[13.5px] leading-normal text-slate-700 dark:text-slate-300 break-words">“{passage.text}”</blockquote>
          {passage.kind === 'found'
            ? <span><button type="button" onClick={() => onJump(passage.text)} className={link} data-testid="review-jump">Jump to passage</button></span>
            : <span className="text-xs text-slate-500 dark:text-slate-400" data-testid="review-passage-changed">Passage changed since the comment · quoted as it was</span>}
        </div>
      )}
      <CommentRow row={thread.comment} authorId={authorId} />
      {thread.replies.length
        ? <ul className="m-0 p-0 list-none flex flex-col gap-3" aria-label={`Replies to comment ${thread.n}`}>
            {thread.replies.map((r) => <li key={r.id}><CommentRow row={r} authorId={authorId} reply sent={sentIds.has(Number(r.id))} /></li>)}
          </ul>
        : <span className="text-xs text-slate-500 dark:text-slate-400">No replies yet</span>}
      {refreshFailed === thread.id && (
        <div role="alert" className="flex gap-2 items-center px-3 py-2 rounded-lg border border-red-300 dark:border-red-800 bg-red-50 dark:bg-red-900/20 text-[12.5px] text-slate-900 dark:text-slate-100" data-testid="review-refresh-failed">
          <AlertTriangle aria-hidden="true" className="w-4 h-4 text-red-600 dark:text-red-400" /><span className="flex-1">Couldn’t refresh the thread.</span>
          <button type="button" onClick={onRetryRefresh} className={btnSecondary}>Try again</button>
        </div>
      )}
      {!readOnly && (boxOpen && !phone ? (
        <div className="border-t border-slate-200 dark:border-slate-700 pt-3">{renderBox(thread)}</div>
      ) : boxOpen ? null : (
        <div className="flex items-center gap-2.5 flex-wrap">
          <button ref={replyBtnRef} type="button" onClick={() => { openerRef.current = replyBtnRef; setReplyTo(thread.id); }} className={link} data-testid="review-reply-open">Reply</button>
          {!thread.open && <span className="text-xs text-slate-500 dark:text-slate-400">This thread is resolved. The reviewer can reopen it.</span>}
          {thread.open && thread.replies.length > 0 && !thread.replies.some((r) => isMine(r, authorId)) && <span className="text-xs text-slate-500 dark:text-slate-400">No reply from you yet</span>}
        </div>
      ))}
    </article>
  );
}

/**
 * The sheet. `comments` is the draft read's rows; `loading` is a re-read in
 * flight (the editor stays usable); `viewer.readOnly` is an admin on someone
 * else's article (403 not_your_article on a reply), who reads and never replies.
 */
export default function ArticleReviewSheet({
  article, comments, viewer, loading, refreshFailed, onRetryRefresh, onReply,
  onJump, onClose, onSendForReview, sentIds, phone,
}) {
  const headRef = useRef(null);
  const [show, setShow] = useState({ open: true, resolved: true });
  const [replyTo, setReplyTo] = useState(null);
  useEscapeClose(onClose);
  useEffect(() => { headRef.current?.focus(); }, []);

  const threads = useMemo(() => buildThreads(comments), [comments]);
  const counts = threadCounts(threads);
  const authorId = article.author_user_id;
  const readOnly = !!viewer.readOnly;
  const visible = filterThreads(threads, show);
  const { answered, open } = answeredCount(threads, authorId);
  const resendable = article.status === 'draft' || article.status === 'changes_requested';
  const inReview = article.status === 'submitted' || article.status === 'in_review';
  const note = article.status === 'changes_requested' && article.rejection_reason ? article.rejection_reason : '';
  const openerRef = useRef(null);
  // Focus goes back to the thread's Reply after Cancel or Send.
  const refocus = () => { const back = openerRef.current; requestAnimationFrame(() => back?.current?.focus()); };
  const renderBox = (thread) => {
    return (
      <ReplyBox
        key={thread.id}
        toName={whoOf(thread.comment).name}
        label={phone ? `Reply to comment ${thread.n}` : null}
        draftKey={`article-reply:${article.id}:${thread.id}`}
        signInHref={`/login?next=${encodeURIComponent(typeof window !== 'undefined' ? window.location.pathname : '/articles')}`}
        onSend={async (text) => { await onReply(thread.id, text); setReplyTo(null); refocus(); }}
        onCancel={() => { setReplyTo(null); refocus(); }}
      />
    );
  };
  const ctx = {
    authorId, body: article.body_markdown || '', readOnly, replyTo, setReplyTo,
    sentIds: sentIds || new Set(), onJump, refreshFailed, onRetryRefresh, phone, renderBox, openerRef,
  };
  const replying = phone && !readOnly ? threads.find((t) => t.id === replyTo) : null;

  const body = loading && !threads.length ? (
    <div className="flex flex-col gap-3" data-testid="review-loading">
      <div role="status" aria-live="polite" className="flex items-center gap-2 text-[12.5px] text-slate-500 dark:text-slate-400"><Loader2 aria-hidden="true" className="w-4 h-4 animate-spin" />Reading review comments…</div>
      {[0, 1, 2].map((i) => <div key={i} aria-hidden="true" className="h-28 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-100 dark:bg-slate-800 animate-pulse" />)}
    </div>
  ) : !threads.length ? (
    <div className="flex-1 flex flex-col items-center justify-center gap-2.5 text-center px-6 py-10 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900" data-testid="review-empty">
      <span aria-hidden="true" className="w-11 h-11 rounded-xl border border-slate-300 dark:border-slate-600 grid place-items-center text-slate-500 dark:text-slate-400"><MessageSquare className="w-5 h-5" /></span>
      <span className="text-[15px] font-bold text-slate-900 dark:text-slate-100">No review comments on this article</span>
      <span className="text-[13px] leading-relaxed text-slate-500 dark:text-slate-400 max-w-[340px]">When a reviewer comments on a passage, it shows here and you can reply.</span>
      {inReview
        ? <span className="mt-1.5 text-[13px] text-slate-700 dark:text-slate-300">In review{day(article.submitted_at) ? <> since <span className="font-mono">{day(article.submitted_at)}</span></> : null}</span>
        : (!readOnly && resendable && <button type="button" onClick={onSendForReview} className={`mt-1.5 ${btnPrimary}`}>Send for review</button>)}
    </div>
  ) : (
    <>
      {readOnly && (
        <div role="note" className="px-3.5 py-3 rounded-xl border border-slate-900 dark:border-slate-300 bg-slate-50 dark:bg-slate-800 flex flex-col gap-2" data-testid="review-read-only">
          <span className={`${chip} self-start border border-slate-900 dark:border-slate-300 text-slate-900 dark:text-slate-100`}><span aria-hidden="true">⊘</span>Read-only here</span>
          <span className="text-[13.5px] font-bold text-slate-900 dark:text-slate-100">Admins reply in the review panel</span>
          <span className="text-[12.5px] leading-normal text-slate-700 dark:text-slate-300">This is the author’s editor. Only the article’s author replies here.</span>
          <span><a href={`/admin/articles/${article.id}`} className={btnPrimary}>Open review panel</a></span>
        </div>
      )}
      {note && (
        <section aria-label="Sent-back note" className="px-3.5 py-3 rounded-xl border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-900/20 flex flex-col gap-1" data-testid="review-note">
          <span className="font-mono text-[10.5px] font-bold tracking-widest uppercase text-amber-800 dark:text-amber-200">Sent back with this note</span>
          <span className="text-sm font-semibold leading-snug text-slate-900 dark:text-slate-100 whitespace-pre-wrap">“{note}”</span>
          <span className="text-[12.5px] text-slate-700 dark:text-slate-300">Reply on the comments below. The note is not a comment, so it has no reply box.</span>
        </section>
      )}
      <div role="group" aria-label="Show threads" className="flex gap-1.5 items-center flex-wrap">
        {[['open', 'Open', counts.open], ['resolved', 'Resolved', counts.resolved]].map(([k, t, n]) => (
          <button key={k} type="button" aria-pressed={show[k]} onClick={() => setShow((s) => ({ ...s, [k]: !s[k] }))}
            className={`inline-flex items-center gap-1.5 min-h-[44px] md:min-h-[30px] px-3 rounded-full text-[12.5px] font-bold border ${show[k] ? 'border-violet-300 dark:border-violet-600 bg-violet-50 dark:bg-violet-900/30 text-violet-800 dark:text-violet-200' : 'border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300'}`}
            data-testid={`review-filter-${k}`}>
            {show[k] && <CheckCircle2 aria-hidden="true" className="w-3.5 h-3.5" />}{t} <span className="font-mono font-semibold">({n})</span>
          </button>
        ))}
        <span className="ml-auto text-xs text-slate-500 dark:text-slate-400">Oldest first</span>
      </div>
      {loading && <div role="status" aria-live="polite" className="text-[12.5px] text-slate-500 dark:text-slate-400">Reading review comments…</div>}
      {visible.length
        ? visible.map((t) => <Thread key={t.id} thread={t} ctx={ctx} />)
        : <p className="text-[13px] text-slate-500 dark:text-slate-400" data-testid="review-filter-none">No threads match. Turn Open or Resolved back on.</p>}
    </>
  );

  const foot = replying ? (
    <div className="flex-none border-t border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2.5 max-h-[60%] overflow-y-auto" data-testid="review-phone-box">{renderBox(replying)}</div>
  ) : !readOnly && resendable && open > 0 ? (
    <div className="flex-none flex items-center gap-2.5 px-4 md:px-5 py-3 border-t border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800" data-testid="review-footer">
      <span className="flex-1 min-w-0 text-[12.5px] leading-snug text-slate-700 dark:text-slate-300"><b className="font-mono font-semibold text-slate-900 dark:text-slate-100">{answered} of {open}</b> open comments answered</span>
      <button type="button" onClick={onSendForReview} className={answered > 0 ? btnPrimary : btnSecondary} data-testid="review-send-again">Send for review again</button>
    </div>
  ) : null;

  const sub = `${article.title || 'Untitled'} · ${counts.total} ${counts.total === 1 ? 'thread' : 'threads'}`;
  const panel = (
    <div
      id="review-sheet"
      role="dialog"
      aria-modal={phone ? 'true' : 'false'}
      aria-labelledby="review-sheet-title"
      className={phone
        ? 'fixed inset-x-0 bottom-0 top-10 z-[60] flex flex-col rounded-t-2xl bg-white dark:bg-slate-900 shadow-2xl overflow-hidden'
        : 'fixed right-0 top-0 bottom-0 z-[60] w-[520px] max-w-full flex flex-col bg-white dark:bg-slate-900 border-l border-slate-200 dark:border-slate-700 shadow-2xl'}
      data-testid="review-sheet"
    >
      {phone && <span aria-hidden="true" className="self-center w-10 h-1 rounded-full bg-slate-300 dark:bg-slate-600 mt-2 mb-0.5" />}
      <div className="flex-none flex items-start gap-2.5 px-4 md:px-5 pt-3 pb-2.5 border-b border-slate-200 dark:border-slate-700">
        <div className="flex-1 min-w-0 flex flex-col gap-0.5">
          <h2 id="review-sheet-title" ref={headRef} tabIndex={-1} className="m-0 text-[17px] font-extrabold tracking-tight text-slate-900 dark:text-slate-100 focus:outline-none">Review comments</h2>
          <span className="text-[12.5px] text-slate-500 dark:text-slate-400 truncate">{loading && !threads.length ? `${article.title || 'Untitled'} · …` : sub}</span>
        </div>
        <button type="button" onClick={onClose} aria-label="Close review comments" className="w-11 h-11 md:w-8 md:h-8 rounded-lg grid place-items-center text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800" data-testid="review-close"><X className="w-4 h-4" /></button>
      </div>
      <div className="flex-1 min-h-0 overflow-y-auto px-3 md:px-5 py-3.5 flex flex-col gap-3 bg-slate-50 dark:bg-slate-950">{body}</div>
      {foot}
    </div>
  );
  if (!phone) return panel;
  return (
    <>
      <div aria-hidden="true" className="fixed inset-0 z-[60] bg-black/40" onClick={onClose} />
      {panel}
    </>
  );
}

