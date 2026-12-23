/** D6063 (#6063) — on a phone, each value's column name is small text, so it keeps the page's full text colour. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test('the column names beside phone-table values are not faded', () => {
  // Mutation checked: `opacity: .8` put back → 3.64:1 on the page, and this fails.
  const css = readFileSync(new URL('../src/pages/raise/pitch/PitchPage.css', import.meta.url), 'utf8');
  const rules = css.split('}').filter((r) => r.includes('td[data-label]::before'));
  assert.ok(rules.length, 'the rule is there');
  for (const r of rules) assert.doesNotMatch(r.slice(r.indexOf('{')), /opacity|color-mix|rgba?\(/);
});
