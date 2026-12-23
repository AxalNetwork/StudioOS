/**
 * D6885 (#6885, canvas D6294): Eadwyn's proposals on a diligence case, each beside the record it is about: the case
 * summary (DDL20), request drafts (DDL21), memo drafts (DDL22), and a reviewer's own section (DDL23).
 *
 * EADWYN PROPOSES AND CITES; THE MEMBER DECIDES. Nothing runs until a press. A summary kept is the member's own
 * note and changes no case record. A request goes only when the member sends it, through the case's own route. A
 * memo draft goes into the part's field, and only Save memo saves. No verdict is ever suggested. The cards live on
 * the page because the rail takes no button that runs anything (owner, 29 Nov); it lists what waits.
 *
 * Who sees which is the case read's `allowed` and `scoped`; the Worker decides again on every run (D6884).
 */
import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { dd } from '../../lib/api';
import { useAuth } from '../../hooks/useAuthSync';
import { caseHref } from './ddModel.js';
import { caseRefusal, composeBody, may, maySection } from './ddCaseModel.js';
import { btnCls, inputCls, muted, primaryCls } from './DdUi.jsx';
import { useDdEadwyn } from './useDdEadwyn.js';
import {
  MEMO, REQUESTS, SECTION, SUMMARY, countLine, intoMemo, madeAt, mySections, requestDraft, sourceView, summaryGroups, untouched,
} from './ddEadwynModel.js';

const CARD = 'flex flex-col gap-2.5 rounded-xl border border-violet-200 bg-violet-50/50 p-4 text-gray-900 dark:border-violet-900 dark:bg-violet-950/20 dark:text-gray-100';
const EYE = 'text-[10.5px] font-extrabold uppercase tracking-[.08em] text-violet-800 dark:text-violet-200';
const LINK = 'font-semibold text-violet-700 underline dark:text-violet-300';
const CHIP = 'rounded border px-1.5 py-0.5 text-[10.5px] font-bold';
const today = () => new Date().toISOString().slice(0, 10);
const recordOf = (uid) => `dd_case:${uid}`;

/** The card every proposal is drawn in: its name, its state in a word, what was said, and the run. */
export function EadwynCard({ title, ead, testId, run, again = 'Refresh', empty, reads, children, foot, canRun = true }) {
  const { state, at, busy, note } = ead;
  return (
    <section className={CARD} aria-label={`Eadwyn: ${title}`} data-testid={testId} data-state={state}>
      <div className="flex flex-wrap items-center gap-2">
        <h3 className={`m-0 ${EYE}`}><span aria-hidden="true">✦ </span>Eadwyn · {title}</h3>
        {state === 'open' ? <span className={`${CHIP} border-violet-300 text-violet-800 dark:border-violet-700 dark:text-violet-200`} data-testid={`${testId}-chip`}>Proposal · not saved</span> : null}
        {state === 'kept' ? <span className={`${CHIP} border-gray-300 text-gray-700 dark:border-gray-600 dark:text-gray-200`} data-testid={`${testId}-chip`}>Kept · only you see it</span> : null}
      </div>
      {state === 'loading' ? <p role="status" className={`m-0 text-[13px] ${muted}`}>Reading…</p> : null}
      {state === 'unreadable' ? (
        <p role="alert" className="m-0 text-[13px]" data-testid={`${testId}-unreadable`}>Unavailable: your earlier proposals could not be read. That is not a claim that there are none.{' '}
          <button type="button" className={`${LINK} min-h-11 md:min-h-0`} onClick={ead.reload}>Try again</button></p>
      ) : null}
      {state === 'empty' ? <Nothing testId={testId} /> : null}
      {state === 'none' ? <p className={`m-0 text-[13px] ${muted}`}>{empty}</p> : null}
      {children}
      {note ? (
        <p role="alert" className="m-0 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-[12.5px] text-amber-900 dark:border-amber-700 dark:bg-amber-950/40 dark:text-amber-200" data-testid={`${testId}-note`}>
          {note.text}{note.link ? <> <Link to={note.link.href} className="font-semibold underline">{note.link.label}</Link></> : null}
        </p>
      ) : null}
      {canRun && state !== 'loading' && state !== 'empty' ? (
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" className={btnCls} aria-busy={busy === 'run' || undefined} onClick={() => ead.run()} data-testid={`${testId}-run`}>{busy === 'run' ? 'Eadwyn is reading…' : state === 'open' || state === 'kept' ? again : run}</button>
          {at && madeAt(at) ? <span className={`text-[12px] ${muted}`}>{state === 'kept' ? 'Kept' : 'Made'} <span className="font-mono">{madeAt(at)}</span></span> : null}
        </div>
      ) : null}
      <p className={`m-0 text-[12px] ${muted}`}>{reads}{foot ? ` ${foot}` : ''}</p>
    </section>
  );
}

