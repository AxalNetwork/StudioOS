/**
 * D10613 (#10613, canvas RST-36 to RST-46): the decision packet with three accounts, on the real Worker (`server.ts`,
 * seeded by `_venturespace_seed.ts`). A owns a study and freezes a packet; B, the named reviewer, returns one item; A
 * corrects it and freezes version 2; B compares, accepts and gets one receipt; C, the recipient, reads the summary.
 * Then the states of RST-40, answered here, in light and dark, with axe, no page wider than the screen and 44px
 * targets on a phone. Every name, fund and note is made up.
 *
 *   npm run build   (repo root)
 *   cd frontend && npx --no-install playwright test -c tests/visual/playwright.config.mjs research_packet_10613.spec.mjs
 */
import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { CONSENT_VERSION } from '../../src/lib/cookieConsent.js';
test.setTimeout(180_000);

const NOW = new Date('2026-10-20T10:00:00Z');
const TITLE = 'Sample investor shortlist';
const NOTE = 'Sample note for the producer alone';
const REASON = 'Confirm Sample Fund B is still deploying.';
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
  // The shell mounts the page again when it first learns the account's company, which clears a message on it (#10613).
  // Save the company first, as a browser that has been here before has it.
  const own = await context.request.get('/api/company/memberships', { headers: { Authorization: `Bearer ${account.token}` } });
  expect(own.ok(), await own.text()).toBe(true);
  const company = (await own.json())[0]?.id ?? null;
  await context.addInitScript(({ token, user, consentVersion, company }) => {
    if (company) localStorage.setItem('active_company_id', String(company));
    localStorage.setItem('token', token);
    localStorage.setItem('user', JSON.stringify(user));
    localStorage.setItem('axal_cookie_consent_v1', JSON.stringify({ version: consentVersion, decided: true, updatedAt: '2026-10-20T00:00:00Z', categories: { essential: true } }));
  }, { token: account.token, user: account.user, consentVersion: CONSENT_VERSION, company });
  await context.route((url) => url.hostname !== '127.0.0.1', (route) => route.abort('blockedbyclient'));
  if (theme === 'dark') await context.route('**/api/settings/appearance', (route) => (route.request().method() === 'GET' ? route.fulfill({ json: { theme: 'dark' } }) : route.continue()));
  const page = await context.newPage();
  await page.clock.setFixedTime(NOW);
  return page;
}
const noSideScroll = (page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
const axe = async (page, scope) => {
  const found = await new AxeBuilder({ page }).include(scope).analyze();
  expect(found.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(' ')}`)).toEqual([]);
};
const tall = async (page, scope) => {
  for (const el of await page.locator(`${scope} button:visible, ${scope} a:not(nav a):visible, ${scope} select:visible`).all()) {
    expect((await el.boundingBox()).height, await el.innerText()).toBeGreaterThanOrEqual(44);
  }
};
const good = async (page, scope, phone) => { await axe(page, scope); if (phone) await tall(page, scope); expect(await noSideScroll(page)).toBe(true); };
const shoot = (page, name) => page.screenshot({ path: test.info().outputPath(`${name}.png`), fullPage: true });
const people = async (request, width) => (await (await request.get('/__visual/manifest')).json()).venturespace.find((x) => x.scenario === 'packet' && x.width === width);

for (const width of [1440, 390]) {
  test(`a packet is returned, corrected and accepted, at ${width}px`, async ({ browser, request }) => {
    const phone = width === 390;
    const c = await people(request, width);
    const call = async (path, data) => {
      const r = await request.fetch(path, { method: data ? 'POST' : 'GET', headers: { Authorization: `Bearer ${c.a.token}` }, ...(data ? { data } : {}) });
      expect(r.ok(), `${path}: ${await r.text()}`).toBe(true);
      return r.json();
    };
    const made = await call('/api/research/projects/with-study', { project: { question: 'Which sample seed investors first?', title: 'Sample investor study' }, study: { product: 'Sample sensors', venture_id: c.projectId }, request_id: `visual-10613-${width}` });
    await call(`/api/research/projects/${made.project.uid}/study/report/versions`, {});

    // A writes the packet, their note and the draft, and freezes version 1.
    const a = await signedIn(browser, c.a, width);
    await a.goto(`/research/projects/${made.project.uid}/study/report`);
    await expect(a.getByTestId('study-packets-none')).toBeVisible();
    await a.getByTestId('packet-new').click();
    await a.getByLabel('Title', { exact: true }).fill(TITLE);
    await a.getByLabel('What is it for?').fill('Choose who to approach first');
    await a.getByLabel('Reviewer', { exact: true }).selectOption({ label: c.b.user.name });
    await a.getByLabel('Recipient', { exact: true }).selectOption({ label: c.c.user.name });
    await a.getByLabel('Rubric, one criterion per line').fill('Every investor fits\nEvery reason is dated\nGaps have an owner');
    await good(a, '[data-testid="study-packets"]', phone);
    await shoot(a, `new-${width}`);
    await a.getByTestId('packet-create').click();
    await expect(a.getByRole('heading', { level: 1, name: TITLE })).toBeVisible();
    await a.getByLabel('Notes', { exact: true }).fill(NOTE);
    await a.getByTestId('desk-notes').click();
    await expect(a.getByTestId('desk-said')).toHaveText('Notes saved.');
    await a.getByTestId('desk-report').selectOption('1');
    await a.getByTestId('desk-summary').fill('Two sample seed investors fit. Approach Sample Fund A first.');
    await a.getByLabel('Next action').fill('Ask Sample Fund A for a first call.');
    // Freezing an unfinished draft names what is missing and keeps every word.
    await a.getByTestId('desk-freeze').click();
    await expect(a.getByTestId('desk-error-draft')).toContainText('Add at least one piece of evidence.');
    await expect(a.getByTestId('desk-summary')).toHaveValue(/Two sample seed/);
    for (const [n, name, gap] of [[1, 'Sample Fund A', ''], [2, 'Sample Fund B', 'Fund size not recorded']]) {
      await a.getByTestId('desk-add-evidence').click();
      const item = a.getByRole('group', { name: `Evidence ${n}` });
      await expect(item.getByLabel('Name')).toBeFocused();
      await item.getByLabel('Name').fill(name);
      await item.getByLabel('Why it is here').fill('Leads seed rounds in the sample sector');
      await item.getByLabel('Source').fill(`${name} site`);
      await item.getByLabel('Read on').fill('2026-10-09');
      await item.getByLabel('Gap, if there is one').fill(gap);
    }
    await a.getByTestId('desk-add-question').click();
    const q = a.getByRole('group', { name: 'Question 1' });
    await q.getByLabel('What is still open?').fill('Is Sample Fund B still deploying?');
    await q.getByLabel('Owner').selectOption({ label: c.a.user.name });
    await a.getByLabel('Your time on this version, in minutes').fill('200');
    await expect(a.getByTestId('packet-summary')).toContainText('Sample Fund B: Fund size not recorded');
    await expect(a.getByTestId('packet-summary')).not.toContainText(NOTE);
    await good(a, '[data-testid="packet-desk"]', phone);
    await shoot(a, `desk-${width}`);
    await a.getByTestId('desk-freeze').click();
    await expect(a.getByTestId('desk-said')).toHaveText(`Version 1 is frozen and with ${c.b.user.name}.`);

    // B opens it from Asked to review and returns one item.
    const b = await signedIn(browser, c.b, width);
    await b.goto('/research/reviews');
    await b.getByRole('link', { name: `Open ${TITLE}, version 1` }).click();
    await expect(b.getByRole('heading', { level: 1, name: TITLE })).toBeVisible();
    await good(b, '[data-testid="packet-page"]', phone);
    await shoot(b, `packet-${width}`);
    await b.getByTestId('packet-return').click();
    await b.getByTestId('packet-sheet-send').click();
    await expect(b.getByText('Choose the item you are returning.')).toBeVisible();
    await b.getByRole('radio', { name: /Evidence · Fund size not recorded/ }).check();
    await b.getByTestId('packet-reason').fill(REASON);
    await b.getByTestId('packet-next-owner').selectOption({ label: `${c.a.user.name} · producer` });
    await expect(b.getByTestId('packet-sheet').getByRole('alert')).toHaveCount(0);
    await axe(b, '[data-testid="packet-sheet"]');
    if (phone) await tall(b, '[data-testid="packet-sheet-body"]');
    await b.screenshot({ path: test.info().outputPath(`return-${width}.png`) });
    await b.getByTestId('packet-sheet-send').click();
    await expect(b.getByTestId('packet-receipt')).toBeFocused();
    await expect(b.getByTestId('packet-said')).toContainText('Sample Fund B returned.');

    // A sees the reason, corrects the item and freezes version 2.
    await a.reload();
    await expect(a.getByTestId('desk-returned')).toContainText(REASON);
    await a.getByRole('group', { name: 'Evidence 2' }).getByLabel('Gap, if there is one').fill('');
    await shoot(a, `returned-${width}`);
    await a.getByTestId('desk-freeze').click();
    await expect(a.getByTestId('desk-said')).toHaveText(`Version 2 is frozen and with ${c.b.user.name}.`);

    // B, still on version 1, reads that version 2 is there, compares and accepts.
    await b.reload();
    await b.getByRole('link', { name: 'Compare with an earlier version' }).click();
    await expect(b.getByRole('heading', { level: 1, name: 'Compare two versions' })).toBeFocused();
    await expect(b.getByTestId('packet-compare')).toContainText('Changed: gap');
    await good(b, '[data-testid="packet-page"]', phone);
    await shoot(b, `compare-${width}`);
    await b.goBack();
    await b.getByTestId('packet-rubric-0').check();
    await b.getByTestId('packet-rubric-1').check();
    await b.getByTestId('packet-accept').click();
    await expect(b.getByTestId('packet-receipt')).toBeFocused();
    await expect(b.getByTestId('packet-receipt')).toContainText('Accepted version 2');
    await expect(b.getByTestId('packet-receipt')).toContainText('2 of 3 criteria marked met');
    await expect(b.getByTestId('packet-stage-payment')).toContainText('Not recorded');
    await good(b, '[data-testid="packet-page"]', phone);
    await shoot(b, `accepted-${width}`);

    // The same decision is B's task in Eadwyn's Tasks tab (part 3): its receipt and the earlier return, not A's note.
    // B's first Studio visit would open the product tour over it, unless another spec on this server had already closed it.
    const seen = await request.post('/api/onboarding/meta', { headers: { Authorization: `Bearer ${c.b.token}` }, data: { tour_seen: true } });
    expect(seen.ok()).toBe(true);
    await b.goto('/studio?tab=tasks');
    await b.waitForURL(/project_id=/);
    await b.getByRole('button', { name: new RegExp(`Review ${TITLE}`) }).click();
    await expect(b.getByTestId('packet-task-receipt')).toContainText('Accepted version 2');
    await expect(b.getByTestId('packet-task-earlier')).toContainText('Returned one item on version 1: Sample Fund B');
    expect(await b.getByTestId('packet-task').innerText()).not.toContain(NOTE);

    // C reads the summary, with no note, no reason and no way to decide.
    const r = await signedIn(browser, c.c, width);
    await r.goto('/research/reviews');
    await r.getByRole('link', { name: `Open ${TITLE}, version 2` }).click();
    await expect(r.getByTestId('packet-summary')).toContainText('Approach Sample Fund A first.');
    const read = await r.getByTestId('packet-page').innerText();
    expect(read).not.toContain(NOTE); expect(read).not.toContain(REASON);
    expect(await r.getByTestId('packet-accept').count()).toBe(0);
    await good(r, '[data-testid="packet-page"]', phone);
    await shoot(r, `recipient-${width}`);
  });

  for (const theme of ['light', 'dark']) {
    test(`the states of the decision card at ${width}px in ${theme}`, async ({ browser, request }) => {
      const phone = width === 390;
      const c = await people(request, width);
      const b = await signedIn(browser, c.b, width, theme);
      const items = [{ key: 'a', kind: 'evidence', title: 'Sample Fund A', body: 'Leads seed rounds', source_label: 'Sample site', source_date: '2026-10-09', gap: null },
        { key: 'b', kind: 'evidence', title: 'Sample Fund B', body: 'Stated thesis', source_label: 'Sample interview', source_date: '2026-10-02', gap: 'Fund size not recorded' },
        { key: 'c', kind: 'assumption', title: null, body: 'The round closes in six months.' }, { key: 'd', kind: 'question', title: null, body: 'Is it deploying?', owner_name: 'Sample Analyst', due_on: '2026-10-28' }];
      const none = { state: 'not_recorded' };
      const receipt = { receipt_uid: 'abcdef0123456789', kind: 'accept', version: 4, reviewer_name: 'Sample Reviewer', item: null, reason: null, next_owner_name: null, rubric_met: [0], recorded_at: '2026-10-19 09:12:00', reopened: null };
      let packet = { uid: 'sample', as: 'reviewer', producer_name: 'Sample Analyst', reviewer_name: 'Sample Reviewer', stages: { work: { state: 'done', at: '2026-10-12 16:20:00', version: 4 }, verdict: { state: 'not_yet' }, buyer_acceptance: none, payment: none, investment_decision: none },
        version: { version: 4, frozen_at: '2026-10-12 16:20:00', report_version: 2, title: TITLE, purpose: 'Choose who to approach', question: 'Which five first?', recipient_name: 'Sample Founder', rubric: ['Every investor fits', 'Every reason is dated'] },
        items, earlier_versions: [], decision: null, history: [{ ...receipt, reopened: { at: '2026-10-19 11:00:00', by: 'Sample Analyst', reason: 'New fund data.' } }], work: { minutes: 380, versions_without: 1 }, locked: null, next_owners: [{ user_id: 1, name: 'Sample Analyst' }] };
      let answer = { json: packet };
      let decided = { status: 500, json: { error: 'internal' } };
      const sent = [];
      await b.route('**/api/research/packets/sample', (r) => r.fulfill(answer.json === 'packet' ? { json: packet } : answer));
      await b.route('**/api/research/packets/sample/decision', (r) => { sent.push(r.request().postDataJSON()); return r.fulfill(decided); });
      const open = async () => { await b.goto('/research/reviews?packet=sample'); };
      await open();
      await expect(b.getByTestId('packet-decision')).toBeVisible();
      if (theme === 'dark') await expect(b.locator('html')).toHaveClass(/dark/);
      await expect(b.getByTestId('packet-history')).toContainText('Reopened by Sample Analyst');
      // Retry: the same request id goes out again, and a replay says so.
      await b.getByTestId('packet-accept').click();
      await expect(b.getByTestId('packet-lost')).toBeFocused();
      await good(b, '[data-testid="packet-page"]', phone);
      await shoot(b, `lost-${width}-${theme}`);
      decided = { json: { replay: true, decision: receipt } };
      await b.getByTestId('packet-send-again').click();
      await expect(b.getByTestId('packet-replay')).toContainText('RCPT-ABCDEF01');
      expect(sent.length).toBe(2);
      expect(sent[0]).toEqual(sent[1]);
      await axe(b, '[data-testid="packet-page"]');
      await shoot(b, `replay-${width}-${theme}`);
      // Stale.
      await open();
      decided = { status: 409, json: { error: 'packet_version_stale', message: 'Version 5 is newer. Your decision on 4 was not applied.', latest_version: 5 } };
      await b.getByTestId('packet-accept').click();
      await expect(b.getByTestId('packet-stale')).toBeFocused();
      await axe(b, '[data-testid="packet-page"]');
      await shoot(b, `stale-${width}-${theme}`);
      // Reassigned while open; access ended while open.
      decided = { status: 409, json: { error: 'packet_reassigned', message: 'Someone else.', reviewer_name: 'Sample Other', reassigned_at: '2026-10-19 12:00:00' } };
      await b.getByTestId('packet-accept').click();
      await expect(b.getByRole('heading', { level: 1, name: 'Reassigned' })).toBeFocused();
      await expect(b.getByTestId('packet-reassigned')).toContainText('Sample Other is the reviewer now, since 19 Oct 2026, 12:00 UTC');
      await good(b, '[data-testid="packet-page"]', phone);
      await open();
      decided = { status: 404, json: { error: 'packet_not_found', message: 'No packet is shared with you here.' } };
      await b.getByTestId('packet-accept').click();
      await expect(b.getByTestId('packet-ended')).toBeVisible();
      // No recipient: accept is explained and stays reachable; a return is still open.
      packet = { ...packet, locked: 'recipient_not_recorded', version: { ...packet.version, recipient_name: null } };
      answer = { json: packet };
      await open();
      await b.getByTestId('packet-accept').focus();
      await expect(b.getByTestId('packet-accept')).toHaveAccessibleDescription(/names no recipient/);
      const before = sent.length;
      await b.getByTestId('packet-accept').click({ force: true });
      expect(sent.length).toBe(before);
      await good(b, '[data-testid="packet-page"]', phone);
      await shoot(b, `no-recipient-${width}-${theme}`);
      await b.getByTestId('packet-return').click();
      await axe(b, '[data-testid="packet-sheet"]');
      await b.keyboard.press('Escape');
      await expect(b.getByTestId('packet-return')).toBeFocused();
      // Unreadable, then the same page once the read works.
      answer = { status: 500, json: { error: 'internal' } };
      await open();
      await expect(b.getByTestId('packet-unavailable')).toContainText('That is not a sign it is empty.');
      await good(b, '[data-testid="packet-page"]', phone);
      answer = { json: packet };
      await b.getByRole('button', { name: 'Try again' }).click();
      await expect(b.getByRole('heading', { level: 1, name: TITLE })).toBeFocused();
    });
  }
}
