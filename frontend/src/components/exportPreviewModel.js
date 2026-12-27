/**
 * D10628 (#10628) — what the export preview says in each state, kept apart from
 * the drawing so every branch is tested without a browser.
 */

/** The refusal codes of `cloudflare-worker/src/services/dataExport.ts`, by the state each one opens. */
const DOWNLOAD_STATES = {
  export_access_lost: 'access_lost', export_not_shared: 'access_lost',
  export_access_changed: 'access_changed',
  export_preview_stale: 'stale', export_preview_invalid: 'stale',
  export_empty: 'empty',
};

const codeOf = (e) => e?.code || e?.data?.code || e?.data?.error || null;

/** The state a failed preview read opens. A refusal is an answer; anything else is a read that failed. */
export function previewFailure(e) {
  if (e?.status === 403 || e?.status === 404) return codeOf(e) === 'no_financial_model' ? 'empty' : 'denied';
  return codeOf(e) === 'forecast_incomplete' ? 'incomplete' : 'unreadable';
}

/** The state a failed download opens. Nothing was saved in any of them. */
export function downloadFailure(e) {
  const known = DOWNLOAD_STATES[codeOf(e)];
  if (known) return known;
  return e?.status === 403 || e?.status === 404 ? 'access_lost' : 'failed';
}

/** Why Download cannot be pressed yet, or null when it can. Read out with the button. */
export function blockedReason(state, preview) {
  if (state === 'loading') return 'Download waits until the preview has loaded.';
  if (state === 'unreadable') return 'The selection could not be read, so there is no preview to check.';
  if (state === 'denied') return 'Export is unavailable with your access.';
  if (state === 'incomplete') return 'The forecast is missing a driver.';
  if (state === 'empty' || preview?.empty) return 'There is nothing to export.';
  return null;
}

const plural = (n, word) => `${n} ${n === 1 ? word : `${word}s`}`;

/** Columns whose empty cells or zeros the reader should know about before opening the file. */
export function cellNotes(preview) {
  return (preview?.columns || [])
    .filter((c) => c.not_recorded > 0 || c.zero > 0)
    .map((c) => ({
      key: `${c.section}/${c.name}`, name: c.name, section: c.section,
      empty: c.not_recorded > 0 ? `Not recorded in ${plural(c.not_recorded, 'row')}` : null,
      zero: c.zero > 0 ? `Zero in ${plural(c.zero, 'row')}` : null,
    }));
}

/** "12 holders, 3 securities", with the withheld count said beside it and never added in. */
export function rowsLine(preview) {
  const counts = (preview?.counts || []).map((c) => `${c.value} ${c.label.toLowerCase()}`).join(', ');
  const n = preview?.withheld?.count;
  return n > 0 ? `${counts} (not counting ${n} withheld)` : counts;
}

/** `10:02` of the moment the preview was made, in the reader's own time; '' when it is not a time. */
export function madeAt(preview) {
  const d = new Date(preview?.made_at ?? NaN);
  return Number.isNaN(d.getTime()) ? '' : `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/** The outcome panels of DXM-04: what happened, what it means, and the one action that fixes it. */
export function outcome(state, preview) {
  const thing = (preview?.title || 'data').toLowerCase();
  const at = madeAt(preview);
  if (state === 'access_lost') {
    return { title: 'Export stopped', glyph: '⊘', lead: `Your access to this ${thing} changed. Nothing was downloaded.`,
      text: 'Any file that was being prepared was discarded. The venture\'s owner can change your access. Then start a new export.', action: null };
  }
  if (state === 'access_changed') {
    return { title: 'Export stopped', glyph: '⊘', lead: 'Your access changed while the file was being prepared. Nothing was downloaded.',
      text: 'You can still export, but not everything this preview showed. Refresh it to see what the file would hold now.', action: 'refresh' };
  }
  if (state === 'stale') {
    return { title: 'This preview is out of date', glyph: '!', lead: `The ${thing} changed, or a new day began, after ${at || 'this preview was made'}${at ? ', when this preview was made' : ''}.`,
      text: 'The download was refused so the file can\'t differ from what you checked. Nothing was downloaded.', action: 'refresh' };
  }
  return { title: 'Not prepared', glyph: '!', lead: 'The file could not be prepared. Nothing was downloaded.',
    text: 'Your preview is kept, so you can try again without checking it twice. Your access is checked again.', action: 'retry' };
}

/** What a screen reader hears when a state opens. Alerts for what stops an export, polite for the rest. */
export function announcement(state, preview) {
  switch (state) {
    case 'loading': return { polite: 'Reading what would leave the workspace.' };
    case 'preparing': return { polite: 'Preparing the file.' };
    case 'done': return { polite: 'Downloaded the CSV and its manifest.' };
    case 'empty': return { polite: 'Nothing to export.' };
    case 'access_lost': case 'access_changed': return { alert: 'Export stopped. Nothing was downloaded.' };
    case 'stale': return { alert: 'This preview is out of date. Nothing was downloaded.' };
    case 'failed': return { alert: 'Not prepared. Nothing was downloaded.' };
    case 'ready': return preview?.empty ? { polite: 'Nothing to export.' } : { polite: 'The preview is ready.' };
    default: return {};
  }
}
