/**
 * D7735 (#7735, canvas D7703-p3 RST-25) — what the Report and monitoring section says about a study's report, its
 * numbered versions and their files, read from `researchStudyReports.js` (D7727). Pure, so the section and its test
 * read the same words.
 *
 * The Worker assembles the report in twelve parts and freezes it as numbered versions. This module decides nothing
 * about the content: a part is recorded, not recorded (with the Worker's reason) or withheld (with the Worker's
 * reason) exactly as the read says, and a part missing from the read says so rather than reading as empty. A read
 * that failed is Unavailable, never an empty report or an empty version list.
 */

/** The twelve parts, in the Worker's order (`STUDY_REPORT_PARTS`), with the canvas's titles. */
export const REPORT_PARTS = Object.freeze([
  ['scope', 'Scope, segments and origin'],
  ['decision', 'The decision'],
  ['questions', 'Questions with evidence for and against'],
  ['findings', 'Findings by kind, with citations'],
  ['observations', 'Referenced observations'],
  ['sizing', 'Sizing versions'],
  ['alternatives', 'Alternatives and prices, on their stated terms'],
  ['customer_evidence', 'Customer evidence'],
  ['entry_plan', 'The entry plan'],
  ['brief', 'The brief’s eight sections'],
  ['completeness', 'Completeness'],
  ['needs_review', 'What needs review'],
]);

/** The Worker's withheld reason codes, in words. An unknown code is shown as the code itself, never dropped. */
const WITHHELD_WORDS = Object.freeze({
  venture_gone: 'the linked venture was deleted',
  venture_not_readable: 'you cannot read this part of the linked venture',
});
export const withheldReason = (code) => (code ? WITHHELD_WORDS[code] ?? String(code).replace(/_/g, ' ') : 'no reason given');

/** `taken_at` ("2026-12-10 00:25:48", UTC) as "10 Dec 2026"; anything unreadable is shown as given. */
export function takenDate(value) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(value ?? ''));
  if (!m) return value ? String(value) : null;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
}

const countOf = (body) => {
  if (Array.isArray(body?.items)) return body.items.length;
  if (Array.isArray(body?.groups)) return body.groups.length;
  if (Number.isFinite(body?.counts?.total)) return body.counts.total;
  return null;
};
const withheldItems = (body) => Object.values(body?.withheld && typeof body.withheld === 'object' ? body.withheld : {})
  .reduce((n, v) => n + (Number.isFinite(v) ? v : 0), 0);

/**
 * One part as the outline draws it. `needs_review` carries the needs-review read's own shape (`recorded`, `references`,
 * `findings_question_changed`) instead of `state`, so it is read on its own terms.
 */
export function partRow(key, body, n) {
  const title = REPORT_PARTS.find(([k]) => k === key)?.[1] ?? key;
  const row = { key, n, title, state: 'missing', reason: null, count: null, withheldItems: 0 };
  if (!body || typeof body !== 'object') return row;
  if (key === 'needs_review') {
    if (body.recorded !== true) return { ...row, state: 'not_recorded', reason: 'Needs review was not read' };
    const count = (body.references?.length ?? 0) + (body.findings_question_changed?.length ?? 0);
    return { ...row, state: 'recorded', count };
  }
  if (body.state === 'not_recorded') return { ...row, state: 'not_recorded', reason: body.reason ?? null };
  if (body.state === 'withheld') return { ...row, state: 'withheld', reason: withheldReason(body.reason) };
  if (body.state === 'recorded') return { ...row, state: 'recorded', count: countOf(body), withheldItems: withheldItems(body) };
  return row;
}

/** A report read (`{ status, value }`) as the outline: loading, unavailable, or the twelve rows plus the head. */
export function reportView(read) {
  if (!read || read.status === 'loading') return { state: 'loading' };
  if (read.status !== 'ok' || !read.value || typeof read.value.parts !== 'object' || read.value.parts === null) {
    return { state: 'unavailable', message: read?.error?.message ?? null };
  }
  const v = read.value;
  const rows = REPORT_PARTS.map(([key], i) => partRow(key, v.parts[key], i + 1));
  const frozen = Number.isFinite(v.version);
  return {
    state: 'value', rows, frozen,
    version: frozen ? v.version : null,
    date: frozen ? takenDate(v.taken_at) : null,
    author: frozen ? (v.taken_by ?? null) : null,
    later: frozen && v.later_version_exists === true ? (Number.isFinite(v.latest_version) ? v.latest_version : true) : null,
  };
}

/** The versions read: loading, unavailable, none, or the rows newest first with the latest number. */
export function versionsView(read) {
  if (!read || read.status === 'loading') return { state: 'loading' };
  if (read.status !== 'ok' || !Array.isArray(read.value?.versions)) return { state: 'unavailable', message: read?.error?.message ?? null };
  const rows = read.value.versions
    .filter((v) => Number.isFinite(v?.version))
    .map((v) => ({ uid: v.uid, version: v.version, date: takenDate(v.taken_at), author: v.taken_by ?? null }))
    .sort((a, b) => b.version - a.version);
  if (!rows.length) return { state: 'none', rows, latest: 0 };
  return { state: 'value', rows, latest: rows[0].version };
}

