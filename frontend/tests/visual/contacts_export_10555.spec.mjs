/** D10555 (#10555): Network › Relationships, Export CSV. The real Worker answers: a person is added through the API, then downloaded. */
import { readFileSync } from 'node:fs';
import { test, expect } from '@playwright/test';
import { prepare } from './_editor.mjs';
test.setTimeout(60_000);

for (const [width, dark] of [[1440, false], [390, true]]) {
  test(`the downloaded file holds the person on screen, at ${width}px${dark ? ', dark' : ''}`, async ({ page, request }, testInfo) => {
    await prepare(page, request);
    await page.setViewportSize({ width, height: 900 });
    if (dark) await page.route(/\/api\/settings\/appearance/, (route) => route.fulfill({ status: 200, json: { theme: 'dark' } }));
    const name = `Export Example ${width}`;
    await page.goto('/network/relationships');
    await expect(page.getByTestId('nw2-book')).toBeVisible();
    const added = await page.evaluate(async (who) => {
      const csrf = document.cookie.match(/csrf[^=]*=([^;]+)/i)?.[1];
      const token = localStorage.getItem('token');
      const r = await fetch('/api/contacts/book', { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(csrf ? { 'X-CSRF-Token': csrf } : {}) }, body: JSON.stringify({ name: who, company: '=1+1' }) });
      return r.status;
    }, name);
    expect(added).toBe(201);
    await page.getByTestId('nw2-search').fill(name);
    await expect(page.getByTestId(width < 640 ? 'nw2-list' : 'nw2-table')).toContainText(name);
    await expect(page.getByTestId('nw2-range')).toHaveText(/of 1$/);
    const waiting = page.waitForEvent('download');
    await page.getByTestId('contacts-export').click();
    const file = await waiting;
    expect(file.suggestedFilename()).toMatch(/^my-contacts-\d{4}-\d\d-\d\d\.csv$/);
    const lines = readFileSync(await file.path(), 'utf8').split('\r\n');
    expect(lines).toHaveLength(2);
    expect(lines[1]).toMatch(new RegExp(`^${name},,'=1\\+1,,,,`));
    await expect(page.getByTestId('contacts-export-note')).toHaveText(`Downloaded 1 contact as ${file.suggestedFilename()}.`);
    // The line sits under the buttons and does not push them apart.
    const [a, b] = await Promise.all(['contacts-export', 'nw2-add-person'].map((id) => page.getByTestId(id).boundingBox()));
    if (width > 640) expect(b.y).toBe(a.y);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.screenshot({ path: process.env.SHOTS ? `${process.env.SHOTS}/export-${width}.png` : testInfo.outputPath('export.png') });
  });
}
