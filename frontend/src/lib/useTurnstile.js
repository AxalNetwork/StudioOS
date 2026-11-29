// D9176 (#9176): the Turnstile widget's lifecycle for a public form, shared by
// the contact page, the newsletter forms and the Trust Center, with the state
// those forms never had: `failed`, when the script could not load (an ad
// blocker, a strict network) or `window.turnstile` never arrived.
//
// `startTurnstile` is the lifecycle without React, so it can be tested with a
// fake window and fake timers; `useTurnstile` runs it in an effect. The load
// itself is `loadTurnstile` (lib/turnstile.js), which already rejects with
// 'turnstile: load failed' or 'turnstile: init timeout'. The form's own poll
// (50 tries, 200 ms apart) stays, and now reports its end as a failure too.

import { useEffect, useRef, useState } from 'react';
import { loadTurnstile } from './turnstile';

export const TURNSTILE_SITE_KEY =
  (typeof import.meta !== 'undefined' && import.meta.env && import.meta.env.VITE_TURNSTILE_SITE_KEY) || '';

export const POLL_TRIES = 50;
export const POLL_EVERY_MS = 200;

/**
 * Render the widget into `el` once `window.turnstile` exists. `onToken` gets each token ('' when it
 * expires); `onFailed(reason)` is called once, with 'load' or 'timeout'. Returns a stop function.
 */
export function startTurnstile({ siteKey, el, onToken, onFailed, load = loadTurnstile, win = globalThis.window, tries = POLL_TRIES, every = POLL_EVERY_MS }) {
  let stopped = false;
  let failed = false;
  let widget = null;
  let interval = null;
  const fail = (reason) => {
    if (stopped || failed || widget !== null) return;
    failed = true;
    if (interval) clearInterval(interval);
    onFailed?.(reason);
  };
  const render = () => {
    if (stopped || !el() || !win?.turnstile) return;
    if (widget !== null) { try { win.turnstile.remove(widget); } catch { /* already gone */ } }
    widget = win.turnstile.render(el(), {
      sitekey: siteKey,
      callback: (t) => onToken?.(t),
      'expired-callback': () => onToken?.(''),
      theme: 'light',
    });
  };
  Promise.resolve().then(load).catch(() => fail('load'));
  if (win?.turnstile) {
    render();
  } else {
    let attempts = 0;
    interval = setInterval(() => {
      attempts += 1;
      if (win?.turnstile && el()) { clearInterval(interval); interval = null; render(); }
      else if (attempts >= tries) { clearInterval(interval); interval = null; fail('timeout'); }
    }, every);
  }
  return {
    stop() {
      stopped = true;
      if (interval) clearInterval(interval);
      if (widget !== null) { try { win.turnstile.remove(widget); } catch { /* already gone */ } widget = null; }
    },
    reset() { if (widget !== null) { try { win.turnstile.reset(widget); } catch { /* already gone */ } } },
  };
}

/**
 * The widget for a form, started only while `active`. `required` is whether this build has a site
 * key at all; `failed` says the challenge cannot appear, so the form must say so rather than ask for it.
 */
export function useTurnstile(active, { siteKey = TURNSTILE_SITE_KEY, load = loadTurnstile } = {}) {
  // `options` may be undefined (every route): the defaults are the build's key and the real loader.
  const ref = useRef(null);
  const handle = useRef(null);
  const [token, setToken] = useState('');
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!siteKey || !active) return undefined;
    setFailed(false);
    handle.current = startTurnstile({ siteKey, el: () => ref.current, onToken: setToken, onFailed: () => setFailed(true), load });
    return () => { handle.current?.stop(); handle.current = null; };
  }, [active, siteKey, load]);
  const reset = () => { handle.current?.reset(); setToken(''); };
  return { ref, token, reset, failed: Boolean(siteKey) && failed, required: Boolean(siteKey) };
}
