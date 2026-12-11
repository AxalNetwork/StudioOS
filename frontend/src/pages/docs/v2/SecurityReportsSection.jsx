import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { Lock, X } from 'lucide-react';
import { securityReportsApi } from '../../../lib/api/trustContent';
import { DataState } from '../../../ui/Honesty.jsx';
import { tabbable, tabTarget } from '../../../ui/lightboxFocus.js';
import { useEscapeClose } from '../../../components/useEscapeClose.js';
import {
  SECTION_ID, SECURITY_EMAIL, memberStatus, timeline, lastChanged, dayOf, givenText,
  sectionFromRead, sectionFromError, reportFromSearch,
  followUpFor, followUpDraft, followUpMailto, withDismissal, FOLLOW_UP_DISMISSED_KEY,
} from '../../../lib/securityReportsView.js';
import { safeReadJSON, safeWriteJSON } from '../../../lib/storage.js';

// ---------------------------------------------------------------------------
// D9821 (#9821, part 1) — "Your security reports" on /help/tickets, built to the
// Help Center v2 Security Reports canvas (D4957-p3, HC17 to HC21):
//   HC17  a private section below the tickets: affected, the status in the
//         member's words with one sentence, filed and last changed; a report
//         arriving from "Follow it" is highlighted;
//   HC18  one report in a drawer: the text as written ("Not given" when blank),
//         a timeline from recorded dates only ("Not yet"), no reply area;
//   HC19  empty, loading, Unavailable for one report and for the whole read,
//         refused signed out, on a branch and in a support session, the cap;
//   HC20  the phone: cards, and the report as a full-height sheet;
//   HC21  dark.
// The tickets above load on their own; this section's read never blocks them.
// Part 2 (HC17 A, D to F): Eadwyn's follow-up proposal at the top of the section,
// a rule over status and recorded dates with no model run (`followUpFor`). Accept
// and "Open in mail app" open the member's own mail app; Eadwyn sends nothing.
// A Discard is kept in this browser only (the owner's Q2 A).
// ---------------------------------------------------------------------------

const LABEL = 'font-mono text-[10px] font-medium uppercase tracking-[0.11em] text-gray-500 dark:text-gray-400';
const CARD = 'rounded-2xl border border-gray-200 bg-white dark:border-gray-800 dark:bg-gray-900';
const SECONDARY = 'inline-flex min-h-[44px] items-center justify-center whitespace-nowrap rounded-[9px] border border-gray-200 bg-white px-3.5 py-2 text-[12.5px] font-semibold text-gray-700 hover:border-violet-200 hover:text-violet-700 md:min-h-0 dark:border-gray-700 dark:bg-gray-900 dark:text-gray-200 dark:hover:text-violet-300';
const PRIMARY = 'inline-flex min-h-[44px] items-center justify-center whitespace-nowrap rounded-[9px] bg-violet-600 px-4 py-2.5 text-[13px] font-bold text-white hover:bg-violet-700 md:min-h-0';

// No state relies on colour: each word carries its own glyph (WCAG 1.4.1).
const STATUS_TONE = {
  received: { glyph: '○', cls: 'border-gray-300 bg-gray-50 text-gray-800 dark:border-gray-600 dark:bg-gray-800 dark:text-gray-200' },
  looking: { glyph: '◔', cls: 'border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-700 dark:bg-amber-950/40 dark:text-amber-200' },
  fixed: { glyph: '✓', cls: 'border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-200' },
  closed: { glyph: '–', cls: 'border-gray-300 bg-white text-gray-700 dark:border-gray-600 dark:bg-gray-900 dark:text-gray-300' },
  unknown: { glyph: '?', cls: 'border-dashed border-gray-400 bg-white text-gray-700 dark:border-gray-500 dark:bg-gray-900 dark:text-gray-300' },
};

