/**
 * The Spin-Out Lab arsenal — nineteen tools, and the three ways in.
 *
 * WHY NINETEEN IS SAFE TO SAY. It is the count of real, routed tools under
 * `/spinout-lab/*` in `App.jsx`: twenty-three routes, less `apply` (the
 * application form), `brief` (a printable PDF), `certificate` (issued on
 * graduation) and `investor-workspace` (an LP surface, not a founder tool).
 * Every entry below names the route it actually opens, and
 * `frontend/test/spinout_lab_intro.test.mjs` fails if one of them stops
 * resolving. The claim on the page is therefore checkable, which is the only
 * kind of headline number this product is allowed to print.
 *
 * WHAT A TRACK IS, AND WHAT IT IS NOT. A track is an ANSWER TO "where is the
 * company today", and it changes exactly one thing on screen: which tools are
 * drawn as leading. It does NOT change the gates. `MILESTONES` in
 * `cloudflare-worker/src/services/spinoutLabCatalog.ts` is one list, enforced
 * identically for everyone in the cohort, and the intro says so in words
 * beside the selector. Nothing records a track either — `spinout_applications`
 * has `incorporated` and a free-text `stage`, and no track column — so the
 * selector is presentational and the apply link carries no `track` param.
 * Adding one would look like a choice being remembered when it is being
 * dropped: `pages/RegisterPage.jsx` reads only `lane` and `product`.
 *
 * WHY THE TRACKS EXIST AT ALL. The page used to read "from idea to
 * incorporated in 28 days", which told every already-incorporated founder that
 * the Lab was not for them. It is: `users.is_incorporated` is only ever set by
 * graduating or quitting the Lab (`routes/spinout_lab.ts:207` and `:218`),
 * never by arriving with a company, so a founder who incorporated elsewhere
 * has always been able to apply, be admitted and start. The tracks say that out
 * loud instead of leaving it to be inferred.
 */

import { SLIDE_META } from './pitchDeckViewModel';
import { numberWordCap } from './numberWords';
import { DIMENSIONS } from './scoringViewModel';
import { TEMPLATES } from './brand/templates.js';

/** The five groups, in the order the arsenal draws them. */
export const TOOL_GROUPS = ['Company', 'Evidence', 'Build', 'Formation', 'Capital'];

/**
 * Every tool, in index order.
 *
 * `route` IS PROVENANCE, NOT A LINK. The intro's test asserts each one against
 * `App.jsx`, so the "nineteen working tools" claim is checkable and a renamed
 * route breaks the build. But the cards do not link anywhere, because the
 * people reading this page mostly could not follow them. Seventeen of the
 * nineteen routes are `guard(labRoles(['admin']))`, and `labRoles` (App.jsx)
 * widens the allowed list to the member's own role only when
 * `user.spinout_lab_active === 1` — which the signed-in intro, the NOT-active
 * branch, never is. The other two, `/spinout-lab/brand` and
 * `/spinout-lab/cofounder-match`, are `labRoles(['admin', 'founder'])`, so a
 * founder-role member could open those two; nobody else on this page could,
 * and a logged-out visitor has no session at all. Two live links among
 * seventeen that bounce would read as nineteen broken ones, so the arsenal
 * renders inert, one design on both surfaces, and says a cohort admits you
 * first. The intro's test reads each route's guard out of App.jsx and fails if
 * that split moves without this paragraph moving with it.
 */
/**
 * D7009: `pub` is how the signed-out Lab page (#6979 canvas, WB-01) names each tool in plain words. A tool with
 * `pub.art` is drawn as a card with its artwork and line; the rest are listed under "Also in StudioOS".
 */
