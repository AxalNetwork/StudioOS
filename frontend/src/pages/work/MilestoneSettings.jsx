// D10636 part 3 (#10636): a project's milestones in Settings. Every save and delete names the revision it was read at, so
// a change somebody else made in between is shown and chosen over (BWR-02's concurrent edit), never overwritten unseen.
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Lightbox, Unreadable } from '../../ui';
import { BTN_DANGER, BTN_PRIMARY, BTN_SECONDARY, BTN_TEXT, MUTED } from '../team/teamUi.jsx';
import { reviewError } from './TaskTimeline.jsx';
import { EMPTY, GONE, atWords, changeWords, dayWords, differences, evidenceWords, formOf, patchOf, personWords } from './milestoneModel.js';

const FIELD = 'mt-1 block min-h-11 w-full rounded border border-gray-300 p-2 sm:min-h-10 dark:border-gray-700 dark:bg-gray-900';
const TAP = `${BTN_TEXT} max-sm:min-h-11`;
// 44px on a phone, and white on violet-600 in dark (violet-500 is 4.23:1). While a save is out a button is `aria-disabled`,
// never `disabled`: a disabled button drops the focus the person will need back.
const MAIN = `${BTN_PRIMARY} max-sm:h-11 dark:!bg-violet-600`, PLAIN = `${BTN_SECONDARY} max-sm:h-11`, STOP = `${BTN_DANGER} max-sm:h-11`;
const changedOf = (e) => (e?.status === 409 && (e.code || e.data?.error) === 'milestone_changed' ? e.data?.milestone || null : null);
const goneOf = (e) => e?.status === 404 && (e.code || e.data?.error) === 'not_found';

/** Who made the revision that stands, and when. Null when it cannot be read: the choice does not wait for it. */
async function lastChange(adapter, projectId, uid) {
  try { const r = await adapter.milestoneHistory(projectId, uid); return (r.available && r.data?.revisions?.[0]) || null; } catch { return null; }
}

function Conflict({ conflict, busy, onTheirs, onMine, onClose }) {
  const keep = useRef(null);
  const { was, now, by, mine, deleting } = conflict;
  const who = by ? personWords(by.actor, 'Someone') : 'Someone', theirs = differences(formOf(now), was, conflict.names);
  return <Lightbox label="This milestone changed" eyebrow="Before this saves" title={`${who} changed this milestone while you were ${deleting ? 'reading' : 'editing'}`} sub={`Nothing is ${deleting ? 'deleted' : 'saved'} yet. Choose what “${now.title}” should be.`}
    onClose={onClose} initialFocus={keep} testId="milestone-conflict" width={600}
    footer={<div className="flex flex-wrap justify-end gap-2">
      <button ref={keep} type="button" className={PLAIN} aria-disabled={busy || undefined} onClick={onTheirs}>Keep theirs</button>
      <button type="button" className={deleting ? STOP : MAIN} aria-disabled={busy || undefined} onClick={onMine}>{deleting ? 'Delete it anyway' : 'Keep mine and their other changes'}</button>
    </div>}>
    <div className="grid gap-2.5 px-5 py-4 text-[13px] sm:grid-cols-2">
      <div className="rounded-[10px] border-2 border-axal-violet p-3"><h3 className="m-0 text-[11px] font-extrabold uppercase">Your change</h3><ul className="m-0 mt-1 list-none p-0">{(deleting ? ['delete it'] : mine).map((x) => <li key={x} className="break-words">{x}</li>)}</ul></div>
      <div className="rounded-[10px] border border-dashed border-gray-400 p-3 dark:border-gray-600"><h3 className="m-0 text-[11px] font-extrabold uppercase">Their change{by?.at ? ` · ${atWords(by.at)}` : ''}</h3>
        <ul className="m-0 mt-1 list-none p-0">{(theirs.length ? theirs : [by?.changes?.length ? by.changes.map(changeWords).join('; ') : `Revision ${now.revision}, with the same values as before.`]).map((x) => <li key={x} className="break-words">{x}</li>)}</ul>
        {by?.reason ? <p className="m-0 mt-1 break-words">Reason: “{by.reason}”</p> : null}</div>
    </div>
  </Lightbox>;
}

