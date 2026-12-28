// D4494: Distribution's real reply threads; Accept edits the composer, only confirmed Send sends.
// D6865 part 2 (#6891, GR-24, GR-29C): an inbound reply's Save as feedback opens the feedback sheet, and a saved reply carries its tag.
// D10824 (#10824): DS8 and MK8b; a waiting suggested reply for the open thread shows above the composer, and a support session is refused.
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import Lightbox from '../../../ui/Lightbox';
import { growInboxApi } from '../../../lib/api/growInbox.js';
import { cyclesWrite } from '../../../lib/api/cycles.js';
import FeedbackSheet from '../FeedbackSheet.jsx';
import { replyValues, selectedWithin } from '../feedbackTabModel.js';
import { growDistributionAsk } from '../../../lib/api/growDistributionAsk.js';
import { mailApi } from '../../../lib/api/mail.js';
import { Card, LoadingSkeleton, ProposalBlock, StatusNote } from './DistributionParts.jsx';
import { notifyDistribution } from './distributionAskModel.js';
import { acceptedReply, bookingHref, bubbleDirection, channelLabel, channelState, INBOX_EMPTY, INBOX_EMPTY_NOTE, INBOX_REFUSED, INBOX_REFUSED_NOTE, messageTime, otherChannels, placeReply, readRefused, repliesFor, REPLY_ACCEPT_NOTE, replySubject, sendConfirmedReply, threadName, unreadCount } from './inboxModel.js';
import './inbox.css';

/** The header badge and Overview row share one successful unread response. */
export function useInboxUnread(projectId, { enabled = true, api = growInboxApi } = {}) {
  const [reading, setReading] = useState(null), [attempt, setAttempt] = useState(0);
  const refresh = useCallback(() => setAttempt((n) => n + 1), []);
  const acceptRead = useCallback((data) => setReading({ projectId, state: ['ready', 'refused'].includes(data?.state) ? data.state : 'unreadable', count: data?.state === 'ready' ? unreadCount(data.count ?? data.unread_count) : null, needsYou: data?.needs_you ?? null }), [projectId]);
  useEffect(() => {
    if (!projectId || !enabled) return undefined;
    let live = true; setReading({ projectId, state: 'loading', count: null });
    api.unread(projectId).then((data) => { if (live) acceptRead(data); }).catch((e) => { if (live) setReading({ projectId, state: readRefused(e) ? 'refused' : 'unreadable', count: null }); });
    return () => { live = false; };
  }, [projectId, enabled, api, attempt, acceptRead]);
  return { ...(reading?.projectId === projectId ? reading : { state: projectId && enabled ? 'loading' : 'idle', count: null }), refresh, acceptRead };
}

export function InboxNeedsYou({ reading, search = '' }) {
  const count = unreadCount(reading?.count);
  if (reading?.state === 'unreadable') return <StatusNote tone="warn">Unreadable: replies could not be counted. <Link to={'/grow/distribution/inbox' + search}>Open Replies</Link></StatusNote>;
  if (reading?.state === 'refused') return <StatusNote>{INBOX_REFUSED}</StatusNote>;
  if (count == null || count === 0) return null;
  const org = reading?.needsYou?.organization;
  return <Card className="inbox-needs"><span><b className="ds-eyebrow">Replies</b> · {count} reply {count === 1 ? 'thread waits' : 'threads wait'}{org?.name && unreadCount(org.count) != null ? ', ' + org.count + ' from ' + org.name : ''}.</span><Link to={'/grow/distribution/inbox' + search}>Open Replies</Link></Card>;
}

/**
 * One message. D6865 part 2 (#6891, GR-24): an inbound reply already saved as
 * feedback (`message.feedback`, or `savedUid` just now) carries "Saved as
 * feedback" and Open item; an unsaved one offers Save as feedback (`onSave`,
 * writers only), which takes the words selected in it, else the whole reply.
 */
