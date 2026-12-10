/**
 * D9816 (#9816) — Expertise › Profile: edits save to a private draft, and only
 * Publish changes reaches the public profile (canvas D4823-p2, EX-17 to EX-22).
 * Each case names the board state it holds.
 *
 * The page is the real `ProfileZone.jsx`; its two clients are replaced by a
 * small in-memory store that keeps the Worker's rules for this route
 * (`advisors_profile_draft.ts`): a draft has a revision, publish copies the
 * draft onto the published row and deletes it, a stale draft is refused. A
 * second reader, `publicView()`, stands for another viewer opening the
 * advisor's public page: it reads the published row only. Sample content only.
 *
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/advisor_profile_drafts_9816.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { h, mountForm, textOf } from './_form_d695.mjs';
import ProfileZone from '../src/pages/advisor/expertise/ProfileZone.jsx';
import { PROFILE_LIMITS } from '../src/lib/advisorLimits.js';
import {
  barState, bodyOf, changedKeys, changesLine, discardText, draftPhase, editsOf, formOf, listWords, publishRows,
  publishTitle, refusalOf, shownValue, staleChangeLine, tagDiff, tagDiffText,
} from '../src/pages/advisor/expertise/profileDraftModel.js';

const PUBLISHED = {
  uid: '[advisor-a]', display_name: '[Advisor A]', headline: '[Fintech operator and payments advisor]',
  bio: '[I advise seed-stage fintech founders on payments operations.]',
  expertise: ['[Payments operations]', '[Licensing]'], sectors: ['[Payments]', '[Fintech infrastructure]'],
  stages: [], languages: null, country: '[Germany]', timezone: 'Europe/Berlin', availability_note: null,
  headshot_url: null, linkedin_url: null, updated_at: '2026-11-12T09:00:00Z',
};

const refusal = (status, code) => Object.assign(new Error(code || 'refused'), { status, code });

/** The Worker's draft rules over one advisor, in memory. */
function store({ published = PUBLISHED, draft = null } = {}) {
  const s = { published: { ...published }, draft, calls: [], fail: {} };
  let n = 0;
  const next = () => `rev-${(n += 1)}`;
  const failing = (op) => { const f = s.fail[op]; if (f) { s.fail[op] = f.times > 1 ? { ...f, times: f.times - 1 } : null; throw f.err; } };
  s.profileApi = {
    async getMyAdvisor() { s.calls.push('getMyAdvisor'); return s.published ? { ...s.published } : null; },
    async upsertMyAdvisor(body) { s.calls.push('upsertMyAdvisor'); s.published = { ...(s.published || { uid: '[advisor-new]' }), ...body, updated_at: '2026-11-30T10:00:00Z' }; return { ...s.published }; },
  };
  s.draftApi = {
    async get() { s.calls.push('get'); failing('get'); return { draft: s.draft ? { ...s.draft, profile: { ...s.draft.profile } } : null }; },
    async save(fields, revision) {
      s.calls.push('save'); failing('save');
      if ((s.draft?.revision ?? null) !== revision) throw refusal(409, 'profile_draft_conflict');
      if (s.draft?.stale) throw refusal(409, 'profile_draft_stale');
      const base = s.draft ? s.draft.profile : s.published;
      s.draft = { revision: next(), base_revision: s.published.updated_at, updated_at: '2026-11-27T10:42:00Z', stale: false, profile: { ...base, ...fields } };
      return { draft: { ...s.draft, profile: { ...s.draft.profile } } };
    },
    async publish(revision) {
      s.calls.push('publish'); failing('publish');
      if (!s.draft || s.draft.revision !== revision) throw refusal(409, 'profile_draft_conflict');
      if (s.draft.stale) throw refusal(409, 'profile_draft_stale');
      s.published = { ...s.draft.profile, updated_at: '2026-11-27T10:51:00Z' };
      s.draft = null;
      return { ...s.published };
    },
    async discard(revision) {
      s.calls.push('discard'); failing('discard');
      if (!s.draft || s.draft.revision !== revision) throw refusal(409, 'profile_draft_conflict');
      s.draft = null;
      return { draft: null };
    },
  };
  /** Another viewer: the public page reads the published row, never the draft. */
  s.publicView = () => (s.published ? { headline: s.published.headline, sectors: [...(s.published.sectors || [])] } : null);
  return s;
}

const tid = (f, id) => f.by(id);
const type = async (f, id, value) => { const n = f.by(id); assert.ok(n, id); await act(async () => f.props(n).onChange({ target: { value } })); };
const press = async (f, id) => { const n = f.by(id); assert.ok(n, id); assert.ok(!f.props(n).disabled, `${id} is enabled`); await act(async () => f.props(n).onClick({ preventDefault() {} })); };
const settle = async (f, n = 6) => { for (let i = 0; i < n; i += 1) await f.flush(); };

async function mount(s) {
  const f = await mountForm(h(ProfileZone, { profileApi: s.profileApi, draftApi: s.draftApi }));
  await settle(f);
  return f;
}

// ── The readings ───────────────────────────────────────────────────────────

test('EX-20: stale attribution uses the recorded published-change source/time, preserving either unknown independently', () => {
  for (const [source, label] of [['profile_editor', 'Profile editor'], ['mentor_profile', 'Mentor profile'], ['admin_support', 'Admin support'], ['eadwyn', 'Eadwyn']]) {
    assert.equal(staleChangeLine({ stale: true, stale_since: { source, at: '2026-11-20T08:00:00.000Z' }, updated_at: '2026-11-27T10:42:00Z' }),
      `Changed from ${label}. Changed 20 Nov 2026, 08:00 UTC.`);
  }
  assert.equal(staleChangeLine({ stale: true, stale_since: { source: null, at: '2026-11-24T08:00:00.000Z' } }),
    'Which page changed it is not recorded. Changed 24 Nov 2026, 08:00 UTC.');
  for (const stale_since of [null, undefined, { at: 'not a date', source: '__proto__' }]) {
    assert.equal(staleChangeLine({ stale: true, stale_since, updated_at: '2026-11-27T10:42:00Z' }),
      'Which page changed it is not recorded. Change time is not recorded.');
  }
  assert.equal(staleChangeLine({ stale: true, stale_since: { source: 'admin_support', at: null } }),
    'Changed from Admin support. Change time is not recorded.');
  assert.equal(staleChangeLine({ stale: false, stale_since: { source: 'eadwyn', at: '2026-11-20T08:00:00Z' } }), null,
    'metadata alone never makes a fresh draft stale');
});

