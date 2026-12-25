/**
 * D9863 (#9863): one <h1> per page on Account, the founder workspace pages, the
 * partner Co-marketing page and the pages that show template previews. A frame
 * whose page heads its own content draws its title as a <p>; the founder frame
 * is a <div>, since the app shell holds the one <main>; a preview's headline is
 * never an <h1>.
 *
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/one_h1_9863.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import FounderWorkspacePage from '../src/pages/founder/FounderWorkspacePage.jsx';
import AuthorCard from '../src/components/AuthorCard.jsx';
import PartnerWorkspaceShell from '../src/pages/partner/PartnerWorkspaceShell.jsx';
import { DeckH1, DeckHeadingsContext, Editable } from '../src/decks/DeckBase.tsx';

const h = React.createElement;
const src = (p) => readFileSync(new URL(`../src/${p}`, import.meta.url), 'utf8');
const OPENING = { h1: /<h1[\s>]/g, main: /<main[\s>]/g };
const count = (html, tag) => [...html.matchAll(OPENING[tag])].length;

test('the founder workspace frame draws no <h1> and no <main> around a page that heads itself', () => {
  const html = renderToStaticMarkup(h(FounderWorkspacePage, { page: 'validate' }, h('h1', null, 'Marketplace')));
  assert.equal(count(html, 'h1'), 1, 'only the page\'s own h1');
  assert.equal(count(html, 'main'), 0, 'the app shell holds the one main');
  assert.match(html, /<p class="founder-title" data-testid="heading-founder-validate">Prove someone wants this<\/p>/);
});

test('the profile preview names the member in a <p>; the author card stays an <h1> by default', () => {
  const author = { name: 'Synthetic Member', headline: 'Founder' };
  assert.match(renderToStaticMarkup(h(AuthorCard, { author, nameAs: 'p' })), /<p class="[^"]*" data-testid="author-card-name">Synthetic Member<\/p>/);
  assert.match(renderToStaticMarkup(h(AuthorCard, { author })), /<h1 class="[^"]*" data-testid="author-card-name">Synthetic Member<\/h1>/);
  assert.match(src('pages/account/ProfileSections.jsx'), /<AuthorCard\s+nameAs="p"/);
});

test('the partner shell takes a <p> title, and its tabs ask for one', () => {
  const shell = (props) => renderToStaticMarkup(h(MemoryRouter, null, h(PartnerWorkspaceShell, { workspace: 'offers', title: 'Package what we sell', rail: false, ...props }, h('h1', null, 'Co-marketing'))));
  const asP = shell({ titleAs: 'p' });
  assert.equal(count(asP, 'h1'), 1);
  assert.match(asP, /<p class="[^"]*" data-testid="partner-workspace-title">Package what we sell<\/p>/);
  assert.equal(count(shell({}), 'h1'), 2, 'the default stays an h1 for a page that does not head itself');
  assert.match(src('pages/partner/PartnerWorkspaceTabs.jsx'), /<PartnerWorkspaceShell[^>]*titleAs="p"/);
});

test('a brand template preview never draws an <h1>', () => {
  const dir = new URL('../src/components/brand/templates/', import.meta.url);
  const previews = readdirSync(dir).filter((f) => f.endsWith('Preview.jsx'));
  assert.ok(previews.length >= 14);
  for (const f of previews) assert.doesNotMatch(readFileSync(new URL(f, dir), 'utf8'), /<h1[\s>]/, f);
});

test('a deck thumbnail draws its slide headings as <div>s; presenting keeps them', () => {
  const inThumb = (el) => renderToStaticMarkup(h(DeckHeadingsContext.Provider, { value: false }, el));
  const editable = h(Editable, { as: 'h1', value: 'One liner', path: 'one_liner' });
  assert.match(renderToStaticMarkup(editable), /^<h1 /);
  assert.match(inThumb(editable), /^<div /);
  assert.match(inThumb(h(Editable, { as: 'p', value: 'x', path: 'p' })), /^<p /, 'a non-heading keeps its tag');
  assert.match(renderToStaticMarkup(h(DeckH1, { className: 't' }, 'Title')), /^<h1 class="t">Title<\/h1>$/);
  assert.match(inThumb(h(DeckH1, { className: 't' }, 'Title')), /^<div class="t">Title<\/div>$/);
  assert.match(src('decks/Thumbnail.tsx'), /<DeckHeadingsContext\.Provider value=\{false\}>\s*<Comp /);
});

test('every deck template draws its headings through the thumbnail-aware tags', () => {
  const dir = new URL('../src/decks/templates/', import.meta.url);
  for (const f of readdirSync(dir).filter((x) => x.endsWith('.tsx'))) {
    const s = readFileSync(new URL(f, dir), 'utf8');
    assert.doesNotMatch(s, /<h1[\s>]/, `${f} has no literal <h1>`);
    if (/^const Editable[\s\S]*?as = 'div'/m.test(s)) {
      assert.match(s, /const headings = useContext\(DeckHeadingsContext\);\s*const Tag: any = !headings && \/\^h\[1-6\]\$\/\.test\(String\(as\)\) \? 'div' : as;/, `${f}'s Editable draws a heading as a div in a thumbnail`);
    }
  }
});
