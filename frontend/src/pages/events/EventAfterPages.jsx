// D10645 part 3 (#10645), boards EVD-03 to EVD-05, EVD-08 to EVD-10 and EVD-12 to EVD-16: one event's field notes, follow-up
// queue and 30-day review, under the event in Past (owner question 1, option A). Notes are the member's own until they share
// one with a venture's team (question 2, A), and a missed meeting is not eligible (question 3, A). Part 4 links a question
// to the member's own decision packet (#10613), whose reviewer's decision says whether the answer is accepted.
import React, { useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Unreadable, actionGhost, actionPrimary } from '../../ui';
import { CARD, viewerZone } from './MyEventsCard';
import { eventLocalInput } from './eventTimeModel';
import { EndDialog } from './EventBriefCard';
import { EYEBROW, FIELD, INK, KindTag, LINK, Labelled, MUTED, NotRecorded, OnlyYou, SaveDialog, StateChip, VenturesUnread, useOwn } from './EventBriefParts';
import {
  FOLLOW_STATUS, KINDS, QUESTION_NAMES, answerChip, answerLine, briefHref, choiceLabel, clockWords, commercialOf, dayWords, daysWords, decisionChip, groupsOf, instantIn, kindOf, moneyWords, noteLine, permittedFor, queueOf, researchOf, reviewClosed, viewHref, whenWords,
} from './eventBriefModel';

const zoneOf = (brief) => brief?.date?.timezone || viewerZone() || 'UTC';
const count = (n) => `${n} ${n === 1 ? 'note' : 'notes'}`;

function NoteDialog({ brief, start = 'observation', organisation = '', ventures, venturesRead, api, now, onClose, onDone }) {
  const zone = zoneOf(brief);
  const [f, set] = useState({ kind: start, body: '', organisation, question: '', at: eventLocalInput(new Date(now).toISOString(), zone), how: '', for: '', share: false, venture: '' });
  // Read when it is used: the ventures can arrive while this is open.
  const venture = f.venture || String(ventures[0]?.id ?? '');
  const put = (k) => (e) => set((x) => ({ ...x, [k]: e.target.value }));
  const kind = kindOf(f.kind), needsOrg = f.kind !== 'observation';
  const hold = !f.body.trim() ? 'Write the note first.' : needsOrg && !f.organisation.trim() ? 'Name the organisation.' : f.kind === 'next_step' && (!f.how.trim() || !f.for.trim()) ? 'Say how they agreed and what for.' : null;
  const save = async () => {
    const at = instantIn(f.at, zone);
    if (!at) throw new Error(`That time does not exist in ${zone}.`);
    const { note } = await api.addNote(brief.uid, {
      kind: f.kind, body: f.body.trim(), happened_at: at, timezone: zone, ...(f.organisation.trim() ? { organisation: f.organisation.trim() } : {}), ...(f.question === '' ? {} : { question: Number(f.question) }),
      ...(f.kind === 'next_step' ? { permitted_how: f.how.trim(), permitted_for: f.for.trim() } : {}),
    });
    if (f.share && venture) {
      try { await api.shareNote(note.uid, Number(venture)); } catch (e) { onDone(`Note saved, private to you. It was not shared: ${e?.message || 'the share could not be saved.'}`); return; }
      onDone('Note saved and shared with your team.'); return;
    }
    onDone('Note saved. Private to you.');
  };
  return (
    <SaveDialog title="New field note" sub={f.share ? 'Your venture’s team will see this note.' : 'Only you. Private by default; share later if you choose.'} action="Save note" hold={hold} onSave={save} onClose={onClose} testId="event-note-dialog">
      <fieldset className="m-0 border-0 p-0"><legend className={`mb-1.5 p-0 ${EYEBROW}`}>What is it?</legend>
        <div className="grid grid-cols-3 gap-2">{KINDS.filter((k) => k.key !== 'badge_scan').map((k) => (
          <label key={k.key} className={`flex flex-col items-center gap-1 rounded-[10px] border p-2.5 text-center text-[12.5px] font-bold ${INK} ${f.kind === k.key ? 'border-2 border-axal-violet bg-violet-50 dark:border-violet-400 dark:bg-violet-950/40' : 'border-axal-hairline dark:border-gray-700'}`}>
            <input type="radio" name="event-note-kind" className="sr-only" checked={f.kind === k.key} onChange={() => set((x) => ({ ...x, kind: k.key }))} data-testid={`event-note-kind-${k.key}`} /><span aria-hidden="true">{k.glyph}</span>{k.label}
          </label>))}</div>
        <p className={`m-0 mt-1.5 text-[12.5px] ${MUTED}`}>{kind.line}</p>
      </fieldset>
      <Labelled label={kind.ask}>{(id) => <textarea id={id} rows={3} maxLength={2000} value={f.body} onChange={put('body')} className={FIELD} data-testid="event-note-body" />}</Labelled>
      {f.kind === 'next_step' ? (<>
        <Labelled label="How did they agree?" hint="Such as said in person">{(id) => <input id={id} maxLength={300} value={f.how} onChange={put('how')} className={FIELD} data-testid="event-note-how" />}</Labelled>
        <Labelled label="What did they agree to?" hint="Such as one call about downtime costs">{(id) => <input id={id} maxLength={300} value={f.for} onChange={put('for')} className={FIELD} data-testid="event-note-for" />}</Labelled>
      </>) : null}
      <Labelled label={needsOrg ? 'Organisation' : 'Organisation, if any'}>{(id) => <input id={id} maxLength={200} value={f.organisation} onChange={put('organisation')} className={FIELD} data-testid="event-note-org" />}</Labelled>
      <Labelled label="When" hint={`In ${zone} time`}>{(id) => <input id={id} type="datetime-local" value={f.at} onChange={put('at')} className={FIELD} />}</Labelled>
      {brief.questions?.length ? (
        <Labelled label="Answers which question?">{(id) => <select id={id} value={f.question} onChange={put('question')} className={FIELD}><option value="">None of them</option>{brief.questions.map((q) => <option key={q.index} value={q.index}>{QUESTION_NAMES[q.index]}: {q.text}</option>)}</select>}</Labelled>
      ) : null}
      {ventures.length ? (
        <div className="flex flex-col gap-1.5">
          <label className={`flex items-center gap-2 text-[13px] font-bold ${INK}`}><input type="checkbox" checked={f.share} onChange={(e) => set((x) => ({ ...x, share: e.target.checked }))} data-testid="event-note-share" />Share with your team</label>
          <span className={`text-[12.5px] ${MUTED}`}>{f.share ? 'On. You can take it back at any time.' : 'Off. The note stays yours until you turn this on.'}</span>
          {f.share && ventures.length > 1 ? <select aria-label="Venture" value={venture} onChange={put('venture')} className={FIELD}>{ventures.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}</select> : null}
        </div>
      ) : <VenturesUnread read={venturesRead} />}
    </SaveDialog>
  );
}

