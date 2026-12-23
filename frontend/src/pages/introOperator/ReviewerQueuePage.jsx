/**
 * D9069 (#9069): the readiness reviewer's queue, to the canvas
 * `design/incoming/Network Requester Profile and Readiness Page.dc.html` (D7677, board NRD-08), at
 * `/hq/network/requester-reviews`.
 *
 * WHAT IT READS. `GET /api/intro-requests/operator/readiness`: every requirement a member submitted that waits for a
 * reviewer, oldest first, with its `total`. Only a Network reviewer (D9067) reads it; anyone else gets the Worker's
 * refusal. Evidence is not opened here: the read says only whether a reference is on file.
 */
import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { DataState } from '../../ui/Honesty';
import NetworkAccessLink from './NetworkAccessLink.jsx';
import { introOperatorApi } from '../../lib/api/introRequestsOperator.js';
import { reportError } from '../../lib/log';
import { requirementCopy, stamp } from '../introRequests/introRequestModel.js';
import { BTN, BTN_GHOST, Card, Chip, EYE, Frame, PageHeader } from '../introRequests/introKit.jsx';
import { REVIEWER_REFUSED, REVIEW_CRUMB, operatorRefusal, personLabel, reviewKey, waitingDays } from './operatorModel.js';

/** D9069-p2 (#9664): the member's display name when the Worker serves one, else `Member #<id>`. */
function Who({ name, id }) {
  const named = personLabel(name, null);
  return named ? <>{named}</> : <>Member <span className="font-mono">#{id}</span></>;
}

const EYEBROW = 'Axal operations · Network · requester reviews';
const SUBMITTED = { word: 'Submitted', glyph: '↑', tone: 'violet' };
const caseHref = (item) => `/hq/network/requester-reviews/${reviewKey(item)}`;
const waitWord = (d) => (d == null ? 'Not recorded' : d === 1 ? '1 day' : `${d} days`);

export default function ReviewerQueuePage() {
  const [read, setRead] = useState({ status: 'loading', items: [], total: null });
  const load = useCallback(() => {
    let live = true;
    setRead((x) => ({ ...x, status: 'loading' }));
    introOperatorApi.readinessQueue()
      .then((d) => { if (live) setRead({ status: 'ok', items: d.items || [], total: d.total }); })
      .catch((e) => { if (!live) return; reportError('intro-reviewer:queue', e); setRead({ status: e?.status === 403 ? 'refused' : 'error', code: e?.code, items: [], total: null }); });
    return () => { live = false; };
  }, []);
  useEffect(load, [load]);

  const head = <PageHeader crumb={[...REVIEW_CRUMB.slice(0, 2), { label: 'Requester reviews' }]} eye={EYEBROW} title="Requester reviews" sub="Requirements members submitted for review, oldest first. A decision contacts nobody outside Axal." actions={<><Link to="/hq/network/introductions" className={BTN}>Introduction requests</Link>{read.status !== 'refused' && <NetworkAccessLink />}</>} />;
  if (read.status === 'refused') {
    return <Frame>{head}<DataState state="refused" size="block" claim={read.code === 'support_session_read_only' ? operatorRefusal({ code: read.code, status: 403 }) : REVIEWER_REFUSED} /><div><NetworkAccessLink refused /></div></Frame>;
  }
  const items = read.items;
  return (
    <Frame>
      {head}
      <Card title="Needs review" id="rv-queue" aside={read.status === 'ok' ? `${read.total} ${read.total === 1 ? 'requirement' : 'requirements'} · ${items.length} shown · counted by the server` : null}>
        {read.status === 'error' ? (
          <DataState state="unavailable" size="block" what="The review queue" claim="It is not shown as empty." onRetry={load} retryLabel="Try again" />
        ) : read.status === 'loading' ? (
          <div aria-busy="true" aria-label="Loading the review queue" className="flex flex-col gap-2">{[0, 1, 2].map((i) => <span key={i} className="block h-12 animate-pulse rounded-lg bg-gray-200 dark:bg-gray-700" />)}</div>
        ) : !items.length ? (
          <DataState state="none" size="block">Nothing is waiting for review.</DataState>
        ) : (
          <>
            <table className="hidden w-full border-collapse text-left text-[13px] lg:table">
              <thead>
                <tr className="border-b border-gray-200 dark:border-gray-700">
                  {['Requester', 'Requirement', 'Submitted', 'Waiting', 'Evidence', 'Status', ''].map((h, i) => <th key={i} scope="col" className={`${EYE} px-2 py-2`}>{h || <span className="sr-only">Open</span>}</th>)}
                </tr>
              </thead>
              <tbody>
                {items.map((it) => (
                  <tr key={reviewKey(it)} className="border-b border-gray-200 align-top dark:border-gray-700">
                    <td className="px-2 py-2.5 text-gray-900 dark:text-gray-100"><Who name={it.member_name} id={it.user_id} /></td>
                    <td className="px-2 py-2.5 font-semibold text-gray-900 dark:text-gray-100">{requirementCopy(it.requirement_key).title}</td>
                    <td className="px-2 py-2.5 font-mono text-[12px] text-gray-600 dark:text-gray-400">{stamp(it.updated_at)}</td>
                    <td className="px-2 py-2.5 font-mono text-[12px] text-gray-900 dark:text-gray-100">{waitWord(waitingDays(it.updated_at))}</td>
                    <td className="px-2 py-2.5 text-gray-700 dark:text-gray-300">{it.has_evidence_ref ? 'Reference on file' : 'None'}</td>
                    <td className="px-2 py-2.5"><Chip s={SUBMITTED} /></td>
                    <td className="px-2 py-2.5 text-right"><Link to={caseHref(it)} className={BTN_GHOST}>Open</Link></td>
                  </tr>
                ))}
              </tbody>
            </table>
            <ul className="flex flex-col gap-2 lg:hidden" aria-label="Needs review">
              {items.map((it) => (
                <li key={reviewKey(it)}>
                  <Link to={caseHref(it)} className="flex min-h-[56px] flex-col gap-1 rounded-lg border border-gray-200 p-3 hover:bg-gray-50 dark:border-gray-700 dark:hover:bg-gray-800">
                    <span className="flex items-start justify-between gap-2"><b className="text-[13.5px] text-gray-900 dark:text-gray-100">{requirementCopy(it.requirement_key).title}</b><Chip s={SUBMITTED} /></span>
                    <span className="text-[12.5px] text-gray-600 dark:text-gray-400"><Who name={it.member_name} id={it.user_id} /> · waiting {waitWord(waitingDays(it.updated_at))}</span>
                  </Link>
                </li>
              ))}
            </ul>
          </>
        )}
      </Card>
      <p className="text-[12px] text-gray-600 dark:text-gray-400">Reviewers hold the Network reviewer entitlement a Super Admin grants (D9067). An investor or advisor licence never opens another member’s readiness.</p>
    </Frame>
  );
}
