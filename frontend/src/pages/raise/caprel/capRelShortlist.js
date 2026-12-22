/**
 * D10481 part 2 (#10481, RKS-01 to RKS-15): Match's shortlist and the words of
 * its scope and count, as pure rules.
 *
 * The shortlist is the page's own memory: the funds ticked on any Match page,
 * kept while the tab is open and never saved (Research's saved shortlist is
 * #7856, and shares nothing with this). A tick keeps the row it was made on, so
 * the review can draw it; the count and the run read each fund again.
 */
import { userFacingRaiseError } from '../../../lib/raiseErrors.js';
import { mandateLines, MATCH_PAGE } from './capRelTabsModel.js';

/** `services/matchRankScope.ts` SHORTLIST_MAX, one page's worth. */
export const SHORTLIST_MAX = 25;
export const FULL_LINE = `Your shortlist holds up to ${SHORTLIST_MAX} funds.`;
export const COST_LINE = 'Eadwyn ranks this list by meaning and writes one line where it can. It is a view: nothing is saved, and each press uses AI tokens.';

export const funds = (n) => `${n} ${n === 1 ? 'fund' : 'funds'}`;
const list = (xs) => (xs.length < 2 ? String(xs[0] ?? '') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`);

/** The filters a page number belongs to: page 2 of one filter set is not page 2 of another. */
export function listKey(q = {}) {
  const { offset: _offset, limit: _limit, ...rest } = q;
  return JSON.stringify(Object.entries(rest).filter(([, v]) => v != null && v !== '').sort());
}
export const pageOf = (offset) => Math.floor((Number(offset) || 0) / MATCH_PAGE) + 1;

/** Tick or untick; `full` when the tick is past the cap and nothing changed. */
export function toggle(ticks, fund, at) {
  const uid = String(fund.uid);
  if (ticks.some((t) => t.uid === uid)) return { ticks: ticks.filter((t) => t.uid !== uid), full: false };
  if (ticks.length >= SHORTLIST_MAX) return { ticks, full: true };
  return { ticks: [...ticks, { uid, fund, page: at.page, key: at.key }], full: false };
}

/** "Page 2", or that the tick was made under other filters, where a page number would name another list. */
export const tickPlace = (t, key) => (t.key === key ? `Page ${t.page}` : 'Other filters');

/** "Ticked on pages 1 and 2", naming ticks made under other filters apart. */
export function placesLine(ticks, key) {
  const here = [...new Set(ticks.filter((t) => t.key === key).map((t) => t.page))].sort((a, b) => a - b);
  const other = ticks.some((t) => t.key !== key);
  const pages = here.length ? `${here.length === 1 ? 'page' : 'pages'} ${list(here)}` : '';
  if (!pages) return other ? 'under other filters' : '';
  return other ? `${pages} and under other filters` : `${pages}`;
}

/** The phone bar's second line: "2 on this page, 1 on page 2". */
export function barLine(ticks, key, page) {
  if (!ticks.length) return 'Tick funds, or rank this page';
  const by = new Map();
  for (const t of ticks) { const k = t.key === key ? t.page : 'other'; by.set(k, (by.get(k) || 0) + 1); }
  const parts = [`${by.get(page) || 0} on this page`];
  for (const p of [...by.keys()].filter((k) => k !== page && k !== 'other').sort((a, b) => a - b)) parts.push(`${by.get(p)} on page ${p}`);
  if (by.get('other')) parts.push(`${by.get('other')} under other filters`);
  return parts.join(', ');
}

/** Option A: Your shortlist once anything is ticked, This page when nothing is, unless the member picked. */
export const scopeOf = (picked, ticks) => picked || (ticks.length ? 'shortlist' : 'page');
export const scopeWords = (scope) => (scope === 'shortlist' ? 'your shortlist' : 'this page');
export const ranksLine = (n, scope) => (scope === 'shortlist' && !n ? 'Ranks 0 funds: your shortlist is empty' : `Ranks ${funds(n)}: ${scopeWords(scope)}`);
export const rankedScopeLine = (n, scope) => `Ranked ${funds(n)}: ${scopeWords(scope)}`;

/** What the Worker's refusal of the free count means for the press. */
export function countFailure(e) {
  if (e?.status === 400 && e?.data?.field === 'uids' && Array.isArray(e.data.uids) && e.data.uids.length) return { status: 'refused', missing: e.data.uids.map(String) };
  if (e?.status === 403) return { status: 'denied', message: userFacingRaiseError(e, { fallback: 'Eadwyn is switched off for this page.', scope: 'caprel-rank-count' }) };
  return { status: 'unavailable' };
}

/** A fund's cheque range as the ranker is told it: a range, none recorded, words only, or unreadable. */
export function chequeRange(mandate) {
  const m = mandateLines(mandate);
  if (m.unavailable) return { state: 'unavailable', text: 'Unavailable: the fund statements could not be read' };
  const statements = mandate?.cheque?.statements || [];
  if (mandate?.cheque?.status === 'not_recorded' || !statements.length) return { state: 'none', text: 'Cheque range not recorded' };
  if (!statements.some((s) => s.comparable)) return { state: 'none', text: 'Cheque range not recorded, stated in words only' };
  return { state: 'range', text: m.cheque };
}
export const warmCount = (fund) => fund?.warm_paths?.length || 0;
