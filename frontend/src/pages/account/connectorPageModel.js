/**
 * D753 (#1876, F1) — the rules of a connector's own page at
 * `/account/connectors/<key>` (`ConnectorPage.jsx`). Pure: no React, no fetch,
 * so `frontend/test/connector_page_d753.test.mjs` holds every rule.
 *
 * A key is drawn only if the catalogue holds it (D651's rule for crafted
 * links). The row is found with `Array.find` and the alias map read with
 * `Object.hasOwn`, so `__proto__`, `constructor` and `toString` read as
 * unknown keys.
 */
import {
  REGISTRY_ALIAS, TIER_LABEL, authKind, cardAction, categoryOf, connectionStatus, pausedByAxal, connectorPagePath, flowBanner, isMcpSignIn, isPersonalMercury, mcpSignInLabel, mcpSignInTooltip, oauthReturn, patOnly,
} from './connectorsModel.js';
import { MCP_SIGN_IN } from './mercuryModel.js';
import { channelEntry, isChannelKey } from './channelPageModel.js';

export { connectorPagePath };

/** `google_calendar` and `microsoft_365` are pages of `google` and `microsoft` (D753 decision 1). */
export const PAGE_ALIAS = REGISTRY_ALIAS;

/**
 * What the page draws for a key: an alias to follow, a read state, the row,
 * Mercury withheld from this profile, or a key the catalogue does not hold.
 * A channel key (`whatsapp`, `telegram`; C1) is read from `channels`, the
 * `GET /api/channels` overview, and never from the catalogue.
 */
export function pageEntry({ data, key, channels } = {}) {
  if (Object.hasOwn(PAGE_ALIAS, key)) return { state: 'alias', to: connectorPagePath(PAGE_ALIAS[key]) };
  if (isChannelKey(key)) return channelEntry({ channels, key });
  const catalogue = Array.isArray(data?.catalogue) ? data.catalogue : [];
  if (data?.status === 'loading' && !catalogue.length) return { state: 'loading' };
  if (data?.status === 'forbidden') return { state: 'forbidden', message: data.message || 'Your role cannot manage connectors.' };
  if (data?.status === 'unreadable' && !catalogue.length) return { state: 'unreadable' };
  const p = catalogue.find((x) => x && x.key === key);
  if (p) return { state: 'ready', p };
  if (key === 'mercury') return { state: 'not_offered' };
  return { state: 'unknown' };
}

/**
 * The sign-in return the page reads: only one naming its own key.
 * `{ ret, strip }`; `{ ret: null, strip }` for any other return, which is
 * stripped and ignored; null when there is none. D840 (#2346): a member's
 * Mercury sign-in returns here, so Mercury's is read too.
 */
export function pageReturn(search, key) {
  const ret = oauthReturn(search);
  if (!ret) return null;
  // D5810: Microsoft Teams signs in on the one Microsoft connection, so it reads Microsoft's return.
  const mine = ret.key === key || (key === 'teams' && ret.key === 'microsoft');
  return mine ? { ret, strip: ret.strip } : { ret: null, strip: ret.strip };
}

/** D753 F4 (#1957): the GitHub App's Setup URL query. Stripped on GitHub's page; never printed or stored. */
export const GITHUB_SETUP_KEYS = ['installation_id', 'setup_action'];

/**
 * Where the page lands from its address: `pageReturn`, plus GitHub's own
 * return. On GitHub's page, its sign-in (`?oauth=ok`, the `sync` view) and the
 * App's Setup URL land on the Repositories section (`repositories: true`)
 * instead of opening the sync view, and the Setup URL's query is stripped
 * with the rest. `{ ret, strip, repositories }`; null when there is no return.
 */
