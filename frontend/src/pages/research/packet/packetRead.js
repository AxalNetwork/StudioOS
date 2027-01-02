/**
 * D10613 (#10613, canvas RST-36 to RST-46) — what the packet pages say, read from `researchPackets.js`. Pure, so the
 * pages and their tests read the same words.
 *
 * A failed read is Unavailable. Never named and no longer allowed are one 404 from the Worker, so they are one state
 * here; a reviewer who was replaced is told so. "Not yet" is said only of the two records a packet holds; a buyer's
 * acceptance, a payment and an investment decision have no store, so they read Not recorded.
 */
import { takenDate } from '../study/studyReportRead.js';

export const REASON_MAX = 2000;
export const PACKET_PARAM = 'packet';
export const reviewHref = (uid, view) => `/research/reviews?${PACKET_PARAM}=${encodeURIComponent(uid)}${view ? `&view=${encodeURIComponent(view)}` : ''}`;
export const deskHref = (projectUid, uid) => `/research/projects/${encodeURIComponent(projectUid)}/study/report?${PACKET_PARAM}=${encodeURIComponent(uid)}`;

/** "12 Dec 2026, 16:20 UTC" from the Worker's stamp; the day alone when it has no time; as given when unreadable. */
export function stamp(value) {
  const day = takenDate(value);
  const time = /^\d{4}-\d{2}-\d{2}[ T](\d{2}:\d{2})/.exec(String(value ?? ''))?.[1];
  return day && time ? `${day}, ${time} UTC` : day ?? 'date not recorded';
}
export const day = (value) => takenDate(value) ?? 'date not recorded';
/** A receipt as a person can read it out. The whole id is on the element's title. */
export const receiptCode = (uid) => `RCPT-${String(uid ?? '').slice(0, 8).toUpperCase()}`;

/** The reviewer's minutes as the decision sends them: nothing when blank, and the words themselves when they are no whole number, so the Worker refuses them. */
export function timeOf(written) {
  const t = String(written).trim();
  return t === '' ? {} : { review_minutes: /^\d{1,6}$/.test(t) ? Number(t) : t };
}

export function workWords(work) {
  if (!Number.isFinite(work?.minutes)) return null;
  const h = Math.floor(work.minutes / 60), m = work.minutes % 60;
  const time = [h ? `${h} h` : '', m || !h ? `${m} min` : ''].filter(Boolean).join(' ');
  const blank = work.versions_without;
  return blank ? `${time}, with no time recorded on ${blank} version${blank === 1 ? '' : 's'}` : time;
}

export const KIND_WORDS = Object.freeze({ evidence: 'Evidence', assumption: 'Assumption', question: 'Question' });
export const DECISION_WORDS = Object.freeze({ accept: 'Accepted', return: 'Returned one item on', decline: 'Declined' });
export const decisionLine = (d) => `${DECISION_WORDS[d.kind] ?? d.kind} version ${d.version}`;
/** What an item is called where it is named on its own: its title, or its words. */
export const itemName = (i) => i?.title || i?.body || 'Unnamed item';
export const byKind = (items, kind) => (items ?? []).filter((i) => i.kind === kind);

const STAGE_NAMES = [['work', 'Work completed'], ['verdict', 'Reviewer verdict'], ['buyer_acceptance', 'Buyer acceptance'], ['payment', 'Payment'], ['investment_decision', 'Investment decision']];
/** The five records, in the canvas's order. `state` is done, not_yet or not_recorded. */
export function stageRows(stages) {
  return STAGE_NAMES.map(([key, name]) => {
    const s = stages?.[key];
    if (!s || s.state === 'not_recorded') return { key, name, state: 'not_recorded' };
    if (s.state === 'not_yet') return { key, name, state: 'not_yet', words: key === 'verdict' ? 'No verdict yet' : 'Not yet' };
    return { key, name, state: s.state === 'return' || s.state === 'decline' ? 'stopped' : 'done',
      words: key === 'work' ? `Done ${day(s.at)} · version ${s.version}` : `${decisionLine({ kind: s.state, version: s.version })} · ${day(s.at)}` };
  });
}

/** A named person's read of a packet: loading, gone, reassigned, unavailable, or the packet. */
export function packetView(read) {
  if (!read || read.status === 'loading') return { state: 'loading' };
  if (read.status !== 'ok') {
    if (read.error?.code === 'packet_reassigned') return { state: 'reassigned', to: read.error.data?.reviewer_name ?? null, at: read.error.data?.reassigned_at ?? null };
    return { state: read.error?.status === 404 ? 'gone' : 'unavailable' };
  }
  const v = read.value;
  if (!v?.uid || !Number.isFinite(v.version?.version) || !v.stages || (v.as === 'reviewer' && !Array.isArray(v.items))) return { state: 'unavailable' };
  return { state: 'value', packet: v };
}