/** EVD-14. The organisation is typed from the badge: no badge format is agreed, so no camera reads one yet. */
function BadgeDialog({ brief, api, now, onClose, onDone }) {
  const [org, setOrg] = useState('');
  return (
    <SaveDialog title="Record a badge" sub="Type the organisation on the badge." action="Keep the organisation" hold={org.trim() ? null : 'Type the organisation first.'} onClose={onClose} testId="event-badge-dialog"
      onSave={async () => { const { note } = await api.addNote(brief.uid, { kind: 'badge_scan', organisation: org.trim(), happened_at: new Date(now).toISOString(), timezone: zoneOf(brief) }); onDone(`${note.organisation} recorded from the badge. A scan grants no permission to contact anyone.`); }}>
      <Labelled label="Organisation">{(id) => <input id={id} maxLength={200} value={org} onChange={(e) => setOrg(e.target.value)} className={FIELD} data-testid="event-badge-org" />}</Labelled>
      <p className={`m-0 text-[13px] ${INK}`}>The person’s name and contact details are not kept.</p>
      <p className="m-0 rounded-[10px] border border-amber-700 bg-amber-50 px-3 py-2 text-[13px] text-amber-900 dark:bg-amber-950/30 dark:text-amber-200"><b>A scan grants no permission to contact anyone.</b> To follow up, record how they agreed to be contacted and for what.</p>
    </SaveDialog>
  );
}

function ShareDialog({ note, ventures, api, onClose, onDone }) {
  const [venture, setVenture] = useState(String(ventures[0]?.id ?? ''));
  return (
    <SaveDialog title="Share this note" sub="The venture’s founder and team can read it. Outside advisors cannot." action="Share with the team" onClose={onClose} testId="event-share-dialog"
      onSave={async () => { await api.shareNote(note.uid, Number(venture)); onDone('Note shared with your team. You can take it back at any time.'); }}>
      <Labelled label="Venture">{(id) => <select id={id} value={venture} onChange={(e) => setVenture(e.target.value)} className={FIELD}>{ventures.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}</select>}</Labelled>
      <p className={`m-0 text-[12.5px] ${MUTED}`}>They see the note, its time and its organisation. Your questions, this brief and the event stay private.</p>
    </SaveDialog>
  );
}

function MergeDialog({ brief, api, onClose, onDone }) {
  const orgs = brief.organisations ?? [];
  const [from, setFrom] = useState('');
  const [into, setInto] = useState('');
  const pick = (label, value, set) => <Labelled label={label}>{(id) => <select id={id} value={value} onChange={(e) => set(e.target.value)} className={FIELD}><option value="">Choose</option>{orgs.map((o) => <option key={o.key} value={o.spellings[0]}>{o.spellings[0]}</option>)}</select>}</Labelled>;
  return (
    <SaveDialog title="Same organisation" sub="Two names for one organisation become one, with one follow-up." action="Merge them" hold={!from || !into ? 'Choose both names.' : from === into ? 'Choose two different names.' : null} onClose={onClose} testId="event-merge-dialog"
      onSave={async () => { const r = await api.merge(brief.uid, { from, into }); onDone(r.reminders_merged ? `${r.reminders_merged} reminders merged into one for ${into}.` : `${from} and ${into} are now one organisation.`); }}>
      {pick('This name', from, setFrom)}{pick('Is the same as', into, setInto)}
      <p className={`m-0 text-[12.5px] ${MUTED}`}>Notes keep the name they were written with. A merge cannot be undone here.</p>
    </SaveDialog>
  );
}