/** An untouched case: nothing to summarise, and a risk that is Not recorded, never Green (DDL25). */
function Nothing({ testId }) {
  return (
    <div role="status" className="text-[13px]" data-testid={`${testId}-nothing`}>
      <b className="block">Nothing to summarise yet</b>
      <span className={muted}>No item, flag, request or verdict is recorded. Risk: Not recorded.</span>
    </div>
  );
}

function Lines({ rows, data, base, uid }) {
  return (
    <ul className="m-0 flex list-none flex-col gap-2 p-0">
      {rows.map((r) => (
        <li key={r.uid} className="text-[13px] leading-relaxed">{r.text}
          <span className={`block text-[12px] ${muted}`}>{(r.citations || []).map((c, i) => {
            const s = sourceView(c.source, data);
            return <React.Fragment key={`${c.source}-${i}`}>{i ? '; ' : ''}{s.tab ? <Link to={caseHref(base, uid, s.tab)} className={LINK}>{s.text}</Link> : s.text}</React.Fragment>;
          })}</span>
        </li>
      ))}
    </ul>
  );
}

function KeepOrDiscard({ ead, testId }) {
  if (ead.state !== 'open') return null;
  return (
    <div className="flex flex-wrap gap-2">
      <button type="button" className={btnCls} onClick={() => ead.decideAll('accept')} data-testid={`${testId}-keep`}>{ead.busy === 'accept' ? 'Keeping…' : 'Keep as my note'}</button>
      <button type="button" className={btnCls} onClick={() => ead.decideAll('discard')} data-testid={`${testId}-discard`}>{ead.busy === 'discard' ? 'Discarding…' : 'Discard'}</button>
    </div>
  );
}

/** DDL20: what is worked, what is open and what blocks Proceed, each line naming its source. */
export function CaseSummary({ uid, data, base, api }) {
  const bare = untouched(data);
  const ead = useDdEadwyn({ option: SUMMARY, record: recordOf(uid), body: { case_uid: uid }, match: { section_id: '' }, off: bare, api });
  const id = 'dd-eadwyn-summary';
  const shown = bare ? { ...ead, state: 'empty', note: null } : ead;
  const groups = ead.rows.length ? summaryGroups(ead.rows, data) : [];
  return (
    <EadwynCard title="Case summary" ead={shown} testId={id} run="Summarise this case" reads="Reads this case only."
      foot="It never reads the subject’s email or legal name, and it decides nothing." empty="Eadwyn can say what is worked, what is open and what blocks Proceed, with the record behind each line.">
      {!bare && groups.map((g) => (
        <div key={g.key} data-testid={`${id}-${g.key}`}>
          <h4 className="m-0 mb-1 text-[13px] font-bold">{g.key === 'blocks' ? <span aria-hidden="true">⊘ </span> : null}{g.title}</h4>
          <Lines rows={g.rows} data={data} base={base} uid={uid} />
        </div>
      ))}
      {!bare && groups.some((g) => g.key === 'blocks') ? <Link to={caseHref(base, uid, 'flags')} className={`${primaryCls} self-start no-underline`} data-testid={`${id}-open-blocking`}>Open what blocks Proceed</Link> : null}
      {bare ? null : <KeepOrDiscard ead={ead} testId={id} />}
    </EadwynCard>
  );
}

