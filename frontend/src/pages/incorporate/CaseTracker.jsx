import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { api } from '../../lib/api';
import { formationCasesApi } from '../../lib/api/formationCases.js';
import { formationRequestsApi } from '../../lib/api/formationRequests.js';
import { formationCaseDocumentsApi } from '../../lib/api/formationCaseDocuments.js';
import { usePhoneWidth } from '../../ui/phone/usePhoneWidth';
import { BTN_PRIMARY, BTN_SECONDARY, BTN_TEXT } from '../team/teamUi.jsx';
import ApprovePackSheet from './ApprovePackSheet.jsx';
import CaseClosed from './CaseClosed.jsx';
import CaseEadwyn from './CaseEadwyn.jsx';
import { caseSpace } from './caseEadwynModel.js';
import { AfterRegistration, OpenCompany, RegistrationCards, registeredTitle } from './CaseRegistered.jsx';
import RequestSheet, { Pill } from './RequestSheet.jsx';
import {
  REGISTERED_STAGES, STEPS, caseState, documentRows, filingRows, needs, primaryLabel, recordedDuration, stepDates, stepOf, stepRows, timelineRows, topLine,
} from './caseTrackerModel.js';

/**
 * D6709 (#6709, INC19–INC22, INC24D–E, INC25B) — the founder's case after
 * payment: who has the case, what they wait for, and what the founder does
 * next. Four reads (the case, its requests, its timeline, its documents), and
 * each block fails on its own (INC23): a timeline that cannot be read never
 * hides an open request. The oldest request the founder can act on is the
 * one primary action, pinned at the bottom on a phone. The words and
 * derivations are in `caseTrackerModel.js`.
 *
 * `CaseTrackerView` draws from reads it is given (tests and screenshots);
 * `CaseTracker` reads them from the Worker.
 *
 * D10958 (#10958, INC19E): under the top line, `CaseEadwyn` offers "Tell me
 * where my case is". It is drawn once the read names the case and its space.
 */

const CARD = 'rounded-axal-lg border border-axal-hairline bg-white px-[18px] py-4 dark:border-gray-700 dark:bg-gray-900';
const H2 = 'm-0 text-[15px] font-extrabold text-axal-ink dark:text-gray-100';
const MUTED = 'text-[12.5px] text-axal-muted dark:text-gray-400';
const INK = 'text-axal-ink dark:text-gray-100';
const ROW = 'border-t border-axal-hairline first:border-t-0 dark:border-gray-800';
const READING = { read: 'loading' };

/** A block whose read failed: its own alert and its own Try again (INC23). */
function Unread({ what, line, onRetry, testId }) {
  return (
    <div role="alert" className="flex flex-col gap-1.5" data-testid={testId}>
      <span className="flex items-center gap-2"><Pill tone="ur" glyph="!">Could not be read</Pill><b className={`text-[13.5px] ${INK}`}>{what}</b></span>
      {line ? <p className={`m-0 ${MUTED}`}>{line}</p> : null}
      {onRetry ? <button type="button" className={`w-fit ${BTN_TEXT}`} onClick={onRetry}>Try again</button> : null}
    </div>
  );
}

function TopLine({ line, duration }) {
  return (
    <section aria-label="Where your case is" className={`flex flex-col gap-1.5 ${CARD}`} data-testid="tracker-top">
      <Pill tone={line.tone} glyph={line.glyph}>{line.pill}</Pill>
      <h2 className="m-0 text-[18px] font-extrabold text-axal-ink dark:text-gray-100" data-testid="tracker-top-head">{line.head}</h2>
      <p className="m-0 text-[13px] text-axal-muted dark:text-gray-400">{line.text}</p>
      <p className={`m-0 flex flex-wrap items-center gap-2 ${MUTED}`} data-testid="tracker-duration">
        Expected time: {duration.recorded ? <span className={`font-mono ${INK}`}>{duration.text}</span> : <Pill tone="nr" glyph="○">Not recorded</Pill>}
      </p>
    </section>
  );
}

