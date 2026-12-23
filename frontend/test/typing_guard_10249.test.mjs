/**
 * D10249 (#10249): the service-worker update reload waits while a field holds
 * unsaved typing. `scripts/check-reload-loop.mjs` proves it in a browser with a
 * real second version; this pins the rules on stand-in elements.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { hasUnsavedTyping, watchTyping } from '../src/lib/typingGuard.js';
import { setCaptureProbe, whenIdle } from '../src/lib/captureGuard.js';

function page(t) {
  const on = {};
  const stop = watchTyping({
    addEventListener: (type, fn) => { on[type] = fn; },
    removeEventListener: (type, fn) => { if (on[type] === fn) delete on[type]; },
  });
  t.after(stop);
  return { on, stop, focus: (el) => on.focusin({ target: el }), input: (el) => on.input({ target: el }) };
}
const field = (o = {}) => ({ tagName: 'INPUT', type: 'text', value: '', isConnected: true, ...o });

test('a field holds the reload from the first character until it is empty again', (t) => {
  const p = page(t); const el = field();
  p.focus(el);
  assert.equal(hasUnsavedTyping(), false, 'focus alone is not typing');
  el.value = 'h'; p.input(el);
  assert.equal(hasUnsavedTyping(), true);
  el.value = '';
  assert.equal(hasUnsavedTyping(), false, 'a form that reset after sending releases it');
  el.value = 'again'; p.input(el);
  assert.equal(hasUnsavedTyping(), true, 'typing again holds it again');
});

test('a prefilled field counts when it differs from what it held, cleared included', (t) => {
  const p = page(t); const el = field({ value: 'Acme' });
  p.focus(el);
  el.value = ''; p.input(el);
  assert.equal(hasUnsavedTyping(), true, 'deleting a saved value is an unsaved edit');
  p.focus(el);
  assert.equal(hasUnsavedTyping(), true, 'coming back to the field does not make the edit its baseline');
  el.value = 'Acme';
  assert.equal(hasUnsavedTyping(), false);
});

test('leaving the page releases it', (t) => {
  const p = page(t); const el = field({ tagName: 'TEXTAREA', type: 'textarea' });
  p.focus(el); el.value = 'draft'; p.input(el);
  assert.equal(hasUnsavedTyping(), true);
  el.isConnected = false;
  assert.equal(hasUnsavedTyping(), false);
});

test('an editor counts by its text, and an edit reported inside it belongs to it', (t) => {
  const p = page(t);
  const host = { tagName: 'DIV', isContentEditable: true, textContent: 'Hello', isConnected: true };
  host.closest = () => host;
  const inner = { tagName: 'P', isContentEditable: true, closest: () => host };
  p.focus(host);
  host.textContent = 'Hello there'; p.input(inner);
  assert.equal(hasUnsavedTyping(), true);
  host.textContent = 'Hello';
  assert.equal(hasUnsavedTyping(), false);
});

test('a checkbox and a choice count, with or without a focus event', (t) => {
  const p = page(t);
  const box = field({ type: 'checkbox', checked: false, value: 'on' });
  box.checked = true; p.input(box);
  assert.equal(hasUnsavedTyping(), true, 'clicked without focus');
  box.checked = false;
  assert.equal(hasUnsavedTyping(), false);
  const select = { tagName: 'SELECT', type: 'select-one', value: 'a', isConnected: true };
  p.focus(select); select.value = 'b'; p.input(select);
  assert.equal(hasUnsavedTyping(), true);
});

test('a search box and anything that is not a field never hold it', (t) => {
  const p = page(t);
  for (const el of [field({ type: 'search' }), field({ type: 'submit' }), { tagName: 'DIV', isConnected: true, textContent: '' }]) {
    p.focus(el); el.value = 'x'; el.textContent = 'x'; p.input(el);
    assert.equal(hasUnsavedTyping(), false, el.type || el.tagName);
  }
});

test('stopping the watch lets go', (t) => {
  const p = page(t); const el = field();
  p.focus(el); el.value = 'x'; p.input(el);
  p.stop();
  assert.equal(hasUnsavedTyping(), false);
  assert.deepEqual(Object.keys(p.on), []);
});

test('the reload waits for typing and for a recording, whichever ends last', (t) => {
  t.after(() => setCaptureProbe(null));
  let capturing = true; let typing = true; let ran = 0;
  setCaptureProbe(() => capturing);
  const timers = [];
  whenIdle(() => { ran += 1; }, { setTimer: (f) => timers.push(f), alsoBusy: () => typing });
  const tick = () => timers.shift()();
  capturing = false; tick();
  assert.equal(ran, 0, 'still typing');
  capturing = true; typing = false; tick();
  assert.equal(ran, 0, 'still recording');
  capturing = false; tick();
  assert.equal(ran, 1);
  assert.equal(timers.length, 0);
});
