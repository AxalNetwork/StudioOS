/**
 * The owner's copy for the Firm, Platform and Administrators pages (D677,
 * #1551), from the logic script of `design/canvases/integrated/Axal VC
 * Website.dc.html` (`philosophy`, `criteria`).
 *
 * The wording is the canvas's. Where the canvas says something the code does
 * not do, the claim is dropped, not reworded, and the drop is listed in
 * `documentation/architecture/decisions/D677.md`. The scoring engine's
 * dimensions are counted from the code (`DIMENSIONS`), never typed. The Firm,
 * Platform and Administrators pages have since moved to newer canvases (D7013,
 * D7010, D7008).
 * `firm_platform_admin_d677.test.mjs` pins all of it.
 */
import { DIMENSIONS } from './scoringViewModel';

/* ------------------------------------------------------------------ FIRM -- */

/**
 * The Firm page's opening, board WEB-01 of the Public Site Firm, Team and
 * Contact canvas (D6982, built by #7013, D7013). Owner decision C1 (#6976):
 * Axal VC is a "venture firm" and StudioOS is named once on the page. The old
 * headline now opens the philosophy (`PHILOSOPHY_OPENER`).
 */
export const FIRM_HERO = {
  eyebrow: 'The firm',
  title: 'Axal VC is a venture firm that invests at pre-seed and builds StudioOS for founders.',
  copy: 'Axal VC is based in Geneva. It invests at pre-seed in technology companies, and it built StudioOS, the workspace founders use to test an idea and prepare a raise.',
};

/**
 * The two route cards on the first screen: software enquiries and investing
 * ones go different ways. The investing card opens Contact on Investing / LP.
 */
export const FIRM_ROUTES = [
  { k: 'Looking for the software?', label: 'See StudioOS →', to: '/platform' },
  { k: 'Investing or LP enquiries', label: 'Contact the firm →', to: '/contact?topic=invest' },
];

export const PHILOSOPHY_OPENER = 'We are early because that is where the outcome is decided.';

/**
 * The investment philosophy. Option B on #1551: the canvas's item 04,
 * "Concentration with reserves", carries Fund I's check sizes and reserve
 * share, which wait on the owner, so it is left out whole and the rest are
 * numbered 01–04. Option A would put it back as drawn.
 */
export const PHILOSOPHY = [
  { t: 'Formation is the highest-leverage moment', d: 'Equity, entity, and IP decisions made in month one are close to irreversible. That is where structure pays.' },
  { t: 'Evidence beats conviction', d: 'We fund what a founder has demonstrated, not what they believe. Interviews, revenue, and filings are the record.' },
  { t: 'The founder keeps every decision', d: 'We supply defaults, review, and pressure. We never take operational control or board veto at pre-seed.' },
  { t: 'Access is not the moat — process is', d: 'Anyone can meet founders. Fewer can watch them work for a month before deciding.' },
].map((p, i) => ({ ...p, n: String(i + 1).padStart(2, '0') }));

/** What we look for, in weight order. */
export const CRITERIA = [
  { w: 'Weight 1', t: 'Founder judgement', d: 'How they revise when evidence contradicts them. Visible over 28 days in a way no reference call reveals.' },
  { w: 'Weight 2', t: 'Problem durability', d: 'Would this still matter in ten years if the current technology stack changed entirely?' },
  { w: 'Weight 3', t: 'Evidence of demand', d: 'Logged discovery with severity classification, and ideally paid proof — however small.' },
  { w: 'Weight 4', t: 'Structural cleanliness', d: 'Entity, cap table, 83(b), IP assignment. Not glamorous; frequently fatal when wrong.' },
];

/* ------------------------------------------------------------------ TEAM -- */

/**
 * The Team page, `/team`: boards WEB-02, WEB-04 (Unavailable, none), WEB-06
 * (390) and WEB-08 (768) of the Public Site Firm, Team and Contact canvas
 * (D6982), built by #7013 (D7013). People come first, from the
 * `/api/public/team` read; then the firm card; then the essay, collapsed.
 *
 * The firm card names the two companies the owner kept (option A on #6982),
 * by the same constants the legal notice uses, so the names cannot drift.
 */
export const TEAM_HERO = { title: 'Team', copy: 'The people behind Axal VC.' };

export const TEAM_UNAVAILABLE = 'We could not load the team.';