function Needs({ read, needed, onOpen, onRetry, phone }) {
  return (
    <section aria-label="What you need to do" className={CARD} data-testid="tracker-needs">
      <span className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
        <h2 className={H2}>What you need to do</h2>
        {read === 'ready' ? <span className="font-mono text-[11.5px] text-axal-muted dark:text-gray-400" data-testid="tracker-needs-counter">{needed.counter}</span> : null}
      </span>
      {read === 'unread' ? <Unread what="Your requests could not be read" line="This does not mean nothing is asked of you." onRetry={onRetry} testId="tracker-needs-unread" />
        : read !== 'ready' ? <p className={`m-0 ${MUTED}`}>Reading…</p>
          : needed.empty ? <Pill tone="ok" glyph="✓" testId="tracker-needs-none">Nothing needed from you</Pill>
            : (
              <ul className="m-0 flex list-none flex-col p-0">
                {needed.rows.map((r) => {
                  const hot = needed.primary?.uid === r.uid;
                  return (
                    <li key={r.uid} className={`${ROW} flex ${phone ? 'flex-col items-start' : 'flex-wrap items-center justify-between'} gap-x-3 gap-y-1.5 py-2.5 ${hot ? '-mx-2 rounded-axal-md bg-amber-50/70 px-2 dark:bg-amber-900/10' : ''}`} data-testid={`need-${r.uid}`} data-kind={r.kind}>
                      <span className={`flex min-w-0 flex-col ${phone ? '' : 'flex-1'}`}>
                        <b className={`text-[13.5px] ${INK}`}>{r.title}</b>
                        <span className={MUTED}>{r.line}</span>
                        {r.returnReason ? <span className="text-[12.5px] text-amber-800 dark:text-amber-300" data-testid={`need-returned-${r.uid}`}>{`Sent back: ${r.returnReason}`}</span> : null}
                      </span>
                      <Pill tone={r.pill.tone} glyph={r.pill.glyph} testId={`need-state-${r.uid}`}>{r.pill.word}</Pill>
                      {r.actionable && !phone ? (
                        <button type="button" className={hot ? BTN_PRIMARY : BTN_SECONDARY} onClick={() => onOpen(r)} data-testid={hot ? 'tracker-primary' : `need-open-${r.uid}`}>{hot ? primaryLabel(r) : 'Open'}</button>
                      ) : null}
                      {r.actionable && phone && !hot ? <button type="button" className={`${BTN_TEXT} min-h-[44px]`} onClick={() => onOpen(r)} data-testid={`need-open-${r.uid}`}>Open</button> : null}
                    </li>
                  );
                })}
              </ul>
            )}
    </section>
  );
}

const GLYPH = { done: '✓', current: '◷', future: '○', failed: '✕' };
const TOP = { done: 'border-t-emerald-600 dark:border-t-emerald-400', current: 'border-t-violet-600 dark:border-t-violet-400', future: 'border-t-gray-200 dark:border-t-gray-700', failed: 'border-t-red-600 dark:border-t-red-400' };
const WORD = { done: 'Done', current: 'Current step', future: 'Not yet', failed: 'Stopped' };

function Steps({ rows, phone }) {
  return (
    <ol aria-label="Case steps" className={`m-0 grid list-none gap-2 p-0 ${phone ? 'grid-cols-1' : 'grid-cols-4 lg:grid-cols-8'}`} data-testid="tracker-steps">
      {rows.map((s) => (
        <li key={s.key} aria-current={s.state === 'current' ? 'step' : undefined} data-state={s.state} data-testid={`step-${s.key}`}
          className={`flex flex-col gap-0.5 border-t-[3px] pt-2 ${TOP[s.state]} ${phone ? 'min-h-[44px]' : ''}`}>
          <span className={`text-[13px] font-bold ${s.state === 'failed' ? 'text-red-700 dark:text-red-300' : INK}`}><span aria-label={WORD[s.state]} role="img">{GLYPH[s.state]}</span> {s.label}</span>
          <span className="font-mono text-[11px] text-axal-muted dark:text-gray-400">{s.note}</span>
        </li>
      ))}
    </ol>
  );
}

