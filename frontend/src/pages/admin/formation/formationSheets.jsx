import React, { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { adminApprovalsApi } from '../../../lib/api/adminApprovals';
import { adminFormationCasesApi as casesApi } from '../../../lib/api/adminFormationCases.js';
import { DataState, Lightbox } from '../../../ui';
import { useRead } from '../lab/labParts';
import { dataOf, isLoading } from '../lab/labDesksModel';
import { assignChoices } from '../approvals/approvalAssignmentModel.js';
import { BTN, BTN_D, BTN_P, Choice, EYE, INPUT, Input, MONO, ReasonField, SUB } from './formationEditorParts';
import { dayText, moneyText } from './formationEditorsModel';
import {
  DOCUMENT_CLASSES, FILING_KINDS, FILING_STATES, OFFLINE, PARTNER_CHECKS, REFUSALS, REQUEST_KINDS, VISIBLE_TO, caseTitle, checkedLine, confirmPending, eventBody, eventChoices,
  eventProblem, factsProblem, matchLines, partyLabel, saveProblem, stageLine, words,
} from './formationConsoleModel';

/**
 * D6701 (#6701) — HQI-03: the action sheets of one formation case. Each sends
 * one Worker write (D6698, D6710, the screening decision of #6705) with the
 * revision the screen read, and none preselects anything.
 *
 * ONE SHEET, FOUR ANSWERS. While it saves, the button says Saving…. A refusal
 * says the Worker's reason. When someone moved the case, the sheet says so and
 * offers Reload, which reads the case again and keeps what was typed. When no
 * answer came back, the change may be saved: the sheet cannot send again until
 * Check the case has read it and shown its newest event. Offline, nothing is
 * sent. The values stay in every case.
 *
 * The sheet is `Lightbox`: it takes focus, keeps Tab inside, closes on Escape
 * and gives focus back. On a phone it is a bottom sheet. The authenticator
 * code the step-up writes need is asked for by the platform's own prompt.
 */

const AREA = 'whitespace-pre-line text-[13px] leading-normal text-axal-ink dark:text-gray-100';
const PROBLEM = {
  conflict: 'border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200',
  offline: 'border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200',
  refused: 'border-red-200 bg-red-50 text-red-700 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300',
  unknown: 'border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200',
};
const eyeOf = (data, extra) => [caseTitle(data) || data.case.uid, stageLine(data.case).top, extra].filter(Boolean).join(' · ');
const today = () => new Date().toISOString().slice(0, 10);

/**
 * The frame every sheet uses. `send` does the write; `blocked` is what is
 * still missing, said beside the disabled button. With `review`, the first
 * press shows what will change (Scope → Review → Result) and the second sends.
 */
export function Sheet({ title, eye, action, send, blocked = null, tone = 'primary', done, review = null, viewer, onClose, onChanged, onReload, testId, children }) {
  const [step, setStep] = useState('scope');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState(null);
  const [reply, setReply] = useState(null);
  const [checked, setChecked] = useState(null);
  // `busy` disables the button only at the next render, so a second press in the same moment is stopped here.
  const sending = useRef(false);
  // An unanswered save may have changed the case, so closing the sheet reads the case again.
  const unsure = useRef(false);
  const next = useRef(null);
  const waits = ['conflict', 'unknown'].includes(problem?.kind);
  // The pressed button is gone or disabled now: focus the one thing left to do, Done or the re-read.
  useEffect(() => { if (reply || waits) next.current?.focus?.(); }, [reply, waits]);
  const go = async () => {
    if (blocked || waits || sending.current) return;
    if (review && step === 'scope') { setStep('review'); return; }
    if (typeof navigator !== 'undefined' && navigator.onLine === false) { setProblem(OFFLINE); return; }
    sending.current = true;
    setBusy(true); setProblem(null); setChecked(null);
    try { setReply((await send()) || {}); setStep('result'); } catch (e) {
      const p = saveProblem(e);
      if (p.kind === 'unknown') unsure.current = true;
      setProblem(p);
    } finally { sending.current = false; setBusy(false); }
  };
  const close = () => { if (busy) return; if (reply || unsure.current) onChanged(); onClose(); };
  const reload = async () => {
    const unknown = problem.kind === 'unknown';
    setBusy(true);
    try {
      const fresh = await onReload();
      if (unknown && !Array.isArray(fresh?.timeline)) setProblem({ kind: 'unknown', text: checkedLine(fresh, viewer) });
      else { setProblem(null); setChecked(unknown ? checkedLine(fresh, viewer) : null); }
    } catch {
      setProblem(unknown
        ? { kind: 'unknown', text: 'The case could not be read, so it is still not known whether this was saved. Check the case once more.' }
        : { kind: 'conflict', text: 'The case could not be read again. Nothing was saved. Try Reload once more.' });
    } finally { setBusy(false); }
  };
  const footer = reply ? (
    <div className="flex justify-end"><button type="button" ref={next} className={BTN_P} onClick={close} data-testid={`${testId}-done`}>Done</button></div>
  ) : (
    <div className="flex flex-col gap-2">
      {problem ? (
        <div role="alert" className={`flex flex-wrap items-center justify-between gap-2 rounded-[9px] border px-3 py-2 text-[12.5px] font-semibold ${PROBLEM[problem.kind]}`} data-testid={`${testId}-problem`}>
          <span>{problem.text}</span>
          {waits ? <button type="button" ref={next} className={BTN} onClick={reload} disabled={busy} data-testid={`${testId}-reload`}>{problem.kind === 'unknown' ? 'Check the case' : 'Reload'}</button> : null}
        </div>
      ) : null}
      {checked ? <p role="status" className={`m-0 break-words rounded-[9px] border px-3 py-2 text-[12.5px] font-semibold ${PROBLEM.unknown}`} data-testid={`${testId}-checked`}>{checked}</p> : null}
      {blocked && !problem ? <p id={`${testId}-blocked`} className={SUB} data-testid={`${testId}-blocked`}>{blocked}</p> : null}
      <div className="flex flex-wrap justify-end gap-2">
        {step === 'review'
          ? <button type="button" className={BTN} onClick={() => setStep('scope')} disabled={busy} data-testid={`${testId}-back`}>Back</button>
          : <button type="button" className={BTN} onClick={close} disabled={busy} data-testid={`${testId}-cancel`}>Cancel</button>}
        <button type="button" className={tone === 'danger' ? BTN_D : BTN_P} onClick={go} disabled={busy || Boolean(blocked) || waits}
          aria-describedby={blocked ? `${testId}-blocked` : undefined} data-testid={`${testId}-go`}>
          {busy ? 'Saving…' : review && step === 'scope' ? 'Review' : action}
        </button>
      </div>
    </div>
  );
  return (
    <Lightbox label={title} title={title} eyebrow={eye} onClose={close} testId={testId} footer={footer} phone="sheet">
      <div className="flex flex-col gap-3.5 px-5 py-4">
        {review ? <Steps at={step} /> : null}
        {reply ? <div role="status" className="rounded-[9px] border border-emerald-200 bg-emerald-50 px-3 py-2 text-[13px] text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-300" data-testid={`${testId}-result`}>{typeof done === 'function' ? done(reply) : done}</div>
          : step === 'review' ? review : children}
      </div>
    </Lightbox>
  );
}

function Steps({ at }) {
  return (
    <ol className="m-0 flex list-none flex-wrap gap-2 p-0" aria-label="Steps">
      {['scope', 'review', 'result'].map((s, i) => (
        <li key={s} aria-current={at === s ? 'step' : undefined} className={`rounded-full border px-2.5 py-0.5 text-[11.5px] font-bold ${at === s ? 'border-axal-violet text-axal-violet dark:border-violet-400 dark:text-violet-300' : 'border-axal-hairline text-axal-muted dark:border-gray-700 dark:text-gray-400'}`}>{i + 1} · {words(s)}</li>
      ))}
    </ol>
  );
}

/** "What will happen", "What is recorded"…: a labelled sentence each. */
function Facts({ rows }) {
  return (
    <dl className="m-0 flex flex-col gap-2">
      {rows.filter(([, v]) => v).map(([k, v]) => (
        <div key={k}><dt className={EYE}>{k}</dt><dd className={`m-0 ${AREA}`}>{v}</dd></div>
      ))}
    </dl>
  );
}

/** A radio list with nothing chosen until a person chooses; an option that cannot be chosen says why. */
function Options({ legend, name, value, onChange, options, testId }) {
  return (
    <fieldset className="m-0 flex min-w-0 flex-col gap-1.5 border-0 p-0" data-testid={testId}>
      <legend className={`${EYE} mb-1.5 p-0`}>{legend}</legend>
      {options.map((o) => (
        <label key={o.value} className={`flex min-h-[44px] items-start gap-2.5 rounded-[8px] border border-axal-hairline px-3 py-2 text-[13px] text-axal-ink dark:border-gray-700 dark:text-gray-100 ${o.why ? 'bg-axal-ground dark:bg-gray-800' : ''}`}>
          <input type="radio" className="mt-1" name={name} value={o.value} checked={value === String(o.value)} disabled={Boolean(o.why)} onChange={() => onChange(String(o.value))} data-testid={`${testId}-${o.value}`} />
          <span className="min-w-0">
            <span className="block font-semibold">{o.label}</span>
            {o.hint ? <span className={`block ${SUB}`}>{o.hint}</span> : null}
            {o.why ? <span className="block text-[12px] font-semibold text-axal-ink dark:text-gray-100"><span aria-hidden="true">✕ </span>{o.why}</span> : null}
          </span>
        </label>
      ))}
    </fieldset>
  );
}

function Area({ label, value, onChange, testId, help, max = 1000 }) {
  const id = `${testId}-input`;
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className={EYE}>{label}</label>
      <textarea id={id} rows={3} maxLength={max} value={value} onChange={(e) => onChange(e.target.value)} className={`${INPUT} py-2 leading-normal`} data-testid={testId} />
      {help ? <p className={SUB}>{help}</p> : null}
    </div>
  );
}

