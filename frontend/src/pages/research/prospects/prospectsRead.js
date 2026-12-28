/**
 * D7857 (#7857) — the readings of a partnership prospect: the words, the order, the drafts and the
 * refusals the three screens share. Pure: no request, no DOM, nothing kept.
 */
import { dayWords } from '../projectShortlistRead.js';

export { dayWords };

export const LIST_PATH = '/research/prospects';
export const prospectPath = (uid) => `${LIST_PATH}/${encodeURIComponent(uid)}`;
/** The Worker's limits (`PROSPECT_LIMITS`), as field lengths. */
export const LENGTHS = Object.freeze({
  objective_other: 200, next_action: 300, rationale: 4000, notes: 8000,
  state_basis_url: 2000, state_basis_passage: 1000, state_basis_note: 1000, link_label: 200,
});
export const PAGE = 100;
export const PAGE_CAP = 10;

const text = (v) => (typeof v === 'string' ? v.trim() : '');

/** Today in the reader's own calendar, as the date field writes it. */
export function localDay(now = new Date()) {
  const two = (n) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`;
}

/** Every prospect the caller keeps, page by page. One failed page fails the read: a short list is never drawn as the whole. */
export async function readAll(list) {
  const items = new Map();
  let offset = 0;
  let total = 0;
  for (let page = 0; page < PAGE_CAP; page += 1) {
    const got = await list({ limit: PAGE, offset });
    if (!Array.isArray(got?.items)) throw new Error('The prospects answer was not a list.');
    total = Number(got.total) || 0;
    for (const p of got.items) items.set(p.uid, p);
    if (got.next_offset == null) return { items: [...items.values()], total: Math.max(total, items.size), complete: true };
    offset = got.next_offset;
  }
  return { items: [...items.values()], total, complete: false };
}

/** The name in the directory now, else the name saved when it was tracked. */
export const companyName = (p) => p?.company?.current_name || p?.company?.saved_name || 'Company name not recorded';
export const objectiveWords = (p) => (p?.objective === 'other' && text(p.objective_other)
  ? `${p.objective_label || 'Other'}: ${text(p.objective_other)}` : p?.objective_label || 'Not recorded');
export const prospectTitle = (p) => `${companyName(p)} · ${p?.objective_label || 'Objective not recorded'}`;

/** True while the directory still serves the record, so its source, criteria and profile link can be read. */
export const isServed = (company) => ['listed', 'listed_reviewed', 'held'].includes(company?.state);

/** What happened to the company since it was tracked; null while its record is simply listed. */
export function standing(company) {
  switch (company?.state) {
    case 'listed': case 'listed_reviewed': return null;
    case 'held': return { label: 'On hold', tone: 'hold', why: 'record under review' };
    case 'withdrawn': return { label: 'Withdrawn', tone: 'gone', why: 'saved name shown · the record has no values' };
    case 'excluded': return { label: 'Excluded from the directory', tone: 'gone', why: 'saved name shown · the record has no values' };
    case 'not_found': return { label: 'No longer in the directory', tone: 'gone', why: 'saved name shown' };
    default: return { label: 'Unavailable', tone: 'un', why: 'the company’s record could not be read' };
  }
}
export const renamedWords = (company) => (company?.renamed ? `renamed · tracked as ${company.saved_name}` : null);

const DAY = 86400000;
/** The follow-up words of NWR4 (D7059): a glyph and a word, never colour alone. */
export function dueWords(p, today = localDay()) {
  if (p?.status === 'closed') return { kind: 'closed', glyph: '✓', label: p.closed_on ? `Closed ${dayWords(p.closed_on)}` : 'Closed', sub: null };
  const due = dayWords(p?.next_action_due) ? p.next_action_due : null;
  if (!due) {
    return text(p?.next_action)
      ? { kind: 'none', glyph: '□', label: 'No due date', sub: null }
      : { kind: 'no_action', glyph: '—', label: 'No next action', sub: null };
  }
  const days = Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${due}T00:00:00Z`)) / DAY);
  if (days > 0) return { kind: 'overdue', glyph: '◷', label: `Overdue by ${days} ${days === 1 ? 'day' : 'days'}`, sub: `was due ${dayWords(due)}` };
  if (days === 0) return { kind: 'today', glyph: '●', label: 'Due today', sub: null };
  return { kind: 'due', glyph: '○', label: `Due ${dayWords(due)}`, sub: null };
}

