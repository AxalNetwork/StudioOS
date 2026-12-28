/**
 * D10633 (#10633, canvas NRD-01, NRD-04 and NRD-05) — the inbox's two case views: what waits on the reader, and every
 * other case they may see. Grouped by venture, then by when each is due.
 *
 * - Each row is one link. Up and Down move between the rows.
 * - A newer list is counted, never swapped in: the reader refreshes, and keeps their place.
 * - A read that failed or came back wrong is never drawn as "nothing is waiting".
 */
import React, { useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { reviewCasesApi } from '../../../lib/api/reviewCases.js';
import { usePhoneWidth } from '../../../ui/phone/usePhoneWidth.js';
import { CARD, FOCUS, MUTED, PRIMARY, SECONDARY } from '../../research/study/StudyParts.jsx';
import { BODY, Chip, EYEBROW, LINK, Loading, Notice, PRESSED, RowChips, ViewSwitch } from './CaseParts.jsx';
import { useAlive, useCheck, useLoad } from './caseHooks.js';
import { KIND_WORDS, caseHref, casesWords, changedCount, filterRows, groupRows, groupWords, isLater, zonedClock, listHref, listView, rowLine, seenRevision, showOf, waitingPhrase, waitingWords, waitsOn, when, zoneOf } from './caseRead.js';

const COLS = 'lg:grid lg:grid-cols-[minmax(0,1.7fr)_minmax(0,.9fr)_minmax(0,.8fr)_minmax(0,1fr)_minmax(0,1.35fr)_72px] lg:gap-3';
const load = () => reviewCasesApi.listReviewCases();
const HEADS = [['overdue', { tone: 'bad', glyph: '!' }, 'Overdue'], ['today', { tone: 'pending', glyph: '◷' }, 'Due today'], ['week', { tone: 'change', glyph: '↦' }, 'Due this week']];

function DueChip({ due }) {
  if (due.bucket === 'former') return <span className={MUTED}>Not shown to you now</span>;
  if (due.bucket === 'none') return <Chip tone="unrecorded" glyph="–" words="Due time not recorded" />;
  if (due.bucket === 'overdue') return <Chip tone="bad" glyph="!" words={due.label} />;
  if (due.bucket === 'today') return <Chip tone="pending" glyph="◷" words={`Today ${due.time}`} />;
  return <span className="font-mono text-[12px] text-axal-ink dark:text-gray-100">{due.label}</span>;
}
function Evidence({ row }) {
  if (!Number.isFinite(row.revision)) return <Chip tone="unrecorded" glyph="–" words="Evidence revision not recorded" />;
  return (
    <span className="flex flex-col items-start gap-1"><span className="font-mono text-[12.5px]">r{row.revision}</span>
      {row.changed ? <><Chip tone="change" glyph="Δ" words="Changed since sent" /><span className={MUTED}>Sent at r{row.sent_revision ?? '?'}</span></> : <span className={MUTED}>Unchanged since sent</span>}
    </span>
  );
}

function Row({ entry: { row, due }, zone, phone, state, marked, onMove }) {
  const { who, then } = waitingWords(row, zone);
  const link = { to: caseHref(row.uid, seenRevision(row)), state, 'data-case-open': row.uid, onKeyDown: onMove, onFocus: onMove };
  if (phone) {
    return (
      <li>
        <Link {...link} className={`flex min-h-[44px] flex-col gap-1.5 rounded-xl border border-axal-hairline bg-white px-3.5 py-3 text-axal-ink dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100 ${marked ? 'outline outline-2 outline-offset-2 outline-violet-600 dark:outline-violet-400' : ''} ${FOCUS}`} data-testid={`case-row-${row.uid}`}>
          <span className="flex flex-wrap items-center justify-between gap-2"><b className="text-[13px]">{KIND_WORDS[row.kind]}</b><DueChip due={due} /></span>
          <span className={`break-words ${MUTED}`}>{row.title} · {waitingPhrase(who)}{then ? `, ${then}` : ''}</span>
          <span className="flex flex-wrap gap-1">{row.changed ? <Chip tone="change" glyph="Δ" words={`r${row.revision}, sent at r${row.sent_revision ?? '?'}`} /> : null}<RowChips row={row} zone={zone} phone /></span>
        </Link>
      </li>
    );
  }
  return (
    <li className={`flex flex-col gap-2 border-t border-axal-hairline px-4 py-3 lg:items-center dark:border-gray-700 ${COLS} ${BODY} ${marked ? 'bg-violet-50/60 dark:bg-violet-950/40' : ''}`} data-testid={`case-row-${row.uid}`}>
      <div className="min-w-0 break-words"><b>{KIND_WORDS[row.kind]} · {row.title}</b><p className={MUTED}>{rowLine(row)}</p></div>
      <div className="flex flex-col items-start gap-0.5"><span className="sr-only">Due</span><DueChip due={due} />{due.bucket === 'overdue' || due.bucket === 'today' ? <span className={`font-mono text-[11px] text-axal-muted dark:text-gray-400`}>Due {due.at}</span> : null}</div>
      <div className="min-w-0 break-words"><span className="sr-only">Waiting on </span>{who}{then ? <span className={`block ${MUTED}`}>{then}</span> : null}</div>
      <div><span className="sr-only">Evidence </span><Evidence row={row} /></div>
      <RowChips row={row} zone={zone} />
      <Link {...link} aria-label={`Open ${row.title}`} className={waitsOn(row)?.you && due.bucket === 'overdue' ? PRIMARY : SECONDARY}>Open</Link>
    </li>
  );
}

function Reminders({ list, zone }) {
  const q = list.quiet, next = list.next_reminder;
  return (
    <Notice data-testid="case-reminders">
      Reminders: at most one a day for each case, from the day before it is due. {q ? `None are sent in your quiet hours, ${q.start} to ${q.end}${q.time_zone && q.time_zone !== list.time_zone ? ` (${q.time_zone})` : ''}.` : 'You have no quiet hours set.'} {next && when(next.at, zone) ? `Next: ${next.title}, ${when(next.at, zone)}.` : 'No reminder is scheduled now.'}
    </Notice>
  );
}

export default function CaseList({ view }) {
  const phone = usePhoneWidth();
  const [params, setParams] = useSearchParams();
  const show = showOf(params.get('show'));
  const at = params.get('at');
  const [read, reload, put] = useLoad(load);
  const [newer, setNewer] = useState(null);
  const [missed, setMissed] = useState(false);
  const alive = useAlive();
  const box = useRef(null), head = useRef(null);
  const place = useRef(null);
  const restored = useRef(false);
  const shown = listView(read);
  const list = shown.state === 'value' ? shown.list : null;
  const zone = zoneOf(list?.time_zone);
  const now = list ? zonedClock(list.as_of, zone).ms : 0;
  const rows = list ? list[view] : [];
  const groups = groupRows(filterRows(rows, show, now, zone), now, zone);
  const order = groups.flatMap((g) => g.rows.map((e) => e.row.uid));

  const links = () => (typeof box.current?.querySelectorAll === 'function' ? Array.from(box.current.querySelectorAll('[data-case-open]')) : []);
  const focusRow = (uid) => { const node = links().find((n) => n.getAttribute('data-case-open') === uid); node?.focus?.(); node?.scrollIntoView?.({ block: 'center' }); return Boolean(node); };
  // Back from a case: the same row, once.
  useEffect(() => {
    if (!list || !at || restored.current) return;
    restored.current = true;
    focusRow(at);
  });
  // After Refresh or Try again, the same row again, or the heading when it is no longer listed.
  useEffect(() => {
    if (shown.state === 'loading' || place.current === null) return;
    const uid = place.current; place.current = null;
    if (!(uid && focusRow(uid))) head.current?.focus?.();
  });

  const lastRow = useRef(at);
  const onMove = (e) => {
    lastRow.current = e.currentTarget.getAttribute('data-case-open');
    const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
    if (!step) return;
    const all = links(), to = all[all.indexOf(e.currentTarget) + step];
    if (to) { e.preventDefault(); lastRow.current = to.getAttribute('data-case-open'); to.focus(); }
  };

  // A refresh ends every check that started before it, so an older answer is never put back over a newer list.
  const checking = useRef(false), turn = useRef(0);
  useCheck(async () => {
    if (checking.current) return;
    checking.current = true;
    const at = turn.current;
    let next;
    try { next = listView({ status: 'ok', value: await reviewCasesApi.listReviewCases() }); } catch { next = { state: 'unavailable' }; }
    checking.current = false;
    if (!alive.current || at !== turn.current) return;
    setMissed(next.state !== 'value');
    if (next.state === 'value' && isLater(next.list, list)) setNewer(next.list);
  }, 60_000, Boolean(list));
  const changed = list && newer ? changedCount(list, newer) || Math.abs((newer.access_ended ?? 0) - (list.access_ended ?? 0)) : 0;
  const refresh = () => {
    place.current = lastRow.current ?? ''; turn.current += 1; setMissed(false); setNewer(null);
    if (changed) put({ status: 'ok', value: newer }); else reload();
  };

  const filter = (key) => setParams((p) => {
    const next = new URLSearchParams(p);
    const on = key === null ? [] : show.includes(key) ? show.filter((s) => s !== key) : [...show, key];
    next.delete('at');
    if (on.length) next.set('show', on.join(',')); else next.delete('show');
    return next;
  }, { replace: true });

  const other = view === 'mine' ? 'others' : 'mine';
  const back = list && at ? { here: order.indexOf(at), row: [...rows, ...list[other]].find((r) => r.uid === at) } : null;
  const toggle = (key, words) => <button key={words} type="button" className={`${SECONDARY} shrink-0 ${PRESSED}`} aria-pressed={key === null ? !show.length : show.includes(key)} onClick={() => filter(key)} data-testid={`case-filter-${key ?? 'all'}`}>{words}</button>;

  return (
    <div className="mx-auto flex w-full max-w-[1240px] flex-col gap-3.5 pb-4" data-testid="case-list">
      <div className="flex flex-wrap items-end justify-between gap-x-5 gap-y-3 lg:flex-nowrap">
        <div className="flex min-w-0 flex-col gap-1">
          <h1 ref={head} tabIndex={-1} className={`text-[22px] font-extrabold tracking-tight text-axal-ink dark:text-white ${FOCUS}`}>Inbox</h1>
          <p className={MUTED}>{view === 'mine' ? 'Cases waiting on you, and your decisions that are not confirmed yet.' : 'Every other case you may see.'} Grouped by venture, then by when they are due.{list ? ` Times are in your timezone, ${zone}.` : ''}</p>
        </div>
        <ViewSwitch view={view} count={list ? list.mine.length : null} />
      </div>
      {list && (list.mine.length || list.others.length) ? (
        <div className="flex items-center gap-2 overflow-x-auto pb-1 [scrollbar-width:none]" role="group" aria-label="Show">
          <span className={`${EYEBROW} max-lg:hidden`}>Show</span>{toggle(null, 'All ventures')}{toggle('overdue', 'Overdue only')}{toggle('shortlist', phone ? 'Shortlists' : 'Shortlist reviews')}{toggle('diligence', 'Diligence requests')}
        </div>
      ) : null}
      {shown.state === 'loading' ? <Loading testid="case-list-loading">Loading your cases…</Loading> : null}
      {shown.state === 'unavailable' ? (
        <Notice tone="bad" role="alert" title="Your inbox could not be read." data-testid="case-list-unavailable" actions={<button type="button" className={SECONDARY} onClick={refresh}><span aria-hidden="true">↻&nbsp;</span>Try again</button>}>That is not a sign that nothing is waiting.</Notice>
      ) : null}
      {list ? (
        <>
          {changed || missed ? (
            <Notice tone="change" role="status" title={`This list is from ${zonedClock(list.as_of, zone).time}.`} data-testid="case-list-stale" actions={<button type="button" className={SECONDARY} onClick={refresh}>Refresh the list</button>}>
              {changed ? `${casesWords(changed)} changed since then. Refreshing keeps your place.` : 'It could not be checked since then.'}
            </Notice>
          ) : null}
          {back?.row ? (
            <p role="status" data-testid="case-back">
              {back.here >= 0 ? <Chip tone="change" glyph="↺" words={<>Back at {back.row.title}<span className="sr-only">, {back.here + 1} of {order.length}</span></>} />
                : <span className={BODY}>{back.row.title} is under <Link className={LINK} to={listHref(rows.includes(back.row) ? view : other, at)}>{(rows.includes(back.row) ? view : other) === 'mine' ? 'Waiting on me' : 'Assigned to others'}</Link>{rows.includes(back.row) ? ', hidden by your filters' : ' now'}.</span>}
            </p>
          ) : null}
          {!rows.length ? (
            <section className={`${CARD} items-start`} data-testid="case-list-empty">
              <p className={BODY}><b><span aria-hidden="true">∅ </span>{view === 'mine' ? 'Nothing is waiting on you.' : 'No other cases.'}</b></p>
              <p className={MUTED}>{view === 'mine' ? 'When someone sends you a shortlist or a diligence request to review, it appears here with its due time.' : 'Cases you sent or decided appear here once they wait on someone else.'}</p>
              <Link className={SECONDARY} to={listHref(other)}>{view === 'mine' ? 'See cases assigned to others' : 'See cases waiting on you'}</Link>
            </section>
          ) : !groups.length ? <section className={`${CARD} items-start`} data-testid="case-list-filtered"><p className={BODY}>No case matches these filters.</p><button type="button" className={SECONDARY} onClick={() => filter(null)}>Show all</button></section> : null}
          <div ref={box} className="flex flex-col gap-3.5">
            {groups.map((g, n) => (
              <section key={g.key} aria-labelledby={`case-group-${n}`} className={phone ? 'flex flex-col gap-2.5' : 'overflow-hidden rounded-xl border border-axal-hairline bg-white dark:border-gray-700 dark:bg-gray-900'}>
                {phone ? <h2 id={`case-group-${n}`} className={`break-words ${EYEBROW}`}>{g.name} · {groupWords(g)}</h2> : (
                  <header className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
                    <h2 id={`case-group-${n}`} className="flex min-w-0 flex-wrap items-center gap-2 break-words text-[14px] font-extrabold text-axal-ink dark:text-white">{g.name}{HEADS.map(([b, look, words]) => (g.counts[b] ? <Chip key={b} {...look} words={`${words} · ${g.counts[b]}`} /> : null))}</h2>
                    <span className="font-mono text-[11px] text-axal-muted dark:text-gray-400">{casesWords(g.rows.length)}</span>
                  </header>
                )}
                {!phone && n === 0 ? <div aria-hidden="true" className={`hidden bg-axal-ground px-4 py-2 text-[11px] font-bold text-axal-muted dark:bg-gray-950 dark:text-gray-400 ${COLS}`}><span>Case</span><span>Due</span><span>Waiting on</span><span>Evidence</span><span>Delivered · Read · Decided · Effect</span><span /></div> : null}
                <ul className={phone ? 'flex flex-col gap-2.5' : ''}>
                  {g.rows.map((entry) => <Row key={entry.row.uid} entry={entry} zone={zone} phone={phone} state={{ from: view, show }} marked={entry.row.uid === at} onMove={onMove} />)}
                </ul>
              </section>
            ))}
          </div>
          {list.access_ended > 0 ? (
            <section className={`${CARD} items-start`} data-testid="case-access-ended">
              <Chip tone="gone" glyph="⊘" words="No access" />
              <p className={BODY}><b>You no longer have access to {casesWords(list.access_ended)}.</b></p>
              <p className={MUTED}>{list.access_ended === 1 ? 'It is hidden and its notification offers' : 'They are hidden and their notifications offer'} no actions. Ask the person who sent {list.access_ended === 1 ? 'it' : 'them'} if you should still review {list.access_ended === 1 ? 'it' : 'them'}.</p>
            </section>
          ) : null}
          <Reminders list={list} zone={zone} />
          {rows.length ? <p className={`${MUTED} max-lg:text-center`}>End of this view · {casesWords(order.length)}{order.length === rows.length ? '' : ` of ${rows.length}`}. Each diligence request opens its own case.</p> : null}
        </>
      ) : null}
    </div>
  );
}
