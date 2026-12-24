/**
 * D10613 (#10613, canvas RST-36 to RST-46) — a decision packet as a named person reads it. The reviewer sees the frozen
 * version, compares it with an earlier one and records one decision; the recipient sees their summary.
 *
 * - A decision is sent with its own request id, kept until it is answered, so Send again can never record it twice.
 * - A newer version, a new reviewer or lost access is the Worker's answer. The page says the decision was not applied
 *   and draws what is true now; it never moves a decision onto another version.
 * - Focus goes to the receipt after a decision, to the alert after a refusal, and to the heading after Try again.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { researchPacketsApi } from '../../../lib/api/researchPackets.js';
import { DataState } from '../../../ui/Honesty';
import { usePhoneWidth } from '../../../ui/phone/usePhoneWidth.js';
import { CARD, FOCUS, H2, MUTED, NOTICE, PRIMARY, SECONDARY, TAG, TAGS } from '../study/StudyParts.jsx';
import DecisionSheet from './DecisionSheet.jsx';
import { BODY, DecisionLines, EYEBROW, Evidence, H1, Loading, NAME, OtherItems, Receipt, RecipientSummary, Stages } from './PacketParts.jsx';
import { CHANGE_WORDS, KIND_WORDS, changedWords, day, decisionLine, itemName, lockOf, packetView, receiptCode, reviewHref, stamp, timeOf, workWords } from './packetRead.js';

const LIST = '/research/reviews';
const DANGER = 'flex flex-col items-start gap-2 rounded-lg border border-red-300 bg-red-50 px-3 py-2.5 text-[12.5px] text-red-900 dark:border-red-800 dark:bg-red-950 dark:text-red-100';

/** One read with its own sequence, so an answer for an earlier choice is never drawn. */
export function useRead(fn) {
  const [read, setRead] = useState({ status: 'loading' });
  const seq = useRef(0);
  const run = useCallback(async () => {
    const id = ++seq.current;
    setRead({ status: 'loading' });
    let next;
    try { next = { status: 'ok', value: await fn() }; } catch (error) { next = { status: 'failed', error }; }
    if (seq.current === id) setRead(next);
  }, [fn]);
  useEffect(() => { run(); return () => { seq.current += 1; }; }, [run]);
  return [read, run, setRead];
}

function Crumb({ packet, here }) {
  const link = 'font-bold text-violet-700 hover:underline dark:text-violet-300';
  return (
    <nav aria-label="Breadcrumb" className={`${MUTED} break-words`}>
      <Link to={LIST} className={link}>Asked to review</Link>
      {packet ? <> / {here ? <Link to={reviewHref(packet.uid)} className={link}>{packet.version.title}</Link> : <b aria-current="page">{packet.version.title} · Version {packet.version.version}</b>}</> : null}
      {here ? <> / <b aria-current="page">{here}</b></> : null}
    </nav>
  );
}

/** A page with one sentence and the way back: no access, reassigned. */
function Stopped({ headRef, title, children, testid }) {
  return (
    <section className={`${CARD} max-w-[620px] items-start`} data-testid={testid}>
      <h1 ref={headRef} tabIndex={-1} className={`text-[18px] font-extrabold text-axal-ink dark:text-white ${FOCUS}`}>{title}</h1>
      <p className={BODY}>{children}</p>
      <Link className={PRIMARY} to={LIST}>Go to Asked to review</Link>
    </section>
  );
}

