/**
 * #7009 (B5): the five public pages that quote the Spin-Out Lab cohort, mounted signed out against one synthetic
 * cohort (`_spinoutCohort7009.mjs`), compared by what each page prints.
 *
 * Plain tests hold today and must keep holding:
 *   - every page that prints a date, a place count or week names prints the cohort's own;
 *   - no page prints the Worker's default count (25) or a typed one;
 *   - a failed or blank read prints no cohort value on a page that reads the record.
 *
 * `todo` tests are #7009's acceptance not yet met on main. Each names the page and what it prints now. D7009 (WB-01,
 * WB-02, WB-05, WB-07) and D7009 part 2 (WB-03, WB-04, WB-06, WB-08) turned every one those boards settle into a plain
 * test. The owner settled the brief's date style (2026-12-23). The three left are about the home page (#7006).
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

test('D7009: the Lab page prints the cohort\'s start, deadline and places, and names it as the record does', () => {
  const days = datesIn(open.lab).map((d) => d.day);
  assert.ok(days.includes(DAYS.start) && days.includes(DAYS.deadline), 'the Lab page prints the start and the deadline');
  assert.deepEqual([...new Set(placesIn(open.lab))], [PLACES]);
  assert.deepEqual(cohortNamesIn(open.lab), [COHORT_NAME]);
  assert.match(open.lab, /Apply to March 2031/);
});

test('D7009: a closed answer is not a failed read on the Lab page, and a failed read is not a closed one', () => {
  // The hero, up to the starting points (the fixture serves no graduates list, which rightly reads Unavailable below).
  const hero = (t) => t.slice(0, t.indexOf('Three starting points'));
  assert.match(hero(texts.closed.lab), /Applications are closed\./);
  assert.doesNotMatch(hero(texts.closed.lab), /Unavailable/);
  assert.match(hero(texts.unavailable.lab), /Unavailable/);
  assert.match(hero(texts.unavailable.lab), /not a statement that applications are closed/);
  assert.doesNotMatch(texts.unavailable.lab, /Applications are closed\./);
});

test('D7009: blank cohort fields say Not recorded, and places the Worker could not read say Unavailable', () => {
  assert.match(texts.blank.lab, /Apply by\s+—?\s*Not recorded/);
  assert.match(texts.placesUnreadable.lab, /Places\s+\S*\s*Unavailable/);
});

test('every page names the cohort as the record does', { todo: 'home prints "Cohort 54" (openCohortCopy counts from COHORT_BASE); the other four print "March 2031"' }, () => {
  for (const name of NAMES) assert.deepEqual(cohortNamesIn(open[name]), [COHORT_NAME], `${name} names the cohort`);
});

test('every page prints the start, the deadline and the places', { todo: 'home prints no start date (the Lab page prints all three since D7009)' }, () => {
  for (const name of NAMES) {
    const days = datesIn(open[name]).map((d) => d.day);
    assert.ok(days.includes(DAYS.start), `${name} prints the start`);
    assert.ok(days.includes(DAYS.deadline), `${name} prints the deadline`);
    assert.deepEqual([...new Set(placesIn(open[name]))], [PLACES], `${name} prints the places`);
  }
});

test('every page prints a date in one style', () => {
  const styles = new Set(NAMES.flatMap((name) => datesIn(open[name]).map((d) => d.style)));
  assert.equal(styles.size, 1, `date styles: ${[...styles].join(', ')}`);
});

/* D7009 part 2 settles the week names: WB-04 draws the programme card with none and links the page that has all four. */
test('home, the Lab page and the brief print the four week names; the Events and Resources card prints none and links the programme', () => {
  for (const name of ['home', 'lab', 'brief']) assert.deepEqual(weekNamesIn(open[name]), WEEK_NAMES, `${name}'s week names`);
  for (const name of ['events', 'resources']) {
    assert.deepEqual(weekNamesIn(open[name]), [], `${name} prints week names the card does not carry`);
    assert.match(open[name], name === 'events' ? /See the programme →/ : /How the Lab works/, `${name} links the page that names the weeks`);
  }
});

