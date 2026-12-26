/**
 * D10629 part 3 (#10629), boards ROS-01, ROS-02, ROS-05 to ROS-07: where a member picks up their setup.
 *
 * `SetupResume` is the Studio card: the first thing they can do now, every outstanding check with its own state, and
 * whether a reviewer has looked at their work. It is drawn only while setup is open or could not be read. `SetupAside`
 * is the short list beside the onboarding form of what is not part of it. Part 6: `SetupNote` is what Eadwyn says about
 * it, above the thread. All read the one Worker checklist.
 */
import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { onboardingSetupApi } from '../../lib/api/onboardingSetup';
import { savedAtWords } from '../../lib/onboarding';
import { setupNote } from '../../../../cloudflare-worker/src/services/advisor/setupNote.ts';
import { chipOf, draftLine, outcomeText, outcomeTitle, setupOpen, setupRows, setupTitle } from './setupModel';

const TONE = {
  ok: 'border-emerald-300 bg-emerald-50 text-emerald-900 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-200',
  warn: 'border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200',
  info: 'border-violet-300 bg-violet-50 text-violet-900 dark:border-violet-800 dark:bg-violet-950/40 dark:text-violet-200',
  bad: 'border-red-300 bg-red-50 text-red-900 dark:border-red-800 dark:bg-red-950/40 dark:text-red-200',
  muted: 'border-gray-300 bg-gray-50 text-gray-700 dark:border-gray-700 dark:bg-gray-800/60 dark:text-gray-300',
};
const MUTED = 'text-[13px] leading-relaxed text-axal-muted dark:text-gray-400';
const FOCUS = 'focus:outline-none focus-visible:ring-2 focus-visible:ring-violet-600 focus-visible:ring-offset-2 dark:focus-visible:ring-offset-gray-950';
const PRIMARY = `inline-flex min-h-11 items-center justify-center rounded-lg bg-violet-700 px-4 text-[13.5px] font-bold text-white hover:bg-violet-800 dark:bg-violet-600 dark:hover:bg-violet-700 ${FOCUS}`;
const QUIET = `inline-flex min-h-11 items-center justify-center rounded-lg border border-axal-hairline bg-white px-4 text-[13.5px] font-semibold text-axal-ink hover:bg-axal-ground dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100 dark:hover:bg-gray-800 ${FOCUS}`;

function Chip({ state }) {
  const { tone, glyph, word } = chipOf(state);
  return <span className={`inline-flex shrink-0 items-center gap-1 rounded-full border px-2 py-0.5 text-[11.5px] font-bold ${TONE[tone]}`}>{glyph && <span aria-hidden="true">{glyph}</span>}{word}</span>;
}

/** The checklist for one role. `venture` undefined means the page is still choosing one, so nothing is asked yet. */
export function useSetup({ context, venture = null, load = onboardingSetupApi.setup }) {
  const [s, set] = useState({ status: 'loading', setup: null });
  const [n, setN] = useState(0);
  useEffect(() => {
    if (venture === undefined) return undefined;
    let live = true;
    Promise.resolve().then(() => load({ context, venture })).then(
      (r) => { if (live) set({ status: 'ready', setup: r?.setup ?? null }); },
      // A role this account does not hold has no setup here. Anything else is a failed read, said as one.
      (e) => { if (live) set({ status: e?.status === 403 ? 'ready' : 'unreadable', setup: null }); },
    );
    return () => { live = false; };
  }, [context, venture, n, load]);
  return { ...s, reload: useCallback(() => setN((x) => x + 1), []) };
}