test('EX-20: mounted stale notices consume all Worker sources and keep recorded time when the source is missing', async () => {
  const cases = [['profile_editor', 'Profile editor'], ['mentor_profile', 'Mentor profile'], ['admin_support', 'Admin support'], ['eadwyn', 'Eadwyn'], [null, null]];
  for (const [source, label] of cases) {
    const s = store({ draft: { revision: 'rev-stale', stale: true, updated_at: '2026-11-27T10:42:00Z',
      stale_since: { at: '2026-11-20T08:00:00.000Z', source }, profile: { ...PUBLISHED, headline: '[Private stale headline]' } } });
    const f = await mount(s);
    try {
      const notice = textOf(tid(f, 'profile-stale'));
      assert.ok(notice.includes(label ? `Changed from ${label}.` : 'Which page changed it is not recorded.'), source || 'missing source');
      assert.ok(notice.includes('20 Nov 2026, 08:00 UTC.'), 'published-change time, not the draft save time');
      assert.ok(!notice.includes('27 Nov 2026'), 'no fallback to the draft timestamp');
      assert.equal(f.props(tid(f, 'advisor-profile-save')).disabled, true);
      assert.equal(f.props(tid(f, 'profile-publish')).disabled, true);
      assert.equal(s.publicView().headline, PUBLISHED.headline);
      assert.deepEqual(s.calls, ['getMyAdvisor', 'get'], 'reading attribution writes nothing');
    } finally { await f.unmount(); }
  }
});

test('EX-17: a Changed tag is a field that differs from the published profile, and a list says the tags added and removed', () => {
  const draft = { ...PUBLISHED, headline: '[Payments advisor, former COO]', sectors: ['[Payments]', '[Embedded finance]'] };
  assert.deepEqual(changedKeys(PUBLISHED, draft), ['headline', 'sectors']);
  const d = tagDiff(PUBLISHED, draft, 'sectors');
  assert.deepEqual(d.added, ['[Embedded finance]']);
  assert.deepEqual(d.removed, ['[Fintech infrastructure]']);
  assert.equal(tagDiffText(d), 'added [Embedded finance]; removed [Fintech infrastructure]');
  // Reordering tags is no change; '' and null text are the same stored value.
  assert.deepEqual(changedKeys(PUBLISHED, { ...PUBLISHED, sectors: ['[Fintech infrastructure]', '[Payments]'] }), []);
  assert.deepEqual(changedKeys({ ...PUBLISHED, bio: null }, { ...PUBLISHED, bio: '' }), []);
});

test('EX-20 Not recorded and None: a never-answered list and an answered-empty one read differently, in Show published and the publish list', () => {
  assert.equal(listWords(null), 'Not recorded');
  assert.equal(listWords([]), 'None');
  assert.equal(shownValue(PUBLISHED, 'languages'), 'Not recorded');
  assert.equal(shownValue(PUBLISHED, 'stages'), 'None');
  assert.equal(shownValue(PUBLISHED, 'availability_note'), 'Not recorded');
  const answered = tagDiff(PUBLISHED, { ...PUBLISHED, languages: [] }, 'languages');
  assert.equal(tagDiffText(answered), 'answered as none');
  // An empty Stages box clears the answer: null, not [].
  assert.equal(bodyOf({ ...formOf(PUBLISHED), stages: '' }).stages, null);
  assert.deepEqual(bodyOf({ ...formOf(PUBLISHED), sectors: '' }).sectors, []);
});

test('EX-20 Not recorded and None: an untouched box is never sent, so a list answered None is not turned into Not recorded', () => {
  const form = formOf(PUBLISHED);
  assert.equal(form.stages, '', 'None ([]) shows as an empty box');
  assert.deepEqual(editsOf(form, form), {}, 'nothing edited, nothing sent');
  const edits = editsOf(form, { ...form, headline: '[New]' });
  assert.deepEqual(edits, { headline: '[New]' }, 'only the edited field goes, so stages stays [] on the Worker');
  assert.deepEqual(changedKeys(PUBLISHED, { ...PUBLISHED, ...edits }), ['headline']);
});

test('EX-18: the publish confirm lists Published → Draft per field, and the discard sentence names the fields', () => {
  const draft = { ...PUBLISHED, headline: '[New headline]', languages: ['[English]'] };
  const rows = publishRows(PUBLISHED, draft);
  assert.deepEqual(rows.map((r) => [r.label, r.published, r.draft]), [
    ['Headline', '[Fintech operator and payments advisor]', '[New headline]'],
    ['Languages', 'Not recorded', '[English]'],
  ]);
  assert.equal(publishTitle(2), 'Publish 2 changes?');
  assert.equal(publishTitle(1), 'Publish 1 change?');
  assert.deepEqual(changesLine(['headline', 'bio']), { lead: '2 changes to publish:', fields: 'Headline, Bio' });
  assert.equal(discardText(['headline', 'bio']), 'Your 2 unpublished changes are deleted (Headline, Bio). Your published profile stays as it is.');
});

test('EX-20: the page state comes from both reads; Unreadable is never "no draft"; a stale draft disables Save and Publish', () => {
  assert.equal(draftPhase({ loading: false, published: null, draftRead: { phase: 'ready' } }), 'noProfile');
  assert.equal(draftPhase({ loading: false, published: PUBLISHED, draftRead: { phase: 'error' } }), 'unreadable');
  assert.equal(draftPhase({ loading: false, published: PUBLISHED, draftRead: { phase: 'ready', draft: null } }), 'none');
  assert.equal(draftPhase({ loading: false, published: PUBLISHED, draftRead: { phase: 'ready', draft: { stale: true } } }), 'stale');
  const stale = barState({ phase: 'stale', unsaved: true, changes: 3 });
  assert.equal(stale.save, false);
  assert.equal(stale.publish, false);
  assert.match(stale.why, /discard it/);
  assert.deepEqual(barState({ phase: 'draft', unsaved: true, changes: 3 }), { save: true, publish: false, primary: 'save', why: 'Save your draft first' });
  assert.deepEqual(barState({ phase: 'draft', unsaved: false, changes: 3 }), { save: false, publish: true, primary: 'publish', why: 'No unsaved edits' });
  assert.equal(refusalOf(refusal(409, 'profile_draft_stale')), 'stale');
  assert.equal(refusalOf(refusal(409, 'profile_draft_conflict')), 'conflict');
  assert.equal(refusalOf(refusal(500)), 'failed');
});

// ── The page, mounted ──────────────────────────────────────────────────────

