// D8770-p4 (#8770, Q4 = A): the review page lists the brand-kit parts a template's theme did not change.
// The Worker side (theme on the proposal, Keep and keep-slides, locks) is cloudflare-worker/test/theme_on_keep_8770.test.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { LOCKS_KEPT_TITLE } from '../src/pages/raise/pitch/oneClickModel.js';

const src = readFileSync(new URL('../src/pages/raise/pitch/OneClickBuild.jsx', import.meta.url), 'utf8');

test('the saved panel keeps the response\'s brand_locks_kept and lists each line under its title', () => {
  // Mutations: the list not stored → the first match fails; the list not drawn → the second fails.
  assert.equal(LOCKS_KEPT_TITLE, 'Kept from your brand kit');
  assert.match(src, /locksKept: Array\.isArray\(r\?\.brand_locks_kept\) \? r\.brand_locks_kept : \[\]/);
  assert.match(src, /data-testid="pitch-review-locks-kept"[\s\S]{0,200}\{LOCKS_KEPT_TITLE\}[\s\S]{0,200}saved\.locksKept\.map\(\(k\) => <li key=\{k\.part\} data-part=\{k\.part\}>\{k\.line\}<\/li>\)/);
});
