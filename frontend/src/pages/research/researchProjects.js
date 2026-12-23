/**
 * D5157 (#5157) — what My Research and the project workspace say, read from
 * the Research Project store (`routes/research_projects.ts`). Pure, so the
 * pages and the tests read the same words.
 *
 * HONEST STATES. A read is loading, unreadable or ok, and an unreadable read
 * is never an empty list. Counts here are counts of stored links, so zero is a
 * recorded zero ("No evidence yet"). What no store holds yet (key questions,
 * the brief) reads Not recorded with its reason, never a zero or a sample.
 */
import { NOT_RECORDED, answerabilityOf, indexStateOf } from './researchStates.js';
import { readMarketQuery } from './marketDirectoryQuery.js';
import { SOURCE_GONE, dayWords, roomOf } from './roomLibraryModel.js';

/** The Worker's CHECK limits, mirrored for the form's own messages. */
export const LIMITS = { title: 160, question: 1000, objective: 2000, scope: 1000, exclusions: 1000 };

export const PROJECT_STATUS = {
  in_progress: { label: 'In progress', tone: 'info' },
  complete: { label: 'Complete', tone: 'ok' },
  archived: { label: 'Archived', tone: 'neutral' },
};
export const statusOf = (p) => PROJECT_STATUS[p?.status] || { label: NOT_RECORDED, tone: 'neutral' };

/**
 * The workspace's tabs. Overview, Evidence, (part 2) Findings and (part 3)
 * Comparisons have a store behind them; Study (D7729) is the market study's
 * frame, `study/StudyFrame.jsx`, on its own store (D7719).
 */
export const PROJECT_TABS = [
  { slug: 'overview', label: 'Overview', built: true },
  { slug: 'evidence', label: 'Evidence', built: true },
  { slug: 'findings', label: 'Findings', built: true },
  { slug: 'comparisons', label: 'Comparisons', built: true },
  { slug: 'brief', label: 'Brief', built: true },
  { slug: 'study', label: 'Study', built: true },
];

export const NOT_STORED = {
  tab: 'Not stored yet. This part of the project comes in a later release.',
};

/** `read` is `{ status: 'loading' | 'failed' | 'ok', value }`. */
export function readState(read) {
  if (!read || read.status === 'loading') return 'loading';
  if (read.status === 'failed') return 'unreadable';
  return 'ok';
}

/** "N sources · M answerable in Ask", or the recorded zero. */
export function evidenceLine(counts) {
  const total = Number(counts?.evidence);
  if (!Number.isFinite(total)) return NOT_RECORDED;
  if (total === 0) return 'No evidence yet';
  const answerable = Number(counts?.answerable) || 0;
  return `${total} ${total === 1 ? 'source' : 'sources'} · ${answerable} answerable in Ask`;
}

/** One My Research card. */
export function projectCard(p) {
  const counts = p?.counts || null;
  const answers = Number(counts?.answers || 0) + Number(counts?.sessions || 0);
  return {
    uid: p.uid,
    title: p.title || 'Untitled project',
    question: p.question || '',
    status: statusOf(p),
    archived: p.status === 'archived',
    evidence: evidenceLine(counts),
    ask: counts ? (answers ? `${counts.sessions} Ask ${counts.sessions === 1 ? 'session' : 'sessions'} · ${counts.answers} kept ${counts.answers === 1 ? 'answer' : 'answers'}` : 'No Ask history yet') : NOT_RECORDED,
    updated: p.updated_at || null,
    archivedAt: p.archived_at || null,
    to: `/research/projects/${encodeURIComponent(p.uid)}`,
  };
}

/** The list read as cards, newest touched first (the Worker's order is kept). */
export function projectList(read) {
  const state = readState(read);
  if (state !== 'ok') return { state };
  const items = Array.isArray(read.value?.items) ? read.value.items : [];
  return { state, cards: items.filter((p) => p && p.uid).map(projectCard), archivedCount: Number(read.value?.archived_count || 0) };
}

/**
 * D7735 (canvas D7703-p3 RST-28 B): the needs-review count on a My Research card, from #7726's one list-level read
 * (`GET /research/projects/study-review-counts`, up to 20 projects a request). `counts` holds only what a read returned:
 * a project with no study has no entry, and a batch that failed adds none, so both draw no badge, never 0. A count of
 * 0 draws none either ("Nothing needs review … The card shows no badge").
 */