function Compare({ packet, headRef }) {
  const [version, setVersion] = useState(packet.earlier_versions[0].version);
  const [read, retry] = useRead(useCallback(() => researchPacketsApi.compare(packet.uid, version), [packet.uid, version]));
  const side = (s, title) => (
    <section className={CARD} aria-label={title}>
      <div className="flex flex-wrap items-baseline justify-between gap-2"><h2 className={H2}>{title}</h2><span className={MUTED}>{day(s.frozen_at)}</span></div>
      <ul className="flex flex-col">
        {s.items.map((i) => {
          const [mark, words] = CHANGE_WORDS[i.change];
          return (
            <li key={i.key} className="flex flex-col items-start gap-1 border-t border-axal-hairline py-2.5 first:border-t-0 dark:border-gray-700">
              <span className={`max-w-full break-words ${NAME}`}>{itemName(i)}</span>
              {i.title && i.body ? <span className={`max-w-full break-words ${BODY}`}>{i.body}</span> : null}
              <span className={MUTED}>{KIND_WORDS[i.kind]}{i.kind === 'evidence' ? ` · ${i.source_label || 'source not recorded'} · ${day(i.source_date)}${i.gap ? ` · gap: ${i.gap}` : ''}` : ''}</span>
              <span className={`${TAG} ${TAGS[i.change === 'unchanged' ? 'plain' : i.change === 'added' ? 'ok' : 'change']} max-w-full !whitespace-normal`}><span aria-hidden="true">{mark}</span>{words}{i.fields?.length ? `: ${changedWords(i.fields)}` : ''}</span>
            </li>
          );
        })}
      </ul>
    </section>
  );
  return (
    <>
      <div className="flex flex-col gap-1">
        <h1 ref={headRef} tabIndex={-1} className={`${H1} ${FOCUS}`}>Compare two versions</h1>
        <p className={MUTED}>Both are frozen. Your decision can only apply to version {packet.version.version}. The producer’s own notes are not part of either version.</p>
      </div>
      <label className={`flex max-w-[320px] flex-col gap-1 ${NAME}`}>Compare with
        <select className="min-h-[44px] rounded-md border border-axal-hairline bg-white px-2.5 text-[13px] font-normal text-axal-ink dark:border-gray-700 dark:bg-gray-950 dark:text-gray-100" value={version} onChange={(e) => setVersion(Number(e.target.value))} data-testid="packet-compare-with">
          {packet.earlier_versions.map((v) => <option key={v.version} value={v.version}>Version {v.version} · frozen {day(v.frozen_at)}</option>)}
        </select>
      </label>
      {read.status === 'loading' ? <section className={CARD}><Loading what="the packet" /></section> : null}
      {read.status === 'failed' ? <DataState state="unavailable" size="block" what="These two versions" claim="This is not a sign that nothing changed." retryLabel="Try again" onRetry={() => { headRef.current?.focus?.(); retry(); }} /> : null}
      {read.status === 'ok' ? <div className="grid items-start gap-4 lg:grid-cols-2" data-testid="packet-compare">{side(read.value.before, `Version ${read.value.before.version}`)}{side(read.value.after, `Version ${read.value.after.version} · the one you decide on`)}</div> : null}
    </>
  );
}

function Summary({ packet, headRef }) {
  const [read, retry] = useRead(useCallback(() => researchPacketsApi.recipientSummary(packet.uid), [packet.uid]));
  const mine = packet.as === 'recipient';
  const who = mine ? 'you' : packet.version.recipient_name || 'the recipient';
  return (
    <>
      <div className="flex flex-col gap-1">
        <h1 ref={headRef} tabIndex={-1} className={`${H1} ${FOCUS}`}>{mine ? packet.version.title : `What ${who} will see`}</h1>
        <p className={MUTED}>Version {packet.version.version} · frozen {stamp(packet.version.frozen_at)}{mine ? ` · from ${packet.producer_name}` : '. The producer’s notes, a return’s reason and earlier versions are never in this view.'}</p>
      </div>
      {read.status === 'loading' ? <section className={CARD}><Loading what="the packet" /></section> : null}
      {read.status === 'failed' ? <DataState state="unavailable" size="block" what="The summary" claim="The packet could not be read. That is not a sign it is empty." retryLabel="Try again" onRetry={() => { headRef.current?.focus?.(); retry(); }} data-testid="packet-summary-unavailable" /> : null}
      {read.status === 'ok' ? <RecipientSummary summary={read.value.summary} /> : null}
    </>
  );
}

const REQUEST = () => crypto.randomUUID().replace(/-/g, '');

