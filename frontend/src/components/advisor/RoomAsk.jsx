/**
 * D9283 part 3 (#9283) — the parts of a team room that ask an agent: the `@` menu, the bar that names the action and
 * the one person who approves the answer, and what became of a request. The words are `roomAskModel.js`'s.
 *
 * The menu lists every agent of the room, and one that cannot take a request stays in it with the reason: a missing
 * agent would read as one the team does not have. A list that could not be read says so and is never "no agents".
 */
import React, { useEffect, useId, useRef } from 'react';
import { Link } from 'react-router-dom';
import { X } from 'lucide-react';
import { matching, requestView, whyNot } from './roomAskModel.js';

const MUTED = 'text-[12px] text-gray-600 dark:text-gray-400';
const FIELD = 'min-h-[44px] w-full rounded-lg border border-gray-300 bg-white px-2 text-[13px] text-gray-900 focus:border-violet-500 focus:outline-none focus:ring-2 focus:ring-violet-200 dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100 dark:focus:ring-violet-900';
const RETRY = 'inline-flex min-h-[44px] items-center px-1 text-[13px] font-bold text-violet-700 hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-violet-500 dark:text-violet-300';

/** The agents to pick from. `list` is `{ state: 'none' | 'loading' | 'unreadable' | 'ok', agents }`. */
export function MentionMenu({ list, word = '', active = 0, onPick, onRetry, id }) {
  const box = useRef(null);
  const shown = matching(list?.agents, word);
  useEffect(() => { box.current?.querySelector?.('[data-active="true"]')?.scrollIntoView?.({ block: 'nearest' }); }, [active]);
  const say = (text, more = null) => <div className={`rounded-xl border border-gray-200 bg-white p-3 shadow-lg dark:border-gray-700 dark:bg-gray-900 ${MUTED}`} role="status" data-testid="mention-note">{text}{more}</div>;
  if (!list || list.state === 'loading') return say('Reading this room’s agents…');
  if (list.state === 'none') return say('Post a first message to open this room. Then you can ask an agent.');
  if (list.state === 'unreadable') return say('This room’s agents could not be read. That is not the same as having none. ', <button type="button" className={RETRY} onClick={onRetry}>Try again</button>);
  if (!list.agents.length) return say('This team has no agents to ask.');
  if (!shown.length) return say(`No agent here matches “${word}”.`);
  return (
    <ul ref={box} id={id} role="listbox" aria-label="Agents in this room" data-testid="mention-menu"
      className="m-0 max-h-60 list-none overflow-y-auto rounded-xl border border-gray-200 bg-white p-1.5 shadow-lg dark:border-gray-700 dark:bg-gray-900">
      {shown.map((a, i) => {
        const why = whyNot(a);
        return (
          <li key={a.uid} id={`${id}-${i}`} role="option" aria-selected={i === active} aria-disabled={why ? 'true' : undefined} data-active={i === active} data-testid={`mention-${a.uid}`}
            onMouseDown={(e) => e.preventDefault()} onClick={() => { if (!why) onPick(a); }}
            className={`flex min-h-[44px] flex-col justify-center rounded-lg px-2.5 py-1.5 ${why ? 'cursor-not-allowed' : 'cursor-pointer'} ${i === active ? 'bg-violet-50 dark:bg-violet-950/50' : ''}`}>
            <b className={`text-[13px] ${why ? 'text-gray-600 dark:text-gray-400' : 'text-gray-900 dark:text-gray-100'}`}>{a.name}</b>
            <span className={MUTED}>{why || a.actions.map((x) => x.label).filter((x, k, all) => all.indexOf(x) === k).slice(0, 3).join(', ')}</span>
          </li>
        );
      })}
    </ul>
  );
}

/** Who is being asked, for what, and who alone may approve the answer. Send waits for the approver. */
export function AskBar({ ask, onChange, onCancel }) {
  const id = useId();
  const { agent } = ask;
  return (
    <div role="group" aria-label={`Asking ${agent.name}`} data-testid="ask-bar" className="mb-2 rounded-lg border border-violet-200 bg-violet-50/60 p-2.5 dark:border-violet-800 dark:bg-violet-950/30">
      <div className="flex items-center justify-between gap-2">
        <b className="text-[13px] text-gray-900 dark:text-gray-100">Asking {agent.name}</b>
        <button type="button" onClick={onCancel} aria-label={`Do not ask ${agent.name}`} data-testid="ask-cancel"
          className="-my-2 -mr-1 inline-grid h-11 w-11 place-items-center rounded-lg text-gray-600 hover:bg-violet-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-violet-500 dark:text-gray-300 dark:hover:bg-violet-950"><X size={15} aria-hidden="true" /></button>
      </div>
      <div className="mt-1 grid gap-2 sm:grid-cols-2">
        <label htmlFor={`${id}-a`} className={MUTED}>For
          <select id={`${id}-a`} value={ask.action} onChange={(e) => onChange({ ...ask, action: Number(e.target.value) })} className={FIELD} data-testid="ask-action">
            {agent.actions.map((x, i) => <option key={`${x.module}:${x.option}`} value={i}>{actionWords(x, agent.actions)}</option>)}
          </select>
        </label>
        <label htmlFor={`${id}-p`} className={MUTED}>Who approves the answer
          <select id={`${id}-p`} value={ask.approver} onChange={(e) => onChange({ ...ask, approver: e.target.value })} className={FIELD} data-testid="ask-approver" aria-describedby={`${id}-n`}>
            <option value="" disabled>Choose one person</option>
            {agent.approvers.map((p) => <option key={p.uid} value={p.uid}>{p.name || 'Unnamed member'}</option>)}
          </select>
        </label>
      </div>
      <p id={`${id}-n`} className={`m-0 mt-1.5 ${MUTED}`}>Only this person can approve it. The answer is posted here after that, to everyone in the room.</p>
    </div>
  );
}

/** The action's area, with its kind of work beside it when the agent does more than one there. */
function actionWords(x, all) {
  if (all.filter((y) => y.label === x.label).length < 2) return x.label;
  const kind = String(x.option).split(':').pop().split('/').pop().replace(/[-_]/g, ' ');
  return `${x.label} · ${kind}`;
}

const TONE = {
  live: 'border-violet-300 bg-violet-50 text-violet-900 dark:border-violet-700 dark:bg-violet-950/40 dark:text-violet-200',
  done: 'border-emerald-300 bg-emerald-50 text-emerald-900 dark:border-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-200',
  stopped: 'border-gray-300 bg-gray-50 text-gray-800 dark:border-gray-600 dark:bg-gray-800 dark:text-gray-200',
};

/** What became of a request, under the message that asked. `approvals` is the space's own Approvals page. */
export function RequestLine({ message, approvals = null }) {
  const v = requestView(message);
  if (!v) return null;
  return (
    <p className={`m-0 mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 ${MUTED}`} data-testid="room-request" data-state={message.request.state}>
      <span className={`rounded-full border px-2 text-[11px] font-bold leading-[1.7] ${TONE[v.tone]}`}>{v.word}</span>
      <span>{v.text}</span>
      {v.decide && approvals ? <Link to={approvals} className="inline-flex min-h-[44px] items-center font-semibold text-axal-violet-deep underline-offset-2 hover:underline sm:min-h-0 dark:text-violet-300">Open Approvals ›</Link> : null}
    </p>
  );
}
