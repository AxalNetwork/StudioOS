/**
 * #7013 (D7013) — /about and /team built to boards WEB-01, WEB-02, WEB-04,
 * WEB-06, WEB-07 and WEB-08 of the Public Site Firm, Team and Contact canvas
 * (D6982).
 *
 * This pins the issue's acceptance:
 *   - /team shows the member cards before any essay text; each member is the
 *     record's own (name, title, short biography, LinkedIn), a blank field
 *     reads "<Field>: Not recorded", and a failed read reads "Unavailable"
 *     with Try again while the rest of the page shows;
 *   - with no published member the member section is absent;
 *   - /about offers a software route and an investing route on its first
 *     screen, and the investing link carries topic=invest;
 *   - the two "not recorded" sentences and the typed biography are gone;
 *   - the firm card's legal names are `lib/legalNotice.js`'s exactly;
 *   - the essay shows its first paragraph and opens the rest with Read more.
 *
 * Run with:
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/firm_team_7013.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import React, { act } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { register } from 'node:module';
import { installDocument } from './_contracts_dom.mjs';

// TeamPage reads `import.meta.env` at load; this hook gives it one (as public_a11y_9196).
register(new URL('./_airailRender-hook.mjs', import.meta.url));

const { default: TeamPage } = await import('../src/pages/TeamPage.jsx');
const { default: FirmPage } = await import('../src/pages/site/FirmPage.jsx');
const site = await import('../src/lib/siteFirm.js');
const { OPERATOR, IP_OWNER } = await import('../src/lib/legalNotice.js');

const h = React.createElement;
const read = (p) => readFileSync(resolve(process.cwd(), p), 'utf8');
const code = (src) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
const TEAM_SRC = read('frontend/src/pages/TeamPage.jsx');
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const tag = (n) => String(n.tagName || '').toUpperCase();
// React writes a lone string child to textContent, so an element with no child nodes is read there.
const textOf = (n) => (!n ? '' : n.childNodes?.length ? n.childNodes.map(textOf).join('') : n.textContent || '');
const walk = (n) => [n, ...(n.childNodes || []).flatMap(walk)];

async function mountTeam(handle) {
  const restore = installDocument();
  const meta = { getAttribute: () => '', setAttribute() {}, remove() {} };
  document.head = { querySelector: () => meta, appendChild() {} };
  document.getElementById = () => null;
  const classes = new Set();
  document.documentElement = { dataset: {}, classList: { contains: (c) => classes.has(c), add: (c) => classes.add(c), remove: (c) => classes.delete(c) } };
  const previous = { fetch: globalThis.fetch, matchMedia: globalThis.matchMedia };
  const calls = [];
  globalThis.fetch = async (u) => {
    const path = new URL(String(u), 'http://x').pathname;
    if (/\/public\/team$/.test(path)) { calls.push(path); return handle(calls.length); }
    return json({}, 404);
  };
  globalThis.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  if (globalThis.window) { window.matchMedia = globalThis.matchMedia; window.innerWidth = 1440; }
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => { root.render(h(MemoryRouter, { initialEntries: ['/team'] }, h(TeamPage))); });
  const flush = () => act(async () => { for (let i = 0; i < 12; i += 1) await new Promise((r) => setImmediate(r)); });
  await flush();
  const props = (n) => Object.entries(n).find(([k]) => k.startsWith('__reactProps$'))?.[1] || {};
  const main = () => walk(container).find((n) => tag(n) === 'MAIN');
  return {
    flush, props, calls,
    text: () => textOf(main()).replace(/\s+/g, ' '),
    nodes: () => walk(main()),
    byClass: (c) => walk(main()).filter((n) => String(props(n).className || '').split(' ').includes(c)),
    async close() {
      await act(async () => root.unmount());
      globalThis.fetch = previous.fetch; globalThis.matchMedia = previous.matchMedia;
      restore();
    },
  };
}

const ADA = { slug: 'ada', name: 'Ada Lovelace', title: 'Partner', short_bio: 'Wrote the first program.', photo_url: null, socials: { linkedin: 'https://www.linkedin.com/in/ada/' } };
const BLANK = { slug: 'blank', name: 'Grace Hopper', title: '', short_bio: '  ', photo_url: null, socials: { linkedin: null } };

/* ------------------------------------------------------------------ TEAM -- */

