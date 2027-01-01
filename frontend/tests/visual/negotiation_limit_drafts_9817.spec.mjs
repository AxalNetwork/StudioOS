/** #9817 part 3 — Draft limits with Eadwyn, from the Lane limits sheet to the board and back, with synthetic replies. */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { CONSENT_VERSION } from '../../src/lib/cookieConsent.js';

const observed = '2026-12-05T14:30:00Z';
const user = { id: 98172, partner_id: 98172, email: 'partner@example.test', name: 'Synthetic Partner', role: 'partner', is_active: true, kyc_status: 'approved' };
const board = '/api/partner/pipeline/negotiations';
const drafts = '/api/partner/pipeline/limit-drafts';
const evidence = process.env.NEGOTIATION_LIMITS_EVIDENCE_DIR;
if (evidence) mkdirSync(evidence, { recursive: true });
const proposal = {
  uid: 'limits-1', status: 'proposed', rail_option: 'propose:lane-limits', kind: 'proposal', created_at: observed,
  payload: { proposal: 'lane_limits', lanes: {
    scoping: { from: null, suggested_limit: null, reason: 'None is open, so there is nothing to suggest from.' },
    terms: { from: 1, suggested_limit: 2, reason: '2 are open against a limit of 1, and 1 had no recorded move for 7 days or more.' },
    legal: { from: 1, suggested_limit: 1, reason: '1 is open.' },
    ready_to_sign: { from: 0, suggested_limit: 3, reason: 'None is open.' },
  } },
};

async function openBoard(page, { theme = 'light', width = 1440, empty = false, waiting = null, answers = {}, refuseSave = false } = {}) {
  const seen = { limits: [], runs: [], quotes: 0, decided: [] };
  const limits = { scoping: null, terms: 1, legal: 1, ready_to_sign: 0 };
  const row = (id, founder, stage, days) => ({ quote_id: id, quote_uid: `neg-${id}`, founder_name: founder, price: 7300, need_category: 'Retainer', negotiation: { stage, ball: 'us', open: true, open_question: 'Scope', days_stalled: days }, terms: [] });
  const rows = empty ? [] : [row(1, 'Paper Birch', 'terms', 9), row(2, 'Alder Studio', 'terms', 2), row(3, 'Maple Works', 'legal', 8)];
  await page.setViewportSize({ width, height: width === 390 ? 844 : 1080 });
  await page.clock.setFixedTime(new Date(observed));
  await page.addInitScript(({ who, color, version }) => {
    localStorage.setItem('token', 'synthetic-limit-drafts');
    localStorage.setItem('user', JSON.stringify(who));
    localStorage.setItem('viewMode', 'partner');
    localStorage.setItem('axal_appearance_v1', JSON.stringify({ theme: color }));
    localStorage.setItem('axal_cookie_consent_v1', JSON.stringify({ version, decided: true, categories: { essential: true } }));
  }, { who: user, color: theme, version: CONSENT_VERSION });
  await page.route((url) => url.hostname !== '127.0.0.1', (route) => route.abort('blockedbyclient'));
  await page.route('**/api/**', async (route) => {
    const request = route.request();
    const { pathname } = new URL(request.url());
    const send = (json, status = 200) => route.fulfill({ json, status });
    if (pathname === '/api/auth/me' || pathname === '/api/me') return send(user);
    if (pathname === '/api/settings/appearance') return send({ theme });
    if (pathname === '/api/onboarding/progress') return send({ completed_at: observed });
    if (pathname === board) return send({ items: rows, wip_limits: limits, wip_limit_changes: {}, totals_complete: true, next_cursor: null, live_count: rows.length, live_value_dollars: 0, awaiting_us_count: 0, awaiting_them_count: 0, stalled_count: 0 });
    if (pathname.startsWith(`${board}/wip-limits/`)) {
      const stage = pathname.split('/').pop(); const { limit } = request.postDataJSON();
      seen.limits.push([stage, limit]);
      if (refuseSave) return send({ detail: 'Synthetic permission refusal' }, 403);
      limits[stage] = limit;
      return send({ stage, limit, set_by_name: 'Avery Birch', set_at: observed });
    }
    if (pathname === drafts) return send({ proposal: waiting });
    if (pathname === `${drafts}/quote`) { seen.quotes += 1; return send(...(answers.quote ?? [{ quote: { model: 'Synthetic model', hold_microusd: 4000, confirm_quote: 'seen-1' } }])); }
    if (pathname === `${drafts}/run`) { seen.runs.push(request.postDataJSON()); return send(...(answers.run ?? [{ proposal, cost: { charged_microusd: 900 } }])); }
    if (pathname.startsWith('/api/ai/rail/proposals/') && pathname.endsWith('/decide')) {
      seen.decided.push(request.postDataJSON());
      return answers.decide ? send(...answers.decide) : send({ proposal: { ...proposal, status: 'accepted' } });
    }
    if (pathname === '/api/ai/rail/proposals') return send({ proposals: [] });
    return send({ items: [] });
  });
  await page.goto('/pipeline/negotiations');
  return seen;
}

