/**
 * D9797 (#9797, GR-51 to GR-57) — correcting a sent update, as plain data.
 *
 * A sent update is never edited in place (D4636): the author's change is the
 * next version, with who made it, when and an optional reason readers see. The
 * Worker (`PUT /portfolio-updates/:uid`) changes the title, the text, the
 * period and the KPI values only; Share an update's metrics, highlights,
 * lowlights, asks and audience stay as sent (owner's Q4 A). Nothing is sent
 * when a correction is saved: Send the correction is its own press (Q2 A).
 *
 * Every figure here is the Worker's. A KPI left blank is Not recorded, never 0,
 * and a value the history cannot show (an earlier version's text, a diff) is
 * "Not available yet", never guessed.
 */

export const REASON_MAX = 280;
export const NOT_YET = 'Not available yet';
export const STAY_AS_SENT = 'These stay as sent: Share an update’s metrics, highlights, lowlights, asks and audience.';
export const NOTHING_SENT = 'Nothing is sent until you press Send the correction.';
export const CHANGED_WORDS = 'This update changed since you opened it. Reload it and try again.';
export const KEPT_WORDS = 'Your edit is kept here.';
export const NOT_SAVED = 'Not saved. Your edits are kept here.';
export const SHARE_DENIED = 'You can read this venture but not share its updates.';
export const NOT_AUTHOR = 'Only the update’s author, while they can share updates for this venture, corrects it.';
export const HISTORY_UNAVAILABLE = 'The version history could not be loaded. The update above is unchanged.';
export const NO_CORRECTIONS = 'No corrections. Version 1 is what readers have.';
export const FORMER_MEMBER = 'A former member';

/** "18 Aug 2026", read as UTC; null when there is no readable date. */
export function dayLong(v) {
  if (!v) return null;
  const s = String(v);
  const d = new Date(s.includes('T') || s.length <= 10 ? s : `${s.replace(' ', 'T')}Z`);
  return Number.isNaN(d.valueOf()) ? null : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
}

const humanise = (key) => String(key).replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase());

/** A KPI's name: the figure's own label when the update carries one, else its key in words. */
export function kpiLabel(key, figures) {
  const f = Array.isArray(figures) ? figures.find((x) => x?.key === key) : null;
  return f?.label || humanise(key);
}

/** "18,400" for a number; the stored text for anything else; null for nothing. */
export function kpiText(value) {
  if (value == null || value === '') return null;
  return typeof value === 'number' && Number.isFinite(value) ? value.toLocaleString('en-US') : String(value);
}

/** The KPI values the update carries now, in the Worker's order, each with its label. */
export function kpiRows(detail) {
  const kpis = detail?.kpis && typeof detail.kpis === 'object' && !Array.isArray(detail.kpis) ? detail.kpis : {};
  return Object.entries(kpis).map(([key, value]) => ({ key, label: kpiLabel(key, detail?.figures), value, text: kpiText(value) }));
}

/** The sheet's form, from the update as the Worker returned it. */
export function correctionForm(detail) {
  return {
    title: detail?.title || '',
    body: detail?.body || '',
    period: detail?.period || '',
    kpis: Object.fromEntries(kpiRows(detail).map((k) => [k.key, k.value == null ? '' : String(k.value)])),
    reason: '',
  };
}

/** A typed KPI value: blank is null (Not recorded); "18,400" is 18400; anything else is NaN. */
export function numberFrom(text) {
  const t = String(text ?? '').trim().replace(/,/g, '');
  if (!t) return null;
  return /^-?\d+(\.\d+)?$/.test(t) ? Number(t) : NaN;
}

/** The reason's counter, and its refusal when it runs over. */
export function reasonCount(text) {
  const length = String(text ?? '').trim().length;
  const over = Math.max(0, length - REASON_MAX);
  return {
    length, over,
    line: `${length}/${REASON_MAX} · optional · readers see it`,
    error: over ? `A correction reason is at most ${REASON_MAX} characters. Shorten it by ${over}.` : null,
  };
}

/** "Was 196 in version 1" under a KPI the author changed; null when it is unchanged. */
export function wasLine(key, form, detail) {
  const before = detail?.kpis?.[key];
  const now = numberFrom(form?.kpis?.[key]);
  const same = (before == null && now == null) || (typeof before === 'number' ? before === now : String(before ?? '') === String(form?.kpis?.[key] ?? '').trim());
  if (same) return null;
  const was = kpiText(before);
  return `Was ${was ?? 'Not recorded'} in version ${detail?.version ?? 1}`;
}

/**
 * The PUT body for a correction, or the errors that keep it from being sent.
 * Only what changed is sent; KPI values go as the whole map the update keeps
 * (a blank one is left out, so it reads Not recorded). `expected_version` makes
 * a version that landed first a 409 instead of a silent overwrite.
 */