test('EX-17 / EX-18: Save draft never reaches the public profile; another viewer sees the change only after Publish', async () => {
  const s = store();
  const f = await mount(s);
  try {
    assert.equal(f.props(tid(f, 'profile-status'))['data-phase'], 'none');
    assert.deepEqual(s.publicView(), { headline: PUBLISHED.headline, sectors: PUBLISHED.sectors });

    await type(f, 'advisor-profile-headline', '[Payments advisor, former COO]');
    await type(f, 'advisor-profile-sectors', '[Payments], [Fintech infrastructure], [Embedded finance]');
    assert.ok(tid(f, 'profile-unsaved'), 'Unsaved edits is said');
    assert.ok(tid(f, 'profile-changed-headline'), 'the headline is tagged Changed as typed');
    assert.equal(textOf(tid(f, 'profile-tags-sectors')), 'added [Embedded finance]', 'the actual tag difference, not "changed"');
    assert.ok(!tid(f, 'profile-changed-bio'), 'an untouched field carries no tag');

    await f.submit();
    await settle(f);
    assert.ok(s.calls.includes('save'));
    assert.ok(!s.calls.includes('upsertMyAdvisor'), 'no edit is written to the published profile');
    assert.ok(s.draft, 'the draft holds the edits');
    assert.deepEqual(s.publicView(), { headline: PUBLISHED.headline, sectors: PUBLISHED.sectors }, 'another viewer still sees the published profile');
    assert.equal(textOf(tid(f, 'profile-founder-headline')), PUBLISHED.headline, '"As a founder sees it" reads the published profile');
    assert.equal(f.props(tid(f, 'profile-status'))['data-phase'], 'draft');
    assert.match(textOf(tid(f, 'profile-summary')), /^2 changes to publish: Headline, Sectors$/);
    assert.equal(f.props(tid(f, 'advisor-profile-save')).disabled, true, 'nothing unsaved: Save draft is off');

    await press(f, 'profile-publish');
    const rows = ['headline', 'sectors'].map((k) => tid(f, `profile-publish-row-${k}`));
    assert.ok(rows.every(Boolean), 'the confirm lists both fields');
    assert.match(textOf(tid(f, 'profile-publish-confirm')), /Publish 2 changes\?/);
    await press(f, 'profile-publish-submit');
    await settle(f);
    assert.equal(s.draft, null, 'publishing removes the draft');
    assert.deepEqual(s.publicView(), { headline: '[Payments advisor, former COO]', sectors: ['[Payments]', '[Fintech infrastructure]', '[Embedded finance]'] },
      'after Publish, another viewer sees the new profile');
    assert.match(textOf(tid(f, 'profile-toast')), /Profile published\. Founders now see these changes\./);
    assert.equal(textOf(tid(f, 'profile-founder-headline')), '[Payments advisor, former COO]');
    assert.equal(f.props(tid(f, 'profile-status'))['data-phase'], 'none');
  } finally { await f.unmount(); }
});

test('EX-20 A: a stale draft offers Discard only — the fields are read-only, Save and Publish are off, and nothing is sent', async () => {
  const s = store({ draft: { revision: 'rev-0', base_revision: '2026-11-01T00:00:00Z', updated_at: '2026-11-27T10:42:00Z', stale: true, profile: { ...PUBLISHED, headline: '[Old draft headline]' } } });
  const f = await mount(s);
  try {
    assert.equal(f.props(tid(f, 'profile-status'))['data-phase'], 'stale');
    assert.ok(tid(f, 'profile-stale'), 'the reason is shown');
    assert.equal(f.props(tid(f, 'advisor-profile-headline')).readOnly, true);
    assert.equal(f.props(tid(f, 'advisor-profile-save')).disabled, true);
    assert.equal(f.props(tid(f, 'profile-publish')).disabled, true);
    // Even a change that reaches the form (a paste, a script) is not sent from a stale draft.
    await type(f, 'advisor-profile-headline', '[Edited anyway]');
    await f.submit();
    assert.ok(!s.calls.includes('save'), 'a submit sends nothing');
    await f.click('🗑 Discard draft');
    assert.match(textOf(tid(f, 'profile-discard-confirm')), /Discard your draft\?/);
    await press(f, 'profile-discard-submit');
    await settle(f);
    assert.equal(s.draft, null, 'discard removes the draft');
    assert.equal(f.props(tid(f, 'advisor-profile-headline')).value, PUBLISHED.headline, 'the editor shows the published profile');
    assert.match(textOf(tid(f, 'profile-toast')), /Draft discarded\./);
  } finally { await f.unmount(); }
});

test('EX-20 save failed: the edits stay, nothing reaches the public profile, and Try again recovers', async () => {
  const s = store();
  s.fail.save = { err: refusal(500), times: 1 };
  const f = await mount(s);
  try {
    await type(f, 'advisor-profile-headline', '[Typed, not yet saved]');
    await f.submit();
    await settle(f);
    assert.match(textOf(tid(f, 'profile-save-failed')), /Not saved\. Your edits are still here\./);
    assert.equal(f.props(tid(f, 'advisor-profile-headline')).value, '[Typed, not yet saved]', 'the text is kept');
    assert.equal(s.draft, null);
    assert.equal(s.publicView().headline, PUBLISHED.headline);
    await f.click('Try again');
    await settle(f);
    assert.ok(!tid(f, 'profile-save-failed'), 'the failure is cleared');
    assert.equal(s.draft.profile.headline, '[Typed, not yet saved]', 'the retry saved the draft');
    assert.equal(s.publicView().headline, PUBLISHED.headline, 'and still only the draft');
  } finally { await f.unmount(); }
});

test('EX-20 publish failed: founders keep the previous profile, the draft is kept, and Try again publishes', async () => {
  const s = store({ draft: { revision: 'rev-0', base_revision: PUBLISHED.updated_at, updated_at: '2026-11-27T10:42:00Z', stale: false, profile: { ...PUBLISHED, headline: '[Draft headline]' } } });
  s.fail.publish = { err: refusal(503), times: 1 };
  const f = await mount(s);
  try {
    await press(f, 'profile-publish');
    await press(f, 'profile-publish-submit');
    await settle(f);
    assert.match(textOf(tid(f, 'profile-publish-failed')), /Not published\.Founders still see the previous profile; your draft is kept\./);
    assert.ok(s.draft, 'the draft is kept');
    assert.equal(s.publicView().headline, PUBLISHED.headline, 'another viewer sees the previous profile');
    await f.click('Try again');
    await press(f, 'profile-publish-submit');
    await settle(f);
    assert.equal(s.publicView().headline, '[Draft headline]', 'recovered: another viewer now sees the draft headline');
    assert.equal(s.draft, null);
  } finally { await f.unmount(); }
});

