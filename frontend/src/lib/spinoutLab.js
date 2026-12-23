/**
 * Spin-Out Lab — the facts both surfaces of `/spinout-lab` read from.
 *
 * WHY THIS FILE EXISTS. The Lab intro renders in two places: logged out
 * (`pages/SpinoutLabMarketingPage.jsx`) and signed in but not yet applied
 * (the `Dashboard` branch of `pages/SpinoutLabPage.jsx`). Both used to import
 * their shared content from `SpinoutLabPage.jsx`, which already imports the
 * marketing page — a two-node import cycle that happened to work. Adding
 * `components/SpinoutLabIntro.jsx`, which both surfaces now render, would have
 * made it a three-node cycle. So the shared facts moved DOWN here, where
 * nothing imports a page, and the cycle is gone.
 *
 * WHAT BELONGS HERE. Cohort calendar math, the jurisdiction table, the four
 * week definitions, and the stats hook — the things that must have exactly one
 * answer no matter which surface asks. Presentation (theme maps, icon sets,
 * section components) stays with the pages.
 *
 * WHAT MUST NOT DRIFT. `resolveOpenCohort` mirrors `resolveApplicationTarget`
 * in `cloudflare-worker/src/services/cohortApplications.ts`. If the worker's
 * window moves and this does not, the page quotes a deadline the API rejects.
 */
import { useEffect, useState } from 'react';
import { spinoutLab } from './api';
import { reportError } from './log';

// ---------------------------------------------------------------------------
// Cohort window helpers (client-side, mirrors Worker math)
// ---------------------------------------------------------------------------
// Base anchor: October 2026 = Cohort 1 — the first cohort that runs with anyone
// in it.
//
// IT SAID MAY 2026, AND THE JUSTIFICATION WAS A MOCK. The old comment read
// "(Cohort 4 = Aug 2026 confirms the sequence)", and "Cohort 4" is a sample
// label off the reference artboard — the same frozen string the brief page and
// the apply page still cite in their own comments. Nothing confirmed anything;
// one design placeholder was read as a record of cohorts that had run, and the
// hero shipped "Apply to Cohort 6" for the first cohort ever offered.
//
// WHAT THE STORE SAYS (studioos-db, 2026-09-09). `cohort_applicants`,
// `spinout_applications` and `advisor_cohort_assignments` are ALL EMPTY, and
// `cohort_cycles` holds four rows the timing cron created on 2026-08-03: August
// marked completed, September active, October scheduled, November scheduled.
// August and September rolled forward on schedule with nobody in them. An empty
// cycle the cron opened and closed is not a cohort anyone attended, so counting
// from it numbered the first real cohort sixth.
//
// The count is still pure arithmetic from this anchor — one cohort a month, no
// table of past cohorts to keep in step. Moving the anchor is the only supported
// way to renumber, and `spinout_lab_intro.test.mjs` reads THIS constant rather
// than keeping its own copy, so the two cannot disagree.
const COHORT_BASE = { year: 2026, month: 10, num: 1 };
export const COHORT_TZ = 'America/New_York'; // Delaware time — DST-correct via Intl

/** How many 7-day weeks a cohort runs. Mirrors the worker's cohort timing. */
export const COHORT_WEEKS = 4;

/** UTC ms of a Delaware wall-clock datetime. Two-pass to handle DST correctly. */
function _wallToUtcMs(year, month, day, h = 0, m = 0, s = 0) {
  const wallAsUtc = Date.UTC(year, month - 1, day, h, m, s);
  const _localAt = (utcMs) => {
    const p = {};
    for (const part of new Intl.DateTimeFormat('en-US', {
      timeZone: COHORT_TZ,
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
    }).formatToParts(new Date(utcMs))) p[part.type] = part.value;
    return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second);
  };
  const offset1 = _localAt(wallAsUtc) - wallAsUtc;
  const guess = wallAsUtc - offset1;
  return wallAsUtc - (_localAt(guess) - guess);
}

/** Ordinal cohort number for a given year/month. */
export function cohortNumFor(year, month) {
  return (year - COHORT_BASE.year) * 12 + (month - COHORT_BASE.month) + COHORT_BASE.num;
}

