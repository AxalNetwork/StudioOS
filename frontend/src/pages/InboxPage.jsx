import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { CheckCheck, Settings as SettingsIcon } from 'lucide-react';
import { api } from '../lib/api';
import NotificationList from '../components/NotificationList';
import { useInboxTesting } from './testing/member/InboxTesting';
import { noticeTarget } from './testing/member/testerModel.js';
import { CleanupProposal, RemoveReviewSheet, useInboxRemove } from './inbox/InboxRemove.jsx';
import CaseList from './inbox/cases/CaseList.jsx';
import CasePage from './inbox/cases/CasePage.jsx';
import { ViewSwitch } from './inbox/cases/CaseParts.jsx';
import { revOf } from './inbox/cases/caseRead.js';
import { inboxSubtitle, markAllEnabled, markReadFailure, markRowsRead } from './inbox/inboxReadModel.js';

/**
 * `/inbox` — the notifications the bell shows, at an address (D144).
 *
 * WHY THIS PAGE EXISTS, and it is not "the inbox was missing". The inbox was
 * already built: `components/NotificationBell.jsx` is mounted in the shell and
 * reads `api.listNotifications()`, with per-row navigation, mark-one-read and
 * mark-all-read. Every worker route behind it exists
 * (`routes/notifications.ts`, mounted at `/api/notifications`).
 *
 * WHAT WAS MISSING IS A URL. `services/notify.ts` builds `${root}/inbox` into
 * the mail it sends — its own comment calls it "the in-app inbox at `/inbox`" —
 * and `App.jsx` registered no such route, so every notification email carried a
 * link to a 404. A dropdown cannot be linked to; that is the whole gap, and it
 * is why this is a page rather than a store. No migration, no new `/api/*`
 * method.
 *
 * THE ROWS COME FROM `NotificationList`, THE SAME COMPONENT THE BELL RENDERS.
 * Writing them again here is the obvious shortcut and the thing to avoid: two
 * renderings drift, and what they would drift about is what a person believes
 * they were told.
 *
 * D9831 (#9831, N3 to N8): Remove, one row after an inline confirm or a
 * reviewed batch from Eadwyn's proposal, on this page only
 * (`inbox/InboxRemove.jsx`). The bell passes no `actionFor` and is unchanged.
 */
