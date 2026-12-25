/**
 * D6885 (#6885, canvas D6294 DDL20 to DDL26): the pure rules of Eadwyn's proposals on a diligence case and on the
 * subject's own requests. Read by `DdEadwyn.jsx`, `DdHelpAnswer.jsx` and their test; nothing here fetches.
 *
 * Eadwyn proposes and cites; it never sends, saves, records a verdict or decides. Where a line sits (worked, open,
 * blocks Proceed) is read from the case's own records it cites, never from the words Eadwyn wrote.
 */
import { MEMO_MAX, blockedSections } from './ddCaseModel.js';
import { caseHref } from './ddModel.js';
import { ADD_TOKENS_PATH } from '../../lib/aiTokens.js';

export const SUMMARY = 'dd:summary';
export const REQUESTS = 'dd:request_drafts';
export const MEMO = 'dd:memo_draft';
export const SECTION = 'dd:section_summary';
export const ANSWER = 'dd:answer_from_room';

/** Tells the rail beside the page to read again: the window event `ui/railShell.js` listens for, by name. */
export const railProposalsChanged = () => { window.dispatchEvent(new Event('studioos:rail-proposals-changed')); };

/** What the rail calls each kind of proposal, and the case tab that decides it. */
export const RAIL_ITEMS = [
  { key: SUMMARY, label: 'Case summary', tab: 'overview' }, { key: REQUESTS, label: 'Request drafts', tab: 'requests' },
  { key: MEMO, label: 'Memo draft', tab: 'sign-off' }, { key: SECTION, label: 'My section', tab: 'overview' },
];
/** Where a proposal in the rail is reviewed: its case's tab, on the reader's own base. */
export function reviewHref(base, proposal) {
  const uid = /^dd_case:([A-Za-z0-9_-]+)$/.exec(proposal?.record_ref || '')?.[1];
  const tab = RAIL_ITEMS.find((i) => i.key === proposal?.rail_option)?.tab;
  return uid && tab ? caseHref(base, uid, tab) : base;
}

/** What both Due diligence pages hand their rail: the name D6884 files under, and where each kind is decided. */
export const DD_RAIL = Object.freeze({
  page: 'Due diligence', items: RAIL_ITEMS,
  href: (proposal, pathname) => reviewHref(String(pathname || '').startsWith('/admin') ? '/admin/due-diligence' : '/due-diligence', proposal),
});

const newest = (rows) => rows.reduce((a, b) => (String(b.created_at || '') > String(a.created_at || '') ? b : a));
const runOf = (row) => row.usage_log_id ?? `at:${row.created_at}`;

/**
 * The stored proposals one card stands on: the newest run still waiting, else the last one kept. `older` are the
 * waiting rows of earlier runs, which a fresh run replaces. `match` keeps a card to its own section or request.
 */
export function standing(list, option, match = {}) {
  const fits = (p) => p && p.rail_option === option && Object.entries(match).every(([k, v]) => String(p.payload?.[k] ?? '') === String(v ?? ''));
  const rows = (Array.isArray(list) ? list : []).filter(fits);
  const waiting = rows.filter((p) => p.status === 'proposed');
  const kept = rows.filter((p) => p.status === 'accepted' || p.status === 'edited');
  if (waiting.length) {
    const run = runOf(newest(waiting));
    const inRun = waiting.filter((p) => runOf(p) === run);
    return { state: 'open', at: inRun[0].created_at || null, rows: order(inRun.map(toRow)), older: waiting.filter((p) => runOf(p) !== run).map((p) => p.uid) };
  }
  if (kept.length) {
    const run = runOf(newest(kept));
    const inRun = kept.filter((p) => runOf(p) === run);
    return { state: 'kept', at: inRun[0].decided_at || null, rows: order(inRun.map(toRow)), older: [] };
  }
  return { state: 'none', at: null, rows: [], older: [] };
}
const toRow = (p) => ({ ...(p.payload || {}), ...(p.status === 'edited' ? p.decided_payload || {} : {}), uid: p.uid });
/** The list read answers newest first; a run's own order is its rows' first citation, so two reads draw one order. */
const order = (rows) => [...rows].sort((a, b) => key(a).localeCompare(key(b), 'en', { numeric: true }));
const key = (r) => `${r.citations?.[0]?.source || ''}|${r.text || ''}`;

