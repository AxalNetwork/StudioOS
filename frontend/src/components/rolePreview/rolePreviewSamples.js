/**
 * D9265 (#9265, canvas `Studio Home Role Previews`, SRP02 to SRP11): the one sample each role preview opens on.
 *
 * An HQ operator previewing the Investor, Advisor or Operating Partner Studio sees the role first, then one
 * invented item that needs attention, with a one-line reason and a verb in everyday words. The verb opens a
 * read-only sheet (owner's answer Q1 A). Every value below is invented for the preview and bundled with the page:
 * nothing is fetched for a sample, so it cannot load, fail or show a member's record. Times are relative ("in 4
 * days") so a sample never shows a date that has passed. No React.
 */

/** The three roles a preview shows a sample for, keyed as `useStudioLayout`'s profiles are. */
export const PREVIEW_SAMPLE_ROLES = Object.freeze(['investor', 'advisor', 'partner']);

const SAMPLES = {
  investor: {
    role: 'investor',
    label: 'Investor',
    short: 'Investor',
    who: 'an investor',
    sub: 'What an investor’s Studio starts with: deals to review, money due and what arrived.',
    kind: 'Deal awaiting review',
    icon: 'deal',
    title: 'Atlas Orchard · Seed · ask $1,500,000',
    reason: 'In Screening for 3 days. It matches your sector, stage and region.',
    meta: 'Shared with you 3 days ago · logistics software · Germany',
    verb: 'Review deal',
    sheetTitle: 'Sample deal · Atlas Orchard',
    facts: [
      ['Stage', 'Screening · 3 days'],
      ['Round', 'Seed'],
      ['Ask', '$1,500,000'],
      ['Sector', 'Logistics software'],
      ['Region', 'Germany'],
      ['Founder', 'Maya Ruiz'],
    ],
    fit: {
      title: 'Fit with your thesis',
      rows: [['Sector', 'Match', true], ['Stage', 'Match', true], ['Region', 'Match', true], ['Ticket', 'Outside', false]],
      note: 'The investor’s ticket is $100,000 to $500,000; the round is $1,500,000.',
    },
    next: { title: 'What an investor does next', actions: ['Ask for the data room', 'Move to Diligence', 'Pass on this deal'] },
    dest: 'Deals, in the deal’s room',
    modules: ['Needs you', 'Funds', 'Returns', 'Thesis fit on live deals', 'Arrivals', 'Upcoming events', 'Usage & quota', 'Deal lifecycle'],
    own: ['Eadwyn’s investor interview', 'Skills, values and investor archetype', 'Thesis band'],
    authorityNote: 'Here you can read deals and keep notes; investment decisions and closing actions stay in HQ.',
  },
  advisor: {
    role: 'advisor',
    label: 'Advisor',
    short: 'Advisor',
    who: 'an advisor',
    sub: 'What an advisor’s Studio starts with: today’s sessions, clients and earnings.',
    kind: 'Booked session',
    icon: 'session',
    title: 'Maya Ruiz · Atlas Orchard · tomorrow, 10:00–10:45',
    reason: 'Confirmed. She wants help pricing her first enterprise pilot.',
    meta: 'Berlin time · 45 minutes · video link recorded',
    verb: 'Open session',
    sheetTitle: 'Sample session · Maya Ruiz',
    facts: [
      ['When', 'Tomorrow · 10:00–10:45'],
      ['Time zone', 'Berlin time'],
      ['Status', 'Confirmed'],
      ['Where', 'Video link recorded · Join opens 15 minutes before'],
      ['Founder', 'Maya Ruiz · Atlas Orchard'],
      ['Topic', 'Pricing the first enterprise pilot'],
    ],
    notes: {
      title: 'Her notes for the session',
      text: 'We have a pilot offer from a 400-person freight company. I need a price that does not anchor us too low for the next three.',
    },
    next: { title: 'What an advisor does next', actions: ['Join the call', 'Message Maya', 'Ask to move the time'] },
    dest: 'Calendar, on the session',
    modules: ['Today', 'Storefront', 'Engagements', 'Consented proof', 'Earnings'],
    own: ['Eadwyn’s advisor interview', 'Skills, values and archetype'],
    authorityNote: 'Outside the sample, anything you do goes out as you.',
  },
  partner: {
    role: 'partner',
    label: 'Operating Partner',
    short: 'Partner',
    who: 'an operating partner',
    sub: 'What an operating partner’s Studio starts with: engagements at risk, dates due and capacity.',
    kind: 'Delivery date at risk',
    icon: 'risk',
    title: 'Atlas Orchard · Pricing page live · due in 4 days',
    reason: 'Due in 4 days, and the client has not signed off the pricing yet.',
    meta: 'Go-to-market sprint · 1 open blocker on the client side',
    verb: 'Open engagement',
    sheetTitle: 'Sample engagement · Atlas Orchard',
    facts: [
      ['Client', 'Atlas Orchard'],
      ['Engagement', 'Go-to-market sprint · project'],
      ['Health', 'At risk'],
      ['Milestones', '2 of 3 done'],
    ],
    milestones: {
      title: 'Milestones',
      rows: [['Pricing page live', 'Due in 4 days', 'Open'], ['Positioning brief', 'Done 10 days ago', 'Signed off'], ['Customer interviews', 'Done 17 days ago', 'Signed off']],
    },
    blocker: { title: 'Open blocker · client side', text: 'Pricing sign-off · opened 6 days ago' },
    next: { title: 'What a partner does next', actions: ['Message the client', 'Move the due date', 'Mark the blocker resolved'] },
    dest: 'Delivery, on the engagement’s board',
    modules: ['Firm tiles', 'Operating brief', 'Firm feed'],
    own: ['Eadwyn’s partner interview', 'Skills, working values and archetype', 'Firm and specialization'],
    authorityNote: 'Outside the sample, anything you do goes out as you.',
  },
};

/** The sample for a role, or null for a role with none (Founder and Exploring have their own previews, D8730). */
export function previewSample(role) {
  return Object.hasOwn(SAMPLES, role) ? SAMPLES[role] : null;
}

/** "Investor’s" / "an investor’s": the possessive the notice and the withheld section use. */
export const whoseStudio = (sample) => `${sample.who}’s Studio`;

/** How many parts of the role's Studio hold a member's own records, and so are withheld in a preview. */
export const withheldCount = (sample) => sample.modules.length + sample.own.length;

/**
 * The four lines of "What can I do here?" (SRP11): what you see, what you can do, your own authority and a real
 * member's Studio. `viewer` is the signed-in person; their name and role are theirs, never assumed.
 */
export function authorityLines(sample, viewer) {
  const name = String(viewer?.name || '').trim();
  const role = viewer?.role === 'admin' ? 'an administrator' : viewer?.role ? `a ${viewer.role}` : null;
  const signedIn = name && role ? `You are signed in as ${name}, ${role}.` : name ? `You are signed in as ${name}.` : 'You are signed in as yourself.';
  const cap = `${sample.who.charAt(0).toUpperCase()}${sample.who.slice(1)}`;
  return [
    ['What you see', `${cap}’s Studio with one sample item. It is invented. No member’s records are shown.`],
    ['What you can do', 'Open the sample and look around. Its buttons are off, so nothing is sent, saved or changed for anyone.'],
    ['Your own authority', `Unchanged. ${signedIn} ${sample.authorityNote}`],
    ['A real member’s Studio', 'Use View As on their row in Team: a typed reason, the authenticator, 30 minutes, recorded in Security.'],
  ];
}
