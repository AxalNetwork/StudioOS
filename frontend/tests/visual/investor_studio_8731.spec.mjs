/**
 * D8731 (#8731) — Investor Studio's Funds and Usage & quota cards in a real
 * browser, at a desk (1440 × 900) and on a phone (390 × 844): each card is
 * followed to the page it names, and Back returns to Studio (canvas SIV-4 to
 * SIV-7 and SIV-9).
 *
 * Three made-up accounts: an LP only (Professional, one linked commitment), a
 * GP only (Institutional, no commitment as an LP) and one that is both. Then an
 * investor with no commitment at all, and one whose sources cannot be read.
 * What it holds:
 *   · the Funds card opens Axal VC Fund at the section its label names, with
 *     focus on that heading, and never Run my fund (`/funds`);
 *   · Usage & quota opens Pricing with the Investor tab selected;
 *   · one Back (the browser's, or "‹ Studio" on a phone) returns to Studio
 *     with the same card and action drawn;
 *   · an unreadable commitment has no link and is never "no commitment", on
 *     the card or at the destination; unreadable quotas are never 0 used.
 *
 * KNOWN DEFECT, so a green run is not all of the canvas. After Back, SIV-4 step 4
 * asks for the Funds card in view, and SIV-9 (phone) for the card that was left;
 * Studio comes back at its top with the card below the fold.
 * `components/ScrollToTop.jsx` scrolls there on every path change, and without it
 * the page still opens at its top, because the cards are drawn after Back.
 * Each "known defect" case is expected to fail at its last line only, so the run
 * turns red once the page is fixed; then delete `test.fail(...)` and this note.
 *
 * Every read is answered here; the page is the built SPA that `server.ts`
 * serves. Every name and figure is made up. No screenshot is taken or compared.
 * Each case signs in on its own page and depends on no other.
 */
import { test, expect } from '@playwright/test';
import { prepare } from './_editor.mjs';

test.setTimeout(120_000);

const DESK = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };
const WORKSPACE = '/spinout-lab/investor-workspace';
const FUND_NAME = '[Example Fund I]';

const investor = (id, name, tier) => ({
  id, role: 'investor', name, email: `investor${id}@example.test`, email_verified: true, is_active: true, kyc_status: 'approved',
  investor_tier: tier, investor_subscription_status: tier === 'free' ? 'free' : 'active',
});
const HOLDING = {
  id: 11, fund_id: 1, fund_name: FUND_NAME, status: 'active', commitment_amount: 250000, invested_amount: 0,
  lpa_signed: 1, lpa_signed_at: '2026-02-03 09:00:00', commitment_date: '2026-02-03',
};
const portal = (holdings) => ({
  ok: true, lp_holdings: holdings, unlinked_commitment: false,
  capital_calls: [], capital_calls_recorded: true, bank_reversals_recorded: true,
  distributions: [], distributions_truncated: false, distributions_recorded: true,
  performance: holdings.map((h) => ({ lp_id: h.id, fund_id: h.fund_id, commitment_amount: h.commitment_amount, invested_amount: h.invested_amount, tvpi: null, dpi: null, lpa_signed: true, lpa_signed_at: h.lpa_signed_at, commitment_date: h.commitment_date })),
});
const quota = (tier, introCap, roomCap) => ({
  billing: { tier, status: 'active', quotas: { intros_used: 4, intros_per_quarter: introCap, dealroom_used: 2, dealroom_max: roomCap } },
  intros: { tier, used: 4, cap: introCap, quarter: '2026-Q4' },
});

/** The investor's default layout (`services/studioModules.ts` STUDIO_DEFAULTS), so both cards sit where a member sees them. */
const LAYOUT = [['needs_you', 'full'], ['fund_commitment', 'full'], ['returns', '1/2'], ['thesis_fit', '1/2'], ['arrivals', '1/2'], ['upcoming_events', '1/2'], ['usage_quota', '1/2'], ['deal_lifecycle', '1/2']]
  .map(([key, size]) => ({ key, size }));
const TITLES = { needs_you: 'Needs you', fund_commitment: 'Funds', returns: 'Returns', thesis_fit: 'Thesis fit on live deals', arrivals: 'Arrivals', upcoming_events: 'Upcoming events', usage_quota: 'Usage & quota', deal_lifecycle: 'Deal lifecycle' };
const MODULES = LAYOUT.map(({ key, size }) => ({ key, title: TITLES[key], group: 'investor', purpose: '', href: null, default_size: size, plan: null }));

// The accounts, one investor each; the quota follows the plan.
const LP = { user: investor(71, '[Lena Sato]', 'professional'), portal: portal([HOLDING]), quota: quota('professional', 25, 5) };
const GP = { user: investor(72, '[Omar Reyes]', 'institutional'), portal: portal([]), quota: quota('institutional', 100, 40) };
const DUAL = { user: investor(73, '[Ana Prado]', 'institutional'), portal: portal([HOLDING]), quota: quota('institutional', 100, 40) };
const NONE = { user: investor(74, '[Kai Lund]', 'free'), portal: portal([]), quota: quota('free', 10, 3) };

