/**
 * D8989 part 2 (#8989, canvas `Wellness Member Home Facilitator Sessions`, WFS-01 to WFS-06, WFS-09, WFS-10): a
 * facilitator's group sessions, on the Group sessions tab of My practice.
 *
 *   FacilitatorGroupSessionsPage `/wellbeing/practice/group-sessions`: Upcoming · Past · Cancelled with counts, seats
 *                                reserved out of capacity, each row's cut-off and state, the confidentiality line, the
 *                                rules the Worker enforces, and Schedule a session (Prepare → Review → Scheduled)
 *   FacilitatorGroupSessionPage  `/wellbeing/practice/group-sessions/:uid`: who reserved (name, email, reserved at),
 *                                the details members read, Cancel session… (Scope → Review → Result) and Schedule a
 *                                similar session
 *
 * Reads `wellbeingGroupSessionsApi.mySessions()` and writes through `schedule()` and `cancelSession()`. Only the
 * facilitator and HQ see who reserved; members see a count. Releases, attendance and when a session was created are
 * not returned, so they are never drawn. HQ does not schedule for a facilitator, and a session is not edited (owner's
 * answers Q2 A and Q3 A on #8989).
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { AlertTriangle, CheckCircle2, Lock, Plus } from 'lucide-react';
import { api } from '../../lib/api';
import { wellbeingGroupSessionsApi } from '../../lib/api/wellbeingGroupSessions';
import { Card, Skeleton, Unreadable, usePhoneWidth } from '../../ui';
import { BTN, FIELD, CardHead, NotRecorded, PageHeader } from './WellbeingParts';
import { deviceTimezone } from './reflectionsModel';
import { PracticeTabs } from './PracticeTabs';
import {
  DEFAULT_LIMITS, REASON_MAX, TABS, canCancel, cancelRefusal, cancelledByLine, checkForm, cutoffLine,
  emptyForm, membersWord, noticeText, pageState, reservedOf, scheduleRefusal, seatLine, seatSquares, seatTotals,
  similarForm, splitSessions, stateOf, whenLine,
} from './facilitatorSessionsModel';

const LEARNS = 'Your name and email, so they can let you in. Nothing from your reflections, choices or other bookings.';
const OK = 'rounded-axal-sm border border-emerald-200 bg-emerald-50 px-3 py-2 text-[13px] text-emerald-900 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-200';
const ALERT = 'rounded-axal-sm border border-red-200 bg-red-50 px-3 py-2 text-[13px] text-red-900 dark:border-red-900 dark:bg-red-950/40 dark:text-red-200';
const WARN = 'rounded-axal-sm border border-amber-200 bg-amber-50 px-3 py-2 text-[13px] text-amber-900 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200';
const STICKY = 'sticky bottom-0 z-10 -mx-4 flex gap-2 border-t border-axal-hairline bg-white/95 px-4 py-2 backdrop-blur dark:border-gray-800 dark:bg-gray-950/95';
const TAP = 'min-h-[44px]';

/** The confidentiality line every view of attendees carries. */
function Confidential({ who = 'Only you and Axal HQ see who reserved.' }) {
  return (
    <p className="flex items-start gap-2 rounded-axal-sm border border-axal-hairline bg-stone-50 px-3 py-2 text-[12.5px] text-axal-muted dark:border-gray-800 dark:bg-gray-900 dark:text-gray-400" data-testid="group-confidential">
      <Lock size={14} className="mt-0.5 shrink-0" aria-hidden="true" />
      <span><strong className="text-axal-ink dark:text-gray-100">Confidential.</strong> {who} Members see a seat count, never a name. Eadwyn reads counts only.</span>
    </p>
  );
}

/** The state as a glyph and a word, never colour alone. */
export function StateWord({ session }) {
  const st = stateOf(session);
  if (!st) return <NotRecorded reason="This state isn’t one the page knows." />;
  const tone = {
    open: 'text-emerald-800 dark:text-emerald-300',
    full: 'text-axal-ink dark:text-gray-100',
    alert: 'text-amber-800 dark:text-amber-300',
    quiet: 'text-axal-muted dark:text-gray-400',
    cancelled: 'text-red-700 dark:text-red-300',
  }[st.tone];
  return <span className={`whitespace-nowrap text-[12.5px] font-semibold ${tone}`} data-testid="group-state"><span aria-hidden="true">{st.glyph}</span> {st.word}</span>;
}

function SeatSquares({ session }) {
  const squares = seatSquares(session);
  if (!squares) return null;
  return (
    <span className="mr-2 inline-flex gap-0.5 align-middle" aria-hidden="true">
      {squares.map((on, i) => (
        <span key={i} className={`h-2 w-2 rounded-[2px] ${on ? 'bg-axal-violet' : 'border border-axal-hairline bg-white dark:border-gray-700 dark:bg-gray-900'}`} />
      ))}
    </span>
  );
}

/** The rules the Worker enforces, from the limits the read returns. */
function Rules({ options }) {
  const L = options?.limits || DEFAULT_LIMITS;
  const kinds = (options?.support_types || []).map((k) => k.label);
  return (
    <Card padding="lg" data-testid="group-rules">
      <CardHead title="How group sessions work" />
      <ul className="list-disc space-y-1 pl-5 text-[13px] text-axal-muted dark:text-gray-400">
        <li>Free only. A price, refunds and a wait-list wait on the owner.</li>
        <li>{L.capacity[0]} to {L.capacity[1]} seats. Seats never oversell: of two members after the last seat, exactly one gets it.</li>
        <li>Starts at least {L.leadMinutes} minutes and at most {L.horizonDays} days from now; {L.duration[0]} to {L.duration[1]} minutes long.</li>
        <li>Members may release a seat until the cut-off you set ({L.cancellationHours[0]} to {L.cancellationHours[1]} hours, 24 by default).</li>
        <li>Only kinds of support your profile lists: {kinds.length ? kinds.join(', ') : <NotRecorded reason="Your profile lists none a group session can give." />}.</li>
        <li>A session can’t be edited. To change it, cancel it with a reason and schedule a new one.</li>
      </ul>
    </Card>
  );
}

