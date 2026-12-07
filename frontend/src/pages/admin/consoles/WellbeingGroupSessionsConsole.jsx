/**
 * D8989 part 3 (#8989, canvas `Wellness Member Home Facilitator Sessions`, WFS-07, WFS-07B, WFS-08): HQ's Group
 * sessions tab in the Wellbeing console (`/admin/wellbeing/group-sessions`) and one session
 * (`/admin/wellbeing/group-sessions/:uid`).
 *
 * Reads `wellbeingGroupSessionsApi.hqList`, `hqGet` and `hqAttendees` (`wellbeing_group_sessions_hq.ts`). The list
 * carries counts only. Who reserved is read one session at a time, behind "Show who reserved", and every read is
 * recorded before a name is returned (the owner's answer Q1 A). HQ cancels with the facilitator's own Scope → Review
 * → Result flow; HQ never schedules for a facilitator (Q2 A).
 */
import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Lock, RefreshCw } from 'lucide-react';
import { wellbeingGroupSessionsApi } from '../../../lib/api/wellbeingGroupSessions';
import { ConsoleUnreadable } from './shared';
import { usePhoneWidth } from '../../../ui';
import { CancelFlow, StateWord } from '../../wellbeing/FacilitatorGroupSessions';
import { NotRecorded } from '../../wellbeing/WellbeingParts';
import { canCancel, cancelledByLine, cutoffLine, seatLine, whenLine } from '../../wellbeing/facilitatorSessionsModel';

const STATES = [['upcoming', 'Upcoming'], ['past', 'Past'], ['cancelled', 'Cancelled']];
const SELECT = 'min-h-[36px] rounded-md border border-gray-300 bg-white px-2 py-1 text-xs dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100';
const CARD = 'overflow-hidden rounded-xl border border-gray-200 bg-white dark:border-gray-800 dark:bg-gray-900';
const LINK = 'text-xs font-semibold text-violet-700 hover:underline dark:text-violet-300';

/** HQ's word for who cancelled: the facilitator, or HQ, or Not recorded for a session cancelled before it was kept. */
export function hqCancelledBy(s) {
  const by = cancelledByLine(s);
  if (by === 'You') return 'The facilitator';
  return by;
}

/** The facilitator cell's note: hidden by HQ, or not listed, when members can't reserve. */
export function facilitatorNote(s) {
  if (s?.facilitator?.hidden_by_hq) return 'Hidden by HQ · members can’t reserve';
  if (s?.facilitator && s.facilitator.listed === false) return 'Not listed · members can’t reserve';
  return null;
}

