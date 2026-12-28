/**
 * D7857 (#7857, boards RCN-03 and RCN-07B) — the three sheets of a prospect's detail: Edit, Change
 * partnership state and Close. Loaded only when one is opened. Each sends one request under the version it
 * read; a refused, stale or unanswered save keeps what was typed, and a stale one offers the newer copy.
 */
import React, { useId, useState } from 'react';
import Sheet from '../../../ui/Sheet';
import { DataState } from '../../../ui/Honesty';
import { researchPartnershipProspectsApi } from '../../../lib/api/researchPartnershipProspects.js';
import { useLeaveGuard } from '../../../lib/leaveGuard.js';
import {
  LENGTHS, changedKeys, companyName, editBody, editDraft, objectiveWords, prospectTitle, rebase, stateBody, stateDraft, trackProblem,
} from './prospectsRead.js';
import { BTN, Field, INPUT, LABEL, MUTED, ObjectiveFields, OnlyYou, Option, PRIMARY, SMALL, SaveAlert, StateBadge, mayDiscard, useRead } from './prospectUi.jsx';
import { useSave } from './useSave.js';

function Foot({ form, busy, onCancel, label, busyLabel = 'Saving…', disabled = false }) {
  return (
    <div className="flex flex-wrap justify-end gap-2">
      <button type="button" className={BTN} disabled={busy} onClick={onCancel} data-testid="prospect-sheet-cancel">Cancel</button>
      <button type="submit" form={form} className={PRIMARY} disabled={disabled} aria-busy={busy || undefined} data-testid="prospect-sheet-save">{busy ? busyLabel : label}</button>
    </div>
  );
}

const PARTS = {
  prospect: { title: 'Edit prospect', keys: ['objective', 'objective_other', 'next_action', 'due_on'] },
  next: { title: 'Edit next action', keys: ['next_action', 'due_on'] },
  notes: { title: 'Edit rationale and notes', keys: ['rationale', 'notes'] },
};

export function EditSheet({ part, prospect, returnFocusTo, onClose, onSaved, onNewer }) {
  const id = useId();
  const { title, keys } = PARTS[part];
  const [base, setBase] = useState(prospect);
  const [draft, setDraft] = useState(() => editDraft(prospect));
  const [problem, setProblem] = useState(null);
  const s = useSave();
  const [vocabulary, retry] = useRead(() => researchPartnershipProspectsApi.vocabulary(), 'vocabulary', part === 'prospect');
  const dirty = changedKeys(draft, editDraft(base), keys).length > 0;
  useLeaveGuard(dirty);
  const set = (key) => (e) => { const { value } = e.target; setDraft((d) => ({ ...d, [key]: value })); setProblem(null); };
  const close = () => { if (!s.sending.current && mayDiscard(dirty)) onClose(); };
  const submit = async (e) => {
    e?.preventDefault?.();
    const stop = part === 'prospect' ? trackProblem(draft) : null;
    setProblem(stop);
    if (stop) return;
    if (!dirty) { onClose(); return; }
    const saved = await s.save(() => researchPartnershipProspectsApi.update(prospect.uid, editBody(draft, editDraft(base), keys, base.version)));
    if (saved) onSaved(saved, 'Saved.');
  };
  const takeNewer = () => {
    setDraft((d) => rebase(d, editDraft(base), s.newer));
    setBase(s.newer);
    onNewer(s.newer);
    s.clear();
  };
  const ready = part !== 'prospect' || vocabulary.status === 'ok';
  return (
    <Sheet title={title} eyebrow={prospectTitle(prospect)} onClose={close} returnFocusTo={returnFocusTo} phone="sheet" testId="prospect-edit" width={480}
      footer={<Foot form={`${id}-form`} busy={s.busy} onCancel={close} label="Save" disabled={!ready} />}>
      <form id={`${id}-form`} className="p-5" onSubmit={submit} noValidate>
        <fieldset disabled={s.busy} className="m-0 flex min-w-0 flex-col gap-4 border-0 p-0">
          <legend className="sr-only">{title}</legend>
          <SaveAlert failure={s.failure}>
            {s.newer ? <button type="button" className={BTN} onClick={takeNewer} data-testid="prospect-take-newer">Reload</button> : null}
            {s.failure?.kind === 'failed' ? <button type="submit" className={BTN}>Try again</button> : null}
          </SaveAlert>
          {base !== prospect && dirty ? <p role="status" className={`m-0 ${MUTED}`} data-testid="prospect-newer-loaded">The newer copy is loaded. The fields you typed in still hold your text; Save writes them over it.</p> : null}
          {part === 'prospect' && vocabulary.status === 'loading' ? <p role="status" className={`m-0 ${MUTED}`}>Loading the objectives…</p> : null}
          {part === 'prospect' && !['loading', 'ok'].includes(vocabulary.status) ? <DataState state="unavailable" size="block" claim="The objectives did not load." onRetry={retry} retryLabel="Try again" /> : null}
          {part === 'prospect' && ready ? <ObjectiveFields id={id} objectives={vocabulary.value.objectives} draft={draft} set={set} problem={problem} /> : null}
          {keys.includes('next_action') ? (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-[minmax(0,1fr)_160px]">
              <Field id={`${id}-next`} label="Next action"><input id={`${id}-next`} className={INPUT} maxLength={LENGTHS.next_action} value={draft.next_action} onChange={set('next_action')} data-testid="prospect-edit-next" /></Field>
              <Field id={`${id}-due`} label="Due" note={<span className={SMALL}>optional</span>}><input id={`${id}-due`} type="date" className={INPUT} value={draft.due_on} onChange={set('due_on')} data-testid="prospect-edit-due" /></Field>
            </div>
          ) : null}
          {part === 'notes' ? (
            <>
              <Field id={`${id}-why`} label="Rationale" note={<OnlyYou />}><textarea id={`${id}-why`} rows={4} className={INPUT} maxLength={LENGTHS.rationale} value={draft.rationale} onChange={set('rationale')} data-testid="prospect-edit-rationale" /></Field>
              <Field id={`${id}-notes`} label="Notes" note={<OnlyYou />}><textarea id={`${id}-notes`} rows={6} className={INPUT} maxLength={LENGTHS.notes} value={draft.notes} onChange={set('notes')} data-testid="prospect-edit-notes" /></Field>
            </>
          ) : null}
        </fieldset>
      </form>
    </Sheet>
  );
}

