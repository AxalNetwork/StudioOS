/**
 * D9796 (#9796) — the Publishing section of a connector's page, under
 * Companies (owner, Q1 A), built to PUB13 to PUB19 of `Grow v2 Publishing and
 * Corrections` (D9086). For [venture] ▾ and Refresh places; each place with its
 * audience and delete words, an On/Off switch with its word and glyph, and the
 * daily cap with Edit. Turn on (cap stepper, default 10, owner Q3 A), Turn off
 * and Edit the cap are dialogs that trap focus and return it to the control
 * that opened them; below 640px each is a bottom sheet.
 *
 * Reads `GET /api/publish/destinations?project=` and writes
 * `POST /destinations/refresh/:integrationUid` and `PUT /destinations/:uid`
 * (`publishApi`). Nothing here posts: a post still waits for the founder's
 * confirm in Publish to…
 *
 * PUB19: arriving from the sheet's "Turn on" (`?project=&place=` and the
 * router's `publishReturn` state), the place is highlighted and focused, and
 * after Turn on "← Back to Publish to…" returns to the page the sheet was on,
 * which reopens it on the kept draft.
 */
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { publishApi } from '../../lib/api/publish.js';
import { api } from '../../lib/api.js';
import { Unrecorded } from '../../ui';
import { tabbable, tabTarget } from '../../ui/lightboxFocus.js';
import { useEscapeClose } from '../../components/useEscapeClose.js';
import { BTN } from './AccountCenter';
import {
  CAP_ERROR, CAP_MAX, CAP_MIN, DEFAULT_CAP, INTRO, REFUSED, capBody, capLine, capOk, capTitle, connectionOf, foundLine, isX,
  mayPublish, notSavedLine, offLine, onLine, pickProject, placeName, placeWords, placesOf, refreshedLine, reopenState, sectionState,
  serviceName, todayLine, turnOffBody, turnOffTitle, turnOnBody, turnOnTitle, turnedOnLine,
} from './publishingModel';

const BOX = 'rounded-axal-sm border border-axal-hairline bg-white p-5 text-[13px] text-axal-ink dark:border-gray-800 dark:bg-gray-900 dark:text-gray-200';
const H2 = 'text-[15px] font-bold text-axal-ink dark:text-gray-100';
const MUTED = 'text-axal-muted dark:text-gray-400';
const EYEBROW = 'text-[10.5px] font-bold uppercase tracking-axal-label text-axal-muted dark:text-gray-400';
// The button is the 44px target on a phone; the track is drawn inside it.
const SWITCH = 'inline-flex flex-none items-center justify-center rounded-full focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-violet-600 aria-disabled:cursor-not-allowed aria-disabled:opacity-55 max-sm:h-11 max-sm:w-14';
const TRACK = 'relative inline-flex h-6 w-11 items-center rounded-full border transition-colors max-sm:h-7 max-sm:w-12';
const ALERT = 'm-0 flex items-start gap-2 rounded-axal-sm border border-red-200 bg-red-50 px-3 py-2 text-[12.5px] text-red-800 dark:border-red-900 dark:bg-red-950/40 dark:text-red-200';
const OK_LINE = 'm-0 flex items-center gap-2 rounded-axal-sm border border-emerald-200 bg-emerald-50 px-3 py-2 text-[12.5px] text-emerald-900 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-200';

const supportSession = () => { try { return !!globalThis.localStorage?.getItem('realUser'); } catch { return false; } };

