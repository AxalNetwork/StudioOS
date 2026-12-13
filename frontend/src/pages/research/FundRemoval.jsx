import React, { useEffect, useId, useRef, useState } from 'react';
import { inertOutside, lockScroll, tabbable, tabTarget } from '../../ui/lightboxFocus.js';
import { useEscapeClose } from '../../components/useEscapeClose.js';
import { usePhoneWidth } from '../../ui/phone/usePhoneWidth';
import { api } from '../../lib/api';
import {
  CANNOT_UNDO, GONE_TEXT, GONE_TITLE, REMOVE_LABEL, confirmSubLine, confirmTitle, failedText,
  goesFields, proposalLead, reportsLine, sheetLine, staysLine,
} from './fundRemoval';

/**
 * D9803 (#9803) — the pieces of Remove from My funds (canvas D7033-p3,
 * FND-S20 to FND-S25): the row and dossier overflow menu, the confirm, the
 * dossier's unsaved-edits guard, Eadwyn's review proposal and the toast.
 * `fundRemoval.js` holds the words and rules; this file draws them.
 *
 * THE CONFIRM IS AN ALERTDIALOG WITH CANCEL FOCUSED. Labelled by its title,
 * described by "This cannot be undone.". Tab stays inside it, the page behind
 * is inert, and Escape cancels except while the DELETE is in flight, when both
 * buttons are disabled and one click has sent one request. Below the phone
 * width it is a bottom Sheet with Remove above Cancel (FND-S24B).
 */

/** Focus a node when it can take focus (a test document may hand back a bare node). */
export const focusEl = (el) => { if (el && typeof el.focus === 'function') el.focus(); };

const BIN = (
  <svg aria-hidden="true" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
    <path d="M2.5 4.5h11M6 4.5V3h4v1.5M4 4.5l.7 9h6.6l.7-9M6.7 7v4.5M9.3 7v4.5" />
  </svg>
);
const WARN = (
  <svg aria-hidden="true" width="15" height="15" viewBox="0 0 16 16">
    <path d="M8 1.5l7 12.5H1z" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" />
    <path d="M8 6v4" stroke="currentColor" strokeWidth="1.8" />
    <circle cx="8" cy="12" r="1" fill="currentColor" />
  </svg>
);

const BTN = 'inline-flex min-h-[40px] items-center justify-center gap-1.5 rounded-lg border px-3.5 text-[13px] font-semibold '
  + 'focus:outline-none focus-visible:ring-2 focus-visible:ring-violet-600 focus-visible:ring-offset-2 dark:focus-visible:ring-offset-gray-900 disabled:cursor-not-allowed';
const CANCEL = `${BTN} border-gray-300 bg-white text-gray-900 hover:bg-gray-50 dark:border-gray-600 dark:bg-gray-900 dark:text-gray-100 dark:hover:bg-gray-800 disabled:opacity-60`;
const DANGER = `${BTN} border-red-700 bg-red-700 text-white hover:bg-red-800 dark:border-red-600 dark:bg-red-600 dark:hover:bg-red-700 disabled:opacity-75`;
const SMALL = 'inline-flex min-h-[34px] items-center rounded-lg border px-3 text-[12.5px] font-semibold '
  + 'focus:outline-none focus-visible:ring-2 focus-visible:ring-violet-600 dark:focus-visible:ring-offset-gray-900';

/** "— Not recorded" as the confirm draws it. */
function NotRecorded() {
  return <span className="font-medium italic text-gray-600 dark:text-gray-400">— Not recorded</span>;
}

/**
 * The ⋯ menu on a row and in the dossier header (FND-S20, FND-S20B). The last
 * item, after a hairline, is Remove from My funds in red with a bin glyph:
 * never a primary. Opening focuses the first item; the arrow keys, Home and
 * End move; Escape and Tab close it and return focus to ⋯. `align` is the edge
 * the menu hangs from: `end` (a row's last cell) or `start` (the dossier header,
 * where ⋯ sits at the card's left edge).
 */
