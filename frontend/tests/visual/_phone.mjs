/** D6063 (#6063): what a page or a sheet must hold at 390, for the Pitch phone specs. */
import AxeBuilder from '@axe-core/playwright';
import { expect } from '@playwright/test';

/** What a thumb meets inside `selector`: the page's own width, boxes that scroll sideways, and controls under 44px. */
const measure = (page, selector) => page.evaluate((sel) => {
  const root = document.querySelector(sel);
  const name = (e) => (e.getAttribute('data-testid') || e.getAttribute('aria-label') || e.textContent || e.tagName).trim().slice(0, 48);
  const seen = (e) => { const r = e.getBoundingClientRect(); return r.width > 1 && r.height > 1 && getComputedStyle(e).visibility !== 'hidden'; };
  // A link inside a sentence is text (WCAG 2.5.8's inline exception); a slide is a picture of the deck.
  const counted = (e) => seen(e) && !e.closest('[data-aspect]') && !(e.tagName === 'A' && getComputedStyle(e).display === 'inline');
  const box = (e) => (['checkbox', 'radio'].includes(e.type) && e.closest('label') ? e.closest('label') : e).getBoundingClientRect();
  return {
    // The app scrolls inside <main>, so a row that is too wide moves the page there and leaves the document at 390.
    width: Math.max(document.documentElement.scrollWidth, document.querySelector('main')?.scrollWidth ?? 0),
    // The tab strip and chip rows are meant to scroll; a table or a block of text is not.
    sideways: [...root.querySelectorAll('*')].filter((e) => seen(e) && e.tagName !== 'NAV' && /auto|scroll/.test(getComputedStyle(e).overflowX) && e.scrollWidth > e.clientWidth + 1 && !e.closest('[data-aspect]')).map(name),
    // A control whose words are wider than itself is squeezed, and overlaps the next one.
    squeezed: [...root.querySelectorAll('button, a[href]')].filter(counted).filter((e) => e.scrollWidth > e.clientWidth + 1 && !/hidden|clip/.test(getComputedStyle(e).overflowX)).map(name),
    small: [...root.querySelectorAll('button, a[href], input, select, textarea, summary')].filter(counted)
      .filter((e) => { const r = box(e); return r.width < 43.5 || r.height < 43.5; }).map((e) => `${name(e)} ${Math.round(box(e).width)}x${Math.round(box(e).height)}`),
  };
}, selector);

const serious = async (page, selector) => (await new AxeBuilder({ page }).include(selector).analyze()).violations
  .filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).slice(0, 4).join(' | ')}`);

export async function fits(page, selector, { axe = true } = {}) {
  expect(await measure(page, selector), page.url()).toEqual({ width: 390, sideways: [], squeezed: [], small: [] });
  if (axe) expect(await serious(page, selector), page.url()).toEqual([]);
}
