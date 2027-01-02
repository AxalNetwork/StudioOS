/**
 * D10249 (#10249): whether a field holds something the person typed and would
 * lose if the page reloaded now. The service-worker update reload waits on it
 * (`lib/pwa.js`), as it already waits on a recording (`lib/captureGuard.js`).
 *
 * A field counts while it is on the page and differs from what it held when the
 * person reached it. Undoing the edit, a form that resets after sending, or
 * leaving the page releases it. A field that was saved but stays on screen still
 * counts: the page cannot tell saved from unsaved, and waiting costs nothing
 * except staying on the old build until the next navigation.
 *
 * React's controlled inputs make `defaultValue` useless for this, so the value
 * is read when focus arrives. Search boxes are left out: nothing is lost with
 * them, and the ones in the app shell outlive every page. Only a boolean leaves
 * this file; no value is stored outside this tab's memory.
 */
const SKIPPED_TYPES = new Set(['search', 'button', 'submit', 'reset', 'image', 'hidden']);
const baseline = new WeakMap();
const edited = new Set();

function fieldOf(target) {
  if (!target || !target.tagName) return null;
  const tag = String(target.tagName).toUpperCase();
  if (tag === 'INPUT') return SKIPPED_TYPES.has(String(target.type || 'text').toLowerCase()) ? null : target;
  if (tag === 'TEXTAREA' || tag === 'SELECT') return target;
  if (!target.isContentEditable) return null;
  // Focus lands on the editing host; an edit may be reported from a node inside it.
  return target.closest?.('[contenteditable]:not([contenteditable="false"])') || target;
}

function contentOf(el) {
  const type = String(el.type || '').toLowerCase();
  if (type === 'checkbox' || type === 'radio') return !!el.checked;
  return el.isContentEditable ? el.textContent || '' : el.value;
}

/** What an edited field held before, when no focus event was seen: some browsers do not focus a clicked checkbox. */
function unseenBaseline(el) {
  const now = contentOf(el);
  return typeof now === 'boolean' ? !now : '';
}

/** Start watching a document's fields. Returns a function that stops. */
export function watchTyping(doc = document) {
  const onFocus = (e) => {
    const el = fieldOf(e.target);
    if (el && !baseline.has(el)) baseline.set(el, contentOf(el));
  };
  const onInput = (e) => {
    const el = fieldOf(e.target);
    if (!el) return;
    if (!baseline.has(el)) baseline.set(el, unseenBaseline(el));
    edited.add(el);
  };
  doc.addEventListener('focusin', onFocus, true);
  doc.addEventListener('input', onInput, true);
  return () => {
    doc.removeEventListener('focusin', onFocus, true);
    doc.removeEventListener('input', onInput, true);
    edited.clear();
  };
}

export function hasUnsavedTyping() {
  for (const el of edited) {
    if (el.isConnected && contentOf(el) !== baseline.get(el)) return true;
    edited.delete(el);
  }
  return false;
}
