import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useLocation, useSearchParams } from 'react-router-dom';
import useKeyedRead from '../../../hooks/useKeyedRead.js';
import { newOperationKey } from '../../investor/dealflow/draftPreparationModel.js';
import { BRIEF, TERMS, WARNING_TEXT, PREPARATION_STATES, PUBLICATION_STATES, changesFrom,
  failureText, fieldError, formAfterSave, issuerKey, labelOf, needsOutcomeRetry } from './preparationModel.js';
import { dealPreparations, readDraft, readPrivate } from './preparationReads.js';
import { Breadcrumb, button, heading, LeaveNotice, link, panel, primary, quiet, ReadState, useDraftLeaveGuard, warning } from './preparationUi.jsx';
import { DraftFields, EvidenceSection, HistorySection, PartiesSection } from './PreparationSections.jsx';
import { AudienceSection, PreviewSection, ReviewSection } from './ReleaseSections.jsx';
import { PackageSection, ReadinessPanel } from './PackageReadiness.jsx';
import useDraftFlight from './useDraftFlight.js';

const AUTOSAVE_MS = 750;
const sections = {
  brief: 'Brief', terms: 'Terms', evidence: 'Evidence & documents', parties: 'Parties & authority',
  audience: 'Audience', review: 'Review & publish', history: 'History', preview: 'Investor preview',
};

export default function PreparationEditor({ uid, actor }) {
  const read = useKeyedRead(uid, () => readPrivate(() => readDraft(uid)));
  if (read.data?.kind !== 'ready' || read.refreshError) {
    return <><Breadcrumb>Private preparation</Breadcrumb><div className="mt-4"><ReadState name="the preparation" read={read} /></div></>;
  }
  return <Editor uid={uid} initial={read.data.value} actor={actor} />;
}

