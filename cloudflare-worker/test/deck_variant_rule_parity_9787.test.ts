// D9787 (#9787, D4839-p2 ⚑ Q3 A) — the page's copy of the tailoring rule
// (`frontend/src/pages/raise/pitch/variantRule.js`) answers exactly what the
// Worker's (`src/services/decks/variants.ts`) does, on shared fixtures and on
// generated ones. New variant draws the suggested order and the match chips from
// the page copy; Accept then saves with no order and the Worker works it out
// with its own copy, so the two must never disagree.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as worker from '../src/services/decks/variants';
import * as page from '../../frontend/src/pages/raise/pitch/variantRule.js';

const card = (title: string, text = '') => ({ title, blocks: [{ kind: 'text', style: 'body', text }] });
const MASTER = [
  card('[Atlas Orchard]', 'Pre-seed raise'), card('Problem', 'Growers lose 30% of fruit'), card('Solution', 'Sensors'),
  card('Market', 'Agtech is a $12b market'), card('Why now', 'Cheap sensors'), card('Product'), card('Traction', 'Seed pilots on 4 farms'),
  card('Team'), card('Business model', 'SaaS'), card('Competition'), card('Financials'), card('The ask', 'Raising a seed round for agtech growth'),
];

const THESES: unknown[] = [
  { sectors: ['Agtech'], anti_sectors: ['Crypto'], stages: ['Seed'] },
  { sectors: ['agtech '], anti_sectors: [], stages: [] },
  { sectors: [], anti_sectors: ['Agtech'], stages: ['Series A'] },
  { sectors: ['Fintech', 'Health'], anti_sectors: ['Agtech'], stages: ['seed', 'pre_seed'] },
  { sectors: ['AI'], anti_sectors: [], stages: ['Pre seed'] },
  { sectors: ['  ', 7, null, 'x'.repeat(80)], anti_sectors: 'nope', stages: [['Seed']] },
  {},
  null,
  'Agtech',
];
const VENTURES = [
  { sector: 'Agtech', stage: 'Seed' }, { sector: 'agtech', stage: 'pre-seed' }, { sector: null, stage: 'Seed' },
  { sector: 'Fintech', stage: null }, { sector: null, stage: null }, { sector: 'Health care', stage: 'Series_A' },
];
const MASTERS: unknown[][] = [MASTER, [], [card('Only a title', 'agtech seed')], MASTER.slice(0, 5), [null, 'agtech', 42, { seed: true }]];

test('D9787: cleanThesis keeps the same lists', () => {
  for (const t of THESES) assert.deepEqual(page.cleanThesis(t), worker.cleanThesis(t));
});

test('D9787: tailorMatch gives the same chips for every venture and thesis', () => {
  for (const t of THESES) for (const v of VENTURES) {
    const thesis = worker.cleanThesis(t);
    assert.deepEqual(page.tailorMatch(v, thesis), worker.tailorMatch(v, thesis));
  }
});

test('D9787: tailorPlan gives the same order and Lead marks', () => {
  for (const t of THESES) for (const m of MASTERS) {
    const thesis = worker.cleanThesis(t);
    assert.deepEqual(page.tailorPlan(m, thesis), worker.tailorPlan(m, thesis));
  }
  // The fixture the canvas draws: title, then the cards that mention Agtech or Seed, then the rest.
  const plan = page.tailorPlan(MASTER, page.cleanThesis(THESES[0]));
  assert.deepEqual(plan.slide_order, [0, 3, 6, 11, 1, 2, 4, 5, 7, 8, 9, 10]);
  assert.deepEqual(plan.emphasis, { 3: 'lead', 6: 'lead', 11: 'lead' });
});

test('D9787: agrees on generated decks and theses', () => {
  let seed = 9787;
  const rnd = () => { seed = (seed * 1103515245 + 12345) % 2 ** 31; return seed / 2 ** 31; };
  const WORDS = ['Agtech', 'seed', 'Series A', 'fintech', 'AI', 'pre_seed', 'Health care', 'Crypto', 'B2B'];
  const pick = (n: number) => Array.from({ length: Math.floor(rnd() * n) }, () => WORDS[Math.floor(rnd() * WORDS.length)]);
  for (let k = 0; k < 300; k += 1) {
    const thesis = { sectors: pick(4), anti_sectors: pick(3), stages: pick(3) };
    const master = Array.from({ length: Math.floor(rnd() * 14) }, (_, i) => card(`Card ${i}`, pick(3).join(' ')));
    const venture = { sector: rnd() < 0.2 ? null : WORDS[Math.floor(rnd() * WORDS.length)], stage: rnd() < 0.2 ? null : WORDS[Math.floor(rnd() * WORDS.length)] };
    const tw = worker.cleanThesis(thesis);
    assert.deepEqual(page.cleanThesis(thesis), tw);
    assert.deepEqual(page.tailorPlan(master, tw), worker.tailorPlan(master, tw));
    assert.deepEqual(page.tailorMatch(venture, tw), worker.tailorMatch(venture, tw));
  }
});
