// D10645 part 3 (#10645), boards EVD-01 and EVD-06: "Decide before you commit" on Upcoming, and what a past event left
// to finish on Past. Briefs are the member's own; the rules and words are in eventBriefModel.js.
import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { Unreadable, actionGhost, actionPrimary } from '../../ui';
import { CARD } from './MyEventsCard';
import { dateBlock } from './myEventsModel';
import { FIELD, HELD, INK, KindTag, LINK, Labelled, MUTED, OnlyYou, SaveDialog, StateChip, VenturesUnread, useOwn } from './EventBriefParts';
import { briefHref, briefRows, clockWords, dateChip, dayWords, decisionChip, newBriefHref, pastBriefs, reminderHold, viewHref, whenWords, withoutBrief } from './eventBriefModel';

function Tile({ brief }) {
  const d = dateBlock({ starts_at: brief.date?.starts_at, timezone: brief.date?.timezone });
  return (
    <div className={`flex w-[58px] shrink-0 flex-col items-center rounded-[10px] border py-1.5 font-mono ${d ? 'border-axal-hairline dark:border-gray-700' : 'border-dotted border-amber-700 text-amber-900 dark:text-amber-300'}`}>
      {d ? <><span className="text-[10px] font-bold text-axal-violet dark:text-violet-300">{d.month}</span><span className={`text-[20px] font-extrabold leading-none ${INK}`}>{d.day}</span><span className={`text-[10px] ${MUTED}`}>{d.weekday}</span></>
        : <><span className="text-[10px] font-bold">DATE</span><span className="text-[20px] font-extrabold leading-none" aria-hidden="true">?</span><span className="sr-only">not known</span></>}
    </div>
  );
}

function BriefRow({ brief }) {
  const hold = reminderHold(brief), decided = decisionChip(brief), started = !!brief.questions?.length;
  const waits = brief.date?.state === 'unconfirmed';
  return (
    <li className="flex flex-wrap items-center gap-3.5 border-t border-axal-hairline py-3.5 dark:border-gray-800" data-testid="event-brief-row" data-state={brief.date?.state}>
      <Tile brief={brief} />
      <div className="flex min-w-0 flex-1 basis-[220px] flex-col gap-1">
        <h3 className={`m-0 text-[14.5px] font-extrabold ${INK}`}>{brief.title}</h3>
        <span className={`font-mono text-[12px] ${INK}`}>{whenWords(brief)}{brief.place ? ` · ${brief.place}` : ''}</span>
        <span className="flex flex-wrap items-center gap-1.5"><StateChip {...dateChip(brief)} testId="event-brief-date" />{waits && !brief.decision ? null : <StateChip {...decided} testId="event-brief-decision" />}</span>
        {hold ? <span className={`text-[12.5px] ${MUTED}`}>{hold}</span> : null}
        {brief.decision?.choice === 'decline' && brief.alternative ? <span className={`text-[12.5px] ${MUTED}`}>Alternative: {brief.alternative}</span> : null}
      </div>
      <span className="flex flex-wrap gap-2">
        <Link className={brief.decision || waits ? actionGhost : actionPrimary} to={briefHref(brief.uid)} data-testid="event-brief-open" aria-label={`${brief.decision ? 'Open brief' : started && !waits ? 'Compare options' : 'Draft a brief'}: ${brief.title}`}>{brief.decision ? 'Open brief' : started && !waits ? 'Compare options' : 'Draft a brief'}</Link>
        {brief.decision && brief.decision.choice !== 'decline' ? <Link className={actionGhost} to={viewHref(brief.uid)}>Field notes</Link> : null}
        {waits ? <button type="button" className={HELD} aria-disabled="true" title={hold}>Set reminders</button> : null}
      </span>
    </li>
  );
}

