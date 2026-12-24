/**
 * D7736 (#7736, canvas D7703-p4 boards RST-27 to RST-27H): step 9 of the study's journey with two accounts, on the
 * real Worker (`server.ts`, seeded by `_venturespace_seed.ts`). A owns a study linked to the venture, takes a version
 * and names B, the venture's co-founder. B opens "Asked to review" from the account menu, reads the version and records
 * Changes requested with a note, and A reads it on the study. C, with no access, and B once removed, see the same
 * page. Then the states the Worker is not asked to make are answered here, in light and dark, with axe, no page wider
 * than the screen and 44px targets on a phone. Every name, study and note is made up.
 *
 *   npm run build   (repo root)
 *   cd frontend && npx --no-install playwright test -c tests/visual/playwright.config.mjs study_review_7736.spec.mjs
 */
import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { CONSENT_VERSION } from '../../src/lib/cookieConsent.js';
test.setTimeout(180_000);

const NOW = new Date('2026-10-20T10:00:00Z');
const TITLE = 'Which sample freight operators would pay?';
const NOTE = 'Part 6 still has no source for the sample count.';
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

const noSideScroll = (page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
const axe = async (page, scope) => {
  const found = await new AxeBuilder({ page }).include(scope).analyze();
  expect(found.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(' ')}`)).toEqual([]);
};
const tall = async (page, scope) => {
  for (const el of await page.locator(`${scope} button, ${scope} a:not(nav a)`).all()) {
    expect((await el.boundingBox()).height, await el.innerText()).toBeGreaterThanOrEqual(44);
  }
};
const shoot = (page, name) => page.screenshot({ path: test.info().outputPath(`${name}.png`) });

for (const width of [1440, 390]) {
  test(`a co-founder reviews a version and the owner reads the verdict, at ${width}px`, async ({ browser, request }) => {
    const phone = width === 390;
    const c = (await (await request.get('/__visual/manifest')).json()).venturespace.find((x) => x.scenario === 'review' && x.width === width);
    const as = (who) => async (path, data) => {
      const r = await request.fetch(path, { method: data ? 'POST' : 'GET', headers: { Authorization: `Bearer ${c[who].token}` }, ...(data ? { data } : {}) });
      expect(r.ok(), `${path}: ${await r.text()}`).toBe(true);
      return r.json();
    };
    const owner = as('a');
    const made = await owner('/api/research/projects/with-study', { project: { question: TITLE, title: TITLE }, study: { product: 'Sample sensors', venture_id: c.projectId }, request_id: `visual-7736-${width}` });
    const study = `/api/research/projects/${made.project.uid}/study/report/versions`;
    await owner(study, {});
    await owner(`${study}/1/reviewers`, { reviewer_user_id: c.b.user.id });
    await owner(study, {});

    // B: from the account menu to the list, to the version.
    const b = await signedIn(browser, c.b, width);
    await b.goto('/research/reviews');
    await expect(b.getByRole('heading', { level: 1, name: 'Asked to review' })).toBeVisible();
    if (!phone) {
      await b.getByTestId('account-menu-trigger').click();
      await expect(b.getByRole('menuitem', { name: 'Asked to review' })).toHaveAttribute('aria-current', 'page');
      await shoot(b, `menu-${width}`);
      await b.keyboard.press('Escape');
    }
    await expect(b.getByText('No verdict yet')).toBeVisible();
    await shoot(b, `list-${width}`);
    await b.getByRole('link', { name: `Open ${made.project.title}, version 1` }).click();
    await expect(b.getByRole('heading', { level: 1, name: made.project.title })).toBeVisible();
    await expect(b.getByTestId('review-later')).toContainText('You are reviewing version 1');
    expect(await b.locator('[data-testid="study-review"] a[href*="/research/projects"]').count()).toBe(0);
    if (phone) await b.getByTestId('review-open-sheet').click();
    await b.getByRole('radio', { name: 'Changes requested' }).check();
    await b.getByRole('textbox', { name: 'Note' }).fill(NOTE);
    if (phone) await tall(b, '[role="dialog"]');
    await shoot(b, `form-${width}`);
    await b.getByTestId('review-record').click();
    await expect(b.getByTestId('your-verdicts')).toContainText(NOTE);
    await expect(b.getByTestId(phone ? 'review-open-sheet' : 'review-record')).toBeFocused();
    await axe(b, '[data-testid="study-review"]');
    if (phone) await tall(b, '[data-testid="study-review"]');
    expect(await noSideScroll(b)).toBe(true);

    // A reads it on the study.
    const a = await signedIn(browser, c.a, width);
    await a.goto(`/research/projects/${made.project.uid}/study/report`);
    await a.getByRole('button', { name: 'Open version 1' }).click();
    await expect(a.getByTestId('report-verdicts')).toContainText(NOTE);
    await expect(a.getByTestId('report-verdicts')).toContainText('Changes requested');

    // C was never named; B is removed with the page open. Both read the same page, with nothing of the report.
    const address = new URL(b.url()).pathname;
    const stranger = await signedIn(browser, c.c, width);
    await stranger.goto(address);
    await expect(stranger.getByTestId('review-refused')).toBeVisible();
    const share = address.split('/').pop();
    await owner(`${study}/1/reviewers/${share}/remove`, {});
    if (phone) await b.getByTestId('review-open-sheet').click();
    await b.getByTestId('review-record').click();
    await expect(b.getByTestId('review-refused')).toBeVisible();
    const said = await b.getByTestId('study-review').innerText();
    expect(said).toBe(await stranger.getByTestId('study-review').innerText());
    expect(said).not.toContain(made.project.title);
    await shoot(b, `refused-${width}`);
    await b.goto('/research/reviews');
    await expect(b.getByTestId('review-list-none')).toBeVisible();
  });

  for (const theme of ['light', 'dark']) {
    test(`the reviewer's states at ${width}px in ${theme}`, async ({ browser, request }) => {
      const phone = width === 390;
      const c = (await (await request.get('/__visual/manifest')).json()).venturespace.find((x) => x.scenario === 'review' && x.width === width);
      const b = await signedIn(browser, c.b, width, theme);
      const verdicts = [{ uid: 'v2', verdict: 'approved', note: 'The sizing holds.', recorded_at: '2026-10-13 10:00:00' }, { uid: 'v1', verdict: 'changes_requested', note: null, recorded_at: '2026-10-12 10:00:00' }];
      const base = { study_title: TITLE, taken_at: '2026-10-12 09:00:00', named_by: 'Sample Founder', named_at: '2026-10-12 09:00:00' };
      let sends = 0;
      let version = { share: 'sample', ...base, version: 3, taken_by: 'Sample Founder', later_version_exists: true, can_record: true, parts: {}, verdicts };
      await b.route('**/api/research/reviews', (r) => r.fulfill({ json: { reviews: [3, 2].map((n) => ({ share: `sample-${n}`, ...base, version: n, my_verdict: { verdict: n === 3 ? 'changes_requested' : 'approved', recorded_at: '2026-10-13 10:00:00' } })) } }));
      await b.route('**/api/research/reviews/sample', (r) => r.fulfill({ json: version }));
      await b.route('**/api/research/reviews/sample/verdict', (r) => { sends += 1; return r.fulfill(sends === 1 ? { status: 400, json: { error: 'note_too_long', message: 'Keep the note under 2,000 characters.' } } : { status: 500, json: { error: 'internal' } }); });
      // The app draws the page again once it has read the account, so the list goes back to loading after its first rows.
      await b.goto('/research/reviews');
      await b.waitForLoadState('networkidle');
      await expect(b.getByTestId('review-row-sample-3')).toBeVisible();
      if (theme === 'dark') await expect(b.locator('html')).toHaveClass(/dark/);
      await axe(b, '[data-testid="study-review-list"]');
      if (phone) await tall(b, '[data-testid="study-review-list"]');
      expect(await noSideScroll(b)).toBe(true);
      await shoot(b, `states-list-${width}-${theme}`);

      await b.goto('/research/reviews/sample');
      if (phone) await b.getByTestId('review-open-sheet').click();
      await b.getByTestId('review-record').click();
      await expect(b.getByTestId('review-choice-error')).toBeVisible();
      await b.getByRole('radio', { name: 'Approved' }).check();
      await b.getByRole('textbox', { name: 'Note' }).fill('x'.repeat(2014));
      await b.getByTestId('review-record').click();
      await expect(b.getByTestId('review-note-error')).toBeVisible();
      await b.getByRole('textbox', { name: 'Note' }).fill('The sizing holds, once more.');
      await b.getByTestId('review-record').click();
      // The Worker's own refusal of the note puts the reader back in it, once it can be typed in again.
      await expect(b.getByRole('textbox', { name: 'Note' })).toBeFocused();
      await b.getByTestId('review-record').click();
      await expect(b.getByTestId('review-failed')).toBeVisible();
      await expect(b.getByTestId('review-record')).toBeFocused();
      await axe(b, phone ? '[role="dialog"]' : '[data-testid="study-review"]');
      await shoot(b, `states-failed-${width}-${theme}`);

      version = { ...version, can_record: false };
      await b.goto('/research/reviews/sample');
      await expect(b.getByTestId('review-locked')).toBeVisible();
      await axe(b, '[data-testid="study-review"]');
      expect(await noSideScroll(b)).toBe(true);
      await shoot(b, `states-archived-${width}-${theme}`);
    });
  }
}