/** Read mySessions(): ready, missing (no expert profile) or unreadable. */
function useMySessions() {
  const [read, setRead] = useState({ status: 'loading', value: null });
  const load = useCallback(async () => {
    setRead((r) => ({ status: r.value ? r.status : 'loading', value: r.value }));
    try {
      const value = await wellbeingGroupSessionsApi.mySessions();
      setRead(value && Array.isArray(value.sessions) ? { status: 'ready', value } : { status: 'unreadable', value: null });
    } catch (e) {
      const code = e?.data?.error || e?.data?.code;
      setRead({ status: code === 'not_an_expert' ? 'missing' : 'unreadable', value: null });
    }
  }, []);
  useEffect(() => { load(); }, [load]);
  return [read, load];
}

/** WFS-06: no expert profile. Group sessions are run from one; create it here or on My practice. */
function NoProfile({ onCreated }) {
  const [act, setAct] = useState({ busy: false, error: null });
  const apply = async () => {
    setAct({ busy: true, error: null });
    try { await api.wellbeingExpertApply({}); setAct({ busy: false, error: null }); onCreated?.(); }
    catch (e) { setAct({ busy: false, error: e?.message || 'The profile could not be created.' }); }
  };
  return (
    <Card padding="lg" className="max-w-2xl space-y-3" data-testid="group-no-profile">
      <h2 className="text-[15px] font-bold text-axal-ink dark:text-gray-100">Become a wellbeing expert</h2>
      <p className="text-[13px] text-axal-muted dark:text-gray-400">
        Group sessions are run from an expert profile. Create one to appear in the directory once it is complete and verified.
      </p>
      <button type="button" className={`${BTN.primary} ${TAP}`} onClick={apply} disabled={act.busy}>{act.busy ? 'Creating…' : 'Create my expert profile'}</button>
      {act.error && <p role="alert" className={FIELD.error}>{act.error}</p>}
    </Card>
  );
}

function SessionRow({ s, tz, highlight }) {
  const cut = s.state === 'cancelled'
    ? `Cancelled ${whenLine({ starts_at: s.cancelled?.at }, tz) || ''}`.trim()
    : s.state === 'started' ? 'Started · attendance not recorded' : cutoffLine(s, tz);
  return (
    <tr className={`border-t border-axal-hairline align-top dark:border-gray-800 ${highlight ? 'bg-violet-50 dark:bg-violet-950/30' : ''}`} data-testid="group-session-row">
      <td className="py-2.5 pr-3 text-[13px] tabular-nums text-axal-ink dark:text-gray-100">{whenLine(s, tz) || <NotRecorded />}<div className="text-[11.5px] text-axal-muted dark:text-gray-400">{s.timezone}</div></td>
      <td className="py-2.5 pr-3 text-[13px]"><span className="font-semibold text-axal-ink dark:text-gray-100">{s.title}</span><div className="text-[11.5px] text-axal-muted dark:text-gray-400">{s.support_type?.label} · {s.language} · group</div></td>
      <td className="py-2.5 pr-3 text-[13px] text-axal-ink dark:text-gray-200"><SeatSquares session={s} />{seatLine(s)}</td>
      <td className="py-2.5 pr-3 text-[12.5px] text-axal-muted dark:text-gray-400">{cut || <NotRecorded />}</td>
      <td className="py-2.5 pr-3"><StateWord session={s} /></td>
      <td className="py-2.5 text-right"><Link className={BTN.link} to={`/wellbeing/practice/group-sessions/${encodeURIComponent(s.uid)}`} aria-label={`Open ${s.title}`}>Open</Link></td>
    </tr>
  );
}

function SessionCard({ s, tz }) {
  return (
    <li>
      <Link
        to={`/wellbeing/practice/group-sessions/${encodeURIComponent(s.uid)}`}
        className={`block rounded-axal border border-axal-hairline bg-white p-3 dark:border-gray-800 dark:bg-gray-900 ${TAP}`}
        data-testid="group-session-card"
      >
        <div className="flex items-start justify-between gap-2">
          <span className="text-[14px] font-semibold text-axal-ink dark:text-gray-100">{s.title}</span>
          <StateWord session={s} />
        </div>
        <div className="mt-1 text-[12.5px] tabular-nums text-axal-muted dark:text-gray-400">{whenLine(s, tz)}</div>
        <div className="mt-1 text-[12.5px] text-axal-ink dark:text-gray-200"><SeatSquares session={s} />{seatLine(s)}</div>
      </Link>
    </li>
  );
}