/** DDL21: one founder-safe draft per pending or flagged item. Send is the member's own, through the case's route. */
export function RequestDrafts({ uid, data, open, onSent, api, createRequest = dd.createRequest }) {
  const ead = useDdEadwyn({ option: REQUESTS, record: recordOf(uid), body: { case_uid: uid }, api });
  const [sending, setSending] = useState(null);
  const id = 'dd-eadwyn-requests';
  const drafts = ead.state === 'open' ? ead.rows.map((r) => ({ ...requestDraft(r, data), row: r })) : [];
  // Sent is sent: the draft leaves the card even when marking it decided fails, so it cannot go twice.
  const settle = (d, decision, payload) => { ead.drop([d.uid]); Promise.resolve((api || ead.api)?.decide?.(d.uid, decision, payload)).catch(() => {}); };
  const send = async (d) => {
    if (sending) return;
    const r = composeBody({ title: d.title, details: d.text, sectionId: d.sectionId }, today());
    if (r.error) { ead.setNote({ text: r.error }); return; }
    setSending(d.uid); ead.setNote(null);
    try { await createRequest(uid, r.body); } catch (e) {
      ead.setNote({ text: `The request was not sent. The draft is kept and nothing reached the subject. ${caseRefusal(e, '')}`.trim() }); setSending(null); return;
    }
    setSending(null); settle(d, 'accept'); onSent?.('The request is sent to the subject.');
  };
  const edit = (d) => open('compose', { initial: { title: d.title, details: d.text, sectionId: d.sectionId }, onSent: (body) => settle(d, 'edit', { ...d.row, uid: undefined, text: body.details || d.text }) });
  return (
    <EadwynCard title="Request drafts" ead={ead} testId={id} run="Draft requests from pending and flagged items" again="Draft again" reads="Reads this case’s item titles only."
      foot="The subject sees the request’s words, never the case, a flag or a verdict." empty="Eadwyn can draft one request for each pending or flagged item, in words the subject can read.">
      {drafts.length ? <p className="m-0 text-[12.5px] font-semibold">Nothing is sent until you send it.</p> : null}
      {drafts.map((d, i) => (
        <article key={d.uid} aria-label={`Draft ${i + 1}: ${d.title}`} data-testid={`${id}-draft-${d.uid}`} className="flex flex-col gap-1.5 rounded-lg border border-axal-hairline bg-white p-3 dark:border-gray-700 dark:bg-gray-900">
          <b className="text-[13.5px]">{d.title}</b>
          <p className="m-0 whitespace-pre-wrap text-[13px]">{d.text}</p>
          <p className={`m-0 text-[12px] ${muted}`}>{d.section} · from {d.from}</p>
          {d.stale ? <p className="m-0 text-[12.5px] font-semibold text-amber-900 dark:text-amber-200" data-testid={`${id}-stale-${d.uid}`}><span aria-hidden="true">◷ </span>Out of date. {d.stale}</p> : null}
          <div className="flex flex-wrap gap-2">
            {d.stale ? null : <button type="button" className={primaryCls} aria-label={`Send: ${d.title}`} onClick={() => send(d)}>{sending === d.uid ? 'Sending…' : 'Send'}</button>}
            {d.stale ? null : <button type="button" className={btnCls} aria-label={`Edit: ${d.title}`} onClick={() => edit(d)}>Edit</button>}
            <button type="button" className={btnCls} aria-label={`Discard: ${d.title}`} onClick={() => ead.decide(d.uid, 'discard')}>Discard</button>
          </div>
        </article>
      ))}
    </EadwynCard>
  );
}

/** DDL22: the memo's four drafts, held once for the four parts; `MemoDraft` draws each beside its field. */
export function useMemoDrafts({ uid, off, api }) { return useDdEadwyn({ option: MEMO, record: recordOf(uid), body: { case_uid: uid }, off, api }); }
export function MemoDraftsCard({ ead, writes }) {
  return (
    <EadwynCard title="Memo drafts" ead={ead} testId="dd-eadwyn-memo" run="Draft the memo" again="Draft again" reads="Reads this case and its saved memo."
      foot={writes ? 'A draft goes into its field when you press Use. Only Save memo saves.' : 'You read the drafts. Only the lead or an Admin writes the memo.'} empty="Eadwyn can draft each of the memo’s four parts from what this case records.">
      {ead.state === 'open' ? <p className="m-0 text-[13px]">{ead.rows.length} {ead.rows.length === 1 ? 'part is' : 'parts are'} drafted, each beside its field.</p> : null}
    </EadwynCard>
  );
}
export function MemoDraft({ ead, part, label, data, writes, current, onPut, savedAt }) {
  const row = ead.state === 'open' ? ead.rows.find((r) => r.part === part) : null;
  const [text, setText] = useState(null);
  const [error, setError] = useState(null);
  if (!row) return null;
  const id = `dd-memo-draft-${part}`;
  const words = text ?? row.text;
  const put = async () => {
    const r = intoMemo(current, words.trim());
    if (r.error) { setError(r.error); return; }
    setError(null); onPut(r.text);
    const { uid, ...payload } = row;
    await ead.decide(uid, text == null ? 'accept' : 'edit', text == null ? undefined : { ...payload, text: words.trim() });
  };
  return (
    <div className="mt-2 flex flex-col gap-1.5 rounded-lg border border-violet-200 bg-violet-50/50 p-3 dark:border-violet-900 dark:bg-violet-950/20" data-testid={id}>
      <div className="flex items-center justify-between gap-2"><span className={EYE}><span aria-hidden="true">✦ </span>Draft · {label}</span><span className={`font-mono text-[11.5px] ${muted}`}>{countLine(words)}</span></div>
      {text == null ? <p className="m-0 whitespace-pre-wrap text-[13px]">{row.text}</p>
        : <textarea rows={4} aria-label={`Edit the draft: ${label}`} className={inputCls} value={text} onChange={(e) => setText(e.target.value)} data-testid={`${id}-text`} />}
      <p className={`m-0 text-[12px] ${muted}`}>Used: {(row.citations || []).map((c) => sourceView(c.source, data).text).join('; ')}</p>
      {savedAt && row.base_revision !== savedAt ? <p className="m-0 text-[12px] font-semibold text-amber-900 dark:text-amber-200">The memo was saved after this draft was made.</p> : null}
      {error ? <p role="alert" className="m-0 text-[12.5px] text-red-700 dark:text-red-300">{error}</p> : null}
      {writes ? (
        <div className="flex flex-wrap gap-2">
          <button type="button" className={btnCls} aria-label={`Use the draft: ${label}`} onClick={put}>{String(current || '').trim() ? 'Add below my text' : 'Use this draft'}</button>
          {text == null ? <button type="button" className={btnCls} aria-label={`Edit the draft: ${label}`} onClick={() => setText(row.text)}>Edit</button> : null}
          <button type="button" className={btnCls} aria-label={`Discard the draft: ${label}`} onClick={() => ead.decide(row.uid, 'discard')}>Discard</button>
        </div>
      ) : <span className={`text-[12px] ${muted}`}>Read only for you</span>}
    </div>
  );
}