/** WFS-07: every facilitator's sessions, counts only. */
export function WellbeingGroupSessionsPanel() {
  const phone = usePhoneWidth();
  const [state, setState] = useState('upcoming');
  const [facilitator, setFacilitator] = useState('');
  const [read, setRead] = useState({ status: 'loading', value: null });
  const load = useCallback(async () => {
    setRead((r) => ({ status: 'loading', value: r.value }));
    try {
      const value = await wellbeingGroupSessionsApi.hqList({ state, facilitator });
      setRead(value && Array.isArray(value.sessions) ? { status: 'ready', value } : { status: 'unreadable', value: null });
    } catch { setRead({ status: 'unreadable', value: null }); }
  }, [state, facilitator]);
  useEffect(() => { load(); }, [load]);
  const v = read.value;
  const label = STATES.find(([k]) => k === state)[1].toLowerCase();

  return (
    <div className={CARD} data-testid="admin-wellbeing-group-sessions">
      <div className="flex flex-wrap items-center gap-2 border-b border-gray-200 px-4 py-3 dark:border-gray-800">
        <label className="text-xs text-gray-600 dark:text-gray-400" htmlFor="hq-gs-state">State</label>
        <select id="hq-gs-state" className={SELECT} value={state} onChange={(e) => setState(e.target.value)} data-testid="hq-gs-state">
          {STATES.map(([k, l]) => <option key={k} value={k}>{l}{v?.counts ? ` · ${v.counts[k]}` : ''}</option>)}
        </select>
        <label className="ml-2 text-xs text-gray-600 dark:text-gray-400" htmlFor="hq-gs-fac">Facilitator</label>
        <select id="hq-gs-fac" className={SELECT} value={facilitator} onChange={(e) => setFacilitator(e.target.value)} data-testid="hq-gs-facilitator">
          <option value="">All</option>
          {(v?.facilitators || []).map((f) => <option key={f.uid} value={f.uid}>{f.name}</option>)}
        </select>
        <button type="button" onClick={load} className="ml-auto inline-flex min-h-[36px] items-center gap-1 rounded-md bg-gray-100 px-2.5 text-xs text-gray-700 hover:bg-gray-200 dark:bg-gray-800 dark:text-gray-300 dark:hover:bg-gray-700">
          <RefreshCw size={11} aria-hidden="true" /> Refresh
        </button>
      </div>
      {read.status === 'loading' && !v ? (
        <div className="p-8 text-center text-sm text-gray-500 dark:text-gray-400" role="status">Reading group sessions…</div>
      ) : read.status === 'unreadable' ? (
        <ConsoleUnreadable what="Group sessions" onRetry={load} />
      ) : (
        <>
          <p className="px-4 pt-3 text-xs tabular-nums text-gray-600 dark:text-gray-400" data-testid="hq-gs-summary">
            Group sessions · {label} {v.sessions.length}{v.truncated ? ' (newest 200 shown)' : ''} · {v.seats.reserved} of {v.seats.capacity} seats reserved
          </p>
          {!v.sessions.length ? (
            <div className="p-8 text-center text-sm text-gray-500 dark:text-gray-400" data-testid="hq-gs-empty">No {label} group sessions{facilitator ? ' for this facilitator' : ''}.</div>
          ) : phone ? (
            <ul className="space-y-2 p-3" data-testid="hq-gs-cards">
              {v.sessions.map((s) => (
                <li key={s.uid}>
                  <Link to={`/admin/wellbeing/group-sessions/${encodeURIComponent(s.uid)}`} className="block min-h-[44px] rounded-lg border border-gray-200 p-3 dark:border-gray-800" data-testid="hq-gs-row">
                    <div className="flex items-start justify-between gap-2"><span className="font-medium text-gray-900 dark:text-gray-100">{s.title}</span><StateWord session={s} /></div>
                    <div className="mt-1 text-xs tabular-nums text-gray-600 dark:text-gray-400">{whenLine(s, s.timezone)} · {s.timezone}</div>
                    <div className="mt-1 text-xs text-gray-800 dark:text-gray-200">{s.facilitator?.name} · {seatLine(s)}</div>
                    {facilitatorNote(s) && <div className="mt-1 text-xs text-amber-700 dark:text-amber-300">{facilitatorNote(s)}</div>}
                  </Link>
                </li>
              ))}
            </ul>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-gray-200 bg-gray-50 dark:border-gray-800 dark:bg-gray-950">
                    <th scope="col" className="px-4 py-2.5 text-left text-xs font-medium text-gray-600 dark:text-gray-400">When · session’s zone</th>
                    <th scope="col" className="px-4 py-2.5 text-left text-xs font-medium text-gray-600 dark:text-gray-400">Session</th>
                    <th scope="col" className="px-4 py-2.5 text-left text-xs font-medium text-gray-600 dark:text-gray-400">Facilitator</th>
                    <th scope="col" className="px-4 py-2.5 text-left text-xs font-medium text-gray-600 dark:text-gray-400">Seats</th>
                    <th scope="col" className="px-4 py-2.5 text-left text-xs font-medium text-gray-600 dark:text-gray-400">State</th>
                    <th scope="col" className="px-4 py-2.5 text-right text-xs font-medium text-gray-600 dark:text-gray-400"><span className="sr-only">Open</span></th>
                  </tr>
                </thead>
                <tbody>
                  {v.sessions.map((s) => (
                    <tr key={s.uid} className="border-b border-gray-100 align-top dark:border-gray-800" data-testid="hq-gs-row">
                      <td className="px-4 py-3 text-xs tabular-nums text-gray-800 dark:text-gray-200">{whenLine(s, s.timezone) || <NotRecorded />}<div className="text-gray-500 dark:text-gray-400">{s.timezone}</div></td>
                      <td className="px-4 py-3"><div className="font-medium text-gray-900 dark:text-gray-100">{s.title}</div><div className="text-xs text-gray-500 dark:text-gray-400">{s.support_type?.label}</div></td>
                      <td className="px-4 py-3 text-xs text-gray-800 dark:text-gray-200">{s.facilitator?.name}{facilitatorNote(s) && <div className="text-amber-700 dark:text-amber-300">{facilitatorNote(s)}</div>}</td>
                      <td className="px-4 py-3 text-xs text-gray-800 dark:text-gray-200">{seatLine(s)}</td>
                      <td className="px-4 py-3"><StateWord session={s} /></td>
                      <td className="px-4 py-3 text-right"><Link className={LINK} to={`/admin/wellbeing/group-sessions/${encodeURIComponent(s.uid)}`} aria-label={`Open ${s.title}`}>Open</Link></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <p className="border-t border-gray-100 px-4 py-3 text-xs text-gray-500 dark:border-gray-800 dark:text-gray-400">
            The list carries counts only. Who reserved is read one session at a time, behind “Show who reserved”. HQ does not schedule sessions.
          </p>
        </>
      )}
    </div>
  );
}

/** WFS-07B, WFS-08: one session. Names stay hidden until HQ asks, and each ask is recorded. */
export function WellbeingGroupSessionPanel({ uid }) {
  const phone = usePhoneWidth();
  const [read, setRead] = useState({ status: 'loading', value: null });
  const [names, setNames] = useState({ status: 'hidden', value: null, error: null });
  const [cancelling, setCancelling] = useState(false);
  const load = useCallback(async () => {
    setRead((r) => ({ status: 'loading', value: r.value }));
    try {
      const value = await wellbeingGroupSessionsApi.hqGet(uid);
      setRead(value?.uid ? { status: 'ready', value } : { status: 'unreadable', value: null });
    } catch (e) {
      const code = e?.data?.error || e?.data?.code;
      setRead({ status: code === 'group_session_not_found' ? 'missing' : 'unreadable', value: null });
    }
  }, [uid]);
  useEffect(() => { load(); setNames({ status: 'hidden', value: null, error: null }); }, [load]);
  const show = async () => {
    setNames({ status: 'loading', value: null, error: null });
    try { setNames({ status: 'shown', value: await wellbeingGroupSessionsApi.hqAttendees(uid), error: null }); }
    catch (e) {
      const code = e?.data?.error || e?.data?.code;
      setNames({
        status: 'hidden', value: null,
        error: code === 'attendee_read_not_recorded'
          ? 'Who reserved could not be shown, because the read could not be recorded. Nothing was shown. Try again.'
          : 'Who reserved couldn’t be read. Nothing was shown or recorded as shown. Try again.',
      });
    }
  };

  if (read.status === 'loading' && !read.value) return <div className={`${CARD} p-8 text-center text-sm text-gray-500 dark:text-gray-400`} role="status">Reading the session…</div>;
  if (read.status === 'missing') return <div className={`${CARD} p-8 text-sm text-gray-700 dark:text-gray-300`} data-testid="hq-gs-missing">No such session. <Link className={LINK} to="/admin/wellbeing/group-sessions">Back to group sessions</Link></div>;
  if (read.status === 'unreadable') return <div className={CARD}><ConsoleUnreadable what="This session" onRetry={load} /></div>;
  const s = read.value;
  const by = hqCancelledBy(s);
  return (
    <div className="space-y-4" data-testid="admin-wellbeing-group-session">
      <div className={`${CARD} p-4`}>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <Link className={LINK} to="/admin/wellbeing/group-sessions">‹ Group sessions</Link>
            <h2 className="mt-1 text-lg font-bold text-gray-900 dark:text-gray-100">{s.title} · {whenLine(s, s.timezone)?.split(' · ')[0]}</h2>
            <p className="text-sm text-gray-600 dark:text-gray-400">Facilitated by {s.facilitator?.name} · <span className="tabular-nums">{whenLine(s, s.timezone)?.split(' · ')[1]}</span> {s.timezone} · <StateWord session={s} /></p>
          </div>
          {canCancel(s) && (
            <button type="button" onClick={() => setCancelling(true)} className="inline-flex min-h-[44px] items-center rounded-md border border-[#B91C1C] bg-white px-3 text-sm font-semibold text-[#B91C1C] dark:border-[#F87171] dark:bg-gray-950 dark:text-[#F87171]" data-testid="hq-gs-cancel">
              Cancel session…
            </button>
          )}
        </div>
      </div>
      <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,22rem)]">
        <div className={`${CARD} p-4`} data-testid="hq-gs-who">
          <div className="mb-2 flex items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-gray-900 dark:text-gray-100">Who reserved · {s.reserved}</h3>
            {names.status === 'shown' && <button type="button" className={LINK} onClick={() => setNames({ status: 'hidden', value: null, error: null })} data-testid="hq-gs-hide">Hide names</button>}
          </div>
          {names.status === 'shown' ? (
            <>
              <p className="mb-2 flex items-start gap-2 rounded-md border border-gray-200 bg-gray-50 px-3 py-2 text-xs text-gray-600 dark:border-gray-800 dark:bg-gray-950 dark:text-gray-400"><Lock size={13} className="mt-0.5 shrink-0" aria-hidden="true" /> Shown to you as HQ; recorded in the audit log.</p>
              {!names.value.attendees.length ? <p className="text-sm text-gray-600 dark:text-gray-400">No seats are held.</p> : phone ? (
                <ul className="divide-y divide-gray-100 dark:divide-gray-800" data-testid="hq-gs-attendees">
                  {names.value.attendees.map((a, i) => (
                    <li key={`${a.email}-${i}`} className="py-2 text-sm">
                      <div className="text-gray-900 dark:text-gray-100">{a.name || <NotRecorded reason="No name on record" />}</div>
                      <div className="break-all text-gray-700 dark:text-gray-300">{a.email || <NotRecorded />}</div>
                      <div className="text-xs tabular-nums text-gray-500 dark:text-gray-400">Reserved {whenLine({ starts_at: a.reserved_at }, s.timezone) || <NotRecorded />}</div>
                    </li>
                  ))}
                </ul>
              ) : (
                <table className="w-full text-sm" data-testid="hq-gs-attendees">
                  <thead><tr className="text-left text-xs text-gray-500 dark:text-gray-400"><th scope="col" className="pb-1 pr-3">#</th><th scope="col" className="pb-1 pr-3">Name</th><th scope="col" className="pb-1 pr-3">Email</th><th scope="col" className="pb-1">Reserved</th></tr></thead>
                  <tbody>
                    {names.value.attendees.map((a, i) => (
                      <tr key={`${a.email}-${i}`} className="border-t border-gray-100 dark:border-gray-800">
                        <td className="py-1.5 pr-3 tabular-nums text-gray-500 dark:text-gray-400">{i + 1}</td>
                        <td className="py-1.5 pr-3 text-gray-900 dark:text-gray-100">{a.name || <NotRecorded reason="No name on record" />}</td>
                        <td className="py-1.5 pr-3 text-gray-800 dark:text-gray-200">{a.email || <NotRecorded />}</td>
                        <td className="py-1.5 tabular-nums text-gray-600 dark:text-gray-400">{whenLine({ starts_at: a.reserved_at }, s.timezone) || <NotRecorded />}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
              <p className="mt-2 text-xs text-gray-500 dark:text-gray-400" data-testid="hq-gs-recorded">
                Recorded: {names.value.recorded?.by?.name || 'you'} viewed who reserved, {whenLine({ starts_at: names.value.recorded?.at }, s.timezone) || <NotRecorded />} ({s.timezone}).
              </p>
            </>
          ) : (
            <div>
              <p className="text-sm text-gray-600 dark:text-gray-400">Names and emails stay hidden until you need them, for example to answer a member’s complaint or a facilitator’s question.</p>
              <button type="button" onClick={show} disabled={names.status === 'loading'} className="mt-2 inline-flex min-h-[44px] items-center rounded-md border border-gray-300 bg-white px-3 text-sm font-semibold text-gray-900 disabled:opacity-50 dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100" data-testid="hq-gs-show">
                {names.status === 'loading' ? 'Recording and reading…' : 'Show who reserved'}
              </button>
              <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">Opening the list records who looked and when.</p>
              {names.error && <p role="alert" className="mt-2 text-xs text-red-700 dark:text-red-300" data-testid="hq-gs-names-error">{names.error}</p>}
            </div>
          )}
        </div>
        <div className={`${CARD} p-4`}>
          <h3 className="mb-2 text-sm font-semibold text-gray-900 dark:text-gray-100">Details</h3>
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
            <dt className="text-gray-500 dark:text-gray-400">Kind</dt><dd className="text-gray-900 dark:text-gray-100">{s.support_type?.label}</dd>
            <dt className="text-gray-500 dark:text-gray-400">Language</dt><dd className="text-gray-900 dark:text-gray-100">{s.language}</dd>
            <dt className="text-gray-500 dark:text-gray-400">Seats</dt><dd className="text-gray-900 dark:text-gray-100">{seatLine(s)}</dd>
            <dt className="text-gray-500 dark:text-gray-400">Price</dt><dd className="text-gray-900 dark:text-gray-100">Free</dd>
            <dt className="text-gray-500 dark:text-gray-400">Members may cancel</dt><dd className="text-gray-900 dark:text-gray-100">{cutoffLine(s, s.timezone) || <NotRecorded />}</dd>
            <dt className="text-gray-500 dark:text-gray-400">Facilitator</dt><dd className="text-gray-900 dark:text-gray-100">{s.facilitator?.name}{facilitatorNote(s) ? ` · ${facilitatorNote(s)}` : ' · listed in the directory'}</dd>
            {s.state === 'cancelled' && (
              <>
                <dt className="text-gray-500 dark:text-gray-400">Cancelled by</dt><dd className="text-gray-900 dark:text-gray-100" data-testid="hq-gs-cancelled-by">{by || <NotRecorded reason="Cancelled before who cancelled was kept" />}</dd>
                <dt className="text-gray-500 dark:text-gray-400">Reason</dt><dd className="text-gray-900 dark:text-gray-100">{s.cancelled?.reason || <NotRecorded />}</dd>
              </>
            )}
          </dl>
        </div>
      </div>
      {cancelling && (
        <CancelFlow session={s} hq backTo="/admin/wellbeing/group-sessions" onClose={() => setCancelling(false)} onCancelled={load} onReload={load} />
      )}
    </div>
  );
}