/** WFS-01, WFS-09A: the Group sessions tab. */
export function FacilitatorGroupSessionsPage() {
  const tz = useMemo(() => deviceTimezone(), []);
  const phone = usePhoneWidth();
  const [read, load] = useMySessions();
  const [tab, setTab] = useState('upcoming');
  const [scheduling, setScheduling] = useState(null);
  const [justScheduled, setJustScheduled] = useState(null);
  const state = pageState(read);
  const sessions = read.value?.sessions || [];
  const split = useMemo(() => splitSessions(sessions), [sessions]);
  const totals = seatTotals(split.upcoming);
  const options = read.value?.schedule_options || {};
  const listed = read.value?.eligible !== false;
  const rows = split[tab];

  const scheduleButton = (
    <button
      type="button"
      className={`${BTN.primary} ${TAP}`}
      onClick={() => { setJustScheduled(null); setScheduling(emptyForm(options)); }}
      disabled={!listed || state === 'no_profile' || state === 'loading'}
      title={!listed ? 'Your profile isn’t listed right now, so you can’t schedule.' : undefined}
      data-testid="button-schedule-session"
    >
      <Plus size={14} aria-hidden="true" /> Schedule a session
    </button>
  );

  return (
    <main className={`mx-auto max-w-6xl space-y-4 px-4 py-6 ${phone ? 'pb-24' : ''}`} data-testid="wellbeing-group-sessions">
      <PageHeader
        title="My practice"
        sub="Your services, weekly hours, group sessions and bookings. Names and times only."
        action={phone ? null : scheduleButton}
      />
      <PracticeTabs current="group-sessions" />

      {state === 'loading' && <Card><Skeleton.Card /><span className="sr-only" role="status">Reading your group sessions…</span></Card>}
      {state === 'no_profile' && <NoProfile onCreated={load} />}
      {state === 'unreadable' && (
        <Card data-testid="group-sessions-unreadable">
          <Unreadable what="Your group sessions" claim="This is not a sign that you have none, or that anyone’s seat changed." onRetry={load} />
          <p className="mt-2 text-[12.5px] text-axal-muted dark:text-gray-400">Schedule a session stays available: scheduling does not depend on this read.</p>
          <div className="mt-2">{scheduleButton}</div>
        </Card>
      )}

      {['ready', 'empty', 'not_listed', 'not_listed_empty'].includes(state) && (
        <>
          <Confidential />
          {!listed && (
            <p className={WARN} role="status" data-testid="group-not-listed">
              <AlertTriangle size={14} className="mr-1 inline align-[-2px]" aria-hidden="true" />
              Your profile isn’t listed right now, so members can’t reserve and you can’t schedule. Your sessions and who reserved stay readable.{' '}
              <Link className={BTN.link} to="/wellbeing/practice">See what’s missing</Link>
            </p>
          )}
          {justScheduled && (
            <p className={OK} role="status" data-testid="group-scheduled-banner">
              <CheckCircle2 size={14} className="mr-1 inline align-[-2px]" aria-hidden="true" />
              {justScheduled.title} is scheduled. Members can reserve from now. You’ll get a notification for each seat.
            </p>
          )}
          <Card padding="lg">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-[15px] font-bold text-axal-ink dark:text-gray-100">Group sessions</h2>
              <div role="tablist" aria-label="Group sessions" className="inline-flex rounded-axal-sm border border-axal-hairline p-0.5 dark:border-gray-700">
                {TABS.map((t) => (
                  <button
                    key={t.key}
                    type="button"
                    role="tab"
                    aria-selected={tab === t.key}
                    onClick={() => setTab(t.key)}
                    className={`rounded-axal-sm px-3 text-[12.5px] font-semibold ${TAP} ${tab === t.key ? 'bg-axal-violet text-white' : 'text-axal-muted hover:text-axal-ink dark:text-gray-400 dark:hover:text-gray-100'}`}
                    data-testid={`group-tab-${t.key}`}
                  >
                    {t.label} · {split[t.key].length}
                  </button>
                ))}
              </div>
            </div>
            <p className="mb-3 text-[12.5px] tabular-nums text-axal-muted dark:text-gray-400" data-testid="group-summary">
              {split.upcoming.length} upcoming · {totals.reserved} of {totals.capacity} seats reserved · times in {tz}
            </p>
            {!sessions.length ? (
              <div className="py-6 text-center" data-testid="group-sessions-empty">
                <p className="text-[13.5px] font-semibold text-axal-ink dark:text-gray-100">No group sessions yet.</p>
                <p className="mx-auto mt-1 max-w-md text-[13px] text-axal-muted dark:text-gray-400">A group session is a free, seat-limited hour you run for several members at once.</p>
              </div>
            ) : !rows.length ? (
              <p className="py-4 text-[13px] text-axal-muted dark:text-gray-400" data-testid="group-tab-empty">No {TABS.find((t) => t.key === tab).label.toLowerCase()} sessions.</p>
            ) : phone ? (
              <ul className="space-y-2">{rows.map((s) => <SessionCard key={s.uid} s={s} tz={tz} />)}</ul>
            ) : (
              <table className="w-full text-left" data-testid="group-sessions-table">
                <thead>
                  <tr className="text-[11.5px] uppercase tracking-wide text-axal-muted dark:text-gray-400">
                    <th scope="col" className="pb-2 pr-3 font-semibold">When · your time</th>
                    <th scope="col" className="pb-2 pr-3 font-semibold">Session</th>
                    <th scope="col" className="pb-2 pr-3 font-semibold">Seats</th>
                    <th scope="col" className="pb-2 pr-3 font-semibold">{tab === 'upcoming' ? 'Members may cancel' : 'Note'}</th>
                    <th scope="col" className="pb-2 pr-3 font-semibold">State</th>
                    <th scope="col" className="pb-2 font-semibold"><span className="sr-only">Open</span></th>
                  </tr>
                </thead>
                <tbody>{rows.map((s) => <SessionRow key={s.uid} s={s} tz={tz} highlight={justScheduled?.uid === s.uid} />)}</tbody>
              </table>
            )}
            {tab === 'cancelled' && rows.length > 0 && (
              <ul className="mt-3 space-y-1 text-[12.5px] text-axal-muted dark:text-gray-400">
                {rows.map((s) => <li key={s.uid}><span className="font-semibold text-axal-ink dark:text-gray-200">{s.title}:</span> {s.cancelled?.reason || <NotRecorded />}</li>)}
              </ul>
            )}
            <p className="mt-3 text-[11.5px] text-axal-muted dark:text-gray-400">A member who releases a seat drops off the list; releases are not kept, so none is shown. Your newest 100 sessions are read.</p>
          </Card>
          <Rules options={options} />
        </>
      )}

      {scheduling && (
        <ScheduleFlow
          initial={scheduling}
          options={options}
          onClose={() => setScheduling(null)}
          onScheduled={(s) => { setJustScheduled(s); setTab('upcoming'); load(); }}
        />
      )}
      {/* #8989: the bar stays mounted while the sheet is open, only hidden, so Escape or Cancel returns focus to this
          same Schedule button. Unmounting it left the dialog nothing to return focus to at phone width. */}
      {phone && state !== 'no_profile' && <div className={scheduling ? 'hidden' : STICKY} hidden={!!scheduling} data-testid="group-sessions-sticky">{scheduleButton}</div>}
    </main>
  );
}

