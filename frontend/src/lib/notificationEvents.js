/**
 * D9831 (#9831) — the Inbox tells the bell that a notification was removed, so
 * the bell's badge drops by one for an unread row, once, without waiting for
 * its 30-second poll. A read row leaves the count alone.
 */
export const NOTIFICATION_REMOVED_EVENT = 'studioos:notification_removed';

/** Announce one removal. `unread` is whether the row was unread when it left. */
export function announceNotificationRemoved(id, unread) {
  if (typeof window === 'undefined' || typeof window.dispatchEvent !== 'function' || typeof CustomEvent !== 'function') return;
  window.dispatchEvent(new CustomEvent(NOTIFICATION_REMOVED_EVENT, { detail: { id, unread: !!unread } }));
}
