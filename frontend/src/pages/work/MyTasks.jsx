// D1614 W8 (#3994, frontend half) — "My tasks": every task given to the reader,
// across the projects whose Team they are on, then the companies' compliance
// tasks given to them (GET /api/teams/me/tasks, #4286). Built from the house
// shell (the owner, 2026-11-04: no WK13 board). It reads only; a task opens in
// its own page. A task the reader can no longer read is never in the reply.
//
// Placed in each licence's workspace: the founder's Studio and Work (filtered to
// the project there), the investor's Studio, the advisor's Practice › Engagements,
// the operating partner's Delivery › Board, and HQ.
//
// D9266 (#9266, canvas MTU-01 to MTU-09): one card, four states that never share
// a word, glyph or border. Reading (aria-busy, two skeleton rows); a list, or
// None with the one action that can change it (Show done tasks, Clear date
// filter); Not switched on, one sentence with no filters, count or live region;
// Unavailable (a failed read), a dashed card with Try again that reads only this
// card. Show and Due appear once a read has answered with a list and stay
// through a re-read and a failed read. Issue numbers, switch names and the
// route's code are only in Operator details, drawn for platform staff (⚑ Q1 A).
// This replaces D8727's `offReason` and `hideControlsWhenOff` (⚑ Q3 A).
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { BTN_SECONDARY, MUTED } from '../team/teamUi.jsx';
import { useAuth } from '../../hooks/useAuthSync.jsx';
import { workAdapter } from './workAdapter.js';
import { MY_TASK_DUES, MY_TASK_STATES, licenceBadge, myTaskSections } from './workModel.js';
import {
  MY_TASKS_CHIP, MY_TASKS_COPY, MY_TASKS_SAY, OPERATOR_DETAILS, TASKS_OFF,
  answeredSay, countLabel, emptyWords, isPlatformStaff, triedAt,
} from './myTasksModel.js';

/** The empty Open list's two sentences, as one line (kept for callers that read it). */
export const MY_TASKS_EMPTY = `${MY_TASKS_COPY.emptyOpen} ${MY_TASKS_COPY.emptyOpenNote}`;
export const MY_TASKS_LICENCE = Object.freeze({ founder: 'Founder', investor: 'Investor', advisor: 'Advisor', partner: 'Operating partner', admin: 'HQ' });

const CHIP = 'inline-flex items-center gap-[5px] whitespace-nowrap rounded-full border py-px pl-1.5 pr-2 text-[11.5px] font-bold leading-[1.6]';
const SELECT = 'w-full rounded-md border border-axal-hairline bg-white px-2 py-1 text-[12.5px] text-axal-ink max-sm:min-h-[44px] sm:w-auto dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100';
const PHONE_BTN = `${BTN_SECONDARY} max-sm:h-11`;

function Glyph({ kind }) {
  if (kind === 'loading' || kind === 'retrying') {
    return <span aria-hidden="true" className="inline-block h-[9px] w-[9px] animate-spin rounded-full border-[1.5px] border-current border-t-transparent motion-reduce:animate-none" />;
  }
  if (kind === 'off') return <span aria-hidden="true" className="inline-block h-[9px] w-[9px] rounded-full border-[1.5px] border-dashed border-current" />;
  // A filled diamond: shares no shape with Not switched on's dashed ring.
  if (kind === 'failed') return <span aria-hidden="true" className="inline-block h-[7px] w-[7px] rotate-45 bg-current" />;
  return <span aria-hidden="true" className="inline-block h-[9px] w-[9px] rounded-full border-[1.5px] border-current" />;
}

const CHIP_TONE = {
  loading: 'border-axal-hairline text-axal-muted dark:border-gray-600 dark:text-gray-400',
  retrying: 'border-axal-hairline text-axal-muted dark:border-gray-600 dark:text-gray-400',
  none: 'border-axal-hairline text-axal-muted dark:border-gray-600 dark:text-gray-400',
  off: 'border-axal-hairline text-axal-muted dark:border-gray-600 dark:text-gray-400',
  failed: 'border-red-200 bg-red-50 text-axal-destructive dark:border-red-900 dark:bg-red-950/40 dark:text-red-300',
};

function StateChip({ kind, testId }) {
  return <span className={`${CHIP} ${CHIP_TONE[kind]}`} data-testid={testId} data-state={kind}><Glyph kind={kind} />{MY_TASKS_CHIP[kind]}</span>;
}

