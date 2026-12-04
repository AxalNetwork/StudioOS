import React, { useEffect, useRef } from 'react';
import { Link } from 'react-router-dom';
import { DataState, Unreadable } from '../../../ui/Honesty.jsx';
import { LEAVE_MESSAGE, useLeaveGuard } from '../../../lib/leaveGuard.js';

export const panel = 'rounded-xl border border-gray-200 bg-white p-4 sm:p-5 dark:border-gray-800 dark:bg-gray-900';
export const quiet = 'text-sm text-gray-600 dark:text-gray-400';
export const heading = 'text-lg font-bold tracking-tight';
export const control = 'block min-h-11 w-full rounded-md border border-gray-300 bg-white px-3 py-2 text-sm text-gray-950 focus:outline-2 focus:outline-offset-2 focus:outline-rose-700 disabled:bg-gray-100 dark:border-gray-700 dark:bg-gray-950 dark:text-white dark:focus:outline-rose-300 dark:disabled:bg-gray-800';
export const button = 'inline-flex min-h-11 items-center justify-center rounded-md border border-gray-300 px-3 py-2 text-sm font-semibold hover:bg-gray-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-rose-700 disabled:opacity-50 dark:border-gray-700 dark:hover:bg-gray-800 dark:focus-visible:outline-rose-300';
export const primary = 'inline-flex min-h-11 items-center justify-center rounded-md bg-rose-900 px-3 py-2 text-sm font-semibold text-white hover:bg-rose-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-rose-700 disabled:opacity-50 dark:bg-rose-300 dark:text-gray-950 dark:hover:bg-rose-200 dark:focus-visible:outline-rose-300';
export const link = 'text-sm font-semibold text-rose-900 underline-offset-4 hover:underline dark:text-rose-300';
export const warning = 'rounded-lg border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-100';

export function Breadcrumb({ children }) {
  return <nav aria-label="Breadcrumb" className={quiet}><Link className={link} to="/admin/deals">Deals</Link> <span aria-hidden="true">/</span> {children}</nav>;
}

export function ReadState({ read, name }) {
  if (read.status === 'loading') return <p role="status" className={quiet}>Loading {name}…</p>;
  if (read.status === 'unreadable' || read.refreshError) return <Unreadable what={name} onRetry={read.reload} />;
  if (read.data?.kind === 'refused') return <DataState state="refused" reason="Your session cannot read this private workspace." />;
  if (read.data?.kind === 'missing') return <p role="status" className={quiet}>This preparation is unavailable on this deployment.</p>;
  return null;
}

// Keep sections of the same draft navigable. Other in-app navigation gets an
// inline decision rather than a browser confirm. The shared guard also handles reload.
export function useDraftLeaveGuard(dirty, pathname, warn) {
  const allowed = useRef(false);
  useLeaveGuard(dirty, LEAVE_MESSAGE, () => {
    if (allowed.current) return true;
    warn();
    return false;
  }, (destination) => destination.pathname === pathname);
  return allowed;
}

export function LeaveNotice({ open, onDiscard, onStay, busy, pending }) {
  const stayButton = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    const previous = document.activeElement;
    stayButton.current?.focus?.();
    return () => { if (previous?.isConnected) previous.focus?.(); };
  }, [open]);
  if (!open) return null;
  return (
    <div role="alert" className={warning}>
      <p>{busy ? 'Wait for the save to finish before leaving this draft.' : pending
        ? 'Check the save outcome before leaving this draft.'
        : 'You have unsaved changes. Keep editing or discard the local changes before leaving.'}</p>
      <div className="mt-2 flex flex-wrap gap-2">
        <button ref={stayButton} type="button" className={button} onClick={onStay}>Keep editing</button>
        {!busy && !pending && <button type="button" className={button} onClick={onDiscard}>Discard local changes</button>}
      </div>
    </div>
  );
}
