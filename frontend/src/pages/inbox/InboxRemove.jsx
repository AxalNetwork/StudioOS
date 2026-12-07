import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { X, MoreHorizontal, Sparkles, Check, AlertCircle } from 'lucide-react';
import Sheet from '../../ui/Sheet.jsx';
import { usePhoneWidth } from '../../ui/phone/usePhoneWidth.js';
import { labelForType } from '../../lib/notificationTypes';
import { notificationRemovalApi } from '../../lib/api/notificationRemoval.js';
import { announceNotificationRemoved } from '../../lib/notificationEvents.js';
import { AGE_CHOICES, oldReadByKind, proposalFor, removalOutcome, runBatch } from './inboxRemoveModel.js';

/**
 * D9831 (#9831) — Remove on `/inbox`, built to N3 to N8 (D9099-p3).
 *
 * - ONE ROW: ✕ Remove sits in `NotificationList`'s `actionFor` slot, a sibling
 *   of the row's own button, labelled "Remove: <title>". It asks inline, in the
 *   row, "Remove this notification? It cannot be brought back.", with Remove
 *   and Keep, and Keep takes focus (Q6 A). Permanent: no undo (Q4 A).
 * - AFTER: the row leaves, focus moves to the next row, the status line reads
 *   "Notification removed.", and the bell's badge drops by one only if the row
 *   was unread (`announceNotificationRemoved`). A row already removed elsewhere
 *   leaves quietly. A failure keeps the row with "Not removed." and Try again.
 * - A BATCH: Eadwyn's proposal (a rule, `inboxRemoveModel.js`) offers the read
 *   notices of one kind older than 30 days. Accept opens the review sheet,
 *   where the member unticks any to keep; Remove sends each ticked notice in
 *   turn, and Try again for the rest sends only those that failed. Eadwyn
 *   never removes anything itself.
 * - PHONE (N7): the row's control is ⋯, which opens a sheet with Open, Mark
 *   read and Remove; Remove asks in the sheet. The review sheet is full screen.
 * - THE BELL IS UNCHANGED (Q5 A): it passes no `actionFor`, so it offers no Remove.
 */

const BTN = 'inline-flex min-h-11 items-center justify-center gap-1.5 rounded-md px-3 text-[13px] font-semibold sm:min-h-9';
const QUIET = `${BTN} border border-gray-200 text-gray-700 hover:bg-gray-50 dark:border-gray-700 dark:text-gray-200 dark:hover:bg-gray-800`;
const DANGER = `${BTN} bg-red-600 text-white hover:bg-red-700 disabled:opacity-50 dark:bg-red-700 dark:hover:bg-red-800`;
const PRIMARY = `${BTN} bg-violet-600 text-white hover:bg-violet-700 disabled:opacity-50 dark:bg-violet-500 dark:hover:bg-violet-600`;

/** A short count word for a notice list: "1 notification", "7 notifications". */
const many = (n) => `${n} notification${n === 1 ? '' : 's'}`;
const ageDays = (iso, now = Date.now()) => {
  const t = Date.parse(iso || '');
  return Number.isFinite(t) ? Math.max(0, Math.floor((now - t) / 86_400_000)) : null;
};

/** The inline confirm in one row (N3B). Keep has focus when it opens. */
function InlineConfirm({ n, onRemove, onKeep }) {
  const keep = useRef(null);
  useEffect(() => { keep.current?.focus(); }, []);
  return (
    <div role="group" aria-label={`Remove: ${n.title}`} data-testid={`inbox-confirm-${n.id}`}
      className="basis-full border-l-2 border-red-500 bg-red-50/60 px-4 py-2.5 dark:border-red-400 dark:bg-red-950/30">
      <p className="text-[13px] font-semibold text-gray-900 dark:text-gray-100">Remove this notification?</p>
      <p className="text-xs text-gray-600 dark:text-gray-400">It cannot be brought back.</p>
      <div className="mt-2 flex gap-2">
        <button type="button" className={DANGER} onClick={onRemove} data-testid={`inbox-confirm-remove-${n.id}`}>Remove</button>
        <button type="button" ref={keep} className={QUIET} onClick={onKeep} data-testid={`inbox-keep-${n.id}`}>Keep</button>
      </div>
    </div>
  );
}

/**
 * The page's remove state and controls. `items`/`setItems` are the page's
 * list; `onOpen` and `onMarkRead` are the row's own actions, for the phone sheet.
 */