function Field({ id, label, help, error, children }) {
  return (
    <div>
      <label className={FIELD.label} htmlFor={id}>{label}</label>
      {children}
      {help && !error && <p id={`${id}-help`} className={`${FIELD.note} mt-1`}>{help}</p>}
      {error && <p id={`${id}-error`} className={FIELD.error}>! {error}</p>}
    </div>
  );
}
const described = (id, error, help) => ({
  'aria-invalid': error ? true : undefined,
  'aria-describedby': error ? `${id}-error` : help ? `${id}-help` : undefined,
});

/** A dialog that traps focus, opens on its first field, closes on Escape when allowed, and returns focus. */
function Dialog({ title, onClose, canEscape = true, children, testId }) {
  const ref = useRef(null);
  const opener = useRef(typeof document !== 'undefined' ? document.activeElement : null);
  useEffect(() => {
    const el = ref.current;
    el?.querySelector('input, select, textarea, button')?.focus();
    const back = opener.current;
    return () => { back?.focus?.(); };
  }, []);
  const onKeyDown = (e) => {
    if (e.key === 'Escape' && canEscape) { e.stopPropagation(); onClose(); return; }
    if (e.key !== 'Tab') return;
    const f = [...(ref.current?.querySelectorAll('a[href], button:not([disabled]), input, select, textarea') || [])];
    if (!f.length) return;
    if (e.shiftKey && document.activeElement === f[0]) { e.preventDefault(); f[f.length - 1].focus(); }
    else if (!e.shiftKey && document.activeElement === f[f.length - 1]) { e.preventDefault(); f[0].focus(); }
  };
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 sm:items-center" onKeyDown={onKeyDown}>
      <div ref={ref} role="dialog" aria-modal="true" aria-label={title} className="max-h-[92vh] w-full max-w-2xl overflow-y-auto rounded-t-axal bg-white p-5 shadow-xl dark:bg-gray-950 sm:rounded-axal" data-testid={testId}>
        {children}
      </div>
    </div>
  );
}

function Steps({ labels, current }) {
  return (
    <ol className="mb-4 flex flex-wrap gap-2 text-[12px] font-semibold">
      {labels.map((l, i) => (
        <li key={l} aria-current={i + 1 === current ? 'step' : undefined} className={`rounded-full px-2.5 py-1 ${i + 1 === current ? 'bg-axal-violet text-white' : i + 1 < current ? 'bg-violet-100 text-axal-violet-deep dark:bg-violet-950 dark:text-violet-200' : 'bg-stone-100 text-axal-muted dark:bg-gray-900 dark:text-gray-400'}`}>
          {i + 1} · {l}
        </li>
      ))}
    </ol>
  );
}

