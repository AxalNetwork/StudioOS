import React, { createContext, useContext, useEffect, useId, useLayoutEffect, useRef } from 'react';
import { usePhoneWidth } from './phone/usePhoneWidth.js';
import { FOCUSABLE, inertOutside, lockScroll, pushDialog, tabbable, tabTarget, topmost } from './lightboxFocus.js';

/**
 * The one lightbox shell (D685, #1587): a centred dialog over the page, and a
 * full-screen sheet on a phone. "Record a session" is its first user; Build's,
 * Raise's and Grow's cycle CTAs reuse it (D685 §6), so it carries nothing
 * about recording.
 *
 * WHAT IT GUARANTEES, so no caller has to:
 *   · `role="dialog"` and `aria-modal`, named by `label`.
 *   · Focus moves in on open (the first control, or `initialFocus`), Tab and
 *     Shift+Tab stay inside, and focus goes back to what opened it on close.
 *   · Escape and a click on the backdrop call `onClose`; a click inside does
 *     not. Only the top dialog answers Escape.
 *   · Everything behind it is `inert` and `aria-hidden`, and the page does not
 *     scroll behind it.
 *   · Dark mode, and no blur under `prefers-reduced-motion`.
 *
 * IT IS NOT PORTALLED. It renders where it is mounted, at `z-[80]`: above the
 * Worker AI rail's phone sheet (`workerRail.css`, z 50). Portals cannot be
 * server-rendered, and a dialog that cannot be rendered cannot be tested.
 *
 * `onClose` is the caller's, and it decides what closing means (a route
 * change, a state flip); the shell makes no server call of its own.
 *
 * D695 (#1656): pageBelow="lg" opts into a normal-flow form page below
 * 1024px, with no modal effects. A supplied bar replaces its default back bar.
 *
 * D686 (#1596):
 *   · `size`: `'fit'` (the default) grows with its content; `'tall'` is a
 *     fixed height (820px, or the viewport less 40px) and its body does not
 *     scroll, so the child (an `ActionSheet`) owns its own scroll. Full screen
 *     on a phone either way.
 *   · `onEscape` (default `onClose`) is what Escape does, so a caller can ask
 *     before closing. An Escape another dialog already handled
 *     (`defaultPrevented`) is ignored, and `components/useEscapeClose.js`
 *     shares this stack, so one Escape closes one layer.
 *   · No transform, filter or animation class on the box: a nested
 *     `fixed inset-0` dialog inside it would be clipped to the box.
 *
 * D703 (#1665), page mode's bar and frame:
 *   · `bar` may be a function, called in page mode with `{ title, sub,
 *     onBack }`: the title is `title || label`, and `onBack` is `onEscape`
 *     when set, else `onClose`, so a panel steps back before the page closes.
 *   · With no `bar`, a page takes its bar from `LightboxBarProvider`, which a
 *     caller may put around the content (the cycle route below 1024px), and
 *     draws its own only when there is none.
 *   · `pageClass` is a class for the page's root, such as the cycle gutter.
 *   · `useLightboxPage()` is true inside a lightbox drawn as a page and false
 *     inside one drawn as a dialog, so a dialog opened inside a page keeps its
 *     header (`ActionSheet`'s page mode reads it).
 *
 * D1014 (#2833): `phone="sheet"` draws the dialog as a bottom sheet on a phone
 * (PAY12: "dialogs as bottom sheets") instead of full screen: pinned to the
 * bottom, as tall as its content up to 92% of the viewport, rounded on top.
 * The default, `"full"`, is unchanged.
 */

const LightboxBar = createContext(null);
const LightboxPage = createContext(false);
const LightboxPhone = createContext('full');

/** D1165: a page can give all its nested drawers the same phone sheet form. */
export function LightboxPhoneProvider({ phone = 'full', children }) {
  return <LightboxPhone.Provider value={phone}>{children}</LightboxPhone.Provider>;
}

/** A page-mode bar for every `Lightbox` inside it that is not handed its own: a function of `{ title, sub, onBack }`. */
export function LightboxBarProvider({ bar, children }) {
  return <LightboxBar.Provider value={typeof bar === 'function' ? bar : null}>{children}</LightboxBar.Provider>;
}

/** D1317: the phone form a page gave its drawers (`LightboxPhoneProvider`), so `Sheet` honours it too. */
export function useLightboxPhone() {
  return useContext(LightboxPhone);
}