/** Open first by due date (so overdue leads), undated after dated, closed last with the newest first. */
export function sortProspects(items) {
  const closed = (p) => (p.status === 'closed' ? 1 : 0);
  return [...items].sort((a, b) => {
    if (closed(a) !== closed(b)) return closed(a) - closed(b);
    if (closed(a)) return String(b.closed_on || '').localeCompare(String(a.closed_on || ''));
    const x = a.next_action_due || '9999-99-99';
    const y = b.next_action_due || '9999-99-99';
    return x === y ? String(b.updated_at || '').localeCompare(String(a.updated_at || '')) : x.localeCompare(y);
  });
}

export const STATUSES = Object.freeze([['open', 'Open'], ['closed', 'Closed'], ['all', 'All']]);
export function listView(items, { status = 'open', objective = '' } = {}) {
  const counts = { open: 0, closed: 0, all: items.length };
  for (const p of items) counts[p.status === 'closed' ? 'closed' : 'open'] += 1;
  const inStatus = items.filter((p) => status === 'all' || p.status === status);
  const seen = new Map();
  for (const p of inStatus) seen.set(p.objective, { key: p.objective, label: p.objective_label, n: (seen.get(p.objective)?.n || 0) + 1 });
  const objectives = [...seen.values()].sort((a, b) => a.label.localeCompare(b.label));
  if (objective && !seen.has(objective)) objectives.push({ key: objective, label: items.find((p) => p.objective === objective)?.objective_label || objective, n: 0 });
  const rows = sortProspects(inStatus.filter((p) => !objective || p.objective === objective));
  return { counts, objectives, inStatus: inStatus.length, rows };
}
const plural = (n) => (n === 1 ? 'prospect' : 'prospects');
export const countLine = (rows, status, total) => `${rows} ${status === 'all' ? '' : `${status} `}${plural(rows)}, of ${total} you track.`;

// -------------------------------------------------------------- the create sheet

export const EMPTY_TRACK = Object.freeze({ objective: '', objective_other: '', venture_id: '', next_action: '', due_on: '', rationale: '' });
/** True when something was typed or picked that closing the sheet would lose. */
export const trackDirty = (d) => Object.entries(EMPTY_TRACK).some(([k, v]) => String(d[k] ?? '') !== v);
/** What stops a press before any request: an objective, and its description for Other. */
export function trackProblem(d) {
  if (!d.objective) return { field: 'objective', message: 'Choose an objective.' };
  if (d.objective === 'other' && !text(d.objective_other)) return { field: 'objective_other', message: 'Say what the partnership would be for.' };
  return null;
}
export function trackBody(companyUid, d) {
  const body = { company_uid: companyUid, objective: d.objective };
  if (d.objective === 'other') body.objective_other = text(d.objective_other);
  if (d.venture_id) body.venture_id = Number(d.venture_id);
  for (const k of ['next_action', 'due_on', 'rationale']) if (text(d[k])) body[k] = text(d[k]);
  return body;
}
/** An existing prospect came back: does it hold what was typed, as it does after a lost answer? */
export const typedIsKept = (d, p) => (!text(d.next_action) || text(d.next_action) === text(p.next_action))
  && (!text(d.due_on) || d.due_on === p.next_action_due)
  && (!text(d.rationale) || text(d.rationale) === text(p.rationale))
  && (d.objective !== 'other' || text(d.objective_other) === text(p.objective_other));

// -------------------------------------------------------------- the edits

export const editDraft = (p) => ({
  objective: p.objective, objective_other: p.objective_other || '', next_action: p.next_action || '',
  due_on: p.next_action_due || '', rationale: p.rationale || '', notes: p.notes || '',
});
export const changedKeys = (draft, base, keys) => keys.filter((k) => text(draft[k]) !== text(base[k]));
/** Only what the member changed, under the version they read. Empty text clears a field. */
export function editBody(draft, base, keys, version) {
  const body = { version };
  const changed = changedKeys(draft, base, keys);
  for (const k of changed) if (k !== 'objective' && k !== 'objective_other') body[k] = text(draft[k]) || null;
  if (changed.includes('objective') || (draft.objective === 'other' && changed.includes('objective_other'))) {
    body.objective = draft.objective;
    if (draft.objective === 'other') body.objective_other = text(draft.objective_other);
  }
  return body;
}
/** The newer copy arrived: what the member typed stays, every field they left alone takes the newer value. */
export function rebase(draft, base, newer) {
  const next = editDraft(newer);
  for (const k of Object.keys(next)) if (text(draft[k]) !== text(base[k])) next[k] = draft[k];
  return next;
}

