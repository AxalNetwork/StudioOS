/**
 * D651 (#1463) — the Connectors page: its rules (connectorsModel.js), the
 * section and Build's "Connect a tool" drawn in each state, the connector
 * sheet's views, and the doors: the user menu, the Account section, the
 * redirect from Integrations that keeps a provider's sign-in return, and
 * Build's header.
 *
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/connectors_page_d651.test.mjs
 */
import test from 'node:test';
import { pilotReturn } from '../../cloudflare-worker/src/integrations/pilotReturn.ts';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';

import {
  agoLabel, attentionReason, authKind, buildCatalogue, cardAction, cardPill, categoryOf, companiesLabel,
  INTEGRATION_KEYS_HREF, adminKeysHref, keysHref, patOnly, toolDeepLink, toolRow, connectFailure, connectionStatus, connectorsRedirect, isUnconfigured, discoverSections, disconnectNote, doesLabel,
  feedsLabel, firstPartyConnection, flowBanner, lastSyncLabel, oauthReturn, pageOf, stripReturn, toolBanner,
  toolGroups, toolState, yoursRows,
} from '../src/pages/account/connectorsModel.js';
import { ConnectorsView, AddMenu, RequestSheet } from '../src/pages/account/AccountConnectors.jsx';
import { pageAction, pageEntry, pageNotice } from '../src/pages/account/connectorPageModel.js';
import { discoverFacets } from '../src/pages/account/discoverModel.js';
import { ConnectorPanel, SheetFrame, openingView } from '../src/pages/account/ConnectorSheet.jsx';
import { ConnectToolView } from '../src/pages/account/ConnectToolSheet.jsx';
import { cycleDef, cycleRouteText } from './_cycleBands.mjs'; // D5615: CycleRoute.jsx and its cycle entries in defs/

