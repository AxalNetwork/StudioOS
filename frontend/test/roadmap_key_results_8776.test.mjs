/**
 * #8776 (D8776 part 6, boards BLR09 to BLR09F) — a roadmap item's key results on Quarters, dependencies and
 * scenarios: the lines on its By quarter row, and the sheet that edits them.
 *
 *   1. the pure rules: the address, the draft, what Save sends (positions, never `current`), what it refuses,
 *      and what each failed Save means;
 *   2. the row: lines, an average that is Not recorded rather than 0%, and no Edit for a reader, a fed item or
 *      key results that could not be read;
 *   3. editing: progress is never a field; a removal confirms and keeps the other rows' positions; Save writes
 *      what is on screen, closes, says so and returns focus to the row's button;
 *   4. an invalid row, a failed write, a refused write and a 409: nothing typed is lost, and Reload shows the
 *      stored rows beside the unsaved text;
 *   5. leaving with unsaved text asks first; the sheet's own address, read only, fed and refused.
 *
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/roadmap_key_results_8776.test.mjs
 *
 * Every venture, item and figure here is synthetic.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { installDocument } from './_contracts_dom.mjs';
import { textOf, propsOf } from './_form_d695.mjs';
import FounderBuildRoadmap from '../src/pages/founder/FounderBuildRoadmap.jsx';
import { api } from '../src/lib/api.js';
import { cyclesWrite } from '../src/lib/api/cycles.js';
import {
  checkDraft, closeKeyResultsSearch, draftChanged, draftOf, errorSummary, figureText, newRow, openKeyResultsSearch,
  progressWords, saveFailure, sourceWords, unitNote, TARGET_ERROR, WORDING_ERROR,
} from '../src/pages/cycles/roadmapKeyResults.js';

const h = React.createElement;
const FARMS = { position: 0, text: '[Farms logging]', target: 40, current: 12, unit: 'farms' };
const SYNCED = { position: 1, text: '[Entries synced]', target: 98, current: null, unit: '%' };
const MINUTES = { position: 2, text: '[Median minutes]', target: 3, current: 5, unit: 'minutes' };
const item = (id, objective, extra = {}) => ({
  id, objective, quarter: 'Q1 2027', kanban_status: 'next', state: 'open', owner: null, target_date: null,
  key_results: [], key_results_token: `t${id}`, key_results_source: null, progress: null, progress_counted: 0, ...extra,
});
const LOG = item(57, '[Harvest log]', { key_results: [FARMS, SYNCED, MINUTES], progress: 0.65, progress_counted: 2 });
const NOTES = item(58, '[Photo notes]');
const FED = item(59, '[Yield forecast]', { key_results: [SYNCED], key_results_source: 'google_sheet' });
const graph = (items, can_write = true) => ({
  items, can_write, dependencies: [], scenarios: [], stats: { items: items.length, quarters: 1, dependencies: 0, unresolved: 0, blocked: 0, scenarios: 0 },
});
const fail = (status, data = {}) => Object.assign(new Error(data.message || 'x'), { status, code: data.error, data });

async function mount({ search = '&view=quarters', reads, writes = [] }) {
  const restore = installDocument('', { focus: true });
  const kept = [api.roadmapGraph, api.listProjects, cyclesWrite.build.roadmapItemUpdate];
  const sent = [], queue = [...reads];
  api.listProjects = async () => [{ id: 412, name: '[Atlas Orchard]' }];
  api.roadmapGraph = async () => { const r = queue.length > 1 ? queue.shift() : queue[0]; if (r instanceof Error) throw r; return r; };
  cyclesWrite.build.roadmapItemUpdate = async (projectId, id, body) => { sent.push([projectId, id, body]); const w = writes.shift(); if (w instanceof Error) throw w; return w; };
  const seen = {};
  const Probe = () => { seen.location = useLocation(); return null; };
  const container = document.createElement('div'); document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => { root.render(h(MemoryRouter, { initialEntries: [`/build/roadmap?project_id=412${search}`] }, h(FounderBuildRoadmap), h(Probe))); });
  const walk = (node) => [node, ...(node.childNodes || []).flatMap(walk)];
  const by = (id) => walk(container).find((n) => propsOf(n)?.['data-testid'] === id);
  const flush = async () => { for (let i = 0; i < 10; i += 1) await act(async () => { await Promise.resolve(); }); };
  await flush();
  return {
    sent, by, flush, doc: document, search: () => seen.location.search, all: (tag) => walk(container).filter((n) => n.tagName === tag),
    text: (id) => textOf(id ? by(id) : container),
    focused: () => propsOf(document.activeElement)?.['data-testid'],
    async click(id) { const p = propsOf(by(id)); assert.ok(p, id); assert.ok(!p.disabled, `${id} is disabled`); await act(async () => { p.onClick({ preventDefault() {}, stopPropagation() {} }); }); await flush(); },
    async type(id, value) { await act(async () => propsOf(by(id)).onChange({ target: { value } })); },
    async close() { await act(async () => root.unmount()); [api.roadmapGraph, api.listProjects, cyclesWrite.build.roadmapItemUpdate] = kept; restore(); },
  };
}

test('1. the rules: address, draft, what is sent, what is refused, and what a failed save means', () => {
  assert.equal(openKeyResultsSearch('?project_id=412&view=scenarios&item=9', 57), '?project_id=412&view=quarters&item=57&edit=key-results');
  assert.equal(closeKeyResultsSearch('?project_id=412&view=quarters&item=57&edit=key-results'), '?project_id=412&view=quarters&item=57');

  const draft = draftOf(LOG.key_results);
  assert.equal(draftChanged(draft, LOG.key_results), false);
  assert.equal(draftChanged([...draft, newRow()], LOG.key_results), false, 'an empty new row is not a change');
  assert.equal(draftChanged(draft.slice(1), LOG.key_results), true, 'a removal is');
  assert.equal(draftChanged([{ ...draft[0], unit: 'growers' }, ...draft.slice(1)], LOG.key_results), true);
  assert.equal(draftOf([]).length, 1, 'no key results starts with one empty row');

  const [farms, , minutes] = draft;
  const good = checkDraft([{ ...farms, unit: ' growers ' }, minutes, { ...newRow(), text: ' New ', target: '-2.5' }, newRow()]);
  assert.deepEqual(good.rows, [
    { position: 0, text: '[Farms logging]', target: 40, unit: 'growers' }, { position: 2, text: '[Median minutes]', target: 3, unit: 'minutes' },
    { position: null, text: 'New', target: -2.5, unit: null },
  ], 'positions are the stored ones, and `current` is never sent');
  assert.equal(good.ok, true);

  const bad = [{ ...farms, target: 'forty' }, { ...minutes, text: ' ' }, { ...newRow(), target: '4' }];
  const checked = checkDraft(bad);
  assert.equal(checked.ok, false);
  assert.deepEqual(bad.map((r) => checked.errors[r.key]), [{ field: 'target', message: TARGET_ERROR }, { field: 'text', message: WORDING_ERROR }, { field: 'text', message: WORDING_ERROR }]);
  assert.equal(errorSummary(bad.slice(0, 1), checked.errors), `Not saved. 1 key result needs a fix: row 1, ${TARGET_ERROR}.`);
  for (const t of ['0x10', '1e999', 'Infinity', '4 0', '1,000', '9'.repeat(400)]) assert.equal(checkDraft([{ ...farms, target: t }]).ok, false, t);

  assert.equal(unitNote({ ...farms, unit: 'growers' }), 'Progress stays 12. Check it still counts in growers.');
  assert.deepEqual([unitNote(farms), unitNote({ ...draft[1], unit: 'x' })], [null, null], 'no note without a change, or without progress');
  assert.deepEqual([fail(409), fail(403), fail(404), fail(400, { row: 0 }), fail(400), fail(500), new Error('offline')].map(saveFailure),
    ['changed', 'refused', 'refused', 'invalid', 'failed', 'failed', 'failed']);
  assert.deepEqual([progressWords(LOG).text, progressWords(NOTES).recorded], ['Progress 65% · average of 2 key results with a target and a current value', false]);
  assert.equal(progressWords({ progress: 0, progress_counted: 1 }).text, 'Progress 0% · average of 1 key result with a target and a current value', 'a recorded 0 is 0');
  assert.equal(figureText(SYNCED), 'Not recorded / 98 %');
  assert.deepEqual([sourceWords('google_sheet'), sourceWords('google_sheet', false), sourceWords('notion'), sourceWords(null)], ['From your Google Sheet', 'From a Google Sheet', 'From Notion', null]);
});

test('2. the row: lines and an honest average; no Edit for a fed item, a reader, or a failed read', async () => {
  const p = await mount({ reads: [graph([LOG, NOTES, FED, item(60, '[Broken]', { key_results: null })])] });
  assert.equal(p.text('key-results-57'), '[Farms logging]·12 / 40 farms[Entries synced]·Not recorded / 98 %[Median minutes]·5 / 3 minutes');
  assert.match(p.text('key-results-progress-57'), /Progress 65%/);
  assert.match(p.text('key-results-none-58'), /No key results recorded.*Not recorded/);
  assert.equal(p.text('button-key-results-58'), 'Add the first key result');
  assert.match(p.text('key-results-progress-59'), /Progress not recorded.*no key result has both/);
  assert.equal(p.text('text-key-results-source-59'), 'From your Google Sheet');
  assert.equal(p.by('button-key-results-59'), undefined, 'a fed item has no Edit');
  assert.match(p.text('key-results-unavailable-60'), /Unavailable.*could not be read/);
  assert.equal(p.by('button-key-results-60'), undefined);
  assert.doesNotMatch(p.text(), /(?<!\d)0%/, 'no average is ever 0% for none');
  await p.close();

  const reader = await mount({ reads: [graph([LOG, NOTES], false)] });
  assert.match(reader.text('key-results-57'), /12 \/ 40 farms/);
  assert.equal(reader.by('button-key-results-57'), undefined);
  assert.equal(reader.by('button-key-results-58'), undefined);
  await reader.close();
});

test('3. editing: progress is text, a removal confirms, and Save writes, closes and returns focus', async () => {
  const stored = [{ ...FARMS, unit: 'growers' }, { ...SYNCED }];
  const p = await mount({ reads: [graph([LOG, NOTES])], writes: [{ ok: true, id: 57, key_results: stored, key_results_token: 'next', key_results_source: null, progress: 0.3, progress_counted: 1 }] });
  await p.click('button-key-results-57');
  assert.equal(p.search(), '?project_id=412&view=quarters&item=57&edit=key-results');
  assert.equal(p.by('text-roadmap-opened-from-57'), undefined);
  assert.doesNotMatch(p.text(), /Opened from Product roadmap/, 'a row opened here was not opened from Product roadmap');
  const inputs = p.all('INPUT').map((n) => propsOf(n)['data-testid']).filter(Boolean);
  assert.deepEqual(inputs, [1, 2, 3].flatMap((n) => ['text', 'target', 'unit'].map((f) => `input-key-result-${f}-${n}`)), 'no field sets progress');
  assert.match(p.text('key-result-progress-1'), /Progress 12 · recorded elsewhere/);
  assert.match(p.text('key-result-progress-2'), /Not recorded/);

  await p.type('input-key-result-unit-1', 'growers');
  assert.match(p.text('key-result-unit-note-1'), /Progress stays 12/);
  await p.click('button-key-result-remove-3');
  assert.match(p.text('key-result-confirm-3'), /Its recorded progress \(5 \/ 3 minutes\) goes with it/);
  assert.equal(p.focused(), 'button-key-result-keep');
  await p.click('button-key-result-keep');
  assert.ok(p.by('key-result-3'), 'Keep keeps it');
  await p.click('button-key-result-remove-3');
  await p.click('button-key-result-remove-yes');
  assert.equal(p.by('key-result-3'), undefined);
  await p.click('button-key-result-add');
  assert.equal(p.focused(), 'input-key-result-text-3', 'a new row takes focus');
  await p.click('button-key-results-save');
  assert.deepEqual(p.sent, [[412, 57, { key_results_token: 't57', key_results: [
    { position: 0, text: '[Farms logging]', target: 40, unit: 'growers' }, { position: 1, text: '[Entries synced]', target: 98, unit: '%' },
  ] }]], 'the empty new row is dropped');
  assert.equal(p.by('key-results-sheet'), undefined);
  assert.doesNotMatch(p.search(), /edit=/);
  assert.match(p.text('text-key-results-saved'), /Key results saved for \[Harvest log\]/);
  assert.equal(p.text('status-key-results-saved'), 'Key results saved for [Harvest log]');
  assert.match(p.text('key-results-57'), /12 \/ 40 growers/, 'the row shows what was stored');
  assert.match(p.text('key-results-progress-57'), /30%/);
  assert.equal(p.focused(), 'button-key-results-57');

  await p.click('button-key-results-58');
  assert.equal(p.by('text-key-results-saved'), undefined);
  await p.click('button-key-results-save');
  assert.equal(p.sent.length, 1, 'nothing changed: nothing is written');
  assert.equal(p.by('text-key-results-saved'), undefined, 'and nothing is said to be saved');
  await p.close();
});

test('4. invalid, failed, refused and changed: nothing typed is lost', async () => {
  const newer = { ...LOG, key_results: [{ ...FARMS, current: 18 }, SYNCED, MINUTES], key_results_token: 'newer' };
  const p = await mount({
    search: '&view=quarters&item=57&edit=key-results', reads: [graph([LOG]), new Error('offline'), graph([newer])],
    writes: [fail(500), fail(400, { row: 1, field: 'target', message: '[Refused target]' }), fail(409, { error: 'key_results_changed' }), fail(403)],
  });
  await p.type('input-key-result-target-3', 'forty');
  await p.click('button-key-results-save');
  assert.equal(p.sent.length, 0, 'an invalid row sends nothing');
  assert.match(p.text('key-result-3'), new RegExp(TARGET_ERROR));
  assert.equal(p.focused(), 'input-key-result-target-3');
  assert.match(p.text('key-results-live'), /Not saved\. 1 key result needs a fix: row 3/);
  assert.equal(propsOf(p.by('input-key-result-target-3'))['aria-invalid'], true);

  await p.type('input-key-result-target-3', '4');
  await p.click('button-key-results-save');
  assert.match(p.text('key-results-failed'), /could not be written\. Your edits are kept/);
  assert.equal(propsOf(p.by('input-key-result-target-3')).value, '4');
  await p.click('button-key-results-retry');
  assert.match(p.text('key-result-2'), /\[Refused target\]/, 'a refusal that names a row lands on that row');

  await p.click('button-key-results-save');
  assert.match(p.text('key-results-changed'), /Nothing was saved/);
  assert.equal(p.by('button-key-results-save'), undefined, 'Save is not offered over a changed list');
  assert.match(p.text('key-results-unsaved'), /\[Median minutes\]4 minutes/);
  await p.click('button-key-results-reload');
  assert.match(p.text('key-results-changed'), /could not be read/, 'a failed reload keeps the unsaved text');
  assert.match(p.text('key-results-unsaved'), /4 minutes/);
  await p.click('button-key-results-reload');
  assert.match(p.text('key-result-progress-1'), /18/, 'the stored rows');
  assert.equal(propsOf(p.by('input-key-result-target-3')).value, '3');
  assert.match(p.text('key-results-unsaved'), /4 minutes/, 'the unsaved text stays beside them');

  await p.type('input-key-result-target-3', '4');
  await p.click('button-key-results-save');
  assert.equal(p.sent.at(-1)[2].key_results_token, 'newer', 'the next save is against the reloaded rows');
  assert.match(p.text('key-results-refused'), /can no longer edit this venture/);
  assert.equal(p.by('button-key-results-save'), undefined);
  assert.equal(propsOf(p.by('input-key-result-target-3')).readOnly, true, 'the text stays, to copy');
  await p.close();
});

test('5. leaving asks first; the address opens a reader, a fed item and a refusal honestly', async () => {
  const url = '&view=quarters&item=57&edit=key-results';
  const p = await mount({ search: url, reads: [graph([LOG])] });
  await p.type('input-key-result-text-1', '[Reworded]');
  await p.click('button-key-results-cancel');
  assert.match(p.text('key-results-discard'), /Your edits to \[Harvest log\] are not saved yet/);
  assert.match(p.search(), /edit=key-results/);
  await p.click('button-key-results-keep-editing');
  assert.equal(propsOf(p.by('input-key-result-text-1')).value, '[Reworded]');
  await p.click('button-key-results-cancel');
  await p.click('button-key-results-discard');
  assert.equal(p.search(), '?project_id=412&view=quarters&item=57');
  assert.equal(p.sent.length, 0);
  assert.match(p.text('key-results-57'), /\[Farms logging\]/);
  await p.close();

  const reader = await mount({ search: url, reads: [graph([LOG], false)] });
  assert.match(reader.text('key-results-readonly'), /founder edits key results/);
  assert.equal(reader.all('INPUT').length, 0);
  assert.equal(reader.by('button-key-results-save'), undefined);
  await reader.close();

  const fed = await mount({ search: url.replace('57', '59'), reads: [graph([FED])] });
  assert.match(fed.text('key-results-readonly'), /From your Google Sheet.*each sync replaces them/);
  assert.equal(fed.all('INPUT').length, 0);
  await fed.close();

  const refused = await mount({ search: url, reads: [fail(403)] });
  assert.match(refused.text('status-roadmap-read-refused'), /Nothing of this venture’s roadmap is shown/);
  assert.equal(refused.by('key-results-sheet'), undefined);
  assert.doesNotMatch(refused.text(), /Try again|Retry/);
  await refused.close();
});
