import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { AtSign, Bot, ChevronLeft, Send, Trash2 } from 'lucide-react';
import { teamRoomsApi } from '../../lib/api/teamRooms.js';
import { teamAgentsApi } from '../../lib/api/teamAgents.js';
import { reportError } from '../../lib/log';
import { Unreadable } from '../../ui/Honesty.jsx';
import { agentName, pauseWords } from '../../pages/team/teamModel.js';
import { storedDate } from '../../pages/founder/studioPhoneModel.js';
import {
  agentStatusLine, aloneOnTeam, audienceBesideSend, authorView, draftAfterPost, emptyTeamSentence, messageTime,
  roomRowLine, roomTitle, teamPageOf, threadOrder,
} from './teamsModel.js';
import { AskBar, MentionMenu, RequestLine } from './RoomAsk.jsx';
import { anyLive, keyFor, matching, mentionAt, mentionOf, newAsk, replyLine, whyNot, withLatest, withMention } from './roomAskModel.js';

/**
 * D9282 (#9282) — a team room in the Eadwyn chat column: the TEAM2 and TEAM3C boards of
 * `design/incoming/Studio Home Founder Eadwyn Workspace Page.dc.html` (D9274), on #9281's room routes.
 *
 * The room belongs to one company or one project. Its header names it and who reads it; the audience sits beside
 * Send ("Project Atlas team · 3 people, 1 agent"), read again with every answer. People are a round mark with their
 * initials, agents a square mark with a bot and the "AI agent" tag, and a paused agent says why in the Team page's
 * own words (`pauseWords`). Someone no longer on the team keeps their name and says so.
 *
 * Every state is said: loading is a skeleton, a history that could not be read is "could not be read" with Try
 * again and never an empty room, and a 404 (not on this team now, a former member included) says the room is not
 * available. The draft is the caller's (`draft`, `onDraft`), kept per room, so switching space and coming back, or
 * going back to the chat on a phone, finds it unchanged; a refused post keeps it too.
 *
 * D9283 part 3 (#9283): typing `@`, or the @ button, lists the room's agents. Picking one opens the bar that names what
 * it is asked for and the one person who may approve the answer; Send waits for that name. The message then says what
 * became of the request, and the agent's reply says who asked and who approved. While an answer is awaited the newest
 * messages are read again every `ROOM_REFRESH_MS`. The approval itself is on Team › Approvals.
 */

const BTN = 'inline-flex min-h-[44px] items-center gap-1 rounded-lg px-3 text-[13px] font-semibold text-axal-violet-deep hover:bg-violet-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-violet-500 dark:text-violet-300 dark:hover:bg-violet-950/40';
/** How often the room is read again while an answer is awaited. */
export const ROOM_REFRESH_MS = 20000;

const MUTED = 'text-[12px] text-gray-600 dark:text-gray-400';

function PersonMark({ text, gone }) {
  return (
    <span aria-hidden="true" className={`inline-grid h-8 w-8 flex-shrink-0 place-items-center rounded-full text-[11px] font-bold ${gone
      ? 'bg-gray-100 text-gray-500 dark:bg-gray-800 dark:text-gray-400'
      : 'bg-indigo-100 text-indigo-800 dark:bg-indigo-950 dark:text-indigo-200'}`} data-mark="person">{text}</span>
  );
}

function AgentMark({ paused }) {
  return (
    <span aria-hidden="true" className={`inline-grid h-8 w-8 flex-shrink-0 place-items-center rounded-md border ${paused
      ? 'border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-700 dark:bg-amber-950/40 dark:text-amber-300'
      : 'border-violet-300 bg-violet-50 text-violet-700 dark:border-violet-700 dark:bg-violet-950/40 dark:text-violet-300'}`} data-mark="agent">
      <Bot size={16} />
    </span>
  );
}

const AgentTag = () => (
  <span className="rounded bg-violet-100 px-1.5 py-px text-[10px] font-bold uppercase tracking-wide text-violet-800 dark:bg-violet-950 dark:text-violet-200">AI agent</span>
);

