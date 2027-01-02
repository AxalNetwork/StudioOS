/**
 * D6712 (#6712): one case, for the partner firm that accepted it (boards FORM-03, FORM-04, FORM-05 and FORM-07).
 *
 * People and documents are drawn only when the Worker returned them, which it does only under the founder's consent for
 * this firm. When it withholds them the page says so and shows nothing else about them. "Submitted" stays off, with its
 * reason, until the founder approved the pack and every appointee consented; the Worker checks both again.
 */
import React, { useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Sheet } from '../../../ui';
import { partnerFormationApi } from '../../../lib/api/partnerFormation';
import { partnerFormationGatesApi } from '../../../lib/api/partnerFormationGates';
import { partnerFormationRequestsApi } from '../../../lib/api/partnerFormationRequests';
import {
  FILING_WORDS, KIND_WORDS, REQUEST_KINDS, REQUEST_WORDS, STAGE_WORDS, VERIFICATION, WAITING_WORDS, ageBand, ageWord, countryWord, fieldsOf, filingBody,
  filingMoves, filingProblem, fmtDay, isWithheld, submitGate, words, writeProblem,
  checkLanded, decisionLanded, filingLanded, requestLanded,
} from './formationWorkModel';
import { BTN, Chip, Facts, Field, LINK, MUTED, Notice, PRIMARY, ReadGate, Section, orNot, useRead } from './parts';

const FILING_TONE = { accepted: 'ok', queried: 'warn', rejected: 'bad' };
const VERIFIED_CHIP = { verified: ['ok', '✓', 'Verified'], failed: ['bad', '✕', 'Failed'], pending: ['warn', '◔', 'Requested'], unverified: ['muted', '○', 'Not checked yet'] };

export default function CaseFile({ uid }) {
  const read = useRead(() => partnerFormationApi.getCase(uid), `case:${uid}`);
  return <ReadGate read={read} what="this case">{(data) => (data.access === 'redacted' ? <Redacted data={data} /> : <Full uid={uid} data={data} reload={read.reload} />)}</ReadGate>;
}

const Crumb = () => <nav aria-label="Breadcrumb" className={MUTED}><Link className={LINK} to="/partner/formation/cases">My cases</Link></nav>;
const title = (k) => `${countryWord(k.country) ?? 'Country not recorded'} · ${k.form_key ? words(k.form_key) : 'form not recorded'}`;
const H1 = ({ children }) => <h1 className="text-2xl font-extrabold tracking-tight text-axal-ink dark:text-gray-100">{children}</h1>;

function Redacted({ data }) {
  return (<><Crumb /><H1>{title(data.case)}</H1><Notice title="Accept the offer to work on this case" action={<Link className={BTN} to="/partner/formation">Case offers</Link>} testid="fpw-redacted">{data.people.count} {data.people.count === 1 ? 'person is' : 'people are'} on it. Names and documents stay hidden until then.</Notice></>);
}