export function useInboxRemove({ items, setItems, onOpen, onMarkRead, api = notificationRemovalApi }) {
  const phone = usePhoneWidth();
  const [confirming, setConfirming] = useState(null);
  const [rowState, setRowState] = useState({});
  const [status, setStatus] = useState('');
  const [sheet, setSheet] = useState(null); // phone: { n, step: 'menu' | 'confirm' }
  const itemsRef = useRef(items);
  itemsRef.current = items;

  const setOne = (id, v) => setRowState((s) => {
    const next = { ...s };
    if (v) next[id] = v; else delete next[id];
    return next;
  });

  const focusAfter = (id) => {
    if (typeof document === 'undefined') return;
    const list = itemsRef.current;
    const at = list.findIndex((x) => x.id === id);
    const next = list[at + 1] || list[at - 1];
    if (!next) return;
    setTimeout(() => document.querySelector?.(`[data-notification-id="${next.id}"]`)?.focus?.(), 0);
  };

  /** Remove one notice; resolves to 'removed', 'gone' or 'failed'. Used by the row and the batch. */
  const removeById = useCallback(async (id, { announce = true } = {}) => {
    const n = itemsRef.current.find((x) => x.id === id);
    setOne(id, 'removing');
    let outcome;
    try { outcome = removalOutcome(await api.remove(id)); } catch { outcome = 'failed'; }
    if (outcome === 'failed') { setOne(id, 'failed'); return outcome; }
    setOne(id, null);
    if (announce) focusAfter(id);
    setItems((prev) => prev.filter((x) => x.id !== id));
    // The badge drops once, and only for a row that was unread.
    if (n) announceNotificationRemoved(id, !n.read_at);
    if (announce && outcome === 'removed') setStatus('Notification removed.');
    return outcome;
  }, [api, setItems]);

  const confirmRemove = (n) => { setConfirming(null); setStatus(''); removeById(n.id); };

  const actionFor = (n) => {
    const st = rowState[n.id];
    if (st === 'removing') {
      return <button type="button" aria-disabled="true" disabled className={`${QUIET} mr-3 shrink-0 opacity-60`}>Removing…</button>;
    }
    if (st === 'failed') {
      return (
        <div role="alert" className="mr-3 flex shrink-0 items-center gap-2 text-xs text-red-700 dark:text-red-400" data-testid={`inbox-failed-${n.id}`}>
          <AlertCircle size={14} aria-hidden="true" /> Not removed.
          <button type="button" className={QUIET} onClick={() => removeById(n.id)}>Try again</button>
        </div>
      );
    }
    if (phone) {
      return (
        <button type="button" aria-label={`More for: ${n.title}`} onClick={() => setSheet({ n, step: 'menu' })}
          className="mr-1 inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-md text-gray-500 hover:bg-gray-100 dark:text-gray-400 dark:hover:bg-gray-800"
          data-testid={`inbox-more-${n.id}`}><MoreHorizontal size={18} aria-hidden="true" /></button>
      );
    }
    const control = (
      <button type="button" aria-label={`Remove: ${n.title}`} title="Remove" onClick={() => { setStatus(''); setConfirming(n.id); }}
        className="mr-3 inline-flex min-h-9 shrink-0 items-center gap-1 rounded-md px-2 text-xs font-medium text-gray-500 hover:bg-gray-100 hover:text-red-700 dark:text-gray-400 dark:hover:bg-gray-800 dark:hover:text-red-400"
        data-testid={`inbox-remove-${n.id}`}><X size={14} aria-hidden="true" /> Remove</button>
    );
    if (confirming !== n.id) return control;
    return (
      <>
        {control}
        <InlineConfirm n={n} onRemove={() => confirmRemove(n)} onKeep={() => {
          setConfirming(null);
          setTimeout(() => document.querySelector?.(`[data-testid="inbox-remove-${n.id}"]`)?.focus?.(), 0);
        }} />
      </>
    );
  };

  const rowSheet = sheet ? (
    <RowSheet n={sheet.n} step={sheet.step} onClose={() => setSheet(null)}
      onOpen={() => { setSheet(null); onOpen(sheet.n); }}
      onMarkRead={() => { setSheet(null); onMarkRead(sheet.n); }}
      onAskRemove={() => setSheet({ n: sheet.n, step: 'confirm' })}
      onRemove={() => { const n = sheet.n; setSheet(null); setStatus(''); removeById(n.id); }} />
  ) : null;

  return { actionFor, removeById, status, rowSheet, phone };
}