/**
 * Resolve the cohort currently open for applications.
 * Deadline = 7 days before the 1st of the cohort month at 23:59:59 ET
 * (day -6 in Date.UTC semantics — mirrors resolveApplicationTarget in
 * cloudflare-worker/src/services/cohortApplications.ts).
 * Workspace access is granted automatically at midnight Delaware time on the
 * 1st of the cohort month by the Worker's cohort-timing cron.
 *
 * `endMs` is DERIVED, never typed: the sprint is COHORT_WEEKS × 7 wall-clock
 * days from the start, which is how `services/cohortTiming.ts` lays out the
 * week windows. A hand-written end date is the failure the brief already had
 * once — "Cohort 4 · closes August 1, 2026" frozen in source and simply past
 * by the time anyone read it.
 */
export function resolveOpenCohort(nowMs = Date.now()) {
  const p = {};
  for (const part of new Intl.DateTimeFormat('en-US', {
    timeZone: COHORT_TZ, year: 'numeric', month: '2-digit',
  }).formatToParts(new Date(nowMs))) p[part.type] = part.value;
  let year = Number(p.year), month = Number(p.month);
  // Advance until we find a cycle whose application window is still open.
  for (let i = 0; i < 24; i++) {
    const close = _wallToUtcMs(year, month, -6, 23, 59, 59); // day -6 = 7 days before 1st
    if (close > nowMs) break;
    month += 1;
    if (month > 12) { month = 1; year += 1; }
  }
  const closeMs = _wallToUtcMs(year, month, -6, 23, 59, 59);
  const startMs = _wallToUtcMs(year, month, 1, 0, 0, 0);
  const endMs = _wallToUtcMs(year, month, 1 + COHORT_WEEKS * 7, 0, 0, 0);
  return { year, month, cohortNum: cohortNumFor(year, month), closeMs, startMs, endMs };
}

/** A date label in Delaware time, or in the `zone` a read named, or null. Never an Invalid Date on screen. */
export function cohortDateLabel(ms, opts = { month: 'long', day: 'numeric', year: 'numeric' }, zone = COHORT_TZ) {
  if (ms == null || !Number.isFinite(ms)) return null;
  try {
    return new Date(ms).toLocaleDateString('en-US', { ...opts, timeZone: zone });
  } catch {
    return null;
  }
}

/**
 * The open cohort's number and application deadline, formatted in Delaware
 * time. Shared so the marketing CTA, the intro and the printable brief can
 * never quote different dates for the same cohort. Returns null if the cohort
 * math throws, which every caller renders as a generic "next cohort" line
 * rather than a wrong one.
 */
export function openCohortCopy(nowMs = Date.now()) {
  try {
    const c = resolveOpenCohort(nowMs);
    if (!c) return null;
    return {
      cohortNum: c.cohortNum,
      deadlineLabel: cohortDateLabel(c.closeMs),
      startLabel: cohortDateLabel(c.startMs),
      endLabel: cohortDateLabel(c.endMs),
    };
  } catch {
    return null;
  }
}

/**
 * How many places a cohort has — `cohort.places` from the public
 * `GET /spinout-lab/brief`, the same value the Programme Brief prints.
 *
 * WHERE THE NUMBER LIVES. `cohort_settings.max_cohort_size`, which an admin
 * sets from the cohort console; unset, the worker answers its own default
 * (`DEFAULT_MAX_COHORT_SIZE` in services/cohortApplications.ts). The apply CTA,
 * the apply form and the refused-application note all used to type "8"
 * instead, a number no row held while the stored default was 25.
 *
 * `status` is 'loading', 'ok' or 'error'; `places` is a number only on 'ok'.
 * A caller never prints a count it did not read — on 'error' it says the read
 * failed and offers `retry`.
 */
export function useCohortPlaces() {
  const record = useCohortRecord();
  if (record.status !== 'ok') return { status: record.status, places: null, retry: record.retry, record };
  const n = record.cohort.places;
  // D7009 part 2: `record` is the read itself, so the apply page's stage strip names the cohort without a second read.
  return n == null ? { status: 'error', places: null, retry: record.retry, record } : { status: 'ok', places: n, retry: record.retry, record };
}

