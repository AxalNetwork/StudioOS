/**
 * D8683 part 3 (#8683, canvas LPV-2, LPV-7 to LPV-9): one of the investor's two
 * fund rows in the sidebar, "Axal VC Fund" or "My fund". It says whose fund it
 * is before it is opened: a tag (a glyph and a word) and a sub-line.
 *
 * The sub-line is the row's accessible description at every width. It is drawn
 * under the label in the phone menu, and as a tooltip on hover or keyboard
 * focus on desktop. Collapsed, the row shows its short word and the tag's glyph
 * in the corner, and the description adds the full label and the tag.
 *
 * A locked "My fund" is a link like any other: `/funds` draws the locked page
 * (owner's answer Q2 A, D8683-p2).
 */
import React, { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link } from 'react-router-dom';
import { Check, Clock3, Lock, SquareSlash } from 'lucide-react';
import { standingRow } from '../lib/fundStandingModel.js';
import { useFundStandingSource } from '../hooks/useFundStanding.js';

const GLYPH = { ok: Check, pending: Clock3, lock: Lock, unread: SquareSlash };
const TONE = {
  ok: 'border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950 dark:text-emerald-300',
  pending: 'border-dashed border-gray-400 bg-white text-gray-700 dark:border-gray-500 dark:bg-gray-900 dark:text-gray-200',
  lock: 'border-gray-200 bg-gray-100 text-gray-600 dark:border-gray-700 dark:bg-gray-800 dark:text-gray-300',
  unread: 'border-gray-300 bg-gray-50 text-gray-900 dark:border-gray-600 dark:bg-gray-800 dark:text-gray-100',
};
const ACTIVE = {
  advisor: 'text-emerald-700 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-950/40 border-r-2 border-emerald-600',
  partner: 'text-amber-700 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/40 border-r-2 border-amber-500',
  other: 'text-violet-600 dark:text-violet-300 bg-violet-50 dark:bg-violet-900/30 border-r-2 border-violet-600',
};
const REST = 'text-gray-600 dark:text-gray-300 hover:text-gray-900 dark:hover:text-gray-100 hover:bg-gray-100 dark:hover:bg-gray-800';
const FOCUS = 'focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-violet-600 dark:focus-visible:outline-violet-400';
/** Long enough to move the pointer from the row onto the tooltip. */
const LINGER = 150;

function Tag({ tag }) {
  const Glyph = GLYPH[tag.tone];
  return (
    <span className={`inline-flex min-h-5 flex-none items-center gap-1 whitespace-nowrap rounded-full border px-1.5 text-[11px] font-bold ${TONE[tag.tone]}`} data-testid="fund-row-tag">
      <Glyph size={11} strokeWidth={2.4} aria-hidden="true" className={tag.tone === 'unread' ? 'text-red-700 dark:text-red-300' : undefined} />{tag.label}
    </span>
  );
}

/** The desktop tooltip: open on hover or keyboard focus, closed by Escape, a scroll or leaving. */
function useTip() {
  const [at, setAt] = useState(null);
  const timer = useRef(null);
  const stay = () => { clearTimeout(timer.current); timer.current = null; };
  const hide = () => { stay(); setAt(null); };
  const show = (el) => {
    stay();
    // Below 1024px the sub-line is on the row itself.
    if (typeof window === 'undefined' || !window.matchMedia('(min-width: 1024px)').matches) return;
    const box = el.getBoundingClientRect();
    setAt({ left: box.right, top: box.top });
  };
  useEffect(() => stay, []);
  useEffect(() => {
    if (!at) return undefined;
    const key = (e) => { if (e.key === 'Escape') hide(); };
    window.addEventListener('keydown', key);
    window.addEventListener('scroll', hide, true);
    return () => { window.removeEventListener('keydown', key); window.removeEventListener('scroll', hide, true); };
  }, [at]);
  const leave = () => { stay(); timer.current = setTimeout(() => setAt(null), LINGER); };
  return { at, stay, hide, leave, show };
}

/** The sidebar's row: it reads the member's standing, once however many rows ask. */
export function FundStandingNavRow({ user, companyUid, pathname, ...row }) {
  return <FundStandingRow {...row} standing={useFundStandingSource({ user, companyUid, pathname })} />;
}

export default function FundStandingRow({ item, standing, locked = false, active = false, collapsed = false, accent = 'other', label = item.label, onNavigate }) {
  const id = useId();
  const tip = useTip();
  const { tag, sub, loading } = standingRow(item.standing, standing, { locked });
  const Icon = item.icon;
  const Glyph = tag ? GLYPH[tag.tone] : null;
  const tone = active ? (ACTIVE[accent] || ACTIVE.other) : REST;
  return (
    <>
      <Link
        to={item.to}
        onClick={() => { tip.hide(); onNavigate?.(); }}
        onPointerEnter={(e) => { if (e.pointerType === 'mouse') tip.show(e.currentTarget); }}
        onPointerLeave={tip.leave}
        onFocus={(e) => { if (e.currentTarget.matches(':focus-visible')) tip.show(e.currentTarget); }}
        onBlur={tip.hide}
        aria-current={active ? 'page' : undefined}
        aria-describedby={id}
        className={collapsed
          ? `relative flex flex-col items-center gap-0.5 px-1 py-2 text-[10px] transition-colors ${tone} ${FOCUS}`
          : `flex items-center gap-3 px-5 py-2 text-sm transition-colors max-lg:items-start ${tone} ${FOCUS}`}
        data-testid={`fund-row-${item.standing}`}
        data-locked={locked ? 'true' : undefined}
      >
        {Icon && <Icon size={collapsed ? 18 : 16} aria-hidden="true" className="flex-none max-lg:mt-0.5" />}
        {collapsed ? (
          <>
            <span className="w-full truncate text-center">{item.short || item.label}</span>
            {Glyph && (
              <span className={`absolute right-3 top-1 grid h-4 w-4 place-items-center rounded-full border ${TONE[tag.tone]}`} aria-hidden="true" data-testid="fund-row-corner">
                <Glyph size={10} strokeWidth={2.4} />
              </span>
            )}
            <span id={id} hidden>{`${item.label}${tag ? `, ${tag.label}` : ''}. ${sub}`}</span>
          </>
        ) : (
          <span className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
              <span>{label}</span>
              {tag && <Tag tag={tag} />}
              {loading && <span className="h-4 w-9 flex-none animate-pulse rounded-full bg-gray-200 motion-reduce:animate-none dark:bg-gray-700" aria-hidden="true" data-testid="fund-row-loading" />}
            </span>
            {/* The description, so it is out of the link's name; read through `aria-describedby`. */}
            <span id={id} aria-hidden="true" className="text-xs leading-snug text-gray-600 dark:text-gray-400 lg:hidden" data-testid="fund-row-sub">{sub}</span>
          </span>
        )}
      </Link>
      {tip.at && typeof document !== 'undefined' && createPortal(
        <div
          role="tooltip"
          onPointerEnter={tip.stay}
          onPointerLeave={tip.leave}
          style={{ left: tip.at.left, top: tip.at.top }}
          className="fixed z-[60] pl-2.5"
        >
          <div className="w-60 rounded-lg border border-gray-700 bg-gray-900 px-3 py-2 text-xs leading-snug text-white shadow-lg dark:border-gray-300 dark:bg-gray-100 dark:text-gray-900">
            <b className="font-bold">{item.label}{tag ? ` · ${tag.label}` : ''}</b><br />{sub}
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}