test('/team: every published member is drawn from the record, before any essay text', async () => {
  const v = await mountTeam(() => json({ members: [ADA, BLANK] }));
  try {
    const cards = v.nodes().filter((n) => v.props(n)['data-testid'] === 'team-member');
    assert.equal(cards.length, 2, 'both members are drawn, not only the first');
    const text = v.text();
    assert.ok(text.indexOf('Ada Lovelace') > -1 && text.indexOf('Ada Lovelace') < text.indexOf(site.TEAM_ESSAY[0]), 'the members come before the essay');
    assert.ok(text.indexOf('Grace Hopper') < text.indexOf('The firm'), 'the members come before the firm card');
    assert.match(text, /Ada Lovelace\s*Partner\s*Wrote the first program\./, 'the record\'s own title and biography');
    assert.doesNotMatch(text, /Managing Partner/, 'no title is typed in for the record');
    const li = v.nodes().find((n) => tag(n) === 'A' && v.props(n).href === ADA.socials.linkedin);
    assert.ok(li, 'the record\'s own LinkedIn address is linked');
    assert.equal(v.props(li).target, '_blank');
    assert.match(v.props(li).rel, /noopener/);
  } finally { await v.close(); }
});

test('/team: a published row with no name draws no card, and the named members still show', async () => {
  const NAMELESS = { slug: 'ghost', name: '   ', title: 'Ghost Title', short_bio: 'Ghost biography.', photo_url: null, socials: { linkedin: null } };
  const v = await mountTeam(() => json({ members: [NAMELESS, ADA] }));
  try {
    const cards = v.nodes().filter((n) => v.props(n)['data-testid'] === 'team-member');
    assert.equal(cards.length, 1, 'only the named member is drawn');
    assert.match(v.text(), /Ada Lovelace/);
    assert.doesNotMatch(v.text(), /Ghost Title|Ghost biography/, 'nothing of the nameless row shows');
  } finally { await v.close(); }
  assert.equal(site.teamMember(NAMELESS).name, null, 'a blank name is null, which the page filters out');
  assert.equal(site.teamMember({ name: 'A' }).key, 'A', 'with no slug the key is the name');
});

test('/team: a blank title, biography or LinkedIn reads Not recorded, never empty', async () => {
  const v = await mountTeam(() => json({ members: [BLANK] }));
  try {
    const text = v.text();
    assert.match(text, /Title: Not recorded/);
    assert.match(text, /Biography: Not recorded/);
    assert.match(text, /LinkedIn: Not recorded/);
    const links = v.nodes().filter((n) => tag(n) === 'A');
    assert.ok(links.every((n) => {
      const host = new URL(v.props(n).href || '', 'https://example.test').hostname;
      return host !== 'linkedin.com' && !host.endsWith('.linkedin.com');
    }), 'no LinkedIn link is guessed');
  } finally { await v.close(); }
});

test('/team: a failed read says Unavailable with Try again, the rest of the page shows, and Try again reads again', async () => {
  const v = await mountTeam((n) => (n === 1 ? json({ error: 'down' }, 503) : json({ members: [ADA] })));
  try {
    const text = v.text();
    assert.match(text, /Unavailable/);
    assert.ok(text.includes(site.TEAM_UNAVAILABLE));
    assert.equal(v.nodes().filter((n) => v.props(n)['data-testid'] === 'team-member').length, 0, 'no member card on a failed read');
    assert.match(text, new RegExp(`${OPERATOR} operates the platform\\.`), 'the firm card still shows');
    assert.match(text, /Why we invest early/, 'the essay still shows');
    assert.match(text, /Contact the team →/, 'the closing action still shows');
    const retry = v.nodes().find((n) => tag(n) === 'BUTTON' && /Try again/.test(textOf(n)));
    assert.ok(retry, 'Try again is offered');
    await act(async () => { v.props(retry).onClick(); });
    await v.flush();
    assert.equal(v.calls.length, 2, 'Try again reads the team again');
    assert.match(v.text(), /Ada Lovelace/);
    assert.doesNotMatch(v.text(), /Unavailable/);
  } finally { await v.close(); }
});

test('/team: a body that is not a member list is a failed read, not an empty team', async () => {
  const v = await mountTeam(() => json({ error: 'nope' }));
  try {
    assert.match(v.text(), /Unavailable/);
  } finally { await v.close(); }
});

test('/team: with no published member the section is absent and the page opens on the firm card', async () => {
  const v = await mountTeam(() => json({ members: [] }));
  try {
    const text = v.text();
    assert.doesNotMatch(text, /Unavailable/);
    assert.equal(v.nodes().filter((n) => v.props(n)['aria-label'] === 'Team members').length, 0, 'no member section');
    assert.ok(text.indexOf('The people behind Axal VC.') < text.indexOf('The firm'));
  } finally { await v.close(); }
});

test('/team: while reading, a skeleton in the cards\' shape is busy, and no member or Unavailable shows', () => {
  const html = renderToStaticMarkup(h(MemoryRouter, { initialEntries: ['/team'] }, h(TeamPage)));
  assert.match(html, /<ul class="fx-mems" aria-busy="true"/);
  assert.equal((html.match(/class="ax-card fx-mem"/g) || []).length, 3);
  assert.doesNotMatch(html, /Unavailable|Not recorded/);
});