export function MessageBubble({ message, name, onSave = null, savedUid = null, itemHref = null }) {
  const direction = bubbleDirection(message);
  const box = useRef(null);
  const saved = savedUid || message.feedback?.uid || null;
  return <article ref={box} className={'inbox-bubble is-' + direction} data-direction={direction}>
    <p className="inbox-meta">{direction === 'outbound' ? 'You' : name || 'Not recorded'} · {channelLabel(message.channel)} · <time dateTime={message.at || undefined}>{messageTime(message.at)}</time></p>
    {message.subject && <p className="inbox-subject">{message.subject}</p>}
    <p className="inbox-message">{message.body ?? 'Message body: Not recorded.'}</p>
    {message.preview && <p className="inbox-meta">Mailbox preview</p>}
    {direction === 'inbound' && saved ? <p className="m-0 mt-1 flex flex-wrap items-center gap-2 text-[12px]" data-testid="inbox-saved-feedback">
      <span className="rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 font-semibold text-emerald-900 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-200">✓ Saved as feedback</span>
      {itemHref ? <Link to={itemHref(saved)} className="inline-flex min-h-[44px] items-center font-semibold text-violet-700 underline sm:min-h-0 dark:text-violet-300">Open item</Link> : null}
    </p> : direction === 'inbound' && onSave && message.body ? <p className="m-0 mt-1 flex flex-wrap items-center gap-2 text-[12px]">
      <button type="button" className="inline-flex min-h-11 items-center rounded-md border border-violet-200 bg-white px-3 font-semibold text-violet-800 hover:bg-violet-50 sm:min-h-8 dark:border-violet-800 dark:bg-gray-900 dark:text-violet-200 dark:hover:bg-violet-950/40"
        onMouseDown={(e) => e.preventDefault()} onClick={() => onSave(message, selectedWithin(box.current))} data-testid="inbox-save-feedback">Save as feedback</button>
      <span className="text-gray-600 dark:text-gray-400">Saves the selected words, or the whole reply</span>
    </p> : null}
  </article>;
}

/** The caller's own open reply proposals for this prospect, newest first as the Ask route lists them. */
function useSuggestedReplies(projectId, contactUid, ask) {
  const key = projectId + ':' + (contactUid ?? '');
  const [state, setState] = useState({ key, rows: [], error: false }), [attempt, setAttempt] = useState(0);
  const reload = useCallback(() => setAttempt((n) => n + 1), []);
  useEffect(() => {
    if (!projectId || !contactUid) return undefined;
    let live = true;
    ask.proposals(projectId).then((r) => { if (!Array.isArray(r?.proposals)) throw new Error('Unreadable proposals'); if (live) setState({ key, rows: repliesFor(r.proposals, contactUid), error: false }); })
      .catch(() => { if (live) setState({ key, rows: [], error: true }); });
    const change = (e) => { if (e.detail?.project === projectId) reload(); };
    window.addEventListener('distribution-proposals-changed', change);
    return () => { live = false; window.removeEventListener('distribution-proposals-changed', change); };
  }, [projectId, contactUid, ask, key, attempt, reload]);
  const decide = useCallback(async (proposal, decision, edited) => {
    try { const r = await ask.decide(proposal.uid, { project: projectId, decision, edited }); notifyDistribution(projectId); return r.proposal; }
    catch (e) { reload(); throw e; }
  }, [ask, projectId, reload]);
  const own = state.key === key ? state : { rows: [], error: false };
  return { proposal: own.rows[0] ?? null, waiting: own.rows.length, error: own.error, reload, decide };
}

/** DS8's suggested reply. Edit changes the words here; Accept records the decision and hands the text to the composer. */
function SuggestedReply({ proposal, waiting, busy, onDecide }) {
  const [edited, setEdited] = useState(null);
  const text = acceptedReply(proposal);
  return <div className="inbox-suggested" data-testid="inbox-suggested-reply">
    {edited == null
      ? <ProposalBlock proposal={{ ...proposal, status: 'proposed' }} title="Eadwyn’s suggested reply · never sent without Accept" busy={busy} onAccept={() => onDecide('accept')} onEdit={() => setEdited(text)} onDiscard={() => onDecide('discard')}>{text}</ProposalBlock>
      : <div className="ds-proposal"><label>Edit the suggested reply<textarea aria-label="Edit the suggested reply" value={edited} maxLength={2000} disabled={busy} onChange={(e) => setEdited(e.target.value)} /></label>
        <div className="inbox-actions"><button type="button" className="inbox-secondary" disabled={busy} onClick={() => setEdited(null)}>Cancel edit</button><button type="button" className="inbox-secondary" disabled={busy || !edited.trim()} onClick={() => onDecide('edit', { text: edited })}>Accept edit</button></div></div>}
    <p className="inbox-meta">{REPLY_ACCEPT_NOTE}{waiting > 1 ? ` ${waiting - 1} more ${waiting === 2 ? 'suggestion waits' : 'suggestions wait'} for this thread.` : ''}</p>
  </div>;
}

