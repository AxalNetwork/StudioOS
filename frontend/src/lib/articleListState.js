/**
 * D8791 (#8791) — what the public Articles list may claim for one read.
 *
 * The browser retest reproduced three readings drawn as the same sentence,
 * "No articles yet. Be the first to publish.": a sector with no match, a
 * sector and author with no match, and a request that failed. Only one of
 * them is a publication with nothing in it. This module tells them apart, so
 * the page never calls a filtered or unreadable list an empty publication,
 * and it names the filters a zero result came from, so a visitor can return
 * to the full list in one action.
 *
 * Pure: no React, no fetch. The copy is the canvas's copy deck (D8791-p2,
 * board WS-14B, "Public Site Network and Articles Filters"), approved by the
 * owner on 2026-12-04 with every question answered A.
 */

/** The filter values a cleared list starts from. */
export const CLEARED_ARTICLE_FILTERS = Object.freeze({ sector: '', role: '', search: '' });

/** True when any of the sector, author or search filters narrows the list. */
export function articleFiltersApplied({ sector, role, q } = {}) {
  return Boolean(sector) || Boolean(role) || Boolean(String(q || '').trim());
}

/**
 * The applied filters, in the order the page shows them: sector, author,
 * search. Each is `{ kind, value, label }`; labels come from the live sector
 * taxonomy and the author options the page passes in.
 */
export function appliedArticleFilters({ sector, role, q, sectors = [], roles = [] } = {}) {
  const out = [];
  if (sector) {
    const hit = Array.isArray(sectors) ? sectors.find((s) => s && s.key === sector) : null;
    out.push({ kind: 'sector', value: sector, label: (hit && hit.label) || sector });
  }
  if (role) {
    const hit = Array.isArray(roles) ? roles.find((r) => r && r.id === role) : null;
    out.push({ kind: 'author', value: role, label: (hit && hit.label) || role });
  }
  const term = String(q || '').trim();
  if (term) out.push({ kind: 'search', value: term, label: `“${term}”` });
  return out;
}

/**
 * The state of one read of the list:
 *   loading    — the read has not answered;
 *   unreadable — the read failed: no claim either way about what exists;
 *   no-match   — the read answered nothing for the applied filters;
 *   empty      — the read answered nothing with no filter: the publication is empty;
 *   list       — the read answered articles.
 */
export function articleListState({ loading = false, failed = false, items = [], total = 0, sector = '', role = '', q = '', sectors = [], roles = [] } = {}) {
  const filters = appliedArticleFilters({ sector, role, q, sectors, roles });
  const filtered = filters.length > 0;
  let kind;
  if (loading) kind = 'loading';
  else if (failed) kind = 'unreadable';
  else if (!Array.isArray(items) || items.length === 0) kind = filtered ? 'no-match' : 'empty';
  else kind = 'list';
  const count = kind === 'list' ? Math.max(Number(total) || 0, items.length) : 0;
  return { kind, filters, filtered, count };
}

/** The applied filters as one phrase: `Fintech · Investors · “ledger”`. */
export function filterPhrase(filters) {
  return (filters || []).map((f) => f.label).join(' · ');
}

/**
 * The sentence for a state: the visible note's first line and the polite
 * status announcement, the same words once (WS-14B). Loading says nothing.
 */
export function articleListMessage(state) {
  switch (state?.kind) {
    case 'loading': return '';
    case 'unreadable': return 'Unavailable. The articles could not be read.';
    case 'no-match': return `No articles match ${filterPhrase(state.filters)}.`;
    case 'empty': return 'No articles are published yet.';
    case 'list': {
      const n = state.count;
      const noun = n === 1 ? 'article' : 'articles';
      return state.filtered ? `${n} ${noun} match ${filterPhrase(state.filters)}.` : `${n} ${noun}.`;
    }
    default: return '';
  }
}

/**
 * The note's second line (WS-12, WS-13, WS-15): what a visitor can do about a
 * zero result, or why an unreadable list is no claim. Empty for other states.
 */
export function articleListHint(state) {
  if (state?.kind === 'no-match') {
    const f = state.filters || [];
    if (f.length > 1) return 'Remove a filter, or show every article.';
    if (f[0]?.kind === 'search') return 'Try other words, or show every article.';
    if (f[0]?.kind === 'author') return 'Try another author group, or show every article.';
    return 'Try another sector, or show every article.';
  }
  if (state?.kind === 'unreadable') {
    const p = filterPhrase(state.filters);
    return `This is not a statement that there are none${p ? ` for ${p}` : ''}.`;
  }
  return '';
}

/** The word a removable chip leads with (WS-11B): Sector, Author or Search. */
export const CHIP_KEYS = Object.freeze({ sector: 'Sector', author: 'Author', search: 'Search' });

/**
 * Where focus goes after the chip at `index` is removed (WS-14A): the next
 * chip, else the previous one, else the All pill. Returns the index the
 * target chip will have once the list re-renders, or 'all'.
 */
export function focusAfterChipRemoval(filters, index) {
  const n = Array.isArray(filters) ? filters.length : 0;
  if (n <= 1) return 'all';
  if (index < n - 1) return index; // the next chip slides into this index
  return index - 1;
}

/** Whether the filters, search and author controls show for a state: the empty publication hides them (WS-15A). */
export function showsFilters(state) {
  return state?.kind !== 'empty';
}

/** Whether the one-action return to the full list is offered for a state. */
export function offersShowAll(state) {
  return Boolean(state && state.filtered && (state.kind === 'no-match' || state.kind === 'unreadable'));
}