/** One message: a person, an agent or Axal, by their mark and tag. */
export function RoomMessage({ message, now, onDelete, deleting, approvals = null }) {
  const who = authorView(message);
  const at = messageTime(storedDate(message.created_at), now);
  return (
    <li className="flex gap-2.5" data-testid="room-message" data-author={who.kind}>
      {who.kind === 'agent' ? <AgentMark /> : <PersonMark text={who.kind === 'system' ? 'AX' : who.mark} gone={who.gone} />}
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
          <b className="text-[13px] text-gray-900 dark:text-gray-100">{who.name}</b>
          {who.kind === 'agent' ? <AgentTag /> : null}
          {who.note ? <span className={MUTED}>{who.note}</span> : null}
          {at ? <span className="text-[11px] text-gray-500 dark:text-gray-400">{at}</span> : null}
        </div>
        {message.deleted ? (
          <p className="m-0 text-[13px] italic text-gray-500 dark:text-gray-400">Message deleted</p>
        ) : (
          <p className={`m-0 whitespace-pre-wrap break-words text-[13.5px] ${who.kind === 'agent'
            ? 'mt-1 rounded-lg border border-violet-200 bg-violet-50/60 px-3 py-2 text-gray-900 dark:border-violet-800 dark:bg-violet-950/30 dark:text-gray-100'
            : 'text-gray-800 dark:text-gray-200'}`}>{message.body}</p>
        )}
        {replyLine(message) ? <p className={`m-0 mt-1 ${MUTED}`} data-testid="room-reply-names">{replyLine(message)}</p> : null}
        <RequestLine message={message} approvals={approvals} />
      </div>
      {message.mine && !message.deleted && onDelete ? (
        <button type="button" onClick={() => onDelete(message)} disabled={deleting}
          aria-label="Delete your message" title="Delete your message"
          className="inline-grid h-11 w-11 flex-shrink-0 place-items-center rounded-lg text-gray-500 hover:bg-gray-100 hover:text-gray-800 disabled:opacity-50 dark:text-gray-400 dark:hover:bg-gray-800 dark:hover:text-gray-100">
          <Trash2 size={15} />
        </button>
      ) : null}
    </li>
  );
}

/** Who reads the room: the people by count (the room's own audience) and each agent, paused ones with why. */
export function RoomRoster({ audience, agents }) {
  if (!audience) return null;
  return (
    <div className="flex flex-col gap-2" data-testid="room-roster">
      <span className="text-[11px] font-semibold uppercase tracking-[.08em] text-gray-600 dark:text-gray-400">Who reads this · {audience.line}</span>
      {agents?.state === 'ok' ? agents.list.map((a) => {
        const pause = pauseWords(a);
        return (
          <div key={a.uid} className="flex items-start gap-2.5" data-testid="room-agent" data-status={a.status}>
            <AgentMark paused={a.status === 'paused'} />
            <span className="flex min-w-0 flex-col">
              <span className="flex flex-wrap items-center gap-1.5"><b className="text-[13px] text-gray-900 dark:text-gray-100">{agentName(a)}</b><AgentTag /></span>
              <span className={a.status === 'paused' ? 'text-[12px] text-amber-900 dark:text-amber-300' : MUTED}>{agentStatusLine(a, pause)}</span>
              {pause?.hint ? <span className={MUTED}>{pause.hint}</span> : null}
            </span>
          </div>
        );
      }) : agents?.state === 'unreadable' && Number(audience.agents) > 0 ? (
        <span className={MUTED} role="status">This team’s agents could not be read, so whether one is paused is not shown.</span>
      ) : null}
    </div>
  );
}

