// Shared read-model helpers for the Inbox page and the notification bell
// (issue #10476). The account unread count comes from
// `/notifications/unread-count`, never from whichever rows happen to be
// loaded, and a failed mark-read may only clear local state on success.

export function markReadFailure(err) {
  const status = Number(err?.status);
  if (Number.isFinite(status) && status >= 400) {
    return { kind: 'refused', message: 'Could not mark that read. Try again.' };
  }
  return { kind: 'uncertain', message: 'Connection lost while marking read. Re-reading…' };
}

export function markRowsRead(items, ids, at) {
  const wanted = new Set(ids);
  return items.map((n) => (wanted.has(n.id) ? { ...n, read_at: n.read_at || at } : n));
}

export function inboxSubtitle({ listUnreadable = false, count = null, countUnreadable = false } = {}) {
  if (listUnreadable) return 'This list could not be loaded.';
  if (countUnreadable || count == null) return 'Everything the platform has sent you.';
  return count > 0
    ? `Everything the platform has sent you · ${count} unread.`
    : 'Everything the platform has sent you.';
}

export function markAllEnabled({ count = null, countUnreadable = false, busy = false } = {}) {
  return !busy && !countUnreadable && Number(count) > 0;
}