export const LAB_TOOLS = [
  { id: 'record', group: 'Company', name: 'Company record', blurb: 'One record every tool writes into.', route: '/spinout-lab/startup', pub: { name: 'Company record' } },
  { id: 'profile', group: 'Company', name: 'Founder profiling', blurb: 'Skills, values, archetype.', route: '/spinout-lab/profiling', pub: { name: 'Founder profiling', line: 'Your skills, values and working style.', art: 'tool-profiling.webp' } },
  { id: 'score', group: 'Company', name: 'Venture scoring', blurb: `${numberWordCap(DIMENSIONS.length)} dimensions, each with its confidence.`, route: '/spinout-lab/scoring', pub: { name: 'Venture scoring', line: 'A score for each part of the company, with the evidence behind it.', art: 'tool-scoring.webp' } },
  { id: 'advisors', group: 'Company', name: 'Advisor matching', blurb: 'Advisors matched against measured gaps.', route: '/spinout-lab/advisors', pub: { name: 'Advisor matching' } },
  { id: 'cofind', group: 'Company', name: 'Co-founder matching', blurb: 'Complementarity, not similarity.', route: '/spinout-lab/cofounder-match', pub: { name: 'Co-founder matching' } },

  { id: 'disc', group: 'Evidence', name: 'Customer discovery', blurb: 'Interviews logged with severity.', route: '/spinout-lab/discovery', pub: { name: 'Customer discovery', line: 'Each customer interview, logged with what it showed.', art: 'tool-discovery.webp' } },
  { id: 'market', group: 'Evidence', name: 'Market sizing', blurb: 'TAM and SAM, with their citations.', route: '/spinout-lab/market', pub: { name: 'Market sizing', line: 'Your market size, with the sources for each number.', art: 'tool-market.webp' } },
  { id: 'revenue', group: 'Evidence', name: 'Revenue proof', blurb: 'Recorded by source, not asserted.', route: '/spinout-lab/revenue', pub: { name: 'Revenue records' } },

  { id: 'roadmap', group: 'Build', name: 'Roadmap and OKRs', blurb: 'MVP scope, value-rated.', route: '/spinout-lab/roadmap', pub: { name: 'Roadmap and goals' } },
  { id: 'brand', group: 'Build', name: 'Brand and landing pages', blurb: `${numberWordCap(TEMPLATES.length)} templates, with lead routing.`, route: '/spinout-lab/brand', pub: { name: 'Brand and landing pages' } },
  { id: 'deck', group: 'Build', name: 'Pitch deck', blurb: `${numberWordCap(SLIDE_META.length)} slides from your own data.`, route: '/spinout-lab/pitch-deck', pub: { name: 'Pitch deck', line: 'Slides built from what you have recorded.', art: 'tool-pitch.webp' } },

  { id: 'inc', group: 'Formation', name: 'Incorporation', blurb: 'Entity choice and Delaware formation documents.', route: '/spinout-lab/incorporate', pub: { name: 'Incorporation', line: 'Choosing a company type and preparing the documents.', art: 'tool-incorporate.webp' } },
  { id: 'cap', group: 'Formation', name: 'Cap table', blurb: 'Ownership, SAFEs and dilution, modeled.', route: '/spinout-lab/captable', pub: { name: 'Cap table', line: 'Who owns what, and how a new round changes it.', art: 'tool-captable.webp' } },
  { id: 'e83b', group: 'Formation', name: '83(b) tracking', blurb: 'The 30-day window, counted for you.', route: '/spinout-lab/83b', pub: { name: 'Tax election deadline (US)' } },
  { id: 'coagree', group: 'Formation', name: 'Co-founder agreement', blurb: 'Clause by clause, then e-signed.', route: '/spinout-lab/cofounder-agreement', pub: { name: 'Co-founder agreement' } },
  { id: 'comply', group: 'Formation', name: 'Compliance', blurb: 'Formation, equity, filings, records.', route: '/spinout-lab/compliance', pub: { name: 'Compliance' } },

  { id: 'raise', group: 'Capital', name: 'Raise workspace', blurb: 'Target, committed, wired.', route: '/spinout-lab/capital', pub: { name: 'Raise workspace', line: 'Your target, who has committed and what has arrived.', art: 'tool-capital.webp' } },
  { id: 'uof', group: 'Capital', name: 'Use of funds', blurb: 'Allocation, runway, scenarios.', route: '/spinout-lab/use-of-funds', pub: { name: 'Use of funds' } },
  { id: 'office', group: 'Capital', name: 'Office hours', blurb: 'Partner organisations, booked.', route: '/spinout-lab/office-hours', pub: { name: 'Office hours' } },
];

/** The claim the page is allowed to make, computed rather than typed. */
export const TOOL_COUNT = LAB_TOOLS.length;

/**
 * The three starting points. `leads` names tool ids, never routes, so a route
 * rename is a one-line change in LAB_TOOLS above and nothing here moves.
 *
 * `who` IS THE SCREEN'S SENTENCE; `brief` IS THE PRINTED ONE (D141). The
 * Programme Brief sets each track on one line in a narrow column, and the
 * screen's longer sentence wraps there and reads as a ragged list. They are two
 * renderings of one fact, held together rather than as two lists of the same
 * three tracks — which is what `lib/README.md`'s rule forbids and what would
 * otherwise let the brief describe a programme the app does not.
 */
export const LAB_TRACKS = [
  {
    id: 'form',
    name: 'Form',
    who: 'No entity yet — an idea, a prototype, or research you want out of the lab.',
    brief: 'No entity yet. An idea, a prototype, or research.',
    leads: ['inc', 'e83b', 'cap', 'coagree', 'cofind', 'comply'],
  },
  {
    id: 'fit',
    name: 'Find fit',
    who: 'Incorporated already, but the market has not answered yet.',
    brief: 'Incorporated, no product-market fit yet.',
    leads: ['disc', 'market', 'profile', 'score', 'revenue'],
  },
  {
    id: 'line',
    name: 'Launch a line',
    who: 'Incorporated and running — testing a second product on the same entity.',
    brief: 'Incorporated, testing a new product.',
    leads: ['disc', 'market', 'brand', 'roadmap', 'revenue'],
  },
];

export const DEFAULT_TRACK = 'form';

/** A track by id, falling back to the first rather than returning undefined. */
export function labTrack(id) {
  return LAB_TRACKS.find((t) => t.id === id) || LAB_TRACKS[0];
}

/**
 * The sentence under a track card: which tools lead on it, in prose.
 * Built from `leads` so it can never drift from the cards drawn above it.
 */
export function leadsWithFor(trackId) {
  const track = labTrack(trackId);
  const names = track.leads
    .map((id) => LAB_TOOLS.find((t) => t.id === id)?.name)
    .filter(Boolean)
    .map((n) => n.toLowerCase());
  if (!names.length) return null;
  if (names.length === 1) return names[0];
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/**
 * The arsenal, grouped, with each tool marked for the selected track.
 *
 * `lead` is the only per-track signal. There is deliberately NO second state
 * saying a tool is already available to this member outside the Lab: that
 * would need a per-account read of which tools the account can reach, and the
 * only thing at hand is `state.unlocked_features`, which describes the WEEK a
 * founder has reached inside the Lab — a different question. Drawing it as if
 * it answered "do you already have this" would be a plausible-looking guess,
 * so it is not drawn at all.
 */
export function arsenalFor(trackId) {
  const track = labTrack(trackId);
  const lead = new Set(track.leads);
  return TOOL_GROUPS.map((group) => {
    const tools = LAB_TOOLS
      .map((t, i) => ({ ...t, n: String(i + 1).padStart(2, '0'), lead: lead.has(t.id) }))
      .filter((t) => t.group === group);
    return { group, tools };
  });
}