export const REVIEW_COUNT_BATCH = 20;
export function reviewBatches(uids, size = REVIEW_COUNT_BATCH) {
  const unique = [...new Set((uids || []).filter(Boolean))];
  const out = [];
  for (let i = 0; i < unique.length; i += size) out.push(unique.slice(i, i + size));
  return out;
}
/** Merge the answers of the batches that were read; only the uids a batch asked for are kept. */
export function mergeReviewCounts(batches, settled) {
  const out = Object.create(null);
  settled.forEach((r, i) => {
    const counts = r?.status === 'fulfilled' ? r.value?.counts : null;
    if (!counts || typeof counts !== 'object') return;
    for (const uid of batches[i] || []) {
      if (Object.prototype.hasOwnProperty.call(counts, uid)) out[uid] = counts[uid];
    }
  });
  return out;
}
export function reviewBadge(counts, uid) {
  const n = counts ? counts[uid] : undefined;
  if (!Number.isInteger(n) || n <= 0) return null;
  return `${n} ${n === 1 ? 'needs' : 'need'} review`;
}

/** RS-01's Recent research projects: the newest three active projects. */
export function recentProjects(read, n = 3) {
  const list = projectList(read);
  if (list.state !== 'ok') return list;
  return { state: 'ok', cards: list.cards.slice(0, n), total: list.cards.length };
}

/** Where a piece of evidence came from: added to the project, a collection, or both. */
export function evidenceOrigin(d) {
  const via = Array.isArray(d?.via_collections) ? d.via_collections : [];
  const parts = [];
  if (d?.direct) parts.push('Added to this project');
  if (via.length) parts.push(`Via ${via.join(', ')}`);
  return parts.join(' · ') || NOT_RECORDED;
}

/**
 * D6913 part 5 (RS-15 B): the Origin column. An upload reads "Uploaded by you"; a data-room reference reads
 * "Data room (granted)" with its room and the grant's end ("Available until …", or "No expiry set" when the founder set
 * none). A reference whose grant no longer reaches the file stays, reading "Source no longer available" and its reason in
 * the RS-16 words; a lapsed NDA file has no name and goes back to the room. The Worker decides each of these (`room`).
 */
export const ROOM_ORIGIN = 'Data room (granted)';
export const UPLOADED = 'Uploaded by you';
export const ROOM_NOTE = 'Data room (granted) sources stay while your grant is live. The expiry shown is the grant’s, or “No expiry set” when the founder set none.';
export function evidenceProvenance(d) {
  const r = roomOf(d);
  if (!r) return { origin: UPLOADED, room: false };
  const name = d?.room?.project_name || null;
  const base = { origin: ROOM_ORIGIN, room: true, chip: r.chip };
  if (r.lost) {
    return {
      ...base, lost: true, nameless: r.nameless, gone: SOURCE_GONE, reason: r.reasonWords,
      title: r.nameless ? `A file behind an NDA with ${name || 'this founder'}` : null,
    };
  }
  const access = d?.room?.access;
  const until = access ? dayWords(access.until) : null;
  return { ...base, lost: false, access: !access ? NOT_RECORDED : until ? `Available until ${until}` : 'No expiry set' };
}

/** The Evidence tab's rows, each with the Library's two states kept apart. */
export function evidenceRows(item) {
  const list = Array.isArray(item?.evidence) ? item.evidence : [];
  return list.map((d, i) => {
    const provenance = evidenceProvenance(d);
    return {
      n: i + 1,
      uid: d.uid,
      title: provenance.title || d.title || 'Untitled document',
      origin: evidenceOrigin(d),
      provenance,
      direct: Boolean(d.direct),
      year: d.source_year ?? null,
      kind: d.kind || null,
      index: indexStateOf(d),
      answer: answerabilityOf(d),
      note: d.index_state === 'failed' || d.index_state === 'unsupported' ? (d.index_note || null) : null,
      passages: Number.isFinite(Number(d.passages_used)) ? Number(d.passages_used) : null,
    };
  });
}

/** RS-02 Progress, from what is stored: answerable evidence as a fraction. */
export function progressFractions(item, questions) {
  const rows = Array.isArray(item?.evidence) ? item.evidence : [];
  return {
    answerable: { n: rows.filter((d) => d.in_ask === true).length, of: rows.length },
    keyQuestions: studyQuestionsView(questions),
  };
}