/**
 * The read to draw for the selection held now: a read made for another selection (the render between choosing a
 * version and its read starting, or an answer for the previous choice) is drawn as loading, never under the new label.
 */
export function readFor(read, key) {
  return read && read.key === key ? read : { status: 'loading' };
}

/** "Take version [n]": the next number when the list was read, plain "Take version" when it was not. */
export function takeLabel(versions) {
  return versions?.state === 'value' || versions?.state === 'none' ? `Take version ${versions.latest + 1}` : 'Take version';
}

/**
 * Which version the Export card downloads: the version on screen, or the newest when the live assembly is on screen.
 * Null when there is no version (only a numbered version downloads) or the list could not be read.
 */
export function exportTarget(selected, versions) {
  if (Number.isFinite(selected)) return selected;
  return versions?.state === 'value' ? versions.latest : null;
}

/**
 * What the Export card says about the version it downloads, beside what is on screen. The live assembly is not a
 * version, so its files are the latest version's; an older version's files are that version's, never the latest's.
 * `latest` is null while the version list is unread: no "older" claim is guessed then.
 */
export function exportScope(selected, versions) {
  const target = exportTarget(selected, versions);
  if (target == null) return { target: null, note: null };
  const latest = versions?.state === 'value' ? versions.latest : null;
  if (!Number.isFinite(selected)) {
    return { target, note: `The report on screen is assembled now and is not a version. These files are version ${target}, the latest, as it was taken.` };
  }
  if (Number.isFinite(latest) && target < latest) {
    return { target, note: `Version ${target} is not the latest (${latest}). These files are version ${target}, as it was taken.` };
  }
  return { target, note: null };
}

/** What each file holds, in the card's words. */
export const EXPORT_FILES = Object.freeze({
  md: { label: 'Download report (Markdown)', purpose: 'The report, part by part, to read or share.' },
  csv: { label: 'Download evidence (CSV)', purpose: 'The evidence each part cites, one row per item, for a spreadsheet.' },
});

// ── Needs review (RST-28, #7726's read) ─────────────────────────────────────────────────────────

/** The Worker's review reasons (`studyStatus.ts` ReviewReason), in words. An unknown reason is shown as itself. */
export const REVIEW_REASONS = Object.freeze({
  newer_version: 'A later version exists',
  inputs_superseded: 'An input of this sizing version has a newer figure',
  replaced: 'Replaced at its source; no current version is kept',
  gone: 'No longer available',
  refused: 'Refused under its source’s rule',
  unreadable: 'Could not be read at its source',
});
export const reasonWords = (r) => REVIEW_REASONS[r] ?? String(r).replace(/_/g, ' ');

const KIND_WORDS = Object.freeze({
  market_observation: 'Observation', sizing_version: 'Sizing version', directory_market: 'Directory market',
  price_observation: 'Price', discovery_interview: 'Interview', channel_reading: 'Channel reading',
});
export const kindWords = (k) => KIND_WORDS[k] ?? (k ? String(k).replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase()) : 'Reference');
const directionWords = (d) => ({ supports: 'supports', contradicts: 'contradicts', context: 'context' }[d] ?? (d ? String(d) : 'linked'));

/** One flagged reference as the page draws it. A refused one carries nothing its source holds, so it has no label. */
export function reviewRef(e) {
  const versions = e.pinned_version != null && e.current_version != null && e.current_version !== e.pinned_version
    ? `pinned ${e.pinned_version} · now ${e.current_version}` : e.pinned_version != null ? `pinned ${e.pinned_version}` : null;
  return {
    uid: e.ref_uid,
    kind: kindWords(e.kind),
    label: e.state === 'refused' ? null : (e.label ?? null),
    reasons: (e.reasons ?? []).map(reasonWords),
    versions,
    inputs: (e.superseded_inputs ?? []).map((s) => `${s.input_key} (${s.scenario})${s.newest_vintage ? ` · newer figure ${s.newest_vintage}` : ''}${s.newest_period ? `, ${s.newest_period}` : ''}`),
    questions: (e.questions ?? []).map((q) => ({ uid: q.uid, text: q.text, topic: q.topic, direction: directionWords(q.direction) })),
    decisions: (e.decisions ?? []).map((d) => ({ uid: d.uid, outcome: d.outcome ?? 'Decision', direction: directionWords(d.direction) })),
    canAck: e.can_acknowledge === true,
    canRemove: e.can_remove === true,
  };
}

/** The needs-review read: loading, unavailable, none (no study), or the references and the changed-question findings. */
export function needsReviewView(read) {
  if (!read || read.status === 'loading') return { state: 'loading' };
  const v = read.value;
  if (read.status !== 'ok' || !v || typeof v !== 'object') return { state: 'unavailable' };
  if (v.recorded !== true) return { state: 'none' };
  if (!Array.isArray(v.references) || !Array.isArray(v.findings_question_changed)) return { state: 'unavailable' };
  const refs = v.references.map(reviewRef);
  const findings = v.findings_question_changed.map((x) => ({
    uid: x.link_uid, kind: x.finding_kind, removed: x.finding_removed === true, direction: directionWords(x.direction),
    question: x.question_text, topic: x.question_topic,
  }));
  return { state: 'value', refs, findings, count: refs.length + findings.length };
}

