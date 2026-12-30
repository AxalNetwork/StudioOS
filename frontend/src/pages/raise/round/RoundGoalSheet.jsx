import { useRef, useState } from 'react';
import { CURRENCY_CODES } from '../../../lib/money.js';
import Sheet from '../../../ui/Sheet.jsx';
import { BTN_GHOST, EYEBROW, FIELD, MUTED } from '../useoffunds/UseOfFundsParts';
import { INK } from './RoundParts.jsx';
import { Footer, useSend } from './RoundGapSheets.jsx';
import { currencyStep, goalBody, goalForm, keyKeeper, newKey, roundBody } from './roundReviewModel.js';

/**
 * D10647 part 3 (#10647): set the funding goal, or change its terms. Saving makes the next revision; the one before is
 * kept. A venture with no active round gets one first, from the same answers, since a revision belongs to a round.
 */
const LABEL = `flex min-w-0 flex-col gap-1 text-[12.5px] font-bold ${INK}`;
const MAX_ITEMS = 30;

export function GoalSheet({ review, rounds, settings, onClose, onSaved }) {
  const { view, latest } = review;
  // What was open when the form opened. A revision saved meanwhile is refused by the Worker, never written over.
  const [opened] = useState(() => ({ revision: latest?.revision ?? 0, hasRound: !!view.round, asked: latest?.review.state === 'in_review' }));
  const [f, setF] = useState(() => goalForm(latest?.terms, { ...view.round, ...settings }));
  const [bad, setBad] = useState(null);
  const key = useRef(null), started = useRef(opened.hasRound);
  key.current ??= keyKeeper();
  const send = useSend();
  const next = opened.revision + 1;
  const put = (k, v) => { setBad(null); setF((x) => ({ ...x, [k]: v })); };
  const set = (k) => (e) => put(k, e.target.value);
  const go = () => {
    const out = goalBody(f);
    if (!out.ok) { setBad(out.field); send.setError(out.message); return; }
    send.run(async () => {
      if (!started.current) { await rounds.raiseRoundSave(roundBody(review.projectId, f, out.body)); started.current = true; }
      return review.client.save(review.projectId, { ...out.body, expected_revision: opened.revision, request_key: key.current(out.body) });
    }, (saved) => onSaved(saved.state === 'unchanged' ? `Nothing changed since r${saved.revision}, so no revision was saved.` : `r${saved.revision} is saved.${opened.revision ? ` r${opened.revision} is kept.` : ''}`));
  };
  const field = (k, label, props = {}, hint = null) => (
    <label className={LABEL}>{label}<input className={FIELD} value={f[k]} onChange={set(k)} aria-invalid={bad === k ? 'true' : undefined} data-testid={`rrv-goal-${k}`} {...props} />{hint ? <span className={`text-[12px] font-normal ${MUTED}`}>{hint}</span> : null}</label>
  );
  const row = (k, i, patch) => put(k, f[k].map((x, n) => (n === i ? { ...x, ...patch } : x)));
  const add = (k, prefix, blank) => put(k, [...f[k], { key: newKey(prefix, f[k].map((x) => x.key)), ...blank }]);
  const drop = (k, i) => put(k, f[k].filter((_, n) => n !== i));
  const more = (k, prefix, blank, word) => <button type="button" className={`${BTN_GHOST} w-fit`} onClick={() => add(k, prefix, blank)} disabled={f[k].length >= MAX_ITEMS} data-testid={`rrv-goal-add-${prefix}`}>{word}</button>;
  return (
    <Sheet title={opened.revision ? `Change the terms: r${next}` : 'Set a funding goal'} sub={opened.revision ? `Saving makes r${next}. r${opened.revision} is kept as it is.` : 'Saving makes r1, the first revision of this round.'}
      onClose={onClose} width={640} phone="full" testId="rrv-goal-sheet" footer={<Footer send={send} onClose={onClose} onGo={go} cta={`Save as r${next}`} testId="rrv-goal-save" />}>
      <div className="flex flex-col gap-4 px-5 py-4">
        {opened.hasRound ? null : field('name', 'Round name', { maxLength: 200, placeholder: 'Seed' }, 'This venture has no active round, so saving starts one.')}
        <div className="grid grid-cols-[minmax(0,1fr)_110px] gap-3">
          {field('target', 'Target', { inputMode: currencyStep(f.currency) })}
          <label className={LABEL}>Currency<select className={FIELD} value={f.currency} onChange={set('currency')} data-testid="rrv-goal-currency">{CURRENCY_CODES.map((c) => <option key={c} value={c}>{c}</option>)}</select></label>
        </div>
        <div className="grid grid-cols-3 gap-3 max-md:grid-cols-1">{field('period_start', 'Raise starts', { type: 'date' })}{field('period_end', 'Raise ends', { type: 'date' })}{field('close_on', 'Close by', { type: 'date' })}</div>
        <div className="grid grid-cols-2 gap-3 max-md:grid-cols-1">{field('price', 'Price per share', { inputMode: 'decimal' }, 'Leave it empty if it is not agreed. There is no dilution figure without it.')}
          {field('pool', 'Option pool top-up, in shares', { inputMode: 'numeric' }, '0 means none. Empty means not recorded.')}</div>
        <fieldset className="m-0 flex flex-col gap-2 border-0 p-0"><legend className={EYEBROW}>Milestones this round pays for</legend>
          {f.milestones.map((m, i) => (
            <div key={m.key} className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_150px_auto] items-end gap-2 border-t border-axal-hairline pt-2 first:border-0 max-md:grid-cols-1 dark:border-gray-800">
              <label className={LABEL}>M{i + 1}<input className={FIELD} maxLength={160} value={m.label} onChange={(e) => row('milestones', i, { label: e.target.value })} data-testid={`rrv-goal-m-${i}-label`} /></label>
              <label className={LABEL}>Evidence<input className={FIELD} maxLength={200} value={m.evidence} onChange={(e) => row('milestones', i, { evidence: e.target.value })} /></label>
              <label className={LABEL}>Due<input type="date" className={FIELD} value={m.due_on} onChange={(e) => row('milestones', i, { due_on: e.target.value })} /></label>
              <button type="button" className={BTN_GHOST} onClick={() => drop('milestones', i)} aria-label={`Remove milestone ${i + 1}`} data-testid={`rrv-goal-m-${i}-remove`}>Remove</button>
            </div>
          ))}{more('milestones', 'm', { label: '', evidence: '', due_on: '' }, 'Add a milestone')}</fieldset>
        <fieldset className="m-0 flex flex-col gap-2 border-0 p-0"><legend className={EYEBROW}>Required evidence</legend>
          {f.required_evidence.map((e, i) => (
            <div key={e.key} className="flex items-end gap-2"><label className={`${LABEL} flex-1`}><span className="sr-only">Evidence {i + 1}</span><input className={FIELD} maxLength={200} value={e.label} onChange={(x) => row('required_evidence', i, { label: x.target.value })} data-testid={`rrv-goal-e-${i}-label`} /></label>
              <button type="button" className={BTN_GHOST} onClick={() => drop('required_evidence', i)} aria-label={`Remove evidence ${i + 1}`}>Remove</button></div>
          ))}{more('required_evidence', 'e', { label: '' }, 'Add evidence')}</fieldset>
        <p className={`m-0 text-[12px] ${MUTED}`}>Nothing is sent to an investor.{opened.asked ? ` The review request for r${opened.revision} is withdrawn, because it was for the old terms.` : ''} A gap about a part you change gives up its evidence and opens again.</p>
      </div>
    </Sheet>
  );
}
