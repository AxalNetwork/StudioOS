import { codeWord, readConnectorReturn } from '../../lib/connectorsRoute.js';
/**
 * D651 (#1463) — the Connectors page's pure rules: what each connector is
 * called, where it sits, what its status says, which rows a search keeps, and
 * where a return from a provider's sign-in lands. No React and no fetch, so
 * every rule here is held by `frontend/test/connectors_page_d651.test.mjs`.
 *
 * THE PAGE READS `/api/connectors` (D650, through `lib/api/connectors.js`).
 * The registry carries the fields the canvas draws beside each row:
 * `category`, `verified`, `pulls`, `sends`, `feeds` and `permissions`; a
 * connection carries the `company_ids` it serves. The three first-party
 * connectors (Google, Microsoft, LinkedIn) connect through their own routes.
 * Google Calendar and Microsoft 365 are also in the registry, as
 * `google_calendar` and `microsoft_365` (D650 lists them in `/available`):
 * those two entries are not drawn as rows of their own (`REGISTRY_ALIAS`,
 * D686 §5.4), their description fields fill the first-party rows instead.
 * A field none of them carries still says "Not recorded".
 */

import { TIER_PLANS } from '../../components/PaywallModal';
import {
  memberDisconnectNote, PERSONAL_DOES, personalFeedsFallback, PERSONAL_LAST_SYNC, personalAttention, personalToolBanner,
  signInWords,
} from './mercuryModel.js';

export const PAGE_SIZE = 10;

/**
 * D715 (#1780) decision 9: a member's own Mercury, the `mercury` row the
 * Worker serves a founder, a partner or (D884, on HQ or in a branch) an investor. It reads only
 * when asked and never syncs, so its words differ from every other
 * connector's. D880 (#2553): it is the only Mercury row a member page draws;
 * Axal VC's own accounts are HQ's.
 */
export const isPersonalMercury = (p) => p?.key === 'mercury';

/**
 * D1080 (#2945): a connector signed in to through its MCP server's own OAuth
 * (`/api/integrations/mcp/<key>/start`), by the registry's `oauth_mcp` or the
 * directory's `sign_in.kind`. Mercury keeps its own route (D840) and words.
 */
export const isMcpSignIn = (p) => !isPersonalMercury(p) && (p?.auth_type === 'oauth_mcp' || p?.sign_in?.kind === 'mcp');
/** The `mcp` kind's words: the button, and the tooltip that says what the button opens. */
export const mcpSignInLabel = (p) => `Sign in with ${p?.display_name || 'the service'}`;
export const mcpSignInTooltip = (p) => `Opens ${p?.display_name || 'the service'}’s own sign-in page. Axal VC never sees your password there.`;
const isMercuryConn = (conn) => conn?.provider_key === 'mercury';

export const CATEGORY_ORDER = ['CRM', 'Payments', 'Accounting and banking', 'Calendar', 'Calendar and workspace', 'Messaging', 'Signing', 'Cap table', 'Data', 'Code', 'Design', 'Docs'];

/**
 * Build's own group order (D686 §5.4): the canvas's Code, Design, Payments,
 * Accounting and banking, Payroll, CRM, Calendar and workspace, then the rest.
 * The Connectors page keeps `CATEGORY_ORDER` for its chips.
 */
export const BUILD_CATEGORY_ORDER = ['Code', 'Design', 'Payments', 'Accounting and banking', 'Payroll', 'CRM', 'Calendar and workspace', 'Calendar', 'Messaging', 'Signing', 'Cap table', 'Data', 'Docs'];

/**
 * Registry entries that describe a first-party connector (D686 §5.4). The
 * registry's entry is not listed; its description fields merge into the
 * first-party row, which keeps its own key, name, status and connection.
 */
export const REGISTRY_ALIAS = Object.freeze({ google_calendar: 'google', microsoft_365: 'microsoft' });
// D753 (#1955): plus the page fields `/available` sends (decision 4(a)), and
// the words the first-party rows no longer carry.
const ALIAS_FIELDS = [
  'description', 'capabilities', 'category', 'verified', 'pulls', 'sends', 'feeds', 'feed_modules', 'permissions',
  'tagline', 'made_by', 'service', 'sign_in', 'added', 'verified_on', 'read_only', 'page_key', 'page_href', 'configured',
];

// The registry's `integration_type`, in the canvas's category words. Stripe is
// a `data_feed` in the registry and Payments on the canvas; it is the one key
// the type does not settle. D650's `category` replaces both maps.
const TYPE_CATEGORY = { crm: 'CRM', scheduling: 'Calendar', cap_table: 'Cap table', messaging: 'Messaging', e_sign: 'Signing', data_feed: 'Data' };
const KEY_CATEGORY = { stripe: 'Payments' };

// D700 follow-up (#2182): a founder tier's name is its plan's (D683), "Validate +
// Build" and "Raise + Grow". The ids stay `growth` and `studio`, and the Worker
// sends ids; no tool on `main` is locked to a `pro` tier, so that key is gone.
export const TIER_LABEL = Object.freeze({ growth: TIER_PLANS.growth.label, studio: TIER_PLANS.studio.label });

export function categoryOf(p) {
  return p?.category || KEY_CATEGORY[p?.key] || TYPE_CATEGORY[p?.integration_type] || null;
}

/**
 * The three connectors that live outside the registry. Each connects through
 * its own first-party route (`/api/calendar/google`, `/api/calendar/microsoft`,
 * `/api/linkedin`), whose token store stays the only one (D650 reads it rather
 * than copying it). They are drawn as connectors with the same row and sheet.
 *
 * D753 (#1955): identity only. Their words come from the Worker: Google's and
 * Microsoft's from the registry rows aliased into them (`REGISTRY_ALIAS`),
 * LinkedIn's from `/available`'s `first_party` cards.
 */
export const FIRST_PARTY = [
  { key: 'google', display_name: 'Google Calendar', first_party: true, auth_type: 'oauth2', status: 'live', tier: 'free' },
  { key: 'microsoft', display_name: 'Microsoft 365', first_party: true, auth_type: 'oauth2', status: 'live', tier: 'free' },
  { key: 'linkedin', display_name: 'LinkedIn', first_party: true, auth_type: 'oauth2', status: 'live', tier: 'free' },
  { key: 'teams', display_name: 'Microsoft Teams', first_party: true, auth_type: 'oauth2', status: 'live', tier: 'free' },
];

/**
 * D5810 (#5810): a first-party card with no connection of its own. Microsoft
 * Teams is the member's one Microsoft grant (`microsoft_oauth_tokens`), the
 * one Microsoft 365's page manages: the same status read, sign-in and
 * disconnect, so both pages always say the same thing.
 */
// D5810: the Teams sign-in marker, for `IntegrationsRedirect` (App.jsx's import list is frozen, D5615).
export { takeSignInFrom } from '../../lib/connectorSignIn.js';

export const SHARED_CONNECTION = Object.freeze({ teams: 'microsoft' });
/** The first-party key whose connection a key uses: its own, or the one it shares. */
export const connectionKeyOf = (key) => (Object.hasOwn(SHARED_CONNECTION, key) ? SHARED_CONNECTION[key] : key);

const FIRST_PARTY_EMAIL = { google: 'google_email', microsoft: 'microsoft_email', linkedin: 'linkedin_email' };

/**
 * A registry connection with the companies it can serve: every company the
 * member belongs to, each marked by whether the connection's `company_ids`
 * holds it. When the member's companies could not be read (`companies` is
 * null), the connection carries none and the page says "Not recorded".
 */
export function withCompanies(conn, companies) {
  if (!conn || !Array.isArray(companies) || !Array.isArray(conn.company_ids)) return conn;
  const on = new Set(conn.company_ids.map(Number));
  return {
    ...conn,
    companies: companies
      .filter((c) => Number.isSafeInteger(Number(c?.id)))
      .map((c) => ({ company_id: Number(c.id), name: c.company_name || c.name || null, enabled: on.has(Number(c.id)) })),
  };
}

/** A first-party status read, as a connection row; null when not connected. */
export function firstPartyConnection(key, status) {
  if (!status || !status.connected) return null;
  return {
    uid: null,
    provider_key: key,
    first_party: true,
    status: 'active',
    external_account_name: status[FIRST_PARTY_EMAIL[key]] || null,
    last_synced_at: status.last_synced_at || null,
    // D5810: Microsoft refusing Axal's saved grant (D1209's `connection_refused`) is a sign-in to renew.
    last_error: key === 'microsoft' && status.sync_error === 'connection_refused' ? 'revoked' : null,
    paused_by_axal: status.paused_by_axal === true,
    paused_message: status.paused_message || null,
  };
}