/** True inside a `Lightbox` drawn as a page, false inside one drawn as a dialog (and outside any). */
export function useLightboxPage() {
  return useContext(LightboxPage);
}

/**
 * D9289 (#9289): the shell's modal behaviour on its own, for a dialog that
 * draws its own frame (Eadwyn's fullscreen view). On mount it locks the
 * page's scroll, makes everything else inert, joins the Escape stack and
 * moves focus in; on unmount it undoes each and gives focus back. It returns
 * the dialog's Tab handler, which keeps Tab and Shift+Tab inside. `off`
 * skips all of it (the page form below 1024px). `Lightbox` itself uses it,
 * so the two can never drift apart.
 */
export function useLightboxFocus(dialog, { id: givenId, off = false, onClose, onEscape, initialFocus, returnFocusTo, keep = null } = {}) {
  const ownId = useId();
  const id = givenId || ownId;
  const close = useRef(onClose);
  close.current = onClose;
  const escape = useRef(onEscape);
  escape.current = onEscape;
  // The dialog is visible on the first paint, so Escape is registered in a
  // layout effect and is already listening for a key in that frame.
  useLayoutEffect(() => {
    if (off) return undefined;
    const el = dialog.current;
    if (!el || typeof document === 'undefined' || typeof el.querySelector !== 'function') return undefined; // no DOM to manage (a server render, a stub)
    const opener = returnFocusTo?.current || document.activeElement;
    const release = lockScroll(document.body);
    const kept = Array.isArray(keep) && typeof document.querySelectorAll === 'function' ? keep.flatMap((sel) => Array.from(document.querySelectorAll(sel))) : [];
    const restore = inertOutside(el, document.body, kept);
    const pop = pushDialog(id);
    const first = (initialFocus?.current) || el.querySelector(FOCUSABLE) || el;
    first.focus?.();
    const onKey = (e) => {
      if (e.key !== 'Escape' || e.defaultPrevented || !topmost(id)) return;
      e.preventDefault();
      (escape.current || close.current)?.();
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      pop(); restore(); release();
      if (opener && opener.isConnected !== false) opener.focus?.();
    };
  }, [id, initialFocus, returnFocusTo, off, keep]);

  const onTab = (e) => {
    if (e.key !== 'Tab') return;
    const el = dialog.current;
    const list = tabbable(el, document.activeElement);
    const to = tabTarget(list, document.activeElement, e.shiftKey);
    if (to === null) return;
    e.preventDefault();
    (to === -1 ? el : list[to]).focus();
  };

  return onTab;
}