/** The case's own documents: the only ones the Worker takes as evidence. */
function DocumentField({ data, label, value, onChange, testId }) {
  const docs = Array.isArray(data.documents) ? data.documents : [];
  if (!docs.length) {
    return (
      <div className="flex flex-col gap-1.5" data-testid={`${testId}-none`}>
        <span className={EYE}>{label}</span>
        <p className={SUB}>No document is on this case. Ask for one with a request; it can be chosen here once it is answered.</p>
      </div>
    );
  }
  return (
    <Choice label={label} value={value} onChange={onChange} testId={testId} placeholder="Choose a document on this case…"
      options={docs.map((d) => ({ value: String(d.document_id), label: `${DOCUMENT_CLASSES[d.class] || words(d.class)} · document ${d.document_id}${dayText(d.created_at) ? ` · ${dayText(d.created_at)}` : ''}` }))} />
  );
}

const useForm = (initial) => {
  const [form, setForm] = useState(initial);
  return [form, (k) => (v) => setForm((f) => ({ ...f, [k]: v }))];
};
const needReason = (r) => (r.trim() ? null : 'Give a reason first.');

export function AssignSheet({ data, viewer, ...rest }) {
  const k = data.case;
  const [pick, setPick] = useState('');
  const [tick, setTick] = useState(0);
  const inbox = useRead('formation-admins', tick, () => adminApprovalsApi.inbox(1));
  const choices = isLoading(inbox) ? null : assignChoices(dataOf(inbox), viewer?.id);
  const list = choices?.state === 'ready' ? choices.choices : [];
  const chosen = list.find((c) => String(c.id) === pick);
  return (
    <Sheet {...rest} viewer={viewer} testId="formation-assign" title={k.assigned ? 'Change the HQ owner' : 'Assign an HQ owner'} eye={eyeOf(data)}
      action={chosen ? `Assign ${chosen.name}` : 'Assign'} blocked={pick ? null : 'Choose an admin first.'}
      send={() => casesApi.assign(k.uid, { owner_user_id: Number(pick), expected_revision: k.revision })}
      done={<>{chosen?.name || 'The admin'} is this case’s HQ owner.</>}>
      {!choices ? <DataState size="block" state="loading" /> : choices.state !== 'ready'
        ? <DataState size="block" state="unavailable" what="HQ’s admins" claim="So nobody can be chosen. Nothing changed." onRetry={() => setTick((t) => t + 1)} retryLabel="Try again" />
        : (
          <Options legend="HQ admins · nobody is preselected" name="formation-owner" value={pick} onChange={setPick} testId="formation-assign-pick"
            options={list.map((c) => ({ value: c.id, label: c.name, hint: c.you ? 'You' : null }))} />
        )}
      <p className={SUB}>The HQ owner reads this case’s people and documents. Every read is logged. How many cases each admin owns is not recorded on any read.</p>
    </Sheet>
  );
}

