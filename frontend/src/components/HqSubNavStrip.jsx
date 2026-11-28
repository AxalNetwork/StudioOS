/**
 * The H36 sub-navigation strip's chrome (D285): a row of links under an HQ
 * row's title that stays visible on every item's page. Its items are literal links written in App.jsx — the shell — so
 * the reachability walk can see them; this file owns only the states and the
 * phone rule.
 *
 * States, from H36: default is a link at weight 600; the selected item is
 * oxblood with a 2px underline and `aria-current`; keyboard focus is a 2px
 * ring at offset 2. At phone width the strip scrolls inside its own
 * container — the page never scrolls sideways — and the selected item is
 * brought into view by that container on load, not by the window.
 *
 * D4860 part 5 (#4860, findings 12 and 13), the Platform strip only:
 *   · a group's name (Infrastructure, Payments, AI, …) is drawn before its
 *     first item, from `HQ_STRIPS`, so App.jsx keeps plain links;
 *   · a console whose address is outside `/admin/platform` (Monitoring,
 *     Telegram) carries an "HQ" mark that says where it lives;
 *   · Overview carries the overall Platform health, always, and a console
 *     carries its state where it is not Healthy (`lib/platformStrip.js`,
 *     the overview's own rule). A symbol and a word, never colour alone;
 *     Unknown is its own dashed state and is never drawn as Healthy.
 *   · a link is `relative`, so its screen-reader text (`sr-only`, absolutely
 *     placed) stays inside the strip's scroller: without it the far items'
 *     text set the page's width and the page scrolled sideways.
 */
import React, { useEffect, useRef } from 'react';
import { useLocation } from 'react-router-dom';
import { usePlatformStrip } from '../lib/platformStrip.js';
import { StripStates } from './hqStripContext.js';
export { StripState, ElsewhereInHq, StripLink } from './HqStripLinks.jsx';

export default function HqSubNavStrip({ label, children }) {
  const location = useLocation();
  const containerRef = useRef(null);
  const platform = label === 'Platform';
  const snap = usePlatformStrip(platform, location.pathname);

  // The container scrolls the selected item into view, never the window: a
  // window scroll would move the page to reach a strip that sits at its top.
  useEffect(() => {
    const c = containerRef.current;
    const el = c?.querySelector('[aria-current="page"]');
    if (!c || !el) return;
    const left = el.offsetLeft - c.offsetLeft;
    const right = left + el.offsetWidth;
    if (left < c.scrollLeft) c.scrollLeft = Math.max(0, left - 8);
    else if (right > c.scrollLeft + c.clientWidth) c.scrollLeft = right - c.clientWidth + 8;
  }, [location.pathname]);

  return (
    <nav
      aria-label={`${label} sections`}
      data-testid={`hq-strip-${label.toLowerCase()}`}
      className="px-4 md:px-6 pt-3 bg-gray-50 dark:bg-gray-950"
    >
      <StripStates.Provider value={platform ? { snap } : null}>
        <div ref={containerRef} className="overflow-x-auto border-b border-gray-200 dark:border-gray-800">
          <div className="flex gap-1 w-max">{children}</div>
        </div>
      </StripStates.Provider>
    </nav>
  );
}