function NoteItem({ note, ventures, onAct }) {
  const s = note.sharing ?? {}, venture = ventures.find((v) => v.id === s.project_id)?.name;
  return (
    <li className="flex flex-col gap-1.5 border-t border-axal-hairline py-3 dark:border-gray-800" data-testid="event-note" data-kind={note.kind}>
      <span className="flex flex-wrap items-center gap-2"><KindTag kind={note.kind} /><span className={`font-mono text-[12px] ${MUTED}`}>{noteLine(note)}</span></span>
      {note.kind === 'badge_scan' ? <span className={`text-[13.5px] ${INK}`}>Organisation read from the badge. <b>A scan grants no permission to contact anyone.</b></span> : <span className={`whitespace-pre-line text-[13.5px] ${INK}`}>{note.body}</span>}
      {note.permission ? <span className={`text-[12.5px] ${INK}`}>Permitted: <b>{note.permission.how}</b> · for <b>{note.permission.for}</b></span> : null}
      {s.state === 'revoked' ? <span className="flex flex-col gap-1"><StateChip glyph="↺" tone="ink" label={`Sharing revoked ${dayWords(s.at)}`} /><span className={`text-[12.5px] ${MUTED}`}>You shared this with a team, then took it back. It is only yours again.</span></span> : null}
      <span className="flex flex-wrap gap-3 text-[12.5px]">
        {s.state === 'team' ? <><span className={MUTED}>Shared with {venture ? `the ${venture} team` : 'a venture’s team'}</span><button type="button" className={LINK} onClick={() => onAct('revoke', note)}>Stop sharing</button></>
          : ventures.length ? <button type="button" className={LINK} onClick={() => onAct('share', note)}>Share with your team</button> : null}
        <button type="button" className={LINK} onClick={() => onAct('delete', note)}>Delete note</button>
      </span>
    </li>
  );
}

function Notes({ brief, ventures, onOpen, onAct }) {
  const groups = groupsOf(brief);
  return (
    <div className="grid items-start gap-4 lg:grid-cols-3">
      <div className="flex flex-col gap-3.5 lg:col-span-2" data-testid="event-notes">
        {groups.length ? groups.map((g) => (
          <section key={g.key ?? 'none'} className={`${CARD} px-4 pt-3.5`} data-testid="event-org">
            <div className="flex flex-wrap items-center gap-2 pb-2.5"><h3 className={`m-0 text-[14.5px] font-extrabold ${INK}`}>{g.name}</h3>
              {g.spellings.length > 1 ? <><StateChip glyph="⧉" label={`1 organisation · ${g.spellings.length} spellings merged`} /><span className={`text-[12px] ${MUTED}`}>{g.spellings.join(', ')}</span></> : null}
              {g.notes.every((n) => n.kind === 'badge_scan') ? <span className={`text-[12px] ${MUTED}`}>Person: not kept on the note</span> : null}</div>
            <ul className="m-0 list-none p-0">{g.notes.map((n) => <NoteItem key={n.uid} note={n} ventures={ventures} onAct={onAct} />)}</ul>
            {g.permission === 'not_recorded' ? (
              <p className={`m-0 flex flex-wrap items-center gap-2 border-t border-axal-hairline py-3 text-[12.5px] dark:border-gray-800 ${INK}`}><span className={EYEBROW}>Permitted next step</span><NotRecorded /><button type="button" className={LINK} onClick={() => onOpen('note', { start: 'next_step', organisation: g.name })}>Record how they agreed to be contacted</button></p>
            ) : null}
          </section>
        )) : <p className={`${CARD} m-0 p-5 text-[13px] ${MUTED}`} data-testid="event-notes-none">No field notes yet for this event. A note is private to you until you share it.</p>}
      </div>
      <div className="flex flex-col gap-3.5">
        <section className={`${CARD} p-4`}><h3 className={`m-0 mb-1.5 text-[14px] font-extrabold ${INK}`}>Who sees a field note</h3><p className={`m-0 text-[13px] ${MUTED}`}>Only you, until you share it. A note can be shared with your venture’s team and taken back. No note reaches a public listing or a shared directory.</p></section>
        {brief.notes_per_question?.length ? (
          <section className={`${CARD} p-4`} data-testid="event-notes-per-question"><h3 className={`m-0 mb-1.5 text-[14px] font-extrabold ${INK}`}>Notes per question</h3>
            <dl className="m-0">{brief.notes_per_question.map((q) => <div key={q.index} className={`flex justify-between border-t border-axal-hairline py-2 text-[13px] dark:border-gray-800 ${INK}`}><dt>{QUESTION_NAMES[q.index]}</dt><dd className="m-0 font-mono">{count(q.count)}</dd></div>)}</dl></section>
        ) : null}
        {(brief.organisations?.length ?? 0) > 1 ? <button type="button" className={actionGhost} onClick={() => onOpen('merge')}>Two names, one organisation</button> : null}
      </div>
    </div>
  );
}