const offerRow = (p, current) => ({
  value: p.uid,
  label: p.name,
  why: Number(p.partner_id) === current ? 'It has this case now' : p.eligible ? null : PARTNER_CHECKS[p.refusal] || words(p.refusal) || 'Not eligible',
  hint: [
    `Licence ${p.credential_valid_until ? `valid to ${dayText(p.credential_valid_until)}` : 'not recorded'}`,
    `turnaround ${p.turnaround_hours == null ? 'not recorded' : `${p.turnaround_hours} hours over ${p.completed_cases} completed`}`,
    `${p.open_cases} open`,
  ].join(' · '),
});

/** The firms covering this case's form, each with the reason it cannot be chosen. */
function PartnerPick({ read, pick, current, onPick, onRetry }) {
  if (isLoading(read)) return <DataState size="block" state="loading" />;
  const list = dataOf(read)?.partners;
  if (!Array.isArray(list)) {
    return <DataState size="block" state="unavailable" what="The partners for this form" claim="This is not a claim that none is eligible." onRetry={onRetry} retryLabel="Try again" />;
  }
  if (!list.length) return <p className={AREA} data-testid="formation-partners-none">No partner covers this country and form.</p>;
  return <Options legend="Partners for this form · nobody is preselected" name="formation-partner" value={pick} onChange={onPick} testId="formation-partner-pick" options={list.map((p) => offerRow(p, current))} />;
}

