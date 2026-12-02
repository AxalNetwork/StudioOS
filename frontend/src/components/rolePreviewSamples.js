/**
 * D9265 (#9265) — the one read-only Sample each HQ-held Investor, Advisor and
 * Operating Partner preview opens on, and the words around it, built to
 * `design/incoming/Studio Home Role Previews Page.dc.html` (SRP00 to SRPH).
 *
 * A preview is a ROLE, not a person (D8730). The sample is invented, bracketed
 * and bundled with the page: nothing is fetched for it, so it cannot load or
 * fail, and it is the same on every visit. It carries no id, no link to a
 * member's record and no action that writes: its next steps are drawn off, with
 * the reason. "Sample" is the word for an invented record; "Example" stays for
 * questions (#8730). Pure, so a Node test reads every role.
 */

/** The roles that open on a sample, keyed by the Studio home's profile. */
export const SAMPLE_ROLES = Object.freeze(['investor', 'advisor', 'partner']);

export const SAMPLE_COPY = Object.freeze({
  chip: 'Sample',
  invented: 'Invented for this preview · not a member’s record',
  inventedReadOnly: 'Invented for this preview · not a member’s record · read only',
  attentionHeading: 'Needs attention',
  noticeLine: (label) => `You are looking at the ${label} role, not a person. The work below is a sample.`,
  disclosure: 'What can I do here?',
  previewChip: 'Preview',
  options: 'Studio options',
  arrange: 'Arrange modules',
  arrangeWhy: (label) => `Your own preview layout for the ${label} Studio. A member’s layout is theirs and is not changed.`,
  reset: (label) => `Reset to the ${label} default`,
  resetWhy: (count) => `${count} modules, in the order a new member starts with.`,
  optionsFoot: 'Arranging modules shows nothing more: they stay withheld in a preview.',
  back: 'Back to Studio',
  closed: 'Sample closed. You are back on Studio.',
  withheld: 'Withheld in preview',
  restWhy: 'These hold a member’s own records, so a preview shows none of them, and none is shown as 0.',
  restCount: (n) => `${n} parts hold a member’s own records`,
  aboveModules: 'Above the modules',
  openTeam: 'Open Team',
});

/**
 * Each role's sample (SRP02 to SRP08). `rows` are the sheet's facts; `next` are
 * the role's next steps, always drawn off. Every name, venture and figure is
 * bracketed sample content and agrees across the three roles.
 */
export const ROLE_SAMPLES = Object.freeze({
  investor: Object.freeze({
    role: 'investor',
    label: 'Investor',
    who: 'an investor',
    sub: 'What an investor’s Studio starts with: deals to review, money due and what arrived.',
    kind: 'Deal awaiting review',
    title: '[Atlas Orchard] · Seed · ask [$1,500,000]',
    reason: 'In Screening for 3 days. It matches your sector, stage and region.',
    meta: 'Shared with you Thu 26 Nov · logistics software · Germany',
    verb: 'Review deal',
    sheetTitle: 'Sample deal · [Atlas Orchard]',
    rows: Object.freeze([
      ['Stage', 'Screening · 3 days'], ['Round', 'Seed'], ['Ask', '[$1,500,000]'], ['Sector', '[Logistics software]'],
      ['Region', '[Germany]'], ['Founder', '[Maya Ruiz]'], ['Shared with you', 'Thu 26 Nov 2026'],
    ]),
    sections: Object.freeze([
      Object.freeze({
        heading: 'Fit with your thesis',
        items: Object.freeze([
          { label: 'Sector · Match', tone: 'ok' }, { label: 'Stage · Match', tone: 'ok' }, { label: 'Region · Match', tone: 'ok' },
          { label: 'Ticket · Outside', tone: 'none', note: 'Your ticket is [$100,000 – $500,000]; the round is [$1,500,000].' },
        ]),
      }),
    ]),
    nextHeading: 'What an investor does next',
    next: Object.freeze(['Ask for the data room', 'Move to Diligence', 'Pass on this deal']),
    modules: Object.freeze(['Needs you', 'Funds', 'Returns', 'Thesis fit on live deals', 'Arrivals', 'Upcoming events', 'Usage & quota', 'Deal lifecycle']),
    own: Object.freeze(['Eadwyn’s investor interview', 'Skills, values and investor archetype', 'Thesis band']),
    dest: 'Deals › the deal’s room',
    authority: 'Here you can read deals and keep notes; investment decisions and closing actions stay in HQ.',
  }),
  advisor: Object.freeze({
    role: 'advisor',
    label: 'Advisor',
    who: 'an advisor',
    sub: 'What an advisor’s Studio starts with: today’s sessions, clients and earnings.',
    kind: 'Booked session',
    title: '[Maya Ruiz] · [Atlas Orchard] · Tue 1 Dec, 10:00–10:45',
    reason: 'Confirmed. She wants help pricing her first enterprise pilot.',
    meta: 'Berlin time (UTC+1) · 45 min · video link recorded',
    verb: 'Open session',
    sheetTitle: 'Sample session · [Maya Ruiz]',
    rows: Object.freeze([
      ['When', 'Tue 1 Dec 2026 · 10:00–10:45'], ['Time zone', 'Berlin time (UTC+1)'], ['Status', 'Confirmed'],
      ['Where', 'Video link recorded · Join opens 15 minutes before'], ['Founder', '[Maya Ruiz] · [Atlas Orchard]'], ['Topic', '[Pricing the first enterprise pilot]'],
    ]),
    sections: Object.freeze([
      Object.freeze({
        heading: 'Her notes for the session',
        quote: '[We have a pilot offer from a 400-person freight company. I need a price that does not anchor us too low for the next three.]',
      }),
    ]),
    nextHeading: 'What an advisor does next',
    next: Object.freeze(['Join the call', 'Message [Maya]', 'Ask to move the time']),
    modules: Object.freeze(['Today', 'Storefront', 'Engagements', 'Consented proof', 'Earnings']),
    own: Object.freeze(['Eadwyn’s advisor interview', 'Skills, values and archetype']),
    dest: 'Calendar › the session',
    authority: 'Outside the sample, anything you do goes out as you.',
  }),
  partner: Object.freeze({
    role: 'partner',
    label: 'Operating Partner',
    short: 'Partner',
    who: 'an operating partner',
    sub: 'What an operating partner’s Studio starts with: engagements at risk, dates due and capacity.',
    kind: 'Delivery date at risk',
    title: '[Atlas Orchard] · [Pricing page live] due Thu 3 Dec',
    reason: 'Due in 4 days, and the client has not signed off the pricing yet.',
    meta: '[Go-to-market sprint] · 1 open blocker on the client side',
    verb: 'Open engagement',
    sheetTitle: 'Sample engagement · [Atlas Orchard]',
    rows: Object.freeze([
      ['Client', '[Atlas Orchard]'], ['Engagement', '[Go-to-market sprint] · project'], ['Health', 'At risk'], ['Milestones', '2 of 3 done'],
    ]),
    sections: Object.freeze([
      Object.freeze({
        heading: 'What is at risk',
        items: Object.freeze([
          { label: '[Pricing page live]', note: 'Due Thu 3 Dec 2026 · in 4 days · Open', tone: 'risk' },
          { label: '[Positioning brief]', note: 'Done Fri 20 Nov 2026 · Signed off', tone: 'ok' },
          { label: '[ICP interviews]', note: 'Done Fri 13 Nov 2026 · Signed off', tone: 'ok' },
        ]),
        blocker: 'Open blocker · client side: [Pricing sign-off] · opened Tue 24 Nov 2026',
      }),
    ]),
    nextHeading: 'What a partner does next',
    next: Object.freeze(['Message the client', 'Move the due date', 'Mark the blocker resolved']),
    modules: Object.freeze(['Firm tiles', 'Operating brief', 'Firm feed']),
    own: Object.freeze(['Eadwyn’s partner interview', 'Skills, working values and archetype', 'Firm and specialization']),
    dest: 'Delivery › Board › the engagement',
    authority: 'Outside the sample, anything you do goes out as you.',
  }),
});

