/**
 * D10633 (#10633, canvas NRD-01 to NRD-07): review cases with three accounts, on the real Worker (`server.ts`, seeded
 * by `_venturespace_seed.ts`). A sends a shortlist; B, the named reviewer, opens it from the notification; A sends a
 * later revision; B's old link shows what changed; B accepts in one tab and loses the race in another; A's own page
 * shows the result. Then a diligence request is sent from the data room, reassigned to C and returned, and C's access
 * ends. After that the boards' states, answered here, in light and dark, with axe, no page wider than the screen and
 * 44px targets on a phone. Every name, fund and note is made up. The server has no queue: reminders are in
 * `cloudflare-worker/test/review_case_notices_10633.test.ts`.
 *
 * Screenshots go to the test's own output folder, or to the folder `D10633_SHOTS` names. They are not baselines.
 *
 *   npm run build   (repo root)
 *   cd frontend && npx --no-install playwright test -c tests/visual/playwright.config.mjs review_cases_10633.spec.mjs
 */
import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { CONSENT_VERSION } from '../../src/lib/cookieConsent.js';
test.setTimeout(240_000);

const NOW = new Date('2026-10-20T10:00:00Z');
const TITLE = 'Made-up seed investors';
const REQUEST = 'Made-up customer contracts';
const PRIVATE = 'Made-up note for the owner alone';
const REASON = 'The second page is missing.';
const opened = [];
test.afterEach(async () => {
  for (const context of opened.splice(0)) {
    for (const p of context.pages()) await p.unrouteAll({ behavior: 'ignoreErrors' });
    await context.unrouteAll({ behavior: 'ignoreErrors' });
    await context.close();
  }
});