/**
 * The places half of a cohort read (`useCohortRecord`'s value), pure: the
 * same answer `useCohortPlaces` gives, for a surface that already holds the
 * record and should not read the brief twice (D6992:
 * `components/site/LabProgramCard.jsx`).
 */
export function placesFromRecord(record) {
  const retry = record?.retry;
  if (record?.status !== 'ok') return { status: record?.status || 'loading', places: null, retry };
  const n = record.cohort?.places;
  return n == null ? { status: 'error', places: null, retry } : { status: 'ok', places: n, retry };
}

/**
 * D385 — the open cohort AS THE SERVER NAMES IT, from the public
 * `GET /spinout-lab/brief`: its name ("November 2026"), start, end,
 * application deadline and places.
 *
 * WHY NOT `openCohortCopy()`. That computes the same dates on the client and
 * numbers the cohort from `COHORT_BASE` ("Cohort 2"), while the Programme
 * Brief, the apply form and every cohort row on the server call it by its
 * month. The landing canvas reads "Apply to {cohort.name}" from the cohort
 * record, so the landing, the brief and the apply form now print one name.
 *
 * Pure half first, so the tests read it without React.
 */
export function cohortRecordFromBrief(r) {
  const c = r?.cohort;
  // D7009: a brief that answered with applications closed and no cohort is a
  // closed programme, not a failed read: it gets a record with `open: false`.
  if ((!c || typeof c !== 'object') && r && typeof r === 'object' && r.applications_open === false) {
    return { open: false, name: null, startLabel: null, endLabel: null, deadlineLabel: null, places: null, placesUnreadable: false, zone: r.zone || null };
  }
  if (!c || typeof c !== 'object') return null;
  const ms = (iso) => { const t = Date.parse(iso || ''); return Number.isFinite(t) ? t : null; };
  const places = Number(c.places);
  return {
    open: r.applications_open !== false && Boolean(c.name),
    name: c.name || null,
    startLabel: cohortDateLabel(ms(c.start_date)),
    endLabel: cohortDateLabel(ms(c.end_date)),
    deadlineLabel: cohortDateLabel(ms(c.close_at)),
    places: c.places != null && Number.isFinite(places) ? places : null,
    // D7009: the Worker says when it could not read the places (D511), which is
    // not the same as a cohort with none set.
    placesUnreadable: r.places_unreadable === true || c.places_unreadable === true,
    zone: r.zone || null,
  };
}

/** `status` is 'loading', 'ok' or 'error'; `cohort` is the record only on 'ok'. */
export function useCohortRecord() {
  const [read, setRead] = useState({ status: 'loading', cohort: null });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let alive = true;
    spinoutLab
      .brief()
      .then((r) => {
        if (!alive) return;
        const cohort = cohortRecordFromBrief(r);
        setRead(cohort ? { status: 'ok', cohort } : { status: 'error', cohort: null });
      })
      .catch((e) => {
        reportError('spinout-lab:cohort-record', e);
        if (alive) setRead({ status: 'error', cohort: null });
      });
    return () => {
      alive = false;
    };
  }, [attempt]);

  const retry = () => {
    setRead({ status: 'loading', cohort: null });
    setAttempt((a) => a + 1);
  };
  return { ...read, retry };
}

/** "25 places", singular-correct. Only ever called with a read number. */
export function placesLabel(places) {
  return `${places} ${places === 1 ? 'place' : 'places'}`;
}

