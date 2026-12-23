/**
 * #10645 part 3 (D10645-p3, boards EVD-01 to EVD-22): the event decision on My events, as a founder at 1440 and 390, light and
 * dark: Upcoming, the brief, field notes, the follow-up queue and the 30-day review. Axe finds no fault, nothing runs past the
 * screen, and on a phone no control is under 44px. Every name is made up; every API answer is a fixture.
 */
import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { prepare } from './_editor.mjs';
test.setTimeout(60_000);

const opt = (money_minor, days, resolves, access, note = null) => ({ money_minor, days, resolves, access, note });
const base = {
  event_id: null, place: 'Lisbon', access: { confidence: 'medium', reason: 'Three target operators are listed speakers.' }, rights: { text: 'Talks may be quoted with attribution. No recording.', source: 'organiser terms' },
  reminder: { allowed: true, reason: null }, alternative: 'Five operator calls', currency: 'EUR', revision: 2, updated_at: '2026-10-01 10:00:00',
  options: { in_person: opt(77000, 2.5, 'likely', 'medium', 'ticket and travel'), remote: opt(15000, 1, 'partly', 'low'), host: opt(120000, 6, 'likely', 'high'), decline: opt(0, 3, null, null) },
  questions: [{ index: 0, text: 'Do operators lose money to sensor downtime?' }, { index: 1, text: 'Which buyers sign a pilot without procurement?' }, { index: 2, text: 'Do insurers ask for temperature logs?' }],
};
const on = (day, over = {}) => ({ state: 'verified', source: { kind: 'official', url: 'https://organiser.example/date', read_on: '2026-10-02' }, starts_at: `${day} 09:00:00`, ends_at: `${day} 18:00:00`, timezone: 'Europe/Lisbon', announced_for: null, ...over });
const NEXT = { ...base, uid: 'next', title: 'Example logistics summit', date: on('2026-11-12'), decision: null };
const LATER = { ...base, uid: 'later', title: 'Example investor day', questions: [], place: null, decision: null, reminder: { allowed: false, reason: 'date_not_verified' }, date: { state: 'unconfirmed', source: { kind: 'announcement', url: null, read_on: '2026-10-09' }, starts_at: null, ends_at: null, timezone: null, announced_for: 'spring 2027' } };
const DECLINED = { ...base, uid: 'no', title: 'Example founder breakfast', date: on('2026-11-06'), decision: { choice: 'decline', decided_at: '2026-10-09 09:00:00' } };
const note = (uid, kind, organisation, body, more = {}) => ({ uid, kind, body, organisation, org_key: organisation.toLowerCase(), question: null, happened_at: '2026-09-10 10:42:00', timezone: 'Europe/Lisbon', permission: null, sharing: { state: 'private' }, ...more });
const f = (uid, organisation, status, purpose, permitted_use, more = {}) => ({ uid, organisation, org_key: organisation.toLowerCase(), owner: { id: 1, name: 'Example Founder', me: true }, purpose, permitted_use, due_at: '2026-09-19 10:00:00', timezone: 'Europe/Lisbon', status, outcome: null, closed_at: status === 'open' ? null : '2026-09-18 10:00:00', ...more });
const PAST = {
  ...base, uid: 'past', title: 'Example cold-chain fair', date: on('2026-09-10'), decision: { choice: 'in_person', decided_at: '2026-08-14 09:00:00' },
  notes: [note('n1', 'observation', 'Operator X', 'Their operations lead logs downtime weekly; nobody puts a cost on it.', { question: 0 }), note('n2', 'next_step', 'Operator X', 'Agreed to a 20-minute call to share a cost estimate.', { permission: { how: 'said in person', for: 'one call about downtime costs' } }),
    note('n3', 'badge_scan', 'Operator Y', null), note('n4', 'observation', 'Insurer Z', 'Their broker said renewals now ask for temperature logs.', { question: 2, sharing: { state: 'revoked', at: '2026-09-13 09:00:00' } }), note('n5', 'outcome', 'Buyer W', 'A three-month pilot was signed.', { sharing: { state: 'team', project_id: 5, at: '2026-09-14 09:00:00' } })],
  organisations: [{ key: 'operator x', spellings: ['Operator X', 'Operator-X BV'], permission: 'recorded' }, { key: 'operator y', spellings: ['Operator Y'], permission: 'not_recorded' }, { key: 'insurer z', spellings: ['Insurer Z'], permission: 'not_recorded' }, { key: 'buyer w', spellings: ['Buyer W'], permission: 'not_recorded' }],
  followups: [f('f1', 'Operator X', 'open', 'Get the downtime cost estimate', 'One call, agreed in person'), f('f2', 'Buyer W', 'outcome', 'Price a three-month pilot', 'Asked us to send a proposal', { outcome: 'Pilot signed' }), f('f3', 'Insurer Z', 'missed', 'See their renewal checklist', 'They booked the slot')],
  notes_per_question: [{ index: 0, count: 1 }, { index: 1, count: 0 }, { index: 2, count: 1 }],
};
const REVIEW = {
  state: 'open', opens_on: '2026-10-10', research: { accepted: null, reason: 'review_not_available', questions: PAST.questions.map((q) => ({ ...q, notes: q.index === 1 ? 0 : 1 })) },
  commercial: { eligible: 1, confirmed: 1, rate: 1, reason: null, meetings: PAST.followups.map((x) => ({ uid: x.uid, organisation: x.organisation, status: x.status, outcome: x.outcome, eligible: x.status === 'outcome' })), scanned_only: ['Operator Y'] },
  decision: { choice: 'in_person', decided_at: '2026-08-14 09:00:00', planned: { money_minor: 77000, currency: 'EUR', days: 2.5 }, spent: null },
};

