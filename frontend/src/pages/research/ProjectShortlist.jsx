/**
 * D7850 (#7850) — the Shortlist panel on a Research Project's Overview, to
 * board RCQ-04 (`design/incoming/Research Companies Search and Shortlist
 * Page.dc.html`, D7809-p2; owner answers Q4 A and Q5 A), beside the Progress
 * card and not inside it.
 *
 * Two reads joined (`projectShortlistRead.js`): the subjects come from the
 * comparisons read the project page already holds, passed in by the mount
 * line with no second request; the notes come from #7818's notes read. Each
 * subject shows its rationale, a private note marked "Only you see this", its
 * status (Considering, Shortlisted or Set aside), next action and due date,
 * edited in place and saved through the notes route. A save refused because
 * the note changed elsewhere, or one that failed, keeps what was typed.
 * Loading, empty, unreadable with Retry and archived (read-only) are separate
 * states; a failed notes read keeps the subjects with their notes Unavailable.
 * The Comparisons tab's own subject list is not touched.
 *
 * D10633 (#10633): the foot sends the shortlisted entries to one named reviewer
 * and shows the outcome once it took effect (`../inbox/cases/SendForReview.jsx`).
 */
import React, { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { StateChip, Unrecorded } from '../../ui/Honesty';
import { researchProjectSubjectNotesApi } from '../../lib/api/researchProjectSubjectNotes.js';
import SourceReview from '../inbox/cases/SendForReview.jsx';
import { useProjectRead } from './MyResearch.jsx';
import { shortDate } from './researchHome.js';
import {
  KIND_LABEL, SHORTLIST_COPY as COPY, SHORTLIST_FILTERS, SHORTLIST_STATUSES,
  canSave, dayWords, draftFrom, filterRows, readState, saveBody, saveFailure,
  shortlistRows, statusCounts, statusLabel,
} from './projectShortlistRead.js';

const CARD = 'flex flex-col gap-3 rounded-xl border border-axal-hairline bg-white p-4 dark:border-gray-700 dark:bg-gray-900';
const BTN = 'inline-flex min-h-[44px] items-center justify-center rounded-lg border border-axal-hairline bg-white px-3 text-[12.5px] font-bold text-axal-ink hover:bg-axal-ground disabled:opacity-50 sm:min-h-[32px] dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100 dark:hover:bg-gray-800';
const PRIMARY = 'inline-flex min-h-[44px] items-center justify-center rounded-lg bg-violet-700 px-3 text-[12.5px] font-bold text-white hover:bg-violet-800 disabled:opacity-50 sm:min-h-[32px] dark:bg-violet-500 dark:hover:bg-violet-400';
const INPUT = 'w-full rounded-md border border-axal-hairline bg-white px-2.5 py-2 text-[13px] text-axal-ink dark:border-gray-700 dark:bg-gray-950 dark:text-gray-100';
const H2 = 'text-[15px] font-extrabold text-axal-ink dark:text-white';
const MUTED = 'text-[12.5px] text-axal-muted dark:text-gray-400';
const FAINT = 'text-[11.5px] text-axal-faint dark:text-gray-500';
const LABEL = 'text-[12px] font-bold text-axal-ink dark:text-white';
const LINK = 'font-bold text-violet-700 underline hover:text-violet-900 dark:text-violet-300 dark:hover:text-violet-200';
const ONLY = 'rounded bg-axal-ground px-1.5 py-0.5 text-[10.5px] font-bold uppercase tracking-wide text-axal-muted dark:bg-gray-800 dark:text-gray-300';
const TONE = {
  hold: 'border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-500/50 dark:bg-amber-500/10 dark:text-amber-300',
  gone: 'border-gray-300 bg-gray-50 text-gray-700 dark:border-gray-600 dark:bg-gray-800 dark:text-gray-300',
};

function RecordState({ words, testid }) {
  if (!words.label) return null;
  return (
    <p className="flex flex-wrap items-center gap-2 text-[12px]" data-testid={testid}>
      {words.tone === 'un'
        ? <StateChip kind="unavailable" />
        : <span className={`rounded-full border px-2 py-0.5 text-[11px] font-bold ${TONE[words.tone]}`}>{words.label}</span>}
      {words.why ? <span className={MUTED}>{words.why}</span> : null}
    </p>
  );
}

function Editor({ row, projectUid, onSaved, onReload, onCancel }) {
  const [draft, setDraft] = useState(() => draftFrom(row.note));
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState(null);
  const first = useRef(null);
  const loading = useRef(false);
  useEffect(() => { if (typeof first.current?.focus === 'function') first.current.focus(); }, []);
  // "Load the newer note": once the re-read brings a newer revision, the form shows it.
  const revision = row.note?.revision ?? 0;
  useEffect(() => {
    if (!loading.current) return;
    loading.current = false;
    setDraft(draftFrom(row.note));
    setFailure(null);
  }, [revision]);
  const loadNewer = () => { loading.current = true; onReload(); };
  const id = (f) => `shortlist-${row.kind}-${row.uid}-${f}`;
  const set = (field) => (e) => setDraft((d) => ({ ...d, [field]: e.target.value }));
  const save = async (e) => {
    e.preventDefault();
    if (!canSave(draft) || busy) return;
    setBusy(true);
    setFailure(null);
    try {
      await researchProjectSubjectNotesApi.save(projectUid, row.kind, row.uid, saveBody(draft, row.note));
      onSaved();
    } catch (err) {
      setFailure(saveFailure(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form className="flex flex-col gap-3" onSubmit={save} aria-busy={busy} data-testid={`shortlist-editor-${row.uid}`}>
      <label className="flex flex-col gap-1" htmlFor={id('rationale')}>
        <span className={LABEL}>Rationale</span>
        <textarea ref={first} id={id('rationale')} className={INPUT} rows={2} maxLength={4000} value={draft.rationale} onChange={set('rationale')} data-testid="shortlist-input-rationale" />
      </label>
      <label className="flex flex-col gap-1" htmlFor={id('note')}>
        <span className={LABEL}>Note · <span className={ONLY}>{COPY.onlyYou}</span></span>
        <textarea id={id('note')} className={INPUT} rows={2} maxLength={10000} value={draft.private_note} onChange={set('private_note')} data-testid="shortlist-input-note" />
      </label>
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
        <fieldset className="flex flex-col gap-1">
          <legend className={LABEL}>Status</legend>
          <div className="flex flex-wrap gap-1">
            {SHORTLIST_STATUSES.map((s) => (
              <label key={s.value} className={`${BTN} cursor-pointer has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-violet-600 has-[:checked]:border-violet-600 has-[:checked]:bg-violet-50 dark:has-[:checked]:border-violet-400 dark:has-[:checked]:bg-violet-500/15`}>
                <input type="radio" className="sr-only" name={id('status')} value={s.value} checked={draft.status === s.value} onChange={set('status')} data-testid={`shortlist-status-${s.value}`} />
                {s.label}
              </label>
            ))}
          </div>
        </fieldset>
        <label className="flex flex-1 flex-col gap-1" htmlFor={id('next')}>
          <span className={LABEL}>Next action</span>
          <input id={id('next')} className={INPUT} maxLength={1000} value={draft.next_action} onChange={set('next_action')} data-testid="shortlist-input-next" />
        </label>
        <label className="flex flex-col gap-1 sm:w-[160px]" htmlFor={id('due')}>
          <span className={LABEL}>Due date <em className="font-normal text-axal-muted dark:text-gray-400">optional</em></span>
          <input id={id('due')} type="date" className={INPUT} value={draft.due_day} onChange={set('due_day')} data-testid="shortlist-input-due" />
        </label>
      </div>
      {failure ? (
        <div role="alert" className="flex flex-col gap-2" data-testid="shortlist-save-failure" data-kind={failure.kind}>
          <p className="flex flex-wrap items-center gap-2 text-[12.5px] text-axal-ink dark:text-gray-100">
            <StateChip kind={failure.kind === 'failed' ? 'unavailable' : 'refused'} label={failure.kind === 'failed' ? 'Not saved' : 'Refused'} />
            {failure.message}
          </p>
          {failure.kind === 'conflict' ? <button type="button" className={`${BTN} self-start`} onClick={loadNewer} data-testid="shortlist-load-newer">Load the newer note</button> : null}
        </div>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <button type="submit" className={PRIMARY} disabled={busy || !canSave(draft)} data-testid="shortlist-save">{failure?.kind === 'failed' ? 'Try again' : 'Save'}</button>
        <button type="button" className={BTN} onClick={onCancel} data-testid="shortlist-cancel">Cancel</button>
        {busy ? <span className={FAINT} role="status"><StateChip kind="provisional" label={COPY.saving} /></span>
          : <span className={FAINT}>{canSave(draft) ? COPY.savesOne : COPY.pickStatus}</span>}
      </div>
    </form>
  );
}

function Subject({ row, archived, notesOk, editing, projectUid, onEdit, onDone, onReload }) {
  const editBtn = useRef(null);
  const wasEditing = useRef(false);
  useEffect(() => {
    if (wasEditing.current && !editing && typeof editBtn.current?.focus === 'function') editBtn.current.focus();
    wasEditing.current = editing;
  }, [editing]);
  const note = row.note;
  const status = note ? statusLabel(note.status) : null;
  const unavailable = !notesOk;
  return (
    <li className="flex flex-col gap-2 border-t border-axal-hairline pt-3 first:border-t-0 first:pt-0 dark:border-gray-700" data-testid={`shortlist-subject-${row.uid}`} data-state={row.state}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1">
          {row.href ? <Link className={LINK} to={row.href} data-testid="shortlist-subject-name">{row.name}</Link>
            : <b className="text-axal-ink dark:text-white" data-testid="shortlist-subject-name">{row.name}</b>}
          <span className={FAINT}>{KIND_LABEL[row.kind]}</span>
          <span className={FAINT}>added {shortDate(row.addedAt)}</span>
        </div>
        <div className="flex items-center gap-2">
          <span className="text-[12px]" data-testid="shortlist-subject-status">
            {unavailable ? <StateChip kind="unavailable" /> : status ? <b className="text-axal-ink dark:text-white">{status}</b> : <Unrecorded size="sm" />}
          </span>
          {!archived && notesOk && !editing ? <button type="button" ref={editBtn} className={BTN} aria-label={`Edit ${row.name}`} onClick={onEdit} data-testid="shortlist-edit">Edit</button> : null}
        </div>
      </div>
      <RecordState words={row.stateWords} testid="shortlist-subject-state" />
      {editing ? (
        <Editor row={row} projectUid={projectUid} onSaved={() => onDone(true)} onCancel={() => onDone(false)} onReload={onReload} />
      ) : (
        <dl className="grid grid-cols-[96px_minmax(0,1fr)] gap-x-3 gap-y-1 text-[12.5px]">
          <dt className="font-bold text-axal-muted dark:text-gray-400">Rationale</dt>
          <dd className="text-axal-ink dark:text-gray-100" data-testid="shortlist-subject-rationale">{unavailable ? <StateChip kind="unavailable" /> : note?.rationale || <Unrecorded size="sm" />}</dd>
          <dt className="font-bold text-axal-muted dark:text-gray-400">Next action</dt>
          <dd className="text-axal-ink dark:text-gray-100" data-testid="shortlist-subject-next">
            {unavailable ? <StateChip kind="unavailable" /> : note?.next_action
              ? <>{note.next_action} · {note.due_day ? <>due {dayWords(note.due_day)}</> : <span className={MUTED}>{COPY.noDue}</span>}</>
              : <Unrecorded size="sm" />}
          </dd>
          {!unavailable && note?.private_note ? (
            <>
              <dt className="font-bold text-axal-muted dark:text-gray-400">Note</dt>
              <dd className="text-axal-ink dark:text-gray-100" data-testid="shortlist-subject-note"><span className={ONLY}>{COPY.onlyYou}</span> {note.private_note}</dd>
            </>
          ) : null}
        </dl>
      )}
    </li>
  );
}

/**
 * `compared` and `retryCompared` are the page's comparisons read; `archived`
 * makes the panel read-only. The notes are read here, once per project.
 */
export default function ProjectShortlist({ projectUid, compared, retryCompared, archived = false, className = '' }) {
  const [version, setVersion] = useState(0);
  const [notesRead, retryNotes] = useProjectRead(() => researchProjectSubjectNotesApi.list(projectUid), `${projectUid}:${version}`);
  const [filter, setFilter] = useState('all');
  const [editing, setEditing] = useState(null);
  const subjects = readState(compared);
  const notes = readState(notesRead);
  const notesOk = notes === 'ok';
  const rows = subjects === 'ok' ? shortlistRows(compared.value, notesRead.value, notesOk) : [];
  const counts = statusCounts(notesOk ? rows : []);
  const shown = filterRows(rows, notesOk ? filter : 'all');
  const reloadNotes = () => setVersion((n) => n + 1);

  return (
    <section className={`${CARD} ${className}`} aria-labelledby="project-shortlist-heading" data-testid="project-shortlist">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 id="project-shortlist-heading" className={H2}>{COPY.title}</h2>
          <p className={MUTED}>{COPY.sub}</p>
        </div>
        {!archived ? <Link className={PRIMARY} to={COPY.addHref} data-testid="shortlist-add">{COPY.add}</Link> : null}
      </div>
      {archived ? <p role="status" className="flex items-center gap-2 rounded-lg border border-axal-hairline bg-axal-ground px-3 py-2 text-[12.5px] text-axal-muted dark:border-gray-700 dark:bg-gray-950 dark:text-gray-300" data-testid="shortlist-archived"><StateChip kind="refused" label="Read-only" />{COPY.archived}</p> : null}
      {subjects === 'loading' ? <p role="status" aria-busy="true" data-testid="shortlist-loading"><StateChip kind="provisional" label={COPY.loading} /></p> : null}
      {subjects === 'failed' ? (
        <div role="alert" className="flex flex-col gap-2" data-testid="shortlist-unavailable">
          <p className="flex flex-wrap items-center gap-2 text-[12.5px] text-axal-ink dark:text-gray-100"><StateChip kind="unavailable" />{COPY.subjectsUnavailable}</p>
          <button type="button" className={`${BTN} self-start`} onClick={retryCompared} data-testid="shortlist-retry">Try again</button>
        </div>
      ) : null}
      {subjects === 'ok' && !rows.length ? <p className={MUTED} data-testid="shortlist-empty"><StateChip kind="not_recorded" label="None" /> {COPY.empty}</p> : null}
      {subjects === 'ok' && rows.length ? (
        <>
          {notes === 'failed' ? (
            <div role="alert" className="flex flex-wrap items-center gap-2 text-[12.5px] text-axal-ink dark:text-gray-100" data-testid="shortlist-notes-unavailable">
              <StateChip kind="unavailable" />{COPY.notesUnavailable}
              <button type="button" className={BTN} onClick={retryNotes} data-testid="shortlist-notes-retry">Try again</button>
            </div>
          ) : null}
          {notes === 'loading' ? <p className={FAINT} role="status" data-testid="shortlist-notes-loading">Reading rationale and notes…</p> : null}
          {notesOk ? (
            <div className="flex flex-wrap gap-1" role="group" aria-label="Show" data-testid="shortlist-filters">
              {SHORTLIST_FILTERS.map((f) => (
                <button key={f} type="button" className={`${BTN} aria-pressed:border-violet-600 aria-pressed:bg-violet-50 dark:aria-pressed:border-violet-400 dark:aria-pressed:bg-violet-500/15`}
                  aria-pressed={filter === f} onClick={() => setFilter(f)} data-testid={`shortlist-filter-${f}`}>
                  {f === 'all' ? 'All' : statusLabel(f)} <span className="ml-1 font-mono">{counts[f]}</span>
                </button>
              ))}
            </div>
          ) : null}
          {shown.length ? (
            <ul className="flex flex-col gap-3" data-testid="shortlist-list">
              {shown.map((r) => (
                <Subject key={r.key} row={r} archived={archived} notesOk={notesOk} projectUid={projectUid}
                  editing={editing === r.key} onEdit={() => setEditing(r.key)}
                  onDone={(saved) => { setEditing(null); if (saved) reloadNotes(); }}
                  onReload={reloadNotes} />
              ))}
            </ul>
          ) : <p className={MUTED} data-testid="shortlist-filter-empty">{COPY.filterEmpty}</p>}
          <p className={FAINT}>{COPY.foot}</p>
          {notesOk ? <div className="border-t border-axal-hairline pt-3 dark:border-gray-700" data-testid="shortlist-review"><SourceReview key={version} query={{ kind: 'shortlist', project: projectUid }} title={COPY.title} canSend={!archived} /></div> : null}
        </>
      ) : null}
    </section>
  );
}
