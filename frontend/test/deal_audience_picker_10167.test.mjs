/**
 * D10167 (#10167, part of #5460) — the Audience tab adds invited investors from the server-paged investor picker and
 * saves them through the editor's existing versioned save (D5458-p4). Every name and id is invented.
 *
 *   U1 the audience diff: recipients compare in ascending order, so a pick that only reorders is no change, and a
 *      new pick is sent sorted; an audience never set and still unset is no change
 *   U2 picks made on page one stay picked after "Show more" and after another search; both reach `setValue`
 *   U3 a failed lookup says the investors could not be loaded, with Retry, and the picked investors stay named
 *   U4 no match is said as no match, never as unavailable
 *   U5 at 25 named investors no other can be ticked; a 422 shows the parser's code on the field
 *   U6 without an editor (or disabled) the section is read-only and says so; no picker is offered
 *   U7 in the editor: an invited audience with no one named shows readiness's recipients_missing before Submit; a
 *      pick is unsaved until the autosave sends `audience_manifest` through PATCH with the expected revision
 *   U8 part 2: saved recipients are named through the picker's `ids` lookup; one it no longer lists is marked and
 *      kept, with Remove, in the editor and read-only; a new unsaved pick is not marked
 *   U9 part 2: a failed lookup says the saved investors are unavailable, marks nobody, and Try again reads again
 *
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/deal_audience_picker_10167.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { act, createElement as h, useState } from 'react';
import { audienceValue, changesFrom } from '../src/pages/admin/deals/preparationModel.js';
import { AudienceSection, RECIPIENTS_MAX } from '../src/pages/admin/deals/ReleaseSections.jsx';
import PreparationEditor from '../src/pages/admin/deals/PreparationEditor.jsx';
import { mountContracts } from './_contracts_dom.mjs';
import { waitForAct } from './_waitUntil.mjs';

const UID = 'draft-audience-a';
const urlOf = (raw) => new URL(raw, 'https://example.test');
const IVY = { id: 20, name: 'Ivy Investor' }, IAN = { id: 21, name: 'Ian Investor' }, IDA = { id: 22, name: 'Ida Angel' };

async function mounted(element, fn, path = `/admin/deals/${UID}?section=audience`) {
  const page = await mountContracts(element, path);
  try { await page.flush(); await fn(page); } finally { await page.unmount(); }
}
const boxes = (page) => page.nodes().filter((n) => n.tagName === 'INPUT' && page.props(n)?.name === 'picker-investors');
const textOf = (node) => (!node ? '' : node.nodeType === 3 ? node.textContent || ''
  : node.childNodes?.length ? node.childNodes.map(textOf).join('') : node.textContent || '');
const boxFor = (page, text) => page.nodes().filter((n) => n.tagName === 'LABEL' && textOf(n).includes(text))
  .flatMap((l) => l.childNodes || []).find((n) => n.tagName === 'INPUT' && page.props(n)?.name === 'picker-investors');
async function settle(page) { for (let i = 0; i < 5; i += 1) await page.flush(); }
async function tick(page, text, checked = true) {
  const node = boxFor(page, text);
  assert.ok(node, `a checkbox for ${text}`);
  await act(async () => page.props(node).onChange({ target: { checked } }));
  await settle(page);
}
async function search(page, value, expect) {
  const node = page.nodes().find((n) => n.tagName === 'INPUT' && page.props(n)?.['data-testid'] === 'picker-investors-search');
  await act(async () => page.props(node).onChange({ target: { value } }));
  await waitForAct(() => expect.test(page.text()), { label: `the search for ${value}` });
}

/** An Audience section over its own form state, as the editor holds it; every `setValue` is recorded. */
function Host({ initial, writes }) {
  const [content, setContent] = useState({ audience_manifest: initial });
  return h(AudienceSection, { content, baseline: { audience_manifest: initial }, setValue: (k, v) => { writes.push([k, v]); setContent((c) => ({ ...c, [k]: v })); } });
}

