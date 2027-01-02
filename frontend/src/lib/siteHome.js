/**
 * D6995 (#6995), D7006 (#7006): the home page's words, in one plain module.
 *
 * `pages/LandingPage.jsx` draws them, and `lib/ogRegistry.js` hands the
 * headline, offer, action and description to `scripts/prerender-og.mjs`, which
 * writes them into `/` before any JavaScript runs. It imports nothing, so plain
 * Node (the build scripts) can load it the way Vite does.
 *
 * The words are the owner's, from boards HP-01 to HP-07 of
 * `design/incoming/public-site-home/` (D6977).
 */

/** The headline, split around the emphasised words the page draws in <em>. */
export const HOME_HEADLINE = Object.freeze({
  lead: 'Turn ',
  em: 'customer interviews',
  /** The rest, in the two groups board HP-04 keeps whole on a phone, so no line ends on a stray word. */
  groups: Object.freeze(['into a pitch', 'you can defend.']),
});

/** The headline as plain text, with no markup. The closing band repeats it. */
export const HOME_HEADLINE_TEXT = [HOME_HEADLINE.lead + HOME_HEADLINE.em, ...HOME_HEADLINE.groups].join(' ');

/** The sentences under the headline. */
export const HOME_OFFER =
  'Record your customer interviews in StudioOS. Build your pitch deck from what they said. ' +
  'Keep the customer quotes that back it up.';

/** The hero's primary action: a public page, not a form. */
export const HOME_PRIMARY = Object.freeze({ label: 'See StudioOS for founders', to: '/for-founders' });

/** The value proposition in one sentence: the meta description and the share description of `/`. */
export const HOME_DESCRIPTION =
  'StudioOS, Axal VC’s founder workspace, helps you record what customers say, build your pitch from it, ' +
  'and keep the customer quotes that back it up.';

/**
 * Where an investor, signed in as one, opens the evidence a founder shared.
 * No such route is on main: `/raise/evidence` opens for founders and admins
 * only, and `/share/evidence/:token` is a frozen link for a reader outside
 * Axal, not an investor's page. While this is null, Step 3 and the Investors
 * card say "Coming soon". Naming the route here turns both to live at the next
 * build; `home_body_7006.test.mjs` refuses a path that is not routed, that only
 * redirects, or that does not admit an investor.
 */
export const INVESTOR_EVIDENCE_ROUTE = null;

/**
 * "Live" names a route (D676): a step is live when it carries the route it runs
 * at, and the test fails if `App.jsx` does not serve that path or only
 * redirects it.
 */
export const isLive = (item) => Boolean(item?.route);

/** How it works. */
export const HOME_STEPS = Object.freeze([
  { title: 'Record what customers say.', desc: 'Log each customer interview in StudioOS.', route: '/validate/session/:id' },
  { title: 'Build your pitch from it.', desc: 'Build your deck’s problem slide from your interview notes. You decide what stays.', route: '/raise/pitch' },
  { title: 'Show investors the evidence.', desc: 'Your problem slide points back to what your customers said. You choose what to share.', route: INVESTOR_EVIDENCE_ROUTE },
].map(Object.freeze));

/** The demonstration: static, fictional and labelled as both, its made-up words in brackets as the canvas draws them. It names no assistant. */
const DEMO_QUOTE = '“[We re-key every delivery note by hand. It takes two people most of Friday.]”';
export const HOME_DEMO = Object.freeze({
  chip: 'Demonstration · fictional company [Company A]',
  who: '[Interview 4 · operations lead, 40-person logistics firm]',
  quote: DEMO_QUOTE,
  slide: '[Problem: mid-sized logistics teams re-enter delivery notes by hand]',
  limits: 'This is a made-up example. StudioOS does not check that what a customer said is true. You decide what goes in your deck.',
});
