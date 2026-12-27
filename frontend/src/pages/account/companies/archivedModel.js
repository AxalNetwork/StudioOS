/**
 * D9829 part 2 (#9829) — Portfolio › Archived (CMP20 to CMP24): the words and every derivation from its two reads,
 * kept pure. A reconstruction from the canvas: the first build of this tab was never pushed.
 *
 *   `GET /api/account/companies`  every company the member belongs to; the archived ones have `archived_at`
 *   `GET /api/projects/trash`     the owning founder's ventures in trash, with the day each is deleted for good
 *
 * The dates are the Worker's. Nothing here restores anything, and the proposal is a rule over the dates: no model runs.
 */
import { day } from './companiesModel.js';
import { NOT_RECORDED } from '../../../lib/absence.js';

const DAY_MS = 86_400_000;
/** Fewer days than this and a venture is warned about, and proposed. */
export const SOON_DAYS = 7;

export const ARCHIVED = {
  companies: 'Companies archived',
  ventures: 'Ventures in trash',
  note: 'Only you see ventures you moved to trash. After 30 days they are deleted for good, with their files and data room.',
  adminOnly: 'The primary admin can restore it.',
  noVentures: 'No ventures in trash.',
  noCompanies: 'No archived companies.',
  empty: 'Nothing archived.',
  emptyNote: 'Archived companies and ventures in trash appear here.',
  emptyCompaniesNote: 'Archived companies appear here.',
  reads: 'Reads the dates on your archived companies and ventures in trash',
  trust: 'Eadwyn reads the dates on this tab and restores nothing. Restoring stays yours.',
  why: 'From the dates you moved them to trash.',
  foot: 'Accept opens the confirm. Eadwyn never restores anything itself.',
  editTitle: 'Ventures deleted for good within 7 days',
  editNote: 'Untick a venture you want gone. Each ticked venture is reviewed in turn, one confirm at a time.',
};

/** Whole or part days until a venture is deleted for good; 0 once the day has passed; null when no date is recorded. */
export function daysLeft(expiresAt, now = new Date()) {
  const at = Date.parse(expiresAt || '');
  if (!Number.isFinite(at)) return null;
  const ms = at - now.getTime();
  return ms <= 0 ? 0 : Math.ceil(ms / DAY_MS);
}

export function archivedCompanies(summary) {
  return (Array.isArray(summary?.companies) ? summary.companies : []).filter((c) => c.archived_at).map((c) => ({
    uid: c.uid,
    name: String(c.company_name || '').trim() || NOT_RECORDED,
    logoUrl: c.logo_url || null,
    archived: day(c.archived_at),
    primary: !!c.is_primary_admin,
  }));
}

/** `known` is the switcher's memberships, the one read that holds a company's id beside its name. */
export function trashedVentures(read, { known = [], now = new Date() } = {}) {
  const names = new Map((known || []).map((c) => [Number(c.id), c.company_name]));
  return (Array.isArray(read?.items) ? read.items : []).map((v) => {
    const left = daysLeft(v.expires_at, now);
    const company = v.company_id == null ? null : names.get(Number(v.company_id)) || null;
    return {
      id: v.id,
      name: String(v.name || '').trim() || NOT_RECORDED,
      alone: v.company_id == null,
      company,
      place: v.company_id == null ? 'On its own' : company ? `Under ${company}` : 'Under a company',
      moved: day(v.deleted_at),
      gone: day(v.expires_at),
      left,
      leftLine: left == null ? null : left === 0 ? 'Past its 30 days' : left === 1 ? 'Less than 1 day left' : `${left} days left`,
      soon: left != null && left < SOON_DAYS,
    };
  });
}
export const datesLine = (v) => `Moved to trash ${v.moved || NOT_RECORDED} · deleted for good on ${v.gone || NOT_RECORDED}`;

/**
 * A founder with no founder record owns no venture, so the Worker's refusal for that is an empty trash, not a failure.
 * Anything else that fails stays a failure.
 */