export function StateSheet({ prospect, returnFocusTo, onClose, onSaved, onNewer }) {
  const id = useId();
  const [base, setBase] = useState(prospect);
  const [draft, setDraft] = useState(() => stateDraft(prospect));
  const s = useSave({ stateLabel: base.partnership_state_label });
  const [vocabulary, retry] = useRead(() => researchPartnershipProspectsApi.vocabulary(), 'vocabulary');
  const was = stateDraft(base);
  const dirty = Object.keys(was).some((k) => was[k] !== draft[k]);
  useLeaveGuard(dirty);
  const set = (key) => (e) => { const { value } = e.target; setDraft((d) => ({ ...d, [key]: value })); };
  const close = () => { if (!s.sending.current && mayDiscard(dirty)) onClose(); };
  const submit = async (e) => {
    e?.preventDefault?.();
    if (!dirty) { onClose(); return; }
    const saved = await s.save(() => researchPartnershipProspectsApi.update(prospect.uid, stateBody(draft, base.version)));
    if (saved) onSaved(saved, `Partnership state saved: ${saved.partnership_state_label}.`);
  };
  const takeNewer = () => { setBase(s.newer); onNewer(s.newer); s.clear(); };
  const states = vocabulary.status === 'ok' ? vocabulary.value.partnership_states : null;
  return (
    <Sheet title="Change partnership state" eyebrow={prospectTitle(prospect)} onClose={close} returnFocusTo={returnFocusTo} phone="sheet" testId="prospect-state" width={480}
      footer={<Foot form={`${id}-form`} busy={s.busy} onCancel={close} label="Save state" disabled={!states} />}>
      <form id={`${id}-form`} className="p-5" onSubmit={submit} noValidate>
        <fieldset disabled={s.busy} className="m-0 flex min-w-0 flex-col gap-4 border-0 p-0">
          <legend className="sr-only">Change partnership state</legend>
          <SaveAlert failure={s.failure}>
            {s.newer ? <button type="button" className={BTN} onClick={takeNewer} data-testid="prospect-take-newer">Reload</button> : null}
            {s.failure?.kind === 'failed' ? <button type="submit" className={BTN}>Try again</button> : null}
          </SaveAlert>
          {base !== prospect ? <p role="status" className={`m-0 flex flex-wrap items-center gap-2 ${MUTED}`}>The newer copy reads <StateBadge value={base.partnership_state} label={base.partnership_state_label} /> Your text is kept below.</p> : null}
          <p className={`m-0 ${MUTED}`}>How far a partnership with {companyName(prospect)} has got. It is not your relationship with anyone there.</p>
          {vocabulary.status === 'loading' ? <p role="status" className={`m-0 ${MUTED}`}>Loading the states…</p> : null}
          {!states && vocabulary.status !== 'loading' ? <DataState state="unavailable" size="block" claim="The states did not load." onRetry={retry} retryLabel="Try again" /> : null}
          {states ? (
            <fieldset className="m-0 flex min-w-0 flex-col gap-2 border-0 p-0">
              <legend className={`${LABEL} mb-1 p-0`}>Partnership state</legend>
              {states.map((x) => (
                <Option key={x.key} name={`${id}-state`} value={x.key} checked={draft.partnership_state === x.key} onChange={set('partnership_state')} testId={`prospect-state-${x.key}`}>{x.label}</Option>
              ))}
            </fieldset>
          ) : null}
          {draft.partnership_state === 'publicly_reported' ? (
            <>
              <Field id={`${id}-url`} label="Link" hint="Shown as “Added by you, not checked”."><input id={`${id}-url`} type="url" inputMode="url" className={INPUT} maxLength={LENGTHS.state_basis_url} value={draft.state_basis_url} onChange={set('state_basis_url')} data-testid="prospect-state-url" /></Field>
              <Field id={`${id}-passage`} label="Passage that says so"><textarea id={`${id}-passage`} rows={3} className={INPUT} maxLength={LENGTHS.state_basis_passage} value={draft.state_basis_passage} onChange={set('state_basis_passage')} data-testid="prospect-state-passage" /></Field>
            </>
          ) : null}
          {draft.partnership_state === 'privately_confirmed' ? (
            <Field id={`${id}-note`} label="Your note: who confirmed it, and when" hint="Shown as your statement, not as a checked fact."><textarea id={`${id}-note`} rows={3} className={INPUT} maxLength={LENGTHS.state_basis_note} value={draft.state_basis_note} onChange={set('state_basis_note')} data-testid="prospect-state-note" /></Field>
          ) : null}
        </fieldset>
      </form>
    </Sheet>
  );
}

