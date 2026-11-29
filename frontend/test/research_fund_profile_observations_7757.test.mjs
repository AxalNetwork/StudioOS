/**
 * D7757 (#7757) — Research › Funds profile and Sheet, boards FND-P12 to
 * FND-P17: every statement a source makes about a field, in its own words,
 * with its qualifier and its own chip; several sources behind an "N sources"
 * button that opens them (the profile's Sheet, or in place inside the detail
 * Sheet) and returns focus; five kinds of money apart; earlier statements
 * apart from the current mandate; Old from the read's flag; the record's kind
 * in the header; no contact key ever drawn.
 *
 * Every fixture is invented: no fund, source, wording, amount or date here is
 * taken from a list the platform holds.
 *
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/research_fund_profile_observations_7757.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { installDocument } from './_contracts_dom.mjs';
import { renderedText as rawText } from './_renderedText.mjs';
import { FundCatalogView } from '../src/pages/research/FundCatalogProfile.jsx';
import { FundDirectoryView } from '../src/pages/research/FundDirectory.jsx';
import { ProposedFields } from '../src/pages/research/FundProvenance.jsx';
import { EMPTY_QUERY } from '../src/pages/research/fundDirectoryRead.js';
import {
  chequeText, chequeWording, currencyState, fieldView, kindOf, proposedRows, qualifierTag, recordLine,
} from '../src/pages/research/fundProfileRead.js';

// The words a reader hears: the decorative glyphs (aria-hidden) are left out.
const renderedText = (html) => rawText(String(html).replace(/<span aria-hidden="true">[^<]*<\/span>/g, ''));

const prov = (publisher, reported_on, extra = {}) => ({
  list_name: `${publisher} sample list`, list_title: `${publisher} · invented list`, publisher, published_url: `https://list.example/${publisher.length}`,
  reported_on, imported_on: '2026-10-02', reviewed_on: '2026-10-05', verdict: 'cite only', ...extra,
});
const A = (d) => prov('Sample Source A', d);
const B = (d) => prov('Sample Source B', d);
const text = (wording, provenance, o = {}) => ({ wording, terms: [], old: false, provenance, ...o });
const money = (wording, provenance, o = {}) => ({
  wording, terms: [], old: false, provenance, qualifier: 'as_stated', currency: null, currency_basis: 'not_stated', currency_verified: false, review_flags: null, ...o,
});
const field = (statements, o = {}) => ({ status: 'recorded', statements, past_statements: [], tied: false, old: statements[0]?.old ?? null, ...o });
const NR = (reason, o = {}) => ({ status: 'not_recorded', reason, statements: [], past_statements: [], tied: false, old: null, ...o });
const UN = { status: 'unavailable', reason: 'Unavailable' };

const STAGE_SEED = text('Seed only', B('2026-03-02'));
const STAGE_SEED_A = text('Seed and Series A', A('2025-07-09'));
const PROPOSED = {
  manager_name: { status: 'recorded', value: 'Invented Partners', provenance: A('2025-07-09'), statements: [text('Invented Partners', A('2025-07-09'))], past_statements: [], tied: false, old: false },
  investment_stage: { ...field([STAGE_SEED, STAGE_SEED_A]), value: 'Seed only', provenance: STAGE_SEED.provenance },
  investment_geography: field([text('Nordics', A('2025-07-09')), text('nordics ', B('2026-03-02'))]),
  initial_cheque: { ...field([money('average first cheque €2.2m', B('2026-03-02'), { qualifier: 'average_first', point_cents: 220_000_000, currency: 'EUR', currency_basis: 'stated', currency_verified: true })]), value: null, provenance: null,
    past_statements: [money('€2m to €6m', A('2021-01-11'), { qualifier: 'range', min_cents: 200_000_000, max_cents: 600_000_000, currency: 'EUR', currency_basis: 'stated', currency_verified: true, period_start: '2019-01-01', period_end: '2021-12-31', old: true })] },
  stated_fund_capital: field([money('€150m target, first close at €140m', B('2026-03-02'))]),
  manager_aum: field([money('$610m across four funds', B('2026-03-02'), { currency_basis: 'symbol_only' })]),
  revenue_threshold: field([money('ARR above $500k', B('2026-03-02'), { qualifier: 'lower_bound', min_cents: 50_000_000, currency_basis: 'symbol_only' })]),
  traction_requirement: NR('No source states a traction requirement for this vehicle.'),
  lead_preference: field([text('Leads or co-leads the round', B('2026-03-02'))]),
  interests: UN,
  description: field([text('A second invented fund. Write to partners@invented.example or visit https://invented.example/pitch for more.', B('2026-03-02'))]),
  date_last_raised: field([text('September 2025', B('2026-03-02'))]),
};
const ITEM = {
  uid: 'invented-fund-ii', name: 'Invented Fund II', record_kind: 'vehicle', website: 'https://invented.example', linkedin: null, hq: 'Nowhere City',
  fund_number: 'II', fund_size_cents: 9_000_000_000, size_currency: 'USD', fund_date: '2025-10-20', fund_year: 2025, sector_focus: 'Invented software',
  notable_lps: null, eif: null, eifo: null, source_name: 'Sample Source A sample list', as_of: '2026-10-02', provenance: A('2025-10-20'), proposed: PROPOSED,
};
const HISTORY = { manager: 'Invented Partners', vehicles_status: 'ok', observations_status: 'ok', unlabelled_reports: 0,
  vehicles: [{ uid: 'invented-fund-ii', label: 'II', fund_size_cents: 9_000_000_000, size_currency: 'USD', current: true, provenance: A('2025-10-20') }], observations: [] };
const ready = (item = ITEM, history = HISTORY) => ({ loading: false, error: null, status: 200, data: { item, history, reports: [], reports_status: 'ok', source_boundary: 'Reported snapshots only.' } });
const render = (fund) => {
  const html = renderToStaticMarkup(React.createElement(MemoryRouter, null, React.createElement(FundCatalogView, { fund, list: { loading: false, error: null, existing: null }, onAdd() {} })));
  return { html, text: renderedText(html) };
};
const section = (html, testId) => {
  const at = html.indexOf(`data-testid="${testId}"`);
  assert.ok(at >= 0, `no ${testId}`);
  const open = html.lastIndexOf('<', at);
  const tag = html.slice(open + 1).match(/^[a-z0-9]+/)[0];
  // The element's own markup: count nested tags of the same name to its close.
  let depth = 0;
  const re = new RegExp(`<(/?)${tag}\\b[^>]*>`, 'g');
  re.lastIndex = open;
  for (let m = re.exec(html); m; m = re.exec(html)) {
    depth += m[1] ? -1 : 1;
    if (depth === 0) return html.slice(open, re.lastIndex);
  }
  return html.slice(open);
};

test('two disagreeing statements both show, each with its own source and date; the latest leads', () => {
  const { html } = render(ready());
  const mandate = renderedText(section(html, 'fund-proposed-fields'));
  // Mutation checked: show only statements[0] → "Seed and Series A" is gone.
  assert.match(mandate, /Investment stageSources disagree · the latest reported leadsLatestSeed onlySample Source B · reported 2 Mar 2026Seed and Series ASample Source A · reported 9 Jul 2025/);
  assert.match(mandate, /2 sources/);
  // Tied (the read's flag): neither leads.
  const tied = fieldView('investment_stage', { ...PROPOSED.investment_stage, tied: true });
  assert.equal(tied.agreement, 'tied');
  const t = renderedText(renderToStaticMarkup(React.createElement(MemoryRouter, null, React.createElement(ProposedFields, { proposed: { investment_stage: { ...PROPOSED.investment_stage, tied: true } }, keys: ['investment_stage'] }))));
  assert.match(t, /Sources disagree · same reported date, neither leads/);
  assert.doesNotMatch(t, /Latest/);
  // Agreeing sources (case and spaces aside) read as one value behind "2 sources".
  assert.equal(fieldView('investment_geography', PROPOSED.investment_geography).agreement, 'agree');
  assert.match(mandate, /Investment geographyNordics2 sources/);
  // One statement keeps the landed chip: a link to the published list, no button.
  assert.equal(fieldView('lead_preference', PROPOSED.lead_preference).agreement, 'one');
});

test('the "N sources" button names the field, opens the statements in the Sheet and returns focus on close', async () => {
  const restore = installDocument('', { focus: true });
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  const walk = (n) => [n, ...(n.childNodes || []).flatMap(walk)];
  const props = (n) => Object.entries(n).find(([k]) => k.startsWith('__reactProps$'))?.[1] || {};
  const byId = (id) => walk(container).find((n) => props(n)['data-testid'] === id);
  const textOf = (n) => (n?.nodeType === 3 ? n.textContent || '' : n?.childNodes?.length ? n.childNodes.map(textOf).join('') : n?.textContent || '');
  try {
    await act(async () => { root.render(React.createElement(MemoryRouter, null, React.createElement(FundCatalogView, { fund: ready(), list: { loading: false, error: null, existing: null } }))); });
    const button = byId('fund-sources-investment_stage');
    assert.ok(button, 'the stage has a sources button');
    assert.equal(props(button)['aria-label'], '2 sources state the investment stage. Open the statements');
    assert.equal(props(button)['aria-haspopup'], 'dialog');
    assert.equal(byId('fund-statements-sheet'), undefined, 'closed until pressed');
    button.focus();
    await act(async () => { props(button).onClick(); });
    const sheet = byId('fund-statements-sheet');
    assert.ok(sheet, 'the statements open in the shared Sheet');
    const body = textOf(sheet);
    assert.match(body, /Investment stage · 2 sources/);
    assert.match(body, /Latest · leadsSample Source BSeed only/);
    assert.match(body, /ListSample Source A · invented listPublisherSample Source A · Cite onlyReported9 Jul 2025Imported on2 Oct 2026Source use reviewed5 Oct 2026/);
    // Mutation checked: drop the focus-return effect → focus stays on the Close control.
    const close = byId('fund-statements-close');
    close.focus();
    await act(async () => { props(close).onClick(); });
    assert.equal(byId('fund-statements-sheet'), undefined, 'closed');
    assert.equal(document.activeElement, byId('fund-sources-investment_stage'), 'focus is back on the button that opened it');
  } finally {
    await act(async () => root.unmount());
    restore();
  }
});

test('inside the detail Sheet the statements replace the lines in place: Back and Escape return focus to the button', async () => {
  const restore = installDocument('', { focus: true });
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  const walk = (n) => [n, ...(n.childNodes || []).flatMap(walk)];
  const props = (n) => Object.entries(n).find(([k]) => k.startsWith('__reactProps$'))?.[1] || {};
  const byId = (id) => walk(container).find((n) => props(n)['data-testid'] === id);
  try {
    // As FundDirectory.jsx calls it: `proposed` alone.
    await act(async () => { root.render(React.createElement(MemoryRouter, null, React.createElement(ProposedFields, { proposed: PROPOSED }))); });
    await act(async () => { props(byId('fund-sources-investment_stage')).onClick(); });
    assert.ok(byId('fund-proposed-fields-statements'), 'the statements replace the lines');
    assert.equal(byId('fund-proposed-fields'), undefined);
    assert.equal(byId('fund-statements-sheet'), undefined, 'never a second Sheet');
    await act(async () => { props(byId('fund-statements-back')).onClick(); });
    assert.ok(byId('fund-proposed-fields'));
    assert.equal(document.activeElement, byId('fund-sources-investment_stage'), 'Back returns focus to the button');
    // Escape goes Back first and is kept from the Sheet (it would close it).
    await act(async () => { props(byId('fund-sources-initial_cheque') || byId('fund-sources-investment_geography')).onClick(); });
    let prevented = false;
    // Mutation checked: drop preventDefault → the Sheet's own Escape would close it.
    await act(async () => { props(byId('fund-proposed-fields-statements')).onKeyDown({ key: 'Escape', preventDefault() { prevented = true; }, stopPropagation() {} }); });
    assert.equal(prevented, true);
    assert.ok(byId('fund-proposed-fields'), 'Escape went Back');
    assert.equal(document.activeElement, byId('fund-sources-investment_geography'));
  } finally {
    await act(async () => root.unmount());
    restore();
  }
});

test('the cheque in the source’s words: an average is an average, a lower bound a lower bound, a bare symbol names no currency', () => {
  const avg = chequeWording(money('average first cheque $340k', A('2025-01-01'), { qualifier: 'average_first', point_cents: 34_000_000, currency_basis: 'symbol_only' }));
  // Mutation checked: map average_first to 'Lower bound' → the tag reads Lower bound.
  assert.deepEqual([avg.wording, avg.qualifier, avg.normalised], ['average first cheque $340k', 'Average first cheque', null]);
  // A $ with no stated code: no currency name, and never US dollars.
  assert.deepEqual(avg.currency, { state: 'not_verified', text: 'Currency not verified', reason: 'A currency symbol only' });
  const low = chequeWording(money('from $1.3m', A('2025-01-01'), { qualifier: 'lower_bound', min_cents: 130_000_000, currency_basis: 'symbol_only' }));
  assert.deepEqual([low.qualifier, low.normalised], ['Lower bound', null]);
  // A lower bound in a named currency is still not a range.
  assert.equal(chequeWording(money('from €1m', A('2025-01-01'), { qualifier: 'lower_bound', min_cents: 100_000_000, currency: 'EUR', currency_basis: 'stated', currency_verified: true })).normalised, null);
  // Both ends in a named currency: main's text beside the wording.
  const range = chequeWording(money('€1m to €4m', A('2025-01-01'), { qualifier: 'range', min_cents: 100_000_000, max_cents: 400_000_000, currency: 'EUR', currency_basis: 'stated', currency_verified: true }));
  // Mutation checked: offer a normalised range for a symbol-only currency → '$45k–$95k' gets one.
  assert.equal(range.normalised, chequeText({ min_cents: 100_000_000, max_cents: 400_000_000, currency: 'EUR' }));
  assert.equal(range.normalised, '€1m–€4m');
  assert.equal(chequeWording(money('$45k–$95k', A('2025-01-01'), { qualifier: 'range', min_cents: 4_500_000, max_cents: 9_500_000, currency_basis: 'symbol_only' })).normalised, null);
  assert.deepEqual(range.currency, { state: 'named', text: 'EUR · named by the source', reason: null });
  assert.equal(currencyState({ currency: null, currency_basis: 'not_stated' }).text, 'Currency not stated');
  // A code the read does not mark verified is never named.
  assert.equal(currencyState({ currency: 'USD', currency_verified: false, currency_basis: 'symbol_only' }).state, 'not_verified');
  const worded = chequeWording(money('six figures, more for repeat founders?', A('2025-01-01'), { review_flags: ['trailing_question_mark'] }));
  assert.deepEqual([worded.qualifier, worded.flags], ['As worded', ['The amount ends in a question mark']]);
  assert.deepEqual(['range', 'typical', 'average_first', 'lower_bound', 'upper_bound', 'exact', 'as_stated'].map((q) => qualifierTag(q)),
    ['Range', 'Typical', 'Average first cheque', 'Lower bound', 'Upper bound', 'Exact amount', 'As worded']);
  // On the page: the wording and its tag; never "from", "up to" or a range made from an average.
  const { html } = render(ready());
  const cheque = renderedText(section(html, 'fund-proposed-fields'));
  assert.match(cheque, /Initial chequeaverage first cheque €2\.2mAverage first chequeEUR · named by the source/);
  assert.doesNotMatch(cheque, /from €2\.2m|up to €2\.2m|€2\.2m–/);
  const aum = renderedText(section(html, 'fund-money-manager_aum'));
  assert.match(aum, /\$610m across four fundsAs wordedCurrency not verified · A currency symbol only/);
  assert.doesNotMatch(aum, /USD|US\$|dollar/);
  assert.match(renderedText(section(html, 'fund-money-revenue_threshold')), /ARR above \$500kLower bound/);
});

test('a min and max cheque in a named currency, with no statements, reads exactly as on main', () => {
  const main = { status: 'recorded', value: { min_cents: 50_000_000, max_cents: 300_000_000, currency: 'EUR' }, provenance: A('2023-09-25') };
  // Mutation checked: read the main shape through the statement path → state 'not_recorded'.
  assert.deepEqual(proposedRows({ initial_cheque: main }, ['initial_cheque'])[0], {
    key: 'initial_cheque', label: 'Initial cheque', state: 'recorded', text: '€500k–€3m', chip: 'Sample Source A · reported 25 Sep 2023', provenance: main.provenance, statements: [], past: [],
  });
  assert.equal(proposedRows({ initial_cheque: { ...main, value: { min_cents: null, max_cents: 200_000_000, currency: 'USD' } } }, ['initial_cheque'])[0].text, 'up to US$2m');
  const reason = 'No source states where this vehicle invests. Headquarters is where the manager is based.';
  assert.deepEqual(proposedRows({ investment_geography: { status: 'not_recorded', reason } }, ['investment_geography'])[0].reason, reason);
  // A fund with no new statements: the profile draws none of the new cards and keeps main's lines.
  const { text: t, html } = render(ready({ ...ITEM, proposed: { initial_cheque: main, investment_stage: { status: 'not_recorded', reason: 'The directory records no investment stage for this vehicle.' }, investment_geography: { status: 'not_recorded', reason } } }));
  assert.match(t, /Initial cheque€500k–€3m Sample Source A · reported 25 Sep 2023/);
  assert.doesNotMatch(html, /fund-other-statements|fund-money|fund-past-statements|fund-sources-/);
});

test('each new field: recorded with a chip, Not recorded with its reason, or Unavailable', () => {
  const { html } = render(ready());
  const other = renderedText(section(html, 'fund-other-statements'));
  assert.match(other, /Lead preferenceLeads or co-leads the roundSample Source B · reported 2 Mar 2026/);
  assert.match(other, /Traction requirementNot recordedNo source states a traction requirement for this vehicle\./);
  // Mutation checked: read an unavailable field as not recorded → "Not recorded" under Interests.
  assert.match(other, /InterestsUnavailableThis field could not be read just now\./);
  assert.match(other, /Date last raisedSeptember 2025Sample Source B · reported 2 Mar 2026As the source dates it\. Not the vintage\./);
});

test('a description is plain text: an address in it makes no link and no mailto', () => {
  const { html } = render(ready());
  const card = section(html, 'fund-description');
  assert.match(renderedText(card), /Write to partners@invented\.example or visit https:\/\/invented\.example\/pitch for more\./);
  // Mutation checked: wrap the wording in <a href> → this fails.
  assert.doesNotMatch(card, /mailto:|href="https:\/\/invented\.example\/pitch/);
  assert.doesNotMatch(html, /mailto:/);
  // Not served → no card at all (FND-P14 C is conditional).
  const none = render(ready({ ...ITEM, proposed: { ...PROPOSED, description: NR('No source whose terms allow republishing describes this vehicle.') } }));
  assert.doesNotMatch(none.html, /fund-description/);
});

test('five kinds of money, each under its own label; no round amount', () => {
  const { html } = render(ready());
  const card = renderedText(section(html, 'fund-money'));
  // Mutation checked: show the stated capital in the reported size row → the order below breaks.
  assert.match(card, /Reported sizeThe vehicle[^]*US\$90m USD[^]*Stated fund capitalThe vehicle[^]*€150m target, first close at €140m[^]*Manager AUMThe firm[^]*\$610m across four funds[^]*Revenue thresholdA company[^]*ARR above \$500k[^]*Initial chequeThe vehicle, into one company[^]*average first cheque €2\.2m/);
  assert.doesNotMatch(card, /round/i);
  // The fact strip's reported size is the row's own figure, never the stated capital.
  assert.match(renderedText(section(html, 'fund-fact-strip')), /^Reported sizeUS\$90m USD/);
});

test('a manager record and a record of unknown kind are never titled or worded as a vehicle', () => {
  const VEHICLE_WORDS = /Fund vehicle|How this vehicle invests|Managed by|Vehicles by this manager|This vehicle|Reported size of this vehicle/;
  const managerItem = { ...ITEM, record_kind: 'manager', fund_size_cents: null, size_currency: null, fund_year: null,
    proposed: { ...PROPOSED, manager_name: NR('No source names the manager of this vehicle.'), initial_cheque: NR('No source states an initial cheque for this vehicle.') } };
  const mgr = render(ready(managerItem, { ...HISTORY, manager: null })).text;
  // Mutation checked: keep the hardcoded 'Fund vehicle · public directory' eyebrow → this fails.
  assert.doesNotMatch(mgr, VEHICLE_WORDS);
  assert.match(mgr, /Manager · public directoryInvented Fund IIManager record · HQ Nowhere City/);
  assert.match(mgr, /Reported sizeNot applicableA manager record is not one vehicle\./);
  assert.match(mgr, /How this manager invests/);
  assert.match(mgr, /Initial chequeNot applicableCheques are stated per vehicle\./);
  assert.match(mgr, /Vehicles in the directory/);
  for (const k of [undefined, null, 'syndicate']) {
    const t = render(ready({ ...ITEM, record_kind: k }, { ...HISTORY, manager: null })).text;
    assert.doesNotMatch(t, VEHICLE_WORDS, `kind ${k}`);
    assert.match(t, /Kind not recorded · public directory/);
    assert.match(t, /How this record invests/);
  }
  assert.equal(kindOf({ record_kind: 'vehicle' }).eyebrow, 'Fund vehicle');
  assert.equal(recordLine({ record_kind: 'accelerator', proposed: {}, fund_year: 2024 }), 'Manager not recorded · vintage 2024');
});

test('a past statement sits apart from the current mandate', () => {
  const { html } = render(ready());
  const past = renderedText(section(html, 'fund-past-statements'));
  assert.match(past, /Earlier statements not the current mandate/);
  assert.match(past, /Initial cheque€2m to €6mRangeOld statementEarlier statement/);
  assert.match(past, /Period 1 Jan 2019 to 31 Dec 2021 · a statement about the past/);
  // Mutation checked: list past_statements with the current ones → "€2m to €6m" appears in the mandate.
  assert.doesNotMatch(renderedText(section(html, 'fund-proposed-fields')), /€2m to €6m/);
  // A field with only past statements reads Not recorded with the read's reason.
  const only = fieldView('investment_stage', NR('Every statement a source made about this is marked as history; none is current.', { past_statements: [text('Series A and B', A('2021-01-11'), { period_start: '2019-01-01', period_end: '2021-12-31' })] }));
  assert.deepEqual([only.state, only.past.length], ['not_recorded', 1]);
});

test('the Old mark follows the read’s flag, whatever the browser’s clock says', () => {
  const RealDate = globalThis.Date;
  const shift = (iso) => {
    globalThis.Date = class extends RealDate {
      constructor(...a) { super(...(a.length ? a : [iso])); }
      static now() { return new RealDate(iso).getTime(); }
    };
  };
  const withOld = (old) => ({ ...ITEM, proposed: { ...PROPOSED, lead_preference: field([text('Leads the round', A('2020-01-01'), { old })]) } });
  try {
    // Mutation checked: measure age from Date.now() → 2045 marks the un-flagged statement Old.
    shift('2045-01-01T00:00:00Z');
    assert.doesNotMatch(renderedText(section(render(ready(withOld(false))).html, 'fund-other-statements')), /Old statement/);
    shift('2020-06-01T00:00:00Z');
    assert.match(renderedText(section(render(ready(withOld(true))).html, 'fund-other-statements')), /Leads the roundOld statement/);
    assert.doesNotMatch(renderedText(section(render(ready(withOld(null))).html, 'fund-other-statements')), /Old statement/);
  } finally {
    globalThis.Date = RealDate;
  }
});

test('no contact key is ever drawn, wherever a payload puts one', () => {
  const CONTACT = {
    contact_name: 'Pat Invented', contact_email: 'pat.invented@person.example', email: 'p.i@person.example', phone: '+00 0000 000000',
    contact_phone: '+00 1111 111111', personal_linkedin: 'https://social.example/in/pat-invented', linkedin_profile: 'https://social.example/in/p-i',
    source_record_ref: 'ref-secret-row-7', promoted_by_user_id: 4242, origin: 'secret_origin_marker',
  };
  const withContact = (o) => ({ ...o, ...CONTACT });
  const proposed = Object.fromEntries(Object.entries(PROPOSED).map(([k, v]) => [k, v.statements
    ? withContact({ ...v, statements: v.statements.map((s) => withContact({ ...s, provenance: withContact(s.provenance) })), past_statements: (v.past_statements || []).map(withContact) })
    : withContact(v)]));
  const item = withContact({ ...ITEM, proposed, provenance: withContact(ITEM.provenance) });
  const { html } = render(ready(item, withContact(HISTORY)));
  const sheet = renderToStaticMarkup(React.createElement(MemoryRouter, null, React.createElement(FundDirectoryView, {
    query: EMPTY_QUERY, onQuery() {}, search: '', onSearch() {}, facets: null, onSelect() {}, onClose() {},
    result: { loading: false, error: null, data: { items: [item], total: 1, limit: 25, offset: 0, sources: [], removed_sources: [] } },
    selected: item, onAdd() {}, drawer: { loading: false, error: null, data: { item, history: HISTORY } },
  })));
  // Mutation checked: render every key of a statement → each value below appears.
  for (const out of [html, sheet]) {
    for (const v of Object.values(CONTACT)) assert.ok(!out.includes(String(v)), `${v} is drawn`);
    assert.doesNotMatch(out, /Pat Invented|person\.example|social\.example|tel:/);
  }
});

test('a failed read says Unavailable: the whole fund, or only what the sources state', () => {
  assert.match(render({ loading: false, error: 'down', status: 503, data: null }).text, /UnavailableRead failedThis fund could not be read\./);
  const proposed = Object.fromEntries(Object.keys(PROPOSED).map((k) => [k, UN]));
  const { html, text: t } = render(ready({ ...ITEM, proposed }));
  // Mutation checked: drop the banner → no alert.
  assert.match(section(html, 'fund-statements-unavailable'), /role="alert"/);
  assert.match(t, /What the sources state could not be read just now\.[^]*Try again/);
  assert.match(t, /Investment stageUnavailableThis field could not be read just now\./);
  assert.doesNotMatch(renderedText(section(html, 'fund-other-statements')), /Not recorded/);
  // The row's own facts still show.
  assert.match(t, /Reported sizeUS\$90m USD/);
});

test('the detail Sheet shows the same statements for the fields it lists, through ProposedFields', () => {
  const html = renderToStaticMarkup(React.createElement(MemoryRouter, null, React.createElement(FundDirectoryView, {
    query: EMPTY_QUERY, onQuery() {}, search: '', onSearch() {}, facets: null, onSelect() {}, onClose() {},
    result: { loading: false, error: null, data: { items: [ITEM], total: 1, limit: 25, offset: 0, sources: [], removed_sources: [] } },
    selected: ITEM, onAdd() {}, drawer: { loading: false, error: null, data: { item: ITEM, history: HISTORY } },
  })));
  const fields = renderedText(section(html, 'fund-proposed-fields'));
  assert.match(fields, /Investment stageSources disagree · the latest reported leadsLatestSeed only/);
  assert.match(fields, /Initial chequeaverage first cheque €2\.2mAverage first cheque/);
  assert.match(html, /data-testid="fund-sources-investment_stage"[^>]*>|aria-label="2 sources state the investment stage\. Open the statements"/);
});