export const stateDraft = (p) => ({
  partnership_state: p.partnership_state,
  state_basis_url: p.partnership_state_basis?.url || '',
  state_basis_passage: p.partnership_state_basis?.passage || '',
  state_basis_note: p.partnership_state_basis?.note || '',
});
export function stateBody(d, version) {
  const body = { version, partnership_state: d.partnership_state };
  if (d.partnership_state === 'publicly_reported') {
    body.state_basis_url = text(d.state_basis_url);
    body.state_basis_passage = text(d.state_basis_passage);
  }
  if (d.partnership_state === 'privately_confirmed') body.state_basis_note = text(d.state_basis_note);
  return body;
}

// -------------------------------------------------------------- refusals

/** The current record a stale write carries, or null. */
export const staleCopy = (err) => (err?.status === 409 && err?.data?.error === 'version_stale' ? err.data.prospect || null : null);

/**
 * A failed write in words. `refused` is an answer (the Worker said no, and why); `failed` is no answer, or an
 * answer that nothing was written. `stateLabel` is the state that stays when a state change is refused.
 */
export function saveFailure(err, { retry = 'Trying again is safe.', stateLabel = null } = {}) {
  const status = Number(err?.status) || 0;
  if (staleCopy(err)) return { kind: 'stale', message: 'This prospect changed in another tab. Your edit was not saved; your text is kept below. Reload to see the newer copy.' };
  if (err?.code === 'partnership_basis_required') return { kind: 'refused', message: `Publicly reported needs a link and the passage that says so. The state stays ${stateLabel}. What you typed is kept.` };
  if (err?.code === 'partnership_note_required') return { kind: 'refused', message: `Privately confirmed needs your own dated note. The state stays ${stateLabel}. What you typed is kept.` };
  if (err?.code === 'venture_not_found') return { kind: 'refused', message: 'That venture is not one you can write to. Choose another, or None. What you typed is kept.' };
  if (status === 404) return { kind: 'refused', message: 'This record is not served any more, so nothing was saved. What you typed is kept.' };
  if (status >= 400 && status < 500 && status !== 408 && status !== 429) return { kind: 'refused', message: `${err.message || 'The save was refused.'} What you typed is kept.` };
  return { kind: 'failed', message: `The save did not finish. What you typed is kept. ${retry}` };
}

// -------------------------------------------------------------- the detail

/**
 * The criteria the detail read calls supported or unknown, with the source and date of each from the
 * completeness read (#7828). `evidence` is that read's fields by key, or null when it could not be read:
 * a criterion then keeps its word and says its source could not be read.
 */
export function criteria(discovery, evidence) {
  if (discovery?.state !== 'read') return null;
  return {
    supported: (discovery.supported || []).map((c) => ({ ...c, evidence: evidence ? evidence.get(c.field) || [] : null })),
    unknown: discovery.unknown || [],
  };
}
export function evidenceByField(completeness) {
  const fields = completeness?.jobs?.partner_discovery?.fields;
  if (!Array.isArray(fields)) throw new Error('The completeness answer had no partner discovery criteria.');
  return new Map(fields.map((f) => [f.field, Array.isArray(f.evidence) ? f.evidence : []]));
}
export const safeHref = (value) => { try { const u = new URL(value); return /^https?:$/.test(u.protocol) ? u.href : null; } catch { return null; } };
export const hostWords = (value) => { try { return new URL(value).hostname; } catch { return 'link'; } };

/** Possible overlap, worded as possible. Nothing found and nothing readable are both "not assessed", never "none". */
export function overlapWords(overlap, name) {
  if (overlap?.state === 'possible_overlap' && overlap.matches?.length) {
    return { kind: 'possible', matches: overlap.matches.map((m) => ({ ...m, role_words: m.role === 'subject' ? 'the subject of your analysis' : 'listed as a competitor in your analysis' })) };
  }
  if (overlap?.state === 'no_link_found') return { kind: 'not_assessed', reason: `None of your analyses links to ${name}. That is not a finding that there is no overlap.` };
  return { kind: 'unknown', reason: overlap?.reason || 'Your analyses could not be checked.' };
}