export function OfferSheet({ data, mode = 'offer', ...rest }) {
  const k = data.case;
  const move = mode === 'reassign';
  const [pick, setPick] = useState('');
  const [reason, setReason] = useState('');
  const [notice, setNotice] = useState('');
  const [tick, setTick] = useState(0);
  const read = useRead(`formation-eligible:${k.uid}`, tick, () => casesApi.eligiblePartners(k.uid));
  const chosen = (dataOf(read)?.partners || []).find((p) => p.uid === pick);
  const blocked = !pick ? 'Choose a partner first.' : move && !notice ? 'Choose what the previous partner is asked to do.' : move ? needReason(reason) : null;
  const body = { formation_partner_uid: pick, expected_revision: k.revision, ...(move ? { reason: reason.trim(), notice_kind: notice } : {}) };
  const note = (
    <p className={SUB}>
      The founder is asked to agree to share the case with {chosen?.name || 'the partner'}. It reads no person and no document until they agree.
      Everyone on the case is screened again before the offer is sent.
    </p>
  );
  return (
    <Sheet {...rest} testId={`formation-${mode}`} title={move ? 'Reassign to another partner' : 'Offer to a partner'} eye={eyeOf(data)}
      action={`${move ? 'Reassign' : 'Offer'} to ${chosen?.name || 'a partner'}`} blocked={blocked}
      send={() => (move ? casesApi.reassign(k.uid, body) : casesApi.offer(k.uid, body))}
      review={move ? (
        <Facts rows={[
          ['From', k.partner_id == null ? 'The partner with the open offer' : `Partner #${k.partner_id}`], ['To', chosen?.name], ['Case', stageLine(k).top],
          ['What will happen', 'The previous partner loses access when you confirm. What it recorded stays on the timeline. The new partner gets an offer.'],
          ['What is recorded', `Your name, the time and your reason: ${reason.trim()}`],
        ]} />
      ) : null}
      done={(r) => <>{chosen?.name} has the offer until {dayText(r.expires_at) || 'the default expiry'}.{r.notice ? ' The request to the previous partner is recorded; it is sent once counsel approves its wording.' : ''}</>}>
      <PartnerPick read={read} pick={pick} current={move && k.partner_id != null ? Number(k.partner_id) : null} onPick={setPick} onRetry={() => setTick((t) => t + 1)} />
      {move ? (
        <>
          <Choice label="Ask the previous partner to" value={notice} onChange={setNotice} testId="formation-reassign-notice"
            options={[{ value: 'deletion_request', label: 'Delete what it holds' }, { value: 'return_request', label: 'Return what it holds' }]} />
          <ReasonField value={reason} onChange={setReason} testId="formation-reassign-reason" />
        </>
      ) : null}
      {note}
    </Sheet>
  );
}

