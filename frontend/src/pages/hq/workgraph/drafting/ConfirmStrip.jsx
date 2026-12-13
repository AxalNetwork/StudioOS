import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Sheet } from '../../../../ui';
import { adminWorkgraphDraftingApi as api } from '../../../../lib/api/adminWorkgraphDrafting.js';
import { BTN, PRIMARY, SMALL, FOCUS, useRead, Uid, Digest, Refusal } from './draftingParts';
import { assetPath, newKey, refusalOf } from './draftingModel';
import { STRIP_KINDS, stripWanted, stripState, stripTitle, unreadableWhy, confirmBody, draftingListFor } from './confirmStripModel';

/**
 * D5582 part 7 (#5582): the Super Admin Confirm publication strip, boards WG-15A to WG-15C and WG-18G of the "WorkGraph
 * Frozen Export and Confirm" canvas (D5580-p6), drawn on the three domain screens beside the unchanged founder, HQ
 * author and partner views. Each screen loads it lazily, only for a Super Admin; the lookup it reads answers
 * `drafting_unavailable` off the HQ preview deployment, and then the strip draws nothing at all.
 *
 * It reads the record's asset and head and the saved version's digest (GET /api/admin/workgraph/drafting-assets/
 * domain/:kind/:id). Confirm publication opens a sheet that names the saved version, its full digest and the head the
 * strip read, and sends exactly those: a moved head or a different digest is refused by the Worker and nothing is
 * written. The write asks for the two-step check through `request()`. Clause reservations are not listed here (no
 * route lists them); a template whose clauses need them is refused with `clause_lease_required`, and the strip links
 * the drafting page, where reservations are taken.
 */
export default function ConfirmStrip({ user, kind, sourceId, testId = 'workgraph-strip' }) {
  // The domain screens import this lazily, behind their own Super Admin check, so the strip's code and its read stay
  // out of the founder's, HQ author's and partner's page. This repeats the whole check before anything is read.
  if (!stripWanted(user, kind, sourceId)) return null;
  return <LoadedStrip kind={kind} sourceId={String(sourceId)} testId={testId} />;
}

function LoadedStrip({ kind, sourceId, testId }) {
  const read = useRead(() => api.domain(kind, sourceId), [kind, sourceId]);
  const st = stripState(read.read, read.error);
  const [sheet, setSheet] = useState(false);
  const [done, setDone] = useState(null);
  const opener = useRef(null);
  if (st.kind === 'hidden') return null;
  const reload = () => { setDone(null); read.reload(); };
  return (
    <>
      <StripView kind={kind} st={st} testId={testId} done={done} opener={opener} onConfirm={() => setSheet(true)} onReload={reload} />
      {sheet && st.kind === 'confirm' && (
        <ConfirmSavedSheet kind={kind} state={st} opener={opener} testId={testId}
          onClose={() => setSheet(false)}
          onConfirmed={(res) => { setSheet(false); setDone(res); read.reload(); }}
          onReload={() => { setSheet(false); reload(); }} />
      )}
    </>
  );
}

const LABEL = 'flex flex-wrap items-center gap-2 font-mono text-[10px] font-bold uppercase tracking-[.06em]';

