/**
 * D7009 part 2 (#7009) — the public Spin-Out Lab journey in a browser, to the #6979 canvas: the Lab page's cohort
 * states (WB-06), the stage strip on /register and /spinout-lab/apply (WB-03, WB-06), the programme card on /events
 * (WB-04), the hub's band on /resources (WS-01), and the contrast, focus and keyboard pass (WB-08). At 1440 and 390;
 * the application page, which is in the app, also in dark. Every cohort read is answered here with a synthetic cohort; no form is sent.
 *
 * Contrast is measured the way the canvas measured it: the text is hidden and the ratio uses the lightest pixel of the
 * drawn background under each line, so the artwork behind the veil counts. No baselines. `SHOTS_7009=<dir>` saves a
 * picture of each page there, for looking at; never commit one.
 */
import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { prepare } from './_editor.mjs';

const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];
const DESK = { width: 1440, height: 900 };
const TABLET = { width: 768, height: 1024 };
const PHONE = { width: 390, height: 844 };
const OPEN = {
  applications_open: true, zone: 'America/New_York', places_unreadable: false,
  cohort: { name: 'March 2031', start_date: '2031-03-01T05:00:00Z', end_date: '2031-03-29T04:00:00Z', close_at: '2031-02-23T04:59:00Z', places: 17 },
};
const BRIEFS = {
  open: OPEN,
  closed: { applications_open: false, zone: 'America/New_York', places_unreadable: false, cohort: { name: null, start_date: null, end_date: null, close_at: null, places: 17 } },
  blank: { ...OPEN, cohort: { ...OPEN.cohort, start_date: null, close_at: null, places: null } },
  unavailable: null,
};
const json = (route, body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });

async function visit(page, request, path, { size = DESK, brief = 'open', member = false, dark = false } = {}) {
  await page.setViewportSize(size);
  await prepare(page, request);
  if (!member) await page.addInitScript(() => { localStorage.removeItem('token'); localStorage.removeItem('user'); });
  if (dark) await page.route('**/api/settings/appearance', (r) => (r.request().method() === 'GET' ? json(r, { theme: 'dark' }) : r.continue()));
  const state = { brief };
  await page.route('**/api/spinout-lab/brief', (r) => (BRIEFS[state.brief] ? json(r, BRIEFS[state.brief]) : json(r, { error: 'down' }, 503)));
  await page.route('**/api/spinout-lab/graduates', (r) => json(r, []));
  await page.route('**/api/spinout-lab/state', (r) => json(r, { admitted: false, applicant: null, application: null, application_window: { year: 2031, month: 3, label: 'March 2031', closes_at: OPEN.cohort.close_at } }));
  await page.route('**/api/spinout-lab/apply/draft', (r) => (r.request().method() === 'GET' ? json(r, { draft: null }) : r.abort()));
  await page.route('**/api/public/events*', (r) => json(r, { events: [], total: 0 }));
  await page.goto(path);
  await page.waitForLoadState('networkidle');
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  return state;
}

async function shot(page, name, options = {}) {
  if (process.env.SHOTS_7009) await page.screenshot({ path: `${process.env.SHOTS_7009}/${name}.png`, ...options });
}

/** Serious and critical axe violations inside `scope`, one line each. */
async function blocking(page, scope) {
  const r = await new AxeBuilder({ page }).withTags(TAGS).include(scope).analyze();
  return r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map((v) => `${v.impact} ${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`);
}
const sideways = (page) => page.evaluate(() => document.documentElement.scrollWidth - innerWidth);

const LAB = '/spinout-lab';
const REGISTER = '/register?lane=founder&product=spinout-lab&next=%2Fspinout-lab%2Fapply%3Ftrack%3Dfit';
const APPLY = '/spinout-lab/apply?track=fit';