export function RequestSheet({ data, ...rest }) {
  const k = data.case;
  const [f, set] = useForm({ of: '', kind: '', title: '', body: '', due: '' });
  const blocked = !f.of ? 'Choose who is asked.' : !f.kind ? 'Choose what it is for.' : !f.title.trim() ? 'Say what is needed.' : null;
  return (
    <Sheet {...rest} testId="formation-request" title="Open a request" eye={eyeOf(data)} action="Open request" blocked={blocked}
      send={() => casesApi.openRequest(k.uid, { asked_of: f.of, kind: f.kind, title: f.title.trim(), body: f.body.trim() || undefined, due_on: f.due || undefined, expected_revision: k.revision })}
      done={`The request is open. The case now waits on ${partyLabel(f.of).toLowerCase()}.`}>
      <Options legend="To" name="formation-request-to" value={f.of} onChange={set('of')} testId="formation-request-to" options={[
        { value: 'founder', label: 'The founder', hint: 'Gets one notification' },
        { value: 'partner', label: 'The partner', hint: 'Recorded on the case', why: k.partner_id == null ? 'No partner has accepted this case.' : null },
        { value: 'counsel', label: 'Counsel', hint: 'Recorded on the case' },
      ]} />
      <Choice label="For" value={f.kind} onChange={set('kind')} testId="formation-request-kind" options={Object.entries(REQUEST_KINDS).map(([value, label]) => ({ value, label }))} />
      <Input label="What is needed" value={f.title} onChange={set('title')} testId="formation-request-title" maxLength={200} />
      <Area label="Detail" value={f.body} onChange={set('body')} testId="formation-request-body" max={4000} />
      <Input label="Due (optional)" type="date" value={f.due} onChange={set('due')} testId="formation-request-due" />
      <p className={SUB}>The person asked reads this text. An identity check never takes a document here: the partner records its own reference.</p>
    </Sheet>
  );
}

export function NoteSheet({ data, ...rest }) {
  const k = data.case;
  const [f, set] = useForm({ text: '', visibility: '' });
  return (
    <Sheet {...rest} testId="formation-note" title="Add a note" eye={eyeOf(data)} action="Add the note" blocked={!f.text.trim() ? 'Write the note first.' : f.visibility ? null : 'Choose who reads it.'}
      send={() => casesApi.addNote(k.uid, { text: f.text.trim(), visibility: f.visibility, expected_revision: k.revision })} done="The note is on the timeline.">
      <Area label="Note" value={f.text} onChange={set('text')} testId="formation-note-text" max={4000} />
      <Choice label="Who reads it" value={f.visibility} onChange={set('visibility')} testId="formation-note-visibility" options={Object.entries(VISIBLE_TO).map(([value, label]) => ({ value, label }))} />
    </Sheet>
  );
}

