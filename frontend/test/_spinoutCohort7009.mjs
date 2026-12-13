/**
 * #7009 (B5): one synthetic Spin-Out Lab cohort and the five public pages that quote it, for the cohort
 * consistency test (`spinout_cohort_pages_7009.test.mjs`) and the WB-01 to WB-08 build that follows the #6979
 * canvas. Every value is synthetic. The clock is fixed, so the home page's browser calculation
 * (`openCohortCopy`) and the Worker's answer describe the same cohort.
 *
 * The open cohort is derived from `resolveOpenCohort` (the browser copy of the Worker's rule, held equal by
 * `spinout_brief_d141.test.mjs`), so its dates are the rule's and not typed here. The place count is 17, not the
 * Worker's default 25, so a page that types or defaults a count shows up.
 */
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { installDocument } from './_contracts_dom.mjs';
import { resolveOpenCohort, PIPELINE_PHASES } from '../src/lib/spinoutLab.js';

const h = React.createElement;

/** 2031-02-10 12:00 in New York: the March 2031 cohort is taking applications. */
export const NOW = Date.parse('2031-02-10T17:00:00Z');
const c = resolveOpenCohort(NOW);
const iso = (ms) => new Date(ms).toISOString();
const day = (ms) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date(ms));

export const PLACES = 17;
/** The calendar days a page may show for the open cohort, in New York time. */
export const DAYS = Object.freeze({ start: day(c.startMs), deadline: day(c.closeMs), end: day(c.endMs) });
export const COHORT_NAME = 'March 2031';
export const WEEK_NAMES = Object.freeze(PIPELINE_PHASES.map((p) => p.name));

const cohort = { name: COHORT_NAME, start_date: iso(c.startMs), end_date: iso(c.endMs), close_at: iso(c.closeMs), places: PLACES };
/** `GET /api/spinout-lab/brief` answers, by state. `null` is an unreadable read (HTTP 500). */
export const BRIEFS = Object.freeze({
  open: { applications_open: true, zone: 'America/New_York', cohort },
  closed: { applications_open: false, zone: 'America/New_York', cohort: null },
  blank: { applications_open: true, zone: 'America/New_York', cohort: { name: COHORT_NAME, start_date: null, end_date: null, close_at: null, places: null } },
  placesUnreadable: { applications_open: true, zone: 'America/New_York', cohort: { ...cohort, places: null, places_unreadable: true } },
  unavailable: null,
});

/** The five pages #7009's acceptance names, as a signed-out visitor reaches them. */
export const PAGES = Object.freeze({
  home: { module: '../src/pages/LandingPage.jsx', at: '/' },
  lab: { module: '../src/pages/SpinoutLabMarketingPage.jsx', at: '/spinout-lab' },
  brief: { module: '../src/pages/SpinoutLabBriefPage.jsx', at: '/spinout-lab/brief' },
  events: { module: '../src/pages/events/PublicEventsPage.jsx', at: '/events' },
  resources: { module: '../src/pages/site/ResourcesPage.jsx', at: '/resources' },
});

const response = (body, status = 200) => ({
  ok: status < 400, status, statusText: status < 400 ? 'OK' : 'Server error',
  headers: { get: () => 'application/json' }, json: async () => body, text: async () => JSON.stringify(body),
});

/** Mount one page signed out, with the clock at NOW and the brief answering `state`; resolves to its text. */
export async function pageText(name, state = 'open') {
  const Page = (await import(PAGES[name].module)).default;
  const restore = installDocument();
  const html = document.documentElement;
  html.classList = { contains: () => false, add() {}, remove() {}, toggle() {} };
  html.dataset = {};
  const make = document.createElement;
  document.createElement = (tag) => Object.assign(make(tag), { remove() { this.parentNode?.removeChild(this); } });
  document.head = document.createElement('head');
  document.head.querySelector = () => null;
  document.head.querySelectorAll = () => [];
  const previous = { fetch: globalThis.fetch, matchMedia: globalThis.matchMedia, now: Date.now, error: console.error };
  Date.now = () => NOW;
  const brief = BRIEFS[state];
  globalThis.fetch = async (u) => (String(u).includes('/spinout-lab/brief')
    ? (brief ? response(brief) : response({ detail: 'synthetic failure' }, 500))
    : response({}));
  globalThis.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  console.error = () => {};
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  const text = (n) => (n?.nodeType === 3 ? n.textContent : n?.childNodes?.length ? n.childNodes.map(text).join(' ') : n?.textContent || '');
  try {
    await act(async () => root.render(h(MemoryRouter, { initialEntries: [PAGES[name].at] }, h(Page))));
    await act(async () => { for (let i = 0; i < 10; i += 1) await new Promise((r) => setImmediate(r)); });
    return text(container).replace(/\s+/g, ' ');
  } finally {
    await act(async () => root.unmount());
    Object.assign(globalThis, { fetch: previous.fetch, matchMedia: previous.matchMedia });
    Date.now = previous.now;
    console.error = previous.error;
    restore();
  }
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const pad = (n) => String(n).padStart(2, '0');
/** Every calendar date a text prints, as `YYYY-MM-DD`, with the style each was printed in. */
export function datesIn(text) {
  const out = [];
  for (const m of text.matchAll(new RegExp(`\\b(${MONTHS.join('|')}) (\\d{1,2}), (\\d{4})\\b`, 'g'))) {
    out.push({ day: `${m[3]}-${pad(MONTHS.indexOf(m[1]) + 1)}-${pad(m[2])}`, style: 'en-US long' });
  }
  for (const m of text.matchAll(new RegExp(`\\b(\\d{1,2}) (${MONTHS.map((x) => x.slice(0, 3)).join('|')}) (\\d{4})\\b`, 'g'))) {
    out.push({ day: `${m[3]}-${pad(MONTHS.findIndex((x) => x.startsWith(m[2])) + 1)}-${pad(m[1])}`, style: 'en-GB short' });
  }
  return out;
}

const WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen',
  'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen', 'twenty', 'twenty-one', 'twenty-two', 'twenty-three',
  'twenty-four', 'twenty-five'];
/** Every place count a text prints ("Places 17", "17 places", "Seventeen places."). */
export function placesIn(text) {
  const out = [];
  for (const m of text.matchAll(/\bPlaces (\d+)\b/g)) out.push(Number(m[1]));
  // Lower-case "places" only: "22 Feb 2031 Places 17" is a date then a label, not 2031 places.
  for (const m of text.matchAll(/\b([A-Za-z-]+|\d+) places\b/g)) {
    const w = m[1].toLowerCase();
    const n = /^\d+$/.test(w) ? Number(w) : WORDS.indexOf(w);
    if (n >= 0) out.push(n);
  }
  return out;
}

/**
 * The week names a text prints as the programme's run of weeks: from the first "Test demand", each next name found
 * after the one before. "Build" and "Pitch" are ordinary words elsewhere on a page, so they count only in that run.
 */
export function weekNamesIn(text) {
  let at = text.indexOf(WEEK_NAMES[0]);
  if (at < 0) return [];
  const out = [];
  for (const n of WEEK_NAMES) {
    const i = text.indexOf(n, at);
    if (i < 0) continue;
    out.push(n);
    at = i + n.length;
  }
  return out;
}

/** How a text names the cohort: "Cohort 54" (a browser count) or the record's month name. */
export function cohortNamesIn(text) {
  return [...new Set([...text.matchAll(/\bCohort (\d+)\b/g)].map((m) => `Cohort ${m[1]}`)
    .concat(text.includes(COHORT_NAME) ? [COHORT_NAME] : []))];
}