export default function MyTasks({ licence = 'founder', project = null, title = 'My tasks', testId = 'my-tasks' }) {
  const { user } = useAuth();
  const staff = isPlatformStaff(user);
  const [state, setState] = useState('open');
  const [due, setDue] = useState('');
  // status: loading (first read) · rereading (a filter changed after a list) · retrying · ready · off · error
  const [read, setRead] = useState({ status: 'loading', data: null, again: false });
  const [listed, setListed] = useState(false);
  const [tries, setTries] = useState([]);
  const [say, setSay] = useState('');
  const [opOpen, setOpOpen] = useState(false);
  const [readAt, setReadAt] = useState(null);
  const seq = useRef(0);
  const started = useRef(false);
  const failSaid = useRef(false);
  const focusNext = useRef(null);
  const headRef = useRef(null);
  const showRef = useRef(null);
  const dueRef = useRef(null);
  const listedRef = useRef(false);
  const dataRef = useRef(null);

  const load = useCallback(async (kind) => {
    const mine = ++seq.current;
    if (kind === 'retry') { setRead((r) => ({ ...r, status: 'retrying' })); setSay(MY_TASKS_SAY.retrying); }
    else if (kind === 'filter' && listedRef.current) { setRead({ status: 'rereading', data: dataRef.current, again: false }); setSay(MY_TASKS_SAY.reading); }
    else setRead({ status: 'loading', data: null, again: false });
    try {
      const r = await workAdapter.myTasks({ state, due: due || undefined, project: project ?? undefined });
      if (mine !== seq.current) return;
      setReadAt(Date.now());
      if (!r.available) {
        listedRef.current = false; dataRef.current = null;
        setListed(false); setTries([]); setSay('');
        setRead({ status: 'off', data: null, again: false });
        return;
      }
      const view = myTaskSections(r.data);
      listedRef.current = true; dataRef.current = r.data;
      setListed(true); setTries([]);
      setSay(answeredSay(kind, view.count, state, due));
      if (kind === 'retry') focusNext.current = 'head';
      setRead({ status: 'ready', data: r.data, again: false });
    } catch {
      if (mine !== seq.current) return;
      const now = Date.now();
      setReadAt(now);
      setTries((t) => (kind === 'retry' ? [...t, now] : [now]));
      if (kind === 'retry') setSay('');
      else if (!failSaid.current) { failSaid.current = true; setSay(MY_TASKS_SAY.failed); }
      else setSay('');
      setRead({ status: 'error', data: null, again: kind === 'retry' });
    }
  }, [state, due, project]);

  useEffect(() => {
    const kind = started.current ? 'filter' : 'first';
    started.current = true;
    load(kind);
  }, [load]);

  useEffect(() => {
    const at = focusNext.current;
    if (!at) return;
    const el = at === 'head' ? headRef.current : at === 'show' ? showRef.current : dueRef.current;
    if (el && typeof el.focus === 'function') { focusNext.current = null; el.focus(); }
  });

  const retry = () => { if (read.status !== 'retrying') load('retry'); };
  const act = (key) => {
    if (key === 'show-done') { focusNext.current = 'show'; setState('closed'); }
    if (key === 'clear-due') { focusNext.current = 'due'; setDue(''); }
  };

  const { status } = read;
  const view = read.data && (status === 'ready' || status === 'rereading') ? myTaskSections(read.data) : null;
  const filters = listed && status !== 'off';
  const busy = status === 'loading' || status === 'rereading' || status === 'retrying';
  const failed = status === 'error' || status === 'retrying';
  const chip = status === 'loading' ? 'loading' : status === 'retrying' ? 'retrying' : status === 'off' ? 'off' : status === 'error' ? 'failed' : null;
  const empty = view && !view.sections.length ? emptyWords(state, due) : null;
  const headId = `${testId}-h`;

  const selects = filters ? (
    <div className="flex w-full gap-2 sm:w-auto" data-testid={`${testId}-filters`}>
      <label className="flex min-w-0 flex-1 items-center gap-1.5 text-[12.5px] font-semibold text-axal-muted sm:flex-none dark:text-gray-400">
        <span>Show</span>
        <select ref={showRef} value={state} onChange={(e) => setState(e.target.value)} className={SELECT} data-testid={`${testId}-state`}>
          {MY_TASK_STATES.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
        </select>
      </label>
      <label className="flex min-w-0 flex-1 items-center gap-1.5 text-[12.5px] font-semibold text-axal-muted sm:flex-none dark:text-gray-400">
        <span>Due</span>
        <select ref={dueRef} value={due} onChange={(e) => setDue(e.target.value)} className={SELECT} data-testid={`${testId}-due`}>
          {MY_TASK_DUES.map((d) => <option key={d.key || 'any'} value={d.key}>{d.label}</option>)}
        </select>
      </label>
    </div>
  ) : null;

  return (
    <section
      aria-labelledby={headId}
      aria-busy={busy ? 'true' : undefined}
      data-state={status}
      className={`flex flex-col gap-3 rounded-[12px] bg-white p-4 dark:bg-gray-900 ${failed ? 'border-[1.5px] border-dashed border-axal-hairline dark:border-gray-600' : 'border border-axal-hairline dark:border-gray-700'}`}
      data-testid={testId}
    >
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <h2 id={headId} ref={headRef} tabIndex={-1} className="text-[14px] font-bold text-axal-ink outline-none focus-visible:outline-2 focus-visible:outline-axal-violet dark:text-gray-100">{title}</h2>
          <span className={`rounded-full border px-2 py-0.5 text-[11px] font-semibold ${licenceBadge(licence)}`} data-testid={`${testId}-licence`}>{MY_TASKS_LICENCE[licence] || MY_TASKS_LICENCE.admin}</span>
          {view ? <span className="font-mono text-[12px] font-semibold text-axal-ink dark:text-gray-100" data-testid={`${testId}-count`}>{countLabel(view.count, state)}</span> : null}
          {chip ? <StateChip kind={chip} testId={`${testId}-chip`} /> : null}
        </div>
        {selects}
      </div>

      {status === 'loading' ? (
        <div className="flex flex-col gap-2" data-testid={`${testId}-loading`}>
          <p className={MUTED}>{MY_TASKS_COPY.loading}</p>
          {[0, 1].map((i) => (
            <div key={i} aria-hidden="true" className="flex items-center justify-between gap-3 py-1.5">
              <span className="h-3 w-3/5 max-w-[280px] animate-pulse rounded bg-axal-ground motion-reduce:animate-none dark:bg-gray-800" />
              <span className="h-3 w-[120px] animate-pulse rounded bg-axal-ground motion-reduce:animate-none dark:bg-gray-800" />
            </div>
          ))}
        </div>
      ) : null}

      {status === 'rereading' ? <p className={MUTED} data-testid={`${testId}-rereading`}>{MY_TASKS_COPY.loading}</p> : null}

      {status === 'off' ? (
        // A fact about the page, not news: no live region (MTU-09).
        <div className="flex flex-col gap-2" data-testid={`${testId}-off`}>
          <p className="text-[13px] leading-normal text-axal-ink dark:text-gray-200">{TASKS_OFF}</p>
          {staff ? (
            <>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  aria-expanded={opOpen ? 'true' : 'false'}
                  aria-controls={`${testId}-diag`}
                  onClick={() => setOpOpen((v) => !v)}
                  className="inline-flex min-h-[30px] items-center gap-1.5 rounded-[7px] px-2 text-[12.5px] font-semibold text-axal-violet-deep hover:underline max-sm:min-h-[44px] dark:text-violet-300"
                  data-testid={`${testId}-operator`}
                >
                  <svg aria-hidden="true" viewBox="0 0 12 12" className={`h-3 w-3 transition-transform motion-reduce:transition-none ${opOpen ? 'rotate-90' : ''}`}><path d="M4.5 2.5 8 6l-3.5 3.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" /></svg>Operator details
                </button>
                <span className="text-[11.5px] text-axal-muted dark:text-gray-400">{MY_TASKS_COPY.staffOnly}</span>
              </div>
              {opOpen ? (
                <div id={`${testId}-diag`} className="rounded-[9px] border border-dashed border-axal-hairline bg-axal-ground/60 px-3 py-2.5 dark:border-gray-700 dark:bg-gray-950/40" data-testid={`${testId}-operator-details`}>
                  <dl className="grid grid-cols-1 gap-0.5 text-[12px] leading-normal text-axal-ink sm:grid-cols-[128px_minmax(0,1fr)] sm:gap-x-3 sm:gap-y-1.5 dark:text-gray-200">
                    {OPERATOR_DETAILS.map(([k, v]) => (
                      <React.Fragment key={k}>
                        <dt className="font-bold text-axal-muted max-sm:mt-1.5 dark:text-gray-400">{k}</dt>
                        <dd className="m-0">{v}</dd>
                      </React.Fragment>
                    ))}
                    <dt className="font-bold text-axal-muted max-sm:mt-1.5 dark:text-gray-400">Read</dt>
                    <dd className="m-0 font-mono">{readAt ? triedAt([readAt]).replace('Tried at ', '') : '—'}</dd>
                  </dl>
                </div>
              ) : null}
            </>
          ) : null}
        </div>
      ) : null}

      {failed ? (
        <div className="flex flex-col gap-3" data-testid={`${testId}-error`}>
          {status === 'retrying' ? (
            <p className={MUTED}>{MY_TASKS_SAY.retrying.replace(/\.$/, '…')}</p>
          ) : (
            <div role={read.again ? 'alert' : undefined} className="flex flex-col gap-1 border-l-[3px] border-axal-destructive pl-3 dark:border-red-400" data-testid={`${testId}-failure`}>
              <b className="text-[14px] leading-snug text-axal-ink dark:text-gray-100">{read.again ? MY_TASKS_COPY.failedAgain : MY_TASKS_COPY.failed}</b>
              <span className="text-[12.5px] leading-normal text-axal-ink/80 dark:text-gray-300">{MY_TASKS_COPY.failedNote}{listed ? ` ${MY_TASKS_COPY.filtersKept}` : ''}</span>
              <span className="font-mono text-[11.5px] text-axal-muted dark:text-gray-400" data-testid={`${testId}-tried`}>{triedAt(tries)}</span>
            </div>
          )}
          <div>
            <button
              type="button"
              className={PHONE_BTN}
              aria-disabled={status === 'retrying' ? 'true' : undefined}
              onClick={retry}
              data-testid={`${testId}-retry`}
            >
              {status === 'retrying' ? 'Trying again…' : 'Try again'}
            </button>
          </div>
        </div>
      ) : null}

      {empty ? (
        <div className="flex flex-col gap-1.5" data-testid={`${testId}-empty`}>
          <span className="self-start"><StateChip kind="none" testId={`${testId}-none`} /></span>
          <b className="text-[14px] leading-snug text-axal-ink dark:text-gray-100" data-testid={`${testId}-empty-title`}>{empty.title}</b>
          {empty.note ? <span className="text-[12.5px] leading-normal text-axal-ink/80 dark:text-gray-300">{empty.note}</span> : null}
          {empty.action ? (
            <div className="mt-1">
              <button type="button" className={PHONE_BTN} onClick={() => act(empty.action.key)} data-testid={`${testId}-empty-action`}>{empty.action.label}</button>
            </div>
          ) : null}
        </div>
      ) : null}

      {view?.sections.map((s) => (
        <div key={s.key} data-testid={`${testId}-section`}>
          <h3 className="text-[12.5px] font-semibold text-axal-ink dark:text-gray-200">{s.title}</h3>
          <ul aria-label={`Tasks in ${s.title}`} className="mt-1 divide-y divide-axal-hairline dark:divide-gray-800">
            {s.rows.map((r) => (
              <li key={r.uid} className="flex flex-wrap items-center justify-between gap-2 py-1.5" data-testid={`${testId}-row`}>
                {r.link ? <Link to={r.link} className="text-[13px] font-medium text-axal-ink hover:underline max-sm:inline-flex max-sm:min-h-[44px] max-sm:items-center dark:text-gray-100">{r.title}</Link> : <span className="text-[13px] font-medium">{r.title}</span>}
                <span className="flex flex-wrap items-center gap-2 text-[12px] text-axal-muted dark:text-gray-400">
                  <span>{r.where}</span>
                  <span data-overdue={r.overdue ? 'true' : undefined} className={r.overdue ? 'font-semibold text-axal-destructive dark:text-red-300' : undefined}>{r.due}</span>
                  {r.chips.map((c) => <span key={c} className="rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-[11px] font-semibold text-amber-800 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-300">{c}</span>)}
                </span>
              </li>
            ))}
          </ul>
        </div>
      ))}
      {view?.more ? <p className={MUTED} data-testid={`${testId}-more`}>{MY_TASKS_COPY.more}</p> : null}

      {/* One polite region per card (MTU-09). Unavailable says nothing; a failed retry is the alert above. */}
      <p aria-live="polite" className="sr-only" data-testid={`${testId}-say`}>{say}</p>
    </section>
  );
}