export function RecordSheet({ data, ...rest }) {
  const k = data.case;
  const filings = data.filings.filter((x) => ['prepared', 'submitted', 'queried'].includes(x.state));
  const [f, set] = useForm({ filing: filings.length === 1 ? filings[0].uid : '', event: '', date: '', reference: '', number: '', certificate: '', rejection: '', reason: '' });
  const filing = filings.find((x) => x.uid === f.filing) || null;
  const blocked = filing ? eventProblem(f, filing, today()) : 'Choose the filing.';
  const chosen = FILING_STATES[f.event]?.label || (f.event === 'answered' ? 'Question answered' : 'event');
  return (
    <Sheet {...rest} testId="formation-record" title="Record for the partner" eye={eyeOf(data)} action={`Record ${chosen}`} blocked={blocked}
      send={() => casesApi.recordFilingEvent(k.uid, eventBody(f, filing, k))}
      done={f.event === 'accepted' ? 'Recorded. HQ still confirms the registration before anything is written to a company.' : 'Recorded on the filing and the timeline, with your name.'}>
      <p className="m-0 rounded-[9px] border border-axal-lavender-edge bg-axal-lavender px-3 py-2 text-[13px] font-bold text-axal-ink dark:border-violet-800 dark:bg-violet-950/40 dark:text-gray-100">Recorded by Axal for Partner #{k.partner_id}</p>
      {filings.length > 1 ? (
        <Choice label="Filing" value={f.filing} onChange={set('filing')} testId="formation-record-filing"
          options={filings.map((x) => ({ value: x.uid, label: `${FILING_KINDS[x.kind] || words(x.kind)} · attempt ${x.attempt} · ${FILING_STATES[x.state]?.label}` }))} />
      ) : filing ? <p className={SUB}>{FILING_KINDS[filing.kind] || words(filing.kind)} · attempt {filing.attempt} · {FILING_STATES[filing.state]?.label}</p> : null}
      {filing ? (
        <Options legend="Event" name="formation-event" value={f.event} onChange={set('event')} testId="formation-record-event" options={eventChoices(filing)} />
      ) : null}
      {f.event && f.event !== 'withdrawn' ? <Input label={f.event === 'accepted' || f.event === 'rejected' ? 'Registry date' : 'Date'} type="date" max={today()} value={f.date} onChange={set('date')} testId="formation-record-date" /> : null}
      {f.event === 'submitted' ? <Input label="Reference (optional)" value={f.reference} onChange={set('reference')} testId="formation-record-reference" maxLength={200} help="The Worker refuses Submitted until the founder approved the pack and every appointee consented." /> : null}
      {f.event === 'accepted' ? <Input label="Registration number" value={f.number} onChange={set('number')} testId="formation-record-number" maxLength={100} /> : null}
      {f.event === 'rejected' ? <Area label="The registry’s reason" value={f.rejection} onChange={set('rejection')} testId="formation-record-rejection" /> : null}
      {f.event && f.event !== 'withdrawn' ? <DocumentField data={data} label={f.event === 'accepted' ? 'Certificate' : 'Evidence (optional)'} value={f.certificate} onChange={set('certificate')} testId="formation-record-document" /> : null}
      <ReasonField value={f.reason} onChange={set('reason')} testId="formation-record-reason" placeholder="Why is Axal recording this for the partner?" help="Kept on the case with your name. HQ only." />
    </Sheet>
  );
}

export function ConfirmSheet({ data, ...rest }) {
  const k = data.case;
  const f = confirmPending(data);
  const [reason, setReason] = useState('');
  // The read does not say which certificate belongs to the filing, so with more than one the sheet does not pick.
  const certs = (Array.isArray(data.documents) ? data.documents : []).filter((d) => d.class === 'certificate').map((d) => d.document_id);
  return (
    <Sheet {...rest} testId="formation-confirm" title="Confirm registration" eye={eyeOf(data)} action="Confirm registration" blocked={f ? needReason(reason) : 'No accepted filing awaits confirmation.'}
      send={() => casesApi.confirmRegistration(k.uid, { filing_uid: f.uid, recorded_for_partner_id: k.partner_id, reason: reason.trim(), expected_revision: k.revision })}
      done="The registration is confirmed and written to the company.">
      <Facts rows={[
        ['Registry date', dayText(f?.decided_on) || 'Not recorded'],
        ['Registration number', <span key="n" className={MONO}>{f?.registration_number || 'Not recorded'}</span>],
        ['Certificate', certs.length > 1 ? `Documents ${certs.join(', ')}. Which one the registry issued for this filing is not on this read; check the filing before you confirm.` : certs.length ? `Document ${certs[0]}` : 'Not recorded'],
        ['Registered address', 'Written when the partner’s record has one. It is not shown on this read.'],
        ['What will happen', 'The company record takes these facts and the case moves to Registered.'],
        ['What else this affects', 'The founder sees Registered.'],
        ['What is recorded', 'Your name, the time, your reason and the partner record you confirm.'],
        ['Can it be undone', 'No. A wrong fact is corrected by a new recorded correction; the record is never deleted.'],
      ]} />
      <ReasonField value={reason} onChange={setReason} testId="formation-confirm-reason" />
      <p className={SUB}>You are asked for your authenticator code when you press Confirm registration.</p>
    </Sheet>
  );
}