/** N7B and N7C: the phone row sheet, and its confirm step. */
function RowSheet({ n, step, onClose, onOpen, onMarkRead, onAskRemove, onRemove }) {
  const keep = useRef(null);
  useEffect(() => { if (step === 'confirm') setTimeout(() => keep.current?.focus(), 0); }, [step]);
  const when = ageDays(n.created_at);
  return (
    <Sheet title={n.title} eyebrow={`${labelForType(n.type)}${when != null ? ` · ${when}d ago` : ''}${n.read_at ? '' : ' · Unread'}`}
      onClose={onClose} phone="sheet" width={480} testId="inbox-row-sheet" focusKey={step}>
      <div className="px-5 py-4">
      {step === 'menu' ? (
        <div className="flex flex-col">
          <button type="button" onClick={onOpen} className="min-h-11 border-b border-gray-100 px-1 text-left text-[15px] text-gray-900 dark:border-gray-800 dark:text-gray-100">Open</button>
          {!n.read_at && <button type="button" onClick={onMarkRead} className="min-h-11 border-b border-gray-100 px-1 text-left text-[15px] text-gray-900 dark:border-gray-800 dark:text-gray-100">Mark read</button>}
          <button type="button" onClick={onAskRemove} className="min-h-11 px-1 text-left text-[15px] font-semibold text-red-700 dark:text-red-400" data-testid="inbox-sheet-remove">Remove</button>
        </div>
      ) : (
        <div className="border-l-2 border-red-500 pl-3 dark:border-red-400" data-testid="inbox-sheet-confirm">
          <p className="text-[15px] font-semibold text-gray-900 dark:text-gray-100">Remove this notification?</p>
          <p className="mt-1 text-[13px] text-gray-600 dark:text-gray-400">It cannot be brought back. The record it is about, and any email copy, are not touched.</p>
          <div className="mt-3 flex flex-col gap-2">
            <button type="button" className={DANGER} onClick={onRemove}>Remove</button>
            <button type="button" ref={keep} className={QUIET} onClick={onClose} data-testid="inbox-sheet-keep">Keep</button>
          </div>
        </div>
      )}
      </div>
    </Sheet>
  );
}

/**
 * N3 and N3C: Eadwyn's proposal above the list, with Accept, Edit (kind or
 * age) and Discard. A rule over the list the page already holds; no model run.
 */
