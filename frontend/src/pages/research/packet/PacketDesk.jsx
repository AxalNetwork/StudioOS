/**
 * D10613 (#10613, canvas RST-38 and RST-45) — the producer's desk for one packet: what came back, their notes, the loop
 * so far and the next version's draft on the left; what the recipient will see on the right.
 *
 * - Every write sends the revision this page read and answers with the whole packet. When someone saved first the
 *   Worker refuses; the page keeps every typed word and offers to read the packet again.
 * - Freeze saves the draft on screen first, so the version is what the preview shows.
 * - Notes are saved on their own, to a table no reviewer's or recipient's read touches.
 */
import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { researchPacketsApi } from '../../../lib/api/researchPackets.js';
import { researchStudyReportsApi } from '../../../lib/api/researchStudyReports.js';
import { DataState, StateChip } from '../../../ui/Honesty';
import { studyHref } from '../study/studyModel.js';
import { CARD, FOCUS, H2, INPUT, MUTED, NOTICE, PRIMARY, SECONDARY, TAG, TAGS, TEXT_BTN } from '../study/StudyParts.jsx';
import { useRead } from './PacketPage.jsx';
import { BODY, DecisionLines, EYEBROW, ErrorLine, H1, LABEL, RecipientSummary, Stages } from './PacketParts.jsx';
import { PersonSelect } from './StudyPackets.jsx';
import { KIND_WORDS, bodyOf, byKind, day, decisionLine, formOf, namingWords, newItem, previewOf, stamp, workWords } from './packetRead.js';

const FIELD = 'flex flex-col gap-1';
const Text = ({ label, value, onChange, area, hint, ...rest }) => {
  const id = useId();
  const Tag = area ? 'textarea' : 'input';
  return (
    <div className={FIELD}><label className={LABEL} htmlFor={id}>{label}</label>
      <Tag id={id} className={INPUT} value={value} onChange={(e) => onChange(e.target.value)} {...(area ? { rows: area } : {})} aria-describedby={hint ? `${id}-h` : undefined} {...rest} />
      {hint ? <span id={`${id}-h`} className={MUTED}>{hint}</span> : null}</div>
  );
};

function Item({ item, n, people, onChange, onRemove }) {
  const id = useId();
  const set = (k) => (v) => onChange({ ...item, [k]: v });
  const name = `${KIND_WORDS[item.kind]} ${n}`;
  return (
    <fieldset className="flex flex-col gap-2.5 rounded-lg border border-axal-hairline p-3 dark:border-gray-700" data-testid={`desk-item-${item.key}`}>
      <legend className={`px-1 ${LABEL}`}>{name}</legend>
      {item.kind === 'evidence' ? (
        <>
          <Text label="Name" value={item.title} onChange={set('title')} maxLength={200} data-focus="first" />
          <Text label="Why it is here" value={item.body} onChange={set('body')} area={2} />
          <div className="grid gap-2.5 sm:grid-cols-[minmax(0,1fr)_170px]"><Text label="Source" value={item.source_label} onChange={set('source_label')} maxLength={300} /><Text label="Read on" type="date" value={item.source_date} onChange={set('source_date')} /></div>
          <Text label="Gap, if there is one" value={item.gap} onChange={set('gap')} maxLength={500} />
        </>
      ) : <Text label={item.kind === 'question' ? 'What is still open?' : 'What does this assume?'} value={item.body} onChange={set('body')} area={2} data-focus="first" />}
      {item.kind === 'question' ? (
        <div className="grid gap-2.5 sm:grid-cols-[minmax(0,1fr)_170px]">
          <div className={FIELD}><label className={LABEL} htmlFor={`${id}-o`}>Owner</label><PersonSelect id={`${id}-o`} people={people} value={item.owner_user_id == null ? '' : String(item.owner_user_id)} onChange={(v) => set('owner_user_id')(v ? Number(v) : null)} empty="Choose a person" /></div>
          <Text label="Due" type="date" value={item.due_on} onChange={set('due_on')} />
        </div>
      ) : null}
      <button type="button" className={`${TEXT_BTN} self-start`} onClick={onRemove} aria-label={`Remove ${name}`}>Remove</button>
    </fieldset>
  );
}

