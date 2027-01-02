/**
 * D679 (#1553), part 1 — the public Network section's Resources hub, Articles
 * and Directory, built to the owner's canvas
 * `design/canvases/integrated/Axal VC Website.dc.html` (NETWORK SUB-NAV,
 * NETWORK HUB, ARTICLES, DIRECTORY).
 *
 * This pins:
 *   - every hub block reads its section's live list, shows at most the
 *     canvas's number of rows, links to its section, and says so in one
 *     sentence when the list is empty (a failed read is D6992's Unavailable,
 *     pinned in `resources_events_cohort_6992.test.mjs`);
 *   - no row, figure, filter or person from the canvas is typed into source:
 *     the canvas's directory names real people, and none of them ships;
 *   - the hub and the directory draw no figures row and read no stats (D7011);
 *   - the article pills are the live sector taxonomy, and the directory pills
 *     are the specializations the live rows carry (D7011);
 *   - the directory preview draws only fields the public read exposes;
 *   - the Network sub-nav renders first on each of the three pages.
 *
 * Run with:
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/network_hub_d679.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';

const ROOT = process.cwd();
const read = (p) => readFileSync(resolve(ROOT, p), 'utf8');
const code = (src) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

const FILES = {
  hub: 'frontend/src/pages/site/ResourcesPage.jsx',
  articles: 'frontend/src/pages/ArticlesPage.jsx',
  directory: 'frontend/src/pages/PublicDirectoryPage.jsx',
  lib: 'frontend/src/lib/siteResources.js',
  css: 'frontend/src/pages/site/network.css',
  lists: 'frontend/src/components/site/ListStates.jsx',
  listsCss: 'frontend/src/pages/site/networkLists.css',
  decision: 'documentation/architecture/decisions/D679.md',
};

const apiMod = await import('../src/lib/api.js');
const lib = await import('../src/lib/siteResources.js');
const hub = await import('../src/pages/site/ResourcesPage.jsx');
const arts = await import('../src/pages/ArticlesPage.jsx');
const dir = await import('../src/pages/PublicDirectoryPage.jsx');

const render = (el, at = '/') => renderToStaticMarkup(React.createElement(MemoryRouter, { initialEntries: [at] }, el));
const count = (html, needle) => html.split(needle).length - 1;
const words = (html) => html.replace(/<[^>]+>/g, '').replace(/&amp;/g, '&');

// The canvas's sample people and companies, encoded so that this file does not
// carry them either.
const SAMPLES = [
  'RWxlbmEgVm9zcw==', 'U29maWEgTWFyY2hldHRp', 'R3VpbGxhdW1lIExhdXppZXI=', 'SmFtZXMgV2hpdGZpZWxk',
  'RGF2aWQgUmV5ZXM=', 'UHJpeWEgTWVub24=', 'VG9tIE9rYWZvcg==', 'SGFuYSBLYXVy', 'TGluIFpoYW5n',
  'SGFseWFyZCBTZWN1cml0eQ==', 'TG9vcFNlbnNl', 'UHJpY2VkIG9uIG5hcnJhdGl2ZQ==',
].map((b) => Buffer.from(b, 'base64').toString('utf8'));

/** Swap an api method for the length of one call. */
async function withStub(obj, key, fn, run) {
  const prev = obj[key];
  obj[key] = fn;
  try { return await run(); } finally { obj[key] = prev; }
}

const many = (n, make) => Array.from({ length: n }, (_, i) => make(i));

