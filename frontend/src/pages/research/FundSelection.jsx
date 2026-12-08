/**
 * D7856 (#7856, canvas boards RCF05, RCF05B, RCF05C, RCF06B, RCF07D, RCF08B) — the fund directory's selection: a
 * tick on each row, the bar (N selected, on this page and on other pages, Review, Clear, Save N to shortlist), the
 * Review sheet, and the outcome of the one bulk save (#7845's `POST /api/research/fund-shortlist`).
 *
 * The cap is stated before anything is ticked. A control that cannot act stays focusable with `aria-disabled` and
 * says why in visible text. The save keeps one request id for one selection, so "Check save status" and Try again
 * ask about the same request; any refusal saves nothing and keeps the selection. The logic is `fundSelectionRead.js`.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import Sheet from '../../ui/Sheet.jsx';
import { researchFundShortlistApi } from '../../lib/api/researchFundShortlist.js';
import {
  FULL_LINE, FUND_SELECTION_MAX, KEPT_LINE, LIMIT_LINE, listNames, removableOf, removePicks, runCheck,
  runSave, saveGate, selectionCounts, togglePick,
} from './fundSelectionRead.js';

const QUIET = 'inline-flex min-h-[44px] items-center justify-center rounded-lg px-2 text-[12px] font-semibold text-axal-muted underline sm:min-h-[32px] dark:text-gray-400';
const SECONDARY = 'inline-flex min-h-[44px] items-center justify-center rounded-lg border border-axal-hairline bg-white px-3 text-[12px] font-semibold text-axal-ink hover:bg-axal-ground aria-disabled:cursor-not-allowed aria-disabled:opacity-50 sm:min-h-[32px] dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100 dark:hover:bg-gray-800';
const PRIMARY = 'inline-flex min-h-[44px] items-center justify-center rounded-lg bg-violet-700 px-3 text-[12px] font-semibold text-white hover:bg-violet-800 aria-disabled:cursor-not-allowed aria-disabled:opacity-50 sm:min-h-[32px] dark:bg-violet-600 dark:hover:bg-violet-500';

/** A button that stays focusable when it cannot act, and says why through `describedBy`. */
function GatedButton({ can, describedBy, onClick, className, children, buttonRef, testId }) {
  return (
    <button type="button" ref={buttonRef} className={className} data-testid={testId}
      aria-disabled={can ? undefined : 'true'} aria-describedby={can ? undefined : describedBy}
      onClick={(e) => { if (can) onClick?.(e); }}>
      {children}
    </button>
  );
}

/**
 * The tick on a row. At the cap an unticked row's box stays focusable, refuses, and points at the line saying why.
 */
export function SelectBox({ item, picked, full, onToggle, className = '' }) {
  const blocked = full && !picked;
  return (
    <span className={`inline-flex h-11 w-11 shrink-0 items-center justify-center sm:h-8 sm:w-8 ${className}`}>
      <input type="checkbox" checked={picked} data-testid={`fund-select-${item.uid}`}
        aria-label={`Select ${item.name || item.uid}`} aria-disabled={blocked ? 'true' : undefined}
        aria-describedby={blocked ? 'fund-selection-full' : undefined}
        onChange={() => onToggle(item)}
        className="h-4 w-4 cursor-pointer rounded border-axal-hairline accent-violet-700 aria-disabled:cursor-not-allowed dark:border-gray-600 dark:accent-violet-400" />
    </span>
  );
}

/** Before anything is ticked: what ticking does and the limit, so both are known first (RCF05). */
export function FundSelectionHint() {
  return (
    <p className="text-[12px] text-axal-muted dark:text-gray-400" data-testid="fund-selection-hint">
      Tick records to save them together · {LIMIT_LINE}
    </p>
  );
}