/** WFS-03, WFS-03B, WFS-04, WFS-09C: Prepare → Review → Scheduled. A refusal keeps every entry. */
export function ScheduleFlow({ initial, options, onClose, onScheduled }) {
  const tz = useMemo(() => deviceTimezone(), []);
  const [form, setForm] = useState(initial);
  const [step, setStep] = useState(1);
  const [errors, setErrors] = useState({});
  const [act, setAct] = useState({ busy: false, alert: null, notListed: false, scheduled: null });
  const L = options?.limits || DEFAULT_LIMITS;
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const checked = checkForm(form, options);

  const review = () => {
    if (checked.errors) { setErrors(checked.errors); setAct((a) => ({ ...a, alert: `Nothing was scheduled. Fix the ${Object.keys(checked.errors).length === 1 ? 'field' : `${Object.keys(checked.errors).length} fields`} marked below; your entries are kept.` })); return; }
    setErrors({}); setAct((a) => ({ ...a, alert: null })); setStep(2);
  };
  const send = async () => {
    setAct({ busy: true, alert: null, notListed: false, scheduled: null });
    try {
      const s = await wellbeingGroupSessionsApi.schedule(checked.body);
      setAct({ busy: false, alert: null, notListed: false, scheduled: s });
      setStep(3);
      onScheduled?.(s);
    } catch (e) {
      const r = scheduleRefusal(e);
      if (r.field) { setErrors({ [r.field]: r.message }); setStep(1); setAct({ busy: false, alert: 'Nothing was scheduled. Fix the field marked below; your entries are kept.', notListed: false, scheduled: null }); }
      else setAct({ busy: false, alert: r.message, notListed: !!r.notListed, scheduled: null });
    }
  };
  const preview = checked.body;
  const kinds = options?.support_types || [];
  const langs = options?.languages || [];
  const zones = options?.timezones?.length ? options.timezones : [tz];

  return (
    <Dialog title="Schedule a group session" onClose={onClose} canEscape={!act.busy} testId="schedule-flow">
      <Steps labels={['Prepare', 'Review', 'Scheduled']} current={step} />
      {act.alert && (
        <div className={`${ALERT} mb-3`} role="alert" data-testid="schedule-alert">
          {act.alert}
          {act.notListed && <> <Link className={BTN.link} to="/wellbeing/practice">Complete your profile</Link></>}
        </div>
      )}
      {step === 1 && (
        <form onSubmit={(e) => { e.preventDefault(); review(); }} noValidate>
          <h2 className="mb-3 text-lg font-bold text-axal-ink dark:text-gray-100">Schedule a group session</h2>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="sm:col-span-2">
              <Field id="gs-kind" label="Kind of support" help="Only the kinds your profile lists. Change categories under Services and bookings." error={errors.support_type}>
                <select id="gs-kind" className={`${FIELD.input} ${TAP}`} value={form.support_type} onChange={set('support_type')} {...described('gs-kind', errors.support_type, true)}>
                  <option value="">Choose…</option>
                  {kinds.map((k) => <option key={k.key} value={k.key}>{k.label}</option>)}
                </select>
              </Field>
            </div>
            <div className="sm:col-span-2">
              <Field id="gs-title" label="Title" help={`${L.title[0]} to ${L.title[1]} characters. Members see it; their calendar shows “Private appointment” unless they choose otherwise.`} error={errors.title}>
                <input id="gs-title" className={`${FIELD.input} ${TAP}`} value={form.title} onChange={set('title')} maxLength={L.title[1] + 20} {...described('gs-title', errors.title, true)} />
              </Field>
            </div>
            <div className="sm:col-span-2">
              <Field id="gs-desc" label="Description (optional)" help={`Up to ${L.description.toLocaleString('en-GB')} characters.`} error={errors.description}>
                <textarea id="gs-desc" rows={3} className={FIELD.input} value={form.description} onChange={set('description')} {...described('gs-desc', errors.description, true)} />
              </Field>
            </div>
            <Field id="gs-lang" label="Language" help={langs.length ? 'From your profile’s languages.' : undefined} error={errors.language}>
              <select id="gs-lang" className={`${FIELD.input} ${TAP}`} value={form.language} onChange={set('language')} {...described('gs-lang', errors.language, langs.length)}>
                <option value="">Choose…</option>
                {(langs.length ? langs : ['en']).map((l) => <option key={l} value={l}>{l}</option>)}
              </select>
            </Field>
            <Field id="gs-zone" label="Time zone" help={options?.timezones?.length ? 'From your profile’s time zones.' : 'Your profile lists no time zone; this is your device’s.'} error={errors.timezone}>
              <select id="gs-zone" className={`${FIELD.input} ${TAP}`} value={form.timezone} onChange={set('timezone')} {...described('gs-zone', errors.timezone, true)}>
                <option value="">Choose…</option>
                {zones.map((z) => <option key={z} value={z}>{z}</option>)}
              </select>
            </Field>
            <Field id="gs-date" label="Date" error={errors.start}>
              <input id="gs-date" type="date" className={`${FIELD.input} ${TAP}`} value={form.date} onChange={set('date')} {...described('gs-date', errors.start)} />
            </Field>
            <Field id="gs-time" label="Starts">
              <input id="gs-time" type="time" className={`${FIELD.input} ${TAP}`} value={form.time} onChange={set('time')} aria-invalid={errors.start ? true : undefined} aria-describedby={errors.start ? 'gs-date-error' : undefined} />
            </Field>
            <Field id="gs-dur" label="Length, minutes" help={`${L.duration[0]} to ${L.duration[1]}.`} error={errors.duration_minutes}>
              <input id="gs-dur" inputMode="numeric" className={`${FIELD.input} ${TAP}`} value={form.duration_minutes} onChange={set('duration_minutes')} {...described('gs-dur', errors.duration_minutes, true)} />
            </Field>
            <Field id="gs-cap" label="Seats" help={`${L.capacity[0]} to ${L.capacity[1]}. Seats never oversell.`} error={errors.capacity}>
              <input id="gs-cap" inputMode="numeric" className={`${FIELD.input} ${TAP}`} value={form.capacity} onChange={set('capacity')} {...described('gs-cap', errors.capacity, true)} />
            </Field>
            <Field id="gs-hrs" label="Members may cancel until … hours before" help={`${L.cancellationHours[0]} to ${L.cancellationHours[1]}. 24 unless you change it.`} error={errors.cancellation_hours}>
              <input id="gs-hrs" inputMode="numeric" className={`${FIELD.input} ${TAP}`} value={form.cancellation_hours} onChange={set('cancellation_hours')} {...described('gs-hrs', errors.cancellation_hours, true)} />
            </Field>
            <div>
              <span className={FIELD.label}>Price</span>
              <p className="text-[13px] text-axal-ink dark:text-gray-200">Free · group sessions are free for now</p>
            </div>
          </div>
          <div className="mt-4 flex flex-wrap justify-end gap-2">
            <button type="button" className={`${BTN.ghost} ${TAP}`} onClick={onClose}>Cancel</button>
            <button type="submit" className={`${BTN.primary} ${TAP}`} data-testid="schedule-review">Review</button>
          </div>
        </form>
      )}
      {step === 2 && preview && (
        <div>
          <h2 className="mb-3 text-lg font-bold text-axal-ink dark:text-gray-100">Review before members can reserve</h2>
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-[13px]">
            <dt className="text-axal-muted dark:text-gray-400">Session</dt><dd className="text-axal-ink dark:text-gray-100">{preview.title} · {kinds.find((k) => k.key === preview.support_type)?.label}</dd>
            <dt className="text-axal-muted dark:text-gray-400">When</dt><dd className="tabular-nums text-axal-ink dark:text-gray-100">{whenLine({ starts_at: preview.starts_at, ends_at: new Date(Date.parse(preview.starts_at) + preview.duration_minutes * 60_000).toISOString() }, preview.timezone)} {preview.timezone}</dd>
            <dt className="text-axal-muted dark:text-gray-400">Seats</dt><dd className="text-axal-ink dark:text-gray-100">{preview.capacity} · free</dd>
            <dt className="text-axal-muted dark:text-gray-400">Members may cancel</dt><dd className="text-axal-ink dark:text-gray-100">{preview.cancellation_hours ? `until ${preview.cancellation_hours} hours before` : 'until it starts'}</dd>
            <dt className="text-axal-muted dark:text-gray-400">Language</dt><dd className="text-axal-ink dark:text-gray-100">{preview.language}</dd>
          </dl>
          <div className="mt-3 rounded-axal-sm border border-axal-hairline p-3 text-[12.5px] text-axal-muted dark:border-gray-800 dark:text-gray-400" data-testid="schedule-preview">
            <span className="font-semibold text-axal-ink dark:text-gray-100">What members will see.</span> {preview.title}{preview.description ? ` — ${preview.description}` : ''}. Group of {preview.capacity} · Free · {preview.duration_minutes} min. Before reserving, they read that you learn “{LEARNS}”
          </div>
          <p className="mt-3 text-[12.5px] text-axal-muted dark:text-gray-400">As soon as you schedule, members whose interests match can find it in Recommendations and reserve. Nobody is notified that it exists. It can’t be edited afterwards; to change it, cancel it with a reason and schedule again.</p>
          <div className="mt-4 flex flex-wrap justify-end gap-2">
            <button type="button" className={`${BTN.ghost} ${TAP}`} onClick={() => setStep(1)} disabled={act.busy}>‹ Edit</button>
            <button type="button" className={`${BTN.primary} ${TAP}`} onClick={send} disabled={act.busy} data-testid="schedule-send">{act.busy ? 'Scheduling…' : act.alert ? 'Try again' : 'Schedule session'}</button>
          </div>
        </div>
      )}
      {step === 3 && act.scheduled && (
        <div role="status" data-testid="schedule-done">
          <p className={OK}><CheckCircle2 size={14} className="mr-1 inline align-[-2px]" aria-hidden="true" /> {act.scheduled.title} is scheduled for {whenLine(act.scheduled, act.scheduled.timezone)} ({act.scheduled.timezone}). Members can reserve from now. You’ll get a notification for each seat.</p>
          <div className="mt-4 flex flex-wrap justify-end gap-2">
            <button type="button" className={`${BTN.ghost} ${TAP}`} onClick={onClose}>Back to group sessions</button>
            <Link className={`${BTN.primary} ${TAP}`} to={`/wellbeing/practice/group-sessions/${encodeURIComponent(act.scheduled.uid)}`}>Open the session</Link>
          </div>
        </div>
      )}
    </Dialog>
  );
}

