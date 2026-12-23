import { useId, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { runwayBridgeApi } from '../../../lib/api/runwayBridge.js';
import { userFacingRaiseError } from '../../../lib/raiseErrors.js';
import { StateChip } from '../../../ui/Honesty.jsx';
import { BTN, BTN_GHOST, EYEBROW, FIELD, LINK, MONO, MUTED, Skeleton, useRead } from './UseOfFundsParts';
import { BOOKS, chooseState, dayText, entityLabel, providerLabel, runwayHref, selection, shortDay, shortPrint } from './runwayBridgeModel.js';
import { ChoosePackSheet } from './RunwayBridgeSheets.jsx';
import { tabHref, TABS } from './useOfFundsModel';

/**
 * D10639 part 2 (#10639): what the Forecast and Compared pages share: the two
 * reads (the venture's books and revisions, then the revision shown), the
 * entity and revision pickers, the board-pack button that says why it is off,
 * and the page's whole-read states (RWR-07). The selection is in the address,
 * so both pages and the browser's Back agree on it.
 */
export function useRunway(projectId, api = runwayBridgeApi) {
  const [params, setParams] = useSearchParams();
  const all = useRead(() => api.overview(projectId), projectId ? `runway:${projectId}` : null);
  const data = Array.isArray(all.data?.entities) ? all.data : null;
  const { entity, revisions, revision } = selection(data, params);
  const one = useRead(() => api.revision(projectId, revision.uid), revision ? `runway-revision:${projectId}:${revision.uid}` : null);
  const saved = revision && one.data?.uid === revision.uid ? one.data : null;
  const set = (next) => setParams((p) => {
    const q = new URLSearchParams(p);
    for (const [k, v] of Object.entries(next)) { if (v) q.set(k, v); else q.delete(k); }
    return q;
  });
  const shown = revision ? saved && { view: saved.view, stale: saved.stale } : entity && { view: entity.view, stale: entity.stale };
  return {
    projectId, api, all, data, entity, revisions, revision, saved, shown, set, params,
    status: all.status === 'ready' && !data ? 'unreadable' : all.status,
    revisionFailed: !!revision && one.status === 'unreadable', retryRevision: one.reload, reload: all.reload,
  };
}

/** The whole read's states: loading keeps the shape, a failure is never "no cash", and nothing imported says where to import. */
export function RunwayGate({ r, search, children }) {
  const { status, all, data } = r;
  if (!data && status === 'loading') return <div role="status" aria-label="Loading the cash bridge"><Skeleton lines={5} testId="rwr-loading" /></div>;
  if (!data) {
    const refused = all.code === 'project_not_found';
    return (
      <section className={BOX} role="alert" data-testid={refused ? 'rwr-refused' : 'rwr-unavailable'}>
        <StateChip kind={refused ? 'refused' : 'unavailable'} className="w-fit" />
        <p className="m-0 text-[12.5px] text-axal-ink dark:text-gray-100">{refused
          ? 'You don’t have access to this venture’s runway. The read was refused. That is not a claim that nothing is recorded.'
          : 'The cash bridge could not be read just now. This is not a claim that there is no cash.'}</p>
        {refused ? null : <button type="button" className={`${BTN_GHOST} w-fit`} onClick={r.reload} disabled={status === 'loading'} data-testid="rwr-retry">{status === 'loading' ? 'Retrying…' : 'Retry'}</button>}
      </section>
    );
  }
  if (!data.entities.length) {
    return (
      <section className={BOX} data-testid="rwr-empty">
        <StateChip kind="not_recorded" label="None" className="w-fit" />
        <p className="m-0 text-[12.5px] text-axal-ink dark:text-gray-100">No accounting statement is imported for this venture, so there is no bridge to draw and no runway from it.</p>
        <p className={`m-0 text-[12.5px] ${MUTED}`}>Import one from <Link className={LINK} to={ledgerHref(search)}>Use of funds › Home › From your ledger</Link>. The Mercury balance alone is shown as Runway today, never as this forecast.</p>
      </section>
    );
  }
  return children;
}
export const BOX = 'flex min-w-0 flex-col gap-2 rounded-xl border border-axal-hairline bg-white px-4 py-3 dark:border-gray-800 dark:bg-gray-900';
export const ledgerHref = (search) => tabHref({ ...TABS[0], path: '' }, search);

/** A button that keeps its focus and its reason when it is off (RWR-08): `aria-disabled`, described by the sentence beside it. */
export function WhyButton({ state, onClick, children, className = BTN, testId, describedBy }) {
  return (
    <button type="button" className={`${className} ${state.ok ? '' : 'cursor-not-allowed opacity-50'}`} aria-disabled={state.ok ? undefined : 'true'} aria-describedby={state.ok ? undefined : describedBy}
      onClick={() => { if (state.ok) onClick(); }} data-testid={testId}>{children}</button>
  );
}

/** The two pages' heading: title, revision, the other page and the board pack. On a phone the two actions are the bar at the foot. */
export function RunwayHeading({ r, search, title, sub, page, phone, onChosen }) {
  const why = useId();
  const [open, setOpen] = useState(false);
  const { data, entity, revisions, revision } = r;
  const can = data ? chooseState(data, revision) : null;
  const other = page === 'forecast' ? 'compare' : 'forecast';
  const to = runwayHref(other, search, { entity: entity?.id, revision: revision?.uid || (revisions.length ? BOOKS : undefined) });
  const actions = data?.entities.length ? (
    <>
      <Link className={BTN_GHOST} to={to} data-testid={`rwr-to-${other}`}>{page === 'compare' ? 'Back to forecast' : phone ? 'Compare' : 'Compare scenarios'}</Link>
      <WhyButton state={can} onClick={() => setOpen(true)} testId="rwr-choose" describedBy={why}>Choose for board pack</WhyButton>
    </>
  ) : null;
  const reason = data?.entities.length && !can.ok ? <p id={why} className={`m-0 text-[12px] ${MUTED}`} data-testid="rwr-choose-why">{can.reason}{can.code === 'balance_stale' ? <> <Link className={LINK} to={ledgerHref(search)}>Refresh now</Link></> : null}</p> : null;
  return (
    <>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-0.5">
          <h2 className="m-0 text-[20px] font-extrabold tracking-tight text-axal-ink dark:text-gray-100">{title}</h2>
          <p className={`m-0 text-[12.5px] ${MUTED}`}>{sub}</p>
        </div>
        {phone || !actions ? null : <div className="flex flex-wrap items-end justify-end gap-2">{revisions.length ? <RevisionSelect r={r} /> : null}{actions}</div>}
      </div>
      {phone && data?.entities.length ? <div className="grid grid-cols-2 gap-2">{revisions.length ? <RevisionSelect r={r} phone /> : null}<EntitySelect r={r} /></div> : null}
      {phone && actions ? (
        <div className="sticky bottom-2 z-10 order-last flex flex-col gap-1.5 rounded-xl border border-axal-hairline bg-white p-2.5 shadow-md dark:border-gray-700 dark:bg-gray-950" data-testid="rwr-bar">
          {reason}<div className="flex gap-2 [&>*]:flex-1">{actions}</div>
        </div>
      ) : reason}
      {open ? <ChoosePackSheet r={r} onClose={() => setOpen(false)} onChosen={(c) => { setOpen(false); r.reload(); onChosen?.(c); }} /> : null}
    </>
  );
}

function RevisionSelect({ r, phone }) {
  return (
    <label className="flex min-w-0 flex-col gap-0.5"><span className={EYEBROW}>Revision</span>
      <select className={FIELD} value={r.revision?.uid || BOOKS} onChange={(e) => r.set({ entity: r.entity.id, revision: e.target.value })} data-testid="rwr-revision">
        {r.revisions.map((x) => <option key={x.uid} value={x.uid}>{`r${x.revision} · ${(phone ? shortDay : dayText)(x.saved_at)}`}</option>)}
        <option value={BOOKS}>Imports as they are now</option>
      </select></label>
  );
}
function EntitySelect({ r }) {
  return (
    <label className="flex min-w-0 flex-col gap-0.5"><span className={EYEBROW}>Entity</span>
      <select className={FIELD} value={r.entity.id} onChange={(e) => r.set({ entity: e.target.value, revision: null })} data-testid="rwr-entity">
        {r.data.entities.map((e) => <option key={e.id} value={e.id}>{`${e.currency} · ${e.entity_key} · ${providerLabel(e.provider)}`}</option>)}
      </select></label>
  );
}

/** The entity and currency switch, and what is on the page: the revision with its fingerprint, or the imports as they are. */
export function EntityBar({ r, phone }) {
  const { data, entity, revision, shown } = r;
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState(null);
  const next = (r.revisions[0]?.revision || 0) + 1;
  const save = async () => {
    setBusy(true); setNote(null);
    try {
      const out = await r.api.saveRevision(r.projectId, { entity: entity.id });
      setNote({ ok: true, text: out.state === 'unchanged' ? `Nothing changed since r${out.revision}, so no revision was saved.` : `Saved as r${out.revision}. Your ledger and imports are unchanged.` });
      r.set({ entity: entity.id, revision: out.uid }); r.reload();
    } catch (e) { setNote({ ok: false, text: userFacingRaiseError(e, { fallback: 'It was not saved: the save could not reach StudioOS. Try again.' }) }); }
    setBusy(false);
  };
  return (
    <div className="flex flex-col gap-2">
      {phone ? null : (
        <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Entity and currency">
          {data.entities.map((e) => (
            <button key={e.id} type="button" aria-pressed={e.id === entity.id} onClick={() => r.set({ entity: e.id, revision: null })} data-testid="rwr-entity-button"
              className={`inline-flex min-h-[34px] items-center gap-2 rounded-lg border px-3 text-[12.5px] font-bold text-axal-ink dark:text-gray-100 ${e.id === entity.id ? 'border-violet-300 bg-violet-50 dark:border-violet-700 dark:bg-violet-950' : 'border-axal-hairline bg-white dark:border-gray-700 dark:bg-gray-900'}`}>
              {entityLabel(e)}{e.view.runway.state === 'unresolved' ? <StateChip kind="partial" label="Unresolved" /> : null}
            </button>
          ))}
        </div>
      )}
      <div className={`flex flex-wrap items-center gap-x-3 gap-y-1 text-[12.5px] ${MUTED}`}>
        <span role="status" data-testid="rwr-showing">{revision
          ? <>Showing r{revision.revision} · assumptions <span className={MONO} title={revision.fingerprint}>{shortPrint(revision.fingerprint)}</span> · built from imports up to {dayText(revision.as_of)}</>
          : <>Showing the imports as they are now, up to {dayText(entity.view.books.as_of)}. This is not a saved revision.</>}</span>
        {shown?.stale.stale ? <StateChip kind="stale" age={`${shown.stale.age_days} days old`} /> : null}
        {data.viewer.owner && !revision ? <button type="button" className={BTN_GHOST} onClick={save} disabled={busy} data-testid="rwr-save">{busy ? 'Saving…' : `Save as r${next}`}</button> : null}
      </div>
      {note ? <p role={note.ok ? 'status' : 'alert'} className={`m-0 text-[12.5px] font-semibold ${note.ok ? 'text-emerald-700 dark:text-emerald-300' : 'text-red-700 dark:text-red-300'}`} data-testid="rwr-save-note">{note.text}</p> : null}
    </div>
  );
}

/** The revision's own read, while it loads or when it fails. */
export function RevisionGate({ r, children }) {
  if (r.shown) return children;
  if (r.revisionFailed) {
    return (
      <section className={BOX} role="alert" data-testid="rwr-revision-unavailable">
        <StateChip kind="unavailable" className="w-fit" />
        <p className="m-0 text-[12.5px] text-axal-ink dark:text-gray-100">r{r.revision.revision} could not be read, so none of its figures are shown.</p>
        <button type="button" className={`${BTN_GHOST} w-fit`} onClick={r.retryRevision}>Retry</button>
      </section>
    );
  }
  return <Skeleton lines={5} testId="rwr-revision-loading" />;
}
