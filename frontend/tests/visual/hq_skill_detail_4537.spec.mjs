/**
 * D4537 part 5 (#4537, section E): a From Axal skill's detail in a real browser, at a desk (1440), on a tablet (768)
 * and on a phone (390), light and dark, and its restore and definition forms by keyboard.
 *
 * What it holds:
 *   · axe finds no serious or critical violation on the page, the open definition form or the restore dialog;
 *   · no page is wider than the screen;
 *   · on the phone every button of the page and the dialog is at least 44 px tall;
 *   · Restore opens, is filled, is cancelled and is sent from the keyboard, and focus returns to where it was.
 *
 * Every read is answered here; names, cases and models are made up and bracketed. No baseline is drawn; set
 * SHOTS_DIR to keep screenshots.
 */
import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { prepare } from './_editor.mjs';

test.setTimeout(120_000);

const USER = { id: 1, uid: 'u-1', role: 'admin', is_super_admin: 1, name: 'Super Admin A', email: 'sa@example.test', email_verified: true, is_active: true };
const A = { uid: 'u-1', name: 'Super Admin A' };
const B = { uid: 'u-2', name: 'Super Admin B' };
const HASH = (c) => c.repeat(64);
const MODELS = ['@cf/meta/llama-3.3-70b-instruct-fp8-fast', 'model-b'];
const run = (model, result, detail = null) => ({ model, result, detail, run_at: result === 'not_evaluated' ? null : '2026-11-29 09:20:00' });
const evidence = (c) => ({ evidence_hash: HASH(c), definition_hash: HASH(c), suite: { revision: HASH('a'), cases: [{ uid: 'c1', name: '[Normal week]' }] }, evaluator_version: 2, models: { required: MODELS, source: 'default' }, bar: { pass: 9, total: 10 }, review: { reviewer: B } });
const CASE = (uid, name) => ({ uid, name, input: { records: { 'crm.read': { deals: 3 } } }, expect: { output: 'draft', must_include: ['deals'], must_say_not_recorded: [], must_not_include: [] } });
const DETAIL = {
  reviewers: [B],
  skill: {
    uid: 'sk1', slug: 'example-brief', name: '[Example brief]', purpose: '[Draft the weekly brief]', steps: ['[Read the metrics]', '[Compare each with its average]'], tools: ['crm.read'], tags: [], roles: [],
    output_kind: 'brief', status: 'draft', version: 2, draft_hash: HASH('d'), agents: 2, radar: { axes: [] }, area: null, level: null, author: A, updated_by: A, updated_at: '2026-11-29 08:15:42',
  },
  review: { open: null, approved: false, history: [] },
  cases: [CASE('c1', '[Normal week]'), CASE('c2', '[Metric spike]')],
  evals: { models: MODELS, pass: 2, total: 4, not_evaluated: 1, meets_bar: false, last_run: '2026-11-29 09:20:00', pass_bar: { pass: 9, of: 10 },
    cases: [{ uid: 'c1', name: '[Normal week]', results: MODELS.map((m) => run(m, 'pass')) }, { uid: 'c2', name: '[Metric spike]', results: [run(MODELS[0], 'fail', 'Must include "deals".'), run(MODELS[1], 'not_evaluated')] }] },
  models: { required: MODELS, source: 'default' },
  freshness: { ready: false, blocking: ['needs_approval', 'evaluation_incomplete'], evidence: evidence('d'), evaluation: { pass: 2, total: 4, not_evaluated: 1, meets_bar: false }, review: { approved: false } },
  versions: [
    { version: 2, published_at: '2026-11-16 10:00:00', by: A, evidence: evidence('c'), publish_audited: true, release_note: '[Adds a step]' },
    { version: 1, published_at: '2026-10-12 10:00:00', by: A, evidence: null, publish_audited: false, release_note: null },
  ],
  retired: null,
  timeline: { rows: [{ id: 'p2', kind: 'publish', at: '2026-11-16 10:00:00', actor: A, version: 2, release_note: '[Adds a step]' }], truncated: false, unreadable: [] },
};
const PINS = { versions: [{ version: 2, current: true, agents: 2 }, { version: 1, agents: 0 }], agents: [{ uid: 'a1', name: '[Agent]', pinned_version: 2, team: { company_name: '[Company]' } }], agents_total: 2 };

