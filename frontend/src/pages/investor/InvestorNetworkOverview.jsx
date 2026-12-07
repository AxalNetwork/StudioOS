/**
 * D6257-p2 (#6257) — the investor Network Overview, built to the D6256 canvas:
 * NW12 (four figures that each link to their records, the asks line, ties
 * needing attention, reminders with Done), NW12.1 (the empty book: Add person
 * writes the book you keep, owner answer Q2 A; Import contacts is NW2.3),
 * NW12.3 (phone: the figures as a 2-by-2 grid) and NW12.4 (dark, on the
 * page's tokens). NW6's support-session banner is drawn here too, because the
 * Overview is where a support session lands.
 *
 * It owns no read. The workspace reads the book, the reminders, the matches
 * and the quota once and hands them down, so the Overview and the sections
 * below it can never disagree about a count.
 */
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../../lib/api';
import { shortDate } from '../../lib/networkBook';
import { quotaLine } from '../../lib/investorIntroRequest';
import { Unreadable } from '../../ui';
import {
  IMPORT_UNAVAILABLE, SUPPORT_WRITES_OFF, attentionTies, bookIsEmpty, figureNote, figureValue, nextQuarter, overviewFigures, upcomingReminders, dueReminders,
} from './investorNetworkOverviewModel';

const ATTENTION_PREVIEW = 4;
const UPCOMING_PREVIEW = 2;

/** The asks line: "2 of 3 asks left this quarter (Q4 2026)", or why there is no number. */
export function AsksLine({ quota, onRetry }) {
  if (!quota) return null;
  if (quota?.status === 'ready' && quota.value) {
    const q = quota.value;
    const next = q.remaining === 0 ? nextQuarter(q.quarter) : null;
    return (
      <div className="inw-ov-line" data-testid="overview-asks-line">
        <span>{quotaLine(q)}{q.quarter ? ` (${q.quarter})` : ''} · an ask names a founder or a startup on Axal</span>
        <span className="inw-ov-acts">
          {next ? <span className="inw-footnote" data-testid="overview-asks-next">{next.label} starts {next.starts}</span> : null}
          {q.remaining === 0 ? <Link to="/pricing" data-testid="overview-asks-tiers">Compare tiers →</Link> : null}
          <Link to="/network/introductions" data-testid="overview-asks-link">Your asks →</Link>
        </span>
      </div>
    );
  }
  if (quota?.status === 'unreadable') {
    return (
      <div className="inw-ov-line inw-ov-bad" role="status" data-testid="overview-asks-unreadable">
        <span>Asks this quarter could not be read. Ask Axal is off until they can; team requests still work.</span>
        {onRetry ? <button type="button" onClick={onRetry} data-testid="overview-asks-retry">Try again</button> : null}
      </div>
    );
  }
  return <div className="inw-ov-line" role="status" aria-busy="true" data-testid="overview-asks-loading"><span>Reading your asks left this quarter…</span></div>;
}

/** NW12.1's Add person: a contact you keep, written to the partner book. Nobody is contacted. */
function AddPerson({ writesOff, onAdded }) {
  const [open, setOpen] = useState(false);
  const [fields, setFields] = useState({ name: '', email: '', role_title: '', organization: '' });
  const [state, setState] = useState({ status: 'idle', error: '' });
  const set = (key) => (e) => setFields((f) => ({ ...f, [key]: e.target.value }));
  const submit = async (e) => {
    e?.preventDefault?.();
    const name = fields.name.trim();
    if (!name) { setState({ status: 'idle', error: 'A name is needed. Nothing was added.' }); return; }
    setState({ status: 'saving', error: '' });
    try {
      await api.partnerBookAdd({
        name,
        email: fields.email.trim() || null,
        role_title: fields.role_title.trim() || null,
        organization: fields.organization.trim() || null,
      });
      setState({ status: 'saved', error: '' });
      setFields({ name: '', email: '', role_title: '', organization: '' });
      setOpen(false);
      onAdded?.();
    } catch (err) {
      setState({ status: 'idle', error: err?.data?.message || err?.message || 'That person could not be added. Nothing was saved.' });
    }
  };
  return (
    <>
      <div className="inw-ov-acts">
        <button type="button" className="inw-ov-primary" disabled={writesOff} aria-describedby={writesOff ? 'overview-writes-off' : undefined}
          onClick={() => { setOpen((v) => !v); setState({ status: 'idle', error: '' }); }} data-testid="overview-add-person">Add person</button>
        <button type="button" disabled aria-describedby="overview-import-reason" data-testid="overview-import-contacts">Import contacts</button>
      </div>
      <p className="inw-footnote" id="overview-import-reason" data-testid="overview-import-reason">{IMPORT_UNAVAILABLE}</p>
      {open && !writesOff ? (
        <form className="inw-ov-form" onSubmit={submit} data-testid="overview-add-person-form">
          <label>Name<input value={fields.name} maxLength={200} onChange={set('name')} data-testid="overview-add-name" /></label>
          <label>Email (optional)<input value={fields.email} maxLength={200} onChange={set('email')} data-testid="overview-add-email" /></label>
          <label>Title (optional)<input value={fields.role_title} maxLength={120} onChange={set('role_title')} /></label>
          <label>Organization (optional)<input value={fields.organization} maxLength={200} onChange={set('organization')} /></label>
          <div className="inw-ov-acts">
            <button type="submit" className="inw-ov-primary" disabled={state.status === 'saving'} data-testid="overview-add-save">{state.status === 'saving' ? 'Adding…' : 'Add to your book'}</button>
            <button type="button" onClick={() => setOpen(false)}>Cancel</button>
          </div>
        </form>
      ) : null}
      {state.error ? <p className="inw-ov-error" role="alert" data-testid="overview-add-error">{state.error}</p> : null}
      {state.status === 'saved' ? <p className="inw-footnote" role="status" data-testid="overview-add-saved">Added to the book you keep. They were not contacted.</p> : null}
    </>
  );
}