/** The thesis essay. The first paragraph shows; the rest open with Read more. */
export const TEAM_ESSAY_TITLE = 'Why we invest early';
export const TEAM_ESSAY = [
  'Every age builds the tools it deserves. Ours is learning that intelligence alone is not enough: it must be connected, resilient, and accountable to the world it shapes.',
  'Axal VC is a global venture partner network, equipped with the tools, operating infrastructure, and capital resources to help founders build what comes next.',
  'We back founders building modular digital systems that adapt at the machine level, software that protects privacy and intellectual property, and AI that helps societies navigate complexity with greater clarity. We believe infrastructure should not stand apart from the world, but move with it: interconnected through IoT, responsive to change, and built to endure.',
  'We also believe technology must remain in relationship with the living systems around it. Biodiversity is not a backdrop to progress; it is part of the same fabric. To preserve diversity is to preserve the conditions for future possibility.',
  'This is our investment thesis and our conviction: digital transformation in the age of AI, guided by structured execution, faster time to action, and intelligent decision-making—not only for efficiency, but for continuity, stewardship, and the long future.',
];

/** "Contact the team →" opens General (owner option A on #6982). */
export const TEAM_CONTACT_PATH = '/contact?topic=general';

/**
 * One published member, as the page draws it, from a `/api/public/team` row
 * (`routes/team_public.ts`). Each field is the record's own: a blank one is
 * null here and the page says Not recorded. Only an https LinkedIn address is
 * linked.
 */
export function teamMember(row) {
  const s = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);
  const linkedin = s(row?.socials?.linkedin);
  return {
    key: s(row?.slug) || s(row?.name) || '',
    name: s(row?.name),
    title: s(row?.title),
    bio: s(row?.short_bio),
    photo: s(row?.photo_url),
    linkedin: linkedin && /^https:\/\//i.test(linkedin) ? linkedin : null,
  };
}

/* -------------------------------------------------------------- PLATFORM -- */

/**
 * The Platform page, `/platform`: boards SITE-01, SITE-05 (390) and SITE-07
 * (768) of the Public Site Platform canvas (D6980), built by #7010 (D7010).
 * Two demonstrations come first, then the tools.
 */
export const PLATFORM_HERO = {
  eyebrow: 'The platform · StudioOS',
  title: 'See how an interview becomes a slide.',
  copy: 'StudioOS keeps what you learn from customers and uses it in your pitch. Two examples first, then the full list of tools.',
};

/** "Creating an account is free" and the review are what `/register` says (`lib/registerCopy.js`). */
export const PLATFORM_ACCOUNT_NOTE = 'Creating an account is free. Your membership is reviewed after you sign up.';

/**
 * Example one. The company, the person and the quote are invented. The link is
 * real: the deck's Problem slide prints a discovery quote beside the founder's
 * own problem statement, with the person's name or role under it
 * (`services/decks/spinoutDeckData.ts`, `problem.quote` and `quoteAttr`).
 */
export const QUOTE_EXAMPLE = {
  title: 'Example one: a customer quote',
  note: 'Interview note · Interview 2',
  context: 'Operations lead at a mid-sized logistics firm. Talked through how delivery notes reach the office.',
  quote: 'We re-key every delivery note by hand.',
  slide: { label: 'Problem', headline: 'Mid-sized logistics teams re-enter delivery notes by hand', source: 'Operations lead' },
  limit: 'A made-up example. StudioOS does not check that a customer’s statement is true.',
};

/**
 * Example two. The split is invented and adds up to 100. The link is real: the
 * Ask slide draws the founder's own allocation under "Use of funds"
 * (`services/decks/spinoutDeckData.ts`, `ask.funds`).
 */
export const FUNDS_EXAMPLE = {
  title: 'Example two: a use-of-funds plan',
  split: [{ k: 'Engineering', v: 50 }, { k: 'Sales', v: 30 }, { k: 'Operations', v: 20 }],
  limit: 'The split is whatever the founder entered. StudioOS does not judge whether it is sensible.',
};

/**
 * The tools, in the owner's four plain groups (D6980). Every tool runs today.
 * `to` is the route it opens at, which `lib/siteModules.js` counts; the page
 * never links it, because each of those routes is guarded and a visitor would
 * land on a sign-in wall. `img` is `public/site/tool-<img>.webp`; a tool with
 * no artwork draws an empty tile, as the canvas has it.
 */