/** D7730: both project surfaces share the same recorded counts and question rows. */
export function studyQuestionsView(read) {
  if (!read || read.status === 'loading') return { state: 'loading' };
  if (read.status !== 'ok') return { state: 'unavailable' };
  const { recorded, counts, questions } = read.value ?? {};
  if (recorded === false) return { state: 'none' };
  if (recorded !== true || !Array.isArray(questions) ||
      !['total', 'answered', 'open'].every(key => Number.isInteger(counts?.[key]) && counts[key] >= 0)) {
    return { state: 'unavailable' };
  }
  if (counts.total === 0 && questions.length === 0) return { state: 'none' };
  return { state: 'value', answered: counts.answered, total: counts.total, open: counts.open,
    openQuestions: questions.filter(question => question.status === 'open') };
}

/** Client-side check of a create or edit form; the Worker checks again. */
export function draftErrors(draft, { creating = false } = {}) {
  const errors = {};
  const q = String(draft?.question ?? '').trim();
  if (!q) errors.question = 'Write the question this research answers.';
  else if (q.length > LIMITS.question) errors.question = `Keep the question under ${LIMITS.question} characters.`;
  const t = String(draft?.title ?? '').trim();
  if (!creating && !t) errors.title = 'A project needs a title.';
  if (t.length > LIMITS.title) errors.title = `Keep the title under ${LIMITS.title} characters.`;
  for (const name of ['objective', 'scope', 'exclusions']) {
    if (String(draft?.[name] ?? '').trim().length > LIMITS[name]) errors[name] = `Keep this under ${LIMITS[name]} characters.`;
  }
  return errors;
}

/** The body a form sends: trimmed text, empty optional text as null. */
export function draftBody(draft, { creating = false } = {}) {
  const text = (v) => String(v ?? '').trim();
  const body = { question: text(draft.question) };
  if (text(draft.title)) body.title = text(draft.title);
  for (const name of ['objective', 'scope', 'exclusions']) {
    const v = text(draft[name]);
    if (v) body[name] = v;
    else if (!creating) body[name] = null;
  }
  return body;
}

/** A tracked sector's name as carried in a link: plain text, at most 120 characters, or none. */
const SECTOR_RE = /^[\p{L}\p{N}][\p{L}\p{N} &/.,'()+-]{0,119}$/u;

/**
 * `?new=1&question=…` opens the create form, prefilled. D7729: New market
 * research may add the market it started from (`marketDirectoryExport.js`):
 * `market`, `sector`, `country` (repeatable), `fresh` and `src`. Each is read
 * back through the checks `readMarketQuery` applies (a slug, two-letter codes,
 * at most 20, the Worker's freshness and source lists) and anything else is
 * dropped; no valid `market` means no origin. The Worker checks it all again
 * and reads the tracked sector itself: `sector` is shown, never sent.
 */
export function newFromSearch(search) {
  const params = new URLSearchParams(search || '');
  const out = { open: params.get('new') === '1', question: (params.get('question') || '').slice(0, LIMITS.question), origin: null };
  const asked = new URLSearchParams();
  asked.set('open', params.get('market') || '');
  for (const c of params.getAll('country')) asked.append('country', c);
  for (const k of ['fresh', 'src']) if (params.get(k)) asked.set(k, params.get(k));
  const view = readMarketQuery(asked);
  if (!view.open || view.open.length > 64) return out;
  const sector = String(params.get('sector') || '').trim();
  out.origin = {
    market: view.open,
    sector: SECTOR_RE.test(sector) ? sector : null,
    country: view.country,
    fresh: view.fresh || null,
    src: view.src || null,
  };
  return out;
}

/** The origin as `POST /with-study` takes it: exactly the five keys the Worker accepts (no sector). */
export function originBody(origin) {
  if (!origin?.market) return null;
  return { market_slug: origin.market, country: origin.country || [], fresh: origin.fresh || null, src: origin.src || null };
}

/** What archiving reaches, said before it happens (Scope → Review → Result). */
export function archiveScope(item) {
  const evidence = Array.isArray(item?.evidence) ? item.evidence.length : 0;
  const collections = Array.isArray(item?.collections) ? item.collections.length : 0;
  const sessions = Array.isArray(item?.sessions) ? item.sessions.length : 0;
  return [
    'The project moves to Archived in My Research and becomes read-only.',
    `Its links stay as they are: ${evidence} ${evidence === 1 ? 'source' : 'sources'}, ${collections} ${collections === 1 ? 'collection' : 'collections'}, ${sessions} Ask ${sessions === 1 ? 'session' : 'sessions'}.`,
    'Your Library documents and Ask answers are not changed or deleted.',
    'You can restore it from My Research at any time.',
  ];
}