/**
 * The catalogue the page draws: every registry provider, then the first-party
 * three, each with the member's connection (if any), whether they asked to be
 * told when it ships, and whether their plan locks it.
 *
 * `firstParty` is `{ google, microsoft, linkedin }`, each a status read or
 * null. `firstPartyCards` is `/available`'s `first_party` (D753 W2): the
 * Worker's card for a first-party connector the registry does not list. A first-party connector whose status could not be read, or that is
 * not configured on this deployment, is still listed but cannot be connected.
 *
 * D751 (#1881): a registry OAuth connector whose client the Worker reports
 * unset (`configured: false`) is `oauthOff`. It is listed but cannot be
 * connected, unless it also takes a personal access token (Calendly,
 * HubSpot), which then becomes its only way in (`patOnly`). `true`, `null`
 * (unreadable) and a missing field keep today's behaviour, and an `api_key`
 * connector is never `oauthOff`: the member brings that key.
 */
export function buildCatalogue({ providers = [], items = [], waitlist = [], firstParty = {}, firstPartyCards = [], companies = null, connectionsReadable = true } = {}) {
  const byKey = new Map();
  for (const it of items || []) if (it && !byKey.has(it.provider_key)) byKey.set(it.provider_key, withCompanies(it, companies));
  const joined = new Set((waitlist || []).map((w) => w.provider_key));
  const out = [];
  const seen = new Set();
  const aliased = {};
  for (const p of providers || []) {
    if (!p?.key || seen.has(p.key)) continue;
    if (Object.hasOwn(REGISTRY_ALIAS, p.key)) {
      // Described here, connected by its first-party row: one row each.
      const into = REGISTRY_ALIAS[p.key];
      aliased[into] = { ...(aliased[into] || {}) };
      for (const f of ALIAS_FIELDS) if (p[f] !== undefined && p[f] !== null) aliased[into][f] = p[f];
      continue;
    }
    seen.add(p.key);
    const oauthOff = p.auth_type === 'oauth2' && p.configured === false;
    out.push({
      ...p,
      oauthOff,
      // D753 decision 7: Axal VC made every connector; the Worker says so in `made_by`.
      by: p.made_by?.name || p.display_name,
      category: categoryOf(p),
      connection: byKey.get(p.key) || null,
      // The catalogue remains useful when the member's connections read
      // fails, but null is then unknown rather than "not connected".
      connectionUnreadable: !connectionsReadable,
      joined: joined.has(p.key),
      locked: !!(p.locked_for_user ?? p.tier_locked),
      available: p.status !== 'coming_soon' && p.auth_type !== 'none' && p.has_implementation !== false && !(oauthOff && !p.supports_pat),
    });
  }
  const cards = new Map((Array.isArray(firstPartyCards) ? firstPartyCards : []).filter((c) => c?.key).map((c) => [c.key, c]));
  for (const fp of FIRST_PARTY) {
    if (seen.has(fp.key)) continue;
    // D5810: a card on another's connection is listed only when the Worker describes it.
    if (Object.hasOwn(SHARED_CONNECTION, fp.key) && !cards.has(fp.key)) continue;
    const via = connectionKeyOf(fp.key);
    const status = firstParty[via];
    const words = { ...(cards.get(fp.key) || {}), ...(aliased[fp.key] || {}) };
    const row = { ...words, ...fp };
    out.push({
      ...row,
      // A card with no description of its own reads its tagline, the Worker's line too.
      description: words.description ?? words.tagline ?? null,
      by: words.made_by?.name || fp.display_name,
      category: categoryOf(row),
      connection: firstPartyConnection(via, status),
      ...(via !== fp.key ? { shares: via } : {}),
      joined: false,
      locked: false,
      // `configured: false` is the deployment saying it has no OAuth app for
      // this provider; an unread status is unknown, and neither can connect.
      available: !!status && status.configured !== false,
      unreadable: !status,
    });
  }
  return out;
}

/** D11104: HQ switched this provider off for every customer. Nothing is wrong with the member's connection. */
export const pausedByAxal = (conn) => conn?.paused_by_axal === true;

/** The Worker's sentence for a paused connection; '' when it is not paused. */
export const pausedNote = (conn) => (pausedByAxal(conn) ? conn.paused_message || 'Axal has paused this service for every customer.' : '');

/** Why a connection needs attention, in the canvas's words; '' when it does not. Paused by Axal is never the member's to fix. */
export function attentionReason(conn) {
  if (!conn || pausedByAxal(conn)) return '';
  const e = String(conn.last_error || '');
  // Decision 9: a member's Mercury says what is wrong with its token, never "sync".
  if (isMercuryConn(conn)) return e || (conn.status && conn.status !== 'active' && conn.status !== 'paused') ? personalAttention(e) : '';
  if (e.startsWith('rate_limited')) return 'Daily limit reached';
  if (/expired|invalid_grant|unauthori[sz]ed|\b401\b|revoked/i.test(e)) return 'Sign-in expired';
  if (e) return 'Last sync failed';
  if (conn.status && conn.status !== 'active' && conn.status !== 'paused') return 'Last sync failed';
  return '';
}

/**
 * The status a row and a sheet show. Syncing is the page's own knowledge (it
 * asked for a sync and the answer has not landed); the rest is the Worker's.
 */
export function connectionStatus(conn, p, { syncing = false } = {}) {
  if (!conn) return null;
  if (syncing) return { label: 'Syncing', tone: 'info', why: '' };
  if (pausedByAxal(conn)) return { label: 'Paused by Axal', tone: 'neutral', why: '' };
  const why = attentionReason(conn);
  if (why) return { label: 'Needs attention', tone: 'warn', why };
  if (conn.status === 'paused') return { label: 'Paused', tone: 'neutral', why: '' };
  if (p?.status === 'beta') return { label: 'Beta', tone: 'info', why: '' };
  return { label: 'Connected', tone: 'ok', why: '' };
}

/** "Pulls in", "Sends out" or "Both", from the registry's `pulls` and `sends`; null when it carries neither. */
export function doesLabel(p) {
  if (isPersonalMercury(p)) return PERSONAL_DOES;
  if (!Array.isArray(p?.pulls) && !Array.isArray(p?.sends)) return null;
  const pulls = (p.pulls || []).length > 0;
  const sends = (p.sends || []).length > 0;
  if (pulls && sends) return 'Both';
  if (pulls) return 'Pulls in';
  if (sends) return 'Sends out';
  return null;
}

function humanKey(k) {
  const s = String(k || '').replace(/[_-]+/g, ' ').trim();
  return s ? s[0].toUpperCase() + s.slice(1) : '';
}

/**
 * The modules a connector fills: the Worker's `feed_modules` labels when it
 * sends them (D686 S18-A), else the registry's `feeds` keys made readable;
 * null when it names none.
 */
export function feedsLabel(p) {
  if (Array.isArray(p?.feed_modules) && p.feed_modules.length) {
    const labels = p.feed_modules.map((m) => (typeof m === 'string' ? m : m?.label || humanKey(m?.key))).filter(Boolean);
    if (labels.length) return labels.join(', ');
  }
  if (!Array.isArray(p?.feeds) || !p.feeds.length) return null;
  return p.feeds.map((f) => (typeof f === 'string' ? humanKey(f) : f?.label || humanKey(f?.key))).filter(Boolean).join(', ') || null;
}

/** Yours' Feeds: the Worker's feeds; for a member's Mercury that names none, its role's words (decision 9, D752). */
export function yoursFeedsLabel(p, role = null) {
  return feedsLabel(p) || (isPersonalMercury(p) ? personalFeedsFallback(role) : null);
}

/** One module a connector fills, named as the Worker names it (`feed_modules`), else its key made readable. */
export function moduleLabel(p, key) {
  const hit = Array.isArray(p?.feed_modules) ? p.feed_modules.find((m) => m && typeof m === 'object' && m.key === key) : null;
  return hit?.label || humanKey(key) || null;
}

/** "All", "2 of 3" or "None", from the connection's per-company scope; null when it is not known. */
export function companiesLabel(conn) {
  const list = conn?.companies;
  if (!Array.isArray(list)) return null;
  if (!list.length) return 'No company';
  const on = list.filter((c) => c.enabled !== false).length;
  if (on === list.length) return 'All';
  if (on === 0) return 'None';
  return `${on} of ${list.length}`;
}

/** A Worker time in ms: UTC whether or not it carries its zone (D1 writes `YYYY-MM-DD HH:MM:SS`). */
function utcTime(iso) {
  return Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(iso) ? iso : `${String(iso).replace(' ', 'T')}Z`);
}

