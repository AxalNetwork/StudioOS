/**
 * D5460-p2 (#5460, ADP-05) — the reviewed release in the preparation editor, against D5458-p3's routes.
 *
 *   R1 `releaseActions` says the owner's policy before the click: the author cannot approve; only a Super Admin
 *      publishes, and never the revision's author; only a Super Admin withdraws or archives; unsaved edits block submit.
 *   R2 Approving sends the exact revision under review with an operation key; an unknown outcome keeps that key and
 *      "Check the outcome" resends it unchanged; the answer re-reads the record and the editor.
 *   R3 Request changes cannot be sent without a reason, and sends it.
 *   R4 The publish confirmation names the approved revision, its approver, its audience and that no notice is sent;
 *      a refusal shows the server's own sentence and the next try is a new request.
 *   R5 Withdraw needs a reason and names the live release.
 *   R6 An unreadable review record is unavailable with Retry, never "nothing submitted".
 *   R7 The preview is labelled simulated with its revision and audience; a reader outside the audience is told the
 *      deal reads as not found; a missing candidate is said; a failed read is unavailable, never an empty preview.
 *   R8 The audience is shown as recorded, and choosing one here is said to be unavailable.
 *
 * Mutation checks run by hand, each fails this file: `wrote()` always false (R1); the retry minting a new key (R2);
 * the reason gate removed (R3); "None. Publishing sends no notice." dropped from the confirmation (R4); `release_uid`
 * not sent on end (R5); the record's unreadable branch drawn as an empty record (R6); the not-in-audience sentence
 * replaced by an empty preview (R7).
 *
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/deal_release_ui_5460_p2.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { act, createElement as h } from 'react';
import { releaseActions, releasePointers } from '../src/pages/admin/deals/releaseModel.js';
import { AudienceSection, PreviewSection, ReviewSection } from '../src/pages/admin/deals/ReleaseSections.jsx';
import { mountContracts } from './_contracts_dom.mjs';

const UID = 'draft-release-a';
const urlOf = (raw) => new URL(raw, 'https://example.test');
const bad = (status, code, message) => Response.json({ error: code, message }, { status });
const AUTHOR = { id: 7, name: 'Admin A', role: 'admin', is_super_admin: 1 };
const REVIEWER = { id: 8, name: 'Admin B', role: 'admin', is_super_admin: 0 };
const PUBLISHER = { id: 9, name: 'Admin C', role: 'admin', is_super_admin: 1 };
const ALL = ['read', 'create', 'edit', 'submit', 'review', 'publish', 'withdraw'];

const detailOf = (state, publication = 'unreleased', extra = {}) => ({
  preparation: { preparation_state: state, publication_state: publication, content: {} },
  revision: 5, revision_no: 3, capabilities: ALL,
  issuer: { company_id: 1, company_name: 'Harbor Labs, Inc.', project_id: 2, project_name: 'Tide', drift: 'same' }, ...extra,
});
const rev = (n, flags = {}, author = AUTHOR.id) => ({ uid: `rev-${n}`, revision_no: n, created_by_user_id: author, ...flags });
const record = (extra = {}) => ({ preparation_state: 'in_review', publication_state: 'unreleased', reviews: [], releases: [], deliveries: [], ...extra });

function routes(t, { revisions, reviews, onPost }) {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (raw, init = {}) => {
    const url = urlOf(raw);
    const method = init.method || 'GET';
    const body = init.body ? JSON.parse(init.body) : null;
    calls.push({ method, path: url.pathname, body });
    if (method === 'GET' && url.pathname === `/api/admin/deals/${UID}/revisions`) return Response.json({ items: revisions, next_before: null });
    if (method === 'GET' && url.pathname === `/api/admin/deals/${UID}/reviews`) return typeof reviews === 'function' ? reviews() : Response.json(reviews);
    if (method === 'POST') return onPost(url.pathname.slice(`/api/admin/deals/${UID}/`.length), body, calls);
    throw new Error('Unexpected ' + method + ' ' + url.pathname);
  });
  return calls;
}

async function mounted(element, fn, section = 'review') {
  const page = await mountContracts(element, `/admin/deals/${UID}?section=${section}`);
  try { await page.flush(); await fn(page); } finally { await page.unmount(); }
}

const buttonOf = (page, label) => page.nodes().find((node) => node.tagName === 'BUTTON' && node.textContent.trim() === label);
async function type(page, tag, value) {
  const node = page.nodes().find((n) => n.tagName === tag);
  assert.ok(node, 'missing ' + tag);
  await act(async () => page.props(node).onChange({ target: { value } }));
}

test('R1 the owner\'s release policy is said before the click', () => {
  const inReview = { detail: detailOf('in_review'), pointers: releasePointers([rev(3, { submitted: true, working: true })]), dirty: false };
  const approve = (actor) => releaseActions({ ...inReview, actor }).find((a) => a.key === 'approve');
  assert.equal(approve(AUTHOR).enabled, false);
  assert.match(approve(AUTHOR).reason, /You wrote revision 3\. Another admin must approve it/);
  assert.equal(approve(REVIEWER).enabled, true);

  const approved = { detail: detailOf('approved'), pointers: releasePointers([rev(3, { submitted: true, approved: true }, REVIEWER.id)]), dirty: false };
  const publish = (actor) => releaseActions({ ...approved, actor }).find((a) => a.key === 'publish');
  assert.match(publish(REVIEWER).reason, /Only a Super Admin can publish/);
  assert.match(publish({ ...PUBLISHER, id: REVIEWER.id }).reason, /second Super Admin must publish/);
  assert.equal(publish(PUBLISHER).enabled, true);
  assert.equal(publish(PUBLISHER).label, 'Publish revision 3…');

  const live = { detail: detailOf('draft', 'published'), pointers: releasePointers([rev(4, { working: true })]), dirty: false, liveRelease: { uid: 'rel-1' } };
  assert.match(releaseActions({ ...live, actor: REVIEWER }).find((a) => a.key === 'withdraw').reason, /Only a Super Admin can withdraw/);
  assert.equal(releaseActions({ ...live, actor: PUBLISHER }).find((a) => a.key === 'archive').enabled, true);

  const draft = { detail: detailOf('draft'), pointers: releasePointers([rev(3, { working: true })]) };
  assert.match(releaseActions({ ...draft, actor: AUTHOR, dirty: true }).find((a) => a.key === 'submit').reason, /Save your changes first/);
  assert.equal(releaseActions({ ...draft, actor: AUTHOR, dirty: false }).find((a) => a.key === 'submit').enabled, true);
  assert.deepEqual(releaseActions({ ...draft, detail: detailOf('draft', 'unreleased', { capabilities: ['read'] }), actor: AUTHOR }), []);
});

test('R2 approving names the revision under review; an unknown outcome resends the same key', async (t) => {
  let posts = 0;
  let changed = 0;
  const calls = routes(t, {
    revisions: [rev(3, { submitted: true, working: true })],
    reviews: record({ reviews: [{ id: 1, action: 'submit', revision_uid: 'rev-3', revision_no: 3, actor_user_id: 7, actor_name: 'Admin A', created_at: '2026-12-04 10:00:00', policy_version: 2 }] }),
    onPost: (path) => {
      posts += 1;
      assert.equal(path, 'review');
      return posts === 1 ? bad(503, 'action_outcome_unknown', 'We could not confirm.') : Response.json({ ok: true, replayed: true, action: 'approve', revision_no: 3 });
    },
  });
  await mounted(h(ReviewSection, { uid: UID, detail: detailOf('in_review'), actor: REVIEWER, dirty: false, onChanged: () => { changed += 1; } }), async (page) => {
    assert.match(page.text(), /Under review\s*Revision 3/);
    assert.match(page.text(), /Submitted for review · revision 3/);
    await page.click('Approve revision 3');
    assert.match(page.text(), /Approval covers exactly revision 3/);
    await page.click('Approve revision 3');
    await page.flush();
    assert.match(page.text(), /could not confirm whether this took effect/);
    assert.equal(buttonOf(page, 'Cancel'), undefined, 'an unknown outcome cannot be abandoned silently');
    await page.click('Check the outcome');
    await page.flush();
    const sent = calls.filter((c) => c.method === 'POST');
    assert.equal(sent.length, 2);
    assert.deepEqual(sent[0].body, sent[1].body, 'the retry is the same request, key included');
    assert.equal(sent[0].body.revision_uid, 'rev-3');
    assert.equal(sent[0].body.decision, 'approve');
    assert.match(sent[0].body.operation_key, /^[A-Za-z0-9._:-]{8,}$/);
    assert.match(page.text(), /already done/);
    assert.equal(changed, 1);
    assert.ok(calls.filter((c) => c.path.endsWith('/reviews')).length >= 2, 'the record is read again');
  });
});

test('R3 request changes needs a reason and sends it', async (t) => {
  const calls = routes(t, {
    revisions: [rev(3, { submitted: true })], reviews: record(),
    onPost: () => Response.json({ ok: true, replayed: false, action: 'request_changes', revision_no: 3 }),
  });
  await mounted(h(ReviewSection, { uid: UID, detail: detailOf('in_review'), actor: REVIEWER, dirty: false, onChanged() {} }), async (page) => {
    await page.click('Request changes…');
    assert.equal(page.props(buttonOf(page, 'Request changes')).disabled, true);
    await type(page, 'TEXTAREA', '   ');
    assert.equal(page.props(buttonOf(page, 'Request changes')).disabled, true);
    await type(page, 'TEXTAREA', 'Link a source for ARR.');
    await page.click('Request changes');
    await page.flush();
    const sent = calls.find((c) => c.method === 'POST');
    assert.equal(sent.body.decision, 'request_changes');
    assert.equal(sent.body.reason, 'Link a source for ARR.');
    assert.match(page.text(), /Requested changes · revision 3/);
  });
});

test('R4 the publish confirmation names what is released and sends no notice; a refusal is the server\'s sentence', async (t) => {
  let posts = 0;
  const calls = routes(t, {
    revisions: [rev(3, { submitted: true, approved: true }, REVIEWER.id)],
    reviews: record({
      preparation_state: 'approved',
      reviews: [{ id: 2, action: 'approve', revision_uid: 'rev-3', revision_no: 3, actor_user_id: 7, actor_name: 'Admin A', audience: 'invited_nda', created_at: '2026-12-04 11:00:00', policy_version: 2 }],
      releases: [{ uid: 'rel-1', state: 'published', revision_no: 2, audience: 'invited', published_at: '2026-11-04' }],
    }),
    onPost: () => { posts += 1; return bad(403, 'self_publish', 'Whoever wrote a revision cannot publish it; a second Super Admin must. Nothing was published.'); },
  });
  await mounted(h(ReviewSection, { uid: UID, detail: detailOf('approved', 'published'), actor: PUBLISHER, dirty: false, onChanged() {} }), async (page) => {
    assert.match(page.text(), /Investors see\s*Published revision 2/);
    await page.click('Publish revision 3…');
    const text = page.text();
    assert.match(text, /Approved by\s*Admin A · 2026-12-04 11:00:00/);
    assert.match(text, /Audience\s*Invited investors with an NDA in force/);
    assert.match(text, /Published revision 2 \(stays in History\)/);
    assert.match(text, /None\. Publishing sends no notice\./);
    assert.match(text, /The investors it names are invited to the deal\. An investor it leaves out loses an unanswered invitation/, 'D5458-p9');
    await page.click('Publish revision 3');
    await page.flush();
    assert.match(page.text(), /a second Super Admin must\. Nothing was published\./);
    await page.click('Publish revision 3');
    await page.flush();
    const sent = calls.filter((c) => c.method === 'POST');
    assert.equal(posts, 2);
    assert.notEqual(sent[0].body.operation_key, sent[1].body.operation_key, 'after a refusal the next try is a new request');
    assert.equal(sent[0].body.revision_uid, 'rev-3');
  });
});

test('R5 withdraw needs a reason and names the live release', async (t) => {
  const calls = routes(t, {
    revisions: [rev(4, { working: true }), rev(3, { released: true })],
    reviews: record({ preparation_state: 'draft', publication_state: 'published', releases: [{ uid: 'rel-9', state: 'published', revision_no: 3, audience: 'invited' }] }),
    onPost: () => Response.json({ ok: true, replayed: false, action: 'withdraw', state: 'withdrawn' }),
  });
  await mounted(h(ReviewSection, { uid: UID, detail: detailOf('draft', 'published'), actor: PUBLISHER, dirty: false, onChanged() {} }), async (page) => {
    await page.click('Withdraw…');
    assert.match(page.text(), /Withdraw published revision 3\?/);
    assert.match(page.text(), /does not refund anyone or cancel signed paper/);
    assert.equal(page.props(buttonOf(page, 'Withdraw')).disabled, true);
    await type(page, 'TEXTAREA', 'The round closed early.');
    await page.click('Withdraw');
    await page.flush();
    const sent = calls.find((c) => c.method === 'POST');
    assert.equal(calls.find((c) => c.method === 'POST').path, `/api/admin/deals/${UID}/end`);
    assert.deepEqual([sent.body.action, sent.body.release_uid, sent.body.reason], ['withdraw', 'rel-9', 'The round closed early.']);
  });
});

test('R6 an unreadable review record is unavailable with Retry, never an empty record', async (t) => {
  let reads = 0;
  routes(t, {
    revisions: [rev(3, { working: true })],
    reviews: () => { reads += 1; return reads === 1 ? bad(503, 'unavailable') : Response.json(record({ preparation_state: 'draft' })); },
    onPost: () => { throw new Error('no write'); },
  });
  await mounted(h(ReviewSection, { uid: UID, detail: detailOf('draft'), actor: AUTHOR, dirty: false, onChanged() {} }), async (page) => {
    assert.doesNotMatch(page.text(), /No revision has been submitted|Nothing has been published/);
    assert.equal(buttonOf(page, 'Submit revision 3 for review'), undefined);
    await page.click('Retry');
    await page.flush();
    assert.match(page.text(), /No revision has been submitted for review/);
    assert.ok(buttonOf(page, 'Submit revision 3 for review'));
  });
});

test('R7 the preview is labelled simulated, says when a reader is outside the audience, and never fakes an empty view', async (t) => {
  let answer = Response.json({ ok: true, simulated: true, which: 'candidate', audience: 'nda_authorised', release_audience: 'invited_nda',
    projection: 'investor', revision_uid: 'rev-3', revision_no: 3, view: { deal_id: null, content: { title: 'Harbor', target_raise: '1500000', evidence: [{ kind: 'data_room_file', category: 'Financials', purpose: 'claim_support', as_of: '2026-11-01' }] } } });
  const seen = [];
  t.mock.method(globalThis, 'fetch', async (raw) => { const url = urlOf(raw); seen.push(url.search); return answer.clone(); });
  await mounted(h(PreviewSection, { uid: UID, revision: 5 }), async (page) => {
    assert.match(seen[0], /audience=nda_authorised/);
    assert.match(seen[0], /which=candidate/);
    assert.match(page.text(), /Preview of revision 3 — simulated, not published\. Audience: Invited · NDA in force\./);
    assert.match(page.text(), /Target raise \(USD\)\s*1500000/);
    assert.match(page.text(), /Financials · claim_support · 2026-11-01/);
    assert.equal(page.nodes().filter((n) => n.tagName === 'BUTTON').length, 0, 'no investor controls in preview');
  }, 'preview');
  answer = Response.json({ ok: true, simulated: true, which: 'candidate', audience: 'not_eligible', release_audience: 'invited', projection: null, revision_uid: 'rev-3', revision_no: 3, view: null });
  await mounted(h(PreviewSection, { uid: UID, revision: 5 }), async (page) => {
    assert.match(page.text(), /not in the revision’s audience \(Invited investors\): the deal reads as not found/);
  }, 'preview');
  answer = bad(404, 'no_candidate', 'This deal draft has no revision in review to preview.');
  await mounted(h(PreviewSection, { uid: UID, revision: 5 }), async (page) => {
    assert.match(page.text(), /no candidate to preview/);
  }, 'preview');
  answer = bad(503, 'unavailable');
  await mounted(h(PreviewSection, { uid: UID, revision: 5 }), async (page) => {
    assert.match(page.text(), /Unavailable|could not/i);
    assert.doesNotMatch(page.text(), /simulated, not published|No offering fields/);
  }, 'preview');
});

test('R8 the audience is shown as recorded and choosing one here is said to be unavailable', async () => {
  await mounted(h(AudienceSection, { content: { audience_manifest: { audience: 'invited', recipients: [41, 42] } } }), async (page) => {
    assert.match(page.text(), /Intended audience\s*Invited investors/);
    assert.match(page.text(), /Investor #41, Investor #42/);
    assert.match(page.text(), /Choosing the audience is unavailable here/);
  }, 'audience');
  await mounted(h(AudienceSection, { content: {} }), async (page) => {
    assert.match(page.text(), /No audience recorded/);
    assert.match(page.text(), /Named recipients\s*Not recorded/);
  }, 'audience');
});
