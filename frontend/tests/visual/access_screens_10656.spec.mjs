/** D10656 part 4 (#10656): Billing's access, held tokens and charge screens, at desktop, 390 and dark, from the built page. */
import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { prepare } from './_editor.mjs';

const SHOTS = process.env.ACCESS_SHOTS;
const AS_OF = '2026-12-18T12:00:00.000Z';
const lens = { tool: 'founder_lens', allowed: true, as_of: AS_OF, not_recorded: [{ kind: 'licence', reason: 'Not recorded' }], policy: { version: null, effective_from: null, reason: 'Not recorded' }, sources: [
  { kind: 'investor_plan', value: 'plus', status: 'partner_grant', effective_from: null, effective_from_reason: 'Not recorded', effective_to: '2027-06-01T12:00:00.000Z', effective_to_meaning: 'ends', effective_to_reason: null, past_date: false, payer: 'another_party', payer_reason: null },
  { kind: 'founder_plan', value: 'growth', status: 'active', effective_from: null, effective_from_reason: 'Not recorded', effective_to: '2026-12-10T12:00:00.000Z', effective_to_meaning: 'period_ends', effective_to_reason: null, past_date: true, payer: 'you', payer_reason: null }] };
const hold = { uid: 'h1', started_at: '2026-12-16T14:02:00.000Z', settled_at: null, surface: 'ai', operation: 'ai.synthetic', reserved_microusd: 1000000, consumed_microusd: 0, released_microusd: 0, unconfirmed_microusd: 1000000, unconfirmed_reason: 'running' };
const holds = { month: '2026-12', holds: [hold], holds_total: 1, truncated: false, totals: { reserved_microusd: 3000000, consumed_microusd: 1200000, released_microusd: 800000, unconfirmed_microusd: 1000000 }, reconciles: true, as_of: AS_OF };
const charge = { order_ref: 'MRD-1', status: 'paid', payer: 'you', currency: 'eur', amounts: { charged_cents: 5000, refunded_cents: 2000, lost_dispute_cents: 0, open_dispute_cents: 0, net_cents: 3000, net_reason: null }, invoice: { number: 'INV-1', reason: null, matches_charge: true },
  refunds: [], disputes: [], licences: [], other_payment: { seen: false, reason: null }, not_recorded: [], as_of: AS_OF, timeline: [{ at: '2026-11-14T10:12:00.000Z', kind: 'ordered' }, { at: '2026-11-14T10:13:00.000Z', kind: 'paid', amount_cents: 5000 }, { at: '2026-12-09T11:05:00.000Z', kind: 'refund_recorded', amount_cents: 2000 }] };

for (const [mode, width, dark] of [['desktop', 1440, false], ['phone', 390, false], ['dark', 1440, true], ['phone dark', 390, true]]) test(`access and billing explanations, ${mode}`, async ({ page, request }) => {
  const m = await prepare(page, request, { as: 'security' });
  const user = { ...m.security.user, role: 'founder', is_superadmin: false, kyc_status: 'approved' };
  await page.addInitScript((u) => { localStorage.setItem('user', JSON.stringify(u)); localStorage.setItem('viewMode', 'founder'); }, user);
  await page.emulateMedia({ colorScheme: dark ? 'dark' : 'light', reducedMotion: 'reduce' });
  await page.setViewportSize({ width, height: width === 390 ? 844 : 1000 });
  let down = false;
  await page.route('**/api/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/auth/me') return route.fulfill({ json: user });
    if (path === '/api/onboarding/progress') return route.fulfill({ json: { flow: 'founder', completed_at: '2026-10-01' } });
    if (path === '/api/settings/appearance') return route.fulfill({ json: { theme: dark ? 'dark' : 'light' } });
    if (path.startsWith('/api/access-explanation/') && down) return route.fulfill({ status: 503, json: { error: 'unreadable' } });
    if (path === '/api/access-explanation/founder-lens') return route.fulfill({ json: lens });
    if (path === '/api/access-explanation/ai-holds') return route.fulfill({ json: holds });
    if (path === '/api/access-explanation/charges/MRD-1') return route.fulfill({ json: charge });
    if (path === '/api/access-explanation/support-requests') return route.fulfill({ status: 201, json: { reference: 'SR-8K2Q-41TZ', about: 'Synthetic course, ordered 2026-11-14', asked_at: AS_OF, ticket_id: 9, already_sent: false } });
    if (path === '/api/orders/mine') return route.fulfill({ json: { orders: [{ order_ref: 'MRD-1', status: 'paid', total: 5000, currency: 'eur', created_at: '2026-11-14T10:12:00Z', items: [{ name: 'Synthetic course' }] }] } });
    return route.fulfill({ json: { items: [] } });
  });
  await page.goto('/account/billing');
  const t = (id) => page.getByTestId(id);
  const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);
  const clean = async (at) => expect((await new AxeBuilder({ page }).include(at).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze()).violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)).toEqual([]);
  const shot = async (loc, name) => { if (SHOTS) await loc.screenshot({ path: `${SHOTS}/${mode.replace(' ', '-')}-${name}.png` }); };

  await expect(t('access-headline')).toContainText('2 sources give you the founder lens');
  await expect(t('access-source-investor_plan')).toContainText('Another party · details hidden');
  await expect(t('access-source-founder_plan')).toContainText('Past its date, still active');
  await expect(t('held-unconfirmed')).toContainText('$1.00');
  expect(await fits()).toBe(true);
  for (const card of ['card-access', 'card-held-tokens', 'card-orders']) { await clean(`[data-testid="${card}"]`); await shot(t(card), card); }

  const open = t('button-charge-MRD-1');
  if (width === 390) for (const el of [open, t('access-refresh')]) expect((await el.boundingBox()).height).toBeGreaterThanOrEqual(44);
  await open.click();
  await expect(t('charge-net')).toContainText('€30.00'); await expect(t('charge-invoice')).toContainText('Matches invoice INV-1');
  expect(await fits()).toBe(true); await clean('[data-testid="charge-sheet"]'); await shot(page, 'charge');
  await t('charge-ask').click(); await expect(t('support-form')).toBeVisible();
  if (width === 390) for (const id of ['support-send', 'support-cancel']) expect((await t(id).boundingBox()).height).toBeGreaterThanOrEqual(44);
  await t('support-refund_or_credit').check(); expect(await fits()).toBe(true); await clean('[data-testid="charge-sheet"]'); await shot(page, 'ask');
  await t('support-send').click(); await expect(page.getByRole('heading', { name: 'Request sent' })).toBeFocused();
  await expect(t('support-reference')).toHaveText('SR-8K2Q-41TZ'); await clean('[data-testid="charge-sheet"]'); await shot(page, 'sent');
  await t('support-done').click(); await expect(t('charge-ask')).toBeFocused();
  await page.keyboard.press('Escape'); await expect(t('charge-sheet')).toHaveCount(0); await expect(open).toBeFocused();

  down = true; await t('access-refresh').click();
  await expect(t('card-access')).toContainText('not a claim that you have no access');
});