test('U1 the audience diff ignores order and sends a sorted list', () => {
  const base = { audience_manifest: { audience: 'invited', recipients: [20, 21] } };
  assert.deepEqual(changesFrom({ audience_manifest: { audience: 'invited', recipients: [21, 20] } }, base), {});
  assert.deepEqual(changesFrom({ audience_manifest: { audience: 'invited', recipients: [22, 20, 21] } }, base),
    { audience_manifest: { audience: 'invited', recipients: [20, 21, 22] } });
  assert.deepEqual(changesFrom({}, {}), {});
  assert.deepEqual(changesFrom({ audience_manifest: { audience: 'invited', recipients: [] } }, {}), { audience_manifest: { audience: 'invited', recipients: [] } });
  assert.deepEqual(changesFrom({ audience_manifest: null }, base), { audience_manifest: null });
  assert.equal(audienceValue(undefined), null);
});

function investorRoutes(t, { fail = false } = {}) {
  const seen = [];
  t.mock.method(globalThis, 'fetch', async (raw) => {
    const url = urlOf(raw);
    assert.equal(url.pathname, '/api/admin/deals/pickers/investors');
    seen.push(url.search);
    if (fail) return Response.json({ error: 'picker_unavailable' }, { status: 503 });
    const ids = url.searchParams.get('ids');
    if (ids) return Response.json({ items: [IVY, IAN, IDA].filter((p) => ids.split(',').includes(String(p.id))), next_cursor: null });
    const q = url.searchParams.get('q');
    if (q === 'Nobody') return Response.json({ items: [], next_cursor: null });
    if (q === 'Ida') return Response.json({ items: [IDA], next_cursor: null });
    if (url.searchParams.get('cursor') === '20') return Response.json({ items: [IAN], next_cursor: null });
    return Response.json({ items: [IVY], next_cursor: '20' });
  });
  return seen;
}

test('U2 picks survive another page and another search, and each reaches setValue', async (t) => {
  const seen = investorRoutes(t);
  const writes = [];
  await mounted(h(Host, { initial: null, writes }), async (page) => {
    await page.click('+ Add invited investor');
    await settle(page);
    await tick(page, 'Ivy Investor');
    assert.deepEqual(writes.at(-1), ['audience_manifest', { audience: 'invited', recipients: [20] }], 'an audience is chosen with the first pick');
    await page.click('Show more investors');
    await settle(page);
    assert.ok(seen.some((s) => s.includes('cursor=20')), 'page two is read by cursor');
    assert.equal(page.props(boxFor(page, 'Ivy Investor')).checked, true, 'the page-one pick is still ticked');
    await tick(page, 'Ian Investor');
    await search(page, 'Ida', /Ida Angel/);
    await tick(page, 'Ida Angel');
    assert.deepEqual(writes.at(-1)[1].recipients, [20, 21, 22]);
    assert.match(page.text(), /Ivy Investor[\s\S]*Ian Investor[\s\S]*Ida Angel/);
    assert.match(page.text(), /3 invited/);
    assert.match(page.text(), /unsaved changes/);
  });
});