const read = (f) => readFileSync(resolve(process.cwd(), f), 'utf8');
const html = (el, entry = '/account/connectors') => renderToStaticMarkup(h(MemoryRouter, { initialEntries: [entry] }, el));
const text = (s) => s.replace(/<[^>]+>/g, ' ').replace(/&#x27;/g, "'").replace(/&amp;/g, '&').replace(/\s+/g, ' ');

const NOW = Date.parse('2026-10-09T12:00:00Z');
const P = (key, display_name, integration_type, status, tier, auth_type, extra = {}) => ({
  key, display_name, integration_type, status, tier, auth_type,
  description: `${display_name} description.`, capabilities: [`${display_name} cap one`, `${display_name} cap two`],
  docs_url: `https://example.test/${key}`, has_implementation: status !== 'coming_soon', locked_for_user: false, ...extra,
});
const PROVIDERS = [
  P('hubspot', 'HubSpot', 'crm', 'live', 'growth', 'oauth2', { supports_pat: true }),
  P('calendly', 'Calendly', 'scheduling', 'live', 'free', 'oauth2', { supports_pat: true }),
  P('salesforce', 'Salesforce', 'crm', 'coming_soon', 'studio', 'oauth2'),
  P('carta', 'Carta', 'cap_table', 'beta', 'studio', 'oauth2', { locked_for_user: true }),
  P('slack', 'Slack', 'messaging', 'beta', 'free', 'oauth2'),
  P('crunchbase', 'Crunchbase', 'data_feed', 'beta', 'growth', 'api_key'),
  P('stripe', 'Stripe', 'data_feed', 'live', 'growth', 'oauth2'),
  P('affinity', 'Affinity', 'crm', 'coming_soon', 'studio', 'api_key'),
];
const ITEMS = [
  { uid: 'u-stripe', provider_key: 'stripe', status: 'active', last_synced_at: '2026-10-09 11:48:00', last_error: null, config: {} },
  { uid: 'u-hub', provider_key: 'hubspot', status: 'error', last_synced_at: '2026-10-07 12:00:00', last_error: 'invalid_grant: token expired', config: {} },
  { uid: 'u-slack', provider_key: 'slack', status: 'active', last_synced_at: null, last_error: null, config: {} },
];
const FIRST = {
  google: { configured: true, connected: true, google_email: 'me@example.test' },
  microsoft: { configured: false, connected: false },
  linkedin: null,
};
// D753 (#1955): the first-party rows' words come from the Worker, not `FIRST_PARTY`.
const FIRST_CARDS = [
  { key: 'google', category: 'Calendar and workspace', made_by: { name: 'Google' }, description: 'Google Calendar description.', capabilities: ['Calendar', 'Gmail invites'] },
  { key: 'microsoft', category: 'Calendar and workspace', made_by: { name: 'Microsoft' }, description: 'Microsoft 365 description.', capabilities: ['Calendar', 'Two-way sync'] },
  { key: 'linkedin', category: 'Data', made_by: { name: 'LinkedIn' }, description: 'LinkedIn description.', capabilities: ['Sign in with LinkedIn'] },
];
const CAT = buildCatalogue({ providers: PROVIDERS, items: ITEMS, waitlist: [{ provider_key: 'affinity' }], firstParty: FIRST, firstPartyCards: FIRST_CARDS });
const byKey = (k) => CAT.find((p) => p.key === k);
const ready = (catalogue = CAT, extra = {}) => ({ status: 'ready', catalogue, items: [], itemsFailed: false, reload() {}, ...extra });

// ------------------------------------------------------------------ the rules

test('categories: the registry type in the canvas words, Stripe as Payments, and D650 category first', () => {
  assert.equal(categoryOf({ key: 'hubspot', integration_type: 'crm' }), 'CRM');
  assert.equal(categoryOf({ key: 'calendly', integration_type: 'scheduling' }), 'Calendar');
  assert.equal(categoryOf({ key: 'stripe', integration_type: 'data_feed' }), 'Payments');
  assert.equal(categoryOf({ key: 'crunchbase', integration_type: 'data_feed' }), 'Data');
  assert.equal(categoryOf({ key: 'x', integration_type: 'crm', category: 'Docs' }), 'Docs');
  assert.equal(categoryOf({ key: 'x', integration_type: 'custom' }), null, 'an unknown type is not guessed');
});

test('the catalogue joins connections, the waitlist, the plan lock and the first-party three', () => {
  assert.equal(byKey('stripe').connection.uid, 'u-stripe');
  assert.equal(byKey('calendly').connection, null);
  assert.equal(byKey('affinity').joined, true);
  assert.equal(byKey('salesforce').joined, false);
  assert.equal(byKey('carta').locked, true);
  assert.equal(byKey('stripe').locked, false);
  assert.equal(byKey('salesforce').available, false);
  assert.equal(byKey('crunchbase').available, true);
  assert.equal(byKey('google').connection.external_account_name, 'me@example.test');
  assert.equal(byKey('google').available, true);
  assert.equal(byKey('microsoft').available, false, 'not configured on this deployment');
  assert.equal(byKey('microsoft').connection, null);
  assert.equal(byKey('linkedin').unreadable, true, 'an unread status is not "not connected"');
  assert.equal(byKey('linkedin').available, false);
  assert.equal(firstPartyConnection('google', { connected: false }), null);
  // A registry entry for a first-party key (D650) wins over the built-in one.
  const dup = buildCatalogue({ providers: [P('google', 'Google (registry)', 'scheduling', 'live', 'free', 'oauth2')], firstParty: {} });
  assert.equal(dup.filter((p) => p.key === 'google').length, 1);
  assert.equal(dup.find((p) => p.key === 'google').display_name, 'Google (registry)');
});

test('a successful catalogue with an unreadable connection list keeps descriptions but disables connection actions', () => {
  const unknown = buildCatalogue({ providers: PROVIDERS, items: [], firstParty: FIRST, firstPartyCards: FIRST_CARDS, connectionsReadable: false });
  const stripe = unknown.find((p) => p.key === 'stripe');
  assert.equal(stripe.description, 'Stripe description.');
  assert.equal(stripe.connection, null);
  assert.equal(stripe.connectionUnreadable, true);
  assert.equal(cardAction(stripe), 'unavailable', 'unknown is never presented as addable or unconnected');
  assert.deepEqual(toolRow(stripe), { state: 'unavailable', pill: ['Status unreadable', 'neutral'], detail: 'Stripe cap one, Stripe cap two', action: null, actionLabel: null });
  const entry = pageEntry({ data: ready(unknown, { itemsFailed: true }), key: 'stripe' });
  assert.equal(entry.state, 'ready', 'descriptive detail remains available');
  assert.deepEqual(pageAction(entry.p), { kind: 'unavailable', label: 'Status unreadable', note: "Axal couldn't read whether Stripe is set up here." });
});

test('status: the Worker’s error says why it needs attention, and only a real error does', () => {
  assert.equal(attentionReason({ status: 'active', last_error: null }), '');
  assert.equal(attentionReason({ status: 'error', last_error: 'github_sign_in_expired: Sign in to GitHub again.' }), 'Sign-in expired');
  assert.equal(attentionReason({ status: 'error', last_error: 'invalid_grant: token expired' }), 'Sign-in expired');
  assert.equal(attentionReason({ status: 'error', last_error: 'HTTP 401 from provider' }), 'Sign-in expired');
  assert.equal(attentionReason({ status: 'active', last_error: 'rate_limited:1760000000000' }), 'Daily limit reached');
  assert.equal(attentionReason({ status: 'error', last_error: 'timeout' }), 'Last sync failed');
  assert.equal(attentionReason({ status: 'error', last_error: null }), 'Last sync failed');
  assert.equal(attentionReason({ status: 'paused', last_error: null }), '');
  assert.deepEqual(connectionStatus(ITEMS[0], byKey('stripe')), { label: 'Connected', tone: 'ok', why: '' });
  assert.deepEqual(connectionStatus(ITEMS[1], byKey('hubspot')), { label: 'Needs attention', tone: 'warn', why: 'Sign-in expired' });
  assert.equal(connectionStatus(ITEMS[2], byKey('slack')).label, 'Beta');
  assert.equal(connectionStatus({ status: 'paused' }, byKey('stripe')).label, 'Paused');
  assert.equal(connectionStatus(ITEMS[0], byKey('stripe'), { syncing: true }).label, 'Syncing');
  assert.equal(connectionStatus(null, byKey('stripe')), null);
});

test('a field the registry does not carry yet is null, never a guess; D650’s fields fill it', () => {
  const stripe = byKey('stripe');
  assert.equal(doesLabel(stripe), null);
  assert.equal(feedsLabel(stripe), null);
  assert.equal(companiesLabel(stripe.connection), null);
  assert.equal(doesLabel({ pulls: [{ what: 'Charges' }], sends: [] }), 'Pulls in');
  assert.equal(doesLabel({ pulls: [], sends: [{ what: 'Leads' }] }), 'Sends out');
  assert.equal(doesLabel({ pulls: [{ what: 'Deals' }], sends: [{ what: 'Leads' }] }), 'Both');
  assert.equal(doesLabel({ pulls: [], sends: [] }), null);
  assert.equal(feedsLabel({ feeds: ['revenue_traction', { key: 'customers', label: 'Customers' }] }), 'Revenue traction, Customers');
  assert.equal(companiesLabel({ companies: [{ company_id: 1 }, { company_id: 2, enabled: false }, { company_id: 3 }] }), '2 of 3');
  assert.equal(companiesLabel({ companies: [{ company_id: 1 }, { company_id: 2 }] }), 'All');
});

test('last sync: relative, and "Not recorded · never ran" when it never ran', () => {
  assert.equal(lastSyncLabel(ITEMS[0], NOW), '12 min ago');
  assert.equal(lastSyncLabel({ last_synced_at: '2026-10-09T09:00:00Z' }, NOW), '3 h ago');
  assert.equal(lastSyncLabel(ITEMS[1], NOW), '2 days ago');
  assert.equal(agoLabel('2026-10-08T11:00:00Z', NOW), '1 day ago');
  assert.equal(agoLabel('2026-10-09T11:59:30Z', NOW), 'just now');
  assert.equal(lastSyncLabel(ITEMS[2], NOW), 'Not recorded · never ran');
  assert.equal(agoLabel('not a date', NOW), null);
});

test('Yours: search, filter, sort, and a count with pages', () => {
  const names = (rows) => rows.map((r) => r.p.key);
  assert.deepEqual(names(yoursRows(CAT)), ['google', 'hubspot', 'slack', 'stripe']);
  assert.deepEqual(names(yoursRows(CAT, { filter: 'attention' })), ['hubspot']);
  assert.deepEqual(names(yoursRows(CAT, { filter: 'connected' })), ['google', 'slack', 'stripe']);
  assert.deepEqual(names(yoursRows(CAT, { filter: 'paused' })), []);
  assert.deepEqual(names(yoursRows(CAT, { q: 'pay' })), ['stripe'], 'the category is searched');
  assert.deepEqual(names(yoursRows(CAT, { sort: 'status' })), ['hubspot', 'google', 'slack', 'stripe']);
  assert.deepEqual(names(yoursRows(CAT, { sort: 'sync' })), ['stripe', 'hubspot', 'google', 'slack']);
  assert.equal(pageOf(yoursRows(CAT), 1).count, '1–4 of 4');
  const many = Array.from({ length: 23 }, (_, i) => i);
  assert.deepEqual(pageOf(many, 3), { rows: [20, 21, 22], page: 3, pages: 3, count: '21–23 of 23' });
  assert.equal(pageOf(many, 9).page, 3, 'a page past the end lands on the last');
  assert.equal(pageOf([], 1).count, '0 of 0');
});

test('Discover: the categories, the sections, and each card’s corner and pill', () => {
  assert.deepEqual(discoverFacets(CAT, []).categories.map((r) => r.label), ['CRM', 'Payments', 'Calendar', 'Calendar and workspace', 'Messaging', 'Cap table', 'Data'], 'Google Calendar and Microsoft 365 sit in Calendar and workspace (D686 §3.1 item 6)');
  const all = discoverSections(CAT, 'All');
  assert.deepEqual(all.map((s) => s.title), ['Top connectors', 'Coming soon']);
  assert.deepEqual(all[1].cards.map((p) => p.key), ['salesforce', 'affinity']);
  assert.ok(all[0].cards.some((p) => p.key === 'microsoft'), 'a connector this deployment cannot connect stays listed, with its reason');
  assert.ok(!all[0].cards.some((p) => p.key === 'salesforce'));
  assert.deepEqual(discoverSections(CAT, 'CRM')[0].cards.map((p) => p.key), ['hubspot', 'salesforce', 'affinity']);
  assert.deepEqual(discoverSections(CAT, 'Suggested for you'), [{ title: 'Suggested for you', cards: null }], 'no suggestion is invented before D650');
  const sug = discoverSections(CAT, 'Suggested for you', { suggestions: [{ key: 'crunchbase', reason: 'Research has no funding data yet.' }, { key: 'nope' }] });
  assert.deepEqual(sug[0].cards.map((p) => [p.key, p.why]), [['crunchbase', 'Research has no funding data yet.']]);
  assert.equal(cardAction(byKey('calendly')), 'add');
  assert.equal(cardAction(byKey('stripe')), 'connected');
  assert.equal(cardAction(byKey('salesforce')), 'notify');
  assert.equal(cardAction(byKey('affinity')), 'joined');
  assert.equal(cardAction(byKey('microsoft')), 'unavailable');
  assert.deepEqual(cardPill(byKey('salesforce')), { label: 'Coming soon', tone: 'neutral' });
  assert.deepEqual(cardPill(byKey('carta')), { label: 'Raise + Grow', tone: 'info' });
  assert.deepEqual(cardPill(byKey('crunchbase')), { label: 'Beta', tone: 'info' });
  assert.equal(cardPill(byKey('stripe')), null);
});

test('a provider’s sign-in return: which sheet opens, on which view, and what is stripped', () => {
  assert.deepEqual(oauthReturn('?oauth=ok&provider=HubSpot'), { key: 'hubspot', view: 'connected', reason: '', banner: '', strip: ['oauth', 'provider', 'reason'] });
  assert.equal(oauthReturn('?oauth=error&provider=stripe&reason=access_denied').view, 'cancelled');
  assert.equal(oauthReturn('?oauth=error&provider=stripe&reason=overreach').view, 'overreach');
  assert.deepEqual(oauthReturn('?oauth=error&provider=stripe&reason=server_error'), { key: 'stripe', view: 'refused', reason: 'server_error', banner: '', strip: ['oauth', 'provider', 'reason'] });
  assert.equal(oauthReturn('?oauth=rolling_out&provider=carta').banner, 'rolling_out');
  assert.equal(oauthReturn('?oauth=ok'), null, 'a return that names no provider opens nothing');
  assert.equal(oauthReturn('?google=connected').view, 'connected');
  assert.match(oauthReturn('?google=connected&warn=google_email_mismatch&google_email=a%40b.test').banner, /a@b\.test doesn't match your StudioOS email/);
  assert.match(oauthReturn('?google=error&reason=email_mismatch&google_email=a%40b.test').banner, /That Google account \(a@b\.test\) doesn't match/);
  for (const r of ['constructor', 'toString', '__proto__', 'hasOwnProperty']) {
    assert.equal(oauthReturn(`?google=error&reason=${r}`).banner, '', `reason=${r} reaches no inherited method`);
  }
  assert.deepEqual(oauthReturn('?microsoft=connected'), { key: 'microsoft', view: 'connected', reason: '', banner: '', strip: ['microsoft', 'warn', 'google_email', 'reason'] });
  assert.equal(oauthReturn('?microsoft=error&reason=timeout').view, 'refused');
  assert.equal(oauthReturn('?linkedin=error&linkedin_error=oauth_denied').view, 'cancelled');
  assert.equal(oauthReturn('?linkedin=connected').key, 'linkedin');
  assert.equal(oauthReturn('?tab=x'), null);
  assert.equal(stripReturn('?oauth=ok&provider=stripe&keep=1', ['oauth', 'provider', 'reason']), '?keep=1');
  assert.equal(stripReturn('?oauth=ok&provider=stripe', ['oauth', 'provider']), '');
});

test('THE REDIRECT KEEPS OAUTH RETURNS WORKING: /integrations?… lands on its connector\'s page with its query (D753)', () => {
  // Every place a provider's sign-in returns to, as the Worker writes it.
  // D686 (#1592): the connector callback returns through one destination,
  // read from the signed state. It is still /integrations unless that state
  // says build or names a valid provider-bound pilot task; legacy returns stay here.
  const integrations = read('cloudflare-worker/src/routes/integrations.ts');
  const base = integrations.match(/export function returnBase\(extra: [^)]*\): string \{\n([\s\S]*?)\n\}/);
  assert.ok(base, 'integrations.ts defines returnBase(extra)');
  const returnBase = new Function('pilotReturn', 'extra', base[1]).bind(null, pilotReturn);
  for (const extra of [undefined, null, {}, { return_to: 'integrations' }, { return_to: 'https://evil.example' }, { return_to: '/x' }, { return_to: 'BUILD' }]) {
    assert.equal(returnBase(extra), '/integrations', `${JSON.stringify(extra)} returns to /integrations`);
  }
  assert.equal(returnBase({ return_to: 'build' }), '/build/connect');
  assert.equal(returnBase({ return_to: 'validate_research', pilot_provider: 'typeform', project_id: 41 }), '/validate/customer-research');
  assert.equal(returnBase({ return_to: 'grow_results', pilot_provider: 'google_search_console', project_id: 41 }), '/grow/distribution/results');
  assert.equal(returnBase({ return_to: 'grow_results', pilot_provider: 'typeform', project_id: 41 }), '/integrations');
  // #1597: each redirect goes through returnQuery(consumed?.extra, …), which adds Build's venture from the same signed state.
  assert.match(integrations, /c\.redirect\(returnQuery\(consumed\?\.extra, `oauth=ok&provider=\$\{encodeURIComponent\(provider\)\}`\)\)/);
  assert.match(integrations, /return `\$\{returnBase\(extra\)\}\?\$\{outcome\}\$\{venture\}`;/);
  // Every callback redirect (ok, provider error, company not linked,
  // paused by Axal (D11104), rolling out, scope overreach, a failed connect) goes through it.
  const redirects = integrations.match(/c\.redirect\([^\n]*/g) || [];
  assert.equal(redirects.length, 7, 'the seven callback redirects');
  for (const r of redirects) assert.match(r, /^c\.redirect\(returnQuery\(consumed\?\.extra, `oauth=(ok|error|rolling_out)&provider=\$\{encodeURIComponent\(provider\)\}/, r);
  for (const reason of ['company_not_linked', 'scope_overreach', 'provider_paused']) {
    assert.ok(redirects.some(r => r.includes(`&reason=${reason}\``)), `${reason} redirects through the destination`);
  }
  assert.ok(redirects.some(r => r.includes('`oauth=rolling_out&')), 'rolling_out redirects through the destination');
  const calendar = read('cloudflare-worker/src/routes/calendar.ts');
  assert.match(calendar, /returnTo === 'integrations' \? `\$\{base\}\/integrations`/);
  assert.match(calendar, /parseReturn\(returnTo\)\.kind === 'build' \? `\$\{base\}\/build\/connect`/);
  const linkedin = read('cloudflare-worker/src/routes/linkedin.ts');
  assert.match(linkedin, /returnTo === 'integrations' \? '\/integrations'/);
  assert.match(linkedin, /kind === 'build' \? '\/build\/connect'/);
  for (const [search, key] of [['?oauth=ok&provider=stripe', 'stripe'], ['?google=connected', 'google'], ['?microsoft=connected', 'microsoft'], ['?linkedin=connected', 'linkedin']]) {
    const to = connectorsRedirect({ search, hash: '#x' });
    // D753 decision 6: each return goes to its own connector's page.
    assert.deepEqual(to, { pathname: `/account/connectors/${key}`, search, hash: '#x' });
    assert.equal(oauthReturn(to.search).view, 'connected', `${search} still opens the connected view`);
  }
  // Both old addresses route through it, and ask for the once-only notice.
  const app = read('frontend/src/App.jsx');
  // D5810: plus the page a Microsoft sign-in began on (Teams), read once from this tab.
  assert.match(app, /<Navigate to=\{connectorsRedirect\(loc, \{ from \}\)\} state=\{\{ connectorsMoved: true \}\} replace \/>/);
  assert.match(app, /const \[from\] = useState\(\(\) => takeSignInFrom\(\)\);/);
  assert.match(app, /<Route path="\/integrations" element=\{authOnly\(<IntegrationsRedirect \/>\)\} \/>/);
  assert.doesNotMatch(app, /<Route path="\/account\/integrations" element=\{authOnly\(<IntegrationsRedirect \/>\)\} \/>/);
  // The section reads the return from the address it lands on, and strips it.
  const section = read('frontend/src/pages/account/AccountConnectors.jsx');
  assert.match(section, /const \[ret\] = useState\(\(\) => oauthReturn\(location\.search\)\);/);
  assert.match(section, /search: stripReturn\(location\.search, ret\.strip\)/);
  // D753 — any other return goes on to its connector's page.
  assert.match(section, /navigate\(\{ pathname: connectorPagePath\(ret\.key\), search: location\.search, hash: location\.hash \}, \{ replace: true, state: location\.state \}\)/);
});

test('the connect flow: how each connector connects, where a failure lands, and what each state says', () => {
  assert.equal(authKind(byKey('crunchbase')), 'key');
  assert.equal(authKind(byKey('hubspot')), 'token_first');
  assert.equal(authKind(byKey('calendly')), 'oauth');
  assert.equal(authKind(byKey('google')), 'first_party');
  assert.equal(connectFailure({ status: 402 }, byKey('stripe')), 'pro');
  assert.equal(connectFailure({ status: 400, code: 'connect_failed' }, byKey('crunchbase')), 'badkey');
  assert.equal(connectFailure({ status: 400, code: 'connect_failed' }, byKey('hubspot')), 'badkey');
  assert.equal(connectFailure({ status: 400, code: 'connect_failed' }, byKey('stripe')), 'refused', 'an OAuth connector has no key to be bad');
  assert.equal(connectFailure({ status: 503, code: 'coming_soon' }, byKey('crunchbase')), 'refused');
  assert.equal(flowBanner('cancelled', 'HubSpot'), 'The sign-in was cancelled. Nothing was connected.');
  assert.equal(flowBanner('refused', 'HubSpot'), 'HubSpot refused access. Ask your HubSpot admin to allow Axal StudioOS, or try again.');
  assert.equal(flowBanner('refused', 'HubSpot', { reason: 'server_error' }), 'HubSpot refused access. (server_error) Ask your HubSpot admin to allow Axal StudioOS, or try again.');
  assert.equal(flowBanner('refused', 'Carta', { banner: 'rolling_out' }), 'Carta is still rolling out. Nothing was connected.');
  assert.equal(flowBanner('refused', 'Google', { banner: 'Custom words.' }), 'Custom words.');
  assert.equal(flowBanner('badkey', 'Crunchbase'), 'That key is not valid. Check it at Crunchbase and paste it again.');
  assert.equal(flowBanner('overreach', 'X'), 'This sign-in asked for more than StudioOS uses. Nothing was connected. Report it, or try again.');
  assert.equal(disconnectNote(byKey('stripe')), 'Data already in StudioOS stays. The stored credentials are deleted.');
  assert.match(disconnectNote(byKey('google')), /"Continue with Google" sign-in is unlinked/);
});

test('Build’s tools: grouped by category, filtered, with the failing banner before the locked one', () => {
  assert.equal(toolState(byKey('hubspot')), 'failing');
  assert.equal(toolState(byKey('stripe')), 'connected');
  assert.equal(toolState(byKey('calendly')), 'not_connected');
  assert.equal(toolState(byKey('salesforce')), 'soon');
  assert.equal(toolState(byKey('microsoft')), 'unavailable');
  const all = toolGroups(CAT);
  assert.deepEqual(all.groups.map((g) => g.label), ['Payments', 'CRM', 'Calendar and workspace', 'Calendar', 'Messaging', 'Cap table', 'Data'], 'Build\'s order (D686 §5.4), not the Connectors chips\'');
  assert.deepEqual(toolGroups(CAT, { pin: 'Cap table' }).groups.map((g) => g.label)[0], 'Cap table', 'the failing tool\'s group first');
  assert.deepEqual(toolGroups(CAT, { pin: 'Nowhere' }).groups.map((g) => g.label), all.groups.map((g) => g.label), 'an absent pin changes nothing');
  assert.equal(all.total, CAT.length);
  assert.deepEqual(toolGroups(CAT, { filter: 'Failing' }).groups.map((g) => g.rows.map((p) => p.key)), [['hubspot']]);
  assert.deepEqual(toolGroups(CAT, { filter: 'Connected' }).groups.flatMap((g) => g.rows.map((p) => p.key)), ['stripe', 'google', 'slack']);
  assert.equal(toolGroups(CAT, { q: 'zzz' }).total, 0);
  const failed = toolBanner(CAT);
  assert.equal(failed.view, 'failed');
  assert.match(failed.text, /^HubSpot: sign-in expired\. The last good sync was \d+ days? ago; what it feeds keeps the last good data\.$/);
  const noFail = CAT.filter((p) => p.key !== 'hubspot');
  assert.deepEqual(toolBanner(noFail), { tone: 'neutral', view: 'locked', text: 'Cap table connections are part of the Raise + Grow plan. Free keeps every tool you have already connected.' });
  assert.equal(toolBanner(noFail.filter((p) => p.key !== 'carta')), null);
});

// ------------------------------------------------------------------ the screens

test('yours: the table with every column, a Needs-attention reason, and the count', () => {
  const out = html(h(ConnectorsView, { data: ready() }));
  const t = text(out);
  assert.match(out, /data-tab="yours"/);
  assert.match(t, /Connector Category Does Feeds Companies Last sync Status/);
  assert.match(out, /data-testid="connector-row-hubspot"/);
  // D753 F6: the grey line names who made it only when the Worker says so (`made_by`), never "by <the provider>".
  assert.match(t, /HubSpot CRM Not recorded Not recorded Not recorded \d+ days? ago Needs attention Sign-in expired/);
  assert.match(t, /Slack Messaging Not recorded Not recorded Not recorded Not recorded · never ran Beta/);
  assert.doesNotMatch(t, /HubSpot by HubSpot|Slack by Slack/);
  assert.match(t, /1–4 of 4/);
  assert.doesNotMatch(out, /connector-row-calendly/, 'only the member’s connectors are listed');
  assert.match(t, /Bring your tools into StudioOS, and send your work back to them\./);
});

test('yoursEmpty, loading, unreadable, noresults and an unread connection list each say their sentence', () => {
  const none = buildCatalogue({ providers: PROVIDERS, items: [], firstParty: {}, firstPartyCards: FIRST_CARDS });
  assert.match(text(html(h(ConnectorsView, { data: ready(none) }))), /No connectors yet\. Connect Stripe to see your revenue, or your calendar to book interviews\. Browse connectors/);
  assert.match(text(html(h(ConnectorsView, { data: { status: 'loading', catalogue: [], reload() {} } }))), /Loading connectors…/);
  assert.match(text(html(h(ConnectorsView, { data: { status: 'unreadable', catalogue: [], reload() {} } }))), /The catalogue could not be read\. This is not a claim that you have no connectors\./);
  assert.match(text(html(h(ConnectorsView, { data: ready(), initialQuery: 'Notion' }))), /No connector called ‘Notion’\. Request it\./);
  assert.match(text(html(h(ConnectorsView, { data: ready(CAT, { itemsFailed: true }) }))), /Your connections could not be read\. This is not a claim that you have none\./);
});

test('discover and discoverCat: the filter, sections, corners, the Notify-me state and the Coming-soon pill', () => {
  const out = html(h(ConnectorsView, { data: ready(), initialTab: 'discover' }));
  const t = text(out);
  assert.match(out, /data-testid="button-connectors-filter"/);
  assert.doesNotMatch(out, /connectors-chips/);
  assert.match(t, /Top connectors \d+[\s\S]*Coming soon 2/);
  assert.match(out, /data-testid="connector-card-calendly" data-action="add"/);
  assert.match(out, /data-testid="connector-card-stripe" data-action="connected"/);
  assert.match(out, /data-testid="connector-card-salesforce" data-action="notify"[\s\S]*?Notify me/);
  assert.match(out, /data-testid="connector-card-affinity" data-action="joined"[\s\S]*?We&#x27;ll tell you/);
  assert.match(out, /data-testid="connector-card-microsoft" data-action="unavailable"[\s\S]*?Not set up here/);
  assert.match(out, /data-testid="connector-card-microsoft"/, 'Microsoft, the 8th of 9 Top cards, is shown before Show all');
  assert.doesNotMatch(out, /data-testid="connector-card-linkedin"/, 'the 9th waits for Show all');
  assert.match(out, /data-testid="button-connectors-show-all"[^>]*>Show all →/);
  assert.doesNotMatch(out, /connector-community-telegram|Telegram · Axal VC channels|>Community<|Request to join/);
  const crm = text(html(h(ConnectorsView, { data: ready(), initialTab: 'discover', initialFilter: { where: 'category:CRM', type: 'all' } })));
  assert.match(crm, /CRM 3/);
  assert.doesNotMatch(crm, /Stripe/);
  const sug = text(html(h(ConnectorsView, { data: ready(), initialTab: 'discover', initialFilter: { where: 'all', type: 'suggested' } })));
  assert.match(sug, /Not recorded · Suggestions could not be read\./, 'no suggestion is invented when the read fails');
  const none = text(html(h(ConnectorsView, { data: { ...ready(), suggestions: null, suggestionsNote: 'Choose a company in the sidebar to see what its empty modules could be fed by.' }, initialTab: 'discover', initialFilter: { where: 'all', type: 'suggested' } })));
  assert.match(none, /Not recorded · Choose a company in the sidebar/);
  const got = html(h(ConnectorsView, { data: { ...ready(), suggestions: [{ provider_key: 'calendly', module: 'customer_research', reason: 'Customer research has no recorded interviews yet.' }] }, initialTab: 'discover', initialFilter: { where: 'all', type: 'suggested' } }));
  assert.match(got, /data-testid="connector-card-calendly"/);
  assert.match(text(got), /Suggested for you 1 .*Customer research has no recorded interviews yet\./);
  assert.match(text(html(h(ConnectorsView, { data: { ...ready(), suggestions: [] }, initialTab: 'discover', initialFilter: { where: 'all', type: 'suggested' } }))), /Nothing to suggest/);
});

test('moved: the notice shows on an arrival from Integrations, and not otherwise', () => {
  const moved = html(h(ConnectorsView, { data: ready() }), { pathname: '/account/connectors', state: { connectorsMoved: true } });
  assert.match(moved, /data-testid="connectors-moved"[^>]*>Integrations are now Connectors\./);
  assert.doesNotMatch(html(h(ConnectorsView, { data: ready() })), /Integrations are now Connectors/);
  const section = read('frontend/src/pages/account/AccountConnectors.jsx');
  assert.match(section, /if \(window\.localStorage\.getItem\(MOVED_SEEN_KEY\)\) return false;\s*window\.localStorage\.setItem\(MOVED_SEEN_KEY, '1'\);/, 'once: remembered the first time it shows');
});

test('add and request: the Add menu’s three entries, custom shown as Pro and Coming soon, and an honest form', () => {
  const add = text(html(h(AddMenu, { onBrowse() {}, onRequest() {}, initialOpen: true })));
  assert.match(add, /Browse connectors Request a connector Add a custom connector PRO Coming soon/);
  // #9113: until `GET /api/connectors/custom` answers, and while CUSTOM_MCP_ENABLED is off, the entry stays disabled.
  assert.match(html(h(AddMenu, { onBrowse() {}, onRequest() {}, initialOpen: true, custom: { state: 'off', servers: [] } })), /<button type="button" role="menuitem" class="[^"]*" disabled="" title="Custom connectors are not available yet\." data-testid="button-connectors-add-custom">Add a custom connector/);
  const req = html(h(RequestSheet, { onClose() {}, tool: 'Notion' }));
  assert.match(text(req), /Request a connector Tell us which tool you need\. .*Tool name .*What you would use it for/);
  assert.match(req, /value="Notion"/);
  assert.match(req, /disabled="" data-testid="button-send-request">Send request/, 'Send waits for both fields');
  assert.doesNotMatch(text(req), /not stored/);
});

const panel = (key, view, extra = {}) => text(html(h(ConnectorPanel, { p: byKey(key), view, setView() {}, onClose() {}, ...extra })));

test('sheetStripe and sheetHubspot: what it does, permissions, companies, sync, activity, and Disconnect with what happens', () => {
  const stripe = panel('stripe', 'detail');
  assert.match(stripe, /Stripe by Stripe · Connected/);
  assert.match(stripe, /What it does Stripe cap one Stripe cap two Which modules it fills Not recorded/);
  assert.match(stripe, /Permissions Not recorded in plain words The provider's own sign-in screen lists what it grants\./);
  assert.match(stripe, /Companies Not recorded Now fed by Stripe/, 'companies unread: not recorded, never a guess');
  assert.match(stripe, /Sync How often Live \(the default\) Last sync \d+ (min|h) ago|Sync How often Live \(the default\) Last sync \d+ days? ago/);
  assert.match(stripe, /Sync now/);
  assert.match(stripe, /Activity/);
  assert.match(stripe, /Data already in StudioOS stays\. The stored credentials are deleted\. Disconnect/);
  assert.doesNotMatch(stripe, /Reconnect/);
  const freq = (f) => text(html(h(ConnectorPanel, { p: { ...byKey('stripe'), connection: { ...byKey('stripe').connection, config: { sync_frequency: f } } }, view: 'detail', setView() {}, onClose() {} })));
  assert.match(freq('hourly'), /How often Hourly/);
  assert.match(freq('constructor'), /How often Not recorded/, 'a settings value is looked up only among the map’s own keys');
  const hub = panel('hubspot', 'detail');
  assert.match(hub, /HubSpot by HubSpot · Needs attention/);
  assert.match(hub, /Sign-in expired\. The last good sync was \d+ days? ago\. HubSpot said: invalid_grant: token expired/);
  assert.match(hub, /Settings Pipeline Default pipeline Change Access token Stored encrypted Replace/);
  assert.match(hub, /Reconnect Disconnect/);
  // D650's fields, when present, are drawn instead of "Not recorded".
  const rich = { ...byKey('stripe'), pulls: [{ what: 'Charges', module: 'Revenue and traction' }], sends: [], permissions: ['Read your charges'] };
  const out = text(html(h(ConnectorPanel, { p: rich, view: 'detail', setView() {}, onClose() {} })));
  assert.match(out, /What it pulls in Charges → Revenue and traction What it sends out Nothing Stripe only pulls in\. Permissions Read your charges Granted/);
});

test('the connect flow’s views: pre, signin, key, connected, and each state', () => {
  const pre = panel('calendly', 'pre');
  assert.match(pre, /Connect Calendly Before you sign in, here is what StudioOS will do\./);
  assert.match(pre, /1 · What it uses 2 · Sign in 3 · Connected/);
  assert.match(pre, /What it does Calendly cap one/);
  assert.match(pre, /It will serve Your active company Once connected, choose the other companies it feeds from its sheet\./);
  assert.match(pre, /Use a personal access token instead/);
  assert.match(pre, /Cancel Continue to Calendly/);
  assert.match(panel('crunchbase', 'pre'), /1 · What it uses 2 · Key 3 · Connected[\s\S]*Cancel Continue\s*$/);
  assert.match(panel('stripe', 'signin'), /Sign in to Stripe Stripe is opening\. StudioOS never sees your password\./);
  const key = html(h(ConnectorPanel, { p: byKey('crunchbase'), view: 'key', setView() {}, onClose() {} }));
  assert.match(text(key), /Crunchbase Basic user key\..*Daily Basic quota is 200 calls\..*Crunchbase user key/);
  assert.match(key, /data-testid="crunchbase-user-key"/);
  assert.match(text(key), /Stored encrypted\. StudioOS never shows it again\. Where to find it/);
  assert.match(text(panel('hubspot', 'key')), /Replace the token for HubSpot/, 'a connected HubSpot replaces its token');
  const connected = panel('stripe', 'connected');
  assert.match(connected, /Stripe is connected .*3 · Connected Now fed by Stripe .*Done/, 'a connection with a uid reads what it delivered');
  const noUid = { ...byKey('stripe'), connection: null };
  assert.match(text(html(h(ConnectorPanel, { p: noUid, view: 'connected', setView() {}, onClose() {} }))), /Now fed by Stripe Not recorded The first sync runs in the background\./);
  const fed = text(html(h(ConnectorPanel, { p: { ...noUid, feeds: ['revenue_traction', 'customers'] }, view: 'connected', setView() {}, onClose() {} })));
  assert.match(fed, /Now fed by Stripe Revenue traction Customers Done/, 'the registry’s feeds are listed before the first read');
  assert.match(panel('google', 'connected', { ret: { banner: 'Connected, but not linked.' } }), /Connected, but not linked\./);
  assert.match(panel('stripe', 'cancelled'), /The sign-in was cancelled\. Nothing was connected\. .*Close Try again/);
  assert.match(panel('stripe', 'refused'), /Stripe refused access\. Ask your Stripe admin to allow Axal StudioOS, or try again\./);
  assert.match(panel('crunchbase', 'badkey'), /That key is not valid\. Check it at Crunchbase and paste it again\./);
  assert.match(panel('stripe', 'overreach'), /asked for more than StudioOS uses\. .*Report Try again/);
  const pro = panel('carta', 'pro');
  assert.match(pro, /Carta by Carta · Beta × Carta is part of the Raise \+ Grow plan\./, 'D1317: the shared Sheet’s × follows the head');
  assert.match(pro, /Close See plans/);
  assert.match(pro, /Raise \+ Grow plan\. Free keeps every connector you already have\./, 'since #1611 sync has no tier gate, so the canvas’s promise is true and printed');
});

test('Build’s "Connect a tool": list, failed, locked and loading', () => {
  const out = html(h(ConnectToolView, { data: ready(), onClose() {} }));
  const t = text(out);
  assert.match(t, /Build Connect a tool Connected tools fill your modules with real data\. Each one says what it feeds\./);
  assert.match(out, /data-testid="connect-tool-failed"/);
  assert.match(t, /All Connected Not connected Failing Sorted by category · 1–\d+ of \d+/);
  // D687: a row's tile sits before its name; Affinity's is its recorded monogram, HubSpot's its mark.
  assert.match(t, /CRM A Affinity .*Coming soon HubSpot Sign-in expired · last good sync \d+ days? ago Failing Reconnect/);
  assert.match(t, /Microsoft 365 Calendar, Two-way sync Not set up here/);
  assert.match(t, /LinkedIn .* Status unreadable/);
  assert.match(t, /Salesforce What it will feed is not recorded Coming soon/, 'D686 §5.4: a coming-soon row says what it will feed, or that it is not recorded');
  assert.match(t, /Sorted by category · 1–\d+ of \d+ CRM /, 'the failing tool\'s group first while the failed banner shows');
  assert.match(t, /Payments Stripe Stripe cap one, Stripe cap two · synced \d+ (min|h|days?) ago Connected Disconnect/, 'D686 §3.1 item 2: a connected row offers Disconnect');
  assert.match(t, /Cap table Carta Carta cap one, Carta cap two Raise \+ Grow Upgrade to Raise \+ Grow/, 'the real tier, never "Pro"');
  assert.match(t, /Calendar Calendly .* Not connected Connect/);
  assert.match(t, /Google Calendar Calendar, Gmail invites · last sync not recorded Connected Disconnect/);
  const locked = html(h(ConnectToolView, { data: ready(CAT.filter((p) => p.key !== 'hubspot')), onClose() {} }));
  assert.match(locked, /data-testid="connect-tool-locked"[^>]*>Cap table connections are part of the Raise \+ Grow plan\. Free keeps every tool you have already connected\./);
  assert.match(text(html(h(ConnectToolView, { data: { status: 'loading', catalogue: [], reload() {} }, onClose() {} }))), /Loading tools…/);
});

// ------------------------------------------------------------------ the doors

test('the doors: the user menu under Usage, the Account section after Usage, and Build’s header', () => {
  const app = read('frontend/src/App.jsx');
  const menu = app.slice(app.indexOf('function UserDropdown('), app.indexOf('Log Out', app.indexOf('function UserDropdown(')));
  assert.match(menu, /Usage\s*<\/Link>\s*\{\/\*[^*]*\*\/\}\s*<Link to="\/account\/connectors"[\s\S]*?Connectors\s*<\/Link>\s*<Link to="\/trust\/me"/, 'Connectors, right under Usage');
  const settings = read('frontend/src/pages/SettingsPage.jsx');
  assert.match(settings, /\{ id: 'usage', label: 'Usage' \},\n(?:\s*\/\/[^\n]*\n)*\s*\{ id: 'connectors', label: 'Connectors' \},/);
  assert.doesNotMatch(settings, /id: 'integrations'/, 'Integrations left the section list');
  // D753 — a connector's key opens its page; the hub keeps the section and the API-keys card.
  assert.match(settings, /\{safeActive === 'connectors' && <ConnectorsTab connectorKey=\{connectorKey\} \/>\}/);
  assert.match(settings, /function ConnectorsTab\(\{ connectorKey = null \}\) \{\s*return connectorKey \? <ConnectorPage connectorKey=\{connectorKey\} \/> : <ConnectorsHubTab \/>;/);
  assert.match(settings, /function ConnectorsHubTab\(\) \{[\s\S]*?<ConnectorsSection \/>\s*<Card title="API keys"/);
  // Build's header is the Build cycle overview's primary action since the A3
  // desk retired (D661, #1474): "Connect a tool" opens the same sheet, now at
  // /build/connect over the page (D686 §5.1), mounted by the one lightbox mount.
  const build = cycleRouteText();
  const def = cycleDef(build, 'build');
  assert.match(def, /path: 'connect',\s*Mount: BuildMount,\s*action: \(q, open\) => \(\{ label: 'Connect a tool', href: `\/build\/connect\$\{q\}`, onOpen: open \}\),/);
  // D686 §5.4 (#1597): the sheet connects for the project's company and tells the page a tool changed.
  assert.match(build, /function BuildMount\(\{ projectId, onClose, onChanged, asPage \}\) \{\s*return <ConnectToolSheet projectId=\{projectId\} onClose=\{onClose\} onChanged=\{onChanged\} asPage=\{asPage\} \/>;/);
  assert.match(build, /import ConnectToolSheet from '\.\.\/\.\.\/account\/ConnectToolSheet';/);
  assert.match(build, /\{lightbox && Mount && projectId && \(\s*<Mount projectId=\{projectId\} q=\{q\} searchParams=\{searchParams\} onClose=\{closeAction\}/);
});

test('IntegrationsPage.jsx is retired, and nothing in the app links to the old addresses', () => {
  assert.equal(existsSync(resolve(process.cwd(), 'frontend/src/pages/IntegrationsPage.jsx')), false);
  for (const f of ['frontend/src/pages/SettingsPage.jsx', 'frontend/src/pages/ProjectDetail.jsx', 'frontend/src/pages/raise/captable/ImportExportTab.jsx', 'frontend/src/pages/admin/profiles/ProfileRecord.jsx']) {
    const src = read(f);
    assert.doesNotMatch(src, /(?:href|to)="\/(?:account\/)?integrations"/, `${f} links to the old address`);
    assert.doesNotMatch(src, /import\('\.\/IntegrationsPage'\)/);
  }
});

test('a connector belongs to the member: no connectors read takes a company', () => {
  for (const f of ['AccountConnectors.jsx', 'ConnectorSheet.jsx', 'ConnectToolSheet.jsx', 'connectorsModel.js', 'discoverModel.js', 'ConnectorFilterMenu.jsx']) {
    assert.doesNotMatch(read(`frontend/src/pages/account/${f}`), /activeCompany|company_id=|useActiveCompany/, f);
  }
});

// ============================================================== D751 (#1879)

test('D751: a connector Axal has not set up says so, and a company refusal says to choose one', () => {
  const stripe = byKey('stripe');
  const hubspot = byKey('hubspot');
  // The press: the code decides, never the status.
  assert.equal(connectFailure({ status: 503, code: 'oauth_unconfigured' }, stripe), 'unconfigured');
  assert.equal(connectFailure({ status: 503, code: 'github_oauth_unconfigured' }, stripe), 'unconfigured');
  assert.equal(connectFailure({ status: 500, code: 'oauth_config_missing' }, byKey('google')), 'unconfigured');
  assert.equal(connectFailure({ status: 400, code: 'active_company_required' }, stripe), 'company');
  assert.equal(connectFailure({ status: 400, code: 'active_company_required' }, hubspot), 'company', 'HubSpot\'s token path never says a key it did not check is invalid');
  assert.equal(connectFailure({ status: 503, code: 'oauth_setup_unreadable' }, stripe), 'setup_unreadable');
  assert.equal(connectFailure({ status: 503, code: 'provider_rolling_out' }, stripe), 'refused');
  // The anchors: a code that only contains the word is not one.
  assert.equal(connectFailure({ status: 503, code: 'oauth_unconfigured_later' }, stripe), 'refused');
  assert.equal(connectFailure({ status: 503, code: 'github_oauth_unconfigured_later' }, stripe), 'refused');
  assert.equal(isUnconfigured('not_configured'), true);
  assert.equal(isUnconfigured(''), false);
  assert.equal(isUnconfigured(undefined), false);

  // The return.
  assert.equal(oauthReturn('?oauth=error&provider=github&reason=github_oauth_unconfigured').view, 'unconfigured');
  assert.equal(oauthReturn('?oauth=error&provider=github&reason=not_configured').view, 'unconfigured');
  assert.equal(oauthReturn('?oauth=error&provider=stripe&reason=company_not_linked').view, 'company');
  assert.equal(oauthReturn('?linkedin=error&linkedin_error=not_configured').view, 'unconfigured');
  assert.equal(oauthReturn('?oauth=error&provider=github&reason=server_error').view, 'refused');

  // The words: never "refused", never the provider's admin, never the code.
  const press = 'GitHub isn\'t set up on Axal yet, so it can\'t be connected. Nothing was sent to GitHub.';
  const back = 'GitHub isn\'t set up on Axal yet, so it can\'t be connected. Nothing was connected.';
  const company = 'GitHub connects for one company. Choose a company in the sidebar, then connect again. Nothing was connected.';
  assert.equal(flowBanner('unconfigured', 'GitHub'), press);
  assert.equal(flowBanner('unconfigured', 'GitHub', { reason: 'not_configured' }), back);
  assert.equal(flowBanner('company', 'GitHub'), company);
  for (const s of [press, back, company, flowBanner('setup_unreadable', 'GitHub')]) assert.doesNotMatch(s, /refused|Ask your|_configured|_unconfigured/);

  // The Integration keys link: only this app's admin pages and tabs.
  assert.equal(INTEGRATION_KEYS_HREF, '/admin/integration-keys');
  assert.equal(adminKeysHref({ admin_href: '/admin/integration-keys' }), '/admin/integration-keys');
  assert.equal(adminKeysHref({ admin_href: '/admin?tab=payments' }), '/admin?tab=payments');
  for (const bad of ['https://evil.test/', '/admin?tab=x" onclick="y', '//evil.test', '/admin?tab=', '/admin/', '/admin//evil.test', '/admin/x/../y', 7]) {
    assert.equal(adminKeysHref({ admin_href: bad }), INTEGRATION_KEYS_HREF, String(bad));
  }
  assert.equal(adminKeysHref(undefined), INTEGRATION_KEYS_HREF);

  // The sheet, as raw markup so the testids stay.
  const [github] = buildCatalogue({ providers: [P('github', 'GitHub', 'code', 'beta', 'free', 'oauth2')], items: [], firstParty: {} });
  const sheet = (p, view, extra = {}) => html(h(ConnectorPanel, { p, view, setView() {}, onClose() {}, ...extra }));
  const un = sheet(github, 'unconfigured');
  assert.match(un, /data-testid="connector-sheet-unconfigured"/);
  assert.match(un, /data-testid="connector-unconfigured"/);
  assert.match(text(un), /GitHub isn't set up on Axal yet/);
  assert.match(un, />Close</);
  assert.doesNotMatch(un, /Try again|refused/);
  assert.doesNotMatch(un, /connector-unconfigured-admin-link/, 'no Super Admin is signed in');
  const co = sheet(stripe, 'company');
  assert.match(co, /data-testid="connector-sheet-company"/);
  assert.doesNotMatch(co, /Try again|refused/);
  const su = sheet(stripe, 'setup_unreadable');
  assert.match(su, /data-testid="connector-sheet-setup_unreadable"/);
  assert.match(su, />Try again<\/button>/);
  assert.doesNotMatch(su, /refused/);
  // A blocked Build project offers only Close in each of them.
  for (const v of ['unconfigured', 'company', 'setup_unreadable']) {
    const b = sheet(stripe, v, { blocked: true });
    assert.match(b, /data-testid="button-blocked-close"/, v);
    assert.doesNotMatch(b, />Try again<\/button>/, v);
  }
  // D753's page draws the view inline, too.
  const page = html(h(SheetFrame.Provider, { value: { layout: 'page', onDismiss() {} } }, h(ConnectorPanel, { p: github, view: 'unconfigured', setView() {}, onClose() {} })));
  assert.match(page, /data-testid="connector-sheet-unconfigured"[^>]*data-layout="page"|data-layout="page"[^>]*data-testid="connector-sheet-unconfigured"/);
  assert.doesNotMatch(page, /refused/);
});

// ============================================================== D751 (#1881)

test('D751: a connector Axal has no client for reads Not set up here, and a Super Admin gets the keys', () => {
  // A catalogue for this test only: the shared PROVIDERS and every count above stay as they are.
  const cat = buildCatalogue({
    providers: [
      P('github', 'GitHub', 'code', 'beta', 'free', 'oauth2', { category: 'Code', configured: false }),
      P('calendly', 'Calendly', 'scheduling', 'live', 'free', 'oauth2', { supports_pat: true, configured: false }),
      P('hubspot', 'HubSpot', 'crm', 'live', 'growth', 'oauth2', { supports_pat: true, configured: false }),
      P('carta', 'Carta', 'cap_table', 'beta', 'studio', 'oauth2', { locked_for_user: true, configured: false }),
      P('figma', 'Figma', 'data_feed', 'coming_soon', 'free', 'oauth2', { configured: false }),
      P('slack', 'Slack', 'messaging', 'beta', 'free', 'oauth2', { configured: null }),
      P('stripe', 'Stripe', 'data_feed', 'live', 'growth', 'oauth2', { configured: true }),
      P('crunchbase', 'Crunchbase', 'data_feed', 'beta', 'growth', 'api_key', { configured: false }),
    ],
    items: [], firstParty: {},
  });
  const k = (key) => cat.find((p) => p.key === key);

  // The rules.
  assert.equal(k('github').available, false);
  assert.equal(k('github').oauthOff, true);
  assert.equal(cardAction(k('github')), 'unavailable');
  for (const key of ['calendly', 'hubspot']) {
    assert.equal(k(key).available, true, key);
    assert.equal(k(key).oauthOff, true, key);
    assert.equal(patOnly(k(key)), true, key);
  }
  assert.equal(cardAction(k('calendly')), 'add', 'the token keeps its +');
  for (const key of ['slack', 'stripe', 'crunchbase']) {
    assert.equal(k(key).available, true, key);
    assert.equal(k(key).oauthOff, false, `${key}: only a strict false on an OAuth row is "not set up"`);
  }
  assert.equal(cardAction(k('figma')), 'notify');
  assert.ok(discoverSections(cat, 'All')[0].cards.some((p) => p.key === 'github'), 'GitHub stays in Top connectors, with its reason');

  // The card, for anyone but a Super Admin.
  const plain = html(h(ConnectorsView, { data: ready(cat), initialTab: 'discover' }), '/account/connectors?tab=discover');
  assert.match(plain, /data-testid="connector-card-github" data-action="unavailable"/);
  assert.match(text(plain), /GitHub[^]*?Not set up here|Not set up here[^]*?GitHub/);
  assert.doesNotMatch(plain, /Connect GitHub|connector-keys-link-/);

  // A Super Admin.
  const sup = html(h(ConnectorsView, { data: ready(cat), initialTab: 'discover', superAdmin: true }), '/account/connectors?tab=discover');
  // One fixed pattern; the testid is matched as text, so no pattern is built from a key.
  const link = (key) => (sup.match(/<a\b[^>]*>[^<]*<\/a>/g) || []).find((t) => t.includes(` data-testid="connector-keys-link-${key}"`)) || null;
  assert.match(link('github') || '', /href="\/admin\/integration-keys"/);
  assert.match(link('github') || '', />Add its keys in Integration keys</);
  assert.ok(link('calendly'), 'Calendly gets the way to its keys');
  assert.match(sup, /data-testid="connector-card-calendly" data-action="add"/, 'and keeps its +');
  for (const key of ['figma', 'slack', 'stripe', 'crunchbase']) assert.equal(link(key), null, key);
  assert.equal(keysHref(k('github'), { superAdmin: false }), null);
  assert.equal(keysHref(k('github'), { superAdmin: true }), INTEGRATION_KEYS_HREF);

  // Build's row and its deep link.
  const row = toolRow(k('github'));
  assert.equal(row.state, 'unavailable');
  assert.deepEqual(row.pill, ['Not set up here', 'neutral']);
  assert.equal(row.action, null);
  const build = html(h(ConnectToolView, { data: ready(cat), onClose() {} }));
  assert.match(text(build), /GitHub .*?Not set up here/);
  assert.doesNotMatch(build, /data-testid="tool-action-github"/);
  assert.deepEqual(toolDeepLink('?tool=github', cat), { panel: null, strip: ['tool'] });

  // No door opens a sign-in that can only fail, nor sells a plan for it.
  assert.equal(openingView(k('github')), 'unconfigured');
  assert.equal(openingView(k('carta')), 'unconfigured', 'not set up beats locked');
  assert.equal(openingView({ ...k('github'), connection: { uid: 'u-gh', status: 'active' } }), 'detail');
  assert.equal(openingView(k('calendly')), 'pre');
  assert.equal(openingView({ ...k('calendly'), connectionUnreadable: true }), 'setup_unreadable');
  assert.equal(openingView({ ...k('calendly'), unreadable: true }), 'setup_unreadable');

  // The token is Calendly's only way in, and HubSpot offers no OAuth.
  const cal = panel('calendly', 'pre', { p: k('calendly') });
  assert.match(cal, /1 · What it uses 2 · Key 3 · Connected/);
  assert.match(cal, /Sign-in with Calendly isn't set up on Axal yet, so Calendly connects with a personal access token\./);
  assert.match(cal, /Cancel Continue/);
  assert.doesNotMatch(cal, /Continue to Calendly|Use a personal access token instead/);
  assert.doesNotMatch(panel('hubspot', 'key', { p: k('hubspot') }), /Connect with OAuth instead/);
  assert.match(panel('hubspot', 'key', { p: { ...byKey('hubspot'), connection: null } }), /Connect with OAuth instead/, 'with no `configured`, an unconnected HubSpot still offers it');
});

test('D11104: a sign-in or a key met by a paused provider says Axal paused it, never that the provider refused', () => {
  const stripe = byKey('stripe');
  const words = 'Axal has paused HubSpot for every customer. Nothing was connected. Try again once Axal turns it back on.';
  assert.equal(flowBanner('paused', 'HubSpot', { reason: 'provider_paused' }), words);
  for (const [search, key] of [['?oauth=error&provider=hubspot&reason=provider_paused', 'hubspot'], ['?google=error&reason=provider_paused', 'google'], ['?microsoft=error&reason=provider_paused', 'microsoft']]) {
    const got = oauthReturn(search);
    assert.deepEqual([got.key, got.view], [key, 'paused'], search);
  }
  // At the press: a key's 503 as well as a sign-in's.
  assert.equal(connectFailure({ status: 503, code: 'provider_paused' }, stripe), 'paused');

  const sheet = (extra = {}) => html(h(ConnectorPanel, { p: stripe, view: 'paused', setView() {}, onClose() {}, ...extra }));
  const out = sheet();
  assert.match(out, /data-testid="connector-paused"/);
  assert.match(text(out), /Axal has paused Stripe for every customer/);
  assert.match(out, />Try again<\/button>/);
  assert.doesNotMatch(out, /refused|Ask your|provider_paused/);
  assert.doesNotMatch(sheet({ blocked: true }), />Try again<\/button>/);
  assert.deepEqual(pageNotice({ view: 'paused', name: 'HubSpot', message: 'Kept.' }), { kind: 'paused', tone: 'neutral', text: words });
});