function Full({ uid, data, reload }) {
  const [sheet, setSheet] = useState(null);
  const [saved, setSaved] = useState(null);
  const requests = useRead(() => partnerFormationRequestsApi.list(uid), `requests:${uid}`);
  const gates = useRead(() => partnerFormationGatesApi.read(uid), `gates:${uid}`);
  const k = data.case;
  const now = Date.now();
  const age = ageWord(k.stage_entered_at, now);
  const band = ageBand(k, now);
  const documents = isWithheld(data.documents) ? null : data.documents;
  const again = () => { reload(); requests.reload(); gates.reload(); };
  const done = (text) => { setSaved(text); setSheet(null); again(); };
  const props = { uid, kase: k, data, documents, onClose: () => setSheet(null), onDone: done, onMoved: again, known: requests.data?.requests?.map((r) => r.uid) };
  return (
    <>
      <Crumb />
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <H1>{title(k)}</H1>
          <p className={`break-all font-mono ${MUTED}`}>{k.uid}</p>
          <div className="mt-2 flex flex-wrap items-center gap-2 text-[13px] text-axal-ink dark:text-gray-100">
            <span>{STAGE_WORDS[k.stage] ?? words(k.stage)}</span>
            <Chip tone={k.waiting_on === 'partner' ? 'warn' : 'muted'}>Waiting on {WAITING_WORDS[k.waiting_on] ?? words(k.waiting_on)}{age ? ` · ${age}` : ''}</Chip>
            {band && <Chip tone={band === 'Under 24h' ? 'muted' : 'warn'}>{band}</Chip>}
            {k.on_hold && <Chip tone="warn" glyph="❚❚">On hold</Chip>}
          </div>
        </div>
        <div className="flex flex-wrap gap-2"><button type="button" className={BTN} onClick={() => setSheet({ kind: 'note' })}>Note to Axal</button><button type="button" className={BTN} onClick={() => setSheet({ kind: 'ask' })}>Ask the founder</button></div>
      </header>
      {saved && <Notice tone="ok" title={saved} testid="fpw-saved" />}
      {k.on_hold && <Notice tone="warn" title="Axal has put this case on hold">Nothing can be recorded until Axal releases it.</Notice>}
      <Notice title="You cannot change the form or the price." action={<button type="button" className={BTN} onClick={() => setSheet({ kind: 'flag' })}>Flag a fact</button>}>Tell Axal if a country rule has changed.</Notice>
      <Filings {...{ data, gates, k }} onMove={(filing, event) => setSheet({ kind: 'filing', filing, event })} />
      <People people={data.people} held={k.on_hold} onVerify={(person) => setSheet({ kind: 'verify', person })} />
      <Requests uid={uid} read={requests} onDone={done} />
      <Documents documents={data.documents} held={k.on_hold} />
      <Section title="Notes to Axal" foot="Axal reads notes; the founder does not."><p className={MUTED}>Notes you sent are kept with the case. They cannot be read back here yet.</p></Section>
      <Section title="Fees"><Facts rows={[['Your fee lines', orNot(null, 'Your firm’s fee lines are not served to this workspace yet')]]} /><p className={MUTED}>No money moves to you on the platform.</p></Section>
      {sheet?.kind === 'note' && <NoteSheet {...props} />}
      {sheet?.kind === 'ask' && <AskSheet {...props} />}
      {sheet?.kind === 'flag' && <FlagSheet {...props} />}
      {sheet?.kind === 'verify' && <VerifySheet {...props} person={sheet.person} />}
      {sheet?.kind === 'filing' && <FilingSheet {...props} filing={sheet.filing} event={sheet.event} />}
    </>
  );
}

/**
 * What a withheld block says. The Worker withholds for a hold, a check or a notice Axal still owes, or the founder's
 * agreement, and does not say which, so nothing here says the founder refused.
 */
function Withheld({ what, block, held }) {
  return <Notice tone="warn" title={held ? 'Not shown while Axal holds this case' : 'Not available to your firm yet'} testid={`fpw-withheld-${what}`}>{held ? '' : `Your firm sees ${what} once the founder agrees to share them and Axal’s checks are done, and only while both hold. `}{block.cross_border ? 'It also needs their agreement to share across borders. ' : ''}{block.count != null ? `${block.count} on this case. ` : ''}Nothing else is shown.</Notice>;
}