function Editor({ uid, initial, actor }) {
  const { pathname } = useLocation();
  const [params] = useSearchParams();
  const requested = params.get('section');
  const section = Object.hasOwn(sections, requested) ? requested : 'brief';
  const [detail, setDetail] = useState(initial);
  const [form, setForm] = useState(initial.preparation.content);
  const [problem, setProblem] = useState(null);
  const [reloadError, setReloadError] = useState(null);
  const [pause, setPause] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const pending = useRef(null);
  const { busy, run } = useDraftFlight();
  const baseline = detail.preparation.content;
  const changes = changesFrom(form, baseline);
  const dirty = Object.keys(changes).length > 0;
  const conflict = problem?.code === 'revision_conflict';
  const denied = problem?.status === 401 || problem?.status === 403;
  const frozen = problem?.status === 423 || ['issuer_reconciliation_required', 'preparation_not_editable'].includes(problem?.code);
  const writable = detail.capabilities.includes('edit') && detail.issuer.drift === 'same'
    && ['draft', 'changes_requested'].includes(detail.preparation.preparation_state) && !frozen && !denied;
  useDraftLeaveGuard(!denied && (dirty || busy || !!pending.current), pathname, () => setLeaving(true));
  const editingSection = ['brief', 'terms', 'evidence', 'parties', 'audience'].includes(section);

  const save = useCallback(() => {
    if (!writable || conflict) return;
    void run(async (isCurrent) => {
      const patch = changesFrom(form, baseline);
      if (!pending.current && !Object.keys(patch).length) return;
      const operation = pending.current || {
        form, args: { expectedRevision: detail.revision, operationKey: newOperationKey(), changes: patch },
      };
      pending.current = operation;
      setProblem(null);
      try {
        const result = await dealPreparations.save(uid, operation.args);
        if (!isCurrent()) return;
        if (result?.preparation_uid !== uid || !Number.isSafeInteger(result.revision) || result.revision < operation.args.expectedRevision
          || !Number.isSafeInteger(result.revision_no)) throw new Error('Invalid save acknowledgment');
        const saved = operation.args.changes;
        pending.current = null;
        setDetail((current) => ({
          ...current, revision: result.revision, revision_no: result.revision_no, saved_at: result.saved_at,
          warnings: result.revision === current.revision ? current.warnings : null,
          preparation: { ...current.preparation, content: { ...current.preparation.content, ...saved } },
        }));
        setForm((current) => formAfterSave(current, operation.form, saved));
        setPause(false);
      } catch (failure) {
        if (!isCurrent()) return;
        if (!needsOutcomeRetry(failure)) pending.current = null;
        setProblem(failure);
      }
    });
  }, [uid, form, baseline, detail.revision, writable, conflict, run]);

  useEffect(() => {
    if (!editingSection || !dirty || !writable || busy || problem || pause) return undefined;
    const timer = setTimeout(save, AUTOSAVE_MS);
    return () => clearTimeout(timer);
  }, [editingSection, dirty, writable, busy, problem, pause, save]);

  function recover(reapply) {
    const carry = changesFrom(form, baseline);
    void run(async (isCurrent) => {
      setReloadError(null);
      try {
        const latest = await readDraft(uid);
        if (!isCurrent()) return;
        if (issuerKey(latest.issuer) !== issuerKey(detail.issuer) || latest.issuer.drift !== 'same'
            || latest.revision <= detail.revision || latest.revision < Number(problem?.data?.current?.revision ?? 0)) {
          setReloadError('The latest revision belongs to a different issuer or could not be confirmed. Your edits are kept here.');
          return;
        }
        pending.current = null;
        setDetail(latest);
        setForm({ ...latest.preparation.content, ...(reapply ? carry : {}) });
        setProblem(null);
        setPause(reapply);
      } catch (failure) {
        if (!isCurrent()) return;
        if (failure.status === 403 || failure.status === 401) setProblem(failure);
        else setReloadError('The latest revision could not be read. Your edits are kept here.');
      }
    });
  }

  // After a release action the preparation's state and lock moved on the server: read it again. Local edits are kept
  // (the action is offered only with nothing unsaved), and a read that fails leaves the screen as it was.
  function refresh() {
    void run(async (isCurrent) => {
      try {
        const latest = await readDraft(uid);
        if (!isCurrent() || issuerKey(latest.issuer) !== issuerKey(detail.issuer)) return;
        setDetail(latest);
        setForm((current) => (Object.keys(changesFrom(current, baseline)).length ? current : latest.preparation.content));
      } catch { /* the review record shows the outcome; the header refreshes on the next read */ }
    });
  }

  function setValue(key, value) {
    setForm((previous) => ({ ...previous, [key]: value }));
    if (problem?.code === 'invalid_fields') setProblem(null);
  }

  function discard() {
    // A lost acknowledgment still has an operation to reconcile.
    if (pending.current || busy) return;
    setForm(baseline);
    setProblem(null);
    setLeaving(false);
    setPause(false);
  }

  if (denied) return <><Breadcrumb>Private preparation</Breadcrumb><div className="mt-4"><ReadState name="the preparation" read={{ status: 'ready', data: { kind: 'refused' } }} /></div></>;

  const prep = detail.preparation;
  const evidence = Array.isArray(form.evidence_refs) ? form.evidence_refs : [];
  const errors = problem?.code === 'invalid_fields' ? problem.data?.fields || {} : {};
  const errorFields = Object.keys(errors);
  const title = detail.issuer.project_name || `Project #${detail.issuer.project_id}`;
  const tabHref = (key) => {
    const search = new URLSearchParams(params);
    search.delete('before');
    if (key === 'brief') search.delete('section');
    else search.set('section', key);
    return { pathname, search: search.toString() };
  };
  // Preview does not render the authoring form or content.
  const sectionBody = section === 'brief' ? <DraftFields title="Brief" definitions={BRIEF} values={form} setValue={setValue} errors={errors} disabled={!writable || (busy && conflict)} />
    : section === 'terms' ? <DraftFields title="Terms" definitions={TERMS} values={form} setValue={setValue} errors={errors} disabled={!writable || (busy && conflict)} />
      : section === 'evidence' ? <div className="space-y-4">
        <EvidenceSection entries={evidence} setValue={setValue} error={errors.evidence_refs} disabled={!writable || (busy && conflict)} />
        <PackageSection uid={uid} items={form.package_items} setValue={setValue} error={errors.package_items} disabled={!writable || (busy && conflict)} />
        <ReadinessPanel uid={uid} revision={detail.revision} />
      </div>
        : section === 'parties' ? <PartiesSection issuer={detail.issuer} lead={detail.lead} leadId={form.lead_partner_id} setValue={setValue}
          error={errors.lead_partner_id} disabled={!writable || (busy && conflict)} />
          : section === 'history' ? <HistorySection uid={uid} />
            : section === 'audience' ? <div className="space-y-4">
              <AudienceSection content={form} baseline={baseline} setValue={setValue} error={errors.audience_manifest} disabled={!writable || (busy && conflict)} />
              <ReadinessPanel uid={uid} revision={detail.revision} />
            </div>
              : section === 'review' ? <ReviewSection uid={uid} detail={detail} actor={actor} dirty={dirty || !!pending.current} onChanged={refresh} />
                : <PreviewSection uid={uid} revision={detail.revision} />;
  const showSave = section !== 'preview' && writable && !conflict;

  return (
    <>
      <Breadcrumb>Private preparation</Breadcrumb>
      <header className="mt-3 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h1 className="text-2xl font-bold tracking-tight">{title}</h1>
            <p className={quiet}>Private revision {detail.revision_no ?? 'unavailable'} · {PREPARATION_STATES[prep.preparation_state] || 'State unavailable'}</p>
          </div>
          {showSave && <button type="button" className={primary} disabled={busy || (!dirty && !pending.current)} onClick={save}>
            {busy ? 'Saving…' : pending.current ? 'Check save outcome' : 'Save changes'}
          </button>}
        </div>
        <dl className={panel + ' grid gap-3 sm:grid-cols-3'}>
          <div><dt className={quiet}>Issuer · legal party</dt><dd className="font-semibold">{detail.issuer.company_name || `Company #${detail.issuer.company_id}`}</dd></div>
          <div><dt className={quiet}>Project scope</dt><dd className="font-semibold">{title}</dd></div>
          <div><dt className={quiet}>Publication</dt><dd className="font-semibold">{PUBLICATION_STATES[prep.publication_state] || 'Unavailable'}</dd>
            {prep.publication_state === 'published' && prep.deal_id && <Link to={`/deals/${prep.deal_id}`} className={link}>Open published deal</Link>}
          </div>
        </dl>
        <p className={quiet}>Acting as {actor.name || `Admin #${actor.id}`} · current deployment</p>
        <p className={quiet} role="status">{busy ? 'Saving or checking the revision…' : problem ? 'Save failed' : dirty ? 'Unsaved changes' : detail.saved_at ? `Saved · ${detail.saved_at} UTC` : 'Saved time unavailable'}</p>
      </header>
      <nav aria-label="Deal sections" className="my-4 flex flex-wrap gap-x-4 border-y border-gray-200 dark:border-gray-800">
        {Object.entries(sections).map(([key, name]) => <Link key={key} to={tabHref(key)} aria-current={key === section ? 'page' : undefined}
          className={link + ' inline-flex min-h-11 items-center ' + (key === section ? 'underline' : '')}>{name}</Link>)}
      </nav>
      <div className="mb-4 space-y-3">
        <LeaveNotice open={leaving} busy={busy} pending={!!pending.current} onDiscard={discard} onStay={() => setLeaving(false)} />
        {detail.issuer.drift !== 'same' && <p className={warning} role="alert">The project’s linked issuer changed or is unavailable. Reconcile it before editing.</p>}
        {!writable && detail.issuer.drift === 'same' && <p className={quiet}>This revision is read-only in your current session.</p>}
        {problem && section !== 'preview' && <section className={warning} aria-label="Save recovery">
          <p role="alert">{failureText(problem)}</p>
          {errorFields.length > 0 && <ul className="mt-1 list-disc pl-5">{errorFields.map((key) => <li key={key}>{labelOf(key)} · {fieldError(errors[key])}</li>)}</ul>}
          {conflict && <>
            {Number.isSafeInteger(problem.data?.current?.revision_no) && <p>Latest reported revision {problem.data.current.revision_no}.</p>}
            <div className="mt-2 flex flex-wrap gap-2">
              <button type="button" className={button} disabled={busy} onClick={() => recover(false)}>Discard edits and load latest</button>
              <button type="button" className={button} disabled={busy} onClick={() => recover(true)}>Reapply edits to latest</button>
            </div>
          </>}
          {reloadError && <p className="mt-2" role="alert">{reloadError}</p>}
        </section>}
        {pause && <p className={quiet} role="status">Your edits are applied locally. Review them and choose Save changes.</p>}
      </div>
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_16rem]">
        {sectionBody}
        {editingSection && (
          <aside className={panel + ' self-start'} aria-label="Readiness">
            <h2 className={heading}>Before review</h2>
            {detail.warnings?.length ? <ul className={quiet + ' mt-2 list-disc space-y-1 pl-4'}>
              {detail.warnings.map((code) => <li key={code}>{WARNING_TEXT[code] || 'The saved draft still needs review.'}</li>)}
            </ul> : <p className={quiet + ' mt-2'}>{Array.isArray(detail.warnings) ? 'No draft warnings were returned.' : 'Reopen this saved revision to refresh its warnings.'}</p>}
          </aside>
        )}
      </div>
    </>
  );
}
