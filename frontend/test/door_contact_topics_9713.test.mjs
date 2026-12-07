/**
 * #9713 — every Contact link on the four audience doors carries its own
 * `?topic=`, as WEB-03's "Opened from" table on the Public Site Firm, Team and
 * Contact canvas (D6982) names it. Since #7014 a bare `/contact` opens General,
 * so a door that linked bare `/contact` would land on the wrong topic.
 *
 * Reads both door sources: `data/productPages.js` (meta and plan cards) and
 * `lib/siteDoors.js` (the copy DoorPage renders). Each topic must be one of
 * `contact.ts`'s CONTACT_INTENTS keys, and each door's links must name the
 * topic its audience maps to.
 *
 * Run with:
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/door_contact_topics_9713.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PRODUCT_PAGES } from '../src/data/productPages.js';
import { DOORS } from '../src/lib/siteDoors.js';

const ROOT = process.cwd();
const contactTs = readFileSync(resolve(ROOT, 'cloudflare-worker/src/routes/contact.ts'), 'utf8');
const intentsBlock = contactTs.match(/CONTACT_INTENTS[^=]*=\s*\{([\s\S]*?)\};/)[1];
const INTENT_KEYS = new Set([...intentsBlock.matchAll(/^\s*([a-z]+):/gm)].map((m) => m[1]));

// The topics each door's Contact links may open (WEB-03, D6982). The
// institutional plan card on any door opens Investing / LP.
const EXPECTED = {
  founders: ['lab', 'invest'],
  investors: ['invest'],
  'service-partners': ['partners', 'invest'],
  partners: ['partners', 'invest'],
  advisors: ['advise'],
};

function contactLinks(node, out = []) {
  if (Array.isArray(node)) node.forEach((n) => contactLinks(n, out));
  else if (node && typeof node === 'object') {
    for (const [k, v] of Object.entries(node)) {
      if ((k === 'to' || k === 'href') && typeof v === 'string' && /^\/contact(\?|$)/.test(v)) out.push(v);
      else contactLinks(v, out);
    }
  }
  return out;
}

const topicOf = (href) => {
  const q = href.split('?')[1] || '';
  return new URLSearchParams(q).get('topic');
};

test('CONTACT_INTENTS keys are read from contact.ts', () => {
  assert.ok(INTENT_KEYS.has('lab') && INTENT_KEYS.has('partners') && INTENT_KEYS.has('advise'));
  assert.equal(INTENT_KEYS.size, 8);
});

for (const [source, pages] of [['data/productPages.js', PRODUCT_PAGES], ['lib/siteDoors.js', DOORS]]) {
  for (const [slug, page] of Object.entries(pages)) {
    if (!EXPECTED[slug]) continue;
    test(`${source} ${slug}: every Contact link names a topic the door maps to`, () => {
      for (const href of contactLinks(page)) {
        const topic = topicOf(href);
        assert.ok(topic, `${slug} links bare ${href}`);
        assert.ok(INTENT_KEYS.has(topic), `${slug} links unknown topic ${topic}`);
        assert.ok(EXPECTED[slug].includes(topic), `${slug} opens ${topic}, expected one of ${EXPECTED[slug]}`);
      }
    });
  }
}

test('the three doors WEB-03 names open their own topic', () => {
  const pp = (slug) => contactLinks(PRODUCT_PAGES[slug]).map(topicOf);
  assert.ok(pp('founders').includes('lab'));
  assert.ok(pp('service-partners').includes('partners'));
  assert.ok(pp('advisors').length >= 4 && pp('advisors').every((t) => t === 'advise'));
});
