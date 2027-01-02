/** D7006 (#7006), boards HP-01, 02, 04, 05, 07 and 09: the front page in a real browser. The hero's contrast measured
 * on rendered pixels, no sideways scroll, 44px phone targets, the cohort card's states, the essay, the on-page links and
 * 200% zoom. `HOME_SHOTS=<dir>` also saves the page at each width and state. */
import { test, expect } from '@playwright/test';
import { prepare } from './_editor.mjs';

test.setTimeout(90_000);

const COHORT = { name: 'Synthetic cohort', start_date: '2031-03-01T05:00:00Z', end_date: '2031-03-29T04:00:00Z', close_at: '2031-02-23T04:59:00Z', places: 17 };
const BRIEF = {
  open: { applications_open: true, zone: 'America/New_York', cohort: COHORT },
  closed: { applications_open: false, zone: 'America/New_York', cohort: null },
  blank: { applications_open: true, zone: 'America/New_York', cohort: { ...COHORT, close_at: null, places: null } },
};
const ESSAY = { id: 1, slug: 'synthetic-essay', title: 'Synthetic essay title for the front page', author: 'Synthetic Author', published_at: '2031-01-15T12:00:00Z' };

async function visit(page, request, { width = 1440, height = 900, brief = 'closed', essay = null, hash = '' } = {}) {
  await prepare(page, request);
  await page.addInitScript(() => { localStorage.removeItem('token'); localStorage.removeItem('user'); });
  const state = { brief };
  await page.route('**/api/spinout-lab/brief*', async (route) => {
    if (state.brief === 'loading') return; // never answers
    if (state.brief === 'unavailable') return route.fulfill({ status: 503, contentType: 'application/json', body: '{"detail":"synthetic"}' });
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(BRIEF[state.brief]) });
  });
  await page.route('**/api/articles?*', (route) => (essay === 'fail'
    ? route.fulfill({ status: 503, contentType: 'application/json', body: '{"detail":"synthetic"}' })
    : route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ items: essay ? [essay] : [], total: essay ? 1 : 0 }) })));
  await page.setViewportSize({ width, height });
  await page.goto(`/${hash}`);
  await expect(page.locator('#ax-hero-h')).toBeVisible();
  await expect(page.getByTestId(`home-cohort-${brief === 'blank' ? 'open' : brief}`)).toBeAttached();
  await page.evaluate(() => document.fonts.ready);
  return state;
}

/** Every lazy image drawn, so a full-page picture shows them. */
async function loadImages(page) {
  await page.evaluate(async () => {
    const imgs = [...document.querySelectorAll('main img')];
    imgs.forEach((i) => { i.loading = 'eager'; });
    await Promise.all(imgs.map((i) => i.decode()));
  });
}
const shot = async (page, name, opts = { fullPage: true }) => {
  if (!process.env.HOME_SHOTS) return;
  await loadImages(page);
  await page.screenshot({ path: `${process.env.HOME_SHOTS}/${name}.png`, ...opts });
};

const lum = (rgb) => rgb.map((v) => v / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)).reduce((s, v, i) => s + v * [0.2126, 0.7152, 0.0722][i], 0);
/** A picture's distinct colours, decoded by the browser (no PNG library is a declared dependency). */
const coloursOf = (page, buffer) => page.evaluate(async (b64) => {
  const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  const bmp = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
  const ctx = new OffscreenCanvas(bmp.width, bmp.height).getContext('2d');
  ctx.drawImage(bmp, 0, 0);
  const { data } = ctx.getImageData(0, 0, bmp.width, bmp.height);
  const seen = new Set();
  for (let i = 0; i < data.length; i += 4) seen.add(data[i] * 65536 + data[i + 1] * 256 + data[i + 2]);
  return [...seen].map((n) => [n >> 16, (n >> 8) & 255, n & 255]);
}, buffer.toString('base64'));
const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)]; return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };

/** The lowest contrast between each text's colour and any pixel really drawn behind it (the text itself hidden). */
async function worstContrast(page, selector) {
  const els = page.locator(selector);
  const out = [];
  for (let i = 0; i < await els.count(); i += 1) {
    const el = els.nth(i);
    if (!(await el.isVisible())) continue;
    await el.scrollIntoViewIfNeeded();
    const color = await el.evaluate((e) => getComputedStyle(e).color.match(/[\d.]+/g).map(Number));
    // The box of the words, not of the block: a paragraph's empty right side is no background of it.
    const clip = await el.evaluate((e) => { const r = document.createRange(); r.selectNodeContents(e); const b = r.getBoundingClientRect(); return { x: b.x + scrollX, y: b.y + scrollY, width: b.width, height: b.height }; });
    const undo = await page.addStyleTag({ content: '.ax-home * { color: transparent !important; transition: none !important; } .ax-hm-chip i { visibility: hidden; }' });
    const behind = await coloursOf(page, await page.screenshot({ clip, fullPage: true }));
    await undo.evaluate((n) => n.remove());
    const alpha = color[3] ?? 1;
    const worst = Math.min(...behind.map((bg) => ratio(color.slice(0, 3).map((v, k) => v * alpha + bg[k] * (1 - alpha)), bg)));
    out.push({ text: (await el.textContent()).slice(0, 40), worst: Math.round(worst * 100) / 100 });
  }
  return out;
}

const HERO_TEXT = '.ax-hero .ax-lbl, .ax-hero h1, .ax-hero h1 em, .ax-hero-copy, .ax-hero .ax-hm-link, .ax-hero .ax-hm-fine';

for (const width of [1440, 1280, 1061, 768, 390, 320]) {
  test(`HP-09 the words on the hero and the dark bands meet 4.5:1 at ${width}`, async ({ page, request }, testInfo) => {
    await visit(page, request, { width, height: width < 700 ? 844 : 900, brief: 'open' });
    await loadImages(page);
    const got = [
      ...await worstContrast(page, HERO_TEXT),
      ...await worstContrast(page, '.ax-hm-lab-copy > *, .ax-hm-dl dt, .ax-hm-dl dd, .ax-hm-close h2, .ax-hm-chip, .ax-hm-tag'),
    ];
    expect(got.length).toBeGreaterThan(20);
    await visit(page, request, { width, height: width < 700 ? 844 : 900, brief: 'blank' });
    await loadImages(page);
    const blank = await worstContrast(page, '.ax-hm-dl [data-platform-state]');
    expect(blank).toHaveLength(2);
    got.push(...blank);
    await testInfo.attach('contrast', { body: JSON.stringify(got, null, 2), contentType: 'application/json' });
    if (process.env.HOME_SHOTS) console.log(width, JSON.stringify(got.slice(0, 6)), 'lowest', Math.min(...got.map((g) => g.worst)));
    for (const g of got) expect(g.worst, `${width}: ${JSON.stringify(g)}`).toBeGreaterThanOrEqual(4.5);
  });
}

for (const [width, height] of [[1440, 900], [1061, 800], [1060, 800], [768, 1024], [640, 900], [390, 844], [320, 640]]) {
  test(`HP-01, 04, 05 the page fits ${width} with nothing past its edge`, async ({ page, request }) => {
    await visit(page, request, { width, height, brief: 'open', essay: ESSAY });
    await expect(page.getByTestId('home-essay')).toBeVisible();
    await shot(page, `home-${width}-open-essay`);
    const m = await page.evaluate(() => ({
      sideways: document.documentElement.scrollWidth - innerWidth,
      past: [...document.querySelectorAll('main *')].filter((e) => !e.matches('.ax-hm-sr, .ax-hm-art, input[name="hp"], .ax-nl-hp, .ax-nl-hp *') && e.getBoundingClientRect().right > innerWidth + 0.5).map((e) => e.className || e.tagName),
      clipped: [...document.querySelectorAll('main h1, main h2, main h3, main p, main dd, main dt, main a, main button, main blockquote')].filter((e) => e.clientWidth && e.scrollWidth > e.clientWidth + 1).map((e) => e.textContent.slice(0, 40)),
    }));
    expect(m).toEqual({ sideways: 0, past: [], clipped: [] });
    // At 1060 and below the artwork is its own block, under the copy.
    const [copy, art] = await page.evaluate(() => ['.ax-hero-body', '.ax-hero-img'].map((s) => { const b = document.querySelector(s).getBoundingClientRect(); return [b.top, b.bottom]; }));
    if (width <= 1060) expect(art[0]).toBeGreaterThanOrEqual(copy[1] - 0.5);
    else expect(art[0]).toBeLessThanOrEqual(copy[0]);
  });
}