/** Relative time, as the canvas writes it: "12 min ago", "3 h ago", "2 days ago". */
export function agoLabel(iso, now = Date.now()) {
  if (!iso) return null;
  const t = utcTime(iso);
  if (!Number.isFinite(t)) return null;
  const s = Math.max(0, Math.round((now - t) / 1000));
  if (s < 60) return 'just now';
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h} h ago`;
  const d = Math.floor(h / 24);
  return d === 1 ? '1 day ago' : `${d} days ago`;
}

/** A connection's last sync; "Not recorded · never ran" when it has none. A member's Mercury never syncs: "Read on request". */
export function lastSyncLabel(conn, now = Date.now()) {
  if (isMercuryConn(conn)) return PERSONAL_LAST_SYNC;
  return agoLabel(conn?.last_synced_at, now) || 'Not recorded · never ran';
}

// ---------- Yours ----------------------------------------------------------

export const YOURS_FILTERS = [
  { id: 'all', label: 'All' },
  { id: 'connected', label: 'Connected' },
  { id: 'attention', label: 'Needs attention' },
  { id: 'paused', label: 'Paused' },
];

export const YOURS_SORTS = [
  { id: 'name', label: 'Name' },
  { id: 'sync', label: 'Last sync' },
  { id: 'status', label: 'Status' },
];

const STATUS_RANK = { 'Needs attention': 0, Syncing: 1, Connected: 2, Beta: 2, Paused: 3 };

/**
 * Whether a connector answers a search: its name, maker, category,
 * description, capabilities, what it pulls and sends, and the modules it
 * feeds. One rule for every list and for the "No connector called…" check,
 * so a query never finds a card while the page says it found nothing.
 */
export function matchesQuery(p, q) {
  const needle = String(q || '').trim().toLowerCase();
  if (!needle) return true;
  return [
    p.display_name, p.by, p.category, p.description, ...(p.capabilities || []),
    ...(p.pulls || []).map((x) => x?.what), ...(p.sends || []).map((x) => x?.what),
    feedsLabel(p),
  ].some((v) => String(v || '').toLowerCase().includes(needle));
}
const matches = matchesQuery;

/** The member's connectors, searched, filtered and sorted. */
export function yoursRows(catalogue, { q = '', filter = 'all', sort = 'name', syncing = {} } = {}) {
  const rows = (catalogue || [])
    .filter((p) => p.connection)
    .map((p) => ({ p, status: connectionStatus(p.connection, p, { syncing: !!syncing[p.key] }) }))
    .filter(({ p }) => matches(p, q))
    .filter(({ status }) => {
      if (filter === 'connected') return status.label === 'Connected' || status.label === 'Beta' || status.label === 'Syncing';
      if (filter === 'attention') return status.label === 'Needs attention';
      if (filter === 'paused') return status.label === 'Paused';
      return true;
    });
  const byName = (a, b) => a.p.display_name.localeCompare(b.p.display_name);
  if (sort === 'sync') {
    const t = (r) => Date.parse(r.p.connection.last_synced_at || '') || 0;
    rows.sort((a, b) => t(b) - t(a) || byName(a, b));
  } else if (sort === 'status') {
    rows.sort((a, b) => (STATUS_RANK[a.status.label] ?? 9) - (STATUS_RANK[b.status.label] ?? 9) || byName(a, b));
  } else {
    rows.sort(byName);
  }
  return rows;
}

/** One page of rows and the count line: "1–6 of 6". */
export function pageOf(rows, page) {
  const total = rows.length;
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const p = Math.min(Math.max(1, page || 1), pages);
  const from = total ? (p - 1) * PAGE_SIZE + 1 : 0;
  const to = Math.min(total, p * PAGE_SIZE);
  return { rows: rows.slice((p - 1) * PAGE_SIZE, p * PAGE_SIZE), page: p, pages, count: total ? `${from}–${to} of ${total}` : '0 of 0' };
}

// ---------- Discover -------------------------------------------------------

export const SUGGESTED = 'Suggested for you';


/** The button in a card's corner: "+", a check mark, "Notify me" or "We'll tell you". */
export function cardAction(p) {
  if (p.auth_type === 'none') return 'browse';
  if (!p.available && p.status === 'coming_soon') return p.joined ? 'joined' : 'notify';
  if (p.connection) return 'connected';
  if (p.connectionUnreadable) return 'unavailable';
  if (!p.available) return 'unavailable';
  return 'add';
}

/** The pill at a card's foot. */
export function cardPill(p) {
  if (p.status === 'coming_soon') return { label: 'Coming soon', tone: 'neutral' };
  if (p.locked) return { label: TIER_LABEL[p.tier] || 'Paid plan', tone: 'info' };
  if (p.status === 'beta') return { label: 'Beta', tone: 'info' };
  return null;
}

/**
 * Discover's sections for the chosen chip. "All" draws Top connectors (those
 * that can be connected) and Coming soon; a category draws its own connectors.
 * "Suggested for you" is the `/suggestions` read for the active company,
 * handed in as `suggestions` (null when it could not be read). Each item
 * names its connector by `provider_key`.
 */
export function discoverSections(catalogue, chip = 'All', { q = '', suggestions = null } = {}) {
  const list = (catalogue || []).filter((p) => matches(p, q));
  if (chip === SUGGESTED) {
    if (!Array.isArray(suggestions)) return [{ title: SUGGESTED, cards: null }];
    const keyed = new Map(list.map((p) => [p.key, p]));
    const cards = suggestions.map((s) => {
      const p = keyed.get(s?.provider_key || s?.key);
      return p && { ...p, why: s.reason || '' };
    }).filter(Boolean);
    return [{ title: SUGGESTED, cards }];
  }
  if (chip !== 'All') {
    const cards = list.filter((p) => p.category === chip);
    return [{ title: chip, cards }];
  }
  // A connector this deployment cannot connect (a first-party one with no
  // OAuth app, a registry one whose OAuth client is unset (D751), or one whose
  // status could not be read) stays in Top, with its
  // reason in the corner; only the registry's own coming_soon is "Coming soon".
  const top = list.filter((p) => p.auth_type !== 'none' && p.status !== 'coming_soon');
  const browse = list.filter((p) => p.auth_type === 'none');
  const soon = list.filter((p) => p.status === 'coming_soon');
  const out = [{ title: 'Top connectors', cards: top }];
  if (browse.length) out.push({ title: 'Works without signing in', cards: browse });
  if (soon.length) out.push({ title: 'Coming soon', cards: soon });
  return out;
}

// ---------- Getting here ---------------------------------------------------

/**
 * `/integrations` and `/account/integrations` both land here. The query and
 * the hash travel with the reader, because every provider's sign-in still
 * returns to `/integrations?…` and the page reads that query to say how the
 * sign-in went.
 */
export { connectorsRedirect, connectorPagePath } from '../../lib/connectorsRoute.js';

/** The once-only notice about the rename is remembered under this key. */
export const MOVED_SEEN_KEY = 'axal.connectors.movedSeen';

const CANCELLED = new Set(['access_denied', 'cancelled', 'canceled', 'user_cancelled', 'user_canceled', 'oauth_denied', 'consent_required']);

const GOOGLE_ERRORS = {
  email_mismatch: (ge) => `That Google account${ge ? ` (${ge})` : ''} doesn't match your StudioOS email. Sign in to Google with the same email and try again. Nothing was saved.`,
  google_already_linked_other_user: (ge) => `That Google account${ge ? ` (${ge})` : ''} is already connected to another Axal VC member. Disconnect it there first, then try again.`,
  email_unverified: (ge) => `Google reports ${ge || 'your account email'} as unverified. Verify it with Google, then try again. Nothing was saved.`,
};

/**
 * Where a return from a provider's sign-in lands: which connector's sheet
 * opens, on which view, with which banner, and which query keys to strip so a
 * reload does not replay it. null when the query carries no return.
 *
 *   ?oauth=ok&provider=hubspot            → hubspot, connected
 *   ?oauth=ok&provider=github             → github, sync (choose the repositories)
 *   ?oauth=error&provider=…&reason=access_denied → cancelled
 *   ?oauth=error&provider=…&reason=scope_overreach → overreach (D650's scope check; `overreach` too)
 *   ?oauth=error&provider=…&reason=not_configured | <key>_oauth_unconfigured → unconfigured (D751)
 *   ?oauth=error&provider=…&reason=company_not_linked → company (D751)
 *   ?oauth=error&provider=…&reason=provider_paused → paused (D11104; Google's and Microsoft's own returns too)
 *   ?oauth=error&provider=…&reason=…      → refused
 *   ?oauth=rolling_out&provider=…         → refused, "rolling out"
 *   ?google=connected | ?microsoft=connected | ?linkedin=connected → connected
 *   ?google=error&reason=…  | ?microsoft=error&reason=… | ?linkedin=error&linkedin_error=… → cancelled or refused
 *   ?linkedin=error&linkedin_error=not_configured → unconfigured (D751)
 */