// ---------------------------------------------------------------------------
// The four weeks — one definition, for everyone
// ---------------------------------------------------------------------------
/**
 * THE GATES ARE NOT PER-TRACK. The intro offers three starting points (see
 * `spinoutLabArsenal.js`), and the design that introduced them drew each track
 * its own four gates. The product does not work that way: `MILESTONES` in
 * `cloudflare-worker/src/services/spinoutLabCatalog.ts` is ONE list, enforced
 * identically for every founder in the cohort. Drawing four track-specific
 * gate sets would tell a founder that week 2 asks something it does not ask.
 *
 * So this array stays the single source, every surface renders it, and the
 * intro says out loud that the gates are the same whichever track you pick.
 *
 * Each phase maps 1:1 onto a real backend week, so `backendWeek` is unique per
 * phase — previously Pitch and Fund both claimed week 4, which lit two cards
 * as "active" at once for any founder in their final week.
 *
 * Milestones auto-complete from real product actions (lib/spinoutLabHooks.js)
 * — there is no manual checklist. Items default to Delaware wording;
 * pipelineItemsFor() swaps the jurisdiction-specific lines.
 */
export const PIPELINE_PHASES = [
  {
    name: 'Test demand', days: 'Days 1–7',
    // D7009: the two lines the public Lab page prints for this week (#6979 canvas, WB-01).
    plain: ['Talk to potential customers and record what they say.', 'Write down who your ideal customer is and the problem you solve for them.'],
    desc: 'Problem, customer interviews and market sizing, to a go or no-go decision.',
    backendWeek: 1, color: 'violet',
    gate: 'discovery evidence the record can show',
    items: [
      'Problem/solution definition workshop',
      'Market sizing and TAM analysis',
      'Competitor landscape mapping',
      'Go/no-go decision gate',
    ],
  },
  {
    name: 'Build', days: 'Days 8–14',
    // D7009: the two lines the public Lab page prints for this week (#6979 canvas, WB-01).
    plain: ['Decide what the first version must do, and set goals for it.', 'Build your brand and a landing page that collects interest.'],
    desc: 'MVP scope, a 90-day roadmap, a prototype or landing page, and first drafts of the brand and deck.',
    backendWeek: 2, color: 'teal',
    gate: 'a scope and a surface, both written down',
    items: [
      'MVP scope definition',
      '90-day OKRs and product roadmap',
      'Prototype or landing page live',
      'Brand v1 and pitch deck v1 drafted',
    ],
  },
  {
    name: 'Pitch', days: 'Days 15–21',
    // D7009: the two lines the public Lab page prints for this week (#6979 canvas, WB-01).
    plain: ['Build your pitch deck from what customers told you.', 'Estimate your market size and show where each number comes from.'],
    desc: 'A first venture-readiness score, advisor office hours and a co-founder match.',
    backendWeek: 3, color: 'amber',
    gate: 'a score, and someone who has read it',
    items: [
      'First venture-readiness score',
      'Advisor matching and office-hours cadence',
      'Co-founder match',
      'Warm intro prep with partner network',
    ],
  },
  {
    name: 'Prepare to raise', days: 'Days 22–28',
    // D7009: the two lines the public Lab page prints for this week (#6979 canvas, WB-01).
    plain: ['Record who owns what in the company and plan how you would use the money.', 'Prepare the documents investors ask for and practise the conversation.'],
    desc: 'Cap table, founder vesting and IP assignment, then partner pitch sessions and term-sheet review.',
    backendWeek: 4, color: 'pink',
    gate: 'a raise the record supports',
    items: [
      'Cap table, founder vesting and IP assignment',
      'Partner pitch sessions and term sheet review',
      'Graduate: venture-ready company',
    ],
  },
];

/**
 * D6991 (#6991, owner answer F1 on #6976): the Lab's week names and one line
 * each, for every public surface that names the weeks — the homepage band, the
 * Lab page, the brief and the methodology page's Lab section. No page declares
 * its own. The methodology page's Validate, Build, Raise, Grow are the company
 * lifecycle, not these weeks, and it says so.
 */
export const LAB_WEEKS = Object.freeze(PIPELINE_PHASES.map((p, i) => Object.freeze({
  n: `Week ${i + 1}`, name: p.name, desc: p.desc, days: p.days,
})));

/**
 * Formation has no week of its own (owner answer F1: the week was not named,
 * so it reads "depends on your starting point"). A founder who already has an
 * entity keeps it; one who does not forms it in the Lab. The worker still
 * checks it before the last gate opens: `MILESTONES` week 4 requires
 * `incorporation_completed` (cloudflare-worker/src/services/spinoutLabCatalog.ts).
 */
