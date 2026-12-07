/** D7730: the study question list, resolution and member-marked finding links. */
import React, { createContext, useContext, useEffect, useId, useRef, useState } from 'react';
import Sheet from '../../../ui/Sheet.jsx';
import { DataState } from '../../../ui/Honesty.jsx';
import { researchStudyQuestionsApi } from '../../../lib/api/researchStudyQuestions.js';
import { findingsView } from '../researchFindings.js';
import { studyQuestionsView } from '../researchProjects.js';
import { CARD, DD, DT, H2, INPUT, MUTED, PRIMARY, SECONDARY, TEXT_BTN } from './StudyParts.jsx';

export const StudyQuestionsContext = createContext(null);
const TOPICS = {
  customer_definition: 'Customer definition', demand: 'Demand', size: 'Size',
  competition: 'Competition', pricing: 'Pricing', channels: 'Channels', risks: 'Risks',
};
const STATUS = { open: 'Open', answered: 'Answered', set_aside: 'Set aside' };
const DIRECTIONS = [
  { value: 'supports', label: 'Supports', heading: 'Supporting', color: 'border-emerald-300 dark:border-emerald-800' },
  { value: 'contradicts', label: 'Contradicts', heading: 'Contradicting', color: 'border-rose-300 dark:border-rose-800' },
  { value: 'context', label: 'Context', heading: 'Context', color: 'border-axal-hairline dark:border-gray-700' },
];
const FIELDS = [
  ['text', 'Question', 1000], ['answer', 'Answer', 4000], ['gap_note', 'Gap · in your words', 2000],
  ['next_validation_action', 'Next validation action', 2000],
];

export function eligibleFindings(read) {
  return (findingsView(read).cards ?? []).filter(card => !card.proposal &&
    (card.kind !== 'interpretation' || ['accepted', 'edited'].includes(card.stateSlug)));
}

export function StudyField({ label, children }) {
  return <label className={`flex flex-col gap-1 font-semibold ${DD}`}>{label}{children}</label>;
}

export function StudySaveError({ error, retry }) {
  if (!error) return null;
  return (
    <div role="alert" className="rounded-md border border-rose-300 p-3 text-sm text-rose-800 dark:border-rose-700 dark:text-rose-200">
      {error.message || 'The change could not be saved.'}
      {retry ? <button type="button" className={TEXT_BTN} onClick={retry}>Reload from the study</button> : null}
    </div>
  );
}

export function StudyEvidenceFields({ link, setLink }) {
  const { findings, retryFindings } = useContext(StudyQuestionsContext);
  const view = findingsView(findings);
  const options = eligibleFindings(findings);
  return (
    <div className="grid gap-3">
      {view.state !== 'ok' ? (
        <DataState state={view.state === 'loading' ? 'loading' : 'unavailable'} what="Findings" onRetry={retryFindings} />
      ) : null}
      {view.state === 'ok' && !options.length ? <DataState state="none">No findings available to link.</DataState> : null}
      <StudyField label="Finding">
        <select className={INPUT} value={link.finding_uid} onChange={e => setLink({ ...link, finding_uid: e.target.value })}>
          <option value="">Choose a finding</option>
          {link.finding_uid && !options.some(card => card.uid === link.finding_uid) ?
            <option value={link.finding_uid} disabled>Finding unavailable</option> : null}
          {options.map(card => <option key={card.uid} value={card.uid}>{card.kindWord.label} · {card.text}</option>)}
        </select>
      </StudyField>
      <StudyField label="Direction">
        <select className={INPUT} value={link.direction} onChange={e => setLink({ ...link, direction: e.target.value })}>
          {DIRECTIONS.map(direction => <option key={direction.value} value={direction.value}>{direction.label}</option>)}
        </select>
      </StudyField>
      <StudyField label="Your note">
        <textarea rows={2} maxLength={2000} className={INPUT} value={link.note}
          onChange={e => setLink({ ...link, note: e.target.value })} />
      </StudyField>
    </div>
  );
}