const Save = ({ area, onClick, children, primary, busy }) => <button type="button" className={`${primary ? PRIMARY : SECONDARY} self-start aria-disabled:opacity-50`} aria-disabled={busy ? 'true' : undefined} onClick={onClick} data-testid={`desk-${area}`}>{children}</button>;

const Problem = ({ problem, area, onReload, innerRef }) => (problem?.area !== area ? null : (
  <div ref={innerRef} tabIndex={-1} className={`flex flex-col items-start gap-2 ${FOCUS}`} data-testid={`desk-error-${area}`}>
    <ErrorLine>{problem.message}</ErrorLine>
    {problem.changed ? <><span className={MUTED}>What you typed is still here. Reading it again replaces it with what is saved.</span><button type="button" className={SECONDARY} onClick={onReload}>Read it again</button></> : null}
  </div>
));

function Desk({ projectUid, packet, archived, put, onReload, headRef }) {
  const [form, setForm] = useState(() => formOf(packet.draft));
  const [notes, setNotes] = useState(packet.notes ?? '');
  const [details, setDetails] = useState({ purpose: packet.purpose, recipient: packet.recipient ? String(packet.recipient.user_id) : '' });
  const [reviewer, setReviewer] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(null);
  const [problem, setProblem] = useState(null);
  const [said, setSaid] = useState('');
  const [reports, retryReports] = useRead(useCallback(() => researchStudyReportsApi.versions(projectUid), [projectUid]));
  const writing = useRef(false);
  const alive = useRef(true);
  const errorRef = useRef(null);
  const list = useRef(null);
  const added = useRef(null);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  useEffect(() => { if (problem) errorRef.current?.focus?.(); }, [problem]);
  // A new item starts with the cursor in it.
  useEffect(() => { const key = added.current; if (!key) return; added.current = null; document.querySelector?.(`[data-testid="desk-item-${key}"] [data-focus="first"]`)?.focus?.(); });

  const head = packet.versions[0];
  const last = head ? packet.decisions.find((d) => d.version === head.version && !d.reopened) ?? null : null;
  const closed = last && last.kind !== 'return';
  const next = (head?.version ?? 0) + 1;
  const people = packet.naming.state === 'ok' ? packet.naming.people : [];
  const nobody = namingWords(packet.naming);
  const who = packet.recipient?.name || 'the recipient';
  const dirty = JSON.stringify(bodyOf(form)) !== JSON.stringify(bodyOf(formOf(packet.draft)));

  /** One write at a time. `work` returns the packet the Worker answered with. */
  const during = async (area, work, done) => {
    if (writing.current) return;
    writing.current = true; setBusy(area); setProblem(null); setSaid('');
    try {
      const saved = await work();
      if (!alive.current) return;
      put(saved); done?.(saved);
    } catch (error) {
      if (alive.current) setProblem({ area, message: error?.message || 'It could not be saved. Try again.', changed: error?.code === 'packet_changed' });
    } finally { writing.current = false; if (alive.current) setBusy(null); }
  };
  const saveDraft = () => during('draft', () => researchPacketsApi.saveDraft(projectUid, packet.uid, packet.revision, bodyOf(form)), (p) => { setForm(formOf(p.draft)); setSaid('Draft saved.'); });
  const freeze = () => during('draft', async () => {
    let at = packet;
    if (dirty) { at = await researchPacketsApi.saveDraft(projectUid, packet.uid, packet.revision, bodyOf(form)); if (alive.current) put(at); }
    return researchPacketsApi.freeze(projectUid, packet.uid, at.revision);
  }, (p) => { setForm(formOf(p.draft)); setSaid(`Version ${p.versions[0].version} is frozen and with ${p.reviewer?.name ?? 'the reviewer'}.`); });
  const set = (k) => (v) => setForm((f) => ({ ...f, [k]: v }));
  const items = (change) => setForm((f) => ({ ...f, items: change(f.items) }));
  const owners = [packet.producer, ...people];

  return (
    <>
      <div className="flex flex-col gap-1">
        <span className={EYEBROW}>Decision packet</span>
        <h1 ref={headRef} tabIndex={-1} className={`${H1} ${FOCUS}`}>{packet.title}</h1>
        <p className={BODY}>{closed ? `${decisionLine(last)} by ${last.reviewer_name}` : head ? `Version ${head.version} frozen ${stamp(head.frozen_at)} · version ${next} is a draft` : 'Version 1 is a draft. Nobody else can read it yet.'}</p>
      </div>
      <p role="status" aria-live="polite" className={said ? NOTICE : 'sr-only'} data-testid="desk-said">{said}</p>
      <div className="grid items-start gap-4 lg:grid-cols-2">
        <div className="flex min-w-0 flex-col gap-4">
          {last?.kind === 'return' ? (
            <section className={CARD} aria-labelledby="desk-returned-h" data-testid="desk-returned">
              <h2 id="desk-returned-h" className={H2}><span aria-hidden="true">↩ </span>1 item returned</h2>
              <DecisionLines d={last} />
              <p className={MUTED}>The other items keep their place.</p>
            </section>
          ) : null}
          {closed && !archived ? (
            <section className={CARD} aria-labelledby="desk-reopen-h" data-testid="desk-reopen-card">
              <h2 id="desk-reopen-h" className={H2}>Reopen it</h2>
              <p className={MUTED}>The receipt and the time already recorded stay. The reviewer can then decide again, or you can freeze a new version.</p>
              <Text label="Reason" value={reason} onChange={setReason} area={2} maxLength={2000} />
              <Problem problem={problem} area="reopen" onReload={onReload} innerRef={errorRef} />
              <Save busy={busy} area="reopen" onClick={() => during('reopen', () => researchPacketsApi.reopen(projectUid, packet.uid, packet.revision, reason), () => { setReason(''); setSaid('Reopened.'); })}>{busy === 'reopen' ? 'Reopening…' : 'Reopen the packet'}</Save>
            </section>
          ) : null}
          <section className={CARD} aria-labelledby="desk-notes-h">
            <div className="flex flex-wrap items-center gap-2"><h2 id="desk-notes-h" className={H2}>Your notes</h2><StateChip kind="refused" label="Producer only" /></div>
            <Text label="Notes" value={notes} onChange={setNotes} area={3} maxLength={8000} readOnly={archived} hint="Never in the packet, the preview or anything another person reads." data-testid="desk-notes-text" />
            <Problem problem={problem} area="notes" onReload={onReload} innerRef={errorRef} />
            {archived ? null : <Save busy={busy} area="notes" onClick={() => during('notes', () => researchPacketsApi.saveNotes(projectUid, packet.uid, packet.revision, notes), () => setSaid('Notes saved.'))}>{busy === 'notes' ? 'Saving…' : 'Save notes'}</Save>}
          </section>
          <section className={CARD} aria-labelledby="desk-draft-h" data-testid="desk-draft-card">
            <h2 id="desk-draft-h" className={H2}>{closed ? 'The draft' : `Version ${next} · draft`}</h2>
            {closed ? <p className={MUTED}>Reopen the packet before you freeze another version.</p> : null}
            <fieldset disabled={archived} className="flex flex-col gap-3">
              <legend className="sr-only">The draft</legend>
              <div className={FIELD}>
                <label className={LABEL} htmlFor="desk-report">Draws on report version</label>
                {reports.status === 'failed' ? <DataState state="unavailable" what="The report versions" onRetry={retryReports} retryLabel="Try again" /> : (
                  <select id="desk-report" className={`${INPUT} min-h-[44px]`} value={form.report_version ?? ''} onChange={(e) => set('report_version')(e.target.value ? Number(e.target.value) : null)} data-testid="desk-report">
                    <option value="">{reports.status === 'loading' ? 'Loading…' : reports.value.versions?.length ? 'Choose a version' : 'No version taken yet: take one in the report first'}</option>
                    {(reports.value?.versions ?? []).map((v) => <option key={v.version} value={v.version}>Version {v.version} · taken {day(v.taken_at)}</option>)}
                  </select>
                )}
              </div>
              <Text label={`Summary for ${who}`} value={form.summary} onChange={set('summary')} area={4} maxLength={4000} data-testid="desk-summary" />
              <Text label="Next action" value={form.next_action} onChange={set('next_action')} area={2} maxLength={1000} />
              <div ref={list} className="flex flex-col gap-3">
                {['evidence', 'assumption', 'question'].map((kind) => (
                  <div key={kind} className="flex flex-col gap-2.5" role="group" aria-label={{ evidence: 'Evidence', assumption: 'Assumptions', question: 'Outstanding questions' }[kind]}>
                    {byKind(form.items, kind).map((i, n) => <Item key={i.key} item={i} n={n + 1} people={owners} onChange={(to) => items((all) => all.map((x) => (x.key === i.key ? to : x)))} onRemove={() => { items((all) => all.filter((x) => x.key !== i.key)); list.current?.querySelector?.(`[data-add="${kind}"]`)?.focus?.(); }} />)}
                    {archived ? null : <button type="button" data-add={kind} className={`${SECONDARY} self-start`} onClick={() => { const made = newItem(kind); added.current = made.key; items((all) => { const at = all.findLastIndex((x) => x.kind === kind); return at < 0 ? [...all, made] : [...all.slice(0, at + 1), made, ...all.slice(at + 1)]; }); }} data-testid={`desk-add-${kind}`}>Add {{ evidence: 'evidence', assumption: 'an assumption', question: 'a question' }[kind]}</button>}
                  </div>
                ))}
              </div>
              <Text label="Your time on this version, in minutes" value={form.work_minutes} onChange={set('work_minutes')} inputMode="numeric" hint={`Optional. Recorded so far: ${workWords(packet.work) ?? 'Not recorded'}.`} />
            </fieldset>
            <Problem problem={problem} area="draft" onReload={onReload} innerRef={errorRef} />
            {archived ? null : (
              <div className="flex flex-wrap gap-2">
                <Save busy={busy} area="draft" onClick={saveDraft}>{busy === 'draft' ? 'Saving…' : 'Save draft'}</Save>
                {closed ? null : <Save busy={busy} area="freeze" primary onClick={freeze}>Freeze version {next} and send to {packet.reviewer?.name ?? 'the reviewer'}</Save>}
              </div>
            )}
          </section>
        </div>
        <div className="flex min-w-0 flex-col gap-4">
          <div className="flex flex-col gap-1"><h2 className={H2}>What {who} will see</h2><p className={MUTED}><span className={`${TAG} ${TAGS.plain}`}><span aria-hidden="true">◇</span>Preview</span> {closed ? 'Of the draft, not of the frozen version.' : `Of the version ${next} draft, not frozen. This is what ${who} receives once you freeze it.`}</p></div>
          <RecipientSummary summary={previewOf(packet, form)} heading="h3" />
          <section className={CARD} aria-labelledby="desk-people-h">
            <h2 id="desk-people-h" className={H2}>Who it is for, and who decides</h2>
            {nobody ? <p className={NOTICE}>{nobody}</p> : null}
            <Text label="Purpose" value={details.purpose} onChange={(v) => setDetails((d) => ({ ...d, purpose: v }))} maxLength={500} readOnly={archived} />
            <div className={FIELD}><label className={LABEL} htmlFor="desk-recipient">Recipient</label><PersonSelect id="desk-recipient" people={people} keep={packet.recipient} disabled={archived} value={details.recipient} onChange={(v) => setDetails((d) => ({ ...d, recipient: v }))} empty="Not chosen yet" /><span className={MUTED}>A change applies from the next version you freeze. Someone you replace loses access at once.</span></div>
            <Problem problem={problem} area="details" onReload={onReload} innerRef={errorRef} />
            {archived ? null : <Save busy={busy} area="details" onClick={() => during('details', () => researchPacketsApi.saveDetails(projectUid, packet.uid, packet.revision, { purpose: details.purpose, recipient_user_id: details.recipient ? Number(details.recipient) : null }), () => setSaid('Purpose and recipient saved.'))}>{busy === 'details' ? 'Saving…' : 'Save'}</Save>}
            <p className={BODY}>Reviewer: <b>{packet.reviewer?.name ?? 'no longer recorded'}</b></p>
            {archived || nobody ? null : (
              <>
                <div className={FIELD}><label className={LABEL} htmlFor="desk-reviewer">Name someone else</label><PersonSelect id="desk-reviewer" people={people.filter((p) => p.user_id !== packet.reviewer?.user_id)} value={reviewer} onChange={setReviewer} empty="Choose a person" /></div>
                <Problem problem={problem} area="reviewer" onReload={onReload} innerRef={errorRef} />
                <Save busy={busy} area="reviewer" onClick={() => during('reviewer', () => researchPacketsApi.nameReviewer(projectUid, packet.uid, packet.revision, reviewer ? Number(reviewer) : null), (p) => { setReviewer(''); setSaid(`${p.reviewer.name} is the reviewer now.`); })}>{busy === 'reviewer' ? 'Saving…' : 'Replace the reviewer'}</Save>
              </>
            )}
          </section>
          <Stages stages={packet.stages} />
          <section className={CARD} aria-labelledby="desk-loop-h" data-testid="desk-loop">
            <h2 id="desk-loop-h" className={H2}>The loop so far</h2>
            {packet.versions.length ? (
              <ol className="flex flex-col gap-3">
                {[...packet.versions].reverse().map((v) => (
                  <li key={v.version} className={`flex flex-col gap-1.5 ${BODY}`}><span><b>Version {v.version}</b> frozen {stamp(v.frozen_at)} · {v.work_minutes == null ? 'time not recorded' : workWords({ minutes: v.work_minutes })}</span>
                    {packet.decisions.filter((d) => d.version === v.version).reverse().map((d) => <DecisionLines key={d.receipt_uid} d={d} rubricSize={v.rubric.length} />)}</li>
                ))}
              </ol>
            ) : <p className={MUTED}>No version frozen yet.</p>}
          </section>
        </div>
      </div>
    </>
  );
}

