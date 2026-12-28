/**
 * D8683 part 3 (#8683, canvas LPV-3): the parts the two fund destinations
 * share, so each heading says whose fund it is and points to the other.
 *
 *   FundCrumb      "My fund › Overview", "My fund ‹ LPs"; the first part is a link when `to` is given.
 *   FundCrossLine  the line to the other row. It draws only a standing that was
 *                  read: to My fund for a GP, to Axal VC Fund for an LP.
 *   useFundArrival puts focus on the page's h1 on arrival.
 */
import { useRef } from 'react';
import { Link } from 'react-router-dom';
import { useArrivalFocus, arrivalTarget } from '../hooks/useFocusRequest';
import { useFundStanding } from '../hooks/useFundStanding';

export const AXAL_FUND_PATH = '/spinout-lab/investor-workspace';
export const OWN_FUND_PATH = '/funds';

const LINK = 'inline-flex min-h-6 items-center rounded font-semibold text-violet-700 underline-offset-2 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-violet-600 max-lg:min-h-11 dark:text-violet-300 dark:focus-visible:outline-violet-400';

export function FundCrumb({ label, to, current, separator = '›', className = 'mb-2' }) {
  return (
    <nav aria-label="Breadcrumb" className={`flex flex-wrap items-center gap-1.5 text-xs text-gray-600 dark:text-gray-400 ${className}`} data-testid="fund-crumb">
      {to ? <Link to={to} className={LINK}>{label}</Link> : <span>{label}</span>}
      <span aria-hidden="true">{separator}</span>
      <b aria-current="page" className="font-semibold text-gray-900 dark:text-gray-100">{current}</b>
    </nav>
  );
}

/** `from` is the page it is drawn on: 'axal' or 'own'. */
export function FundCrossLine({ from, className = 'mt-2' }) {
  const { lp, gp, lpAxal } = useFundStanding();
  const cls = `flex flex-wrap items-center gap-x-1 text-[13px] text-gray-700 dark:text-gray-300 ${className}`;
  if (from === 'axal') {
    return gp === 'gp'
      ? <p className={cls} data-testid="fund-cross-line">The fund you run for your own LPs is in <Link to={OWN_FUND_PATH} className={LINK}>My fund ›</Link></p>
      : null;
  }
  return lp === 'lp'
    ? <p className={cls} data-testid="fund-cross-line">Your own LP seat{lpAxal ? ' in Axal VC' : ''} is in <Link to={AXAL_FUND_PATH} className={LINK}>Axal VC Fund ›</Link></p>
    : null;
}

/** A ref for the page's root: its h1 takes focus on arrival, without scrolling and never out of a field. */
export function useFundArrival() {
  const root = useRef(null);
  useArrivalFocus(() => arrivalTarget(root.current));
  return root;
}
