/**
 * D10629 part 5 (#10629, boards ROS-03, ROS-09 and the investor phone of ROS-06): step 1 of the investor setup, asking how the
 * member works with Axal VC. Each card's state comes from its own context of `GET /api/onboarding/setup`. Choosing one is an
 * answer, never access: a card with no licence can still be chosen, and says what is missing.
 */
import React, { useEffect, useState } from 'react';
import { onboardingSetupApi } from '../../lib/api/onboardingSetup.js';
import { chipOf, setupRows } from './setupModel.js';
import { INVESTOR_CONTEXTS, contextCard, savedTypeLabel } from './investorContextModel.js';

const TONE = {
  ok: 'border-emerald-700 bg-emerald-50 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200', warn: 'border-amber-700 bg-amber-50 text-amber-900 dark:bg-amber-950 dark:text-amber-200',
  info: 'border-sky-700 bg-sky-50 text-sky-800 dark:bg-sky-950 dark:text-sky-200', bad: 'border-red-700 bg-red-50 text-red-800 dark:bg-red-950 dark:text-red-200', muted: 'border-dotted border-gray-500 text-gray-700 dark:text-gray-200',
};
const MUTED = 'text-gray-600 dark:text-gray-300';
const Chip = ({ state }) => { const c = chipOf(state); return <span className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-bold ${TONE[c.tone]}`}><span aria-hidden="true">{c.glyph}</span>{c.word}</span>; };

export default function InvestorContext({ value, onChange }) {
  const [reads, setReads] = useState({});
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let live = true;
    setReads({});
    for (const { context } of INVESTOR_CONTEXTS) {
      Promise.resolve().then(() => onboardingSetupApi.setup({ context })).then(
        (r) => { if (live) setReads((x) => ({ ...x, [context]: { setup: r?.setup ?? null } })); },
        () => { if (live) setReads((x) => ({ ...x, [context]: { error: true } })); },
      );
    }
    return () => { live = false; };
  }, [attempt]);
  const kept = savedTypeLabel(value);
  const failed = Object.values(reads).some((r) => r.error);
  const ai = Object.values(reads).map((r) => r.setup && setupRows(r.setup).find((x) => x.key === 'ai_budget')).find(Boolean);
  return (
    <div className="grid gap-4" data-testid="investor-context">
      <fieldset className="m-0 border-0 p-0">
        <legend className="sr-only">How do you work with Axal VC?</legend>
        <div className="grid gap-3 sm:grid-cols-2">
          {INVESTOR_CONTEXTS.map((o) => {
            const read = reads[o.context], card = contextCard(o.context, read), on = value === o.value;
            return (
              <label key={o.value} className={`flex cursor-pointer flex-col gap-2 rounded-xl border p-4 text-sm text-gray-900 dark:text-gray-100 ${on ? 'border-2 border-violet-600 bg-violet-50 dark:border-violet-400 dark:bg-violet-950/40' : 'border-gray-200 bg-white dark:border-gray-700 dark:bg-gray-900'}`} data-testid={`investor-context-${o.value}`}>
                <span className="flex flex-wrap items-center justify-between gap-2"><span className="flex items-center gap-2 text-base font-bold"><input type="radio" name="investor-context" value={o.value} checked={on} onChange={() => onChange(o.value)} />{o.label}</span>{card.state ? <Chip state={card.state} /> : null}</span>
                <span>{o.line}</span>
                <span className="mt-auto border-t border-gray-200 pt-2 dark:border-gray-700"><span className="block text-xs font-bold uppercase tracking-wide text-violet-800 dark:text-violet-300">First thing you can do</span><b>{card.first}</b> <span className={MUTED}>{card.why}</span></span>
              </label>
            );
          })}
        </div>
      </fieldset>
      {kept ? <p className="text-sm text-gray-800 dark:text-gray-200" data-testid="investor-context-kept">Your saved answer is <b>{kept}</b>. It stays unless you choose one of these.</p> : null}
      {failed ? <p role="alert" className="text-sm text-gray-800 dark:text-gray-200">We couldn’t read what is open to you. You can still answer. <button type="button" className="min-h-11 font-semibold text-violet-700 underline dark:text-violet-300" onClick={() => setAttempt((n) => n + 1)}>Try again</button></p> : null}
      <dl className="grid gap-3 rounded-xl border border-gray-200 p-4 text-sm text-gray-900 sm:grid-cols-2 dark:border-gray-700 dark:text-gray-100">
        <div><dt className={`text-xs font-bold uppercase tracking-wide ${MUTED}`}>Required answers</dt><dd className="m-0">Accreditation, check size and stage, and sectors and regions come later. Exclusions, thesis and LP intent can be skipped.</dd></div>
        <div><dt className={`text-xs font-bold uppercase tracking-wide ${MUTED}`}>AI budget</dt><dd className="m-0">{ai ? <><Chip state={ai.state ?? 'not_recorded'} /> {ai.text}</> : failed ? 'Could not be read. Setup carries on.' : 'Reading…'}</dd></div>
      </dl>
    </div>
  );
}