export function CleanupProposal({ items, onAccept }) {
  const [choice, setChoice] = useState({ kind: null, days: 30 });
  const [editing, setEditing] = useState(false);
  const [discarded, setDiscarded] = useState(false);
  const proposal = useMemo(() => proposalFor(items, choice), [items, choice]);
  const kinds = useMemo(() => Object.keys(oldReadByKind(items, choice.days)), [items, choice.days]);

  if (discarded) {
    return (
      <p className="mb-3 text-xs text-gray-500 dark:text-gray-400" data-testid="inbox-proposal-discarded">
        Eadwyn’s proposal was discarded.{' '}
        <button type="button" className="font-semibold text-violet-700 hover:underline dark:text-violet-300" onClick={() => setDiscarded(false)}>Reopen</button>
      </p>
    );
  }
  if (!proposal && !editing) return null;
  const kindLabel = proposal ? labelForType(proposal.kind) : '';
  return (
    <section aria-label="Eadwyn’s proposal" data-testid="inbox-proposal"
      className="mb-4 rounded-xl border border-violet-200 bg-violet-50/50 p-4 dark:border-violet-900 dark:bg-violet-950/20">
      <p className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-violet-700 dark:text-violet-300">
        <Sparkles size={12} aria-hidden="true" /> Eadwyn · proposal
      </p>
      {proposal ? (
        <p className="mt-1 text-sm font-medium text-gray-900 dark:text-gray-100">
          {`${proposal.ids.length} read notice${proposal.ids.length === 1 ? '' : 's'} from ${kindLabel} ${proposal.ids.length === 1 ? 'is' : 'are'} older than ${proposal.days} days. Review ${proposal.ids.length === 1 ? 'it' : 'them'} for removal?`}
        </p>
      ) : (
        <p className="mt-1 text-sm font-medium text-gray-900 dark:text-gray-100">No read notices match. Only read notices are offered.</p>
      )}
      <p className="mt-0.5 text-xs text-gray-600 dark:text-gray-400">From each notice’s kind, read state and date.</p>
      {editing && (
        <div className="mt-3 flex flex-wrap items-end gap-3" data-testid="inbox-proposal-edit">
          <label className="text-xs text-gray-700 dark:text-gray-300">Kind
            <select className="mt-1 block min-h-11 rounded-md border border-gray-200 bg-white px-2 text-sm text-gray-900 sm:min-h-9 dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100"
              value={choice.kind ?? proposal?.kind ?? ''} onChange={(e) => setChoice((c) => ({ ...c, kind: e.target.value || null }))}>
              {kinds.length === 0 && <option value="">No kind has read notices this old</option>}
              {kinds.map((k) => <option key={k} value={k}>{labelForType(k)}</option>)}
            </select>
          </label>
          <label className="text-xs text-gray-700 dark:text-gray-300">Older than
            <select className="mt-1 block min-h-11 rounded-md border border-gray-200 bg-white px-2 text-sm text-gray-900 sm:min-h-9 dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100"
              value={choice.days} onChange={(e) => setChoice({ kind: null, days: Number(e.target.value) })}>
              {AGE_CHOICES.map((d) => <option key={d} value={d}>{d} days</option>)}
            </select>
          </label>
          <p className="text-xs text-gray-600 dark:text-gray-400">Matches {proposal ? proposal.ids.length : 0} read notices. Only read notices are offered.</p>
        </div>
      )}
      <div className="mt-3 flex flex-wrap gap-2">
        <button type="button" className={PRIMARY} disabled={!proposal} onClick={() => proposal && onAccept(proposal)} data-testid="inbox-proposal-accept">Accept</button>
        <button type="button" className={QUIET} onClick={() => setEditing((e) => !e)} aria-expanded={editing}>{editing ? 'Done' : 'Edit'}</button>
        <button type="button" className={QUIET} onClick={() => { setDiscarded(true); setEditing(false); }}>Discard</button>
      </div>
      <p className="mt-2 text-[11px] text-gray-500 dark:text-gray-400">Accept opens the review sheet. Eadwyn never removes anything itself.</p>
    </section>
  );
}

const STATE_CHIP = {
  waiting: ['Waiting', 'text-gray-500 dark:text-gray-400'],
  removing: ['Removing…', 'text-gray-600 dark:text-gray-300'],
  removed: ['Removed', 'text-emerald-700 dark:text-emerald-400'],
  gone: ['Removed', 'text-emerald-700 dark:text-emerald-400'],
  failed: ['Not removed', 'text-red-700 dark:text-red-400'],
  kept: ['Kept', 'text-gray-500 dark:text-gray-400'],
};

/**
 * N4 and N4B: the review sheet. Each ticked notice is removed in turn; the
 * progress is a live line and a progressbar; a part-removed run offers
 * "Try again for the rest", which sends only the notices that failed.
 */
