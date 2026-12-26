/**
 * D10613 (#10613) — the study's decision packets under Report and monitoring: the list, and the form that starts one.
 * The people come from the Worker (D7728's teammate rule); nobody is chosen in advance. `?packet=` opens a packet's
 * desk in the section's place (`PacketDesk.jsx`).
 */
import React, { useCallback, useId, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { researchPacketsApi } from '../../../lib/api/researchPackets.js';
import { DataState } from '../../../ui/Honesty';
import { CARD, H2, INPUT, MUTED, PRIMARY, SECONDARY } from '../study/StudyParts.jsx';
import { useRead } from './PacketPage.jsx';
import { ErrorLine, LABEL, Loading, NAME } from './PacketParts.jsx';
import { deskHref, namingWords, stageRows } from './packetRead.js';

/** One person of the Worker's list, by name. */
export function PersonSelect({ id, people, value, onChange, empty, keep = null, ...rest }) {
  const listed = keep && !people.some((p) => p.user_id === keep.user_id) ? [keep, ...people] : people;
  return (
    <select id={id} className={`${INPUT} min-h-[44px]`} value={value} onChange={(e) => onChange(e.target.value)} {...rest}>
      <option value="">{empty}</option>
      {listed.map((p) => <option key={p.user_id} value={String(p.user_id)}>{p.name}</option>)}
    </select>
  );
}

function NewPacket({ projectUid, people, onCancel }) {
  const id = useId();
  const navigate = useNavigate();
  const [form, setForm] = useState({ title: '', purpose: '', reviewer: '', recipient: '', rubric: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const sending = useRef(false);
  const set = (k) => (v) => setForm((f) => ({ ...f, [k]: v }));
  const save = async (e) => {
    e.preventDefault();
    if (sending.current) return;
    sending.current = true; setBusy(true); setError(null);
    try {
      const made = await researchPacketsApi.create(projectUid, { title: form.title, purpose: form.purpose, reviewer_user_id: form.reviewer ? Number(form.reviewer) : null,
        recipient_user_id: form.recipient ? Number(form.recipient) : null, rubric: form.rubric.split('\n').map((r) => r.trim()).filter(Boolean) });
      navigate(deskHref(projectUid, made.uid));
    } catch (err) { setError(err?.message || 'The packet could not be saved.'); sending.current = false; setBusy(false); }
  };
  const field = 'flex flex-col gap-1';
  return (
    <form className="flex flex-col gap-3 border-t border-axal-hairline pt-3 dark:border-gray-700" onSubmit={save} aria-label="New packet" noValidate data-testid="packet-new-form">
      <div className={field}><label className={LABEL} htmlFor={`${id}-t`}>Title</label><input id={`${id}-t`} className={INPUT} value={form.title} maxLength={200} onChange={(e) => set('title')(e.target.value)} autoFocus /></div>
      <div className={field}><label className={LABEL} htmlFor={`${id}-p`}>What is it for?</label><input id={`${id}-p`} className={INPUT} value={form.purpose} maxLength={500} onChange={(e) => set('purpose')(e.target.value)} /></div>
      <div className="grid gap-3 sm:grid-cols-2">
        <div className={field}><label className={LABEL} htmlFor={`${id}-w`}>Reviewer</label><PersonSelect id={`${id}-w`} people={people} value={form.reviewer} onChange={set('reviewer')} empty="Choose a person" /></div>
        <div className={field}><label className={LABEL} htmlFor={`${id}-r`}>Recipient</label><PersonSelect id={`${id}-r`} people={people} value={form.recipient} onChange={set('recipient')} empty="Not chosen yet" /><span className={MUTED}>It cannot be accepted until someone is named here.</span></div>
      </div>
      <div className={field}><label className={LABEL} htmlFor={`${id}-c`}>Rubric, one criterion per line</label><textarea id={`${id}-c`} rows={3} className={INPUT} value={form.rubric} onChange={(e) => set('rubric')(e.target.value)} /><span className={MUTED}>The rubric is fixed once the packet is created.</span></div>
      {error ? <ErrorLine data-testid="packet-new-error">{error}</ErrorLine> : null}
      <div className="flex flex-wrap gap-2"><button type="button" className={SECONDARY} onClick={onCancel}>Cancel</button><button type="submit" className={`${PRIMARY} aria-disabled:opacity-50`} aria-disabled={busy ? 'true' : undefined} data-testid="packet-create">{busy ? 'Creating…' : 'Create packet'}</button></div>
    </form>
  );
}

export default function StudyPackets({ projectUid, archived }) {
  const [read, retry] = useRead(useCallback(() => researchPacketsApi.list(projectUid), [projectUid]));
  const [adding, setAdding] = useState(false);
  const opener = useRef(null);
  const ok = read.status === 'ok' && Array.isArray(read.value?.packets);
  const none = ok ? namingWords(read.value.naming) : null;
  return (
    <section className={CARD} aria-labelledby="study-packets-h" data-testid="study-packets">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="max-w-[620px]"><h3 id="study-packets-h" className={H2}>Decision packets</h3><p className={MUTED}>A summary of your findings for one teammate to decide on. Your notes stay with you.</p></div>
        {ok && !archived && !none ? <button type="button" ref={opener} className={SECONDARY} aria-expanded={adding} onClick={() => setAdding((a) => !a)} data-testid="packet-new">New packet</button> : null}
      </div>
      {read.status === 'loading' ? <Loading what="this study’s packets" /> : null}
      {read.status !== 'loading' && !ok ? <DataState state="unavailable" size="block" what="This study’s packets" claim="This is not the same as having none." retryLabel="Try again" onRetry={retry} data-testid="study-packets-unavailable" /> : null}
      {ok && !read.value.packets.length ? <p className={MUTED} data-testid="study-packets-none">No packet yet.{none && !archived ? ` ${none}` : ''}</p> : null}
      {ok && read.value.packets.length ? (
        <ul className="flex flex-col">
          {read.value.packets.map((p) => {
            const verdict = stageRows(p.stages).find((s) => s.key === 'verdict');
            return (
              <li key={p.uid} className="flex flex-wrap items-center justify-between gap-3 border-t border-axal-hairline py-3 first:border-t-0 dark:border-gray-700" data-testid={`study-packet-${p.uid}`}>
                <div className="flex min-w-0 flex-1 basis-[240px] flex-col gap-0.5"><b className={`break-words ${NAME}`}>{p.title}</b>
                  <span className={MUTED}>{p.latest_version ? `Version ${p.latest_version} · ${verdict.words}` : 'Nothing frozen yet'} · reviewer {p.reviewer_name || 'no longer recorded'}</span></div>
                <Link className={`${SECONDARY} max-sm:w-full`} to={deskHref(projectUid, p.uid)} aria-label={`Open ${p.title}`}>Open</Link>
              </li>
            );
          })}
        </ul>
      ) : null}
      {adding && ok ? <NewPacket projectUid={projectUid} people={read.value.naming.people} onCancel={() => { setAdding(false); opener.current?.focus?.(); }} /> : null}
    </section>
  );
}
