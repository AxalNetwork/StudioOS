// D5460-p2 (#5460, ADP-05) — the reviewed release in the preparation editor: Review & publish, Investor preview and
// Audience, drawn from the approved canvas (ADPW06–ADPW12) against the Worker routes of D5458-p3 (#5458). D10167 (#10167):
// the Audience tab edits the working revision's audience from the investor picker.
// Every action names the exact revision or release it acts on and carries an operation key; an answer that does not
// say what happened keeps that key and offers "Check the outcome", which resends it, so a late success never acts
// twice. Nothing here notifies anyone: notices are a separate step the server records per recipient.
import React, { useEffect, useId, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import useKeyedRead from '../../../hooks/useKeyedRead.js';
import { newOperationKey } from '../../investor/dealflow/draftPreparationModel.js';
import { audienceValue, fieldError, labelOf } from './preparationModel.js';
import { dealPreparations, readPrivate } from './preparationReads.js';
import PagedPicker from './PagedPicker.jsx';
import { button, control, heading, link, panel, primary, quiet, ReadState, warning } from './preparationUi.jsx';
import {
  DELIVERY_STATES, PREVIEW_AUDIENCES, RELEASE_AUDIENCE_TEXT, RELEASE_STATES, REVIEW_ACTIONS,
  deliveryCounts, outcomeUnknown, releaseActions, releaseFailureText, releasePointers,
} from './releaseModel.js';

const danger = 'inline-flex min-h-11 items-center justify-center rounded-md bg-red-800 px-3 py-2 text-sm font-semibold text-white hover:bg-red-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-red-700 disabled:opacity-50 dark:bg-red-300 dark:text-gray-950 dark:hover:bg-red-200';
const REASON_MAX = 2000;
const NEEDS_REASON = new Set(['request_changes', 'reopen', 'withdraw', 'archive']);
const audienceText = (value) => RELEASE_AUDIENCE_TEXT[value] || (value ? 'Unrecognised audience' : 'No audience recorded');
const who = (row) => row?.actor_name || (row?.actor_user_id != null ? `Admin #${row.actor_user_id}` : 'Unknown admin');

/** The release record: the revision list (for the pointers) and the review, release and delivery history. */
function useReleaseRecord(uid, revision, tick) {
  return useKeyedRead(JSON.stringify([uid, revision, tick]), () => readPrivate(async () => {
    const [revisions, record] = await Promise.all([dealPreparations.revisions(uid, { limit: 25 }), dealPreparations.reviews(uid)]);
    if (!Array.isArray(revisions?.items) || !Array.isArray(record?.reviews) || !Array.isArray(record?.releases)) {
      throw new Error('Invalid release record');
    }
    return { pointers: releasePointers(revisions.items), record };
  }));
}

/** What the confirmation says for each action: the consequence, in the canvas's words. */
function Consequences({ action, revisionNo, live }) {
  if (action === 'submit') return <p>Investors still see {live ? `published revision ${live.revision_no}` : 'nothing'}. Submitting shares nothing and notifies no investor.</p>;
  if (action === 'approve') return <p>Approval covers exactly revision {revisionNo}. Any later edit, a changed package or audience, or the project moving to another company clears it. Approving does not publish.</p>;
  if (action === 'request_changes') return <p>Revision {revisionNo} stays private. Your reason is internal and never shown to investors.</p>;
  if (action === 'reopen') return <p>Revision {revisionNo} goes back to draft. Any approval it held stays in History and no longer applies; it needs a new review before it can be published.</p>;
  if (action === 'publish') return <p>Publishing makes revision {revisionNo} visible to its approved audience{live ? ` in place of revision ${live.revision_no}, which stays in History` : ''}. It is not an investment decision, a signature, a commitment or a payment, and it sends no notice. The investors it names are invited to the deal. An investor it leaves out loses an unanswered invitation from an earlier release.</p>;
  if (action === 'withdraw') return (
    <div className="grid gap-3 sm:grid-cols-2">
      <div><p className="font-semibold">Stops</p><ul className="list-disc pl-5"><li>Investors in the audience can no longer open revision {revisionNo}</li><li>No new commitments on it</li></ul></div>
      <div><p className="font-semibold">Stays</p><ul className="list-disc pl-5"><li>Commitments and their signed paper</li><li>Bank evidence and transfers</li><li>Every revision and review, in History</li></ul></div>
      <p className="sm:col-span-2">Withdrawing does not refund anyone or cancel signed paper. Those follow their own processes.</p>
    </div>
  );
  return <p>Archiving ends revision {revisionNo}’s release for good. Commitments, signed paper and History stay.</p>;
}

/** One release action from open to answered: a confirmation, then the request, then its outcome. */
function ActionConfirm({ uid, open, detail, actor, pointers, record, onClose, onDone }) {
  const titleId = useId();
  const reasonId = useId();
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState(null);
  const operation = useRef(null);
  const titleRef = useRef(null);
  useEffect(() => { titleRef.current?.focus?.(); }, []);

  const live = record.releases.find((row) => row.state === 'published') || null;
  const revision = open.key === 'submit' ? { revision_no: detail.revision_no }
    : open.key === 'publish' ? pointers.approved
      : open.key === 'withdraw' || open.key === 'archive' ? live : pointers.submitted;
  const approval = open.key === 'publish'
    ? record.reviews.find((row) => row.action === 'approve' && row.revision_uid === pointers.approved?.uid) : null;
  const needsReason = NEEDS_REASON.has(open.key);
  const trimmed = reason.trim();
  const reasonOk = !needsReason || (trimmed.length > 0 && trimmed.length <= REASON_MAX);
  const title = open.key === 'withdraw' ? `Withdraw published revision ${revision?.revision_no}?`
    : open.key === 'archive' ? `Archive published revision ${revision?.revision_no}?`
      : `${open.label.replace(/…$/, '')}?`;

  async function send() {
    if (busy) return;
    // The first send fixes the request; a retry after an unknown outcome resends exactly it, key included.
    if (!operation.current) {
      const key = newOperationKey();
      const r = trimmed || undefined;
      const args = open.key === 'submit' ? ['submit', { expectedRevision: detail.revision, operationKey: key }]
        : open.key === 'approve' ? ['review', { decision: 'approve', revisionUid: revision.uid, operationKey: key }]
          : open.key === 'request_changes' ? ['review', { decision: 'request_changes', revisionUid: revision.uid, reason: r, operationKey: key }]
            : open.key === 'reopen' ? ['reopen', { revisionUid: revision.uid, reason: r, operationKey: key }]
              : open.key === 'publish' ? ['publish', { revisionUid: revision.uid, operationKey: key }]
                : ['end', { action: open.key, releaseUid: live.uid, reason: r, operationKey: key }];
      operation.current = args;
    }
    const [method, args] = operation.current;
    setBusy(true);
    setFailure(null);
    try {
      const result = await dealPreparations[method](uid, args);
      if (result?.ok !== true) throw new Error('Invalid action acknowledgment');
      operation.current = null;
      onDone(open.key, result);
    } catch (error) {
      // A refusal is final for this request: the next try is a new one. An unknown outcome keeps its key.
      if (!outcomeUnknown(error)) operation.current = null;
      setFailure(error);
    } finally {
      setBusy(false);
    }
  }

  const pending = !!operation.current && outcomeUnknown(failure);
  const confirm = pending ? 'Check the outcome' : busy ? 'Sending…' : open.label.replace(/…$/, '');
  return (
    <section role="dialog" aria-labelledby={titleId} className={panel + ' border-rose-300 dark:border-rose-800'} data-testid="release-confirm">
      <h3 id={titleId} ref={titleRef} tabIndex={-1} className={heading}>{title}</h3>
      <dl className="mt-3 grid gap-2 text-sm sm:grid-cols-2">
        <div><dt className={quiet}>Issuer · project</dt><dd className="font-semibold">{detail.issuer.company_name || `Company #${detail.issuer.company_id}`} · {detail.issuer.project_name || `Project #${detail.issuer.project_id}`}</dd></div>
        <div><dt className={quiet}>Revision</dt><dd className="font-semibold">{revision?.revision_no != null ? `Private revision ${revision.revision_no}` : 'Unavailable'}</dd></div>
        {open.key === 'publish' && <>
          <div><dt className={quiet}>Approved by</dt><dd className="font-semibold">{approval ? `${who(approval)} · ${approval.created_at}` : 'Not found in the review record'}</dd></div>
          <div><dt className={quiet}>Audience</dt><dd className="font-semibold">{audienceText(approval?.audience)}</dd></div>
          <div><dt className={quiet}>Replaces for investors</dt><dd className="font-semibold">{live ? `Published revision ${live.revision_no} (stays in History)` : 'Nothing is published yet'}</dd></div>
          <div><dt className={quiet}>Notifications</dt><dd className="font-semibold">None. Publishing sends no notice.</dd></div>
        </>}
        <div><dt className={quiet}>Acting as</dt><dd className="font-semibold">{actor.name || `Admin #${actor.id}`}</dd></div>
      </dl>
      <div className={quiet + ' mt-3'}><Consequences action={open.key} revisionNo={revision?.revision_no} live={live} /></div>
      {needsReason && <div className="mt-3">
        <label htmlFor={reasonId} className="mb-1 block text-sm font-semibold">Reason <span aria-hidden="true">*</span></label>
        <textarea id={reasonId} className={control} rows={3} value={reason} required aria-required="true" disabled={pending}
          aria-describedby={reasonId + '-help'} onChange={(event) => setReason(event.target.value)} />
        <p id={reasonId + '-help'} className={quiet + ' mt-1'}>Internal. Up to {REASON_MAX.toLocaleString('en-US')} characters{trimmed.length > REASON_MAX ? ` · ${trimmed.length.toLocaleString('en-US')} written` : ''}.</p>
      </div>}
      {failure && <p className={warning + ' mt-3'} role="alert">{releaseFailureText(failure)}</p>}
      <div className="mt-4 flex flex-wrap gap-2">
        {!pending && <button type="button" className={button} disabled={busy} onClick={onClose}>Cancel</button>}
        <button type="button" className={open.key === 'withdraw' || open.key === 'archive' ? danger : primary}
          disabled={busy || !reasonOk || revision == null} onClick={send}>{confirm}</button>
      </div>
    </section>
  );
}

function ReviewHistory({ record }) {
  const counts = deliveryCounts(record.deliveries);
  return (
    <>
      <section className={panel}>
        <h3 className={heading}>Releases</h3>
        {record.releases.length === 0 ? <p className={quiet + ' mt-2'}>Nothing has been published from this preparation.</p>
          : <ol className="mt-2 divide-y divide-gray-200 dark:divide-gray-800">{record.releases.map((row) => (
            <li key={row.uid} className="py-2 text-sm">
              <p className="font-semibold">Revision {row.revision_no} · {RELEASE_STATES[row.state] || 'State unavailable'}</p>
              <p className={quiet}>Published {row.published_at || 'at an unrecorded time'} · {audienceText(row.audience)}
                {row.ended_at ? ` · ended ${row.ended_at}` : ''}{row.end_reason ? ` · “${row.end_reason}”` : ''}</p>
            </li>))}</ol>}
      </section>
      <section className={panel}>
        <h3 className={heading}>Review record</h3>
        {record.reviews.length === 0 ? <p className={quiet + ' mt-2'}>No revision has been submitted for review.</p>
          : <ol className="mt-2 divide-y divide-gray-200 dark:divide-gray-800">{record.reviews.map((row) => (
            <li key={row.id} className="py-2 text-sm">
              <p className="font-semibold">{REVIEW_ACTIONS[row.action] || 'Recorded'} · revision {row.revision_no}</p>
              <p className={quiet}>{who(row)} · {row.created_at || 'time unrecorded'} · policy v{row.policy_version}</p>
              {row.reason && <p className="mt-1">“{row.reason}” <span className={quiet}>· internal</span></p>}
            </li>))}</ol>}
      </section>
      {record.deliveries?.length > 0 && <section className={panel}>
        <h3 className={heading}>Notices · separate from publication</h3>
        <p className={quiet + ' mt-1'}>{Object.entries(counts).map(([state, n]) => `${n} ${(DELIVERY_STATES[state] || 'Unrecognised state').toLowerCase()}`).join(' · ')}</p>
        <ul className="mt-2 divide-y divide-gray-200 text-sm dark:divide-gray-800">{record.deliveries.map((row) => (
          <li key={row.intent_key} className="flex flex-wrap justify-between gap-2 py-2">
            <span>Investor #{row.recipient_user_id}</span>
            <span className={row.state === 'failed' || row.state === 'unknown' ? 'font-semibold text-amber-800 dark:text-amber-300' : quiet}>
              {DELIVERY_STATES[row.state] || 'Unrecognised state'}{row.skip_reason ? ` · ${row.skip_reason}` : ''}{row.attempts ? ` · ${row.attempts} attempt${row.attempts === 1 ? '' : 's'}` : ''}
            </span>
          </li>))}</ul>
      </section>}
    </>
  );
}

function RetryNotices({ uid, record, onDone }) {
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState(null);
  const open = (record.deliveries || []).filter((row) => row.state === 'queued' || row.state === 'unknown').length;
  if (!open) return null;
  async function retry() {
    if (busy) return;
    setBusy(true);
    setFailure(null);
    try {
      await dealPreparations.dispatchNotices(uid, { retryUnknown: true });
      onDone();
    } catch (error) { setFailure(error); } finally { setBusy(false); }
  }
  return (
    <div className="mt-3">
      <button type="button" className={button} disabled={busy} onClick={retry}>{busy ? 'Sending…' : `Send ${open} pending notice${open === 1 ? '' : 's'}`}</button>
      <p className={quiet + ' mt-1'}>This sends the recorded notices again. It does not republish.</p>
      {failure && <p className={warning + ' mt-2'} role="alert">{releaseFailureText(failure)}</p>}
    </div>
  );
}

/**
 * Review & publish (ADPW07–ADPW12): where this preparation is in review, what this admin may do next and why not,
 * the confirmation for each step, and the review, release and notice record.
 */
export function ReviewSection({ uid, detail, actor, dirty, onChanged }) {
  const [tick, setTick] = useState(0);
  const [open, setOpen] = useState(null);
  const [done, setDone] = useState(null);
  const read = useReleaseRecord(uid, detail.revision, tick);
  const ready = read.data?.kind === 'ready' && !read.refreshError ? read.data.value : null;
  if (!ready) return <section className={panel}><h2 className={heading}>Review &amp; publish</h2><div className="mt-2"><ReadState name="the review record" read={read} /></div></section>;

  const { pointers, record } = ready;
  const live = record.releases.find((row) => row.state === 'published') || null;
  const actions = releaseActions({ detail, pointers, actor, dirty, liveRelease: live });
  const state = detail.preparation.preparation_state;
  const next = state === 'in_review' ? `Revision ${pointers.submitted?.revision_no ?? '(unavailable)'} is waiting for another admin to review it.`
    : state === 'approved' ? `Revision ${pointers.approved?.revision_no ?? '(unavailable)'} is approved. A Super Admin who did not write it can publish it.`
      : state === 'changes_requested' ? 'Changes were requested. Edit the draft, save it and submit it again.'
        : 'Save the draft, then submit it for review. Another admin reviews it; a second person publishes it.';
  return (
    <div className="space-y-4" data-testid="release-review">
      <section className={panel}>
        <h2 className={heading}>Review &amp; publish</h2>
        <dl className="mt-3 grid gap-2 text-sm sm:grid-cols-2">
          <div><dt className={quiet}>Working revision</dt><dd className="font-semibold">{detail.revision_no != null ? `Private revision ${detail.revision_no}` : 'Not saved yet'}</dd></div>
          <div><dt className={quiet}>Under review</dt><dd className="font-semibold">{pointers.submitted ? `Revision ${pointers.submitted.revision_no}` : 'None'}</dd></div>
          <div><dt className={quiet}>Approved</dt><dd className="font-semibold">{pointers.approved ? `Revision ${pointers.approved.revision_no}` : 'None'}</dd></div>
          <div><dt className={quiet}>Investors see</dt><dd className="font-semibold">{live ? `Published revision ${live.revision_no} · ${audienceText(live.audience)}` : 'Nothing published'}</dd></div>
        </dl>
        <p className={quiet + ' mt-3'}>{next}</p>
        <p className={quiet + ' mt-1'}><Link className={link} to="/admin/approvals">Open in Approvals</Link> · the same decision as the Approvals inbox, not a second approval.</p>
        {done && <p className="mt-3 text-sm font-semibold" role="status">{done}</p>}
        {actions.length > 0 && !open && <div className="mt-4 space-y-2">
          <div className="flex flex-wrap gap-2">{actions.map((action) => (
            <button key={action.key} type="button" disabled={!action.enabled}
              className={action.key === 'publish' || action.key === 'submit' || action.key === 'approve' ? primary : button}
              aria-describedby={action.reason ? `why-${action.key}` : undefined}
              onClick={() => { setDone(null); setOpen(action); }}>{action.label}</button>))}</div>
          {actions.filter((action) => action.reason).map((action) => <p key={action.key} id={`why-${action.key}`} className={quiet}>{action.label.replace(/…$/, '')}: {action.reason}</p>)}
        </div>}
        {actions.length === 0 && <p className={quiet + ' mt-3'}>No review or release action is open to you on this preparation now.</p>}
        <RetryNotices uid={uid} record={record} onDone={() => setTick((n) => n + 1)} />
      </section>
      {open && <ActionConfirm uid={uid} open={open} detail={detail} actor={actor} pointers={pointers} record={record}
        onClose={() => setOpen(null)}
        onDone={(key, result) => {
          setOpen(null);
          setDone(result.replayed ? 'This was already done. The record below shows it.' : `${REVIEW_ACTIONS[key] || (key === 'publish' ? 'Published' : key === 'withdraw' ? 'Withdrawn' : 'Archived')} · revision ${result.revision_no ?? ''}`.trim());
          setTick((n) => n + 1);
          onChanged();
        }} />}
      <ReviewHistory record={record} />
    </div>
  );
}

function PreviewBody({ view }) {
  const content = view?.content || {};
  const evidence = Array.isArray(content.evidence) ? content.evidence : null;
  const fields = Object.entries(content).filter(([key, value]) => key !== 'evidence' && value != null && value !== '');
  return (
    <>
      {fields.length === 0 ? <p className={quiet}>No offering fields are recorded for this audience.</p>
        : <dl className="grid gap-3 sm:grid-cols-2">{fields.map(([key, value]) => (
          <div key={key} className={String(value).length > 80 ? 'sm:col-span-2' : undefined}>
            <dt className={quiet}>{labelOf(key) === 'Draft' ? key : labelOf(key)}</dt><dd className="whitespace-pre-line">{String(value)}</dd>
          </div>))}</dl>}
      {evidence && <div className="mt-4">
        <h4 className="font-semibold">Documents</h4>
        {evidence.length === 0 ? <p className={quiet}>No package item is shown to this audience.</p>
          : <ul className="mt-1 list-disc pl-5 text-sm">{evidence.map((item, at) => <li key={at}>{[item.category || item.kind, item.purpose, item.as_of].filter(Boolean).join(' · ')}</li>)}</ul>}
      </div>}
    </>
  );
}

/**
 * Investor preview (ADPW09): the server's simulated view of the candidate under review or the live release for one
 * synthetic audience. It is labelled with its revision and audience, and carries no investor controls.
 */
export function PreviewSection({ uid, revision }) {
  const audienceId = useId();
  const [audience, setAudience] = useState(PREVIEW_AUDIENCES[0][0]);
  const [which, setWhich] = useState('candidate');
  const read = useKeyedRead(JSON.stringify([uid, revision, audience, which]), async () => {
    try {
      return { kind: 'ready', value: await dealPreparations.preview(uid, { audience, which }) };
    } catch (error) {
      if (error.status === 401 || error.status === 403) return { kind: 'refused' };
      if (error.status === 404 && (error.code === 'no_candidate' || error.code === 'no_live_release')) return { kind: 'none', code: error.code };
      if (error.status === 404) return { kind: 'missing' };
      throw error;
    }
  });
  const value = read.data?.kind === 'ready' && !read.refreshError ? read.data.value : null;
  const audienceLabel = PREVIEW_AUDIENCES.find(([key]) => key === audience)?.[1];
  return (
    <section className={panel} data-testid="release-preview">
      <h2 className={heading}>Investor preview</h2>
      <div className="mt-3 flex flex-wrap items-end gap-4">
        <div>
          <label htmlFor={audienceId} className="mb-1 block text-sm font-semibold">Preview as</label>
          <select id={audienceId} className={control} value={audience} onChange={(event) => setAudience(event.target.value)}>
            {PREVIEW_AUDIENCES.map(([key, label]) => <option key={key} value={key}>{label}</option>)}
          </select>
        </div>
        <fieldset className="flex flex-wrap gap-3 text-sm">
          <legend className="mb-1 font-semibold">Version</legend>
          {[['candidate', 'Under review or approved'], ['live', 'Currently published']].map(([key, label]) => (
            <label key={key} className="inline-flex min-h-11 items-center gap-2">
              <input type="radio" name="preview-which" value={key} checked={which === key} onChange={() => setWhich(key)} />{label}
            </label>))}
        </fieldset>
      </div>
      <div className="mt-4">
        <ReadState name="the preview" read={read} />
        {read.data?.kind === 'none' && <p className={quiet} role="status">{read.data.code === 'no_live_release'
          ? 'Nothing is published from this preparation, so there is no live version to preview.'
          : 'No revision is under review or approved, so there is no candidate to preview. Submit a revision first.'}</p>}
        {value && <>
          <p className={warning} role="note">Preview of revision {value.revision_no} — simulated, not published. Audience: {audienceLabel}. Nothing here is visible to investors.</p>
          <div className="mt-4">
            {value.view ? <PreviewBody view={value.view} />
              : <p className={quiet}>{value.release_audience == null
                ? 'This revision names no audience, so no investor would be shown anything.'
                : `This reader is not in the revision’s audience (${audienceText(value.release_audience)}): the deal reads as not found to them.`}</p>}
          </div>
          <p className={quiet + ' mt-4'}>No Commit, Sign, Invite, Pay or Request-access controls in preview. The investor’s own page has them.</p>
        </>}
      </div>
    </section>
  );
}

/** The most recipients one audience names (D5457's `RECIPIENTS_MAX`); the server refuses a 26th. */
export const RECIPIENTS_MAX = 25;
const AUDIENCE_CHOICES = ['invited', 'invited_nda'];
const loadInvestors = (options) => dealPreparations.pickInvestors(options);
const savedIdsOf = (manifest) => (Array.isArray(manifest?.recipients) ? [...new Set(manifest.recipients.map(Number))].sort((a, b) => a - b) : []);

/**
 * The saved recipients, looked up through the investor picker's `ids` (#10167 part 2): a Map of the ids it still
 * lists to their names. An id it does not return is no longer listed (inactive, unknown or not an investor). A failed
 * lookup is unreadable, so the tab names nobody as unlisted on a read that did not answer.
 */
function useSavedRecipients(ids) {
  return useKeyedRead(ids.join(','), async () => {
    const page = await dealPreparations.pickInvestors({ ids });
    if (!Array.isArray(page?.items)) throw new Error('Invalid investor lookup');
    return new Map(page.items.map((person) => [Number(person.id), person.name || null]));
  }, { enabled: ids.length > 0 });
}

/**
 * Audience (ADPW-06). With `setValue` and not `disabled` it edits the working revision's `audience_manifest` (D10167,
 * #10167): the intended audience, and invited investors added from the server-paged investor picker. The pick is held
 * here, so it survives other pages, another search and a failed lookup. The save is the editor's (D5458-p4), and
 * readiness, publication and retrieval still decide who may receive: listing someone here decides nothing. Saved
 * recipients are named through the picker's `ids` lookup, and one it no longer lists is marked, never dropped.
 */
export function AudienceSection({ content, baseline, setValue, error, disabled }) {
  const editable = typeof setValue === 'function' && !disabled;
  const manifest = content?.audience_manifest;
  const recorded = manifest && typeof manifest === 'object' ? manifest : null;
  const recipients = Array.isArray(recorded?.recipients) ? recorded.recipients : [];
  const [names, setNames] = useState(() => new Map());
  const [adding, setAdding] = useState(false);
  const unsaved = editable && baseline !== undefined && JSON.stringify(audienceValue(manifest)) !== JSON.stringify(audienceValue(baseline?.audience_manifest));
  const savedIds = savedIdsOf(editable && baseline !== undefined ? baseline?.audience_manifest : recorded);
  const lookup = useSavedRecipients(savedIds);
  const listed = savedIds.length > 0 && lookup.status === 'ready' ? lookup.data : null;
  const unlisted = (id) => !!listed && savedIds.includes(id) && !listed.has(id);
  const nameOf = (id) => names.get(id) || listed?.get(id) || `Investor #${id}`;
  const unlistedCount = recipients.filter(unlisted).length;
  const lookupNote = savedIds.length > 0 && lookup.status === 'unreadable'
    ? <p className={warning + ' mt-2'} role="status" data-testid="audience-lookup-unavailable">Saved investors are unavailable just now, so they show by id and none is checked. <button type="button" className={link} onClick={lookup.reload}>Try again</button></p>
    : null;
  const unlistedNote = unlistedCount > 0
    ? <p className={warning + ' mt-2'} role="note" data-testid="audience-unlisted-note">{unlistedCount === 1 ? 'One saved investor is' : `${unlistedCount} saved investors are`} no longer listed as an active investor. They stay named until you remove them; readiness below decides whether the release can go ahead.</p>
    : null;
  const marker = (id) => (unlisted(id) ? <span className="ml-2 text-xs font-semibold text-amber-800 dark:text-amber-300" data-testid={`audience-unlisted-${id}`}>Not listed as an active investor</span> : null);
  const write = (audience, ids) => setValue('audience_manifest', { audience, recipients: ids });
  function toggle(person, checked) {
    if (checked) setNames((current) => new Map(current).set(person.id, person.name || `Investor #${person.id}`));
    const ids = checked ? (recipients.includes(person.id) ? recipients : [...recipients, person.id]) : recipients.filter((id) => id !== person.id);
    write(AUDIENCE_CHOICES.includes(recorded?.audience) ? recorded.audience : 'invited', ids);
  }

  if (!editable) {
    return (
      <section className={panel} data-testid="release-audience">
        <h2 className={heading}>Audience</h2>
        <p className={quiet + ' mt-1'}>Invited investors come first. Broader discoverability is not available unless an approved policy permits it.</p>
        <dl className="mt-3 grid gap-2 text-sm sm:grid-cols-2">
          <div><dt className={quiet}>Intended audience</dt><dd className="font-semibold">{audienceText(recorded?.audience)}</dd></div>
          <div><dt className={quiet}>Named recipients</dt><dd className="font-semibold">{recorded ? (recipients.length ? recipients.map((id, i) => <React.Fragment key={id}>{i ? ', ' : ''}{nameOf(id)}{marker(id)}</React.Fragment>) : 'None named') : 'Not recorded'}</dd></div>
        </dl>
        {lookupNote}
        {unlistedNote}
        <p className={warning + ' mt-3'} role="note">Choosing the audience is unavailable here: this revision is read-only in your current session.</p>
        <p className={quiet + ' mt-3'}>Nobody is invited or notified from here: publishing and notices are separate steps.</p>
      </section>
    );
  }

  const full = recipients.length >= RECIPIENTS_MAX;
  return (
    <section className={panel} data-testid="release-audience">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className={heading}>Intended audience</h2>
        <span className={quiet} data-testid="audience-count">{recipients.length} invited</span>
      </div>
      <p className={quiet + ' mt-1'}>Invited investors come first. Broader discoverability is not available unless an approved policy permits it.</p>
      <fieldset className="mt-3 space-y-1">
        <legend className="text-sm font-semibold">Who the release is for</legend>
        {AUDIENCE_CHOICES.map((choice) => (
          <label key={choice} className="flex min-h-11 items-center gap-3 text-sm">
            <input type="radio" name="release-audience" checked={recorded?.audience === choice} onChange={() => write(choice, recipients)} />
            <span>{RELEASE_AUDIENCE_TEXT[choice]}</span>
          </label>
        ))}
      </fieldset>
      {recorded?.audience === 'invited_nda' && <p className={quiet + ' mt-2'} data-testid="audience-nda-note">An investor without an NDA in force sees the teaser until it is.</p>}
      {recipients.length > 0
        ? <ol className="mt-3 space-y-2" data-testid="audience-recipients">
          {recipients.map((id) => (
            <li key={id} className="flex min-h-11 items-center justify-between gap-3 rounded-lg border border-gray-200 px-3 text-sm dark:border-gray-800">
              <span><span className="font-semibold">{nameOf(id)}</span>{marker(id)}</span>
              <button type="button" className={button} onClick={() => toggle({ id }, false)} aria-label={`Remove ${nameOf(id)}`}>Remove</button>
            </li>
          ))}
        </ol>
        : <p className={quiet + ' mt-3'} data-testid="audience-none">{recorded ? 'No investor is named yet.' : 'No audience is chosen.'}</p>}
      {lookupNote}
      {unlistedNote}
      {error && <p className="mt-2 text-sm font-semibold text-red-800 dark:text-red-300" role="alert" data-testid="audience-error">{fieldError(error)} ({error})</p>}
      <div className="mt-3 flex flex-wrap items-center gap-3">
        <button type="button" className={button} aria-expanded={adding} onClick={() => setAdding((open) => !open)}>{adding ? 'Done adding' : '+ Add invited investor'}</button>
        <span className={quiet}>Adding someone records intent only. Nobody is invited or notified from here.</span>
      </div>
      {full && <p className={quiet + ' mt-2'} data-testid="audience-full">An audience names at most {RECIPIENTS_MAX} investors. Remove one to add another.</p>}
      {adding && <div className="mt-3">
        <PagedPicker label="Choose invited investors" noun="investors" name="investors" load={loadInvestors}
          selectedIds={recipients} canAdd={!full} onToggle={toggle} describe={(person) => person.name || `Investor #${person.id}`} />
      </div>}
      {unsaved && <p className={warning + ' mt-3'} role="status" data-testid="audience-unsaved">The audience has unsaved changes. Readiness below checks the last saved revision, not these picks.</p>}
      <p className={quiet + ' mt-3'}>Publishing is a separate step. It invites the investors named here to the deal, and notifying them is a separate choice after that.</p>
    </section>
  );
}
