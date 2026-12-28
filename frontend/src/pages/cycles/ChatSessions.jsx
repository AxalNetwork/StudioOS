/**
 * D9280 part 2 (#9280): Sessions from Eadwyn, under Customer research's interviews (owner, 2026-12-24: the list
 * goes inside Validate, beside the interview sessions, and is no new page).
 *
 * The member's own chat recordings in this venture, newest first, ten at a time, from the read the chat's cards
 * use (`GET /sessions/conversations`). Another writer's recording is never listed, and the section says so. Each
 * row says what is stored about where the recording stands (`sessionCardModel.js`) and opens its review. Nothing
 * here records, places or deletes. A read that failed is said to have failed, never "none".
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { interviewSessionsApi } from '../../lib/api/interviewSessions.js';
import { useActiveRecording } from '../../contexts/ActiveRecordingContext.jsx';
import { STAGES, purposeWord, stageOf } from '../../components/advisor/sessionCardModel.js';

const SECTION = 'flex min-w-0 flex-col gap-3 rounded-xl border border-axal-hairline bg-white px-[18px] py-4 dark:border-gray-800 dark:bg-gray-900';
const BUTTON = 'inline-flex min-h-[44px] w-fit items-center rounded-[9px] border border-axal-hairline bg-white px-3 py-1.5 text-[12.5px] font-bold text-axal-ink hover:border-axal-violet disabled:opacity-50 dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100 dark:hover:border-violet-500 md:min-h-0';
const LINK = 'font-semibold text-axal-violet underline dark:text-violet-300';
const NOTE = 'm-0 text-[12.5px] text-axal-muted dark:text-gray-400';

const dayOf = (s) => { const v = s.started_at || s.created_at; return typeof v === 'string' && v ? v.slice(0, 10) : 'date not recorded'; };

export default function ChatSessions({ projectId, api = interviewSessionsApi }) {
  const { state: live } = useActiveRecording();
  const [list, setList] = useState({ state: 'loading' });
  const [older, setOlder] = useState(null); // null, 'busy' or 'failed'
  const turn = useRef(0);
  const load = useCallback(() => {
    turn.current += 1;
    const mine = turn.current;
    setList({ state: 'loading' }); setOlder(null);
    Promise.resolve().then(() => api.conversations(projectId)).then(
      (r) => { if (mine === turn.current) setList(Array.isArray(r?.items) ? { state: 'ready', items: r.items, more: r.more === true } : { state: 'unreadable' }); },
      () => { if (mine === turn.current) setList({ state: 'unreadable' }); },
    );
  }, [api, projectId]);
  useEffect(() => { load(); return () => { turn.current += 1; }; }, [load]);

  const showOlder = async () => {
    const mine = turn.current;
    setOlder('busy');
    try {
      const r = await api.conversations(projectId, { before: list.items.at(-1).session.id });
      if (!Array.isArray(r?.items)) throw new Error('unreadable');
      if (mine !== turn.current) return;
      setList((x) => ({ ...x, items: [...x.items, ...r.items], more: r.more === true }));
      setOlder(null);
    } catch { if (mine === turn.current) setOlder('failed'); }
  };

  return (
    <section className={SECTION} aria-labelledby="chat-sessions-title" data-testid="validate-section-chat-sessions">
      <div>
        <h2 id="chat-sessions-title" className="m-0 text-[14px] font-extrabold text-axal-ink dark:text-gray-100">Sessions from Eadwyn</h2>
        <p className={NOTE}>Meetings, notes and calls you recorded in the Eadwyn chat. This lists your own only, and none counts as an interview.</p>
      </div>
      {list.state === 'loading' ? <p role="status" className={NOTE}>Reading your sessions…</p> : null}
      {list.state === 'unreadable' ? (
        <div role="alert" className="flex flex-wrap items-center gap-3" data-testid="chat-sessions-unreadable">
          <p className={NOTE}>Unavailable: your sessions could not be read. They are still saved.</p>
          <button type="button" className={BUTTON} onClick={load}>Try again</button>
        </div>
      ) : null}
      {list.state === 'ready' && !list.items.length ? (
        <p className={NOTE} data-testid="chat-sessions-none">None recorded in this venture yet. <Link to="/studio" className={LINK}>Open the Eadwyn chat</Link> and press Record.</p>
      ) : null}
      {list.state === 'ready' && list.items.length ? (
        <ul className="m-0 flex list-none flex-col p-0">
          {list.items.map((item) => {
            const s = item.session;
            const st = STAGES[stageOf(item, live)];
            return (
              <li key={s.id} data-testid={`chat-session-${s.id}`} className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-axal-hairline py-2 first:border-t-0 dark:border-gray-800">
                <Link to={`/validate/session/${s.id}`} className={`${LINK} flex min-h-[44px] min-w-0 flex-1 basis-full items-center md:basis-[200px] break-words text-[13px] md:min-h-0`}>{s.conversation_title || 'Title not recorded'}</Link>
                <span className="text-[12px] text-axal-muted dark:text-gray-400">{purposeWord(s.conversation_purpose)} · {dayOf(s)}</span>
                <span className="inline-flex items-center gap-1 rounded-md border border-axal-hairline px-2 py-0.5 text-[11px] font-bold text-axal-ink dark:border-gray-700 dark:text-gray-200"><span aria-hidden="true">{st.glyph}</span>{st.word}</span>
              </li>
            );
          })}
        </ul>
      ) : null}
      {older === 'failed' ? <p role="alert" className={NOTE}>Unavailable: older sessions could not be read. The ones above are still listed.</p> : null}
      {list.state === 'ready' && list.more ? <button type="button" className={BUTTON} disabled={older === 'busy'} onClick={showOlder} data-testid="chat-sessions-older">{older === 'busy' ? 'Reading…' : 'Show older'}</button> : null}
    </section>
  );
}