export function pageLanding(search, key) {
  const back = pageReturn(search, key);
  const q = new URLSearchParams(search || '');
  const setup = key === 'github' && GITHUB_SETUP_KEYS.some((k) => q.has(k));
  if (!back && !setup) return null;
  const synced = key === 'github' && back?.ret?.view === 'sync';
  return {
    ret: synced ? null : back?.ret || null,
    strip: [...(back?.strip || []), ...(setup ? GITHUB_SETUP_KEYS : [])],
    repositories: setup || synced,
  };
}

// ---------- Connect from the page (#1908, F2) ------------------------------

/** Whether a connector connects with a key or token on its page: a key connector, HubSpot's Private App, or a token-only one (D751). */
export function keyPath(p) {
  const kind = authKind(p);
  return kind === 'key' || kind === 'token_first' || patOnly(p);
}

/**
 * The header's one action (D753 decision 6), from the row and the flow's
 * `view`. `kind` is what the band draws:
 *   `none`        — no row;
 *   `status`      — connected: its status pill (F3's "Manage" takes the slot beside it);
 *   `reconnect`   — connected but needing attention: "Reconnect", by key or by sign-in (`via`);
 *   `waitlist`    — coming soon: "Notify me", then "We'll tell you";
 *   `unavailable` — not set up here, or unreadable: a disabled button with D751's words;
 *   `plan`        — locked by the plan: the tier pill and "See plans";
 *   `starting`    — a sign-in is opening: "Opening <Name>…", busy;
 *   `key`         — "Connect to Axal VC", opening the key form inline;
 *   `oauth`       — "Connect to Axal VC", sending the browser to the service.
 */
export function pageAction(p, { view = 'idle' } = {}) {
  if (!p || p.auth_type === 'none') return { kind: 'none' };
  // D1091: Google Workspace's section owns its action (Allow Google files, Choose files).
  if (p.key === 'google_workspace') return { kind: 'none' };
  const name = p.display_name || 'this connector';
  if (p.connection) {
    const pill = connectionStatus(p.connection, p);
    if (p.legacy_only) return { kind: 'status', pill };
    if (pill.why) return { kind: 'reconnect', label: 'Reconnect', aria: `Reconnect ${name}`, pill, via: keyPath(p) ? 'key' : 'oauth' };
    return { kind: 'status', pill };
  }
  const act = cardAction(p);
  if (act === 'notify' || act === 'joined') return { kind: 'waitlist', joined: act === 'joined', label: act === 'joined' ? 'We’ll tell you' : 'Notify me' };
  if (act === 'unavailable') {
    return p.unreadable || p.connectionUnreadable
      ? { kind: 'unavailable', label: 'Status unreadable', note: `Axal couldn't read whether ${name} is set up here.` }
      : { kind: 'unavailable', label: 'Not set up here', note: `${name} isn't set up on Axal yet, so it can't be connected.` };
  }
  if (p.locked) return { kind: 'plan', pill: TIER_LABEL[p.tier] || 'Paid plan', label: 'See plans', to: '/account/billing' };
  if (view === 'signin') return { kind: 'starting', label: `Opening ${name}…`, busy: true };
  // D840, D881: a member's Mercury names its sign-in, its only way in.
  if (isPersonalMercury(p)) return { kind: 'oauth', label: MCP_SIGN_IN, aria: `${MCP_SIGN_IN} to connect it to Axal VC` };
  // D1080: any other MCP sign-in names its provider, and its tooltip says what it opens.
  if (isMcpSignIn(p)) return { kind: 'oauth', label: mcpSignInLabel(p), aria: `${mcpSignInLabel(p)} to connect it to Axal VC`, title: mcpSignInTooltip(p) };
  return { kind: keyPath(p) ? 'key' : 'oauth', label: 'Connect to Axal VC', aria: `Connect ${name} to Axal VC` };
}

/**
 * D753 F3 (#1956): "Manage ▾" on a connected row, in this order:
 *   `sync`       — Sync now, when the connection is a registry row (it has a uid);
 *   `replace`    — Replace key, or Replace token (a token connector);
 *   `reconnect`  — Reconnect, for a sign-in provider (a member's Mercury: Sign in again, or,
 *                  on a token row kept from before D881, Sign in with Mercury; any other
 *                  MCP sign-in, D1080: Sign in again);
 *   `disconnect` — Disconnect, which asks first.
 * When the connection needs attention, Reconnect (or Replace) is the band's
 * primary action (`pageAction`), so Manage holds only the rest.
 */
