import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ArrowLeft } from 'lucide-react';
import { hqAcceptedWorkApi } from '../../lib/api/hqAcceptedWork.js';
import { reportError } from '../../lib/log';
import { Card, RailFrame, StateChip } from '../../ui';
import DraftFlow, { useDraftFlow } from '../relationships/DraftFlow.jsx';
import { cohortLabel, count, utcDay } from './acceptedWorkModel.js';
import { Note, Table } from './AcceptedWorkPanels.jsx';
import FollowUpAnswer, { AnswerTag, BUTTON } from './FollowUpAnswer.jsx';
import { BACK, FollowUpsRail, FollowUpsWait, LINK, Venture, failureOf } from './FollowUps.jsx';
import { byLine, countsLine, nameOf, wordOf } from './followUpsModel.js';

/**
 * HQ · Analytics · Follow-up answers · one account (D10615 part 5, #10615; canvas HQA-13): its answer, what StudioOS
 * has on record, every answer recorded, and Eadwyn's draft of the question. The draft is priced before it runs, and it
 * is only words to copy: nothing is sent or saved from here.
 */
const H2 = ({ children }) => <h2 className="text-[14px] font-extrabold">{children}</h2>;
const MUTED = 'text-[12px] text-axal-muted dark:text-gray-400';

export function DraftQuestion({ account }) {
  const run = useCallback((body) => hqAcceptedWorkApi.draftFollowUp(account.id, body), [account.id]);
  const { state, ask, confirm, cancel } = useDraftFlow(run);
  const [text, setText] = useState(null);
  const [copied, setCopied] = useState('');
  const area = useRef(null);
  const opener = useRef(null);
  const shown = text !== null;
  const was = useRef(false);
  useEffect(() => {
    if (shown) area.current?.focus();
    else if (was.current) opener.current?.focus();
    was.current = shown;
  }, [shown]);
  const copy = () => Promise.resolve().then(() => navigator.clipboard.writeText(text)).then(() => setCopied('Copied. Send it from your own mailbox.'), () => setCopied('The browser did not allow the copy. Select the text and copy it.'));
  return (
    <Card data-testid="fu-draft">
      <div className="flex flex-wrap items-center justify-between gap-2"><H2>A question you could send</H2>{shown && <StateChip kind="provisional" label="Proposal · nothing sent" />}</div>
      {shown ? (
        <div className="mt-2 space-y-2">
          <label htmlFor="fu-question" className="sr-only">Draft question to {nameOf(account)}</label>
          <textarea id="fu-question" ref={area} rows={5} value={text} onChange={(e) => { setText(e.target.value); setCopied(''); }} className="w-full resize-y rounded-lg border border-axal-hairline bg-white p-2.5 text-[13px] leading-relaxed text-axal-ink dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100" />
          <div className="flex flex-wrap gap-2">
            <button type="button" className={BUTTON} onClick={copy}>Copy question</button>
            <button type="button" className={BUTTON} onClick={() => { setText(null); setCopied(''); }}>Discard</button>
          </div>
          <p role="status" className={MUTED}>{copied}</p>
        </div>
      ) : (
        <div className="mt-2 space-y-2 [&_button]:min-h-[44px] lg:[&_button]:min-h-[36px]">
          <button ref={opener} type="button" className={BUTTON} onClick={ask} disabled={state.status === 'estimating' || state.status === 'running'}>Ask Eadwyn for a draft question</button>
          <DraftFlow state={state} onConfirm={async () => { const d = await confirm(); if (d?.text) setText(d.text); }} onCancel={cancel} testId="fu-draft-flow" confirmLabel="Draft the question" />
        </div>
      )}
      <p className={`mt-2 ${MUTED}`}>Eadwyn drafts; you send. It reads this account&rsquo;s dates, never its name or its packets. It never sends the question or records an answer.</p>
    </Card>
  );
}