function Reviewer({ packet, headRef, onReload, onError, put }) {
  const phone = usePhoneWidth();
  const v = packet.version;
  const [met, setMet] = useState(() => new Set());
  const [minutes, setMinutes] = useState('');
  const [sheet, setSheet] = useState(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState(null);
  const [replayed, setReplayed] = useState(false);
  const [said, setSaid] = useState('');
  const pending = useRef(null);
  const sending = useRef(false);
  const alive = useRef(true);
  const goTo = useRef(null);
  const receipt = useRef(null), alert = useRef(null), panel = useRef(null);
  const opener = useRef(null);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  useEffect(() => {
    const want = goTo.current;
    if (!want) return;
    const node = { receipt, alert }[want].current;
    if (node) { goTo.current = null; node.focus?.(); }
  });
  const lock = lockOf(packet);
  const d = packet.decision;

  const send = async (words) => {
    if (sending.current) return;
    // The same words keep their request id until they are answered; other words are another request.
    const body = { version: v.version, rubric_met: [...met].sort((a, b) => a - b), ...timeOf(minutes), ...words };
    const text = JSON.stringify(body);
    if (pending.current?.text !== text) pending.current = { text, body: { ...body, request_id: REQUEST() } };
    sending.current = true; setBusy(true); setProblem(null);
    try {
      const answer = await researchPacketsApi.decide(packet.uid, pending.current.body);
      if (!alive.current) return;
      pending.current = null;
      setReplayed(answer.replay === true); setSheet(null);
      setSaid(answer.decision.kind === 'return' ? `${answer.decision.item?.title ?? 'The item'} returned. Next owner: ${answer.decision.next_owner_name}. The rest of the packet keeps its place.`
        : `${decisionLine(answer.decision)}. Receipt ${receiptCode(answer.decision.receipt_uid)}.`);
      goTo.current = 'receipt';
      put((p) => ({ ...p, decision: answer.decision, stages: { ...p.stages, verdict: { state: answer.decision.kind, at: answer.decision.recorded_at, version: answer.decision.version } } }));
    } catch (error) {
      if (!alive.current) return;
      const lost = !Number.isFinite(error?.status) || error.status >= 500;
      if (!lost) pending.current = null;
      if (error?.code === 'packet_reassigned' || error?.status === 404) { onError(error); return; }
      if (error?.code === 'already_decided' && error.data?.decision) {
        setReplayed(true); setSheet(null); goTo.current = 'receipt';
        put((p) => ({ ...p, decision: error.data.decision, stages: { ...p.stages, verdict: { state: error.data.decision.kind, at: error.data.decision.recorded_at, version: error.data.decision.version } } }));
        return;
      }
      const stale = error?.code === 'packet_version_stale';
      if (stale) setSheet(null);
      setProblem(stale ? { kind: 'stale', message: error.message, latest: error.data?.latest_version } : lost ? { kind: 'lost', words } : { kind: 'refused', message: error?.message || 'The decision was refused.' });
      goTo.current = 'alert';
    } finally { sending.current = false; if (alive.current) setBusy(false); }
  };

  const failure = problem ? (
    <div ref={alert} tabIndex={-1} role="alert" className={`${DANGER} ${FOCUS}`} data-testid={`packet-${problem.kind}`}>
      {problem.kind === 'stale' ? <><b>Version {problem.latest} is newer</b><span>{problem.message}</span><button type="button" className={SECONDARY} onClick={onReload}>Open version {problem.latest}</button></>
        : problem.kind === 'lost' ? <><b>Not saved, as far as we can tell</b><span>No receipt came back for your decision. Sending again cannot record it twice.</span><button type="button" className={SECONDARY} onClick={() => send(problem.words)} data-testid="packet-send-again">Send again</button></>
          : <><b>Not recorded</b><span>{problem.message}</span></>}
    </div>
  ) : null;
  const open = (kind) => (e) => { opener.current = e.currentTarget; setProblem(null); setSheet(kind); };
  const locked = lock?.all;
  const why = lock ? 'packet-lock' : undefined;

  const decide = (
    <section ref={panel} tabIndex={-1} className={`${CARD} ${FOCUS}`} aria-labelledby="packet-decision-h" data-testid="packet-decision">
      <h2 id="packet-decision-h" className={H2}>Your decision</h2>
      {d ? (
        <div ref={receipt} tabIndex={-1} className={`flex flex-col gap-2 ${FOCUS}`} data-testid="packet-receipt">
          <span className={`${TAG} ${TAGS[d.kind === 'accept' ? 'ok' : 'change']} self-start`}><span aria-hidden="true">{d.kind === 'accept' ? '✓' : d.kind === 'return' ? '↩' : '✕'}</span>{decisionLine(d)}</span>
          <DecisionLines d={d} rubricSize={v.rubric.length} />
          {replayed ? <p className={NOTICE} data-testid="packet-replay">This decision was already recorded. The receipt is <Receipt uid={d.receipt_uid} />. No second one was made.</p> : null}
          <p className={MUTED}>It applies to version {d.version} only. {d.kind === 'return' ? 'The producer corrects the item and freezes a new version for you.' : 'The producer can reopen it; this receipt stays.'}</p>
        </div>
      ) : (
        <>
          <span className={`${TAG} ${TAGS.plain} self-start`}><span aria-hidden="true">○</span>No verdict yet</span>
          <p className={BODY}>You are the named reviewer. Your decision applies to version {v.version} only. If the packet changes or you are replaced, it does not carry over.</p>
          {lock ? <div id="packet-lock" className={NOTICE} data-testid="packet-lock"><b>{lock.title}</b><span>{lock.words}</span></div> : null}
          <fieldset className="flex flex-col" disabled={locked || busy}>
            <legend className={`mb-1 ${NAME}`}>Rubric</legend>
            {v.rubric.map((r, n) => (
              <label key={n} className={`flex min-h-[44px] items-center gap-2.5 sm:min-h-[34px] ${BODY}`}>
                <input type="checkbox" checked={met.has(n)} onChange={() => setMet((s) => { const next = new Set(s); if (!next.delete(n)) next.add(n); return next; })} className="h-4 w-4 shrink-0 accent-violet-700" data-testid={`packet-rubric-${n}`} />
                <span className="min-w-0 break-words">{r}</span>
              </label>
            ))}
            <span className={MUTED}>Mark each criterion the version meets. What you leave unmarked is recorded as not met.</span>
          </fieldset>
          <label className={`flex flex-col gap-1 ${NAME}`}>Your review time, in minutes (optional)
            <input type="text" inputMode="numeric" autoComplete="off" value={minutes} disabled={locked || busy} aria-describedby="packet-minutes-h" onChange={(e) => setMinutes(e.target.value)} data-testid="packet-minutes"
              className="min-h-[44px] max-w-[140px] rounded-md border border-axal-hairline bg-white px-2.5 text-[13px] font-normal text-axal-ink dark:border-gray-700 dark:bg-gray-950 dark:text-gray-100" />
            <span id="packet-minutes-h" className={`font-normal ${MUTED}`}>Axal VC counts it in a median of review time. The producer does not see it. Left blank, it counts as not recorded, never as zero.</span>
          </label>
          <div className="flex flex-col gap-2">
            <button type="button" className={`${PRIMARY} aria-disabled:cursor-not-allowed aria-disabled:opacity-50`} aria-disabled={lock || busy ? 'true' : undefined} aria-describedby={why}
              onClick={() => { if (!lock && !busy) { setSheet(null); send({ kind: 'accept' }); } }} data-testid="packet-accept">{busy && !sheet ? 'Sending…' : `Accept version ${v.version}`}</button>
            {[['return', 'Return one item…'], ['decline', 'Decline the packet…']].map(([kind, words]) => (
              <button key={kind} type="button" className={`${SECONDARY} aria-disabled:cursor-not-allowed aria-disabled:opacity-50`} aria-disabled={locked || busy ? 'true' : undefined} aria-describedby={locked ? why : undefined} aria-haspopup="dialog"
                onClick={(e) => { if (!locked && !busy) open(kind)(e); }} data-testid={`packet-${kind}`}>{words}</button>
            ))}
          </div>
          <p className={MUTED}>A return or a decline asks for a reason and the next owner.</p>
          {sheet ? null : failure}
        </>
      )}
    </section>
  );
  const work = workWords(packet.work);
  return (
    <>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1">
          <span className={EYEBROW}>Decision packet · My Research report, version {v.report_version}</span>
          <h1 ref={headRef} tabIndex={-1} className={`${H1} ${FOCUS}`}>{v.title}</h1>
          <p className={BODY}>Version {v.version} · frozen {stamp(v.frozen_at)} · from {packet.producer_name}</p>
          <p className={BODY}>For {v.recipient_name ? <b>{v.recipient_name}</b> : <DataState state="not_recorded" />} · Purpose: <b>{v.purpose}</b></p>
        </div>
        <div className="flex flex-wrap gap-2 max-sm:w-full max-sm:flex-col">
          {phone ? <button type="button" className={PRIMARY} onClick={() => { panel.current?.focus?.(); panel.current?.scrollIntoView?.({ block: 'start' }); }}>Go to your decision</button> : null}
          {packet.earlier_versions.length ? <Link className={SECONDARY} to={reviewHref(packet.uid, 'compare')}>Compare with an earlier version</Link> : null}
          <Link className={SECONDARY} to={reviewHref(packet.uid, 'recipient')}>What {v.recipient_name || 'the recipient'} will see</Link>
        </div>
      </div>
      <p role="status" aria-live="polite" className="sr-only" data-testid="packet-said">{said}</p>
      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_360px]">
        <div className="flex min-w-0 flex-col gap-4">
          <section className={CARD} aria-labelledby="packet-question-h"><h2 id="packet-question-h" className={H2}>The question</h2><p className={`break-words ${BODY}`}>{v.question || <DataState state="not_recorded" reason="The study had no question when this version was frozen." />}</p></section>
          <Evidence items={packet.items} phone={phone} />
          <OtherItems items={packet.items} />
        </div>
        <div className="flex min-w-0 flex-col gap-4">
          {decide}
          <Stages stages={packet.stages} />
          {packet.history.length ? <section className={CARD} aria-labelledby="packet-history-h" data-testid="packet-history"><h2 id="packet-history-h" className={H2}>Earlier decisions</h2><ul className="flex flex-col gap-3">{packet.history.map((h) => <li key={h.receipt_uid}><DecisionLines d={h} /></li>)}</ul></section> : null}
          <p className={MUTED}>Time the producer recorded: {work ?? 'Not recorded'}.</p>
        </div>
      </div>
      {sheet ? <DecisionSheet kind={sheet} packet={packet} busy={busy} failed={failure} onSend={send} onClose={() => { setSheet(null); setProblem(null); }} /> : null}
    </>
  );
}