export function manageItems(p) {
  const conn = p?.connection;
  if (!conn) return [];
  // D11104: while Axal has the provider paused, only leaving works.
  if (p.legacy_only || pausedByAxal(conn)) return [{ id: 'disconnect', label: 'Disconnect' }];
  const attention = !!connectionStatus(conn, p).why;
  const items = [];
  if (conn.uid) items.push({ id: 'sync', label: 'Sync now' });
  if (!attention) {
    if (keyPath(p)) { if (conn.uid) items.push({ id: 'replace', label: authKind(p) === 'key' && p.key !== 'mercury' ? 'Replace key' : 'Replace token' }); }
    else if (isMcpSignIn(p)) items.push({ id: 'reconnect', label: 'Sign in again' });
    else items.push({ id: 'reconnect', label: !isPersonalMercury(p) ? 'Reconnect' : conn.auth_type === 'api_key' ? MCP_SIGN_IN : 'Sign in again' });
    // D881 (#2554): a member's Mercury takes no token, so it has no Replace.
  }
  items.push({ id: 'disconnect', label: 'Disconnect' });
  return items;
}

/**
 * The split chevron's choices: the account kind the sign-in opens
 * (Salesforce, DocuSign) and the other way in (a personal access token, or
 * HubSpot's sign-in beside its Private App token). Empty when there is none.
 */
export function pageChoices(p) {
  if (!p || p.legacy_only) return { env: null, alt: [] };
  const env = p.key === 'salesforce'
    ? { name: 'sf_env', label: 'Org type', options: [{ value: 'production', label: 'Production' }, { value: 'sandbox', label: 'Sandbox' }] }
    : (p.key === 'docusign' || p.key === 'carta')
      ? { name: 'ds_env', label: 'Account', options: [{ value: 'production', label: 'Production' }, { value: 'demo', label: p.key === 'carta' ? 'Playground' : 'Demo' }] }
      : null;
  const kind = authKind(p);
  const alt = [];
  // D881 (#2554): a member's Mercury has no other way in.
  if (!isPersonalMercury(p) && !isMcpSignIn(p) && p.supports_pat && kind === 'oauth' && !patOnly(p)) alt.push({ id: 'pat', label: 'Use a personal access token' });
  if (kind === 'token_first' && !p.oauthOff) alt.push({ id: 'oauth', label: `Sign in with ${p.display_name} instead` });
  return { env, alt };
}

/** "Get one at <Service> ↗" for the key form, from the Worker's `sign_in.key_help_href`; only an https link, else null. */
export function keyHelpOf(connector, p) {
  const href = connector?.sign_in?.key_help_href;
  if (typeof href !== 'string' || !href.startsWith('https://')) return null;
  return { href, label: `Get one at ${connector.display_name || p?.display_name || 'the service'}` };
}

const NOTICE_TONE = {
  cancelled: 'neutral', unconfigured: 'neutral', setup_unreadable: 'neutral', paused: 'neutral', company: 'warn',
  refused: 'danger', overreach: 'danger', badkey: 'danger',
};

/**
 * The one notice the page's notice region draws (decision 6): what the flow
 * or a sign-in's return says, else a connect's success, else "Integrations
 * are now Connectors." Null when there is none.
 */