const BLOCKED = 'Record a purpose and a permitted use first. A badge scan grants no permission to contact anyone.';
function FollowForm({ brief, ventures, me, api, members, onDone }) {
  const free = queueOf(brief).filter((r) => !r.follow);
  const first = free[0];
  const zone = zoneOf(brief);
  const [f, set] = useState({ org: first?.name ?? '', owner: '', venture: '', purpose: '', use: first ? permittedFor(brief, first.key) : '', due: '' });
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState('');
  const put = (k) => (e) => set((x) => ({ ...x, [k]: e.target.value }));
  const venture = f.venture || String(ventures[0]?.id ?? '');
  const team = useOwn(() => (venture ? members(Number(venture)) : { members: [] }), venture);
  const others = (team.data?.members ?? []).filter((m) => Number(m.user_id) !== Number(me?.id) && m.role !== 'advisor');
  const hold = !f.org.trim() ? 'Name the organisation first.' : !f.purpose.trim() || !f.use.trim() ? BLOCKED : !f.due ? 'Say when it is due.' : null;
  const save = async (e) => {
    e.preventDefault();
    if (hold || busy) return;
    const due = instantIn(f.due, zone);
    if (!due) { setRefusal(`That time does not exist in ${zone}.`); return; }
    setBusy(true); setRefusal('');
    try {
      await api.addFollowup(brief.uid, { organisation: f.org.trim(), purpose: f.purpose.trim(), permitted_use: f.use.trim(), due_at: due, timezone: zone, ...(f.owner ? { owner_user_id: Number(f.owner), project_id: Number(venture) } : {}) });
      onDone(`Follow-up saved for ${f.org.trim()}. Nothing is sent to them.`);
    } catch (err) { setRefusal(err?.message || 'The follow-up could not be saved. Nothing changed.'); setBusy(false); }
  };
  return (
    <form className={`${CARD} flex flex-col gap-3 p-4`} onSubmit={save} data-testid="event-follow-form">
      <h3 className={`m-0 text-[14.5px] font-extrabold ${INK}`}>{f.org ? `Follow-up for ${f.org}` : 'New follow-up'}</h3>
      <Labelled label="Organisation">{(id) => <><input id={id} list={`${id}-l`} maxLength={200} value={f.org} onChange={(e) => { const org = e.target.value, row = free.find((r) => r.name === org); set((x) => ({ ...x, org, use: x.use || (row ? permittedFor(brief, row.key) : '') })); }} className={FIELD} data-testid="event-follow-org" /><datalist id={`${id}-l`}>{free.map((r) => <option key={r.key} value={r.name} />)}</datalist></>}</Labelled>
      {ventures.length > 1 ? <Labelled label="Venture" hint="Whose team can own it">{(id) => <select id={id} value={venture} onChange={(e) => set((x) => ({ ...x, venture: e.target.value, owner: '' }))} className={FIELD}>{ventures.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}</select>}</Labelled> : null}
      <Labelled label="Owner">{(id) => <select id={id} value={f.owner} onChange={put('owner')} className={FIELD}><option value="">You</option>{others.map((m) => <option key={m.user_id} value={m.user_id}>{m.name || 'Name not recorded'}</option>)}</select>}</Labelled>
      {team.status === 'error' ? <p className={`m-0 text-[12.5px] ${MUTED}`}>Your team could not be read, so only you can be the owner now.</p> : null}
      <Labelled label="Purpose">{(id) => <textarea id={id} rows={2} maxLength={300} placeholder="What is this follow-up for?" value={f.purpose} onChange={put('purpose')} className={FIELD} data-testid="event-follow-purpose" />}</Labelled>
      <Labelled label="Permitted use">{(id) => <textarea id={id} rows={2} maxLength={300} placeholder="How did they agree to be contacted, and for what?" value={f.use} onChange={put('use')} className={FIELD} data-testid="event-follow-use" />}</Labelled>
      <Labelled label="Due" hint={`In ${zone} time`}>{(id) => <input id={id} type="datetime-local" value={f.due} onChange={put('due')} className={FIELD} data-testid="event-follow-due" />}</Labelled>
      {refusal ? <p role="alert" className="m-0 text-[12.5px] text-red-700 dark:text-red-300" data-testid="event-follow-refusal">{refusal}</p> : null}
      <button type="submit" className={`${hold ? `${actionGhost} cursor-not-allowed border-dashed` : actionPrimary} justify-center`} aria-disabled={hold ? 'true' : undefined} aria-describedby={hold ? 'event-follow-hold' : undefined} disabled={busy} data-testid="event-follow-save">{busy ? 'Saving…' : 'Save follow-up'}</button>
      {hold ? <p id="event-follow-hold" className={`m-0 text-[12.5px] ${MUTED}`}>{hold}</p> : null}
      <p className={`m-0 text-[12.5px] ${MUTED}`}>You and the owner see it. One organisation gets one follow-up.</p>
    </form>
  );
}