for (const width of [390, 320]) {
  test(`HP-04 every phone target is 44px tall at ${width}, and the hero button is 48`, async ({ page, request }) => {
    await visit(page, request, { width, height: 844, brief: 'unavailable', essay: ESSAY });
    await expect(page.getByTestId('home-essay')).toBeVisible();
    // A role link's target is its whole card (`::after`); the honeypot is off-screen; a link inside a sentence is exempt.
    const small = await page.locator('main a, main button, main input').evaluateAll((els) => els
      .filter((e) => !e.closest('p') && e.name !== 'hp')
      .map((e) => ({ t: e.textContent || e.name || e.type, h: (e.closest('.ax-hm-role') || e).getBoundingClientRect().height }))
      .filter((x) => x.h > 0 && x.h < 43.9));
    expect(small).toEqual([]);
    const cta = page.locator('.ax-hero .ax-btn-primary');
    expect((await cta.boundingBox()).height).toBeGreaterThanOrEqual(48);
    expect((await cta.boundingBox()).width).toBeGreaterThan(width - 40);
  });
}

test('HP-02 the cohort card says closed, unavailable and not recorded apart; Try again reads again and keeps focus', async ({ page, request }) => {
  const state = await visit(page, request, { brief: 'unavailable' });
  const card = page.locator('.ax-hm-coh');
  await expect(card).toContainText('We could not load the cohort dates. This is not a statement that applications are closed.');
  await expect(card).not.toContainText('Applications are closed.');
  await shot(page, 'lab-unavailable-1440', { clip: undefined });
  state.brief = 'closed';
  await card.getByRole('button', { name: 'Try again' }).focus();
  await page.keyboard.press('Enter');
  await expect(card).toContainText('Applications are closed.');
  await expect(card).not.toContainText('Unavailable');
  await expect(card).toBeFocused();
});

for (const width of [1440, 768, 390]) {
  for (const brief of ['open', 'closed', 'unavailable', 'blank', 'loading']) {
    test(`HP-02 the Lab band draws ${brief} at ${width}`, async ({ page, request }) => {
      await visit(page, request, { width, brief });
      const band = page.locator('.ax-hm-lab');
      await expect(band.getByRole('link', { name: 'See the programme →' })).toHaveAttribute('href', '/spinout-lab');
      const text = await page.locator('.ax-hm-coh').innerText();
      if (brief === 'blank') expect(text.match(/Not recorded/g)).toHaveLength(2);
      if (brief !== 'open') expect(text).not.toContain('17');
      if (process.env.HOME_SHOTS) { await loadImages(page); await band.screenshot({ path: `${process.env.HOME_SHOTS}/lab-${brief}-${width}.png` }); }
    });
  }
}

test('HP-02 with no essay, or a failed read, the two halves fill the row and no error is drawn', async ({ page, request }) => {
  await visit(page, request, { essay: 'fail' });
  await page.waitForLoadState('networkidle');
  await expect(page.getByTestId('home-essay')).toHaveCount(0);
  const boxes = await page.locator('.ax-hm-firm > *').evaluateAll((els) => els.map((e) => e.getBoundingClientRect().width));
  expect(boxes).toHaveLength(2);
  expect(boxes[0] + boxes[1]).toBeGreaterThan(1180);
  await shot(page, 'home-1440-closed-no-essay');
});

