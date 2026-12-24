import React, { useEffect, useId, useRef, useState } from 'react';
import { hqAcceptedWorkApi } from '../../lib/api/hqAcceptedWork.js';
import { reportError } from '../../lib/log';
import { StateChip } from '../../ui';
import { utcDay } from './acceptedWorkModel.js';
import { ANSWERS, byLine, nameOf, wordOf } from './followUpsModel.js';

/**
 * D10615 part 5 (#10615): one follow-up answer, as a tag and as the control that records it (HQA-12, HQA-13, HQA-15).
 * Choosing never saves. Save stays in the tab order and says why it is not ready. A save that failed keeps the choice.
 */
const TONES = {
  yes: 'border-emerald-300 bg-emerald-50 text-emerald-800 dark:border-emerald-500/50 dark:bg-emerald-500/10 dark:text-emerald-300',
  no: 'border-gray-900 bg-gray-50 text-gray-900 dark:border-gray-100 dark:bg-gray-800 dark:text-gray-100',
  unknown: 'border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-500/50 dark:bg-amber-500/10 dark:text-amber-300',
};
export function AnswerTag({ latest }) {
  if (!latest) return <StateChip kind="not_recorded" />;
  const [key, word, glyph] = ANSWERS.find(([k]) => k === latest.answer);
  return <span className={`inline-flex items-center gap-1 whitespace-nowrap rounded-full border px-2 py-px text-[11px] font-bold leading-[1.6] ${TONES[key]}`}><span aria-hidden="true">{glyph}</span>{word}</span>;
}

export const BUTTON = 'inline-flex min-h-[44px] items-center justify-center rounded-lg border border-axal-hairline bg-white px-3 text-[12.5px] font-semibold text-axal-ink hover:bg-axal-ground focus-visible:outline focus-visible:outline-2 focus-visible:outline-axal-violet dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100 dark:hover:bg-gray-800 lg:min-h-[36px]';
const SAVE = 'inline-flex min-h-[44px] items-center justify-center rounded-lg px-3 text-[12.5px] font-bold focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-axal-violet lg:min-h-[36px]';

/**
 * `onSaved(id, latest, words)` once an answer stands: the one just recorded, or the same one someone else recorded
 * first. `folded` starts as a Change answer button, for a row that already has its yes or no.
 */
export default function FollowUpAnswer({ account, canRecord, folded = false, nextSnapshot, onSaved }) {
  const name = nameOf(account);
  const now = account.latest?.answer ?? null;
  const [open, setOpen] = useState(!folded);
  const [pick, setPick] = useState(folded ? now : null);
  const [state, setState] = useState({ kind: 'idle' });
  const why = useId();
  const group = useId();
  const change = useRef(null);
  const field = useRef(null);
  const focus = useRef(null);
  useEffect(() => {
    if (focus.current === 'change') change.current?.focus();
    if (focus.current === 'field') (field.current?.querySelector('input:checked') ?? field.current?.querySelector('input'))?.focus();
    focus.current = null;
  }, [open]);

  if (!canRecord) return <p className="text-[12px] text-axal-muted dark:text-gray-400">You are in a support session, so nothing can be recorded. End the session and answer from your own account.</p>;
  if (!open) return <button ref={change} type="button" className={BUTTON} aria-label={`Change answer for ${name}`} onClick={() => { setPick(now); setState({ kind: 'idle' }); focus.current = 'field'; setOpen(true); }}>Change answer</button>;

  const saving = state.kind === 'saving';
  const ready = pick !== null && pick !== now;
  const failed = state.kind === 'failed';
  const save = async () => {
    if (!ready || saving) return;
    setState({ kind: 'saving' });
    try {
      const { recorded } = await hqAcceptedWorkApi.recordFollowUp({ account_user_id: account.id, answer: pick });
      let latest = { answer: pick, recorded_at: new Date().toISOString(), by: null, by_you: true };
      let words = `${wordOf(pick)} recorded for ${name}. It counts from the next snapshot, ${utcDay(nextSnapshot)}.`;
      if (!recorded) {
        // Someone gave the same answer first. Their record is the one that stands; read it back to say whose it is.
        latest = await hqAcceptedWorkApi.followUp(account.id).then((d) => d.account.latest, () => ({ ...latest, by_you: false }));
        words = `${wordOf(pick)} was already recorded for ${name}${latest.by || latest.by_you ? ` by ${byLine(latest)}` : ''}. Your answer was the same, so nothing was added.`;
      }
      setState({ kind: 'idle' });
      focus.current = 'change';
      setOpen(false);
      onSaved(account.id, latest, words);
    } catch (e) {
      reportError('FollowUpAnswer:save', e);
      setState({ kind: 'failed', reason: e?.data?.message || '' });
    }
  };
  return (
    <div className="space-y-1.5">
      <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center">
        <fieldset ref={field} className="grid grid-cols-3 gap-1.5 sm:flex">
          <legend className="sr-only">Did {name} come back?</legend>
          {ANSWERS.map(([key, word]) => (
            <label key={key} className={`inline-flex min-h-[44px] cursor-pointer items-center justify-center gap-1.5 rounded-lg border px-2.5 text-[12.5px] font-semibold focus-within:outline focus-within:outline-2 focus-within:outline-axal-violet lg:min-h-[36px] ${pick === key
              ? 'border-axal-violet bg-violet-50 text-axal-violet-deep dark:bg-violet-500/15 dark:text-violet-200'
              : 'border-axal-hairline bg-white text-axal-ink dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100'}`}>
              <input type="radio" name={group} value={key} checked={pick === key} onChange={() => setPick(key)} className="accent-violet-700 focus:outline-none dark:accent-violet-400" />{word}
            </label>
          ))}
        </fieldset>
        <button type="button" onClick={save} aria-disabled={ready && !saving ? undefined : 'true'} aria-describedby={ready ? undefined : why} aria-label={`${failed ? 'Save again' : 'Save'}: the answer for ${name}`}
          className={`${SAVE} ${ready ? 'bg-axal-violet text-white hover:bg-axal-violet-deep dark:hover:bg-axal-violet-deep' : 'border border-dashed border-gray-400 bg-axal-ground text-axal-muted dark:border-gray-600 dark:bg-gray-800 dark:text-gray-400'}`}>
          {saving ? 'Saving…' : failed ? 'Save again' : 'Save'}
        </button>
      </div>
      {!ready && <p id={why} className="sr-only">{pick === null ? 'Choose an answer first.' : `${wordOf(now)} is already the answer. Choose a different one to save a change.`}</p>}
      {failed && <p role="alert" className="text-[12px] text-red-700 dark:text-red-400"><b>{wordOf(pick)} was not recorded.</b> {state.reason || 'Your choice is kept. Saving again cannot record it twice.'}</p>}
    </div>
  );
}