export { codeWord } from '../../lib/connectorsRoute.js';

export function oauthReturn(search) {
  const route = readConnectorReturn(search);
  if (!route) return null;
  const p = new URLSearchParams(search || '');
  const oauth = route.kind === 'oauth' ? route.value : null;
  if (oauth) {
    const key = route.key;
    const reason = codeWord(p.get('reason'));
    const strip = ['oauth', 'provider', 'reason'];
    if (!key) return null;
    // GitHub reads nothing until its repositories are chosen: its sign-in lands on that choice (D686 §5.4).
    if (oauth === 'ok') return { key, view: key === 'github' ? 'sync' : 'connected', reason: '', banner: '', strip };
    // D840: a failed Mercury sign-in says which check stopped it, in the member's words.
    if (key === 'mercury' && signInWords(reason)) return { key, view: 'refused', reason, banner: signInWords(reason), strip };
    if (oauth === 'rolling_out') return { key, view: 'refused', reason: 'rolling_out', banner: 'rolling_out', strip };
    if (CANCELLED.has(reason)) return { key, view: 'cancelled', reason, banner: '', strip };
    // The Worker's word is `scope_overreach` (integrations.ts); `overreach` is kept for older links.
    if (reason === 'overreach' || reason === 'scope_overreach') return { key, view: 'overreach', reason, banner: '', strip };
    // D751: Axal holds no client, or the company is gone. Neither is the provider refusing.
    if (isUnconfigured(reason)) return { key, view: 'unconfigured', reason, banner: '', strip };
    if (reason === 'company_not_linked') return { key, view: 'company', reason, banner: '', strip };
    if (reason === 'provider_paused') return { key, view: 'paused', reason, banner: '', strip };
    return { key, view: 'refused', reason, banner: '', strip };
  }
  for (const key of ['google', 'microsoft']) {
    if (route.kind !== 'workspace' || route.key !== key) continue;
    const v = route.value;
    const strip = route.strip;
    // The Google address is printed in the banner, so only an address-shaped value is.
    const ge = /^[^\s<>"'`]{1,254}@[^\s<>"'`]{1,254}$/.test(p.get('google_email') || '') ? p.get('google_email') : '';
    if (v === 'connected') {
      const banner = p.get('warn') === 'google_email_mismatch'
        ? `Connected, but the Google account${ge ? ` ${ge}` : ''} doesn't match your StudioOS email, so "Continue with Google" sign-in was not linked.`
        : '';
      return { key, view: 'connected', reason: '', banner, strip };
    }
    const reason = codeWord(p.get('reason')) || 'unknown';
    if (CANCELLED.has(reason)) return { key, view: 'cancelled', reason, banner: '', strip };
    // `reason` comes from the address: only the map's own keys are called, so
    // `?reason=constructor` or `toString` cannot reach Object's methods.
    if (reason === 'provider_paused') return { key, view: 'paused', reason, banner: '', strip };
    const words = key === 'google' && Object.hasOwn(GOOGLE_ERRORS, reason) ? GOOGLE_ERRORS[reason](ge) : '';
    return { key, view: 'refused', reason, banner: words, strip };
  }
  const li = route.kind === 'linkedin' ? route.value : null;
  if (li) {
    const strip = ['linkedin', 'linkedin_error'];
    if (li === 'connected') return { key: 'linkedin', view: 'connected', reason: '', banner: '', strip };
    const reason = codeWord(p.get('linkedin_error')) || 'unknown';
    if (CANCELLED.has(reason)) return { key: 'linkedin', view: 'cancelled', reason, banner: '', strip };
    if (isUnconfigured(reason)) return { key: 'linkedin', view: 'unconfigured', reason, banner: '', strip };
    return { key: 'linkedin', view: 'refused', reason, banner: '', strip };
  }
  return null;
}

/**
 * Build's venture across a provider's sign-in (D686 §5.4). Before the
 * redirect the project id is kept in `sessionStorage`, a per-viewer
 * convenience read in try/catch; `/build/connect` with no `?project_id=`
 * takes it back once.
 */
export const BUILD_PROJECT_KEY = 'studioos:build-connect-project';
const sess = () => { try { return globalThis.sessionStorage || null; } catch { return null; } };
export function keepBuildProject(projectId, store = sess()) {
  const id = Number(projectId);
  if (!store || !Number.isSafeInteger(id) || id <= 0) return;
  try { store.setItem(BUILD_PROJECT_KEY, String(id)); } catch { /* storage off: the first venture is used */ }
}
export function takeBuildProject(store = sess()) {
  if (!store) return null;
  try {
    const id = Number(store.getItem(BUILD_PROJECT_KEY));
    store.removeItem(BUILD_PROJECT_KEY);
    return Number.isSafeInteger(id) && id > 0 ? id : null;
  } catch { return null; }
}

/**
 * The panel `/build/connect` opens on (D686 §5.4): a sign-in's return
 * (`oauthReturn`), else `?tool=<key>`, which opens that tool where its list
 * row would (failing → `pre`, connected → `detail`, else `pre`). Only a key
 * the catalogue holds opens anything (D651's crafted-link rule). `strip` names
 * the query keys to remove, so a reload does not replay it.
 */
export function toolDeepLink(search, catalogue) {
  const ret = oauthReturn(search);
  const list = Array.isArray(catalogue) ? catalogue : [];
  if (ret) {
    // Mercury's sign-in returns to its own page (D840), so a return here that names it is crafted, and opens nothing (D715 decision 3).
    const known = ret.key !== 'mercury' && list.some((p) => p.key === ret.key);
    return { panel: known ? { key: ret.key, view: ret.view, ret } : null, strip: ret.strip };
  }
  const p = new URLSearchParams(search || '');
  const key = codeWord((p.get('tool') || '').toLowerCase());
  if (!p.has('tool')) return null;
  const tool = key ? list.find((x) => x.key === key) : null;
  if (!tool) return { panel: null, strip: ['tool'] };
  // Where its row would open it (#1597): a failing tool's reconnect, a connected
  // one's detail, a locked one's plan; a tool that is coming soon or not set up
  // here has no step to open, so nothing opens.
  const state = toolRow(tool).state;
  const view = state === 'failing' ? 'pre' : tool.connection ? 'detail' : state === 'locked' ? 'pro'
    : state === 'soon' || state === 'unavailable' ? null : 'pre';
  return { panel: view ? { key: tool.key, view, ret: {} } : null, strip: ['tool'] };
}

/**
 * The success view's "Use as your <kind>" (D686 §5.4), from Build's
 * `GET /cycles/build/systems/choices`: offered only when exactly one core
 * system's choices hold this connection and the Worker says that kind names
 * no connector yet (`mapped: false`; a read without it offers nothing). The
 * body is the PUT's, keeping the row's Used by.
 */
const WORKSPACE_OF = Object.fromEntries(Object.entries(REGISTRY_ALIAS).map(([provider, key]) => [key, provider]));
export function coreSystemOffer(read, p, conn) {
  const workspace = WORKSPACE_OF[p?.key] || null;
  const uid = conn?.uid || null;
  if (!uid && !workspace) return null;
  const holds = (c) => (uid && c?.uid === uid) || (workspace && !c?.uid && c?.provider_key === workspace);
  const fits = (Array.isArray(read?.kinds) ? read.kinds : []).filter((k) => typeof k?.kind === 'string' && Array.isArray(k.choices) && k.choices.some(holds));
  if (fits.length !== 1 || fits[0].mapped !== false) return null;
  const k = fits[0];
  const used = typeof k.used_by === 'string' ? k.used_by : null;
  return {
    kind: k.kind,
    label: k.label || k.kind,
    body: k.kind === 'workspace' ? { provider_key: workspace, used_by: used } : { integration_uid: uid, used_by: used },
  };
}

/** The query left once a return has been read, so a reload does not replay it. */
export { stripReturn } from '../../lib/connectorsRoute.js';

// ---------- The connect flow -----------------------------------------------

/**
 * How a connector is connected, which decides the flow's middle step:
 *   'oauth'       — sign in at the provider (the `signin` view, then a redirect);
 *   'key'         — paste an API key (the `key` view);
 *   'token_first' — HubSpot: a Private App token is the working path while its
 *                   public app waits on Marketplace review; OAuth is offered beside it;
 *   'first_party' — Google, Microsoft or LinkedIn's own sign-in route.
 */
export function authKind(p) {
  if (p?.auth_type === 'none') return 'none';
  if (p?.first_party) return 'first_party';
  // D840 (#2346), D881 (#2554): a member connects Mercury only by signing in.
  if (isPersonalMercury(p)) return 'oauth';
  if (p?.auth_type === 'api_key') return 'key';
  if (p?.key === 'hubspot' && p?.supports_pat) return 'token_first';
  return 'oauth';
}

/**
 * D751 — Axal holds no client for this connector: `oauth_unconfigured`, any
 * `<key>_oauth_unconfigured`, the first-party starts' `oauth_config_missing`,
 * and the `not_configured` return. The match is on the code, never the
 * status: a 503 is also `provider_rolling_out`, and that one is `refused`.
 */
export function isUnconfigured(code) {
  const c = String(code || '');
  return c === 'oauth_unconfigured' || /_oauth_unconfigured$/.test(c) || c === 'oauth_config_missing' || c === 'not_configured';
}

/** Where a Super Admin sets a connector's keys (D751 decision 6). */
export const INTEGRATION_KEYS_HREF = '/admin/integration-keys';

/** D751 (#1881): Axal holds no OAuth client, but the connector takes a personal access token, so the token is its only way in. */
export const patOnly = (p) => !!(p?.oauthOff && p?.supports_pat);

/**
 * D751 (#1881): the way to a connector's keys, for the one person who can set
 * them. A fixed same-app path, never a value from the Worker; null for anyone
 * who is not a Super Admin, a connector Axal is not missing a client for, or
 * a coming-soon one.
 */
export function keysHref(p, { superAdmin = false } = {}) {
  if (!superAdmin || !p?.oauthOff || p.status === 'coming_soon') return null;
  return INTEGRATION_KEYS_HREF;
}

/**
 * The Integration keys link for an `unconfigured` failure: the Worker's
 * `admin_href` when it is one of this app's admin pages or tabs, else the
 * Integration keys page. A crafted value (another host, `//`, a quote) never
 * becomes a link (D651).
 */
export function adminKeysHref(data) {
  const h = data?.admin_href;
  return typeof h === 'string' && /^\/admin(?:\/[a-z0-9-]+|\?tab=[a-z0-9-]+)$/.test(h) ? h : INTEGRATION_KEYS_HREF;
}

/**
 * The view a failed connect lands on, checked in this order:
 *   `pro`              — 402, the plan refusing it;
 *   `company`          — `active_company_required`: the connector writes project data and no company is chosen (D751);
 *   `unconfigured`     — Axal holds no client for it (`isUnconfigured`, D751);
 *   `setup_unreadable` — Axal could not read whether it does (#1880's 503; a retry can work);
 *   `paused`           — HQ switched the provider off (D11104);
 *   `badkey`           — a key the provider rejected;
 *   `refused`          — anything else, the provider's own refusal among them.
 * The overreach case arrives as the sign-in's return (`oauthReturn`), never here.
 */
export function connectFailure(e, p) {
  const code = e?.code || '';
  if (e?.status === 402) return 'pro';
  if (code === 'active_company_required') return 'company';
  if (isUnconfigured(code)) return 'unconfigured';
  if (code === 'oauth_setup_unreadable') return 'setup_unreadable';
  if (code === 'provider_paused') return 'paused';
  const kind = authKind(p);
  if ((kind === 'key' || kind === 'token_first') && (e?.status === 400 || code === 'connect_failed')) return 'badkey';
  return 'refused';
}

/** The sentence each state of the flow shows, in the canvas's words, with the connector's name. */
export function flowBanner(view, name, { reason = '', banner = '' } = {}) {
  if (banner && banner !== 'rolling_out') return banner;
  switch (view) {
    case 'cancelled': return 'The sign-in was cancelled. Nothing was connected.';
    case 'refused':
      if (banner === 'rolling_out') return `${name} is still rolling out. Nothing was connected.`;
      return `${name} refused access.${reason ? ` (${reason})` : ''} Ask your ${name} admin to allow Axal StudioOS, or try again.`;
    case 'badkey': return `That key is not valid. Check it at ${name} and paste it again.`;
    // D751: Axal's side, so never "refused" and never the provider's admin. On a
    // return the member did visit the provider, so nothing "was sent" is not said.
    case 'unconfigured':
      return reason
        ? `${name} isn't set up on Axal yet, so it can't be connected. Nothing was connected.`
        : `${name} isn't set up on Axal yet, so it can't be connected. Nothing was sent to ${name}.`;
    case 'company': return `${name} connects for one company. Choose a company in the sidebar, then connect again. Nothing was connected.`;
    case 'setup_unreadable': return `Axal couldn't check whether ${name} is set up. Nothing was sent to ${name}. Try again in a minute.`;
    case 'paused': return `Axal has paused ${name} for every customer. Nothing was connected. Try again once Axal turns it back on.`;
    case 'overreach': return 'This sign-in asked for more than StudioOS uses. Nothing was connected. Report it, or try again.';
    case 'pro': return null;
    default: return null;
  }
}

/** D5810: Microsoft Teams and Microsoft 365 are one Microsoft connection. */
export const SHARED_DISCONNECT = 'This disconnects your Microsoft connection, which Microsoft Teams and Microsoft 365 share: calendar sync stops and Axal can no longer create Teams meetings for you. Events already in StudioOS stay.';

/** What a disconnect does, said before the click; a member's Mercury in their role's words (D752). */
export function disconnectNote(p, role = null) {
  // D11104: the provider is not told while it is paused, so the member has to remove Axal there.
  if (pausedByAxal(p?.connection)) {
    const name = p.display_name || 'the service';
    return `${disconnectNote({ ...p, connection: { ...p.connection, paused_by_axal: false } }, role)} Axal has paused ${name}, so ${name} is not told: remove Axal in your ${name} settings too.`;
  }
  if (isPersonalMercury(p)) return memberDisconnectNote(role);
  if (p?.first_party) {
    if (p.key === 'google') return 'Calendar and Gmail access stop, and "Continue with Google" sign-in is unlinked. Events already in StudioOS stay.';
    if (p.key === 'linkedin') return 'Sign in with LinkedIn is unlinked. Contacts you imported stay in your Network unless you also delete them below.';
    // D5810: one Microsoft grant serves both pages, so either disconnect ends both.
    if (p.key === 'teams' || p.key === 'microsoft') return SHARED_DISCONNECT;
    return 'Calendar sync stops. Events already in StudioOS stay.';
  }
  return 'Data already in StudioOS stays. The stored credentials are deleted.';
}

// ---------- Build › Connect a tool -----------------------------------------

export const TOOL_FILTERS = ['All', 'Connected', 'Not connected', 'Failing'];

/**
 * A tool's state in Build's sheet: connected, failing, not connected, coming
 * soon, or not set up here (a first-party connector with no OAuth app, or a
 * registry one whose OAuth client is unset, D751).
 */
export function toolState(p) {
  if (p.auth_type === 'none') return 'browse';
  if (p.connection) return attentionReason(p.connection) ? 'failing' : 'connected';
  if (p.connectionUnreadable) return 'unavailable';
  if (p.status === 'coming_soon') return 'soon';
  if (!p.available) return 'unavailable';
  return 'not_connected';
}

/**
 * Build's list: grouped by category in Build's order, searched and filtered.
 * `pin` names a category to draw first: the failing tool's, while the failed
 * banner shows, so the tool the banner names is in view.
 */
export function toolGroups(catalogue, { q = '', filter = 'All', pin = null } = {}) {
  const keep = (p) => {
    const s = toolState(p);
    if (filter === 'Connected') return s === 'connected';
    if (filter === 'Not connected') return s === 'not_connected' || s === 'soon' || s === 'unavailable';
    if (filter === 'Failing') return s === 'failing';
    return true;
  };
  const list = (catalogue || []).filter((p) => p.auth_type !== 'none' && matches(p, q) && keep(p));
  const groups = [];
  for (const cat of [...BUILD_CATEGORY_ORDER, null]) {
    const rows = list.filter((p) => (cat === null ? !BUILD_CATEGORY_ORDER.includes(p.category) : p.category === cat))
      .sort((a, b) => a.display_name.localeCompare(b.display_name));
    if (rows.length) groups.push({ label: cat || 'Other', rows });
  }
  if (pin) {
    const at = groups.findIndex((g) => g.label === pin || (pin === 'Other' && g.label === 'Other'));
    if (at > 0) groups.unshift(...groups.splice(at, 1));
  }
  return { groups, total: list.length };
}

/**
 * Whose company Build's connections serve (D686 §5.4): the project's own,
 * not the sidebar's. `project` is `GET /projects/:id` (or null when it could
 * not be read); `companies` the member's memberships (or null).
 *   none      the project has no company: nothing a tool reads can feed it.
 *   outside   the member is not in that company: they cannot connect for it.
 *   unreadable the project or the memberships could not be read.
 *   ok        connect, sign-in, teammate and suggestions send this company.
 */
export function projectCompany(project, companies) {
  if (project === undefined) return { state: 'loading', companyId: null, name: null };
  if (!project) return { state: 'unreadable', companyId: null, name: null };
  const id = Number(project.company_id);
  if (!Number.isSafeInteger(id) || id <= 0) return { state: 'none', companyId: null, name: null };
  if (!Array.isArray(companies)) return { state: 'unreadable', companyId: id, name: null };
  const mine = companies.find((c) => Number(c?.id) === id);
  if (!mine) return { state: 'outside', companyId: id, name: null };
  return { state: 'ok', companyId: id, name: mine.company_name || mine.name || null };
}

/** The sentence above Build's list for a company it cannot connect for; null when it can. */
export function companyBanner(scope) {
  // D8774: say which scope is missing. The tools stay connected to the account; it is the venture that has no company.
  if (scope.state === 'none') return 'This venture is not in a company yet, so no connected tool feeds it. Tools you connected stay on your account.';
  if (scope.state === 'outside') return 'You are not a member of this project\u2019s company, so you cannot connect tools for it.';
  if (scope.state === 'unreadable') return 'This project\u2019s company could not be read. Connected tools are listed, but connecting waits until it can be.';
  return null;
}

/** Whether a registry connection already serves the project's company; null when it cannot be told. */
export function servesCompany(conn, companyId) {
  if (!conn || conn.first_party || !companyId || !Array.isArray(conn.company_ids)) return null;
  return conn.company_ids.map(Number).includes(Number(companyId));
}

/** The company set `PUT /:uid/companies` takes to add the project's: the route replaces the set, so the enabled ones go too. */
export function companiesWith(conn, companyId) {
  const ids = (Array.isArray(conn?.company_ids) ? conn.company_ids : []).map(Number).filter(Number.isSafeInteger);
  return [...new Set([...ids, Number(companyId)])];
}

/** D8774: the company set without the project's company, for "Stop using for {company}" (the PUT replaces the set). */
export function companiesWithout(conn, companyId) {
  return (Array.isArray(conn?.company_ids) ? conn.company_ids : []).map(Number).filter((id) => Number.isSafeInteger(id) && id !== Number(companyId));
}

/** Only GitHub records the one venture it feeds (`config.project_id`, `config.repositories`); other tools feed the company's ventures. */
const VENTURE_BOUND = new Set(['github']);
const repositoriesOf = (conn) => {
  const cfg = conn?.config && typeof conn.config === 'object' ? conn.config : {};
  return { bound: Number(cfg.project_id), repos: Array.isArray(cfg.repositories) ? cfg.repositories.filter((r) => typeof r === 'string') : [] };
};

/**
 * D8774 (#8774): whether a connected tool feeds THIS venture, by the three
 * scopes the Worker checks before a sync lands anything (`projectEnabled`,
 * `syncGithub`): the account connection, the company it is turned on for, and
 * for GitHub the venture and repositories it reads. Null when the sheet has
 * no venture, the tool is not connected, or the scope cannot be told.
 *   no_company     the venture is in no company: nothing can feed it.
 *   company_off    connected to the account, not turned on for the venture's company.
 *   other_venture  GitHub reads repositories for another venture.
 *   no_repo        GitHub has no repository chosen for this venture.
 *   effective      all three hold.
 */
export function ventureFeed(p, scope, projectId) {
  if (!p?.connection || p.first_party || !scope || !projectId) return null;
  if (scope.state === 'none') return 'no_company';
  if (scope.state !== 'ok') return null;
  if (servesCompany(p.connection, scope.companyId) === false) return 'company_off';
  if (VENTURE_BOUND.has(p.key)) {
    const { bound, repos } = repositoriesOf(p.connection);
    if (Number.isSafeInteger(bound) && bound > 0 && bound !== Number(projectId)) return 'other_venture';
    if (bound !== Number(projectId) || !repos.length) return 'no_repo';
  }
  return 'effective';
}

/**
 * D8774 (BLS00, BLS01): the three scopes as three lines, so the account
 * connection and the venture's feed are never read as one. Null when
 * `ventureFeed` is.
 */
export function scopeLadder(p, scope, projectId, ventureName = null) {
  const feed = ventureFeed(p, scope, projectId);
  if (!feed) return null;
  const company = scope.name || 'its company';
  const account = toolState(p) === 'failing' ? `Connected · ${attentionReason(p.connection)}` : 'Connected';
  const companyLine = feed === 'no_company' ? 'This venture is in no company yet' : feed === 'company_off' ? `Not turned on for ${company}` : `On for ${company}`;
  const { repos } = repositoriesOf(p.connection);
  const ventureLine = feed === 'no_company' || feed === 'company_off' ? 'Fed by nothing yet'
    : feed === 'other_venture' ? 'Its repositories feed another venture'
      : feed === 'no_repo' ? 'No repository chosen yet'
        : VENTURE_BOUND.has(p.key) ? `Reads ${repos.length === 1 ? '1 repository' : `${repos.length} repositories`}` : `Fed through ${company}`;
  return [
    { key: 'account', label: 'Your account', value: account },
    { key: 'company', label: 'Company', value: companyLine },
    { key: 'venture', label: ventureName || 'This venture', value: ventureLine },
  ];
}

/**
 * D8774 (BLS01, BLS06 A): who may link a venture with no company. The move
 * route (`POST /projects/:id/move`) takes the venture's owner or an admin; any
 * other member is told who that is. Q2 option A: name the owner and copy a
 * link to this setup (owner pending).
 */
export function ventureOwner(project, user) {
  if (!project || typeof project !== 'object') return { canLink: false, name: null };
  const fid = Number(project.founder_id);
  const mine = !!user && (String(user.role || '').toLowerCase() === 'admin'
    || (Number.isSafeInteger(fid) && fid > 0 && Number(user.founder_id) === fid));
  const name = typeof project.founder?.name === 'string' && project.founder.name.trim() ? project.founder.name.trim() : null;
  return { canLink: mine, name };
}

/** D8774: the words for a venture in no company: the owner's step, or whose step it is. */
export function linkPrompt(owner, ventureName = null) {
  const venture = ventureName || 'this venture';
  if (owner?.canLink) return `Link ${venture} to a company and connected tools can feed it. You come back to this setup after.`;
  return `Only ${owner?.name || 'the venture’s owner'} can link ${venture} to a company. Ask them to, from Build › Connect a tool; until then no connected tool feeds it.`;
}

/** The names of the companies a connection serves, from the member's memberships; ids the member cannot see are counted. */
export function servedCompanyNames(conn, companies) {
  const ids = (Array.isArray(conn?.company_ids) ? conn.company_ids : []).map(Number).filter(Number.isSafeInteger);
  const list = Array.isArray(companies) ? companies : [];
  const names = ids.map((id) => list.find((c) => Number(c?.id) === id)).map((c) => c?.company_name || c?.name || null);
  const known = names.filter(Boolean);
  const unnamed = names.length - known.length;
  return unnamed ? [...known, unnamed === 1 ? '1 other company' : `${unnamed} other companies`] : known;
}

const andList = (xs) => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);

