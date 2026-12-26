/**
 * D10629 part 3 (#10629): a founder resumes setup, in a real browser at 1440 and 390 (boards ROS-01, ROS-02, ROS-05 to
 * ROS-07). Every read is answered here with bracketed sample values; no baseline is drawn. SHOTS_DIR keeps screenshots.
 */
import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { prepare } from './_editor.mjs';

test.setTimeout(120_000);
const USER = { id: 7, role: 'founder', licences: ['founder'], name: '[Founder A]', email: 'a@example.test', email_verified: true, is_active: true, founder_id: 3 };
const c = (key, state, passes, more = {}) => ({ key, state, passes, ...more });
const SETUP = {
  context: 'founder', contexts: ['founder'], complete: false, blocked: null, draft: { state: 'saved', step: 2, total_steps: 3, saved_at: '2026-10-19 09:00:00', revision: 4 }, venture: { state: 'none', id: null, name: null },
  checks: [
    c('required_answers', 'needs_you', false, { missing: [{ key: 'company_name', label: 'Company name' }, { key: 'primary_need', label: 'Primary need' }], contradictions: [{ message: 'Stage “Revenue” contradicts step 1, “Not formed yet”.' }] }),
    c('review', 'approved', true, { decided_at: '2026-10-01 09:00:00' }),
    c('permission', 'ended', false, { scope: 'venture', venture: { id: 1, name: '[Venture A]' }, ended_on: '2026-10-10 08:00:00', renewed_by: { kind: 'venture_owner', name: '[Owner A]' } }),
    c('ai_budget', 'available', true, { remaining_microusd: 1500000, allowance_microusd: 5000000 }),
  ],
  first_task: { key: 'resume_founder', label: 'Resume your brief', route: '/onboarding/founder', step: 2, total_steps: 3 }, first_outcome: { state: 'not_yet' },
};
const DRAFT = { flow: 'founder', step: 2, total_steps: 3, data: { stage: 'not_formed', origin: 'independent', stage_detail: 'Revenue' }, revision: 4, saved_at: '2026-10-19 09:00:00', completed_at: null, project_id: null };