export function pageNotice({ view = 'idle', ret = null, message = '', name = 'This connector', moved = false } = {}) {
  const r = ret || {};
  if (Object.hasOwn(NOTICE_TONE, view)) {
    let text = view === 'setup_unreadable' ? message || flowBanner(view, name, r) : flowBanner(view, name, r);
    // The Worker's own sentence rides after a refusal at the press, as the sheet prints it (D651).
    if ((view === 'refused' || view === 'badkey') && message && !r.reason) text = `${text} ${message}`;
    return { kind: view, tone: NOTICE_TONE[view], text };
  }
  if (view === 'connected') return { kind: 'connected', tone: r.banner ? 'warn' : 'ok', text: r.banner || `${name} is connected to Axal VC.` };
  if (moved) return { kind: 'moved', tone: 'info', text: 'Integrations are now Connectors.' };
  return null;
}

const TABS = new Set(['yours', 'discover']);

/** The hub's tab from its address: `?tab=discover` or `?tab=yours`, else the fallback. */
export function hubTabFor(search, fallback = 'yours') {
  const t = new URLSearchParams(search || '').get('tab');
  return TABS.has(t) ? t : fallback;
}

/** The hub's search with its tab written (`discover`) or removed (`yours`), every other key kept. */
export function hubSearchFor(search, tab) {
  const p = new URLSearchParams(search || '');
  if (tab === 'discover') p.set('tab', 'discover');
  else p.delete('tab');
  const s = p.toString();
  return s ? `?${s}` : '';
}

export function hubPathFor(tab) {
  return tab === 'discover' ? '/account/connectors?tab=discover' : '/account/connectors';
}

/** "← Connectors" returns to the tab the reader came from; only this app's two tab words are read. */
export function backHrefFor(state) {
  const t = state && typeof state === 'object' ? state.connectorsTab : null;
  return hubPathFor(TABS.has(t) ? t : 'yours');
}

/** How a connector signs in, in the sheet's own words. */
export function signInLabel(p) {
  const name = p?.display_name || 'the service';
  switch (authKind(p)) {
    case 'first_party':
    case 'oauth': return isPersonalMercury(p) ? MCP_SIGN_IN : `Sign in with ${name}`;
    case 'token_first': return `Private App token, or sign in with ${name}`;
    default: return p?.key === 'mercury' ? 'Read Only API token' : 'API key';
  }
}

export const DETAIL_MISSING = 'The connector registry does not describe this yet.';
const STATUS_WORDS = { live: 'Live', beta: 'Beta', coming_soon: 'Coming soon' };

/** Details: Category, Status, Plan, Sign-in and Documentation. A missing value carries its reason, never a blank. */
export function detailsRows(p) {
  const v = (value) => (value ? { value, reason: null } : { value: null, reason: DETAIL_MISSING });
  const docs = typeof p?.docs_url === 'string' && p.docs_url.startsWith('https://') ? p.docs_url : null;
  return [
    { label: 'Category', ...v(categoryOf(p)) },
    { label: 'Status', ...v(Object.hasOwn(STATUS_WORDS, p?.status || '') ? STATUS_WORDS[p.status] : null) },
    { label: 'Plan', value: Object.hasOwn(TIER_LABEL, p?.tier || '') ? TIER_LABEL[p.tier] : 'Free', reason: null },
    { label: 'Sign-in', value: signInLabel(p), reason: null },
    { label: 'Documentation', ...v(docs), href: docs },
  ];
}

export function pageTitle(entry) {
  // D8681 (#8681): the screen, never the record. A connector's name comes from the Worker's record,
  // so the tab says which screen this is and the page's heading names the connector.
  return entry?.state === 'ready' ? 'Connector · Connectors · Axal VC' : 'Connectors · Axal VC';
}

// ---------- The body (D753 #1955, F7) ---------------------------------------
//
// About, Tools, Prompts, the trust notice and Details, drawn from the
// connector object the Worker describes (D753 decision 4(b)). Every sentence
// comes from that object; a field it does not carry reads "Not recorded" with
// `DETAIL_MISSING`, never a guess. `capabilities` is never read here: some
// claim more than the code does (decision 5).