test.describe('WB-03 and WB-06: the stage strip', () => {
  for (const [size, name] of [[DESK, 1440], [PHONE, 390]]) {
    test(`/register at ${name}: stage 1, the cohort and the carried starting point, above the form`, async ({ page, request }) => {
      await visit(page, request, REGISTER, { size });
      const strip = page.getByTestId('apply-stage-strip');
      await expect(strip).toBeVisible();
      await expect(page.getByTestId('apply-stage-context')).toHaveText('You are applying to Spin-Out Lab · March 2031 · Starting point: Company formed, still finding customers');
      await expect(page.getByTestId('apply-stages')).toBeVisible({ visible: name === 1440 });
      await expect(page.getByTestId('apply-stage-line')).toBeVisible({ visible: name === 390 });
      if (name === 390) await expect(page.getByTestId('apply-stage-line')).toHaveText('Step 1 of 5 · Create your account');
      else await expect(strip.locator('[aria-current="step"]')).toHaveText('1Create your account');
      const boxes = await Promise.all([strip.boundingBox(), page.getByTestId('register-title').boundingBox()]);
      expect(boxes[0].y + boxes[0].height).toBeLessThan(boxes[1].y);
      await expect(page.locator('h1')).toHaveCount(1);
      await expect(page.getByTestId('register-title')).toHaveText('Apply to Spin-Out Lab: start by creating your account.');
      expect(await sideways(page)).toBeLessThanOrEqual(0);
      expect(await blocking(page, '[data-testid="apply-stage-strip"]')).toEqual([]);
      await shot(page, `register-${name}`);
    });

    for (const dark of [false, true]) {
      test(`/spinout-lab/apply at ${name}${dark ? ' in dark' : ''}: stage 3, and Change by keyboard`, async ({ page, request }) => {
        await visit(page, request, APPLY, { size, member: true, dark });
        const strip = page.getByTestId('apply-stage-strip');
        await expect(strip).toBeVisible();
        if (dark) await expect(page.locator('html')).toHaveClass(/dark/);
        else await expect(page.locator('html')).not.toHaveClass(/dark/);
        await expect(page.getByTestId('apply-stage-point')).toHaveText('Company formed, still finding customers');
        if (name === 1440) await expect(strip.locator('[aria-current="step"]')).toHaveText('3Complete your application');
        else await expect(page.getByTestId('apply-stage-line')).toHaveText('Step 3 of 5 · Complete your application');
        expect(await blocking(page, '[data-testid="apply-stage-strip"]')).toEqual([]);
        await shot(page, `apply-${name}${dark ? '-dark' : ''}`);
        const change = page.getByRole('button', { name: 'Change starting point' });
        if (name === 390) expect((await change.boundingBox()).height).toBeGreaterThanOrEqual(43.9);
        await change.focus();
        await page.keyboard.press('Enter');
        await expect(page.getByRole('radio', { name: /Company formed/ })).toBeChecked();
        await page.keyboard.press('Tab');
        await expect(page.getByRole('radio', { name: /Company formed/ })).toBeFocused();
        await page.keyboard.press('ArrowDown');
        await expect(page.getByTestId('apply-stage-point')).toHaveText('Company running, testing a new product');
        await expect(page.getByTestId('apply-stage-change-list').getByText('Selected', { exact: true })).toHaveCount(1);
        await expect(page.getByTestId('apply-track-line')).toHaveAttribute('aria-pressed', 'true');
        // One ring, on the focused option's card and not again on its radio.
        const rings = await page.getByTestId('apply-stage-change-list').locator('label').nth(2).evaluate((e) => [e, e.querySelector('input')].map((x) => { const s = getComputedStyle(x); return s.outlineStyle === 'none' ? 'none' : `${s.outlineStyle} ${s.outlineWidth}`; }));
        expect(rings).toEqual(['solid 2px', 'none']);
        expect(await blocking(page, '[data-testid="apply-stage-strip"]')).toEqual([]);
        expect(await sideways(page)).toBeLessThanOrEqual(0);
        await shot(page, `apply-${name}${dark ? '-dark' : ''}-change`);
      });
    }
  }

  test('a failed cohort read says Unavailable, and Try again reads it again; a closed one says so', async ({ page, request }) => {
    const state = await visit(page, request, REGISTER, { size: PHONE, brief: 'unavailable' });
    const ctx = page.getByTestId('apply-stage-context');
    await expect(ctx).toContainText('Spin-Out Lab · Unavailable Try again');
    await expect(ctx).not.toContainText('closed');
    await shot(page, 'register-390-unavailable');
    state.brief = 'closed';
    await ctx.getByRole('button', { name: 'Try again' }).click();
    await expect(ctx).toContainText('Applications are closed. The next cohort date is not set yet.');
    await expect(ctx).not.toContainText('Unavailable');
    await shot(page, 'register-390-closed');
  });

  test('signed out, /spinout-lab/apply opens the Lab sign-up and keeps the way back; an ordinary sign-up has no strip', async ({ page, request }) => {
    await visit(page, request, APPLY);
    await expect(page.getByTestId('apply-stage-point')).toHaveText('Company formed, still finding customers');
    const url = new URL(page.url());
    expect(url.pathname + url.search).toBe(REGISTER);
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem('gvpn:next')).path)).toBe(APPLY);
    await page.goto('/register?lane=founder');
    await expect(page.getByTestId('register-title')).toBeVisible();
    await page.waitForLoadState('networkidle');
    await expect(page.getByTestId('apply-stage-strip')).toHaveCount(0);
  });
});