export function MemberStatus({ status, withLine = false }) {
  const s = memberStatus(status);
  const tone = STATUS_TONE[s.tone];
  return (
    <span className="inline-flex flex-col gap-0.5">
      <span data-member-status={s.tone} className={`inline-flex w-fit items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11.5px] font-bold ${tone.cls}`}>
        <span aria-hidden="true">{tone.glyph}</span>{s.word}
      </span>
      {withLine && <span className="text-[12px] text-gray-600 dark:text-gray-400">{s.line}</span>}
    </span>
  );
}

const NotYet = () => <span className="text-[12.5px] italic text-gray-500 dark:text-gray-400" data-testid="sr-not-yet">Not yet</span>;
const NotGiven = () => (
  <span className="inline-flex items-center gap-1 text-[12.5px] text-gray-500 dark:text-gray-400" data-testid="sr-not-given">
    <span aria-hidden="true">○</span>Not given
  </span>
);

function Day({ value }) {
  const d = dayOf(value);
  return d ? <span className="font-mono text-[12px] text-gray-700 dark:text-gray-300">{d}</span> : <NotYet />;
}

function Unreadable() {
  return (
    <div className="flex items-start gap-2.5 rounded-[9px] border-[1.5px] border-dashed border-gray-400 bg-white p-3 text-[12.5px] dark:border-gray-500 dark:bg-gray-900" data-testid="sr-unreadable-one">
      <span aria-hidden="true" className="font-bold text-gray-900 dark:text-gray-100">!</span>
      <span><b className="text-gray-900 dark:text-gray-100">This report’s text could not be opened.</b> <span className="text-gray-600 dark:text-gray-400">Its status is still shown.</span></span>
    </div>
  );
}

/** HC18's timeline: recorded dates only; a step with none reads Not yet. */
export function Timeline({ report }) {
  return (
    <ol aria-label="What has happened, from recorded dates" className="grid gap-2" data-testid="sr-timeline">
      {timeline(report).map((step) => (
        <li key={step.key} data-step={step.key} data-recorded={step.date ? 'yes' : 'no'} className="flex items-center gap-2.5 text-[13px]">
          <span aria-hidden="true" className={`h-2.5 w-2.5 shrink-0 rounded-full border-2 ${step.date ? 'border-violet-600 bg-violet-600 dark:border-violet-400 dark:bg-violet-400' : 'border-gray-300 bg-white dark:border-gray-600 dark:bg-gray-900'}`} />
          <b className="w-[130px] shrink-0 font-semibold text-gray-900 dark:text-gray-100">{step.label}</b>
          {step.date ? <span className="font-mono text-[12px] text-gray-700 dark:text-gray-300">{step.date}</span> : <NotYet />}
        </li>
      ))}
    </ol>
  );
}

