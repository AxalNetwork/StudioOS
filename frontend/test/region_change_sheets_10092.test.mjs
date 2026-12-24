/**
 * D10092 part 2 (#10092) — the named-region edit and retire sheets, the picker's recorder column and the phone card
 * (boards RGE01 to RGE08). The rules for sending a change are held by region_edit_retire_10092.test.mjs, and the
 * sheets in a browser by tests/visual/region_change_sheets_10092.spec.mjs. Invented fixture values only.
 *
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/region_change_sheets_10092.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ChosenRegions, RegionChangeSheet } from '../src/pages/admin/licences/RegionChangeSheets.jsx';
import { conflictRows, fieldText, offerReapply, rebaseForm, regionDay, retiredParent, sendRegionChange, settle } from '../src/pages/admin/licences/regionChangeModel.js';
import Sheet, { SHEET_WIDTHS } from '../src/ui/Sheet.jsx';

const h = React.createElement;
const READ = Object.freeze({ id: 'XQ-NORTH', kind: 'metro', name: 'Sample North', countries: ['XQ'], parent_region_id: 'XQ-ALL', created_at: '2026-03-04 05:06:07', created_by_name: 'Sample Admin', retired_at: null, fingerprint: 'aaaa' });
const NEWER = Object.freeze({ ...READ, kind: 'subnational', fingerprint: 'bbbb' });
const strip = (html) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
const conflict = (over = {}) => ({ state: 'conflict', code: 'region_stale', message: 'Changed.', current: NEWER, pending: { action: 'edit', body: { name: 'Sample North East', reason: 'Rename it' } }, changes: [{ field: 'kind' }], ...over });

test('a day is written 21 Oct 2026; a missing or broken one is null, and each field has its words', () => {
  assert.deepEqual(['2026-10-21', '2026-01-02 03:04:05', null, 'soon', '2026-19-01'].map(regionDay), ['21 Oct 2026', '2 Jan 2026', null, null, null]);
  assert.deepEqual([fieldText('parent_region_id', null), fieldText('countries', []), fieldText('kind', 'multi_country'), fieldText('retired_at', '2026-12-02'), fieldText('retired_at', null)],
    ['No parent', 'Not recorded', 'Multi-country', 'Retired 2 Dec 2026', 'Not retired']);
});

test('the conflict table: as opened, my change or none, as recorded now, and what moved', () => {
  const rows = Object.fromEntries(conflictRows(READ, conflict()).map((r) => [r.field, r]));
  assert.deepEqual([rows.name.read, rows.name.mine, rows.name.now, rows.name.changed], ['Sample North', 'Sample North East', 'Sample North', false]);
  assert.deepEqual([rows.kind.read, rows.kind.mine, rows.kind.now, rows.kind.changed], ['Metro', null, 'Subnational', true]);
  assert.equal(conflictRows(READ, conflict({ pending: { action: 'retire', body: { reason: 'x' } } })).find((r) => r.field === 'retired_at').mine, 'Retire');
});

test('Reapply is offered on the newer record; in use only a name goes; a retired region offers none', () => {
  assert.deepEqual(offerReapply(conflict()).change, { action: 'edit', region: NEWER, body: { name: 'Sample North East', reason: 'Rename it' } });
  const both = { action: 'edit', body: { name: 'N', kind: 'metro', reason: 'Why' } };
  assert.deepEqual(offerReapply(conflict({ code: 'region_in_use', pending: both })).change.body, { name: 'N', reason: 'Why' });
  assert.deepEqual(offerReapply(conflict({ pending: both })).change.body, { name: 'N', kind: 'metro', reason: 'Why' });
  const none = offerReapply(conflict({ code: 'region_in_use', pending: { action: 'edit', body: { kind: 'metro', reason: 'Why' } } }));
  assert.equal(none.change, null);
  assert.match(none.why, /Only this region’s name can change/);
  assert.equal(offerReapply(conflict({ current: { ...NEWER, retired_at: '2026-12-02' } })).change, null);
});

test('the form moves to the newer record and keeps only this change, so a later save reverts nobody', () => {
  assert.deepEqual(rebaseForm({ ...NEWER, countries: ['XQ', 'XR'] }, { name: 'N', reason: 'Why' }), { name: 'N', kind: 'subnational', countries: 'XQ, XR', parent_region_id: 'XQ-ALL', reason: 'Why' });
  assert.equal(rebaseForm(NEWER, { parent_region_id: null, reason: 'Why' }).parent_region_id, '');
});

test('no answer, a 5xx and a 200 without the region are unknown; a refusal is not', async () => {
  const send = (error, answer) => sendRegionChange({ editRegion: async () => { if (error) throw Object.assign(new Error('Said'), error); return answer; } }, { action: 'edit', region: READ, body: { name: 'N', reason: 'Why' } });
  assert.equal((await send({})).unknown, true);
  assert.equal((await send({ status: 503 })).unknown, true);
  assert.equal((await send(null, {})).unknown, true);
  const no = await send({ status: 404, code: 'region_not_found' });
  assert.deepEqual([no.state, no.unknown], ['failed', undefined]);
});

test('a fresh read settles an unknown result: unchanged, recorded, changed by someone else, or gone', () => {
  const pending = { action: 'edit', body: { name: 'N', countries: ['XR', 'XQ'], reason: 'Why' } };
  assert.equal(settle(READ, pending, [READ]).state, 'unchanged');
  assert.equal(settle(READ, pending, [{ ...READ, name: 'N', countries: ['XQ', 'XR'], fingerprint: 'c' }]).state, 'recorded');
  const other = settle(READ, pending, [NEWER]);
  assert.deepEqual([other.state, other.current, other.pending, other.changes.map((c) => c.field)], ['conflict', NEWER, pending, ['kind']]);
  assert.equal(settle(READ, { action: 'retire', body: {} }, [{ ...READ, retired_at: '2026-12-02', fingerprint: 'c' }]).state, 'recorded');
  assert.equal(settle(READ, { action: 'retire', body: {} }, [NEWER]).state, 'conflict');
  assert.equal(settle(READ, pending, []), null);
  assert.equal(settle(READ, pending, undefined), null);
});

test('a parent retired after it was offered is refused before it is sent; the one the region already has is kept', () => {
  const regions = [{ id: 'XQ-ALL', retired_at: '2026-05-05' }, { id: 'XQ-OLD', retired_at: '2026-05-05' }, { id: 'XQ-NEW', retired_at: null }];
  const why = (parent_region_id, list = regions) => retiredParent(READ, { parent_region_id }, list);
  assert.equal(why('XQ-OLD'), 'XQ-OLD is now retired. Choose an active parent region.');
  assert.deepEqual([why('XQ-ALL'), why('XQ-NEW'), why(''), why('XQ-OLD', null)], [null, null, null, null]);
});

test('the edit sheet: permanent code, recorder and day, a retired parent kept but no other retired one offered', () => {
  const regions = [READ, { id: 'XQ-ALL', name: 'All', retired_at: '2026-05-05' }, { id: 'XQ-OLD', name: 'Old', retired_at: '2026-05-05' }, { id: 'XQ-NEW', name: 'New', retired_at: null }];
  const html = renderToStaticMarkup(h(RegionChangeSheet, { api: {}, action: 'edit', region: READ, regions, onClose() {}, onDone() {} }));
  const t = strip(html);
  assert.match(html, /role="dialog"/);
  assert.match(t, /XQ-NORTH · permanent, it cannot be changed/);
  assert.match(t, /Sample Admin · 4 Mar 2026/);
  assert.match(t, /All · XQ-ALL · retired/);
  assert.match(t, /New · XQ-NEW/);
  assert.doesNotMatch(html, /value="XQ-OLD"|value="XQ-NORTH"/);
  assert.match(t, /Nothing changed yet\./);
  const nobody = strip(renderToStaticMarkup(h(RegionChangeSheet, { api: {}, action: 'edit', region: { ...READ, created_by_name: null, created_at: null }, regions: [], onClose() {}, onDone() {} })));
  assert.match(nobody, /Recorded by Not recorded · Not recorded/);
});

test('the retire sheet is an alert dialog that says what retiring does, with Cancel before Retire region', () => {
  const html = renderToStaticMarkup(h(RegionChangeSheet, { api: {}, action: 'retire', region: READ, regions: [READ], onClose() {}, onDone() {} }));
  assert.match(html, /role="alertdialog"/);
  const id = html.match(/aria-describedby="([^"]+-what)"/)?.[1];
  assert.ok(id && html.includes(`id="${id}"`), 'described by what retiring does');
  assert.match(strip(html), /Nothing on this screen brings a retired region back\./);
  assert.ok(html.indexOf('>Cancel<') < html.indexOf('>Retire region<'));
});

test('the phone card: state, recorder and day for each code; an unknown code is Not recorded; no control', () => {
  const html = renderToStaticMarkup(h(ChosenRegions, { codes: ['XQ-NORTH', 'XQ-OLD', 'XQ-GONE'], regions: [READ, { ...READ, id: 'XQ-OLD', name: 'Old', parent_region_id: null, created_by_name: null, retired_at: '2026-12-02' }] }));
  const t = strip(html);
  assert.match(t, /Named regions on this exclusivity · 3/);
  assert.match(t, /XQ-NORTH Sample North ✓ Active Metro · XQ · parent XQ-ALL Recorded by Sample Admin · 4 Mar 2026/);
  assert.match(t, /XQ-OLD Old ⊘ Retired 2 Dec 2026 Metro · XQ · no parent Recorded by Not recorded · 4 Mar 2026/);
  assert.match(t, /XQ-GONE ○ Not recorded: the named regions hold no record of this code/);
  assert.doesNotMatch(html, /<button|<a /);
});

test('a wide sheet is 960; the owner’s width list is unchanged', () => {
  assert.match(renderToStaticMarkup(h(Sheet, { title: 'T', onClose() {}, wide: true })), /data-width="960"/);
  assert.match(renderToStaticMarkup(h(Sheet, { title: 'T', onClose() {}, width: 960 })), /data-width="760"/);
  assert.equal(SHEET_WIDTHS.includes(960), false);
});
