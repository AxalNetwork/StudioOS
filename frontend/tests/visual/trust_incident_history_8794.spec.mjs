/** #8794 (D8794-p4, TRU22 to TRU28): the public Trust center's 90-day incident history never widens the page.
 *
 * The retest of 2026-11-28 found the settled document 483 px wide at 390 and 320 once the history arrived. This
 * reads the real page in Chromium, signed out, with `GET /api/public/status` answered by a fixed 90-day history
 * (complete, and partial with records beginning on 31 Oct), and checks the document is exactly the viewport wide
 * at 320, 390 and 768, while reading and after the history arrives; that a phone draws each day as one column of
 * the card and 768 keeps the 3 px marks; and that the keys choose a day and the line names its incident.
 */
import { test, expect } from '@playwright/test';
import { prepare } from './_editor.mjs';

test.setTimeout(90_000);

const DAY = 86400000;
const START = Date.UTC(2026, 8, 1); // Tue 1 Sep 2026; 90 days to Sun 29 Nov 2026
const iso = (i) => new Date(START + i * DAY).toISOString().slice(0, 10);
const at = (d, m) => Math.round((Date.UTC(2026, m - 1, d) - START) / DAY);

function history(partial) {
  const since = partial ? at(31, 10) : 0;
  const paint = { [at(14, 9)]: 'degraded', [at(15, 9)]: 'degraded', [at(8, 10)]: 'down', [at(12, 11)]: 'degraded' };
  return {
    services: [{ name: 'API', status: 'operational', records_since: iso(since), history: Array.from({ length: 90 }, (_, i) => ({ day: iso(i), status: i < since ? 'not_recorded' : (paint[i] || 'no_incident') })) }],
    incidents: [
      { id: 3, title: '[Slow sign-in for some members]', status: 'resolved', severity: 'minor', affected_services: [], created_at: `${iso(at(12, 11))} 09:00:00`, resolved_at: `${iso(at(12, 11))} 11:00:00`, updates: [] },
      { id: 2, title: '[Data room downloads unavailable]', status: 'resolved', severity: 'critical', affected_services: [], created_at: `${iso(at(8, 10))} 07:00:00`, resolved_at: `${iso(at(8, 10))} 09:30:00`, updates: [] },
      { id: 1, title: '[Delayed email notifications]', status: 'resolved', severity: 'minor', affected_services: [], created_at: `${iso(at(14, 9))} 22:00:00`, resolved_at: `${iso(at(15, 9))} 06:00:00`, updates: [] },
    ],
  };
}

async function open(page, request, width, partial, { hold = false } = {}) {
  await prepare(page, request);
  await page.addInitScript(() => { localStorage.removeItem('token'); localStorage.removeItem('user'); });
  let release;
  const held = new Promise((r) => { release = r; });
  await page.route('**/api/public/status', async (route) => {
    if (hold) await held;
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(history(partial)) });
  });
  await page.setViewportSize({ width, height: 900 });
  await page.goto('/trust');
  return release;
}

const pageWidth = (page) => page.evaluate(() => Math.max(document.documentElement.scrollWidth, document.body.scrollWidth));

for (const width of [320, 390, 768]) {
  for (const partial of [false, true]) {
    test(`the document stays ${width} px wide with ${partial ? 'partial' : 'complete'} history, while reading and after`, async ({ page, request }) => {
      const release = await open(page, request, width, partial, { hold: true });
      await expect(page.getByTestId('trust-status-reading')).toBeVisible();
      expect(await pageWidth(page), 'while reading').toBe(width);
      release();
      const strip = page.getByTestId('trust-status-cells');
      await expect(strip).toBeVisible();
      expect(await pageWidth(page), 'after the history arrives').toBe(width);
      // The strip ends inside its card at every width.
      const [s, card] = await Promise.all([strip.boundingBox(), page.getByTestId('trust-status-strip').boundingBox()]);
      expect(s.x + s.width).toBeLessThanOrEqual(card.x + card.width);
      const marks = await strip.locator('[data-day]').evaluateAll((xs) => xs.map((x) => x.getBoundingClientRect().width));
      expect(marks.length).toBe(90);
      if (width < 640) {
        // One equal column per day: about 2.6 px at 390 and 1.8 px at 320; an unrecorded day is a 1 px line.
        const good = await strip.locator('[data-day="no_incident"]').first().evaluate((x) => x.getBoundingClientRect().width);
        expect(good).toBeLessThan(3);
        expect(good).toBeGreaterThan(1.2);
      } else {
        expect(Math.min(...marks)).toBeCloseTo(3, 1);
      }
    });
  }
}

test('a day is chosen by keyboard and the line names the incident on its second day', async ({ page, request }) => {
  await open(page, request, 390, false);
  const strip = page.getByTestId('trust-status-cells');
  await expect(strip).toBeVisible();
  await strip.focus();
  await page.keyboard.press('Home');
  for (let i = 0; i < at(15, 9); i += 1) await page.keyboard.press('ArrowRight');
  await expect(page.getByTestId('trust-status-day')).toContainText('Tue 15 Sep 2026');
  await expect(page.getByTestId('trust-status-day')).toContainText('[Delayed email notifications] · began 14 Sep 2026');
  await expect(strip).toHaveAttribute('aria-valuetext', '15 Sep 2026: Incident reported');
  const next = page.getByRole('button', { name: 'Next day' });
  const box = await next.boundingBox();
  expect(box.width).toBeGreaterThanOrEqual(44);
  expect(await pageWidth(page)).toBe(390);
});