/** The bar (RCF05B; on a phone RCF08B, above Sort and Filters). */
export function FundSelectionBar({ picks, pageUids, gate, busy, full, onReview, onClear, onSave, saveRef, reviewRef }) {
  const { count, onPage, elsewhere } = selectionCounts(picks, pageUids);
  return (
    <div role="region" aria-label="Selected funds" data-testid="fund-selection"
      className="sticky bottom-[calc(var(--mobile-tabbar-h,0px)+76px)] z-20 flex flex-col gap-1.5 rounded-xl border border-axal-hairline bg-white px-3 py-2 shadow-lg sm:bottom-3 dark:border-gray-700 dark:bg-gray-900">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-[12.5px] text-axal-ink dark:text-gray-100" aria-live="polite" data-testid="fund-selection-count">
          <b>{count}</b> selected · <b>{onPage}</b> on this page, <b>{elsewhere}</b> on other pages
        </span>
        <button type="button" ref={reviewRef} onClick={onReview} className={QUIET} disabled={busy} data-testid="button-fund-selection-review">Review selection</button>
        <button type="button" onClick={onClear} className={QUIET} disabled={busy} data-testid="button-fund-selection-clear">Clear</button>
        <GatedButton can={gate.can} describedBy="fund-selection-why" onClick={onSave} className={PRIMARY} buttonRef={saveRef} testId="button-fund-selection-save">
          {busy ? `Saving ${count}…` : `Save ${count} to shortlist`}
        </GatedButton>
      </div>
      <span className="text-[11.5px] text-axal-muted dark:text-gray-400" data-testid="fund-selection-kept">{KEPT_LINE}</span>
      {gate.why ? <span id="fund-selection-why" className="text-[12px] font-semibold text-axal-muted dark:text-gray-400" data-testid="fund-selection-why">{gate.why}</span> : null}
      {full ? <span id="fund-selection-full" className="text-[12px] font-semibold text-amber-800 dark:text-amber-300" data-testid="fund-selection-full">{FULL_LINE}</span> : null}
    </div>
  );
}

/** Review selection (RCF05C): every pick in the order ticked, with its page and Remove; Clear all and Save. */
export function ReviewFundSelection({ picks, gate, busy, onRemove, onClear, onSave, onClose, returnFocusTo }) {
  const heading = useRef(null);
  const removers = useRef([]);
  const focusAt = useRef(null);
  useEffect(() => {
    if (focusAt.current == null) return;
    const i = focusAt.current;
    focusAt.current = null;
    (removers.current[i] || heading.current)?.focus?.();
  }, [picks.length]);
  const remove = (uid, i) => {
    focusAt.current = i < picks.length - 1 ? i : null;
    if (focusAt.current == null) heading.current?.focus?.();
    onRemove(uid);
  };
  const footer = (
    <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
      <button type="button" className={SECONDARY} onClick={onClear} disabled={busy} data-testid="button-fund-review-clear">Clear all</button>
      <GatedButton can={gate.can} describedBy="fund-review-why" onClick={onSave} className={PRIMARY} testId="button-fund-review-save">
        {busy ? `Saving ${picks.length}…` : `Save ${picks.length} to shortlist`}
      </GatedButton>
    </div>
  );
  return (
    <Sheet label={`Your selection · ${picks.length}`} eyebrow="Review selection" title={`Your selection · ${picks.length}`} onClose={onClose}
      phone="sheet" width={480} testId="fund-review-selection" returnFocusTo={returnFocusTo} footer={footer}>
      <div className="flex flex-col gap-3 px-5 pb-5 pt-1">
        <p className="text-[12.5px] text-axal-muted dark:text-gray-400">{KEPT_LINE}. {LIMIT_LINE}</p>
        {gate.why ? <p id="fund-review-why" className="text-[12px] font-semibold text-axal-muted dark:text-gray-400">{gate.why}</p> : null}
        <h3 ref={heading} tabIndex={-1} className="text-[12.5px] font-bold text-axal-ink focus:outline-none dark:text-white">Selected records</h3>
        {!picks.length ? <p className="text-[12.5px] text-axal-muted dark:text-gray-400" data-testid="fund-review-empty">Nothing is selected.</p> : (
          <ol className="flex flex-col divide-y divide-axal-hairline rounded-lg border border-axal-hairline dark:divide-gray-800 dark:border-gray-700" data-testid="fund-review-list">
            {picks.map((p, i) => (
              <li key={p.uid} className="flex items-center gap-3 px-3 py-2" data-testid={`fund-review-${p.uid}`}>
                <span className="w-5 shrink-0 text-right font-mono text-[12px] text-axal-muted dark:text-gray-400">{i + 1}</span>
                <span className="min-w-0 flex-1">
                  <b className="block truncate text-[13px] text-axal-ink dark:text-gray-100">{p.name}</b>
                  {Number.isFinite(p.page) ? <small className="text-[11.5px] text-axal-muted dark:text-gray-400">page {p.page}</small> : null}
                </span>
                <button type="button" ref={(el) => { removers.current[i] = el; }} className={SECONDARY} onClick={() => remove(p.uid, i)} disabled={busy}
                  aria-label={`Remove ${p.name} from the selection`} data-testid={`button-fund-review-remove-${p.uid}`}>Remove</button>
              </li>
            ))}
          </ol>
        )}
      </div>
    </Sheet>
  );
}