function DeleteDialog({ row, busy, error, onDelete, onClose }) {
  const [reason, setReason] = useState('');
  const cancel = useRef(null);
  return <Lightbox label={`Delete ${row.title}`} title={`Delete “${row.title}”?`} sub="Its revisions and evidence stay on record. Tasks on it keep their work and lose the milestone." onClose={onClose} initialFocus={cancel} testId="milestone-delete" width={480}
    footer={<div className="flex flex-wrap justify-end gap-2"><button ref={cancel} type="button" className={PLAIN} aria-disabled={busy || undefined} onClick={onClose}>Cancel</button>
      <button type="button" className={STOP} aria-disabled={busy || undefined} onClick={() => onDelete(reason)}>Delete milestone</button></div>}>
    <div className="px-5 py-4 text-[13px]"><label className="block">Reason (optional)<input aria-label="Reason for deleting" maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} className={FIELD} /></label>
      {error ? <p role="alert" className="mb-0 mt-2">{error}</p> : null}</div>
  </Lightbox>;
}

/** The evidence that stands against the revision being edited, and the project's own records that can be added to it. */
function Evidence({ projectId, row, adapter, onStale }) {
  const [read, setRead] = useState({ status: 'loading' });
  const [pick, setPick] = useState(''), [taking, setTaking] = useState(''), [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [said, setSaid] = useState('');
  const heading = useRef(null);
  const load = useCallback(async () => {
    try { const r = await adapter.milestoneEvidence(projectId); setRead(r.available ? { status: 'ready', data: r.data } : { status: 'off', reason: r.reason }); }
    catch { setRead({ status: 'error' }); }
  }, [adapter, projectId]);
  useEffect(() => { setRead({ status: 'loading' }); load(); }, [load, row.uid, row.revision]);
  if (read.status === 'loading') return <p aria-busy="true" className={MUTED}>Reading the evidence…</p>;
  if (read.status === 'off') return <p>{read.reason}</p>;
  if (read.status === 'error') return <Unreadable what="This milestone's evidence" claim="That is not a sign that none is recorded." onRetry={load} />;
  const mine = (read.data.milestones || []).find((m) => m.uid === row.uid), kept = mine?.evidence || [];
  // What is recorded now belongs to the revision that stands, so it is never listed under an older one's heading.
  if (!mine) return <p data-testid="milestone-evidence">This milestone is no longer on the list. Someone may have deleted it.</p>;
  if (mine.revision !== row.revision) return <div data-testid="milestone-evidence" className="flex flex-wrap items-center gap-2 border-t border-gray-200 pt-3 dark:border-gray-800"><p role="alert" className="m-0">This milestone is now at revision {mine.revision}. You are editing revision {row.revision}, so its evidence is not shown here.</p>
    <button type="button" className={PLAIN} onClick={() => onStale(mine, false)}>Read revision {mine.revision}</button></div>;
  const { releases, reviewed_work: work } = read.data.sources;
  const has = (kind, ref) => kept.some((e) => e.kind === kind && e.ref === ref);
  const options = [...releases.items.map((x) => ({ ...x, kind: 'release' })), ...work.items.map((x) => ({ ...x, kind: 'reviewed_work' }))].filter((x) => !has(x.kind, x.ref));
  const act = async (call, done) => {
    if (busy) return;
    setBusy(true); setError(''); setSaid('');
    try { const r = await call(); if (!r.available) { setError(r.reason); return; } setPick(''); setTaking(''); setReason(''); setSaid(done); await load();
      // The control that was pressed is gone or has nothing left to do, so focus goes to the part's heading.
      heading.current?.focus?.(); }
    catch (e) { const now = changedOf(e); if (now) onStale(now); else setError(reviewError(e)); } finally { setBusy(false); }
  };
  const record = () => { const x = options.find((o) => `${o.kind}:${o.ref}` === pick); if (x) act(() => adapter.recordEvidence(projectId, row.uid, { expected_revision: row.revision, kind: x.kind, ref: x.ref }), `Recorded against revision ${row.revision}.`); };
  return <section className="space-y-2 border-t border-gray-200 pt-3 dark:border-gray-800" aria-label="Evidence" data-testid="milestone-evidence">
    <h4 ref={heading} tabIndex={-1} className="m-0 font-semibold outline-none">Evidence for revision {row.revision}</h4>
    <p className={`m-0 text-[12.5px] ${MUTED}`}>It stays with this revision. A saved change starts a new one, which needs its own. Recording evidence does not verify the milestone.</p>
    {kept.length ? <ul className="m-0 list-none p-0">{kept.map((e) => { const w = evidenceWords(e, projectId); return <li key={e.uid} className="py-1">
      <div className="flex flex-wrap items-center gap-2"><span className="min-w-0 break-words">{w.title} · {w.note}</span>
        <button type="button" className={TAP} aria-disabled={busy || undefined} aria-expanded={taking === e.uid} aria-label={`Withdraw ${w.title}`} onClick={() => { setTaking(taking === e.uid ? '' : e.uid); setReason(''); }}>Withdraw</button></div>
      {taking === e.uid ? <div className="mt-1 flex flex-wrap items-end gap-2"><label className="min-w-0 flex-1">Why is it withdrawn?<input aria-label="Reason for withdrawing" maxLength={500} value={reason} onChange={(x) => setReason(x.target.value)} className={FIELD} /></label>
        <button type="button" className={PLAIN} aria-disabled={busy || undefined} disabled={!reason.trim()} onClick={() => act(() => adapter.withdrawEvidence(projectId, row.uid, e.uid, { reason: reason.trim() }), 'Withdrawn. The record and your reason stay in the history.')}>Withdraw evidence</button></div> : null}
    </li>; })}</ul> : <p className="m-0">None recorded for revision {row.revision}.</p>}
    {releases.state === 'unreadable' ? <Unreadable what="This project's releases" claim="Approved work can still be recorded." onRetry={load} />
      : releases.state === 'not_connected' ? <p className="m-0">This project's repository is not connected, so no new release arrives here.</p>
        : releases.state === 'failing' ? <p className="m-0">The repository's last sync failed. A newer release may be missing.</p> : null}
    {options.length ? <div className="flex flex-wrap items-end gap-2"><label className="min-w-0 flex-1">Add a release or approved work<select aria-label="Evidence to record" value={pick} onChange={(e) => setPick(e.target.value)} className={FIELD}><option value="">Choose…</option>
      {options.map((o) => { const w = evidenceWords(o, projectId); return <option key={`${o.kind}:${o.ref}`} value={`${o.kind}:${o.ref}`}>{w.title} · {w.note}</option>; })}</select></label>
      <button type="button" className={PLAIN} aria-disabled={busy || undefined} disabled={!pick} onClick={record}>Record evidence</button></div>
      : <p className="m-0">Nothing else to record. A release of this project's repository counts, and so does a work item someone approved in review.</p>}
    {releases.more || work.more ? <p className={`m-0 text-[12.5px] ${MUTED}`}>Only the newest are listed.</p> : null}
    <p role="status" className={said ? 'm-0' : 'sr-only'}>{said}</p>
    {error ? <p role="alert" className="m-0">{error}</p> : null}
  </section>;
}

export default function MilestoneSettings({ projectId, canManage, adapter }) {
  const [rows, setRows] = useState(null), [failed, setFailed] = useState(false), [off, setOff] = useState('');
  const [team, setTeam] = useState(null); // null: not read, so an owner cannot be picked
  const [edit, setEdit] = useState(null), [base, setBase] = useState(EMPTY), [form, setForm] = useState(EMPTY), [reason, setReason] = useState('');
  const [conflict, setConflict] = useState(null), [deleting, setDeleting] = useState(null);
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [said, setSaid] = useState('');
  const buttons = useRef(new Map()), focusRow = useRef(null);
  const reset = () => { setEdit(null); setBase(EMPTY); setForm(EMPTY); setReason(''); };
  const load = useCallback(async () => {
    try { const r = await adapter.milestones(projectId); if (!r.available) { setOff(r.reason); return false; } setFailed(false); setRows(r.data?.milestones || []); return true; } catch { setFailed(true); return false; }
  }, [adapter, projectId]);
  useEffect(() => { setRows(null); setFailed(false); load(); }, [load]);
  useEffect(() => {
    let live = true;
    if (canManage) Promise.resolve().then(() => adapter.assignable(projectId)).then((r) => { if (live && r.available) setTeam((r.data?.team || []).filter((x) => x.kind === 'person')); }).catch(() => {});
    return () => { live = false; };
  }, [adapter, projectId, canManage]);
  // After a save, focus goes back to the row it was about, once the row is drawn.
  useEffect(() => { if (!focusRow.current || conflict || deleting || busy) return; buttons.current.get(focusRow.current)?.focus?.(); focusRow.current = null; }, [rows, conflict, deleting, busy]);
  const names = Object.fromEntries([...(team || []), ...(rows || []).map((r) => r.owner).filter((o) => o?.uid)].map((p) => [p.uid, p.name]));
  const choose = (r) => { setEdit(r); setBase(formOf(r)); setForm(formOf(r)); setReason(''); setError(''); setSaid(''); };
  const put = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const settled = async (words, uid) => { setSaid(words); setConflict(null); setDeleting(null); reset(); focusRow.current = uid || null; if (!(await load())) setError('It was saved, but the list could not be read again.'); };
  /** Somebody else's revision stands: show it beside what is on screen, and keep what was typed. */
  const stale = async (now, was, rest) => setConflict({ now, was, names: { ...names, ...(now.owner?.uid ? { [now.owner.uid]: now.owner.name } : {}) }, by: await lastChange(adapter, projectId, now.uid), ...rest });

  const save = async (revision) => {
    if (busy || !form.title.trim()) return;
    const patch = patchOf(form, base);
    if (edit && !Object.keys(patch).length) { setSaid('Nothing was changed, so nothing was saved.'); setError(''); reset(); return; }
    setBusy(true); setError(''); setSaid('');
    const why = reason.trim() ? { reason: reason.trim() } : {};
    try {
      const r = edit ? await adapter.updateMilestone(projectId, edit.uid, { expected_revision: revision, ...patch, ...why })
        : await adapter.createMilestone(projectId, { title: form.title.trim(), due_on: form.due_on || null, state: 'open', ...Object.fromEntries(['owner', 'outcome_metric', 'acceptance_condition'].filter((k) => form[k].trim()).map((k) => [k, form[k].trim()])), ...why });
      if (!r.available) { setError(r.reason); return; }
      await settled(edit ? `Saved as revision ${r.data?.milestone?.revision ?? revision + 1}.` : 'Milestone created.', edit?.uid);
    } catch (e) {
      const now = changedOf(e);
      if (now) await stale(now, base, { mine: differences(form, base, names) });
      else if (edit && goneOf(e)) { setConflict(null); setEdit(null); setBase(EMPTY); setError('Someone deleted this milestone, so nothing was saved. What you typed is still here: Create milestone makes a new one.'); load(); }
      else { setConflict(null); setError(reviewError(e)); }
    } finally { setBusy(false); }
  };
  const remove = async (row, revision, why) => {
    if (busy) return;
    setBusy(true); setError(''); setSaid('');
    try {
      const r = await adapter.deleteMilestone(projectId, row.uid, { expected_revision: revision, ...(why.trim() ? { reason: why.trim() } : {}) });
      if (!r.available) { setError(r.reason); return; }
      if (edit?.uid === row.uid) reset();
      setConflict(null); setDeleting(null); setSaid(`“${row.title}” was deleted. Its history is kept.`);
      if (!(await load())) setError('It was deleted, but the list could not be read again.');
    } catch (e) {
      const now = changedOf(e);
      if (now) { setDeleting(null); await stale(now, formOf(row), { deleting: true, reason: why }); }
      else if (goneOf(e)) { setConflict(null); setDeleting(null); setSaid(`“${row.title}” was already deleted.`); load(); }
      else setError(reviewError(e));
    } finally { setBusy(false); }
  };
  const keepTheirs = async () => { if (busy) return; const uid = conflict.now.uid; setConflict(null); if (!conflict.deleting) reset(); setSaid('Their change was kept. Nothing of yours was saved.'); focusRow.current = uid; await load(); };

  /** Evidence held back by a newer revision: with nothing typed, that revision is simply read; otherwise the choice is asked. */
  const evidenceStale = (now, tried = true) => {
    const mine = differences(form, base, names);
    if (mine.length) { stale(now, base, { mine }); return; }
    choose(now); if (tried) setError(`This milestone is now at revision ${now.revision}, so nothing was recorded. Read what it asks for now, then record the evidence again.`); load();
  };

  const owners = team || [], current = edit?.owner;
  const missing = current && !owners.some((p) => p.uid === current.uid);
  return <section className="mt-3 space-y-2" aria-label="Milestones">
    <h3 className="font-semibold">Milestones</h3>
    {off ? <p role="alert">{off}</p> : failed ? <Unreadable what="Milestones" claim="That is not a sign that there are none." onRetry={load} /> : rows === null ? <p aria-busy="true">Reading…</p> : null}
    {rows?.length === 0 && <p>No milestones yet.</p>}
    <ul className="m-0 list-none p-0">{rows?.map((r) => <li key={r.uid} className="flex flex-wrap items-center gap-2 py-1">
      <span className="min-w-0 break-words">{r.title} · {r.due_on ? dayWords(r.due_on) : 'Due date not recorded'} · {r.state}{r.owner ? ` · ${personWords(r.owner)}` : ''}</span>
      {canManage && <><button type="button" ref={(el) => { if (el) buttons.current.set(r.uid, el); else buttons.current.delete(r.uid); }} aria-disabled={busy || undefined} className={TAP} aria-label={`Edit ${r.title}`} onClick={() => { if (!busy) choose(r); }}>Edit</button>
        <button type="button" aria-disabled={busy || undefined} className={TAP} aria-label={`Delete ${r.title}`} onClick={() => { if (busy) return; setError(''); setSaid(''); setDeleting(r); }}>Delete</button></>}
    </li>)}</ul>
    {canManage && !off && <form onSubmit={(e) => { e.preventDefault(); save(edit?.revision); }} className="space-y-2">
      {edit ? <p className="m-0">Editing “{edit.title}”, revision {edit.revision}.</p> : null}
      <label className="block">Milestone title<input aria-label="Milestone title" maxLength={120} required value={form.title} onChange={put('title')} className={FIELD} /></label>
      <div className="grid gap-2 sm:grid-cols-3">
        <label className="block">Due date <input aria-label="Milestone due date" type="date" value={form.due_on} onChange={put('due_on')} className={FIELD} /></label>
        <label className="block">Owner <select aria-label="Milestone owner" value={form.owner} onChange={put('owner')} className={FIELD}><option value="">No owner</option>
          {missing ? <option value={current.uid || 'gone'}>{current.uid ? `${personWords(current)}${team ? ' (no longer on this team)' : ''}` : GONE}</option> : null}
          {owners.map((p) => <option key={p.uid} value={p.uid}>{p.name || 'Name not recorded'}</option>)}</select></label>
        <label className="block">State <select aria-label="Milestone state" disabled={!edit} value={form.state} onChange={put('state')} className={FIELD}><option value="open">Open</option><option value="closed">Closed</option></select></label>
      </div>
      {!team && rows ? <p className={`m-0 text-[12.5px] ${MUTED}`}>The team could not be read, so nobody new can be chosen as owner.</p> : null}
      <label className="block">Outcome metric<input aria-label="Outcome metric" maxLength={300} value={form.outcome_metric} onChange={put('outcome_metric')} className={FIELD} /></label>
      <label className="block">Acceptance condition<textarea aria-label="Acceptance condition" rows={2} maxLength={2000} value={form.acceptance_condition} onChange={put('acceptance_condition')} className={FIELD} /></label>
      {edit ? <label className="block">Reason for the change (optional)<input aria-label="Reason for the change" maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} className={FIELD} /></label> : null}
      <div className="flex flex-wrap gap-2"><button type="submit" aria-disabled={busy || undefined} disabled={!form.title.trim()} className={MAIN}>{edit ? 'Save milestone' : 'Create milestone'}</button>
        {edit && <button type="button" className={PLAIN} onClick={reset}>Cancel edit</button>}</div>
    </form>}
    <p role="status" className={said ? '' : 'sr-only'}>{said}</p>
    {error && !deleting ? <p role="alert">{error}</p> : null}
    {/* The key starts it afresh at each revision, so one revision's evidence is never drawn beside the next. */}
    {canManage && edit ? <Evidence key={`${edit.uid}:${edit.revision}`} projectId={projectId} row={edit} adapter={adapter} onStale={evidenceStale} /> : null}
    {deleting ? <DeleteDialog row={deleting} busy={busy} error={error} onClose={() => { if (busy) return; setDeleting(null); setError(''); }} onDelete={(why) => remove(deleting, deleting.revision, why)} /> : null}
    {conflict ? <Conflict conflict={conflict} busy={busy} onClose={() => { if (!busy) setConflict(null); }} onTheirs={keepTheirs} onMine={() => (conflict.deleting ? remove(conflict.now, conflict.now.revision, conflict.reason) : save(conflict.now.revision))} /> : null}
  </section>;
}
