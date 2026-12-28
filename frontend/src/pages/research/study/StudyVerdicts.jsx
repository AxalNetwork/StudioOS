/**
 * D7736 (#7736, canvas D7703-p4 RST-27B, D, F and H) — the two pieces of a reviewer's own verdict: the form that
 * records one and the list of those already recorded. The page holds the choice, the note and the write, so a refused
 * write or a closed phone sheet loses neither.
 */
import React, { useId } from 'react';
import { CARD, FOCUS, H2, INPUT, MUTED, PRIMARY, SECONDARY, TAG, TAGS } from './StudyParts.jsx';
import { NOTE_MAX, noteLength } from './studyReviewRead.js';

const TONE = { approved: ['ok', '✓'], changes_requested: ['change', '✎'] };
const CHOICES = [['approved', 'Approved'], ['changes_requested', 'Changes requested']];
const STOP = `rounded-xl ${FOCUS}`;

/** A verdict's word, or the plain tag when there is none (or one this page does not know). */
export function VerdictTag({ verdict, children }) {
  const [tone, glyph] = TONE[verdict] ?? ['plain', null];
  return <span className={`${TAG} ${TAGS[tone]} max-w-full !whitespace-normal`}>{glyph ? <span aria-hidden="true">{glyph}</span> : null}{children}</span>;
}

const ErrorText = ({ id, children }) => <span id={id} role="alert" className="text-[12.5px] font-semibold text-red-700 dark:text-red-300" data-testid={id.replace(/^.*-(?=review-)/, '')}>{children}</span>;

/**
 * `busy` is null, `send` or `check`. `failed` is null, `failed` (the Worker does not hold it) or `unknown` (that could
 * not be settled): then the form is held as it was sent, and Check again is the only thing to press.
 */
export function VerdictForm({ choice, note, onChoice, onNote, onRecord, onCheck, onCancel, busy, errors, failed, recorded, refs }) {
  const id = useId();
  const over = noteLength(note) > NOTE_MAX;
  const held = Boolean(busy) || failed === 'unknown';
  return (
    <div className="flex flex-col gap-3" data-testid="review-form" aria-busy={busy ? 'true' : undefined}>
      <fieldset disabled={held} className="flex flex-col" aria-describedby={errors.choice ? `${id}-review-choice-error` : undefined}>
        <legend className="mb-1 text-[12.5px] font-bold text-axal-ink dark:text-gray-100">Verdict</legend>
        {CHOICES.map(([value, words], i) => (
          <label key={value} className="flex min-h-[44px] items-center gap-2.5 text-[13px] text-axal-ink sm:min-h-[36px] dark:text-gray-100">
            <input type="radio" name={`${id}-verdict`} value={value} checked={choice === value} onChange={() => onChoice(value)} ref={i === 0 ? refs.choice : undefined}
              aria-invalid={errors.choice ? 'true' : undefined} className="h-4 w-4 accent-violet-700" data-testid={`review-choice-${value}`} />
            <span aria-hidden="true">{TONE[value][1]}</span>{words}
          </label>
        ))}
        {errors.choice ? <ErrorText id={`${id}-review-choice-error`}>Choose Approved or Changes requested.</ErrorText> : null}
      </fieldset>
      <div className="flex flex-col gap-1">
        <label htmlFor={`${id}-note`} className="text-[12.5px] font-bold text-axal-ink dark:text-gray-100">Note</label>
        <textarea id={`${id}-note`} rows={4} value={note} onChange={(e) => onNote(e.target.value)} disabled={held} ref={refs.note} className={INPUT}
          aria-invalid={errors.note ? 'true' : undefined} aria-describedby={`${id}-count${errors.note ? ` ${id}-review-note-error` : ''}`} data-testid="review-note" />
        <span id={`${id}-count`} className="flex flex-wrap justify-between gap-2 text-[12.5px] text-axal-muted dark:text-gray-400">
          <span>Optional, up to {NOTE_MAX.toLocaleString('en-US')} characters</span>
          <span className={over ? 'font-bold text-red-700 dark:text-red-300' : ''} data-testid="review-note-count">{noteLength(note).toLocaleString('en-US')} / {NOTE_MAX.toLocaleString('en-US')}</span>
        </span>
        {errors.note ? <ErrorText id={`${id}-review-note-error`}>Keep the note under {NOTE_MAX.toLocaleString('en-US')} characters.</ErrorText> : null}
      </div>
      {failed ? (
        <div role="alert" className="flex flex-col items-start gap-2 rounded-lg border border-red-300 bg-red-50 px-3 py-2.5 text-[12.5px] text-red-900 dark:border-red-800 dark:bg-red-950 dark:text-red-100" data-testid={`review-${failed}`}>
          {failed === 'unknown'
            ? <span><b>It is not known whether this was recorded.</b> Your verdict and note are kept. Check before you record again.</span>
            : <span><b>Not recorded.</b> Your verdict and note are kept.</span>}
          <button type="button" ref={refs.again} className={SECONDARY} onClick={failed === 'unknown' ? onCheck : onRecord} data-testid="review-again">{failed === 'unknown' ? 'Check again' : 'Try again'}</button>
        </div>
      ) : null}
      <div className="flex flex-wrap items-center gap-3 max-lg:flex-col max-lg:items-stretch">
        {failed === 'unknown' ? null : <button type="button" ref={refs.record} className={`${PRIMARY} aria-disabled:opacity-50`} aria-disabled={busy ? 'true' : undefined} onClick={onRecord} data-testid="review-record">{busy === 'send' ? 'Recording…' : busy === 'check' ? 'Checking…' : 'Record verdict'}</button>}
        {onCancel ? <button type="button" className={SECONDARY} onClick={onCancel} data-testid="review-cancel">Cancel</button> : null}
        {recorded ? <span className="text-[12.5px] font-bold text-emerald-800 dark:text-emerald-300" data-testid="review-recorded"><span aria-hidden="true">✓ </span>Verdict recorded</span> : null}
      </div>
    </div>
  );
}

/** Every verdict the reader has recorded on this version, newest first. Nothing is drawn before the first. */
export function YourVerdicts({ rows, version }) {
  if (!rows.length) return null;
  return (
    <section className={`${CARD} ${STOP}`} tabIndex={0} aria-labelledby="your-verdicts-h" data-testid="your-verdicts">
      <div className="flex flex-wrap items-baseline justify-between gap-2"><h2 id="your-verdicts-h" className={H2}>Your verdicts</h2><span className={MUTED}>newest first</span></div>
      <ul className="flex flex-col divide-y divide-axal-hairline dark:divide-gray-700">
        {rows.map((r) => (
          <li key={r.uid} className="flex flex-col gap-1 py-2.5 text-[13px] text-axal-ink dark:text-gray-100" data-testid={`your-verdict-${r.uid}`}>
            <span className="flex flex-wrap items-center justify-between gap-2"><b>Version {version}</b><VerdictTag verdict={r.verdict}>{r.words}</VerdictTag></span>
            {r.note ? <span className="whitespace-pre-wrap break-words">“{r.note}”</span> : <span className={MUTED}>No note</span>}
            <span className={MUTED}>{r.date}{r.earlier ? ' · earlier, kept as history' : ''}</span>
          </li>
        ))}
      </ul>
      <p className={MUTED}>Recording again adds a row. Earlier verdicts stay readable here and on the owner’s side.</p>
    </section>
  );
}