export default function SetupResume({ read, phone = false }) {
  if (read.status === 'unreadable') {
    return (
      <section role="alert" data-testid="setup-unreadable" className={`mb-4 flex flex-wrap items-center gap-3 rounded-xl border px-4 py-3 text-[13px] ${TONE.bad}`}>
        <p className="min-w-0 flex-1"><b className="block">We couldn’t read your setup.</b>It stays open; nothing is marked complete until it reads.</p>
        <button type="button" className={QUIET} onClick={read.reload}>Try again</button>
      </section>
    );
  }
  const setup = read.setup;
  if (!setupOpen(setup)) return null;
  const rows = setupRows(setup);
  const line = setup.checks[0]?.passes ? null : draftLine(setup);
  const waiting = setup.checks.filter((c) => c.state === 'needs_you').length;
  const task = setup.first_task;
  const button = task && <Link to={task.route} className={`${PRIMARY} ${phone ? 'w-full' : ''}`} data-testid="setup-task">{task.label}</Link>;
  return (
    <section aria-labelledby="setup-title" data-testid="setup-resume" className="mb-4 rounded-xl border border-axal-hairline bg-white p-4 dark:border-gray-700 dark:bg-gray-900/40">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 id="setup-title" className="text-[16px] font-extrabold tracking-tight">{setupTitle(setup)}</h2>
          {line && <p className="mt-1 text-[14px] font-semibold">{line}</p>}
          {line && setup.draft.saved_at && <p className={MUTED}>Last saved {savedAtWords(setup.draft.saved_at)}{setup.venture.name ? ` for ${setup.venture.name}` : ''}.</p>}
          {!task && setup.blocked && <p className={MUTED}>{setup.blocked.reason === 'unreadable' ? 'We can’t offer your next step until everything it depends on has been read.' : 'Your next step waits on the check below.'}</p>}
        </div>
        {button}
      </div>
      <h3 className="mt-4 text-[13px] font-extrabold">{setup.complete ? 'Your setup' : 'What is still outstanding'} <span className={MUTED}>{rows.length} checks{waiting ? ` · ${waiting} ${waiting === 1 ? 'needs' : 'need'} you` : ''}</span></h3>
      <ul className="mt-1 divide-y divide-axal-hairline dark:divide-gray-800" data-testid="setup-checks">
        {rows.map((r) => (
          <li key={r.key} className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1 py-2.5" data-check={r.key}>
            <div className="min-w-0 flex-1 basis-60"><b className="text-[13.5px]">{r.label}</b><p className={MUTED}>{r.text}</p></div>
            <Chip state={setup.checks.find((c) => c.key === r.key).state} />
          </li>
        ))}
      </ul>
      {setup.checks.some((c) => c.state === 'unreadable') && <button type="button" className={`${QUIET} mt-2`} onClick={read.reload}>Try again</button>}
      <div className="mt-3 flex flex-wrap items-start justify-between gap-x-4 gap-y-1 rounded-lg border border-axal-hairline px-3 py-2.5 dark:border-gray-700" data-testid="setup-outcome">
        <div className="min-w-0 flex-1 basis-60"><b className="text-[13.5px]">{outcomeTitle(setup.context)}</b><p className={MUTED}>{outcomeText(setup.first_outcome, setup.context)}</p></div>
        <Chip state={setup.first_outcome.state} />
      </div>
    </section>
  );
}

/** ROS-01's Eadwyn panel: the same words his `readSetup` tool answers with, over the read the page already made. */
export function SetupNote({ read }) {
  if (read.status !== 'unreadable' && !setupOpen(read.setup)) return null;
  const { lines, next } = read.status === 'unreadable' ? { lines: ['I couldn’t read your setup, so I can’t say what comes next.'], next: null } : setupNote(read.setup);
  return (
    <section aria-labelledby="setup-note" data-testid="setup-note" className={`mb-3 rounded-xl border px-4 py-3 text-[13px] leading-relaxed ${TONE.info}`}>
      <h3 id="setup-note" className="text-[11.5px] font-extrabold">Eadwyn · same checklist as the page</h3>
      {lines.map((line) => <p key={line} className="mt-1">{line}</p>)}
      {next && <Link to={next.route} className={`${QUIET} mt-2`} data-testid="setup-note-task">{next.label}</Link>}
    </section>
  );
}

/** The card with its own read, for a home that has no venture to name (ROS-04: the partner and the advisor). */
export function StudioSetup({ context, load }) {
  return <SetupResume read={useSetup({ context, load })} />;
}

/** ROS-02's side card, under the form: review, permission and budget are someone else's to clear. Absent when unread. */
export function SetupAside({ context = 'founder', load }) {
  const read = useSetup({ context, load });
  const rows = setupRows(read.setup).filter((r) => r.key !== 'required_answers');
  if (!rows.length) return null;
  return (
    <section aria-labelledby="setup-aside" data-testid="setup-aside" className="mx-auto mt-5 max-w-2xl rounded-xl border border-gray-200 bg-white p-5 text-gray-900 dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100">
      <h2 id="setup-aside" className="text-sm font-bold">Not part of this form</h2>
      <ul className="mt-2 space-y-2">
        {rows.map((r) => (
          <li key={r.key} className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1 text-[13px]">
            <span className="min-w-0 flex-1 basis-48"><b>{r.label}.</b> <span className="text-gray-600 dark:text-gray-300">{r.text}</span></span>
            <Chip state={read.setup.checks.find((c) => c.key === r.key).state} />
          </li>
        ))}
      </ul>
    </section>
  );
}
