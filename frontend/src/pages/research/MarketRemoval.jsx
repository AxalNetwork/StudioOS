import React, { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { inertOutside, lockScroll, tabbable, tabTarget } from '../../ui/lightboxFocus.js';
import { useEscapeClose } from '../../components/useEscapeClose.js';
import { usePhoneWidth } from '../../ui/phone/usePhoneWidth';
import {
  ATTACHMENT_GONE, CANNOT_UNDO, FAILED_TITLE, NOTE_GONE, NOTE_STAYS, NOTE_STILL_THERE, NOT_RECORDED, PROPOSAL_FOOT,
  PROPOSAL_LEAD, READING_GONE, attachmentGoes, attachmentReattach, attachmentStays, attachmentStillThere,
  attachmentSubLine, attachmentTitle, noteSubLine, noteTitle, proposalsLine, readingGoes, readingStays,
  readingStillThere, readingSubLine, readingTitle, removeOutcome,
} from './marketRemoval';

/**
 * D9804 (#9804) — the pieces the three removes on Research share (canvas
 * D7039-p3, RMP-15 to RMP-21): the overflow menu, the confirm with its
 * Removing, failed and Already gone states, the polite toast, and Eadwyn's
 * proposal on a reading with no service line. `marketRemoval.js` holds the
 * words; this file draws them.
 *
 * THE CONFIRM IS AN ALERTDIALOG WITH CANCEL FOCUSED, labelled by its h2 and
 * described by "This cannot be undone.". Tab stays inside it and the page
 * behind is inert. Escape cancels, except while the DELETE is in flight: then
 * both buttons are disabled and one press has sent one request. Below the
 * phone width it is a bottom Sheet with the remove above Cancel (RMP-20).
 */

/** Focus a node when it can take focus (a test document may hand back a bare node). */
export const focusEl = (el, opts) => { if (el && typeof el.focus === 'function') el.focus(opts); };

export const BIN = (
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

const BTN = 'inline-flex min-h-[40px] max-lg:min-h-[44px] items-center justify-center gap-1.5 rounded-lg border px-3.5 text-[13px] font-semibold '
  + 'focus:outline-none focus-visible:ring-2 focus-visible:ring-violet-600 focus-visible:ring-offset-2 dark:focus-visible:ring-offset-gray-900 disabled:cursor-not-allowed';
const CANCEL = `${BTN} border-gray-300 bg-white text-gray-900 hover:bg-gray-50 dark:border-gray-600 dark:bg-gray-900 dark:text-gray-100 dark:hover:bg-gray-800 disabled:opacity-60`;
const DANGER = `${BTN} border-red-700 bg-red-700 text-white hover:bg-red-800 dark:border-red-600 dark:bg-red-600 dark:hover:bg-red-700 disabled:opacity-75`;
const SMALL = 'inline-flex min-h-[34px] max-lg:min-h-[44px] items-center rounded-lg border px-3 text-[12.5px] font-semibold '
  + 'focus:outline-none focus-visible:ring-2 focus-visible:ring-violet-600 dark:focus-visible:ring-offset-gray-900';

/**
 * The ⋯ menu on a reading's header, a readings row and an Ours note (RMP-15,
 * RMP-15B, RMP-17). The remove sits last, after a hairline, in red with a bin
 * glyph: never a primary. Opening focuses the first item; the arrow keys, Home
 * and End move; Escape and Tab close it and return focus to ⋯.
 */
export function OverflowMenu({ label, items, testid, buttonRef, align = 'end', disabled = false }) {
  const [open, setOpen] = useState(false);
  // Fixed to the button, so a scrolling table (the brief's) never clips it.
  const [at, setAt] = useState(null);
  const ownRef = useRef(null);
  const button = buttonRef || ownRef;
  const menu = useRef(null);
  const itemRefs = useRef([]);
  const id = useId();
  const list = () => itemRefs.current.filter((el) => el && !el.disabled);
  useEffect(() => {
    if (!open) return undefined;
    focusEl(list()[0], { preventScroll: true });
    if (typeof document?.addEventListener !== 'function') return undefined;
    const away = (e) => {
      const inside = (node) => node && typeof node.contains === 'function' && node.contains(e.target);
      if (!inside(menu.current) && !inside(button.current)) setOpen(false);
    };
    // The menu follows its button when the page scrolls or resizes.
    document.addEventListener('mousedown', away);
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => {
      document.removeEventListener('mousedown', away);
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
    };
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  // Below the button, or above it when the screen has no room below.
  function place() {
    const r = button.current?.getBoundingClientRect?.();
    if (!r || typeof window === 'undefined') return;
    const h = menu.current?.getBoundingClientRect?.().height || 0;
    const below = r.bottom + 4;
    const top = h && below + h > window.innerHeight - 8 && r.top - h - 4 >= 8 ? r.top - h - 4 : below;
    const next = align === 'start' ? { top, left: r.left } : { top, right: Math.max(8, window.innerWidth - r.right) };
    setAt((was) => (was && was.top === next.top && was.left === next.left && was.right === next.right ? was : next));
  }
  const toggle = () => { place(); setOpen((v) => !v); };
  useLayoutEffect(() => { if (open) place(); }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const close = (refocus = true) => { setOpen(false); if (refocus) focusEl(button.current); };
  const keyDown = (e) => {
    const all = list();
    const at = all.indexOf(document.activeElement);
    let to = null;
    if (e.key === 'ArrowDown') to = at < 0 || at === all.length - 1 ? 0 : at + 1;
    else if (e.key === 'ArrowUp') to = at <= 0 ? all.length - 1 : at - 1;
    else if (e.key === 'Home') to = 0;
    else if (e.key === 'End') to = all.length - 1;
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); return; }
    else if (e.key === 'Tab') { close(false); return; }
    if (to === null) return;
    e.preventDefault();
    focusEl(all[to], { preventScroll: true });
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
        disabled={disabled}
        onClick={toggle}
        className={`inline-flex h-11 w-11 items-center justify-center rounded-lg border text-[16px] font-bold leading-none lg:h-9 lg:w-9 ${open
          ? 'border-violet-300 bg-violet-50 text-violet-800 dark:border-violet-700 dark:bg-violet-950/50 dark:text-violet-200'
          : 'border-transparent text-gray-600 hover:border-gray-200 hover:bg-gray-50 dark:text-gray-300 dark:hover:border-gray-700 dark:hover:bg-gray-800'} focus:outline-none focus-visible:ring-2 focus-visible:ring-violet-600 disabled:opacity-50`}
      >
        <span aria-hidden="true">⋯</span>
      </button>
      {open ? portal(
        <div
          ref={menu}
          id={id}
          role="menu"
          aria-label={label}
          onKeyDown={keyDown}
          style={at ? { position: 'fixed', top: at.top, left: at.left, right: at.right } : undefined}
          className={`${at ? 'z-50 ' : `absolute top-full z-30 mt-1 ${align === 'start' ? 'left-0' : 'right-0'} `}min-w-[230px] rounded-xl border border-gray-200 bg-white p-1 shadow-lg dark:border-gray-700 dark:bg-gray-900`}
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
              onClick={() => { close(!item.keepsFocus); item.onSelect?.(button.current); }}
              className={`flex min-h-[40px] w-full items-center gap-2 rounded-lg px-3 text-left max-lg:min-h-[44px] text-[13px] font-semibold focus:outline-none disabled:opacity-50 ${item.danger
                ? 'text-red-700 hover:bg-red-50 focus:bg-red-50 dark:text-red-400 dark:hover:bg-red-950/40 dark:focus:bg-red-950/40'
                : 'text-gray-900 hover:bg-gray-50 focus:bg-gray-100 dark:text-gray-100 dark:hover:bg-gray-800 dark:focus:bg-gray-800'}`}
            >
              <span aria-hidden="true" className="inline-flex w-[14px] justify-center">{item.danger ? BIN : item.glyph}</span>
              {item.label}
            </button>
          )))}
        </div>,
      ) : null}
    </div>
  );
}

