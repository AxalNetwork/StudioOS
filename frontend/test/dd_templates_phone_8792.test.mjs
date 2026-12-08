/**
 * D8792 (#8792) — the Diligence Templates table keeps everything it draws
 * inside its own horizontal scroller.
 *
 * The browser retest (documentation/architecture/decisions/D8792.md) found
 * the document wider than the phone for a Super Admin only: 325 px at 320,
 * and 448 px at 390 and 320 with long section names. The cause was each
 * blocking switch's `sr-only` name: `position: absolute` with no positioned
 * ancestor inside the table's `overflow-x-auto`, so it escaped the scroller,
 * sat at the switch's unscrolled x and widened the page. A restricted reader
 * (no switches) fitted at every width. The switch is now named by
 * `aria-label`. Hit areas and the phone layout wait on the canvas.
 *
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/dd_templates_phone_8792.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import React, { act } from 'react';
import { mountContracts } from './_contracts_dom.mjs';
import { ddDeskApi } from '../src/lib/api.js';
import { DdListPage } from '../src/pages/AdminDueDiligencePage.jsx';

const ADMIN = { id: 2, role: 'admin', name: 'Test Admin' };
const LONG = 'Founders, team composition and the history of every co-founder departure';
const SECTIONS = [
  { key: 'team', title: LONG, weight: 3, blocking: true, items: 4, by_depth: { lite: 1, standard: 2, deep: 1 } },
  { key: 'market', title: 'Market', weight: 2, blocking: false, items: 4, by_depth: { lite: 1, standard: 2, deep: 1 } },
];
const TEMPLATES = (canEdit) => ({
  can_edit: canEdit,
  templates: ['lite', 'standard', 'deep'].map((depth) => ({
    depth,
    current: { depth, version: 0, built_in: true, sections: SECTIONS, item_count: 8, body: { sections: SECTIONS.map((s) => ({ key: s.key, weight: s.weight, blocking: s.blocking, items: [] })) } },
    versions: [{ version: 0, built_in: true }],
  })),
});

const ORIG = { ...ddDeskApi };
const settle = async (v) => { for (let i = 0; i < 5; i += 1) await act(async () => { await Promise.resolve(); }); await v.flush(); };
async function mount(canEdit) {
  ddDeskApi.templates = async () => TEMPLATES(canEdit);
  const v = await mountContracts(React.createElement(DdListPage, { me: ADMIN }), '/due-diligence/templates');
  await settle(v);
  await settle(v);
  return v;
}
const inTable = (v) => {
  const table = v.nodes().find((n) => v.props(n)?.['data-testid'] === 'dd-template-table');
  assert.ok(table, 'the template table is drawn');
  const out = [];
  const walk = (n) => { out.push(n); (n.childNodes || []).forEach(walk); };
  walk(table);
  return out;
};
const cls = (v, n) => String(v.props(n)?.className || '');

test('a Super Admin’s blocking switches are named by aria-label, with no sr-only element in the table', async () => {
  const v = await mount(true);
  try {
    const nodes = inTable(v);
    const switches = nodes.filter((n) => n.tagName === 'INPUT' && v.props(n)?.type === 'checkbox');
    assert.equal(switches.length, SECTIONS.length, 'one switch per section');
    for (const [i, sw] of switches.entries()) {
      assert.equal(v.props(sw).role, 'switch');
      assert.equal(v.props(sw)['aria-label'], `${SECTIONS[i].title} blocks`, 'the long name is kept whole');
    }
    // Mutation-checked: restoring `<span className="sr-only">… blocks</span>` fails here.
    assert.deepEqual(nodes.filter((n) => /\bsr-only\b/.test(cls(v, n))).map((n) => n.textContent), [],
      'an absolutely positioned name inside the scroller escapes it and widens the page');
  } finally { await v.unmount(); Object.assign(ddDeskApi, ORIG); }
});

test('a restricted reader gets the same table with no control, as before', async () => {
  const v = await mount(false);
  try {
    const nodes = inTable(v);
    assert.equal(nodes.filter((n) => n.tagName === 'INPUT').length, 0);
    assert.ok(nodes.some((n) => (n.textContent || '').includes(LONG)));
  } finally { await v.unmount(); Object.assign(ddDeskApi, ORIG); }
});

test('the table still scrolls inside its own region at phone widths', () => {
  const src = readFileSync(resolve(process.cwd(), 'frontend/src/pages/duediligence/DdTemplates.jsx'), 'utf8');
  // D8792-p4 gives the scroller a role, a label and a conditional tab stop; it is still the one local scroller around the 720 px table.
  assert.match(src, /role="region"[\s\S]{0,400}className="overflow-x-auto[^"]*"[\s\S]{0,120}>\s*<table className="w-full min-w-\[720px\]/, 'the local scroller the retest measured (324 of 720 px at 390)');
  const table = src.slice(src.indexOf('data-testid="dd-template-table"'), src.indexOf('</table>'));
  assert.doesNotMatch(table, /className="[^"]*\bsr-only\b/, 'no sr-only element inside the scroller');
});

// ── D8792-p4 (#8792, the canvas DDL30 to DDL38, approved 2026-12-04, every question A) ──
import { TEMPLATE_COLUMNS, columnsInView, scrollLine } from '../src/pages/duediligence/ddListModel.js';

test('DDL38: the line counts the columns wholly in view beside Section, and is drawn only while the table overflows', () => {
  assert.deepEqual(TEMPLATE_COLUMNS.map(([h]) => h), ['Weight', 'Share', 'Blocking', 'Lite items', 'Standard items', 'Deep items']);
  // 390: a 324 px region less the 136 px Section column leaves 186 px: Weight (88) and part of Share (72) → 2 whole.
  assert.equal(columnsInView(186, 0), 2);
  // 320: 254 less 136 leaves 118: Weight only.
  assert.equal(columnsInView(118, 0), 1);
  // Scrolled past Weight and Share (160 px), 186 px shows Blocking (120) whole, Lite (96) only in part.
  assert.equal(columnsInView(186, 160), 1);
  assert.equal(columnsInView(584, 0), 6, '768: the 584 px beside Section holds all six');
  assert.equal(columnsInView(0, 0), 0);
  assert.equal(scrollLine(true, 2), 'Scrolls sideways · 2 of 6 columns in view beside Section');
  assert.equal(scrollLine(false, 6), null, 'no line when nothing scrolls');
});

const byTest = (v, id) => v.nodes().filter((n) => v.props(n)?.['data-testid'] === id);
const textOf = (n) => (!n ? '' : n.childNodes?.length ? n.childNodes.map(textOf).join('') : String(n.nodeValue ?? n.textContent ?? ''));

test('DDL30: a Super Admin gets a labelled region, the Section column as row headers, 104 × 44 switch cells with their word and 64 × 44 weights', async () => {
  const v = await mount(true);
  try {
    const [region] = byTest(v, 'dd-template-region');
    assert.ok(region, 'the table sits in one region');
    assert.equal(v.props(region).role, 'region');
    assert.equal(v.props(region)['aria-label'], 'Standard sections');
    assert.equal(v.props(region).tabIndex, undefined, 'no tab stop while the table does not overflow (the test DOM lays nothing out)');
    assert.match(String(v.props(region).className), /\boverflow-x-auto\b/);
    assert.equal(v.props(region).style.scrollPaddingLeft, 136);
    const nodes = inTable(v);
    const rowHeads = nodes.filter((n) => n.tagName === 'TH' && v.props(n)?.scope === 'row');
    assert.deepEqual(rowHeads.map(textOf), [LONG, 'Market', 'Total']);
    for (const th of rowHeads) assert.match(cls(v, th), /\bsticky\b.*\bleft-0\b/, 'the Section column stays put');
    const team = byTest(v, 'dd-template-switch-team')[0];
    assert.match(cls(v, team), /\bh-11\b/); assert.match(cls(v, team), /min-w-\[104px\]/);
    assert.equal(textOf(team), 'Blocks');
    assert.equal(textOf(byTest(v, 'dd-template-switch-market')[0]), 'No');
    const weights = nodes.filter((n) => n.tagName === 'INPUT' && /^Weight of /.test(v.props(n)?.['aria-label'] || ''));
    assert.equal(weights.length, 2);
    for (const w of weights) { assert.match(cls(v, w), /\bh-11\b/); assert.match(cls(v, w), /\bw-16\b/); }
    const save = byTest(v, 'dd-template-save-open')[0];
    assert.match(cls(v, save), /\bw-full\b/); assert.match(cls(v, save), /\bmd:w-auto\b/);
    const heading = v.nodes().find((n) => n.tagName === 'H2' && /^Standard · /.test(textOf(n)));
    assert.ok(heading, 'the table heading is an h2');
    const group = v.nodes().find((n) => v.props(n)?.role === 'group' && v.props(n)?.['aria-label'] === 'Template depth');
    assert.ok(group, 'the depth rows are one labelled group');
    assert.equal(byTest(v, 'dd-template-selected').length, 1, 'one visible Selected mark');
    assert.equal(v.props(byTest(v, 'dd-template-card-standard')[0])['aria-pressed'], true);
    assert.equal(byTest(v, 'dd-template-scroll-line').length, 0, 'no scroll line without overflow');
  } finally { await v.unmount(); Object.assign(ddDeskApi, ORIG); }
});

test('DDL31: a restricted reader reads Blocking as a chip with its word, and no control', async () => {
  const v = await mount(false);
  try {
    const nodes = inTable(v);
    assert.equal(nodes.filter((n) => n.tagName === 'INPUT' || n.tagName === 'LABEL').length, 0);
    assert.ok(nodes.some((n) => n.tagName === 'SPAN' && textOf(n) === 'Blocking'));
  } finally { await v.unmount(); Object.assign(ddDeskApi, ORIG); }
});

test('DDL35: a 402 is the plan gate (See plans, no Try again); any other failure is Try again', async () => {
  const gate = Object.assign(new Error('402'), { status: 402, data: { error: 'investor_tier_required' } });
  ddDeskApi.templates = async () => { throw gate; };
  let v = await mountContracts(React.createElement(DdListPage, { me: ADMIN }), '/due-diligence/templates');
  try {
    await settle(v); await settle(v);
    assert.equal(byTest(v, 'dd-templates-locked').length, 1);
    assert.equal(v.props(byTest(v, 'dd-templates-see-plans')[0]).href ?? v.props(byTest(v, 'dd-templates-see-plans')[0]).to, '/pricing?for=investor');
    assert.equal(byTest(v, 'dd-templates-failed').length, 0);
    assert.doesNotMatch(textOf(byTest(v, 'dd-templates-locked')[0]), /Try again/);
  } finally { await v.unmount(); Object.assign(ddDeskApi, ORIG); }
  ddDeskApi.templates = async () => { throw Object.assign(new Error('503'), { status: 503 }); };
  v = await mountContracts(React.createElement(DdListPage, { me: ADMIN }), '/due-diligence/templates');
  try {
    await settle(v); await settle(v);
    assert.equal(byTest(v, 'dd-templates-failed').length, 1);
    assert.equal(byTest(v, 'dd-templates-locked').length, 0);
  } finally { await v.unmount(); Object.assign(ddDeskApi, ORIG); }
});

test('DDL38: the region takes a tab stop only while it overflows; loading is a status inside a busy area', () => {
  const src = readFileSync(resolve(process.cwd(), 'frontend/src/pages/duediligence/DdTemplates.jsx'), 'utf8');
  assert.match(src, /tabIndex=\{overflow\.overflows \? 0 : undefined\}/);
  assert.match(src, /const overflows = el\.scrollWidth > el\.clientWidth \+ 1;/);
  assert.match(src, /<div aria-busy="true">\s*<p role="status"[^>]*data-testid="dd-templates-loading">Reading the templates…<\/p>/);
  assert.match(src, /\{saved \? <p role="status"/);
});

test('DDL30C: a focused switch brings its whole 104 × 44 cell into the region, not only the 20 px box', () => {
  const src = readFileSync(resolve(process.cwd(), 'frontend/src/pages/duediligence/DdTemplates.jsx'), 'utf8');
  assert.match(src, /onFocus=\{\(e\) => e\.currentTarget\.parentElement\?\.scrollIntoView\?\.\(\{ block: 'nearest', inline: 'nearest' \}\)\}/);
});
