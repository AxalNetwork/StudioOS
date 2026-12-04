/** D9206 (#9206): the once-only provider-return marker, with no connector model dependency. */
const SIGN_IN_FROM = 'axal.connectors.signInFrom';
const SIGN_IN_TTL_MS = 15 * 60_000;
const FROM_KEYS = new Set(['teams']);

function session() {
  try { return typeof sessionStorage === 'undefined' ? null : sessionStorage; } catch { return null; }
}

/** Remember, for this tab only, that a Microsoft sign-in began on the Teams page. */
export function markSignInFrom(key, now = Date.now(), store = session()) {
  if (!store || !FROM_KEYS.has(key)) return;
  try { store.setItem(SIGN_IN_FROM, JSON.stringify({ key, at: now })); } catch { /* the return lands on Microsoft 365's page instead */ }
}

/** The page a Microsoft sign-in began on, read once and forgotten; null when none, stale or unreadable. */
export function takeSignInFrom(now = Date.now(), store = session()) {
  if (!store) return null;
  let raw = null;
  try { raw = store.getItem(SIGN_IN_FROM); store.removeItem(SIGN_IN_FROM); } catch { return null; }
  try {
    const v = JSON.parse(raw || 'null');
    if (!v || !FROM_KEYS.has(v.key) || !Number.isFinite(v.at) || now - v.at < 0 || now - v.at > SIGN_IN_TTL_MS) return null;
    return v.key;
  } catch { return null; }
}

