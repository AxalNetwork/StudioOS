/**
 * D5836 part 3 (#5836; Raise v2 Accounting Ledger RA-38, RA-39, RA-40, RA-45 A): the QuickBooks Online connector page.
 *
 * Each piece is rendered with its read handed in (a server render runs no effect). The connection's states never
 * stand for each other: a failed read is Unreadable, never "not connected"; a revoked grant needs reconnecting and
 * offers no Sync now; connecting another venture warns before it moves (owner's Q4 A).
 *
 * Run with:  node --import ./frontend/test/_deck-loader.mjs --test frontend/test/quickbooks_connector_5836.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';

import {
  RETURN_TASK, connectionState, editableVentures, fromRaise, ledgerHref, moveWarning, revocationFailed, signInParams,
  signInReturn, statementRows, ventureName, ventureParam,
} from '../src/pages/account/quickbooksConnectorModel.js';
import { ConnectPanel, QuickBooksConnectionCard, DisconnectFlow, StatementsCard } from '../src/pages/account/QuickBooksConnector.jsx';
import { LedgerPart } from '../src/pages/raise/useoffunds/FromYourLedger.jsx';

const read = (f) => readFileSync(resolve(process.cwd(), f), 'utf8');
const html = (el) => renderToStaticMarkup(h(MemoryRouter, null, el));
const text = (s) => s.replace(/<[^>]+>/g, ' ').replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/\s+/g, ' ');
const noop = () => {};

const CONN = {
  id: 7, status: 'active', realm_bound: true, project_id: 52, environment: 'sandbox', connected_at: '2026-11-12 08:00:00',
  last_complete_sync_at: '2026-11-26 09:14:00', last_error: null, last_error_message: null,
};
const PROJECTS = [
  { id: 52, name: 'Venture One', my_seat: 'owner', company_id: 77 },
  { id: 53, name: 'Venture Two', my_seat: 'cofounder', company_id: 77 },
  { id: 54, name: 'Advised', my_seat: 'advisor', company_id: 78 },
  { id: 55, name: 'Backed', my_seat: 'investor', company_id: 79 },
];
const ITEMS = [
  { uid: 'pl-2', report: 'profit_and_loss', basis: 'accrual', revision: 2, revisions: 2, returned: { start: '2026-10-01', end: '2026-10-31' }, imported_at: '2026-11-24 16:40:02' },
  { uid: 'bs-1', report: 'balance_sheet', basis: 'cash', revision: 1, revisions: 1, requested: { as_of: '2026-10-31' }, returned: null, imported_at: '2026-11-26 09:14:05' },
];

test('D5836 p3: the connection\'s state, and its one primary action', () => {
  assert.equal(connectionState(undefined).state, 'loading');
  assert.equal(connectionState({ error: { status: 500 } }).state, 'unreadable', 'a failed read is not "not connected"');
  assert.deepEqual([connectionState({ connection: null }).state, connectionState({ connection: null }).primary], ['none', 'connect']);
  const active = connectionState({ connection: CONN });
  assert.deepEqual([active.state, active.primary, active.failure], ['active', 'sync', null]);
  const revoked = connectionState({ connection: { ...CONN, last_error: 'quickbooks_grant_revoked', last_error_message: 'QuickBooks no longer accepts this connection.' } });
  assert.deepEqual([revoked.state, revoked.primary], ['reconnect', 'connect']);
  assert.deepEqual(revoked.failure, { code: 'quickbooks_grant_revoked', sentence: 'QuickBooks no longer accepts this connection.' });
  assert.equal(connectionState({ connection: { ...CONN, status: 'error' } }).state, 'reconnect');
  assert.equal(connectionState({ connection: { ...CONN, project_id: null } }).state, 'no_venture');
  assert.equal(connectionState({ connection: { ...CONN, realm_bound: false } }).state, 'no_venture');
  assert.equal(connectionState({ connection: { ...CONN, environment: null } }).state, 'no_env');
  const outage = connectionState({ connection: { ...CONN, last_error: 'quickbooks_unavailable', last_error_message: 'QuickBooks did not answer.' } });
  assert.deepEqual([outage.state, outage.primary, outage.failure.code], ['active', 'sync', 'quickbooks_unavailable'], 'a failed sync still lets you sync');
});

test('D5836 p3 RA-39: only ventures the viewer can edit; Q4 A warns only when the connection moves', () => {
  assert.deepEqual(editableVentures(PROJECTS).map((v) => [v.id, v.seat]), [[52, 'Founder'], [53, 'Team member']]);
  assert.deepEqual(editableVentures([{ id: 'x', my_seat: 'owner' }, { id: 9, my_seat: 'toString' }]), []);
  assert.equal(ventureName(PROJECTS, '53'), 'Venture Two');
  assert.equal(ventureName(PROJECTS, 99), null);
  assert.deepEqual(moveWarning(CONN, 53), { from: 52, to: 53 });
  assert.equal(moveWarning(CONN, 52), null, 'reconnecting the same venture moves nothing');
  assert.equal(moveWarning(null, 53), null, 'no connection yet: nothing to move');
  assert.equal(moveWarning({ ...CONN, project_id: null }, 53), null);
  assert.deepEqual(signInParams(53, false), { return_to: 'quickbooks_connector', project_id: '53' });
  assert.deepEqual(signInParams('53', true), { return_to: RETURN_TASK.raise, project_id: '53' });
});

test('D5836 p3 RA-39, RA-47: the address — venture, from Raise, and the sign-in\'s return', () => {
  assert.equal(ventureParam('?project_id=52&from=raise'), 52);
  assert.equal(ventureParam('?project_id=abc'), null);
  assert.equal(fromRaise('?project_id=52&from=raise'), true);
  assert.equal(fromRaise('?project_id=52'), false);
  assert.deepEqual(signInReturn('?oauth=ok&provider=quickbooks&project_id=52'), { ok: true, projectId: 52 });
  assert.deepEqual(signInReturn('?oauth=error&provider=quickbooks&reason=access_denied'), { ok: false });
  assert.equal(signInReturn('?oauth=ok&provider=typeform'), null, 'another provider\'s return is not ours');
  assert.equal(signInReturn('?project_id=52'), null);
  assert.equal(ledgerHref(52), '/raise/use-of-funds?project_id=52#from-your-ledger');
  assert.equal(revocationFailed({ status: 503, code: 'quickbooks_revocation_failed' }), true);
  assert.equal(revocationFailed({ status: 503, code: 'google_revocation_failed' }), false);
  assert.equal(revocationFailed({ status: 404, code: 'quickbooks_revocation_failed' }), false);
});

test('D5836 p3 RA-38: Your connection draws every fact, each Not recorded with its reason when missing', () => {
  const t = text(html(h(QuickBooksConnectionCard, { st: connectionState({ connection: CONN }), boundName: 'Venture One', projects: PROJECTS, onRetry: noop })));
  for (const s of ['Active', 'A QuickBooks company is connected', 'Venture One', 'Sandbox', '12 Nov 2026', 'first connect; reconnecting keeps it', '26 Nov 2026, 09:14', 'None']) assert.ok(t.includes(s), s);
  const bare = text(html(h(QuickBooksConnectionCard, { st: connectionState({ connection: { ...CONN, environment: null, last_complete_sync_at: null } }), boundName: 'Venture One', projects: PROJECTS, onRetry: noop })));
  assert.ok(bare.includes('Needs attention'));
  assert.ok(bare.includes('An older connection does not say whether it reads the sandbox or production.'));
  assert.ok(bare.includes('Not synced yet'));
  const revoked = text(html(h(QuickBooksConnectionCard, { st: connectionState({ connection: { ...CONN, last_error: 'quickbooks_grant_revoked', last_error_message: 'Sign in to QuickBooks again.' } }), boundName: 'Venture One', projects: PROJECTS, onRetry: noop })));
  assert.ok(revoked.includes('Needs reconnect'));
  assert.ok(revoked.includes('Sign in to QuickBooks again.'), 'the Worker\'s sentence for the code');
  assert.ok(revoked.includes('quickbooks_grant_revoked'));
  const noVenture = text(html(h(QuickBooksConnectionCard, { st: connectionState({ connection: { ...CONN, project_id: null } }), boundName: null, projects: PROJECTS, onRetry: noop })));
  assert.ok(noVenture.includes('Not connected to a venture'));
  const unreadable = html(h(QuickBooksConnectionCard, { st: connectionState({ error: { status: 503 } }), onRetry: noop }));
  assert.match(unreadable, /role="alert"/);
  assert.ok(text(unreadable).includes('It is not “not connected”.'));
  assert.match(unreadable, /data-testid="qb-retry"/);
  assert.match(html(h(QuickBooksConnectionCard, { st: connectionState(undefined) })), /aria-busy="true"/);
  assert.equal(html(h(QuickBooksConnectionCard, { st: connectionState({ connection: null }) })), '', 'no connection: the connect panel says it, not this card');
});

test('D5836 p3 RA-38: Statements read — the latest of each, Corrected, and a failed read is never "no statements"', () => {
  assert.deepEqual(statementRows(ITEMS).map((r) => [r.report, r.period, r.basis, r.revision, r.read, r.corrected]), [
    ['Profit and loss', '1–31 Oct 2026', 'Accrual', '2 of 2', '24 Nov, 16:40', 'Corrected 24 Nov'],
    ['Balance sheet', 'as of 31 Oct 2026', 'Cash', '1 of 1', '26 Nov, 09:14', null],
  ]);
  const out = html(h(StatementsCard, { name: 'Venture One', read: ITEMS, projectId: 52 }));
  assert.equal((out.match(/data-testid="qb-statement-row"/g) || []).length, 2);
  assert.ok(text(out).includes('Statements read for Venture One'));
  assert.match(out, /href="\/raise\/use-of-funds\?project_id=52#from-your-ledger"/);
  const failed = html(h(StatementsCard, { name: 'Venture One', read: null, projectId: 52 }));
  assert.match(failed, /data-testid="qb-statements-unreadable"/);
  assert.doesNotMatch(failed, /qb-statements-none|qb-statement-row/);
  assert.match(html(h(StatementsCard, { name: 'Venture One', read: [], projectId: 52 })), /data-testid="qb-statements-none"/);
});

test('D5836 p3 RA-39: Connect lists editable ventures; Q4 A\'s warning names both ventures and keeps Connected on', () => {
  const ventures = editableVentures(PROJECTS);
  const out = html(h(ConnectPanel, { conn: CONN, ventures, preferred: 53, raise: false, onCancel: noop, onRetry: noop }));
  assert.match(out, /data-testid="qb-venture-52"/);
  assert.match(out, /aria-checked="true" data-testid="qb-venture-53"/, 'the venture the address named is chosen');
  assert.doesNotMatch(out, /qb-venture-54|qb-venture-55|Advised|Backed/, 'no advisor or investor venture');
  assert.ok(text(out).includes('Sign in with Intuit'));
  assert.doesNotMatch(out, /qb-move/, 'no warning until Sign in is pressed');
  const warn = text(html(h(ConnectPanel, { conn: CONN, ventures, preferred: 53, raise: false, onCancel: noop, onRetry: noop, initialWarn: moveWarning(CONN, 53) })));
  assert.ok(warn.includes('Move your QuickBooks to Venture Two?'));
  assert.ok(warn.includes('Connecting moves your QuickBooks from Venture One to Venture Two. Venture One’s syncs stop; statements already read stay.'));
  assert.ok(warn.includes('12 Nov 2026 · does not change'));
  assert.ok(warn.includes('Continue'));
  assert.match(html(h(ConnectPanel, { conn: null, ventures: [], onRetry: noop })), /data-testid="qb-no-ventures"/);
  assert.match(html(h(ConnectPanel, { conn: null, ventures: null, onRetry: noop })), /role="alert"/, 'a failed ventures read is not "no venture"');
});

test('D5836 p3 RA-40 B: Disconnect is Scope → Review → Result, Review\'s Disconnect is the destructive one', () => {
  const props = { uid: 'u1', env: 'sandbox', name: 'Venture One', count: 3, projectId: 52, onClose: noop, onDone: noop };
  const scope = text(html(h(DisconnectFlow, props)));
  for (const s of ['Disconnect QuickBooks Online?', 'Yours · Sandbox', 'Venture One', '3 read · they stay', 'Review']) assert.ok(scope.includes(s), s);
  const review = html(h(DisconnectFlow, { ...props, initialStep: 'review' }));
  assert.ok(text(review).includes('Revokes the grant at Intuit. Statements already read stay, with their versions.'));
  assert.ok(text(review).includes('Sync now stops for Venture One until someone connects again.'));
  assert.match(review, /class="[^"]*bg-red-600[^"]*"[^>]*data-testid="qb-disconnect-confirm"/, 'destructive style');
  const done = html(h(DisconnectFlow, { ...props, initialStep: 'done' }));
  assert.match(done, /role="status"/);
  assert.ok(text(done).includes('The 3 statements read stay in Use of funds.'));
  const failed = html(h(DisconnectFlow, { ...props, initialStep: 'failed' }));
  assert.match(failed, /role="alert"/);
  assert.ok(text(failed).includes('Intuit did not confirm the disconnection.'));
  assert.ok(text(failed).includes('Try again; the connection stays until it does.'));
  const other = text(html(h(DisconnectFlow, { ...props, initialStep: 'failed', initialIntuit: false })));
  assert.ok(other.includes('The connection could not be disconnected.'));
  assert.ok(!other.includes('Intuit did not confirm'), 'only the 503 revoke failure blames Intuit');
});

test('D5836 p3: back from Intuit on Use of funds, the part says connected only on its own venture, or the failure', () => {
  const reads = { statements: { items: [] }, connection: { connection: CONN }, available: { items: [{ key: 'quickbooks' }] } };
  const ok = html(h(LedgerPart, { projectId: 52, reads, reload: noop, phone: false, returned: { ok: true, projectId: 52 } }));
  assert.match(ok, /data-testid="ledger-connected"/);
  const other = html(h(LedgerPart, { projectId: 53, reads, reload: noop, phone: false, returned: { ok: true, projectId: 53 } }));
  assert.doesNotMatch(other, /ledger-connected/, 'bound elsewhere: not "connected to this venture"');
  const failed = html(h(LedgerPart, { projectId: 52, reads, reload: noop, phone: false, returned: { ok: false } }));
  assert.match(failed, /data-testid="ledger-signin-failed"/);
  assert.doesNotMatch(html(h(LedgerPart, { projectId: 52, reads, reload: noop, phone: false })), /ledger-connected|ledger-signin-failed/);
});

test('D5836 p3: the connector page hands QuickBooks to its own section and leaves its return to it', () => {
  const page = read('frontend/src/pages/account/ConnectorPage.jsx');
  assert.match(page, /if \(p\.key === 'quickbooks'\) \{\s*return \(\s*<QuickBooksConnector/);
  assert.match(page, /if \(!returned \|\| connectorKey === 'quickbooks'\) return;/);
  const qb = read('frontend/src/pages/account/QuickBooksConnector.jsx');
  assert.match(qb, /url\.origin !== 'https:\/\/appcenter\.intuit\.com'/, 'the sign-in goes only to Intuit');
  assert.doesNotMatch(qb, /e\??\.message/, 'no raw error text');
});
