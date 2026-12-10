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
  venture_not_readable: 'you can no longer read the linked venture',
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