test.describe('WB-04: the programme card', () => {
  for (const path of ['/events']) {
    for (const [size, name] of [[DESK, 1440], [PHONE, 390]]) {
      test(`${path} at ${name}: open, closed, unavailable and blank`, async ({ page, request }) => {
        for (const [brief, says] of [
          ['open', /Applications open\s*Spin-Out Lab · March 2031.*Starts March 1, 2031 · Apply by February 22, 2031 · 17 places/s],
          ['closed', /Applications closed\s*Spin-Out Lab\s*A four-week.*The next cohort date is not set yet\./s],
          ['unavailable', /^\s*Spin-Out Lab\s*A four-week.*Unavailable.*not a statement that applications are closed\..*Try again/s],
          ['blank', /Applications open.*Starts\s*Not recorded · Apply by\s*Not recorded · Places\s*Not recorded/s],
        ]) {
          await visit(page, request, path, { size, brief });
          const card = page.getByTestId('lab-program-card');
          await expect(card).toHaveCount(1);
          await expect(card).toHaveText(says);
          await expect(card.getByRole('link', { name: 'See the programme →' })).toHaveAttribute('href', '/spinout-lab');
          expect((await card.getByRole('link', { name: 'See the programme →' }).boundingBox()).height).toBeGreaterThanOrEqual(43.9);
          expect(await blocking(page, '[data-testid="lab-program-card"]')).toEqual([]);
          expect(await sideways(page)).toBeLessThanOrEqual(0);
          if (brief === 'open') await shot(page, `${path.slice(1)}-${name}`);
          else if (process.env.SHOTS_7009) await card.screenshot({ path: `${process.env.SHOTS_7009}/${path.slice(1)}-${name}-${brief}.png` });
        }
        if (path === '/events') await expect(page.getByText('No events are scheduled right now.', { exact: true })).toBeVisible();
      });
    }
  }
});

// D7011: the hub draws the cohort in its own band (WS-01), so the owner's pick of 2026-12-25 keeps the card to /events.
test.describe('WS-01: the hub\'s cohort band', () => {
  for (const [size, name] of [[DESK, 1440], [PHONE, 390]]) {
    test(`/resources at ${name}: open, closed, unavailable and blank`, async ({ page, request }) => {
      for (const [brief, says] of [
        ['open', /applications open\s*The March 2031 cohort.*Starts March 1, 2031 · applications close February 22, 2031 · 17 places/s],
        ['closed', /Spin-Out Lab.*Applications are closed\. The next cohort date is not set yet\./s],
        ['unavailable', /Spin-Out Lab.*Unavailable.*not a statement that applications are closed\..*Try again/s],
        ['blank', /applications open.*Starts\s*Not recorded · applications close\s*Not recorded · places\s*Not recorded/s],
      ]) {
        await visit(page, request, '/resources', { size, brief });
        const isOpen = brief === 'open' || brief === 'blank';
        const band = page.getByTestId('lab-program-card');
        await expect(page.locator('.ax-nl-hub')).toContainText(says);
        await expect(band).toHaveCount(isOpen ? 1 : 0);
        if (isOpen) {
          const apply = band.getByRole('link', { name: 'Apply to the cohort →' });
          await expect(apply).toHaveAttribute('href', '/spinout-lab/apply');
          expect((await apply.boundingBox()).height).toBeGreaterThanOrEqual(43.9);
        }
        expect(await blocking(page, '.ax-nl-hub')).toEqual([]);
        expect(await sideways(page)).toBeLessThanOrEqual(0);
        await shot(page, `resources-${name}-${brief}`);
      }
    });
  }
});