function Recipient({ packet, headRef }) {
  return (
    <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_360px]">
      <div className="flex min-w-0 flex-col gap-4"><Summary packet={packet} headRef={headRef} /></div>
      <div className="flex min-w-0 flex-col gap-4">
        <div className={NOTICE} data-testid="packet-not-reviewer"><b>You are the recipient</b><span>Only {packet.reviewer_name || 'the named reviewer'} can decide on this packet.</span></div>
        <Stages stages={packet.stages} />
      </div>
    </div>
  );
}

export default function PacketPage({ uid, view }) {
  const [read, load, setRead] = useRead(useCallback(() => researchPacketsApi.packet(uid), [uid]));
  const head = useRef(null);
  const focusHead = useRef(false);
  const opened = useRef(false);
  const shown = packetView(read);
  const at = shown.state === 'value' ? `${view ?? ''}` : null;
  const last = useRef(null);
  useEffect(() => { if (shown.state === 'value') opened.current = true; });
  // Another view of the same packet, a reader's own Try again, and a refusal each start at their heading.
  useEffect(() => {
    if (shown.state === 'loading') return;
    if (focusHead.current || (last.current !== null && at !== null && last.current !== at)) { focusHead.current = false; head.current?.focus?.(); }
    if (at !== null) last.current = at;
  });
  const again = () => { focusHead.current = true; load(); };
  const refuse = (error) => { focusHead.current = true; setRead({ status: 'failed', error }); };

  let body;
  if (shown.state === 'loading') body = <><h1 ref={head} tabIndex={-1} className="sr-only">Decision packet</h1><section className={CARD} aria-busy="true"><Loading what="the packet" /></section></>;
  else if (shown.state === 'gone') {
    body = opened.current
      ? <Stopped headRef={head} testid="packet-ended" title="Access ended">Your access to this packet ended. Nothing you sent after that was recorded.</Stopped>
      : <Stopped headRef={head} testid="packet-refused" title="No packet is shared with you here.">Packets a teammate has named you on are listed under Asked to review.</Stopped>;
  } else if (shown.state === 'reassigned') {
    body = <Stopped headRef={head} testid="packet-reassigned" title="Reassigned">{shown.to ? `${shown.to} is the reviewer now` : 'You are no longer the reviewer'}{shown.at ? `, since ${stamp(shown.at)}` : ''}. A decision you had not sent was not applied.</Stopped>;
  } else if (shown.state === 'unavailable') {
    body = <><h1 ref={head} tabIndex={-1} className="sr-only">Decision packet</h1><DataState state="unavailable" size="block" what="This packet" claim="The packet could not be read. That is not a sign it is empty." retryLabel="Try again" onRetry={again} data-testid="packet-unavailable" /></>;
  } else {
    const p = shown.packet;
    if (p.as !== 'reviewer') body = <Recipient packet={p} headRef={head} />;
    else if (view === 'compare' && p.earlier_versions.length) body = <Compare packet={p} headRef={head} />;
    else if (view === 'recipient') body = <Summary packet={p} headRef={head} />;
    else body = <Reviewer key={p.version.version} packet={p} headRef={head} onReload={again} onError={refuse} put={(change) => setRead((r) => ({ status: 'ok', value: change(r.value) }))} />;
  }
  const p = shown.state === 'value' ? shown.packet : null;
  const here = p?.as === 'reviewer' ? (view === 'compare' && p.earlier_versions.length ? 'Compare versions' : view === 'recipient' ? 'The recipient’s summary' : null) : null;
  return <div className="flex flex-col gap-4" data-testid="packet-page"><Crumb packet={p} here={here} />{body}</div>;
}
