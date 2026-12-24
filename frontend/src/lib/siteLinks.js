/**
 * The public site's links, in one place (D674, #1548).
 *
 * The bar, the phone menu and the footer all read these lists, so one page has
 * one label and one address wherever it is linked. They follow boards HP-03 and
 * HP-06 (D7005, #7005; `design/incoming/public-site-home/`), with one rule the
 * canvas cannot know: **a list holds only routes that exist.** A page added
 * later adds its entry here in the same PR that adds its route.
 *
 * `site_links_d674.test.mjs` fails if any entry points at a path that `App.jsx`
 * does not route, so a link can never land on the 404 page.
 */

/** The four doors: the nav's centre, and the footer's "For" column. */
export const DOOR_LINKS = [
  { label: 'Founders', to: '/for-founders' },
  { label: 'Investors', to: '/for-investors' },
  { label: 'Operating Partners', to: '/for-service-partners' },
  { label: 'Advisors', to: '/for-advisors' },
];

/**
 * The Network menu, the footer's "Network" column and the Network pages'
 * sub-nav (`components/site/NetworkSubNav.jsx`). `icon` names a lucide-react
 * icon that `PublicNav` and `NetworkSubNav` map to their components.
 */
export const NETWORK_LINKS = [
  { label: 'Overview', to: '/resources', icon: 'overview', blurb: 'The network at a glance' },
  { label: 'Articles', to: '/articles', icon: 'articles', blurb: 'Writing on formation and pre-seed underwriting' },
  { label: 'Directory', to: '/directory', icon: 'directory', blurb: 'Operating partners listed in the network' },
  { label: 'Programs & Events', to: '/events', icon: 'events', blurb: 'Cohorts, demo days, LP briefings, office hours' },
  { label: 'Communities & Circles', to: '/circles', icon: 'circles', blurb: 'Closed peer groups on a fixed cadence' },
  { label: 'Jobs', to: '/jobs', icon: 'jobs', blurb: 'Open roles across portfolio companies' },
];

/** The pages the bar or the phone menu links as well as the footer: one entry each, so a label is typed once. */
const PLATFORM = { label: 'Platform', to: '/platform' };
export const PRICING_LINK = { label: 'Pricing', to: '/pricing' };
const LAB = { label: 'Spin-Out Lab', to: '/spinout-lab' };
const ABOUT = { label: 'About', to: '/about' };
const CONTACT = { label: 'Contact', to: '/contact' };

/** The footer's "Product" column (HP-06). */
export const PRODUCT_LINKS = [
  PLATFORM,
  PRICING_LINK,
  LAB,
  { label: 'Intelligence', to: '/intelligence' },
  { label: 'Methodology', to: '/methodology' },
  { label: 'Request a walkthrough', to: '/demo' },
];

/** The footer's "Firm" column (HP-06). */
export const FIRM_LINKS = [
  ABOUT,
  { label: 'Team', to: '/team' },
  CONTACT,
  // The page D677 built as "Administrators"; the canvas names it for the people it is for.
  { label: 'Territory operators', to: '/administrators' },
  // D4297 (#4297): the Influencer program's public page.
  { label: 'Influencers', to: '/influencers' },
  { label: 'Newsletter', to: '/newsletter' },
  { label: 'Help', to: '/help' },
];

/** What the phone menu lists after the doors and Network (HP-03). */
export const MENU_LINKS = [PRICING_LINK, LAB, PLATFORM, ABOUT, CONTACT];

/**
 * The footer's legal row. "Cookie preferences" is not a page: it opens the
 * consent dialog `lib/cookieConsent.js` already runs.
 */
export const LEGAL_FOOTER_LINKS = [
  { label: 'Terms', to: '/terms' },
  { label: 'Privacy', to: '/privacy' },
  { label: 'Cookie preferences', action: 'cookies' },
  { label: 'Risk Disclosures', to: '/risk-disclosures' },
  // D1072 (#2425): the public trust center and the status page, new in the legal row.
  { label: 'Trust center', to: '/trust' },
  { label: 'Status', to: '/status' },
];

/** Where the shell's buttons go. */
export const SITE_ACTIONS = {
  apply: '/register',
  // D10177 (#10177, the owner's answer A): a signed-in visitor's header button. `/dashboard` is where sign-in
  // already lands, and it sends every role to its own workspace home.
  workspace: '/dashboard',
  signIn: '/login',
  lpLogin: '/lp-portal',
  lpLabel: 'LP & Investor workspace',
};

/** The social accounts, as the live footer already links them. `key` is the BrandIcon key (D687): the footer looks up by it, never by label. */
export const SOCIAL_LINKS = [
  { key: 'facebook', label: 'Facebook', href: 'https://www.facebook.com/axalvc' },
  { key: 'linkedin', label: 'LinkedIn', href: 'https://www.linkedin.com/company/axalvc' },
  { key: 'x', label: 'X', href: 'https://twitter.com/axalvc' },
  { key: 'instagram', label: 'Instagram', href: 'https://www.instagram.com/axalvc' },
  { key: 'youtube', label: 'YouTube', href: 'https://www.youtube.com/@axalvc' },
  { key: 'telegram', label: 'Telegram', href: 'https://t.me/axalvc' },
  { key: 'tiktok', label: 'TikTok', href: 'https://www.tiktok.com/@axalvc' },
];

/** Every internal path the shell links, for the route guard. */
export function siteLinkPaths() {
  return [
    ...DOOR_LINKS, ...NETWORK_LINKS, ...PRODUCT_LINKS, ...FIRM_LINKS, ...MENU_LINKS, ...LEGAL_FOOTER_LINKS,
  ].filter((l) => l.to).map((l) => l.to)
    .concat([SITE_ACTIONS.apply, SITE_ACTIONS.workspace, SITE_ACTIONS.signIn, SITE_ACTIONS.lpLogin]);
}
