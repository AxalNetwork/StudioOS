/**
 * D7009 part 2 (#7009): where a visitor is in applying to the Spin-Out Lab, to the #6979 canvas (WB-03 at 1440,
 * WB-06 at 390). One context line (the cohort and the starting point) and the five stages, drawn above the sign-up
 * form on /register and above the application form on /spinout-lab/apply. The forms themselves are not redrawn.
 *
 *   stages  `SPINOUT_LAB_SIGNUP.stages` (D6989), the order the code allows
 *   cohort  the cohort record (`useCohortRecord`, GET /spinout-lab/brief), the read every public Lab surface uses
 *   track   the starting point: carried in `next` on /register, the form's own value on /spinout-lab/apply
 *
 * A read that failed says Unavailable with Try again, and never that applications are closed. Below 640px the five
 * stages are the one line "Step 1 of 5 · Create your account". /register forces the light theme; the application page
 * is inside the app, so every colour here carries its dark pair.
 */
import React, { useId, useState } from 'react';
import { StateChip } from '../../ui/Honesty';
import { SPINOUT_LAB_SIGNUP } from '../../lib/registerCopy';
import { START_POINTS, trackFromSearch, useCohortRecord } from '../../lib/spinoutLab';

const { stages: STAGES } = SPINOUT_LAB_SIGNUP;
const STRONG = 'font-bold text-gray-900 dark:text-gray-100';
const LINK = 'rounded-md font-bold text-violet-700 hover:underline dark:text-violet-300';

/** "Spin-Out Lab · March 2031", or what the read can honestly say instead of a name. */
function Programme({ read }) {
  const status = read?.status || 'loading';
  const name = status === 'ok' && read.cohort?.open ? read.cohort.name : null;
  return (
    <>
      <b className={STRONG}>Spin-Out Lab{name ? ` · ${name}` : ''}</b>
      {status === 'loading' && (
        <span aria-busy="true" data-testid="apply-stage-cohort-loading">
          <span className="sr-only"> Loading the cohort dates</span>
          <span aria-hidden="true" className="ml-2 inline-block h-3 w-24 rounded bg-gray-200 align-middle dark:bg-gray-700" />
        </span>
      )}
      {status === 'error' && (
        <span data-testid="apply-stage-cohort-unavailable">
          {' · '}<StateChip kind="unavailable" />{' '}
          <button type="button" onClick={() => read.retry?.()} className={`${LINK} inline-flex min-h-[44px] items-center px-1 sm:min-h-[32px]`}>Try again</button>
        </span>
      )}
    </>
  );
}