/** A link the page may draw: an absolute `https:` URL, else null. */
export function safeHref(u) {
  if (typeof u !== 'string' || !u) return null;
  try { return new URL(u).protocol === 'https:' ? u : null; } catch { return null; }
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** `added` (`YYYY-MM`) as "October 2026"; null for anything else. */
export function addedLabel(added) {
  const m = typeof added === 'string' ? /^(\d{4})-(\d{2})$/.exec(added) : null;
  const month = m ? Number(m[2]) : 0;
  return month >= 1 && month <= 12 ? `${MONTHS[month - 1]} ${m[1]}` : null;
}

/** "Automatically" or "Asks first". A pull has no mode: Axal VC reads it on every sync. */
export const modeLabel = (x) => (x?.default_mode === 'ask' ? 'Asks first' : 'Automatically');

export const TOOL_GROUPS = [
  { access: 'read', label: 'Reads' },
  { access: 'write', label: 'Writes' },
  { access: 'account', label: 'Keeps the connection working' },
  { access: 'inbound', label: 'Calls Axal VC' },
];

/** The tools by access, in decision 3's order; empty groups and unknown access values are left out. */
export function toolGroups(tools) {
  const list = Array.isArray(tools) ? tools.filter((t) => t && typeof t.label === 'string' && t.label) : [];
  return TOOL_GROUPS
    .map((g) => ({ ...g, tools: list.filter((t) => t.access === g.access) }))
    .filter((g) => g.tools.length);
}

/** The sign-in kinds that open the service's own sign-in page, so SIGN-IN URL is drawn. */
const SIGNS_IN = new Set(['oauth', 'oauth_or_token', 'oauth_or_key', 'first_party', 'mcp']);

/**
 * Details (decision 3 item 10): MADE BY, SERVICE, CATEGORY, SIGN-IN,
 * CONNECTOR URL (and SIGN-IN URL for a sign-in connector), ADDED, STATUS,
 * PLAN and MORE INFO. Each row is `{ label, value, reason, kind, href?, links? }`.
 * STATUS and PLAN are F1's, from the catalogue row `p`.
 */
export function bodyDetailsRows(connector, p) {
  const c = connector || {};
  const v = (value, extra = {}) => (value ? { value, reason: null, ...extra } : { value: null, reason: DETAIL_MISSING, ...extra });
  const f1 = Object.fromEntries(detailsRows(p).map((r) => [r.label, r]));
  const endpoints = c.endpoints || {};
  const links = c.links || {};
  const more = [
    { label: 'Documentation', href: safeHref(links.help) || safeHref(links.developer_docs) },
    { label: 'Support', href: safeHref(links.support) },
    { label: 'Privacy Policy', href: safeHref(links.privacy) },
  ].filter((l) => l.href);
  const rows = [
    { label: 'Made by', ...v(c.made_by?.name || null) },
    { label: 'Service', ...v(c.service?.name || null, { href: safeHref(c.service?.href) }) },
    { label: 'Category', ...v(c.category || categoryOf(p), { kind: 'chip' }) },
    { label: 'Sign-in', ...v(c.sign_in?.label || null) },
    { label: 'Connector URL', ...v(typeof endpoints.api === 'string' ? endpoints.api : null, { kind: 'mono' }) },
  ];
  if (SIGNS_IN.has(c.sign_in?.kind)) {
    rows.push({ label: 'Sign-in URL', ...v(typeof endpoints.sign_in === 'string' ? endpoints.sign_in : null, { kind: 'mono' }) });
  }
  rows.push(
    { label: 'Added', ...v(addedLabel(c.added)) },
    { label: 'Status', value: f1.Status.value, reason: f1.Status.reason },
    { label: 'Plan', value: f1.Plan.value, reason: f1.Plan.reason },
    { label: 'More info', ...v(more.length ? more.map((l) => l.label).join(', ') : null, { kind: 'links', links: more }) },
  );
  return rows;
}

/** The header's line: the body's tagline when it has one, else F1's (the catalogue description). */
export function headerTagline(p, connector) {
  return (typeof connector?.tagline === 'string' && connector.tagline) || p?.description || '';
}