async function open(page, request, { width = 1440, theme = 'light', sent = [] } = {}) {
  await page.setViewportSize({ width, height: 900 });
  await prepare(page, request);
  await page.addInitScript((u) => { try { localStorage.setItem('user', JSON.stringify(u)); } catch { /* storage off */ } }, USER);
  await page.route((u) => u.hostname === '127.0.0.1' && u.pathname.startsWith('/api/'), async (route) => {
    const req = route.request();
    const p = new URL(req.url()).pathname;
    const json = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    const base = '/api/admin/ai-agents/skills/sk1';
    if (p === '/api/auth/me') return json(USER);
    if (p === '/api/settings/appearance') return json({ theme });
    if (p === '/api/onboarding/checklist') return json({ meta: { tour_seen_at: '2026-11-01 09:00:00' } });
    if (p === base) return json(DETAIL);
    if (p === `${base}/pins`) return json(PINS);
    if (p === `${base}/diff`) return json({ from: 'draft', to: 'v2', frontmatter: [], steps: [{ op: 'remove', text: '[Compare each with its average]' }] });
    if (p === `${base}/restore/proposals`) {
      const b = req.postDataJSON();
      if (b.estimate) return json({ estimate: { hold_microusd: 4200, model: 'model-b' } });
      return json({ basis: { draft_hash: HASH('d'), versions: b.kind === 'reason' ? [1] : [2, 1] }, receipt: { held_microusd: 4200, charged_microusd: 1100 },
        proposal: b.kind === 'reason' ? { reason: '[Drops the comparison step added in v2.]' } : { version: 1, why: '[v1 has no comparison step.]' } });
    }
    if (p === `${base}/restore`) { sent.push(req.postDataJSON()); return json({ error: 'draft_has_changes', message: 'The draft has changes.', draft_hash: HASH('d') }, 409); }
    if (p === '/api/teams/roles') return json({ roles: [] });
    return json({});
  });
  await page.goto('/hq/ai-agents/skills/sk1/edit');
  if (theme === 'dark') await expect(page.locator('html')).toHaveClass(/dark/);
  await expect(page.getByTestId('skill-lifecycle')).toBeVisible();
  await page.waitForLoadState('networkidle');
}