/** WCAG contrast of each line of `selector`'s text against the lightest background pixel drawn under it. */
async function contrastOf(page, selector) {
  const target = page.locator(selector).first();
  await target.scrollIntoViewIfNeeded();
  const m = await target.evaluate((el) => {
    const range = document.createRange(); range.selectNodeContents(el);
    const rects = [...range.getClientRects()].filter((r) => r.width > 1 && r.height > 1).map((r) => ({ x: r.x, y: r.y, width: r.width, height: r.height }));
    return { rects, color: getComputedStyle(el).color };
  });
  // A state chip's glyph and border are marks, not the background its words sit on.
  const hide = await page.addStyleTag({ content: '.psl * { color: transparent !important; } .psl [data-platform-state] { border-color: transparent !important; } .psl [data-platform-state] svg { visibility: hidden; }' });
  const png = (await page.screenshot()).toString('base64');
  await hide.evaluate((n) => n.remove());
  return page.evaluate(async ({ png: b64, m: { rects, color } }) => {
    const img = new Image(); img.src = `data:image/png;base64,${b64}`; await img.decode();
    const cv = new OffscreenCanvas(img.width, img.height); const cx = cv.getContext('2d'); cx.drawImage(img, 0, 0);
    const [r, g, b, a = 1] = color.match(/[\d.]+/g).map(Number);
    const lum = (c) => { const v = c.map((x) => x / 255).map((x) => (x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4)); return 0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2]; };
    let worst = Infinity;
    for (const q of rects) {
      const x = Math.max(0, Math.floor(q.x)); const y = Math.max(0, Math.floor(q.y));
      const w = Math.min(img.width - x, Math.ceil(q.width)); const hh = Math.min(img.height - y, Math.ceil(q.height));
      if (w < 1 || hh < 1) throw new Error('a line is outside the picture');
      const d = cx.getImageData(x, y, w, hh).data;
      for (let i = 0; i < d.length; i += 4) {
        const bg = [d[i], d[i + 1], d[i + 2]];
        const fg = [r, g, b].map((v, k) => v * a + bg[k] * (1 - a));
        const [hi, lo] = [lum(fg), lum(bg)].sort((p, q2) => q2 - p);
        worst = Math.min(worst, (hi + 0.05) / (lo + 0.05));
      }
    }
    return Math.round(worst * 10) / 10;
  }, { png, m });
}