export const LAB_FORMATION = 'Formation depends on your starting point. Wherever it falls, the Lab checks incorporation and the founder equity filing before its last gate opens.';

/** The formation lines for a jurisdiction: its incorporation and its founder equity filing. */
export function formationItemsFor(jurisdictionKey) {
  const j = labJurisdiction(jurisdictionKey);
  return [j.incLine, j.filingInc];
}

/** A week's items. Formation is not in any week (see LAB_FORMATION and formationItemsFor). */
export function pipelineItemsFor(phase) {
  return phase.items;
}

// ---------------------------------------------------------------------------
// Jurisdictions
// ---------------------------------------------------------------------------
/**
 * Full jurisdiction metadata: entity + equity-filing wording that the hero
 * chips, the Fund-week lines and the deliverables all derive from.
 *
 * SEVEN, not four. Two are live (Delaware, Wyoming); five are marked `soon`
 * and are not selectable. A surface that draws only the four it feels like
 * drawing is quietly telling a founder the other three do not exist.
 */
export const LAB_JURISDICTIONS = [
  {
    key: 'de', label: 'Delaware, USA', entity: 'Delaware C-Corp',
    incLine: 'Delaware C-Corp incorporation', entityDesc: 'Fully incorporated entity with EIN and registered agent.',
    filingBadge: '83(b) Filed', filingName: '83(b) Election', filingInc: '83(b) election filing',
    filingDesc: 'Filed within the 30-day IRS window, with the mailing proof on your 83(b) tracker.',
  },
  {
    key: 'wy', label: 'Wyoming, USA', entity: 'Wyoming C-Corp',
    incLine: 'Wyoming C-Corp incorporation', entityDesc: 'Fully incorporated Wyoming entity with EIN and registered agent.',
    filingBadge: '83(b) Filed', filingName: '83(b) Election', filingInc: '83(b) election filing',
    filingDesc: 'Filed within the 30-day IRS window, with the mailing proof on your 83(b) tracker.',
  },
  {
    key: 'sg', label: 'Singapore', soon: true, entity: 'Singapore Pte Ltd',
    incLine: 'Singapore Pte Ltd incorporation', entityDesc: 'Private Limited entity with ACRA registration and a company secretary.',
    filingBadge: 'ACRA Lodged', filingName: 'ACRA Share Allotment', filingInc: 'ACRA share allotment lodgement',
    filingDesc: 'Founder shares allotted and lodged with ACRA within the statutory window.',
  },
  {
    key: 'uk', label: 'London, UK', soon: true, entity: 'UK Ltd',
    incLine: 'UK Ltd incorporation', entityDesc: 'Private Limited company filed with Companies House.',
    filingBadge: 'EMI Registered', filingName: 'EMI Option Scheme', filingInc: 'EMI option scheme setup',
    filingDesc: 'HMRC-valued EMI scheme registered for founders and early hires.',
  },
  {
    key: 'ee', label: 'Estonia', soon: true, entity: 'Estonia OÜ',
    incLine: 'Estonia OÜ incorporation', entityDesc: 'Private Limited (OÜ) via e-Residency with Business Register entry.',
    filingBadge: 'Registry Filed', filingName: 'e-Residency Registry', filingInc: 'Business Register entry',
    filingDesc: 'Founder holdings entered in the Estonian Business Register.',
  },
  {
    key: 'ae', label: 'Dubai, UAE', soon: true, entity: 'ADGM entity',
    incLine: 'ADGM incorporation', entityDesc: 'ADGM company with registered agent.',
    filingBadge: 'ADGM Filed', filingName: 'ADGM Share Filing', filingInc: 'ADGM share filing',
    filingDesc: 'Founder shares filed with the ADGM registrar.',
  },
  {
    key: 'ca', label: 'Alberta, Canada', soon: true, entity: 'Alberta Corp',
    incLine: 'Alberta Corp incorporation', entityDesc: 'Canadian corporation with registered agent.',
    filingBadge: 'CRA Filed', filingName: 'Section 7 Filing', filingInc: 'Section 7 equity filing',
    filingDesc: 'Founder equity documented under CRA rules.',
  },
];