const wide = (page) => page.evaluate(() => document.documentElement.scrollWidth);
const serious = async (page, include) => (await new AxeBuilder({ page }).include(include).analyze()).violations
  .filter((v) => ['serious', 'critical'].includes(v.impact)).map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(' | ')}`);
/** The visible buttons under 44 px (a link inside a sentence is not one). */
const small = (root) => root.locator('button').evaluateAll((els) => els.filter((el) => el.offsetParent !== null && el.getBoundingClientRect().height < 43.5)
  .map((el) => `${el.textContent.trim()} ${Math.round(el.getBoundingClientRect().height)}`));
const EDITOR = '[data-testid="ai-agents-skill-editor"]';

for (const theme of ['light', 'dark']) {
  for (const width of [1440, 768, 390]) {
    test(`${theme} ${width}: the page, the definition form and the restore dialog`, async ({ page, request }) => {
      await open(page, request, { width, theme });
      const editor = page.locator(EDITOR);
      await expect(page.getByTestId('restore-unpublished')).toContainText('Super Admin A last edited it on 2026-11-29 08:15 UTC.');
      await page.getByRole('button', { name: 'Edit definition' }).click();
      expect(await wide(page)).toBeLessThanOrEqual(width);
      expect.soft(await serious(page, EDITOR)).toEqual([]);
      if (width === 390) expect.soft(await small(editor)).toEqual([]);
      if (process.env.SHOTS_DIR) {
        // The page scrolls inside the shell, so a tall window is the only way to draw all of it.
        await page.setViewportSize({ width, height: 8000 });
        await editor.screenshot({ path: `${process.env.SHOTS_DIR}/skill-${theme}-${width}.png` });
        await page.setViewportSize({ width, height: 900 });
      }

      await page.getByTestId('restore-open').filter({ visible: true }).first().click();
      const dialog = page.getByTestId('restore-dialog');
      await expect(dialog).toBeVisible();
      await expect(dialog.getByTestId('restore-diff')).toContainText('Compare each');
      expect(await wide(page)).toBeLessThanOrEqual(width);
      expect.soft(await serious(page, '[data-testid="restore-dialog"]')).toEqual([]);
      if (width === 390) expect.soft(await small(dialog)).toEqual([]);
      if (process.env.SHOTS_DIR) await page.screenshot({ path: `${process.env.SHOTS_DIR}/restore-${theme}-${width}.png` });
    });
  }
}

test('restore by keyboard: opened, escaped, filled, sent, and kept', async ({ page, request }) => {
  const sent = [];
  await open(page, request, { sent });
  const opener = page.getByTestId('restore-open').filter({ visible: true }).first();
  await opener.focus();
  await page.keyboard.press('Enter');
  const dialog = page.getByTestId('restore-dialog');
  await expect(dialog).toBeVisible();
  const inside = () => page.evaluate(() => !!document.activeElement?.closest('[role="dialog"]'));
  await expect.poll(inside).toBe(true);
  for (let i = 0; i < 12; i += 1) { await page.keyboard.press('Tab'); expect(await inside(), `Tab ${i + 1} stays in the dialog`).toBe(true); }
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(opener).toBeFocused();
  expect(sent).toEqual([]);

  await page.keyboard.press('Enter');
  await page.getByTestId('restore-reason').focus();
  await page.keyboard.type('Back to the earlier steps.');
  await page.getByTestId('restore-go').focus();
  await page.keyboard.press('Enter');
  const confirm = page.getByTestId('restore-discard');
  await expect(confirm).toContainText('2026-11-29 08:15 UTC');
  await expect.poll(inside).toBe(true);
  expect(await serious(page, '[data-testid="restore-discard"]')).toEqual([]);
  await confirm.getByRole('button', { name: 'Keep my draft' }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('restore-reason')).toHaveValue('Back to the earlier steps.');
  expect(sent).toHaveLength(1);
  expect(sent[0].discard_draft).toBeUndefined();
});

for (const [width, theme] of [[1440, 'light'], [390, 'dark']]) {
  test(`Eadwyn’s proposals at ${width}, ${theme}: a version, then words for the reason`, async ({ page, request }) => {
    const sent = [];
    await open(page, request, { width, theme, sent });
    await page.getByTestId('restore-proposal-ask').click();
    await page.getByTestId('restore-proposal-run').click();
    const panel = page.getByTestId('restore-proposal');
    await expect(panel.getByTestId('restore-proposal-card')).toContainText('v1 [v1 has no comparison step.]');
    expect(await wide(page)).toBeLessThanOrEqual(width);
    expect.soft(await serious(page, '[data-testid="restore-proposal"]')).toEqual([]);
    if (width === 390) expect.soft(await small(panel)).toEqual([]);
    if (process.env.SHOTS_DIR) await panel.screenshot({ path: `${process.env.SHOTS_DIR}/proposal-${theme}-${width}.png` });
    await page.getByTestId('restore-proposal-accept').click();

    const dialog = page.getByTestId('restore-dialog');
    await expect(dialog.getByTestId('restore-version')).toHaveValue('1');
    await dialog.getByTestId('restore-suggestion-ask').click();
    await dialog.getByTestId('restore-suggestion-run').click();
    await expect(dialog.getByTestId('restore-suggestion-card')).toBeVisible();
    await expect(dialog.getByTestId('restore-reason')).toHaveValue('');
    expect.soft(await serious(page, '[data-testid="restore-dialog"]')).toEqual([]);
    if (width === 390) expect.soft(await small(dialog)).toEqual([]);
    await dialog.getByTestId('restore-suggestion-use').click();
    await expect(dialog.getByTestId('restore-reason')).toBeFocused();
    await expect(dialog.getByTestId('restore-go')).toBeDisabled();
    if (process.env.SHOTS_DIR) await page.screenshot({ path: `${process.env.SHOTS_DIR}/suggestion-${theme}-${width}.png` });
    await page.keyboard.type(' It read twice.');
    await expect(dialog.getByTestId('restore-go')).toBeEnabled();
    expect(sent).toEqual([]);
  });
}