/** One report (HC18 desktop drawer, HC20 B phone sheet). Escape and Close return focus to the row that opened it. */
export function ReportDrawer({ report, onClose, onReport }) {
  const ref = useRef(null);
  const headingRef = useRef(null);
  useEscapeClose(onClose, { active: true });
  useEffect(() => { headingRef.current?.focus?.(); }, []);
  const onKeyDown = (e) => {
    if (e.key !== 'Tab' || !ref.current) return;
    const list = tabbable(ref.current);
    const to = tabTarget(list, document.activeElement, e.shiftKey);
    if (to === null) return;
    e.preventDefault();
    if (to >= 0) list[to].focus();
  };
  const s = memberStatus(report.status);
  const how = givenText(report.how_to_reproduce);
  return (
    <div className="fixed inset-0 z-50" data-testid="sr-drawer">
      <div className="absolute inset-0 bg-gray-950/40 dark:bg-black/60" aria-hidden="true" onClick={onClose} />
      <div ref={ref} role="dialog" aria-modal="true" aria-labelledby="sr-drawer-title" onKeyDown={onKeyDown}
        className="absolute inset-0 flex flex-col bg-white md:inset-y-0 md:left-auto md:right-0 md:w-[560px] md:border-l md:border-gray-200 md:shadow-2xl dark:bg-gray-900 md:dark:border-gray-800">
        <div className="flex flex-col gap-2 border-b border-gray-200 px-5 pb-3.5 pt-4 dark:border-gray-800">
          <div className="flex items-center justify-between gap-3">
            <span className={`${LABEL} inline-flex items-center gap-1.5`}>
              <Lock size={11} aria-hidden />Security report · <span className="font-mono normal-case tracking-normal">{report.uid}</span>
            </span>
            <button type="button" onClick={onClose} aria-label="Close report" className="inline-flex h-11 w-11 items-center justify-center rounded-lg text-gray-500 hover:bg-gray-100 dark:text-gray-400 dark:hover:bg-gray-800">
              <X size={18} aria-hidden />
            </button>
          </div>
          <h2 id="sr-drawer-title" ref={headingRef} tabIndex={-1} className="text-[19px] font-extrabold tracking-tight text-gray-900 focus:outline-none dark:text-gray-100">{report.affected}</h2>
          <div className="flex flex-wrap items-center gap-2"><MemberStatus status={report.status} /><span className="text-[12.5px] text-gray-600 dark:text-gray-400">{s.line}</span></div>
        </div>
        <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-5 py-4">
          {report.unreadable ? <Unreadable /> : (
            <>
              <section className="grid gap-1.5">
                <h3 className={LABEL}>What happened</h3>
                <p className="whitespace-pre-wrap break-words text-[13.5px] text-gray-900 dark:text-gray-100">{report.what_happened}</p>
              </section>
              <section className="grid gap-1.5">
                <h3 className={LABEL}>How to reproduce</h3>
                {how ? <p className="whitespace-pre-wrap break-words text-[13.5px] text-gray-900 dark:text-gray-100">{how}</p> : <NotGiven />}
              </section>
            </>
          )}
          <section className="grid gap-2">
            <h3 className={LABEL}>What has happened · from recorded dates</h3>
            <Timeline report={report} />
          </section>
          <p className="rounded-xl border border-gray-200 bg-gray-50 px-3.5 py-3 text-[12.5px] text-gray-600 dark:border-gray-700 dark:bg-gray-800 dark:text-gray-300">
            Something to add? Report it again, or email <a className="font-semibold text-violet-700 underline dark:text-violet-300" href={`mailto:${SECURITY_EMAIL}?subject=${encodeURIComponent(report.uid)}`}>{SECURITY_EMAIL}</a> quoting <span className="font-mono">{report.uid}</span>.
          </p>
        </div>
        <div className="flex flex-col-reverse gap-2 border-t border-gray-200 px-5 py-3.5 md:flex-row md:justify-end dark:border-gray-800">
          <button type="button" onClick={onClose} className={SECONDARY}>Close</button>
          {onReport && <button type="button" onClick={onReport} className={PRIMARY}>Report another issue</button>}
        </div>
      </div>
    </div>
  );
}

function Header({ count, onReport, canReport }) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-3 border-b border-gray-100 px-4 py-3.5 dark:border-gray-800">
      <div className="min-w-0">
        <h2 id="sr-title" className="flex items-center gap-1.5 text-[15px] font-extrabold text-gray-900 dark:text-gray-100">
          <Lock size={14} aria-hidden className="text-violet-700 dark:text-violet-300" />Your security reports
        </h2>
        <p className="mt-0.5 text-[12.5px] text-gray-600 dark:text-gray-400">Private: read only by HQ’s security team and you. A report is never a ticket.</p>
      </div>
      <div className="flex items-center gap-2">
        {count != null && <span className="font-mono text-[11px] text-gray-500 dark:text-gray-400">{count} sent</span>}
        {canReport && onReport && <button type="button" onClick={onReport} className={SECONDARY}>Report another issue</button>}
      </div>
    </div>
  );
}

