/**
 * #8817 (D8817, part 3b of #2403) — a Grow module's "From X" part on Distribution and Revenue and traction
 * (`GrowFromX.jsx`, its words in `growFromX.js`), from the read's `parts.from_x` (D8815), built to boards X1, X2,
 * X4 and X5 (D8816). Every figure here is synthetic.
 *
 * This holds:
 *   - the five states of the read, on both modules, each drawn as its own block;
 *   - a figure X did not give is Not recorded with its reason, never 0; a recorded 0 stays 0;
 *   - Revenue and traction says the audience is never revenue, and lists no post and no post count;
 *   - Sync and Delete only when the read allows them; Try again and each action re-read with the page left standing;
 *   - Delete asks first, starts on Cancel, and a failed delete says the row stays;
 *   - each refusal of a sync keeps the Worker's sentence, with the one link that helps;
 *   - the calls go to the Worker's mounted routes, and both modules mount the part after From Facebook.
 *
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/grow_from_x_8817.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { installDocument } from './_contracts_dom.mjs';
import { cycleRouteText } from './_cycleBands.mjs';
import { ACCOUNT, DIST, REV, X_POST_ID } from './_fromXFixture.mjs';
import GrowFromX from '../src/pages/cycles/GrowFromX.jsx';
import { fromX, postHref, syncFailure, syncResult, xView } from '../src/pages/cycles/growFromX.js';
import { cyclesWrite } from '../src/lib/api/cycles.js';
import { makeCycleWrites } from '../src/lib/api/cycleWrites.js';

const h = React.createElement;
const SLUGS = [['distribution', DIST], ['revenue-and-traction', REV]];
const draw = (slug, part, extra = {}) => renderToStaticMarkup(h(GrowFromX, { slug, part, projectId: 101, reload() {}, ...extra }));
const strip = (html) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
const at = (html, id, end = '</tr>') => strip(html.slice(html.indexOf(`data-testid="${id}"`), html.indexOf(end, html.indexOf(`data-testid="${id}"`)))).replace(/^[^>]*>/, '');

// ------------------------------------------------------------------ the words

test('words: the source line, the followers and their change, the link built from the post id alone', () => {
  assert.equal(fromX('2026-12-14 08:00:00'), 'From X, as of 2026-12-14');
  assert.equal(fromX(null), null);
  assert.equal(postHref(X_POST_ID), `https://x.com/i/web/status/${X_POST_ID}`);
  for (const bad of [null, '', 'abc', '1/../../evil', 'javascript:alert(1)', '1'.repeat(26)]) assert.equal(postHref(bad), null, String(bad));
  const change = (delta) => xView({ ...DIST, figures: [{ key: 'followers', count: 4210, period: '2026-12-14', change: { since: '2026-12-07', delta } }] }, 'distribution').followers.change;
  assert.deepEqual([change(38), change(-6), change(0)], ['+38 since 2026-12-07', '−6 since 2026-12-07', 'No change since 2026-12-07']);
  const v = xView(DIST, 'distribution');
  assert.deepEqual(v.months.map((m) => [m.label, m.toDate]), [['Dec 2026', true], ['Nov 2026', false], ['Oct 2026', false], ['Sep 2026', false]], 'to date is the month of the latest sync');
  assert.equal(xView(undefined, 'distribution').empty, true);
  assert.equal(xView({ state: 'something else' }, 'distribution').empty, true);
});

test('a sync says what it did and the reads it used; a refusal keeps the Worker’s sentence and its one link', () => {
  assert.deepEqual(syncResult({ counts: { snapshots: 1, posts: 12, kept_deleted: 2, partial: false }, reads: { used: 640, left: 360, cap: 1000 } }),
    { partial: false, sentence: 'Synced: 1 snapshot, 12 posts, 2 kept deleted', why: null, reads: 'X reads this month: 640 of 1,000' });
  const cut = syncResult({ counts: { snapshots: 0, posts: 1, kept_deleted: 0, partial: true, capped: true } });
  assert.deepEqual([cut.partial, cut.sentence, cut.reads], [true, 'Synced: 0 snapshots, 1 post', null]);
  assert.match(cut.why, /ran out before the end\. Sync again next month/);
  assert.match(syncResult({ counts: { partial: true } }).why, /Sync again to finish/);
  const f = (code) => { const r = syncFailure({ code, message: `Said for ${code}` }); return [r.sentence, r.tone, r.link?.label ?? null]; };
  assert.deepEqual(f('rate_limited'), ['Said for rate_limited', 'wait', null]);
  assert.deepEqual(f('x_busy'), ['Said for x_busy', 'wait', null]);
  assert.deepEqual(f('x_monthly_cap_reached'), ['Said for x_monthly_cap_reached', 'wait', null]);
  assert.deepEqual(f('sign_in_again'), ['Said for sign_in_again', 'refused', 'Reconnect X']);
  assert.deepEqual(f('x_not_connected'), ['Said for x_not_connected', 'refused', 'Connect X']);
  assert.deepEqual(f('company_not_enabled'), ['Said for company_not_enabled', 'refused', 'Open the X connector page']);
  assert.deepEqual(f('venture_served'), ['Said for venture_served', 'refused', null]);
  assert.equal(syncFailure(null).sentence, 'X could not be read. Nothing changed; try again.');
});

// ------------------------------------------------------------------ the five states, both modules

test('ok · Distribution: followers, months and posts, each with its source; five posts first', () => {
  const html = draw('distribution', DIST);
  const t = strip(html);
  assert.match(html, /<section id="from-x"/);
  assert.match(t, /Fixture Member’s X serves this venture · ✓ Connected/);
  assert.match(t, /From X, as of 2026-12-14/);
  assert.match(t, /Followers at the latest sync 4,210 \+38 since 2026-12-07/);
  assert.match(at(html, 'x-month-2026-12'), /Dec 2026 · to date 4,210 · sync 2026-12-14 6 18,400 512/);
  assert.match(t, /5 of 7 shown · no post text is stored/);
  assert.match(html, new RegExp(`href="https://x\\.com/i/web/status/${X_POST_ID}"[^>]*rel="noopener noreferrer"`));
  assert.match(t, /Computed: likes \+ reposts \+ replies \+ quotes \+ bookmarks\./);
  assert.match(t, /An impression is not a visit to your site\./);
  assert.match(html, /data-testid="x-show-all"[^>]*>Show all 7</);
  assert.doesNotMatch(html, /x-post-46"|x-post-47"/, 'the sixth and seventh wait for Show all');
  assert.doesNotMatch(t, /never as revenue/);
});

test('ok · Revenue and traction: beside revenue, never as it; no posts, no post count, one Delete', () => {
  const html = draw('revenue-and-traction', REV);
  const t = strip(html);
  assert.match(t, /From X · audience/);
  assert.match(t, /Your X audience, shown beside revenue and never as revenue\. ∅ Not counted in MRR, KPIs or the ledger\./);
  assert.match(t, /Followers now 4,210/);
  assert.doesNotMatch(t, /Posts that month|Your posts/);
  assert.doesNotMatch(html, /x-posts"|x-delete-post/);
  assert.equal(html.match(/data-testid="x-delete-/g).length, 1, 'only the followers snapshot can be deleted');
  assert.match(t, /There is no total that mixes X with revenue\./);
  assert.doesNotMatch(t, /[$€£]/, 'no money figure');
  // Posts that came with the read are still not drawn on this module.
  assert.deepEqual(xView({ ...REV, posts: DIST.posts }, 'revenue-and-traction').posts, []);
});

test('a figure X did not give is Not recorded with its reason, never 0; a recorded 0 stays 0', () => {
  const html = draw('distribution', DIST);
  assert.match(at(html, 'x-month-2026-10'), /Not recorded no X snapshot this month 9 22,050 640/);
  assert.equal(at(html, 'x-month-2026-09').match(/Not recorded/g).length, 3, 'no post landed: posts, impressions and engagement');
  assert.match(at(html, 'x-month-note-2026-11'), /2 posts had no engagement from X; the total leaves them out/);
  assert.match(at(html, 'x-post-43'), /2026-12-05 .*Not recorded X gave no figure for this post/);
  assert.doesNotMatch(at(html, 'x-post-43').replace(/2026-12-\d\d/g, ''), /\b0\b/);
  const partly = at(html, 'x-post-44');
  assert.match(partly, /2,870 40 5 Not recorded 0 6 Not recorded/, 'replies and the engagement are missing; the recorded 0 quotes stay 0');
  assert.match(at(html, 'x-post-note-44'), /X did not give every part of this post’s engagement/);
  const none = strip(draw('distribution', { ...DIST, figures: [{ key: 'followers', count: null, period: null, change: null, reason: 'Not recorded: X gave no follower count' }] }));
  assert.match(none, /Followers at the latest sync Not recorded X gave no follower count/);
  assert.match(strip(draw('distribution', { ...DIST, posts: [] })), /No post of yours has landed yet/);
});

test('not_linked, not_recorded, team_only and unreadable are each their own block, on both modules', () => {
  for (const [slug] of SLUGS) {
    const linkless = { ...ACCOUNT, link: null };
    const nl = draw(slug, { state: 'not_linked', reason: 'Not recorded: no X account serves this venture yet.', connect_href: 'https://evil.example/', ...linkless });
    assert.match(nl, /data-testid="x-not-linked"/, slug);
    assert.match(nl, /href="\/account\/connectors\/x"[^>]*>Connect X</);
    assert.doesNotMatch(nl, /evil\.example/);
    assert.match(nl, /data-testid="x-sync"/, 'the first sync links a connected account');
    const reader = draw(slug, { state: 'not_linked', reason: 'r', ...linkless, can_sync: false, can_delete: false });
    assert.doesNotMatch(reader, /x-connect|x-sync"/, 'a reader is offered neither');

    const nr = draw(slug, { state: 'not_recorded', reason: 'Not recorded: X has not been synced for this venture yet.', ...ACCOUNT });
    assert.match(strip(nr), /Not recorded: X has not been synced for this venture yet\./);
    assert.match(nr, /data-testid="x-sync"/);

    // Whatever came with it, nothing but the sentence.
    const to = draw(slug, { ...DIST, state: 'team_only', reason: 'From the founder’s X: only the venture’s team sees these figures.' });
    assert.match(strip(to), /Team only From the founder’s X: only the venture’s team sees these figures\./);
    assert.doesNotMatch(to, /<button|4,210|Fixture Member|<table|<a /, `${slug}: no figure, name or control`);

    const un = draw(slug, { ...DIST, state: 'unreadable', reason: 'Unreadable: the X figures could not be read' });
    assert.match(strip(un), /Unreadable: the X figures could not be read\. The rest of this page still shows\. Try again/);
    assert.doesNotMatch(un, /x-sync"|x-delete-|4,210/, `${slug}: nothing to act on`);

    for (const html of [nl, nr, to, un]) assert.doesNotMatch(strip(html), /\b0\b/, `${slug}: never 0`);
    assert.equal(draw(slug, undefined), '');
    assert.match(strip(draw(slug, undefined, { loading: true })), /Loading X figures…/);
  }
});

test('who may act is the read’s to say: can_sync false hides Sync, can_delete false hides Delete', () => {
  for (const [slug, part] of SLUGS) {
    assert.match(draw(slug, part), /data-testid="x-sync"/);
    const noSync = draw(slug, { ...part, can_sync: false });
    assert.doesNotMatch(noSync, /x-sync"/, slug);
    assert.match(noSync, /x-delete-followers/);
    const noDelete = draw(slug, { ...part, can_delete: false });
    assert.doesNotMatch(noDelete, /x-delete-/, slug);
    assert.match(noDelete, /x-sync"/);
    const { can_sync: _s, can_delete: _d, ...unsaid } = part;
    const reads = draw(slug, unsaid);
    assert.doesNotMatch(reads, /x-sync"|x-delete-/, `${slug}: a read that does not say so offers nothing`);
    assert.match(reads, /data-testid="x-reader"/);
    assert.match(strip(reads), /4,210/);
    assert.doesNotMatch(draw(slug, part, { projectId: undefined }), /x-sync"|x-delete-/, 'no venture, no write');
  }
});

test('partly synced and no longer connected each say so, with the figures kept', () => {
  const p = draw('distribution', { ...DIST, link: { ...DIST.link, partly_synced: true } });
  assert.match(strip(p), /Partly synced The last sync stopped before the end\. Sync again to finish\./);
  assert.match(p, />Sync from X again</);
  const d = strip(draw('distribution', { ...DIST, link: { ...DIST.link, connected: false } }));
  assert.match(d, /no longer connected\. The figures below are the last ones read\./);
  assert.doesNotMatch(d, /✓ Connected/);
  assert.match(d, /4,210/);
});

// ------------------------------------------------------------------ mounted

async function mount(slug, part) {
  const restore = installDocument('', { focus: true });
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  const reloads = [];
  await act(async () => { root.render(h(GrowFromX, { slug, part, projectId: 101, reload: (o) => reloads.push(o) })); });
  const walk = (n) => [n, ...(n.childNodes || []).flatMap(walk)];
  const props = (n) => Object.entries(n).find(([k]) => k.startsWith('__reactProps$'))?.[1] || {};
  const by = (id) => walk(container).find((n) => props(n)['data-testid'] === id);
  const click = (id) => act(async () => { props(by(id)).onClick(); for (let i = 0; i < 5; i += 1) await Promise.resolve(); });
  const text = (n) => (!n ? '' : n.nodeType === 3 ? n.textContent || '' : n.childNodes?.length ? n.childNodes.map(text).join('') : n.textContent || '');
  return { by, click, text, reloads, async unmount() { await act(async () => root.unmount()); restore(); } };
}

test('Sync, Show all and Delete: one call each, and every re-read leaves the page standing', async () => {
  const saved = { ...cyclesWrite.grow };
  const calls = [];
  let refuse = true;
  cyclesWrite.grow.syncX = async (project) => { calls.push(['sync', project]); return { ok: true, counts: { snapshots: 1, posts: 12, kept_deleted: 0, partial: false }, reads: { used: 640, cap: 1000 } }; };
  cyclesWrite.grow.deleteXFact = async (project, id, kind) => { calls.push(['delete', project, id, kind]); if (refuse) throw new Error('no'); return { ok: true, id }; };
  const d = await mount('distribution', DIST);
  try {
    await d.click('x-sync');
    assert.match(d.text(d.by('x-synced')), /Synced: 1 snapshot, 12 posts.*X reads this month: 640 of 1,000/);
    await d.click('x-show-all');
    assert.ok(Boolean(d.by('x-post-47')), 'all seven');
    assert.match(d.text(d.by('x-posts-shown')), /7 of 7 shown/);

    await d.click('x-delete-post-43');
    assert.match(d.text(d.by('x-delete-dialog')), /Delete the post of 2026-12-05\?It stays deleted through later syncs\./);
    assert.ok(document.activeElement === d.by('x-delete-cancel'), 'focus starts on Cancel');
    await d.click('x-delete-cancel');
    assert.ok(!d.by('x-delete-dialog'));
    assert.equal(calls.length, 1, 'Cancel deletes nothing');

    await d.click('x-delete-post-43');
    await d.click('x-delete-confirm');
    assert.equal(d.text(d.by('x-delete-failed')), 'Not deleted. The row stays.');
    assert.equal(d.text(d.by('x-delete-confirm')), 'Try again');
    assert.equal(d.reloads.length, 1, 'a failed delete re-reads nothing');
    refuse = false;
    await d.click('x-delete-confirm');
    assert.ok(!d.by('x-delete-dialog'));
    assert.match(d.text(d.by('x-deleted')), /post of 2026-12-05 are deleted\. It stays deleted through later syncs\./);
    await d.click('x-delete-followers');
    await d.click('x-delete-confirm');
    assert.deepEqual(calls, [['sync', 101], ['delete', 101, 43, 'post'], ['delete', 101, 43, 'post'], ['delete', 101, 77, 'audience']]);
    assert.deepEqual(d.reloads, [{ keepParts: true }, { keepParts: true }, { keepParts: true }]);
  } finally { await d.unmount(); Object.assign(cyclesWrite.grow, saved); }
});

test('Try again re-reads with the page left standing; a refused sync keeps the figures and re-reads nothing', async () => {
  const un = await mount('revenue-and-traction', { state: 'unreadable', reason: 'Unreadable: the X figures could not be read' });
  try { await un.click('x-retry'); assert.deepEqual(un.reloads, [{ keepParts: true }]); } finally { await un.unmount(); }
  const saved = { ...cyclesWrite.grow };
  cyclesWrite.grow.syncX = async () => { const e = new Error('X asked you to sign in again.'); e.code = 'sign_in_again'; throw e; };
  const d = await mount('revenue-and-traction', REV);
  try {
    await d.click('x-sync');
    assert.match(d.text(d.by('x-sync-refused')), /X asked you to sign in again\..*Reconnect X.*stay as they were/);
    assert.match(d.text(d.by('x-followers')), /4,210/);
    assert.deepEqual(d.reloads, []);
  } finally { await d.unmount(); Object.assign(cyclesWrite.grow, saved); }
});

// ------------------------------------------------------------------ wiring

test('the calls go to the Worker’s mounted routes; both modules mount the part after From Facebook, no other does', async () => {
  const sent = [];
  const w = makeCycleWrites(async (path, init) => { sent.push([path, init?.method, init?.body ?? null]); return {}; });
  await w.grow.syncX(101);
  await w.grow.deleteXFact(101, 43, 'post');
  await w.grow.deleteXFact(101, 77, 'audience');
  assert.deepEqual(sent, [
    ['/cycles/grow/x/sync', 'POST', JSON.stringify({ project: 101 })],
    ['/cycles/grow/x/facts/43?project=101&kind=post', 'DELETE', null],
    ['/cycles/grow/x/facts/77?project=101&kind=audience', 'DELETE', null],
  ]);
  const worker = readFileSync(new URL('../../cloudflare-worker/src/routes/cycle_grow.ts', import.meta.url), 'utf8');
  for (const route of ["r.post('/x/sync'", "r.delete('/x/facts/:id'"]) assert.ok(worker.includes(route), route);
  const route = cycleRouteText();
  assert.match(route, /<GrowFromX slug=\{slug\} part=\{data\?\.parts\?\.from_x\}/);
  const f = route.indexOf("fromFacebook('revenue-and-traction', data, ctx)");
  assert.ok(f >= 0 && route.indexOf("fromX('revenue-and-traction', data, ctx)") > f, 'Revenue and traction: From X after From Facebook');
  assert.equal(route.match(/fromX\('/g).length, 1);
  // D6106 (#6106): Distribution's is on the Channels tab, after From Facebook there too.
  assert.match(readFileSync(new URL('../src/pages/cycles/distribution/ChannelSources.jsx', import.meta.url), 'utf8'), /'from_facebook', GrowFromFacebook\],\s*\['from-x', 'From X', 'from_x', GrowFromX\]/);
});