const TONE = {
  ok: 'border-emerald-200 bg-emerald-50 text-emerald-900 dark:border-emerald-900 dark:bg-emerald-950/30 dark:text-emerald-200',
  warn: 'border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-200',
  bad: 'border-red-200 bg-red-50 text-red-900 dark:border-red-900 dark:bg-red-950/30 dark:text-red-200',
};

/** The words for an outcome. Every kind but `saved` says nothing was saved. */
export function outcomeCopy(outcome) {
  const n = outcome.count;
  const names = listNames(outcome.records || []);
  const one = (outcome.records || []).length === 1;
  switch (outcome.kind) {
    case 'saved': {
      const s = outcome.saved.length, a = outcome.already.length;
      return { tone: 'ok', title: `Saved ${s} to your shortlist${a ? ` · ${a} already saved` : ''}.` };
    }
    case 'withdrawn':
      return { tone: 'warn', title: `Nothing was saved. ${names} ${one ? 'was' : 'were'} withdrawn from ${(outcome.sources[0]?.title || outcome.sources[0]?.name) ? `the list “${outcome.sources[0].title || outcome.sources[0].name}”` : 'its source list'}.`,
        body: `Your selection of ${n} is kept.`, remove: one ? 'Remove it and save again' : 'Remove them and save again' };
    case 'not_in_directory':
      return { tone: 'warn', title: `Nothing was saved. The directory no longer holds ${names}.`, body: `Your selection of ${n} is kept.`,
        remove: one ? 'Remove it and save again' : 'Remove them and save again' };
    case 'kind_refused':
      return { tone: 'warn', title: `Nothing was saved. ${names} cannot be saved to a shortlist.`, body: `Your selection of ${n} is kept.`,
        remove: one ? 'Remove it and save again' : 'Remove them and save again' };
    case 'unknown':
      return { tone: 'warn', title: 'The save may not have finished.', body: `Check its status before saving again. Your selection of ${n} is kept.`, check: true };
    default:
      return { tone: 'bad', title: 'Not saved. Nothing was added to your shortlist.', body: `Your selection of ${n} is kept.`, retry: true };
  }
}

