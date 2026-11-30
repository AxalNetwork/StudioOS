/** D9206 (#9206): provider return routing without loading connector page models. */
export { takeSignInFrom } from './connectorSignIn.js';
const WORD = /^[a-z0-9_]+$/;
/** A query value the page may print: a lowercase code word, else nothing (a link-maker's sentence never reaches the sheet). */
export function codeWord(v) {
  const s = String(v || '');
  return WORD.test(s) ? s : '';
}

/** The recognized return's route identity; presentation remains in connectorsModel. */
export function readConnectorReturn(search) {
  const p = new URLSearchParams(search || '');
  const oauth = p.get('oauth');
  if (oauth) {
    const key = codeWord((p.get('provider') || '').toLowerCase());
    return key ? { kind: 'oauth', key, value: oauth, strip: ['oauth', 'provider', 'reason'] } : null;
  }
  for (const key of ['google', 'microsoft']) {
    const value = p.get(key);
    if (value) return { kind: 'workspace', key, value, strip: [key, 'warn', 'google_email', 'reason'] };
  }
  const value = p.get('linkedin');
  return value ? { kind: 'linkedin', key: 'linkedin', value, strip: ['linkedin', 'linkedin_error'] } : null;
}

export function connectorsRedirect({ search = '', hash = '' } = {}, { from = null } = {}) {
  const ret = readConnectorReturn(search);
  if (!ret) return { pathname: '/account/connectors', search, hash };
  // D715 decision 3: a return here naming Mercury is crafted and never reaches the Mercury page, whose mount makes the audited read.
  // D840's sign-in returns to the Mercury page itself (`routes/mercury_oauth.ts`), never through here.
  if (ret.key === 'mercury') return { pathname: '/account/connectors', search: stripReturn(search, ret.strip), hash };
  // D5810: a Microsoft sign-in begun on the Teams page (`takeSignInFrom`) returns to it.
  if (ret.key === 'microsoft' && from === 'teams') return { pathname: connectorPagePath('teams'), search, hash };
  // D753 — a sign-in comes back to its own connector's page.
  return { pathname: connectorPagePath(ret.key), search, hash };
}

/** D753 — a connector's own page, for a valid key; the hub otherwise. */
export function connectorPagePath(key) {
  const k = codeWord(String(key || '').toLowerCase());
  return k && k.length <= 40 ? `/account/connectors/${k}` : '/account/connectors';
}

export function stripReturn(search, keys) {
  const p = new URLSearchParams(search || '');
  for (const k of keys || []) p.delete(k);
  const s = p.toString();
  return s ? `?${s}` : '';
}