/** The page's record reads come in one request, one line per source (#11055); Try again asks the source's own route. */
const SOURCES = {
  portfolio: '/api/positions/analytics', events: '/api/calendar/events', fund: '/api/funds/lp-portal', notices: '/api/fund-notices/mine',
  trust: '/api/trust/me', booklet: '/api/fund-booklets/mine', inbox: '/api/notifications/unread-count', updates: '/api/portfolio-updates/latest', deals: '/api/deals/flow',
};

/**
 * Signs in as `account`, answers every read, and opens Studio. `down` holds
 * the paths that answer 503; a case empties it to bring the source back.
 */
async function openStudio(page, request, viewport, account, down = new Set()) {
  await page.setViewportSize(viewport);
  await prepare(page, request);
  await page.addInitScript((u) => { try { localStorage.setItem('user', JSON.stringify(u)); } catch { /* storage off */ } }, account.user);
  const answers = {
    '/api/auth/me': account.user,
    '/api/settings/appearance': { theme: 'light' },
    '/api/onboarding/progress': { flow: 'investor', completed_at: '2026-10-01 09:00:00' },
    // The first-login tour has been seen, so it does not make the page inert.
    '/api/onboarding/checklist': { meta: { tour_seen_at: '2026-10-01 09:00:00' } },
    '/api/dashboard': { user: account.user, role_view: 'investor' },
    '/api/studio/layout': { layout: LAYOUT, source: 'default', revision: null, dropped: [] },
    '/api/studio/modules': { modules: MODULES, groups: [{ key: 'investor', label: 'Investor' }] },
    '/api/funds/lp-portal': account.portal,
    '/api/billing/investor/status': account.quota.billing,
    '/api/introductions/quota': account.quota.intros,
  };
  await page.route((u) => u.hostname === '127.0.0.1' && u.pathname.startsWith('/api/'), async (route) => {
    const p = new URL(route.request().url()).pathname;
    const json = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    const answer = (path) => (down.has(path) ? { status: 503, body: { detail: 'down' } } : { status: 200, body: answers[path] ?? {} });
    if (p === '/api/investor-studio/sources') {
      const lines = Object.entries(SOURCES).map(([source, path]) => `${JSON.stringify({ source, ...answer(path) })}\n`);
      return route.fulfill({ contentType: 'application/x-ndjson', body: lines.join('') });
    }
    const { status, body } = answer(p);
    return json(body, status);
  });
  await page.goto('/studio');
  await expect(page.getByTestId('investor-studio-home')).toBeVisible();
  await expect(page.getByTestId('product-tour')).toHaveCount(0);
}

const GP_LINE = 'A fund you run is under Fund.';
const wide = (page) => page.evaluate(() => document.documentElement.scrollWidth);
const tile = (page, key) => page.getByTestId(`studio-tile-${key}`);
const action = (page, key) => page.getByTestId(`studio-tile-open-${key}`);

/** What each card's action promises, and what the page it opens must show. */
const OPENS = {
  terms: { card: 'fund_commitment', label: 'See Axal VC Fund terms ›', url: `${WORKSPACE}#fund`, section: 'Fund and terms' },
  commitment: { card: 'fund_commitment', label: 'Open My commitment ›', url: `${WORKSPACE}#my-commitment`, section: 'My commitment' },
  plans: { card: 'usage_quota', label: 'Compare investor plans ›', url: '/pricing?for=investor' },
};
/** The router's place in the session history: a step back lowers it, a fresh visit to /studio raises it. */
const place = (page) => page.evaluate(() => window.history.state?.idx ?? null);
const pathOf = (page) => { const u = new URL(page.url()); return u.pathname + u.search + u.hash; };

/** Presses a card's one action and checks the page it opens. */
async function follow(page, viewport, to) {
  const link = action(page, to.card);
  await expect(link).toHaveText(to.label);
  await expect(tile(page, to.card).getByRole('link'), 'the card has one action').toHaveCount(1);
  await link.click();
  await expect.poll(() => pathOf(page)).toBe(to.url);
  if (to.section) {
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Axal VC Fund');
    const heading = page.getByRole('heading', { level: 2, name: to.section, exact: true });
    await expect(heading).toBeFocused();
    await expect(heading).toBeInViewport();
  } else {
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Pricing');
    await expect(page.getByTestId('pricing-tab-investor')).toHaveAttribute('aria-selected', 'true');
  }
  await expect(page.getByTestId('link-back-studio')).toHaveCount(viewport === PHONE ? 1 : 0);
  expect(await wide(page)).toBeLessThanOrEqual(viewport.width);
}

/** One step back, by the browser or by the phone's "‹ Studio", to the same card with the same action. */
async function back(page, to, way) {
  const at = await place(page);
  expect(at, 'the card added one step to the history').toBeGreaterThan(0);
  if (way === 'link') await page.getByTestId('link-back-studio').click();
  else await page.goBack();
  await expect.poll(() => pathOf(page)).toBe('/studio');
  expect(await place(page), 'Back is a step back, not a new visit').toBe(at - 1);
  await expect(page.getByTestId('investor-studio-home')).toBeVisible();
  await expect(action(page, to.card)).toHaveText(to.label);
}