function FollowStatus({ row, brief, onEnd }) {
  if (!row.follow) return row.hold === 'blocked'
    ? <span className="flex flex-col gap-1"><StateChip glyph="⊘" label="Blocked" tone="bad" /><span className={`text-[12px] ${MUTED}`}>{brief.notes?.some((n) => n.org_key === row.key && n.kind === 'badge_scan') ? 'A badge scan is not permission.' : 'No permitted next step is recorded.'}</span></span>
    : <StateChip glyph="○" label="No follow-up yet" tone="none" />;
  const s = FOLLOW_STATUS[row.follow.status] ?? { label: 'Not recorded', glyph: '○', tone: 'none' };
  return (
    <span className="flex flex-col items-start gap-1"><StateChip {...s} />
      {row.follow.closed_at ? <span className={`font-mono text-[12px] ${MUTED}`}>{dayWords(row.follow.closed_at)}</span> : <button type="button" className={`${LINK} text-[12.5px]`} onClick={() => onEnd(row.follow)}>Record result</button>}
      {row.follow.outcome ? <span className={`text-[12px] ${MUTED}`}>{row.follow.outcome}</span> : null}
    </span>
  );
}

function Followups({ brief, ventures, me, api, members, phone, onEnd, onDone }) {
  const rows = queueOf(brief);
  const due = (f) => `${dayWords(f.due_at, f.timezone)} ${clockWords(f.due_at, f.timezone)}`;
  return (
    <div className="grid items-start gap-4 lg:grid-cols-3">
      <section className={`${CARD} min-w-0 lg:col-span-2`} data-testid="event-queue">
        {!rows.length ? <p className={`m-0 p-5 text-[13px] ${MUTED}`}>No follow-ups for this event. A badge scan adds none until someone records a purpose and a permitted use.</p> : phone ? (
          <ul className="m-0 list-none p-0">{rows.map((r) => (
            <li key={r.key} className="flex flex-col gap-1.5 border-b border-axal-hairline p-3.5 last:border-b-0 dark:border-gray-800" data-testid="event-queue-row">
              <span className="flex flex-wrap items-start justify-between gap-2"><b className={`text-[14px] ${INK}`}>{r.name}</b><FollowStatus row={r} brief={brief} onEnd={onEnd} /></span>
              {r.follow ? <><span className={`text-[13px] ${INK}`}>{r.follow.purpose}</span><span className={`text-[12px] ${MUTED}`}>{r.follow.owner.me ? 'You' : r.follow.owner.name || 'Name not recorded'} · due {due(r.follow)} · permitted: {r.follow.permitted_use}</span></> : null}
            </li>
          ))}</ul>
        ) : (
          <div className="overflow-x-auto"><table className="w-full border-collapse text-left text-[13px]"><caption className="sr-only">Follow-ups for {brief.title}</caption>
            <thead><tr>{['Organisation', 'Purpose', 'Permitted use', 'Owner', 'Due', 'Status'].map((x) => <th key={x} scope="col" className={`px-3 py-2.5 ${EYEBROW}`}>{x}</th>)}</tr></thead>
            <tbody>{rows.map((r) => (
              <tr key={r.key} className={`border-t border-axal-hairline align-top dark:border-gray-800 ${INK}`} data-testid="event-queue-row">
                <th scope="row" className="px-3 py-2.5 font-bold">{r.name}</th>
                {r.follow ? <><td className="px-3 py-2.5">{r.follow.purpose}</td><td className="px-3 py-2.5">{r.follow.permitted_use}</td><td className="px-3 py-2.5">{r.follow.owner.me ? 'You' : r.follow.owner.name || 'Name not recorded'}</td><td className="px-3 py-2.5 font-mono text-[12px]">{due(r.follow)}</td></>
                  : [0, 1, 2, 3].map((i) => <td key={i} className="px-3 py-2.5"><NotRecorded /></td>)}
                <td className="px-3 py-2.5"><FollowStatus row={r} brief={brief} onEnd={onEnd} /></td>
              </tr>))}</tbody></table></div>
        )}
      </section>
      <FollowForm key={`${rows.length}:${rows.filter((r) => r.follow).length}`} brief={brief} ventures={ventures} me={me} api={api} members={members} onDone={onDone} />
    </div>
  );
}

