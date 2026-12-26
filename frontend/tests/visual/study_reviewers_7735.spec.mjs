/**
 * D7735 part 3 (#7735, canvas D7703-p4 boards RST-26 to RST-26F): the reviewers of a report version at a desk and a
 * phone, in light and dark. The project and its study are real (the Worker on SQLite); the versions, the reviewers and
 * the verdicts are answered here. No page is wider than the screen, touch targets on a phone are at least 44px, and
 * axe finds nothing. Every name, date and note is made up.
 *
 *   npm run build   (repo root)
 *   cd frontend && npx --no-install playwright test -c tests/visual/playwright.config.mjs study_reviewers_7735.spec.mjs
 */
import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { prepare } from './_editor.mjs';
test.setTimeout(120_000);

const share = (uid, id, name, at, over) => ({ uid, reviewer_user_id: id, reviewer_name: name, named_by: 'Sample Founder', named_at: at,
  removed_at: null, live: true, can_read: true, ...over });
const B = share('share-b', 2, 'Sample Cofounder B', '2026-12-10 09:00:00');
const C = share('share-c', 3, 'Sample Cofounder C', '2026-12-12 09:00:00');
const REVIEWS = [
  { uid: 'r2', share_uid: 'share-b', reviewer_user_id: 2, reviewer_name: B.reviewer_name, verdict: 'approved', note: 'The sizing holds; I would cite the 2023 count.', recorded_at: '2026-12-12 10:00:00' },
  { uid: 'r1', share_uid: 'share-b', reviewer_user_id: 2, reviewer_name: B.reviewer_name, verdict: 'changes_requested', note: null, recorded_at: '2026-12-11 10:00:00' },
];
const VERSIONS = { versions: [{ uid: 'v2', version: 2, taken_at: '2026-12-10 00:00:00', taken_by: 'Sample Founder' }] };

async function open(page, request, width, theme) {
  const m = await prepare(page, request);
  const made = await request.post('/api/research/projects/with-study', { headers: { Authorization: `Bearer ${m.token}` },
    data: { project: { question: 'Which sample freight operators would pay?' }, study: { product: 'Sample sensors' }, request_id: `visual-7735-${width}-${theme}` } });
  expect(made.ok(), await made.text()).toBe(true);
  const uid = (await made.json()).project.uid;
  await page.setViewportSize({ width, height: 900 });
  if (theme === 'dark') await page.route('**/api/settings/appearance', (route) => (route.request().method() === 'GET' ? route.fulfill({ json: { theme: 'dark' } }) : route.continue()));
  const base = `**/api/research/projects/${uid}/study/report/versions`;
  let shares = [B];
  await page.route(base, (route) => route.fulfill({ json: VERSIONS }));
  await page.route(`${base}/2`, (route) => route.fulfill({ json: { version: 2, taken_at: '2026-12-10 00:00:00', taken_by: 'Sample Founder', later_version_exists: false, latest_version: 2, parts: {} } }));
  await page.route(`${base}/2/reviewers/candidates`, (route) => route.fulfill({ json: { version: 2, candidates: [B, C].map((s) => ({ user_id: s.reviewer_user_id, name: s.reviewer_name, named: false })) } }));
  await page.route(`${base}/2/reviewers`, (route) => {
    if (route.request().method() === 'POST') {
      expect(route.request().postDataJSON()).toEqual({ reviewer_user_id: 3 });
      shares = [C, B];
      return route.fulfill({ status: 201, json: { version: 2, shares, reviews: REVIEWS } });
    }
    return route.fulfill({ json: { version: 2, limit: 20, shares, reviews: REVIEWS } });
  });
  await page.route(`${base}/2/reviewers/share-c/remove`, (route) => {
    shares = [{ ...C, live: false, can_read: false, removed_at: '2026-12-13 09:00:00' }, B];
    return route.fulfill({ json: { version: 2, shares, reviews: REVIEWS } });
  });
  await page.goto(`/research/projects/${uid}/study/report`);
  await page.getByRole('button', { name: 'Open version 2' }).click();
  await expect(page.getByTestId('reviewer-row-share-b')).toBeVisible();
  if (theme === 'dark') await expect(page.locator('html')).toHaveClass(/dark/);
}

const noSideScroll = (page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
const axe = async (page, ...scopes) => {
  const found = await scopes.reduce((b, s) => b.include(s), new AxeBuilder({ page })).analyze();
  expect(found.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(' ')}`)).toEqual([]);
};

for (const width of [1440, 390]) {
  for (const theme of ['light', 'dark']) {
    test(`reviewers at ${width}px in ${theme}`, async ({ page, request }, testInfo) => {
      const phone = width === 390;
      await open(page, request, width, theme);
      const shot = async (id, name) => {
        await page.setViewportSize({ width, height: 3600 });
        await page.getByTestId(id).screenshot({ path: testInfo.outputPath(`${name}-${width}-${theme}.png`) });
        await page.setViewportSize({ width, height: 900 });
      };
      if (phone) await page.getByTestId('reviewer-open-picker').click();
      const name = page.getByTestId('reviewer-name');
      await expect(name).toBeDisabled();
      await expect(page.getByRole('radio', { name: /Cofounder B/ })).toBeDisabled();
      if (phone) await page.screenshot({ path: testInfo.outputPath(`sheet-${width}-${theme}.png`) });
      await page.getByRole('radio', { name: /Cofounder C/ }).check();
      await axe(page, phone ? '[role="dialog"]' : '[data-testid="report-reviewers"]');
      await name.click();
      await expect(page.getByTestId('reviewer-row-share-c')).toContainText('Can open it');
      await expect(page.getByTestId(phone ? 'reviewer-open-picker' : 'reviewer-names')).toBeFocused();

      await page.getByRole('button', { name: 'Remove Sample Cofounder C' }).click();
      await page.keyboard.press('Tab');
      await expect(page.getByTestId('reviewer-remove-confirm-share-c')).toBeFocused();
      await axe(page, '[data-testid="report-reviewers"]', '[data-testid="report-verdicts"]');
      if (phone) {
        for (const button of await page.locator('[data-testid="report-reviewers"] button, [data-testid="report-verdicts"] button').all()) {
          expect((await button.boundingBox()).height, await button.innerText()).toBeGreaterThanOrEqual(44);
        }
      }
      expect(await noSideScroll(page)).toBe(true);
      await shot('report-reviewers', 'reviewers-asking');
      await page.getByTestId('reviewer-remove-confirm-share-c').click();
      await expect(page.getByTestId('reviewer-row-share-c')).toContainText('Removed on 13 Dec 2026');
      await expect(page.getByTestId('reviewer-remove-share-b')).toBeFocused();
      await shot('report-reviewers', 'reviewers-removed');
      await shot('report-verdicts', 'verdicts');
      await shot('study-report-section', 'section');
    });
  }
}