function Filings({ data, gates, k, onMove }) {
  const g = gates.status === 'ready' ? gates.data : null;
  return (
    <Section title="Filings" count={data.filings.length} testid="fpw-filings" foot="A registration number or “Accepted” appears only when someone records it. Axal confirms a registration before the company record is written.">
      {gates.status === 'unreadable' && <Notice tone="bad" role="alert" title="Unavailable · what each filing still needs could not be read" action={<button type="button" className={BTN} onClick={gates.reload}>Try again</button>}>Submitted stays off until it is read.</Notice>}
      {data.filings.length === 0 && <p className={MUTED}>No filing is prepared yet.</p>}
      <ul className="flex flex-col gap-4">
        {data.filings.map((f) => {
          const moves = filingMoves(f, k, g);
          const gate = f.state === 'prepared' ? submitGate(f, k, g) : null;
          const why = moves.find((m) => m.off)?.off;
          return (
            <li key={f.uid} className="flex flex-col gap-2 border-t border-axal-hairline pt-3 first:border-0 first:pt-0 dark:border-gray-800" data-testid="fpw-filing">
              <div className="flex flex-wrap items-center gap-2"><h3 className="text-[14px] font-bold text-axal-ink dark:text-gray-100">{KIND_WORDS[f.kind] ?? words(f.kind)}</h3><Chip tone={FILING_TONE[f.state] ?? 'muted'}>{FILING_WORDS[f.state] ?? words(f.state)}</Chip></div>
              <Facts rows={[
                ['Authority', orNot(f.authority_name)], ['Reference', orNot(f.reference, 'Recorded with Submitted')], ['Submitted', orNot(fmtDay(f.submitted_on), 'Not submitted')],
                ['Registration number', orNot(f.registration_number, 'Recorded with Accepted')], f.decided_on && ['Registry date', fmtDay(f.decided_on)], f.rejection_reason && ['Registry’s reason', f.rejection_reason],
              ]} />
              {gate?.checks.length > 0 && <ul aria-label="Before Submitted" className="flex flex-col gap-1 text-[13px] text-axal-ink dark:text-gray-100">{gate.checks.map((c) => <li key={c.key}><span aria-hidden="true">{c.ok ? '✓' : '○'}</span> <span className="sr-only">{c.ok ? 'Met: ' : 'Not met: '}</span>{c.word}</li>)}</ul>}
              {moves.length > 0 && gates.status !== 'loading' && (
                <div className="flex flex-col gap-1.5">
                  <div className="flex flex-wrap gap-2">{moves.map((m, i) => <button key={m.event} type="button" className={i === 0 ? PRIMARY : BTN} disabled={!!m.off} aria-describedby={m.off ? `why-${f.uid}` : undefined} onClick={() => onMove(f, m)}>{m.label}</button>)}</div>
                  {why && <p id={`why-${f.uid}`} className={MUTED} data-testid="fpw-why">{why}</p>}
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </Section>
  );
}

function People({ people, held, onVerify }) {
  if (isWithheld(people)) return <Section title="People"><Withheld what="people" block={people} held={held} /></Section>;
  return (
    <Section title="People" count={people.length} testid="fpw-people" foot="Keep each identity document in your own system; record only your reference. Your reads of people are logged with your name and the time.">
      {people.length === 0 && <p className={MUTED}>No one is on this case yet.</p>}
      <ul className="flex flex-col gap-4">
        {people.map((p) => {
          const [tone, glyph, word] = VERIFIED_CHIP[p.verification_state] ?? ['muted', null, words(p.verification_state)];
          return (
            <li key={p.uid} className="flex flex-col gap-2 border-t border-axal-hairline pt-3 first:border-0 first:pt-0 dark:border-gray-800">
              <div className="flex flex-wrap items-center justify-between gap-2"><h3 className="min-w-0 break-words text-[14px] font-bold text-axal-ink dark:text-gray-100">{p.name}</h3><button type="button" className={BTN} onClick={() => onVerify(p)}>Record a check<span className="sr-only"> for {p.name}</span></button></div>
              <Facts rows={[
                ['Roles', orNot(p.roles.map(words).join(', '))], ['Residence', orNot(countryWord(p.residence_country))], ['Owns', p.ownership_bps == null ? orNot(null) : `${p.ownership_bps / 100}%`],
                ['Verification', <Chip key="v" tone={tone} glyph={glyph}>{word}</Chip>], ['Your reference', orNot(p.verification_reference)], ['Consent to act', orNot(fmtDay(p.consent_to_act_at))],
              ]} />
            </li>
          );
        })}
      </ul>
    </Section>
  );
}

function Documents({ documents, held }) {
  if (isWithheld(documents)) return <Section title="Documents"><Withheld what="documents" block={documents} held={held} /></Section>;
  return (
    <Section title="Documents" count={documents.length} testid="fpw-documents" foot="Only documents shared with your firm are listed. No identity document is held here.">
      {documents.length === 0 ? <p className={MUTED}>No document is shared yet.</p> : <ul className="divide-y divide-axal-hairline dark:divide-gray-800">{documents.map((d) => <li key={d.uid} className="flex flex-wrap justify-between gap-2 py-2 text-[13px] text-axal-ink dark:text-gray-100"><span>{docWord(d)}</span><span className={MUTED}>{fmtDay(d.created_at)}</span></li>)}</ul>}
    </Section>
  );
}
const docWord = (d) => `${words(d.class)} · added ${fmtDay(d.created_at) ?? 'on a day not recorded'}`;

function Requests({ uid, read, onDone }) {
  const [act, setAct] = useState(null);
  return (
    <Section title="Requests to the founder" testid="fpw-requests" foot="A request asks for one thing. There is no chat.">
      <ReadGate read={read} what="your requests">
        {({ requests }) => (requests.length === 0 ? <p className={MUTED}>You have asked for nothing yet.</p> : (
          <ul className="flex flex-col gap-3">
            {requests.map((r) => (
              <li key={r.uid} className="flex flex-col gap-1.5 border-t border-axal-hairline pt-3 first:border-0 first:pt-0 dark:border-gray-800">
                <div className="flex flex-wrap items-center gap-2"><h3 className="min-w-0 break-words text-[14px] font-bold text-axal-ink dark:text-gray-100">{r.title}</h3><Chip tone={r.state === 'accepted' ? 'ok' : r.state === 'answered' ? 'warn' : 'muted'}>{REQUEST_WORDS[r.state] ?? words(r.state)}</Chip></div>
                <Facts rows={[['Kind', words(r.kind)], ['Due', orNot(fmtDay(r.due_on))], ['Answer', r.answer == null ? 'Not answered yet' : r.answer.withheld ? 'Not available to your firm yet.' : r.answer.text || (r.answer.document ? 'A document, listed under Documents' : 'Answered')]]} />
                {r.asked_by_me ? (
                  <div className="flex flex-wrap gap-2">
                    {r.state === 'answered' && !r.answer?.withheld && r.kind !== 'approval' && <><button type="button" className={BTN} onClick={() => setAct({ r, kind: 'accept' })}>Take the answer</button><button type="button" className={BTN} onClick={() => setAct({ r, kind: 'return' })}>Send it back</button></>}
                    {['open', 'returned'].includes(r.state) && <button type="button" className={BTN} onClick={() => setAct({ r, kind: 'cancel' })}>Withdraw</button>}
                  </div>
                ) : <p className={MUTED}>A colleague asked this. Only they can decide it.</p>}
              </li>
            ))}
          </ul>
        ))}
      </ReadGate>
      {act && <DecideSheet uid={uid} {...act} onClose={() => setAct(null)} onMoved={read.reload} onDone={(t) => { setAct(null); onDone(t); }} />}
    </Section>
  );
}

/**
 * A sheet with one write. It stays open with every value when the save fails. After a save with no answer it cannot be
 * sent again until `check` has read whether it was saved: a second send could store a second note or ask the founder twice.
 */
function WriteSheet({ title: heading, eyebrow, save, problem, run, check, onClose, onDone, onMoved, doneText, children }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const sending = useRef(false);
  const unsure = useRef(false);
  const waits = !!error && (error.unknown || error.conflict);
  const once = async (fn) => {
    if (sending.current) return;
    sending.current = true; setBusy(true);
    try { await fn(); } finally { sending.current = false; setBusy(false); }
  };
  const finish = (r) => onDone(typeof doneText === 'function' ? doneText(r) : doneText);
  const send = (again) => (waits && again !== true ? null : once(async () => {
    setError(null);
    try { finish(await run()); } catch (e) { const p = writeProblem(e); if (p.unknown) unsure.current = true; setError(p); if (p.gone) onMoved(); }
  }));
  const look = () => once(async () => {
    try {
      const landed = await check();
      if (landed) finish();
      else setError({ text: landed === false ? 'It is not on the case now. You can send it again.' : 'The case does not show whether it was saved.', body: landed === false ? 'Your values are kept.' : 'If you send it again, it may be recorded twice.' });
    } catch { setError({ text: 'The case could not be read either.', body: 'Your values are kept. Check again before you send it.', unknown: true }); }
  });
  const reread = () => { onMoved(); onClose(); };
  const close = () => (unsure.current ? reread() : onClose());
  const act = error?.conflict ? ['Reload', reread]
    : !error?.unknown ? null
      : check ? ['Check the case', look]
        : ['Send it again anyway', () => send(true)];
  const more = !error ? null : error.body ?? (error.conflict ? (unsure.current ? 'Your earlier try may have been saved. Reload to see.' : 'Nothing was saved.')
    : error.unknown && !check ? 'It cannot be read back here. If it was saved, sending it again gives it to Axal twice.' : 'Your values are kept.');
  return (
    <Sheet title={heading} eyebrow={eyebrow} onClose={busy ? () => {} : close} testId="fpw-sheet"
      footer={<div className="flex flex-wrap items-center justify-end gap-2">{problem && <span className={MUTED} data-testid="fpw-problem">{problem}</span>}<button type="button" className={BTN} disabled={busy} onClick={close}>Cancel</button><button type="button" className={PRIMARY} disabled={busy || waits || !!problem} onClick={send}>{busy ? 'Saving…' : save}</button></div>}>
      <div className="flex flex-col gap-4">
        {error && <Notice tone="bad" role="alert" title={error.text} testid="fpw-save-error" action={act && <button type="button" className={BTN} disabled={busy} onClick={act[1]}>{act[0]}</button>}>{more}</Notice>}
        {children}
      </div>
    </Sheet>
  );
}

function NoteSheet({ uid, ...p }) {
  const [text, setText] = useState('');
  return <WriteSheet {...p} title="Note to Axal" save="Send the note" doneText="Your note went to Axal." problem={text.trim() ? null : 'Write the note.'} run={() => partnerFormationApi.noteToHq(uid, text.trim())}><Field label="Note" required hint="Axal reads notes; the founder does not."><textarea rows={5} maxLength={4000} value={text} onChange={(e) => setText(e.target.value)} /></Field></WriteSheet>;
}

function AskSheet({ uid, known, ...p }) {
  const [f, setF] = useState({ kind: 'document', title: '', body: '', due_on: '' });
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const run = () => partnerFormationApi.requestFromFounder(uid, { kind: f.kind, title: f.title.trim(), ...(f.body.trim() ? { body: f.body.trim() } : {}), ...(f.due_on ? { due_on: f.due_on } : {}) });
  return (
    <WriteSheet {...p} title="Ask the founder" save="Send the request" doneText="Your request went to the founder." problem={f.title.trim() ? null : 'Say what you need.'} run={run} check={async () => requestLanded(f.title.trim(), known, await partnerFormationRequestsApi.list(uid))}>
      <Field label="Kind" required><select value={f.kind} onChange={set('kind')}>{REQUEST_KINDS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></Field>
      <Field label="What you need" required><input maxLength={200} value={f.title} onChange={set('title')} /></Field>
      <Field label="Why"><textarea rows={3} maxLength={2000} value={f.body} onChange={set('body')} /></Field>
      <Field label="Due"><input type="date" value={f.due_on} onChange={set('due_on')} /></Field>
      {f.kind === 'identity' && <Notice title="An identity check asks for no upload.">The person completes it in your own system; you then record the state and your reference.</Notice>}
    </WriteSheet>
  );
}

function FlagSheet({ uid, ...p }) {
  const [key, setKey] = useState('');
  const [note, setNote] = useState('');
  return (
    <WriteSheet {...p} title="Flag a fact as out of date" save="Send the flag to Axal" doneText="Axal has your flag and will review the fact." problem={!key.trim() ? 'Name the fact.' : !note.trim() ? 'Say what changed.' : null}
      run={() => partnerFormationApi.flagFact(uid, key.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, ''), note.trim())}>
      <Field label="Fact" required hint="Its name on the form’s fact sheet, for example Certificate title."><input maxLength={64} value={key} onChange={(e) => setKey(e.target.value)} /></Field>
      <Field label="What changed, and where you saw it" required><textarea rows={4} maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
      <p className={MUTED}>The fact stays as published until Axal reviews it.</p>
    </WriteSheet>
  );
}

function VerifySheet({ uid, person, ...p }) {
  const known = VERIFICATION.some(([v]) => v === person.verification_state);
  const [state, setState] = useState(known ? person.verification_state : 'pending');
  const [reference, setReference] = useState(person.verification_reference ?? '');
  const body = { state, ...(reference.trim() ? { reference: reference.trim() } : {}) };
  return (
    <WriteSheet {...p} title="Record a check" eyebrow={person.name} save="Save" doneText="The check is recorded." problem={state !== 'pending' && !reference.trim() ? 'Give your reference for this check.' : null}
      run={() => partnerFormationApi.setVerification(uid, person.uid, body)} check={async () => checkLanded(body, person, await partnerFormationApi.getCase(uid))}>
      <Field label="State" required><select value={state} onChange={(e) => setState(e.target.value)}>{VERIFICATION.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></Field>
      <Field label="Your reference" required={state !== 'pending'} hint="Keep the document in your own system. There is no upload here."><input maxLength={200} value={reference} onChange={(e) => setReference(e.target.value)} /></Field>
    </WriteSheet>
  );
}

function DecideSheet({ uid, r, kind, ...p }) {
  const [text, setText] = useState('');
  const identity = kind === 'accept' && r.kind === 'identity';
  const needs = identity || kind === 'return';
  const heads = { accept: ['Take the answer', 'The answer is taken.'], return: ['Send it back', 'It went back to the founder.'], cancel: ['Withdraw the request', 'The request is withdrawn.'] };
  const api = partnerFormationRequestsApi;
  const run = () => (kind === 'accept' ? api.accept(uid, r.uid, identity ? text.trim() : undefined) : kind === 'return' ? api.sendBack(uid, r.uid, text.trim()) : api.cancel(uid, r.uid));
  return (
    <WriteSheet {...p} title={heads[kind][0]} eyebrow={r.title} save={heads[kind][0]} doneText={heads[kind][1]} problem={needs && !text.trim() ? (identity ? 'Give your reference for this check.' : 'Say what is missing.') : null} run={run} check={async () => decisionLanded(kind, r.uid, await api.list(uid))}>
      {needs ? <Field label={identity ? 'Your reference' : 'What is missing'} required><textarea rows={3} maxLength={identity ? 200 : 2000} value={text} onChange={(e) => setText(e.target.value)} /></Field> : <p className={MUTED}>{kind === 'cancel' ? 'The founder no longer has to answer it.' : 'The request closes.'}</p>}
    </WriteSheet>
  );
}

const LABEL = {
  submitted_on: 'Submitted on', reference: 'Registry reference', occurred_on: 'Day', note: 'What the registry asked', registry_date: 'Registry date',
  registration_number: 'Registration number', rejection_reason: 'The registry’s reason', certificate_document_uid: 'Certificate', evidence_document_uid: 'Supporting document',
};
const DOC_FIELDS = ['certificate_document_uid', 'evidence_document_uid'];
const LONG = ['note', 'rejection_reason'];
const DATES = ['submitted_on', 'occurred_on', 'registry_date'];

function FilingSheet({ uid, filing, event: move, documents, data, ...p }) {
  const event = move.event;
  const [f, setF] = useState({});
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const incorporation = filing.kind === 'incorporation';
  const needed = (k) => DATES.includes(k) || LONG.includes(k) || k === 'reference' || (incorporation && (k === 'registration_number' || k === 'certificate_document_uid'));
  return (
    <WriteSheet {...p} title={move.label} eyebrow={`${KIND_WORDS[filing.kind] ?? words(filing.kind)} · ${filing.authority_name ?? 'authority not recorded'}`} save={`Save ${move.label}`} problem={filingProblem(event, f, filing)}
      doneText={(r) => (r?.awaiting_hq_confirmation ? 'Accepted is recorded. Axal confirms it before the company record is written.' : `${move.label} is recorded.`)}
      run={() => partnerFormationApi.filingEvent(uid, filing.uid, filingBody(event, f))} check={async () => filingLanded(event, filing, await partnerFormationApi.getCase(uid))}>
      {fieldsOf(event).length === 0 && <p className={MUTED}>The case moves to Ready to file. You can then record Submitted.</p>}
      {fieldsOf(event).map((k) => (DOC_FIELDS.includes(k) ? (
        <Field key={k} label={LABEL[k]} required={needed(k)} hint={documents?.length ? 'Choose from the documents shared with your firm on this case.' : isWithheld(data.documents) ? 'Documents on this case are not available to your firm yet.' : 'No document is shared with your firm on this case. Ask the founder or Axal to add it.'}>
          <select value={f[k] ?? ''} onChange={set(k)} disabled={!documents?.length}><option value="">Choose…</option>{(documents ?? []).map((d) => <option key={d.uid} value={d.uid}>{docWord(d)}</option>)}</select>
        </Field>
      ) : (
        <Field key={k} label={LABEL[k]} required={needed(k)}>{LONG.includes(k) ? <textarea rows={3} maxLength={2000} value={f[k] ?? ''} onChange={set(k)} /> : <input type={DATES.includes(k) ? 'date' : 'text'} maxLength={DATES.includes(k) ? undefined : 200} value={f[k] ?? ''} onChange={set(k)} />}</Field>
      )))}
      <p className={MUTED}>Recorded under your name and your firm, with the time you save.</p>
    </WriteSheet>
  );
}