/** One question's answer: a frozen version of the member's own packet. Its reviewer's decision is read there, never asked here. */
function AnswerDialog({ uid, question, api, onClose, onDone }) {
  const read = useOwn(() => api.packets(), 'packets');
  const packets = read.data?.packets ?? [], a = question.answer;
  const [f, set] = useState({ packet: a?.packet_uid ?? '', item: '' });
  const packet = packets.find((p) => p.uid === f.packet);
  const hold = read.status !== 'ready' ? 'Your packets are not read yet.' : !packets.length ? 'You have no frozen packet to link.' : !packet ? 'Choose a packet.' : null;
  return (
    <SaveDialog title="Link an answer" sub="Its reviewer’s decision counts here. Nothing is sent, and the packet does not change." action="Link answer" busyWord="Linking…" hold={hold} onClose={onClose} testId="event-answer-dialog"
      onSave={async () => { await api.linkAnswer(uid, question.index, { packet_uid: packet.uid, version: packet.version, ...(f.item ? { item_key: f.item } : {}) }); onDone(`Answer linked to ${packet.title}, version ${packet.version}.`); }}>
      <p className={`m-0 text-[13px] ${INK}`}><span className={`block ${EYEBROW}`}>{QUESTION_NAMES[question.index]}</span>{question.text}</p>
      {read.status === 'loading' ? <p role="status" className={`m-0 text-[13px] ${MUTED}`}>Reading your packets…</p> : null}
      {read.status === 'error' ? <Unreadable what="Your decision packets" claim="This is not the same as having none." onRetry={read.reload} /> : null}
      {read.status === 'ready' && !packets.length ? <p className={`m-0 text-[13px] ${INK}`} data-testid="event-answer-none">You have not frozen a decision packet yet. Write one on a Market study, then link it here. <Link className={LINK} to="/research/markets">Open Markets</Link></p> : null}
      {packets.length ? <Labelled label="Decision packet" hint={read.data.more ? 'Your 100 newest packets are listed.' : 'The newest frozen version of each.'}>{(id) => (
        <select id={id} className={`${FIELD} min-h-[44px]`} value={packet ? f.packet : ''} onChange={(e) => set({ packet: e.target.value, item: '' })} data-testid="event-answer-packet">
          <option value="">Choose a packet</option>
          {packets.map((p) => <option key={p.uid} value={p.uid}>{`${p.title} · version ${p.version} · ${p.study}`}</option>)}
        </select>)}</Labelled> : null}
      {packet?.evidence.length ? <Labelled label="Evidence that answers it (optional)">{(id) => (
        <select id={id} className={`${FIELD} min-h-[44px]`} value={f.item} onChange={(e) => set((x) => ({ ...x, item: e.target.value }))} data-testid="event-answer-item">
          <option value="">The packet as a whole</option>
          {packet.evidence.map((i) => <option key={i.key} value={i.key}>{i.label}</option>)}
        </select>)}</Labelled> : null}
    </SaveDialog>
  );
}

function Research({ research, onLink, onUnlink }) {
  const { count: accepted, reason } = researchOf(research);
  const linkers = useRef({});
  return (
    <section className={`${CARD} p-4`} data-testid="event-review-research">
      <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5"><h3 className={`m-0 text-[14.5px] font-extrabold ${INK}`}>Research answers</h3>{accepted ? <span className={`font-mono text-[13px] ${INK}`}><b>{accepted}</b> accepted</span> : <NotRecorded />}</div>
      <ul className="m-0 list-none p-0">{research.questions.map((q) => (
        <li key={q.index} className={`flex flex-col gap-1.5 border-t border-axal-hairline py-2.5 text-[13px] dark:border-gray-800 ${INK}`} data-testid="event-answer-row">
          <div className="flex flex-wrap items-start justify-between gap-2"><span className="min-w-0 grow basis-48"><span className={`block ${EYEBROW}`}>{QUESTION_NAMES[q.index]}</span>{q.text}</span>{q.answer ? <StateChip {...answerChip(q.answer)} /> : <NotRecorded />}</div>
          <span className={`text-[12px] ${MUTED}`}>{[answerLine(q.answer), count(q.notes)].filter(Boolean).join(' · ')}</span>
          <div className="flex flex-wrap gap-2">
            <button type="button" className={`${actionGhost} min-h-[44px]`} aria-label={`${q.answer ? 'Change the answer to' : 'Link an answer to'}: ${q.text}`} onClick={() => onLink(q)} ref={(n) => { linkers.current[q.index] = n; }} data-testid={`event-answer-link-${q.index}`}>{q.answer ? 'Change' : 'Link an answer'}</button>
            {q.answer ? <button type="button" className={`${actionGhost} min-h-[44px]`} aria-label={`Unlink the answer to: ${q.text}`} onClick={() => { linkers.current[q.index]?.focus?.(); onUnlink(q); }} data-testid={`event-answer-unlink-${q.index}`}>Unlink</button> : null}
          </div>
        </li>))}</ul>
      {reason ? <p className={`m-0 border-t border-axal-hairline pt-2.5 text-[12.5px] dark:border-gray-800 ${MUTED}`}>{reason}</p> : null}
    </section>
  );
}