export default function Lightbox({
  label, onClose, onEscape, children, eyebrow, title, sub, footer, initialFocus, returnFocusTo, width = 560, size = 'fit', testId = 'lightbox', focusKey, pageBelow, bar: barProp, pageClass = '', phone: phoneForm,
  // D1443 part 4 (#3992): selectors of what stays live behind the dialog (the AIRail and the Ask panel beside an open form).
  keep = null,
}) {
  const id = useId();
  const dialog = useRef(null);
  const close = useRef(onClose);
  close.current = onClose;
  const escape = useRef(onEscape);
  escape.current = onEscape;
  const tall = size === 'tall';
  const inheritedPhone = useContext(LightboxPhone);
  const sheet = (phoneForm || inheritedPhone) === 'sheet';
  const phone = usePhoneWidth();
  const page = pageBelow === 'lg' && phone;
  const providedBar = useContext(LightboxBar);

  const onTab = useLightboxFocus(dialog, { id, off: page, onClose, onEscape, initialFocus, returnFocusTo, keep });

  // D686 §5.4 (#1597): the frame's content can swap (Build's list ⇄ a tool) under
  // the same dialog. A swap that removed the focused control leaves focus on
  // <body>; move it to the new view's first control instead.
  const firstKey = useRef(focusKey);
  useEffect(() => {
    if (page || focusKey === firstKey.current) return;
    firstKey.current = focusKey;
    const el = dialog.current;
    if (!el || typeof document === 'undefined' || typeof el.querySelector !== 'function') return;
    if (typeof el.contains === 'function' && el.contains(document.activeElement)) return;
    (el.querySelector(FOCUSABLE) || el).focus?.();
  }, [focusKey, page]);

  // D695: an opt-in page has no modal effects or fixed/scrolling frame.
  if (page) {
    const back = typeof eyebrow === 'string' ? eyebrow.split(' · ').at(-1) : title || label;
    // A bar function (passed, or provided by the caller) is drawn with this page's title, sub and Back.
    const barFor = typeof barProp === 'function' ? barProp : barProp ? null : providedBar;
    const bar = barFor
      ? barFor({ title: title || label, sub, onBack: () => (escape.current || close.current)?.() })
      : barProp;
    return <section data-testid={testId + '-page'} className={`min-w-0 bg-white text-axal-ink dark:bg-gray-950 dark:text-gray-100 ${pageClass}`.trim()}>
      {bar || <header className="px-5 pb-4">
        <button type="button" onClick={() => close.current?.()} data-testid={testId + '-back'} className="flex h-11 items-center text-[13px] font-bold text-axal-violet dark:text-violet-300">‹ {back}</button>
        {title && <h1 className="m-0 text-[19px] font-extrabold text-axal-ink dark:text-gray-100">{title}</h1>}
        {sub && <p className="m-0 mt-1 text-[11.5px] text-axal-muted dark:text-gray-400">{sub}</p>}
      </header>}
      <div data-testid={testId + '-body'}><LightboxPage.Provider value>{children}</LightboxPage.Provider></div>
      {footer && <footer className="border-t border-axal-hairline px-5 py-3.5 dark:border-gray-800">{footer}</footer>}
    </section>;
  }

  return (
    // D1187: the space before the interpolation matters. With none, Tailwind's
    // scanner never saw `max-sm:p-0`, so no phone sheet ever lost its 20px margin.
    <div className={`fixed inset-0 z-[80] flex items-center justify-center p-5 max-sm:p-0 ${sheet ? 'max-sm:items-end' : ''}`} data-testid={`${testId}-layer`} data-size={tall ? 'tall' : 'fit'} data-phone={sheet ? 'sheet' : undefined}>
      <div
        aria-hidden="true"
        data-testid={`${testId}-backdrop`}
        className="absolute inset-0 bg-zinc-900/[.42] motion-safe:backdrop-blur-[2px] dark:bg-black/60"
        onMouseDown={(e) => { if (e.target === e.currentTarget) close.current?.(); }}
      />
      <div
        ref={dialog}
        role="dialog"
        aria-modal="true"
        aria-label={label}
        tabIndex={-1}
        data-testid={testId}
        onKeyDown={onTab}
        style={{ maxWidth: width }}
        className={`relative flex w-full flex-col overflow-hidden rounded-2xl border border-axal-hairline bg-white shadow-[0_24px_64px_rgba(24,24,27,.24)] outline-none dark:border-gray-800 dark:bg-gray-950 ${sheet ? 'max-sm:max-h-[92dvh] max-sm:!max-w-none max-sm:rounded-b-none max-sm:rounded-t-2xl max-sm:border-x-0 max-sm:border-b-0' : 'max-sm:h-full max-sm:max-h-none max-sm:!max-w-none max-sm:rounded-none max-sm:border-0'} ${tall ? 'h-[min(820px,calc(100dvh-40px))]' : 'max-h-[min(92vh,820px)]'}`}
      >
        {(title || eyebrow) && (
          <header className="flex items-start justify-between gap-3 border-b border-axal-hairline px-5 py-[18px] dark:border-gray-800">
            <div className="min-w-0">
              {eyebrow && <div className="text-[10px] font-extrabold uppercase tracking-[.09em] text-axal-violet dark:text-violet-300">{eyebrow}</div>}
              {title && <h2 className="m-0 text-[18px] font-extrabold tracking-[-.02em] text-axal-ink dark:text-gray-100">{title}</h2>}
              {sub && <p className="m-0 mt-0.5 text-[12.5px] text-axal-muted dark:text-gray-400">{sub}</p>}
            </div>
            <button type="button" onClick={() => close.current?.()} aria-label="Close" data-testid={`${testId}-close`}
              className="-mr-1 inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-[20px] sm:h-9 sm:w-9 leading-none text-axal-muted hover:bg-gray-100 hover:text-axal-ink dark:text-gray-400 dark:hover:bg-gray-800 dark:hover:text-gray-100">×</button>
          </header>
        )}
        <div className={tall ? 'min-h-0 flex-1 overflow-hidden' : 'min-h-0 flex-1 overflow-y-auto overscroll-contain'} data-testid={`${testId}-body`}><LightboxPage.Provider value={false}>{children}</LightboxPage.Provider></div>
        {footer && <footer className="border-t border-axal-hairline px-5 py-3.5 dark:border-gray-800">{footer}</footer>}
      </div>
    </div>
  );
}