export function ReplyComposer({ projectId, detail, DraftIntent = null, proposal = null, waiting = 1, onDecide = null, api = mailApi, onSent }) {
  const [text, setText] = useState(''), [subject, setSubject] = useState(() => replySubject(detail.thread));
  const [accountUid, setAccountUid] = useState(() => detail.accounts?.find((a) => a.status === 'active')?.uid ?? '');
  const [drafting, setDrafting] = useState(false), [confirm, setConfirm] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState(null);
  const [decided, setDecided] = useState(null), [deciding, setDeciding] = useState(false);
  const live = useRef(true), sending = useRef(false), box = useRef(null);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  const accept = (rows) => { if (!live.current) return; const row = Array.isArray(rows) ? rows.find((r) => acceptedReply(r) != null) : rows; const reply = acceptedReply(row); if (reply != null) { setText((current) => placeReply(current, reply)); setDrafting(false); box.current?.focus?.(); } };
  const decide = async (decision, edited) => {
    setDeciding(true); setError(null);
    try {
      const row = onDecide ? await onDecide(proposal, decision, edited) : { ...proposal, payload: { ...proposal.payload, ...edited } };
      if (!live.current) return;
      setDecided(proposal.uid);
      if (decision !== 'discard') accept(row);
    } catch { if (live.current) setError('That suggestion could not be decided. Nothing was sent. Try again.'); }
    finally { if (live.current) setDeciding(false); }
  };
  const canSend = detail.can_write === true && !!accountUid && !!detail.recipient && !!text.trim() && !!subject.trim();
  const send = async () => {
    if (!canSend || sending.current) return;
    sending.current = true;
    setBusy(true); setError(null);
    try { await sendConfirmedReply(api, { accountUid, recipient: detail.recipient, subject, body: text }); if (live.current) { setText(''); setConfirm(false); onSent?.(); } }
    catch { if (live.current) { setConfirm(false); setError('The reply could not be sent. Check your mailbox before trying again.'); } }
    finally { sending.current = false; if (live.current) setBusy(false); }
  };
  return <>
    {!drafting && proposal && decided !== proposal.uid && acceptedReply(proposal) != null && <SuggestedReply key={proposal.uid} proposal={proposal} waiting={waiting} busy={deciding || busy} onDecide={decide} />}
    <section className="inbox-compose" aria-label="Reply composer">
    {detail.can_write !== true && <StatusNote>This venture is read only. You can read these replies.</StatusNote>}
    <label>Mailbox<select aria-label="Mailbox" value={accountUid} disabled={busy || detail.can_write !== true} onChange={(e) => setAccountUid(e.target.value)}><option value="">Choose a mailbox</option>{detail.accounts?.filter((a) => a.status === 'active').map((a) => <option key={a.uid} value={a.uid}>{a.display_name || a.address}</option>)}</select></label>
    {!detail.accounts?.some((a) => a.status === 'active') && <p><Link to="/email">Connect a mailbox</Link> to send a reply.</p>}
    {!detail.recipient && <StatusNote>Email: Not recorded. Add an address in the prospect’s sheet before replying.</StatusNote>}
    <label>Subject<input aria-label="Reply subject" value={subject} maxLength={200} disabled={busy || detail.can_write !== true} onChange={(e) => setSubject(e.target.value)} /></label>
    <label htmlFor="distribution-reply">Reply</label>
    <textarea ref={box} id="distribution-reply" aria-label="Write a reply, or ask Eadwyn." placeholder="Write a reply, or ask Eadwyn." value={text} maxLength={20000} disabled={busy || detail.can_write !== true} onChange={(e) => setText(e.target.value)} />
    {!text.trim() && <button type="button" className="inbox-secondary" disabled={!DraftIntent || detail.can_write !== true} title={!DraftIntent ? 'Reply drafting is not available yet.' : undefined} onClick={() => setDrafting(true)}>Ask</button>}
    {drafting && DraftIntent && <DraftIntent projectId={projectId} campaignUid={detail.thread.campaign?.uid} contactUid={detail.thread.contact.uid} kinds={['reply']} onAccept={accept} onClose={() => setDrafting(false)} />}
    {error && <StatusNote tone="negative">{error}</StatusNote>}
    <div className="inbox-actions inbox-send"><span className="inbox-meta">From your own mailbox</span><button type="button" className="ds-primary" disabled={!canSend || busy} onClick={() => setConfirm(true)}>Send</button></div>
    {confirm && <Lightbox title={'Send this reply to ' + (detail.thread.contact.name || 'this prospect') + '?'} label="Confirm reply" onClose={() => { if (!busy) setConfirm(false); }} width={480}>
      <p>{REPLY_ACCEPT_NOTE}</p><p className="inbox-message">To {detail.thread.contact.name || 'this prospect'} · {detail.recipient}</p><p className="inbox-message">{text}</p><div className="inbox-actions"><button type="button" disabled={busy} onClick={() => setConfirm(false)}>Cancel</button><button type="button" className="ds-primary" disabled={busy} onClick={send}>{busy ? 'Sending…' : 'Send reply'}</button></div>
    </Lightbox>}
  </section></>;
}