async function signedIn(browser, account, width, theme = 'light') {
  const context = await browser.newContext({ viewport: { width, height: 900 }, baseURL: test.info().project.use.baseURL, serviceWorkers: 'block', reducedMotion: 'reduce', locale: 'en-US', timezoneId: 'UTC' });
  opened.push(context);
  await context.addInitScript(({ token, user, consentVersion }) => {
    localStorage.setItem('token', token);
    localStorage.setItem('user', JSON.stringify(user));
    localStorage.setItem('axal_cookie_consent_v1', JSON.stringify({ version: consentVersion, decided: true, updatedAt: '2026-10-20T00:00:00Z', categories: { essential: true } }));
  }, { token: account.token, user: account.user, consentVersion: CONSENT_VERSION });
  await context.route((url) => url.hostname !== '127.0.0.1', (route) => route.abort('blockedbyclient'));
  if (theme === 'dark') await context.route('**/api/settings/appearance', (route) => (route.request().method() === 'GET' ? route.fulfill({ json: { theme: 'dark' } }) : route.continue()));
  const page = await context.newPage();
  await page.clock.setFixedTime(NOW);
  return page;
}
/** The app draws once more after its own reads, so a page is used only once they have answered. */
const go = async (page, path) => { await page.goto(path); await page.waitForLoadState('networkidle'); };
const noSideScroll = (page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
const axe = async (page, scope) => {
  const found = await new AxeBuilder({ page }).include(scope).analyze();
  expect(found.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(' ')}`)).toEqual([]);
};
const tall = async (page, scope) => {
  for (const el of await page.locator(`${scope} button:visible, ${scope} a:visible, ${scope} select:visible, ${scope} input:visible`).all()) {
    expect((await el.boundingBox()).height, await el.innerText()).toBeGreaterThanOrEqual(44);
  }
};
const good = async (page, scope, phone) => { await axe(page, scope); if (phone) await tall(page, scope); expect(await noSideScroll(page)).toBe(true); };
const shoot = (page, name, fullPage = true) => page.screenshot({ path: process.env.D10633_SHOTS ? `${process.env.D10633_SHOTS}/${name}.png` : test.info().outputPath(`${name}.png`), fullPage });
const people = async (request, width) => (await (await request.get('/__visual/manifest')).json()).venturespace.find((x) => x.scenario === 'review_case' && x.width === width);
/** A case still to decide is a full-height sheet on a phone and the page itself on a wide screen. */
const caseScope = (phone) => `[data-testid="${phone ? 'case-sheet' : 'case-page'}"]`;

for (const width of [1440, 390]) {
  test(`a shortlist and a diligence request are reviewed, at ${width}px`, async ({ browser, request }) => {
    const phone = width === 390, scope = caseScope(phone);
    const c = await people(request, width);
    const study = `rc-study-${width}`;
    const call = async (who, method, path, data) => {
      const r = await request.fetch(path, { method, headers: { Authorization: `Bearer ${who.token}` }, ...(data ? { data } : {}) });
      return { status: r.status(), text: await r.text() };
    };
    const ok = async (...a) => { const r = await call(...a); expect(r.status, `${a[1]} ${a[2]}: ${r.text}`).toBeLessThan(300); return JSON.parse(r.text); };

    // A sends the shortlist from the study's own panel, from a meeting follow-up.
    const a = await signedIn(browser, c.a, width);
    await go(a, `/research/projects/${study}`);
    await a.getByTestId('source-review-send').click();
    const send = a.getByTestId('send-review-sheet');
    await expect(send.getByTestId('case-items')).toContainText('Made-up Fund D');
    await expect(send).not.toContainText(PRIVATE);
    await send.getByTestId('send-review-go').click();
    await expect(send).toContainText('Choose a reviewer.');
    await send.getByTestId('send-review-person').selectOption({ label: c.b.user.name });
    await send.getByTestId('send-review-date').fill('2026-10-21');
    await send.getByTestId('send-review-time').fill('17:00');
    await send.getByTestId('send-review-follow-up').selectOption({ label: 'Have a co-founder check the shortlist' });
    await good(a, '[data-testid="send-review-sheet"]', phone);
    await shoot(a, `send-${width}-light`, false);
    await send.getByTestId('send-review-go').click();
    await expect(a.getByTestId('source-review-sent')).toHaveText(`Sent to ${c.b.user.name} as revision 1.`);
    await expect(a.getByTestId('source-review')).toContainText(`Revision 1 is waiting on ${c.b.user.name}.`);
    await axe(a, '[data-testid="shortlist-review"]');

    // B finds one notification. It names no venture, and it opens the case.
    const b = await signedIn(browser, c.b, width);
    await go(b, '/inbox');
    await expect(b.getByTestId('inbox-views')).toBeVisible();
    await expect(b.getByText('A shortlist is waiting for your review')).toHaveCount(1);
    await shoot(b, `all-${width}-light`);
    await b.getByText('A shortlist is waiting for your review').click();
    await expect(b).toHaveURL(/\/inbox\?case=[a-f0-9]{32}&rev=1$/);
    const uid = new URL(b.url()).searchParams.get('case');
    await expect(b.locator(scope)).toContainText('Made-up Fund B');
    await expect(b.locator(scope)).toContainText('From a meeting follow-up on 16 Oct 2026.');
    await expect(b.getByTestId('case-record-read')).toContainText('20 Oct 2026, 10:00');
    await expect(b.getByTestId('case-record-decided')).toContainText('Not decided');
    await good(b, scope, phone);

    // Reading moved nothing: the case still waits on B, and A sees the same.
    const seen = await ok(c.b, 'GET', `/api/review-cases/${uid}`);
    expect(seen.case.waiting_on).toEqual({ you: true, name: c.b.user.name });
    expect(seen.case.decision).toBe(null);

    // A changes three entries and sends revision 2 while B's page is open.
    const note = (fund, body) => ok(c.a, 'PUT', `/api/research/projects/${study}/subject-notes/fund/rc-fund-${fund}`, { expected_revision: 1, ...body });
    await note('a', { rationale: 'Leads seed rounds, and confirmed it in October' });
    await note('c', { status: 'shortlisted' });
    await note('d', { status: 'set_aside' });
    await go(a, `/research/projects/${study}`);
    await a.getByTestId('source-review-send').click();
    await send.getByTestId('send-review-person').selectOption({ label: c.b.user.name });
    await send.getByTestId('send-review-date').fill('2026-10-21');
    await send.getByTestId('send-review-time').fill('17:00');
    await send.getByTestId('send-review-go').click();
    await expect(a.getByTestId('source-review-sent')).toHaveText(`Sent to ${c.b.user.name} as revision 2.`);

    // B presses Decide on revision 1: nothing is applied, and the new changes come first.
    await b.getByTestId('case-accept').click();
    await expect(b.getByTestId('case-stale')).toContainText('Revision 2 was sent before your decision arrived.');
    await expect(b.getByTestId('case-stale')).toBeFocused();
    await b.getByTestId('case-accept').focus();
    await expect(b.getByTestId('case-accept')).toHaveAccessibleDescription(/Review the new changes first/);
    // The old link opens the current case and says what changed since it was made.
    await go(b, `/inbox?case=${uid}&rev=1`);
    await expect(b.locator(scope)).toContainText('What changed · r1 to r2');
    for (const words of ['Added', 'Removed', 'Changed', 'confirmed it in October', 'Made-up Fund C']) await expect(b.getByTestId('case-changes')).toContainText(words);
    if (!phone) await expect(b.getByTestId('case-changed')).toContainText('The notification pointed at revision 1.');
    await good(b, scope, phone);
    await shoot(b, `diff-${width}-real`, !phone);
    await b.getByTestId('case-whole').click();
    await expect(b.getByTestId('case-items')).toContainText('Made-up Fund B');

    // A asks B about a diligence request, from the data room.
    await go(a, '/raise/data-room/requests');
    const dd = a.getByTestId('requests-diligence');
    await dd.getByTestId('source-review-send').click();
    await expect(send).toContainText('Ask a co-founder first');
    await send.getByTestId('send-review-file').selectOption({ label: 'Made-up plan.pdf' });
    await expect(send.getByTestId('case-items')).toContainText('Made-up plan.pdf · PDF, size not recorded · copy ');
    await expect(send.getByTestId('case-items')).not.toContainText('Reason not recorded');
    await send.getByTestId('send-review-person').selectOption({ label: c.b.user.name });
    await good(a, '[data-testid="send-review-sheet"]', phone);
    await shoot(a, `ask-${width}-light`, false);
    await send.getByTestId('send-review-go').click();
    await expect(dd.getByTestId('source-review-sent')).toHaveText(`Sent to ${c.b.user.name} as revision 1.`);
    await axe(a, '[data-testid="requests-diligence"] [data-testid="source-review"]');
    if (phone) await tall(a, '[data-testid="requests-diligence"] [data-testid="source-review"]');

    // B's list: both cases, arrow keys between the rows, and Escape back to the same one.
    await go(b, '/inbox?view=mine');
    await expect(b.getByTestId('inbox-views')).toContainText('Waiting on me · 2');
    const rows = b.locator('[data-case-open]');
    await expect(rows).toHaveCount(2);
    await rows.first().focus();
    await b.keyboard.press('ArrowDown');
    await expect(rows.nth(1)).toBeFocused();
    await b.keyboard.press('ArrowUp');
    await expect(rows.first()).toHaveAttribute('data-case-open', uid);
    await good(b, '[data-testid="case-list"]', phone);
    await shoot(b, `list-${width}-real`);
    await b.keyboard.press('Enter');
    await expect(b.getByTestId('case-accept')).toBeVisible();
    await expect(phone ? b.getByRole('button', { name: 'Back to the inbox' }) : b.getByRole('heading', { level: 1, name: TITLE })).toBeFocused();
    await b.keyboard.press('Escape');
    await expect(b).toHaveURL((u) => u.search === `?view=mine&at=${uid}`);
    await expect(b.getByTestId('case-back')).toContainText(`Back at ${TITLE}, 1 of 2`);
    await expect(b.locator(`[data-case-open="${uid}"]`)).toBeFocused();

    // The same case in two tabs: one decision is accepted, and the other tab is told.
    const late = await b.context().newPage();
    await late.clock.setFixedTime(NOW);
    await go(late, `/inbox?case=${uid}`);
    await expect(late.getByTestId('case-accept')).toBeVisible();
    await go(b, `/inbox?case=${uid}`);
    await b.getByTestId('case-accept').click();
    await expect(b.getByTestId('case-outcome')).toBeFocused();
    await expect(b.getByTestId('case-outcome')).toContainText('Decision recorded: accepted revision 2.');
    await expect(b.getByTestId('case-outcome')).toContainText(`Accepted shortlist delivered to ${c.a.user.name}.`);
    await expect(b.getByTestId('case-records')).toContainText('Confirmed');
    await good(b, '[data-testid="case-page"]', phone);
    await shoot(b, `accepted-${width}-real`);
    await late.getByTestId('case-return').click();
    await late.getByTestId('case-reason').fill(REASON);
    await late.getByRole('button', { name: /^Return/ }).last().click();
    await expect(late.getByTestId('case-raced')).toContainText('You decided first, at 10:00.');
    await expect(late.getByTestId('case-raced')).toContainText('nothing changed twice');
    await shoot(late, `raced-${width}-light`, !phone);
    await late.close();
    // A's own page shows it, from its own record, and the entries are as they were.
    await go(a, `/research/projects/${study}`);
    await expect(a.getByTestId('source-review')).toContainText(`Revision 2 accepted by ${c.b.user.name}, 20 Oct 2026`);
    await shoot(a, `result-${width}-light`);

    // B hands the diligence request to C. B's old link no longer acts, and shows nothing of what was sent.
    await go(b, '/inbox?view=mine');
    await b.locator('[data-case-open]').first().click();
    await b.getByTestId('case-reassign').click();
    await b.getByTestId('case-reassign-to').selectOption({ label: c.c.user.name });
    await good(b, '[data-testid="case-reassign-sheet"]', phone);
    await shoot(b, `reassign-${width}-light`, false);
    await b.getByTestId('case-reassign-send').click();
    await expect(b.getByTestId('case-former')).toContainText(`Reassigned to ${c.c.user.name}`);
    const ddUid = new URL(b.url()).searchParams.get('case');
    await go(b, `/inbox?case=${ddUid}&rev=1`);
    await expect(b.getByTestId('case-page')).not.toContainText('Made-up plan.pdf');
    await b.getByTestId('case-accept').focus();
    await expect(b.getByTestId('case-accept')).toHaveAccessibleDescription('You are no longer the reviewer.');
    await good(b, '[data-testid="case-page"]', phone);
    await shoot(b, `former-${width}-light`);
    expect((await call(c.b, 'POST', `/api/review-cases/${ddUid}/decision`, { kind: 'accept', revision: 1, request_id: `late-${width}-0001` })).status).toBe(409);

    // C returns it with a reason, and A reads the reason.
    const r = await signedIn(browser, c.c, width);
    await go(r, `/inbox?case=${ddUid}`);
    await expect(r.locator(scope)).toContainText('Made-up plan.pdf');
    await expect(r.locator(scope)).not.toContainText('Made-up request details');
    await r.getByTestId('case-return').click();
    await r.getByRole('button', { name: /^Return/ }).last().click();
    await expect(r.getByTestId('case-return-sheet')).toContainText('Write the reason.');
    await r.getByTestId('case-reason').fill(REASON);
    await good(r, '[data-testid="case-return-sheet"]', phone);
    await shoot(r, `return-${width}-light`, false);
    await r.getByRole('button', { name: /^Return/ }).last().click();
    await expect(r.getByTestId('case-outcome')).toContainText('Decision recorded: returned revision 1.');
    await go(a, '/inbox?view=mine');
    await expect(a.getByTestId(`case-row-${ddUid}`)).toBeVisible();
    await a.locator(`[data-case-open="${ddUid}"]`).click();
    await expect(a.getByTestId('case-decision-reason')).toContainText(REASON);
    await good(a, '[data-testid="case-page"]', phone);

    // C leaves the venture: the link says only that access ended, and the list counts it without a name.
    await ok(c.a, 'DELETE', `/api/projects/${c.projectId}/members/${c.c.user.id}`);
    await go(r, `/inbox?case=${ddUid}&rev=1`);
    await expect(r.getByTestId('case-ended')).toBeVisible();
    for (const secret of [REQUEST, c.projectName, REASON]) await expect(r.getByTestId('case-page')).not.toContainText(secret);
    await good(r, '[data-testid="case-page"]', phone);
    await shoot(r, `ended-${width}-light`);
    await go(r, '/inbox?view=mine');
    await expect(r.getByTestId('case-access-ended')).toContainText('You no longer have access to 1 case.');
    await expect(r.getByTestId('case-list')).not.toContainText(c.projectName);

    // The follow-up it came from leads its founder to the case. The Lab's page is open to an account in the Lab.
    const lab = await signedIn(browser, { ...c.a, user: { ...c.a.user, spinout_lab_active: 1 } }, width);
    await lab.route('**/api/auth/me', async (route) => { const got = await route.fetch(); await route.fulfill({ response: got, json: { ...await got.json(), spinout_lab_active: 1 } }); });
    await go(lab, '/spinout-lab/office-hours');
    await lab.getByTestId(`button-session-actions-${c.projectId}`).click();
    const followUp = lab.getByRole('link', { name: 'Open the review case' });
    await expect(followUp).toHaveAttribute('href', `/inbox?case=${uid}`);
    if (phone) expect((await followUp.boundingBox()).height).toBeGreaterThanOrEqual(44);
    await followUp.scrollIntoViewIfNeeded();
    await shoot(lab, `follow-up-${width}-light`, false);

    // Nothing private reached a reviewer.
    for (const who of [c.b, c.c]) for (const path of ['', `/${uid}`, `/${ddUid}`]) expect((await call(who, 'GET', `/api/review-cases${path}`)).text).not.toMatch(/Made-up note for the owner|Made-up request details|data-room\//);
  });
}

/* ------------------------------------------------------------------ the boards' states, answered here */

const none = { state: 'none', at: null };
const at = (time, day = '20') => `2026-10-${day}T${time}:00Z`;
const RECORDS = (over = {}) => ({ delivered: { state: 'done', at: at('09:02', '18'), times: 1 }, read: { ...none, revision: null }, assigned: { state: 'done', at: at('09:00', '18'), name: 'Reviewer A', you: true },
  decided: { ...none, kind: null, by_you: false }, effect: { ...none, code: null }, ...over });
const READ = { state: 'done', at: at('09:40', '18'), revision: 3 };
const DECIDED = (kind, time = '10:14') => ({ state: 'done', at: at(time, '19'), kind, by_you: true });
const VENTURE = { a: { id: 'v-a', name: 'Venture A' }, b: { id: 'v-b', name: 'Venture B' } };
const ROW = (over = {}) => ({ uid: 'a'.repeat(32), as: 'reviewer', kind: 'shortlist', title: 'Investor shortlist, round A', venture: VENTURE.a, sender_name: 'Founder A', reviewer_name: 'Reviewer A', revision: 4, sent_revision: 3, changed: true,
  due_at: at('10:00', '19'), waiting_on: { you: true, name: 'Reviewer A' }, waiting_next: 'Founder A', from_follow_up_on: null, records: RECORDS({ read: READ }), decision: null, ...over });
const FOUR = [ROW(),
  ROW({ uid: 'b'.repeat(32), kind: 'diligence', title: 'Customer contracts', revision: 2, sent_revision: 2, changed: false, due_at: at('18:00'), records: RECORDS() }),
  ROW({ uid: 'c'.repeat(32), title: 'Advisor shortlist', venture: VENTURE.b, sender_name: 'Founder B', revision: 1, sent_revision: 1, changed: false, due_at: at('12:00', '23'), waiting_on: { you: false, name: 'Founder B' }, waiting_next: 'Reviewer A', from_follow_up_on: '2026-10-16',
    records: RECORDS({ read: { ...READ, revision: 1 }, decided: DECIDED('return'), effect: { state: 'pending', at: null, code: null } }), decision: { kind: 'return', revision: 1, at: at('10:14', '19') } }),
  ROW({ uid: 'd'.repeat(32), kind: 'diligence', title: 'Cap table export', venture: VENTURE.b, sender_name: 'Founder B', waiting_next: 'Founder B', revision: 1, sent_revision: 1, changed: false, due_at: at('09:00', '24'), records: RECORDS({ delivered: { state: 'failed', at: at('09:02'), times: 0 } }) })];
const LIST = (over = {}) => ({ as_of: at('10:02'), time_zone: 'UTC', quiet: { start: '22:00', end: '08:00', time_zone: 'UTC' }, mine: FOUR, others: [], access_ended: 0, next_reminder: { case_uid: FOUR[0].uid, title: FOUR[0].title, at: at('08:00', '21') }, ...over });
const item = (key, name, reason) => ({ key: `fund:${key}`, name, reason, stamp: null });
const CASE = (over = {}) => ({ ...ROW(), correlation_id: 'rc-0000sample00', time_zone: 'UTC', reminder: { policy: 'daily', next_at: at('08:00', '21'), stopped: null },
  items: [item('a', 'Fund A', 'Leads seed rounds, stage corrected'), item('b', 'Fund B', 'Stated thesis fits'), item('c', 'Fund C', 'First cheque fits'), item('e', 'Fund E', null)],
  change: { from: 3, to: 4, added: [item('c', 'Fund C', 'First cheque fits')], removed: [item('d', 'Fund D', 'Backed two peers')], changed: [{ before: item('a', 'Fund A', 'Leads seed rounds'), after: item('a', 'Fund A', 'Leads seed rounds, stage corrected') }], same: 2 },
  closed: null, reassigned: null, decision: null, assignment_uid: 'f'.repeat(32), actions: { accept: null, return: null, reassign: null, retry_effect: 'not_decided' }, reassign_to: [{ user_id: 2, name: 'Reviewer B' }], ...over });
const decided = (state, over = {}) => CASE({ reminder: { policy: 'daily', next_at: null, stopped: 'decided' }, decision: { uid: 'e'.repeat(32), kind: 'accept', revision: 4, reason: null, at: at('10:14', '19'), by_name: 'Reviewer A', by_you: true },
  records: RECORDS({ read: { ...READ, revision: 4 }, decided: DECIDED('accept'), effect: { state, at: state === 'pending' ? null : at('10:15', '19'), code: state === 'failed' ? 'project_archived' : null } }),
  actions: { accept: 'already_decided', return: 'already_decided', reassign: 'already_decided', retry_effect: state === 'confirmed' ? 'effect_confirmed' : null }, ...over });
const FAILS = { status: 500, json: { error: 'internal' } };

for (const width of [1440, 390]) {
  for (const theme of ['light', 'dark']) {
    test(`the inbox and its states at ${width}px in ${theme}`, async ({ browser, request }) => {
      const phone = width === 390, b = await signedIn(browser, (await people(request, width)).b, width, theme);
      let answer = { json: LIST() };
      await b.route(/\/api\/review-cases$/, (r) => r.fulfill(answer));
      const list = '[data-testid="case-list"]';
      await go(b, '/inbox?view=mine');
      if (theme === 'dark') await expect(b.locator('html')).toHaveClass(/dark/);
      await expect(b.locator('[data-case-open]')).toHaveCount(4);
      for (const words of ['Overdue 1 d', 'Decided · Return', 'Effect pending', 'Delivery failed']) await expect(b.locator(list)).toContainText(words);
      await expect(b.getByTestId('case-reminders')).toContainText('22:00 to 08:00');
      await good(b, list, phone);
      await shoot(b, `NRD-01-${width}-${theme}`);
      await b.getByTestId('case-filter-overdue').click();
      await expect(b.locator('[data-case-open]')).toHaveCount(1);
      await go(b, `/inbox?view=mine&at=${FOUR[0].uid}`);
      await expect(b.getByTestId('case-back')).toContainText('Back at Investor shortlist, round A, 1 of 4');
      await shoot(b, `back-${width}-${theme}`);
      // A newer list is counted, not swapped in; Refresh keeps the place.
      answer = { json: LIST({ as_of: at('10:03'), mine: FOUR.slice(1) }) };
      await b.evaluate(() => window.dispatchEvent(new Event('focus')));
      await expect(b.getByTestId('case-list-stale')).toContainText('This list is from 10:02. 1 case changed since then.');
      await expect(b.locator('[data-case-open]')).toHaveCount(4);
      await good(b, list, phone);
      await shoot(b, `stale-list-${width}-${theme}`);
      await b.getByRole('button', { name: 'Refresh the list' }).click();
      await expect(b.locator('[data-case-open]')).toHaveCount(3);
      // No due time, access ended, empty, unreadable, and an answer of the wrong shape.
      answer = { json: LIST({ mine: [ROW({ due_at: null })], access_ended: 2, next_reminder: null, quiet: null }) };
      await go(b, '/inbox?view=mine');
      await expect(b.locator(list)).toContainText('Due time not recorded');
      await expect(b.getByTestId('case-access-ended')).toContainText('You no longer have access to 2 cases.');
      await good(b, list, phone);
      await shoot(b, `not-recorded-${width}-${theme}`);
      answer = { json: LIST({ mine: [], next_reminder: null }) };
      await go(b, '/inbox?view=mine');
      await expect(b.getByTestId('case-list-empty')).toContainText('Nothing is waiting on you.');
      await good(b, list, phone);
      await shoot(b, `empty-${width}-${theme}`);
      answer = { json: {} };
      await go(b, '/inbox?view=mine');
      await expect(b.getByTestId('case-list-unavailable')).toContainText('That is not a sign that nothing is waiting.');
      await good(b, list, phone);
      await shoot(b, `unreadable-${width}-${theme}`);
      answer = { json: LIST() };
      await b.getByRole('button', { name: 'Try again' }).click();
      await expect(b.locator('[data-case-open]')).toHaveCount(4);
    });

    test(`the case and its states at ${width}px in ${theme}`, async ({ browser, request }) => {
      const phone = width === 390, scope = caseScope(phone), page = '[data-testid="case-page"]';
      const b = await signedIn(browser, (await people(request, width)).b, width, theme);
      let current = CASE(), wrote = FAILS;
      const sent = [];
      await b.route(/\/api\/review-cases\/a{32}(\?rev=\d+)?$/, (r) => r.fulfill(current.uid ? { json: { case: current } } : current));
      await b.route(/\/api\/review-cases\/a{32}\/read$/, (r) => r.fulfill({ json: { read: { at: at('10:00'), revision: r.request().postDataJSON().revision } } }));
      await b.route(/\/api\/review-cases\/a{32}\/(decision|effect)$/, (r) => { sent.push(r.request().postDataJSON()); return r.fulfill(wrote); });
      const open = async (next, rev = 3) => { current = next; await go(b, `/inbox?case=${'a'.repeat(32)}${rev ? `&rev=${rev}` : ''}`); };
      await open(CASE());
      if (theme === 'dark') await expect(b.locator('html')).toHaveClass(/dark/);
      await expect(b.locator(scope)).toContainText('Overdue 1 d');
      await good(b, scope, phone);
      await shoot(b, `NRD-02-${width}-${theme}`, !phone);
      // The change is said inside the sheet on a phone: everything outside it is hidden from a screen reader.
      await expect(b.locator(`${scope} [data-testid="case-said"]`)).toHaveText('This case changed since revision 3. You are seeing revision 4.');
      expect(await b.getByTestId('case-said').evaluate((n) => Boolean(n.closest('[inert],[aria-hidden="true"]')))).toBe(false);
      // A return that got no answer keeps its words, and only the sheet's own button sends it.
      await b.getByTestId('case-return').click();
      await b.getByTestId('case-reason').fill('Two are undated.');
      await b.getByTestId('case-return-send').click();
      await expect(b.getByTestId('case-lost')).toContainText('Your words are still here.');
      await expect(b.getByTestId('case-send-again')).toHaveCount(0);
      await good(b, '[data-testid="case-return-sheet"]', phone);
      await shoot(b, `return-lost-${width}-${theme}`, false);
      await b.getByRole('button', { name: 'Cancel' }).click();
      sent.length = 0;
      // The decision did not reach the server: the same request goes out again, once.
      await b.getByTestId('case-accept').click();
      await expect(b.getByTestId('case-lost')).toBeFocused();
      await good(b, scope, phone);
      await shoot(b, `lost-${width}-${theme}`, !phone);
      wrote = { json: { case: decided('pending'), replay: true } };
      current = decided('pending');
      await b.getByTestId('case-send-again').click();
      await expect(b.getByTestId('case-outcome')).toBeFocused();
      await expect(b.locator(page)).toContainText('Pending');
      expect(sent).toHaveLength(2);
      expect(sent[0]).toEqual(sent[1]);
      await good(b, page, phone);
      await shoot(b, `NRD-03-${width}-${theme}`);
      // The effect is confirmed by its own record; or it was not applied, and Retry applies the same decision.
      await open(decided('failed'), null);
      await expect(b.getByTestId('case-outcome')).toContainText('The decision stays recorded.');
      await expect(b.locator(page)).toContainText('Not applied');
      await good(b, page, phone);
      await shoot(b, `failed-${width}-${theme}`);
      wrote = { json: { case: decided('confirmed') } };
      await b.getByTestId('case-retry').click();
      await expect(b.getByTestId('case-outcome')).toContainText('Accepted shortlist delivered to Founder A.');
      expect(sent.at(-1)).toEqual({ decision: 'e'.repeat(32) });
      // A newer revision is announced on a decided page, and the buttons keep their own reason.
      current = CASE({ revision: 5 });
      await b.evaluate(() => window.dispatchEvent(new Event('focus')));
      await expect(b.getByTestId('case-newer')).toContainText('A newer revision was sent.');
      await good(b, page, phone);
      await shoot(b, `newer-decided-${width}-${theme}`);
      // Someone else decided first.
      wrote = { status: 409, json: { error: 'already_decided', message: 'Already decided.', decision: { uid: 'e'.repeat(32), kind: 'return', revision: 4, reason: 'x', at: at('10:12', '19'), by_name: 'Reviewer C', by_you: false } } };
      await open(CASE());
      await b.getByTestId('case-accept').click();
      await expect(b.getByTestId('case-raced')).toContainText('Reviewer C decided first, at 10:12. The decision, Return, was accepted.');
      await good(b, scope, phone);
      await shoot(b, `raced-${width}-${theme}`, !phone);
      // Nobody else may see it: Reassign is off, stays reachable and says why. A closed source turns all three off.
      await open(CASE({ actions: { accept: null, return: null, reassign: 'reviewer_not_allowed', retry_effect: 'not_decided' }, reassign_to: [] }));
      await b.getByTestId('case-reassign').focus();
      await expect(b.getByTestId('case-reassign')).toHaveAccessibleDescription('No other reviewer on Venture A may see this case.');
      await b.getByTestId('case-reassign').click({ force: true });
      await expect(b.getByTestId('case-reassign-sheet')).toHaveCount(0);
      await good(b, scope, phone);
      await shoot(b, `blocked-${width}-${theme}`, !phone);
      // An old link to a case that now waits on someone else stops first.
      await open(CASE({ as: 'reviewer', revision: 5, waiting_on: { you: false, name: 'Founder A' }, waiting_next: 'Reviewer A', change: { ...CASE().change, to: 5 },
        decision: { uid: 'e'.repeat(32), kind: 'return', revision: 5, reason: 'Fund D closed.', at: at('10:14', '19'), by_name: 'Reviewer A', by_you: true }, records: RECORDS({ read: { ...READ, revision: 5 }, decided: DECIDED('return'), effect: { state: 'confirmed', at: at('10:15', '19'), code: null } }), actions: { accept: 'already_decided', return: 'already_decided', reassign: 'already_decided', retry_effect: 'effect_confirmed' } }));
      await expect(b.getByTestId('case-moved')).toContainText('The case is now at revision 5, waiting on Founder A.');
      await good(b, page, phone);
      await shoot(b, `moved-${width}-${theme}`);
      await b.getByRole('button', { name: 'What changed since r3' }).click();
      await expect(b.getByTestId('case-changes')).toBeVisible();
      // Unreadable, then the same case once the read works.
      await open(FAILS);
      await expect(b.getByTestId('case-unavailable')).toContainText('That is not a sign that it is closed or decided.');
      await good(b, page, phone);
      current = CASE();
      await b.getByRole('button', { name: 'Try again' }).click();
      await expect(b.locator(scope)).toContainText('What changed · r3 to r4');
    });
  }
}
