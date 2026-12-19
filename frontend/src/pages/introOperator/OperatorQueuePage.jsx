/**
 * D9069 (#9069): the operator queue of introduction requests through Axal, to the canvas
 * `design/incoming/Network External Introduction Requests Page.dc.html` (D7678, board NIE12), at
 * `/hq/network/introductions`.
 *
 * WHAT IT READS. `GET /api/intro-requests/operator/queue` in three views (Unassigned, Assigned to me, All requests),
 * each count the `total` of its own read, and 25-row cursor pages. The rows are the operator projection, which never
 * carries the requester's private notes. A person without the operator grant or the reviewer entitlement gets the
 * Worker's refusal and nothing else.
 *
 * WHAT IT WRITES. Take this case (`POST /operator/requests/:uid/assign`) with the revision the row was read at; a case
 * another operator took first is re-read and shown, never taken over.
 */
import React, { useCallback, useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { DataState } from '../../ui/Honesty';
import { useAuth } from '../../hooks/useAuthSync';
import NetworkAccessLink from './NetworkAccessLink.jsx';
import { introOperatorApi } from '../../lib/api/introRequestsOperator.js';
import { reportError } from '../../lib/log';
import { fourFields, shortUid, stamp, stateWord, targetLine } from '../introRequests/introRequestModel.js';
import { BTN, BTN_GHOST, Card, Chip, EYE, Frame, Note, PageHeader } from '../introRequests/introKit.jsx';
import { QUEUE_VIEWS, WRITE_CLOSED_CODES, operatorRefusal, ownerWord, personLabel, queueView } from './operatorModel.js';

/** D9069-p2 (#9664): the member's display name when the Worker serves one, else `Member #<id>`. */
function Who({ name, id }) {
  const named = personLabel(name, null);
  return named ? <>{named}</> : <>Member <span className="font-mono">#{id}</span></>;
}

const CRUMB = [{ label: 'HQ', to: '/hq' }, { label: 'Network' }, { label: 'Introduction requests' }];
const EYEBROW = 'Axal operations · Introductions service';
const SUB = 'Requests members made through Axal. Take one, review the person and the requester, then record what you did. Nothing here sends by itself.';
const caseHref = (uid) => `/hq/network/introductions/${encodeURIComponent(uid)}`;

function Refused({ code }) {
  return (
    <Frame>
      <PageHeader crumb={CRUMB} eye={EYEBROW} title="Introduction requests" />
      <DataState state="refused" size="block" claim={operatorRefusal({ code: code || 'network_staff_required', status: 403 })} />
      <div><NetworkAccessLink refused /></div>
    </Frame>
  );
}

function rowParts({ r, meId, onTake, busy, writesClosed }) {
  const t = targetLine(r);
  const f = fourFields(r);
  const owner = ownerWord(r, meId);
  const canTake = !writesClosed && r.state === 'submitted' && r.operator_user_id == null;
  return { t, f, owner, canTake, take: canTake ? <button type="button" className={BTN} onClick={() => onTake(r)} disabled={busy} aria-busy={busy || undefined}>{busy ? 'Taking…' : 'Take this case'}</button> : null };
}

export default function OperatorQueuePage() {
  const meId = useAuth()?.user?.id ?? null;
  const [params, setParams] = useSearchParams();
  const view = queueView(params.get('view'));
  const [counts, setCounts] = useState({});
  const [read, setRead] = useState({ status: 'loading', items: [], next: null });
  const [more, setMore] = useState({ status: 'idle' });
  const [notice, setNotice] = useState(null);
  const [taking, setTaking] = useState(null);
  const [writesClosed, setWritesClosed] = useState(false);

  const load = useCallback(() => {
    let live = true;
    setRead((x) => ({ ...x, status: 'loading' }));
    introOperatorApi.queue(view.query)
      .then((d) => { if (!live) return; setRead({ status: 'ok', items: d.items || [], next: d.next_cursor || null }); setCounts((c) => ({ ...c, [view.key]: d.total })); })
      .catch((e) => { if (!live) return; reportError('intro-operator:queue', e); setRead({ status: e?.status === 403 ? 'refused' : 'error', code: e?.code, items: [], next: null }); });
    // The other views' counts, each from its own read; one that fails says so and blocks nothing.
    for (const v of QUEUE_VIEWS) {
      if (v.key === view.key) continue;
      introOperatorApi.queue({ ...v.query, limit: 1 })
        .then((d) => { if (live) setCounts((c) => ({ ...c, [v.key]: d.total })); })
        .catch(() => { if (live) setCounts((c) => ({ ...c, [v.key]: 'error' })); });
    }
    return () => { live = false; };
  }, [view.key]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(load, [load]);

  const loadMore = async () => {
    setMore({ status: 'busy' });
    try {
      const d = await introOperatorApi.queue({ ...view.query, cursor: read.next });
      setRead((x) => ({ ...x, items: [...x.items, ...(d.items || [])], next: d.next_cursor || null }));
      setMore({ status: 'idle' });
    } catch (e) {
      reportError('intro-operator:queue-more', e);
      setMore({ status: 'error' });
    }
  };

  const take = async (r) => {
    setTaking(r.uid);
    setNotice(null);
    try {
      await introOperatorApi.assign(r.uid, r.revision);
      setNotice({ tone: 'good', text: <>Case <span className="font-mono">{shortUid(r.uid)}</span> is yours. <Link to={caseHref(r.uid)} className="font-semibold text-violet-700 underline dark:text-violet-300">Open the case</Link></> });
    } catch (e) {
      reportError('intro-operator:assign', e);
      if (WRITE_CLOSED_CODES.includes(e?.code)) setWritesClosed(true);
      setNotice({ tone: 'bad', text: <><b>Not taken.</b> {operatorRefusal(e)}</> });
    }
    setTaking(null);
    load();
  };

  if (read.status === 'refused') return <Refused code={read.code} />;

  const countOf = (key) => {
    const n = counts[key];
    if (n === 'error') return <DataState state="unavailable" what="This count" />;
    if (n == null) return <span aria-hidden="true" className="inline-block h-6 w-8 animate-pulse rounded bg-gray-200 dark:bg-gray-700" />;
    return n;
  };

  return (
    <Frame>
      <PageHeader
        crumb={CRUMB}
        eye={EYEBROW}
        title="Introduction requests"
        sub={SUB}
        actions={<><Link to="/hq/network/requester-reviews" className={BTN}>Requester reviews</Link><NetworkAccessLink /></>}
      />
      <div role="tablist" aria-label="View" className="grid grid-cols-3 gap-2">
        {QUEUE_VIEWS.map((v) => (
          <button
            key={v.key}
            type="button"
            role="tab"
            aria-selected={v.key === view.key}
            onClick={() => setParams(v.key === QUEUE_VIEWS[0].key ? {} : { view: v.key })}
            className={`flex min-h-[64px] flex-col items-start gap-0.5 rounded-xl border bg-white px-3 py-2 text-left dark:bg-gray-900 ${v.key === view.key ? 'border-violet-600 ring-1 ring-violet-600 dark:border-violet-400 dark:ring-violet-400' : 'border-gray-200 dark:border-gray-700'}`}
          >
            <b className="font-mono text-[22px] text-gray-900 dark:text-gray-100">{countOf(v.key)}</b>
            <span className="text-[12px] font-semibold text-gray-600 dark:text-gray-400">{v.label}</span>
          </button>
        ))}
      </div>
      {notice ? <Note tone={notice.tone} glyph={notice.tone === 'good' ? '✓' : '!'} role={notice.tone === 'good' ? 'status' : 'alert'}>{notice.text}</Note> : null}
      {writesClosed ? <Note tone="warn" glyph="⊘">The Worker refused your write here. You can read the desk; working a request needs the operator grant.</Note> : null}

      <Card title={view.label} id="op-queue" aside={read.status === 'ok' && typeof counts[view.key] === 'number' ? `${read.items.length} shown of ${counts[view.key]} · newest first` : null}>
        {read.status === 'error' ? (
          <DataState state="unavailable" size="block" what="The queue" claim="It is not shown as empty." onRetry={load} retryLabel="Try again" />
        ) : read.status === 'loading' && !read.items.length ? (
          <div aria-busy="true" aria-label="Loading the queue" className="flex flex-col gap-2">{[0, 1, 2, 3].map((i) => <span key={i} className="block h-12 animate-pulse rounded-lg bg-gray-200 dark:bg-gray-700" />)}</div>
        ) : !read.items.length ? (
          <DataState state="none" size="block">{view.key === 'unassigned' ? 'No request is waiting for an operator.' : view.key === 'mine' ? 'No case is assigned to you.' : 'No request has been submitted yet.'}</DataState>
        ) : (
          <>
            <table className="hidden w-full border-collapse text-left text-[13px] lg:table">
              <thead>
                <tr className="border-b border-gray-200 dark:border-gray-700">
                  {['Request', 'Requester', 'Person', 'Stage', 'Response · contact', 'Owner', 'Updated', ''].map((h, i) => <th key={i} scope="col" className={`${EYE} px-2 py-2`}>{h || <span className="sr-only">Action</span>}</th>)}
                </tr>
              </thead>
              <tbody>
                {read.items.map((r) => {
                  const x = rowParts({ r, meId, onTake: take, busy: taking === r.uid, writesClosed });
                  return (
                    <tr key={r.uid} className="border-b border-gray-200 align-top dark:border-gray-700">
                      <td className="px-2 py-2.5"><Link to={caseHref(r.uid)} className="font-mono font-semibold text-violet-700 hover:underline dark:text-violet-300">{shortUid(r.uid)}</Link></td>
                      <td className="px-2 py-2.5 text-gray-900 dark:text-gray-100"><Who name={r.requester_name} id={r.requester_user_id} /></td>
                      <td className="px-2 py-2.5"><b className="block text-gray-900 dark:text-gray-100">{x.t.name || 'Not identified yet'}</b><small className="text-gray-600 dark:text-gray-400">{x.t.kind || 'organisation context only'}</small></td>
                      <td className="px-2 py-2.5"><Chip s={stateWord(r.state)} /></td>
                      <td className="px-2 py-2.5"><Chip s={x.f.response} /></td>
                      <td className="px-2 py-2.5"><Chip s={x.owner} /></td>
                      <td className="px-2 py-2.5 font-mono text-[12px] text-gray-600 dark:text-gray-400">{stamp(r.updated_at)}</td>
                      <td className="px-2 py-2.5 text-right">{x.take || <Link to={caseHref(r.uid)} className={BTN_GHOST}>Open</Link>}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            <ul className="flex flex-col gap-2 lg:hidden" aria-label={view.label}>
              {read.items.map((r) => {
                const x = rowParts({ r, meId, onTake: take, busy: taking === r.uid, writesClosed });
                return (
                  <li key={r.uid} className="flex flex-col gap-2 rounded-lg border border-gray-200 p-3 dark:border-gray-700">
                    <div className="flex items-start justify-between gap-2">
                      <Link to={caseHref(r.uid)} className="min-w-0 font-semibold text-violet-700 hover:underline dark:text-violet-300"><span className="font-mono">{shortUid(r.uid)}</span> · {x.t.name || 'Not identified yet'}</Link>
                      <Chip s={stateWord(r.state)} />
                    </div>
                    <span className="text-[12.5px] text-gray-600 dark:text-gray-400"><Who name={r.requester_name} id={r.requester_user_id} /> · owner {x.owner.word} · {stamp(r.updated_at)}</span>
                    {x.take ? <div className="flex">{x.take}</div> : null}
                  </li>
                );
              })}
            </ul>
            {read.next ? (
              <div className="flex flex-wrap items-center gap-2">
                <button type="button" className={BTN} onClick={loadMore} disabled={more.status === 'busy'}>{more.status === 'busy' ? 'Loading…' : 'Load 25 more'}</button>
                {more.status === 'error' ? <DataState state="unavailable" what="The next page" onRetry={loadMore} retryLabel="Try again" /> : null}
              </div>
            ) : null}
          </>
        )}
      </Card>
      <p className="text-[12px] text-gray-600 dark:text-gray-400">Who may work this desk is a Super Admin’s named grant (D9067). The requester’s private notes are never part of what this desk reads.</p>
    </Frame>
  );
}