/**
 * D8774 (BLS07, Q1 option A): the scoped stop comes first. It turns the tool
 * off for the venture's company only; the account connection and its other
 * companies stay. For GitHub the Worker lets go of the venture and its
 * repositories in the same write (`releasedConfig` in `routes/integrations.ts`).
 */
export function stopForCompanyNote(p, scope, companies) {
  const company = scope?.name || 'this company';
  const others = servedCompanyNames({ company_ids: companiesWithout(p?.connection, scope?.companyId) }, companies);
  const stays = others.length ? `stays connected to your account and keeps serving ${andList(others)}` : 'stays connected to your account and serves no other company';
  const repos = VENTURE_BOUND.has(p?.key) ? ' The repositories chosen for this venture are let go.' : '';
  return `${p?.display_name || 'The tool'} ${stays}. It stops feeding ${company}’s ventures.${repos} Data already in StudioOS stays.`;
}

/** D8774 (BLS07 B): the account-wide disconnect, naming every company it serves, said before the click. */
export function accountDisconnectNote(p, companies) {
  // A connection whose company set is not known says nothing about companies, rather than "none".
  const known = Array.isArray(p?.connection?.company_ids);
  const served = servedCompanyNames(p?.connection, companies);
  const scope = !known ? '' : served.length ? ` It stops feeding every company it serves: ${andList(served)}.` : ' It serves no company now.';
  return `This removes ${p?.display_name || 'the tool'} from your account.${scope} ${disconnectNote(p)}`;
}