function Review({ read, brief, others, onLink, onUnlink }) {
  const r = read.data?.review;
  if (read.status === 'loading') return <p role="status" className={`m-0 text-[13px] ${MUTED}`}>Reading the review…</p>;
  if (read.status === 'error') return <div className={`${CARD} p-4`}><Unreadable what="This review" claim="Your notes and follow-ups are kept." onRetry={read.reload} /></div>;
  const closed = reviewClosed(r);
  if (closed) return <section className={`${CARD} flex flex-col gap-2 p-5`} data-testid="event-review-closed" data-state={r?.state}>{r?.state === 'not_yet' ? <StateChip glyph="∅" label="Rate unmeasured" tone="warn" /> : null}<p className={`m-0 text-[13px] ${INK}`}>{closed}</p></section>;
  const c = commercialOf(r.commercial), planned = [moneyWords(r.decision.planned, r.decision.planned.currency), daysWords(r.decision.planned.days)].filter(Boolean).join(' + ');
  const head = (title, right) => <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5"><h3 className={`m-0 text-[14.5px] font-extrabold ${INK}`}>{title}</h3>{right}</div>;
  const line = 'flex flex-wrap items-start justify-between gap-2 border-t border-axal-hairline py-2.5 text-[13px] dark:border-gray-800';
  return (
    <div className="flex flex-col gap-4" data-testid="event-review">
      <div className="grid items-start gap-4 lg:grid-cols-2">
        <Research research={r.research} onLink={onLink} onUnlink={onUnlink} />
        <section className={`${CARD} p-4`} data-testid="event-review-commercial">{head('Commercial outcomes', c.count ? <span className={`font-mono text-[13px] ${INK}`}><b>{c.count}</b> eligible meetings</span> : <StateChip glyph="∅" label="Rate unmeasured" tone="warn" />)}
          {c.reason ? <p className={`m-0 pb-2.5 text-[12.5px] ${MUTED}`}>{c.reason}</p> : null}
          <ul className="m-0 list-none p-0">
            {r.commercial.meetings.map((m) => <li key={m.uid} className={`${line} ${INK}`}><span className="min-w-0 flex-1">{m.organisation}{m.outcome ? ` · ${m.outcome}` : ''}{m.status === 'missed' ? ' · missed, so not eligible' : ''}</span><StateChip {...(FOLLOW_STATUS[m.status] ?? FOLLOW_STATUS.open)} /></li>)}
            {r.commercial.scanned_only.map((o) => <li key={o} className={`${line} ${INK}`}><span>{o} · badge scan, no permission</span><StateChip glyph="–" label="Not a meeting" tone="none" /></li>)}
          </ul></section>
      </div>
      <section className={`${CARD} p-4`}>{head('Against your decision')}
        <dl className={`m-0 grid gap-3 text-[13px] sm:grid-cols-3 ${INK}`}>
          <div><dt className={EYEBROW}>You chose</dt><dd className="m-0"><b>{choiceLabel(r.decision.choice)}</b><span className={`block font-mono text-[12px] ${MUTED}`}>recorded {dayWords(r.decision.decided_at)}</span></dd></div>
          <div><dt className={EYEBROW}>Planned cost</dt><dd className="m-0 font-mono">{planned || <NotRecorded />}</dd></div>
          <div><dt className={EYEBROW}>Spent</dt><dd className="m-0"><NotRecorded /><span className={`block text-[12px] ${MUTED}`}>Spending is not linked to events yet.</span></dd></div>
        </dl></section>
      {others.length ? <section className={`${CARD} p-4`}>{head('Other reviews')}<ul className="m-0 list-none p-0">{others.map((b) => <li key={b.uid} className={`${line} ${INK}`}><span>{b.title}</span>{b.decision?.choice === 'decline' ? <StateChip glyph="–" label="Not applicable" tone="none" /> : <Link className={LINK} to={viewHref(b.uid, 'review')}>Open review</Link>}</li>)}</ul></section> : null}
    </div>
  );
}