test('EX-20: a draft changed in another tab keeps the edits in words, and a headline over its limit sends nothing', async () => {
  const s = store({ draft: { revision: 'rev-0', base_revision: PUBLISHED.updated_at, updated_at: '2026-11-27T10:42:00Z', stale: false, profile: { ...PUBLISHED } } });
  const f = await mount(s);
  try {
    const long = 'x'.repeat(PROFILE_LIMITS.headline + 1);
    await type(f, 'advisor-profile-headline', long);
    assert.equal(f.props(tid(f, 'advisor-profile-save')).disabled, true, `the limit is advisorLimits.js's ${PROFILE_LIMITS.headline}`);
    await f.submit();
    assert.ok(!s.calls.includes('save'), 'nothing is sent over the limit');
    assert.equal(f.props(tid(f, 'advisor-profile-headline')).value, long, 'nothing is cut');

    await type(f, 'advisor-profile-headline', '[Mine]');
    s.draft = { ...s.draft, revision: 'rev-elsewhere' };
    await f.submit();
    await settle(f);
    assert.ok(tid(f, 'profile-conflict'));
    assert.match(textOf(tid(f, 'profile-conflict-kept')), /Headline: \[Mine\]/);
  } finally { await f.unmount(); }
});

test('EX-20 Refused: licence denial stays distinct from an unavailable draft, without retry or writes', async () => {
  const s = store();
  s.profileApi.getMyAdvisor = async () => { s.calls.push('getMyAdvisor'); throw refusal(403, 'advisor_licence_required'); };
  const f = await mount(s);
  try {
    assert.match(f.text(), /Refused.*Expertise needs the Advisor licence/);
    assert.ok(!f.text().includes('Try again'));
    assert.ok(!tid(f, 'advisor-profile-save'));
    assert.deepEqual(s.calls, ['getMyAdvisor']);
    assert.equal(s.publicView().headline, PUBLISHED.headline);
  } finally { await f.unmount(); }
});

test('EX-20 Unreadable: a failed draft read pauses editing rather than reading as no draft', async () => {
  const s = store();
  s.fail.get = { err: refusal(500), times: 1 };
  const f = await mount(s);
  try {
    assert.equal(f.props(tid(f, 'profile-status'))['data-phase'], 'unreadable');
    assert.match(textOf(tid(f, 'profile-status')), /Draft unreadable/);
    assert.equal(f.props(tid(f, 'advisor-profile-headline')).readOnly, true);
    assert.equal(f.props(tid(f, 'advisor-profile-save')).disabled, true);
    await f.click('Try again');
    await settle(f);
    assert.equal(f.props(tid(f, 'profile-status'))['data-phase'], 'none', 'the retry reads it');
  } finally { await f.unmount(); }
});

test('EX-19 B: with no profile yet, Create your profile publishes directly and no draft route is called', async () => {
  const s = store({ published: null });
  s.published = null;
  const f = await mount(s);
  try {
    assert.ok(!s.calls.includes('get'), 'no draft read before a profile exists');
    assert.match(f.text(), /Create your Expertise profile/);
    await type(f, 'advisor-profile-name', '[Advisor New]');
    await f.submit();
    await settle(f);
    assert.ok(s.calls.includes('upsertMyAdvisor'));
    assert.equal(s.publicView().headline ?? null, null);
    assert.equal(s.published.display_name, '[Advisor New]');
  } finally { await f.unmount(); }
});


/** Wait for an observable state; no fixed tick count or sleep. */
async function observed(f, predicate, message) {
  const deadline = performance.now() + 5000;
  while (!predicate()) {
    assert.ok(performance.now() < deadline, message);
    await f.flush();
  }
}
const deferred = () => { let resolve; let reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };
const liveStore = () => store({ draft: { revision: 'rev-live', stale: false, updated_at: '2026-11-27T10:42:00Z',
  profile: { ...PUBLISHED, headline: '[Saved private headline]' } } });
function moved(s) {
  s.published = { ...s.published, headline: '[Published somewhere else]', updated_at: '2026-11-29T11:00:00Z' };
  s.draft = { ...s.draft, stale: true, stale_since: { source: 'admin_support', at: '2026-11-29T11:00:00Z' } };
}

test('EX-20 live Save and Publish stale refusals read authoritative source/time, preserve typed text and never publish', async () => {
  for (const action of ['save', 'publish']) {
    const s = liveStore(); const f = await mount(s);
    try {
      if (action === 'save') await type(f, 'advisor-profile-headline', '[Typed text stays]');
      moved(s);
      if (action === 'save') await f.submit();
      else { await press(f, 'profile-publish'); await press(f, 'profile-publish-submit'); }
      await observed(f, () => textOf(tid(f, 'profile-stale')).includes('Changed from Admin support.'), 'recorded details arrive after409');
      assert.match(textOf(tid(f, 'profile-stale')), /29 Nov 2026, 11:00 UTC/);
      assert.equal(f.props(tid(f, 'advisor-profile-headline')).value, action === 'save' ? '[Typed text stays]' : '[Saved private headline]');
      assert.equal(f.props(tid(f, 'advisor-profile-headline')).readOnly, true);
      assert.equal(f.props(tid(f, 'advisor-profile-save')).disabled, true);
      assert.equal(f.props(tid(f, 'profile-publish')).disabled, true);
      assert.equal(textOf(tid(f, 'profile-founder-headline')), '[Published somewhere else]');
      assert.ok(!tid(f, 'profile-toast'), 'a refused publish never gets a success toast');
      assert.equal(s.calls.filter((x) => x === action).length, 1);
      assert.equal(s.calls.filter((x) => x === 'get').length, 2, 'only initial read and detail refresh');
      assert.equal(s.calls.filter((x) => x === 'getMyAdvisor').length, 2);
      assert.equal(s.publicView().headline, '[Published somewhere else]');
    } finally { await f.unmount(); }
  }
});

test('EX-20 live details: checking and failed reads stay distinct from missing values; Retry only reads and keeps text', async () => {
  const s = liveStore(); const f = await mount(s); const pending = deferred();
  const get = s.draftApi.get;
  try {
    await type(f, 'advisor-profile-headline', '[Unsaved kept across Retry]'); moved(s);
    s.draftApi.get = () => { s.calls.push('get-delayed'); return pending.promise; };
    await f.submit();
    await observed(f, () => Boolean(tid(f, 'profile-stale-checking')), 'checking is visible');
    assert.ok(!textOf(tid(f, 'profile-stale')).includes('not recorded'), 'pending is not missing');
    assert.equal(f.props(tid(f, 'advisor-profile-save')).disabled, true);
    pending.reject(refusal(503));
    await observed(f, () => Boolean(tid(f, 'profile-stale-details-unreadable')), 'failed detail read is unavailable');
    assert.match(textOf(tid(f, 'profile-stale-details-unreadable')), /Unavailable/);
    assert.ok(!textOf(tid(f, 'profile-stale')).includes('not recorded'), 'a failed read is not missing');
    s.draftApi.get = get;
    await f.click('Try again');
    await observed(f, () => textOf(tid(f, 'profile-stale')).includes('Changed from Admin support.'), 'read retry recovers');
    assert.equal(f.props(tid(f, 'advisor-profile-headline')).value, '[Unsaved kept across Retry]');
    assert.equal(s.calls.filter((x) => x === 'save').length, 1, 'Retry never repeats the refused write');
    assert.ok(!s.calls.includes('publish'));
  } finally { await f.unmount(); }
});

