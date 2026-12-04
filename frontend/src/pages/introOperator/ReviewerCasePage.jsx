/**
 * D9069 (#9069): one readiness requirement as a reviewer's case, to the canvas
 * `design/incoming/Network Requester Profile and Readiness Page.dc.html` (D7677, boards NRD-08 B and NRD-08 C), at
 * `/hq/network/requester-reviews/:userId/:key`.
 *
 * WHAT IT READS. The reviewer queue (`GET /api/intro-requests/operator/readiness`), and from it the one requirement
 * the address names: what the member submitted, when, and whether an evidence reference is on file. A requirement no
 * longer in the queue has been decided; the page says so and offers no decision.
 *
 * WHAT IT WRITES. `POST /operator/readiness/:userId/:key { decision }`, approved or rejected. The Worker records it only
 * while the requirement is still submitted (compare-and-set): a competing decision that landed first refuses this one
 * with `readiness_not_awaiting_review`, and the page says someone else decided first and keeps the choice made here.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { DataState } from '../../ui/Honesty';
import { introOperatorApi } from '../../lib/api/introRequestsOperator.js';
import { reportError } from '../../lib/log';
import { requirementCopy, stamp } from '../introRequests/introRequestModel.js';
import { BTN, BTN_PRIMARY, Card, Facts, Frame, HINT, Note, PageHeader, focusEl } from '../introRequests/introKit.jsx';
import { DECISIONS, REVIEWER_REFUSED, REVIEW_CRUMB, decisionLabel, operatorRefusal, personLabel, valueRows, waitingDays } from './operatorModel.js';

const QUEUE = '/hq/network/requester-reviews';

export default function ReviewerCasePage() {
  const { userId, key } = useParams();
  const [read, setRead] = useState({ status: 'loading', item: null });
  const [choice, setChoice] = useState('');
  const [save, setSave] = useState({ status: 'idle' });
  const noticeRef = useRef(null);

  const find = useCallback(async () => {
    const d = await introOperatorApi.readinessQueue();
    return (d.items || []).find((x) => String(x.user_id) === String(userId) && x.requirement_key === key) || null;
  }, [userId, key]);
  const load = useCallback(() => {
    let live = true;
    setRead((x) => ({ ...x, status: 'loading' }));
    find()
      .then((item) => { if (live) setRead({ status: item ? 'ok' : 'decided', item }); })
      .catch((e) => { if (!live) return; reportError('intro-reviewer:case', e); setRead({ status: e?.status === 403 ? 'refused' : 'error', code: e?.code, item: null }); });
    return () => { live = false; };
  }, [find]);
  useEffect(load, [load]);
  useEffect(() => { if (save.status !== 'idle' && save.status !== 'busy') focusEl(noticeRef.current); }, [save.status]);

  const record = async () => {
    setSave({ status: 'busy' });
    try {
      await introOperatorApi.decideReadiness(userId, key, choice);
      setSave({ status: 'saved', decision: choice });
      setRead((x) => ({ ...x, status: 'decided' }));
    } catch (e) {
      reportError('intro-reviewer:decide', e);
      if (e?.code === 'readiness_not_awaiting_review') {
        // Someone decided first. The choice made here stays selected; the case reads as decided.
        setSave({ status: 'conflict' });
        setRead((x) => ({ ...x, status: 'decided' }));
      } else if (e?.status == null) {
        setSave({ status: 'lost' });
      } else {
        setSave({ status: 'error', code: e?.code, sentence: operatorRefusal(e) });
      }
    }
  };
  const check = async () => {
    setSave({ status: 'busy' });
    try {
      const item = await find();
      setRead({ status: item ? 'ok' : 'decided', item: item || read.item });
      setSave(item ? { status: 'unsaved' } : { status: 'checked' });
    } catch {
      setSave({ status: 'lost' });
    }
  };

  const member = personLabel(read.item?.member_name, userId);
  const title = `${requirementCopy(key).title} · ${member}`;
  const crumb = [...REVIEW_CRUMB, { label: `${member} · ${requirementCopy(key).title}` }];
  if (read.status === 'refused') {
    return <Frame><PageHeader crumb={crumb} eye="Axal operations · Network · requester reviews" title="Requester reviews" /><DataState state="refused" size="block" claim={read.code === 'support_session_read_only' ? operatorRefusal({ code: read.code, status: 403 }) : REVIEWER_REFUSED} /></Frame>;
  }
  if (read.status === 'error' && !read.item) {
    return <Frame><PageHeader crumb={crumb} eye="Axal operations · Network · requester reviews" title={title} /><DataState state="unavailable" size="block" what="This review" claim="It is not shown as decided." onRetry={load} retryLabel="Try again" /></Frame>;
  }
  if (read.status === 'loading' && !read.item) {
    return <Frame><div aria-busy="true" aria-label="Loading the review" className="flex flex-col gap-3"><span className="block h-6 w-2/3 animate-pulse rounded bg-gray-200 dark:bg-gray-700" /><span className="block h-48 animate-pulse rounded-xl bg-gray-200 dark:bg-gray-700" /></div></Frame>;
  }

  const item = read.item;
  const open = read.status === 'ok' || read.status === 'loading';
  const days = item ? waitingDays(item.updated_at) : null;
  const notice = {
    saved: <Note tone="good" glyph="✓" role="status"><b>Decision recorded: {decisionLabel(save.decision)}.</b> The member sees it on their readiness. Nobody outside Axal was contacted.</Note>,
    conflict: <Note tone="warn" glyph="!" role="alert"><b>Someone else decided first.</b> {`This requirement is no longer waiting for review. Your decision (${decisionLabel(choice) || 'none'}) was not saved and stays selected below.`}</Note>,
    lost: <Note tone="bad" glyph="!" role="alert"><b>We could not confirm your decision.</b> It may or may not have been recorded. Your choice is kept. Check before trying again. <button type="button" className={`${BTN} mt-2`} onClick={check}>Check what was recorded</button></Note>,
    unsaved: <Note tone="warn" glyph="!" role="alert"><b>Not recorded.</b> The requirement is still waiting for review; your choice is kept. Record it again.</Note>,
    checked: <Note tone="plain" glyph="i" role="status"><b>No longer waiting for review.</b> A decision was recorded: yours, or another reviewer’s. The member’s readiness shows which.</Note>,
    error: <Note tone="bad" glyph="!" role="alert"><b>Not recorded.</b> {save.sentence} Your choice is kept.</Note>,
  }[save.status] || null;

  return (
    <Frame bar={open ? <button type="button" className={`${BTN_PRIMARY} flex-1`} onClick={record} disabled={!choice || save.status === 'busy'}>{save.status === 'busy' ? 'Recording…' : 'Record decision'}</button> : <Link to={QUEUE} className={`${BTN_PRIMARY} flex-1`}>Back to the queue</Link>}>
      <PageHeader
        crumb={crumb}
        eye="Axal operations · Network · requester reviews"
        title={title}
        sub={item ? `submitted ${stamp(item.updated_at)} · waiting ${days == null ? 'not recorded' : `${days} ${days === 1 ? 'day' : 'days'}`}` : 'decided'}
        actions={<Link to={QUEUE} className={BTN}>Back to the queue</Link>}
      />
      {notice ? <div ref={noticeRef} tabIndex={-1} className="outline-none">{notice}</div> : null}
      {!open && !notice ? <Note glyph="i"><b>Already decided.</b> This requirement is not waiting for review, so no decision can be recorded here. The member’s readiness keeps the decision and its date.</Note> : null}

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_420px]">
        <div className="flex min-w-0 flex-col gap-4">
          <Card title="What the member submitted" id="rv-value" aside="only what this requirement needs">
            {item ? (
              valueRows(item.value).length ? <Facts rows={valueRows(item.value)} /> : <DataState state="not_recorded" reason="the submission holds no fields" />
            ) : <DataState state="not_applicable" reason="the case is decided and has left the queue" />}
            <p className={HINT}>{requirementCopy(key).why || 'A requirement of the current readiness policy.'}</p>
          </Card>
          <Card title="Evidence references" id="rv-evidence">
            {item ? (
              item.has_evidence_ref
                ? <span className="text-[13px] text-gray-900 dark:text-gray-100">A reference is on file. <DataState state="not_recorded" reason="this desk does not open evidence" /></span>
                : <DataState state="none">No evidence reference was submitted.</DataState>
            ) : <DataState state="not_applicable" reason="decided" />}
          </Card>
        </div>
        <Card title="Your decision" id="rv-decision">
          <fieldset className="flex flex-col gap-2" disabled={!open}>
            <legend className="sr-only">Decision</legend>
            {DECISIONS.map((d) => (
              <label key={d.value} className={`flex min-h-[44px] cursor-pointer items-start gap-2 rounded-lg border p-3 ${choice === d.value ? 'border-violet-600 bg-violet-50 dark:border-violet-400 dark:bg-violet-500/10' : 'border-gray-200 bg-white dark:border-gray-700 dark:bg-gray-900'}`}>
                <input type="radio" name="rv-decision" className="mt-1" value={d.value} checked={choice === d.value} onChange={() => setChoice(d.value)} />
                <span><b className="block text-[13.5px] text-gray-900 dark:text-gray-100">{d.label}</b><small className="text-[12px] text-gray-600 dark:text-gray-400">{d.hint}</small></span>
              </label>
            ))}
          </fieldset>
          <Facts rows={[
            ['Explanation the member reads', <DataState state="not_recorded" reason="a decision stores no explanation yet" />],
            ['Internal note', <DataState state="not_recorded" reason="a decision stores no note yet" />],
            ['Ask for more information', <DataState state="not_recorded" reason="the Worker records approve or decline only" />],
          ]} />
          <p className={HINT}>A decision contacts nobody outside Axal. You cannot decide your own readiness.</p>
          <button type="button" className={`${BTN_PRIMARY} hidden self-start lg:inline-flex`} onClick={record} disabled={!open || !choice || save.status === 'busy'} aria-busy={save.status === 'busy' || undefined}>{save.status === 'busy' ? 'Recording…' : 'Record decision'}</button>
        </Card>
      </div>
    </Frame>
  );
}
