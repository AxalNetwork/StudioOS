/**
 * The requests made from the service catalogue (#11284), read by either end: `side="sent"` is the founder's list,
 * `side="received"` is the firm's. A request is a question to the firm, not accepted work, so it is never listed
 * with engagements (D8684), and a status the platform cannot move says what it is waiting for.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { DataState } from '../ui';
import OfferPages from '../ui/OfferPages.jsx';
import { parseStamp } from '../ui/parseStamp.js';
import { formatMinor } from '../lib/money.js';
import { serviceRequestsApi } from '../lib/api/serviceRequests.js';

const STATUS = {
  pending: 'Waiting for the firm', accepted: 'Accepted', in_progress: 'In progress', delivered: 'Delivered',
  reviewed: 'Reviewed', invoiced: 'Invoiced', paid: 'Paid', cancelled: 'Cancelled',
};
export const requestStatus = (status) => STATUS[status] || 'Status not recorded';
/** The first block of the uid: enough to quote, and the same on both ends. */
export const requestReference = (uid) => String(uid || '').slice(0, 8).toUpperCase();

const day = (stamp) => {
  const at = parseStamp(stamp);
  return at != null ? new Date(at).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }) : 'Date not recorded';
};
const quote = (r) => {
  const amount = formatMinor(r.quoted_price_cents, r.quoted_currency || 'USD', { locale: 'en-US', trimWhole: true });
  return amount === null ? 'No price was listed' : `${amount} when requested`;
};

export default function ServiceRequests({ side }) {
  const received = side === 'received';
  const [result, setResult] = useState(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(true);
  const turn = useRef(0);

  const load = useCallback(async (page = 1) => {
    const mine = ++turn.current;
    setBusy(true); setFailed(false);
    try {
      const r = await serviceRequestsApi.list(side, page);
      if (mine === turn.current) setResult(r);
    } catch {
      if (mine === turn.current) setFailed(true);
    } finally {
      if (mine === turn.current) setBusy(false);
    }
  }, [side]);
  useEffect(() => { load(); return () => { turn.current += 1; }; }, [load]);

  const what = received ? 'Requests from founders' : 'Your service requests';
  const items = result?.items || [];
  return (
    <section aria-label={what} className="space-y-2" data-testid={`service-requests-${side}`}>
      <h2 className="text-[15px] font-semibold text-gray-900 dark:text-gray-100">{what}</h2>
      {failed ? (
        <DataState state="unavailable" size="block" what={what} announce="always" onRetry={() => load(result?.page ?? 1)}
          claim="The requests are kept; they just aren’t shown." data-testid="service-requests-error" />
      ) : !result ? (
        <div role="status" aria-busy="true"><span className="sr-only">Loading requests…</span><DataState state="loading" size="block" /></div>
      ) : items.length === 0 ? (
        <p className="text-sm text-gray-600 dark:text-gray-400" data-testid="service-requests-empty">
          {received ? 'No founder has requested one of your services yet.' : 'You have not booked a service yet.'}
        </p>
      ) : (
        <ul className="divide-y divide-gray-200 rounded-xl border border-gray-200 dark:divide-gray-800 dark:border-gray-800">
          {items.map((r) => (
            <li key={r.uid} className="space-y-1 p-3 text-sm" data-testid={`service-request-${r.uid}`}>
              <div className="flex flex-wrap items-baseline justify-between gap-x-3">
                <b className="break-words text-gray-900 dark:text-gray-100">{r.offering_title}</b>
                <span className="text-[13px] text-gray-700 dark:text-gray-300">{received && r.status === 'pending' ? 'Waiting for your firm' : requestStatus(r.status)}</span>
              </div>
              <p className="text-[13px] text-gray-700 dark:text-gray-300">
                {received ? `From ${r.requester_name || 'a founder with no name recorded'}` : `To ${r.owner_name || 'a firm with no name recorded'}`}
                {' · '}{r.project_name ? `For ${r.project_name}` : 'Venture not recorded'}
              </p>
              {r.note
                ? <p className="whitespace-pre-line break-words text-gray-800 dark:text-gray-200">{r.note}</p>
                : <p className="text-gray-600 dark:text-gray-400">No note recorded.</p>}
              <p className="text-xs text-gray-600 dark:text-gray-400">#{requestReference(r.uid)} · {day(r.created_at)} · {quote(r)}</p>
            </li>
          ))}
        </ul>
      )}
      <OfferPages label={what} result={result} busy={busy} onPage={load} />
    </section>
  );
}