/** WFS-05, WFS-05B, WFS-09D: Scope → Review → Result. Nothing changes and nobody is told on a refusal. */
export function CancelFlow({ session, onClose, onCancelled, onReload, hq = false, backTo = '/wellbeing/practice/group-sessions' }) {
  const [step, setStep] = useState(1);
  const [reason, setReason] = useState('');
  const [err, setErr] = useState(null);
  const [act, setAct] = useState({ busy: false, alert: null, result: null });
  // HQ's read carries `reserved`; the facilitator's carries capacity and seats left.
  const held = Number.isFinite(Number(session.reserved)) ? Number(session.reserved) : (reservedOf(session) ?? 0);
  const tz = session.timezone;
  const toReview = () => {
    if (!reason.trim()) { setErr('Say why, in a sentence members will read.'); return; }
    setErr(null); setStep(2);
  };
  const send = async () => {
    setAct({ busy: true, alert: null, result: null });
    try {
      const r = await wellbeingGroupSessionsApi.cancelSession(session.uid, reason.trim());
      setAct({ busy: false, alert: null, result: r });
      setStep(3);
      onCancelled?.(r);
    } catch (e) {
      const r = cancelRefusal(e);
      if (r.field) { setErr(r.message); setStep(1); setAct({ busy: false, alert: null, result: null }); }
      else { setAct({ busy: false, alert: r.message, result: null }); if (r.reload) onReload?.(); }
    }
  };
  return (
    <Dialog title={`Cancel ${session.title}`} onClose={onClose} canEscape={step === 1 && !act.busy} testId="cancel-flow">
      <Steps labels={['Scope', 'Review', 'Result']} current={step} />
      {act.alert && <p className={`${ALERT} mb-3`} role="alert" data-testid="cancel-alert">{act.alert}</p>}
      {step === 1 && (
        <form onSubmit={(e) => { e.preventDefault(); toReview(); }} noValidate>
          <h2 className="mb-3 text-lg font-bold text-axal-ink dark:text-gray-100">Cancel {session.title} · {whenLine(session, tz)?.split(' · ')[0]}?</h2>
          <dl className="mb-3 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-[13px]">
            <dt className="text-axal-muted dark:text-gray-400">Session</dt><dd className="tabular-nums text-axal-ink dark:text-gray-100">{whenLine(session, tz)} {tz}</dd>
            <dt className="text-axal-muted dark:text-gray-400">Who is told</dt><dd className="text-axal-ink dark:text-gray-100">{membersWord(held)} who hold a seat, each on their own. No one learns who else was told.</dd>
            <dt className="text-axal-muted dark:text-gray-400">Seats</dt><dd className="text-axal-ink dark:text-gray-100">Released. Nobody is moved to another date.</dd>
          </dl>
          <Field id="gs-reason" label="Reason members will read" error={err}>
            <textarea id="gs-reason" rows={3} maxLength={REASON_MAX} className={FIELD.input} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Say why, in a sentence…" {...described('gs-reason', err)} />
          </Field>
          <p className={`${FIELD.note} mt-1 text-right tabular-nums`}>{reason.length} / {REASON_MAX}</p>
          <div className="mt-4 flex flex-wrap justify-end gap-2">
            <button type="button" className={`${BTN.ghost} ${TAP}`} onClick={onClose}>Keep session</button>
            <button type="submit" className={`${BTN.primary} ${TAP}`} data-testid="cancel-review">Review notice</button>
          </div>
        </form>
      )}
      {step === 2 && (
        <div>
          <h2 className="mb-2 text-lg font-bold text-axal-ink dark:text-gray-100">Review the notice</h2>
          <p className="text-[13px] text-axal-muted dark:text-gray-400">Each of the {membersWord(held)} gets this, word for word, on their own:</p>
          <blockquote className="my-3 rounded-axal-sm border border-axal-hairline bg-stone-50 p-3 text-[13px] text-axal-ink dark:border-gray-800 dark:bg-gray-900 dark:text-gray-100" data-testid="cancel-notice">
            <strong>A session you reserved was cancelled</strong><br />{noticeText(session, reason)}
          </blockquote>
          {hq && <p className="mb-2 text-[13px] text-axal-muted dark:text-gray-400" data-testid="cancel-hq-facilitator">{session.facilitator?.name || 'The facilitator'} is told too, on their own, with your reason and how many members were told.</p>}
          <p className={WARN}>This can’t be undone. The session stays in Cancelled with your reason; to run it again, schedule a new one.</p>
          <div className="mt-4 flex flex-wrap justify-end gap-2">
            <button type="button" className={`${BTN.ghost} ${TAP}`} onClick={() => setStep(1)} disabled={act.busy}>‹ Change reason</button>
            <button type="button" className={`inline-flex items-center justify-center rounded-axal-sm bg-[#B91C1C] px-3.5 py-2 text-[12.5px] font-semibold text-white disabled:opacity-50 dark:bg-[#F87171] dark:text-[#14161A] ${TAP}`} onClick={send} disabled={act.busy} data-testid="cancel-send">
              {act.busy ? 'Cancelling…' : act.alert ? 'Try again' : `Cancel session and tell ${membersWord(held)}`}
            </button>
          </div>
        </div>
      )}
      {step === 3 && act.result && (
        <div role="status" data-testid="cancel-done">
          <p className={OK}><CheckCircle2 size={14} className="mr-1 inline align-[-2px]" aria-hidden="true" /> Cancelled. {act.result.told === 1 ? '1 member was' : `${act.result.told} members were`} told, each on their own. Their seats are released; it was free, so there is nothing to refund.</p>
          <p className="mt-2 text-[12.5px] text-axal-muted dark:text-gray-400">Reason on record: {act.result.cancelled?.reason || reason.trim()}</p>
          <div className="mt-4 flex flex-wrap justify-end gap-2">
            <Link className={`${BTN.ghost} ${TAP}`} to={backTo}>Back to group sessions</Link>
            <button type="button" className={`${BTN.primary} ${TAP}`} onClick={onClose}>Close</button>
          </div>
        </div>
      )}
    </Dialog>
  );
}

