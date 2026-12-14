/**
 * Focus moves the app makes for the person, after a commit.
 *
 *   useFocusRequest   #9912 (D8676): focus once on the element `pick` returns when `when` is set, then clear the ask.
 *                     Moved here from components/auth/RegisterRole.jsx, which still exports it, so the public site's
 *                     frame can use it without loading the register step.
 *   useArrivalFocus   #10245 (D10245): on arrival at a public page, by a full load or an in-app link, focus goes to
 *                     the page's main heading or its first field, without scrolling and never out of a field the
 *                     person is typing in. A link to a section on the page (`#id` it renders) keeps its own place.
 *   arrivalTarget     the main heading (`h1`, made focusable with `tabindex="-1"`), else the first field, in `root`.
 *   typingIn          whether focus is in a field: an input, select, textarea or contenteditable that is not <body>.
 */
import { useLayoutEffect } from 'react';
import { useLocation } from 'react-router-dom';

const FIELDS = 'input:not([type="hidden"]):not([disabled]), select:not([disabled]), textarea:not([disabled])';

/** Whether the person is typing: focus is in a field, never <body>. */
export function typingIn(doc = typeof document !== 'undefined' ? document : null) {
  const active = doc?.activeElement;
  if (!active || active === doc.body) return false;
  return ['INPUT', 'SELECT', 'TEXTAREA'].includes(active.tagName) || active.isContentEditable === true;
}

/**
 * Moves focus once to the element `pick` returns, after commit, when `when` is set; then clears the request.
 * `preventScroll` focuses without scrolling; `unlessTyping` leaves focus where it is while the person is in a field.
 */
export function useFocusRequest(pick, when, clear, { preventScroll = false, unlessTyping = false } = {}) {
  useLayoutEffect(() => {
    if (!when) return;
    if (unlessTyping && typingIn()) return;
    const el = pick();
    if (!el) return;
    if (preventScroll) el.focus({ preventScroll: true });
    else el.focus();
    clear?.();
  }, [when]); // eslint-disable-line react-hooks/exhaustive-deps
}

/** The page's main heading, made focusable without entering the Tab order; else its first field; else null. */
export function arrivalTarget(root) {
  if (!root?.querySelector) return null;
  const heading = root.querySelector('h1');
  if (heading) {
    if (!heading.hasAttribute('tabindex')) heading.setAttribute('tabindex', '-1');
    return heading;
  }
  return root.querySelector(FIELDS);
}

/** Whether `hash` names an element on the page (a link to a section, which keeps its own place). */
export function namesSection(hash, doc = typeof document !== 'undefined' ? document : null) {
  if (!hash || hash === '#' || !doc?.getElementById) return false;
  let id = hash.slice(1);
  try { id = decodeURIComponent(id); } catch { /* the raw id */ }
  return !!doc.getElementById(id);
}

/**
 * Focus on arrival: once per path (a full load mounts the page, an in-app link changes the path), never for a change
 * of query alone (a tab or interval on the same page) and never when the address names a section that is on the page.
 */
export function useArrivalFocus(pick) {
  const { pathname, hash } = useLocation();
  useFocusRequest(() => (namesSection(hash) ? null : pick()), pathname, undefined, { preventScroll: true, unlessTyping: true });
}