export function StudyEvidence({ links, onRemove, busy }) {
  const { findings } = useContext(StudyQuestionsContext) ?? {};
  const cards = eligibleFindings(findings);
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      {DIRECTIONS.map(direction => {
        const rows = links.filter(link => link.direction === direction.value);
        return (
          <section key={direction.value} className={`min-w-0 space-y-2 ${direction.value === 'context' ? 'sm:col-span-2' : ''}`}>
            <h4 className={DT}>{direction.heading} · {rows.length}</h4>
            {!rows.length ? <DataState state="none">None</DataState> : null}
            {rows.map(link => {
              const card = cards.find(finding => finding.uid === link.finding_uid);
              const label = link.finding_removed ? 'Finding removed' : link.ref_removed ? 'Reference removed'
                : link.target_kind === 'reference' ? 'Attached reference' : card?.kindWord.label || 'Finding unavailable';
              return (
                <article key={link.uid} className={`space-y-2 rounded-lg border p-3 ${direction.color}`}>
                  <div className="flex flex-wrap items-baseline justify-between gap-1">
                    <strong className={DD}>{label}</strong>
                    <span className={MUTED}>Marked by you</span>
                  </div>
                  {!link.finding_removed && card ? <p className={`${DD} whitespace-pre-wrap break-words`}>{card.text}</p> : null}
                  {link.note ? <p className={`${DD} whitespace-pre-wrap break-words`}><strong>Your note</strong> {link.note}</p> : null}
                  {onRemove ? <button type="button" disabled={busy} className={TEXT_BTN} onClick={() => onRemove(link)}>Remove link</button> : null}
                </article>
              );
            })}
          </section>
        );
      })}
    </div>
  );
}

const blankQuestion = { topic: 'customer_definition', status: 'open', text: '', answer: '', gap_note: '', next_validation_action: '' };
export const blankStudyLink = { finding_uid: '', direction: 'supports', note: '' };

function QuestionForm({ question, latest, onClose, onSave, onRemove, busy, ready, error, onReload }) {
  const [draft, setDraft] = useState(() => question ? { ...blankQuestion, ...question } : blankQuestion);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [version, setVersion] = useState(question?.version);
  const newerVersion = Number.isInteger(latest?.version) && latest.version !== version;
  const set = name => e => setDraft(current => ({ ...current, [name]: e.target.value }));
  return (
    <Sheet title={question ? 'Edit question' : 'Add question'} onClose={busy ? undefined : onClose}>
      <form className="grid gap-3" onSubmit={e => {
        e.preventDefault();
        if (confirmRemove) return;
        const fields = Object.fromEntries(FIELDS.map(([key]) => [key, draft[key]?.trim() || null]));
        if (ready && !newerVersion && fields.text) onSave({ ...fields, status: draft.status, topic: draft.topic, ...(question ? { version } : {}) });
      }}>
        <div className="grid gap-3 sm:grid-cols-2">
          <StudyField label="Topic">
            <select className={INPUT} value={draft.topic} onChange={set('topic')}>
              {Object.entries(TOPICS).map(([key, label]) => <option value={key} key={key}>{label}</option>)}
            </select>
          </StudyField>
          <StudyField label="Status">
            <select className={INPUT} value={draft.status} onChange={set('status')}>
              {Object.entries(STATUS).map(([key, label]) => <option value={key} key={key}>{label}</option>)}
            </select>
          </StudyField>
        </div>
        {FIELDS.map(([key, label, max]) => (
          <StudyField key={key} label={label}>
            <textarea rows={2} maxLength={max} className={INPUT} required={key === 'text'} value={draft[key] ?? ''} onChange={set(key)} />
          </StudyField>
        ))}
        <StudySaveError error={error} retry={error?.code === 'study_changed' && !newerVersion ? onReload : undefined} />
        {newerVersion ? (
          <div role="status" className={MUTED}>
            This question changed. Your edits are still here.
            <button type="button" className={TEXT_BTN} disabled={busy || !ready}
              onClick={() => setVersion(latest.version)}>Use latest version and keep my edits</button>
          </div>
        ) : null}
        {onRemove && !confirmRemove ? (
          <button type="button" className={`${TEXT_BTN} justify-self-start`} disabled={busy || !ready}
            onClick={() => setConfirmRemove(true)}>Remove question</button>
        ) : null}
        {confirmRemove ? (
          <div className="space-y-2 rounded-md border border-rose-300 p-3 text-sm dark:border-rose-700">
            <p>Remove this question and its evidence links?</p>
            <div className="flex flex-wrap gap-2">
              <button type="button" className={SECONDARY} disabled={busy} onClick={() => setConfirmRemove(false)}>Keep question</button>
              <button type="button" className={SECONDARY} disabled={busy || !ready || newerVersion} onClick={() => onRemove(version)}>Confirm removal</button>
            </div>
          </div>
        ) : null}
        <div className="flex flex-wrap justify-end gap-2">
          <button className={SECONDARY} disabled={busy} type="button" onClick={onClose}>Cancel</button>
          <button type="submit" className={PRIMARY} disabled={busy || !ready || newerVersion || !draft.text.trim() || confirmRemove}>Save question</button>
        </div>
      </form>
    </Sheet>
  );
}

