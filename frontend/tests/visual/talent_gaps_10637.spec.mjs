/** D10637 (#10637, HG01, HG07, HG08): unmet delivery needs on Grow › Talent in the built SPA over the real Worker, at 1440 and 390, light and dark: failed, loading, no company, no list, gaps, defer by keyboard, a stale decision, all covered, read only. Made-up company. */
import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { prepare } from './_editor.mjs';
test.setTimeout(90_000);
test.use({ actionTimeout: 10_000 });
test.afterEach(async ({ page }) => { if (!page.isClosed()) await page.unrouteAll({ behavior: 'ignoreErrors' }); });

for (const width of [1440, 390]) for (const theme of ['light', 'dark']) {
  const tag = `${width}-${theme}`;
  test(`unmet delivery needs at ${tag}`, async ({ page, request }, info) => {
    const m = await prepare(page, request), run = `${tag} ${Date.now().toString(36)}`, headers = { Authorization: `Bearer ${m.token}` };
    const send = async (method, path, data) => { const r = await request[method](`/api${path}`, { headers, data }); expect(r.ok(), `${path}: ${await r.text()}`).toBe(true); return r.json(); };
    await send('put', '/settings/appearance', { theme });
    // Create one standalone venture, then adopt it as the company's required first project.
    const venture = await send('post', '/projects', { name: `Harbour ${run}`, company_id: null });
    const project = (venture.project || venture).id;
    const made = await send('post', '/company/create', { company_name: `Harbour Works ${run}`, first_project: { id: project } });
    const company = made.company || made;
    // The page lists the active company's ventures.
    await page.addInitScript((id) => localStorage.setItem('active_company_id', String(id)), company.id);
    const coverage = (rows) => send('put', `/company/${company.uid}/team/coverage`, { rows });
    await page.setViewportSize({ width, height: 1000 });
    const card = page.getByTestId('talent-gaps'), api = /\/api\/grow\/talent-gaps\?/;
    const check = async (name) => {
      const { violations } = await new AxeBuilder({ page }).include('[data-testid="talent-gaps"]').analyze();
      expect(violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(' ')}`), name).toEqual([]);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `${name}: no sideways scroll`).toBe(true);
      await card.screenshot({ path: info.outputPath(`${name}-${tag}.png`) });
    };
    const url = (id) => `/grow/talent?project_id=${id}`;

    // A failed read is not "covered", and Try again recovers to the true state: no list yet.
    await page.route(api, (r) => r.fulfill({ status: 503, json: { error: 'coverage_unreadable', message: 'Coverage could not be read. Try again.' } }));
    await page.goto(url(project));
    await expect(card).toContainText('Gaps are not shown as zero. The rest of Talent still works.', { timeout: 30_000 });
    await expect(card).not.toContainText('covered.');
    if (theme === 'dark') await expect(page.locator('html')).toHaveClass(/dark/);
    await check('unavailable');
    await page.unroute(api);
    await card.getByRole('button', { name: 'Try again' }).click();
    await expect(card).toContainText('No responsibility is listed for');
    await expect(card).not.toContainText('is covered');

    await coverage([{ function_name: 'Finance', state: 'covered', owner_note: 'Person A' }, { function_name: 'Customer onboarding', state: 'thin', owner_note: 'Person B' }, { function_name: 'Security review', state: 'gap' }]);
    await page.reload();
    const gap = page.getByTestId('talent-gap-Security review');
    await expect(gap).toContainText('Unassigned');
    await expect(page.getByTestId('talent-gap-Customer onboarding')).toContainText('Person B · part');
    await expect(card).toContainText('2 of 3 responsibilities need someone · 1 covered');
    await expect(card).toContainText('When each gap opened is not recorded.');
    await check('gaps');

    // Defer by keyboard: Escape closes and returns focus; Enter on an unfinished form sends nothing.
    let sent = 0;
    page.on('request', (r) => { if (r.url().endsWith('/talent-gaps/defer')) sent += 1; });
    const resolve = gap.getByRole('button', { name: 'Resolve Security review' });
    if (width === 390) expect((await resolve.boundingBox()).height).toBeGreaterThanOrEqual(44);
    await resolve.focus();
    await page.keyboard.press('Enter');
    await expect(resolve).toHaveAttribute('aria-expanded', 'true');
    await gap.getByLabel('Why it can wait').focus();
    await page.keyboard.press('Escape');
    await expect(resolve).toHaveAttribute('aria-expanded', 'false');
    await expect(resolve).toBeFocused();
    await page.keyboard.press('Enter');
    const defer = gap.getByRole('button', { name: 'Defer', exact: true });
    await expect(defer).toHaveAttribute('aria-disabled', 'true');
    await expect(defer).toHaveAccessibleDescription('Pick a date and say why.');
    await defer.press('Enter');
    expect(sent).toBe(0);
    await gap.getByLabel('Come back on').fill('2099-03-01');
    await gap.getByLabel('Why it can wait').fill('The pilot has no customer data until March.');
    await check('defer');

    // Another decision lands first: refused, the typed words stay, and a reload shows the other date.
    await send('post', '/grow/talent-gaps/defer', { project, function_name: 'Security review', until: '2099-02-01', reason: 'Decided elsewhere.', replaces: null });
    await defer.press('Enter');
    await expect(gap.getByRole('alert')).toContainText('Someone else has deferred this');
    await check('stale');
    await gap.getByRole('button', { name: 'Reload the list' }).click();
    await expect(gap).toContainText('Decided elsewhere.');
    await expect(gap.getByRole('alert')).toHaveCount(0);
    await expect(gap.getByLabel('Why it can wait')).toHaveValue('The pilot has no customer data until March.');
    await defer.press('Enter');
    await expect(gap).toContainText(/Deferred to .*2099/);
    await expect(gap).toContainText('The pilot has no customer data until March.');
    await expect(gap).toContainText('Gap');
    await expect(card.getByRole('status')).toContainText('It stays on this list.');
    await expect(resolve).toBeFocused();
    await check('deferred');

    // Read only: the reason is said and the form is closed to typing.
    await page.route(api, async (r) => { const response = await r.fetch(); await r.fulfill({ response, json: { ...(await response.json()), can_defer: false, defer_blocked: 'Only this company\'s editors can change this.' } }); });
    await page.reload();
    await resolve.click();
    await expect(gap.getByLabel('Come back on')).toBeDisabled();
    await expect(gap.locator('form button[type=submit]')).toHaveAccessibleDescription('Only this company\'s editors can change this.');
    await check('read-only');
    await page.unroute(api);

    await coverage([{ function_name: 'Finance', state: 'covered', owner_note: 'Person A' }]);
    await page.reload();
    await expect(card).toContainText('Every listed responsibility is covered.');
    await expect(card).toContainText('0 of 1 responsibility needs someone · 1 covered');
    await check('covered');
    await page.goto(url(m.oneClick.projectId));
    await expect(card).toContainText('This venture has no company');
  });
}