test('each hub block reads its section\'s live list, at the canvas\'s row count', async () => {
  assert.deepEqual(lib.HUB_LIMITS, { members: 5, events: 4, articles: 3, circles: 3, jobs: 4 });
  const calls = [];
  const cases = [
    ['members', apiMod.api, 'publicListPartners', (p) => { calls.push(['partners', p]); return Promise.resolve({ partners: many(9, (i) => ({ slug: `p${i}` })) }); }, 5],
    ['events', apiMod.eventsPublic, 'list', (p) => { calls.push(['events', p]); return Promise.resolve({ events: many(9, (i) => ({ id: i })) }); }, 4],
    ['articles', apiMod.articles, 'list', (p) => { calls.push(['articles', p]); return Promise.resolve({ items: many(9, (i) => ({ id: i })) }); }, 3],
    ['circles', apiMod.circlesPublic, 'list', (p) => { calls.push(['circles', p]); return Promise.resolve({ circles: many(9, (i) => ({ id: i })) }); }, 3],
    ['jobs', apiMod.jobsPublic, 'list', (p) => { calls.push(['jobs', p]); return Promise.resolve({ jobs: many(9, (i) => ({ id: i })) }); }, 4],
  ];
  for (const [block, obj, key, stub, n] of cases) {
    const got = await withStub(obj, key, stub, () => lib.HUB_LOADERS[block]());
    assert.equal(got.length, n, `${block} shows ${n} rows`);
    // A reply in the wrong shape is an empty list, never a crash or a stand-in.
    const bad = await withStub(obj, key, () => Promise.resolve({ nope: true }), () => lib.HUB_LOADERS[block]());
    assert.deepEqual(bad, [], `${block}: a reply without its list is empty`);
  }
  assert.deepEqual(calls.map(([k]) => k), ['partners', 'events', 'articles', 'circles', 'jobs'],
    'each block calls the read its own section page makes');
  assert.equal(calls.find(([k]) => k === 'events')[1].limit, 4, 'the events read asks for four');

  // D6992: a failed read is Unavailable, never an empty list: the hook no longer catches into [].
  assert.doesNotMatch(code(read(FILES.lib)), /setItems\(\[\]\)/);
  for (const k of ['members', 'events', 'articles', 'circles', 'jobs']) {
    assert.match(code(read(FILES.hub)), new RegExp(`useLiveList\\(HUB_LOADERS\\.${k}\\)`), `the hub mounts the ${k} read`);
  }
});

test('the hub draws its rows from the lists it is handed, links each block, and says when one is empty', () => {
  const loading = render(React.createElement(hub.ResourcesBody, { members: null, events: null, articles: null, sectors: null, circles: null, jobs: null }));
  assert.equal(count(loading, 'data-list-state="loading"'), 6, 'each block, and the programmes slot, says it is loading, and draws no row');

  const noCohort = { status: 'ok', cohort: { open: false, name: null } };
  const empty = render(React.createElement(hub.ResourcesBody, { members: [], events: [], articles: [], sectors: [], circles: [], jobs: [], cohort: noCohort }));
  for (const line of [
    'No one is listed in the directory yet.', 'No events are scheduled right now.', 'Applications are closed. The next cohort date is not set yet.', 'No articles are published yet.',
    'No circles are published yet.', 'No roles are open right now.',
  ]) assert.ok(empty.includes(line), `the empty sentence "${line}" is drawn`);

  // D7011: an empty section is one quiet line with one link.
  for (const [text, to] of [
    ['List your services →', '/register?lane=partner'], ['Programs &amp; events →', '/events'], ['All articles →', '/articles'],
    ['Register interest in a circle →', '/contact?topic=circle'], ['Jobs →', '/jobs'], ['How the Lab works →', '/spinout-lab'],
  ]) assert.ok(empty.includes(`href="${to}" data-discover="true">${text}</a>`), `${text} links ${to}`);
  assert.equal(count(empty, '<a '), 6, 'one link per empty section');
  assert.doesNotMatch(empty, /verified/i, 'D7011: the directory does not claim anyone is verified');

  const html = render(React.createElement(hub.ResourcesBody, {
    members: [
      { slug: 'row-one', name: 'Row One Partner', company: 'Rowco', headline: 'Formation counsel', email: 'leak@example.com', phone: '+1 555', geo: 'Nowhere' },
      { slug: 'row-two', name: 'Row Two Partner', company: null, headline: null },
    ],
    events: [{ id: 7, slug: 'ev-seven', title: 'Live event row', type: 'office_hours', starts_at: '2026-11-03T14:00:00Z', timezone: 'UTC' }],
    articles: [{ id: 3, slug: 'art-three', title: 'Live article row', sector: 'ai', author: 'Row Author', read_minutes: 6, published_at: '2026-10-01T00:00:00Z' }],
    sectors: [{ key: 'ai', label: 'AI / Machine learning' }],
    circles: [{ id: 2, slug: 'c-two', name: 'Live circle row', type: 'founder', access: 'private', members: 8 }],
    jobs: [{ id: 4, slug: 'job-four', title: 'Live role row', startup_name: 'Rowco', remote: true }],
  }));
  for (const [text, to] of [
    ['Row One Partner', '/partners/row-one'], ['Live event row', '/events/ev-seven'], ['Live article row', '/articles/art-three'],
    ['Live circle row', '/circles'], ['Live role row', '/jobs/job-four'],
    ['Browse the directory →', '/directory'], ['See open roles →', '/jobs'], ['All articles →', '/articles'], ['All circles →', '/circles'],
  ]) {
    assert.ok(html.includes(text), `${text} is drawn`);
    assert.ok(html.includes(`href="${to}"`), `${text} links ${to}`);
  }
  const t = words(html);
  assert.match(t, /Row One Partner · Rowco · Formation counsel/, 'the directory row is the name, company and specialization');
  assert.match(t, /Row Two Partner · [^·]*Not recorded · [^·]*Not recorded/, 'a blank company or specialization says so');
  assert.match(t, /AI \/ Machine learning/, 'the article is named by the live taxonomy');
  assert.match(t, /Row Author · Oct 1, 2026/);
  assert.match(t, /Live circle row · Founder circles/);
  assert.match(t, /Live role row · Rowco · Remote/);
  for (const leak of ['leak@example.com', '+1 555', 'Nowhere', '8 members']) {
    assert.ok(!html.includes(leak), `the hub draws only the canvas's fields (${leak})`);
  }
});