export function OverflowMenu({ label, items, testid, buttonRef, align = 'end' }) {
  const [open, setOpen] = useState(false);
  const ownRef = useRef(null);
  const button = buttonRef || ownRef;
  const menu = useRef(null);
  const itemRefs = useRef([]);
  const id = useId();
  const list = () => itemRefs.current.filter((el) => el && !el.disabled);
  useEffect(() => {
    if (!open) return undefined;
    focusEl(list()[0]);
    if (typeof document?.addEventListener !== 'function') return undefined;
    const away = (e) => {
      const inside = (node) => node && typeof node.contains === 'function' && node.contains(e.target);
      if (!inside(menu.current) && !inside(button.current)) setOpen(false);
    };
    document.addEventListener('mousedown', away);
    return () => document.removeEventListener('mousedown', away);
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const close = (refocus = true) => { setOpen(false); if (refocus) focusEl(button.current); };
  const keyDown = (e) => {
    const items2 = list();
    const at = items2.indexOf(document.activeElement);
    let to = null;
    if (e.key === 'ArrowDown') to = at < 0 || at === items2.length - 1 ? 0 : at + 1;
    else if (e.key === 'ArrowUp') to = at <= 0 ? items2.length - 1 : at - 1;
    else if (e.key === 'Home') to = 0;
    else if (e.key === 'End') to = items2.length - 1;
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); return; }
    else if (e.key === 'Tab') { close(false); return; }
    if (to === null) return;
    e.preventDefault();
    focusEl(items2[to]);
  };
  return (
    <div className="relative inline-block">
      <button
        ref={button}
        type="button"
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        data-testid={testid}
        onClick={() => setOpen((v) => !v)}
        className={`inline-flex h-11 w-11 items-center justify-center rounded-lg border text-[16px] font-bold leading-none sm:h-9 sm:w-9 ${open
          ? 'border-violet-300 bg-violet-50 text-violet-800 dark:border-violet-700 dark:bg-violet-950/50 dark:text-violet-200'
          : 'border-transparent text-gray-600 hover:border-gray-200 hover:bg-gray-50 dark:text-gray-300 dark:hover:border-gray-700 dark:hover:bg-gray-800'} focus:outline-none focus-visible:ring-2 focus-visible:ring-violet-600`}
      >
        <span aria-hidden="true">⋯</span>
      </button>
      {open ? (
        <div
          ref={menu}
          id={id}
          role="menu"
          aria-label={label}
          onKeyDown={keyDown}
          className={`absolute ${align === 'start' ? 'left-0' : 'right-0'} top-full z-30 mt-1 min-w-[230px] rounded-xl border border-gray-200 bg-white p-1 shadow-lg dark:border-gray-700 dark:bg-gray-900`}
        >
          {items.map((item, index) => (item.separator ? (
            <hr key={item.key} aria-hidden="true" className="my-1 border-gray-200 dark:border-gray-700" />
          ) : (
            <button
              key={item.key}
              type="button"
              role="menuitem"
              tabIndex={-1}
              ref={(el) => { itemRefs.current[index] = el; }}
              disabled={item.disabled}
              data-testid={item.testid}
              onClick={() => { close(!item.keepsFocus); item.onSelect?.(); }}
              className={`flex min-h-[40px] w-full items-center gap-2 rounded-lg px-3 text-left text-[13px] font-semibold focus:outline-none disabled:opacity-50 ${item.danger
                ? 'text-red-700 hover:bg-red-50 focus:bg-red-50 dark:text-red-400 dark:hover:bg-red-950/40 dark:focus:bg-red-950/40'
                : 'text-gray-900 hover:bg-gray-50 focus:bg-gray-100 dark:text-gray-100 dark:hover:bg-gray-800 dark:focus:bg-gray-800'}`}
            >
              <span aria-hidden="true" className="inline-flex w-[14px] justify-center">{item.danger ? BIN : item.glyph}</span>
              {item.label}
            </button>
          )))}
        </div>
      ) : null}
    </div>
  );
}

/**
 * The Super Admin's sheet-status reader for the confirm's What stays, or null
 * for anyone else: only a Super Admin can link a Google Sheet (`fundSheets.ts`).
 */