function Filings({ rows, phone }) {
  if (rows === null) return <Pill tone="nr" glyph="○" testId="tracker-filings-unrecorded">Not recorded</Pill>;
  if (!rows.length) return <Pill tone="nr" glyph="○" testId="tracker-filings-none">No filing recorded yet</Pill>;
  return (
    <div className="flex flex-col gap-3" data-testid="tracker-filings">
      {rows.map((f, i) => (
        <div key={f.uid || i} className="flex flex-col gap-2">
          <dl className={`m-0 grid gap-x-3 gap-y-1 text-[13px] ${phone ? 'grid-cols-[110px_1fr]' : 'grid-cols-[110px_1fr]'}`}>
            <dt className="text-axal-muted dark:text-gray-400">Authority</dt><dd className={`m-0 font-bold ${INK}`}>{f.authority || <Pill tone="nr" glyph="○">Not recorded</Pill>}</dd>
            <dt className="text-axal-muted dark:text-gray-400">Reference</dt><dd className={`m-0 font-mono ${INK}`}>{f.reference || <Pill tone="nr" glyph="○">Not recorded</Pill>}</dd>
            <dt className="text-axal-muted dark:text-gray-400">Submitted</dt><dd className={`m-0 font-mono ${INK}`}>{f.submitted || <Pill tone="nr" glyph="○">Not recorded</Pill>}</dd>
            <dt className="text-axal-muted dark:text-gray-400">Outcome</dt><dd className="m-0">{f.outcome ? <Pill tone={f.outcome.tone} glyph={f.outcome.glyph}>{f.outcome.word}</Pill> : <Pill tone="nr" glyph="○">Not recorded</Pill>}</dd>
          </dl>
          {f.outcome?.word === 'The registry asked a question' ? (
            <p className="m-0 rounded-axal-md border border-amber-300 bg-amber-50 px-3 py-2 text-[13px] text-amber-900 dark:border-amber-700 dark:bg-amber-900/20 dark:text-amber-200" data-testid="tracker-registry-question">
              {f.question ? <b>{`The registry asked: “${f.question}”`}</b> : <b>The registry asked a question.</b>}
              <br />{`${f.questionOn ? `Recorded on ${f.questionOn}. ` : ''}Your formation partner answers the registry; it may ask you for something.`}
            </p>
          ) : null}
        </div>
      ))}
    </div>
  );
}

function Documents({ read, onRetry }) {
  if (read.read === 'unread') return <Unread what="Documents could not be read" line="Requests still work. This does not mean nothing was prepared." onRetry={onRetry} testId="tracker-documents-unread" />;
  if (read.read !== 'ready') return <p className={`m-0 ${MUTED}`}>Reading…</p>;
  const rows = documentRows(read.value);
  if (!rows.length) return <p className={`m-0 flex flex-wrap items-center gap-2 ${MUTED}`} data-testid="tracker-documents-none"><Pill tone="nr" glyph="○">No documents yet</Pill> Your formation partner adds the filing pack here when it is ready.</p>;
  return (
    <ul className="m-0 flex list-none flex-col p-0" data-testid="tracker-documents">
      {rows.map((d) => (
        <li key={d.uid} className={`${ROW} flex min-h-[44px] flex-wrap items-center justify-between gap-2 py-2`}>
          <b className={`text-[13.5px] ${INK}`}>{d.title}</b>
          {d.signed ? <Pill tone="ok" glyph="✓">Signed</Pill> : <Pill tone="ok" glyph="✓">Ready</Pill>}
        </li>
      ))}
    </ul>
  );
}

function Timeline({ read, onRetry }) {
  if (read.read === 'unread') return <Unread what="The timeline could not be read" line="Your requests above are read separately." onRetry={onRetry} testId="tracker-timeline-unread" />;
  if (read.read !== 'ready') return <p className={`m-0 ${MUTED}`}>Reading…</p>;
  const rows = timelineRows(read.value);
  if (!rows.length) return <Pill tone="nr" glyph="○" testId="tracker-timeline-none">No events recorded yet</Pill>;
  return (
    <ol className="m-0 flex list-none flex-col p-0" data-testid="tracker-timeline">
      {rows.map((e) => (
        <li key={e.id} className={`${ROW} grid grid-cols-1 gap-x-3 py-2 text-[13px] sm:grid-cols-[110px_1fr_200px]`}>
          <span className="font-mono text-[11.5px] text-axal-muted dark:text-gray-400">{e.on || 'Not recorded'}</span>
          <span className={INK}>{e.what}</span>
          <span className="text-axal-muted dark:text-gray-400">{e.by}</span>
        </li>
      ))}
    </ol>
  );
}