export function DecideCard({ read, tickets = [], now = Date.now() }) {
  const rows = briefRows(read.data?.briefs, now), bare = read.status === 'ready' ? withoutBrief(tickets, read.data?.briefs) : [];
  return (
    <section className={`${CARD} p-4`} data-testid="event-decide-card" aria-labelledby="event-decide-h">
      <div className="flex flex-wrap items-center gap-2.5"><h2 id="event-decide-h" className={`m-0 text-[15px] font-extrabold ${INK}`}>Decide before you commit</h2><OnlyYou label="Only you see these briefs" /></div>
      <p className={`m-0 my-2 text-[13px] ${MUTED}`}>Host, attend in person, attend remotely or decline, judged by a question the event can resolve. Briefs are private and never part of a public listing.</p>
      {read.status === 'loading' ? <p className={`m-0 text-[13px] ${MUTED}`} role="status">Loading decision briefs…</p>
        : read.status === 'error' ? <Unreadable what="Your decision briefs" claim="That is not the same as having none." onRetry={read.reload} />
          : rows.length ? <ul className="m-0 list-none p-0">{rows.map((b) => <BriefRow key={b.uid} brief={b} />)}</ul>
            : <p className={`m-0 border-t border-axal-hairline py-3 text-[13px] dark:border-gray-800 ${MUTED}`} data-testid="event-decide-none">No briefs yet. Add one for an event you are weighing up.</p>}
      {bare.length ? (
        <ul className="m-0 flex list-none flex-col gap-1 border-t border-axal-hairline p-0 pt-2.5 text-[12.5px] dark:border-gray-800" data-testid="event-decide-bare">
          {bare.map((t) => <li key={t.id} className={MUTED}><b className={INK}>{t.title || 'Not recorded'}</b>: you hold a place, with no brief. <Link className={LINK} to={newBriefHref(t.id)} aria-label={`Add a brief for ${t.title || 'this event'}`}>Add one</Link></li>)}
        </ul>
      ) : null}
      <p className="m-0 mt-3"><Link className={actionGhost} to={newBriefHref()} data-testid="event-brief-new">Brief an event elsewhere</Link></p>
      <details className={`mt-3 text-[13px] ${MUTED}`}>
        <summary className={`cursor-pointer font-bold ${INK}`}>From decision to 30-day review</summary>
        <ol className="mb-0 mt-2 flex flex-col gap-1.5 pl-5">
          <li><b className={INK}>Decide</b> against one primary question, up to two more, full cost and time, and an alternative.</li>
          <li><b className={INK}>Capture field notes</b> on the day. Each note is private by default.</li>
          <li><b className={INK}>Follow up</b> only with an owner, a purpose and a permitted use. A badge scan is not permission.</li>
          <li><b className={INK}>Review after 30 days:</b> research answers and commercial outcomes, each judged on its own.</li>
        </ol>
      </details>
    </section>
  );
}

const ENDS = [{ key: 'outcome', label: 'It led to an outcome' }, { key: 'no_outcome', label: 'It was held, with no outcome' }, { key: 'missed', label: 'They did not come, or it was missed' }];
/** How a follow-up ended. Only a confirmed outcome says what happened. */
export function EndDialog({ follow, api, onClose, onDone }) {
  const [status, setStatus] = useState('');
  const [outcome, setOutcome] = useState('');
  const hold = !status ? 'Say how it ended.' : status === 'outcome' && !outcome.trim() ? 'Say what happened.' : null;
  return (
    <SaveDialog title={`How did it end? ${follow.organisation}`} sub="This is recorded once and is not changed later." action="Record result" hold={hold} onClose={onClose} testId="event-followup-end"
      onSave={async () => { await api.closeFollowup(follow.uid, { status, ...(status === 'outcome' ? { outcome: outcome.trim() } : {}) }); onDone(`Result recorded for ${follow.organisation}.`); }}>
      <fieldset className="m-0 flex flex-col gap-1 border-0 p-0">
        <legend className={`mb-1 p-0 text-[12.5px] font-bold ${INK}`}>Result</legend>
        {ENDS.map((o) => <label key={o.key} className={`flex items-center gap-2 text-[13px] ${INK}`}><input type="radio" name="event-end" value={o.key} checked={status === o.key} onChange={() => setStatus(o.key)} />{o.label}</label>)}
      </fieldset>
      {status === 'outcome' ? <Labelled label="What happened?">{(id) => <textarea id={id} rows={3} maxLength={500} value={outcome} onChange={(e) => setOutcome(e.target.value)} className={FIELD} data-testid="event-followup-outcome" />}</Labelled> : null}
      {status === 'missed' ? <p className={`m-0 text-[12.5px] ${MUTED}`}>A missed meeting is listed and does not count as eligible in the 30-day review.</p> : null}
    </SaveDialog>
  );
}