export const sheetReader = (superAdmin) => (superAdmin ? () => api.research.fundSheetStatus() : null);

/** The list items every overflow ends with: a hairline, then Remove from My funds. */
export const removeItems = (onRemove) => [
  { key: 'sep', separator: true },
  { key: 'remove', label: REMOVE_LABEL, danger: true, keepsFocus: true, onSelect: onRemove, testid: 'fund-remove-item' },
];

/**
 * A modal layer: inert page behind, scroll locked, Tab trapped, focus put on
 * `initial` when it opens. Centred at 520px on desktop; a bottom Sheet on a phone.
 */
function Layer({ role = 'alertdialog', labelledBy, describedBy, initial, onEscape, busy, children, testid, phase }) {
  const layer = useRef(null);
  const box = useRef(null);
  const phone = usePhoneWidth();
  useEscapeClose(busy ? null : onEscape);
  useEffect(() => {
    const releaseInert = inertOutside(layer.current);
    const releaseScroll = lockScroll(document.body);
    focusEl(initial?.current || tabbable(box.current)[0] || box.current);
    return () => { releaseInert(); releaseScroll(); };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const keyDown = (e) => {
    if (e.key !== 'Tab') return;
    const targets = tabbable(box.current, document.activeElement);
    const next = tabTarget(targets, document.activeElement, e.shiftKey);
    if (next !== null) { e.preventDefault(); focusEl(targets[next] || box.current); }
  };
  return (
    <div ref={layer} className="fixed inset-0 z-50" role="presentation">
      <div className="absolute inset-0 bg-[rgba(24,24,27,.42)] dark:bg-[rgba(3,7,18,.66)]" aria-hidden="true" onClick={busy ? undefined : onEscape} />
      <div
        ref={box}
        role={role}
        aria-modal="true"
        aria-labelledby={labelledBy}
        aria-describedby={describedBy}
        aria-busy={busy || undefined}
        tabIndex={-1}
        onKeyDown={keyDown}
        data-testid={testid}
        data-phase={phase}
        data-layout={phone ? 'sheet' : 'dialog'}
        className={phone
          ? 'absolute inset-x-0 bottom-0 max-h-[88%] overflow-y-auto rounded-t-[20px] bg-white px-4 pb-[calc(20px+env(safe-area-inset-bottom))] pt-2 shadow-xl dark:bg-gray-950'
          : 'absolute left-1/2 top-[8vh] max-h-[84vh] w-[560px] max-w-[calc(100vw-32px)] -translate-x-1/2 overflow-y-auto rounded-2xl border border-gray-200 bg-white shadow-2xl dark:border-gray-700 dark:bg-gray-900'}
      >
        {phone ? <div className="mx-auto mb-3 h-1 w-9 rounded-full bg-gray-300 dark:bg-gray-700" aria-hidden="true" /> : null}
        {children({ phone })}
      </div>
    </div>
  );
}

/**
 * The confirm (FND-S21) and every state it passes through: Removing, Remove
 * failed (Try again), Already gone (404). `reports` is the report-count read
 * (`{ phase, items }`), `sheet` the Super Admin's sheet status or null.
 * `phase` is `idle | removing | failed | gone`.
 */
export function RemoveConfirm({ fund, reports, sheet, phase = 'idle', now = Date.now(), onCancel, onRemove, onBack }) {
  const id = useId();
  const cancelRef = useRef(null);
  const retryRef = useRef(null);
  const backRef = useRef(null);
  const busy = phase === 'removing';
  useEffect(() => {
    if (phase === 'failed') focusEl(retryRef.current);
    if (phase === 'gone') focusEl(backRef.current);
  }, [phase]);

  if (phase === 'gone') {
    return (
      <Layer labelledBy={`${id}-t`} describedBy={`${id}-d`} initial={backRef} onEscape={onBack} testid="fund-remove-confirm" phase="gone">
        {() => (
          <div className="p-5">
            <h2 id={`${id}-t`} role="alert" className="text-[16px] font-extrabold text-gray-900 dark:text-gray-100">{GONE_TITLE}</h2>
            <p id={`${id}-d`} className="mt-1.5 text-[13px] text-gray-700 dark:text-gray-300">{GONE_TEXT}</p>
            <div className="mt-4 flex justify-end">
              <button ref={backRef} type="button" className={CANCEL} onClick={onBack} data-testid="fund-remove-back">Back to My funds</button>
            </div>
          </div>
        )}
      </Layer>
    );
  }

  const fields = goesFields(fund);
  const rep = reportsLine(reports);
  const stays = staysLine(fund);
  const sheetNote = sheetLine(sheet);
  const name = fund?.name;

  const goes = (
    <dl className="grid grid-cols-[132px_minmax(0,1fr)] gap-x-3 gap-y-1.5 text-[12.5px] max-sm:grid-cols-1 max-sm:gap-y-0.5">
      {fields.map((f) => (
        <React.Fragment key={f.key}>
          <dt className="font-semibold text-gray-600 dark:text-gray-400 max-sm:mt-1.5">{f.label}</dt>
          <dd className="min-w-0 break-words text-gray-900 dark:text-gray-100" data-testid={`fund-goes-${f.key}`}>
            {f.value == null ? <NotRecorded /> : f.value}
            {f.key === 'status' && f.reason !== undefined ? (
              <> · pass reason {f.reason == null ? <NotRecorded /> : f.reason}</>
            ) : null}
          </dd>
        </React.Fragment>
      ))}
      <dt className="font-semibold text-gray-600 dark:text-gray-400 max-sm:mt-1.5">Quarterly reports</dt>
      <dd className="min-w-0 text-gray-900 dark:text-gray-100" aria-busy={rep.kind === 'loading' || undefined} data-testid="fund-goes-reports" data-kind={rep.kind}>
        {rep.kind === 'loading' ? (
          <span className="inline-flex items-center gap-2 text-gray-600 dark:text-gray-400">
            <span aria-hidden="true" className="inline-block h-3 w-24 animate-pulse rounded bg-gray-200 dark:bg-gray-700" />
            {rep.text}
          </span>
        ) : rep.kind === 'unreadable' ? (
          <span>
            <span className="mr-1 inline-flex items-center gap-1 rounded-full border border-amber-300 bg-amber-50 px-1.5 py-px text-[11px] font-bold text-amber-900 dark:border-amber-700 dark:bg-amber-950/40 dark:text-amber-200">
              <span aria-hidden="true">!</span>Unreadable
            </span>
            {rep.text}
          </span>
        ) : rep.kind === 'none' ? rep.text : (
          <span>
            {rep.text}
            {' ('}
            {rep.periods.map((p, i) => (
              <React.Fragment key={p}>{i ? ', ' : ''}<span className="font-mono" data-testid="fund-goes-report-period">{p}</span></React.Fragment>
            ))}
            {')'}
          </span>
        )}
      </dd>
    </dl>
  );

  const removeButton = (phone) => (
    <button
      type="button"
      className={`${DANGER}${phone ? ' min-h-[48px] w-full' : ''}`}
      disabled={busy}
      aria-disabled={busy || undefined}
      onClick={() => { if (!busy) onRemove(); }}
      ref={phase === 'failed' ? retryRef : undefined}
      data-testid="fund-remove-submit"
    >
      {busy ? (
        <><span aria-hidden="true" className="inline-block h-3.5 w-3.5 animate-spin rounded-full border-2 border-white/40 border-t-white" />Removing…</>
      ) : (<>{BIN}{phase === 'failed' ? 'Try again' : REMOVE_LABEL}</>)}
    </button>
  );
  const cancelButton = (phone) => (
    <button
      ref={cancelRef}
      type="button"
      className={`${CANCEL}${phone ? ' min-h-[48px] w-full' : ''}`}
      disabled={busy}
      aria-disabled={busy || undefined}
      onClick={onCancel}
      data-testid="fund-remove-cancel"
    >
      Cancel
    </button>
  );

  return (
    <Layer labelledBy={`${id}-t`} describedBy={`${id}-w`} initial={cancelRef} onEscape={onCancel} busy={busy} testid="fund-remove-confirm" phase={phase}>
      {({ phone }) => (
        <>
          <div className={phone ? '' : 'border-b border-gray-200 px-5 pb-3 pt-5 dark:border-gray-700'}>
            <h2 id={`${id}-t`} className="text-[16px] font-extrabold leading-snug text-gray-900 dark:text-gray-100">{confirmTitle(name)}</h2>
            <p className="mt-1 font-mono text-[11.5px] text-gray-600 dark:text-gray-400">{confirmSubLine(fund, now)}</p>
          </div>
          <div className={`space-y-4 ${phone ? 'pt-3' : 'px-5 py-4'}`}>
            {phase === 'failed' ? (
              <div role="alert" className="flex gap-2 rounded-lg border border-red-200 bg-red-50 p-3 text-[12.5px] text-red-900 dark:border-red-900 dark:bg-red-950/40 dark:text-red-200" data-testid="fund-remove-failed">
                <span aria-hidden="true" className="font-extrabold">!</span>
                <div><b>{failedText(name)}</b><div>Nothing changed. Check your connection, then try again.</div></div>
              </div>
            ) : null}
            <section aria-labelledby={`${id}-g`}>
              <h3 id={`${id}-g`} className="mb-1 flex items-center gap-1.5 text-[11px] font-extrabold uppercase tracking-[.08em] text-red-700 dark:text-red-400">{BIN}What goes</h3>
              <p className="mb-2 text-[12.5px] text-gray-900 dark:text-gray-100">Every field on this entry, and the reports saved on it:</p>
              {goes}
            </section>
            <section aria-labelledby={`${id}-s`}>
              <h3 id={`${id}-s`} className="mb-1 flex items-center gap-1.5 text-[11px] font-extrabold uppercase tracking-[.08em] text-emerald-700 dark:text-emerald-400"><span aria-hidden="true">✓</span>What stays</h3>
              <p className="rounded-lg border border-gray-200 bg-gray-50 p-2.5 text-[12.5px] text-gray-800 dark:border-gray-700 dark:bg-gray-800/60 dark:text-gray-200" data-testid="fund-stays" data-kind={stays.kind}>
                {stays.text}
              </p>
              {sheetNote ? (
                <p className="mt-2 rounded-lg border border-violet-200 bg-violet-50 p-2.5 text-[12.5px] text-violet-950 dark:border-violet-800 dark:bg-violet-950/40 dark:text-violet-100" data-testid="fund-stays-sheet">
                  <b>{sheetNote.title}</b> {sheetNote.text}
                </p>
              ) : null}
            </section>
            <p id={`${id}-w`} className="flex items-center gap-1.5 text-[12.5px] font-bold text-amber-800 dark:text-amber-300">{WARN}{CANNOT_UNDO}</p>
          </div>
          <div className={phone ? 'mt-4 flex flex-col gap-2' : 'flex justify-end gap-2 border-t border-gray-200 px-5 py-3 dark:border-gray-700'}>
            {phone ? <>{removeButton(true)}{cancelButton(true)}</> : <>{cancelButton(false)}{removeButton(false)}</>}
          </div>
        </>
      )}
    </Layer>
  );
}

/** The dossier's unsaved-edits guard, before the confirm (FND-S23): Keep editing is focused. */
export function UnsavedGuard({ guard, onKeep, onRemoveAnyway }) {
  const id = useId();
  const keep = useRef(null);
  return (
    <Layer labelledBy={`${id}-t`} describedBy={`${id}-d`} initial={keep} onEscape={onKeep} testid="fund-remove-unsaved">
      {({ phone }) => (
        <div className={phone ? '' : 'p-5'}>
          <h2 id={`${id}-t`} className="text-[16px] font-extrabold text-gray-900 dark:text-gray-100">{guard.title}</h2>
          <p id={`${id}-d`} className="mt-1.5 text-[13px] text-gray-700 dark:text-gray-300">{guard.text}</p>
          <div className={phone ? 'mt-4 flex flex-col gap-2' : 'mt-4 flex justify-end gap-2'}>
            <button ref={keep} type="button" className={`${CANCEL}${phone ? ' min-h-[48px] w-full' : ''}`} onClick={onKeep}>Keep editing</button>
            <button type="button" className={`${DANGER}${phone ? ' min-h-[48px] w-full' : ''}`} onClick={onRemoveAnyway} data-testid="fund-remove-anyway">{BIN}Remove anyway</button>
          </div>
        </div>
      )}
    </Layer>
  );
}

/** The polite toast after a remove (FND-S22). It names the fund; it offers no Undo (Q1 A). */
export function RemovedToast({ text, onDone }) {
  useEffect(() => {
    if (!text) return undefined;
    const t = setTimeout(() => onDone?.(), 6000);
    return () => clearTimeout(t);
  }, [text, onDone]);
  return (
    <div role="status" aria-live="polite" className="pointer-events-none fixed inset-x-0 bottom-6 z-40 flex justify-center px-4">
      {text ? (
        <div data-testid="fund-removed-toast" className="pointer-events-auto flex items-center gap-2 rounded-xl bg-gray-900 px-4 py-2.5 text-[13px] font-semibold text-white shadow-lg dark:bg-gray-100 dark:text-gray-900">
          <span aria-hidden="true" className="text-emerald-400 dark:text-emerald-600">✓</span>{text}
        </div>
      ) : null}
    </div>
  );
}

/**
 * Eadwyn's proposal above the list (FND-S20, FND-S20C): built from status
 * Passed and the last-edit date, never a model run, and never a remove. Accept
 * reviews every named entry, Edit unticks some first, Discard hides the card
 * for this visit. `rows` are the entries the rule named.
 */
export function RemovalProposal({ rows, onReview, onDiscard, proposalRef }) {
  const [editing, setEditing] = useState(false);
  const [ticked, setTicked] = useState(() => new Set(rows.map((r) => r.uid)));
  useEffect(() => { setTicked(new Set(rows.map((r) => r.uid))); }, [rows]);
  const lead = proposalLead(rows.length);
  if (!lead) return null;
  const names = rows.map((r) => r.name).join(', ');
  const chosen = rows.filter((r) => ticked.has(r.uid));
  return (
    <section
      ref={proposalRef}
      tabIndex={-1}
      role="group"
      aria-label="Proposal from Eadwyn: review Passed entries for removal"
      data-testid="fund-removal-proposal"
      className="rounded-xl border border-violet-200 bg-violet-50/60 p-4 focus:outline-none focus-visible:ring-2 focus-visible:ring-violet-600 dark:border-violet-800 dark:bg-violet-950/30"
    >
      <p className="flex items-center gap-1.5 text-[10.5px] font-extrabold uppercase tracking-[.08em] text-violet-800 dark:text-violet-300">
        <span aria-hidden="true" className="inline-flex h-4 w-4 items-center justify-center rounded bg-violet-700 text-[9px] text-white">E</span>
        From Eadwyn · proposal
      </p>
      <p className="mt-1.5 text-[13px] text-gray-900 dark:text-gray-100"><b>{lead}</b> {names}. Review them for removal?</p>
      {editing ? (
        <>
          <ul aria-label="Entries to review" className="mt-2 space-y-1">
            {rows.map((r) => (
              <li key={r.uid}>
                <label className="flex min-h-[36px] items-center gap-2 text-[12.5px] text-gray-900 dark:text-gray-100">
                  <input
                    type="checkbox"
                    className="h-4 w-4 accent-violet-700"
                    checked={ticked.has(r.uid)}
                    onChange={(e) => setTicked((s) => {
                      const n = new Set(s);
                      if (e.target.checked) n.add(r.uid); else n.delete(r.uid);
                      return n;
                    })}
                  />
                  {r.name}
                </label>
              </li>
            ))}
          </ul>
          <p className="mt-1 text-[11.5px] text-gray-600 dark:text-gray-400">{`${chosen.length} of ${rows.length} ticked. Review opens one confirm per entry, in this order.`}</p>
        </>
      ) : null}
      <p className="mt-1.5 text-[11.5px] text-gray-600 dark:text-gray-400">
        Built from status Passed and the date each entry was last edited. Eadwyn never removes anything itself. Accept opens {rows[0].name}’s confirm; each entry has its own.
      </p>
      <div className="mt-3 flex flex-wrap gap-2">
        {editing ? (
          <>
            <button type="button" disabled={!chosen.length} className={`${SMALL} border-violet-700 bg-violet-700 text-white hover:bg-violet-800 disabled:opacity-50 dark:border-violet-500 dark:bg-violet-600 dark:hover:bg-violet-500`} onClick={() => onReview(chosen.map((r) => r.uid))}>
              {`Review ${chosen.length}`}
            </button>
            <button type="button" className={`${SMALL} border-gray-300 bg-white text-gray-900 dark:border-gray-600 dark:bg-gray-900 dark:text-gray-100`} onClick={() => setEditing(false)}>Back</button>
          </>
        ) : (
          <>
            <button type="button" className={`${SMALL} border-gray-300 bg-white text-gray-900 dark:border-gray-600 dark:bg-gray-900 dark:text-gray-100`} onClick={() => onReview(rows.map((r) => r.uid))} data-testid="fund-proposal-accept">Accept</button>
            <button type="button" className={`${SMALL} border-gray-300 bg-white text-gray-900 dark:border-gray-600 dark:bg-gray-900 dark:text-gray-100`} onClick={() => setEditing(true)}>Edit</button>
            <button type="button" className={`${SMALL} border-transparent text-gray-700 hover:bg-white/70 dark:text-gray-300 dark:hover:bg-gray-800`} onClick={onDiscard}>Discard</button>
          </>
        )}
      </div>
    </section>
  );
}

/**
 * The remove flow, once per entry: read the report count (and, for a Super
 * Admin, the sheet status) beside the confirm, send ONE `DELETE /funds/:uid`
 * per press, and report how it ended. `onEnd({ outcome, fund })` is called
 * with `removed` or `gone` (the caller re-reads the list and moves focus) or
 * `cancelled` (the caller returns focus where the remove started).
 */
export function useFundRemoval({ remove, readReports, readSheet = null, onEnd }) {
  const [fund, setFund] = useState(null);
  const [reports, setReports] = useState({ phase: 'loading' });
  const [sheet, setSheet] = useState(null);
  const [phase, setPhase] = useState('idle');
  const inFlight = useRef(false);
  const run = useRef(0);

  const start = (row) => {
    const mine = ++run.current;
    setFund(row);
    setPhase('idle');
    setReports({ phase: 'loading' });
    setSheet(null);
    Promise.resolve().then(() => readReports(row.uid)).then(
      (data) => { if (run.current === mine) setReports({ phase: 'ready', items: data?.items || [] }); },
      () => { if (run.current === mine) setReports({ phase: 'error' }); },
    );
    if (readSheet) {
      Promise.resolve().then(() => readSheet()).then(
        (s) => { if (run.current === mine) setSheet(s || null); },
        // An unread sheet status draws no sheet line; it is not a reason to stop.
        () => {},
      );
    }
  };
  const finish = (outcome) => {
    const row = fund;
    run.current += 1;
    setFund(null);
    setPhase('idle');
    onEnd?.({ outcome, fund: row });
  };
  const confirm = async () => {
    if (!fund || inFlight.current) return;
    inFlight.current = true;
    setPhase('removing');
    try {
      await remove(fund.uid);
      inFlight.current = false;
      finish('removed');
    } catch (e) {
      inFlight.current = false;
      setPhase(Number(e?.status) === 404 ? 'gone' : 'failed');
    }
  };
  const node = fund ? (
    <RemoveConfirm
      fund={fund}
      reports={reports}
      sheet={sheet}
      phase={phase}
      onCancel={() => finish('cancelled')}
      onRemove={confirm}
      onBack={() => finish('gone')}
    />
  ) : null;
  return { start, node, open: Boolean(fund) };
}
