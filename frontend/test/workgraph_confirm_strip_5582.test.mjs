// D5582 part 7 (#5582): the Super Admin Confirm publication strip on the domain screens, boards WG-15A to WG-15C and
// WG-18G of the "WorkGraph Frozen Export and Confirm" canvas (D5580-p6), over the domain lookup
// GET /api/admin/workgraph/drafting-assets/domain/:kind/:sourceId.
//
//   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/workgraph_confirm_strip_5582.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';

import {
  STRIP_KINDS, stripWanted, stripState, stripTitle, unreadableWhy, confirmBody, draftingListFor,
} from '../src/pages/hq/workgraph/drafting/confirmStripModel.js';
import ConfirmStrip, { StripView, ConfirmSavedSheet } from '../src/pages/hq/workgraph/drafting/ConfirmStrip.jsx';

const src = (p) => readFileSync(new URL(`../src/${p}`, import.meta.url), 'utf8');
const worker = (p) => readFileSync(new URL(`../../cloudflare-worker/src/${p}`, import.meta.url), 'utf8');
const text = (html) => html.replace(/<[^>]+>/g, ' ').replace(/&#x27;|&#39;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/\s+/g, ' ');
const wrap = (el) => renderToStaticMarkup(React.createElement(MemoryRouter, null, el));

// Sample values only.
const D = (c) => c.repeat(64);
const SUPER = { id: 1, role: 'admin', is_super_admin: 1 };
const ASSET = { assetUid: 'wga_deck', tenantId: 7, headRevisionUid: 'wgr_h5', headSeq: 5, digest: D('a'), source: { locator: 'pitch_decks', id: '13', revision: 'v13' } };
const SAVED = { publishedId: '14', source: { locator: 'pitch_decks', id: '14', revision: 'v14' }, digest: D('0'), units: 8 };
const READ = { kind: 'pitch_deck', sourceId: 14, asset: ASSET, saved: SAVED, savedIsHead: false };
const refusal = (status, code) => Object.assign(new Error(code), { status, code, data: { code } });

test('the client reads the one mounted lookup, and the Worker serves it on the drafting-assets router under its gates', () => {
  const api = src('lib/api/adminWorkgraphDrafting.js');
  assert.match(api, /domain: \(kind, sourceId\) => request\(`\$\{ASSETS\}\/domain\/\$\{enc\(kind\)\}\/\$\{enc\(sourceId\)\}`\)/);
  const route = worker('routes/admin_workgraph_drafting_assets.ts');
  assert.match(route, /r\.get\('\/domain\/:kind\/:sourceId'/);
  // The router's one gate runs before it: HQ preview, the switch, a Super Admin.
  assert.ok(route.indexOf("r.use('*'") < route.indexOf("r.get('/domain/:kind/:sourceId'"));
  // The digest is computed from the domain row; the caller names no digest, tenant or company.
  const body = route.slice(route.indexOf("r.get('/domain/:kind/:sourceId'"), route.indexOf('async function scoped'));
  assert.match(body, /digest: await unitsDigest\(read\.doc\.units\)/);
  assert.doesNotMatch(body, /c\.req\.query|c\.req\.json|tenantId: b|\.run\(\)/);
});

test('only a Super Admin, for a served kind and a whole-number record, ever asks', () => {
  assert.equal(stripWanted(SUPER, 'pitch_deck', 14), true);
  assert.equal(stripWanted(SUPER, 'offer', '920050'), true);
  assert.equal(stripWanted(SUPER, 'legal_template', 3), true);
  assert.equal(stripWanted({ ...SUPER, is_super_admin: 0 }, 'pitch_deck', 14), false, 'an admin who is not a Super Admin');
  assert.equal(stripWanted({ role: 'founder' }, 'pitch_deck', 14), false, 'the founder');
  assert.equal(stripWanted({ role: 'partner' }, 'offer', 14), false, 'the partner');
  assert.equal(stripWanted(null, 'pitch_deck', 14), false);
  assert.equal(stripWanted(SUPER, 'legal_signed', 14), false, 'a signed record has no strip');
  for (const id of [0, '0', '01', 'x', null, undefined, -3, 1.5]) assert.equal(stripWanted(SUPER, 'pitch_deck', id), false, String(id));
  // The founder's, HQ author's and partner's screens are unchanged: the strip renders nothing for them.
  for (const user of [{ role: 'founder' }, { role: 'partner' }, { role: 'admin', is_super_admin: 0 }]) {
    assert.equal(wrap(React.createElement(ConfirmStrip, { user, kind: 'pitch_deck', sourceId: 14 })), '');
  }
});

test('the lookup\'s answers and refusals become the strip\'s states; production draws nothing', () => {
  assert.deepEqual(stripState(null, null), { kind: 'loading' });
  assert.deepEqual(stripState(null, refusal(404, 'drafting_unavailable')), { kind: 'hidden' });
  const refused = stripState(null, refusal(404, 'drafting_asset_not_found'));
  assert.equal(refused.kind, 'refused');
  assert.equal(refused.refusal.code, 'drafting_asset_not_found');
  assert.equal(stripState(null, refusal(403, 'forbidden')).kind, 'refused');
  assert.equal(stripState({ ...READ, asset: null, saved: null }, null).kind, 'unregistered');
  assert.equal(stripState({ ...READ, saved: null }, null).kind, 'unreadable');
  assert.equal(stripState({ ...READ, savedIsHead: true }, null).kind, 'head');
  assert.equal(stripState(READ, null).kind, 'confirm');
  assert.equal(stripTitle(stripState(READ, null), 'pitch_deck'), 'Saved version 14 is not yet the WorkGraph head.');
  assert.equal(stripTitle({ kind: 'confirm', saved: { publishedId: '4' } }, 'legal_template'), 'Published version 4 is not yet the WorkGraph head.');
  assert.equal(stripTitle({ kind: 'head', saved: { publishedId: '4' } }, 'offer'), 'Saved version 4 is the WorkGraph head.');
  assert.match(unreadableWhy('legal_template'), /published catalogue’s version/);
  assert.deepEqual(Object.values(STRIP_KINDS).map((k) => k.board), ['WG-15A', 'WG-15B', 'WG-15C']);
  assert.equal(draftingListFor('legal_template'), '/admin/workgraph/drafting?kind=template');
  assert.equal(draftingListFor('legal_signed'), '/admin/workgraph/drafting');
});

test('Confirm sends exactly the head the strip read and the saved version\'s own digest, and nothing else', () => {
  const st = stripState(READ, null);
  assert.deepEqual(confirmBody(st, 'key-1'), { headRevisionUid: 'wgr_h5', approvedDigest: D('0'), publishedId: '14', fences: {}, idempotencyKey: 'key-1' });
  assert.notEqual(confirmBody(st, 'k').approvedDigest, ASSET.digest, 'never the old head’s digest');
  for (const other of [stripState({ ...READ, savedIsHead: true }, null), stripState({ ...READ, saved: null }, null), { kind: 'loading' }, null]) {
    assert.equal(confirmBody(other, 'k'), null, 'only a confirmable state builds a request');
  }
});

test('WG-15A/C: a saved version that is not the head shows the head, the digest to confirm and Confirm publication', () => {
  const html = wrap(React.createElement(StripView, { kind: 'pitch_deck', st: stripState(READ, null), testId: 's' }));
  const t = text(html);
  assert.match(t, /WorkGraph · only Super Admins on preview see this/);
  assert.match(t, /WG-15A · preview/);
  assert.match(t, /Saved version 14 is not yet the WorkGraph head\./);
  assert.match(t, /Head 5 wgr_h5 · digest to confirm 00000000…/);
  assert.match(t, /Confirm publication asks for a two-step check/);
  assert.match(html, /aria-label="WorkGraph, shown to Super Admins only"/);
  assert.match(html, /data-state="confirm"/);
  // The phone's collapsible header (WG-18G) is a real toggle with its state; the desktop label is not a button.
  assert.match(html, /<button type="button" aria-expanded="true"[^>]*data-testid="s-toggle"/);
  const closed = wrap(React.createElement(StripView, { kind: 'offer', st: stripState(READ, null), testId: 's', initiallyOpen: false }));
  assert.match(closed, /aria-expanded="false"/);
  assert.match(closed, /class="hidden sm:grid[^"]*"[^>]*data-testid="s-body"/, 'collapsed on a phone only; desktop keeps it open');
  // Dark mode: every surface carries its dark pair.
  assert.match(html, /dark:bg-gray-900/);
  assert.match(html, /dark:border-gray-200/);
});

test('WG-15B: a template names the counsel and reservations it needs; head, unregistered, unreadable and refused say so', () => {
  const tpl = text(wrap(React.createElement(StripView, { kind: 'legal_template', st: stripState({ ...READ, saved: { ...SAVED, publishedId: '4' } }, null) })));
  assert.match(tpl, /Published version 4 is not yet the WorkGraph head\./);
  assert.match(tpl, /Needs counsel\. With clause reservations on, each clause needs your reservation/);
  const head = wrap(React.createElement(StripView, { kind: 'pitch_deck', st: stripState({ ...READ, savedIsHead: true }, null), testId: 'h' }));
  assert.match(text(head), /Saved version 14 is the WorkGraph head\. Head 5 wgr_h5 · digest aaaaaaaa…/);
  assert.doesNotMatch(head, /h-confirm/, 'nothing to confirm at the head');
  assert.match(head, /href="\/admin\/workgraph\/drafting\/wga_deck"/);
  const unregistered = wrap(React.createElement(StripView, { kind: 'offer', st: { kind: 'unregistered' }, testId: 'u' }));
  assert.match(text(unregistered), /This record is not registered in WorkGraph\. Nothing waits in WorkGraph for this record\./);
  assert.match(unregistered, /href="\/admin\/workgraph\/drafting\?kind=offer"/);
  const unreadable = text(wrap(React.createElement(StripView, { kind: 'legal_template', st: stripState({ ...READ, saved: null }, null) })));
  assert.match(unreadable, /The published version cannot be read for confirmation\. Head 5 wgr_h5 A template is confirmed only at the published/);
  const refused = text(wrap(React.createElement(StripView, { kind: 'offer', st: stripState(null, refusal(404, 'drafting_asset_not_found')) })));
  assert.match(refused, /WorkGraph refused this read\. ⦸ Not in this company/);
  const loading = text(wrap(React.createElement(StripView, { kind: 'offer', st: { kind: 'loading' } })));
  assert.match(loading, /Reading WorkGraph…/);
});

test('the confirm sheet names the saved version, its full digest and the expected head, and waits for the review box', () => {
  const html = wrap(React.createElement(ConfirmSavedSheet, { kind: 'offer', state: stripState({ ...READ, saved: { ...SAVED, publishedId: '920052' } }, null),
    testId: 'q', onClose() {}, onConfirmed() {}, onReload() {} }));
  const t = text(html);
  assert.match(t, /Records the version saved on this screen \(the partner’s saved quote version\) as the next WorkGraph head\./);
  assert.match(t, new RegExp(`Saved version 920052 Digest ${D('0')} Expected head 5 wgr_h5`));
  assert.match(t, /I reviewed saved version 920052 on this screen, and approve this digest\./);
  assert.match(html, /<button type="submit"[^>]*disabled=""[^>]*data-testid="q-submit"/, 'Confirm waits for the review box');
});

test('mounted on the template publication result and the partner\'s quote save, each beside the unchanged view', () => {
  const tpl = src('pages/admin/contracts/TemplateEditor.jsx');
  assert.match(tpl, /<PublishResult [^]*?\{isSuperAdminUser\(user\) \? \([^]*?<ConfirmStrip key=\{`\$\{result\.publication\?\.template_id\}:\$\{result\.publication\?\.version\}`\} user=\{user\} kind="legal_template"\s+sourceId=\{result\.publication\?\.template_id\}/);
  const quote = src('pages/partner/pipeline/ProposalsZone.jsx');
  assert.match(quote, /if \(saved\) setWgSaved\(\{ quoteId: id, versionId: added\?\.id \?\? null \}\);/);
  assert.match(quote, /wgSaved\?\.quoteId === editId && isSuperAdminUser\(user\) \? \([^]*?<ConfirmStrip key=\{`\$\{wgSaved\?\.quoteId\}:\$\{wgSaved\?\.versionId\}`\} user=\{user\} kind="offer" sourceId=\{wgSaved\?\.quoteId\}/);
  // Each screen loads the strip lazily, after its Super Admin check, so the domain pages do not carry it.
  for (const page of [tpl, quote, src('pages/raise/pitch/PitchEditor.jsx')]) {
    // Through the drafting page's chunk, which the route already loads lazily (see check-bundle-budget).
    assert.match(page, /const ConfirmStrip = lazy\(\(\) => import\('\.\.\/\.\.\/hq\/workgraph\/drafting\/DraftingPage'\)\.then\(\(m\) => \(\{ default: m\.ConfirmStrip \}\)\)\);/);
    assert.doesNotMatch(page, /^import [^\n]*hq\/workgraph\/drafting\//m, 'never imported statically');
  }
  assert.match(src('pages/hq/workgraph/drafting/DraftingPage.jsx'), /^export \{ default as ConfirmStrip \} from '\.\/ConfirmStrip';$/m);
  // The strip repeats the whole check before it reads anything.
  const strip0 = src('pages/hq/workgraph/drafting/ConfirmStrip.jsx');
  const gate = strip0.indexOf('if (!stripWanted(user, kind, sourceId)) return null;');
  assert.ok(gate > 0 && gate < strip0.indexOf('api.domain('), 'the Super Admin check comes before the read');
  // No embed writer, no staleness change, no variant pick: the strip only reads and confirms.
  const strip = src('pages/hq/workgraph/drafting/ConfirmStrip.jsx');
  assert.doesNotMatch(strip, /workgraph_media|choose|variant|download|api\.(adopt|freeze|propose|register|lease)\(/);
});