export function RemoveReviewSheet({ proposal, notices, removeById, onClose }) {
  const [ticked, setTicked] = useState(() => new Set(proposal.ids));
  const [phase, setPhase] = useState('review'); // review | running | done
  const [outcomes, setOutcomes] = useState({});
  const [sent, setSent] = useState([]);
  const stop = useRef(false);
  const kindLabel = labelForType(proposal.kind);
  // The notices as they stood when the review opened: a removed one keeps its line here.
  const [rows] = useState(() => proposal.ids.map((id) => notices.find((n) => n.id === id) || { id, title: '', type: proposal.kind }));

  const run = async (ids) => {
    stop.current = false;
    setPhase('running');
    setOutcomes((o) => { const next = { ...o }; for (const id of ids) next[id] = 'waiting'; return next; });
    await runBatch(ids, async (id) => {
      setOutcomes((o) => ({ ...o, [id]: 'removing' }));
      return removeById(id, { announce: false });
    }, { onStep: (id, out) => setOutcomes((o) => ({ ...o, [id]: out })), shouldStop: () => stop.current });
    setPhase('done');
  };

  const start = () => { const ids = proposal.ids.filter((id) => ticked.has(id)); setSent(ids); run(ids); };
  const failed = sent.filter((id) => outcomes[id] === 'failed');
  const removed = sent.filter((id) => outcomes[id] === 'removed' || outcomes[id] === 'gone').length;
  const unsent = sent.filter((id) => outcomes[id] === 'waiting');
  const total = sent.length || ticked.size;

  let footer;
  if (phase === 'review') {
    footer = (
      <div className="flex flex-wrap justify-end gap-2">
        <button type="button" className={QUIET} onClick={onClose}>Cancel</button>
        <button type="button" className={DANGER} disabled={ticked.size === 0} onClick={start} data-testid="inbox-review-remove">Remove {ticked.size}</button>
      </div>
    );
  } else if (phase === 'running') {
    footer = (
      <div className="flex flex-wrap items-center justify-end gap-2">
        <button type="button" className={`${DANGER} opacity-60`} aria-disabled="true" disabled>Removing…</button>
        <button type="button" className={QUIET} onClick={() => { stop.current = true; }}>Stop after this one</button>
      </div>
    );
  } else {
    footer = (
      <div className="flex flex-wrap justify-end gap-2">
        {failed.length > 0 && <button type="button" className={DANGER} onClick={() => run(failed)} data-testid="inbox-review-retry">Try again for the rest</button>}
        <button type="button" className={failed.length ? QUIET : PRIMARY} onClick={onClose}>{failed.length ? 'Close' : 'Done'}</button>
      </div>
    );
  }

  return (
    <Sheet title={`Remove ${many(total)}`} sub="They cannot be brought back." eyebrow="Review" onClose={onClose}
      footer={footer} width={560} testId="inbox-review-sheet" focusKey={phase}>
      <div className="px-5 py-4">
      <p className="text-xs text-gray-600 dark:text-gray-400">
        From Eadwyn’s proposal · read notices older than {proposal.days} days · {kindLabel}{phase === 'review' ? ' · untick any to keep' : ''}
      </p>
      {phase !== 'review' && (
        <div className="mt-3" data-testid="inbox-review-progress">
          <p role="status" aria-live="polite" className="text-sm font-medium text-gray-900 dark:text-gray-100">
            {phase === 'running'
              ? `Removed ${removed} of ${total}`
              : failed.length
                ? `${removed} of ${total} removed. ${failed.length} could not be removed.`
                : `${removed} of ${total} removed.${unsent.length ? ` Stopped before ${unsent.length}.` : ''}`}
          </p>
          <progress className="mt-1.5 h-1.5 w-full accent-violet-600" max={total} value={removed} aria-label="Removed so far" />
          {phase === 'done' && failed.length > 0 && (
            <p role="alert" className="mt-1 text-xs text-red-700 dark:text-red-400">Try again for the rest sends only the {failed.length === 1 ? 'one' : failed.length} that failed.</p>
          )}
        </div>
      )}
      <ul className="mt-3 divide-y divide-gray-100 rounded-lg border border-gray-200 dark:divide-gray-800 dark:border-gray-700">
        {rows.map((n) => {
          const on = ticked.has(n.id);
          const st = phase === 'review' ? null : (outcomes[n.id] || (on ? null : 'kept'));
          const days = ageDays(n.created_at);
          return (
            <li key={n.id} className="flex min-h-11 items-center gap-3 px-3 py-2" data-testid={`inbox-review-row-${n.id}`}>
              <input type="checkbox" className="h-4 w-4 accent-violet-600" checked={on} disabled={phase !== 'review'}
                aria-label={`Remove: ${n.title}`}
                onChange={() => setTicked((s) => { const next = new Set(s); if (next.has(n.id)) next.delete(n.id); else next.add(n.id); return next; })} />
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm text-gray-900 dark:text-gray-100">{n.title}</p>
                <p className="text-[11px] text-gray-500 dark:text-gray-400">{labelForType(n.type)} · read{days != null ? ` · ${days}d ago` : ''}</p>
              </div>
              {st && (
                <span className={`flex shrink-0 items-center gap-1 text-xs font-medium ${STATE_CHIP[st][1]}`} data-state={st}>
                  {st === 'removed' || st === 'gone' ? <Check size={12} aria-hidden="true" /> : st === 'failed' ? <AlertCircle size={12} aria-hidden="true" /> : null}
                  {STATE_CHIP[st][0]}
                </span>
              )}
            </li>
          );
        })}
      </ul>
      </div>
    </Sheet>
  );
}