const plural = (n, one) => `${n} ${one}${n === 1 ? '' : 's'}`;
const inBuildWords = (n) => andList([plural(n.issues, 'issue'), plural(n.pull_requests, 'pull request'), plural(n.releases, 'release'), plural(n.contributors, 'contributor')]);

/**
 * D8774 part 3 (BLS07): Review, the second of Scope → Review → Result. It says
 * what stops, what stays and who acts, as label and value rows, before
 * anything is sent. `choice` is 'stop' (Stop using for {company}: the existing
 * `PUT /:uid/companies` without it) or 'account' (the existing `DELETE /:uid`).
 * What stays is counted only from `inBuild` (D9927: what the venture's last
 * sync recorded, with its time); without it the items are named, never
 * counted. `actor` is the signed-in name, or null.
 */
export function disconnectReview(p, choice, { scope = null, companies = null, ventureName = null, actor = null, inBuild = null } = {}) {
  const tool = p?.display_name || 'The tool';
  const who = actor ? `You, ${actor}.` : 'You.';
  if (choice === 'stop') {
    const company = scope?.name || 'this company';
    const others = servedCompanyNames({ company_ids: companiesWithout(p?.connection, scope?.companyId) }, companies);
    const { repos } = repositoriesOf(p?.connection);
    const rows = [
      ['Stops', `New items from ${tool} for ${company}’s ventures${ventureName ? `, ${ventureName} among them` : ''}.`],
      ['Stays', `${inBuild ? `${inBuildWords(inBuild)} already in ${ventureName || 'this venture'}’s Build, as of the last sync (${inBuild.at}).` : 'Items already in Build.'} ${tool} on your account${others.length ? `, and its use for ${andList(others)}` : ''}.`],
    ];
    if (VENTURE_BOUND.has(p?.key) && repos.length) rows.push(['Repositories', `${andList(repos)} ${repos.length === 1 ? 'is' : 'are'} let go for ${ventureName || 'this venture'}.`]);
    rows.push(['Who', who]);
    return { title: `Stop using ${tool} for ${company}?`, rows, button: `Stop using for ${company}` };
  }
  const known = Array.isArray(p?.connection?.company_ids);
  const served = servedCompanyNames(p?.connection, companies);
  return {
    title: `Disconnect ${tool} from your account?`,
    rows: [
      ['Ends for', !known ? 'Every company it serves.' : served.length ? `${andList(served)}.` : 'No company: it serves none now.'],
      ['Stops', 'Every sync of this connection, for every company it serves.'],
      ['Stays', `Data already in StudioOS. Your ${tool} account itself.`],
      ['Deleted', 'The stored credentials. Connecting again starts with signing in.'],
      ['Who', who],
    ],
    button: 'Disconnect from your account',
  };
}