async function open(page, request, { width, theme, at }) {
  const m = await prepare(page, request);
  await page.setViewportSize({ width, height: 900 });
  await page.route('**/api/**', async (route) => {
    const p = new URL(route.request().url()).pathname, json = (body) => route.fulfill({ json: body });
    if (p === '/api/auth/me') return json({ ...m.user, role: 'founder' });
    if (p === '/api/onboarding/progress') return json({ flow: 'founder', completed_at: '2026-10-01' });
    if (p === '/api/settings/appearance') return json({ theme });
    if (p === '/api/event-decisions/briefs') return json({ briefs: [NEXT, LATER, DECLINED, PAST] });
    if (p === '/api/event-decisions/briefs/next') return json({ brief: { ...NEXT, notes: [], followups: [], organisations: [], notes_per_question: [] } });
    if (p === '/api/event-decisions/briefs/past') return json({ brief: PAST });
    if (p === '/api/event-decisions/briefs/past/review') return json({ review: REVIEW });
    if (p === '/api/event-decisions/followups') return json({ followups: [f('g1', 'Buyer W', 'open', 'Send the pilot terms', 'Asked for them')] });
    if (p === '/api/event-decisions/shared') return json({ notes: [{ ...note('s1', 'observation', 'Operator X', 'They want a pilot in spring.'), author: 'Example Cofounder', mine: false }] });
    if (p === '/api/projects') return json([{ id: 5, name: 'Example Labs' }]);
    if (p === '/api/projects/5/members') return json({ members: [{ user_id: 2, name: 'Example Cofounder', role: 'cofounder' }] });
    if (p === '/api/events') return json({ hosting: [], attending: [], past: { places: [], total: 0 } });
    return json({ items: [], events: [], invitations: [], proposals: [], companies: [], subscribed: false });
  });
  await page.goto(at);
}
const SCREENS = [
  ['upcoming', '/my/events', 'event-decide-card'], ['brief', '/my/events?brief=next', 'event-brief-sheet'], ['past', '/my/events/past', 'event-past-briefs'],
  ['notes', '/my/events/past?brief=past', 'event-after-notes'], ['followups', '/my/events/past?brief=past&view=followups', 'event-after-followups'], ['review', '/my/events/past?brief=past&view=review', 'event-after-review'],
];
for (const theme of ['light', 'dark']) for (const width of [1440, 390]) {
  test(`the event decision at ${width}px, ${theme}`, async ({ page, request }, testInfo) => {
    for (const [name, at, id] of SCREENS) {
      await open(page, request, { width, theme, at });
      const el = page.getByTestId(id);
      await expect(el).toBeVisible();
      if (name === 'brief') await expect(page.getByTestId('event-sheet-primary')).toHaveValue(/sensor downtime/);
      if (name === 'review') await expect(page.getByTestId('event-review')).toBeVisible();
      if (name !== 'brief') await el.scrollIntoViewIfNeeded();
      await page.screenshot({ path: testInfo.outputPath(`${name}-${width}-${theme}.png`), fullPage: true });
      const axe = await new AxeBuilder({ page }).include(`[data-testid="${id}"]`).analyze();
      expect.soft(axe.violations.map((v) => `${name} ${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(' | ')}`)).toEqual([]);
      expect.soft(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), name).toBeLessThanOrEqual(0);
      if (width < 768) for (const b of await el.locator('button:visible, a:visible, select:visible').all()) {
        if (await b.evaluate((n) => n.tagName === 'A' && getComputedStyle(n).display === 'inline')) continue;
        expect.soft((await b.boundingBox()).height, `${name}: ${await b.textContent()}`).toBeGreaterThanOrEqual(44);
      }
    }
  });
}