const DROPPED = {
  record_changed: 'The case changed while Eadwyn was reading it, so nothing was proposed. Try again.',
  access_changed: 'Your access to this case changed while Eadwyn was reading it. Nothing was proposed.',
  invalid_draft: 'Eadwyn had nothing usable to propose. Nothing was saved.',
};
const REASON = {
  no_pending_items: 'No item is pending or flagged, so there is nothing to ask for.',
  no_matching_passages: 'No matching passage was found in your data room.',
};
const MONEY = new Set(['budget_user_day', 'budget_user_month', 'budget_org_month', 'budget_review', 'spend_limit', 'tokens']);

/** A refusal as one sentence, with Add tokens where that is what is missing. */
export const refusalView = (code, text) => ({ text, link: MONEY.has(code) ? { href: ADD_TOKENS_PATH, label: 'Add tokens' } : null });

/** What a run answered: its proposals, or why there are none. */
export function runOutcome(done) {
  const rows = Array.isArray(done?.proposals) ? done.proposals.filter((p) => p?.uid) : [];
  if (rows.length) return { rows: order(rows) };
  if (done?.refusal) return { note: refusalView(done.refusal.code, done.refusal.message || 'Eadwyn could not answer. Nothing was proposed.') };
  if (done?.reason === 'nothing_to_summarise') return { empty: true };
  return { note: refusalView(null, done?.message || REASON[done?.reason] || DROPPED[done?.dropped?.[0]?.why] || DROPPED.invalid_draft) };
}

const byId = (list, id) => (Array.isArray(list) ? list : []).find((x) => String(x.id) === String(id)) || null;
const parts = (source) => { const i = String(source).indexOf(':'); return [String(source).slice(0, i), String(source).slice(i + 1)]; };
const flagOf = (data, id) => (data?.flags || []).find((f) => f.kind !== 'checklist' && String(f.id) === String(id)) || null;

/** A citation in words, with the tab it is on; one no longer on the case says so. */
export function sourceView(source, data) {
  const [kind, id] = parts(source);
  if (kind === 'section') { const s = byId(data?.sections, id); return s ? { text: `Section · ${s.title}`, tab: 'overview' } : GONE; }
  if (kind === 'item') { const i = byId(data?.checklist, id); return i ? { text: `Checklist · ${i.title}`, tab: 'checklist' } : GONE; }
  if (kind === 'flag') { const f = flagOf(data, id); return f ? { text: `Flag · ${f.title}`, tab: 'flags' } : GONE; }
  if (kind === 'request') { const r = byId(data?.requests, id); return { text: r ? `Request · ${r.title}` : 'A request on this case', tab: 'requests' }; }
  if (kind === 'memo') return { text: 'The memo saved on this case', tab: 'sign-off' };
  return GONE;
}
const GONE = { text: 'A record no longer on this case', tab: null };

/** Does one cited record hold Proceed back, by the same rule the page's own decision strip uses? */
function blocks(source, data) {
  const [kind, id] = parts(source);
  const flags = (data?.flags || []).filter((f) => (kind === 'flag' ? f.kind !== 'checklist' && String(f.id) === id : kind === 'item' && String(f.checklist_item_id ?? '') === id));
  return blockedSections(data?.sections, flags).length > 0;
}
const SETTLED_ITEM = new Set(['pass', 'n_a', 'na']);
function settled(source, data) {
  const [kind, id] = parts(source);
  if (kind === 'section') return byId(data?.sections, id)?.status === 'completed';
  if (kind === 'item') return SETTLED_ITEM.has(byId(data?.checklist, id)?.status);
  if (kind === 'flag') return flagOf(data, id)?.state === 'closed';
  if (kind === 'request') return byId(data?.requests, id)?.state === 'reviewed';
  return false;
}
/** The summary's three parts (DDL20). */
export function summaryGroups(rows, data) {
  const out = { worked: [], open: [], blocks: [] };
  for (const r of rows) {
    const cited = (r.citations || []).map((c) => c.source);
    if (cited.some((s) => blocks(s, data))) out.blocks.push(r);
    else if (cited.length && cited.every((s) => settled(s, data))) out.worked.push(r);
    else out.open.push(r);
  }
  return [
    { key: 'worked', title: 'Worked', rows: out.worked }, { key: 'open', title: 'Open', rows: out.open },
    { key: 'blocks', title: 'Blocks Proceed', rows: out.blocks },
  ].filter((g) => g.rows.length);
}