test('U3 a failed lookup is unavailable with Retry, and the named investors stay', async (t) => {
  investorRoutes(t, { fail: true });
  await mounted(h(AudienceSection, { content: { audience_manifest: { audience: 'invited', recipients: [20] } }, baseline: { audience_manifest: { audience: 'invited', recipients: [20] } }, setValue: () => {} }), async (page) => {
    await page.click('+ Add invited investor');
    await settle(page);
    assert.match(page.text(), /could not be (loaded|read)/i);
    assert.ok(page.nodes().some((n) => n.tagName === 'BUTTON' && /Retry|Try again/.test(textOf(n))));
    assert.doesNotMatch(page.text(), /No investors/);
    assert.match(page.text(), /Investor #20/, 'the saved pick is still named');
    assert.doesNotMatch(page.text(), /unsaved changes/);
  });
});

test('U4 no match is said as no match', async (t) => {
  investorRoutes(t);
  await mounted(h(AudienceSection, { content: {}, baseline: {}, setValue: () => {} }), async (page) => {
    await page.click('+ Add invited investor');
    await settle(page);
    await search(page, 'Nobody', /No investors match/);
    assert.match(page.text(), /No investors match “Nobody”/);
    assert.doesNotMatch(page.text(), /could not be/i);
  });
});

test('U5 the 25 bound stops a 26th tick, and a refusal shows the parser\'s code', async (t) => {
  investorRoutes(t);
  const full = Array.from({ length: RECIPIENTS_MAX }, (_, i) => 100 + i);
  await mounted(h(AudienceSection, { content: { audience_manifest: { audience: 'invited', recipients: full } }, baseline: {}, setValue: () => {}, error: 'recipients_over_bound' }), async (page) => {
    await page.click('+ Add invited investor');
    await settle(page);
    assert.equal(page.props(boxFor(page, 'Ivy Investor')).disabled, true, 'no 26th');
    assert.match(page.text(), /at most 25 investors/);
    assert.match(page.text(), /\(recipients_over_bound\)/);
  });
});

test('U6 without an editor the section is read-only and says so', async (t) => {
  investorRoutes(t);
  for (const props of [{ content: { audience_manifest: { audience: 'invited', recipients: [20] } } },
    { content: { audience_manifest: { audience: 'invited', recipients: [20] } }, setValue: () => {}, disabled: true }]) {
    await mounted(h(AudienceSection, props), async (page) => {
      assert.match(page.text(), /Choosing the audience is unavailable here: this revision is read-only/);
      assert.doesNotMatch(page.text(), /Add invited investor/);
      assert.equal(boxes(page).length, 0);
    });
  }
});

test('U7 in the editor: recipients_missing shows before Submit, and a pick autosaves through PATCH', async (t) => {
  const patches = [];
  const content = { title: 'Harbor Ledger Seed', audience_manifest: { audience: 'invited', recipients: [] } };
  const detail = {
    preparation: { uid: UID, preparation_state: 'draft', publication_state: 'unreleased', content },
    revision: 4, revision_no: 2, capabilities: ['read', 'edit'], warnings: [], saved_at: '2026-12-14 10:00:00',
    issuer: { company_id: 70, company_name: 'Harbor Ledger Inc', project_id: 10, project_name: 'Harbor Ledger', drift: 'same' },
  };
  const readiness = { pointer: 'working', sources: [], result: { dimensions: {}, checks: [
    { id: 'audience_selected', dimension: 'release_eligibility', level: 'blocking', state: 'fail', code: 'recipients_missing', explanation: 'An invited release names its recipients.', repair: 'edit_audience' },
  ] } };
  t.mock.method(globalThis, 'fetch', async (raw, init = {}) => {
    const url = urlOf(raw);
    const method = init.method || 'GET';
    if (method === 'GET' && url.pathname === `/api/admin/deals/${UID}`) return Response.json(detail);
    if (method === 'GET' && url.pathname === `/api/admin/deals/${UID}/readiness`) return Response.json(readiness);
    if (method === 'GET' && url.pathname === '/api/admin/deals/pickers/investors') return Response.json({ items: [IVY], next_cursor: null });
    if (method === 'PATCH' && url.pathname === `/api/admin/deals/${UID}`) {
      patches.push(JSON.parse(init.body));
      return Response.json({ preparation_uid: UID, revision: 5, revision_no: 3, saved_at: '2026-12-14 10:01:00' });
    }
    throw new Error('Unexpected ' + method + ' ' + url.pathname);
  });
  await mounted(h(PreparationEditor, { uid: UID, actor: { id: 1, name: 'Ada Admin' } }), async (page) => {
    await settle(page);
    assert.match(page.text(), /No investor is named yet/);
    assert.match(page.text(), /An invited release names its recipients\./, 'readiness says recipients_missing before Submit');
    await page.click('+ Add invited investor');
    await settle(page);
    await tick(page, 'Ivy Investor');
    assert.match(page.text(), /Unsaved changes/);
    await waitForAct(() => patches.length > 0 && /Saved · 2026-12-14 10:01:00/.test(page.text()), { label: 'the autosave' });
    assert.equal(patches.length, 1, 'the autosave sent one PATCH');
    assert.deepEqual(patches[0].changes, { audience_manifest: { audience: 'invited', recipients: [20] } });
    assert.equal(patches[0].expected_revision, 4);
    assert.match(patches[0].operation_key, /\S/);
  });
});

test('U8 saved recipients are named by the ids lookup; one no longer listed is marked and kept', async (t) => {
  const seen = investorRoutes(t);
  const saved = { audience_manifest: { audience: 'invited', recipients: [20, 99] } };
  const writes = [];
  await mounted(h(Host, { initial: saved.audience_manifest, writes }), async (page) => {
    await settle(page);
    assert.ok(seen.some((q) => new URLSearchParams(q).get('ids') === '20,99'), 'one lookup names the saved ids');
    assert.match(page.text(), /Ivy Investor/, 'a listed recipient is named, not shown by id');
    assert.doesNotMatch(page.text(), /Investor #20/);
    assert.match(page.text(), /Investor #99Not listed as an active investor/, 'the unlisted one is named by id and marked');
    assert.ok(page.nodes().some((n) => page.props(n)?.['data-testid'] === 'audience-unlisted-99'));
    assert.ok(!page.nodes().some((n) => page.props(n)?.['data-testid'] === 'audience-unlisted-20'));
    assert.match(page.text(), /One saved investor is no longer listed as an active investor\. They stay named until you remove them/);
    assert.ok(page.nodes().some((n) => n.tagName === 'BUTTON' && page.props(n)?.['aria-label'] === 'Remove Investor #99'), 'kept, with Remove');
    await page.click('+ Add invited investor');
    await settle(page);
    await search(page, 'Ida', /Ida Angel/);
    await tick(page, 'Ida Angel');
    assert.deepEqual(writes.at(-1)[1].recipients, [20, 99, 22]);
    assert.ok(!page.nodes().some((n) => page.props(n)?.['data-testid'] === 'audience-unlisted-22'), 'an unsaved pick is not marked');
    assert.deepEqual(seen.filter((q) => new URLSearchParams(q).has('ids')).map((q) => new URLSearchParams(q).get('ids')), ['20,99'],
      'the lookup is of the saved revision: a pick does not read again');
  });
  await mounted(h(AudienceSection, { content: saved }), async (page) => {
    await settle(page);
    assert.match(page.text(), /Ivy Investor/);
    assert.match(page.text(), /Investor #99Not listed as an active investor/, 'read-only marks it too');
  });
});

test('U9 a failed lookup marks nobody, says the saved investors are unavailable, and Try again reads again', async (t) => {
  let fail = true;
  const seen = [];
  t.mock.method(globalThis, 'fetch', async (raw) => {
    const url = urlOf(raw);
    seen.push(url.search);
    if (fail) return Response.json({ error: 'picker_unavailable' }, { status: 503 });
    return Response.json({ items: [IVY], next_cursor: null });
  });
  await mounted(h(AudienceSection, { content: { audience_manifest: { audience: 'invited', recipients: [20, 99] } }, baseline: { audience_manifest: { audience: 'invited', recipients: [20, 99] } }, setValue: () => {} }), async (page) => {
    await settle(page);
    assert.match(page.text(), /Saved investors are unavailable just now, so they show by id and none is checked\./);
    assert.match(page.text(), /Investor #20/);
    assert.doesNotMatch(page.text(), /Not listed as an active investor|no longer listed/, 'a read that did not answer marks nobody');
    fail = false;
    await page.click('Try again');
    await waitForAct(() => /Ivy Investor/.test(page.text()), { label: 'the second lookup' });
    assert.equal(seen.length, 2);
    assert.match(page.text(), /Investor #99Not listed as an active investor/);
    assert.doesNotMatch(page.text(), /unavailable just now/);
  });
});