/** WFS-02, WFS-02B, WFS-09B, WFS-10P: one session and who reserved. */
export function FacilitatorGroupSessionPage() {
  const { uid } = useParams();
  const tz = useMemo(() => deviceTimezone(), []);
  const phone = usePhoneWidth();
  const [read, load] = useMySessions();
  const [cancelling, setCancelling] = useState(false);
  const [similar, setSimilar] = useState(null);
  const s = read.value?.sessions?.find((x) => x.uid === uid) || null;
  const options = read.value?.schedule_options || {};
  const listed = read.value?.eligible !== false;

  if (read.status === 'loading') return <main className="mx-auto max-w-6xl px-4 py-6"><Skeleton.Card /></main>;
  if (read.status === 'missing') return <main className="mx-auto max-w-6xl space-y-4 px-4 py-6"><PageHeader title="My practice" /><NoProfile onCreated={load} /></main>;
  if (read.status !== 'ready') {
    return (
      <main className="mx-auto max-w-6xl space-y-4 px-4 py-6">
        <PageHeader back={{ to: '/wellbeing/practice/group-sessions', label: 'Group sessions' }} title="Group session" />
        <Card><Unreadable what="This session" claim="This is not a sign that it was cancelled or that anyone’s seat changed." onRetry={load} /></Card>
      </main>
    );
  }
  if (!s) {
    return (
      <main className="mx-auto max-w-6xl space-y-4 px-4 py-6" data-testid="group-session-missing">
        <PageHeader back={{ to: '/wellbeing/practice/group-sessions', label: 'Group sessions' }} title="No such session" sub="It isn’t one of your newest 100 sessions. It may belong to another facilitator, or it may have been removed." />
      </main>
    );
  }
  const attendees = s.attendees || [];
  const st = s.state;
  const by = cancelledByLine(s);
  const actions = (
    <div className="flex flex-wrap gap-2">
      <button type="button" className={`${BTN.ghost} ${TAP}`} onClick={() => setSimilar(similarForm(s, options))} disabled={!listed} title={!listed ? 'Your profile isn’t listed right now, so you can’t schedule.' : undefined} data-testid="button-schedule-similar">
        {phone ? 'Schedule similar' : 'Schedule a similar session'}
      </button>
      {canCancel(s) && (
        <button type="button" className={`inline-flex items-center justify-center rounded-axal-sm border border-[#B91C1C] bg-white px-3 py-2 text-[12.5px] font-semibold text-[#B91C1C] dark:border-[#F87171] dark:bg-gray-950 dark:text-[#F87171] ${TAP}`} onClick={() => setCancelling(true)} data-testid="button-cancel-session">
          {phone ? 'Cancel…' : 'Cancel session…'}
        </button>
      )}
    </div>
  );
  return (
    <main className={`mx-auto max-w-6xl space-y-4 px-4 py-6 ${phone ? 'pb-24' : ''}`} data-testid="wellbeing-group-session">
      <PageHeader
        back={{ to: '/wellbeing/practice/group-sessions', label: 'Group sessions' }}
        title={`${s.title} · ${whenLine(s, tz)?.split(' · ')[0] || ''}`}
        sub={<>Group session · {s.support_type?.label} · <span className="tabular-nums">{whenLine(s, tz)?.split(' · ')[1]}</span> your time ({tz}) · <StateWord session={s} /></>}
        action={phone ? null : actions}
      />
      <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,24rem)]">
        <Card padding="lg">
          <CardHead title={`Who reserved · ${attendees.length}`} meta="oldest first" />
          <Confidential who="Only you and Axal HQ see this list." />
          {st === 'cancelled' ? (
            <p className="mt-3 text-[13px] text-axal-muted dark:text-gray-400">{reservedOf(s)} seats were held when it was cancelled. The list is kept for you and HQ.</p>
          ) : null}
          {!attendees.length ? (
            <p className="mt-3 text-[13px] text-axal-muted dark:text-gray-400" data-testid="group-attendees-none">
              {st === 'cancelled' ? 'No seats were held.' : 'No one has reserved yet. Members can reserve now; you’ll get a notification for each seat.'}
            </p>
          ) : phone ? (
            <ul className="mt-3 divide-y divide-axal-hairline dark:divide-gray-800" data-testid="group-attendees">
              {attendees.map((a, i) => (
                <li key={`${a.email}-${i}`} className="py-2 text-[13px]">
                  <div className="font-semibold text-axal-ink dark:text-gray-100">{a.name || <NotRecorded reason="No name on record" />}</div>
                  <div className="break-all text-axal-muted dark:text-gray-400">{a.email || <NotRecorded />}</div>
                  <div className="text-[12px] tabular-nums text-axal-muted dark:text-gray-400">Reserved {whenLine({ starts_at: a.reserved_at }, tz) || <NotRecorded />}</div>
                </li>
              ))}
            </ul>
          ) : (
            <table className="mt-3 w-full text-left text-[13px]" data-testid="group-attendees">
              <thead><tr className="text-[11.5px] uppercase tracking-wide text-axal-muted dark:text-gray-400"><th scope="col" className="pb-2 pr-3">#</th><th scope="col" className="pb-2 pr-3">Name</th><th scope="col" className="pb-2 pr-3">Email</th><th scope="col" className="pb-2">Reserved · your time</th></tr></thead>
              <tbody>
                {attendees.map((a, i) => (
                  <tr key={`${a.email}-${i}`} className="border-t border-axal-hairline dark:border-gray-800">
                    <td className="py-2 pr-3 tabular-nums text-axal-muted dark:text-gray-400">{i + 1}</td>
                    <td className="py-2 pr-3 text-axal-ink dark:text-gray-100">{a.name || <NotRecorded reason="No name on record" />}</td>
                    <td className="py-2 pr-3 text-axal-ink dark:text-gray-200">{a.email || <NotRecorded />}</td>
                    <td className="py-2 tabular-nums text-axal-muted dark:text-gray-400">{whenLine({ starts_at: a.reserved_at }, tz) || <NotRecorded />}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {st === 'started' && <p className="mt-3 text-[12.5px] text-axal-muted dark:text-gray-400">{reservedOf(s)} seats were held when it started. Who came is not recorded. Cancel is not offered once a session has started.</p>}
          <p className="mt-3 text-[12px] text-axal-muted dark:text-gray-400">What you see is what members were told you see: “{LEARNS}”</p>
        </Card>
        <Card padding="lg">
          <CardHead title="Details" />
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-[13px]">
            <dt className="text-axal-muted dark:text-gray-400">When</dt><dd className="tabular-nums text-axal-ink dark:text-gray-100">{whenLine(s, s.timezone)} · {s.timezone}</dd>
            <dt className="text-axal-muted dark:text-gray-400">Kind</dt><dd className="text-axal-ink dark:text-gray-100">{s.support_type?.label}</dd>
            <dt className="text-axal-muted dark:text-gray-400">Language</dt><dd className="text-axal-ink dark:text-gray-100">{s.language}</dd>
            <dt className="text-axal-muted dark:text-gray-400">Seats</dt><dd className="text-axal-ink dark:text-gray-100"><SeatSquares session={s} />{seatLine(s)}</dd>
            <dt className="text-axal-muted dark:text-gray-400">Price</dt><dd className="text-axal-ink dark:text-gray-100">Free</dd>
            <dt className="text-axal-muted dark:text-gray-400">Members may cancel</dt><dd className="text-axal-ink dark:text-gray-100">{cutoffLine(s, s.timezone) || <NotRecorded />}. Members read: “{s.cancellation?.rule}”</dd>
            {st === 'cancelled' && (
              <>
                <dt className="text-axal-muted dark:text-gray-400">Cancelled</dt><dd className="tabular-nums text-axal-ink dark:text-gray-100">{whenLine({ starts_at: s.cancelled?.at }, tz) || <NotRecorded />}</dd>
                <dt className="text-axal-muted dark:text-gray-400">Cancelled by</dt><dd className="text-axal-ink dark:text-gray-100" data-testid="group-cancelled-by">{by || <NotRecorded reason="Cancelled before who cancelled was kept" />}</dd>
                <dt className="text-axal-muted dark:text-gray-400">Reason</dt><dd className="text-axal-ink dark:text-gray-100">{s.cancelled?.reason || <NotRecorded />}</dd>
                <dt className="text-axal-muted dark:text-gray-400">Told</dt><dd><NotRecorded reason="The count is returned once, when the session is cancelled" /></dd>
              </>
            )}
          </dl>
          <p className="mt-3 text-[12px] text-axal-muted dark:text-gray-400">Need to change it? Times, seats and the title can’t be edited once members can reserve. Cancel with a reason, then schedule a similar session: the form opens filled in from this one.</p>
        </Card>
      </div>
      {phone && <div className={STICKY}>{actions}</div>}
      {cancelling && <CancelFlow session={s} onClose={() => setCancelling(false)} onCancelled={() => load()} onReload={load} />}
      {similar && (
        <ScheduleFlow
          initial={similar}
          options={options}
          onClose={() => setSimilar(null)}
          onScheduled={() => { load(); }}
        />
      )}
    </main>
  );
}