/** A case nothing has been worked on yet: said without a run, and its risk is never Green (DDL25). */
export function untouched(data) {
  return !(data?.checklist || []).some((i) => i.status !== 'pending' || i.note) && !(data?.flags || []).length && !(data?.requests || []).length
    && !(data?.sections || []).some((s) => s.verdict || s.reviewer_notes || s.status === 'completed' || s.status === 'blocked');
}

/** A request draft as the compose form takes it, and whether its item was settled after it was made (DDL26). */
export function requestDraft(row, data) {
  const id = parts(row.citations?.[0]?.source || '')[1];
  const item = byId(data?.checklist, id);
  const word = { pass: 'Pass', n_a: 'Not applicable', na: 'Not applicable' }[item?.status];
  return {
    uid: row.uid, text: row.text, title: String(item?.title || 'A request on this case').slice(0, 200), sectionId: item?.section_id != null ? String(item.section_id) : '',
    section: byId(data?.sections, item?.section_id)?.title || 'Case-wide', from: item ? `Checklist · ${item.title}` : GONE.text,
    stale: !item ? 'The item is no longer on this case. Nothing was sent.' : word ? `The item was marked ${word} after this draft was made. Nothing was sent.` : null,
  };
}

/** A draft put into a memo part: never over words already there, and never past the part's limit. */
export function intoMemo(current, draft) {
  const now = String(current || '').trimEnd();
  const text = now ? `${now}\n\n${draft}` : draft;
  if (text.length > MEMO_MAX) return { error: `With this draft the part would be ${text.length.toLocaleString('en-US')} characters. The most is ${MEMO_MAX.toLocaleString('en-US')}: shorten either first.` };
  return { text };
}
export const countLine = (text) => `${String(text || '').length.toLocaleString('en-US')} / ${MEMO_MAX.toLocaleString('en-US')}`;

/** The viewer's own sections on a scoped read, each with what Eadwyn may do there (DDL23). */
export function mySections(data, userId) {
  if (!data?.case?.scoped) return [];
  return (data.reviewers || []).filter((r) => Number(r.user_id) === Number(userId)).map((r) => ({
    id: Number(r.section_id), section: byId(data.sections, r.section_id), observer: r.role === 'observer', nda: Boolean(r.nda_signed_at),
  })).filter((s) => s.section);
}

/** The subject's proposed answer: the note, and each matched file once with its passage (DDL24). */
export function answerOf(rows) {
  const files = new Map();
  for (const c of rows.flatMap((r) => r.citations || [])) if (c.file_uid && !files.has(c.file_uid)) files.set(c.file_uid, { uid: c.file_uid, name: c.file_name || 'A file in your data room', passage: c.passage || '' });
  return { note: rows.map((r) => r.text).filter(Boolean).join('\n\n').slice(0, 4000), files: [...files.values()] };
}

/** A stored UTC time as the member's own day and minute, or null. */
export function madeAt(t) {
  const d = t ? new Date(`${String(t).replace(' ', 'T')}${/Z|[+-]\d\d:?\d\d$/.test(String(t)) ? '' : 'Z'}`) : null;
  if (!d || Number.isNaN(d.getTime())) return null;
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} · ${p(d.getHours())}:${p(d.getMinutes())}`;
}
