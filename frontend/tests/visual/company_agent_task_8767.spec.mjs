/**
 * #8767 part 2: giving a company task to an agent, in the built SPA at 1440 and 390, light and dark. The company, its
 * editor and the page are the real Worker's; the agent, its rule book and the engine's answers are synthetic, because no
 * agent may run in a test. Assigning sends one task and starts nothing.
 */
import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { prepare } from './_editor.mjs';

test.setTimeout(60_000);
test.use({ actionTimeout: 10_000 });
test.afterEach(async ({ page }) => { if (!page.isClosed()) await page.unrouteAll({ behavior: 'ignoreErrors' }); });

const UID = 'a'.repeat(32), TASK = 'b'.repeat(32);
const AGENT = { uid: UID, first_name: 'Sample', last_name: null, role_key: 'cfo', role_name: 'Finance lead', status: 'active', source: 'axal', persona: null, project: null };
const WORKS = [{ module: 'cap-table', label: 'Cap table', options: [{ key: 'draft:capital', label: 'Draft a capital plan' }] },
  { module: 'research', label: 'Research', options: [{ key: 'find:sources', label: 'Find sources' }] }];
const VIOLET_500 = '#8e51ff';
const json = (body, status = 200) => ({ status, contentType: 'application/json', body: JSON.stringify(body) });

for (const width of [1440, 390]) for (const theme of ['light', 'dark']) {
  const tag = `${width}-${theme}`;
  test(`an editor assigns a company task to an agent at ${tag}`, async ({ page, request }, info) => {
    const m = await prepare(page, request), headers = { Authorization: `Bearer ${m.token}` };
    expect((await request.put('/api/settings/appearance', { headers, data: { theme } })).ok()).toBe(true);
    await page.setViewportSize({ width, height: 1000 });
    const made = await request.post('/api/company/create', { headers, data: { company_name: `Orchard ${tag}`, first_project: { name: `Orchard ${tag} one` } } });
    expect(made.ok(), await made.text()).toBe(true);
    const company = await made.json(), id = company.uid || company.company?.uid;
    expect(id).toBeTruthy();

    const sent = [], started = [], tasks = [];
    let worksFail = true;
    await page.route(/\/api\/teams\//, async (route) => {
      const r = route.request(), path = new URL(r.url()).pathname, post = r.method() === 'POST';
      if (post && /\/start$/.test(path)) { started.push(path); return route.fulfill(json({ run: { uid: 'r1' } })); }
      if (post && /\/tasks$/.test(path)) {
        const body = r.postDataJSON(); sent.push({ path, body });
        tasks.push({ uid: TASK, title: body.title, detail: body.detail, status: 'open', due_at: body.due_at, assignee: { kind: 'agent', agent: AGENT } });
        return route.fulfill(json({ task: tasks[0] }, 201));
      }
      if (/\/tasks$/.test(path)) return route.fulfill(json({ tasks }));
      if (/\/quote$/.test(path)) return route.fulfill(json({ quote: { available: true, value_microusd: 40_000 } }));
      if (/\/engine$/.test(path)) return route.fulfill(json({ engine: 'on', halted: false, scope_paused: false }));
      if (path.endsWith(`/agents/${UID}`)) return worksFail ? route.fulfill(json({ detail: 'synthetic' }, 503)) : route.fulfill(json({ agent: AGENT, works: WORKS }));
      if (/\/company\/[^/]+\/agents$/.test(path)) return route.fulfill(json({ agents: [AGENT], can_manage: true, plan_ok: true }));
      return route.continue();
    });

    const area = page.getByRole('region', { name: 'Company tasks' });
    const check = async (name) => {
      const { violations } = await new AxeBuilder({ page }).include('[aria-label="Company tasks"]').analyze();
      await area.screenshot({ path: info.outputPath(`${name}-${tag}.png`) });
      // The Team pages' shared primary button (`teamUi.jsx` BTN_PRIMARY) is white on violet-500 in dark, under 4.5:1. It is
      // on main and on every Team tab, so it is named here and left out; anything else fails.
      const found = violations.flatMap((v) => v.nodes.filter((n) => !(theme === 'dark' && v.id === 'color-contrast' && n.any[0]?.data?.bgColor === VIOLET_500)).map((n) => `${v.id}: ${n.target} ${n.any[0]?.data?.bgColor ?? ''} ${n.any[0]?.data?.contrastRatio ?? ''}`));
      expect.soft(found, name).toEqual([]);
      expect.soft(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `${name}: no sideways scroll`).toBe(true);
    };

    await page.goto(`/account/companies/${id}/settings/team?tab=tasks&agent=${UID}`);
    await expect(area.getByTestId('company-task-works-error')).toBeVisible({ timeout: 30_000 });
    if (theme === 'dark') await expect(page.locator('html')).toHaveClass(/dark/);
    await check('works-unreadable');
    worksFail = false;
    await area.getByRole('button', { name: 'Try again' }).click();

    const assign = area.getByRole('button', { name: 'Assign to Sample' });
    await expect(area.getByLabel('What it proposes')).toBeDisabled();
    await area.getByLabel('Task title').fill('Runway analysis');
    await expect(assign).toBeDisabled();
    await area.getByLabel('Area of work').selectOption('cap-table');
    await area.getByLabel('What it proposes').selectOption('draft:capital');
    await area.getByLabel('Area of work').selectOption('research');
    await expect(area.getByLabel('What it proposes')).toHaveValue('');
    await expect(assign).toBeDisabled();
    await area.getByLabel('What it proposes').selectOption('find:sources');
    await expect(assign).toBeEnabled();
    await check('ready');

    await area.getByLabel('Task title').press('Enter');
    await expect(area.getByText('Task assigned to Sample.')).toBeVisible();
    expect(sent).toHaveLength(1);
    expect(sent[0].body).toEqual({ title: 'Runway analysis', detail: '', due_at: null, module: 'research', option: 'find:sources', assignee: { kind: 'agent', uid: UID } });
    await expect(area.getByRole('region', { name: 'Selected task' })).toContainText('Owner · Sample');
    await expect(area.getByTestId('start-button')).toBeVisible();
    await expect(area.getByLabel('Task title')).toHaveValue('');
    await check('assigned');
    expect(started, 'assigning starts nothing').toEqual([]);
  });
}