/**
 * An unknown key — or a "Soon" jurisdiction that cannot be selected yet —
 * resolves to the Delaware record.
 */
export function labJurisdiction(key) {
  const j = LAB_JURISDICTIONS.find((x) => x.key === key);
  return !j || j.soon ? LAB_JURISDICTIONS[0] : j;
}

/** Hero outcome chips — 4 chips, two of them jurisdiction-derived. */
export function outcomeBadgesFor(jurisdictionKey) {
  const j = labJurisdiction(jurisdictionKey);
  return [j.entity, 'Vesting Cap Table', j.filingBadge, 'Pitch Deck Ready'];
}

// ---------------------------------------------------------------------------
// Apply targets
// ---------------------------------------------------------------------------
/**
 * The logged-out and signed-in apply targets with no starting point chosen.
 * D6989 (#6989): a chosen starting point rides on top of these through
 * `labApplyHref()`, never as a fourth query param on /register: RegisterPage
 * reads `lane` and `product`, and carries the rest only inside `next`, the
 * same-origin return path it keeps across sign-up (`pendingNext.js`).
 */
export const LAB_APPLY_HREF = '/register?lane=founder&product=spinout-lab';
export const LAB_APPLY_HREF_SIGNED_IN = '/spinout-lab/apply';

/**
 * D6989: the Lab's three starting points, the ids of `LAB_TRACKS`
 * (`spinoutLabArsenal.js`) and of the Worker's `LAB_TRACK_IDS`
 * (`routes/spinout_lab.ts`), which stores one on the application.
 */
export const LAB_TRACK_IDS = Object.freeze(['form', 'fit', 'line']);

/**
 * D7009: the public site's plain names for the three starting points, by the stored track id. The Lab page's cards,
 * the stage strip on /register and /spinout-lab/apply, and its Change list all print these words.
 */
export const START_POINTS = Object.freeze([
  { id: 'form', title: 'No company yet', copy: 'You have an idea, a prototype or research, and no company registered.' },
  { id: 'fit', title: 'Company formed, still finding customers', copy: 'Your company is registered, and you are still finding out who will pay for it.' },
  { id: 'line', title: 'Company running, testing a new product', copy: 'Your company already trades, and you want to test a second product.' },
]);

/** A known starting point from a query string (`?track=fit`), or null. */
export function trackFromSearch(search) {
  const t = new URLSearchParams(String(search || '').replace(/^\?/, '')).get('track');
  return LAB_TRACK_IDS.includes(t) ? t : null;
}

/**
 * The apply link for a chosen starting point. Signed in, the application page
 * with `?track=`. Signed out, /register with the application page (and its
 * `track`) as `next`, so the choice survives sign-up and is preselected when
 * the member lands there. An unknown track gives the plain link.
 */
export function labApplyHref(track, { signedIn = false } = {}) {
  if (!LAB_TRACK_IDS.includes(track)) return signedIn ? LAB_APPLY_HREF_SIGNED_IN : LAB_APPLY_HREF;
  const apply = `${LAB_APPLY_HREF_SIGNED_IN}?track=${track}`;
  return signedIn ? apply : `${LAB_APPLY_HREF}&next=${encodeURIComponent(apply)}`;
}
export const LAB_CONTACT_HREF = 'mailto:hello@axal.vc?subject=Spin-Out%20Lab';

// ---------------------------------------------------------------------------
// Timestamps and figures
// ---------------------------------------------------------------------------
/**
 * Parse a SQLite timestamp.
 *
 * `datetime('now')` returns "YYYY-MM-DD HH:MM:SS" in UTC — no `T`, no `Z`.
 * That string is not a valid ISO-8601 date-time, so `new Date()` handling of
 * it is implementation-defined: V8 accepts it and reads it as LOCAL time,
 * Safari returns Invalid Date. Both are wrong for a UTC value, and the local
 * reading is the more dangerous one because it silently shifts every rendered
 * date by the viewer's offset.
 *
 * Normalises the separator, then appends `Z` unless the string already carries
 * a zone. Returns null rather than an Invalid Date so callers can fall back to
 * omitting the date instead of printing "Invalid Date" at a founder.
 */
