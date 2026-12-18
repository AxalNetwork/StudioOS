/**
 * #7009 (B5): the five public pages that quote the Spin-Out Lab cohort, mounted signed out against one synthetic
 * cohort (`_spinoutCohort7009.mjs`), compared by what each page prints.
 *
 * Plain tests hold today and must keep holding:
 *   - every page that prints a date, a place count or week names prints the cohort's own;
 *   - no page prints the Worker's default count (25) or a typed one;
 *   - a failed or blank read prints no cohort value on a page that reads the record.
 *
 * `todo` tests are #7009's acceptance not yet met on main. Each names the page and what it prints now. The WB-01 to
 * WB-08 build (after the #6979 canvas lands) turns each into a plain test, so a todo never hides a regression.
 *
 * Run with:
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/spinout_cohort_pages_7009.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { PAGES, DAYS, PLACES, WEEK_NAMES, COHORT_NAME, pageText, datesIn, placesIn, weekNamesIn, cohortNamesIn } from './_spinoutCohort7009.mjs';

const NAMES = Object.keys(PAGES);
const texts = {};
for (const state of ['open', 'closed', 'blank', 'placesUnreadable', 'unavailable']) {
  texts[state] = {};
  for (const name of NAMES) texts[state][name] = await pageText(name, state);
}
const open = texts.open;
const cohortDays = Object.values(DAYS);

test('the fixture is the March 2031 cohort, with seventeen places and four named weeks', () => {
  assert.deepEqual(DAYS, { start: '2031-03-01', deadline: '2031-02-22', end: '2031-03-29' });
  assert.equal(PLACES, 17);
  assert.deepEqual(WEEK_NAMES, ['Test demand', 'Build', 'Pitch', 'Prepare to raise']);
});

test('every date a page prints for the open cohort is its start, deadline or end', () => {
  for (const name of NAMES) {
    const stray = datesIn(open[name]).filter((d) => !cohortDays.includes(d.day));
    assert.deepEqual(stray, [], `${name} prints a date that is not the cohort's`);
  }
});

test('all five pages print the same application deadline', () => {
  for (const name of NAMES) {
    assert.ok(datesIn(open[name]).some((d) => d.day === DAYS.deadline), `${name} prints the deadline ${DAYS.deadline}`);
  }
});

test('every place count a page prints is the record\'s 17, never the default 25', () => {
  for (const name of NAMES) {
    for (const n of placesIn(open[name])) assert.equal(n, PLACES, `${name} prints ${n} places`);
  }
});

test('a page that prints week names prints all four, in the programme\'s order', () => {
  for (const name of NAMES) {
    const shown = weekNamesIn(open[name]);
    if (shown.length) assert.deepEqual(shown, WEEK_NAMES, `${name}'s week names`);
  }
});

test('a failed or blank read prints no cohort date or place count on a page that reads the record', () => {
  for (const state of ['unavailable', 'blank']) {
    for (const name of NAMES.filter((n) => n !== 'home')) {
      assert.deepEqual(datesIn(texts[state][name]).filter((d) => cohortDays.includes(d.day)), [], `${name} (${state}) prints a cohort date`);
      assert.deepEqual(placesIn(texts[state][name]), [], `${name} (${state}) prints a place count`);
    }
  }
  for (const name of NAMES) assert.deepEqual(placesIn(texts.placesUnreadable[name]), [], `${name} prints a count the Worker could not read`);
});

/* ── #7009 acceptance not yet met on main: each todo names what the page prints today. ── */

test('every page names the cohort as the record does', { todo: 'home prints "Cohort 54" (openCohortCopy counts from COHORT_BASE); the other four print "March 2031"' }, () => {
  for (const name of NAMES) assert.deepEqual(cohortNamesIn(open[name]), [COHORT_NAME], `${name} names the cohort`);
});

test('every page prints the start, the deadline and the places', { todo: 'home prints no start date; the signed-out Lab page prints no place count' }, () => {
  for (const name of NAMES) {
    const days = datesIn(open[name]).map((d) => d.day);
    assert.ok(days.includes(DAYS.start), `${name} prints the start`);
    assert.ok(days.includes(DAYS.deadline), `${name} prints the deadline`);
    assert.deepEqual([...new Set(placesIn(open[name]))], [PLACES], `${name} prints the places`);
  }
});

test('every page prints a date in one style', { todo: 'the brief prints "1 Mar 2031" (zoneTime dateInZone, en-GB); the others print "March 1, 2031" (cohortDateLabel)' }, () => {
  const styles = new Set(NAMES.flatMap((name) => datesIn(open[name]).map((d) => d.style)));
  assert.equal(styles.size, 1, `date styles: ${[...styles].join(', ')}`);
});

test('every page prints the four week names', { todo: 'Events and Resources print no week names; the canvas decides whether the programme card carries them' }, () => {
  for (const name of NAMES) assert.deepEqual(weekNamesIn(open[name]), WEEK_NAMES, `${name}'s week names`);
});

test('home prints no cohort date while the cohort read fails', { todo: 'home prints the deadline from its own browser calculation even when GET /spinout-lab/brief fails' }, () => {
  assert.deepEqual(datesIn(texts.unavailable.home).filter((d) => cohortDays.includes(d.day)), []);
});

test('signed out, the Lab page says neither "arsenal" nor "gates"', { todo: 'LabIntro prints "the whole arsenal", "The arsenal", "four gates" and "Gate opens on"' }, () => {
  assert.doesNotMatch(open.lab, /\barsenal\b/i);
  assert.doesNotMatch(open.lab, /\bgates?\b/i);
});

test('with no open cohort, the Lab page\'s first action is "Read the programme brief"', { todo: 'LabHero leads with "Apply to the next cohort" whatever the record says, and a closed answer (no cohort) reads "Could not be read" in every row, like a failed read' }, () => {
  const lab = texts.closed.lab;
  const brief = lab.indexOf('Read the programme brief');
  const apply = lab.search(/Apply to the next cohort|Apply to the .* cohort/);
  assert.ok(brief >= 0, 'the brief is offered');
  assert.ok(apply < 0 || brief < apply, 'the brief comes before any apply action');
});

test('a selected starting-point card says "Selected" in words', { todo: 'LabTracks marks the choice with aria-checked and a border only' }, () => {
  assert.match(open.lab, /\bSelected\b/);
});