/** The room as drawn from its reads. Pure enough for a static render in a test. */
export function TeamRoomView({
  space, read, messages = [], olderNext = null, olderBusy = false, draft = '', onDraft, onSend, sending = false,
  sendError = null, onRetry, onOlder, onDelete, deleting = null, onBack, backLabel = 'Back to your chat', agents = null,
  now = new Date(), phone = false, askable = null, ask = null, onAsk, onNeedAgents,
}) {
  const fieldId = useId();
  const menuId = useId();
  const box = useRef(null);
  const [menu, setMenu] = useState(null); // { word, active } while the list is open
  const options = menu && askable?.state === 'ok' ? matching(askable.agents, menu.word) : [];
  const openMenu = (word) => { setMenu({ word, active: 0 }); onNeedAgents?.(); };
  const typed = (e) => {
    onDraft?.(e.target.value);
    const m = ask ? null : mentionAt(e.target.value, e.target.selectionStart ?? undefined);
    if (m) openMenu(m.word); else setMenu(null);
  };
  const pickAgent = (agent) => {
    if (whyNot(agent)) return;
    const next = withMention(draft, agent.name, box.current?.selectionStart ?? undefined);
    onDraft?.(next.text);
    onAsk?.(newAsk(agent));
    setMenu(null);
    setTimeout(() => { box.current?.focus?.(); box.current?.setSelectionRange?.(next.caret, next.caret); }, 0);
  };
  const menuKey = (e) => {
    if (!menu) return false;
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setMenu(null); return true; }
    if (!options.length) return false;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      setMenu((m) => ({ ...m, active: (m.active + (e.key === 'ArrowDown' ? 1 : options.length - 1)) % options.length }));
      return true;
    }
    if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); pickAgent(options[Math.min(menu.active, options.length - 1)]); return true; }
    return false;
  };
  const title = roomTitle(space, read?.room);
  const audience = read?.audience || null;
  const back = onBack ? (
    <button type="button" onClick={onBack} className={`${BTN} -ml-2 self-start`} data-testid="room-back">
      <ChevronLeft size={16} aria-hidden="true" />{backLabel}
    </button>
  ) : null;

  if (read?.state === 'gone') {
    return (
      <section aria-label={title} data-testid="team-room" data-state="gone" className={`flex flex-col gap-2 ${phone ? 'px-[22px] py-4' : 'p-4'}`}>
        {back}
        <h3 className="m-0 text-[15px] font-semibold text-gray-900 dark:text-gray-100">This room is not available to you</h3>
        <p className={`m-0 ${MUTED}`}>You are not on {space?.name ? `${space.name}’s` : 'this'} team now. Your own Eadwyn chat and interview are unchanged.</p>
      </section>
    );
  }

  const canWrite = read?.state === 'ok' && !read?.room?.archived;
  const empty = read?.state === 'ok' && !messages.length;
  const ready = canWrite && !sending && Boolean(String(draft || '').trim()) && (!ask || Boolean(mentionOf(ask)));
  const send = (e) => {
    e?.preventDefault?.();
    if (!ready) return;
    onSend?.();
  };

  return (
    <section aria-label={title} data-testid="team-room" data-state={read?.state || 'loading'} className={`flex min-h-0 flex-1 flex-col ${phone ? '' : 'max-h-[640px]'}`}>
      <header className={`flex flex-col gap-1 border-b border-gray-100 dark:border-gray-800 ${phone ? 'px-[22px] py-3' : 'px-4 py-3'}`}>
        {back}
        <h3 className="m-0 text-[15px] font-semibold text-gray-900 dark:text-gray-100" data-testid="room-title">{title}</h3>
        <p className={`m-0 ${MUTED}`}>
          {roomRowLine(audience, space?.scope)} room · everyone on the team reads it from the start
        </p>
        {phone ? null : <div className="mt-2"><RoomRoster audience={audience} agents={agents} /></div>}
      </header>

      <div className={`min-h-[200px] flex-1 overflow-y-auto ${phone ? 'px-[22px] py-3' : 'px-4 py-3'}`}>
        {!read || read.state === 'loading' ? (
          <div aria-hidden="true" className="flex flex-col gap-3" data-testid="room-skeleton">
            {[70, 55, 62].map((w) => (
              <div key={w} className="flex gap-2.5"><span className="h-8 w-8 animate-pulse rounded-full bg-gray-100 dark:bg-gray-800" /><span className="flex flex-1 flex-col gap-1.5"><span className="h-3 animate-pulse rounded bg-gray-100 dark:bg-gray-800" style={{ width: `${w}%` }} /><span className="h-3 w-2/5 animate-pulse rounded bg-gray-100 dark:bg-gray-800" /></span></div>
            ))}
            <span className="sr-only" role="status">Loading this room</span>
          </div>
        ) : read.state === 'unreadable' ? (
          <Unreadable what="This room’s messages" claim="Nothing is shown rather than an empty room." onRetry={onRetry} size="block" />
        ) : empty ? (
          <div className="flex flex-col gap-1.5 rounded-lg bg-gray-50 p-3 dark:bg-gray-800/60" data-testid="room-empty">
            <b className="text-[13px] text-gray-900 dark:text-gray-100">{aloneOnTeam(audience) ? `No one else on ${space?.name || 'this'} team yet` : 'No messages yet'}</b>
            <span className={MUTED}>{emptyTeamSentence(space, audience)}</span>
            {teamPageOf(space) ? <Link to={teamPageOf(space)} className="text-[13px] font-semibold text-axal-violet-deep underline-offset-2 hover:underline dark:text-violet-300">Open Team ›</Link> : null}
          </div>
        ) : (
          <>
            {olderNext ? (
              <button type="button" onClick={onOlder} disabled={olderBusy} className={`${BTN} mb-2`} data-testid="room-older">
                {olderBusy ? 'Reading earlier messages…' : 'Earlier messages'}
              </button>
            ) : null}
            <ol role="log" aria-live="polite" aria-label={`Messages in ${title}`} className="m-0 flex list-none flex-col gap-3 p-0" data-testid="room-thread">
              {messages.map((m) => <RoomMessage key={m.uid} message={m} now={now} onDelete={onDelete} deleting={deleting === m.uid} approvals={teamPageOf(space, 'approvals')} />)}
            </ol>
          </>
        )}
      </div>

      <form onSubmit={send} className={`border-t border-gray-100 bg-white dark:border-gray-800 dark:bg-gray-950 ${phone ? 'px-[22px] pb-3 pt-2' : 'px-4 py-3'}`} data-testid="room-composer">
        {sendError ? <p role="alert" className="m-0 mb-2 text-[12.5px] text-red-700 dark:text-red-400">{sendError}</p> : null}
        {read?.room?.archived ? <p className={`m-0 mb-2 ${MUTED}`}>This room is archived, so nothing can be posted.</p> : null}
        {menu ? <div className="mb-2"><MentionMenu id={menuId} list={askable} word={menu.word} active={menu.active} onPick={pickAgent} onRetry={() => onNeedAgents?.(true)} /></div> : null}
        {ask ? <AskBar ask={ask} onChange={onAsk} onCancel={() => { onAsk?.(null); box.current?.focus?.(); }} /> : null}
        <label htmlFor={fieldId} className="sr-only">Message {title}</label>
        <textarea
          id={fieldId}
          ref={box}
          value={draft}
          onChange={typed}
          onBlur={() => setMenu(null)}
          aria-expanded={options.length ? true : undefined}
          aria-controls={options.length ? menuId : undefined}
          aria-activedescendant={options.length ? `${menuId}-${Math.min(menu.active, options.length - 1)}` : undefined}
          onKeyDown={(e) => { if (menuKey(e)) return; if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent?.isComposing) send(e); }}
          rows={2}
          maxLength={4000}
          disabled={!canWrite}
          placeholder="Message the room"
          data-testid="room-input"
          className="block max-h-40 min-h-[58px] w-full resize-none rounded-lg border border-gray-300 bg-white px-3 py-2 text-[14px] text-gray-900 placeholder:text-gray-500 focus:border-violet-500 focus:outline-none focus:ring-2 focus:ring-violet-200 disabled:bg-gray-50 dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100 dark:placeholder:text-gray-500 dark:focus:ring-violet-900 dark:disabled:bg-gray-800"
        />
        <div className="mt-2 flex items-center justify-between gap-2">
          <span className={`${MUTED} min-w-0 truncate`} data-testid="room-audience">{audienceBesideSend(space, audience)}</span>
          <button type="button" disabled={!canWrite || Boolean(ask)} aria-label="Ask an agent" title="Ask an agent" data-testid="room-ask"
            onMouseDown={(e) => e.preventDefault()} onClick={() => { box.current?.focus?.(); if (menu) setMenu(null); else openMenu(''); }}
            className="ml-auto inline-grid h-11 w-11 flex-shrink-0 place-items-center rounded-lg text-gray-600 hover:bg-gray-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-violet-500 disabled:opacity-50 dark:text-gray-300 dark:hover:bg-gray-800">
            <AtSign size={16} aria-hidden="true" />
          </button>
          <button type="submit" disabled={!ready} data-testid="room-send"
            className="inline-flex min-h-[44px] flex-shrink-0 items-center gap-1.5 rounded-lg bg-axal-violet px-4 text-[13px] font-semibold text-white hover:bg-axal-violet-deep disabled:opacity-50">
            <Send size={14} aria-hidden="true" />{sending ? 'Sending…' : 'Send'}
          </button>
        </div>
      </form>
    </section>
  );
}