test('the on-page links land below the fixed bar, and a role card is one link', async ({ page, request }) => {
  await visit(page, request, { width: 390, height: 844 });
  await loadImages(page);
  for (const [name, id] of [['See how it works', 'how'], ['Not a founder? Find your role', 'roles']]) {
    await page.getByRole('link', { name, exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/#${id}$`));
    await expect.poll(() => page.locator(`#${id} h2`).evaluate((e) => e.getBoundingClientRect().top)).toBeGreaterThan(64);
    await expect(page.locator(`#${id} h2`)).toBeInViewport();
  }
  // The thumbnail, not only the words, opens the page.
  await page.locator('.ax-hm-role').nth(1).click({ position: { x: 30, y: 40 } });
  await expect(page).toHaveURL(/\/for-investors$/);
});

for (const width of [390, 320]) {
  test(`HP-04 no line of the headline ends on a stray word at ${width}`, async ({ page, request }) => {
    await visit(page, request, { width, height: 844 });
    const lines = await page.locator('.ax-hm-keep').evaluateAll((els) => els.map((e) => e.getClientRects().length));
    expect(lines).toEqual([1, 1]);
  });
}

test('HP-09 at 200% zoom (1440 as 720 wide) nothing overlaps or runs off the page', async ({ page, request }) => {
  await visit(page, request, { width: 720, height: 450, brief: 'open', essay: ESSAY });
  await expect(page.getByTestId('home-essay')).toBeVisible();
  const m = await page.evaluate(() => {
    const words = [...document.querySelectorAll('main h1, main h2, main h3, main p, main dt, main dd, main .ax-btn, main .ax-hm-link, main .ax-hm-tag, main blockquote')].filter((e) => e.getClientRects().length && !e.closest('.ax-hm-sr'));
    const over = [];
    words.forEach((a, i) => words.slice(i + 1).forEach((b) => {
      if (a.contains(b) || b.contains(a)) return;
      const [x, y] = [a.getBoundingClientRect(), b.getBoundingClientRect()];
      if (Math.min(x.right, y.right) - Math.max(x.left, y.left) > 1 && Math.min(x.bottom, y.bottom) - Math.max(x.top, y.top) > 1) over.push([a.textContent.slice(0, 30), b.textContent.slice(0, 30)]);
    }));
    return { over, sideways: document.documentElement.scrollWidth - innerWidth };
  });
  expect(m).toEqual({ over: [], sideways: 0 });
  await shot(page, 'home-zoom200');
});

test('HP-07 a signup that failed keeps the address, marks the field and offers Try again', async ({ page, request }) => {
  // A stand-in for Cloudflare's challenge that passes at once: the form will not send without a token.
  await page.addInitScript(() => { 
    let pass = () => {};
    window.turnstile = { render(el, cfg) { pass = () => setTimeout(() => cfg.callback('synthetic-token'), 0); pass(); return 'w1'; }, remove() {}, reset() { pass(); } };
  });
  await visit(page, request, { width: 390, height: 844 });
  let release;
  const gate = new Promise((r) => { release = r; });
  await page.route('**/api/newsletter/subscribe', async (route) => { await gate; return route.fulfill({ status: 503, contentType: 'application/json', body: '{"detail":"synthetic"}' }); });
  const block = page.locator('.ax-nl-block');
  const field = block.locator('input[type="email"]');
  await field.fill('reader@example.com');
  await field.press('Enter');
  await expect(block.getByRole('button', { name: 'Sending…' })).toBeDisabled();
  await expect(block.getByRole('button', { name: 'Sending…' })).toHaveCSS('opacity', '1');
  if (process.env.HOME_SHOTS) await block.screenshot({ path: `${process.env.HOME_SHOTS}/newsletter-sending-390.png` });
  release();
  await expect(block.getByRole('button', { name: 'Try again' })).toBeEnabled();
  await expect(field).toHaveValue('reader@example.com');
  await expect(field).toHaveAttribute('aria-invalid', 'true');
  await expect(field).toHaveAccessibleDescription(/\S/);
  if (process.env.HOME_SHOTS) await block.screenshot({ path: `${process.env.HOME_SHOTS}/newsletter-failed-390.png` });
  await page.unroute('**/api/newsletter/subscribe');
  await page.route('**/api/newsletter/subscribe', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}' }));
  await block.getByRole('button', { name: 'Try again' }).click();
  await expect(block).toContainText('Check your inbox to confirm.');
  if (process.env.HOME_SHOTS) await block.screenshot({ path: `${process.env.HOME_SHOTS}/newsletter-sent-390.png` });
});