function NotificationsInbox() {
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [unreadable, setUnreadable] = useState(false);
  const [busy, setBusy] = useState(false);
  const [accountUnread, setAccountUnread] = useState(null);
  const [countUnreadable, setCountUnreadable] = useState(false);
  const [markStatus, setMarkStatus] = useState('');
  const navigate = useNavigate();
  // D1337 (#3542, PT-M4): a Product testing notice opens its Sheet here.
  const testing = useInboxTesting(items);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const r = await api.listNotifications();
      setItems(r?.notifications || []);
      setUnreadable(false);
    } catch {
      // A failed read is not an empty inbox — the list renders which one.
      setItems([]);
      setUnreadable(true);
    } finally {
      setLoading(false);
    }
  }, []);

  const loadCount = useCallback(async () => {
    try {
      const r = await api.notificationsUnreadCount();
      setAccountUnread(Number(r?.count) || 0);
      setCountUnreadable(false);
    } catch {
      setAccountUnread(null);
      setCountUnreadable(true);
    }
  }, []);

  useEffect(() => { load(); loadCount(); }, [load, loadCount]);

  const markRead = async (n) => {
    if (n.read_at || busy) return;
    setBusy(true);
    try {
      await api.markNotificationsRead({ ids: [n.id] });
      const at = new Date().toISOString();
      setItems((prev) => markRowsRead(prev, [n.id], at));
      setAccountUnread((c) => (c == null ? c : Math.max(0, c - 1)));
      setMarkStatus('');
    } catch (err) {
      const failure = markReadFailure(err);
      setMarkStatus(failure.message);
      if (failure.kind === 'uncertain') await Promise.all([load(), loadCount()]);
    } finally {
      setBusy(false);
    }
  };

  const onItemClick = async (n) => {
    await markRead(n);
    if (testing.openFor(n)) return;
    if (n.link) navigate(n.link);
  };

  const remover = useInboxRemove({ items, setItems, onOpen: onItemClick, onMarkRead: markRead });
  const [review, setReview] = useState(null);
  // Testing's Withdraw (D1337) first, then Remove (D9831), in the one slot.
  const actionFor = (n) => {
    const own = testing.actionFor(n);
    const remove = remover.actionFor(n);
    return own ? <>{own}{remove}</> : remove;
  };
  // A testing notice opens its sheet here, so it opens something without a link.
  const opens = (n) => !!(n.link || noticeTarget(n));

  const markAll = async () => {
    if (!markAllEnabled({ count: accountUnread, countUnreadable, busy })) return;
    setBusy(true);
    try {
      await api.markNotificationsRead({ all: true });
      const at = new Date().toISOString();
      setItems((prev) => prev.map((x) => (x.read_at ? x : { ...x, read_at: at })));
      setAccountUnread(0);
      setMarkStatus('');
    } catch (err) {
      const failure = markReadFailure(err);
      setMarkStatus(failure.message);
      if (failure.kind === 'uncertain') await Promise.all([load(), loadCount()]);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mx-auto w-full max-w-3xl px-4 py-8">
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-gray-900 dark:text-gray-100">Notifications</h1>
          <p className="mt-1 text-[12.5px] text-gray-500 dark:text-gray-400">
            {inboxSubtitle({ listUnreadable: unreadable, count: accountUnread, countUnreadable })}
          </p>
        </div>
        <div className="flex items-center gap-2">
          {!unreadable && (
          <button
            onClick={markAll}
            disabled={!markAllEnabled({ count: accountUnread, countUnreadable, busy })}
            title={countUnreadable ? 'Unread count is unavailable.' : undefined}
            className="inline-flex items-center gap-1.5 rounded-md border border-gray-200 px-2.5 py-1.5 text-xs font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-40 dark:border-gray-700 dark:text-gray-200 dark:hover:bg-gray-800"
          >
            <CheckCheck size={14} /> Mark all read
          </button>
          )}
          <button
            onClick={() => navigate('/account/notifications')}
            className="inline-flex items-center gap-1.5 rounded-md border border-gray-200 px-2.5 py-1.5 text-xs font-medium text-gray-700 hover:bg-gray-50 dark:border-gray-700 dark:text-gray-200 dark:hover:bg-gray-800"
          >
            <SettingsIcon size={14} /> Settings
          </button>
        </div>
      </div>

      <p
        role="status"
        aria-live="polite"
        className={`mb-2 min-h-[1.25rem] text-xs ${remover.status ? 'text-emerald-700 dark:text-emerald-400' : 'text-amber-700 dark:text-amber-400'}`}
        data-testid="inbox-status"
      >
        {remover.status || markStatus}
      </p>

      {!loading && !unreadable && <CleanupProposal items={items} onAccept={setReview} />}

      <div className="overflow-hidden rounded-xl border border-gray-200 bg-white dark:border-gray-800 dark:bg-gray-900">
        <NotificationList
          items={items}
          loading={loading}
          unreadable={unreadable}
          onItemClick={onItemClick}
          actionFor={actionFor}
          opens={opens}
        />
      </div>

      {testing.sheet}
      {remover.rowSheet}
      {review && (
        <RemoveReviewSheet proposal={review} notices={items} removeById={remover.removeById} onClose={() => setReview(null)} />
      )}

      {unreadable && (
        <button
          onClick={load}
          className="mt-3 text-xs font-medium text-violet-700 hover:underline dark:text-violet-300"
        >
          Try again
        </button>
      )}
    </div>
  );
}

/**
 * D10633 (#10633, NRD-01 to NRD-07): the same address, picked by its query. With
 * none it is the notifications above, as every mailed link expects; `view` is a
 * list of review cases, and `case` is one of them.
 */
export default function InboxPage() {
  const [params] = useSearchParams();
  // Reasons typed for a Return, by case. They last while the inbox is open, across revisions.
  const drafts = useRef({});
  const uid = params.get('case'), rev = revOf(params.get('rev')), view = params.get('view');
  if (uid) return <CasePage key={`${uid}:${rev ?? ''}`} uid={uid} rev={rev} drafts={drafts} />;
  if (view === 'mine' || view === 'others') return <CaseList key={view} view={view} />;
  return (
    <>
      <div className="mx-auto -mb-4 w-full max-w-3xl px-4 pt-6"><ViewSwitch view="all" /></div>
      <NotificationsInbox />
    </>
  );
}
