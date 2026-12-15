/**
 * D7850 (#7850, canvas RCQ-04, D7809-p2) — what the Research Project Overview's
 * Shortlist panel says, read from two reads joined: the project's subjects,
 * from the comparisons read the page already holds
 * (`routes/research_project_comparisons.ts`, D5157 part 3), and each
 * subject's rationale, private note, status, next action and due date, from
 * the notes read of #7818 (`routes/research_project_subject_notes.ts`). Pure,
 * so the panel and the tests read the same words.
 *
 * HONEST STATES. Each read is loading, unreadable or ok, and an unreadable
 * read is never an empty list. A notes read that failed keeps the subjects on
 * screen with their notes Unavailable. A subject with no note reads Not
 * recorded, and a status is never set for the member: Save asks for one.
 * On hold and Withdrawn use the review-status words of board RCT-00; a record
 * no longer in the directory shows the name kept when it was added. Nothing
 * is scored, ranked or summed; the order is the order added.
 */
import { NOT_RECORDED } from './researchStates.js';
import { subjectHref } from './researchComparisons.js';

/** The three status words #7818 stores (owner answer Q5 A), in this order and no other. */
export const SHORTLIST_STATUSES = Object.freeze([
  Object.freeze({ value: 'considering', label: 'Considering' }),
  Object.freeze({ value: 'shortlisted', label: 'Shortlisted' }),
  Object.freeze({ value: 'set_aside', label: 'Set aside' }),
]);
const STATUS_LABEL = Object.fromEntries(SHORTLIST_STATUSES.map((s) => [s.value, s.label]));
export const statusLabel = (value) => STATUS_LABEL[value] || null;

/** The filters above the list: All, then one per status. */
export const SHORTLIST_FILTERS = Object.freeze(['all', ...SHORTLIST_STATUSES.map((s) => s.value)]);

/**
 * A subject's record state as the comparisons read reports it, in the words
 * of RCT-00. `linked` is false where the record has no page to open.
 */
export const SUBJECT_STATES = Object.freeze({
  listed: Object.freeze({ label: null, why: null, linked: true }),
  held: Object.freeze({ label: 'On hold', why: null, linked: true, tone: 'hold' }),
  withdrawn: Object.freeze({ label: 'Withdrawn', why: 'name as kept when added', linked: false, tone: 'gone' }),
  removed: Object.freeze({ label: 'No longer in the directory', why: 'name as kept when added', linked: false, tone: 'gone' }),
  unreadable: Object.freeze({ label: 'Unavailable', why: 'The directory could not be read just now', linked: true, tone: 'un' }),
});
export const subjectState = (state) => SUBJECT_STATES[state] || SUBJECT_STATES.unreadable;

export const KIND_LABEL = Object.freeze({ company: 'Company', fund: 'Fund' });

export const SHORTLIST_COPY = Object.freeze({
  title: 'Shortlist',
  sub: 'The companies and funds in this project, and why each is here',
  add: 'Add companies',
  addHref: '/research/companies',
  loading: 'Loading the shortlist',
  subjectsUnavailable: 'The shortlist could not be read just now. This is not an empty shortlist; nothing about it has changed.',
  empty: 'Nothing in this project yet. Add companies from the directory or a profile; each arrives with no status until you pick one.',
  notesUnavailable: 'Rationale, notes and next actions did not load. The subjects below still open.',
  archived: 'Archived · read-only. Restore the project to edit the shortlist.',
  onlyYou: 'Only you see this',
  noDue: 'no due date',
  filterEmpty: 'No subject has this status.',
  pickStatus: 'Pick a status to save. Nothing is set for you.',
  saving: 'Saving',
  savesOne: 'Saves this subject only',
  foot: 'A listed subject shows its current name; any other, the name kept when it was added. No order but the order added; nothing is scored.',
});

/** A read held by `useProjectRead`: loading, failed (or not_found) or ok. */
export function readState(read) {
  if (!read || read.status === 'loading') return read?.value ? 'ok' : 'loading';
  if (read.status === 'ok' && read.value && typeof read.value === 'object') return 'ok';
  return 'failed';
}

const text = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);

