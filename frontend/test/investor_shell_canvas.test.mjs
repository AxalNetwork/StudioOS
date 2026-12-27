/**
 * Pins investor zone archetypes and taglines to the Pages · Investor * canvases
 * and the Investor LP Canvas artboard headings. The shell config is the single
 * source of truth ZoneNav and future archetype badges read from; drift here
 * means the nav advertises the wrong page type.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { SHELLS } from '../src/workspaces/shellConfig.js';

const investor = SHELLS.investor;

const archetypeLabel = (zone) => zone.archetype?.label;

test('investor bucket taglines match the Investor LP Canvas headings', () => {
  const expected = {
    Deals: 'Find and close investments',
    Portfolio: 'Know how my investments are doing',
    'My fund': 'Run my fund',
    Network: 'Work my relationships',
    Research: 'Go deep before money moves',
  };
  for (const row of investor.rows.filter((r) => r.kind === 'bucket')) {
    assert.equal(row.tagline, expected[row.label],
      `${row.label} tagline drifted from the canvas`);
  }
});

test('investor Deals zones match Pages · Investor Deals (ID2–ID4; ID1 Pipeline retired into Deal flow, D1243)', () => {
  const deals = investor.rows.find((r) => r.label === 'Deals');
  assert.deepEqual(deals.zones.map((z) => [z.slug, archetypeLabel(z)]), [
    ['screening', 'ANALYTICS'],
    ['commit', 'LEDGER'],
    ['closing', 'COLLECTION'],
  ]);
});

test('investor Portfolio lists Performance between Reports and Value-add', () => {
  const portfolio = investor.rows.find((r) => r.label === 'Portfolio');
  assert.deepEqual(portfolio.zones.map((z) => [z.slug, archetypeLabel(z)]), [
    ['positions', 'LEDGER'],
    ['updates', 'FEED'],
    ['performance', 'ANALYTICS'],
    ['value-add', 'FEED'],
  ]);
});

test('investor Fund zones match Pages · Investor Fund (IF1–IF4)', () => {
  const fund = investor.rows.find((r) => r.label === 'My fund');
  assert.deepEqual(fund.zones.map((z) => [z.slug, archetypeLabel(z)]), [
    ['lps', 'COLLECTION'],
    ['calls', 'LEDGER'],
    ['ledger', 'LEDGER'],
    ['reporting', 'COLLECTION'],
  ]);
});

test('investor Network zones match Pages · Investor Network (IN1–IN3)', () => {
  const network = investor.rows.find((r) => r.label === 'Network');
  assert.deepEqual(network.zones.map((z) => [z.slug, archetypeLabel(z)]), [
    // D9025 (#9025): People, the shared directory, first after the Overview (D7676 Q1, answer A).
    ['people', 'COLLECTION'],
    ['relationships', 'MATCH ENGINE'],
    ['introductions', 'FEED'],
    ['organizations', 'COLLECTION'],
  ]);
});

test('investor Research zones match Pages · Investor Research (IR1–IR5)', () => {
  const research = investor.rows.find((r) => r.label === 'Research');
  assert.deepEqual(research.zones.map((z) => [z.slug, archetypeLabel(z)]), [
    // D9744 (#9744): My Research first, as the founder's, for RS-15 B (#6913: "Shell and route change (D5157)").
    ['projects', 'COLLECTION'],
    ['ask', 'FEED'],
    ['diligence', 'COLLECTION'],
    ['benchmarking', 'ANALYTICS'],
    // D8821 (#8821): Geographies opens inside Markets; it is no longer a pill of its own (D546).
    ['markets', 'ANALYTICS'],
    ['library', 'COLLECTION'],
  ]);
});

test('investor accent stays indigo, not seam cyan', () => {
  assert.equal(investor.accent, 'investor');
  assert.equal(SHELLS.investor.rows[0].kind, 'link');
  // Guard against accidental import of seam hue into ACCENT — checked elsewhere
  // too, but investor is the licence this task cares about.
  const config = readFileSync(resolve(process.cwd(), 'frontend/src/workspaces/shellConfig.js'), 'utf8');
  const accentBlock = /investor: \{ ink: '([^']+)'/.exec(config);
  assert.ok(accentBlock, 'ACCENT.investor missing');
  assert.equal(accentBlock[1], '#4f46e5', 'investor accent must stay indigo-600 per canvas I1');
});

test('D1424 (#3700): each investor zone header fills the primary D1424 names, or none', async () => {
  // The decision's per-zone table. Screening, Commit, Positions, Accounting
  // and the Network and Research zones other than Ask have no live first step
  // (Reporting gained one with #6230: New reporting period); the Deals root's "Set your thesis" is drawn by DealFlow while
  // no deal is in the flow, so it has no table row.
  const { INVESTOR_ZONE_ACTIONS } = await import('../src/workspaces/investorZoneActions.js');
  const primaries = Object.fromEntries(Object.entries(INVESTOR_ZONE_ACTIONS)
    .map(([zone, rows]) => [zone, rows.filter((r) => r.primary).map((r) => r.label)])
    .filter(([, labels]) => labels.length));
  assert.deepEqual(primaries, {
    'deals/closing': ['Record wire'],
    'funds/lps': ['Add LP'],
    'funds/calls': ['New call'],
    'funds/reporting': ['New reporting period'],
    // D6257 (#6257, NW3.1): the Introductions zone's request sheet.
    'network/introductions': ['Request an intro'],
    'portfolio/updates': ['Chase all overdue'],
    'portfolio/value-add': ['Log support'],
    'research/ask': ['New brief'],
    // D7171 part 2 (D7036 RMD-08): the investor's Markets header leads with Edit thesis.
    'research/markets': ['Edit thesis'],
  });
  for (const none of ['deals/screening', 'deals/commit', 'portfolio/positions', 'funds/ledger']) {
    assert.ok(INVESTOR_ZONE_ACTIONS[none], `${none} left the table`);
  }
});
