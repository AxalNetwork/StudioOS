#!/usr/bin/env node
/**
 * #10627 — the study page in a real browser. By hand, before the first session
 * and after any change (not in CI: `design/` is an input of no browser job).
 *
 *   node check-browser.mjs [--shots <folder outside the repository>]
 *
 * At 1440 and 390, light and dark: axe finds nothing (WCAG 2.0 to 2.2, A and
 * AA), the page is never wider than the screen, focus goes into each dialog and
 * back to the same company, and the page makes no request. Then a whole session
 * by keyboard alone, whose saved file must pass the results validator.
 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { buildStudy } from './build.mjs';
import { ALLOCATION, VIEWS } from './allocation.mjs';
import { VIEW_OF, validateResults } from './score.mjs';
import { insideCheckout } from './study.mjs';
import { spokenFit } from './view.mjs';

const require = createRequire(new URL('../../../frontend/package.json', import.meta.url));
const { chromium } = require('@playwright/test');
const { default: AxeBuilder } = require('@axe-core/playwright');
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'];

const at = process.argv.indexOf('--shots'), shots = at > 0 ? resolve(process.argv[at + 1]) : null;
if (shots && insideCheckout(shots)) throw new Error('--shots must be outside the repository');
if (shots) mkdirSync(shots, { recursive: true });
const { build, html } = await buildStudy();
const url = pathToFileURL(join(mkdtempSync(join(tmpdir(), 'thesis-study-')), 'study.html'));
writeFileSync(url, html);

const browser = await chromium.launch(process.env.PW_CHROMIUM_PATH ? { executablePath: process.env.PW_CHROMIUM_PATH } : {});
let scans = 0;
async function open(width, colorScheme) {
  const context = await browser.newContext({ viewport: { width, height: width === 390 ? 844 : 1000 }, colorScheme, reducedMotion: 'reduce', acceptDownloads: true });
  const page = await context.newPage(), bad = [];
  page.on('request', (r) => { if (!r.url().startsWith('file:') && !r.url().startsWith('blob:')) bad.push(r.url()); });
  page.on('pageerror', (e) => bad.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') bad.push(m.text()); });
  await page.goto(url.href);
  const look = async (name) => {
    const { violations } = await new AxeBuilder({ page }).withTags(TAGS).analyze();
    assert.deepEqual(violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`), [], `${name} at ${width} ${colorScheme}`);
    const wide = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    assert.ok(wide <= 0, `${name} at ${width} is ${wide}px too wide`);
    scans += 1;
    if (shots) await page.screenshot({ path: join(shots, `${name}-${width}-${colorScheme}.png`), fullPage: !(await page.locator('dialog').count()) });
  };
  return { page, bad, look, close: () => context.close() };
}
const focused = (page, test) => page.evaluate((selector) => !!document.activeElement?.matches(selector), test);
/** A dialog's close event comes a moment after the key, so where focus lands is waited for, briefly. */
const lands = (page, test) => page.waitForFunction((selector) => !!document.activeElement?.matches(selector), test, { timeout: 2000 }).then(() => true, () => false);
const phoneOf = (width) => width === 390;

for (const width of [1440, 390]) for (const scheme of ['light', 'dark']) {
  const { page, bad, look, close } = await open(width, scheme);
  await look('setup');
  await page.goto(`${url.href}#states`); await page.getByRole('button', { name: 'Try again' }).click(); await look('states');
  await page.goto(`${url.href}#cases-a`); await page.locator('[data-fit=C01]').waitFor(); await look('cases-a');
  await page.goto(`${url.href}#cases-b`); await page.locator('[data-fit=C24]').waitFor(); await look('cases-b');
  // Only the three named addresses open a review page; anything else, an object's own member names included, is setup.
  for (const hash of ['#', '#cases-c', '#constructor', '#__proto__', 'constructor']) {
    await page.goto(url.href); await page.evaluate((h) => { location.hash = h; }, hash);
    assert.equal(await page.locator('#slot').count(), 1, `${hash} opens setup`);
  }
  await page.goto(`${url.href}#cases-b`); await page.locator('[data-fit=C24]').waitFor();
  for (const id of ['C01', 'C16']) {
    const v = VIEW_OF.get(id), opener = page.locator(phoneOf(width) ? `[data-sheet=${id}]` : `[data-fields=${id}]`);
    // The one phrase the browser gives a screen reader for this company's fit is the one the test pins.
    assert.equal(await page.getByRole('group', { name: spokenFit(v, 'B'), exact: true }).count(), 1, `${id}: the spoken fit`);
    await opener.press('Enter'); await look(`fields-${id}`);
    const evidence = (phoneOf(width) ? page.locator('dialog.criteria') : page.locator(`[data-case=${id}]`)).locator('[data-evidence=stage]');
    await evidence.press('Enter');
    assert.ok(await focused(page, '#evidence-title'), `${id}: focus goes to the evidence heading`);
    await look(`evidence-${id}`);
    await page.getByRole('button', { name: /^Next criterion/ }).press('Enter');
    assert.equal(await page.locator('#evidence-title').textContent(), 'Market region evidence');
    await page.keyboard.press('Escape');
    if (phoneOf(width)) { assert.ok(await lands(page, 'dialog.criteria [data-evidence=stage]'), `${id}: Escape returns to the sheet`); await page.keyboard.press('Escape'); }
    assert.ok(await lands(page, `[data-fit=${id}]`), `${id}: Escape returns to the same fit`);
    if (!phoneOf(width)) {
      assert.equal(await opener.getAttribute('aria-expanded'), 'true', `${id}: the row stays open`);
      await evidence.focus(); await page.keyboard.press('Escape');
      assert.ok(await lands(page, `[data-fields=${id}]`) && await opener.getAttribute('aria-expanded') === 'false', `${id}: Escape closes the row onto its toggle`);
    }
  }
  assert.deepEqual(bad, [], 'no request and no error');
  await close();
}