test('D7009 part 2 and D7011: Events prints the card and Resources its own band, and both say the same of every state of the read', () => {
  // The fixture joins text nodes with a space, so "four-week" (a computed word) reads "four -week".
  const card = (page) => { const t = page.replace(/ -week/g, '-week'); return t.slice(t.search(/(Applications (open|closed) )?Spin-Out Lab( · March 2031)? A four-week programme/), t.indexOf('See the programme →')); };
  for (const state of Object.keys(texts)) {
    assert.ok(card(texts[state].events).length > 60, `${state}: the card is on /events`);
    assert.doesNotMatch(texts[state].resources, /See the programme →/, `${state}: the hub draws no second design of the card`);
  }
  assert.match(card(open.events), /^Applications open Spin-Out Lab · March 2031 .*Starts March 1, 2031 · Apply by February 22, 2031 · 17 places/);
  assert.match(card(texts.closed.events), /^Applications closed Spin-Out Lab A four-week .*The next cohort date is not set yet\./);
  assert.match(card(texts.unavailable.events), /^Spin-Out Lab A four-week .*Unavailable.*not a statement that applications are closed\..*Try again/);
  assert.match(card(texts.blank.events), /Starts Not recorded · Apply by Not recorded · Places Not recorded/);
  assert.match(card(texts.placesUnreadable.events), /Places Unavailable/);
  // The hub's band (WS-01), and its line or box when no cohort is open or the read failed.
  const hub = Object.fromEntries(Object.entries(texts).map(([state, t]) => [state, t.resources]));
  assert.match(hub.open, /applications open The March 2031 cohort Starts March 1, 2031 · applications close February 22, 2031 · 17 places/);
  assert.match(hub.closed, /Spin-Out Lab .*Applications are closed\. The next cohort date is not set yet\./);
  assert.match(hub.unavailable, /Unavailable.*not a statement that applications are closed\..*Try again/);
  assert.match(hub.blank, /Starts Not recorded · applications close Not recorded · places Not recorded/);
  assert.match(hub.placesUnreadable, /places unavailable/);
  for (const state of ['closed', 'unavailable']) assert.doesNotMatch(hub[state], /applications open|Apply to the cohort/, `${state}: the hub offers no application`);
  assert.doesNotMatch(hub.unavailable, /Applications are closed\./, 'a failed read is not a closed cohort');
});

test('D7009 part 2: the Lab page, the brief, Events and Resources name the cohort and print its start, deadline and places alike', () => {
  for (const name of NAMES.filter((n) => n !== 'home')) {
    const days = datesIn(open[name]).map((d) => d.day);
    assert.deepEqual(cohortNamesIn(open[name]), [COHORT_NAME], `${name} names the cohort as the record does`);
    assert.ok(days.includes(DAYS.start) && days.includes(DAYS.deadline), `${name} prints the start and the deadline`);
    assert.deepEqual([...new Set(placesIn(open[name]))], [PLACES], `${name} prints the places`);
  }
});

test('home prints no cohort date while the cohort read fails', { todo: 'home prints the deadline from its own browser calculation even when GET /spinout-lab/brief fails' }, () => {
  assert.deepEqual(datesIn(texts.unavailable.home).filter((d) => cohortDays.includes(d.day)), []);
});

test('signed out, the Lab page says neither "arsenal" nor "gates"', () => {
  assert.doesNotMatch(open.lab, /\barsenal\b/i);
  assert.doesNotMatch(open.lab, /\bgates?\b/i);
});

test('with no open cohort, the Lab page\'s first action is "Read the programme brief"', () => {
  const lab = texts.closed.lab;
  const brief = lab.indexOf('Read the programme brief');
  const apply = lab.search(/Apply to the next cohort|Apply to the .* cohort/);
  assert.ok(brief >= 0, 'the brief is offered');
  assert.ok(apply < 0 || brief < apply, 'the brief comes before any apply action');
});

test('a selected starting-point card says "Selected" in words', () => {
  assert.match(open.lab, /\bSelected\b/);
});