/** A phone disclosure row: label, value, ›. */
function Disclosure({ label, value, open, onToggle, children, testId }) {
  return (
    <div className={CARD.replace('py-4', 'py-1')} data-testid={testId}>
      <button type="button" aria-expanded={open} onClick={onToggle} className="flex min-h-[48px] w-full items-center justify-between gap-3 text-left">
        <b className={`text-[14px] ${INK}`}>{label}</b>
        <span className="flex items-center gap-2 text-[12.5px] text-axal-muted dark:text-gray-400">{value}<span aria-hidden="true">{open ? '⌄' : '›'}</span></span>
      </button>
      {open ? <div className="pb-3">{children}</div> : null}
    </div>
  );
}

export function CaseTrackerView({
  view, requests = READING, timeline = READING, documents = READING, ventureDocuments = { read: 'idle' }, phone = false, now = new Date(), paid = false,
  openSheet: initialSheet = null, open: initialOpen = {}, onSend = async () => {}, onApprove = async () => {}, onRetry = () => {}, onSheet = () => {}, onStateAction = null,
}) {
  const [sheet, setSheet] = useState(initialSheet);
  const [open, setOpen] = useState(initialOpen);
  const toggle = (k) => setOpen((o) => ({ ...o, [k]: !o[k] }));
  const kase = view.value?.case || {};
  // A case paid on this screen may read `quoted` until the payment lands; it is drawn as Paid.
  const stage = paid && stepOf(kase.stage) < stepOf('paid') ? 'paid' : kase.stage;
  const shown = useMemo(() => (view.value ? { ...view.value, case: { ...kase, stage } } : null), [view.value, stage]); // eslint-disable-line react-hooks/exhaustive-deps
  const needed = useMemo(() => needs(requests.read === 'ready' ? requests.value?.requests || [] : [], now), [requests, now]);
  const dates = useMemo(() => stepDates(timeline.read === 'ready' ? timeline.value?.events || [] : []), [timeline]);
  const read = shown ? caseState(shown) : null;
  // A held case says nothing is needed only when nothing is open (or unread).
  const state = read?.key === 'held' && (needed.primary || requests.read !== 'ready') ? { ...read, text: 'The case is with Axal VC. Your requests are below.' } : read;
  const registered = REGISTERED_STAGES.includes(stage) && !state;
  const closed = state && ['cancelled', 'rejected', 'not_taken', 'refund_review'].includes(state.key);
  const steps = stepRows(stage, { dates, stopped: state?.stopped || null });
  const current = STEPS[stepOf(stage)] || null;
  const since = current ? dates[current.key] || null : null;
  const line = shown ? topLine(shown, needed, { since, requestsRead: requests.read === 'ready' }) : null;
  const filings = shown ? filingRows(shown) : null;
  const req = sheet ? needed.rows.find((r) => r.uid === sheet)?.request || null : null;
  const pick = (row) => { setSheet(row.uid); onSheet(row.request); };
  const close = useCallback(() => setSheet(null), []);
  const caseDocs = documents.read === 'ready' ? { read: 'ready', value: documentRows(documents.value) } : documents;
  // A rejection can leave the case open for another attempt; what it still asks then stays on the screen.
  const ended = closed && !kase.closed?.case_open;
  const primary = !ended && !registered && requests.read === 'ready' ? needed.primary : null;
  const companyName = shown?.case?.registration?.legal_name || null;
  const space = caseSpace(kase);
  const title = registered ? registeredTitle(companyName) : 'Your company · in formation';

  if (view.read === 'unread') {
    return (
      <div className="mx-auto flex w-full max-w-5xl flex-col gap-4 px-4 pt-6 md:px-7" data-testid="case-tracker">
        <section className={CARD}><Unread what="Your formation case could not be read" line="Nothing about the case changed." onRetry={() => onRetry('view')} testId="tracker-view-unread" /></section>
      </div>
    );
  }
  if (view.read !== 'ready') return <div className="mx-4 mt-6" aria-busy="true" data-testid="case-tracker"><p className={MUTED}>Reading your formation case…</p></div>;

  const filingsBlock = <Filings rows={filings} phone={phone} />;
  const docsBlock = <Documents read={documents} onRetry={() => onRetry('documents')} />;
  const timelineBlock = <Timeline read={timeline} onRetry={() => onRetry('timeline')} />;
  const at = stepOf(stage);

  return (
    <div className={`mx-auto flex w-full max-w-5xl flex-col gap-4 px-4 pt-6 md:px-7 ${phone && primary ? 'pb-28' : 'pb-8'}`} data-testid="case-tracker" data-stage={stage}>
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1">
          <span className="font-mono text-[11px] font-medium uppercase tracking-[.11em] text-axal-muted dark:text-gray-400">Company creation · Incorporate</span>
          <h1 className={`m-0 text-[21px] font-extrabold tracking-[-.02em] sm:text-[26px] ${INK}`} data-testid="tracker-title">{title}</h1>
          {phone ? null : <p className={`m-0 ${MUTED}`}>Who has your case now, what they wait for, and what is filed.</p>}
        </div>
        {phone ? null : registered ? <Pill tone="ok" glyph="✓">Registered</Pill> : closed ? <Pill tone={state.tone} glyph={state.glyph}>{state.pill}</Pill> : <Pill tone="pr" glyph="◷">In formation</Pill>}
      </header>

      {state ? <CaseClosed state={state} onAction={state.key === 'answers_changed' ? onStateAction : null} actionLabel="Review my options" />
        : registered ? null : <TopLine line={line} duration={recordedDuration(kase.expected_days)} />}

      {space && Number.isSafeInteger(kase.id) ? (
        <CaseEadwyn key={kase.id} kase={kase} space={space} open={requests.read === 'ready' ? needed.rows.map((r) => r.uid) : null} />
      ) : null}

      {registered || ended ? null : <Needs read={requests.read} needed={needed} onOpen={pick} onRetry={() => onRetry('requests')} phone={phone} />}

      {phone ? (
        <>
          <Disclosure label="Steps" value={`${at + 1} of 8 · ${registered ? 'Registered' : current?.label || 'Not recorded'}`} open={!!open.steps} onToggle={() => toggle('steps')} testId="disclose-steps">
            <Steps rows={steps} phone />
          </Disclosure>
          {registered ? null : (
            <Disclosure label="Filings" value={filings === null ? 'Not recorded' : filings.length ? (filings[0].outcome?.word || `${filings.length} filed`) : 'No filing recorded yet'} open={!!open.filings} onToggle={() => toggle('filings')} testId="disclose-filings">{filingsBlock}</Disclosure>
          )}
          <Disclosure label="Documents" value={documents.read === 'ready' ? `${documentRows(documents.value).length} documents` : documents.read === 'unread' ? 'Could not be read' : 'Reading…'} open={!!open.documents} onToggle={() => toggle('documents')} testId="disclose-documents">{docsBlock}</Disclosure>
          <Disclosure label="Timeline" value={timeline.read === 'ready' ? `${(timeline.value?.events || []).length} events` : timeline.read === 'unread' ? 'Could not be read' : 'Reading…'} open={!!open.timeline} onToggle={() => toggle('timeline')} testId="disclose-timeline">{timelineBlock}</Disclosure>
        </>
      ) : (
        <section aria-label="Steps" className={CARD}><Steps rows={steps} /></section>
      )}

      {registered ? (
        <>
          <RegistrationCards view={shown} phone={phone} />
          <AfterRegistration view={shown} />
          <OpenCompany view={shown} phone={phone} />
        </>
      ) : null}

      {phone ? null : (
        <>
          <div className={`grid gap-4 ${registered ? '' : 'md:grid-cols-2'}`}>
            {registered ? null : <section aria-label="Filings" className={CARD}><h2 className={`${H2} mb-3`}>Filings</h2>{filingsBlock}</section>}
            <section aria-label="Documents" className={CARD}><h2 className={`${H2} mb-3`}>Documents</h2>{docsBlock}</section>
          </div>
          <section aria-label="Timeline" className={CARD}>
            <span className="mb-2 flex items-baseline justify-between gap-2"><h2 className={H2}>Timeline</h2><span className="font-mono text-[11.5px] text-axal-muted dark:text-gray-400">newest first</span></span>
            {timelineBlock}
          </section>
        </>
      )}

      {phone && primary ? (
        <div style={{ bottom: 'var(--mobile-tabbar-h, 0px)' }} className="fixed inset-x-0 z-20 border-t border-axal-hairline bg-white px-4 py-3 dark:border-gray-700 dark:bg-gray-900">
          <button type="button" className={`${BTN_PRIMARY} h-12 w-full`} onClick={() => pick(primary)} data-testid="tracker-primary">{primaryLabel(primary)}</button>
        </div>
      ) : null}

      {req && req.kind === 'approval' ? <ApprovePackSheet request={req} documents={caseDocs} phone={phone} onApprove={async (r) => { await onApprove(r); close(); }} onClose={close} /> : null}
      {req && req.kind !== 'approval' ? <RequestSheet request={req} phone={phone} documents={ventureDocuments} now={now} onSend={async (r, body) => { await onSend(r, body); close(); }} onClose={close} /> : null}
    </div>
  );
}