/** Tab until something matches, as a person would. */
async function tabTo(page, selector) {
  for (let i = 0; i < 80; i += 1) { if (await focused(page, selector)) return; await page.keyboard.press('Tab'); }
  throw new Error(`the keyboard never reaches ${selector}`);
}
for (const [slot, width, scheme] of [[0, 1440, 'light'], [1, 390, 'dark']]) {
  const { page, bad, look, close } = await open(width, scheme), plan = ALLOCATION[slot];
  await tabTo(page, '#slot'); await page.keyboard.type(plan.slot);
  await tabTo(page, '#start button'); await page.keyboard.press('Enter'); await look('intro');
  await tabTo(page, '#go'); await page.keyboard.press('Enter');
  for (const [i, view] of plan.views.entries()) {
    const text = await page.locator('main').innerText();
    assert.ok(!/\b(variant|control|annotated|C\d\d)\b/i.test(text), 'a participant is not told the variant or the case');
    assert.equal(await page.locator('#list button').count() > 0, view.variant === 'B');
    if (view.variant === 'B' && width > 390) { await tabTo(page, '[data-fields]'); await page.keyboard.press('Enter'); }
    if (i === 0 || i === 4) await look(`task-${view.variant}`);
    await tabTo(page, 'input[name=decision]'); await page.keyboard.press('Space');
    await tabTo(page, '#on'); await page.keyboard.press('Enter');
    assert.ok(await focused(page, '#two'), 'focus goes to the second half');
    if (i === 0) await look('questions');
    if (i === 7) break;
    await tabTo(page, 'input[name=recorded_count]'); await page.keyboard.press('Space');
    for (const k of ['sector', 'stage', 'region', 'ticket']) { await tabTo(page, `#field-${k}`); await page.keyboard.type('I can'); }
    await tabTo(page, 'input[name=reliance]'); await page.keyboard.press('Space');
    await tabTo(page, 'input[name=certainty]'); await page.keyboard.press('Space');
    await tabTo(page, '#on'); await page.keyboard.press('Enter');
  }
  await tabTo(page, '#stop'); await page.keyboard.press('Enter'); await look('hand-off');
  await tabTo(page, '#hand button'); 
  const [file] = await Promise.all([page.waitForEvent('download'), page.keyboard.press('Enter')]);
  const results = JSON.parse(readFileSync(await file.path(), 'utf8'));
  assert.deepEqual(validateResults(results), []);
  assert.equal(results.build, build);
  const saved = results.slots[slot];
  assert.equal(saved.status, 'partial');
  assert.equal(saved.views.filter((v) => v.status === 'run').length, VIEWS - 1);
  assert.deepEqual(saved.views[7], { ...plan.views[7], status: 'unrun' }, 'the task stopped half way stays unrun');
  assert.deepEqual(saved.views[0].fields, { sector: 'cant_tell', stage: 'cant_tell', region: 'cant_tell', ticket: 'cant_tell' });
  assert.equal(saved.views[0].decision, 'rely'); assert.equal(saved.views[0].recorded_count, 0);
  assert.ok(saved.views[0].elapsed_ms >= saved.views[0].decision_ms);
  assert.deepEqual(bad, [], 'no request and no error');
  await close();
}
await browser.close();
console.log(`Build ${build}: ${scans} screens scanned with axe, none with a violation; two keyboard-only sessions saved valid files.`);
