/** D6063 (#6063) — on a phone, each value's column name is small text, so it keeps the page's full text colour. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

test('the column names beside phone-table values are not faded', () => {
  // Mutation checked: `opacity: .8` put back → 3.64:1 on the page, and this fails.
  const css = readFileSync(new URL('../src/pages/raise/pitch/PitchPage.css', import.meta.url), 'utf8');
  const rules = css.split('}').filter((r) => r.includes('td[data-label]::before'));
  assert.ok(rules.length, 'the rule is there');
  for (const r of rules) assert.doesNotMatch(r.slice(r.indexOf('{')), /opacity|color-mix|rgba?\(/);
});

test('the 44px rule never lowers a control that asks for more', () => {
  // Mutation checked: `textarea` or the 48px exception put back as it was → the notes box shrank from 110px to 66px.
  const css = readFileSync(new URL('../src/pages/raise/pitch/PitchPage.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const rules = css.split('}').filter((r) => /min-height: 44px/.test(r));
  assert.equal(rules.length, 2);
  for (const r of rules) assert.doesNotMatch(r, /textarea/);
  const dir = new URL('../src/pages/raise/pitch/', import.meta.url);
  const taller = new Set();
  for (const f of readdirSync(dir).filter((n) => n.endsWith('.jsx'))) {
    const src = readFileSync(new URL(f, dir), 'utf8');
    for (const m of src.matchAll(/(?<![:\w])min-h-\[(\d+)px\]/g)) {
      const tag = [...src.slice(0, m.index).matchAll(/<([a-zA-Z]\w*)[\s>]/g)].at(-1)?.[1];
      if (Number(m[1]) > 44 && tag !== 'textarea') taller.add(m[1]);
    }
  }
  assert.ok(taller.size, 'the scan finds the taller buttons');
  for (const px of taller) for (const selector of rules[0].slice(rules[0].indexOf('{') + 1).split('{')[0].split(/,\n/)) assert.ok(selector.includes(`[class*="min-h-[${px}px]"]`), `${px}px is left alone`);
});