for (const [name, viewport] of [['desk', DESK], ['phone', PHONE]]) {
  const ways = name === 'phone' ? ['browser', 'link'] : ['browser'];

  test.describe(`at ${name} width`, () => {
    for (const { title, account, funds, holds, gpLine, plan } of [
      { title: 'LP only', account: LP, funds: OPENS.commitment, holds: true, gpLine: false, plan: ['professional', '4 / 25', '2 / 5'] },
      { title: 'GP only', account: GP, funds: OPENS.terms, holds: false, gpLine: true, plan: ['institutional', '4 / 100', '2 / 40'] },
      { title: 'LP and GP', account: DUAL, funds: OPENS.commitment, holds: true, gpLine: true, plan: ['institutional', '4 / 100', '2 / 40'] },
      { title: 'no commitments', account: NONE, funds: OPENS.terms, holds: false, gpLine: true, plan: ['free', '4 / 10', '2 / 3'] },
    ]) {
      test(`${title}: each card opens the page it names, and Back returns to it`, async ({ page, request }) => {
        await openStudio(page, request, viewport, account);
        const card = tile(page, 'fund_commitment');
        await expect(card).toContainText(holds ? FUND_NAME : 'You hold no fund commitment on Axal.');
        if (holds) await expect(card).toContainText('$250,000');
        await expect(card.getByText(GP_LINE)).toHaveCount(gpLine ? 1 : 0);
        for (const figure of plan) await expect(tile(page, 'usage_quota')).toContainText(figure, { ignoreCase: true });
        expect(await wide(page)).toBeLessThanOrEqual(viewport.width);

        for (const way of ways) {
          await follow(page, viewport, funds);
          if (holds) await expect(page.getByTestId('commitment-fund-1')).toContainText(FUND_NAME);
          else await expect(page.getByTestId('status-commitment-unreadable')).toHaveCount(0);
          await back(page, funds, way);
          await follow(page, viewport, OPENS.plans);
          await back(page, OPENS.plans, way);
        }
      });
    }

    for (const [card, to] of name === 'phone' ? [['Funds', OPENS.commitment], ['Usage & quota', OPENS.plans]] : [['Funds', OPENS.commitment]]) {
      test(`known defect: Back does not bring the ${card} card back into view`, async ({ page, request }) => {
        await openStudio(page, request, viewport, LP);
        await follow(page, viewport, to);
        await back(page, to, ways.at(-1));
        // Everything above must pass; only the line below is expected to fail.
        test.fail(true, '#8731: after Back, Studio is at its top and the card is below the fold');
        await expect(tile(page, to.card)).toBeInViewport({ timeout: 5_000 });
      });
    }

    test('an unreadable commitment has no link and is never "no commitment", on the card or where it leads', async ({ page, request }) => {
      const down = new Set(['/api/funds/lp-portal']);
      await openStudio(page, request, viewport, LP, down);
      const card = tile(page, 'fund_commitment');
      await expect(card).toContainText('Funds could not be read');
      await expect(card).toContainText('Not a claim that you hold no commitment.');
      await expect(card).not.toContainText(/You hold no fund commitment|\$0/);
      await expect(card.getByRole('link')).toHaveCount(0);
      // The other card reads its own sources, so it still opens its page.
      await follow(page, viewport, OPENS.plans);
      await back(page, OPENS.plans, 'browser');

      // The source answers again, then fails while the member is on the way to it.
      await expect(card).toContainText('Funds could not be read');
      down.clear();
      await card.getByRole('button', { name: 'Try again' }).click();
      await expect(card).toContainText(FUND_NAME);
      down.add('/api/funds/lp-portal');
      await follow(page, viewport, OPENS.commitment);
      const position = page.getByTestId('section-my-commitment');
      await expect(position.getByTestId('status-commitment-unreadable')).toContainText('This is not a claim that you hold no commitment.');
      await expect(position.getByTestId('status-no-commitment')).toHaveCount(0);
      down.clear();
      await back(page, OPENS.commitment, ways.at(-1));
      await expect(card).toContainText(FUND_NAME);
    });

    test('unreadable quotas are never 0 used; the plans link still works, and Try again reads them', async ({ page, request }) => {
      const down = new Set(['/api/billing/investor/status', '/api/introductions/quota']);
      await openStudio(page, request, viewport, LP, down);
      const card = tile(page, 'usage_quota');
      await expect(card).toContainText('Usage & quota could not be read');
      await expect(card).not.toContainText(/\d+ \/ \d+/);
      await follow(page, viewport, OPENS.plans);
      await back(page, OPENS.plans, ways.at(-1));
      await expect(card).toContainText('Usage & quota could not be read');
      down.clear();
      await card.getByRole('button', { name: 'Try again' }).click();
      await expect(card).toContainText('4 / 25');
      await expect(card).toContainText('2 / 5');
    });
  });
}