export function ScreeningSheet({ data, screening, ...rest }) {
  const k = data.case;
  const [f, set] = useForm({ decision: '', reason: '' });
  const lines = matchLines(screening.matches);
  const lists = matchLines(screening.provider_lists);
  return (
    <Sheet {...rest} testId="formation-screening" title="Screening review" eye={eyeOf(data, screening.name)}
      action={f.decision ? `${words(f.decision)} ${screening.name}` : 'Decide'} tone={f.decision === 'decline' ? 'danger' : 'primary'}
      blocked={f.decision ? needReason(f.reason) : 'Choose Clear or Decline.'}
      send={() => (f.decision === 'clear' ? casesApi.clearScreening(k.uid, screening.id, f.reason.trim()) : casesApi.declineScreening(k.uid, screening.id, f.reason.trim()))}
      done={f.decision === 'clear' ? 'Cleared. The case continues once every match is decided.' : 'Declined. The case is closed.'}>
      <Facts rows={[
        ['Checked', dayText(screening.screened_at) || 'Not recorded'],
        ['Result', screening.severity === 'block' ? 'Block' : 'Review'],
        ['Lists', lists.join(', ') || 'Not recorded'],
        ['The match as stored', lines.join('\n') || 'Not recorded'],
      ]} />
      <Options legend="Decision" name="formation-screening-decision" value={f.decision} onChange={set('decision')} testId="formation-screening-pick" options={[
        { value: 'clear', label: 'Clear', hint: 'The case continues. The reason is kept on the check.' },
        { value: 'decline', label: 'Decline', hint: 'The case closes as declined. The reason is kept HQ only.' },
      ]} />
      <ReasonField value={f.reason} onChange={set('reason')} testId="formation-screening-reason" />
      <p className={SUB}>Who decided and when is stored. The founder never sees the match. You are asked for your authenticator code.</p>
    </Sheet>
  );
}

export function HoldSheet({ data, ...rest }) {
  const k = data.case;
  const [f, set] = useForm({ on: '', reason: '' });
  return (
    <Sheet {...rest} testId="formation-hold" title="Put on hold" eye={eyeOf(data)} action="Put on hold" blocked={f.on ? needReason(f.reason) : 'Choose who it waits on.'}
      send={() => casesApi.hold(k.uid, { waiting_on: f.on, reason: f.reason.trim(), expected_revision: k.revision })} done="The case is on hold.">
      <Choice label="Waiting on" value={f.on} onChange={set('on')} testId="formation-hold-on" options={['founder', 'hq', 'partner', 'counsel', 'registry'].map((p) => ({ value: p, label: partyLabel(p) }))} />
      <ReasonField value={f.reason} onChange={set('reason')} testId="formation-hold-reason" />
      <p className={SUB}>The case shows On hold. Its age keeps counting.</p>
    </Sheet>
  );
}

export function ReleaseSheet({ data, ...rest }) {
  const k = data.case;
  return (
    <Sheet {...rest} testId="formation-release" title="Release the hold" eye={eyeOf(data)} action="Release the hold"
      blocked={k.hold_reason === 'restricted_place' ? REFUSALS.hold_requires_review : null}
      send={() => casesApi.release(k.uid, { expected_revision: k.revision })} done="The hold is released.">
      <Facts rows={[['Held because', words(k.hold_reason) || 'Not recorded'], ['What will happen', 'The case waits again on whoever it waited on before the hold.']]} />
    </Sheet>
  );
}