test('EX-20 live details: a late reply after Discard cannot resurrect the draft; the form reloads current published values', async () => {
  const s = liveStore(); const f = await mount(s); const pending = deferred(); const get = s.draftApi.get;
  try {
    await type(f, 'advisor-profile-headline', '[Unsaved before discard]'); moved(s);
    const staleReply = { draft: { ...s.draft, profile: { ...s.draft.profile } } };
    let reads = 0;
    s.draftApi.get = () => ++reads === 1 ? pending.promise : get();
    await f.submit();
    await observed(f, () => Boolean(tid(f, 'profile-stale-checking')), 'stale detail read is in flight');
    await press(f, 'profile-discard'); await press(f, 'profile-discard-submit');
    await observed(f, () => f.props(tid(f, 'profile-status'))?.['data-phase'] === 'none', 'discard reloads the authoritative profile');
    assert.equal(f.props(tid(f, 'advisor-profile-headline')).value, '[Published somewhere else]');
    await act(async () => { pending.resolve(staleReply); await pending.promise; });
    assert.equal(f.props(tid(f, 'profile-status'))['data-phase'], 'none', 'late metadata cannot restore stale state');
    assert.ok(!tid(f, 'profile-stale'));
    assert.equal(f.props(tid(f, 'advisor-profile-headline')).value, '[Published somewhere else]');
    assert.equal(s.calls.filter((x) => x === 'discard').length, 1);
    assert.equal(s.draft, null);
  } finally { await f.unmount(); }
});

test('EX-20 live details: changed or fresh revisions require explicit Reload and cannot silently replace typed text', async () => {
  for (const replacement of [{ revision: 'rev-other', stale: true }, { revision: 'rev-live', stale: false }]) {
    const s = liveStore(); const f = await mount(s); const pending = deferred(); const get = s.draftApi.get;
    try {
      await type(f, 'advisor-profile-headline', '[My kept edit]'); moved(s);
      s.draftApi.get = () => pending.promise;
      await f.submit();
      await observed(f, () => Boolean(tid(f, 'profile-stale-checking')), 'checking starts');
      s.draft = { ...s.draft, ...replacement, profile: { ...s.draft.profile, headline: '[Replacement private text]' } };
      await act(async () => { pending.resolve({ draft: s.draft }); await pending.promise; });
      await observed(f, () => Boolean(tid(f, 'profile-conflict')), 'intervening replacement is a conflict');
      assert.equal(f.props(tid(f, 'advisor-profile-headline')).value, '[My kept edit]');
      assert.match(textOf(tid(f, 'profile-conflict-kept')), /My kept edit/);
      assert.ok(!tid(f, 'profile-stale'), 'a changed revision offers Reload only, not an obsolete Discard');
      assert.ok(!tid(f, 'profile-discard'));
      assert.ok(!f.text().includes('Out of date: discard it'), 'no contradictory discard instruction');
      assert.equal(f.props(tid(f, 'advisor-profile-save')).disabled, true);
      assert.equal(f.props(tid(f, 'profile-publish')).disabled, true);
      s.draftApi.get = get;
      await f.click('Reload draft');
      await observed(f, () => f.props(tid(f, 'advisor-profile-headline'))?.value === '[Replacement private text]', 'only explicit Reload adopts the replacement');
      assert.equal(s.calls.filter((x) => x === 'save').length, 1);
      assert.equal(s.publicView().headline, '[Published somewhere else]');
    } finally { await f.unmount(); }
  }
});

/**
 * S39's sequence (#9816): typed text, Save refused 409 stale, and the draft
 * replaced elsewhere before the stale details are read, so the page asks for
 * an explicit Reload. `plain` is the other conflict: Save refused because the
 * draft's revision already moved.
 */
async function toReplacement(s, f, { plain = false } = {}) {
  await type(f, 'advisor-profile-headline', '[My kept edit]');
  const replace = () => { s.draft = { ...s.draft, revision: 'rev-other', profile: { ...s.draft.profile, headline: '[Replacement private text]' } }; };
  if (plain) replace();
  else {
    moved(s);
    const save = s.draftApi.save;
    s.draftApi.save = async (...a) => { try { return await save(...a); } finally { s.draftApi.save = save; replace(); } };
  }
  await f.submit();
  await observed(f, () => Boolean(tid(f, 'profile-conflict')), 'the replacement is a conflict');
}

test('EX-20 A (owner, 10 Dec): on a plain conflict the kept line follows later typing, including after a failed Reload', async () => {
  const s = liveStore(); const f = await mount(s);
  try {
    await toReplacement(s, f, { plain: true });
    assert.match(textOf(tid(f, 'profile-conflict-kept')), /Headline: \[My kept edit\]/);
    await type(f, 'advisor-profile-headline', '[Typed after the conflict]');
    assert.match(textOf(tid(f, 'profile-conflict-kept')), /Headline: \[Typed after the conflict\]/);
    assert.doesNotMatch(textOf(tid(f, 'profile-conflict-kept')), /My kept edit/, 'the line is the live text, not the snapshot');
    const before = s.calls.length;
    s.fail.get = { err: refusal(503, 'unavailable'), times: 1 };
    await f.click('Reload draft');
    await observed(f, () => Boolean(tid(f, 'profile-conflict-reload-unreadable')), 'a failed Reload says so');
    await type(f, 'advisor-profile-headline', '[Typed after a failed Reload]');
    assert.match(textOf(tid(f, 'profile-conflict-kept')), /Headline: \[Typed after a failed Reload\]/);
    assert.ok(!s.calls.slice(before).some((c) => ['save', 'publish', 'discard', 'upsertMyAdvisor'].includes(c)), 'typing and a failed Reload write nothing');
  } finally { await f.unmount(); }
});