async function open(page, request, path, { width = 1440, theme = 'light', progress = [200, { flow: 'founder', step: 2, total_steps: 3, data: DRAFT.data, completed_at: null }], draft = [200, DRAFT], setup = [200, { setup: SETUP, contexts: ['founder'] }], save = () => [200, { ok: true, revision: 5 }], user = USER } = {}) {
  await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
  await prepare(page, request);
  await page.addInitScript((u) => { try { localStorage.setItem('user', JSON.stringify(u)); } catch { /* storage off */ } }, user);
  const saved = [];
  await page.route((u) => u.hostname === '127.0.0.1' && u.pathname.startsWith('/api/'), (route) => {
    const req = route.request(); const u = new URL(req.url());
    const send = ([status, json]) => route.fulfill({ status, json });
    if (u.pathname === '/api/onboarding/progress') {
      if (req.method() === 'PUT') { saved.push(req.postDataJSON()); return send(save(saved.length)); }
      return send(u.searchParams.get('flow') ? draft : progress);
    }
    if (u.pathname === '/api/onboarding/setup') return send(setup);
    if (u.pathname === '/api/auth/me') return send([200, user]);
    if (u.pathname === '/api/settings/appearance') return send([200, { theme }]);
    if (u.pathname === '/api/projects') return send([200, []]);
    if (u.pathname === '/api/dashboard') return send([200, { user, role_view: user.role }]);
    if (u.pathname === '/api/advisor/start') return send([404, { error: 'not_found' }]);
    if (u.pathname === '/api/onboarding/checklist') return send([200, { meta: { tour_seen_at: '2026-10-01 09:00:00' } }]);
    return send([200, {}]);
  });
  await page.goto(path);
  await page.waitForLoadState('networkidle');
  return saved;
}
const fits = async (page, width) => expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
const serious = async (page, id) => (await new AxeBuilder({ page }).include(id).analyze()).violations.filter((v) => ['serious', 'critical'].includes(v.impact)).map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`);
const shot = (page, name) => (process.env.SHOTS_DIR ? page.screenshot({ path: `${process.env.SHOTS_DIR}/${name}.png`, fullPage: true }) : null);

for (const width of [1440, 390]) for (const theme of ['light', 'dark']) {
  test(`${width} ${theme}: a started founder lands on Studio, with one main task that opens the brief`, async ({ page, request }) => {
    await open(page, request, '/studio', { width, theme });
    await expect(page).toHaveURL(/\/studio/);
    const card = page.getByTestId('setup-resume');
    await expect(card).toContainText('Set up the company · step 3 of 3');
    await expect(card.locator('[data-check]')).toHaveCount(4);
    // Part 6: Eadwyn says the same thing above his thread, with the same next step and no answer quoted.
    if (width === 390) await page.getByTestId('studio-eadwyn-row').getByRole('button').click({ timeout: 5000 });
    const note = page.getByTestId('setup-note');
    await expect(note).toContainText('Next: Resume your brief.');
    await expect(note).toContainText('your access ended on 10 Oct 2026. Its owner can renew it.');
    await expect(note).not.toContainText('Revenue');
    expect(await serious(page, '[data-testid="setup-note"]')).toEqual([]);
    await fits(page, width); await shot(page, `note-${width}-${theme}`);
    await expect(note.getByTestId('setup-note-task')).toHaveAttribute('href', '/onboarding/founder');
    await expect(page.getByTestId('studio-first-venture')).toHaveCount(0);
    await shot(page, `studio-${width}-${theme}`);
    await fits(page, width);
    expect(await serious(page, '[data-testid="setup-resume"]')).toEqual([]);
    const task = await page.getByTestId('setup-task').boundingBox();
    expect(task.height).toBeGreaterThanOrEqual(43.5);
    expect(task.y + task.height, 'the main task is on the first screen').toBeLessThanOrEqual(width === 390 ? 844 : 900);
    await page.getByTestId('setup-task').focus();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/onboarding\/founder/);
  });
}

for (const width of [1440, 390]) test(`${width}: the restored brief lists what to fix, by keyboard, then saves and leaves`, async ({ page, request }) => {
  const saved = await open(page, request, '/onboarding/founder', { width });
  await expect(page.getByTestId('onboarding-restored')).toContainText('step 3 of 3');
  const list = page.getByTestId('onboarding-problems');
  await expect(list).toContainText('Fix 3 things');
  await expect(page.getByTestId('setup-aside')).toContainText('Not part of this form');
  await shot(page, `brief-${width}`);
  await fits(page, width);
  for (const id of ['onboarding-problems', 'onboarding-restored', 'setup-aside']) expect(await serious(page, `[data-testid="${id}"]`), id).toEqual([]);
  await list.getByRole('link', { name: 'Add a working name for the venture' }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByLabel('Company name')).toBeFocused();
  await page.keyboard.type('[Venture A]');
  await expect(list).toContainText('Fix 2 things');
  await page.getByRole('button', { name: 'Continue to Studio' }).click();
  await expect(list).toBeFocused();
  expect(saved).toEqual([]);
  await page.getByRole('button', { name: 'Save and go to Studio' }).click();
  await expect(page).toHaveURL(/\/studio/);
  expect(saved).toEqual([{ flow: 'founder', step: 2, total_steps: 3, data: { ...DRAFT.data, company_name: '[Venture A]' }, revision: 4 }]);
});

test('a founder with nothing saved still starts in the wizard, and stays on Studio once they leave it', async ({ page, request }) => {
  await open(page, request, '/studio', { progress: [200, { flow: 'founder', step: 0, total_steps: 0, data: {}, completed_at: null }], draft: [200, { ...DRAFT, step: 0, data: {}, revision: 0, saved_at: null }] });
  await expect(page).toHaveURL(/\/onboarding\/founder/);
  await expect(page.getByTestId('onboarding-restored')).toHaveCount(0);
  await page.getByRole('button', { name: /Not formed yet/ }).click();
  await page.getByRole('button', { name: 'Save and go to Studio' }).click();
  await expect(page.getByTestId('setup-resume')).toBeVisible();
  await expect(page).toHaveURL(/\/studio/);
});

test('failed reads: no gate, no finished setup, no blank form; a changed copy is loaded before anything is saved over it', async ({ page, request }) => {
  await open(page, request, '/studio', { progress: [503, { error: 'down' }], setup: [503, { error: 'down' }] });
  await expect(page).toHaveURL(/\/studio/);
  await expect(page.getByTestId('setup-unreadable')).toContainText('It stays open');
  await page.unrouteAll({ behavior: 'ignoreErrors' });
  await open(page, request, '/onboarding/founder', { draft: [503, { error: 'draft_unreadable' }] });
  await expect(page.getByRole('alert')).toContainText('could not read your saved answers');
  await expect(page.getByLabel('Company name')).toHaveCount(0);
  await page.unrouteAll({ behavior: 'ignoreErrors' });
  await open(page, request, '/onboarding/founder', { save: () => [409, { error: 'draft_changed', message: 'Changed.' }] });
  await page.getByRole('button', { name: 'Save and go to Studio' }).click();
  await expect(page.getByTestId('onboarding-stale')).toBeVisible();
  await expect(page).toHaveURL(/\/onboarding\/founder/);
  await page.getByRole('button', { name: 'Load the newer copy' }).click();
  await expect(page.getByLabel('Company name')).toBeVisible();
});

for (const role of ['partner', 'advisor']) for (const [width, theme] of [[1440, 'light'], [390, 'dark']]) {
  test(`${role} ${width} ${theme}: Studio offers the first thing to do on the way to a first delivery`, async ({ page, request }) => {
    const [key, state, task] = role === 'partner' ? ['services', 'needs_you', { key: 'add_service', label: 'Add your first service', route: '/offers/catalog' }]
      : ['availability', 'none', { key: 'answer_request', label: 'Open the session request', route: '/calendar/item/advisor_booking/9' }];
    const setup = { ...SETUP, context: role, contexts: [role], complete: role === 'advisor', draft: { state: 'none', step: null, total_steps: null, saved_at: null, revision: 0 }, first_task: task,
      checks: [c('required_answers', 'done', true), c(key, state, role === 'advisor', { count: 0 }), c('review', 'approved', true, { decided_at: '2026-10-01' }), c('permission', 'granted', true), c('ai_budget', 'not_recorded', true)] };
    await open(page, request, '/studio', { width, theme, user: { ...USER, role, licences: [role], founder_id: null }, progress: [200, { flow: role, completed_at: '2026-10-01 09:00:00' }], setup: [200, { setup, contexts: [role] }] });
    const card = page.getByTestId('setup-resume');
    await expect(card).toContainText('Your route to a first delivery');
    await expect(card.locator('[data-check]')).toHaveCount(5);
    await expect(page.getByTestId('setup-task')).toHaveAttribute('href', task.route);
    await shot(page, `${role}-${width}-${theme}`);
    await fits(page, width);
    expect(await serious(page, '[data-testid="setup-resume"]')).toEqual([]);
  });
}

for (const [width, theme] of [[1440, 'light'], [1440, 'dark'], [390, 'light'], [390, 'dark']]) {
  test(`investor ${width} ${theme}: step 1 asks how they work with Axal VC, and a card without a licence can still be chosen`, async ({ page, request }) => {
    const of = (permission) => [200, { contexts: ['investor_lp', 'investor_fund'], setup: { ...SETUP, context: 'investor_lp', checks: [c('required_answers', 'needs_you', false, { missing: [] }), c('review', 'not_yet', false), permission, c('ai_budget', 'available', true, { remaining_microusd: 1500000 })] } }];
    const user = { ...USER, role: 'investor', licences: ['investor'], founder_id: null }, blank = { flow: 'investor', step: 0, total_steps: 8, data: { _investor_onboarding_version: 2 }, revision: 1, completed_at: null };
    await open(page, request, '/onboarding/investor', { width, theme, user, progress: [200, blank], draft: [200, blank], setup: of(c('permission', 'granted', true)) });
    await page.route('**/api/onboarding/setup?context=investor_fund', (route) => route.fulfill({ json: of(c('permission', 'no_licence', false, { scope: 'plan' }))[1] }));
    await page.reload();
    const lp = page.getByTestId('investor-context-axal_lp'), fund = page.getByTestId('investor-context-fund_gp');
    await expect(lp).toContainText('Not yet'); await expect(lp).toContainText('Read about the fund');
    await expect(fund).toContainText('No licence available'); await expect(fund).toContainText('You can still choose this');
    await lp.getByRole('radio').check();
    await page.keyboard.press('ArrowDown');
    await expect(fund.getByRole('radio')).toBeChecked();
    await lp.click();
    await expect(lp.getByRole('radio')).toBeChecked();
    await shot(page, `investor-context-${width}-${theme}`);
    await fits(page, width);
    expect(await serious(page, '[data-testid="investor-context"]')).toEqual([]);
  });
}
