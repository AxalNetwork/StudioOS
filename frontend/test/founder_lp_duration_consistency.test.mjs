/**
 * The Spin-Out Lab's length, one number everywhere: 28 days, the Worker's
 * `SPRINT_DAYS` in cloudflare-worker/src/services/spinoutLabCatalog.ts (D4663) and the Lab's
 * 4-week milestone catalog (spinoutLabCatalog.ts).
 *
 * This test once pinned `/lp/founder` (FounderHomePage.jsx), a campaign page
 * that said "28 days" in its hero and "30 days" three times further down.
 * #2297 removed the `/lp/*` pages, FounderHomePage among them; what remains is
 * the public LandingPage agreeing with the Worker, so a future edit to one and
 * not the other fails loudly.
 *
 * Run with:  node --import ./frontend/test/_deck-loader.mjs --test frontend/test/founder_lp_duration_consistency.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { COHORT_WEEKS } from '../src/lib/spinoutLab.js';

const read = (rel) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');

const LANDING = read('../src/pages/LandingPage.jsx');
const WORKER = read('../../cloudflare-worker/src/services/spinoutLabCatalog.ts');

test('the worker still defines a 28-day sprint — the number this test pins', () => {
  // If this ever changes, every "28" below needs to change with it, not just
  // this one line.
  assert.match(WORKER, /export const SPRINT_DAYS = 28;/);
});

test('the public LandingPage says the Worker\'s 28 days, as weeks read from the Lab constant', () => {
  // D7006: the canvas says "four-week"; the page builds the word from COHORT_WEEKS, so it cannot drift.
  assert.equal(COHORT_WEEKS * 7, Number(/export const SPRINT_DAYS = (\d+);/.exec(WORKER)[1]));
  assert.match(LANDING, /numberWord\(COHORT_WEEKS\)/);
  assert.match(LANDING, /A \{LAB_WEEKS_WORD\}-week programme for founders\./);
  assert.doesNotMatch(LANDING, /\b(?:four|4|28)[\s-](?:weeks?|days?)\b/i);
  assert.doesNotMatch(LANDING, /\b30[\s-]days?\b/i);
});