export const readTrash = (load) => Promise.resolve().then(load)
  .catch((e) => { if ((e?.code || e?.data?.code) === 'project_trash_founder_required') return { items: [], count: 0 }; throw e; });

/** The tab's count: both groups once both have answered; a dash naming the failed one; a wait until then. */
export function archivedCount(companies, trash, hasTrash) {
  const reads = [[companies, 'Archived companies'], ...(hasTrash ? [[trash, 'Ventures in trash']] : [])];
  const failed = reads.filter(([r]) => r.status === 'error').map(([, name]) => name);
  if (failed.length) return { kind: 'dash', tip: `${failed.join(' and ')} could not be read.` };
  if (reads.some(([r]) => !r.data)) return { kind: 'load' };
  return { kind: 'num', value: String(archivedCompanies(companies.data).length + (hasTrash ? (trash.data.items || []).length : 0)) };
}

/** The ventures the proposal names, the one deleted soonest first. One past its day cannot be restored, so it is not proposed. */
export const soonVentures = (rows) => rows.filter((v) => v.soon && v.left > 0).sort((a, b) => a.left - b.left);
export function proposalLine(rows) {
  const v = rows[0];
  if (!v) return null;
  const when = v.left === 1 ? 'in less than a day' : `in ${v.left} days`;
  return rows.length === 1 ? `${v.name} is deleted for good ${when}. Restore it?`
    : `${rows.length} ventures are deleted for good within ${SOON_DAYS} days, ${v.name} first, ${when}. Restore them?`;
}

/** Discard hides the proposal until the next day, on this device. */
export const DISCARD_STORE = 'axal_archived_proposal_discarded';
const today = (now) => `${now.getFullYear()}-${now.getMonth() + 1}-${now.getDate()}`;
export function discardedToday(now = new Date()) { try { return globalThis.localStorage?.getItem(DISCARD_STORE) === today(now); } catch { return false; } }
export function discardForToday(now = new Date()) { try { globalThis.localStorage?.setItem(DISCARD_STORE, today(now)); } catch { /* hidden for this visit */ } }

export function restoreCopy(v) {
  return {
    title: `Restore ${v.name}?`,
    body: [
      `${v.alone ? 'It comes back on its own' : `It comes back under ${v.company || 'its company'}`}, with its team, work, files and data room. Anyone seated on it sees it again.`,
      datesLine(v),
    ],
  };
}

/**
 * What the Worker's answer to a venture's restore means, in words. `outcome` is what the page does next: `restored`
 * and `already` and `gone` take the row off the list, `full` and `refused` leave it, `unknown` offers Try again,
 * which is safe because a restore that did land answers `already_restored`.
 */
export function restoreOutcome(v, { answer = null, error = null, live = null } = {}) {
  if (answer) {
    return answer.already_restored
      ? { outcome: 'already', title: 'Already restored', line: 'It was already restored, maybe in another tab.' }
      : { outcome: 'restored' };
  }
  const code = error?.code || error?.data?.code || null;
  const refused = `${v.name} was not restored`;
  if (code === 'restore_plan_full') {
    return { outcome: 'full', title: refused, line: `${refused}. Your plan has no room for another venture${live == null ? '' : `, and you have ${live}`}. Move one to trash or upgrade, then restore.` };
  }
  if (code === 'restore_expired') {
    return { outcome: 'gone', title: `${v.name} cannot be restored`, line: `${v.name} passed its 30 days${v.gone ? ` on ${v.gone}` : ''}. It cannot be restored.` };
  }
  if (code === 'project_not_found') {
    return { outcome: 'gone', title: refused, line: `${v.name} is no longer in your trash.` };
  }
  // `timeout` is `request()`'s own code for no answer in time, not a refusal: the restore may have landed.
  if (code && code !== 'timeout') return { outcome: 'refused', title: refused, line: error?.data?.message || error?.message || 'It could not be restored.' };
  return { outcome: 'unknown', line: `No answer came back, so ${v.name} may or may not be restored. Trying again is safe.` };
}