/** The review history: the acknowledgements, newest first, each with what was pinned before. */
export function historyView(read) {
  if (!read || read.status === 'loading') return { state: 'loading' };
  if (read.status !== 'ok' || !Array.isArray(read.value?.reviews)) return { state: 'unavailable' };
  const rows = read.value.reviews.map((h) => ({
    uid: h.uid,
    date: takenDate(h.reviewed_at),
    kind: kindWords(h.kind),
    earlier: h.earlier?.state === 'ok' ? (h.earlier.label ?? null) : null,
    earlierState: h.earlier?.state ?? 'unreadable',
    change: h.earlier_version !== h.new_version ? `re-pinned from version ${h.earlier_version} to ${h.new_version}`
      : `kept version ${h.new_version}${h.inputs_seen ? `, ${h.inputs_seen} newer ${h.inputs_seen === 1 ? 'input' : 'inputs'} seen` : ''}`,
    note: h.note ?? null,
    removed: h.ref_removed === true,
  }));
  return { state: rows.length ? 'value' : 'none', rows, total: Number.isFinite(read.value.total) ? read.value.total : rows.length };
}

export const REVIEW_NOTE_MAX = 2000;

// ── Reviewers on one version (RST-26, #7728's owner reads) ──────────────────────────────────────

/** The Worker's two verdicts, in words. An unknown one is shown as itself. */
const VERDICT_WORDS = Object.freeze({ approved: 'Approved', changes_requested: 'Changes requested' });
export const verdictWords = (v) => VERDICT_WORDS[v] ?? (v ? String(v).replace(/_/g, ' ') : 'Verdict not recorded');

/**
 * Who is named on a version and every verdict on it, newest first as the Worker lists them. `count` is the people who
 * are named now; a removed row stays with its date. `earlier` marks a verdict its reviewer has since replaced, whatever
 * share it was recorded under: a person removed and named again is still one person.
 */
export function reviewersView(read) {
  if (!read || read.status === 'loading') return { state: 'loading' };
  const v = read.value;
  if (read.status !== 'ok' || !Array.isArray(v?.shares) || !Array.isArray(v?.reviews)) return { state: 'unavailable' };
  const rows = v.shares.map((s) => ({
    uid: s.uid, userId: s.reviewer_user_id, name: s.reviewer_name, live: s.live === true, canRead: s.can_read === true,
    named: [s.named_by ? `Named by ${s.named_by}` : 'Named', takenDate(s.named_at) ? `on ${takenDate(s.named_at)}` : '· date not recorded'].join(' '),
    removed: s.live === true ? null : takenDate(s.removed_at) ? `Removed on ${takenDate(s.removed_at)}` : 'Removed · date not recorded',
  }));
  const seen = new Set();
  const verdicts = v.reviews.map((r) => {
    const earlier = seen.has(r.reviewer_user_id);
    seen.add(r.reviewer_user_id);
    return { uid: r.uid, name: r.reviewer_name, verdict: r.verdict, words: verdictWords(r.verdict), note: r.note ?? null,
      date: takenDate(r.recorded_at), earlier };
  });
  return { state: 'value', rows, count: rows.filter((r) => r.live).length, limit: Number.isFinite(v.limit) ? v.limit : null, verdicts };
}

/**
 * Who can be named now. The two answers that are not a list are the Worker's own refusals, told apart by their code:
 * the study has no linked venture, or the owner can no longer read it. Any other failure is Unavailable, never an
 * empty list. `named` comes from the reviewers read, so the picker and the rows below it never disagree.
 */
export function candidatesView(read, reviewers) {
  if (!read || read.status === 'loading') return { state: 'loading' };
  if (read.status !== 'ok') {
    if (read.error?.code === 'study_has_no_venture') return { state: 'no_venture' };
    if (read.error?.code === 'venture_not_readable') return { state: 'refused', message: read.error.message };
    return { state: 'unavailable' };
  }
  if (!Array.isArray(read.value?.candidates)) return { state: 'unavailable' };
  const live = new Set((reviewers?.rows ?? []).filter((r) => r.live).map((r) => r.userId));
  const people = read.value.candidates.map((p) => ({ id: p.user_id, name: p.name, named: live.has(p.user_id) }));
  return { state: people.length ? 'value' : 'none', people };
}

/** The row whose Remove takes focus after `uid` is removed: the next one still named, else the previous, else none. */
export function rowAfterRemove(rows, uid) {
  const at = rows.findIndex((r) => r.uid === uid);
  return (rows.slice(at + 1).find((r) => r.live) ?? rows.slice(0, Math.max(at, 0)).reverse().find((r) => r.live))?.uid ?? null;
}