test('no row, figure, filter or sample person from the canvas is typed into source', () => {
  const sources = Object.values(FILES).map((f) => [f, read(f)]);
  sources.push(['frontend/test/network_hub_d679.test.mjs', read('frontend/test/network_hub_d679.test.mjs')]);
  for (const [f, src] of sources) {
    for (const name of SAMPLES) assert.ok(!src.includes(name), `${f} names a canvas sample: ${name}`);
  }
  // The canvas's figures and its sample arrays, anywhere.
  for (const f of [FILES.hub, FILES.articles, FILES.directory, FILES.lib]) {
    const src = code(read(f));
    for (const literal of [/\b412\b/, /\b147\b/, /'86'/, /'23'/, /ALL_MEM|ALL_ART|dirStats\s*=|articleFilters\s*=|dirFilters\s*=/]) {
      assert.doesNotMatch(src, literal, `${f}: the canvas sample ${literal} must not ship`);
    }
  }
  // The canvas's article categories are examples; the pills are the live taxonomy.
  for (const f of [FILES.articles, FILES.hub, FILES.lib]) {
    for (const literal of [/'Underwriting'/, /'Cohort notes'/, /'Formation'/, /'Fund'/]) {
      assert.doesNotMatch(code(read(f)), literal, `${f}: the canvas category ${literal} must not ship`);
    }
  }
  // The canvas's directory filters have no live type behind them.
  for (const f of [FILES.directory, FILES.hub, FILES.lib]) {
    for (const literal of [/'Partners'/, /'LPs'/, /'Founders'/, /'Operators'/]) {
      assert.doesNotMatch(code(read(f)), literal, `${f}: the canvas filter ${literal} must not ship`);
    }
  }
});

test('the hub and the directory draw no figures row and read no stats (D7011)', () => {
  for (const f of [FILES.hub, FILES.directory, FILES.lib]) {
    assert.doesNotMatch(code(read(f)), /public\/stats|dirFigures|useSiteStats/, `${f} reads no figures`);
  }
  const html = render(React.createElement(hub.ResourcesBody, { stats: { countries: 14, members_verified: 1200 }, members: [], events: [], articles: [], sectors: [], circles: [], jobs: [] }));
  assert.doesNotMatch(html, /Countries|1,200|\b14\b/, 'a count handed to the hub is not drawn');
});

test('the article pills are the live sector taxonomy', () => {
  assert.deepEqual(lib.articleFilterOptions(null), [{ value: '', label: 'All' }]);
  assert.deepEqual(lib.articleFilterOptions([{ key: 'ai', label: 'AI / Machine learning' }, { key: 'frontier_sw' }, {}]), [
    { value: '', label: 'All' }, { value: 'ai', label: 'AI / Machine learning' }, { value: 'frontier_sw', label: 'frontier sw' },
  ]);
  const src = code(read(FILES.articles));
  assert.match(src, /api\.sectors\(\)/, 'the pills read GET /api/articles/sectors');
  assert.match(src, /articleFilterOptions\(sectors\)/);
  assert.match(src, /<FilterPills options=\{pills\} value=\{sector\} onChange=\{setSector\}/, 'a pill filters the list by sector');
  assert.match(src, /sector: sector \|\| undefined/, 'the chosen sector goes to the list read');

  // Before the taxonomy answers there is one pill, All — never a typed category.
  const html = render(React.createElement(arts.default), '/articles');
  const pills = html.slice(html.indexOf('aria-label="Article categories"'));
  assert.equal(count(pills.slice(0, pills.indexOf('</div>')), '<button'), 1);

  // The page keeps its own behaviour: search, the author filter, the featured strip, pagination.
  for (const keep of [/placeholder="Search articles…"/, /ROLE_FILTERS\.map/, /featured: 1/, /Page \{page \+ 1\} of \{totalPages\}/, /<ArticleListStatus state=\{listState\}/]) {
    assert.match(src, keep);
  }
  // D8791: the empty-publication sentence lives in the list-state module, kept for a genuinely empty read;
  // D8791-p2 Q1 A (owner, 2026-12-04) gives it the reader copy.
  assert.match(read('frontend/src/lib/articleListState.js'), /No articles are published yet\./);
});

