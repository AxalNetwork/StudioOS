/**
 * D4537 part 6 (#4537; canvas "Skill Library v2 Restore", D4956-p1) — Eadwyn's proposals on restoring an Axal skill:
 *
 *   SK-26  `VersionProposal`   which published version to restore. Accept opens the restore dialog on it.
 *   SK-27  `ReasonSuggestion`  words for the reason, beside the field and never in it until asked. Accept or Edit puts
 *                              them in the field; the dialog keeps Restore disabled until they are changed (Q2 A).
 *
 * Worker: `POST /api/admin/ai-agents/skills/:uid/restore/proposals`. Asking is two presses: the Worker quotes the read,
 * and it runs only with that quote. Nothing here sends a restore, and the answer is not stored. When Eadwyn cannot
 * answer, the panel says so and shows nothing in its place.
 */
import React, { useState } from 'react';
import { adminHqSkillsApi } from '../../../lib/api/adminHqSkills.js';
import { holdWords, refusalState } from '../../team/skillProposalsModel.js';
import { refusalOf } from './refusals.js';
import { proposalIsCurrent, readLine } from './restoreModel.js';

const MUTED = 'text-[12.5px] text-axal-muted dark:text-gray-400';
const BTN = 'min-h-[44px] rounded-lg border border-axal-hairline bg-white px-3 py-1.5 text-[12.5px] font-semibold text-axal-ink disabled:cursor-not-allowed disabled:opacity-60 sm:min-h-0 dark:border-gray-700 dark:bg-gray-900 dark:text-gray-200';
const CARD = 'space-y-2 rounded-lg border border-dashed border-violet-300 bg-violet-50 px-3 py-2.5 text-[12.5px] text-axal-ink dark:border-violet-800 dark:bg-violet-950/30 dark:text-gray-200';
const EYE = 'text-[11px] font-bold uppercase tracking-wide text-axal-violet dark:text-violet-300';

/** Ask, quote, run, answer. `children(answer, clear)` draws a current answer. */
function Ask({ skill, body, label, testId, stale, children }) {
  const [state, setState] = useState({ kind: 'idle' });
  const clear = () => setState({ kind: 'idle' });
  const send = async (extra, busy, done) => {
    setState({ kind: busy });
    try { setState(done(await adminHqSkillsApi.restoreProposals(skill.uid, { ...body, ...extra }))); }
    catch (e) {
      const { code, message, data } = refusalOf(e);
      setState(refusalState(code ? { refused: true, code, reason: message, estimate: data?.estimate } : null));
    }
  };
  const quote = () => send({ estimate: true }, 'quoting', (a) => ({ kind: 'quote', estimate: a.estimate }));
  const run = ({ hold_microusd, model }) => send({ quote: { hold_microusd, model } }, 'running', (a) => ({ kind: 'answer', answer: a }));

  if (state.kind === 'idle') return <button type="button" className={BTN} onClick={quote} data-testid={`${testId}-ask`}>{label}</button>;
  if (state.kind === 'quoting' || state.kind === 'running') return <p role="status" aria-busy="true" className={MUTED}>{state.kind === 'quoting' ? 'Working out what this read holds…' : 'Eadwyn is reading the versions…'}</p>;
  if (state.kind === 'quote') {
    return (
      <div className="space-y-2" data-testid={`${testId}-quote`}>
        <p className="text-[12.5px] text-axal-ink dark:text-gray-200">{state.changed ? <strong>The cost changed since you looked. </strong> : null}This read holds up to <strong className="font-mono">{holdWords(state.estimate?.hold_microusd)}</strong> of your AI tokens and settles at what it uses.</p>
        <div className="flex flex-wrap gap-2">
          <button type="button" className={BTN} onClick={() => run(state.estimate)} data-testid={`${testId}-run`}>Ask Eadwyn</button>
          <button type="button" className={BTN} onClick={clear}>Not now</button>
        </div>
      </div>
    );
  }
  if (state.kind !== 'answer') {
    return (
      <div role="status" className="space-y-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-[12.5px] text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200" data-testid={`${testId}-${state.kind}`}>
        <p>{state.kind === 'unavailable' ? <strong>Eadwyn is unavailable. </strong> : null}{state.text} Restore still works without Eadwyn.</p>
        <button type="button" className={BTN} onClick={clear}>Try again</button>
      </div>
    );
  }
  const { answer } = state;
  if (!proposalIsCurrent(answer, skill)) return <div role="status" className="space-y-2" data-testid={`${testId}-stale`}><p className="text-[12.5px] text-amber-800 dark:text-amber-300">The draft changed since this page was read, so the proposal is not shown.</p>{stale}</div>;
  const charged = answer.receipt?.charged_microusd;
  return (
    <>
      {children(answer, clear)}
      <p className={MUTED} data-testid={`${testId}-receipt`}>{readLine(answer.basis)} {Number.isFinite(charged) ? `Charged ${holdWords(charged)}.` : `Held up to ${holdWords(answer.receipt?.held_microusd)}; what it charged is not recorded yet.`}</p>
    </>
  );
}

/** SK-26 — which version to restore. */
export function VersionProposal({ skill, onAccept, onReload }) {
  return (
    <section aria-label="Eadwyn" className="space-y-3 rounded-xl border border-axal-hairline bg-white px-4 py-4 dark:border-gray-800 dark:bg-gray-900" data-testid="restore-proposal">
      <h3 className="text-[14px] font-bold text-axal-ink dark:text-gray-100">Eadwyn · which version to restore</h3>
      <p className={MUTED}>Eadwyn compares the draft with the published versions. Accept opens the restore; the reason and the button stay yours.</p>
      <Ask skill={skill} body={{ kind: 'version' }} label="Ask Eadwyn for a version…" testId="restore-proposal"
        stale={<button type="button" className={BTN} onClick={onReload}>Reload</button>}>
        {(a, clear) => (
          <div className={CARD} data-testid="restore-proposal-card">
            <p className={EYE}>Proposal · which version to restore</p>
            <p><strong className="font-mono">v{a.proposal.version}</strong> {a.proposal.why}</p>
            <div className="flex flex-wrap gap-2">
              <button type="button" className={BTN} onClick={() => onAccept(a.proposal.version)} data-testid="restore-proposal-accept">Accept · opens the restore on v{a.proposal.version}</button>
              <button type="button" className={BTN} onClick={clear}>Dismiss</button>
            </div>
          </div>
        )}
      </Ask>
    </section>
  );
}

/** SK-27 — words for the reason. `onUse(text)` puts them in the field and moves there. */
export function ReasonSuggestion({ skill, version, onUse }) {
  return (
    <section aria-label="Eadwyn’s suggestion" className="space-y-2" data-testid="restore-suggestion">
      <Ask skill={skill} body={{ kind: 'reason', from_version: version }} label="Ask Eadwyn to suggest a reason…" testId="restore-suggestion"
        stale={<p className={MUTED}>Close this and reload the skill.</p>}>
        {(a, clear) => (
          <div className={CARD} data-testid="restore-suggestion-card">
            <p className={EYE}>Eadwyn’s suggestion · from the draft and v{version}</p>
            <p>“{a.proposal.reason}”</p>
            <p className={MUTED}>Edit puts it in the field as your text. Change it before Restore enables: the reason is yours, in the audit log.</p>
            <div className="flex flex-wrap gap-2">
              <button type="button" className={BTN} onClick={() => onUse(a.proposal.reason)} data-testid="restore-suggestion-use">Edit in the field</button>
              <button type="button" className={BTN} onClick={clear}>Discard</button>
            </div>
          </div>
        )}
      </Ask>
    </section>
  );
}