const sheetOf = (page) => page.getByTestId('negotiation-lane-limits');
const field = (page, name) => sheetOf(page).getByRole('textbox', { name: `Limit for ${name}`, exact: true });
const openSheet = (page) => page.getByTestId('action-negotiations-lane-limits').click();
async function draft(page) {
  await sheetOf(page).getByRole('button', { name: 'Draft limits with Eadwyn' }).click();
  await sheetOf(page).getByRole('button', { name: 'Run', exact: true }).click();
}
async function sound(page, scope, name) {
  const { violations } = await new AxeBuilder({ page }).include(scope).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze();
  expect(violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  if (evidence) await page.screenshot({ path: join(evidence, `${name}.png`), fullPage: true });
}

for (const { width, theme } of [{ width: 1440, theme: 'light' }, { width: 1440, theme: 'dark' }, { width: 390, theme: 'light' }, { width: 390, theme: 'dark' }]) {
  test(`${width} ${theme}: priced, landed on the board, accepted into the sheet, and saved only by the person`, async ({ page }) => {
    const seen = await openBoard(page, { width, theme });
    await openSheet(page);
    const ask = sheetOf(page).getByRole('button', { name: 'Draft limits with Eadwyn' });
    await ask.focus();
    await ask.press('Enter');
    await expect(sheetOf(page).getByTestId('eadwyn-run-confirm')).toContainText('Runs Synthetic model · up to $0.004');
    expect(seen.runs).toEqual([]);
    await sound(page, '[data-testid="negotiation-lane-limits"]', `draft-price-${width}-${theme}`);
    await sheetOf(page).getByRole('button', { name: 'Run', exact: true }).press('Enter');
    const block = page.getByTestId('lane-limit-proposal');
    await expect(block).toBeFocused();
    await expect(sheetOf(page)).toHaveCount(0);
    expect(seen.runs).toEqual([{ confirm_quote: 'seen-1' }]);
    for (const line of ['Scoping · No suggestion', 'Terms · 1 → 2', 'Legal · Keep 1', 'Ready to sign · 0 → 3']) await expect(block).toContainText(line);
    await sound(page, '[data-testid="lane-limit-proposal"]', `draft-board-${width}-${theme}`);
    await block.getByRole('button', { name: 'Accept', exact: true }).click();
    await expect(field(page, 'Terms')).toHaveValue('2');
    await expect(field(page, 'Ready to sign')).toHaveValue('3');
    await expect(field(page, 'Legal')).toHaveValue('1');
    await expect(sheetOf(page)).toContainText('Not saved yet · filled from Eadwyn’s proposal. The limit is still 1.');
    await expect(block).toHaveCount(0);
    expect(seen.decided).toEqual([{ decision: 'accept' }]);
    expect(seen.limits).toEqual([]);
    await sound(page, '[data-testid="negotiation-lane-limits"]', `draft-filled-${width}-${theme}`);
    const terms = sheetOf(page).getByRole('form', { name: 'Change limit for Terms' });
    await terms.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(terms.getByText('Saved', { exact: true })).toBeVisible();
    expect(seen.limits).toEqual([['terms', 2]]);
    // Closed and opened again: the saved lane is saved, and the other still waits for Save.
    await page.keyboard.press('Escape');
    await openSheet(page);
    await expect(terms).not.toContainText('filled from Eadwyn');
    await expect(field(page, 'Ready to sign')).toHaveValue('3');
    await expect(sheetOf(page)).toContainText('The limit is still 0.');
  });
}

test('Edit keeps the person’s numbers, refuses a bad one, and still saves nothing', async ({ page }) => {
  const seen = await openBoard(page, { waiting: proposal });
  const block = page.getByTestId('lane-limit-proposal');
  await block.getByRole('button', { name: 'Edit', exact: true }).click();
  const terms = block.getByRole('textbox', { name: 'Terms' });
  await terms.fill('2.5');
  await block.getByRole('button', { name: 'Use my numbers' }).click();
  await expect(block.getByRole('alert')).toHaveText('Use a whole number, 0 or more, in every lane.');
  await expect(terms).toHaveAttribute('aria-invalid', 'true');
  expect(seen.decided).toEqual([]);
  await terms.fill('6');
  await block.getByRole('button', { name: 'Use my numbers' }).click();
  await expect(field(page, 'Terms')).toHaveValue('6');
  await expect(field(page, 'Ready to sign')).toHaveValue('3');
  expect(seen.decided[0].decision).toBe('edit');
  expect([seen.decided[0].payload.lanes.terms.suggested_limit, seen.decided[0].payload.lanes.legal.suggested_limit]).toEqual([6, 1]);
  expect(seen.limits).toEqual([]);
});

test('Discard removes the suggestion; a refused decision keeps it and says why', async ({ page }) => {
  const answers = { decide: [{ error: 'not_open', message: 'That proposal is not yours, or it has already been decided.' }, 409] };
  const seen = await openBoard(page, { waiting: proposal, answers });
  const block = page.getByTestId('lane-limit-proposal');
  await block.getByRole('button', { name: 'Accept', exact: true }).click();
  await expect(block.getByRole('alert')).toContainText('already been decided');
  await expect(sheetOf(page)).toHaveCount(0);
  await block.getByRole('button', { name: 'Edit', exact: true }).click();
  await block.getByRole('button', { name: 'Use my numbers' }).click();
  await expect(block.getByRole('alert')).toContainText('already been decided');
  await expect(sheetOf(page)).toHaveCount(0);
  delete answers.decide;
  await block.getByRole('button', { name: 'Discard' }).click();
  await expect(block).toHaveCount(0);
  expect(seen.decided.map((d) => d.decision)).toEqual(['accept', 'edit', 'discard']);
  expect(seen.limits).toEqual([]);
});

test('out of tokens, a failed price, a failed run and an unusable answer each say so and leave every limit', async ({ page }) => {
  const answers = { quote: [{ error: 'down' }, 503] };
  const seen = await openBoard(page, { theme: 'dark', answers });
  await openSheet(page);
  await sheetOf(page).getByRole('button', { name: 'Draft limits with Eadwyn' }).click();
  await expect(sheetOf(page)).toContainText('The price could not be read. Nothing ran and nothing was charged.');
  delete answers.quote; answers.run = [{ error: 'model_unavailable', message: 'Off' }, 503];
  await sheetOf(page).getByRole('button', { name: 'Retry' }).click();
  await sheetOf(page).getByRole('button', { name: 'Run', exact: true }).click();
  await expect(sheetOf(page)).toContainText('The run did not finish. Nothing was kept.');
  answers.run = [{ proposal: null, cost: { charged_microusd: 900 } }];
  await sheetOf(page).getByRole('button', { name: 'Retry' }).click();
  await sheetOf(page).getByRole('button', { name: 'Run', exact: true }).click();
  await expect(sheetOf(page)).toContainText('Eadwyn returned nothing usable, so there is no suggestion. No limit changed.');
  await expect(field(page, 'Terms')).toHaveValue('1');
  answers.run = [{ error: 'budget_user_month', message: 'Out of tokens' }, 402];
  await draft(page);
  await expect(sheetOf(page).getByRole('alert')).toContainText('You are out of AI tokens this month.');
  await expect(sheetOf(page).getByRole('link', { name: 'Top up' })).toBeVisible();
  await expect(sheetOf(page)).not.toContainText('nothing usable');
  await sound(page, '[data-testid="negotiation-lane-limits"]', 'draft-no-tokens-1440-dark');
  await expect(page.getByTestId('lane-limit-proposal')).toHaveCount(0);
  expect(seen.limits).toEqual([]);
});

test('with nothing open there is nothing to press', async ({ page }) => {
  const seen = await openBoard(page, { empty: true });
  await openSheet(page);
  const ask = sheetOf(page).getByRole('button', { name: 'Draft limits with Eadwyn · no open negotiation to read' });
  await expect(ask).toHaveAttribute('aria-disabled', 'true');
  await ask.click({ force: true });
  expect(seen.quotes).toBe(0);
});

test('a refused save makes the sheet read-only and takes the draft control away', async ({ page }) => {
  await openBoard(page, { refuseSave: true });
  await openSheet(page);
  await field(page, 'Terms').fill('4');
  await sheetOf(page).getByRole('form', { name: 'Change limit for Terms' }).getByRole('button', { name: 'Save', exact: true }).click();
  await expect(sheetOf(page)).toContainText('Only partner accounts on this firm');
  await expect(sheetOf(page).getByTestId('draft-lane-limits')).toHaveCount(0);
});

test('a suggestion that changes nothing opens no sheet', async ({ page }) => {
  const same = structuredClone(proposal);
  same.payload.lanes.terms.suggested_limit = 1; same.payload.lanes.ready_to_sign.suggested_limit = null;
  await openBoard(page, { waiting: same });
  const block = page.getByTestId('lane-limit-proposal');
  await expect(block.getByRole('button', { name: 'Edit', exact: true })).toHaveCount(0);
  await block.getByRole('button', { name: 'Keep the limits as they are' }).click();
  await expect(block).toHaveCount(0);
  await expect(sheetOf(page)).toHaveCount(0);
});