/** The strip as drawn for one state (WG-15A to WG-15C; collapsible on a phone, WG-18G). Pure over its props. */
export function StripView({ kind, st, testId = 'workgraph-strip', done = null, opener = null, onConfirm, onReload, initiallyOpen = true }) {
  const [open, setOpen] = useState(initiallyOpen);
  const k = STRIP_KINDS[kind];
  const label = (
    <span className="flex flex-wrap items-center gap-2"><span aria-hidden="true">◆</span>WorkGraph · only Super Admins on preview see this
      <span className="rounded-full border border-axal-hairline px-1.5 py-px text-[9.5px] text-axal-muted dark:border-gray-700 dark:text-gray-400">{k.board} · preview</span></span>
  );
  return (
    <section role="region" aria-label="WorkGraph, shown to Super Admins only" data-testid={testId} data-state={st.kind}
      className="flex flex-col gap-2 rounded-[10px] border-[1.5px] border-l-[5px] border-axal-ink bg-white px-3.5 py-2.5 text-[12.5px] leading-[1.45] text-axal-ink dark:border-gray-200 dark:bg-gray-900 dark:text-gray-100">
      <span className={`hidden sm:flex ${LABEL}`}>{label}</span>
      <button type="button" aria-expanded={open} onClick={() => setOpen((v) => !v)} data-testid={`${testId}-toggle`}
        className={`flex min-h-[44px] items-center justify-between gap-2 bg-transparent p-0 text-left sm:hidden ${LABEL} ${FOCUS}`}>
        {label}<span aria-hidden="true">{open ? '▴' : '▾'}</span>
      </button>
      <div className={`${open ? 'grid' : 'hidden sm:grid'} grid-cols-1 items-center gap-x-3.5 gap-y-2 sm:grid-cols-[minmax(0,1fr)_auto]`} data-testid={`${testId}-body`}>
        <div className="flex min-w-0 flex-col gap-1">
          <b className="text-[13.5px]" data-testid={`${testId}-title`}>{stripTitle(st, kind)}</b>
          {st.kind === 'loading' && <span className="h-3 w-48 animate-pulse rounded bg-axal-hairline dark:bg-gray-800" aria-hidden="true" />}
          {(st.kind === 'confirm' || st.kind === 'head' || st.kind === 'unreadable') && (
            <span className="flex flex-wrap items-center gap-x-1.5 gap-y-1">
              Head {st.asset.headSeq} <Uid>{st.asset.headRevisionUid}</Uid>
              {st.kind === 'confirm' && <> · digest to confirm <span data-testid={`${testId}-digest`}><Digest value={st.saved.digest} /></span></>}
              {st.kind === 'head' && <> · digest <Digest value={st.asset.digest} /></>}
            </span>
          )}
          {st.kind === 'unreadable' && <span className={SMALL}>{unreadableWhy(kind)}</span>}
          {st.kind === 'unregistered' && <span className={SMALL}>Nothing waits in WorkGraph for this record. Register it on the drafting page to confirm its saved versions.</span>}
          {kind === 'legal_template' && st.kind === 'confirm' && <span className={SMALL}>Needs counsel. With clause reservations on, each clause needs your reservation, taken on the drafting page.</span>}
          {st.kind === 'refused' && <Refusal refusal={st.refusal} onReload={onReload} />}
          {done && <span role="status" className="font-semibold text-emerald-800 dark:text-emerald-300" data-testid={`${testId}-done`}><span aria-hidden="true">✓ </span>Publication confirmed{done.headSeq ? ` · head ${done.headSeq}` : ''}. <Uid>{done.revisionUid}</Uid></span>}
        </div>
        <div className="flex flex-col items-stretch gap-1 sm:items-end">
          {st.kind === 'confirm' && <>
            <button ref={opener} type="button" className={`${PRIMARY} w-full sm:w-auto`} onClick={onConfirm} data-testid={`${testId}-confirm`}>Confirm publication</button>
            <span className={SMALL}>asks for a two-step check</span>
          </>}
          {st.kind === 'unregistered' && <Link className={BTN} to={draftingListFor(kind)} data-testid={`${testId}-register`}>Open drafting</Link>}
          {(st.kind === 'head' || st.kind === 'unreadable') && <Link className={BTN} to={assetPath(st.asset.assetUid)} data-testid={`${testId}-asset`}>Open on the drafting page</Link>}
        </div>
      </div>
    </section>
  );
}

export function ConfirmSavedSheet({ kind, state, opener, testId, onClose, onConfirmed, onReload }) {
  const k = STRIP_KINDS[kind];
  const [reviewed, setReviewed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState(null);
  const key = useRef(newKey('drafting-strip-confirm'));
  useEffect(() => { key.current = newKey('drafting-strip-confirm'); }, [state.saved.digest, state.asset.headRevisionUid]);
  const submit = async (e) => {
    e.preventDefault();
    const body = confirmBody(state, key.current);
    if (!reviewed || busy || !body) return;
    setBusy(true); setRefusal(null);
    try { onConfirmed(await api.confirm(state.asset.assetUid, body)); } catch (err) { setRefusal(refusalOf(err)); setBusy(false); }
  };
  return (
    <Sheet title={`Confirm publication · ${k.saved} ${state.saved.publishedId}`} label="Confirm a saved domain version" width={560}
      testId={`${testId}-sheet`} onClose={onClose} returnFocusTo={opener}>
      <form onSubmit={submit} className="flex flex-col gap-3 px-5 py-4">
        <p className="text-[13px] text-axal-ink dark:text-gray-100">Records the version saved on this screen ({k.where}) as the next WorkGraph head. A different digest, or a head that moved since this strip read it, is refused and nothing is written.</p>
        <dl className="flex flex-col gap-1 text-[12px]">
          <div className="grid grid-cols-[120px_minmax(0,1fr)] gap-2"><dt className="text-axal-muted dark:text-gray-400">{k.saved}</dt><dd className="font-mono">{state.saved.publishedId}</dd></div>
          <div className="grid grid-cols-[120px_minmax(0,1fr)] gap-2"><dt className="text-axal-muted dark:text-gray-400">Digest</dt><dd className="break-all font-mono text-[11px]" data-testid={`${testId}-full-digest`}>{state.saved.digest}</dd></div>
          <div className="grid grid-cols-[120px_minmax(0,1fr)] gap-2"><dt className="text-axal-muted dark:text-gray-400">Expected head</dt><dd>{state.asset.headSeq} <Uid>{state.asset.headRevisionUid}</Uid></dd></div>
        </dl>
        <label className="flex items-start gap-2 text-[12.5px] font-semibold">
          <input type="checkbox" className="mt-0.5 h-4 w-4" checked={reviewed} onChange={(e) => setReviewed(e.target.checked)} data-testid={`${testId}-reviewed`} />
          <span>I reviewed {k.saved.toLowerCase()} {state.saved.publishedId} on this screen, and approve this digest.</span>
        </label>
        <p className={SMALL}>Asks for your two-step code if your last check has lapsed.</p>
        <Refusal refusal={refusal} onReload={onReload} />
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" className={BTN} onClick={onClose}>Cancel</button>
          <button type="submit" className={PRIMARY} disabled={!reviewed || busy} data-testid={`${testId}-submit`}>{busy ? 'Confirming…' : 'Confirm publication'}</button>
        </div>
      </form>
    </Sheet>
  );
}