const hhmmUtc = (at) => {
  const d = at instanceof Date ? at : new Date(at);
  return Number.isNaN(d.getTime()) ? null : `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')} UTC`;
};

/**
 * D8774 part 3 (BLS07): Result, read when the write has returned. It is
 * computed from the connection as it was before the write, so it can still
 * name the companies that keep the tool.
 */
export function disconnectResult(p, choice, { scope = null, companies = null, ventureName = null, at = null } = {}) {
  const tool = p?.display_name || 'The tool';
  const done = at == null ? null : hhmmUtc(at);
  const when = done ? `Done at ${done}.` : 'Done.';
  if (choice === 'stop') {
    const company = scope?.name || 'this company';
    const others = servedCompanyNames({ company_ids: companiesWithout(p?.connection, scope?.companyId) }, companies);
    const stays = others.length ? `${tool} stays connected to your account for ${andList(others)}.` : `${tool} stays connected to your account.`;
    return { title: `${tool} no longer serves ${company}`, detail: `${when} ${stays} ${ventureName || 'This venture'} keeps what it already has.` };
  }
  return { title: `${tool} is disconnected from your account`, detail: `${when} Data already in StudioOS stays.` };
}

/** The viewer's own GitHub connection's binding to this venture, from that read. */
function myBinding(tools) {
  const systems = Array.isArray(tools?.code?.systems) ? tools.code.systems : [];
  return systems.find((sys) => sys?.owner === 'You' && sys?.binding && typeof sys.binding === 'object')?.binding ?? null;
}

/**
 * D9927 (#9927 item 1, BLS07 "Stays"): what the viewer's GitHub had in this
 * venture's Build when it was last read, with that time. Null when the sync
 * recorded none (one before D9927), or the read is pending or failed.
 */
export function rowInBuild(tools) {
  const read = myBinding(tools)?.last_good_read;
  const n = read?.in_build;
  if (!n || typeof read.at !== 'string') return null;
  return { issues: n.issues, pull_requests: n.pull_requests, releases: n.releases, contributors: n.contributors, at: `${read.at.slice(0, 16).replace('T', ' ')} UTC` };
}

/**
 * D8774 part 3 (BLS04, BLS05): the last successful read of this venture on
 * Connect a tool's GitHub row, from Operating systems' Code system for the
 * viewer's own connection (`parts.tools.code.systems`, owner "You"). Null
 * when the read holds no such system.
 */
export function rowLastRead(tools, ventureName = null) {
  const b = myBinding(tools);
  if (!b) return null;
  const read = b.last_good_read && typeof b.last_good_read.at === 'string' ? b.last_good_read : null;
  const venture = ventureName || 'this venture';
  const text = read
    ? `Last successful read of ${venture}: ${read.at} · ${read.source || 'source not recorded'}${read.partial ? ' (partly synced)' : ''}`
    : `Last successful read of ${venture}: none yet`;
  const stale = b.stale && Number.isSafeInteger(b.stale.hours) ? `Stale · ${b.stale.hours} h` : b.stale ? 'Stale' : null;
  return { text, stale };
}

/**
 * D9927 (#9927, BLS11 A–F): which phone sheet Build's Connect a tool draws
 * above its list below 1024px, with the step eyebrow the canvas gives it.
 * Pure. The canvas draws the setup for GitHub, the one tool that records the
 * venture it reads, so with no GitHub in the catalogue there is no card and
 * the list's own prompt stands. Null for a state no BLS11 frame draws.
 *   A  step 1: the venture is in no company and the viewer may link it.
 *   F  the venture is in no company and only its owner (or an admin) may link it.
 *   C  step 3: GitHub serves the venture's company, no repository chosen for it.
 *   D  healthy: all three scopes hold; the last read and what it feeds.
 * B (step 2, the link sheet) and E (the stop or disconnect sheet) open from
 * these; `PHONE_STEP` holds their eyebrows. Item counts per module are not
 * recorded for a connection (#9927 item 1), so `feeds` names modules only.
 */
export const PHONE_STEP = Object.freeze({ link: 'Step 1 of 3', company: 'Step 2 of 3', repositories: 'Step 3 of 3', stop: 'Scope' });

export function phoneSetup(catalogue, { scope = null, projectId = null, project = null, user = null, ventureName = null } = {}) {
  const gh = Array.isArray(catalogue) ? catalogue.find((p) => p?.key === 'github') : null;
  if (!gh || !scope || !projectId) return null;
  const tool = gh.display_name || 'GitHub';
  const venture = ventureName || 'this venture';
  const title = `${tool} for ${venture}`;
  if (scope.state === 'none') {
    const owner = ventureOwner(project, user);
    if (owner.canLink) {
      const fid = Number(project?.founder_id);
      const own = !!user && Number.isSafeInteger(fid) && fid > 0 && Number(user.founder_id) === fid;
      return {
        frame: 'A', key: gh.key, eyebrow: PHONE_STEP.link, title,
        fix: `Link ${venture} to a company`,
        why: own ? `You own ${venture}, so you can. This setup opens again after.` : `Axal admins may link ${venture}. This setup opens again after.`,
        button: 'Link to a company…', foot: 'Feeds nothing until it is linked.',
      };
    }
    const name = owner.name || null;
    return {
      frame: 'F', key: gh.key, eyebrow: 'Who can fix this', title,
      owner: name ? `${name}, the venture’s owner` : 'The venture’s owner',
      why: `Only ${name || 'the venture’s owner'} (or an Axal admin) can link ${venture} to a company.`,
      button: 'Copy link to this setup',
    };
  }
  const feed = ventureFeed(gh, scope, projectId);
  if (feed === 'no_repo') {
    return { frame: 'C', key: gh.key, eyebrow: PHONE_STEP.repositories, title: 'Choose repositories', feeds: venture, company: scope.name || 'its company', button: 'Choose repositories' };
  }
  if (feed === 'effective') {
    const feeds = (Array.isArray(gh.feeds) ? gh.feeds : []).map((k) => moduleLabel(gh, k)).filter(Boolean);
    return { frame: 'D', key: gh.key, eyebrow: `Feeds ${venture}`, title, feeds, button: 'Stop or disconnect…' };
  }
  return null;
}