/** The section, or nothing for a connector that cannot publish. */
export default function PublishingSection({ p, conn, publish = publishApi, listProjects = () => api.listProjects(), support = supportSession() }) {
  const location = useLocation();
  const search = new URLSearchParams(location.search);
  const requestedProject = search.get('project');
  const requestedPlace = search.get('place');
  const ret = location.state?.publishReturn || null;

  const [projects, setProjects] = useState({ status: 'loading', list: [] });
  const [projectId, setProjectId] = useState(null);
  const [read, setRead] = useState({ status: 'idle', data: null });
  const [refresh, setRefresh] = useState({ busy: false, found: null, error: '' });
  const [status, setStatus] = useState(null); // { tone: 'on' | 'off', text }
  const [rowError, setRowError] = useState({}); // uid → sentence
  const [saving, setSaving] = useState(null); // uid
  const [dialog, setDialog] = useState(null); // { kind, place, opener }
  const [turnedOnHere, setTurnedOnHere] = useState(null); // uid turned on during a PUB19 visit
  const readSeq = useRef(0);

  useEffect(() => {
    let alive = true;
    Promise.resolve().then(listProjects).then((list) => {
      if (!alive) return;
      const all = Array.isArray(list) ? list : [];
      setProjects({ status: 'ready', list: all });
      setProjectId(pickProject(all, requestedProject)?.id ?? null);
    }).catch(() => { if (alive) setProjects({ status: 'error', list: [] }); });
    return () => { alive = false; };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps -- the address's venture is read once, as the page lands

  const load = useCallback(() => {
    if (projectId == null) return;
    const mine = ++readSeq.current;
    setRead({ status: 'loading', data: null });
    publish.destinations(projectId)
      .then((data) => { if (mine === readSeq.current) setRead({ status: 'ready', data }); })
      .catch(() => { if (mine === readSeq.current) setRead({ status: 'error', data: null }); });
  }, [publish, projectId]);
  useEffect(() => { load(); }, [load]);

  const project = (projects.list || []).find((x) => String(x.id) === String(projectId)) || null;
  const venture = project?.name || 'this venture';
  const state = sectionState({ projects, read, conn, project, support });

  // PUB19: land on the place named in the address, once the places are drawn.
  const landed = useRef(false);
  useEffect(() => {
    if (landed.current || state !== 'ready' || !requestedPlace) return;
    landed.current = true;
    const el = typeof document !== 'undefined' ? document.getElementById(`publish-switch-${requestedPlace}`) : null;
    el?.scrollIntoView?.({ block: 'center' });
    el?.focus?.();
  }, [state, requestedPlace]);

  if (state === 'hidden') return null;
  if (!mayPublish(p?.key) && (state === 'loading' || state === 'no_venture' || state === 'unavailable')) return null;
  if (isX(p?.key)) return <XSection />;

  const places = placesOf(read, conn);
  const connection = connectionOf(read, conn);
  const ro = state === 'refused';
  const service = serviceName(p?.key);

  async function save(place, body, after) {
    setSaving(place.uid);
    setRowError((e) => ({ ...e, [place.uid]: '' }));
    try {
      const r = await publish.setDestination(place.uid, projectId, body);
      const next = r?.destination || { ...place, ...body };
      setRead((cur) => ({
        ...cur,
        data: {
          ...cur.data,
          connections: (cur.data?.connections || []).map((c) => (c.uid !== conn.uid ? c : {
            ...c, destinations: (c.destinations || []).map((d) => (d.uid === place.uid ? { ...d, ...next } : d)),
          })),
        },
      }));
      after?.(next);
      return true;
    } catch (e) {
      setRowError((x) => ({ ...x, [place.uid]: notSavedLine(e?.message || 'It could not be saved.', placeName(place), place.enabled) }));
      return false;
    } finally { setSaving(null); }
  }

  async function doRefresh() {
    if (refresh.busy || ro) return;
    setRefresh({ busy: true, found: null, error: '' });
    try {
      const r = await publish.refreshDestinations(conn.uid, projectId);
      setRefresh({ busy: false, found: Number(r?.listed ?? 0), error: '' });
      load();
    } catch (e) {
      setRefresh({ busy: false, found: null, error: e?.status === 409 || e?.status === 403 ? (e?.message || REFUSED.company_not_enabled) : `${service} did not answer. Your places and switches are as they were.` });
    }
  }

  const open = (kind, place, event) => setDialog({ kind, place, opener: event?.currentTarget || null });
  const closeDialog = () => {
    const opener = dialog?.opener;
    setDialog(null);
    setTimeout(() => opener?.focus?.(), 0);
  };

  return (
    <section id="publishing" data-testid="publishing-section" data-state={state} aria-labelledby="publishing-h" aria-busy={state === 'loading' ? 'true' : undefined}
      className={`${BOX} mx-5 mb-3 flex flex-col gap-3 scroll-mt-20`}>
      {ret && (
        <p role="status" className={OK_LINE} data-testid="publishing-from-sheet"><Glyph kind="ok" />From Publish to… · your draft is kept.</p>
      )}
      <div>
        <h2 id="publishing-h" className={`${H2} m-0`}>Publishing</h2>
        <p className="m-0 mt-1 text-[12.5px] text-axal-ink dark:text-gray-200">{INTRO}</p>
      </div>
      {renderBody()}
      {dialog?.kind === 'on' && (
        <TurnOnDialog place={dialog.place} venture={venture} onCancel={closeDialog}
          onConfirm={async (cap) => {
            const ok = await save(dialog.place, turnOnBody(cap), () => {
              setStatus({ tone: 'on', text: onLine(placeName(dialog.place), venture, cap) });
              if (ret) setTurnedOnHere(dialog.place.uid);
            });
            if (ok) closeDialog();
            return ok;
          }} />
      )}
      {dialog?.kind === 'off' && (
        <ConfirmDialog title={turnOffTitle(placeName(dialog.place), venture)} confirm="Turn off" onCancel={closeDialog} testId="publishing-off"
          onConfirm={async () => {
            const ok = await save(dialog.place, turnOffBody(), () => setStatus({ tone: 'off', text: offLine(placeName(dialog.place), venture) }));
            if (ok) closeDialog();
            return ok;
          }}>
          <p className="m-0 text-[13px] text-axal-ink dark:text-gray-200">Drafts are kept; sent posts stay where they are.</p>
          <p className={`m-0 text-[12.5px] ${MUTED}`}>Publish to… will show {placeName(dialog.place)} as “Off for this company” until you turn it on again.</p>
        </ConfirmDialog>
      )}
      {dialog?.kind === 'cap' && (
        <CapDialog place={dialog.place} venture={venture} onCancel={closeDialog}
          onConfirm={async (cap) => {
            const ok = await save(dialog.place, capBody(cap), () => setStatus({ tone: 'on', text: onLine(placeName(dialog.place), venture, cap) }));
            if (ok) closeDialog();
            return ok;
          }} />
      )}
    </section>
  );

  function renderBody() {
    if (state === 'no_venture') {
      return <Empty testId="publishing-no-venture"><p className="m-0 text-[13px]">Publishing is for a venture’s founder.</p></Empty>;
    }
    if (state === 'unavailable') {
      return (
        <Empty testId="publishing-unavailable">
          <p role="alert" className={ALERT}><Glyph kind="un" /><span className="flex-1">
            <b>Unavailable.</b> {projects.status === 'error' ? 'Your ventures could not be loaded.' : 'Places could not be loaded.'} Nothing changed.
          </span>
          <button type="button" className={BTN.ghost} onClick={() => (projects.status === 'error' ? globalThis.location?.reload?.() : load())} data-testid="publishing-retry">Try again</button></p>
        </Empty>
      );
    }
    return (
      <>
        {ro && <p className={`m-0 flex items-start gap-2 text-[12.5px] ${MUTED}`} data-testid="publishing-refused"><Glyph kind="rf" /><span><b>Refused.</b> {support ? REFUSED.support_session : REFUSED.publish_not_allowed}</span></p>}
        {renderToolbar()}
        {state === 'loading' && <Skeleton />}
        {state === 'not_enabled' && (
          <Empty testId="publishing-not-enabled">
            <p role="alert" className="m-0 flex items-start gap-2 rounded-axal-sm border border-amber-300 bg-amber-50 px-3 py-2 text-[12.5px] text-amber-900 dark:border-amber-700 dark:bg-amber-950/40 dark:text-amber-200">
              <Glyph kind="un" /><span>Switch {venture} on in Companies above first.</span>
            </p>
          </Empty>
        )}
        {state === 'none' && !ro && (
          <Empty testId="publishing-none">
            {refresh.found === 0
              ? <p className="m-0 text-[13px]">{service} lists no places for this sign-in. Check the account you connected with.</p>
              : <p className="m-0 text-[13px]">Refresh places to see what {service} lets you post to.</p>}
            <button type="button" className={`${BTN.primary} self-start`} onClick={doRefresh} disabled={refresh.busy} data-testid="publishing-refresh-empty">
              {refresh.busy ? 'Refreshing…' : refresh.found === 0 ? 'Refresh places again' : 'Refresh places'}
            </button>
            <p className={`m-0 text-[12px] ${MUTED}`}>New places arrive Off. Connecting switched nothing on.</p>
          </Empty>
        )}
        {ro && !places.length && <p className={`m-0 text-[13px] ${MUTED}`} data-testid="publishing-none-ro">No places for {venture} on this {service} connection.</p>}
        {(state === 'ready' || (ro && places.length > 0)) && (
          <ul className="m-0 flex list-none flex-col gap-0 overflow-hidden rounded-axal-sm border border-axal-hairline p-0 dark:border-gray-700" aria-label={`Places for ${venture}`} data-testid="publishing-places">
            {places.map((d) => renderPlace(d))}
          </ul>
        )}
        {refresh.error && <p role="alert" className={ALERT} data-testid="publishing-refresh-error"><Glyph kind="un" /><span className="flex-1">{refresh.error}</span></p>}
        {status && (
          <p role="status" className={status.tone === 'on' ? OK_LINE : `m-0 flex items-center gap-2 text-[12.5px] ${MUTED}`} data-testid="publishing-status">
            <Glyph kind={status.tone === 'on' ? 'ok' : 'off'} /><b>{status.tone === 'on' ? 'On' : 'Off'}</b><span>{status.text}</span>
          </p>
        )}
        {ret && turnedOnHere && (
          <Link to={ret.to || '/grow'} state={reopenState(ret)} className={`${BTN.primary} self-start`} data-testid="publishing-back-to-sheet">← Back to Publish to…</Link>
        )}
      </>
    );
  }

  function renderToolbar() {
    return (
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2" data-testid="publishing-toolbar">
        <label className="flex min-w-0 items-center gap-2 max-sm:w-full max-sm:flex-col max-sm:items-stretch">
          <span className={EYEBROW}>For</span>
          <select value={projectId ?? ''} disabled={ro || state === 'loading' || projects.list.length < 2}
            onChange={(e) => { setProjectId(e.target.value); setStatus(null); setRefresh({ busy: false, found: null, error: '' }); }}
            aria-label={`Venture: ${venture}. Places are switched on per company`}
            className="min-w-0 rounded-axal-sm border border-axal-hairline bg-white px-2.5 py-1.5 text-[13px] font-semibold text-axal-ink disabled:opacity-70 dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100 max-sm:min-h-[44px]"
            data-testid="publishing-venture">
            {projects.list.map((x) => <option key={x.id} value={x.id}>{x.name || `Venture ${x.id}`}</option>)}
          </select>
        </label>
        {!ro && state !== 'none' && state !== 'not_enabled' && (
          <button type="button" className={`${BTN.ghost} max-sm:w-full`} onClick={doRefresh} disabled={refresh.busy || state === 'loading'} aria-disabled={refresh.busy || undefined} data-testid="publishing-refresh">
            <Glyph kind="re" />{refresh.busy ? 'Refreshing…' : 'Refresh places'}
          </button>
        )}
        {refresh.found != null && refresh.found > 0 && <span role="status" className="text-[12.5px] font-semibold text-emerald-800 dark:text-emerald-300" data-testid="publishing-found">{foundLine(refresh.found)}</span>}
        {(state === 'ready' || state === 'none') && (
          <span className={`text-[12px] ${MUTED} sm:ml-auto`} data-testid="publishing-refreshed">
            {refreshedLine(connection) || <>Last refreshed: <Unrecorded reason="When this connection’s places were last refreshed is not recorded yet.">Not recorded</Unrecorded></>}
          </span>
        )}
      </div>
    );
  }

  function renderPlace(d) {
    const name = placeName(d);
    const busy = saving === d.uid;
    const highlighted = requestedPlace && d.uid === requestedPlace;
    const words = placeWords(d);
    const by = turnedOnLine(d);
    const today = todayLine(d);
    return (
      <li key={d.uid} className={`flex flex-col gap-2 border-t border-axal-hairline px-4 py-3 first:border-t-0 dark:border-gray-700 sm:grid sm:grid-cols-[minmax(0,1fr)_auto_auto] sm:items-center sm:gap-4 ${highlighted ? 'bg-violet-50 ring-2 ring-inset ring-violet-400 dark:bg-violet-500/10 dark:ring-violet-400/60' : ''}`}
        aria-busy={busy ? 'true' : undefined} data-testid={`publishing-place-${d.uid}`} data-on={d.enabled ? 'on' : 'off'} data-highlighted={highlighted ? 'true' : undefined}>
        <div className="flex min-w-0 flex-col gap-0.5">
          <b className="min-w-0 break-words text-[13.5px] text-axal-ink dark:text-gray-100">{name}</b>
          {words && <span className={`text-[12px] ${MUTED}`}>{words}</span>}
          {d.enabled && (
            <span className={`text-[12px] ${MUTED}`} data-testid={`publishing-by-${d.uid}`}>
              {by || <>Turned on by: <Unrecorded reason="Who turned this place on is not recorded yet.">Not recorded</Unrecorded></>}
            </span>
          )}
        </div>
        <div className="flex items-center gap-2 max-sm:justify-between">
          <button type="button" role="switch" id={`publish-switch-${d.uid}`} aria-checked={d.enabled ? 'true' : 'false'}
            aria-label={`Publishing to ${name} for ${venture}`} aria-disabled={ro || busy ? 'true' : undefined}
            onClick={(e) => { if (ro || busy) return; open(d.enabled ? 'off' : 'on', d, e); }}
            className={SWITCH} data-testid={`publishing-switch-${d.uid}`}>
            <span aria-hidden="true" className={`${TRACK} ${d.enabled ? 'border-violet-600 bg-violet-600 dark:border-violet-400 dark:bg-violet-500' : 'border-axal-hairline bg-gray-200 dark:border-gray-600 dark:bg-gray-700'}`}>
              <i className={`absolute h-[18px] w-[18px] rounded-full bg-white shadow transition-[left] max-sm:h-[22px] max-sm:w-[22px] ${d.enabled ? 'left-[22px] max-sm:left-[22px]' : 'left-[2px]'}`} />
            </span>
          </button>
          <b className={`inline-flex items-center gap-1 text-[12.5px] ${d.enabled ? 'text-emerald-800 dark:text-emerald-300' : MUTED}`} aria-hidden={busy ? undefined : 'true'}>
            {busy ? <><Glyph kind="pd" /><span role="status">Saving…</span></> : d.enabled ? <><Glyph kind="ok" />On</> : <><Glyph kind="off" />Off</>}
          </b>
        </div>
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[12.5px]">
          <span className={MUTED}>{capLine(d.daily_cap)}</span>
          {d.enabled && !ro && (
            <button type="button" className={`${BTN.link} max-sm:min-h-[44px]`} disabled={busy} onClick={(e) => open('cap', d, e)} aria-label={`Edit the daily cap for ${name}`} data-testid={`publishing-cap-edit-${d.uid}`}>Edit</button>
          )}
          {d.enabled && (
            <span className={`w-full text-[12px] ${MUTED}`} data-testid={`publishing-today-${d.uid}`}>
              {today || <>Today: <Unrecorded reason="Posts sent today are not counted here yet.">Not recorded</Unrecorded></>}
            </span>
          )}
        </div>
        {rowError[d.uid] && <p role="alert" className={`${ALERT} sm:col-span-3`} data-testid={`publishing-row-error-${d.uid}`}><Glyph kind="un" /><span>{rowError[d.uid]}</span></p>}
      </li>
    );
  }
}

/** The X row, at the top of Publishing (PUB14, X1 to X5's words). X is not a publish target on main (#8818): drawn as Not recorded, never a working control. */
function XSection() {
  return (
    <section id="publishing" data-testid="publishing-section" data-state="x_pending" aria-labelledby="publishing-h" className={`${BOX} mx-5 mb-3 flex flex-col gap-3`}>
      <div>
        <h2 id="publishing-h" className={`${H2} m-0`}>Publishing</h2>
        <p className="m-0 mt-1 text-[12.5px] text-axal-ink dark:text-gray-200">{INTRO}</p>
      </div>
      <div role="group" aria-labelledby="publishing-x" className="flex flex-col gap-1.5 rounded-axal-sm border border-axal-hairline p-3 dark:border-gray-700" data-testid="publishing-x-row">
        <b id="publishing-x" className="text-[13.5px] text-axal-ink dark:text-gray-100">Publishing to X: <Unrecorded reason="Whether X allowed posting is not read yet (#8818).">Not recorded</Unrecorded></b>
        <span className={`text-[12.5px] ${MUTED}`}>Off by default. Turn on publishing… signs in to X again to allow posting; reading stays as it is.</span>
        <button type="button" className={`${BTN.ghost} self-start`} aria-disabled="true" disabled title="Arrives with posting to X (#8818)">Turn on publishing…</button>
      </div>
    </section>
  );
}

function Empty({ children, testId }) {
  return <div className="flex flex-col gap-2 rounded-axal-sm border border-dashed border-axal-hairline px-4 py-4 dark:border-gray-700" data-testid={testId}>{children}</div>;
}

function Skeleton() {
  return (
    <ul className="m-0 flex list-none flex-col gap-0 rounded-axal-sm border border-axal-hairline p-0 dark:border-gray-700" aria-label="Loading places" data-testid="publishing-loading">
      {[0, 1].map((i) => (
        <li key={i} className="flex items-center gap-4 border-t border-axal-hairline px-4 py-3 first:border-t-0 dark:border-gray-700">
          <span className="flex flex-1 flex-col gap-1.5"><span className="h-3.5 w-[46%] rounded bg-gray-200 dark:bg-gray-700" /><span className="h-2.5 w-[70%] rounded bg-gray-200 dark:bg-gray-700" /></span>
          <span className="h-3 w-[120px] rounded bg-gray-200 dark:bg-gray-700" />
        </li>
      ))}
    </ul>
  );
}

/** Platform States glyphs (ST-00 to ST-14): every word has its glyph, never colour alone. */
function Glyph({ kind }) {
  const d = {
    ok: <path d="M2 6.5l2.5 2.5L10 3.5" fill="none" stroke="currentColor" strokeWidth="2" />,
    off: <circle cx="6" cy="6" r="4.2" fill="none" stroke="currentColor" strokeWidth="1.6" />,
    un: <><path d="M6 1.6v6" stroke="currentColor" strokeWidth="2.2" /><circle cx="6" cy="10.2" r="1.2" fill="currentColor" /></>,
    rf: <><circle cx="6" cy="6" r="4.6" fill="none" stroke="currentColor" strokeWidth="1.6" /><path d="M2.8 9.2l6.4-6.4" stroke="currentColor" strokeWidth="1.6" /></>,
    pd: <><circle cx="6" cy="6" r="4.5" fill="none" stroke="currentColor" strokeWidth="1.6" /><path d="M6 3.5V6l1.8 1.2" fill="none" stroke="currentColor" strokeWidth="1.5" /></>,
    re: <><path d="M9.8 4.4A4.2 4.2 0 1 0 10 7" fill="none" stroke="currentColor" strokeWidth="1.6" /><path d="M10.4 1.6v3.2H7.2" fill="none" stroke="currentColor" strokeWidth="1.6" /></>,
  }[kind];
  return <svg aria-hidden="true" width="11" height="11" viewBox="0 0 12 12" className="flex-none">{d}</svg>;
}

/** A dialog that traps focus, closes on Escape, and is a bottom sheet below 640px. The caller returns focus to its opener. */
function PubDialog({ title, testId, onCancel, initial, children, actions }) {
  const box = useRef(null);
  const id = useId();
  useEscapeClose(onCancel);
  useEffect(() => {
    const first = initial?.current || tabbable(box.current)[0] || box.current;
    first?.focus?.();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps -- focus lands once, when the dialog opens
  const onKeyDown = (e) => {
    if (e.key !== 'Tab') return;
    const targets = tabbable(box.current, document.activeElement);
    const next = tabTarget(targets, document.activeElement, e.shiftKey);
    if (next !== null && next >= 0) { e.preventDefault(); targets[next]?.focus(); }
  };
  return (
    <div className="fixed inset-0 z-[90] flex items-end justify-center bg-[rgba(24,24,27,.42)] sm:items-center sm:p-4 dark:bg-[rgba(3,7,18,.66)]" data-testid={`${testId}-backdrop`}
      onMouseDown={(e) => { if (e.target === e.currentTarget) onCancel(); }}>
      <div ref={box} role="dialog" aria-modal="true" aria-labelledby={`${id}-t`} onKeyDown={onKeyDown} tabIndex={-1}
        className="flex max-h-[90vh] w-full max-w-[460px] flex-col gap-3 overflow-y-auto rounded-t-2xl border border-axal-hairline bg-white p-5 shadow-[0_22px_60px_rgba(9,9,11,.18)] outline-none dark:border-gray-700 dark:bg-gray-900 sm:rounded-2xl sm:p-6"
        data-testid={testId}>
        <span aria-hidden="true" className="mx-auto h-1 w-10 rounded-full bg-axal-hairline sm:hidden dark:bg-gray-700" />
        <h2 id={`${id}-t`} className="m-0 text-[17px] font-extrabold tracking-[-.02em] text-axal-ink dark:text-gray-100">{title}</h2>
        {children}
        <div className="flex flex-col-reverse gap-2.5 sm:flex-row sm:justify-end">{actions}</div>
      </div>
    </div>
  );
}

function usePress(fn) {
  const [busy, setBusy] = useState(false);
  const held = useRef(false);
  const go = async (...a) => {
    if (held.current) return;
    held.current = true; setBusy(true);
    try { await fn(...a); } finally { held.current = false; setBusy(false); }
  };
  return { busy, go };
}

function ConfirmDialog({ title, confirm, onCancel, onConfirm, testId, children }) {
  const cancel = useRef(null);
  const press = usePress(onConfirm);
  return (
    <PubDialog title={title} testId={testId} onCancel={onCancel} initial={cancel} actions={(<>
      <button ref={cancel} type="button" className={BTN.ghost} onClick={onCancel} data-testid={`${testId}-cancel`}>Cancel</button>
      <button type="button" className={BTN.primary} disabled={press.busy} onClick={() => press.go()} data-testid={`${testId}-confirm`}>{press.busy ? 'Saving…' : confirm}</button>
    </>)}>
      {children}
    </PubDialog>
  );
}

/** − n + with a spinbutton, 1 to 10. A typed value outside the range is refused on the field, before anything is sent. */
function Stepper({ value, onChange, bad, inputRef }) {
  const n = Number(value);
  return (
    <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Daily cap">
      <button type="button" className={`${BTN.ghost} h-9 w-9 px-0 max-sm:h-11 max-sm:w-11`} aria-label="One fewer a day" disabled={!(n > CAP_MIN)} onClick={() => onChange(String(Math.max(CAP_MIN, (Number.isFinite(n) ? n : DEFAULT_CAP) - 1)))}>−</button>
      <input ref={inputRef} type="text" inputMode="numeric" role="spinbutton" aria-valuemin={CAP_MIN} aria-valuemax={CAP_MAX} aria-valuenow={Number.isFinite(n) ? n : undefined}
        aria-invalid={bad ? 'true' : undefined} aria-label="Posts a day" value={value}
        onChange={(e) => onChange(e.target.value.replace(/[^\d]/g, '').slice(0, 3))}
        onKeyDown={(e) => {
          if (e.key === 'ArrowUp') { e.preventDefault(); onChange(String(Math.min(CAP_MAX, (Number.isFinite(n) ? n : 0) + 1))); }
          if (e.key === 'ArrowDown') { e.preventDefault(); onChange(String(Math.max(CAP_MIN, (Number.isFinite(n) ? n : 2) - 1))); }
        }}
        className={`h-9 w-14 rounded-axal-sm border bg-white text-center font-mono text-[15px] font-bold text-axal-ink dark:bg-gray-900 dark:text-gray-100 max-sm:h-11 ${bad ? 'border-red-500 dark:border-red-400' : 'border-axal-hairline dark:border-gray-700'}`}
        data-testid="publishing-cap-input" />
      <button type="button" className={`${BTN.ghost} h-9 w-9 px-0 max-sm:h-11 max-sm:w-11`} aria-label="One more a day" disabled={!(n < CAP_MAX)} onClick={() => onChange(String(Math.min(CAP_MAX, (Number.isFinite(n) ? n : 0) + 1)))}>+</button>
      <span className={`text-[12px] ${MUTED}`}>posts a day · at most {CAP_MAX} a day, Axal VC’s limit</span>
    </div>
  );
}

function CapFields({ value, setValue, tried, inputRef }) {
  const bad = tried && !capOk(Number(value));
  return (
    <>
      <span className={EYEBROW}>Daily cap</span>
      <Stepper value={value} onChange={setValue} bad={bad} inputRef={inputRef} />
      {bad && <p role="alert" className={ALERT} data-testid="publishing-cap-error"><Glyph kind="un" /><span>{CAP_ERROR}</span></p>}
    </>
  );
}

function TurnOnDialog({ place, venture, onCancel, onConfirm }) {
  const [value, setValue] = useState(String(DEFAULT_CAP));
  const [tried, setTried] = useState(false);
  const input = useRef(null);
  const press = usePress(async () => {
    setTried(true);
    const cap = Number(value);
    if (!capOk(cap)) return;
    await onConfirm(cap);
  });
  const words = placeWords(place);
  return (
    <PubDialog title={turnOnTitle(placeName(place), venture)} testId="publishing-on" onCancel={onCancel} initial={input} actions={(<>
      <button type="button" className={BTN.ghost} onClick={onCancel} data-testid="publishing-on-cancel">Cancel</button>
      <button type="button" className={BTN.primary} disabled={press.busy} onClick={() => press.go()} data-testid="publishing-on-confirm">{press.busy ? 'Turning on…' : 'Turn on'}</button>
    </>)}>
      {words && (
        <dl className="m-0 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-[12.5px]">
          <dt className={MUTED}>Who sees a post</dt><dd className="m-0 text-axal-ink dark:text-gray-200">{place?.audience || <Unrecorded reason="The service gave no audience.">Not recorded</Unrecorded>}</dd>
          <dt className={MUTED}>Deleting later</dt><dd className="m-0 text-axal-ink dark:text-gray-200">{words.split(' · ').slice(-1)[0]}</dd>
        </dl>
      )}
      <p className="m-0 text-[13px] text-axal-ink dark:text-gray-200">Posts still go out only when you confirm each one.</p>
      <CapFields value={value} setValue={(v) => { setValue(v); }} tried={tried} inputRef={input} />
    </PubDialog>
  );
}

function CapDialog({ place, venture, onCancel, onConfirm }) {
  const [value, setValue] = useState(String(place?.daily_cap ?? DEFAULT_CAP));
  const [tried, setTried] = useState(false);
  const input = useRef(null);
  const press = usePress(async () => {
    setTried(true);
    const cap = Number(value);
    if (!capOk(cap)) return;
    await onConfirm(cap);
  });
  return (
    <PubDialog title={capTitle(placeName(place))} testId="publishing-cap" onCancel={onCancel} initial={input} actions={(<>
      <button type="button" className={BTN.ghost} onClick={onCancel} data-testid="publishing-cap-cancel">Cancel</button>
      <button type="button" className={BTN.primary} disabled={press.busy} onClick={() => press.go()} data-testid="publishing-cap-save">{press.busy ? 'Saving…' : 'Save cap'}</button>
    </>)}>
      <p className={`m-0 text-[12.5px] ${MUTED}`}>For {venture} only. The place stays on.</p>
      <CapFields value={value} setValue={setValue} tried={tried} inputRef={input} />
    </PubDialog>
  );
}
