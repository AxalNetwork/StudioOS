/**
 * D7857 (#7857, boards RCN-01, RCN-07B and RCN-08D) — the create sheet. Objective from the Worker's list,
 * a venture as a label, a next action with an optional date and a private rationale.
 *
 * THE WORKER'S ANSWER DECIDES. `created: true` closes the sheet; `created: false` is the prospect that
 * already existed, closed or open and unchanged, and the sheet says so and offers it. A press while a save
 * runs sends nothing. A failed or unanswered save keeps every word, and trying again makes no second
 * prospect because the store holds one per venture, company and objective.
 */
import React, { useEffect, useId, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import Sheet from '../../../ui/Sheet';
import { DataState } from '../../../ui/Honesty';
import { api } from '../../../lib/api.js';
import { researchPartnershipProspectsApi } from '../../../lib/api/researchPartnershipProspects.js';
import { useLeaveGuard } from '../../../lib/leaveGuard.js';
import { ventureOptions } from '../../account/vercelProjectsModel.js';
import {
  EMPTY_TRACK, LENGTHS, dayWords, prospectPath, saveFailure, trackBody, trackDirty, trackProblem, typedIsKept,
} from './prospectsRead.js';
import { BTN, Field, INPUT, LABEL, LINK, MUTED, ObjectiveFields, OnlyYou, PRIMARY, SaveAlert, StateBadge, mayDiscard, useRead } from './prospectUi.jsx';

export default function TrackSheet({ uid, name, returnFocusTo, onClose, onTracked }) {
  const id = useId();
  const [draft, setDraft] = useState({ ...EMPTY_TRACK });
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState(null);
  const [failure, setFailure] = useState(null);
  const [existing, setExisting] = useState(null);
  const sending = useRef(false);
  const live = useRef(true);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  const [vocabulary, retryVocabulary] = useRead(() => researchPartnershipProspectsApi.vocabulary(), 'vocabulary');
  const [ventures, retryVentures] = useRead(() => api.listProjects().then(ventureOptions), 'ventures');
  const dirty = !existing && trackDirty(draft);
  useLeaveGuard(dirty);

  const set = (key) => (e) => { const { value } = e.target; setDraft((d) => ({ ...d, [key]: value })); setProblem(null); };
  const close = () => { if (!sending.current && mayDiscard(dirty)) onClose(); };

  const run = async (work, retry) => {
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    setFailure(null);
    try {
      const answer = await work();
      if (live.current) return answer;
    } catch (err) {
      if (live.current) setFailure(saveFailure(err, { retry }));
    } finally {
      sending.current = false;
      if (live.current) setBusy(false);
    }
    return undefined;
  };
  const track = async (e) => {
    e?.preventDefault?.();
    const stop = trackProblem(draft);
    setProblem(stop);
    if (stop) { if (typeof document.getElementById === 'function') document.getElementById(`${id}-other`)?.focus?.(); return; }
    const answer = await run(() => researchPartnershipProspectsApi.create(trackBody(uid, draft)), 'Trying again makes no second prospect.');
    if (!answer) return;
    if (answer.created) onTracked(answer.prospect);
    else setExisting(answer.prospect);
  };
  const reopen = async () => {
    const answer = await run(() => researchPartnershipProspectsApi.update(existing.uid, { version: existing.version, status: 'open' }), 'Trying again is safe.');
    if (answer) setExisting({ ...answer.prospect, reopened: true });
  };

  const eyebrow = `${name} · Directory company`;
  if (existing) {
    const closed = existing.status === 'closed';
    return (
      <Sheet title="Track as partnership prospect" eyebrow={eyebrow} onClose={close} returnFocusTo={returnFocusTo} phone="sheet" testId="track-prospect" focusKey="existing" width={480}
        footer={<div className="flex flex-wrap justify-end gap-2">
          {closed ? <button type="button" className={BTN} aria-busy={busy || undefined} onClick={reopen} data-testid="prospect-existing-reopen">{busy ? 'Reopening…' : 'Reopen'}</button> : null}
          <Link className={PRIMARY} to={prospectPath(existing.uid)} data-testid="prospect-existing-open">Open the prospect →</Link>
        </div>}>
        <div className="flex flex-col gap-3 p-5" data-testid="prospect-existing">
          <p role="status" className="m-0 text-[13.5px] leading-normal text-axal-ink dark:text-gray-100">
            {closed
              ? <>You closed this prospect{existing.closed_on ? ` on ${dayWords(existing.closed_on)}` : ''}. It opens as it was. Reopen is a separate, explicit action.</>
              : existing.reopened ? <>Reopened: {name} for {existing.objective_label}.</>
                : <>You already track <b>{name}</b> for <b>{existing.objective_label}</b>. Nothing new was made.</>}
          </p>
          <span className={`flex flex-wrap items-center gap-2 ${MUTED}`}>Partnership state <StateBadge value={existing.partnership_state} label={existing.partnership_state_label} /></span>
          {typedIsKept(draft, existing) ? null : <p className={`m-0 ${MUTED}`} data-testid="prospect-existing-typed">What you typed here was not added to it.</p>}
          <SaveAlert failure={failure} />
          <p className={`m-0 ${MUTED}`}>Another objective makes a second prospect for the same company.</p>
          <button type="button" className={`${BTN} self-start`} disabled={busy} onClick={() => { setExisting(null); setFailure(null); }} data-testid="prospect-existing-back">Back to what you typed</button>
        </div>
      </Sheet>
    );
  }

  const ready = vocabulary.status === 'ok' && Array.isArray(vocabulary.value?.objectives);
  return (
    <Sheet title="Track as partnership prospect" eyebrow={eyebrow} onClose={close} returnFocusTo={returnFocusTo} phone="sheet" testId="track-prospect" focusKey="form" width={480}
      footer={<div className="flex flex-wrap justify-between gap-2">
        <button type="button" className={BTN} disabled={busy} onClick={close} data-testid="prospect-track-cancel">Cancel</button>
        <button type="submit" form={`${id}-form`} className={PRIMARY} disabled={!ready} aria-busy={busy || undefined} data-testid="prospect-track-save">{busy ? 'Tracking…' : 'Track'}</button>
      </div>}>
      <form id={`${id}-form`} className="p-5" onSubmit={track} noValidate data-testid="prospect-track-form">
        {vocabulary.status === 'loading' ? <p role="status" className={`m-0 ${MUTED}`}>Loading the objectives…</p> : null}
        {vocabulary.status !== 'loading' && !ready ? <DataState state={vocabulary.status === 'refused' ? 'refused' : 'unavailable'} size="block" claim={vocabulary.status === 'refused' ? vocabulary.message : 'The objectives did not load, so nothing can be tracked yet.'} onRetry={retryVocabulary} retryLabel="Try again" /> : null}
        {ready ? (
          <fieldset disabled={busy} className="m-0 flex min-w-0 flex-col gap-4 border-0 p-0">
            <legend className="sr-only">The prospect</legend>
            <SaveAlert failure={failure}>
              {failure?.kind === 'failed' ? <button type="submit" className={BTN} data-testid="prospect-track-retry">Try again</button> : null}
            </SaveAlert>
            <ObjectiveFields id={id} objectives={vocabulary.value.objectives} draft={draft} set={set} problem={problem} />
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <Field id={`${id}-venture`} label="For venture" hint="A label, or None. It shares nothing with that venture’s team.">
                <select id={`${id}-venture`} className={INPUT} value={draft.venture_id} onChange={set('venture_id')} data-testid="prospect-venture">
                  <option value="">None</option>
                  {(ventures.value || []).map((v) => <option key={v.id} value={String(v.id)}>{v.name}</option>)}
                </select>
                {ventures.status === 'loading' ? <span className={MUTED}>Loading your ventures…</span> : null}
                {ventures.status !== 'loading' && ventures.status !== 'ok' ? <DataState state="unavailable" claim="Your ventures did not load. None still works." onRetry={retryVentures} retryLabel="Try again" /> : null}
              </Field>
              <div className="flex flex-col gap-1">
                <span className={LABEL}>Owner</span>
                <span className="rounded-lg bg-axal-ground px-2.5 py-2 text-[13px] text-axal-ink max-lg:min-h-[44px] dark:bg-gray-800 dark:text-gray-100" data-testid="prospect-owner">You</span>
              </div>
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-[minmax(0,1fr)_160px]">
              <Field id={`${id}-next`} label="Next action">
                <input id={`${id}-next`} className={INPUT} maxLength={LENGTHS.next_action} value={draft.next_action} onChange={set('next_action')} data-testid="prospect-next" />
              </Field>
              <Field id={`${id}-due`} label="Due" note={<span className={MUTED}>optional</span>}>
                <input id={`${id}-due`} type="date" className={INPUT} value={draft.due_on} onChange={set('due_on')} data-testid="prospect-due-on" />
              </Field>
            </div>
            <Field id={`${id}-why`} label="Private rationale" note={<OnlyYou />}>
              <textarea id={`${id}-why`} rows={3} className={INPUT} maxLength={LENGTHS.rationale} value={draft.rationale} onChange={set('rationale')} data-testid="prospect-rationale" />
            </Field>
            <p className={`m-0 flex flex-wrap items-center gap-2 ${MUTED}`} data-testid="prospect-track-state">Partnership state <StateBadge value="proposed" label="Proposed" /> <span>until you change it.</span></p>
            <p className={`m-0 ${MUTED}`}><span aria-hidden="true">ⓘ </span>Nobody is contacted. This records a prospect in Research only. <Link className={LINK} to="/research/prospects">Your prospects</Link></p>
          </fieldset>
        ) : null}
      </form>
    </Sheet>
  );
}
