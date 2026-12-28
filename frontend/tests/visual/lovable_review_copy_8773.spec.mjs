/** #8773: the Review step in a real browser, on a synthetic prototype record.
 *
 * The real SPA with the real Worker seed from `_editor.mjs`; the prototype module read and the
 * Lovable draft and check are answered here with synthetic text (no venture's data). The launch
 * route is aborted and counted, and `window.open` is replaced, so nothing ever reaches Lovable.
 * It asserts the Review gutter (line numbers, aria-hidden), the Edited and Added marks, and that
 * Copy puts on the clipboard exactly the text Review showed. Desktop 1440 and phone 390, light and
 * dark, with screenshots; no pixel baselines.
 */
import { test, expect } from '@playwright/test';
import { prepare } from './_editor.mjs';
test.setTimeout(90_000);

const proto = (v) => ['Build a clickable prototype of ' + v + '.', '', 'About the product: Yield planning for small orchards.', '', 'It should be ready to show by 18 December 2026.', '', 'Must-haves:', '',
  '- Block map: Draw each orchard block.', '- Harvest log: Record a pick in under a minute.', '- Yield forecast: Project the season.', '', 'Build the must-haves above first, each reachable from the first screen. Use sample data only.'].join('\n');
const OK = { ok: true, line: 'No personal data found', findings: [], advisories: [], checked_at: '2026-11-26T14:31:00.000Z' };
const MEMBER = { ...OK, advisories: [{ kind: 'member_name', words: 'a member’s name', lines: [1] }], advisory_line: 'This prompt contains a member’s name, in line 1. Lovable will see it.' };
const draftOf = (prompt, name, check, record) => ({ record, prompt, prompt_chars: prompt.length, max: 4000, left_out: 'Interview names, quotes and contacts are never included.', check, last_opened_at: null,
  tests: { code: null, claim: name, title: 'Prototype / MVP · 3 must-haves', target: null }, venture_name: name, venture_label: name, venture_lines: [1], alias: null, support_session: false });

/** The page's own web fonts; any other outside host (Lovable included) fails the test. */
const FONT_HOSTS = new Set(['fonts.googleapis.com', 'fonts.gstatic.com']);

const edit = (text) => { const l = text.split('\n'); l[9] = '- Harvest log: Record a pick for a block in two taps.'; l.splice(12, 0, 'Use a calm green palette.'); return l.join('\n'); };

async function open(page, request, { width, theme, name, check }) {
  const m = await prepare(page, request);
  const projectId = m.oneClick.projectId;
  const record = { kind: 'prototype', id: String(projectId) };
  await page.setViewportSize({ width, height: 900 });
  await page.addInitScript(() => {
    window.__opened = [];
    window.open = (...a) => { window.__opened.push(a); return null; };
    window.__copied = [];
    const real = navigator.clipboard?.writeText?.bind(navigator.clipboard);
    if (navigator.clipboard) navigator.clipboard.writeText = async (t) => { window.__copied.push(t); if (real) await real(t); };
  });
  if (theme === 'dark') await page.route('**/api/settings/appearance', (r) => r.request().method() === 'GET' ? r.fulfill({ json: { theme } }) : r.continue());
  const seen = { launch: 0, checks: [], external: [] };
  let release = Promise.resolve();
  /** Holds the next check replies until the returned function is called. */
  const holdChecks = () => { let go; release = new Promise((resolve) => { go = resolve; }); return go; };
  page.on('request', (r) => { const u = new URL(r.url()); if (!['127.0.0.1', 'localhost'].includes(u.hostname) && !u.protocol.startsWith('data') && !FONT_HOSTS.has(u.hostname)) seen.external.push(r.url()); });
  await page.route('**/api/cycles/build/lovable/launch', (r) => { seen.launch += 1; return r.abort(); });
  await page.route('**/api/cycles/build/lovable/draft', (r) => r.fulfill({ json: draftOf(proto(name), name, check, record) }));
  await page.route('**/api/cycles/build/lovable/check', async (r) => {
    const body = r.request().postDataJSON();
    seen.checks.push(body.prompt);
    await release;
    return r.fulfill({ json: { prompt_chars: body.prompt.length, check: { ...check, checked_at: '2026-11-26T14:33:00.000Z' } } });
  });
  await page.route('**/api/cycles/build/modules/prototype-mvp*', (r) => r.fulfill({ json: {
    card: { slug: 'prototype-mvp', name: 'Prototype / MVP', state: 'too_little', series: [], reason: 'Synthetic module for layout verification.', next: null },
    module: { slug: 'prototype-mvp', name: 'Prototype / MVP', records_title: 'Must-haves' },
    records: { cols: [{ key: 'must_have', label: 'Must-have' }], total: 2, page: 1, page_size: 25, rows: [1, 2].map((id) => ({ id, cells: { must_have: `Synthetic must-have ${id}` } })) },
    facts: { done: 0, total: 2, blocked: 0, target_date: null, can_set_target: false },
    parts: { lovable: { state: 'ok', slots: [], launch: { project_id: projectId, record: { id: projectId, title: 'Prototype / MVP' }, can_launch: true, opened_at: null } } },
  } }));
  await page.goto(`/build/prototype-mvp?project_id=${projectId}`);
  await page.waitForLoadState('networkidle');
  await page.getByTestId('cycle-part-lovable').getByRole('button', { name: 'Prepare a Lovable prompt', exact: true }).click();
  const dialog = page.getByTestId('lovable-dialog');
  await expect(dialog.getByTestId('lovable-prompt')).toHaveValue(proto(name));
  return { dialog, seen, holdChecks };
}