export const PLATFORM_LAYERS = [
  { t: 'About you and your team',
    mods: [
      { t: 'Profiling', d: 'Your skills, values and founder type.', to: '/spinout-lab/profiling', img: 'profiling' },
      { t: 'Startup record', d: 'The company, its founding team and its data room.', to: '/spinout-lab/startup' },
      { t: `Venture scoring · ${DIMENSIONS.length} dimensions`, d: 'Scores the venture on weighted dimensions.', to: '/spinout-lab/scoring', img: 'scoring' },
    ] },
  { t: 'What customers said',
    mods: [
      { t: 'Customer discovery', d: 'Interview notes and the quotes a pitch can use.', to: '/spinout-lab/discovery', img: 'discovery' },
      { t: 'Market research', d: 'Market size with its method, and competitors.', to: '/spinout-lab/market', img: 'market' },
      { t: 'Revenue', d: 'Revenue from Stripe, a document or entered by hand.', to: '/spinout-lab/revenue' },
    ] },
  { t: 'Running the company',
    mods: [
      { t: 'Roadmap', d: 'What to build first, by value and effort.', to: '/spinout-lab/roadmap' },
      { t: 'Brand and landing pages', d: 'A page for each audience, sending leads to the right place.', to: '/spinout-lab/brand' },
      { t: 'Pitch deck', d: 'Slides built from what you recorded.', to: '/spinout-lab/pitch-deck', img: 'pitch' },
    ] },
  { t: 'Formation and funding',
    mods: [
      { t: 'Incorporate', d: 'Which entity to form, the documents and the filing.', to: '/spinout-lab/incorporate', img: 'incorporate' },
      { t: 'Cap table', d: 'Founder stock, vesting, SAFEs and the option pool.', to: '/spinout-lab/captable', img: 'captable' },
      { t: 'Capital', d: 'Your investor pipeline and data room.', to: '/spinout-lab/capital', img: 'capital' },
    ] },
];

/* -------------------------------------------------------- ADMINISTRATORS -- */

/**
 * The Administrators page, `/administrators`: boards AXW-05, AXW-07 (the
 * opened Technical setup) and AXW-10 (390) of the Public Site Audiences canvas
 * (D6978), built by #7008 (D7008). A claim the platform does not keep is left
 * out: Contracts holds no KYB or conflict record, and Settings binds the
 * hostname only (`DomainWizard`, D449).
 */
export const ADMIN_HERO = {
  eyebrow: 'For territory operators',
  title: 'Run StudioOS for the founders in your territory, from one console.',
  copy: 'StudioOS is Axal VC’s founder workspace. Licence terms are agreed with Axal VC, not listed.',
};

/** The console's eight places, in the order the console lists them. */
export const ADMIN_BLOCKS = [
  { t: 'Studio', d: 'The work in front of the administrator.' },
  { t: 'Accounts', d: 'Every account in the territory, in one list.' },
  { t: 'Approvals', d: 'What waits for a human decision.' },
  { t: 'Programs', d: 'Spin-Out Lab cohorts and territory programmes.' },
  { t: 'Community', d: 'Members, events and the directory.' },
  { t: 'Contracts', d: 'Agreements, each with the record behind it.' },
  { t: 'Insights', d: 'What the territory is doing, as recorded in the console.' },
  { t: 'Settings', d: 'The territory binds its own hostname.' },
].map((b, i) => ({ ...b, n: String(i + 1).padStart(2, '0') }));

/**
 * What stays with Axal VC. The canvas says "The brand rules", which holds for
 * an Axal VC subsidiary only: a white label's brand is its own, and Axal VC
 * does not approve it (D198).
 */
export const ADMIN_KEEPS = [
  'The platform',
  'The Axal VC brand. A white label’s brand is its own.',
  'The super-admin controls',
];

export const ADMIN_STEPS = ['Send an enquiry', 'Axal VC replies to discuss terms', 'Set up your console'];

/**
 * The two records a white-label publishes, as the Worker asks for them and
 * checks them: `CNAME_TARGET`, `TXT_PREFIX` and `recordsFor` in
 * `cloudflare-worker/src/services/licenceDomain.ts` (D197, D449). The token
 * after `axal-verify=` is minted per licence, so the page names it rather than
 * printing one. The test compares these rows with `recordsFor`.
 */
export const DNS_EXAMPLE_HOST = 'app.yourterritory.com';
export const DNS_RECORDS = [
  { type: 'CNAME', host: DNS_EXAMPLE_HOST, value: 'cname.os.axal.vc' },
  { type: 'TXT', host: `_axal-challenge.${DNS_EXAMPLE_HOST}`, value: 'axal-verify=', token: '[your licence’s token]' },
];

/** Where "Request a licence" goes. */
export const LICENCE_REQUEST_PATH = '/contact?topic=licence';

/** Carry the program key as enquiry context. The contact route accepts no grant or licence decision. */
export function enquiryProgramKey(value) {
  return typeof value === 'string' && value.length <= 60 && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value)
    ? value : null;
}

export function studioLicenceEnquiryPath(programKey) {
  const key = enquiryProgramKey(programKey);
  return key ? `${LICENCE_REQUEST_PATH}&program=${key}` : LICENCE_REQUEST_PATH;
}
