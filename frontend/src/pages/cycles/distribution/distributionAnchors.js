/**
 * D6106 (#6106) — where the old Overview body's parts live now, and how a link
 * to one still lands on it.
 *
 * `/grow/distribution#from-mercury` is an address people and older messages
 * hold. The part moved to a tab, so Overview replaces that address with the
 * tab's own (`anchorRedirect`), search and hash kept: the old entry leaves the
 * history, so Back goes where the reader came from. A tab is never Overview,
 * so the redirect cannot run twice.
 */
import { useEffect } from 'react';
import { useLocation } from 'react-router-dom';

/** Each part's anchor and the one tab that draws it. */
export const PART_TABS = Object.freeze({
  'from-mercury': 'channels',
  'from-facebook': 'channels',
  'from-x': 'channels',
  'from-tiktok': 'channels',
  'from-beehiiv': 'newsletter',
  'from-notion': 'calendar',
});

/** The part a URL hash names, or null. Own keys only, so `#constructor` is nothing. */
export function partOf(hash) {
  const id = String(hash || '').replace(/^#/, '');
  return Object.hasOwn(PART_TABS, id) ? id : null;
}

/** Overview's address with a moved part's hash becomes that part's tab; anything else is null. */
export function anchorRedirect(tab, { search = '', hash = '' } = {}) {
  const part = partOf(hash);
  return part && tab === 'overview' ? { pathname: `/grow/distribution/${PART_TABS[part]}`, search, hash: `#${part}` } : null;
}

const GESTURES = ['wheel', 'touchstart', 'pointerdown', 'keydown'];

/**
 * Scroll to a part and focus it as soon as it is drawn, then hold it there for
 * `settle` ms while the blocks above it load, because each one pushes it down.
 * A part drawn again (its loading card replaced by its figures) is landed on
 * again. The hold does not start while the part says `aria-busy`. The reader's
 * first scroll, tap or key ends it: the page never moves under a reader.
 * Returns the stop function.
 */
export function landOnPart(id, { doc = document, win = window, settle = 3000 } = {}) {
  let landed = null, timer = null, observer = null, sizes = null, done = false;
  const stop = () => {
    if (done) return;
    done = true;
    observer?.disconnect(); sizes?.disconnect(); win.clearTimeout(timer);
    for (const name of GESTURES) win.removeEventListener(name, stop, true);
  };
  const look = () => {
    if (done) return;
    const el = doc.getElementById(id);
    if (!el) return;
    if (el !== landed) {
      landed = el;
      if (!el.hasAttribute('tabindex')) el.setAttribute('tabindex', '-1');
      el.focus({ preventScroll: true });
    }
    el.scrollIntoView({ block: 'start' });
    if (timer == null && el.getAttribute('aria-busy') !== 'true') timer = win.setTimeout(stop, settle);
  };
  for (const name of GESTURES) win.addEventListener(name, stop, true);
  if (typeof win.MutationObserver === 'function') {
    observer = new win.MutationObserver(look);
    observer.observe(doc.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['aria-busy'] });
  }
  if (typeof win.ResizeObserver === 'function') {
    sizes = new win.ResizeObserver(look);
    sizes.observe(doc.body);
  }
  look();
  return stop;
}

/** On a tab, land on the part the address names, once per navigation. */
export function useLandOnPart(tab) {
  const { hash, key } = useLocation();
  const part = partOf(hash);
  const here = part && PART_TABS[part] === tab ? part : null;
  useEffect(() => (here ? landOnPart(here) : undefined), [here, key]);
}
