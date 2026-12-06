/**
 * D8791 (#8791) — the public Articles list tells a filtered zero result, a
 * failed read and an empty publication apart, and offers the full list in
 * one action.
 *
 * The browser retest (documentation/architecture/decisions/D8791.md) drew
 * "No articles yet. Be the first to publish." for Fintech, for Quantum with
 * an author filter, and for a request answered 503. These checks pin the
 * logic and, since D8791-p2 (the canvas WS-11 to WS-17, approved 2026-12-04),
 * its copy deck, the Filtered by bar and the focus rules.
 *
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/articles_filtered_empty_8791.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  CLEARED_ARTICLE_FILTERS,
  articleListHint,
  focusAfterChipRemoval,
  showsFilters,
  appliedArticleFilters,
  articleFiltersApplied,
  articleListMessage,
  articleListState,
  offersShowAll,
} from '../src/lib/articleListState.js';
import { AppliedFilters, ArticleCard, ArticleListStatus } from '../src/pages/ArticlesPage.jsx';
import { MemoryRouter } from 'react-router-dom';

const SECTORS = [{ key: 'fintech', label: 'Fintech' }, { key: 'quantum', label: 'Quantum' }];
const ROLES = [{ id: '', label: 'All authors' }, { id: 'investor', label: 'Investors' }];
const ARTICLE = { id: 1, slug: 'fictional', title: 'Fictional' };
const EMPTY_PUBLICATION = /No articles are published yet\./;
const OLD_EMPTY = /No articles yet|Be the first to publish/;

test('a sector with no match names the sector and is not an empty publication', () => {
  const s = articleListState({ items: [], total: 0, sector: 'fintech', sectors: SECTORS, roles: ROLES });
  assert.equal(s.kind, 'no-match');
  assert.equal(articleListMessage(s), 'No articles match Fintech.');
  assert.doesNotMatch(articleListMessage(s), EMPTY_PUBLICATION);
  assert.equal(offersShowAll(s), true);
});

test('a combined sector, author and search names all three, in that order', () => {
  const s = articleListState({ items: [], sector: 'quantum', role: 'investor', q: '  ledger ', sectors: SECTORS, roles: ROLES });
  assert.equal(s.kind, 'no-match');
  assert.deepEqual(s.filters.map((f) => f.kind), ['sector', 'author', 'search']);
  assert.equal(articleListMessage(s), 'No articles match Quantum · Investors · “ledger”.');
});

test('only an unfiltered, successful, empty read says the publication is empty', () => {
  const s = articleListState({ items: [], total: 0, sectors: SECTORS, roles: ROLES });
  assert.equal(s.kind, 'empty');
  assert.match(articleListMessage(s), EMPTY_PUBLICATION);
  assert.doesNotMatch(articleListMessage(s), OLD_EMPTY, 'Q1 A: the reader copy, not the author prompt');
  assert.equal(showsFilters(s), false, 'WS-15A: the empty publication hides the filters');
  assert.equal(offersShowAll(s), false, 'nothing to clear');
});

test('a failed read says Unreadable, with or without a filter', () => {
  for (const sector of ['', 'fintech']) {
    const s = articleListState({ failed: true, items: [], sector, sectors: SECTORS });
    assert.equal(s.kind, 'unreadable');
    assert.equal(articleListMessage(s), 'Unavailable. The articles could not be read.');
    assert.equal(articleListHint(s), sector ? 'This is not a statement that there are none for Fintech.' : 'This is not a statement that there are none.');
    assert.doesNotMatch(articleListMessage(s), EMPTY_PUBLICATION);
    assert.equal(offersShowAll(s), Boolean(sector), 'the full list is offered only when a filter narrowed the read');
  }
});

test('loading wins over everything and claims nothing', () => {
  const s = articleListState({ loading: true, failed: true, items: [], sector: 'fintech' });
  assert.equal(s.kind, 'loading');
  assert.equal(articleListMessage(s), '', 'loading says nothing');
  assert.equal(offersShowAll(s), false);
});

test('a populated read carries its count, filtered or not', () => {
  assert.equal(articleListMessage(articleListState({ items: [ARTICLE, ARTICLE], total: 14 })), '14 articles.');
  assert.equal(articleListMessage(articleListState({ items: [ARTICLE], total: 1, sector: 'fintech', sectors: SECTORS })), '1 article match Fintech.');
});

test('an unknown sector or author key is shown as its key, never dropped', () => {
  const f = appliedArticleFilters({ sector: 'zeta', role: 'coach', sectors: SECTORS, roles: ROLES });
  assert.deepEqual(f.map((x) => x.label), ['zeta', 'coach']);
  assert.equal(articleFiltersApplied({ q: '   ' }), false, 'a blank search is no filter');
  assert.deepEqual({ ...CLEARED_ARTICLE_FILTERS }, { sector: '', role: '', search: '' });
});

const render = (props) => renderToStaticMarkup(React.createElement(MemoryRouter, null, React.createElement(ArticleListStatus, props)));

test('the drawn status: one Show all action for a filtered zero result, a polite status for every read', () => {
  const noMatch = render({ state: articleListState({ items: [], sector: 'fintech', sectors: SECTORS }), onShowAll: () => {} });
  assert.match(noMatch, /role="status"[^>]*aria-live="polite"[^>]*>No articles match Fintech\.</);
  assert.equal((noMatch.match(/data-testid="articles-show-all"/g) || []).length, 1);
  assert.match(noMatch, />Show all articles</);

  const empty = render({ state: articleListState({ items: [] }), onShowAll: () => {} });
  assert.match(empty, EMPTY_PUBLICATION);
  assert.doesNotMatch(empty, /articles-show-all/);
  assert.match(empty, /href="\/newsletter"[^>]*>Get new essays by email →</, 'WS-15A: the one action is the newsletter');

  const list = render({ state: articleListState({ items: [ARTICLE], total: 3 }), onShowAll: () => {} });
  assert.doesNotMatch(list, /ax-art-note/, 'a populated list draws no note');
  assert.match(list, /role="status"[^>]*>3 articles\.</);

  const loading = render({ state: articleListState({ loading: true }), onShowAll: () => {} });
  assert.match(loading, /role="status"[^>]*><\/p>/, 'loading announces nothing');
  assert.match(loading, /aria-busy="true"/, 'WS-15D: skeletons in the grid while the read is out');
});

test('the page wires the state: failures are recorded, Show all clears every filter and keeps focus in the filters', () => {
  const src = readFileSync(new URL('../src/pages/ArticlesPage.jsx', import.meta.url), 'utf8');
  assert.match(src, /setFailed\(true\)/, 'a failed read is recorded, not drawn as empty');
  assert.match(src, /articleListState\(\{ loading, failed, items, total, sector, role, q: debouncedQ/);
  const showAll = src.slice(src.indexOf('const showAll = () => {'), src.indexOf('};', src.indexOf('const showAll = () => {')));
  for (const call of ["setSector('')", "setRole('')", "setSearch('')", "setDebouncedQ('')", 'setPage(0)', '.focus()']) {
    assert.ok(showAll.includes(call), `Show all must ${call}`);
  }
  assert.doesNotMatch(src, /No articles matching/, 'the search-only sentence is replaced by the named filters');
});

test('WS-12 and WS-13: the note’s second line tells the visitor what to do, by which filters narrowed the read', () => {
  const hint = (f) => articleListHint(articleListState({ items: [], ...f, sectors: SECTORS, roles: ROLES }));
  assert.equal(hint({ sector: 'fintech' }), 'Try another sector, or show every article.');
  assert.equal(hint({ q: 'ledger' }), 'Try other words, or show every article.');
  assert.equal(hint({ role: 'investor' }), 'Try another author group, or show every article.');
  assert.equal(hint({ sector: 'quantum', role: 'investor', q: 'ledger' }), 'Remove a filter, or show every article.');
  assert.equal(articleListHint(articleListState({ items: [ARTICLE], total: 1 })), '', 'a list has no hint');
  assert.equal(articleListHint(articleListState({ items: [] })), '', 'the empty publication has no hint');
});

test('WS-14A: after × focus goes to the next chip, else the previous one, else All', () => {
  const three = [{ kind: 'sector' }, { kind: 'author' }, { kind: 'search' }];
  assert.equal(focusAfterChipRemoval(three, 0), 0, 'the next chip slides into index 0');
  assert.equal(focusAfterChipRemoval(three, 1), 1);
  assert.equal(focusAfterChipRemoval(three, 2), 1, 'the last chip falls back to the previous');
  assert.equal(focusAfterChipRemoval([{ kind: 'search' }], 0), 'all', 'the last filter gone: focus on All, as Show all does');
});

test('WS-15B/C: Unavailable offers Try again, and Show all only under a filter', () => {
  const plain = render({ state: articleListState({ failed: true }), onShowAll: () => {}, onRetry: () => {} });
  assert.match(plain, /<b>Unavailable\.<\/b> The articles could not be read\./);
  assert.match(plain, /data-testid="articles-retry"[^>]*>Try again</);
  assert.doesNotMatch(plain, /articles-show-all/);
  assert.match(plain, /role="status"[^>]*>Unavailable\. The articles could not be read\.</);
  const filtered = render({ state: articleListState({ failed: true, sector: 'fintech', sectors: SECTORS }), onShowAll: () => {}, onRetry: () => {} });
  assert.match(filtered, /none for Fintech\./);
  assert.match(filtered, /articles-retry/);
  assert.match(filtered, /articles-show-all/);
});

const bar = (state) => renderToStaticMarkup(React.createElement(AppliedFilters, { state, onRemove: () => {}, onShowAll: () => {} }));

test('WS-11B and WS-13: the Filtered by bar names each filter as a removable chip; Show all sits in it only beside rows', () => {
  const comb = bar(articleListState({ items: [], sector: 'quantum', role: 'investor', q: 'ledger', sectors: SECTORS, roles: ROLES }));
  assert.match(comb, /role="group" aria-label="Applied filters"/);
  assert.match(comb, />Filtered by</);
  const chips = [...comb.matchAll(/aria-label="(Remove filter [^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(chips, ['Remove filter Sector: Quantum', 'Remove filter Author: Investors', 'Remove filter Search: ledger']);
  assert.doesNotMatch(comb, /articles-bar-show-all/, 'with no rows the note carries Show all');
  const list = bar(articleListState({ items: [ARTICLE], total: 5, sector: 'fintech', sectors: SECTORS }));
  assert.match(list, /articles-bar-show-all/);
  assert.equal(bar(articleListState({ items: [ARTICLE], total: 5 })), '', 'no bar without a filter');
});

test('the page wires the canvas: sectors failures are shown with Try again, pills carry ✓, the empty publication hides the filters', () => {
  const src = readFileSync(new URL('../src/pages/ArticlesPage.jsx', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /api\.sectors\(\)[^;]*\.catch\(\(\) => \{\}\)/, 'the sectors read is no longer swallowed');
  assert.match(src, /setSectorsFailed\(true\)/);
  assert.match(src, /Sectors unavailable/);
  assert.match(src, /label="Article categories" tick/);
  assert.match(src, /filtersShown && \(/);
  assert.match(src, /onRetry=\{load\}/);
  assert.match(src, /setPendingFocus\(focusAfterChipRemoval\(listState\.filters, index\)\)/);
});

test('WS-15D: a sector key the taxonomy does not list is shown as the key, in the key style', () => {
  const src = readFileSync(new URL('../src/pages/ArticlesPage.jsx', import.meta.url), 'utf8');
  assert.match(src, /const unknownKey = \(key\) => Boolean\(key\) && sectors\.length > 0 && !sectors\.some/);
  const html = renderToStaticMarkup(React.createElement(MemoryRouter, null,
    React.createElement(ArticleCard, { a: { id: 1, slug: 's', title: 'T' }, category: 'legacy_key', categoryIsKey: true })));
  assert.match(html, /class="ax-chip ax-art-key">legacy_key</);
});

test('WS-11: the selected pill carries ✓ when asked; other users of the pills are unchanged', async () => {
  const { FilterPills } = await import('../src/components/site/SiteBlocks.jsx');
  const opts = [{ value: '', label: 'All' }, { value: 'fintech', label: 'Fintech' }];
  const ticked = renderToStaticMarkup(React.createElement(FilterPills, { options: opts, value: 'fintech', onChange() {}, tick: true }));
  assert.match(ticked, /aria-pressed="true"><span aria-hidden="true">✓ <\/span>Fintech</);
  assert.match(ticked, /aria-pressed="false">All</);
  const plain = renderToStaticMarkup(React.createElement(FilterPills, { options: opts, value: 'fintech', onChange() {} }));
  assert.doesNotMatch(plain, /✓/);
});
