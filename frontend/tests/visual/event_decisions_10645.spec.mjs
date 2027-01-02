/**
 * #10645 part 3 (D10645-p3, boards EVD-01 to EVD-22): the event decision on My events, as a founder at 1440 and 390, light and
 * dark: Upcoming, the brief, field notes, the follow-up queue and the 30-day review. Axe finds no fault, nothing runs past the
 * screen, and on a phone no control is under 44px. Then what a failed save or read leaves on those screens. Every name is made up; every API answer is a fixture.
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
const answer = (state, reviewer) => ({ state, packet_uid: 'p1', title: 'Example pilot packet', version: 1, latest_version: state === 'returned' ? 2 : 1, evidence: 'Signed pilot with a cold-store operator', decided_at: '2026-10-20 09:00:00', reviewer });
const PACKETS = { more: false, packets: [{ uid: 'p1', title: 'Example pilot packet', version: 2, study: 'Example cold-chain study', evidence: [{ key: 'a', label: 'Signed pilot with a cold-store operator' }] }] };
const REVIEW = {
  state: 'open', opens_on: '2026-10-10', research: { accepted: 1, reason: null, questions: PAST.questions.map((q) => ({ ...q, notes: q.index === 1 ? 0 : 1, answer: [answer('accepted', 'Example Reviewer'), answer('returned', 'Example Reviewer'), null][q.index] })) },
  commercial: { eligible: 1, confirmed: 1, rate: 1, reason: null, meetings: PAST.followups.map((x) => ({ uid: x.uid, organisation: x.organisation, status: x.status, outcome: x.outcome, eligible: x.status === 'outcome' })), scanned_only: ['Operator Y'] },
  decision: { choice: 'in_person', decided_at: '2026-08-14 09:00:00', planned: { money_minor: 77000, currency: 'EUR', days: 2.5 }, spent: null },
};

async function open(page, request, { width, theme, at, answer = () => null }) {
  const m = await prepare(page, request);
  await page.setViewportSize({ width, height: 900 });
  await page.route('**/api/**', async (route) => {
    const p = new URL(route.request().url()).pathname, json = (body) => route.fulfill({ json: body });
    const own = answer(p, route.request().method());
    if (own) return route.fulfill(own);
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
/** Axe finds no fault, nothing runs past the screen, and on a phone no control is under 44px. */
async function sound(page, el, id, name, width) {
  const axe = await new AxeBuilder({ page }).include(`[data-testid="${id}"]`).analyze();
  expect.soft(axe.violations.map((v) => `${name} ${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(' | ')}`)).toEqual([]);
  expect.soft(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), name).toBeLessThanOrEqual(0);
  if (width < 768) for (const b of await el.locator('button:visible, a:visible, select:visible').all()) {
    if (await b.evaluate((n) => n.tagName === 'A' && getComputedStyle(n).display === 'inline')) continue;
    expect.soft((await b.boundingBox()).height, `${name}: ${await b.textContent()}`).toBeGreaterThanOrEqual(44);
  }
}
const no = (status, code, message) => ({ status, json: { error: code, code, message, detail: message } });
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
      await sound(page, el, id, name, width);
    }
  });

  test(`a new brief whose decision fails keeps the reason and the choice at ${width}px, ${theme}`, async ({ page, request }, testInfo) => {
    const made = { ...NEXT, uid: 'made', title: 'Example new fair', revision: 1, notes: [], followups: [], organisations: [], notes_per_question: [] };
    await open(page, request, { width, theme, at: '/my/events?brief=new', answer: (p, method) => (p === '/api/event-decisions/briefs' && method === 'POST' ? { status: 201, json: { brief: made } }
      : p === '/api/event-decisions/briefs/made' ? { json: { brief: made } }
        : p === '/api/event-decisions/briefs/made/decision' ? no(503, 'event_decisions_unreadable', 'Your event records could not be reached. Nothing was saved. Try again in a moment.') : null) });
    await page.getByTestId('event-sheet-title').fill('Example new fair');
    await page.getByTestId('event-sheet-primary').fill('Do operators lose money to sensor downtime?');
    await page.getByTestId('event-choice-remote').check();
    await page.getByTestId('event-sheet-decide').click();
    await expect(page).toHaveURL(/brief=made/);
    await expect(page.getByTestId('event-sheet-refusal')).toContainText('Your draft was saved. The decision was not:');
    await expect(page.getByTestId('event-choice-remote')).toBeChecked();
    await page.screenshot({ path: testInfo.outputPath(`decision-failed-${width}-${theme}.png`), fullPage: true });
    await sound(page, page.getByTestId('event-brief-sheet'), 'event-brief-sheet', 'decision failed', width);
  });

  test(`a brief changed elsewhere is read again with what was typed kept at ${width}px, ${theme}`, async ({ page, request }, testInfo) => {
    let moved = false;
    const more = { notes: [], followups: [], organisations: [], notes_per_question: [] };
    await open(page, request, { width, theme, at: '/my/events?brief=next', answer: (p, method) => {
      if (p !== '/api/event-decisions/briefs/next') return null;
      if (method === 'PUT') { moved = true; return no(409, 'brief_changed', 'This brief was changed since you opened it. Nothing was saved. Read it again.'); }
      return { json: { brief: { ...NEXT, ...more, ...(moved ? { revision: 3, alternative: 'Two buyer calls' } : {}) } } };
    } });
    await expect(page.getByTestId('event-sheet-primary')).toHaveValue(/sensor downtime/);
    await page.getByTestId('event-sheet-primary').fill('What did downtime cost last year?');
    await page.getByTestId('event-sheet-save').click();
    await expect(page.getByTestId('event-sheet-refusal')).toContainText('Read it again.');
    await page.screenshot({ path: testInfo.outputPath(`changed-${width}-${theme}.png`), fullPage: true });
    await sound(page, page.getByTestId('event-brief-sheet'), 'event-brief-sheet', 'changed elsewhere', width);
    await page.getByTestId('event-sheet-reread').click();
    await expect(page.getByTestId('event-sheet-again')).toBeFocused();
    await expect(page.getByTestId('event-sheet-refusal')).toHaveCount(0);
    await expect(page.getByTestId('event-sheet-primary')).toHaveValue('What did downtime cost last year?');
    await expect(page.getByTestId('event-sheet-alternative')).toHaveValue('Two buyer calls');
    await page.screenshot({ path: testInfo.outputPath(`read-again-${width}-${theme}.png`), fullPage: true });
    await sound(page, page.getByTestId('event-brief-sheet'), 'event-brief-sheet', 'read again', width);
  });

  test(`an answer is linked by keyboard, a refusal stays in the dialog and focus comes back, at ${width}px, ${theme}`, async ({ page, request }, testInfo) => {
    let packetsDown = true, refuse = true;
    const sent = [];
    await open(page, request, { width, theme, at: '/my/events/past?brief=past&view=review', answer: (p, method) => {
      if (p === '/api/event-decisions/packets') return packetsDown ? no(503, 'event_decisions_unreadable', 'Your event records could not be reached.') : { json: PACKETS };
      if (!p.endsWith('/answers/2')) return null;
      sent.push(method);
      return refuse ? no(404, 'packet_not_found', 'That packet version is not one of yours.') : { json: { question: 2, linked: true } };
    } });
    const link = page.getByTestId('event-answer-link-2'), dialog = page.getByTestId('event-answer-dialog');
    // A long state goes under its question; it never squeezes the question or covers it.
    await expect(page.getByTestId('event-answer-row')).toHaveCount(3);
    for (const row of await page.getByTestId('event-answer-row').all()) expect(await row.locator('> div > span').first().evaluate((n) => n.getBoundingClientRect().width)).toBeGreaterThanOrEqual(150);
    await link.focus(); await page.keyboard.press('Enter');
    await expect(dialog).toContainText('This is not the same as having none');
    await page.screenshot({ path: testInfo.outputPath(`answer-unread-${width}-${theme}.png`), fullPage: true });
    packetsDown = false;
    await dialog.getByRole('button', { name: 'Retry' }).click();
    await page.getByTestId('event-answer-packet').selectOption('p1');
    await page.getByTestId('event-answer-item').selectOption('a');
    await sound(page, dialog, 'event-answer-dialog', 'link an answer', width);
    await page.screenshot({ path: testInfo.outputPath(`answer-${width}-${theme}.png`), fullPage: true });
    await page.getByTestId('event-answer-dialog-save').click();
    await expect(page.getByTestId('event-answer-dialog-refusal')).toContainText('not one of yours');
    await expect(page.getByTestId('event-answer-item')).toHaveValue('a');
    refuse = false;
    await page.getByTestId('event-answer-dialog-save').press('Enter');
    await expect(dialog).toHaveCount(0);
    await expect(page.getByTestId('event-after-said')).toContainText('Answer linked to Example pilot packet, version 2');
    await expect(link).toBeFocused();
    expect(sent).toEqual(['PUT', 'PUT']);
    await link.press('Enter'); await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0); await expect(link).toBeFocused();
  });

  test(`ventures that could not be read are said, with a Retry, at ${width}px, ${theme}`, async ({ page, request }, testInfo) => {
    let down = true;
    const answer = (p) => (p === '/api/projects' && down ? no(500, 'server_error', 'Something went wrong.') : null);
    for (const [name, at, id] of SCREENS.filter(([n]) => ['past', 'notes', 'followups'].includes(n))) {
      down = true;
      await open(page, request, { width, theme, at, answer });
      const el = page.getByTestId(id), unread = el.getByTestId('event-ventures-unread');
      await expect(unread).toContainText('Your ventures could not be read');
      await page.screenshot({ path: testInfo.outputPath(`ventures-unread-${name}-${width}-${theme}.png`), fullPage: true });
      await sound(page, el, id, `ventures unread, ${name}`, width);
      down = false;
      await unread.getByRole('button', { name: 'Retry' }).click();
      await expect(unread).toHaveCount(0);
      if (name === 'notes') await expect(el.getByRole('button', { name: 'Share with your team' }).first()).toBeVisible();
      if (name === 'past') await expect(page.getByTestId('event-shared')).toBeVisible();
    }
  });
}