test('an article card: category, date and read time, title, excerpt, author link, Read →', () => {
  const html = render(React.createElement(arts.ArticleCard, {
    a: { id: 9, slug: 'card-slug', title: 'Card title', excerpt: 'Card excerpt.', subtitle: 'Not this', author: 'Card Author', author_user_id: 77, read_minutes: 7, published_at: '2026-09-02T10:00:00Z' },
    category: 'Fintech',
  }));
  assert.match(html, /<span class="ax-chip">Fintech<\/span>/);
  assert.match(html, /Sep 2, 2026 · 7 min/);
  assert.match(html, /href="\/articles\/card-slug"[^>]*>Card title</);
  assert.match(html, /Card excerpt\./);
  assert.ok(!html.includes('Not this'), 'the excerpt wins over the subtitle');
  assert.match(html, />CA</, 'the author\'s initials');
  assert.match(html, /href="\/authors\/77"[^>]*>Card Author</, 'the author links to their profile');
  assert.match(html, /Read →/);
});

test('the directory pills are the specializations the live rows carry, and a card is name, company, specialization', () => {
  const src = code(read(FILES.directory));
  assert.match(src, /api\.publicListPartners\(query \? \{ q: query \} : \{\}\)/, 'the rows are the public directory read, and search is its only filter');
  assert.match(src, /specializationOptions\(partners\)/);
  assert.match(src, /specializationOf\(p\) === pill/, 'a pill filters the rows by specialization');
  assert.match(src, /onEnter=\{\(\) => load\(q\.trim\(\)\)\}/, 'Enter searches at once');
  // D10479 (#10479): no category, capacity, pricing or rate filter; the directory read records none of them.
  assert.doesNotMatch(src, /CATEGORIES\.map|CAPACITY\.map|PRICING\.map|rate_max/);
  // D5513 (#5513): no KYB-verified filter is offered; the directory read records no KYB status.
  assert.doesNotMatch(src, /KYB-verified partners only/);

  const row = render(React.createElement('ul', null, React.createElement(dir.PartnerCard, {
    p: { slug: 'acme-legal', name: 'Acme Legal', company: 'Acme', headline: 'Formation counsel', categories: ['compliance'], kyb_verified: true, featured: true },
  })));
  assert.match(row, /<li><a class="ax-nl-card" href="\/partners\/acme-legal"[^>]*><b>Acme Legal<\/b><span class="ax-nl-mu">Acme<\/span><span class="ax-nl-card-s">Formation counsel<\/span><\/a><\/li>/,
    'the card is the three facts and the link, with no chip, badge or initials');
  const plain = render(React.createElement('ul', null, React.createElement(dir.PartnerCard, { p: { slug: 'x', name: 'X Co', company: ' ' } })));
  assert.equal(count(words(plain), 'Not recorded'), 2, 'a blank company and a blank specialization each say so');
});

test('the Network sub-nav renders first on each page', () => {
  for (const [Page, at, h1] of [[hub.default, '/resources', 'Resources'], [arts.default, '/articles', 'Articles'], [dir.default, '/directory', 'Directory']]) {
    const html = render(React.createElement(Page), at);
    const main = html.slice(html.indexOf('<main'));
    assert.equal(count(html, '<nav class="ax-subnav" aria-label="Network">'), 1, `${at} draws the sub-nav once`);
    assert.ok(main.indexOf('class="ax-subnav"') > -1 && main.indexOf('class="ax-subnav"') < main.indexOf('<h1'), `${at}: the sub-nav sits above the page's heading`);
    assert.match(main, new RegExp(`<h1[^>]*>${h1}</h1>`));
  }
  for (const f of [FILES.hub, FILES.articles, FILES.directory]) {
    assert.match(read(f), /import NetworkSubNav from '[./]+\/components\/site\/NetworkSubNav'/, `${f} uses the site's sub-nav`);
    assert.match(read(f), /<SitePage title=/, `${f} renders in the site frame`);
  }
});
