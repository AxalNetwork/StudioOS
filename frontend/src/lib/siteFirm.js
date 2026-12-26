/**
 * The owner's copy for the Firm, Platform and Administrators pages (D677,
 * #1551), from the logic script of `design/canvases/integrated/Axal VC
 * Website.dc.html` (`philosophy`, `criteria`, `adminBlocks`, `adminLicences`, `adminFaq`).
 *
 * The wording is the canvas's. Where the canvas says something the code does
 * not do, the claim is dropped, not reworded, and the drop is listed in
 * `documentation/architecture/decisions/D677.md`. The scoring engine's
 * dimensions are counted from the code (`DIMENSIONS`), never typed. The Firm
 * and Platform pages have since moved to newer canvases (D7013, D7010).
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
 * The console's places 02–07; 01 Studio and 08 Settings are drawn on their
 * own. Contracts drops "KYB, and conflicts": the Contracts place lists
 * agreements (e-sign envelopes, signed documents, NDAs, partner deals) and
 * holds no KYB or conflict record.
 */
export const ADMIN_BLOCKS = [
  { n: '02', t: 'Accounts', d: 'Every founder, investor, partner, and advisor account in the territory, in one list.' },
  { n: '03', t: 'Approvals', d: 'Applications, listings, and introductions that wait for a human decision.' },
  { n: '04', t: 'Programs', d: 'Spin-Out Lab cohorts and territory programs, scheduled and tracked.' },
  { n: '05', t: 'Community', d: 'Members, events, and the directory that make up the territory.' },
  { n: '06', t: 'Contracts', d: 'Agreements, each with the record behind it.' },
  { n: '07', t: 'Insights', d: 'What the territory is doing, as recorded in the console.' },
];

/**
 * Settings. The canvas has the territory set "its own mark, colours, and
 * powered-by". The administrator binds the hostname (`DomainWizard`, D449);
 * the mark and colours are captured by Super Admin when the licence is issued
 * (`routes/admin_licences.ts`, D198, the branch-side editor is filed, not
 * built), and no powered-by setting exists. So only the hostname stays.
 */
export const ADMIN_SETTINGS_COPY = 'The territory binds its own hostname. Axal VC does not approve a white-label’s brand.';
export const ADMIN_SETTINGS_CHIPS = ['Hostname'];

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
  { type: 'TXT', host: `_axal-challenge.${DNS_EXAMPLE_HOST}`, value: 'axal-verify=', token: 'your licence’s token' },
];

export const ADMIN_LICENCES = [
  { t: 'Axal VC subsidiary', rows: [{ k: 'Console', v: 'Same console' }, { k: 'Platform', v: 'Supervised' }, { k: 'Brand', v: 'Axal VC' }] },
  { t: 'White-label', rows: [{ k: 'Console', v: 'Same console' }, { k: 'Platform', v: 'Supervised' }, { k: 'Brand', v: 'Unsupervised: your own' }] },
];

/** Question two drops the mark, colours and powered-by, as Settings does. */
export const ADMIN_FAQ = [
  { q: 'Is a white-label a different product?', a: 'No. It is a kind of licence on the same console. An Axal subsidiary is platform-supervised; a white-label is platform-supervised and brand-unsupervised.' },
  { q: 'Who approves our brand?', a: 'You do. The territory binds its own hostname. Axal does not approve a white-label’s brand.' },
  { q: 'What does a licence cost?', a: 'Licence fee and revenue share are agreed with Axal. Nothing is listed or sold self-serve.' },
  { q: 'Is Super Admin offered here?', a: 'No. Super Admin stays on axal.vc and app.axal.vc.' },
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
