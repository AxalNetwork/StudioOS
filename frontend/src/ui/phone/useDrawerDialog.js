import { useEffect, useRef } from 'react';
import { useLocation } from 'react-router-dom';
import { useEscapeClose } from '../../components/useEscapeClose.js';
import { tabbable, tabTarget } from '../lightboxFocus.js';

/**
 * D8682 (#8682, AMN11, AMN22, AMN80): the workspace drawer below 1024px as a
 * modal dialog named "Workspace menu". The shell's `<aside>` holds the sidebar
 * at every width; below 1024px, while open, it is a dialog: focus goes to its
 * Close button, Tab stays inside it, and Escape, Close or the scrim closes it
 * and returns focus to the control that opened it (☰, or the tab bar's More).
 * A row that navigates closes it too, and focus is then left to the new page.
 * While closed below 1024px the off-screen drawer is inert, so Tab never walks
 * into links nobody can see. At 1024px and up it is the sidebar: no change.
 *
 * Returns the props for the `<aside>`.
 */
export function useDrawerDialog({ open, phone, onClose }) {
  const ref = useRef(null);
  const opener = useRef(null);
  const { pathname } = useLocation();
  const routeAtOpen = useRef(pathname);
  const modal = Boolean(open && phone);
  useEscapeClose(onClose, { active: modal });

  useEffect(() => {
    const node = ref.current;
    if (!node) return undefined;
    if (phone && !open) node.setAttribute('inert', '');
    else node.removeAttribute('inert');
    return undefined;
  }, [open, phone]);

  useEffect(() => {
    if (!modal) return undefined;
    const active = typeof document === 'undefined' ? null : document.activeElement;
    opener.current = active && !ref.current?.contains(active) ? active : null;
    routeAtOpen.current = pathname;
    const close = ref.current?.querySelector?.('[aria-label="Close menu"]');
    (close || tabbable(ref.current)[0] || ref.current)?.focus?.();
    return () => {
      const back = opener.current;
      opener.current = null;
      // A row that navigated: the new page takes focus, not the trigger.
      if (typeof window !== 'undefined' && window.location.pathname !== routeAtOpen.current) return;
      if (back && back.isConnected) back.focus?.();
    };
    // `pathname` is read when the drawer opens only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [modal]);

  function onKeyDown(event) {
    if (!modal || event.key !== 'Tab') return;
    const targets = tabbable(ref.current, document.activeElement);
    const next = tabTarget(targets, document.activeElement, event.shiftKey);
    if (next !== null && next >= 0) { event.preventDefault(); targets[next]?.focus(); }
  }

  return modal
    ? { ref, onKeyDown, role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Workspace menu', id: 'workspace-menu', 'data-workspace-drawer': 'open' }
    : { ref, id: 'workspace-menu', 'data-workspace-drawer': phone ? 'closed' : 'sidebar' };
}