test('EX-20 live details: a failed explicit Reload keeps the typed text, basis and conflict, and Retry only reads', async () => {
  // S39 (#9816): the published read succeeding while the draft read fails used to seed the published profile over the text.
  for (const [failing, plain] of [['get', false], ['getMyAdvisor', false], ['get', true]]) {
    const s = liveStore(); const f = await mount(s);
    try {
      await toReplacement(s, f, { plain });
      if (failing === 'get') s.fail.get = { err: refusal(503, 'unavailable'), times: 1 };
      else { const real = s.profileApi.getMyAdvisor; let once = true; s.profileApi.getMyAdvisor = async () => { if (once) { once = false; throw refusal(503, 'unavailable'); } return real(); }; }
      const before = s.calls.length;
      await f.click('Reload draft');
      await observed(f, () => Boolean(tid(f, 'profile-conflict-reload-unreadable')), `${failing}: a failed Reload says so`);
      assert.equal(f.props(tid(f, 'advisor-profile-headline')).value, '[My kept edit]', `${failing}: the typed text stays`);
      assert.ok(tid(f, 'profile-conflict'), `${failing}: the conflict and its kept edits stay`);
      assert.match(textOf(tid(f, 'profile-conflict-kept')), /My kept edit/);
      if (!plain) {
        assert.equal(f.props(tid(f, 'advisor-profile-save')).disabled, true, `${failing}: Save stays off`);
        assert.equal(f.props(tid(f, 'profile-publish')).disabled, true, `${failing}: Publish stays off`);
      }
      assert.ok(!s.calls.slice(before).some((c) => ['save', 'publish', 'discard', 'upsertMyAdvisor'].includes(c)), `${failing}: a failed Reload only reads`);
      await f.click('Try again');
      await observed(f, () => f.props(tid(f, 'advisor-profile-headline'))?.value === '[Replacement private text]', `${failing}: Retry adopts the replacement once both reads succeed`);
      assert.ok(!tid(f, 'profile-conflict'), `${failing}: the conflict clears after a complete Reload`);
      assert.ok(!s.calls.slice(before).some((c) => ['save', 'publish', 'discard', 'upsertMyAdvisor'].includes(c)), `${failing}: Retry only reads`);
      assert.equal(s.publicView().headline, plain ? PUBLISHED.headline : '[Published somewhere else]', `${failing}: nothing private was published`);
    } finally { await f.unmount(); }
  }
});

test('EX-20 live details: an in-flight Reload keeps the form read-only and a late reply after unmount changes nothing', async () => {
  const s = liveStore(); const f = await mount(s); const pending = deferred(); const get = s.draftApi.get;
  try {
    // A plain conflict leaves the form editable, so only the Reload itself makes it read-only.
    await toReplacement(s, f, { plain: true });
    assert.ok(!f.props(tid(f, 'advisor-profile-headline')).readOnly, 'editable before the Reload');
    s.draftApi.get = () => pending.promise;
    // Not awaited: the handler waits on the pending read.
    await act(async () => { void f.props(tid(f, 'profile-conflict-reload')).onClick(); });
    await observed(f, () => Boolean(tid(f, 'profile-conflict-reloading')), 'reloading is announced');
    assert.equal(f.props(tid(f, 'advisor-profile-headline')).readOnly, true, 'no newer input while the reads are pending');
    assert.equal(f.props(tid(f, 'profile-conflict-reload')).disabled, true, 'one Reload at a time');
    assert.equal(f.props(tid(f, 'advisor-profile-headline')).value, '[My kept edit]', 'nothing replaced while pending');
  } finally { await f.unmount(); }
  // Resolving after unmount must not throw or write.
  await act(async () => { pending.resolve({ draft: { ...s.draft } }); await pending.promise; });
  s.draftApi.get = get;
  assert.ok(!s.calls.some((c) => ['publish', 'discard', 'upsertMyAdvisor'].includes(c)));
});

test('EX-20 live details: Discard during a Reload fences its late reply, and the cancelled Reload offers Try again', async () => {
  const s = liveStore(); const f = await mount(s); const pending = deferred(); const get = s.draftApi.get;
  try {
    await toReplacement(s, f, { plain: true });
    s.draftApi.get = () => pending.promise;
    await act(async () => { void f.props(tid(f, 'profile-conflict-reload')).onClick(); });
    await observed(f, () => Boolean(tid(f, 'profile-conflict-reloading')), 'the Reload is in flight');
    // The local draft's revision is out of date, so this Discard is refused 409; it still supersedes the Reload.
    await press(f, 'profile-discard'); await press(f, 'profile-discard-submit');
    await observed(f, () => Boolean(tid(f, 'profile-conflict-reload-unreadable')), 'the cancelled Reload is not left Reloading');
    await act(async () => { pending.resolve({ draft: { ...s.draft, profile: { ...s.draft.profile } } }); await pending.promise; });
    await settle(f);
    assert.equal(f.props(tid(f, 'advisor-profile-headline')).value, '[My kept edit]', 'the late reply replaced nothing');
    assert.ok(tid(f, 'profile-conflict-reload-unreadable'), 'Try again is still offered');
    s.draftApi.get = get;
    await f.click('Try again');
    await observed(f, () => f.props(tid(f, 'advisor-profile-headline'))?.value === '[Replacement private text]', 'Try again reads afresh');
    assert.equal(s.calls.filter((x) => x === 'publish').length, 0);
  } finally { await f.unmount(); }
});

test('EX-20 live details: a superseded Reload that fails late does not mark a later conflict unreadable', async () => {
  const s = liveStore(); const f = await mount(s); const pending = deferred(); const get = s.draftApi.get;
  try {
    await toReplacement(s, f, { plain: true });
    s.draftApi.get = () => pending.promise;
    await act(async () => { void f.props(tid(f, 'profile-conflict-reload')).onClick(); });
    await observed(f, () => Boolean(tid(f, 'profile-conflict-reloading')), 'the first Reload is in flight');
    await press(f, 'profile-discard'); await press(f, 'profile-discard-submit');
    await observed(f, () => Boolean(tid(f, 'profile-conflict-reload-unreadable')), 'the Discard supersedes it');
    s.draftApi.get = get;
    await f.click('Try again');
    await observed(f, () => !tid(f, 'profile-conflict'), 'the second Reload completes');
    // Another tab replaces the draft again; the next Save is a fresh conflict.
    await type(f, 'advisor-profile-headline', '[Second edit]');
    s.draft = { ...s.draft, revision: 'rev-third' };
    await f.submit();
    await observed(f, () => Boolean(tid(f, 'profile-conflict')), 'a fresh conflict');
    await act(async () => { pending.reject(refusal(503, 'unavailable')); await pending.promise.catch(() => {}); });
    await settle(f);
    assert.ok(!tid(f, 'profile-conflict-reload-unreadable'), 'the first Reload\'s late failure is fenced');
    assert.equal(f.props(tid(f, 'advisor-profile-headline')).value, '[Second edit]');
  } finally { await f.unmount(); }
});

test('EX-20 live details: licence refusal says Refused without a read retry or another mutation', async () => {
  const s = liveStore(); const f = await mount(s);
  try {
    await type(f, 'advisor-profile-headline', '[Kept on refusal]'); moved(s);
    s.fail.get = { err: refusal(403, 'advisor_licence_required'), times: 1 };
    await f.submit();
    await observed(f, () => Boolean(tid(f, 'profile-stale-details-unreadable')), 'detail refusal visible');
    assert.match(textOf(tid(f, 'profile-stale-details-unreadable')), /Refused/);
    assert.ok(!textOf(tid(f, 'profile-stale')).includes('Try again'));
    assert.equal(f.props(tid(f, 'advisor-profile-headline')).value, '[Kept on refusal]');
    assert.equal(s.calls.filter((x) => x === 'save').length, 1);
  } finally { await f.unmount(); }
});