export default function InvestorNetworkOverview({
  relationships, relationshipsError = '', reminders, remindersError = '', propositions, introductionsError = '',
  quota, onQuotaRetry, onRetry, onReminderDone, personName, supportSession = null, now = Date.now(), timeZone = 'UTC',
}) {
  const writesOff = Boolean(supportSession);
  const figures = overviewFigures({ relationships, relationshipsError, reminders, remindersError, propositions, introductionsError, now, timeZone });
  const attention = relationshipsError ? null : attentionTies(relationships, remindersError ? null : reminders, { now, timeZone });
  const remindersRead = remindersError ? 'unreadable' : Array.isArray(reminders) ? 'ready' : 'loading';
  const due = remindersRead === 'ready' ? dueReminders(reminders, now, timeZone) : [];
  const upcoming = remindersRead === 'ready' ? upcomingReminders(reminders, now, timeZone) : [];
  const empty = bookIsEmpty(relationships, relationshipsError);
  const tieName = (r) => {
    const tie = (relationships || []).find((row) => Number(row.id) === Number(r.relationship_id));
    return tie ? personName(tie) : ([r.a_name, r.b_name].filter(Boolean).join(' · ') || 'Tie not recorded');
  };

  return (
    <div className="inw-ov" data-testid="investor-network-overview">
      {writesOff ? (
        <div className="inw-alert inw-ov-support" role="status" data-testid="overview-support-session">
          <span><b>Support session</b>{supportSession?.actorName ? ` · ${supportSession.actorName} (HQ) is viewing this account` : ''}. <span id="overview-writes-off">{SUPPORT_WRITES_OFF}</span> From your team and Who knows them are refused by the server in this session.</span>
        </div>
      ) : null}

      {empty ? (
        <section className="inw-card inw-ov-start" aria-labelledby="overview-start" data-testid="overview-empty">
          <span className="inw-eyebrow">Start here</span>
          <h2 id="overview-start">Your book is empty</h2>
          <p>Add the people you already know. They are not contacted. A tie on Axal appears here once the other person accepts it; until then nothing about it counts.</p>
          <AddPerson writesOff={writesOff} onAdded={onRetry} />
          <p className="inw-footnote">Add person writes a contact you keep: name, email, title and organization as text. Matches, credits and asks below do not depend on your book.</p>
        </section>
      ) : null}

      <section className="inw-ov-figures" aria-label="Network figures" data-testid="overview-figures">
        {figures.map((f) => (
          <Link key={f.key} to={f.href} className={`inw-ov-fig${f.attention && f.state === 'ready' && f.value > 0 ? ' att' : ''}${f.state === 'unreadable' ? ' bad' : ''}`}
            aria-busy={f.state === 'loading' ? 'true' : undefined} data-testid={`overview-figure-${f.key}`}>
            <span className="inw-eyebrow">{f.eye}</span>
            <span className="inw-ov-value" data-testid={`overview-figure-${f.key}-value`}>{figureValue(f)}</span>
            <span className="inw-ov-sub">{figureNote(f)}</span>
          </Link>
        ))}
      </section>

      <AsksLine quota={quota} onRetry={onQuotaRetry} />

      {!empty ? (
        <div className="inw-ov-grid">
          <section className="inw-card" aria-labelledby="overview-attention" data-testid="overview-attention">
            <div className="inw-section-head"><h2 id="overview-attention">Ties needing attention</h2>
              <span>{attention === null ? (relationshipsError ? 'Source unavailable' : 'Loading records') : `${attention.length} · going cold or a reminder due`}</span></div>
            {relationshipsError ? <Unreadable what="Your ties" claim="This is not a claim that none need attention." onRetry={onRetry} />
              : attention === null ? <p className="inw-footnote" role="status" aria-busy="true" data-testid="overview-attention-loading">Loading ties…</p>
                : attention.length === 0 ? <div className="inw-empty" data-testid="overview-attention-empty">No tie is going cold and no reminder is due.</div>
                  : (
                    <ul className="inw-ov-list">
                      {attention.slice(0, ATTENTION_PREVIEW).map(({ row, cold, reminder }) => (
                        <li key={row.id} data-testid={`overview-attention-${row.id}`}>
                          <div><b>{personName(row)}</b>
                            <small>{row.last_interaction_at ? `Last touch ${shortDate(row.last_interaction_at)}` : 'Last touch: Not recorded'}{reminder ? ` · Reminder “${reminder.note || 'Re-surface this tie'}” due ${shortDate(reminder.remind_at) || reminder.remind_at}` : ''}</small></div>
                          <span className="inw-ov-acts">
                            {cold ? <i className="inw-state inw-cold">Going cold</i> : null}
                            {reminder ? <i className="inw-state">Reminder due</i> : null}
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
            {remindersError && !relationshipsError ? <p className="inw-footnote" data-testid="overview-attention-reminders-unread">Reminders could not be read, so only going-cold ties are listed.</p> : null}
            <p className="inw-footnote">Going cold means the last logged touch is more than 60 days old. A tie with no touch logged reads Not recorded, not cold. No strength score is recorded, so none is shown.</p>
            {attention && attention.length > 0 ? <Link to="/network/relationships" className="inw-ov-more" data-testid="overview-attention-all">All {attention.length} in Relationships →</Link> : null}
          </section>

          <section className="inw-card" aria-labelledby="overview-reminders" data-testid="overview-reminders">
            <div className="inw-section-head"><h2 id="overview-reminders">Reminders</h2>
              <span>{remindersRead === 'ready' ? `${due.length} due · ${upcoming.length} upcoming` : remindersRead === 'unreadable' ? 'Source unavailable' : 'Loading records'}</span></div>
            {remindersRead === 'unreadable' ? <div data-testid="overview-reminders-unreadable"><Unreadable what="Reminders" claim="This is not zero. Ties, touches and notes still work." onRetry={onRetry} /></div>
              : remindersRead === 'loading' ? <p className="inw-footnote" role="status" aria-busy="true" data-testid="overview-reminders-loading">Loading reminders…</p>
                : (
                  <>
                    <h3 className="inw-ov-group">Due today or earlier · {due.length}</h3>
                    {due.length === 0 ? <p className="inw-footnote" data-testid="overview-reminders-none-due">No reminder is due.</p> : (
                      <ul className="inw-ov-list" data-testid="overview-reminders-due">
                        {due.map((r) => (
                          <li key={r.uid}><div><b>{r.note || 'Re-surface this tie'}</b><small>{tieName(r)} · due {shortDate(r.remind_at) || r.remind_at}</small></div>
                            <button type="button" disabled={writesOff} onClick={() => onReminderDone?.(r.uid)} data-testid={`overview-reminder-done-${r.uid}`}>Done</button></li>
                        ))}
                      </ul>
                    )}
                    <h3 className="inw-ov-group">Upcoming · {upcoming.length}</h3>
                    {upcoming.length === 0 ? <p className="inw-footnote">No upcoming reminder.</p> : (
                      <ul className="inw-ov-list" data-testid="overview-reminders-upcoming">
                        {upcoming.slice(0, UPCOMING_PREVIEW).map((r) => (
                          <li key={r.uid}><div><b>{r.note || 'Re-surface this tie'}</b><small>{tieName(r)} · due {shortDate(r.remind_at) || r.remind_at}</small></div>
                            <button type="button" disabled={writesOff} onClick={() => onReminderDone?.(r.uid)} data-testid={`overview-reminder-done-${r.uid}`}>Done</button></li>
                        ))}
                      </ul>
                    )}
                    <p className="inw-footnote">Reminders are yours; set one on a tie with Remind me.</p>
                  </>
                )}
          </section>
        </div>
      ) : null}
    </div>
  );
}