/**
 * The open menu goes on `document.body`: an ancestor with a transform or an
 * overflow (the workspace shell, the brief's table) would otherwise clip it
 * or move its fixed position.
 */
function portal(node) {
  return typeof document !== 'undefined' && document.body ? createPortal(node, document.body) : node;
}

/** A hairline, then the red remove: the end of every menu here. */
export const removeItems = (label, onSelect, testid) => [
  { key: 'sep', separator: true },
  { key: 'remove', label, danger: true, keepsFocus: true, onSelect, testid },
];

/** A modal layer: inert page behind, scroll locked, Tab trapped, focus on `initial`. */
function Layer({ labelledBy, describedBy, initial, onEscape, busy, children, testid, phase }) {
  const layer = useRef(null);
  const box = useRef(null);
  const phone = usePhoneWidth();
  useEscapeClose(busy ? null : onEscape);
  useLayoutEffect(() => {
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
        role="alertdialog"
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
 * One confirm, for a reading, a proposal link or a note (RMP-15C, RMP-16,
 * RMP-17B) and every state it passes through (RMP-19): `phase` is
 * `idle | removing | failed | gone`. `goes` is a node; `stays`, `lead`
 * (the line before "This cannot be undone.") and the words are strings.
 */
export function RemoveConfirm({
  testid, title, sub, goes, stays, lead = null, button, phase = 'idle', stillThere, goneTitle, goneText = null,
  onCancel, onRemove, onClose,
}) {
  const id = useId();
  const cancelRef = useRef(null);
  const retryRef = useRef(null);
  const closeRef = useRef(null);
  const busy = phase === 'removing';
  useEffect(() => {
    if (phase === 'failed') focusEl(retryRef.current);
    if (phase === 'gone') focusEl(closeRef.current);
  }, [phase]);

  if (phase === 'gone') {
    return (
      <Layer labelledBy={`${id}-t`} describedBy={goneText ? `${id}-d` : undefined} initial={closeRef} onEscape={onClose} testid={testid} phase="gone">
        {() => (
          <div className="p-5" role="alert">
            <h2 id={`${id}-t`} className="text-[16px] font-extrabold text-gray-900 dark:text-gray-100">{goneTitle}</h2>
            {goneText ? <p id={`${id}-d`} className="mt-1.5 text-[13px] text-gray-700 dark:text-gray-300">{goneText}</p> : null}
            <div className="mt-4 flex justify-end">
              <button ref={closeRef} type="button" className={CANCEL} onClick={onClose} data-testid={`${testid}-close`}>Close</button>
            </div>
          </div>
        )}
      </Layer>
    );
  }

  const removeButton = (phone) => (
    <button
      type="button"
      className={`${DANGER}${phone ? ' min-h-[48px] w-full' : ''}`}
      disabled={busy}
      aria-disabled={busy || undefined}
      onClick={() => { if (!busy) onRemove(); }}
      ref={phase === 'failed' ? retryRef : undefined}
      data-testid={`${testid}-submit`}
    >
      {busy ? (
        <><span aria-hidden="true" className="inline-block h-3.5 w-3.5 animate-spin rounded-full border-2 border-white/40 border-t-white" />Removing…</>
      ) : (<>{BIN}{phase === 'failed' ? 'Try again' : button}</>)}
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
      data-testid={`${testid}-cancel`}
    >
      Cancel
    </button>
  );

  return (
    <Layer labelledBy={`${id}-t`} describedBy={`${id}-w`} initial={cancelRef} onEscape={onCancel} busy={busy} testid={testid} phase={phase}>
      {({ phone }) => (
        <>
          <div className={phone ? '' : 'border-b border-gray-200 px-5 pb-3 pt-5 dark:border-gray-700'}>
            <h2 id={`${id}-t`} className="text-[16px] font-extrabold leading-snug text-gray-900 dark:text-gray-100">{title}</h2>
            {sub ? <p className="mt-1 font-mono text-[11.5px] text-gray-600 dark:text-gray-400" data-testid={`${testid}-sub`}>{sub}</p> : null}
          </div>
          <div className={`space-y-4 ${phone ? 'pt-3' : 'px-5 py-4'}`}>
            {phase === 'failed' ? (
              <div role="alert" className="flex gap-2 rounded-lg border border-red-200 bg-red-50 p-3 text-[12.5px] text-red-900 dark:border-red-900 dark:bg-red-950/40 dark:text-red-200" data-testid={`${testid}-failed`}>
                <span aria-hidden="true" className="font-extrabold">!</span>
                <div><b>{FAILED_TITLE}</b><div>{stillThere}</div></div>
              </div>
            ) : null}
            <section aria-labelledby={`${id}-g`}>
              <h3 id={`${id}-g`} className="mb-1 flex items-center gap-1.5 text-[11px] font-extrabold uppercase tracking-[.08em] text-red-700 dark:text-red-400">{BIN}What goes</h3>
              <div className="text-[12.5px] text-gray-900 dark:text-gray-100" data-testid={`${testid}-goes`}>{goes}</div>
            </section>
            <section aria-labelledby={`${id}-s`}>
              <h3 id={`${id}-s`} className="mb-1 flex items-center gap-1.5 text-[11px] font-extrabold uppercase tracking-[.08em] text-emerald-700 dark:text-emerald-400"><span aria-hidden="true">✓</span>What stays</h3>
              <p className="rounded-lg border border-gray-200 bg-gray-50 p-2.5 text-[12.5px] text-gray-800 dark:border-gray-700 dark:bg-gray-800/60 dark:text-gray-200" data-testid={`${testid}-stays`}>
                {stays}
              </p>
            </section>
            <div className="space-y-0.5">
              {lead ? <p className="text-[12.5px] text-gray-700 dark:text-gray-300" data-testid={`${testid}-lead`}>{lead}</p> : null}
              <p id={`${id}-w`} className="flex items-center gap-1.5 text-[12.5px] font-bold text-amber-800 dark:text-amber-300" data-testid={`${testid}-warn`}>{WARN}{CANNOT_UNDO}</p>
            </div>
          </div>
          <div className={phone ? 'mt-4 flex flex-col gap-2' : 'flex justify-end gap-2 border-t border-gray-200 px-5 py-3 dark:border-gray-700'}>
            {phone ? <>{removeButton(true)}{cancelButton(true)}</> : <>{cancelButton(false)}{removeButton(false)}</>}
          </div>
        </>
      )}
    </Layer>
  );
}

/** The polite toast after a remove (RMP-18). It offers no Undo (Q1 A). */
export function RemovedToast({ text, onDone, testid = 'research-removed-toast' }) {
  useEffect(() => {
    if (!text) return undefined;
    const t = setTimeout(() => onDone?.(), 6000);
    return () => clearTimeout(t);
  }, [text, onDone]);
  return (
    <div role="status" aria-live="polite" className="pointer-events-none fixed inset-x-0 bottom-6 z-40 flex justify-center px-4">
      {text ? (
        <div data-testid={testid} className="pointer-events-auto flex items-center gap-2 rounded-xl bg-gray-900 px-4 py-2.5 text-[13px] font-semibold text-white shadow-lg dark:bg-gray-100 dark:text-gray-900">
          <span aria-hidden="true" className="text-emerald-400 dark:text-emerald-600">✓</span>{text}
        </div>
      ) : null}
    </div>
  );
}

/**
 * Eadwyn's proposal under a reading's header (RMP-15D): built from the empty
 * service line, never a model run, and never a remove. Accept opens this
 * reading's confirm; Edit goes to Record a reading on Markets; Discard hides it.
 */
export function RemovalProposal({ onAccept, onEdit, onDiscard }) {
  return (
    <section
      role="group"
      aria-label="Proposal from Eadwyn: review this reading for removal"
      data-testid="reading-removal-proposal"
      className="rounded-xl border border-violet-200 bg-violet-50/60 p-4 dark:border-violet-800 dark:bg-violet-950/30"
    >
      <p className="flex items-center gap-1.5 text-[10.5px] font-extrabold uppercase tracking-[.08em] text-violet-800 dark:text-violet-300">
        <span aria-hidden="true" className="inline-flex h-4 w-4 items-center justify-center rounded bg-violet-700 text-[9px] text-white">E</span>
        From Eadwyn · proposal
      </p>
      <p className="mt-1.5 text-[13px] font-semibold text-gray-900 dark:text-gray-100">{PROPOSAL_LEAD}</p>
      <p className="mt-1.5 text-[11.5px] text-gray-600 dark:text-gray-400">{PROPOSAL_FOOT}</p>
      <div className="mt-3 flex flex-wrap gap-2">
        <button type="button" className={`${SMALL} border-gray-300 bg-white text-gray-900 dark:border-gray-600 dark:bg-gray-900 dark:text-gray-100`} onClick={onAccept} data-testid="reading-proposal-accept">Accept</button>
        <button type="button" className={`${SMALL} border-gray-300 bg-white text-gray-900 dark:border-gray-600 dark:bg-gray-900 dark:text-gray-100`} onClick={onEdit} data-testid="reading-proposal-edit">Edit</button>
        <button type="button" className={`${SMALL} border-transparent text-gray-700 hover:bg-white/70 dark:text-gray-300 dark:hover:bg-gray-800`} onClick={onDiscard} data-testid="reading-proposal-discard">Discard</button>
      </div>
    </section>
  );
}

/**
 * The remove flow for one record: ONE `DELETE` per press, whatever the
 * clicks, and how it ended. `onEnd({ outcome, target })` gets `removed`,
 * `gone` (after Close) or `cancelled`. `phase` drives the confirm.
 */
export function useRemoval({ remove, onEnd }) {
  const [target, setTarget] = useState(null);
  const [phase, setPhase] = useState('idle');
  const inFlight = useRef(false);
  const opener = useRef(null);
  // `from` is the control that opened the confirm; Cancel returns focus to it.
  const start = (t, from = null) => { opener.current = from; setTarget(t); setPhase('idle'); };
  const finish = (outcome) => {
    const t = target;
    const from = opener.current;
    setTarget(null);
    setPhase('idle');
    // After the layer has gone and the page is no longer inert.
    setTimeout(() => {
      if (outcome === 'cancelled' && from) focusEl(from);
      onEnd?.({ outcome, target: t });
    }, 0);
  };
  const confirm = async () => {
    if (!target || inFlight.current) return;
    inFlight.current = true;
    setPhase('removing');
    try {
      await remove(target);
      inFlight.current = false;
      finish('removed');
    } catch (e) {
      inFlight.current = false;
      setPhase(removeOutcome(e));
    }
  };
  return {
    target,
    phase,
    open: Boolean(target),
    start,
    confirm,
    cancel: () => finish('cancelled'),
    close: () => finish('gone'),
  };
}

/** The reading's What goes (RMP-15C): the reading itself, then the proposals it comes off. */
function ReadingGoes({ item, proposals }) {
  const g = readingGoes(item);
  const p = proposalsLine(proposals);
  return (
    <dl className="grid grid-cols-[96px_minmax(0,1fr)] gap-x-3 gap-y-1.5 max-sm:grid-cols-1 max-sm:gap-y-0.5">
      <dt className="font-semibold text-gray-600 dark:text-gray-400">The reading</dt>
      <dd className="min-w-0 break-words" data-testid="reading-goes-reading">
        <span className="font-mono font-bold">{g.range}</span> {g.rest}, scope {g.scope ?? <i className="text-gray-600 dark:text-gray-400">{NOT_RECORDED}</i>}
      </dd>
      <dt className="font-semibold text-gray-600 dark:text-gray-400 max-sm:mt-1.5">Proposals</dt>
      <dd className="min-w-0 break-words" data-testid="reading-goes-proposals" data-kind={p.kind} aria-busy={p.kind === 'loading' || undefined}>
        {p.kind === 'loading' ? (
          <span className="inline-flex items-center gap-2 text-gray-600 dark:text-gray-400">
            <span aria-hidden="true" className="inline-block h-3 w-20 animate-pulse rounded bg-gray-200 dark:bg-gray-700" />{p.text}
          </span>
        ) : p.kind === 'unreadable' ? (
          <span>
            <span className="mr-1 inline-flex items-center gap-1 rounded-full border border-amber-300 bg-amber-50 px-1.5 py-px text-[11px] font-bold text-amber-900 dark:border-amber-700 dark:bg-amber-950/40 dark:text-amber-200">
              <span aria-hidden="true">!</span>Unreadable
            </span>
            {p.text}
          </span>
        ) : p.text}
      </dd>
    </dl>
  );
}

/**
 * Remove a reading, from its header or a list row. A row knows no proposals,
 * so the confirm reads `GET /market-readings/:uid` beside itself; the page
 * hands over the attachments it already holds. `onEnd({ outcome, target })`.
 */
export function useReadingRemoval({ remove, readReading, onEnd }) {
  const [proposals, setProposals] = useState({ phase: 'loading' });
  const run = useRef(0);
  const flow = useRemoval({ remove: (item) => remove(item.uid), onEnd: (e) => { run.current += 1; onEnd?.(e); } });
  const start = (item, attachments = null, from = null) => {
    const mine = ++run.current;
    flow.start(item, from);
    if (Array.isArray(attachments)) { setProposals({ phase: 'ready', items: attachments }); return; }
    setProposals({ phase: 'loading' });
    Promise.resolve().then(() => readReading(item.uid)).then(
      (full) => { if (run.current === mine) setProposals({ phase: 'ready', items: full?.attachments || [] }); },
      () => { if (run.current === mine) setProposals({ phase: 'error' }); },
    );
  };
  const item = flow.target;
  const node = item ? (
    <RemoveConfirm
      testid="reading-remove-confirm"
      title={readingTitle(item)}
      sub={readingSubLine(item)}
      goes={<ReadingGoes item={item} proposals={proposals} />}
      stays={readingStays(item)}
      button="Remove reading"
      phase={flow.phase}
      stillThere={readingStillThere(proposals)}
      goneTitle={READING_GONE}
      goneText="It may have been removed in another tab."
      onCancel={flow.cancel}
      onRemove={flow.confirm}
      onClose={flow.close}
    />
  ) : null;
  return { start, node, open: flow.open };
}

/** Take a reading off one proposal (RMP-16): `start({ item, attachment })`. */
export function useAttachmentRemoval({ remove, onEnd }) {
  const flow = useRemoval({ remove: (t) => remove(t.attachment.uid), onEnd });
  const t = flow.target;
  const node = t ? (
    <RemoveConfirm
      testid="attachment-remove-confirm"
      title={attachmentTitle(t.attachment)}
      sub={attachmentSubLine(t.item, t.attachment)}
      goes={<p><b>The link</b> · {attachmentGoes(t.attachment)}</p>}
      stays={attachmentStays(t.item, t.attachment)}
      lead={attachmentReattach(t.item)}
      button="Remove from proposal"
      phase={flow.phase}
      stillThere={attachmentStillThere(t.attachment)}
      goneTitle={ATTACHMENT_GONE}
      onCancel={flow.cancel}
      onRemove={flow.confirm}
      onClose={flow.close}
    />
  ) : null;
  return { start: (item, attachment, from = null) => flow.start({ item, attachment }, from), node, open: flow.open };
}

/** Withdraw an Ours note (RMP-17B): `start(note)`; the confirm quotes the note. */
export function useNoteRemoval({ remove, onEnd }) {
  const flow = useRemoval({ remove: (n) => remove(n.uid), onEnd });
  const n = flow.target;
  const node = n ? (
    <RemoveConfirm
      testid="note-remove-confirm"
      title={noteTitle(n)}
      sub={noteSubLine(n)}
      goes={<blockquote className="border-l-2 border-amber-400 pl-2.5 italic text-gray-900 dark:border-amber-600 dark:text-gray-100">{n.body}</blockquote>}
      stays={NOTE_STAYS}
      button="Remove note"
      phase={flow.phase}
      stillThere={NOTE_STILL_THERE}
      goneTitle={NOTE_GONE}
      onCancel={flow.cancel}
      onRemove={flow.confirm}
      onClose={flow.close}
    />
  ) : null;
  return { start: flow.start, node, open: flow.open };
}