test('EX-20 live details: a failed published-profile refresh is unavailable even if draft metadata succeeds', async () => {
  const s = liveStore(); const f = await mount(s); const readProfile = s.profileApi.getMyAdvisor;
  try {
    await type(f, 'advisor-profile-headline', '[Kept when published read fails]'); moved(s);
    s.profileApi.getMyAdvisor = async () => { s.calls.push('getMyAdvisor-failed'); throw refusal(503); };
    await f.submit();
    await observed(f, () => Boolean(tid(f, 'profile-stale-details-unreadable')), 'both authoritative reads are required');
    assert.match(textOf(tid(f, 'profile-stale-details-unreadable')), /Unavailable/);
    assert.match(textOf(tid(f, 'profile-stale-details-unreadable')), /preview has not refreshed/);
    assert.equal(f.props(tid(f, 'advisor-profile-headline')).value, '[Kept when published read fails]');
    assert.equal(f.props(tid(f, 'profile-publish')).disabled, true);
    s.profileApi.getMyAdvisor = readProfile;
    await f.click('Try again');
    await observed(f, () => textOf(tid(f, 'profile-stale')).includes('Changed from Admin support.'), 'published Retry recovers');
    assert.equal(textOf(tid(f, 'profile-founder-headline')), '[Published somewhere else]');
    assert.equal(s.calls.filter((x) => x === 'save').length, 1);
  } finally { await f.unmount(); }
});


test('EX-20 live details: failed Discard ends cancelled checking and offers a read-only detail Retry', async () => {
  const s = liveStore(); const f = await mount(s); const pending = deferred(); const get = s.draftApi.get;
  try {
    await type(f, 'advisor-profile-headline', '[Kept after failed discard]'); moved(s);
    const oldReply = { draft: s.draft }; s.draftApi.get = () => pending.promise;
    await f.submit(); await observed(f, () => Boolean(tid(f, 'profile-stale-checking')), 'checking in flight');
    s.fail.discard = { err: refusal(503), times: 1 };
    await press(f, 'profile-discard'); await press(f, 'profile-discard-submit');
    assert.ok(tid(f, 'profile-discard-failed'));
    assert.ok(!tid(f, 'profile-stale-checking'), 'cancelled read cannot stay checking forever');
    assert.match(textOf(tid(f, 'profile-stale-details-unreadable')), /Unavailable/);
    assert.equal(f.props(tid(f, 'advisor-profile-headline')).value, '[Kept after failed discard]');
    await act(async () => { pending.resolve(oldReply); await pending.promise; });
    assert.ok(tid(f, 'profile-stale-details-unreadable'), 'late cancelled response ignored');
    s.draftApi.get = get;
    // There is also a DELETE retry notice; select the detail read's own Retry.
    // The first Try again in document order is the detail Retry, above discardFailed.
    await f.click('Try again');
    await observed(f, () => textOf(tid(f, 'profile-stale')).includes('Changed from Admin support.'), 'detail Retry recovers');
    assert.equal(s.calls.filter((x) => x === 'discard').length, 1, 'reading details does not retry deletion');
    assert.ok(s.draft);
  } finally { await f.unmount(); }
});

test('EX-20 live details: a refused Reload says Refused, offers no read retry, keeps the text and only reads', async () => {
  for (const status of [401, 403]) {
    const s = liveStore(); const f = await mount(s);
    try {
      await toReplacement(s, f, { plain: true });
      s.fail.get = { err: refusal(status, 'forbidden'), times: 1 };
      const before = s.calls.length;
      await f.click('Reload draft');
      await observed(f, () => Boolean(tid(f, 'profile-conflict-reload-unreadable')), `${status}: the refusal is shown`);
      assert.ok(!textOf(tid(f, 'profile-conflict-reload-unreadable')).includes('Try again'), `${status}: a refusal is not retried as a read`);
      assert.equal(f.props(tid(f, 'advisor-profile-headline')).value, '[My kept edit]', `${status}: the typed text stays`);
      assert.match(textOf(tid(f, 'profile-conflict-kept')), /My kept edit/);
      assert.deepEqual(s.calls.slice(before), ['getMyAdvisor', 'get'], `${status}: only the two reads`);
    } finally { await f.unmount(); }
  }
});

test('EX-20 live details: a Reload after the draft was published elsewhere adopts the published profile and offers no Publish', async () => {
  const s = liveStore(); const f = await mount(s);
  try {
    await toReplacement(s, f, { plain: true });
    // Another tab publishes the replacement: the draft is gone and the published row carries its text.
    s.published = { ...s.draft.profile, updated_at: '2026-11-28T08:00:00Z' }; s.draft = null;
    const before = s.calls.length;
    await f.click('Reload draft');
    await observed(f, () => !tid(f, 'profile-conflict'), 'the conflict clears');
    assert.equal(f.props(tid(f, 'advisor-profile-headline')).value, '[Replacement private text]');
    assert.ok(!tid(f, 'profile-publish'), 'no draft, so nothing to publish');
    assert.equal(f.props(tid(f, 'advisor-profile-save')).disabled, true, 'nothing typed since the Reload, so nothing to save');
    assert.deepEqual(s.calls.slice(before), ['getMyAdvisor', 'get']);
  } finally { await f.unmount(); }
});

test('EX-20 live details: a Reload after the advisor row is gone reads no draft and writes nothing', async () => {
  const s = liveStore(); const f = await mount(s);
  try {
    await toReplacement(s, f, { plain: true });
    s.published = null; s.draft = null;
    const before = s.calls.length;
    await f.click('Reload draft');
    await observed(f, () => !tid(f, 'profile-conflict'), 'the conflict clears');
    assert.deepEqual(s.calls.slice(before), ['getMyAdvisor'], 'no advisor row, so no draft route is asked, as in the first load');
    assert.ok(!tid(f, 'profile-publish'));
  } finally { await f.unmount(); }
});

