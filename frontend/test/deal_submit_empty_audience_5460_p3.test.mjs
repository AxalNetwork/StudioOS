/**
 * D5460-p3 (#5460, ADP-05): Review & publish does not offer Submit while the saved invited audience names nobody.
 *
 *   S1 The rule: `invited` and `invited_nda` with no recipient; a named recipient, a teaser and no audience are not it.
 *   S2 Unsaved edits and a never-saved draft keep their own reason, which comes first.
 *   S3 On the screen Submit is disabled and described by the reason, and pressing it opens and sends nothing.
 *   S4 With an investor named, Submit is enabled and sends the saved revision.
 *
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/deal_submit_empty_audience_5460_p3.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement as h } from 'react';
import { releaseActions, releasePointers } from '../src/pages/admin/deals/releaseModel.js';
import { ReviewSection } from '../src/pages/admin/deals/ReleaseSections.jsx';
import { mountContracts } from './_contracts_dom.mjs';

const UID = 'draft-empty-audience';
const ACTOR = { id: 7, name: 'Admin A', role: 'admin', is_super_admin: 1 };
const REASON = /Name at least one invited investor in Audience first\. An invited release with no one named cannot be published\./;
const REVISION = { uid: 'rev-3', revision_no: 3, created_by_user_id: 7, working: true };

const detailOf = (manifest, extra = {}) => ({
  preparation: { preparation_state: 'draft', publication_state: 'unreleased', content: { audience_manifest: manifest } },
  revision: 5, revision_no: 3, capabilities: ['read', 'edit', 'submit'],
  issuer: { company_id: 1, company_name: 'Harbor Labs, Inc.', project_id: 2, project_name: 'Tide', drift: 'same' }, ...extra,
});
const submitOf = (detail, dirty = false) => releaseActions({
  detail, pointers: releasePointers([REVISION]), actor: ACTOR, dirty,
}).find((action) => action.key === 'submit');

function routes(t) {
  const posts = [];
  t.mock.method(globalThis, 'fetch', async (raw, init = {}) => {
    const { pathname } = new URL(raw, 'https://example.test');
    if (init.method === 'POST') {
      posts.push({ pathname, body: JSON.parse(init.body) });
      return Response.json({ ok: true, replayed: false, action: 'submit', revision_no: 3 });
    }
    if (pathname.endsWith('/revisions')) return Response.json({ items: [REVISION], next_before: null });
    if (pathname.endsWith('/reviews')) return Response.json({ reviews: [], releases: [], deliveries: [] });
    throw new Error('Unexpected ' + pathname);
  });
  return posts;
}

async function review(manifest, fn) {
  const page = await mountContracts(h(ReviewSection, {
    uid: UID, detail: detailOf(manifest), actor: ACTOR, dirty: false, onChanged() {},
  }), `/admin/deals/${UID}?section=review`);
  try { await page.flush(); await fn(page); } finally { await page.unmount(); }
}
const textOf = (node) => (node.childNodes?.length ? node.childNodes.map(textOf).join('') : node.textContent || '');
const submitButton = (page) => page.nodes().find((n) => n.tagName === 'BUTTON' && n.textContent.trim() === 'Submit revision 3 for review');

test('S1 an invited audience that names nobody cannot be submitted; the other audiences are untouched', () => {
  for (const manifest of [
    { audience: 'invited', recipients: [] }, { audience: 'invited_nda', recipients: [] }, { audience: 'invited' },
  ]) {
    assert.equal(submitOf(detailOf(manifest)).enabled, false, JSON.stringify(manifest));
    assert.match(submitOf(detailOf(manifest)).reason, REASON);
  }
  for (const manifest of [
    { audience: 'invited', recipients: [20] }, { audience: 'invited_nda', recipients: [20] },
    { audience: 'marketplace_teaser', recipients: [] }, null, undefined,
  ]) assert.deepEqual([submitOf(detailOf(manifest)).enabled, submitOf(detailOf(manifest)).reason], [true, null], JSON.stringify(manifest));
});

test('S2 unsaved edits and a never-saved draft say their own reason first', () => {
  const empty = { audience: 'invited', recipients: [] };
  assert.match(submitOf(detailOf(empty), true).reason, /Save your changes first/);
  assert.match(submitOf(detailOf(empty, { revision_no: null })).reason, /Save the draft once/);
});

test('S3 the screen disables Submit, describes why, and sends nothing', async (t) => {
  const posts = routes(t);
  await review({ audience: 'invited', recipients: [] }, async (page) => {
    const button = submitButton(page);
    assert.equal(page.props(button).disabled, true);
    assert.equal(page.props(button)['aria-describedby'], 'why-submit');
    const why = page.nodes().find((n) => page.props(n)?.id === page.props(button)['aria-describedby']);
    assert.ok(why, 'the reason Submit points to is on the page');
    assert.match(textOf(why), REASON);
    assert.equal(page.nodes().some((n) => page.props(n)?.['data-testid'] === 'release-confirm'), false);
    assert.equal(posts.length, 0);
  });
});

test('S4 with an investor named, Submit sends the saved revision', async (t) => {
  const posts = routes(t);
  await review({ audience: 'invited', recipients: [20] }, async (page) => {
    assert.equal(page.props(submitButton(page)).disabled, false);
    assert.doesNotMatch(page.text(), REASON);
    await page.click('Submit revision 3 for review');
    await page.click('Submit revision 3 for review');
    await page.flush();
    assert.equal(posts.length, 1);
    assert.match(posts[0].pathname, new RegExp(`/${UID}/submit$`));
    assert.equal(posts[0].body.expected_revision, 5);
  });
});