export function CancelSheet({ data, ...rest }) {
  const k = data.case;
  const [reason, setReason] = useState('');
  const order = data.fee_lines?.order;
  const scope = [
    ['Case', caseTitle(data) || k.uid], ['Filings', String((data.filings || []).length)],
    ['Order', order ? `${moneyText(order.amount_cents, order.currency) || 'amount not recorded'} · ${words(order.status).toLowerCase()}` : 'No order is on this case'],
  ];
  return (
    <Sheet {...rest} testId="formation-cancel" title="Cancel the case" eye={eyeOf(data)} action="Cancel the case" tone="danger" blocked={needReason(reason)}
      send={() => casesApi.cancel(k.uid, { reason: reason.trim(), expected_revision: k.revision })}
      review={<Facts rows={[...scope, ['Reason', reason.trim()], ['What will happen', 'The case leaves every open view. No money moves and the order is unchanged. The timeline keeps every event. If a partner firm held the case, a request to delete what it holds is recorded; it is sent once counsel approves its wording.'], ['Can it be undone', 'No.']]} />}
      done="The case is cancelled. The timeline keeps every event.">
      <Facts rows={scope} />
      <ReasonField value={reason} onChange={setReason} testId="formation-cancel-reason" />
    </Sheet>
  );
}

export function RefundSheet({ data, ...rest }) {
  const k = data.case;
  const [reason, setReason] = useState('');
  const order = data.fee_lines?.order;
  return (
    <Sheet {...rest} testId="formation-refund" title="Send to refund review" eye={eyeOf(data)} action="Send to refund review" blocked={needReason(reason)}
      send={() => casesApi.refundReview(k.uid, { reason: reason.trim(), expected_revision: k.revision })}
      done={(r) => <>The review is requested. A Super Admin opens it in <Link to="/admin/revenue" className="underline">Revenue</Link> with payment <span className={MONO}>{r.review?.payment_intent || 'not recorded'}</span>.</>}>
      <Facts rows={[
        ['Collected by Axal', order ? `${moneyText(order.amount_cents, order.currency) || 'Amount not recorded'} · ${words(order.status).toLowerCase()}` : 'Not recorded'],
        ['Opens', 'The existing refund review in Revenue.'],
      ]} />
      <ReasonField value={reason} onChange={setReason} testId="formation-refund-reason" />
      <p className={SUB}>Nothing is refunded here.</p>
    </Sheet>
  );
}

export function LegacySheet({ data, ...rest }) {
  const k = data.case;
  const [f, set] = useForm({ number: '', date: '', certificate: '', reason: '' });
  return (
    <Sheet {...rest} testId="formation-legacy" title="Record registry facts" eye={eyeOf(data, 'legacy order')} action="Record registry facts" blocked={factsProblem(f, today()) || needReason(f.reason)}
      send={() => casesApi.recordRegistryFacts(k.uid, { registration_number: f.number.trim(), registry_date: f.date, certificate_document_id: Number(f.certificate), reason: f.reason.trim(), expected_revision: k.revision })}
      done="The registry facts are recorded, marked as recorded after the fact.">
      <Input label="Registration number" value={f.number} onChange={set('number')} testId="formation-legacy-number" maxLength={100} />
      <Input label="Registry date" type="date" max={today()} value={f.date} onChange={set('date')} testId="formation-legacy-date" />
      <DocumentField data={data} label="Certificate" value={f.certificate} onChange={set('certificate')} testId="formation-legacy-document" />
      <ReasonField value={f.reason} onChange={set('reason')} testId="formation-legacy-reason" />
      <p className={SUB}>This fills only what the company record is missing. The submission date recorded when the order was filed stays.</p>
    </Sheet>
  );
}

/** The sheet for an action key; `screening` also takes the match being decided. */
export const SHEETS = Object.freeze({
  request: RequestSheet, record: RecordSheet, confirm: ConfirmSheet, legacy: LegacySheet, assign: AssignSheet, offer: OfferSheet,
  reassign: (p) => <OfferSheet {...p} mode="reassign" />, note: NoteSheet, hold: HoldSheet, release: ReleaseSheet, cancel: CancelSheet,
  refund: RefundSheet, screening: ScreeningSheet,
});