test('EX-20 save after Reload: a plain conflict saves onto the reloaded revision; a stale replacement opens read-only with Discard', async () => {
  const s = liveStore(); const f = await mount(s);
  try {
    await toReplacement(s, f, { plain: true });
    await f.click('Reload draft');
    await observed(f, () => !tid(f, 'profile-conflict'), 'the Reload completes');
    await type(f, 'advisor-profile-headline', '[After reload]');
    const before = s.calls.length;
    await f.submit(); await settle(f);
    assert.deepEqual(s.calls.slice(before), ['save'], 'one save, against the reloaded revision');
    assert.ok(!tid(f, 'profile-conflict'), 'no second conflict');
    assert.equal(s.draft.profile.headline, '[After reload]');
    assert.equal(s.publicView().headline, PUBLISHED.headline, 'a save never publishes');
  } finally { await f.unmount(); }
  const s2 = liveStore(); const f2 = await mount(s2);
  try {
    await toReplacement(s2, f2);
    await f2.click('Reload draft');
    await observed(f2, () => !tid(f2, 'profile-conflict'), 'the Reload completes');
    assert.equal(s2.draft.stale, true, 'the replacement is itself out of date');
    assert.ok(tid(f2, 'profile-stale'), 'it opens as stale');
    assert.equal(f2.props(tid(f2, 'advisor-profile-headline')).readOnly, true);
    assert.equal(f2.props(tid(f2, 'advisor-profile-save')).disabled, true, 'nothing to save onto a stale draft');
  } finally { await f2.unmount(); }
});

test('EX-20 save after a failed Reload is refused again and overwrites nothing; after Try again it saves', async () => {
  const s = liveStore(); const f = await mount(s);
  try {
    await toReplacement(s, f, { plain: true });
    s.fail.get = { err: refusal(503, 'unavailable'), times: 1 };
    await f.click('Reload draft');
    await observed(f, () => Boolean(tid(f, 'profile-conflict-reload-unreadable')), 'the Reload failed');
    const before = s.calls.length;
    await f.submit(); await settle(f);
    assert.deepEqual(s.calls.slice(before), ['save'], 'the save is sent with the old revision');
    assert.equal(s.draft.profile.headline, '[Replacement private text]', 'the other tab\'s draft is not overwritten');
    assert.ok(tid(f, 'profile-conflict'), 'it is a conflict again');
    assert.equal(f.props(tid(f, 'advisor-profile-headline')).value, '[My kept edit]', 'the typed text stays');
    await f.click('Try again');
    await observed(f, () => !tid(f, 'profile-conflict'), 'the second Reload completes');
    await type(f, 'advisor-profile-headline', '[After retry]');
    await f.submit(); await settle(f);
    assert.equal(s.draft.profile.headline, '[After retry]');
    assert.equal(s.publicView().headline, PUBLISHED.headline);
  } finally { await f.unmount(); }
});

test('EX-20 save after a Reload that found the draft published elsewhere starts a new draft on the new published profile', async () => {
  const s = liveStore(); const f = await mount(s);
  try {
    await toReplacement(s, f, { plain: true });
    s.published = { ...s.draft.profile, updated_at: '2026-11-28T08:00:00Z' }; s.draft = null;
    await f.click('Reload draft');
    await observed(f, () => !tid(f, 'profile-conflict'), 'the Reload completes');
    await type(f, 'advisor-profile-headline', '[New draft text]');
    const before = s.calls.length;
    await f.submit(); await settle(f);
    assert.deepEqual(s.calls.slice(before), ['save']);
    assert.deepEqual([s.draft.profile.headline, s.draft.base_revision], ['[New draft text]', '2026-11-28T08:00:00Z'], 'the new draft is based on the newly published profile');
    assert.equal(s.publicView().headline, '[Replacement private text]', 'the public profile is the one published elsewhere, untouched');
    assert.ok(tid(f, 'profile-publish'), 'the new draft can be published explicitly');
    await press(f, 'profile-publish');
    const confirm = textOf(tid(f, 'profile-publish-confirm'));
    assert.match(confirm, /Replacement private text/, 'Published → Draft compares with the profile published elsewhere');
    assert.ok(!confirm.includes(PUBLISHED.headline), 'not with the profile read before the Reload');
    assert.ok(!s.calls.includes('publish'), 'opening the confirm publishes nothing');
  } finally { await f.unmount(); }
});

test('EX-19 B after Reload: with the advisor row gone, the page offers Create your profile and no founder preview', async () => {
  const s = liveStore(); const f = await mount(s);
  try {
    await toReplacement(s, f, { plain: true });
    s.published = null; s.draft = null;
    await f.click('Reload draft');
    await observed(f, () => !tid(f, 'profile-conflict'), 'the Reload completes');
    assert.match(f.text(), /Create your profile/, 'the approved absent state (D4823-p2 EX-19)');
    assert.ok(!tid(f, 'profile-preview-founder'), 'no public page to preview yet');
    assert.ok(!tid(f, 'profile-publish') && !tid(f, 'profile-discard'), 'no draft actions without a profile');
  } finally { await f.unmount(); }
});

test('EX-18 Publish: Cancel publishes nothing and keeps the draft; a confirmed Publish points the preview at the current profile', async () => {
  const s = store({ draft: { revision: 'rev-0', base_revision: PUBLISHED.updated_at, updated_at: '2026-11-27T10:42:00Z', stale: false, profile: { ...PUBLISHED, headline: '[Draft headline]' } } });
  const f = await mount(s);
  try {
    await press(f, 'profile-publish');
    assert.ok(tid(f, 'profile-publish-confirm'), 'the confirm opens');
    await f.click('Cancel');
    await settle(f);
    assert.ok(!tid(f, 'profile-publish-confirm'), 'the confirm closes');
    assert.ok(!s.calls.includes('publish'), 'Cancel publishes nothing');
    assert.equal(s.publicView().headline, PUBLISHED.headline, 'founders keep the published profile');
    assert.equal(s.draft.revision, 'rev-0', 'the draft is kept');
    await press(f, 'profile-publish');
    await press(f, 'profile-publish-submit');
    await settle(f);
    assert.equal(s.publicView().headline, '[Draft headline]');
    const link = tid(f, 'profile-preview-founder');
    assert.ok(link, 'the founder preview is offered');
    assert.equal(f.props(link).href ?? f.props(link).to, `/advisors/${encodeURIComponent(PUBLISHED.uid)}`, 'it points at this advisor\'s current public page');
  } finally { await f.unmount(); }
});

test('EX-20 leaving and returning (a role switch) reopens the saved private draft from the server, not the published profile', async () => {
  const s = liveStore(); let f = await mount(s);
  try {
    await type(f, 'advisor-profile-headline', '[Saved before leaving]');
    await f.submit(); await settle(f);
    assert.equal(s.draft.profile.headline, '[Saved before leaving]');
    await f.unmount();
    f = await mount(s);
    assert.equal(f.props(tid(f, 'advisor-profile-headline')).value, '[Saved before leaving]', 'the saved draft comes back');
    assert.equal(s.publicView().headline, PUBLISHED.headline, 'and it is still private');
  } finally { await f.unmount(); }
});