function AddEvidence({ onSave, onClose, busy, error, onReload, ready }) {
  const [link, setLink] = useState(blankStudyLink);
  const { findings } = useContext(StudyQuestionsContext) ?? {};
  return (
    <Sheet title="Add evidence" onClose={busy ? undefined : onClose}>
      <form className="grid gap-3" onSubmit={e => { e.preventDefault(); onSave(link); }}>
        <StudyEvidenceFields link={link} setLink={setLink} />
        <StudySaveError error={error} retry={error?.code === 'study_changed' ? onReload : undefined} />
        <button className={PRIMARY} disabled={busy || !ready || !eligibleFindings(findings).some(card => card.uid === link.finding_uid)}>Add link</button>
      </form>
    </Sheet>
  );
}

const evidenceCount = (question, direction) => question.links.filter(link => link.direction === direction).length;
const countsText = question => `${evidenceCount(question, 'supports')} for · ${evidenceCount(question, 'contradicts')} against`;

export default function StudyQuestions({ projectUid, hasStudy, archived }) {
  const { questions, retryQuestions } = useContext(StudyQuestionsContext) ?? {};
  const [selected, setSelected] = useState(null);
  const [editor, setEditor] = useState(null);
  const [editQuestion, setEditQuestion] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [saved, setSaved] = useState('');
  const [grabbed, setGrabbed] = useState(null);
  const writePending = useRef(false);
  const heading = useRef(null);
  const id = useId();
  const view = studyQuestionsView(questions);
  const rows = Array.isArray(questions?.value?.questions) ? questions.value.questions : [];
  const question = rows.find(row => row.uid === selected);
  const recorded = questions?.value?.recorded;
  useEffect(() => {
    if (hasStudy && recorded === false) retryQuestions?.();
  }, [hasStudy, recorded, retryQuestions]);

  async function save(action, message, select) {
    if (archived || writePending.current || questions?.status !== 'ok') return;
    writePending.current = true;
    setBusy(true);
    setError(null);
    try {
      const result = await action();
      if (select === true) setSelected(result.uid);
      if (select === false) setSelected(null);
      setEditor(null);
      setSaved(message);
      retryQuestions();
    } catch (err) {
      setError(err);
    } finally {
      writePending.current = false;
      setBusy(false);
    }
  }

  function move(from, to) {
    if (from === to || from < 0 || to < 0 || to >= rows.length) return;
    const order = rows.map(({ uid, version }) => ({ uid, version }));
    order.splice(to, 0, order.splice(from, 1)[0]);
    save(() => researchStudyQuestionsApi.reorder(projectUid, order), `Question moved to position ${to + 1} of ${rows.length}.`);
  }

  function open(uid) {
    setSelected(uid);
    setError(null);
    heading.current?.focus?.();
  }

  const openEditor = kind => {
    setError(null);
    setEditQuestion(kind === 'edit' ? question : null);
    setEditor(kind);
  };
  const canWrite = hasStudy && !archived && !busy && questions?.status === 'ok' && recorded === true && view.state !== 'unavailable';
  const showDetail = question && view.state === 'value';
  return (
    <section className={CARD} id="study-questions" aria-labelledby={id} data-testid="study-questions">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <h3 ref={heading} id={id} tabIndex={-1} className={H2}>Questions</h3>
        {!showDetail && canWrite ? <button type="button" className={PRIMARY} onClick={() => openEditor('new')}>Add question</button> : null}
      </div>
      <span role="status" className="sr-only">{saved}</span>
      {view.state !== 'value' ? <DataState state={view.state} what="Study questions" onRetry={retryQuestions}>None</DataState> : null}
      {!editor ? <StudySaveError error={error} retry={error?.code === 'study_changed' ? retryQuestions : undefined} /> : null}
      {view.state === 'value' && !showDetail ? (
        <ol className="divide-y divide-axal-hairline dark:divide-gray-700">
          {rows.map((row, i) => (
            <li key={row.uid} className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] gap-2 py-3 sm:grid-cols-[115px_minmax(0,1fr)_130px_auto]"
              onDragOver={canWrite && grabbed != null ? e => e.preventDefault() : undefined}
              onDrop={canWrite && grabbed != null ? e => { e.preventDefault(); move(grabbed, i); setGrabbed(null); } : undefined}>
              <span className={DT}>{TOPICS[row.topic]}</span>
              <button type="button" className={`${TEXT_BTN} col-span-2 row-start-2 justify-start break-words text-left sm:col-span-1 sm:row-auto`} onClick={() => open(row.uid)}>{row.text}</button>
              <div className="text-right sm:text-left"><strong className={DD}>{STATUS[row.status]}</strong><p className={MUTED}>{countsText(row)}</p></div>
              {canWrite ? (
                <div className="col-span-2 flex gap-1 sm:col-span-1">
                  <button type="button" className={SECONDARY} draggable onDragStart={e => {
                    e.dataTransfer.setData('text/plain', String(i));
                    setGrabbed(i);
                  }} onDragEnd={() => setGrabbed(null)} onKeyDown={e => {
                    if (!['ArrowUp', 'ArrowDown'].includes(e.key)) return;
                    e.preventDefault();
                    move(i, i + (e.key === 'ArrowUp' ? -1 : 1));
                  }} aria-label={`Reorder question ${i + 1}. Use arrow keys.`}>⋮⋮</button>
                  <button type="button" className={SECONDARY} disabled={i === 0} onClick={() => move(i, i - 1)} aria-label={`Move question ${i + 1} up`}>↑</button>
                  <button type="button" className={SECONDARY} disabled={i === rows.length - 1} onClick={() => move(i, i + 1)} aria-label={`Move question ${i + 1} down`}>↓</button>
                </div>
              ) : null}
            </li>
          ))}
        </ol>
      ) : null}
      {showDetail ? (
        <>
          <button type="button" className={`${TEXT_BTN} self-start`} onClick={() => open(null)}>← All questions</button>
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="min-w-0 break-words">
              <h4 className={H2}>{question.text}</h4>
              <p className={MUTED}>{TOPICS[question.topic]} · {STATUS[question.status]} · {countsText(question)}</p>
            </div>
            {canWrite ? <div className="flex flex-wrap gap-2">
              <button type="button" className={PRIMARY} onClick={() => openEditor('link')}>Add evidence</button>
              <button type="button" className={SECONDARY} onClick={() => openEditor('edit')}>Edit</button>
            </div> : null}
          </div>
          <StudyEvidence links={question.links} busy={busy}
            onRemove={canWrite ? link => save(() => researchStudyQuestionsApi.removeLink(projectUid, question.uid, link.uid, question.version), 'Evidence link removed.') : undefined} />
          <dl className="grid gap-3 sm:grid-cols-2">
            {FIELDS.slice(1).map(([key, label]) => (
              <div key={key}><dt className={DT}>{label}</dt><dd className={`${DD} whitespace-pre-wrap break-words`}>{question[key] || <DataState state="none">None</DataState>}</dd></div>
            ))}
          </dl>
        </>
      ) : null}
      {!archived && (editor === 'new' || (editor === 'edit' && editQuestion)) ? (
        <QuestionForm question={editQuestion} latest={editor === 'edit' ? question : null} onClose={() => setEditor(null)} busy={busy} ready={canWrite && (editor === 'new' || !!question)}
          onRemove={editor === 'edit' ? version => save(() => researchStudyQuestionsApi.remove(projectUid, editQuestion.uid, version), 'Question removed.', false) : undefined}
          error={error} onReload={retryQuestions} onSave={body => editor === 'new'
            ? save(() => researchStudyQuestionsApi.create(projectUid, body), 'Question added.', true)
            : save(() => researchStudyQuestionsApi.update(projectUid, editQuestion.uid, body), 'Question saved.')} />
      ) : null}
      {!archived && editor === 'link' && question ? (
        <AddEvidence onClose={() => setEditor(null)} busy={busy} error={error} onReload={retryQuestions} ready={canWrite}
          onSave={link => save(() => researchStudyQuestionsApi.addLink(projectUid, question.uid, { ...link, version: question.version }), 'Evidence linked.')} />
      ) : null}
    </section>
  );
}