export default function PacketDesk({ projectUid, uid, archived }) {
  const [read, load, setRead] = useRead(useCallback(() => researchPacketsApi.open(projectUid, uid), [projectUid, uid]));
  const [round, setRound] = useState(0);
  const head = useRef(null);
  const again = async () => { await load(); setRound((n) => n + 1); };
  useEffect(() => { if (round) head.current?.focus?.(); }, [round]);
  const back = <nav aria-label="Breadcrumb" className={MUTED}><Link className="font-bold text-violet-700 hover:underline dark:text-violet-300" to={studyHref(projectUid, 'report')}>Report and monitoring</Link> / <b aria-current="page">Decision packet</b></nav>;
  return (
    <div className="flex flex-col gap-4" data-testid="packet-desk">
      {back}
      {read.status === 'loading' ? <section className={CARD} aria-busy="true"><DataState state="loading" size="block" /></section> : null}
      {read.status === 'failed' && read.error?.status === 404 ? <section className={CARD} data-testid="desk-gone"><h1 ref={head} tabIndex={-1} className={H2}>This study has no such packet.</h1></section> : null}
      {read.status === 'failed' && read.error?.status !== 404 ? <DataState state="unavailable" size="block" what="This packet" claim="The packet could not be read. That is not a sign it is empty." retryLabel="Try again" onRetry={again} data-testid="desk-unavailable" /> : null}
      {read.status === 'ok' ? <Desk key={round} projectUid={projectUid} packet={read.value} archived={archived} headRef={head} onReload={again} put={(value) => setRead({ status: 'ok', value })} /> : null}
    </div>
  );
}