export function correctionBody(form, detail) {
  const errors = {};
  const body = {};
  const title = String(form.title ?? '').trim();
  if (!title) errors.title = 'Give the update a title.';
  else if (title !== (detail?.title || '')) body.title = title;
  if (String(form.body ?? '') !== (detail?.body || '')) body.body = String(form.body ?? '');
  const period = String(form.period ?? '').trim();
  if (period !== (detail?.period || '')) body.period = period;
  const kpis = {};
  let kpiChanged = false;
  for (const { key, value } of kpiRows(detail)) {
    const typed = form.kpis?.[key];
    const n = numberFrom(typed);
    if (Number.isNaN(n)) {
      // A value the update stored as text is kept as text when it is not touched.
      if (typeof value !== 'number' && String(typed ?? '') === String(value ?? '')) { kpis[key] = value; continue; }
      errors[`kpi:${key}`] = 'Enter a number, or leave it blank for Not recorded.';
      continue;
    }
    if (n != null) kpis[key] = n;
    if (wasLine(key, form, detail)) kpiChanged = true;
  }
  if (kpiChanged) body.kpis = kpis;
  const reason = reasonCount(form.reason);
  if (reason.error) errors.correction_reason = reason.error;
  const changed = Object.keys(body).length > 0;
  if (!changed && !Object.keys(errors).length) errors.form = `Nothing changed. Change a field to save version ${(detail?.version ?? 1) + 1}.`;
  if (String(form.reason ?? '').trim()) body.correction_reason = String(form.reason).trim();
  if (detail?.version != null) body.expected_version = detail.version;
  return { body, errors, ok: !Object.keys(errors).length };
}

/**
 * Where a refused save or send says why, in the Worker's words: on its field,
 * or under the buttons. The edit is kept in every case.
 */
export function refusalOf(e, { sending = false } = {}) {
  const status = e?.status;
  const code = e?.code;
  if (status === 409 && code === 'changed_since_open') return { at: 'form', text: CHANGED_WORDS, conflict: true };
  if (status === 409 && code === 'report_row') return { at: 'form', text: e.message, report: true };
  if (status === 403 && code === 'share_not_allowed') return { at: 'form', text: SHARE_DENIED, denied: true };
  if (status === 403) return { at: 'form', text: NOT_AUTHOR, denied: true };
  if (status === 404) return { at: 'form', text: 'This update was not found.' };
  if (status === 400 && e?.field) return { at: e.field, text: e.message };
  if (sending) return { at: 'form', text: 'The send could not be confirmed. Reload the page to see who it reached before sending again.' };
  return { at: 'form', text: NOT_SAVED };
}

/** One version in the history, newest first, as the founder and a reader both read it. */
export function versionItems(items, current) {
  const list = Array.isArray(items) ? [...items] : [];
  list.sort((a, b) => Number(b.version) - Number(a.version));
  const top = current ?? (list[0] ? Number(list[0].version) : null);
  return list.map((v) => ({
    version: Number(v.version),
    current: Number(v.version) === top,
    date: dayLong(v.published_at) || 'Not recorded',
    title: v.title || 'Not recorded',
    by: v.published_by?.name || FORMER_MEMBER,
    why: Number(v.version) === 1 ? 'first sent' : v.correction_reason ? `reason ‘${v.correction_reason}’` : 'No reason given',
    noReason: Number(v.version) !== 1 && !v.correction_reason,
  }));
}

/** The latest version's record, when the update has been corrected. */
export function latestCorrection(detail, items) {
  const n = detail?.version;
  if (!(Number(n) > 1)) return null;
  const v = (Array.isArray(items) ? items : []).find((x) => Number(x.version) === Number(n)) || null;
  return { version: Number(n), date: v ? dayLong(v.published_at) : null, by: v ? (v.published_by?.name || FORMER_MEMBER) : null, reason: v?.correction_reason || null };
}

/** "Version 2 · 18 Aug 2026 · by [name] · reason ‘…’"; what the history could not say is left out, never guessed. */
export function versionNote(c) {
  if (!c) return null;
  const parts = [`Version ${c.version}`];
  if (c.date) parts.push(c.date);
  if (c.by) parts.push(`by ${c.by}`);
  if (c.reason) parts.push(`reason ‘${c.reason}’`);
  return parts.join(' · ');
}

/** The ask under the corrected update before anything is sent. */
export function sendQuestion(version) {
  return `Send version ${version} to the people version ${version - 1} was sent to? The same audience gets version ${version}. ${NOTHING_SENT}`;
}

/** What `POST /:uid/send` reached, from its counts; never a count it did not return. */
export function sendOutcome(res) {
  const n = (x) => Number.isSafeInteger(x) && x >= 0;
  if (!res || !n(res.delivered) || !n(res.not_delivered)) return 'Sent, but the delivery counts were not returned. Reload the page to see who it reached.';
  return `Version ${res.version ?? ''} sent · ${res.delivered} delivered · ${res.not_delivered} not delivered`.replace('Version  sent', 'Sent');
}