/** The three starting points as a radio list in place, in the Lab page's words. Native radios: Tab in, arrows move and select. */
function ChangeList({ id, track, onTrack }) {
  const name = useId();
  return (
    <fieldset id={id} className="m-0 min-w-0 border-0 p-0" data-testid="apply-stage-change-list">
      <legend className="sr-only">Starting point</legend>
      <div className="grid gap-2 sm:grid-cols-3">
        {START_POINTS.map((p) => {
          const on = track === p.id;
          return (
            <label key={p.id}
              className={`flex min-h-[44px] cursor-pointer items-start gap-3 rounded-xl border px-3.5 py-3 focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-violet-700 dark:focus-within:outline-violet-300 ${on
                ? 'border-violet-700 bg-violet-50 dark:border-violet-400 dark:bg-violet-500/10'
                : 'border-gray-300 bg-white dark:border-gray-700 dark:bg-gray-900'}`}>
              <input type="radio" name={name} value={p.id} checked={on} onChange={() => onTrack(p.id)}
                className="mt-1 h-4 w-4 flex-none accent-violet-600 focus-visible:outline-none!" />
              <span className="min-w-0">
                <span className={`block text-[14px] ${STRONG}`}>{p.title}</span>
                <span className="mt-0.5 block text-[13px] leading-normal text-gray-600 dark:text-gray-300">{p.copy}</span>
                {on && <span className="mt-1.5 inline-block text-[10.5px] font-extrabold uppercase tracking-[.1em] text-violet-700 dark:text-violet-300">Selected</span>}
              </span>
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}

/** The stage strip. `onTrack` draws the starting point as a chip with Change; without it the point is plain text. */
export default function ApplyStageStrip({ stage, read, track, onTrack = null, className = '' }) {
  const [changing, setChanging] = useState(false);
  const listId = useId();
  const point = START_POINTS.find((p) => p.id === track);
  const pointText = point ? point.title : <StateChip kind="not_recorded" />;
  const closed = read?.status === 'ok' && !read.cohort?.open;
  return (
    <div data-testid="apply-stage-strip"
      className={`flex flex-col gap-4 rounded-[15px] border border-gray-200 bg-white px-4 py-4 text-left sm:px-[22px] sm:py-5 dark:border-gray-800 dark:bg-gray-900 ${className}`.trim()}>
      <p className="m-0 text-[14.5px] font-bold text-gray-900 sm:hidden dark:text-gray-100" data-testid="apply-stage-line">
        <span className="font-mono text-violet-700 dark:text-violet-300">Step {stage} of {STAGES.length}</span> · {STAGES[stage - 1]}
      </p>
      <div className="text-[14.5px] leading-relaxed text-gray-600 dark:text-gray-300" data-testid="apply-stage-context">
        You are applying to <Programme read={read} /> · Starting point:{' '}
        {onTrack ? (
          <span className="mt-2 flex items-center justify-between gap-2.5 rounded-xl bg-violet-50 py-1.5 pl-3 pr-1.5 text-[13.5px] font-bold text-gray-900 sm:mt-0 sm:inline-flex sm:rounded-full sm:py-[3px] dark:bg-violet-500/15 dark:text-gray-100">
            <span data-testid="apply-stage-point">{pointText}</span>
            <button type="button" aria-expanded={changing} aria-controls={changing ? listId : undefined} onClick={() => setChanging((v) => !v)} data-testid="apply-stage-change"
              className={`${LINK} inline-flex min-h-[44px] flex-none items-center border-l border-violet-200 px-2 text-[13px] sm:min-h-[32px] dark:border-violet-500/40`}>
              Change<span className="sr-only"> starting point</span>
            </button>
          </span>
        ) : <b className={STRONG} data-testid="apply-stage-point">{pointText}</b>}
        {closed && <span className="block" data-testid="apply-stage-closed"><b className={STRONG}>Applications are closed.</b> The next cohort date is not set yet.</span>}
      </div>
      {onTrack && changing && <ChangeList id={listId} track={track} onTrack={onTrack} />}
      <ol aria-label="Applying to Spin-Out Lab" className="m-0 hidden list-none grid-cols-5 gap-2.5 p-0 sm:grid" data-testid="apply-stages">
        {STAGES.map((label, i) => {
          const n = i + 1;
          const done = n < stage;
          const current = n === stage;
          return (
            <li key={label} aria-current={current ? 'step' : undefined}
              className={`flex flex-col gap-2 border-t-[3px] pt-2.5 ${done ? 'border-violet-400' : current ? 'border-violet-700 dark:border-violet-300' : 'border-gray-200 dark:border-gray-700'}`}>
              <span aria-hidden="true"
                className={`inline-flex h-[26px] w-[26px] items-center justify-center rounded-full border-[1.5px] font-mono text-[12px] font-bold ${done
                  ? 'border-violet-400 text-violet-700 dark:text-violet-300' : current
                    ? 'border-violet-700 bg-violet-700 text-white dark:border-violet-300 dark:bg-violet-300 dark:text-gray-900'
                    : 'border-gray-400 text-gray-500 dark:border-gray-500 dark:text-gray-400'}`}>
                {done ? '✓' : n}
              </span>
              <span className={`text-[13.5px] leading-snug ${current ? STRONG : done ? 'text-gray-600 dark:text-gray-300' : 'text-gray-500 dark:text-gray-400'}`}>
                {done && <span className="sr-only">Done: </span>}{label}
              </span>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

/** The strip on /register, drawn only when a sign-up is for the Lab. The starting point rides inside `next` (D6989). */
export function RegisterStageStrip({ stage, next }) {
  return <ApplyStageStrip stage={stage} read={useCohortRecord()} track={trackFromSearch(String(next || '').split('?')[1])} />;
}