/** Why the reviewer cannot decide now, in words, or null. `accept` is the one lock that still leaves a return open. */
export function lockOf(packet) {
  const producer = packet.producer_name || 'the producer';
  switch (packet.locked) {
    case 'support_read_only': return { all: true, title: 'Support session', words: 'Support sessions cannot record a decision.' };
    case 'project_archived': return { all: true, title: 'Archived', words: 'This study is archived, so no decision can be recorded on it.' };
    case 'recipient_not_recorded': return { all: false, title: 'Recipient not recorded', words: `This packet names no recipient, so it cannot be accepted yet. Ask ${producer} to name who it is for.` };
    default: return null;
  }
}

/** The person's list, newest packet first as the Worker gives it. */
export function namingView(read) {
  if (!read || read.status === 'loading') return { state: 'loading' };
  if (read.status !== 'ok' || !Array.isArray(read.value?.packets)) return { state: 'unavailable' };
  return { state: read.value.packets.length ? 'value' : 'none', rows: read.value.packets.map((p) => ({ ...p,
    status: p.verdict ? `${decisionLine({ kind: p.verdict.kind, version: p.version })} · ${day(p.verdict.recorded_at)}` : p.as === 'reviewer' ? 'Waiting for your decision' : 'No verdict yet' })) };
}

export const CHANGE_WORDS = Object.freeze({ unchanged: ['=', 'Unchanged'], removed: ['−', 'Removed'], added: ['+', 'Added'], changed: ['~', 'Changed'] });
const FIELD_WORDS = { kind: 'kind', title: 'name', body: 'words', source_label: 'source', source_date: 'source date', gap: 'gap', owner_user_id: 'owner', due_on: 'due date' };
export const changedWords = (fields) => (fields ?? []).map((f) => FIELD_WORDS[f] ?? f).join(', ');

/* ------------------------------------------------------------------ the producer's draft */

let serial = 0;
/** A new item's key, its own within the packet: the versions are compared by it, so it never changes afterwards. */
export const newKey = () => `i${Date.now().toString(36)}${(serial += 1).toString(36)}`;
export const newItem = (kind) => ({ key: newKey(), kind, title: '', body: '', source_label: '', source_date: '', gap: '', owner_user_id: null, due_on: '' });
/** The saved draft as the form holds it: text fields are never null. */
export const formOf = (draft) => ({ report_version: draft?.report_version ?? null, summary: draft?.summary ?? '', next_action: draft?.next_action ?? '',
  work_minutes: draft?.work_minutes == null ? '' : String(draft.work_minutes),
  items: (draft?.items ?? []).map((i) => ({ ...newItem(i.kind), ...Object.fromEntries(Object.entries(i).filter(([, v]) => v != null)) })) });
/** The form as the Worker takes it. A time that is not a whole number is sent as typed, so the Worker's sentence answers it. */
export const bodyOf = (form) => ({ ...form, work_minutes: form.work_minutes.trim() === '' ? null : /^\d+$/.test(form.work_minutes.trim()) ? Number(form.work_minutes) : form.work_minutes });

/** The recipient's summary of an unfrozen draft. The Worker's `renditionOf` freezes the same fields; the test compares them. */
export function previewOf(packet, form) {
  const evidence = byKind(form.items, 'evidence');
  const text = (v) => String(v ?? '').trim() || null;
  return { title: packet.title, purpose: packet.purpose, question: packet.question ?? null, summary: text(form.summary), next_action: text(form.next_action),
    entries: evidence.map((i) => ({ title: text(i.title), source_label: text(i.source_label), source_date: text(i.source_date) })),
    gaps: evidence.filter((i) => text(i.gap)).map((i) => ({ title: text(i.title), gap: text(i.gap) })) };
}

export const NAMING_WORDS = Object.freeze({
  no_venture: 'Link this study to a venture before you name anyone.',
  venture_not_readable: 'You cannot read the linked venture now, so its teammates are not listed.',
  nobody: 'The linked venture has no other founder or accepted co-founder to name.',
});
export const namingWords = (naming) => (naming?.state !== 'ok' ? NAMING_WORDS[naming?.state] ?? NAMING_WORDS.venture_not_readable : naming.people.length ? null : NAMING_WORDS.nobody);