export const trackerClient = () => ({
  cases: formationCasesApi, requests: formationRequestsApi, documents: formationCaseDocumentsApi,
  ventureDocuments: (projectId) => api.listDocuments(projectId),
});

const settle = (p) => p.then((value) => ({ read: 'ready', value })).catch(() => ({ read: 'unread' }));

/** The tracker over the Worker's founder reads. Each read is retried on its own. */
export default function CaseTracker({ caseUid, projectId = null, client: given = null, paid = false, onReviewOptions = null }) {
  const client = useMemo(() => given || trackerClient(), [given]);
  const phone = usePhoneWidth();
  const [view, setView] = useState(READING);
  const [requests, setRequests] = useState(READING);
  const [timeline, setTimeline] = useState(READING);
  const [documents, setDocuments] = useState(READING);
  const [venture, setVenture] = useState({ read: 'idle' });
  const load = useCallback((which = ['view', 'requests', 'timeline', 'documents']) => {
    if (!caseUid) return;
    if (which.includes('view')) { setView(READING); settle(client.cases.get(caseUid)).then(setView); }
    if (which.includes('requests')) { setRequests(READING); settle(client.requests.list({ caseUid })).then(setRequests); }
    if (which.includes('timeline')) { setTimeline(READING); settle(client.requests.timeline(caseUid)).then(setTimeline); }
    if (which.includes('documents')) { setDocuments(READING); settle(client.documents.list(caseUid)).then(setDocuments); }
  }, [client, caseUid]);
  useEffect(() => { load(); }, [load]);
  const onSheet = (request) => {
    if (request.kind === 'approval' || venture.read === 'ready') return;
    if (!projectId) { setVenture({ read: 'ready', value: [] }); return; }
    setVenture(READING);
    settle(client.ventureDocuments(projectId)).then((r) => setVenture(r.read === 'ready'
      ? { read: 'ready', value: (Array.isArray(r.value) ? r.value : r.value?.documents || []).map((d) => ({ id: d.id, title: d.title || d.name || `Document ${d.id}` })) }
      : r));
  };
  const onSend = async (request, body) => { await client.requests.answer(request.uid, body); load(['view', 'requests', 'timeline']); };
  const onApprove = async (request) => { await client.requests.answer(request.uid, { sha256: request.bound_sha256 }); load(); };
  return (
    <CaseTrackerView view={view} requests={requests} timeline={timeline} documents={documents} ventureDocuments={venture} phone={phone} paid={paid}
      onSend={onSend} onApprove={onApprove} onRetry={(k) => load([k])} onSheet={onSheet} onStateAction={onReviewOptions} />
  );
}
