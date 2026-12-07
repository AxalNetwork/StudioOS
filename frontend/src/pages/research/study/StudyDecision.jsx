/** D7730: append a decision and show every recorded decision with its evidence. */
import React, { useContext, useRef, useState } from 'react';
import Sheet from '../../../ui/Sheet.jsx';
import { DataState } from '../../../ui/Honesty.jsx';
import { researchStudyQuestionsApi } from '../../../lib/api/researchStudyQuestions.js';
import { useProjectRead } from '../MyResearch.jsx';
import { shortDate } from '../researchHome.js';
import { CARD, DD, DT, H2, INPUT, MUTED, PRIMARY, SECONDARY, TEXT_BTN } from './StudyParts.jsx';
import { blankStudyLink, eligibleFindings, StudyEvidence, StudyEvidenceFields, StudyField, StudyQuestionsContext, StudySaveError } from './StudyQuestions.jsx';

const OUTCOMES = { enter: 'Enter', do_not_enter: 'Do not enter', test_further: 'Test further' };

function DecisionForm({ onSave, onClose, busy, ready, error, retry }) {
  const [outcome, setOutcome] = useState('');
  const [rationale, setRationale] = useState('');
  const [assumptions, setAssumptions] = useState('');
  const [links, setLinks] = useState([]);
  const nextId = useRef(0);
  const { findings } = useContext(StudyQuestionsContext) ?? {};
  const available = eligibleFindings(findings);
  const linksReady = links.every(({ link }) => available.some(finding => finding.uid === link.finding_uid));
  const valid = ready && !!outcome && !!rationale.trim() && linksReady;
  return (
    <Sheet title="Record a decision" sub="Adds a new entry. Earlier decisions stay in the history." onClose={busy ? undefined : onClose}>
      <form className="grid gap-4" onSubmit={e => {
        e.preventDefault();
        if (valid) onSave({ outcome, rationale: rationale.trim(), reversing_assumptions: assumptions.trim() || null,
          links: links.map(({ link }) => link) });
      }}>
        <fieldset className="flex flex-wrap gap-2">
          <legend className={DT}>Outcome</legend>
          {Object.entries(OUTCOMES).map(([value, label]) => (
            <label key={value} className={`${SECONDARY} gap-2`}>
              <input type="radio" name="decision-outcome" value={value} checked={outcome === value} onChange={() => setOutcome(value)} />{label}
            </label>
          ))}
        </fieldset>
        <StudyField label="Rationale">
          <textarea required rows={3} maxLength={4000} className={INPUT} value={rationale} onChange={e => setRationale(e.target.value)} />
        </StudyField>
        <StudyField label="Assumptions that could reverse it">
          <textarea rows={3} maxLength={4000} className={INPUT} value={assumptions} onChange={e => setAssumptions(e.target.value)} />
        </StudyField>
        <fieldset className="grid gap-2">
          <legend className={DT}>Evidence for this decision</legend>
          {links.map(({ id, link }, index) => (
            <section key={id} className={CARD} aria-label={`Evidence ${index + 1}`}>
              <StudyEvidenceFields link={link} setLink={updated => setLinks(current =>
                current.map(entry => entry.id === id ? { id, link: updated } : entry))} />
              <button type="button" className={`${TEXT_BTN} self-start`} onClick={() => setLinks(current => current.filter(entry => entry.id !== id))}>Remove link</button>
            </section>
          ))}
          <button type="button" className={`${SECONDARY} justify-self-start`} disabled={links.length >= 20}
            onClick={() => {
              const id = nextId.current++;
              setLinks(current => [...current, { id, link: blankStudyLink }]);
            }}>Add evidence</button>
        </fieldset>
        <StudySaveError error={error} retry={error?.code === 'study_changed' ? retry : undefined} />
        <div className="flex flex-wrap justify-end gap-2">
          <button className={SECONDARY} disabled={busy} type="button" onClick={onClose}>Cancel</button>
          <button className={PRIMARY} disabled={busy || !valid}>Record decision</button>
        </div>
      </form>
    </Sheet>
  );
}

export default function StudyDecision({ projectUid, studyVersion, archived, onRecorded }) {
  const [read, retry] = useProjectRead(() => researchStudyQuestionsApi.decisions(projectUid), `${projectUid}:${studyVersion}`);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState('');
  const pending = useRef(false);
  const validRead = read.value?.recorded === true && Number.isInteger(read.value.study_version) && Array.isArray(read.value.decisions);
  const ready = read.status === 'ok' && validRead;
  const rows = validRead ? read.value.decisions : [];
  const state = read.status === 'loading' ? 'loading' : ready || read.value?.recorded === false ? 'none' : 'unavailable';

  async function record(draft) {
    if (!ready || archived || pending.current) return;
    pending.current = true;
    setBusy(true);
    setError(null);
    try {
      await researchStudyQuestionsApi.recordDecision(projectUid, { ...draft, version: read.value.study_version });
      setOpen(false);
      setNotice('Decision recorded.');
      onRecorded();
    } catch (err) {
      setError(err);
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  return (
    <section className={CARD} aria-labelledby="study-decisions-h" data-testid="study-decisions">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 id="study-decisions-h" className={H2}>Decisions{rows?.length ? ` · ${rows.length}` : ''}</h3>
        {ready && !archived ? (
          <button type="button" className={PRIMARY} onClick={() => { setError(null); setOpen(true); }}>Record a decision</button>
        ) : null}
      </div>
      <span role="status" className="sr-only">{notice}</span>
      {!rows?.length ? <DataState state={state} what="Study decisions" onRetry={retry}>None</DataState> : null}
      {rows?.map((decision, index) => (
        <article key={decision.uid} className={CARD}>
          <div className="flex flex-wrap items-baseline gap-2">
            <h4 className={H2}>{OUTCOMES[decision.outcome]}</h4>
            <span className={MUTED}>{shortDate(decision.created_at)}{index === 0 ? ' · Latest' : ''}</span>
          </div>
          <dl className="grid gap-3">
            <div><dt className={DT}>Rationale</dt><dd className={`${DD} whitespace-pre-wrap break-words`}>{decision.rationale}</dd></div>
            <div>
              <dt className={DT}>Assumptions that could reverse it</dt>
              <dd className={`${DD} whitespace-pre-wrap break-words`}>{decision.reversing_assumptions || <DataState state="none">None</DataState>}</dd>
            </div>
          </dl>
          <StudyEvidence links={decision.links} />
        </article>
      ))}
      {open && !archived ? <DecisionForm onSave={record} onClose={() => setOpen(false)} busy={busy}
        ready={ready} error={error} retry={retry} /> : null}
    </section>
  );
}
