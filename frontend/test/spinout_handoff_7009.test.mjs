/**
 * D7009 part 2 (#7009): the application stage strip on /register and /spinout-lab/apply, to the #6979 canvas (WB-03 at
 * 1440, WB-06 at 390): the context line, the five stages with the current one marked, the cohort in every state of its
 * read, and the starting point the applicant can change. Also WB-08's focus and contrast rules, held in the stylesheet;
 * `tests/visual/spinout_lab_7009.spec.mjs` measures them in a browser.
 *
 * Every cohort value is synthetic.
 *
 * Run with:
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/spinout_handoff_7009.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import React, { act } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { h, mountForm, propsOf, textOf } from './_form_d695.mjs';
import ApplyStageStrip, { RegisterStageStrip } from '../src/components/spinout/ApplyStageStrip.jsx';
import SpinoutLabApplyPage from '../src/pages/SpinoutLabApplyPage.jsx';
import AuthShell from '../src/components/auth/AuthShell.jsx';
import { SPINOUT_LAB_SIGNUP } from '../src/lib/registerCopy.js';
import { START_POINTS, cohortRecordFromBrief } from '../src/lib/spinoutLab.js';
import { LAB_TRACKS } from '../src/lib/spinoutLabArsenal.js';
import { START_POINTS as PAGE_POINTS } from '../src/components/spinout/LabPublic.jsx';
import { MemoryRouter } from 'react-router-dom';

const src = (p) => readFileSync(new URL(`../src/${p}`, import.meta.url), 'utf8');
const BRIEF = {
  applications_open: true, zone: 'America/New_York', places_unreadable: false,
  cohort: { name: 'March 2031', start_date: '2031-03-01T05:00:00Z', end_date: '2031-03-29T04:00:00Z', close_at: '2031-02-23T04:59:00Z', places: 17 },
};
const OPEN = { status: 'ok', cohort: cohortRecordFromBrief(BRIEF), retry() {} };
const CLOSED = { status: 'ok', cohort: cohortRecordFromBrief({ applications_open: false, cohort: { name: null, places: 17 } }), retry() {} };
const FAILED = { status: 'error', cohort: null, retry() {} };
const LOADING = { status: 'loading', cohort: null, retry() {} };
const strip = (props) => renderToStaticMarkup(h(ApplyStageStrip, { stage: 1, read: OPEN, track: 'fit', ...props }));
const plain = (html) => html.replace(/<svg.*?<\/svg>/g, '').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
const part = (html, id) => { const at = html.indexOf(`data-testid="${id}"`); return at < 0 ? '' : html.slice(at); };
const items = (html) => [...part(html, 'apply-stages').matchAll(/<li([^>]*)>(.*?)<\/li>/g)].map((m) => ({ current: /aria-current="step"/.test(m[1]), text: plain(m[2]) }));

test('the five stages are the sign-up\'s own (D6989), in order, with the current one marked and the done ones said', () => {
  assert.equal(SPINOUT_LAB_SIGNUP.stages.length, 5);
  const one = items(strip({ stage: 1 }));
  assert.deepEqual(one.map((i) => i.text), SPINOUT_LAB_SIGNUP.stages.map((s, i) => `${i + 1}${s}`));
  assert.deepEqual(one.map((i) => i.current), [true, false, false, false, false]);
  const three = items(strip({ stage: 3 }));
  assert.deepEqual(three.map((i) => i.current), [false, false, true, false, false]);
  assert.deepEqual(three.map((i) => i.text), SPINOUT_LAB_SIGNUP.stages.map((s, i) => (i < 2 ? `✓Done: ${s}` : `${i + 1}${s}`)));
  assert.match(strip({}), /<ol aria-label="Applying to Spin-Out Lab"/);
});

test('on a phone the stages are one line, above the context line, and the list is hidden (WB-06)', () => {
  const html = strip({ stage: 3 });
  assert.match(plain(part(html, 'apply-stage-line').split('</p>')[0].replace(/^[^>]*>/, '')), /^Step 3 of 5 · Complete your application$/);
  assert.match(html, /<p class="[^"]*\bsm:hidden\b[^"]*" data-testid="apply-stage-line"/);
  assert.match(html, /<ol [^>]*class="[^"]*\bhidden\b[^"]*\bsm:grid\b[^"]*"/);
  assert.ok(html.indexOf('apply-stage-line') < html.indexOf('apply-stage-context'));
});

test('the context line names the open cohort as the record does, and the starting point in the Lab page\'s words', () => {
  const ctx = plain(part(strip({}), 'apply-stage-context').split('<ol')[0].replace(/^[^>]*>/, ''));
  assert.equal(ctx, 'You are applying to Spin-Out Lab · March 2031 · Starting point: Company formed, still finding customers');
  assert.equal(PAGE_POINTS, START_POINTS, 'one list of words');
  assert.deepEqual(START_POINTS.map((p) => p.id), LAB_TRACKS.map((t) => t.id));
  assert.match(plain(strip({ track: null })), /Starting point: Not recorded/, 'none carried is not one chosen for them');
});

test('a failed read says Unavailable with Try again, never closed; a closed one says so; a loading one names nothing', () => {
  const failed = plain(strip({ read: FAILED }));
  assert.match(failed, /Spin-Out Lab · Unavailable Try again · Starting point/);
  assert.doesNotMatch(failed, /closed|March 2031/);
  const closed = plain(strip({ read: CLOSED }));
  assert.match(closed, /Applications are closed\. The next cohort date is not set yet\./);
  assert.doesNotMatch(closed, /Unavailable|March 2031|17/);
  const named = { ...CLOSED, cohort: { ...CLOSED.cohort, name: 'March 2031' } };
  assert.doesNotMatch(plain(strip({ read: named })), /March 2031/, 'a closed cohort is not named as the one applied to');
  const loading = strip({ read: LOADING });
  assert.match(loading, /aria-busy="true"/);
  assert.doesNotMatch(plain(loading), /Unavailable|closed|March 2031/);
  assert.doesNotMatch(plain(strip({})), /Unavailable|closed|Try again/);
});

test('Try again on the strip reads the cohort again', async () => {
  let reads = 0;
  const m = await mountForm(h(ApplyStageStrip, { stage: 1, read: { ...FAILED, retry: () => { reads += 1; } }, track: 'fit' }));
  try { await m.click('Try again'); assert.equal(reads, 1); } finally { await m.unmount(); }
});

test('only the application offers Change; it opens the three points as radios in place, and a choice updates the chip', async () => {
  assert.doesNotMatch(strip({}), /apply-stage-change|<input/, '/register shows the point as text');
  const picked = [];
  let track = 'form';
  const el = () => h(ApplyStageStrip, { stage: 3, read: OPEN, track, onTrack: (id) => { picked.push(id); track = id; } });
  const m = await mountForm(el());
  try {
    const change = () => m.by('apply-stage-change');
    assert.equal(textOf(change()), 'Change starting point');
    assert.equal(propsOf(change())['aria-expanded'], false);
    assert.equal(m.by('apply-stage-change-list'), undefined, 'the list is closed until asked for');
    await m.click('Change starting point');
    assert.equal(propsOf(change())['aria-expanded'], true);
    const list = m.by('apply-stage-change-list');
    assert.equal(propsOf(change())['aria-controls'], propsOf(list).id);
    const radios = m.nodes().filter((n) => n.tagName === 'INPUT');
    assert.deepEqual(radios.map((r) => [propsOf(r).type, propsOf(r).value, propsOf(r).checked]), [['radio', 'form', true], ['radio', 'fit', false], ['radio', 'line', false]]);
    assert.equal(new Set(radios.map((r) => propsOf(r).name)).size, 1, 'one group, so arrow keys move in it');
    const labels = m.nodes().filter((n) => n.tagName === 'LABEL');
    assert.equal(labels.length, 3);
    for (const l of labels) assert.match(propsOf(l).className, /\bfocus-within:outline-2\b.*\bfocus-within:outline-violet-700\b/, 'the ring is on the option');
    for (const p of START_POINTS) assert.ok(textOf(list).includes(p.title) && textOf(list).includes(p.copy), p.id);
    assert.equal(textOf(list).split('Selected').length - 1, 1, 'the choice is said in words');
    await act(async () => propsOf(radios[2]).onChange({ target: { value: 'line' } }));
    await m.render(el());
    assert.deepEqual(picked, ['line']);
    assert.equal(textOf(m.by('apply-stage-point')), 'Company running, testing a new product');
    assert.match(textOf(m.by('apply-stage-change-list')), /second product\.Selected$/);
  } finally { await m.unmount(); }
});

const reply = (body, status = 200) => ({ ok: status < 400, status, headers: { get: () => 'application/json' }, json: async () => body, text: async () => JSON.stringify(body) });
async function withApi(answers, run) {
  const before = globalThis.fetch;
  const log = [];
  globalThis.fetch = async (url, opts = {}) => {
    const path = String(url).replace(/^.*\/api/, '');
    log.push(`${opts.method || 'GET'} ${path}`);
    return answers[path] ? answers[path]() : reply({}, 404);
  };
  try { return await run(log); } finally { globalThis.fetch = before; }
}

test('/register\'s strip reads the public brief and the starting point inside `next`; an unknown one is not invented', async () => {
  await withApi({ '/spinout-lab/brief': () => reply(BRIEF) }, async (log) => {
    for (const [next, says] of [['/spinout-lab/apply?track=line', /Starting point: Company running, testing a new product/], ['/spinout-lab/apply?track=bogus', /Starting point: Not recorded/], [null, /Starting point: Not recorded/]]) {
      const m = await mountForm(h(RegisterStageStrip, { stage: 1, next }));
      try { await m.flush(); await m.flush(); assert.match(m.text(), /Spin-Out Lab · March 2031/); assert.match(m.text(), says); } finally { await m.unmount(); }
    }
    assert.deepEqual([...new Set(log)], ['GET /spinout-lab/brief']);
  });
});

test('/spinout-lab/apply: stage 3 above the form, one brief read, and Change sets the form\'s own starting point without sending', async () => {
  await withApi({
    '/spinout-lab/brief': () => reply(BRIEF),
    '/spinout-lab/state': () => reply({ admitted: false, applicant: null, application: null }),
    '/spinout-lab/apply/draft': () => reply({ draft: null }),
  }, async (log) => {
    const m = await mountForm(h(SpinoutLabApplyPage));
    try {
      await m.flush(); await m.flush();
      const s = m.by('apply-stage-strip');
      assert.ok(s, 'the strip is drawn');
      assert.match(textOf(s), /Step 3 of 5 · Complete your application/);
      assert.match(textOf(s), /Spin-Out Lab · March 2031/);
      const order = m.nodes();
      assert.ok(order.indexOf(s) < order.indexOf(m.by('apply-rail')), 'above the form');
      assert.equal(log.filter((l) => l.endsWith('/brief')).length, 1, 'the strip and the place count share one read');
      await m.click('Change starting point');
      const fit = m.nodes().find((n) => n.tagName === 'INPUT' && propsOf(n).type === 'radio' && propsOf(n).value === 'fit');
      await act(async () => propsOf(fit).onChange({ target: { value: 'fit' } }));
      assert.equal(textOf(m.by('apply-stage-point')), 'Company formed, still finding customers');
      assert.equal(propsOf(m.by('apply-track-fit'))['aria-pressed'], true, 'the form holds the same choice');
      assert.ok(log.every((l) => l.startsWith('GET ')), 'nothing is sent until the form is submitted');
    } finally { await m.unmount(); }
  });
});

test('/spinout-lab/apply: a failed cohort read reaches the strip as Unavailable, with Try again', async () => {
  let up = false;
  await withApi({
    '/spinout-lab/brief': () => (up ? reply(BRIEF) : reply({ error: 'down' }, 503)),
    '/spinout-lab/state': () => reply({ admitted: false, applicant: null, application: null }),
    '/spinout-lab/apply/draft': () => reply({ draft: null }),
  }, async () => {
    const m = await mountForm(h(SpinoutLabApplyPage));
    try {
      await m.flush(); await m.flush();
      assert.ok(m.by('apply-stage-cohort-unavailable'), 'not left loading');
      up = true;
      const retry = m.nodes().find((n) => n.tagName === 'BUTTON' && textOf(n) === 'Try again');
      await act(async () => propsOf(retry).onClick({ preventDefault() {} }));
      await m.flush(); await m.flush();
      assert.match(textOf(m.by('apply-stage-context')), /Spin-Out Lab · March 2031/);
    } finally { await m.unmount(); }
  });
});

test('/spinout-lab/apply: once an application is in, the status screen replaces the form and its strip', async () => {
  const applicant = { application_id: 41, status: 'pending', submitted_at: '2031-02-07 10:00:00', decided_at: null, withdrawn_at: null, answers: null, answers_recorded: true, pool: null, note: null, interview: null, reapply: null };
  await withApi({
    '/spinout-lab/brief': () => reply(BRIEF),
    '/spinout-lab/state': () => reply({ admitted: false, applicant, application: { id: 41, company_name: 'Synthetic Robotics', status: 'pending', created_at: '2031-02-07 10:00:00' } }),
  }, async () => {
    const m = await mountForm(h(SpinoutLabApplyPage));
    try { await m.flush(); await m.flush(); assert.equal(m.by('apply-rail'), undefined); assert.equal(m.by('apply-stage-strip'), undefined); } finally { await m.unmount(); }
  });
});

test('RegisterPage draws the strip only for a Lab sign-up\'s form, moves to stage 2 at "Check Your Email", and survives a strip that will not load', () => {
  // The page reads `import.meta.env` and cannot be imported here; the browser spec opens it.
  const page = src('pages/RegisterPage.jsx');
  assert.match(page, /top=\{forLab && role\.step === 'form' \? \(\s*<Suspense /);
  assert.match(page, /<RegisterStageStrip stage=\{step === 1 \? 1 : 2\} next=\{nextPath\} \/>/);
  assert.match(page, /import\('\.\.\/components\/spinout\/ApplyStageStrip'\)\s*\.then\(\(m\) => \(\{ default: m\.RegisterStageStrip \}\), \(\) => \(\{ default: \(\) => null \}\)\)/);
  const shell = (props) => renderToStaticMarkup(h(MemoryRouter, null, h(AuthShell, props, h('i', null, 'form'))));
  const withTop = shell({ top: h('u', null, 'strip') });
  assert.ok(withTop.indexOf('</header>') < withTop.indexOf('<u>strip</u>') && withTop.indexOf('<u>strip</u>') < withTop.indexOf('<i>form</i>'), 'between the header and the form');
  assert.doesNotMatch(shell({}), /max-w-\[1072px\]/, 'no other sign-in page gains a band');
});

test('signed out, /spinout-lab/apply goes to the Lab sign-up and comes back to the application with its starting point', () => {
  const app = src('App.jsx');
  assert.match(app, /<Route path="\/spinout-lab\/apply" element=\{user \? authOnly\(<SpinoutLabApplyPage \/>\) : <SpinoutApplySignUp \/>\} \/>/);
  const fn = app.slice(app.indexOf('function SpinoutApplySignUp()'));
  assert.match(fn.slice(0, 400), /encodeURIComponent\(`\/spinout-lab\/apply\$\{loc\.search\}`\)/);
  assert.match(fn.slice(0, 400), /pathname: '\/register', search: `\?lane=founder&product=spinout-lab&next=\$\{next\}`/);
});

/** WCAG contrast of `fg` over `bg`, `fg` with an alpha composited first. */
function ratio(fg, bg, a = 1) {
  const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  const over = rgb(fg).map((v, i) => v * a + rgb(bg)[i] * (1 - a));
  const lum = (c) => { const [r, g, b] = c.map((v) => v / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
  const [hi, lo] = [lum(over), lum(rgb(bg))].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

test('WB-08: the focus ring is lilac on the dark hero and apply band, where the kit\'s violet would not show', () => {
  const css = src('components/spinout/labPublic.css');
  const kit = src('components/site/site.css');
  const tok = (n) => kit.match(new RegExp(`--ax-${n}: (#[0-9a-f]{6})`))[1];
  const rule = css.match(/\.psl \.psl-hero :focus-visible, \.psl \.psl-apply :focus-visible \{ outline-color: var\(--ax-([a-z]+)\); \}/);
  assert.ok(rule, 'the dark bands set their own ring');
  assert.ok(ratio(tok(rule[1]), '#1a1328') >= 3, 'the ring is 3:1 or better on the band');
  assert.ok(ratio(tok('violet'), '#1a1328') < 3, 'the kit ring is not, which is why it is replaced');
  assert.match(css, /\.psl \.psl-sp:focus-visible \{ border-radius: 15px; \}/, 'a focused card keeps its corners');
  assert.match(css, /@media \(max-width: 1060px\) \{\s*\.psl-hero-veil \{ background: rgba\(26,19,40,\.88\); \}/, 'the flat veil from the tablet board down, where the copy spans the artwork');
  for (const cls of ['psl-apply-sp', 'psl-apply-fine', 'psl-coh-fine']) {
    const a = Number(css.match(new RegExp(`\\.${cls} \\{[^}]*color: rgba\\(255,255,255,(\\.\\d+)\\)`))[1]);
    assert.ok(ratio('#ffffff', '#1a1328', a) >= 4.5, `${cls} is 4.5:1 or better`);
    assert.ok(a >= 0.76, `${cls} is at least the canvas's .76`);
  }
});
