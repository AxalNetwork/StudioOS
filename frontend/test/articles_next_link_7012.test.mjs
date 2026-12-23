// #7012 (D7012, boards WS-04, WS-05, WS-08): no essay is drawn twice, a sector without an article has no pill, every
// essay ends in one Next link to a routed public page, and an author is shown by name only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import React from 'react';
import { MemoryRouter } from 'react-router-dom';
import { renderToStaticMarkup } from 'react-dom/server';
import { NEXT_FALLBACK, moreFromAuthor, nextLinkFor, sectorHasArticle, splitFeatured } from '../src/lib/articleReading.js';
import { FeaturedEssay } from '../src/pages/ArticlesPage.jsx';
import { ArticleEnd } from '../src/pages/ArticleReaderPage.jsx';
import { AuthorView } from '../src/pages/AuthorProfilePage.jsx';
import { isPublicPath } from '../src/lib/api.js';

const h = React.createElement;
const html = (el) => renderToStaticMarkup(h(MemoryRouter, null, el));
const src = (p) => readFileSync(new URL(`../src/${p}`, import.meta.url), 'utf8');
// The tags of the four published essays, read from the public list on 2026-12-23.
const PUBLISHED = {
  'how-global-partnerships-accelerate-scaling': [],
  'how-ai-is-changing-startup-investment-and-venture-support': ['venture capital', 'AI', 'portfolio support'],
  'why-i-avoid-consensus-and-invest-early': ['venture capital', 'early stage', 'conviction'],
  'cybersecurity-and-zero-trust-systems': ['cybersecurity', 'zero trust', 'security'],
};

test('no article is in both Featured and Latest, and none is lost', () => {
  const items = [1, 2, 3, 4].map((id) => ({ id }));
  for (const id of [1, 3]) {
    const { featured, latest } = splitFeatured({ id }, items);
    assert.equal(latest.some((a) => a.id === featured.id), false);
    assert.equal(latest.length, 3);
  }
  assert.deepEqual(splitFeatured({ id: 9 }, items).latest, items, 'a featured essay from another page takes nothing out');
  assert.deepEqual(splitFeatured(null, items), { featured: null, latest: items });
  assert.deepEqual(splitFeatured({ id: 1 }, null).latest, []);
  assert.equal(splitFeatured({}, items).featured, null, 'a row without an id is no essay');
  const page = src('pages/ArticlesPage.jsx');
  assert.match(page, /latest\.map\(\(a\) => <ArticleCard/);
  assert.doesNotMatch(page, /items\.map\(\(a\) => <ArticleCard/, 'Latest is drawn from the split, not the raw read');
});

test('a sector with no published article has no pill; one whose count is not known keeps it', () => {
  const sectors = [{ key: 'ai', published: 2 }, { key: 'fintech', published: 0 }, { key: 'saas' }];
  assert.deepEqual(['', 'ai', 'fintech', 'saas', 'other'].map((k) => sectorHasArticle(sectors, k)), [true, true, false, true, true]);
  assert.match(src('pages/ArticlesPage.jsx'), /o\.value === sector \|\| sectorHasArticle\(sectors, o\.value\)/);
});

test('each published essay ends with one Next link to a routed public page', () => {
  const app = src('App.jsx');
  const want = ['/about', '/for-founders', '/about', '/trust'];
  Object.entries(PUBLISHED).forEach(([slug, tags], i) => {
    const out = html(h(ArticleEnd, { article: { slug, title: slug, tags } }));
    const links = [...out.slice(out.indexOf('data-testid="article-next"')).matchAll(/href="(\/[^"]*)"/g)].map((m) => m[1]);
    assert.deepEqual(links, [want[i]], slug);
    assert.ok(app.includes(`path="${links[0]}"`), `${links[0]} is routed`);
    assert.equal(isPublicPath(links[0]), true, `${links[0]} opens without signing in`);
  });
});

test('the first tag with a destination decides, however it is written; none falls back to what Axal VC looks for', () => {
  assert.equal(nextLinkFor(['growth', 'Zero-Trust', 'AI']).to, '/trust');
  assert.equal(nextLinkFor(['ai', 'security']).to, '/for-founders');
  assert.equal(nextLinkFor(['#Global_Partnerships']).to, '/for-service-partners');
  for (const none of [[], null, undefined, {}, 'security', ['venture capital'], ['said'], [null]]) assert.equal(nextLinkFor(none), NEXT_FALLBACK, JSON.stringify(none));
});

test('the end of an essay: Share, Next, then the author’s other essays, and no such section when there are none', () => {
  const article = { slug: 'a', title: '[Essay]', author: '[Author A]', tags: [] };
  const more = moreFromAuthor([{ slug: 'a' }, { slug: 'b', title: '[Essay B]', published_at: '2026-10-29T00:00:00Z' }, { slug: 'c', title: '[C]' }, { slug: 'd', title: '[D]' }], 'a');
  assert.deepEqual(more.map((m) => m.slug), ['b', 'c']);
  const out = html(h(ArticleEnd, { article, more }));
  const at = ['>Share<', '>LinkedIn<', '>X<', '>Copy link<', '>Next<', 'More from [Author A]', '[Essay B]'].map((t) => out.indexOf(t));
  assert.ok(at.every((x, i) => x > (at[i - 1] ?? -1)), at.join());
  assert.doesNotMatch(html(h(ArticleEnd, { article })), /More from/);
  assert.doesNotMatch(src('pages/ArticleReaderPage.jsx'), /Recommended reading|author_headline/);
});

test('the author page shows the name, the team link and the essays, and no headline, bio, photo, company or count', () => {
  const author = { id: 1, name: '[Author A]', headline: 'HEADLINE', bio: 'BIO', company: 'COMPANY', location: 'PLACE', headshot_url: '/PHOTO', socials: { linkedin: 'https://example.test/SOCIAL' } };
  const out = html(h(AuthorView, { author, items: [{ id: 3, slug: 'three', title: '[Essay three]', published_at: '2026-10-29T00:00:00Z' }] }));
  assert.match(out, /<h1[^>]*>\[Author A\]<\/h1>/);
  assert.match(out, /href="\/team"[^>]*>Meet the team →</);
  assert.match(out, /href="\/articles\/three"/);
  assert.doesNotMatch(out, /HEADLINE|BIO|COMPANY|PLACE|PHOTO|SOCIAL|<img|1 article/);
  assert.doesNotMatch(src('pages/AuthorProfilePage.jsx'), /author\??\.(headline|bio|company|headshot_url|socials|location)/);
  assert.match(html(h(AuthorView, { author, items: [] })), /Nothing published yet\./);
});

test('the featured essay draws its cover only when it has one', () => {
  const a = { id: 1, slug: 's', title: '[Essay]', author: '[A]', author_user_id: 4, published_at: '2026-11-12T00:00:00Z' };
  assert.doesNotMatch(html(h(FeaturedEssay, { a, category: 'SaaS' })), /<img/);
  const out = html(h(FeaturedEssay, { a: { ...a, cover_url: '/c' }, category: 'SaaS' }));
  assert.match(out, /<img[^>]+src="\/c"[^>]*alt=""/);
  assert.match(out, /href="\/articles\/s"/);
  assert.match(out, /href="\/authors\/4"/);
});
