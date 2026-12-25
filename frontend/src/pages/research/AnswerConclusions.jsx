/**
 * D10614 part 3 (canvas RSC-01): the statements of one Ask answer that a changed or withdrawn source touches, and those
 * it does not. Drawn only when a source moved or could not be checked; an answer whose sources all hold shows nothing.
 */
import React from 'react';
import { Pill } from '../../ui';
import { CONCLUSION_LABELS, conclusionReason, conclusionsNotice } from './conclusionWords.js';

export default function AnswerConclusions({ answer, onAskAgain, busy = false }) {
  const notice = conclusionsNotice(answer);
  if (!notice) return null;
  const id = `ask-conclusions-${answer.uid}`;
  return (
    <section className="mt-3" aria-labelledby={`${id}-title`} data-testid={id}>
      <p className="rounded-[8px] border border-amber-200 bg-amber-50/60 px-2 py-1.5 text-[11.5px] text-gray-800 dark:border-amber-900 dark:bg-amber-950/25 dark:text-gray-200" data-testid={`${id}-notice`}>
        <span aria-hidden="true">! </span>{notice.text}
      </p>
      <h3 id={`${id}-title`} className="mt-2.5 text-[12px] font-extrabold text-axal-ink dark:text-gray-100">Conclusions in this answer</h3>
      <ol className="mt-1.5 space-y-1.5">
        {answer.conclusions.map((c, i) => {
          const label = CONCLUSION_LABELS[c.state] || CONCLUSION_LABELS.unchecked;
          return (
            <li key={`${i}-${c.text}`} data-testid={`${id}-${i}`}
              className={`flex flex-wrap items-start justify-between gap-2 rounded-[8px] border p-2 ${c.state === 'affected' ? 'border-amber-200 bg-amber-50/60 dark:border-amber-900 dark:bg-amber-950/25' : 'border-axal-hairline dark:border-gray-700'}`}>
              <div className="min-w-0 flex-1 basis-[200px]">
                <p className="break-words text-[12px] font-bold text-axal-ink dark:text-gray-100">{c.text}</p>
                <p className="mt-0.5 text-[11px] text-gray-700 dark:text-gray-300">{conclusionReason(c)}</p>
              </div>
              <Pill tone={label.tone} className="!text-[9.5px]"><span aria-hidden="true">{label.glyph}</span> {label.label}</Pill>
            </li>
          );
        })}
      </ol>
      <p className="mt-1.5 text-[10.5px] text-gray-600 dark:text-gray-400">Intact means a source it cites did not change. It is not a check that the source supports the statement. A statement with no citation is not listed.</p>
      {notice.changed ? (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <button type="button" disabled={busy} onClick={onAskAgain} data-testid={`${id}-again`}
            className="min-h-[44px] rounded-[10px] border border-axal-hairline px-3 text-[12px] font-bold text-axal-ink disabled:opacity-60 dark:border-gray-700 dark:text-gray-100 lg:min-h-0 lg:py-1.5">
            Ask again with the current source
          </button>
          <span className="text-[10.5px] text-gray-600 dark:text-gray-400">This fills in the question. Nothing runs until you press Ask.</span>
        </div>
      ) : null}
    </section>
  );
}