export default function InboxTab({ projectId, api = growInboxApi, mail = mailApi, feedback = cyclesWrite, ask = growDistributionAsk, DraftIntent = null, onUnreadChange }) {
  // D6865 part 2 (#6891, GR-24): the reply being saved as feedback, the sheet's choices, and the replies saved just now.
  const [saving, setSaving] = useState(null), [saveOptions, setSaveOptions] = useState(null), [savedNow, setSavedNow] = useState({});
  const [query, setQuery] = useState(''), [selection, setSelection] = useState(null), [list, setList] = useState(null), [detail, setDetail] = useState(null), [reload, setReload] = useState(0), [listVersion, setListVersion] = useState(0);
  const selected = selection?.projectId === projectId ? selection.uid : null;
  const countCallback = useRef(onUnreadChange); countCallback.current = onUnreadChange;
  useEffect(() => {
    if (!projectId) return undefined;
    let live = true; setList({ projectId, state: 'loading' });
    api.list(projectId, query).then((data) => { if (!Array.isArray(data?.threads) || !['ready', 'unreadable'].includes(data.state)) throw new Error('Unreadable inbox'); if (live) { setList({ projectId, ...data }); countCallback.current?.(data); } }).catch((e) => { const state = readRefused(e) ? 'refused' : 'unreadable'; if (live) { setList({ projectId, state }); countCallback.current?.({ state }); } });
    return () => { live = false; };
  }, [projectId, query, reload, listVersion, api]);
  useEffect(() => {
    if (!projectId || !selected) return undefined;
    let live = true; setDetail({ projectId, selected, state: 'loading' });
    api.thread(projectId, selected).then(async (data) => {
      if (!live) return;
      if (data?.thread?.contact?.uid !== selected || !Array.isArray(data.thread.messages)) throw new Error('Unreadable thread');
      setDetail({ projectId, selected, ...data });
      if (data.state === 'ready') {
        const keys = data.thread?.messages?.filter((m) => m.direction === 'inbound').map((m) => m.key) ?? [];
        if (keys.length) { try { await api.read(projectId, selected, keys); if (live) setListVersion((n) => n + 1); } catch { /* Keep the read badge unknown; never invent a successful receipt. */ if (live) countCallback.current?.({ state: 'unreadable' }); } }
      }
    }).catch(() => { if (live) setDetail({ projectId, selected, state: 'unreadable' }); });
    return () => { live = false; };
  }, [projectId, selected, api, reload]);
  const current = list?.projectId === projectId ? list : { state: 'loading' };
  const thread = detail?.projectId === projectId && detail?.selected === selected ? detail : null;
  const suggested = useSuggestedReplies(projectId, thread?.state === 'ready' && thread.can_write === true ? selected : null, ask);
  const empty = current.state === 'ready' && current.threads?.length === 0 && !query;
  const canSave = thread?.can_write === true && !!thread?.thread?.contact?.uid && typeof feedback?.grow?.feedbackFromReply === 'function';
  const itemHref = (uid) => `/grow/product-improvement/${encodeURIComponent(uid)}?project_id=${encodeURIComponent(projectId)}`;
  const openSave = (message, selection) => {
    setSaving({ projectId, contactUid: thread.thread.contact.uid, message, initial: replyValues({ thread: thread.thread, message, selection, recipient: thread.recipient }) });
    setSaveOptions(null);
    feedback.formOptions('grow', projectId, 'product-improvement').then((o) => setSaveOptions(o || {})).catch(() => setSaveOptions('unreadable'));
  };
  if (current.state === 'refused') return <div className="distribution-inbox"><Card className="inbox-refused"><div role="alert" data-testid="inbox-refused"><span className="ds-pill"><span aria-hidden="true">⊘</span> Refused</span><h2>{INBOX_REFUSED}</h2><p>{INBOX_REFUSED_NOTE}</p></div></Card></div>;
  return <div className="distribution-inbox">
    {current.state === 'unreadable' && <StatusNote tone="warn">Unreadable: some replies could not be read. Counts are not available. <button type="button" className="inbox-inline" onClick={() => setReload((n) => n + 1)}>Try again</button></StatusNote>}
    <div className="inbox-columns"><Card className="inbox-thread-list"><label>Search replies<input aria-label="Search replies" value={query} onChange={(e) => setQuery(e.target.value)} maxLength={120} /></label>
      {current.state === 'loading' && <LoadingSkeleton label="Inbox" />}
      {current.threads?.length === 0 && current.state === 'ready' && query && <div className="inbox-empty"><h2>No matching replies.</h2><p>Try a different search.</p></div>}
      {current.threads?.map((t) => <button type="button" key={t.contact.uid} className={'inbox-thread' + (selected === t.contact.uid ? ' is-selected' : '')} aria-pressed={selected === t.contact.uid} onClick={() => setSelection({ projectId, uid: t.contact.uid })}><span className="inbox-avatar" aria-hidden="true">{t.contact.name?.slice(0, 1) || '?'}</span><span><span className={t.unread === true ? 'inbox-unread' : ''}>{threadName(t)}</span><small>{channelLabel(t.channel)} · {messageTime(t.last_at)}</small><span className="inbox-preview">{t.last_line ?? 'Not recorded'}</span></span></button>)}
      <div className="inbox-channels">{otherChannels(current.channels).length > 0 && <><h2 className="ds-eyebrow" id="inbox-other-channels">Other channels</h2><ul aria-labelledby="inbox-other-channels">{otherChannels(current.channels).map((c) => <li key={c.channel}>{channelLabel(c.channel)} <span className="ds-pill is-muted">{channelState(c.state)}</span></li>)}</ul></>}
        <button type="button" className="inbox-secondary" onClick={() => setReload((n) => n + 1)}>Refresh replies</button></div>
    </Card><Card className="inbox-thread-card">
      {empty ? <div className="inbox-empty is-drawn"><h2>{INBOX_EMPTY}</h2><p>{INBOX_EMPTY_NOTE}</p></div> : !selected ? <p className="ds-not-recorded">{current.threads?.length ? 'Choose a thread to read its replies.' : 'No thread is open.'}</p> : !thread || thread.state === 'loading' ? <LoadingSkeleton label="thread" /> : !thread.thread ? <StatusNote tone="warn">Unreadable: this thread could not be read.</StatusNote> : <>
        <div className="inbox-thread-heading"><div><h2>{threadName(thread.thread)}</h2><p>One thread · every channel</p></div><Link className="inbox-secondary" to={bookingHref(thread.thread.contact.uid)}>Book a demo</Link></div>
        {thread.state === 'unreadable' && <StatusNote tone="warn">Unreadable: some messages could not be read.</StatusNote>}
        {thread.feedback_state === 'unreadable' && <StatusNote tone="warn">Unreadable: which replies are saved as feedback could not be read. A reply saved before is not saved twice.</StatusNote>}
        <div className="inbox-messages">{thread.thread.messages?.map((message) => <MessageBubble key={message.key} message={message} name={thread.thread.contact.name}
          onSave={canSave ? openSave : null} savedUid={savedNow[thread.thread.contact.uid + ' ' + message.key] || null} itemHref={itemHref} />)}</div>
        {suggested.error && <StatusNote tone="warn">Unreadable: suggested replies could not be read. <button type="button" className="inbox-inline" onClick={suggested.reload}>Try again</button></StatusNote>}
        <ReplyComposer key={projectId + ':' + selected} projectId={projectId} detail={thread} proposal={suggested.proposal} waiting={suggested.waiting} onDecide={suggested.decide} api={mail} DraftIntent={DraftIntent} onSent={() => setReload((n) => n + 1)} />
      </>}
    </Card></div>
    {saving && saving.projectId === projectId && <FeedbackSheet key={saving.contactUid + ' ' + saving.message.key} title="Save as feedback"
      from={`From ${thread?.thread?.contact?.name || 'this person'}’s reply · ${messageTime(saving.message.at)}`} initial={saving.initial}
      origin="inbox_reply" replyKey={saving.message.key} options={saveOptions} itemHref={itemHref} testId="inbox-feedback-sheet"
      onSave={(body) => feedback.grow.feedbackFromReply(projectId, saving.message.key, body)}
      onSaved={(uid) => { if (uid) setSavedNow((m) => ({ ...m, [saving.contactUid + ' ' + saving.message.key]: uid })); }}
      onClose={() => setSaving(null)} />}
  </div>;
}