/** The outcome (RCF06B saved, RCF07D refused or unknown), with the one next step each allows. */
export function FundSelectionOutcome({ outcome, busy, onRemoveAndSave, onCheck, onRetry, onDismiss }) {
  const heading = useRef(null);
  useEffect(() => { heading.current?.focus?.(); }, [outcome]);
  const copy = outcomeCopy(outcome);
  return (
    <div role={copy.tone === 'ok' ? 'status' : 'alert'} data-testid="fund-selection-outcome" data-kind={outcome.kind}
      className={`space-y-2 rounded-lg border px-3 py-2 text-[12.5px] ${TONE[copy.tone]}`}>
      <p ref={heading} tabIndex={-1} className="font-bold outline-none focus-visible:ring-2 focus-visible:ring-violet-600 dark:focus-visible:ring-violet-400">{copy.title}</p>
      {copy.body ? <p>{copy.body}</p> : null}
      {outcome.kind === 'saved' ? (
        <ul className="space-y-0.5" data-testid="fund-selection-saved">
          {[...outcome.saved, ...outcome.already].map((r) => (
            <li key={`${r.state}-${r.id}`} className="flex flex-wrap gap-x-2">
              <span className="font-semibold">{r.name || 'A dossier no longer held'}</span>
              <span>{r.state === 'already_saved' ? 'Already saved' : r.state === 'no_longer_held' ? 'No longer on your shortlist' : 'Saved'}</span>
            </li>
          ))}
        </ul>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        {outcome.kind === 'saved' ? <Link to="/research/funds" className="inline-flex min-h-[44px] items-center font-semibold underline sm:min-h-0" data-testid="fund-selection-open-mine">Open My funds →</Link> : null}
        {copy.remove && outcome.remaining > 0 ? <button type="button" className={SECONDARY} disabled={busy} onClick={onRemoveAndSave} data-testid="button-fund-selection-remove-save">{copy.remove}</button> : null}
        {copy.remove && outcome.remaining === 0 ? <span>Nothing else is selected.</span> : null}
        {copy.check ? <button type="button" className={SECONDARY} disabled={busy} onClick={onCheck} data-testid="button-fund-selection-check">{busy ? 'Checking…' : 'Check save status'}</button> : null}
        {copy.retry ? <button type="button" className={SECONDARY} disabled={busy} onClick={onRetry} data-testid="button-fund-selection-retry">Try again</button> : null}
        <button type="button" className={QUIET} onClick={onDismiss} data-testid="button-fund-selection-dismiss">Dismiss</button>
      </div>
    </div>
  );
}

/**
 * The selection's state and its one save. `listState` is FundsZone's read of the founder's own list: while it has
 * not answered, nothing is saved. `onSaved` re-reads that list, so each row's "Saved to shortlist" follows.
 */
export function useFundSelection({ listState = 'ok', onSaved = null, api = researchFundShortlistApi } = {}) {
  const [picks, setPicks] = useState([]);
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState(null);
  const request = useRef(null);
  const inFlight = useRef(false);

  const finish = useCallback((result, list) => {
    const o = result.outcome;
    request.current = result.request;
    if (o.kind === 'saved') { setPicks([]); onSaved?.(); }
    setOutcome({ ...o, count: list.length, remaining: list.length - removableOf(o).length });
  }, [onSaved]);

  const attempt = useCallback(async (list, run) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setOutcome(null);
    try { finish(await run(), list); } finally { inFlight.current = false; setBusy(false); }
  }, [finish]);
  const save = (list) => (saveGate(list, listState, false).can ? attempt(list, () => runSave(api, list, request.current)) : undefined);
  const check = (list) => (request.current ? attempt(list, () => runCheck(api, list, request.current)) : undefined);

  // A tick past the cap changes nothing; the box points at the line that says why.
  const toggle = (item, page) => { if (!busy) setPicks((p) => togglePick(p, item, page).picks); };
  const remove = (uid) => setPicks((p) => removePicks(p, [uid]));
  const clear = () => { setPicks([]); setOutcome(null); };
  const removeAndSave = () => {
    const next = removePicks(picks, removableOf(outcome));
    setPicks(next);
    if (next.length) save(next); else setOutcome(null);
  };
  return {
    picks, full: picks.length >= FUND_SELECTION_MAX, busy, outcome, gate: saveGate(picks, listState, busy),
    isPicked: (uid) => picks.some((p) => p.uid === uid),
    toggle, remove, clear, removeAndSave,
    save: () => save(picks), retry: () => save(picks), check: () => check(picks), dismiss: () => setOutcome(null),
  };
}