/** The sample for a Studio profile, or null for a role that has none (Founder and Exploring keep D8730). */
export function sampleFor(role) {
  return Object.prototype.hasOwnProperty.call(ROLE_SAMPLES, role) ? ROLE_SAMPLES[role] : null;
}

/** The notice's short name ("Partner preview"), and the role's full name everywhere else. */
export function shortLabel(sample) {
  return sample?.short || sample?.label || '';
}

/** Why the sheet's buttons are off, naming where the card leads in a member's own Studio. */
export function offReason(sample) {
  return `These buttons are off in a sample: there is no member to act for. In ${sample.who}’s own Studio this card opens ${sample.dest}.`;
}

/** The verb's accessible name: the verb, that it is a sample, and what it opens (brackets are not read aloud). */
export function verbLabel(sample) {
  return `${sample.verb}: sample, ${sample.title.replace(/\[|\]/g, '')}`;
}

/**
 * The four lines of "What can I do here?" (SRP11): the one place preview and
 * authority are explained. `viewer` is the signed-in operator; their name and
 * role are their own, never invented.
 */
export function authorityLines(sample, viewer = {}) {
  const who = sample.who.charAt(0).toUpperCase() + sample.who.slice(1);
  const title = viewer.superAdmin === true ? 'Super Admin' : 'an administrator';
  const name = String(viewer.name || '').trim();
  const signedIn = viewer.superAdmin === true ? `Super Admin${name ? ` ${name}` : ''}` : `${title}${name ? `, ${name}` : ''}`;
  return [
    { term: 'What you see', text: `${who}’s Studio with one sample item. It is invented. No member’s records are shown.` },
    { term: 'What you can do', text: 'Open the sample and look around. Its buttons are off, so nothing is sent, saved or changed for anyone.' },
    { term: 'Your own authority', text: `Unchanged. You are signed in as ${signedIn}. ${sample.authority}` },
    { term: 'A real member’s Studio', text: 'Use View As on their row in Team: a typed reason, the authenticator, 30 minutes, recorded in Security.' },
  ];
}

/**
 * Open and close the sample sheet, keeping the card's verb as the place focus
 * returns to and saying so politely (SRP04). `trigger` is read when the sheet
 * closes, so the verb is focused even if it re-rendered.
 */
export function sheetController({ setOpen, setStatus, trigger }) {
  return {
    open() { setStatus(''); setOpen(true); },
    close() {
      setOpen(false);
      setStatus(SAMPLE_COPY.closed);
      const el = trigger?.current;
      if (el && el.isConnected !== false) el.focus?.();
    },
  };
}