const HEADS = { notes: 'Field notes', followups: 'Follow-ups', review: '30-day review' };
export default function EventAfter({ uid, view, api, members, ventures = [], venturesRead = null, briefs = [], me = null, phone = false, now = Date.now(), onDone }) {
  const read = useOwn(() => api.brief(uid), uid);
  const review = useOwn(() => (view === 'review' ? api.review(uid) : { review: null }), `${uid}:${view}`);
  const [open, setOpen] = useState(null);
  const [said, setSaid] = useState('');
  const brief = read.data?.brief;
  const done = (line) => { setOpen(null); setSaid(line); read.reload(); if (view === 'review') review.reload(); onDone(line); };
  if (read.status === 'loading') return <p role="status" className={`${CARD} m-0 p-5 text-[13px] ${MUTED}`}>Loading field notes…</p>;
  if (!brief) return (
    <div className={`${CARD} flex flex-col gap-2 p-5`} data-testid="event-after-missing">{read.error?.status === 404 ? <p className={`m-0 text-[13px] ${INK}`}>That brief is not one of yours, or it was removed.</p> : <Unreadable what="Your field notes" claim="This is not a claim that none exist." onRetry={read.reload} />}<Link className={LINK} to="/my/events/past">Back to Past</Link></div>
  );
  const act = async (what, note) => {
    if (what === 'share') { setOpen({ kind: 'share', note }); return; }
    if (what === 'delete') { setOpen({ kind: 'delete', note }); return; }
    try { await api.revokeNote(note.uid); done('Sharing stopped. The note is only yours again.'); } catch (e) { setSaid(e?.message || 'Sharing could not be stopped. The note is still shared.'); }
  };
  const unlink = async (q) => {
    try { await api.unlinkAnswer(uid, q.index); done('Answer unlinked. The packet is not changed.'); } catch (e) { setSaid(e?.message || 'The answer could not be unlinked. It is still linked.'); }
  };
  return (
    <div className={`flex flex-col gap-3.5 ${phone && view === 'notes' ? 'pb-20' : ''}`} data-testid={`event-after-${view}`}>
      <nav aria-label="Breadcrumb" className="text-[12.5px]"><Link className={LINK} to="/my/events/past">Past</Link> <span className={MUTED}>/</span> {view === 'notes' ? <b className={INK}>{brief.title}</b> : <><Link className={LINK} to={viewHref(uid)}>{brief.title}</Link> <span className={MUTED}>/</span> <b className={INK}>{HEADS[view]}</b></>}</nav>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1.5"><h2 className={`m-0 text-[18px] font-extrabold ${INK}`}>{HEADS[view]} · {brief.title}</h2>
          <span className={`font-mono text-[12.5px] ${INK}`}>{whenWords(brief)}</span>
          {view === 'review' ? <span className={`text-[12.5px] ${MUTED}`}>Research answers and commercial outcomes are judged separately and never combine into one score.</span> : view === 'followups' ? <span className={`text-[12.5px] ${MUTED}`}>Every follow-up has an owner, a purpose and a permitted use. As of {dayWords(new Date(now).toISOString())}.</span>
            : <span className="flex flex-wrap gap-1.5"><StateChip {...decisionChip(brief)} /><OnlyYou label="Private by default" /></span>}
          {brief.date?.state === 'cancelled' ? <span className="flex flex-wrap items-center gap-2"><StateChip glyph="✕" label="Cancelled" tone="ink" /><span className={`text-[12.5px] ${MUTED}`}>Your brief and notes are kept, and stay private.</span></span> : null}</div>
        <div className="flex flex-wrap gap-2">
          <Link className={actionGhost} to={briefHref(uid)}>Open brief</Link>
          {view === 'notes' ? (<>{phone ? null : <><button type="button" className={actionGhost} onClick={() => setOpen({ kind: 'badge' })}>Record a badge</button><button type="button" className={actionGhost} onClick={() => setOpen({ kind: 'note' })} data-testid="event-add-note">Add a note</button></>}<Link className={actionPrimary} to={viewHref(uid, 'followups')}>Add follow-up</Link></>)
            : view === 'followups' ? <Link className={actionPrimary} to={viewHref(uid, 'review')}>Open 30-day review</Link> : <Link className={actionGhost} to="/my/events/past">Back to Events</Link>}
        </div>
      </div>
      <p role="status" className={said ? `m-0 rounded-[10px] border border-violet-200 bg-violet-50 px-3.5 py-2 text-[13px] dark:border-violet-800 dark:bg-violet-950/40 ${INK}` : 'sr-only'} data-testid="event-after-said">{said}</p>
      {view !== 'review' && venturesRead?.status === 'error' ? <div className={`${CARD} p-4`}><VenturesUnread read={venturesRead} /></div> : null}
      {view === 'notes' && brief.questions?.[0]?.index === 0 ? <section className={`${CARD} p-3.5`}><span className={EYEBROW}>You came to answer</span><p className={`m-0 mt-1 text-[13.5px] ${INK}`}>{brief.questions[0].text}</p></section> : null}
      {view === 'notes' ? <Notes brief={brief} ventures={ventures} onOpen={(kind, more) => setOpen({ kind, ...more })} onAct={act} />
        : view === 'followups' ? <Followups brief={brief} ventures={ventures} me={me} api={api} members={members} phone={phone} onEnd={(f) => setOpen({ kind: 'end', follow: f })} onDone={done} />
          : <Review read={review} brief={brief} others={briefs.filter((b) => b.uid !== uid && b.decision)} onLink={(question) => setOpen({ kind: 'answer', question })} onUnlink={unlink} />}
      {phone && view === 'notes' ? (
        <div className="fixed inset-x-0 bottom-0 z-30 grid grid-cols-2 gap-2 border-t border-axal-hairline bg-white px-[22px] py-3 dark:border-gray-800 dark:bg-gray-950" data-testid="event-capture-bar">
          <button type="button" className={`${actionPrimary} justify-center`} onClick={() => setOpen({ kind: 'note' })} data-testid="event-add-note">Add a note</button>
          <button type="button" className={`${actionGhost} justify-center`} onClick={() => setOpen({ kind: 'badge' })}>Record a badge</button>
        </div>
      ) : null}
      {open?.kind === 'note' ? <NoteDialog brief={brief} start={open.start} organisation={open.organisation} ventures={ventures} venturesRead={venturesRead} api={api} now={now} onClose={() => setOpen(null)} onDone={done} /> : null}
      {open?.kind === 'badge' ? <BadgeDialog brief={brief} api={api} now={now} onClose={() => setOpen(null)} onDone={done} /> : null}
      {open?.kind === 'answer' ? <AnswerDialog uid={uid} question={open.question} api={api} onClose={() => setOpen(null)} onDone={done} /> : null}
      {open?.kind === 'share' ? <ShareDialog note={open.note} ventures={ventures} api={api} onClose={() => setOpen(null)} onDone={done} /> : null}
      {open?.kind === 'merge' ? <MergeDialog brief={brief} api={api} onClose={() => setOpen(null)} onDone={done} /> : null}
      {open?.kind === 'end' ? <EndDialog follow={open.follow} api={api} onClose={() => setOpen(null)} onDone={done} /> : null}
      {open?.kind === 'delete' ? (
        <SaveDialog title="Delete this note?" sub="It is removed for you and for any team you shared it with." action="Delete note" busyWord="Deleting…" danger onClose={() => setOpen(null)} testId="event-delete-dialog" onSave={async () => { await api.deleteNote(open.note.uid); done('Note deleted.'); }}>
          <p className={`m-0 whitespace-pre-line text-[13px] ${INK}`}>{open.note.body || `Badge scan · ${open.note.organisation}`}</p>
        </SaveDialog>
      ) : null}
    </div>
  );
}