test('/team: the essay shows its first paragraph; Read more opens the rest', async () => {
  const v = await mountTeam(() => json({ members: [ADA] }));
  try {
    const btn = v.nodes().find((n) => tag(n) === 'BUTTON' && v.props(n)['aria-controls'] === 'fx-es-rest');
    assert.ok(btn, 'Read more is a button that names what it opens');
    assert.equal(v.props(btn)['aria-expanded'], false);
    const rest = v.nodes().find((n) => v.props(n).id === 'fx-es-rest');
    assert.equal(v.props(rest).hidden, true, 'the rest is collapsed');
    assert.match(v.text(), new RegExp(site.TEAM_ESSAY[0].slice(0, 40)));
    await act(async () => { v.props(btn).onClick(); });
    const open = v.nodes().find((n) => v.props(n).id === 'fx-es-rest');
    assert.equal(v.props(open).hidden, false, 'Read more opens it');
    assert.equal(v.props(v.nodes().find((n) => v.props(n)['aria-controls'] === 'fx-es-rest'))['aria-expanded'], true);
  } finally { await v.close(); }
});

test('/team: the firm card names the two companies exactly as the legal notice does', () => {
  const html = renderToStaticMarkup(h(MemoryRouter, { initialEntries: ['/team'] }, h(TeamPage)));
  assert.ok(html.includes(`${OPERATOR} operates the platform. ${IP_OWNER} owns the brand and platform IP.`));
  assert.equal(OPERATOR, 'Axal VC Management LLC');
  assert.equal(IP_OWNER, 'Axal VC Holdings LLC');
  assert.match(code(TEAM_SRC), /import \{ IP_OWNER, OPERATOR \} from '\.\.\/lib\/legalNotice'/, 'the names are read, not typed');
});

test('/team: the internal sentences, the typed biography and the hard-coded profile are gone', () => {
  const src = code(TEAM_SRC) + code(read('frontend/src/lib/siteFirm.js'));
  for (const gone of [/Allocation weights for these themes are not recorded/, /Public Fund I terms are not recorded here/, /Over the past two decades/, /'Managing Partner'/]) {
    assert.doesNotMatch(src, gone, `${gone} is gone`);
  }
  for (const [address] of src.matchAll(/https?:\/\/[^\s"'<>]+/g)) {
    const url = URL.parse(address);
    if (url && (url.hostname === 'linkedin.com' || url.hostname.endsWith('.linkedin.com'))) {
      assert.notEqual(url.pathname.toLowerCase().split('/').slice(1, 3).join('/'), 'in/guillaumelauzier', 'the hard-coded profile is gone');
    }
  }
  assert.match(code(TEAM_SRC), /<SitePage title="Team">/, 'the page is on SitePage, with the Brief block');
});

test('/team: Contact the team opens General', () => {
  const html = renderToStaticMarkup(h(MemoryRouter, { initialEntries: ['/team'] }, h(TeamPage)));
  assert.match(html, /<a[^>]*href="\/contact\?topic=general"[^>]*>Contact the team →<\/a>/);
});

test('teamMember keeps only an https LinkedIn address and trims blanks to null', () => {
  assert.equal(site.teamMember({ name: 'A', socials: { linkedin: 'javascript:alert(1)' } }).linkedin, null);
  assert.equal(site.teamMember({ name: 'A', socials: { linkedin: 'http://linkedin.com/in/a' } }).linkedin, null);
  assert.equal(site.teamMember({ name: 'A', socials: { linkedin: 'https://linkedin.com/in/a' } }).linkedin, 'https://linkedin.com/in/a');
  assert.deepEqual(site.teamMember({ name: ' A ', title: ' ', short_bio: '' }), { key: 'A', name: 'A', title: null, bio: null, photo: null, linkedin: null });
});

/* ------------------------------------------------------------------ FIRM -- */

test('/about: the first screen offers the software and investing routes; investing opens Investing / LP', () => {
  const html = renderToStaticMarkup(h(MemoryRouter, { initialEntries: ['/about'] }, h(FirmPage)));
  const hero = html.slice(html.indexOf('id="fx-firm-h"'), html.indexOf('id="fx-mission"'));
  assert.match(hero, /<a[^>]*href="\/platform"[^>]*>.*Looking for the software\?.*See StudioOS →/);
  assert.match(hero, /<a[^>]*href="\/contact\?topic=invest"[^>]*>.*Investing or LP enquiries.*Contact the firm →/);
  assert.equal(site.FIRM_ROUTES.length, 2);
});

test('/about: Axal VC is a venture firm, and StudioOS is named in the hero', () => {
  const html = renderToStaticMarkup(h(MemoryRouter, { initialEntries: ['/about'] }, h(FirmPage)));
  assert.match(site.FIRM_HERO.title, /venture firm/);
  assert.doesNotMatch(html, /venture studio/i, 'owner decision C1 (#6976): firm, not studio');
  assert.match(html, /builds StudioOS for founders/);
});