export function parseSqliteUtc(s) {
  if (s == null || s === '') return null;
  const raw = String(s);
  const iso = raw.includes('T') ? raw : raw.replace(' ', 'T');
  const d = new Date(/[Zz]$|[+-]\d{2}:?\d{2}$/.test(iso) ? iso : `${iso}Z`);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** `null` for anything that is not a positive amount — never "$0". */
export function fmtRaised(n) {
  const v = Number(n);
  if (n == null || !Number.isFinite(v) || v <= 0) return null;
  if (v >= 1_000_000) return `$${(v / 1_000_000).toFixed(v % 1_000_000 === 0 ? 0 : 1)}M`;
  if (v >= 1_000) return `$${Math.round(v / 1_000)}K`;
  return `$${Math.round(v)}`;
}

/**
 * Live programme figures from the public `GET /spinout-lab/stats`.
 *
 * `null` means "not loaded or failed", and every caller renders that as an
 * em-dash rather than a zero: "0 companies" is a claim about the programme,
 * and a failed fetch has not earned it.
 */
export function useSpinoutStats() {
  // null = loading, 'error' = fetch failed, object = loaded
  const [stats, setStats] = useState(null);

  useEffect(() => {
    let alive = true;
    spinoutLab
      .stats()
      .then((r) => {
        if (alive) setStats(r && typeof r === 'object' ? r : 'error');
      })
      .catch((e) => {
        reportError('spinout-lab:stats', e);
        if (alive) setStats('error');
      });
    return () => {
      alive = false;
    };
  }, []);

  const loaded = stats && stats !== 'error' ? stats : null;
  return {
    companies: loaded ? Number(loaded.companies) || 0 : null,
    raised: loaded ? (fmtRaised(loaded.total_raised) ?? '$0') : null,
  };
}

/** Label for the companies-built stat, singular-correct. */
export function companiesLabel(companies) {
  return companies === null ? '—' : `${companies} ${companies === 1 ? 'company' : 'companies'}`;
}

// ---------------------------------------------------------------------------
// Cohort reads
// ---------------------------------------------------------------------------
/**
 * The four-state shape every Lab section renders against.
 *
 *   { loading: true }                  — in flight
 *   { error: '…' }                     — the read failed; say so, do not guess
 *   { rows: [] }                       — the read worked and there is nothing
 *   { rows: [ … ] }                    — the read worked
 *
 * "Failed" and "empty" are kept apart on purpose. An empty cohort directory
 * means no company is in the sprint this month; a failed one means we do not
 * know. Collapsing them renders the second as the first, which is a claim.
 */
function useCohortRead(fetcher, { enabled = true } = {}) {
  const [state, setState] = useState({ loading: enabled, error: '', rows: [] });

  useEffect(() => {
    if (!enabled) { setState({ loading: false, error: '', rows: [] }); return undefined; }
    let alive = true;
    setState((c) => ({ ...c, loading: true, error: '' }));
    fetcher()
      .then((r) => { if (alive) setState({ loading: false, error: '', rows: Array.isArray(r) ? r : [] }); })
      .catch((e) => {
        reportError('spinout-lab:cohort-read', e);
        if (alive) setState({ loading: false, error: e?.message || 'That could not be read.', rows: [] });
      });
    return () => { alive = false; };
    // `fetcher` is a stable module-level method on the api object.
  }, [enabled, fetcher]);

  return state;
}

/**
 * The companies in the sprint right now — public, company-level facts only
 * (`GET /spinout-lab/cohort`; the route returns a working name, sector and
 * week, never a founder name).
 */
export function useCohortDirectory() {
  return useCohortRead(spinoutLab.cohort);
}

/**
 * Gate clears across the active cohort (`GET /spinout-lab/shipped`).
 *
 * Signed-in only, so `enabled` is the caller's session. Firing it logged out
 * would 401 every time; the logged-out surface states the limit instead of
 * rendering an error it caused itself.
 */
export function useShippedFeed({ enabled }) {
  return useCohortRead(spinoutLab.shipped, { enabled });
}
