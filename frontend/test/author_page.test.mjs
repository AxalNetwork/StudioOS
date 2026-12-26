/**
 * Owner, 2026-10-12 — the author page, in the site
 * frame, at /authors/<id> and /authors/<name slug>.
 *
 * Pins:
 *   - the photo, headline and bio are gone (D7012): `articles_next_link_7012.test.mjs`;
 *   - the page reads the author by the address's key, id or slug, and replaces
 *     an id address with the slug the Worker names;
 *   - a logged-out visitor is not sent to /login from an author page;
 *   - the route stays mounted, and the page draws in the site frame.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const ROOT = process.cwd();
const read = (p) => readFileSync(resolve(ROOT, p), 'utf8');
const SRC = read('frontend/src/pages/AuthorProfilePage.jsx');

const { isPublicPath } = await import('../src/lib/api.js');

test('the page reads by the address key and shows the slug address', () => {
  assert.match(SRC, /api\.authorProfile\(key\)/, 'the id or the slug, as typed, goes to the Worker');
  assert.match(SRC, /navigate\(`\/authors\/\$\{author\.slug\}`, \{ replace: true \}\)/, 'an id address becomes the slug address');
  assert.match(SRC, /<SitePage /, 'the page draws in the site frame');
});

test('an author page is public, and its route is mounted', () => {
  assert.equal(isPublicPath('/authors/guillaumelauzier'), true);
  assert.equal(isPublicPath('/authors/1'), true);
  assert.match(read('frontend/src/App.jsx'), /<Route path="\/authors\/:userId" element=\{<AuthorProfilePage \/>\} \/>/);
});