/** The room with its reads: the room, its history page by page, its agents, and post and delete. */
export default function TeamRoom({ space, draft = '', onDraft, onBack, backLabel, phone = false }) {
  const [read, setRead] = useState({ state: 'loading' });
  const [pages, setPages] = useState([]);
  const [olderNext, setOlderNext] = useState(null);
  const [olderBusy, setOlderBusy] = useState(false);
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState(null);
  const [deleting, setDeleting] = useState(null);
  const [agents, setAgents] = useState(null);
  const [askable, setAskable] = useState(null);
  const [ask, setAsk] = useState(null);
  const kept = useRef(null); // the key of the request being sent, so a retry of the same words asks once
  const [n, setN] = useState(0);
  const alive = useRef(true);
  useEffect(() => () => { alive.current = false; }, []);
  const scope = space?.scope;
  const sid = space?.id;

  useEffect(() => {
    if (!scope || !sid) return undefined;
    let live = true;
    setRead({ state: 'loading' });
    setPages([]);
    setOlderNext(null);
    (async () => {
      try {
        const r = await teamRoomsApi.room({ scope, id: sid });
        if (!live) return;
        if (!r?.room) { setRead({ state: 'ok', room: null, audience: r?.audience || null }); return; }
        const m = await teamRoomsApi.messages(r.room.uid);
        if (!live) return;
        setPages([m?.messages || []]);
        setOlderNext(m?.next_before || null);
        setRead({ state: 'ok', room: m?.room || r.room, audience: m?.audience || r.audience || null });
      } catch (e) {
        if (!live) return;
        if (e?.status === 404) { setRead({ state: 'gone' }); return; }
        reportError('TeamRoom:read', e);
        setRead({ state: 'unreadable' });
      }
    })();
    return () => { live = false; };
  }, [scope, sid, n]);

  useEffect(() => {
    if (!scope || !sid) return undefined;
    let live = true;
    teamAgentsApi.listAgents(scope, sid)
      .then((r) => { if (live) setAgents({ state: 'ok', list: Array.isArray(r?.agents) ? r.agents : [] }); })
      .catch((e) => {
        if (!live) return;
        // 404: agents are off here, or the member is not on the team (the room says that itself).
        setAgents(e?.status === 404 ? { state: 'ok', list: [] } : { state: 'unreadable' });
      });
    return () => { live = false; };
  }, [scope, sid]);

  const onSend = useCallback(async () => {
    const sent = String(draft || '');
    const text = sent.trim();
    if (!text || !scope || !sid) return;
    setSending(true);
    setSendError(null);
    try {
      let room = read.room;
      if (!room) {
        const opened = await teamRoomsApi.open({ scope, id: sid });
        room = opened?.room || null;
      }
      const mention = ask ? mentionOf(ask) : null;
      if (ask && !mention) return;
      if (mention) kept.current = keyFor(kept.current, text, mention);
      const r = await teamRoomsApi.post(room.uid, text, undefined, mention ? { mention, key: kept.current.key } : null);
      // Cleared before the unmount check: the draft is the chat's, kept per room, so a post that lands after Back or a
      // project switch still empties that room's box (else Send there posts it twice). Text typed meanwhile is kept.
      onDraft?.((cur) => draftAfterPost(cur, sent));
      if (!alive.current) return;
      if (mention) { kept.current = null; setAsk((cur) => (cur === ask ? null : cur)); }
      setPages((p) => [[r.message, ...(p[0] || []).filter((m) => m.uid !== r.message.uid)], ...p.slice(1)]);
      setRead((cur) => ({ ...cur, room, audience: r?.audience || cur.audience }));
    } catch (e) {
      if (!alive.current) return;
      if (e?.status === 404) { setRead({ state: 'gone' }); return; }
      // The draft stays in the box: nothing was posted.
      setSendError(e?.message ? `${e.message} Your message is still in the box.` : 'Your message was not posted. It is still in the box.');
    } finally {
      if (alive.current) setSending(false);
    }
  }, [draft, read.room, scope, sid, onDraft, ask]);

  // The menu's list, read when it is opened: readiness changes, so it is never kept from an earlier look.
  const roomUid = read.room?.uid || null;
  const listRead = useRef(0);
  const onNeedAgents = useCallback(async (again = false) => {
    if (!roomUid) { setAskable({ state: 'none' }); return; }
    if (!again && listRead.current && Date.now() - listRead.current < 15000) return;
    listRead.current = Date.now();
    setAskable((cur) => (cur?.state === 'ok' ? cur : { state: 'loading' }));
    try {
      const r = await teamRoomsApi.agents(roomUid);
      if (alive.current) setAskable({ state: 'ok', agents: Array.isArray(r?.agents) ? r.agents : [] });
    } catch (e) {
      listRead.current = 0;
      if (!alive.current) return;
      if (e?.status === 404) { setRead({ state: 'gone' }); return; }
      setAskable({ state: 'unreadable' });
    }
  }, [roomUid]);

  // While an answer is awaited, read the newest messages again. A failed read keeps what is shown and tries later.
  const waiting = anyLive(pages.flat());
  useEffect(() => {
    if (!roomUid || !waiting) return undefined;
    let live = true;
    const t = setInterval(async () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      try {
        const m = await teamRoomsApi.messages(roomUid);
        if (!live) return;
        setPages((p) => withLatest(p, m?.messages));
        setRead((cur) => (cur.state === 'ok' ? { ...cur, audience: m?.audience || cur.audience } : cur));
      } catch (e) {
        if (live && e?.status === 404) setRead({ state: 'gone' });
      }
    }, ROOM_REFRESH_MS);
    return () => { live = false; clearInterval(t); };
  }, [roomUid, waiting]);

  const onOlder = useCallback(async () => {
    if (!read.room || !olderNext) return;
    setOlderBusy(true);
    try {
      const m = await teamRoomsApi.messages(read.room.uid, olderNext);
      if (!alive.current) return;
      setPages((p) => [...p, m?.messages || []]);
      setOlderNext(m?.next_before || null);
    } catch (e) {
      if (!alive.current) return;
      if (e?.status === 404) { setRead({ state: 'gone' }); return; }
      reportError('TeamRoom:older', e);
      setRead({ state: 'unreadable' });
    } finally {
      if (alive.current) setOlderBusy(false);
    }
  }, [read.room, olderNext]);

  const onDelete = useCallback(async (message) => {
    if (!read.room) return;
    setDeleting(message.uid);
    setSendError(null);
    try {
      await teamRoomsApi.deleteMessage(read.room.uid, message.uid);
      if (!alive.current) return;
      setPages((p) => p.map((page) => page.map((m) => (m.uid === message.uid ? { ...m, body: null, deleted: true, request: null } : m))));
    } catch (e) {
      if (!alive.current) return;
      if (e?.status === 404) { setRead({ state: 'gone' }); return; }
      setSendError(e?.message || 'That message was not deleted.');
    } finally {
      if (alive.current) setDeleting(null);
    }
  }, [read.room]);

  return (
    <TeamRoomView
      space={space}
      read={read}
      messages={threadOrder(pages)}
      olderNext={olderNext}
      olderBusy={olderBusy}
      draft={draft}
      onDraft={onDraft}
      onSend={onSend}
      sending={sending}
      sendError={sendError}
      onRetry={() => setN((x) => x + 1)}
      onOlder={onOlder}
      onDelete={onDelete}
      deleting={deleting}
      onBack={onBack}
      backLabel={backLabel}
      agents={agents}
      phone={phone}
      askable={askable}
      ask={ask}
      onAsk={setAsk}
      onNeedAgents={onNeedAgents}
    />
  );
}
