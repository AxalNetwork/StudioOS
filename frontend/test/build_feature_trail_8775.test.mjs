/**
 * D8775 part 3 (#8775, BLV01 and BLV20) — the Build overview's first-feature trail.
 *
 *   · the Worker's `trail` drawn as seven stops, each with its words and where the work is;
 *   · the Next card stays the one primary, and the trail links to the feature as text;
 *   · `none` draws nothing; a missing or malformed trail is "could not be read", never an empty trail;
 *   · a stop state the model does not know reads Not yet, never done;
 *   · the phone draws the same stops as a list under the next action.
 *
 * Every name and date is made up.
 *
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/build_feature_trail_8775.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import BuildOverview from '../src/pages/cycles/BuildOverview.jsx';
import { TRAIL_WHERE, featureTrailView } from '../src/pages/cycles/buildOverviewModel.js';

const stop = (key, label, where, state, value) => ({ key, label, where, state, value });
const TRAIL = {
  state: 'ready', current: 'must_have', href: '/build/solution-design/3?project=7',
  feature: { id: 3, title: 'Customer intake form', pain_theme: 'Intake takes a day', hypothesis: 'H2' },
  stops: [
    stop('evidence', 'Evidence', 'in', 'done', 'Intake takes a day · H2'),
    stop('must_have', 'Must-have', 'in', 'current', 'Make it a must-have'),
    stop('builder', 'Builder', 'in', 'not_yet', 'Not yet'),
    stop('brief', 'Brief', 'leaves', 'not_yet', 'Not yet'),
    stop('prototype', 'Prototype', 'outside', 'not_yet', 'Not yet'),
    stop('test', 'Test', 'in', 'not_yet', 'Not yet'),
    stop('pitch', 'Pitch', 'in', 'not_yet', 'Not yet'),
  ],
};
const FOCUS = { rule: 'make_must_have', eyebrow: 'Build · Next', headline: 'Make Customer intake form a must-have.',
  why: 'It answers Intake takes a day and tests H2. It is not on the MVP list yet, so nobody is building it.',
  cta: { label: 'Open the feature', href: '/build/solution-design/3?project=7' }, then: null };
const RAW = { cycle: 'build', figures: [], cards: [], attention: { state: 'ready', items: [] }, plan: { state: 'not_recorded' }, focus: FOCUS, meter: null, index: [], trail: TRAIL };
const render = (raw = RAW, props = {}) => renderToStaticMarkup(h(MemoryRouter, null, h(BuildOverview, {
  raw, data: { cards: [] }, status: 'ready', search: '?project_id=7', onRetry() {}, onRetryCard() {}, ...props,
})));
const block = (html, id) => { const i = html.indexOf(`data-testid="${id}"`); assert.ok(i > 0, id); return html.slice(i, html.indexOf('</li>', i)); };

test('the trail draws seven stops with their words and where the work is; the current stop is marked', () => {
  // Mutation checked: TRAIL_WHERE.leaves changed → the Brief stop's words differ.
  const html = render();
  assert.match(html, /Customer intake form · from evidence to pitch/);
  assert.match(html, /data-testid="build-trail" data-state="ready" data-current="must_have"/);
  assert.match(block(html, 'build-trail-evidence'), /✓.*1 · Evidence.*Intake takes a day · H2.*■ In Axal/s);
  const must = block(html, 'build-trail-must_have');
  assert.match(must, /aria-current="step"/);
  assert.match(must, /◐.*2 · Must-have.*Make it a must-have/s);
  assert.match(block(html, 'build-trail-brief'), /4 · Brief.*Not yet.*↗ Leaves Axal/s);
  assert.match(block(html, 'build-trail-prototype'), /◌ Outside Axal/);
  assert.equal(TRAIL_WHERE.leaves, '↗ Leaves Axal');
});

test('the Next card is still the one primary; the trail links to the feature as text', () => {
  // Mutation checked: the trail link given the PRIMARY class → two primaries.
  const html = render();
  assert.equal((html.match(/class="[^"]*bg-axal-violet px-4[^"]*"/g) || []).length, 1);
  assert.match(html, /data-testid="build-next" data-rule="make_must_have"/);
  const link = html.match(/<a [^>]*data-testid="build-trail-open"[^>]*>([^<]*)<\/a>/);
  assert.ok(link, 'a text link to the feature');
  assert.match(link[0], /href="\/build\/solution-design\/3\?project=7"/);
  assert.equal(link[1], 'Open Customer intake form →');
  assert.doesNotMatch(link[0], /bg-axal-violet px-4/, 'not a primary');
});

test('none draws nothing; a missing or malformed trail could not be read, never an empty trail', () => {
  // Mutation checked: a missing trail read as none → no Unreadable is drawn.
  assert.doesNotMatch(render({ ...RAW, trail: { state: 'none' } }), /data-testid="build-trail"/);
  for (const trail of [undefined, { state: 'unreadable' }, { state: 'ready', stops: [] }, { state: 'ready', feature: { title: 'X' } }]) {
    assert.deepEqual(featureTrailView({ trail }), { state: 'unreadable' }, JSON.stringify(trail));
  }
  const html = render({ ...RAW, trail: { state: 'unreadable' } });
  assert.match(html, /data-testid="build-trail" data-state="unreadable"/);
  assert.match(html, /The first feature&#x27;s trail could not be read|The first feature's trail could not be read/);
});

test('an unknown stop state reads Not yet, never done; an unsafe link is dropped', () => {
  // Mutation checked: unknown states passed through → the stop keeps its "done" words.
  const odd = { ...TRAIL, href: 'https://elsewhere.invalid/x', stops: [stop('evidence', 'Evidence', 'in', 'finished', 'Looks done')] };
  const v = featureTrailView({ trail: odd });
  assert.deepEqual(v.stops.map((s) => [s.state, s.value, s.glyph]), [['not_yet', 'Not yet', '…']]);
  assert.equal(v.href, null);
  assert.equal(v.current, null);
});

test('phone 390 (BLV20): the same stops as a list under the next action, each at least a 44px row', () => {
  const html = render(RAW, { phone: true });
  const i = html.indexOf('data-testid="build-trail"');
  assert.ok(i > html.indexOf('Make Customer intake form a must-have.'), 'under the next action');
  const trail = html.slice(i, html.indexOf('</section>', i));
  assert.match(trail, /grid-cols-1"/, 'one stop per row');
  assert.doesNotMatch(trail, /sm:grid-cols-2/);
  assert.equal((trail.match(/data-testid="build-trail-[a-z_]+" data-state/g) || []).length, 7);
  assert.equal((trail.match(/min-h-\[44px\]/g) || []).length >= 7, true);
});
