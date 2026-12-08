/**
 * D9759 (#9759, canvas D7809-p3, board RCE-01) — the saved competitive-context form.
 *
 * The form is mounted with `fetch` stubbed, so every request goes through the real client
 * (`frontend/src/lib/api/researchCompetitiveContexts.js`) and `request()`, and every answer has the
 * shape `routes/research_competitive_contexts.ts` returns: a create, a versioned edit, a stale update
 * (409 `context_changed` with `current_version`), a refusal, a failed save with Try again, a failed
 * read with Try again, the criteria by keyboard, and the leave guard. Every name is invented.
 *
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/competitive_context_form_9759.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import React from 'react';
import { act } from 'react';
import CompetitiveContextForm, {
  CRITERIA, LIMITS, bodyFrom, changedKeys, countryCodes, draftFrom, mergeDraft, moveItem,
} from '../src/pages/research/CompetitiveContextForm.jsx';
import { mountContracts } from './_contracts_dom.mjs';

const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
const textOf = (n) => (n.nodeType === 3 ? n.textContent || '' : n.childNodes?.length ? n.childNodes.map(textOf).join('') : n.textContent || '');
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const refusal = (status, code, message, extra = {}) => json({ ...extra, error: code, message, detail: message }, status);
const BASE = '/api/research/competitive-contexts';
const SUBJECT = { uid: 'q90410231', name: '[Halden Grid]' };

/** A context as `contextDto` answers it. */
const dto = (over = {}) => ({
  uid: 'ctx0a1b2c3', name: '[Utility storage buyers · Nordics]', product: null,
  directory_record: { uid: SUBJECT.uid, state: 'served', name: SUBJECT.name },
  buyer: '[Regional utilities]', customer_segment: '[50 to 500 MW portfolios]',
  customer_problem: '[Evening peak load]', use_case: '[4-hour storage]', customer_countries: ['SE', 'NO'],
  business_model: '[Hardware sale]', delivery_model: '[Installed by integrators]',
  purpose: '[Pick three competitors to brief the board]', market_slug: 'grid-storage',
  criteria: ['buyer', 'use_case', 'delivery_model'], version: 2,
  created_at: '2026-11-18 16:20:00', updated_at: '2026-11-18 16:20:00', ...over,
});

async function mount(props, answer) {
  const calls = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (u, init = {}) => {
    const url = new URL(String(u), 'http://x');
    const call = { method: init.method || 'GET', path: url.pathname + url.search, body: init.body ? JSON.parse(init.body) : null };
    calls.push(call);
    if (url.pathname === '/api/auth/me') return json({ id: 4 });
    return answer(call, calls);
  };
  const saved = [];
  const closed = [];
  const m = await mountContracts(React.createElement(CompetitiveContextForm, {
    onSaved: (c) => saved.push(c), onClose: () => closed.push(true), ...props,
  }), '/research/companies?tab=analyses');
  const settle = async () => { for (let i = 0; i < 6; i += 1) await m.flush(); };
  await settle();
  const all = () => m.nodes();
  const field = (k) => all().find((n) => typeof m.props(n)?.id === 'string' && m.props(n).id.endsWith(`-${k}`) && ['INPUT', 'TEXTAREA', 'SELECT'].includes(n.tagName));
  const button = (label) => all().find((n) => n.tagName === 'BUTTON' && (textOf(n).trim() === label || m.props(n)?.['aria-label'] === label));
  const testId = (t) => all().find((n) => m.props(n)?.['data-testid'] === t);
  const type = async (k, value) => {
    const n = field(k);
    if (!n) throw new Error(`Missing field ${k}`);
    await act(async () => { m.props(n).onChange({ target: { value } }); });
  };
  const press = async (label) => {
    const n = button(label);
    if (!n) throw new Error(`Missing button ${label}`);
    assert.notEqual(m.props(n).disabled, true, `${label} is disabled`);
    await act(async () => { m.props(n).onClick({ stopPropagation() {}, preventDefault() {} }); });
    await settle();
  };
  const submit = async () => {
    const form = all().find((n) => n.tagName === 'FORM');
    await act(async () => { m.props(form).onSubmit({ preventDefault() {} }); });
    await settle();
  };
  const value = (k) => m.props(field(k)).value;
  const done = async () => { await m.unmount(); globalThis.fetch = original; };
  return { ...m, calls, saved, closed, settle, field, button, testId, type, press, submit, value, done };
}