export function CloseSheet({ prospect, returnFocusTo, onClose, onSaved, onNewer }) {
  const id = useId();
  const [base, setBase] = useState(prospect);
  const s = useSave();
  const close = () => { if (!s.sending.current) onClose(); };
  const submit = async (e) => {
    e?.preventDefault?.();
    const saved = await s.save(() => researchPartnershipProspectsApi.close(prospect.uid, base.version));
    if (saved) onSaved(saved, 'Prospect closed.');
  };
  return (
    <Sheet alert title={`Close ${companyName(prospect)} · ${objectiveWords(prospect)}?`} onClose={close} returnFocusTo={returnFocusTo} phone="sheet" testId="prospect-close" width={480} describedBy={`${id}-say`}
      footer={<Foot form={`${id}-form`} busy={s.busy} onCancel={close} label="Close prospect" busyLabel="Closing…" />}>
      <form id={`${id}-form`} className="flex flex-col gap-3 p-5" onSubmit={submit}>
        <SaveAlert failure={s.failure ? { ...s.failure, message: s.newer ? 'This prospect changed in another tab, so it was not closed. Reload to see the newer copy.' : s.failure.message.replace(' What you typed is kept.', '') } : null}>
          {s.newer ? <button type="button" className={BTN} onClick={() => { setBase(s.newer); onNewer(s.newer); s.clear(); }} data-testid="prospect-take-newer">Reload</button> : null}
        </SaveAlert>
        <p id={`${id}-say`} className="m-0 text-[13.5px] leading-normal text-axal-ink dark:text-gray-100">It is kept with its rationale, notes and links, and leaves the Open list. You can reopen it.</p>
      </form>
    </Sheet>
  );
}