/** The plan a locked tool needs, by its plan's name (#2182); never the canvas's placeholder "Pro". */
export const UPGRADE_TIER = TIER_LABEL;

/**
 * One row of Build's list (D686 §3.1 items 2 and 5): its line under the name,
 * its pill, and the one action it offers.
 *   failing   "Sign-in expired" → reconnect; "Last sync failed" → retry
 *             (a sync); "Daily limit reached" → none: waiting is the fix.
 *   connected → disconnect (with an inline confirm); the name opens its detail.
 *   locked    → the real tier's pill and "Upgrade to Validate + Build" / "to Raise + Grow".
 *   soon      → "Will feed …", no action.
 */
export function toolRow(p, ctx = null) {
  const scoped = ctx ? scopedRow(p, ctx) : null;
  if (scoped) return scoped;
  const s = toolState(p);
  const feeds = feedsLabel(p);
  const tier = UPGRADE_TIER[p.tier] || null;
  if (p.locked && !p.connection && p.available) {
    return { state: 'locked', pill: [tier || 'Paid plan', 'info'], detail: feeds ? `Feeds ${feeds}` : (p.capabilities || []).slice(0, 2).join(', '),
      action: 'upgrade', actionLabel: tier ? `Upgrade to ${tier}` : 'See plans' };
  }
  // Decision 9: a member's Mercury has no sync to try again; its fix is a new token.
  if (s === 'failing' && isPersonalMercury(p)) {
    return { state: s, pill: ['Failing', 'danger'], detail: attentionReason(p.connection), action: 'reconnect', actionLabel: 'Reconnect' };
  }
  if (s === 'failing') {
    const why = attentionReason(p.connection);
    const action = why === 'Sign-in expired' ? 'reconnect' : why === 'Last sync failed' ? 'retry' : null;
    return { state: s, pill: ['Failing', 'danger'], detail: `${why} · last good sync ${lastSyncLabel(p.connection)}`,
      action, actionLabel: action === 'reconnect' ? 'Reconnect' : action === 'retry' ? 'Try again' : null };
  }
  if (pausedByAxal(p.connection)) return { state: s, pill: ['Paused by Axal', 'neutral'], detail: pausedNote(p.connection), action: 'disconnect', actionLabel: 'Disconnect' };
  if (s === 'connected') {
    const synced = isPersonalMercury(p) ? ` · ${PERSONAL_LAST_SYNC.toLowerCase()}` : p.connection.last_synced_at ? ` · synced ${lastSyncLabel(p.connection)}` : ' · last sync not recorded';
    return { state: s, pill: ['Connected', 'ok'], detail: `${feeds ? `Feeds ${feeds}` : (p.capabilities || []).slice(0, 2).join(', ')}${synced}`, action: 'disconnect', actionLabel: 'Disconnect' };
  }
  if (s === 'soon') return { state: s, pill: ['Coming soon', 'neutral'], detail: feeds ? `Will feed ${feeds}` : 'What it will feed is not recorded', action: null, actionLabel: null };
  if (s === 'unavailable') return { state: s, pill: [p.unreadable || p.connectionUnreadable ? 'Status unreadable' : 'Not set up here', 'neutral'], detail: feeds ? `Feeds ${feeds}` : (p.capabilities || []).slice(0, 2).join(', '), action: null, actionLabel: null };
  return { state: s, pill: ['Not connected', 'neutral'], detail: feeds ? `Feeds ${feeds}` : (p.capabilities || []).slice(0, 2).join(', '), action: 'connect', actionLabel: 'Connect' };
}

/**
 * D8774 (BLS01, BLS03): a connected tool's row when it does not feed this
 * venture. It never says "Feeds …" or offers Disconnect as its action then;
 * Disconnect stays in the tool's Details. `ctx` is `{ scope, projectId,
 * ventureName }`. Null when the tool feeds the venture (the plain row says so).
 *   no_company     Account only; the banner holds the one action (Link to a company…).
 *   company_off    "Use for {company}".
 *   no_repo        Choose repositories, with what will feed after a sync (no counts).
 *   other_venture  Choose repositories for this venture.
 * A failing tool keeps its failing row unless its scope says it feeds nothing anyway.
 */
function scopedRow(p, { scope, projectId, ventureName = null } = {}) {
  const feed = ventureFeed(p, scope, projectId);
  if (!feed || feed === 'effective') return null;
  const s = toolState(p);
  const venture = ventureName || 'this venture';
  const company = scope.name || 'this company';
  const feeds = feedsLabel(p);
  if (feed === 'no_company') {
    return { state: s, feed, pill: ['Account only', 'neutral'], detail: `Connected to your account · feeds nothing in ${venture} until it is in a company`, action: null, actionLabel: null };
  }
  if (feed === 'company_off') {
    return { state: s, feed, pill: ['Account only', 'neutral'], detail: `Connected to your account · not turned on for ${company}, so it feeds nothing here`, action: 'enable', actionLabel: `Use for ${company}` };
  }
  if (s === 'failing') return null;
  const after = feeds ? ` · after a sync it will feed ${feeds}` : '';
  if (feed === 'other_venture') {
    return { state: s, feed, pill: ['Another venture', 'neutral'], detail: `On for ${company} · its repositories feed another venture, not ${venture}${after}`, action: 'choose', actionLabel: 'Choose repositories' };
  }
  return { state: s, feed, pill: ['Choose repositories', 'warn'], detail: `On for ${company} · no repository chosen for ${venture}, so nothing is read yet${after}`, action: 'choose', actionLabel: 'Choose repositories' };
}

/**
 * "Try again"'s answer, in words: the Worker's sentence for a refusal it can
 * explain, Reconnect when the tool has no sync of its own (422).
 */
export function retryOutcome(e) {
  if (!e) return { tone: 'ok', text: 'Synced.', reconnect: false };
  const code = e?.code || e?.data?.error || e?.data?.detail || '';
  if (e?.status === 422 || code === 'sync_not_supported') return { tone: 'warn', text: 'This tool has no sync of its own. Reconnect it instead.', reconnect: true };
  return { tone: 'danger', text: e?.message || 'The sync failed.', reconnect: false };
}

/**
 * "3 Oct · 14:05": when a sync failed, from the Worker's `last_error_at`
 * (UTC, with or without its zone, as `agoLabel` reads it), drawn in the
 * viewer's zone. Null when it is not a time.
 */
export function failedAt(iso, timeZone = undefined) {
  if (!iso) return null;
  const t = utcTime(iso);
  if (!Number.isFinite(t)) return null;
  const d = new Date(t);
  try {
    const day = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', timeZone }).format(d);
    const time = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone }).format(d);
    return `${day} · ${time}`;
  } catch { return null; }
}

/** The locked banner's and the paid-plan panel's promise (D686 §3.1 item 3): a manual sync is not tier-gated since #1611. */
export const FREE_KEEPS_TOOLS = 'Free keeps every tool you have already connected.';
export const FREE_KEEPS_CONNECTORS = 'Free keeps every connector you already have.';

/** The banner above Build's list: a failing tool first, then a locked one; null when neither. */
export function toolBanner(catalogue, { timeZone } = {}) {
  const failing = (catalogue || []).find((p) => toolState(p) === 'failing');
  if (failing && isPersonalMercury(failing)) {
    return { tone: 'danger', view: 'failed', key: failing.key, text: personalToolBanner(failing.connection.last_error) };
  }
  if (failing) {
    // "<Name> sync failed at <D Mon> · <HH:MM>. <feeds> shows the last good data." (D686 §5.4);
    // without the Worker's failure time, the last good sync is the sentence.
    const at = failedAt(failing.connection.last_error_at, timeZone);
    const feeds = feedsLabel(failing);
    const when = agoLabel(failing.connection.last_synced_at);
    return {
      tone: 'danger',
      view: 'failed',
      key: failing.key,
      text: at
        ? `${failing.display_name} sync failed at ${at}. ${feeds ? `${feeds} ${feeds.includes(',') ? 'show' : 'shows'}` : 'What it feeds shows'} the last good data.`
        : `${failing.display_name}: ${attentionReason(failing.connection).toLowerCase()}. ${when ? `The last good sync was ${when}; ` : ''}what it feeds keeps the last good data.`,
    };
  }
  const locked = (catalogue || []).find((p) => p.locked && p.available && !p.connection);
  if (locked) {
    return {
      tone: 'neutral',
      view: 'locked',
      text: `${locked.category ? `${locked.category} connections` : locked.display_name} ${locked.category ? 'are' : 'is'} part of the ${TIER_LABEL[locked.tier] || 'paid'} plan. ${FREE_KEEPS_TOOLS}`,
    };
  }
  return null;
}