/** One note as stored, or null when none is kept for this subject. */
export function noteOf(notes, kind, uid) {
  const n = notes && notes[kind] && Object.prototype.hasOwnProperty.call(notes[kind], uid) ? notes[kind][uid] : null;
  if (!n || typeof n !== 'object') return null;
  return {
    rationale: text(n.rationale),
    private_note: text(n.private_note),
    status: STATUS_LABEL[n.status] ? n.status : null,
    next_action: text(n.next_action),
    due_day: typeof n.due_day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(n.due_day) ? n.due_day : null,
    revision: Number.isSafeInteger(n.revision) && n.revision >= 0 ? n.revision : 0,
    updated_at: n.updated_at || null,
  };
}

/**
 * The panel's rows, in the order the comparisons read lists them (the order
 * added). `notes` is the notes read's value, or null when it is not ok; each
 * row then carries `note: undefined` so the panel says Unavailable.
 */
export function shortlistRows(compared, notesValue, notesOk) {
  const subjects = Array.isArray(compared?.subjects) ? compared.subjects : [];
  const notes = notesOk ? notesValue?.notes || {} : null;
  return subjects
    .filter((s) => s && (s.kind === 'company' || s.kind === 'fund') && typeof s.uid === 'string')
    .map((s) => {
      const state = subjectState(s.state);
      return {
        key: `${s.kind}:${s.uid}`,
        kind: s.kind,
        uid: s.uid,
        name: text(s.name) || NOT_RECORDED,
        state: SUBJECT_STATES[s.state] ? s.state : 'unreadable',
        stateWords: state,
        href: state.linked ? subjectHref(s.kind, s.uid) : null,
        addedAt: s.added_at || null,
        note: notes ? noteOf(notes, s.kind, s.uid) : undefined,
      };
    });
}

/** How many rows carry each status; a row with no status counts only in All. */
export function statusCounts(rows) {
  const counts = { all: rows.length };
  for (const s of SHORTLIST_STATUSES) counts[s.value] = 0;
  for (const r of rows) if (r.note?.status) counts[r.note.status] += 1;
  return counts;
}

export function filterRows(rows, filter) {
  if (!filter || filter === 'all') return rows;
  return rows.filter((r) => r.note?.status === filter);
}

/** The editable copy of a note. A subject with no note starts empty and with no status. */
export function draftFrom(note) {
  return {
    rationale: note?.rationale || '',
    private_note: note?.private_note || '',
    status: note?.status || '',
    next_action: note?.next_action || '',
    due_day: note?.due_day || '',
  };
}

/** Save is offered once a status is chosen; the Worker would otherwise pick Considering for the member. */
export const canSave = (draft) => Boolean(draft && STATUS_LABEL[draft.status]);

/** The PUT body for `researchProjectSubjectNotesApi.save`: every field, empty as null, with the revision read. */
export function saveBody(draft, note) {
  const blank = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);
  return {
    expected_revision: note?.revision || 0,
    rationale: blank(draft.rationale),
    private_note: blank(draft.private_note),
    status: draft.status,
    next_action: blank(draft.next_action),
    due_day: blank(draft.due_day),
  };
}

const codeOf = (err) => err?.code || err?.detail || (typeof err?.message === 'string' && /^[a-z_]+$/.test(err.message) ? err.message : null);

/**
 * What a refused or failed save says. Every outcome keeps what was typed:
 * `conflict` (the note changed elsewhere) offers the newer note, `archived`
 * says the project is read-only, `failed` offers Try again.
 */
export function saveFailure(err) {
  const code = codeOf(err);
  if (err?.status === 409 && code === 'subject_notes_conflict') {
    return { kind: 'conflict', message: 'This note was changed in another tab. Nothing was saved. Your text is kept below; copy it, then load the newer note.' };
  }
  if (err?.status === 409 && code === 'project_archived') {
    return { kind: 'archived', message: 'This project was archived. Nothing was saved. Your text is kept below.' };
  }
  if (err?.status === 403) {
    return { kind: 'refused', message: 'This session cannot change the shortlist. Nothing was saved. Your text is kept below.' };
  }
  if (err?.status === 400) {
    return { kind: 'invalid', message: 'A field was not accepted. Nothing was saved. Your text is kept below.' };
  }
  return { kind: 'failed', message: 'The shortlist did not answer. Nothing was saved. Your text is kept here.' };
}

/** A stored day (`YYYY-MM-DD`) as "2 Dec 2026", read in UTC so it never shifts a day. */
export function dayWords(day) {
  if (typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
  const d = new Date(`${day}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return null;
  return new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(d);
}