/** What a member's team put in front of them: notes shared with a venture, and follow-ups they were given. */
function FromTheTeam({ api, ventures, venturesRead, onDone }) {
  const [venture, setVenture] = useState('');
  const [ending, setEnding] = useState(null);
  const given = useOwn(() => api.followups(), 'given');
  const picked = venture || String(ventures[0]?.id ?? '');
  const shared = useOwn(() => (picked ? api.shared(Number(picked)) : { notes: [] }), picked);
  const mine = given.data?.followups ?? [], notes = (shared.data?.notes ?? []).filter((n) => !n.mine);
  return (
    <>
      {given.status === 'error' ? <div className={`${CARD} p-4`}><Unreadable what="Follow-ups given to you" claim="That is not the same as having none." onRetry={given.reload} /></div> : mine.length ? (
        <section className={`${CARD} p-4`} data-testid="event-given">
          <h2 className={`m-0 text-[15px] font-extrabold ${INK}`}>Follow-ups given to you</h2>
          <ul className="m-0 list-none p-0">{mine.map((f) => (
            <li key={f.uid} className="mt-2.5 flex flex-wrap items-center justify-between gap-2 border-t border-axal-hairline pt-2.5 dark:border-gray-800">
              <span className="flex min-w-0 flex-col gap-0.5 text-[13px]"><b className={INK}>{f.organisation}</b><span className={INK}>{f.purpose}</span><span className={`text-[12px] ${MUTED}`}>Permitted: {f.permitted_use} · due {dayWords(f.due_at, f.timezone)}</span></span>
              {f.status === 'open' ? <button type="button" className={actionGhost} onClick={() => setEnding(f)}>Record result</button> : <span className={`text-[12px] ${MUTED}`}>Ended {dayWords(f.closed_at)}</span>}
            </li>
          ))}</ul>
        </section>
      ) : null}
      {venturesRead?.status === 'error' ? <div className={`${CARD} p-4`}><VenturesUnread read={venturesRead} /></div> : ventures.length ? (
        <section className={`${CARD} p-4`} data-testid="event-shared">
          <div className="flex flex-wrap items-center justify-between gap-2"><h2 className={`m-0 text-[15px] font-extrabold ${INK}`}>Field notes your team shared</h2>
            {ventures.length > 1 ? <select aria-label="Venture" value={picked} onChange={(e) => setVenture(e.target.value)} className={`${FIELD} !w-auto`}>{ventures.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}</select> : null}</div>
          {shared.status === 'loading' ? <p className={`m-0 mt-2 text-[13px] ${MUTED}`}>Reading…</p> : shared.status === 'error' ? <Unreadable what="Shared field notes" claim="That is not the same as none being shared." onRetry={shared.reload} />
            : notes.length ? <ul className="m-0 list-none p-0">{notes.map((n) => (
              <li key={n.uid} className="mt-2.5 flex flex-col gap-1 border-t border-axal-hairline pt-2.5 text-[13px] dark:border-gray-800" data-testid="event-shared-note">
                <span className="flex flex-wrap items-center gap-2"><KindTag kind={n.kind} /><span className={`font-mono text-[12px] ${MUTED}`}>{dayWords(n.happened_at, n.timezone)} {clockWords(n.happened_at, n.timezone)} · {n.author || 'Name not recorded'}{n.organisation ? ` · ${n.organisation}` : ''}</span></span>
                {n.body ? <span className={INK}>{n.body}</span> : null}
                {n.permission ? <span className={`text-[12.5px] ${MUTED}`}>Permitted: {n.permission.how} · for {n.permission.for}</span> : null}
              </li>
            ))}</ul> : <p className={`m-0 mt-2 text-[13px] ${MUTED}`}>Nobody on this team is sharing a note now. A note leaves this list when its author stops sharing it.</p>}
        </section>
      ) : null}
      {ending ? <EndDialog follow={ending} api={api} onClose={() => setEnding(null)} onDone={(line) => { setEnding(null); given.reload(); onDone(line); }} /> : null}
    </>
  );
}

export function PastBriefs({ read, api, ventures = [], venturesRead = null, now = Date.now(), onDone }) {
  const rows = pastBriefs(read.data?.briefs, now);
  return (
    <div className="mb-3.5 flex flex-col gap-3.5" data-testid="event-past-briefs">
      {read.status === 'error' ? <div className={`${CARD} p-4`}><Unreadable what="Your decision briefs" claim="That is not the same as having none." onRetry={read.reload} /></div> : rows.length ? (
        <section className={`${CARD} p-4`}>
          <div className="flex flex-wrap items-center gap-2.5"><h2 className={`m-0 text-[15px] font-extrabold ${INK}`}>After the event</h2><OnlyYou /></div>
          <ul className="m-0 list-none p-0">{rows.map((b) => (
            <li key={b.uid} className="mt-2.5 flex flex-wrap items-center justify-between gap-2 border-t border-axal-hairline pt-2.5 dark:border-gray-800" data-testid="event-past-brief">
              <span className="flex min-w-0 flex-col gap-1"><b className={`text-[13.5px] ${INK}`}>{b.title}</b><span className={`font-mono text-[12px] ${MUTED}`}>{whenWords(b)}</span><StateChip {...decisionChip(b)} /></span>
              <span className="flex flex-wrap gap-2 text-[12.5px]"><Link className={LINK} to={viewHref(b.uid)}>Field notes</Link><Link className={LINK} to={viewHref(b.uid, 'followups')}>Follow-ups</Link><Link className={LINK} to={viewHref(b.uid, 'review')}>30-day review</Link></span>
            </li>
          ))}</ul>
        </section>
      ) : null}
      <FromTheTeam api={api} ventures={ventures} venturesRead={venturesRead} onDone={onDone} />
    </div>
  );
}