export function OneAccount({ data, onSaved }) {
  const { account: a, answers, next_snapshot: next } = data;
  const now = a.latest;
  const facts = [
    ['First request', utcDay(a.first_request_at)], [a.reached ? 'Reached day 14' : 'Reaches day 14', utcDay(a.day14_at)],
    ...(a.reached ? [['Packets sent since day 14', a.packets_since], ['Latest packet sent', a.latest_packet_at ? utcDay(a.latest_packet_at) : 'None since day 14']] : []),
  ];
  return (
    <>
      <div className="grid gap-3 lg:grid-cols-2">
        <Card data-testid="fu-answer">
          <div className="flex flex-wrap items-center justify-between gap-2"><H2>Did they come back?</H2>{a.reached ? <AnswerTag latest={now} /> : <StateChip kind="not_applicable" label="Before day 14" />}</div>
          {now && <p className={`mt-1 ${MUTED}`}>Recorded {utcDay(now.recorded_at)} by {byLine(now)}.</p>}
          <div className="mt-2.5">
            {a.reached
              ? <FollowUpAnswer account={a} canRecord={data.can_record} folded={Boolean(now)} nextSnapshot={next} onSaved={onSaved} />
              : <p className="text-[12.5px]">Follow-up starts 14 days after the first request: {utcDay(a.day14_at)} for this account.</p>}
          </div>
          {now && <p className={`mt-2 ${MUTED}`}>{wordOf(now.answer)} is the answer now. A different one is added to the list below, and the earlier ones stay.</p>}
        </Card>
        <Card data-testid="fu-record">
          <H2>On record</H2>
          <dl className="mt-2 grid grid-cols-[1fr_auto] gap-x-3 gap-y-1.5 text-[12.5px]">
            {facts.map(([dt, dd]) => <React.Fragment key={dt}><dt className="text-axal-muted dark:text-gray-400">{dt}</dt><dd className="text-right font-mono font-bold tabular-nums">{dd}</dd></React.Fragment>)}
          </dl>
          <p className={`mt-2 ${MUTED}`}>Counted from dated packets; a new version of one is not counted again. This helps you ask; it does not answer for them.</p>
        </Card>
      </div>
      <Card data-testid="fu-history">
        <div className="flex flex-wrap items-baseline justify-between gap-2"><H2>Every answer, newest first</H2><span className={MUTED}>{answers.length} recorded · none can be edited or removed</span></div>
        {answers.length
          ? <Table caption={`Every follow-up answer for ${nameOf(a)}`} head={['Answer', 'Recorded', 'By', 'Counts in']} rows={answers.map((s) => [<AnswerTag key="a" latest={s} />, utcDay(s.recorded_at), byLine(s), countsLine(s, next)])} />
          : <p className="mt-2 text-[12.5px]"><span aria-hidden="true">∅ </span>No answer is recorded yet.</p>}
        <p className={`mt-2 ${MUTED}`}>An answer recorded after a snapshot is listed on Accepted work as a correction against it.</p>
      </Card>
      {a.reached && data.can_record && <DraftQuestion account={a} />}
      <Note><b>If the account is deleted,</b> its answers go with it. Snapshots already stored keep their totals, which name nobody.</Note>
    </>
  );
}

export default function FollowUpAccount() {
  const { id } = useParams();
  const [state, setState] = useState({ kind: 'loading' });
  const [tries, setTries] = useState(1);
  const [message, setMessage] = useState('');
  const heading = useRef(null);
  const read = useCallback(() => hqAcceptedWorkApi.followUp(id).then((data) => ({ kind: 'ready', data })), [id]);
  useEffect(() => { heading.current?.focus(); }, []);
  useEffect(() => {
    let current = true;
    setState({ kind: 'loading' });
    setMessage('');
    read().then((next) => { if (current) setState(next); }, (e) => {
      if (!current) return;
      reportError('FollowUpAccount:load', e);
      setState(failureOf(e));
    });
    return () => { current = false; };
  }, [read, tries]);
  const onSaved = (_, latest, words) => {
    setMessage(words);
    // The history is the Worker's to write: read it back. When that fails the answer still stands, and the page says so.
    read().then(setState, (e) => {
      reportError('FollowUpAccount:reread', e);
      setState((s) => ({ ...s, data: { ...s.data, account: { ...s.data.account, latest } } }));
      setMessage(`${words} The list below could not be read again; reload the page to see it.`);
    });
  };
  const data = state.kind === 'ready' ? state.data : null;
  return (
    <RailFrame rail={<FollowUpsRail />} data-testid="hq-follow-up-account-page">
      <div className="min-w-0 space-y-3">
        <Link to="/admin/analytics/follow-ups" className={BACK}><ArrowLeft size={13} aria-hidden="true" /> Follow-up answers</Link>
        <div>
          <h1 ref={heading} tabIndex={-1} className="text-xl font-extrabold tracking-tight focus:outline-none">{data ? nameOf(data.account) : 'Follow-up'}</h1>
          {data && <p className="mt-1 text-[12.5px] text-axal-muted dark:text-gray-400"><Venture account={data.account} /> · {cohortLabel({ id: data.cohort })} · {count(data.answers.length, 'answer')} recorded</p>}
        </div>
        <div role="status" aria-live="polite">{message && <Note><span aria-hidden="true">✓ </span>{message}</Note>}</div>
        {data ? <OneAccount data={data} onSaved={onSaved} />
          : state.kind === 'missing' ? (
            <Card data-testid="fu-missing">
              <p className="text-[14px] font-bold"><span aria-hidden="true">∅ </span>This account was not found</p>
              <p className="mt-1 text-[12.5px]">No founder account with a request for review has this address. It may have been deleted or changed role. Stored snapshots keep their totals.</p>
              <Link to="/admin/analytics/follow-ups" className={LINK}>Back to Follow-up answers</Link>
            </Card>
          ) : <FollowUpsWait state={state} tries={tries} onRetry={() => setTries((n) => n + 1)} />}
      </div>
    </RailFrame>
  );
}