test.describe('WB-08: contrast, focus and keyboard on the Lab page', () => {
  for (const [size, name] of [[DESK, 1440], [TABLET, 768], [PHONE, 390]]) {
    test(`contrast on the hero and the apply band at ${name}`, async ({ page, request }) => {
      await visit(page, request, LAB, { size });
      const got = {};
      for (const [sel, least] of [
        ['.psl-hero h1', 3], ['.psl-hero .ax-lbl', 4.5], ['.psl-hero-copy', 4.5], ['.psl-coh-k', 4.5], ['.psl-coh-r dt', 4.5], ['.psl-coh-r dd', 4.5], ['.psl-coh-fine', 4.5], ['.psl-hero .ax-btn-bright', 4.5], ['.psl-hero .ax-btn-ghost', 4.5],
        ['.psl-apply h2', 3], ['.psl-apply .ax-lbl', 4.5], ['.psl-apply-sp', 4.5], ['.psl-apply-eq', 4.5], ['.psl-apply-fine', 4.5], ['.psl-apply .ax-btn-bright', 4.5],
      ]) {
        got[sel] = await contrastOf(page, sel);
        expect(got[sel], `${sel} at ${name}`).toBeGreaterThanOrEqual(least);
      }
      if (process.env.SHOTS_7009) console.log(name, JSON.stringify(got));
      expect(await blocking(page, '.psl')).toEqual([]);
      expect(await sideways(page)).toBeLessThanOrEqual(0);
      await page.evaluate(() => scrollTo(0, 0));
      await shot(page, `lab-${name}`, { fullPage: true });
    });
  }

  for (const brief of ['closed', 'unavailable']) {
    test(`the phone hero with the cohort ${brief} (WB-06)`, async ({ page, request }) => {
      await visit(page, request, LAB, { size: PHONE, brief });
      const card = page.getByTestId(`lab-cohort-${brief}`);
      await expect(card).toContainText(brief === 'closed' ? 'Applications are closed. The next cohort date is not set yet.' : 'This is not a statement that applications are closed.');
      await expect(page.locator('.psl-hero .psl-btns a')).toHaveText(brief === 'closed' ? ['Read the programme brief'] : ['Apply to the next cohort →', 'Read the programme brief']);
      expect(await contrastOf(page, '.psl-coh-msg')).toBeGreaterThanOrEqual(4.5);
      expect(await blocking(page, '.psl')).toEqual([]);
      if (brief === 'unavailable') {
        await page.getByRole('button', { name: 'Try again' }).focus();
        await page.keyboard.press('Shift+Tab'); await page.keyboard.press('Tab');
        expect(await ringOf(page)).toMatchObject({ color: 'rgb(196, 181, 253)', width: '2px' });
      }
      await shot(page, `lab-390-${brief}`);
    });
  }

  test('the ring: lilac on the hero and the apply band, violet on a starting point, 2px and 3px out, corners kept', async ({ page, request }) => {
    await visit(page, request, LAB);
    const lilac = { color: 'rgb(196, 181, 253)', style: 'solid', width: '2px', offset: '3px', radius: '11px' };
    for (const band of ['.psl-hero', '.psl-apply']) {
      await page.locator(`${band} .ax-btn-bright`).focus();
      await page.keyboard.press('Shift+Tab'); await page.keyboard.press('Tab');
      await expect(page.locator(`${band} .ax-btn-bright`)).toBeFocused();
      expect(await ringOf(page), band).toEqual(lilac);
      await shot(page, `focus-${band.slice(5)}`);
    }
    await page.getByRole('radio', { checked: true }).focus();
    await page.keyboard.press('Shift+Tab'); await page.keyboard.press('Tab');
    expect(await ringOf(page)).toEqual({ color: 'rgb(109, 40, 217)', style: 'solid', width: '2px', offset: '3px', radius: '15px' });
  });

  test('a starting point chosen by keyboard: one Tab stop, arrows move and select, "Selected" and the apply link follow', async ({ page, request }) => {
    await visit(page, request, LAB);
    const group = page.getByRole('radiogroup', { name: 'Where is the company today?' });
    await page.locator('.psl-hero .ax-btn-ghost').focus();
    await page.keyboard.press('Tab');
    await expect(group.getByRole('radio').nth(0)).toBeFocused();
    await page.keyboard.press('ArrowRight'); await page.keyboard.press('ArrowRight');
    const third = group.getByRole('radio').nth(2);
    await expect(third).toBeFocused();
    await expect(third).toHaveAttribute('aria-checked', 'true');
    await expect(third).toContainText('Selected');
    await expect(group.getByText('Selected', { exact: true })).toHaveCount(1);
    await expect(page.locator('.psl-apply a')).toHaveAttribute('href', /track%3Dline$/);
    await shot(page, 'selected-by-keyboard');
    await page.keyboard.press('Tab');
    expect(await group.evaluate((g) => g.contains(document.activeElement))).toBe(false);
  });
});

/** The focused element's outline and corner. */
async function ringOf(page) {
  return page.evaluate(() => { const s = getComputedStyle(document.activeElement); return { color: s.outlineColor, style: s.outlineStyle, width: s.outlineWidth, offset: s.outlineOffset, radius: s.borderTopLeftRadius }; });
}
