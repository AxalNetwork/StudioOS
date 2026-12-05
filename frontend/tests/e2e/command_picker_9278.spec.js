/**
 * #9278 (D9278): Eadwyn's "/" picker, the Actions button, a module's form
 * opened from the composer, the receipt it leaves and Choose project, in a
 * real browser at 1440 and 390, light and dark.
 *
 * NO PREVIEW, NO ACCOUNT. Serves the built SPA (`docs/`) and answers every
 * `/api/*` call with invented fixtures (`.invalid` addresses). It proves what
 * the SPA draws, not what the Worker answers.
 *
 *   npm run build                                   (repo root)
 *   cd frontend && npx playwright test tests/e2e/command_picker_9278.spec.js
 *
 * `SHOTS=<dir>` saves the screenshots; `PATHS=1` logs each API path read.
 */
import { test, expect } from '@playwright/test';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CONSENT_VERSION } from '../../src/lib/cookieConsent.js';

const DOCS = resolve(fileURLToPath(new URL('../../../docs', import.meta.url)));
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json' };
const NOW = '2026-12-05T10:00:00Z';
const SHOTS = process.env.SHOTS || '';
if (SHOTS) mkdirSync(SHOTS, { recursive: true });

let server; let origin;
test.beforeAll(async () => {
  if (!existsSync(join(DOCS, 'index.html'))) throw new Error('docs/index.html is missing: run `npm run build` first.');
  server = createServer((req, res) => {
    const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    let file = join(DOCS, path);
    if (!(file === DOCS || file.startsWith(DOCS + sep)) || !existsSync(file) || statSync(file).isDirectory()) file = join(DOCS, 'index.html');
    res.writeHead(200, { 'content-type': TYPES[extname(file)] || 'application/octet-stream' });
    res.end(readFileSync(file));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  origin = `http://127.0.0.1:${server.address().port}`;
});
test.afterAll(() => new Promise((r) => (server ? server.close(r) : r())));
test.use({ serviceWorkers: 'block' });

const ME = { id: 927801, name: 'Synthetic Founder Ruiz', email: 'founder@example.invalid', role: 'founder', kyc_status: 'approved', email_verified: true };
const COMPANY = { id: 9278, uid: 'co-927801', company_name: 'Synthetic Harbor Co', my_role: 'owner', is_primary_admin: 1 };
const PROJECT_A = { id: 41, name: 'Synthetic Tidewell', company: { uid: 'co-927801', name: 'Synthetic Harbor Co' } };
const PROJECT_B = { id: 42, name: 'Synthetic Lanternfish', company: { uid: 'co-927801', name: 'Synthetic Harbor Co' } };
const SWITCHER = {
  companies: [{ uid: COMPANY.uid, id: COMPANY.id, company_name: COMPANY.company_name, projects: { available: true, value: [
    { id: 41, name: PROJECT_A.name, my_seat: 'Founder' }, { id: 42, name: PROJECT_B.name, my_seat: 'Founder' },
  ] } }],
  standalone: { available: true, value: [] },
};
const QUESTION = { id: 'fit.problem.who', prompt: 'Who feels this problem most sharply, and when?', importance: 'high' };

async function visit(page, { theme = 'light', project = PROJECT_A, writes = [], switcher = 'ok' } = {}) {
  await page.clock.setFixedTime(new Date(NOW));
  await page.addInitScript(({ user, project, theme, companyId, consentVersion }) => {
    localStorage.setItem('token', 'synthetic-9278-session');
    localStorage.setItem('user', JSON.stringify(user));
    if (project) localStorage.setItem('active_project', JSON.stringify(project));
    localStorage.setItem('active_company_id', String(companyId));
    localStorage.setItem('axal_appearance_v1', JSON.stringify({ theme }));
    localStorage.setItem('axal_cookie_consent_v1', JSON.stringify({ version: consentVersion, decided: true, categories: { essential: true } }));
  }, { user: ME, project, theme, companyId: COMPANY.id, consentVersion: CONSENT_VERSION });
  let switcherReads = 0;
  await page.routeWebSocket(() => true, (ws) => ws.close());
  await page.route((u) => u.origin !== origin, (route) => route.abort());
  await page.route((u) => u.pathname.startsWith('/api/'), (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const p = url.pathname;
    if (process.env.PATHS) console.log(req.method(), p);
    if (p === '/api/client-error') return route.fulfill({ status: 204, body: '' });
    if (p === '/api/advisor/start') return route.fulfill({ json: { conversation_id: null, next_question: QUESTION, progress: { total: 12, answered: 3, skipped: 0, percent: 25, complete: false }, complete: false } });
    if (req.method() !== 'GET') {
      writes.push({ method: req.method(), path: p, project: url.searchParams.get('project'), body: JSON.parse(req.postData() || '{}') });
      if (p === '/api/cycles/validate/segments') return route.fulfill({ json: { id: 7, name: 'Synthetic coastal clinics', created: true } });
      return route.fulfill({ status: 500, json: { error: 'unexpected_write' } });
    }
    if (p === '/api/auth/me' || p === '/api/me') return route.fulfill({ json: ME });
    if (p === '/api/onboarding/progress') return route.fulfill({ json: { completed_at: NOW } });
    if (p === '/api/notifications/unread-count') return route.fulfill({ json: { count: 0 } });
    if (p === '/api/notifications') return route.fulfill({ json: { notifications: [] } });
    if (p === '/api/company/memberships') return route.fulfill({ json: [COMPANY] });
    if (p === '/api/advisor/queue') return route.fulfill({ json: { next_question: QUESTION, queue: [], paywall_ctas: [], complete: false } });
    if (p === '/api/advisor/progress') return route.fulfill({ json: { total: 12, answered: 3, skipped: 0, percent: 25, complete: false } });
    if (p === '/api/advisor/answered') return route.fulfill({ json: { answers: [] } });
    if (p === '/api/account/switcher') {
      switcherReads += 1;
      if (switcher === 'fail-once' && switcherReads === 1) return route.fulfill({ status: 503, json: { error: 'unavailable', message: 'Not reachable.' } });
      return route.fulfill({ json: SWITCHER });
    }
    return route.fulfill({ status: 404, json: { error: 'not_found' } });
  });
  await page.goto(`${origin}/studio`);
  // The phone Studio shows Eadwyn as a card; Open shows the chat.
  if ((page.viewportSize()?.width || 0) < 500) await page.getByRole('button', { name: 'Open', exact: true }).first().click();
  const field = page.getByRole('textbox', { name: 'Message Eadwyn' }).or(page.getByRole('combobox', { name: 'Message Eadwyn' })).first();
  await expect(field).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText(QUESTION.prompt).first()).toBeVisible();
  return field;
}

const shot = (page, name) => (SHOTS ? page.screenshot({ path: join(SHOTS, `${name}.png`) }) : null);
const listbox = (page) => page.locator('[role="listbox"]').filter({ has: page.locator('[role="option"]') }).first();

for (const width of [1440, 390]) {
  for (const theme of ['light', 'dark']) {
    test.describe(`${width} ${theme}`, () => {
      test.use({ viewport: { width, height: width > 500 ? 900 : 844 } });

      test('"/" lists shortcuts first; arrows move, Escape closes and keeps the text; Enter never sends', async ({ page }) => {
        const writes = [];
        const field = await visit(page, { theme, writes });
        await field.click();
        await field.fill('/');
        const list = listbox(page);
        await expect(list).toBeVisible();
        await expect(field).toHaveAttribute('aria-expanded', 'true');
        await expect(page.getByText('Shortcuts', { exact: true }).first()).toBeVisible();
        await expect(page.getByText('Actions in Synthetic Tidewell').first()).toBeVisible();
        await page.keyboard.press('ArrowDown');
        const active = await field.getAttribute('aria-activedescendant');
        expect(active).toBeTruthy();
        await shot(page, `cmd1-${width}-${theme}`);
        await page.keyboard.press('Escape');
        await expect(list).toBeHidden();
        await expect(field).toHaveValue('/');
        await expect(field).toBeFocused();
        await page.keyboard.press('Enter');
        await expect(field).toHaveValue(/^\//);
        expect(writes, 'nothing was sent or written').toEqual([]);
      });

      test('/segment → Enter opens the form for the open project; one Save writes once and leaves a receipt', async ({ page }) => {
        const writes = [];
        const field = await visit(page, { theme, writes });
        await field.click();
        await field.fill('/segment');
        await expect(page.locator('[role="option"]').first()).toContainText('Create customer segment');
        await page.keyboard.press('Enter');
        const dialog = page.getByRole('dialog');
        await expect(dialog).toBeVisible();
        await expect(dialog).toContainText('New segment');
        await expect(dialog).toContainText('Synthetic Tidewell');
        await expect(page.getByText('Draft · Create customer segment').first()).toBeAttached();
        await dialog.getByPlaceholder('Segment name').fill('Synthetic coastal clinics');
        await shot(page, `cmd3-${width}-${theme}`);
        const save = dialog.getByRole('button', { name: /Create segment|Save/ }).last();
        await save.dblclick();
        await expect(dialog).toBeHidden();
        const receipt = page.getByText('Saved · Create customer segment').first();
        await expect(receipt).toBeVisible();
        await expect(page.getByRole('link', { name: /Open Ideal customer profile/ }).first()).toHaveAttribute('href', /project_id=41/);
        await expect(page.getByText(QUESTION.prompt).first()).toBeVisible();
        expect(writes.map((w) => [w.path, w.project, w.body.name])).toEqual([['/api/cycles/validate/segments', '41', 'Synthetic coastal clinics']]);
        await receipt.scrollIntoViewIfNeeded();
        await shot(page, `cmd4-${width}-${theme}`);
      });

      test('Cancel leaves the interview and a Cancelled receipt; nothing is written', async ({ page }) => {
        const writes = [];
        const field = await visit(page, { theme, writes });
        await field.click();
        await field.fill('/segment');
        await expect(page.locator('[role="option"]').first()).toContainText('Create customer segment');
        await page.keyboard.press('Enter');
        const dialog = page.getByRole('dialog');
        await expect(dialog).toBeVisible();
        await page.keyboard.press('Escape');
        await expect(dialog).toBeHidden();
        await expect(page.getByText('Cancelled · Create customer segment').first()).toBeVisible();
        await expect(page.getByText(QUESTION.prompt).first()).toBeVisible();
        expect(writes).toEqual([]);
      });

      test('Actions opens the same list with a search box; Escape returns focus to Actions', async ({ page }) => {
        await visit(page, { theme });
        const actions = page.getByTestId('eadwyn-actions');
        await expect(actions).toBeVisible();
        const box = await actions.boundingBox();
        if (width < 500) expect(box.height, 'Actions is a 44px target on the phone').toBeGreaterThanOrEqual(43.5);
        await actions.click();
        await expect(listbox(page)).toBeVisible();
        const search = page.getByRole('combobox', { name: /Search actions/i });
        await expect(search).toBeFocused();
        await shot(page, `cmd2-${width}-${theme}`);
        await search.fill('segment');
        await expect(page.locator('[role="option"]').first()).toContainText('Create customer segment');
        await page.keyboard.press('Escape');
        await expect(listbox(page)).toBeHidden();
        await expect(actions).toBeFocused();
      });

      test('switching project first moves the destination: the form names it and saves there', async ({ page }) => {
        const writes = [];
        const field = await visit(page, { theme, writes });
        // The phone's company sheet lists companies only; its projects are in the menu's switcher.
        if (width < 500) await page.getByRole('button', { name: 'More: open the menu' }).click();
        await page.getByRole('button', { name: /switch company or project/ }).first().click();
        await page.getByRole('menuitem', { name: /Synthetic Lanternfish/ }).or(page.getByRole('button', { name: /Synthetic Lanternfish/ })).or(page.getByRole('option', { name: /Synthetic Lanternfish/ })).first().click();
        if (width < 500) await page.getByRole('button', { name: 'Close menu' }).click();
        await field.click();
        await field.fill('/segment');
        await expect(page.getByText('Actions in Synthetic Lanternfish').first()).toBeVisible();
        await expect(page.locator('[role="option"]').first()).toContainText('Create customer segment');
        await page.keyboard.press('Enter');
        const dialog = page.getByRole('dialog');
        await expect(dialog).toContainText('Synthetic Lanternfish');
        await expect(dialog).not.toContainText('Synthetic Tidewell');
        await dialog.getByPlaceholder('Segment name').fill('Synthetic night-shift nurses');
        await dialog.getByRole('button', { name: /Create segment|Save/ }).last().click();
        await expect(page.getByText('Saved · Create customer segment').first()).toBeVisible();
        expect(writes.map((w) => w.project)).toEqual(['42']);
      });

      test('in a company space a project-only form asks Choose project; an unreadable list says so and retries', async ({ page }) => {
        const writes = [];
        const field = await visit(page, { theme, writes, project: null, switcher: 'fail-once' });
        await field.click();
        await field.fill('/segment');
        await expect(page.getByText('Actions in Synthetic Harbor Co').first()).toBeVisible();
        await expect(page.locator('[role="option"]').first()).toContainText('Create customer segment');
        await page.keyboard.press('Enter');
        await expect(page.getByTestId('command-projects-unreadable')).toBeVisible();
        await page.getByTestId('command-projects-unreadable').getByRole('button', { name: 'Try again' }).click();
        const group = page.getByRole('radiogroup');
        await expect(group).toBeVisible();
        await expect(group.getByRole('radio')).toHaveCount(2);
        await group.getByRole('radio', { name: /Synthetic Lanternfish/ }).click();
        await shot(page, `cmd5-${width}-${theme}`);
        await page.getByTestId('command-open-in-project').click();
        const dialog = page.getByRole('dialog');
        await expect(dialog).toContainText('Synthetic Lanternfish');
        await dialog.getByPlaceholder('Segment name').fill('Synthetic harbor pilots');
        await dialog.getByRole('button', { name: /Create segment|Save/ }).last().click();
        await expect(page.getByText('Saved · Create customer segment').first()).toBeVisible();
        expect(writes.map((w) => w.project)).toEqual(['42']);
      });
    });
  }
}