test('the criteria are the Worker\'s twelve attributes, in its order and words, and the limits are its limits', () => {
  const src = read('cloudflare-worker/src/services/researchCompanyFacts.ts');
  const list = /COMPANY_FACT_ATTRIBUTES = Object\.freeze\(\[([\s\S]*?)\]/.exec(src)[1].match(/'([a-z_]+)'/g).map((s) => s.slice(1, -1));
  assert.deepEqual(CRITERIA.map(([k]) => k), list);
  for (const [k, label] of CRITERIA) assert.match(src, new RegExp(`\\b${k}: '${label}'`));
  const ctx = read('cloudflare-worker/src/services/competitiveContexts.ts');
  for (const k of ['name', 'customer_segment', 'customer_problem', 'use_case', 'delivery_model', 'purpose']) {
    assert.match(ctx, new RegExp(`\\b${k}: ${LIMITS[k]},`), k);
  }
  const studies = read('cloudflare-worker/src/routes/research_studies.ts');
  assert.match(studies, new RegExp(`product: ${LIMITS.product}, product_boundary`));
  assert.match(studies, new RegExp(`business_model: ${LIMITS.business_model}, decision`));
  assert.match(studies, new RegExp(`name: 120, buyer: ${LIMITS.buyer},`));
});

test('the body is every field the Worker reads; a directory company sends its uid and no product', () => {
  assert.deepEqual(countryCodes(' se, no;fi  SE '), ['SE', 'NO', 'FI']);
  const d = draftFrom(dto());
  assert.equal(d.productMode, 'record');
  assert.deepEqual(bodyFrom({ ...d, product: '[typed but hidden]' }), {
    name: '[Utility storage buyers · Nordics]', product: null, directory_record_uid: SUBJECT.uid,
    buyer: '[Regional utilities]', customer_segment: '[50 to 500 MW portfolios]', customer_problem: '[Evening peak load]',
    use_case: '[4-hour storage]', customer_countries: ['SE', 'NO'], business_model: '[Hardware sale]',
    delivery_model: '[Installed by integrators]', purpose: '[Pick three competitors to brief the board]',
    market_slug: 'grid-storage', criteria: ['buyer', 'use_case', 'delivery_model'],
  });
  const typed = bodyFrom({ ...d, productMode: 'typed', product: '  [Our storage unit] ', buyer: '   ' });
  assert.equal(typed.product, '[Our storage unit]');
  assert.equal(typed.directory_record_uid, null);
  assert.equal(typed.buyer, null);
  // A new context with no subject names a typed product.
  assert.equal(draftFrom(null).productMode, 'typed');
  assert.equal(draftFrom(null, SUBJECT).record.uid, SUBJECT.uid);
});

test('the merge keeps what the member changed and takes the rest, the tracked market included, from the newer version', () => {
  const was = draftFrom(dto());
  const mine = { ...was, purpose: '[Brief the board in December]' };
  const next = draftFrom(dto({ version: 3, buyer: '[Grid operators]', purpose: '[Pick four]', market_slug: 'storage-b' }));
  const merged = mergeDraft(mine, was, next);
  assert.equal(merged.purpose, '[Brief the board in December]');
  assert.equal(merged.buyer, '[Grid operators]');
  assert.equal(merged.market_slug, 'storage-b');
  assert.deepEqual(changedKeys(mine, was), ['purpose']);
  assert.deepEqual(changedKeys({ ...was, countries: 'se,  no' }, was), []);
  assert.deepEqual(moveItem(['a', 'b', 'c'], 0, 2), ['b', 'c', 'a']);
  assert.deepEqual(moveItem(['a', 'b', 'c'], 2, -4), ['c', 'a', 'b']);
});

test('every field has a label tied to it, and the sheet is named for what it does', async () => {
  const t = await mount({ subject: SUBJECT }, () => json({}, 500));
  try {
    const labels = t.nodes().filter((n) => n.tagName === 'LABEL' && t.props(n)?.htmlFor).map((n) => [textOf(n).replace(/\s*\*$/, '').trim(), t.props(n).htmlFor]);
    const byText = Object.fromEntries(labels);
    for (const [label, key] of [['Name', 'name'], ['Target buyer', 'buyer'], ['Customer segment', 'segment'], ['Customer problem', 'problem'],
      ['Use case', 'usecase'], ['Geography · customer countries', 'countries'], ['Business model', 'business'], ['Delivery model', 'delivery'],
      ['Purpose of this research', 'purpose'], ['Add a criterion', 'add']]) {
      assert.ok(byText[label], `label ${label}`);
      assert.equal(byText[label], t.props(t.field(key)).id, label);
    }
    assert.equal(t.props(t.field('name')).required, true);
    const dialog = t.nodes().find((n) => t.props(n)?.role === 'dialog');
    assert.equal(textOf(t.nodes().find((n) => n.tagName === 'H2')), 'Create a context');
    assert.ok(t.props(dialog)['aria-labelledby']);
    const radios = t.nodes().filter((n) => n.tagName === 'INPUT' && t.props(n).type === 'radio');
    assert.deepEqual(radios.map((n) => [t.props(n).value, t.props(n).checked]), [['typed', false], ['record', true]]);
    assert.match(textOf(t.testId('ctx-record')), /\[Halden Grid\]/);
    // The save button submits the form it sits outside of.
    const form = t.nodes().find((n) => n.tagName === 'FORM');
    const save = t.button('Save context');
    assert.equal(t.props(save).type, 'submit');
    assert.equal(t.props(save).form, t.props(form).id);
  } finally { await t.done(); }
});

test('a create sends the client\'s POST and hands the saved context to the parent', async () => {
  const t = await mount({ subject: SUBJECT }, (call) => {
    if (call.method === 'POST' && call.path === BASE) return json(dto({ ...call.body, uid: 'ctxnew01', version: 1, directory_record: { uid: SUBJECT.uid, state: 'served', name: SUBJECT.name }, customer_countries: call.body.customer_countries }), 201);
    return json({}, 500);
  });
  try {
    await t.type('name', '[Utility storage buyers]');
    await t.type('buyer', '[Regional utilities]');
    await t.type('countries', 'se, no');
    await act(async () => { t.props(t.field('add')).onChange({ target: { value: 'pricing_model' } }); });
    await t.press('Add criterion');
    await t.submit();
    const post = t.calls.find((c) => c.method === 'POST');
    assert.equal(post.path, BASE);
    assert.equal(post.body.name, '[Utility storage buyers]');
    assert.equal(post.body.directory_record_uid, SUBJECT.uid);
    assert.equal(post.body.product, null);
    assert.deepEqual(post.body.customer_countries, ['SE', 'NO']);
    assert.deepEqual(post.body.criteria, ['pricing_model']);
    assert.equal('version' in post.body, false);
    assert.equal(t.saved.length, 1);
    assert.equal(t.saved[0].uid, 'ctxnew01');
    assert.match(textOf(t.testId('ctx-saved')), /Saved as version 1\./);
    assert.match(t.text(), /Edit context · \[Utility storage buyers\]/);
    assert.match(t.text(), /Version 1 → saves as 2/);
  } finally { await t.done(); }
});

test('an edit names the version it read and sends back the field the sheet does not draw', async () => {
  const t = await mount({ context: dto() }, (call) => {
    if (call.method === 'PUT') return json(dto({ ...call.body, version: 3 }));
    return json({}, 500);
  });
  try {
    assert.match(t.text(), /Version 2 → saves as 3/);
    assert.match(t.text(), /Runs already saved keep version 2\./);
    await t.type('purpose', '[Brief the board in December]');
    assert.match(t.text(), /Unsaved · 1 change/);
    await t.submit();
    const put = t.calls.find((c) => c.method === 'PUT');
    assert.equal(put.path, `${BASE}/ctx0a1b2c3`);
    assert.equal(put.body.version, 2);
    assert.equal(put.body.purpose, '[Brief the board in December]');
    assert.equal(put.body.market_slug, 'grid-storage');
    assert.deepEqual(put.body.criteria, ['buyer', 'use_case', 'delivery_model']);
    assert.equal(t.saved[0].version, 3);
    assert.match(t.text(), /Version 3 → saves as 4/);
    assert.doesNotMatch(t.text(), /Unsaved/);
  } finally { await t.done(); }
});

test('a stale update keeps the member\'s text, shows the Worker\'s reason and version N beside it, and Reload merges', async () => {
  const STALE = 'This context changed since you read it. Read it again before saving.';
  const v3 = dto({ version: 3, buyer: '[Grid operators]', purpose: '[Pick four competitors]' });
  let puts = 0;
  const t = await mount({ context: dto() }, (call) => {
    if (call.method === 'PUT') {
      puts += 1;
      return puts === 1 ? refusal(409, 'context_changed', STALE, { current_version: 3 }) : json(dto({ ...call.body, version: 4 }));
    }
    if (call.method === 'GET' && call.path === `${BASE}/ctx0a1b2c3`) return json(v3);
    return json({}, 500);
  });
  try {
    await t.type('purpose', '[Brief the board in December]');
    await t.submit();
    const box = t.testId('ctx-conflict');
    assert.ok(box, 'conflict drawn');
    assert.match(textOf(box), /Not saved\. This context changed since you opened it\./);
    assert.ok(textOf(box).includes(`The Worker returned: “${STALE}”`));
    const alert = t.nodes().find((n) => t.props(n)?.role === 'alert' && textOf(n).includes(STALE));
    assert.ok(alert, 'the refusal is an alert');
    assert.equal(t.value('purpose'), '[Brief the board in December]');
    assert.equal(t.saved.length, 0);
    const compare = textOf(t.testId('ctx-compare'));
    assert.match(compare, /Purpose of this research · your text, not saved\[Brief the board in December\]/);
    assert.match(compare, /Purpose of this research · version 3\[Pick four competitors\]/);
    await t.press('Reload version 3');
    assert.equal(t.value('purpose'), '[Brief the board in December]');
    assert.equal(t.value('buyer'), '[Grid operators]');
    assert.match(t.text(), /Version 3 → saves as 4/);
    await t.submit();
    const second = t.calls.filter((c) => c.method === 'PUT')[1];
    assert.equal(second.body.version, 3);
    assert.equal(second.body.purpose, '[Brief the board in December]');
    assert.equal(second.body.buyer, '[Grid operators]');
    assert.equal(t.saved[0].version, 4);
  } finally { await t.done(); }
});

test('a failed save keeps the input, says the Worker\'s reason and Try again sends it again', async () => {
  let puts = 0;
  const t = await mount({ context: dto() }, (call) => {
    if (call.method === 'PUT') {
      puts += 1;
      return puts === 1 ? refusal(503, 'context_save_failed', '[The store did not answer.]') : json(dto({ ...call.body, version: 3 }));
    }
    return json({}, 500);
  });
  try {
    await t.type('usecase', '[Peak shaving]');
    await t.submit();
    const failed = textOf(t.testId('ctx-failed'));
    assert.match(failed, /Not saved/);
    assert.match(failed, /What you typed is kept in the form\./);
    assert.ok(failed.includes('The Worker returned: “[The store did not answer.]”'));
    assert.equal(t.value('usecase'), '[Peak shaving]');
    await t.press('Try again');
    assert.equal(puts, 2);
    assert.equal(t.calls.filter((c) => c.method === 'PUT')[1].body.use_case, '[Peak shaving]');
    assert.equal(Boolean(t.testId('ctx-failed')), false);
    assert.equal(t.saved.length, 1);
  } finally { await t.done(); }
});

test('a save the connection drops says so, and a refused field shows the Worker\'s sentence with the input kept', async () => {
  let n = 0;
  const t = await mount({ context: dto() }, (call) => {
    if (call.method === 'PUT') {
      n += 1;
      if (n === 1) throw new TypeError('network down');
      return refusal(400, 'invalid_customer_country', 'Each customer country is a two-letter country code from the country list.');
    }
    return json({}, 500);
  });
  try {
    await t.type('countries', 'SE, XX');
    await t.submit();
    assert.match(textOf(t.testId('ctx-failed')), /The connection failed before the Worker answered\./);
    await t.submit();
    assert.equal(Boolean(t.testId('ctx-failed')), false);
    assert.ok(textOf(t.testId('ctx-refused')).includes('“Each customer country is a two-letter country code from the country list.”'));
    assert.equal(t.value('countries'), 'SE, XX');
    assert.equal(t.saved.length, 0);
  } finally { await t.done(); }
});

test('a context read by uid that fails says Unavailable with Try again, and the retry opens the form', async () => {
  let gets = 0;
  const t = await mount({ contextUid: 'ctx0a1b2c3' }, (call) => {
    if (call.method === 'GET' && call.path === `${BASE}/ctx0a1b2c3`) {
      gets += 1;
      return gets === 1 ? refusal(503, 'unavailable', '[Down]') : json(dto());
    }
    return json({}, 500);
  });
  try {
    assert.match(t.text(), /Unavailable/);
    assert.equal(Boolean(t.field('name')), false);
    await t.press('Try again');
    assert.equal(gets, 2);
    assert.equal(t.value('name'), '[Utility storage buyers · Nordics]');
  } finally { await t.done(); }
});

test('criteria move by Space, the arrow keys and Space; Escape puts one back; each move is announced', async () => {
  const t = await mount({ context: dto() }, () => json({}, 500));
  try {
    const row = (label) => t.nodes().find((n) => n.tagName === 'LI' && String(t.props(n)['aria-label']).startsWith(label));
    const key = async (label, k) => {
      const n = row(label);
      const ev = { key: k, target: n, currentTarget: n, prevented: false, stopped: false, preventDefault() { this.prevented = true; }, stopPropagation() { this.stopped = true; } };
      await act(async () => { t.props(n).onKeyDown(ev); });
      return ev;
    };
    const order = () => t.nodes().filter((n) => n.tagName === 'LI').map((n) => String(t.props(n)['aria-label']).split(',')[0]);
    const said = () => textOf(t.testId('ctx-announce'));
    assert.equal(t.props(row('Buyer')).tabIndex, 0);
    await key('Buyer', ' ');
    assert.match(said(), /Buyer lifted, position 1 of 3/);
    assert.equal(t.props(row('Buyer'))['data-lifted'], 'true');
    await key('Buyer', 'ArrowDown');
    assert.deepEqual(order(), ['Use case', 'Buyer', 'Delivery model']);
    assert.equal(said(), 'Buyer, moved to position 2 of 3.');
    await key('Buyer', ' ');
    assert.equal(said(), 'Buyer, dropped at position 2 of 3.');
    await key('Delivery model', ' ');
    await key('Delivery model', 'ArrowUp');
    assert.deepEqual(order(), ['Use case', 'Delivery model', 'Buyer']);
    const esc = await key('Delivery model', 'Escape');
    assert.equal(esc.prevented, true, 'Escape cancels the move, not the sheet');
    assert.deepEqual(order(), ['Use case', 'Buyer', 'Delivery model']);
    assert.match(said(), /Delivery model, move cancelled\. Back at position 3 of 3\./);
    // An arrow key on a row that is not lifted does nothing.
    await key('Use case', 'ArrowDown');
    assert.deepEqual(order(), ['Use case', 'Buyer', 'Delivery model']);
    await t.press('Move Use case down');
    assert.deepEqual(order(), ['Buyer', 'Use case', 'Delivery model']);
    assert.equal(t.props(t.button('Move Buyer up')).disabled, true);
    await t.press('Remove Delivery model');
    assert.deepEqual(order(), ['Buyer', 'Use case']);
    assert.match(t.text(), /2 of 12 · ordered/);
  } finally { await t.done(); }
});

test('leaving with unsaved changes asks first, Stay keeps the form, and a clean sheet closes at once', async () => {
  const t = await mount({ context: dto() }, () => json({}, 500));
  try {
    await t.press('Cancel');
    assert.equal(t.closed.length, 1);
    await t.type('name', '[Renamed]');
    await t.press('Cancel');
    assert.equal(t.closed.length, 1);
    assert.match(textOf(t.testId('ctx-leave')), /Leave without saving\? 1 change to this context is lost\./);
    await t.press('Stay');
    assert.equal(Boolean(t.testId('ctx-leave')), false);
    assert.equal(t.value('name'), '[Renamed]');
    await t.press('Cancel');
    await t.press('Leave');
    assert.equal(t.closed.length, 2);
  } finally { await t.done(); }
});
