import React, { Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { AXAL_MARK } from '../../components/AxalLogo.jsx';
import { builtRelease } from '../../lib/release.js';
import { PhoneSheet, SheetRow } from './PhoneSheet.jsx';
import {
  accountLabel, accountMenuRows, contextLine, releaseFooter, releaseWord, roleLine, shortcutsFor, shortcutsLabel,
} from './narrowHeaderModel.js';
import { initialsOf } from './AccountSheet.jsx';

// The same lazy module the desktop header and the founder band load: one chunk, one poll.
const NotificationBell = lazy(() => import('../../components/NotificationBell.jsx'));

/**
 * D8682 (#8682): every 44 × 44 px target in the row, the glyph centred, and a
 * 2px violet focus ring drawn inside the target so the row never clips it
 * (AMN80). An open menu's trigger is lavender (AMN60 "Open state").
 */
export const NARROW_TARGET = 'relative inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-gray-600 '
  + 'hover:bg-gray-100 dark:text-gray-300 dark:hover:bg-gray-800 focus:outline-none focus-visible:outline focus-visible:outline-2 '
  + 'focus-visible:-outline-offset-2 focus-visible:outline-violet-600 dark:focus-visible:outline-violet-400';
const OPEN = 'bg-violet-50 text-violet-800 dark:bg-violet-900/40 dark:text-violet-200';

const STAGE_TONE = {
  alpha: 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-200',
  beta: 'bg-sky-100 text-sky-800 dark:bg-sky-900/40 dark:text-sky-200',
  rc: 'bg-violet-100 text-violet-800 dark:bg-violet-900/40 dark:text-violet-200',
};

const Glyph = ({ d, size = 20 }) => (
  <svg aria-hidden="true" focusable="false" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">{d}</svg>
);
const MENU = <Glyph d={<path d="M4 6h16M4 12h16M4 18h16" />} />;
const MORE = <Glyph d={<><circle cx="5" cy="12" r="1.6" fill="currentColor" /><circle cx="12" cy="12" r="1.6" fill="currentColor" /><circle cx="19" cy="12" r="1.6" fill="currentColor" /></>} />;
const CLOSE = <Glyph size={18} d={<path d="M6 6l12 12M18 6L6 18" />} />;

/**
 * Shortcuts (AMN13, Q1 A): the header's secondary doors only, as a menu.
 * Enter, Space or a click opens it with focus on the first item; ↓ ↑ Home End
 * move; Escape closes and returns focus to ⋯; Tab out or a click outside
 * closes it.
 */
function ShortcutsMenu({ items }) {
  const [open, setOpen] = useState(false);
  const trigger = useRef(null);
  const box = useRef(null);
  const close = useCallback((refocus) => { setOpen(false); if (refocus) trigger.current?.focus(); }, []);
  useEffect(() => {
    if (!open) return undefined;
    box.current?.querySelector('[role="menuitem"]')?.focus();
    const outside = (e) => {
      if (!box.current?.contains(e.target) && !trigger.current?.contains(e.target)) close(false);
    };
    document.addEventListener('mousedown', outside);
    return () => document.removeEventListener('mousedown', outside);
  }, [open, close]);
  function onKeyDown(e) {
    const list = Array.from(box.current?.querySelectorAll('[role="menuitem"]') || []);
    const at = list.indexOf(document.activeElement);
    const go = (i) => { e.preventDefault(); list[(i + list.length) % list.length]?.focus(); };
    if (e.key === 'ArrowDown') go(at + 1);
    else if (e.key === 'ArrowUp') go(at - 1);
    else if (e.key === 'Home') go(0);
    else if (e.key === 'End') go(list.length - 1);
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(true); }
    else if (e.key === 'Tab') close(false);
  }
  // The menu hangs from the header's right edge (AMN13), not from ⋯, so it never runs past the window's left.
  return (
    <div>
      <button ref={trigger} type="button" className={`${NARROW_TARGET} ${open ? OPEN : ''}`} aria-haspopup="menu"
        aria-expanded={open} aria-controls={open ? 'narrow-shortcuts' : undefined} aria-label={shortcutsLabel(items)}
        data-testid="narrow-shortcuts" onClick={() => setOpen((o) => !o)}>
        {MORE}
      </button>
      {open && (
        <div ref={box} id="narrow-shortcuts" role="menu" aria-label="Shortcuts" onKeyDown={onKeyDown} data-testid="narrow-shortcuts-menu"
          className="absolute right-1.5 top-full z-50 mt-1 w-[236px] max-w-[calc(100vw-12px)] rounded-xl border border-gray-200 bg-white py-1.5 shadow-xl dark:border-gray-700 dark:bg-gray-900">
          <span aria-hidden="true" className="block px-3.5 pb-1 pt-1 text-[10.5px] font-extrabold uppercase tracking-[.08em] text-gray-500 dark:text-gray-400">Shortcuts</span>
          {items.map((i) => (
            <Link key={i.key} to={i.to} role="menuitem" onClick={() => close(false)} data-shortcut={i.key}
              className="flex min-h-[44px] flex-col justify-center px-3.5 py-1.5 text-[14px] font-semibold text-gray-900 hover:bg-gray-50 focus:outline-none focus-visible:bg-violet-50 focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-violet-600 dark:text-gray-100 dark:hover:bg-gray-800 dark:focus-visible:bg-violet-900/40">
              {i.label}
              <small className="text-[12px] font-normal text-gray-600 dark:text-gray-400">{i.line}</small>
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * The account menu below 1024px (AMN12, AMN21, AMN41, AMN43): a modal bottom
 * sheet named by the account, with the full name wrapping in its header, the
 * email and role, the preview or acting-as line, main's rows in main's order,
 * Log Out, and the release tag in the footer. Focus starts on the first row;
 * Escape, Close, the scrim or a swipe down closes it and focus returns to the
 * initials (`PhoneSheet`).
 */
export function NarrowAccountSheet({ user, superAdmin, branchFact, context, actingAs, onLogout, onClose, opener, release }) {
  const { pathname } = useLocation();
  const first = useRef(null);
  const rows = accountMenuRows(user, pathname);
  const name = user?.name || user?.email || 'Your account';
  return (
    <PhoneSheet label={`Account menu, ${name}`} onClose={onClose} opener={opener} initialFocus={first}>
      <div className="flex items-start gap-3 border-b border-gray-200 pb-3 dark:border-gray-800" data-testid="narrow-account-head">
        <span aria-hidden="true" className={`mt-0.5 flex h-11 w-11 shrink-0 items-center justify-center rounded-full font-bold ${actingAs ? 'bg-amber-100 text-amber-900 ring-2 ring-amber-500 dark:bg-amber-900/40 dark:text-amber-100' : 'bg-violet-100 text-violet-700 dark:bg-violet-900/40 dark:text-violet-300'}`}>{initialsOf(user)}</span>
        <div className="min-w-0 flex-1">
          <p className="m-0 break-words text-[15px] font-bold leading-snug text-gray-900 dark:text-gray-100" data-testid="narrow-account-name">{name}</p>
          {user?.name && user?.email ? <p className="m-0 break-all text-[12px] text-gray-600 dark:text-gray-400">{user.email}</p> : null}
          <p className="m-0 text-[12px] text-gray-600 dark:text-gray-400" data-testid="narrow-account-role">{roleLine(user, { superAdmin, branch: branchFact })}</p>
        </div>
        <button type="button" onClick={onClose} aria-label="Close account menu" className={NARROW_TARGET}>{CLOSE}</button>
      </div>
      {context ? (
        <p data-testid="narrow-account-context" data-tone={context.tone}
          className={`mx-0 mb-0 mt-3 rounded-lg px-3 py-2 text-[12.5px] leading-snug ${context.tone === 'acting' ? 'bg-amber-50 text-amber-950 dark:bg-amber-950/40 dark:text-amber-100' : 'bg-violet-50 text-violet-950 dark:bg-violet-950/40 dark:text-violet-100'}`}>
          {context.text}
        </p>
      ) : null}
      <nav aria-label="Account" className="mt-1">
        {rows.map((r, i) => (
          <SheetRowLink key={r.to} row={r} onClose={onClose} innerRef={i === 0 ? first : undefined} />
        ))}
      </nav>
      <div className="mt-2 border-t border-gray-200 dark:border-gray-800">
        <SheetRow title="Log Out" danger onClick={() => { onClose(); onLogout?.(); }} />
      </div>
      <p className="m-0 flex justify-between pt-3 font-mono text-[11px] text-gray-500 dark:text-gray-400" data-testid="narrow-account-release">
        <span>{releaseFooter(release) || 'Release Not recorded'}</span><span>Axal VC</span>
      </p>
    </PhoneSheet>
  );
}

function SheetRowLink({ row, onClose, innerRef }) {
  return (
    <Link ref={innerRef} to={row.to} onClick={onClose} aria-current={row.current ? 'page' : undefined}
      className="flex min-h-[48px] w-full items-center gap-3 border-b border-gray-200 px-1 text-left text-[15px] font-semibold text-gray-900 focus:outline-none focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-violet-600 dark:border-gray-800 dark:text-gray-100">
      <span className="min-w-0 flex-1 truncate">{row.label}</span>
      {row.current ? <span className="text-[12px] font-bold text-violet-700 dark:text-violet-300">Current</span> : <span aria-hidden="true">›</span>}
    </Link>
  );
}

/**
 * D8682 (#8682, AMN10, AMN15, AMN20, AMN50): the signed-in header below 1024px
 * for every role but the founder. Four jobs, one place each: ☰ opens the
 * workspace menu (the shell's drawer, `useDrawerDialog`), ⋯ the Shortcuts, the
 * bell its notifications, and the initials the account menu. The brand shows
 * the mark, the wordmark from 360px, and the release stage word (Q2 A). Mode,
 * preview and support indicators are the bars above the header; page actions
 * stay on the page.
 */
export function NarrowHeader({
  user, onLogout, branchFact = null, activeRole, superAdmin = false, previewing = null, actingAs = null,
  operator = null, drawerOpen = false, onOpenDrawer, release = builtRelease(),
}) {
  const [sheet, setSheet] = useState(false);
  const avatar = useRef(null);
  const close = useCallback(() => setSheet(false), []);
  const shortcuts = shortcutsFor(activeRole);
  const stage = releaseWord(release);
  const context = contextLine({ previewing, actingAs, operator });
  return (
    <>
      <header data-testid="narrow-header" aria-label="Axal VC"
        className="relative z-40 flex h-14 shrink-0 items-center gap-0.5 border-b border-gray-200 bg-white px-1 dark:border-gray-800 dark:bg-gray-900">
        <button type="button" onClick={onOpenDrawer} aria-label="Open workspace menu" aria-expanded={drawerOpen}
          aria-controls="workspace-menu" data-testid="narrow-workspace" className={`${NARROW_TARGET} ${drawerOpen ? OPEN : ''}`}>
          {MENU}
        </button>
        <span className="flex min-w-0 items-center gap-1.5 px-1" data-testid="narrow-brand">
          <img src={AXAL_MARK} alt="" width="26" height="26" className="block h-[26px] w-[26px] shrink-0 rounded-[6px] object-contain" />
          {/* Below 360px the wordmark hides and stays the brand's name for a screen reader (AMN10). */}
          <span className="hidden text-[14px] font-extrabold tracking-[-.012em] text-gray-900 min-[360px]:inline dark:text-gray-100">Axal VC</span>
          <span className="sr-only min-[360px]:hidden">Axal VC</span>
          {stage ? (
            <span title={stage.title} data-testid="narrow-release-word"
              className={`rounded-full px-1.5 py-0.5 text-[10px] font-semibold leading-none ${STAGE_TONE[stage.stage] || STAGE_TONE.alpha}`}>{stage.word}</span>
          ) : null}
        </span>
        <span className="min-w-0 flex-1" />
        {shortcuts.length ? <ShortcutsMenu items={shortcuts} /> : null}
        <Suspense fallback={<span className="inline-block h-11 w-11" />}>
          <NotificationBell userId={user?.id} tone="narrow" />
        </Suspense>
        {/* The name is in a hidden span, not aria-label: an aria-label that leaves out the initials it shows fails
            WCAG 2.5.3 Label in Name (axe label-content-name-mismatch), and the initials say nothing read aloud. */}
        <button ref={avatar} type="button" onClick={() => setSheet(true)} aria-haspopup="dialog" aria-expanded={sheet}
          data-testid="narrow-account" data-tour="account-menu"
          className={`${NARROW_TARGET} ${sheet ? OPEN : ''}`}>
          <span className="sr-only" data-testid="narrow-account-label">{accountLabel(user, { actingAs })}</span>
          <span aria-hidden="true" className={`grid h-8 w-8 place-items-center rounded-full text-[12px] font-extrabold ${actingAs ? 'bg-amber-100 text-amber-900 ring-2 ring-amber-500 dark:bg-amber-900/50 dark:text-amber-100' : 'bg-violet-100 text-violet-700 dark:bg-violet-900/50 dark:text-violet-200'}`}>
            {user ? initialsOf(user) : '··'}
          </span>
        </button>
      </header>
      {sheet && (
        <NarrowAccountSheet user={user} superAdmin={superAdmin && !actingAs} branchFact={branchFact} context={context} actingAs={actingAs}
          onLogout={onLogout} onClose={close} opener={avatar} release={release} />
      )}
    </>
  );
}