/** No launch, no tab, and no request outside this machine but the page's own fonts. */
async function nothingLeft(page, seen) {
  expect(seen.launch).toBe(0);
  expect(await page.evaluate(() => window.__opened.length)).toBe(0);
  expect(seen.external).toEqual([]);
}

const reviewed = (dialog) => dialog.getByTestId('lovable-review-line').evaluateAll((ns) => ns.map((n) => n.textContent).join('\n'));

for (const width of [1440, 390]) {
  for (const theme of ['light', 'dark']) {
    test(`#8773 Review and Copy, edited product-named prompt, ${width}px ${theme}`, async ({ page, request }, testInfo) => {
      const { dialog, seen } = await open(page, request, { width, theme, name: 'Atlas Orchard', check: OK });
      const text = edit(proto('Atlas Orchard'));
      await dialog.getByTestId('lovable-prompt').fill(text);
      await expect(dialog.getByTestId('lovable-check')).toHaveAttribute('data-state', 'ok');
      await expect(dialog.getByTestId('lovable-check-at')).toHaveText('This exact text · checked 14:33 UTC');
      expect(seen.checks.at(-1)).toBe(text);
      await expect(dialog.getByTestId('lovable-prompt-tag')).toHaveText('Edited · 2 lines');
      await dialog.getByTestId('lovable-review-go').click();
      await expect(dialog).toHaveAttribute('data-step', 'review');
      await expect(dialog.getByRole('heading', { name: 'Review what will be sent' })).toBeFocused();
      // The gutter: 1…14, hidden from assistive technology, never part of the text.
      await expect(dialog.getByTestId('lovable-review-n')).toHaveText(Array.from({ length: 14 }, (_, i) => String(i + 1)));
      for (const n of await dialog.getByTestId('lovable-review-n').all()) await expect(n).toHaveAttribute('aria-hidden', 'true');
      const marks = await dialog.getByTestId('lovable-review-row').evaluateAll((rows) => rows.map((r, i) => [i + 1, r.dataset.mark]).filter(([, m]) => m));
      expect(marks).toEqual([[10, 'chg'], [13, 'add']]);
      await expect(dialog.getByTestId('lovable-review-mark')).toHaveText(['~ Edited', '+ Added']);
      expect(await reviewed(dialog)).toBe(text);
      await expect(dialog.getByTestId('lovable-review-named')).toHaveText('Atlas Orchard');
      await expect(dialog.getByTestId('lovable-review-count')).toContainText('checked 14:33 UTC, unchanged since');
      const copy = dialog.getByTestId('lovable-copy');
      expect((await copy.boundingBox()).height).toBeGreaterThanOrEqual(44);
      await copy.click();
      await expect(copy).toHaveText('Copied');
      await expect(dialog.getByTestId('lovable-copied')).toHaveText(`Copied ${text.length.toLocaleString('en-US')} characters. Nothing was recorded.`);
      expect(await page.evaluate(() => window.__copied)).toEqual([text]);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      expect(await dialog.getByTestId('lovable-review-text').evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
      if (theme === 'dark') await expect(page.locator('html')).toHaveClass(/dark/);
      await page.screenshot({ path: testInfo.outputPath(`lovable-review-${width}-${theme}.png`), fullPage: false });
      await nothingLeft(page, seen);
    });
  }
}

test('#8773 founder-named venture: the choice comes first, then Review and Copy carry the name as checked', async ({ page, request }, testInfo) => {
  const { dialog, seen } = await open(page, request, { width: 1440, theme: 'light', name: 'Maya Ruiz', check: MEMBER });
  await expect(dialog.getByTestId('lovable-check')).toHaveAttribute('data-state', 'choice');
  await expect(dialog.getByTestId('lovable-review-go')).toBeDisabled();
  await dialog.getByTestId('lovable-naming-keep').check();
  await expect(dialog.getByTestId('lovable-review-go')).toBeEnabled();
  await dialog.getByTestId('lovable-review-go').click();
  await expect(dialog.getByTestId('lovable-review-mark')).toHaveCount(0);
  await expect(dialog.getByTestId('lovable-review-named')).toHaveText('Maya Ruiz');
  expect(await reviewed(dialog)).toBe(proto('Maya Ruiz'));
  await dialog.getByTestId('lovable-copy').click();
  expect(await page.evaluate(() => window.__copied)).toEqual([proto('Maya Ruiz')]);
  await page.screenshot({ path: testInfo.outputPath('lovable-review-founder-named.png') });
  await nothingLeft(page, seen);
});

test('#8773 an edit after Back is checked again before Review; Copy holds the final text, not the first', async ({ page, request }) => {
  const { dialog, seen, holdChecks } = await open(page, request, { width: 390, theme: 'light', name: 'Project Kestrel', check: OK });
  await dialog.getByTestId('lovable-review-go').click();
  await dialog.getByTestId('lovable-back').click();
  const final = edit(proto('Project Kestrel'));
  const answerCheck = holdChecks();
  await dialog.getByTestId('lovable-prompt').fill(final);
  // The check has the final text and has not answered: Review stays off until it does.
  await expect.poll(() => seen.checks.at(-1)).toBe(final);
  await expect(dialog.getByTestId('lovable-review-go')).toBeDisabled();
  answerCheck();
  await expect(dialog.getByTestId('lovable-check-at')).toHaveText('This exact text · checked 14:33 UTC');
  await dialog.getByTestId('lovable-review-go').click();
  expect(await reviewed(dialog)).toBe(final);
  await dialog.getByTestId('lovable-copy').click();
  expect(await page.evaluate(() => window.__copied)).toEqual([final]);
  await nothingLeft(page, seen);
});