/** The rows: a table from md up (HC17), cards below it (HC20 A). Each opens its report. */
function Rows({ items, highlight, onOpen }) {
  return (
    <>
      <table className="hidden w-full text-left text-[13px] md:table">
        <caption className={`${LABEL} px-4 pb-2 pt-3 text-left`}>Newest first · up to 100</caption>
        <thead>
          <tr className="border-b border-gray-100 dark:border-gray-800">
            <th scope="col" className={`${LABEL} px-4 py-2`}>Affected</th>
            <th scope="col" className={`${LABEL} w-[260px] px-4 py-2`}>Status</th>
            <th scope="col" className={`${LABEL} w-[150px] px-4 py-2`}>Filed</th>
            <th scope="col" className={`${LABEL} w-[150px] px-4 py-2`}>Last changed</th>
          </tr>
        </thead>
        <tbody>
          {items.map((r) => {
            const lit = highlight === r.uid;
            return (
              <tr key={r.uid} data-report={r.uid} data-highlight={lit ? 'yes' : undefined}
                className={`border-b border-gray-100 align-top last:border-b-0 dark:border-gray-800 ${lit ? 'bg-violet-50 dark:bg-violet-950/30' : ''}`}>
                <td className="px-4 py-3">
                  <button type="button" data-report-open={r.uid} onClick={(e) => onOpen(r, e.currentTarget)}
                    className="text-left font-bold text-gray-900 underline-offset-2 hover:text-violet-700 hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-violet-500 dark:text-gray-100 dark:hover:text-violet-300">
                    {r.affected}
                  </button>
                  <small className="block font-mono text-[11px] text-gray-500 dark:text-gray-400">{r.uid}</small>
                  {lit && <small className="block text-[11.5px] font-semibold text-violet-700 dark:text-violet-300">Just sent</small>}
                </td>
                <td className="px-4 py-3"><MemberStatus status={r.status} withLine /></td>
                <td className="px-4 py-3"><Day value={r.created_at} /></td>
                <td className="px-4 py-3">{lastChanged(r) ? <span className="font-mono text-[12px] text-gray-700 dark:text-gray-300">{lastChanged(r)}</span> : <NotYet />}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <ul className="grid gap-2 p-3 md:hidden" aria-label={`Your security reports, ${items.length}`}>
        {items.map((r) => {
          const lit = highlight === r.uid;
          return (
            <li key={r.uid} data-report={r.uid} data-highlight={lit ? 'yes' : undefined}>
              <button type="button" data-report-open={r.uid} onClick={(e) => onOpen(r, e.currentTarget)}
                className={`flex min-h-[44px] w-full flex-col items-start gap-1.5 rounded-xl border px-3.5 py-3 text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-violet-500 ${lit ? 'border-violet-300 bg-violet-50 dark:border-violet-700 dark:bg-violet-950/30' : 'border-gray-200 bg-white dark:border-gray-800 dark:bg-gray-900'}`}>
                <b className="text-[13.5px] text-gray-900 dark:text-gray-100">{r.affected}</b>
                <MemberStatus status={r.status} />
                <small className="text-[11.5px] text-gray-500 dark:text-gray-400">
                  Filed <span className="font-mono">{dayOf(r.created_at) || 'Not yet'}</span> · last changed <span className="font-mono">{lastChanged(r) || 'Not yet'}</span>
                </small>
                {lit && <small className="text-[11.5px] font-semibold text-violet-700 dark:text-violet-300">Just sent</small>}
              </button>
            </li>
          );
        })}
      </ul>
    </>
  );
}

function Skeleton() {
  return (
    <div className="grid gap-3 px-4 py-4" aria-busy="true" aria-label="Loading your security reports" data-testid="sr-loading">
      {[0, 1, 2].map((i) => (
        <div key={i} className="grid gap-2">
          <div className="h-4 w-1/2 animate-pulse rounded bg-gray-100 dark:bg-gray-800" />
          <div className="h-3 w-3/4 animate-pulse rounded bg-gray-100 dark:bg-gray-800" />
        </div>
      ))}
    </div>
  );
}

const FUP_CARD = 'flex flex-col gap-2 rounded-xl border-[1.5px] border-violet-500 bg-white px-3.5 py-3 dark:border-violet-400 dark:bg-gray-900';
const FUP_EYEBROW = 'inline-flex items-center gap-2 font-mono text-[10px] font-bold uppercase tracking-[0.07em] text-gray-500 dark:text-gray-400';
const FUP_FOOT = 'text-[11.5px] text-gray-500 dark:text-gray-400';
const SMALL_PRIMARY = 'inline-flex min-h-[44px] items-center justify-center whitespace-nowrap rounded-[9px] bg-violet-600 px-3 py-1.5 text-[12.5px] font-bold text-white hover:bg-violet-700 md:min-h-0';
const SMALL_SECONDARY = 'inline-flex min-h-[44px] items-center justify-center whitespace-nowrap rounded-[9px] border border-gray-200 bg-white px-3 py-1.5 text-[12.5px] font-semibold text-gray-700 hover:border-violet-200 hover:text-violet-700 md:min-h-0 dark:border-gray-700 dark:bg-gray-900 dark:text-gray-200 dark:hover:text-violet-300';

const Mark = () => (
  <span aria-hidden="true" className="inline-flex h-5 w-5 items-center justify-center rounded-md bg-violet-600 text-[11px] font-bold text-white">E</span>
);

// The member's own mail app opens through an ordinary mailto link, the same way the drawer's address does.
function openInMailApp(href) {
  const a = document.createElement('a');
  a.href = href;
  a.hidden = true;
  document.body.appendChild(a);
  a.click();
  a.remove();
}

/**
 * HC17 A (the proposal), D (edit before it opens), E (opened in your mail app) and F (dismissed). `report` is the
 * one `followUpFor` chose. `onSettled` records the reference in this browser so the proposal waits another day.
 */
export function FollowUpProposal({ report, onSettled, openMail = openInMailApp }) {
  const draft = followUpDraft(report);
  const [stage, setStage] = useState('proposal');
  const [body, setBody] = useState(draft.body);
  const [sentBody, setSentBody] = useState('');
  const open = (text) => {
    openMail(followUpMailto(draft.subject, text));
    setSentBody(text);
    setStage('done');
    onSettled?.(report.uid);
  };
  const discard = () => { setStage('dismissed'); onSettled?.(report.uid); };

  if (stage === 'dismissed') {
    return (
      <div role="status" className="flex items-start gap-2.5 rounded-xl border border-gray-200 bg-gray-50 px-3.5 py-3 text-[12.5px] dark:border-gray-700 dark:bg-gray-800" data-testid="sr-fup-dismissed">
        <span aria-hidden="true" className="font-bold text-gray-700 dark:text-gray-300">–</span>
        <div>
          <b className="text-gray-900 dark:text-gray-100">Proposal dismissed.</b>
          <div className="text-gray-600 dark:text-gray-400">Nothing was drafted or sent. Eadwyn proposes it again only if a report stays Received for another day.</div>
        </div>
      </div>
    );
  }
  if (stage === 'done') {
    return (
      <section role="status" aria-label="Follow-up opened in your mail app" className="flex flex-col gap-2 rounded-xl border border-gray-200 bg-white px-3.5 py-3 dark:border-gray-700 dark:bg-gray-900" data-testid="sr-fup-done">
        <b className="text-[13.5px] text-gray-900 dark:text-gray-100">Opened in your mail app</b>
        <div className="whitespace-pre-wrap break-words rounded-lg border border-gray-200 bg-gray-50 px-3 py-2 text-[12.5px] text-gray-700 dark:border-gray-700 dark:bg-gray-800 dark:text-gray-300">
          {`To: ${SECURITY_EMAIL}\nSubject: ${draft.subject}\n\n${sentBody}`}
        </div>
        <span className={FUP_FOOT}>Eadwyn sent nothing. If you press Send, it goes to {SECURITY_EMAIL} from your own mail.</span>
      </section>
    );
  }
  const title = stage === 'edit' ? 'Edit the follow-up before it opens' : draft.question;
  return (
    <section role="group" aria-label={`Proposal from Eadwyn: ${title}`} className={FUP_CARD} data-testid="sr-fup" data-stage={stage} data-report={report.uid}>
      <span className={FUP_EYEBROW}><Mark />From Eadwyn · proposal</span>
      <b className="text-[13.5px] leading-snug text-gray-900 dark:text-gray-100">{title}</b>
      {stage === 'proposal' ? (
        <p className="m-0 text-[12px] text-gray-600 dark:text-gray-400">The draft names the reference, what is affected and the filed date. It does not copy what you wrote.</p>
      ) : (
        <div className="flex flex-col gap-1.5">
          <span className="font-mono text-[11.5px] text-gray-600 dark:text-gray-400">To: {SECURITY_EMAIL}<br />Subject: {draft.subject}</span>
          <label htmlFor="sr-fup-body" className="sr-only">Follow-up draft</label>
          <textarea id="sr-fup-body" value={body} onChange={(e) => setBody(e.target.value)} rows={5}
            className="w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-[13px] text-gray-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-violet-500 dark:border-gray-600 dark:bg-gray-900 dark:text-gray-100" />
        </div>
      )}
      <span className={FUP_FOOT}>{stage === 'proposal' ? '≡ Page data · no model run · Eadwyn sends nothing' : 'Open in mail app opens your mail app with this text'}</span>
      <div className="flex flex-wrap gap-1.5">
        {stage === 'proposal' ? (
          <>
            <button type="button" className={SMALL_PRIMARY} onClick={() => open(draft.body)}>Accept</button>
            <button type="button" className={SMALL_SECONDARY} onClick={() => setStage('edit')}>Edit</button>
          </>
        ) : (
          <>
            <button type="button" className={SMALL_PRIMARY} onClick={() => open(body)} disabled={!body.trim()}>Open in mail app</button>
            <button type="button" className={SMALL_SECONDARY} onClick={() => setStage('proposal')}>Back</button>
          </>
        )}
        <button type="button" className={SMALL_SECONDARY} onClick={discard}>Discard</button>
      </div>
    </section>
  );
}

const REFUSED_WORDS = {
  signed_out: 'Sign in to see your security reports.',
  support_session: 'Use your own sign-in to read your private security reports.',
};

/**
 * The section without its read: `section` is the state from `sectionFromRead` / `sectionFromError`, or
 * `{ kind: 'loading' }`. Exported so a test can draw every state.
 */
export function SecurityReportsView({ section, highlight = null, onOpen, onRetry, onReport, followUp = null }) {
  const kind = section?.kind || 'loading';
  const canReport = kind === 'list' || kind === 'empty';
  return (
    <section id={SECTION_ID} aria-labelledby="sr-title" className={`${CARD} scroll-mt-20 overflow-hidden`} data-testid="security-reports" data-state={kind}>
      <Header count={kind === 'list' ? section.items.length : null} onReport={onReport} canReport={canReport && !section.capReached} />
      {kind === 'list' && followUp && <div className="border-b border-gray-100 p-3 dark:border-gray-800">{followUp}</div>}
      {kind === 'loading' && <Skeleton />}
      {kind === 'unavailable' && (
        <div className="p-4">
          <DataState state="unavailable" size="block" what="Your security reports" claim="Your tickets still work." onRetry={onRetry} retryLabel="Try again" announce="always" />
        </div>
      )}
      {(kind === 'signed_out' || kind === 'support_session' || kind === 'branch') && (
        <div className="flex flex-col gap-2 p-4" data-testid="sr-refused">
          <DataState state="refused" size="block" claim={kind === 'branch' ? (section.message || `Security reports go to Axal VC HQ. Report it by email to ${SECURITY_EMAIL}.`) : REFUSED_WORDS[kind]} />
          {kind === 'signed_out' && <Link to="/login?next=%2Fhelp%2Ftickets%23security-reports" className={`${SECONDARY} self-start`}>Sign in</Link>}
        </div>
      )}
      {kind === 'empty' && (
        <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-5 text-[13px] text-gray-700 dark:text-gray-300" data-testid="sr-empty">
          <span>You have not sent a security report.</span>
          {onReport && <button type="button" onClick={onReport} className={SECONDARY}>Report a security concern</button>}
        </div>
      )}
      {kind === 'list' && <Rows items={section.items} highlight={highlight} onOpen={onOpen} />}
      {section?.capReached && (
        <p className="border-t border-gray-100 px-4 py-3 text-[12.5px] text-gray-700 dark:border-gray-800 dark:text-gray-300" data-testid="sr-cap">
          You have sent {section.limit} reports in the last 24 hours. Email {SECURITY_EMAIL} for anything more.
        </p>
      )}
    </section>
  );
}

/** The section with its read. `reloadKey` changes when a report was just sent from this page. */
export default function SecurityReportsSection({ onReport, reloadKey = 0, now = Date.now, openMail }) {
  const location = useLocation();
  const highlight = reportFromSearch(location.search);
  const [section, setSection] = useState({ kind: 'loading' });
  const [open, setOpen] = useState(null);
  const opener = useRef(null);
  const landed = useRef(null);
  // The report Eadwyn proposes a follow-up for is chosen once per read, so a Discard or Accept shows its outcome in
  // place instead of jumping to the next report.
  const [fup, setFup] = useState(null);
  useEffect(() => {
    if (section.kind !== 'list') { setFup(null); return; }
    setFup(followUpFor(section.items, now(), safeReadJSON(FOLLOW_UP_DISMISSED_KEY, {})));
  }, [section, now]);
  const settle = useCallback((uid) => {
    const listed = section.kind === 'list' ? section.items.map((r) => r.uid) : [];
    safeWriteJSON(FOLLOW_UP_DISMISSED_KEY, withDismissal(safeReadJSON(FOLLOW_UP_DISMISSED_KEY, {}), uid, now(), listed));
  }, [section, now]);

  const load = useCallback(() => {
    setSection({ kind: 'loading' });
    securityReportsApi.mine()
      .then((data) => setSection(sectionFromRead(data)))
      .catch((e) => setSection(sectionFromError(e)));
  }, []);
  useEffect(() => { load(); }, [load, reloadKey]);

  // HC17 C: arriving from "Follow it" scrolls to the section and moves focus to the highlighted report, once.
  useEffect(() => {
    if (!highlight || section.kind !== 'list' || landed.current === highlight) return;
    landed.current = highlight;
    const target = Array.from(document.querySelectorAll(`[data-report-open="${highlight}"]`)).find((el) => el.offsetParent !== null);
    document.getElementById(SECTION_ID)?.scrollIntoView?.({ block: 'start' });
    target?.focus?.();
  }, [highlight, section]);

  const onOpen = (report, el) => { opener.current = el; setOpen(report); };
  const onClose = () => {
    const uid = open?.uid;
    setOpen(null);
    // Back to the row that opened it, at whichever width is showing (the table and the cards share one reference).
    requestAnimationFrame(() => {
      const el = opener.current && opener.current.isConnected && opener.current.offsetParent !== null
        ? opener.current
        : Array.from(document.querySelectorAll(`[data-report-open="${uid}"]`)).find((n) => n.offsetParent !== null);
      el?.focus?.();
    });
  };

  return (
    <>
      <SecurityReportsView section={section} highlight={highlight} onOpen={onOpen} onRetry={load} onReport={onReport}
        followUp={fup ? <FollowUpProposal key={fup.uid} report={fup} onSettled={settle} openMail={openMail} /> : null} />
      {open && <ReportDrawer report={open} onClose={onClose} onReport={onReport ? () => { setOpen(null); onReport(); } : null} />}
    </>
  );
}