/** DDL23: a reviewer's own section, or an observer's reading of it. */
function SectionCards({ uid, data, base, mine, open, api }) {
  const { id: sectionId, section, observer, nda } = mine;
  const record = recordOf(uid);
  const sum = useDdEadwyn({ option: observer ? SUMMARY : SECTION, record, body: { case_uid: uid, section_id: sectionId }, match: observer ? { section_id: sectionId } : { section_id: sectionId, mode: 'summary' }, api });
  const verdict = !observer && maySection(data, 'verdict', sectionId) && data.case.status !== 'archived';
  const vn = useDdEadwyn({ option: SECTION, record, body: { case_uid: uid, section_id: sectionId, mode: 'verdict_note' }, match: { section_id: sectionId, mode: 'verdict_note' }, off: !verdict || !nda, api });
  const words = vn.rows.map((r) => r.text).join('\n\n');
  const a = `dd-eadwyn-section-${sectionId}`; const b = `dd-eadwyn-verdict-${sectionId}`;
  return (
    <>
      <EadwynCard title={`Summary · ${section.title}`} ead={sum} testId={a} run="Summarise my section" reads="Reads your section only." foot={observer ? 'Observers read this section and do not record its verdict.' : null}
        empty="Eadwyn can say what is worked and what is still open in your section.">
        {sum.rows.length ? <Lines rows={sum.rows} data={data} base={base} uid={uid} /> : null}
        <KeepOrDiscard ead={sum} testId={a} />
      </EadwynCard>
      {verdict && !nda ? <p className={`m-0 text-[12.5px] ${muted}`} data-testid={`${b}-nda`}>Eadwyn can draft your verdict note once your signed NDA is on file.</p> : null}
      {verdict && nda ? (
        <EadwynCard title="My verdict note" ead={vn} testId={b} run="Draft my verdict note" again="Draft again" reads="Reads your section only." foot="No verdict is suggested. You choose it, and edit this note, in Record verdict."
          empty="Eadwyn can draft the note that goes with your verdict, from what your section records.">
          {vn.rows.length ? <Lines rows={vn.rows} data={data} base={base} uid={uid} /> : null}
          {vn.state === 'open' ? (
            <div className="flex flex-wrap gap-2">
              <button type="button" className={btnCls} onClick={() => open('verdict', { section, notes: words, after: () => vn.decideAll('accept') })} data-testid={`${b}-use`}>Use in Record verdict</button>
              <button type="button" className={btnCls} onClick={() => vn.decideAll('discard')} data-testid={`${b}-discard`}>Discard</button>
            </div>
          ) : null}
        </EadwynCard>
      ) : null}
    </>
  );
}
export function MySections({ uid, data, base, open, viewerId, api }) {
  const auth = useAuth();
  const list = mySections(data, viewerId ?? auth?.user?.id);
  if (!list.length) return null;
  return <div className="mb-5 grid items-start gap-3 lg:grid-cols-2" data-testid="dd-eadwyn-mine">{list.map((m) => <SectionCards key={m.id} uid={uid} data={data} base={base} mine={m} open={open} api={api} />)}</div>;
}

/** Whether the deal team's request drafts are offered: the same rule as Compose request. */
export const draftsOffered = (data) => may(data, 'requests') && data.case.status !== 'archived';
