import React, { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Card, DataState } from '../../../ui';
import { api } from '../../../lib/api';
import { advisorProfileDraftApi } from '../../../lib/api/advisorProfileDraft.js';
import { useLeaveGuard } from '../../../lib/leaveGuard.js';
import {
  Field, SaveNote, Unrecorded, ZoneBody, ZoneHeading, refusalText,
  buttonClass, ghostButtonClass, inputClass,
} from './kit';
import { PROFILE_LIMITS } from '../../../lib/advisorLimits';
import { SAVED, notSavedKept, overLimitKeys, overLimitLine } from './feedback';
import { MATCH_FIELDS, filled } from './profileFields.js';
import {
  PROFILE_FIELDS, barState, bodyOf, changedKeys, changesLine, discardText, draftPhase, editedKeys, editsOf, formOf,
  isListKey, publishRows, publishTitle, refusalOf, shownValue, staleChangeLine, stamp, tagDiff,
} from './profileDraftModel.js';
import {
  DiscardConfirm, DraftNotice, DraftToast, EadwynSeed, FieldChange, PublishConfirm, StatusLine, focusEl,
} from './ProfileDraftParts.jsx';

export { MATCH_FIELDS, filled };
import { advisorZoneActions } from '../../../workspaces/advisorZoneActions';
import { advisorZoneFilters } from '../../../workspaces/advisorZoneFilters';
import ZoneToolbar from '../../../workspaces/ZoneToolbar';

/**
 * Expertise · Profile — what the market finds when it finds you.
 *
 * WHAT CHANGED UNDER THIS PAGE. Migration 202 gave `advisors` seven columns it
 * did not have: headline, stages, languages, country, timezone, an
 * availability note and a headshot. Before that this zone rendered the same
 * undifferentiated component as the other four, and the canvas's profile facts
 * had nowhere to go.
 *
 * D9816 (#9816, canvas D4823-p2, EX-17 to EX-22): EDITS SAVE TO A PRIVATE
 * DRAFT. Save draft writes `PATCH /api/advisors/me/profile-draft` with the
 * draft's revision; founders keep reading the published profile until Publish
 * changes (`POST …/profile-draft/publish`), which the Worker applies in one
 * write (trigger `advisor_profile_drafts_publish`). There is no one-step Save
 * and publish (Q1 A). A draft the published profile moved under is stale: it
 * can only be discarded (Q2 A), and the Worker refuses the rest. Changed tags
 * compare the form with `GET /api/advisors/me`, field by field; a list says
 * which tags were added and removed. Completeness and "As a founder sees it"
 * stay on the published profile. With no profile yet, Create your profile
 * still publishes directly through `api.upsertMyAdvisor`: no draft route can
 * answer before the row exists (`advisor_profile_missing`).
 *
 * THE DRAFT SAVE MERGES, as the profile save always did: the Worker writes the
 * keys the body carries onto the draft (or the published row when there is no
 * draft), so every field below is loaded before it is editable.
 *
 * THIS IS NOW THE ONLY PROFILE SURFACE. `/office-hours` carried a second,
 * older form over the same columns and has been retired; that page's save
 * reported success while discarding most of what it sent.
 */

const LIST_HINT = 'Comma separated. Leave blank to leave unrecorded.';
const LEAVE = 'Leave without saving your draft? Your unsaved edits are lost. The saved draft stays.';

/** D4828: each limited field's label, for the sentence a blocked save shows. */
export const PROFILE_LIMIT_LABELS = {
  display_name: 'Name', headline: 'Headline', bio: 'Bio', country: 'Country', timezone: 'Time zone',
  availability_note: 'Availability', headshot_url: 'Headshot URL', linkedin_url: 'LinkedIn',
};

// D7516: the list and `filled` live in `profileFields.js`, so Overview can read them without this page's imports.
const MATCH_KEYS = MATCH_FIELDS.map(([, key]) => key);
const ALL_KEYS = PROFILE_FIELDS.map(([key]) => key);
const LABELS = Object.fromEntries(PROFILE_FIELDS);

/**
 * Which form fields a chip shows. `gaps` reads the published record, not the
 * form, so a field does not disappear while someone is typing into it.
 */
export function fieldShown(view, key, profile) {
  if (view === 'match') return MATCH_KEYS.includes(key);
  if (view === 'gaps') return !filled(profile, key);
  return true;
}

/** Canvas-aligned completeness: which fields a match surface reads, and which are missing. */
function profileCompleteness(profile) {
  if (!profile) return { pct: 0, gaps: [], complete: 0, total: 0 };
  // ONE ROW PER FIELD. `headline` was counted twice — once as "Positioning
  // statement" and again as "Match one-liner" — so a single field was worth 2
  // of 8. A meter that names a gap the advisor cannot close is worse than a
  // shorter meter.
  const fields = MATCH_FIELDS.map(([label, key]) => [label, filled(profile, key) ? profile[key] : null]);
  const complete = fields.filter(([, v]) => v != null && v !== '').length;
  const gaps = fields.filter(([, v]) => v == null || v === '').map(([k]) => k.toLowerCase());
  return { pct: Math.round((complete / fields.length) * 100), gaps, complete, total: fields.length };
}

/** D4711: the meter as a sentence — what a screen reader reads for the progressbar. */
export function completenessText({ complete = 0, total = 0, gaps = [] } = {}) {
  const head = `${complete} of ${total} match fields filled`;
  return gaps.length ? `${head}; missing ${gaps.join(', ')}` : `${head}; nothing missing`;
}

/**
 * The form's fields from a profile (null when there is none yet). SEEDED,
 * NOT NULL: every field reads `draft.<key>` inside `<ZoneBody>`'s children,
 * which React constructs before ZoneBody looks at `loading`.
 */
export const draftOf = (profile) => formOf(profile);
const EMPTY_DRAFT = formOf(null);

/**
 * `profileApi` and `draftApi` default to the app's clients; a test passes
 * fakes. The route mounts `<ProfileZone />` with neither.
 */
export default function ProfileZone({ profileApi = api, draftApi = advisorProfileDraftApi } = {}) {
  // `state.profile` is the PUBLISHED profile: what founders read.
  const [state, setState] = useState({ loading: true, error: '', profile: null });
  // The private draft's read: `{ phase: 'loading' | 'ready' | 'error', draft }`.
  const [draftRead, setDraftRead] = useState({ phase: 'loading', draft: null });
  // `draft` is the FORM (strings), seeded, never null; `basis` is the form as last saved.
  const [draft, setDraft] = useState(EMPTY_DRAFT);
  const [basis, setBasis] = useState(EMPTY_DRAFT);
  const [view, setView] = useState('all');
  const [busy, setBusy] = useState(null);
  const [note, setNote] = useState(null);
  const [notice, setNotice] = useState(null);
  const [staleRead, setStaleRead] = useState(null);
  // An explicit Reload after a conflict: `{ phase: 'loading' | 'error' | 'refused' }`, null when idle.
  const [reloadRead, setReloadRead] = useState(null);
  const [dialog, setDialog] = useState(null);
  const [toast, setToast] = useState(null);
  const navigate = useNavigate();
  const publishRef = React.useRef(null);
  const discardRef = React.useRef(null);
  // A later load/discard/unmount invalidates every earlier detail read.
  const readGeneration = React.useRef(0);

  // D4681: Preview as founder opens the public profile (`/advisors/:uid`): what founders see now.
  const previewPath = state.profile?.uid ? `/advisors/${encodeURIComponent(state.profile.uid)}` : null;
  const preview = {
    onClick: () => previewPath && navigate(previewPath),
    disabled: !previewPath,
    title: previewPath ? 'What founders see now: your published profile, not the draft' : 'Create your profile first: there is no public page yet',
  };

  const seed = (profile) => { const f = draftOf(profile); setDraft(f); setBasis(f); };

  const readDraft = useCallback(async (published, generation = ++readGeneration.current) => {
    setStaleRead(null);
    setDraftRead({ phase: 'loading', draft: null });
    try {
      const r = await draftApi.get();
      if (generation !== readGeneration.current) return;
      const d = r?.draft || null;
      setDraftRead({ phase: 'ready', draft: d });
      seed(d ? d.profile : published);
    } catch {
      if (generation !== readGeneration.current) return;
      // Unreadable is not "no draft": editing pauses so a saved draft is never overwritten.
      setDraftRead({ phase: 'error', draft: null });
      seed(published);
    }
  }, [draftApi]);

  const load = useCallback(async () => {
    const generation = ++readGeneration.current;
    setStaleRead(null);
    setReloadRead(null);
    setState((c) => ({ ...c, loading: true, error: '' }));
    setNotice(null);
    let profile;
    try {
      profile = await profileApi.getMyAdvisor();
    } catch (e) {
      if (generation !== readGeneration.current) return;
      setState({ loading: false, error: refusalText(e, 'The profile could not be read.'), profile: null });
      return;
    }
    if (generation !== readGeneration.current) return;
    setState({ loading: false, error: '', profile: profile || null });
    // `null` means no advisor row yet: the first save creates it. No draft route can answer before it exists.
    if (!profile) { setDraftRead({ phase: 'ready', draft: null }); seed(null); return; }
    await readDraft(profile, generation);
  }, [profileApi, readDraft]);

  useEffect(() => { load(); return () => { readGeneration.current += 1; }; }, [load]);

  const published = state.profile;
  const saved = draftRead.draft;
  const mustReload = staleRead?.phase === 'changed';
  const phase = staleRead ? 'stale' : draftPhase({ loading: state.loading, published, draftRead });
  // Only boxes the advisor edited count: since the last save (unsaved), and against the published profile (Changed).
  const edits = editsOf(basis, draft);
  const unsaved = Object.keys(edits).length > 0;
  const asTyped = { ...(saved?.profile || published || {}), ...edits };
  const paused = phase === 'stale' || phase === 'unreadable' || phase === 'loading' || reloadRead?.phase === 'loading';
  // The Changed tags: the form against the published profile, as typed.
  const changed = published ? changedKeys(published, asTyped) : [];
  // What Publish would apply: the SAVED draft against the published profile.
  const toPublish = saved && published ? changedKeys(published, saved.profile) : [];
  const bar = { ...barState({ phase, unsaved, changes: toPublish.length, busy }),
    ...(mustReload ? { why: 'Changed elsewhere: reload the draft to continue' } : {}) };

  useLeaveGuard(unsaved && !busy && phase !== 'noProfile', LEAVE);

  const set = (key) => (e) => setDraft((d) => ({ ...d, [key]: e.target.value }));

  // D4828 (EX-16): a field over its limit blocks the save; nothing is cut.
  const over = overLimitKeys(draft, PROFILE_LIMITS);

  // A stale 409 carries no attribution. Read its authoritative details without
  // seeding the form: the member's unsaved text and last-saved basis stay put.
  const refreshStale = async () => {
    const generation = ++readGeneration.current;
    const revision = saved?.revision;
    setStaleRead({ phase: 'loading' });
    setNotice(null);
    try {
      const [profile, result] = await Promise.all([profileApi.getMyAdvisor(), draftApi.get()]);
      if (generation !== readGeneration.current) return;
      const current = result?.draft;
      if (!profile || profile.uid !== published?.uid || !revision || current?.revision !== revision || current.stale !== true) {
        // A replaced/disappeared/fresh draft is a conflict, not permission to
        // overwrite it or silently replace the text already in the form.
        setStaleRead({ phase: 'changed' });
        setNotice({ kind: 'conflict', kept: edits });
        return;
      }
      setState({ loading: false, error: '', profile });
      setDraftRead({ phase: 'ready', draft: current });
      setStaleRead({ phase: 'ready' });
    } catch (err) {
      if (generation !== readGeneration.current) return;
      setStaleRead({ phase: [401, 403].includes(err?.status) ? 'refused' : 'error' });
    }
  };

  // Reload after a conflict (S39, #9816). Unlike `load`, nothing is replaced
  // until BOTH authoritative reads succeed: until then, and when either fails,
  // the typed text, its basis, the conflict and its kept edits stay, and Try
  // again only reads. The form is read-only while the reads are out, and a
  // later load, Discard or unmount fences a late reply.
  const reloadConflict = async () => {
    const generation = ++readGeneration.current;
    setReloadRead({ phase: 'loading' });
    let profile;
    let current = null;
    try {
      profile = (await profileApi.getMyAdvisor()) || null;
      // No advisor row means no draft route can answer, as in `load`.
      if (profile) current = (await draftApi.get())?.draft || null;
    } catch (err) {
      if (generation !== readGeneration.current) return;
      setReloadRead({ phase: [401, 403].includes(err?.status) ? 'refused' : 'error' });
      return;
    }
    if (generation !== readGeneration.current) return;
    setReloadRead(null);
    setStaleRead(null);
    setNotice(null);
    setState({ loading: false, error: '', profile });
    setDraftRead({ phase: 'ready', draft: current });
    seed(current ? current.profile : profile);
  };

  const failed = (kind, err, what) => {
    if (kind === 'stale') {
      void refreshStale();
      return;
    }
    if (kind === 'conflict') {
      setNotice({ kind: 'conflict', kept: edits });
      return;
    }
    if (kind === 'invalid') {
      setNote({ ok: false, text: notSavedKept(err?.message || refusalText(err, 'A field was refused.')) });
      return;
    }
    setNotice({ kind: what === 'publish' ? 'publishFailed' : what === 'discard' ? 'discardFailed' : 'saveFailed' });
  };

  const create = async () => {
    setBusy('save');
    try {
      const profile = await profileApi.upsertMyAdvisor(bodyOf(draft));
      setState((c) => ({ ...c, profile }));
      setDraftRead({ phase: 'ready', draft: null });
      seed(profile);
      setNote({ ok: true, text: SAVED.profile });
    } catch (err) {
      setNote({ ok: false, text: notSavedKept(refusalText(err, 'The profile could not be saved.')) });
    } finally { setBusy(null); }
  };

  const save = async (e) => {
    e?.preventDefault?.();
    if (over.length) { setNote({ ok: false, text: overLimitLine(over, PROFILE_LIMIT_LABELS) }); return; }
    if (phase === 'noProfile') { await create(); return; }
    if (paused || busy || !unsaved) return;
    setBusy('save');
    setNote(null);
    setNotice(null);
    try {
      // The draft's own revision (null for the first save); the Worker refuses a draft moved elsewhere.
      const r = await draftApi.save(edits, saved?.revision ?? null);
      setDraftRead({ phase: 'ready', draft: r?.draft || null });
      // The form is reset from what the server stored, not from what was typed.
      seed(r?.draft?.profile || published);
      setNote({ ok: true, text: 'Draft saved. Founders still see your published profile.' });
    } catch (err) {
      failed(refusalOf(err), err, 'save');
    } finally { setBusy(null); }
  };

  const publish = async () => {
    if (!saved) return;
    setBusy('publish');
    setNotice(null);
    try {
      const profile = await draftApi.publish(saved.revision);
      setDialog(null);
      setState((c) => ({ ...c, profile }));
      setDraftRead({ phase: 'ready', draft: null });
      seed(profile);
      setNote(null);
      setToast({ text: 'Profile published. Founders now see these changes.', link: profile?.uid ? `/advisors/${encodeURIComponent(profile.uid)}` : null });
    } catch (err) {
      setDialog(null);
      failed(refusalOf(err), err, 'publish');
      setTimeout(() => focusEl(publishRef.current), 0);
    } finally { setBusy(null); }
  };

  const discard = async () => {
    if (!saved) return;
    readGeneration.current += 1;
    // A failed DELETE must not leave a cancelled detail read "Checking…".
    setStaleRead((r) => r?.phase === 'loading' ? { phase: 'error' } : r);
    setReloadRead((r) => r?.phase === 'loading' ? { phase: 'error' } : r);
    setBusy('discard');
    setNotice(null);
    try {
      await draftApi.discard(saved.revision);
      setDialog(null);
      // The profile may have moved since this editor opened, even when its
      // stale-detail read failed. Re-read rather than seed the old snapshot.
      await load();
      setNote(null);
      setToast({ text: 'Draft discarded.' });
    } catch (err) {
      setDialog(null);
      const kind = refusalOf(err);
      setNotice({ kind: kind === 'conflict' ? 'conflict' : 'discardFailed', kept: edits });
    } finally { setBusy(null); }
  };

  const closeDialog = (ref) => { setDialog(null); setTimeout(() => focusEl(ref.current), 0); };

  // One field, then (when it differs from the published profile) Changed and Show published.
  const fieldOf = (key, field, extra = {}) => {
    const isChanged = phase !== 'noProfile' && changed.includes(key);
    return (
      <div className={extra.wide ? 'sm:col-span-2' : undefined} data-changed={isChanged || undefined}>
        {field}
        {extra.after || null}
        {isChanged ? (
          <FieldChange fieldKey={key} label={LABELS[key]} published={shownValue(published, key)}
            diff={isListKey(key) ? tagDiff(published, asTyped, key) : null} />
        ) : null}
      </div>
    );
  };
  const ro = paused ? { readOnly: true, 'aria-readonly': true } : {};
  const summary = changesLine(toPublish);

  return (
    // ZoneBody checks `loading` BEFORE `error`; `!state.error` keeps an error
    // card reachable, and `draft` is seeded so children never see null.
    <>
    <ZoneToolbar
      className="mb-3"
      role="advisor"
      filters={advisorZoneFilters('expertise/profile', { value: view, onChange: setView })}
      actions={advisorZoneActions('expertise/profile', { handlers: { openPublicPreview: preview }, view: { header: ['Display name', 'Headline', 'Bio', 'Expertise', 'Sectors', 'Stages', 'Country', 'Timezone', 'Languages', 'LinkedIn', 'Availability'], rows: draft ? [draft] : [], cells: (d) => [d.display_name, d.headline, d.bio, d.expertise, d.sectors, d.stages, d.country, d.timezone, d.languages, d.linkedin_url, d.availability_note] } })}
    />
    <ZoneBody
      loading={state.loading || (!draft && !state.error)}
      error={state.error}
      onRetry={load}
      isEmpty={false}
      what="Your profile"
    >
      <div className="grid grid-cols-1 gap-4 pb-40 lg:grid-cols-[minmax(0,1fr)_320px] lg:pb-0">
        <div className="space-y-4">
          {phase !== 'noProfile' ? (
            <div className="space-y-2">
              <StatusLine phase={phase} published={published} draft={saved} unsaved={unsaved} saving={busy === 'save'} />
              {previewPath ? (
                <p className="text-[12px] text-gray-700 dark:text-gray-300">
                  <Link to={previewPath} className="font-semibold text-emerald-800 underline dark:text-emerald-300" data-testid="profile-preview-founder">Preview as founder ↗</Link>
                  {' '}<span className="text-gray-600 dark:text-gray-400">What founders see now · published {stamp(published?.updated_at) || 'date not recorded'}</span>
                </p>
              ) : null}
            </div>
          ) : null}

          {phase === 'stale' && !mustReload ? (
            <DraftNotice title="Your published profile changed after you saved this draft." testid="profile-stale"
              action={<button type="button" className={ghostButtonClass} disabled={Boolean(busy) || !saved} onClick={() => setDialog('discard')} ref={discardRef} data-testid="profile-stale-discard">🗑 Discard draft</button>}>
              This draft can’t be published or saved over it. Discard it to start from the current profile.
              {staleRead?.phase === 'loading' ? <span role="status" className="block" data-testid="profile-stale-checking">Checking recorded change details…</span>
                : staleRead?.phase === 'error' || staleRead?.phase === 'refused' ? (
                  <div className="mt-2" data-testid="profile-stale-details-unreadable">
                    <DataState state={staleRead?.phase === 'refused' ? 'refused' : 'unavailable'} announce="always"
                      claim="The published change details could not be read. Your text is kept; editing stays paused."
                      reason="The published preview has not refreshed."
                      onRetry={staleRead?.phase === 'error' ? refreshStale : undefined} retryLabel="Try again" />
                  </div>
                ) : <span className="block">{staleChangeLine(saved)}</span>}
            </DraftNotice>
          ) : null}
          {phase === 'unreadable' ? (
            <DraftNotice title="Your draft couldn’t be loaded." testid="profile-unreadable"
              action={<button type="button" className={ghostButtonClass} onClick={() => readDraft(published)}>Try again</button>}>
              Editing is paused so it isn’t overwritten. Your published profile still loads and can be previewed.
            </DraftNotice>
          ) : null}
          {notice?.kind === 'conflict' ? (
            <DraftNotice title="This draft changed somewhere else." testid="profile-conflict"
              action={<button type="button" className={ghostButtonClass} onClick={reloadConflict} disabled={reloadRead?.phase === 'loading' || Boolean(busy)}
                data-testid="profile-conflict-reload">Reload draft</button>}>
              Reload the draft to see the latest. Your edits here are kept below so you can copy them.
              <span className="mt-1 block font-mono text-[11.5px]" data-testid="profile-conflict-kept">
                {/* EX-20 A (owner, 10 Dec): the kept line follows later typing, so it is the live edits, not the snapshot. */}
                {Object.keys(edits).map((k) => `${LABELS[k]}: ${shownValue(edits, k)}`).join(' · ') || 'No unsaved edits.'}
              </span>
              {reloadRead?.phase === 'loading' ? <span role="status" className="block" data-testid="profile-conflict-reloading">Reloading the draft…</span>
                : reloadRead?.phase === 'error' || reloadRead?.phase === 'refused' ? (
                  <div className="mt-2" data-testid="profile-conflict-reload-unreadable">
                    <DataState state={reloadRead?.phase === 'refused' ? 'refused' : 'unavailable'} announce="always"
                      claim="The draft could not be reloaded. Your text is kept and nothing was replaced."
                      reason="The latest draft and published profile were not both read."
                      onRetry={reloadRead?.phase === 'error' ? reloadConflict : undefined} retryLabel="Try again" />
                  </div>
                ) : null}
            </DraftNotice>
          ) : null}
          {notice?.kind === 'saveFailed' ? (
            <DraftNotice tone="red" title="Not saved. Your edits are still here." testid="profile-save-failed"
              action={<button type="button" className={ghostButtonClass} onClick={save}>Try again</button>}>
              Nothing was sent to your public profile.
            </DraftNotice>
          ) : null}
          {notice?.kind === 'publishFailed' ? (
            <DraftNotice tone="red" title="Not published." testid="profile-publish-failed"
              action={<button type="button" className={ghostButtonClass} onClick={() => setDialog('publish')}>Try again</button>}>
              Founders still see the previous profile; your draft is kept.
            </DraftNotice>
          ) : null}
          {notice?.kind === 'discardFailed' ? (
            <DraftNotice tone="red" title="Not discarded. Your draft is kept." testid="profile-discard-failed"
              action={<button type="button" className={ghostButtonClass} onClick={() => setDialog('discard')}>Try again</button>} />
          ) : null}

          {/* Canvas completeness meter — computed from the PUBLISHED profile, not the draft. */}
          <Card padding="lg">
            <div className="flex flex-wrap items-baseline justify-between gap-3">
              <span className="text-[10px] font-extrabold uppercase tracking-[.09em] text-axal-muted">
                Profile completeness · what every match surface reads
              </span>
              <span className="text-[13px] font-extrabold text-emerald-700 tabular-nums dark:text-emerald-300">
                {profileCompleteness(state.profile).pct}%
              </span>
            </div>
            {/* D4711: a progressbar, so the figure and its gaps are one thing a screen reader reads. */}
            <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-axal-hairline"
              role="progressbar" aria-label="Profile completeness"
              aria-valuemin={0} aria-valuemax={100} aria-valuenow={profileCompleteness(state.profile).pct}
              aria-valuetext={completenessText(profileCompleteness(state.profile))}
              data-testid="advisor-profile-completeness">
              <div
                className="h-full rounded-full bg-emerald-700 transition-all motion-reduce:transition-none"
                style={{ width: `${profileCompleteness(state.profile).pct}%` }}
              />
            </div>
            {profileCompleteness(state.profile).gaps.length > 0 && (
              <div className="mt-2.5 flex flex-wrap gap-1.5">
                {profileCompleteness(state.profile).gaps.map((g) => (
                  <span key={g} className="rounded border border-amber-200 bg-amber-50 px-1.5 py-0.5 text-[9.5px] font-bold text-amber-800 dark:border-amber-700 dark:bg-amber-950/40 dark:text-amber-200">
                    Missing · {g}
                  </span>
                ))}
              </div>
            )}
            <p className="mt-2 text-[11px] leading-relaxed text-axal-muted">
              Counted from your published profile, not the draft. The meter counts only fields a match surface actually reads.
            </p>
          </Card>

          <Card padding="lg">
            <ZoneHeading
              title={phase === 'noProfile' ? 'Create your Expertise profile' : 'Your profile'}
              blurb={phase === 'noProfile'
                ? 'Founders find you through it. Your first save creates the public profile. Drafts become available once your profile is published.'
                : 'What a founder reads before deciding whether to book you. Save draft keeps your edits private until you publish.'}
              // D571 — the page a client opens, from the PUBLISHED record.
              action={state.profile?.uid ? (
                <Link to={`/advisors/${encodeURIComponent(state.profile.uid)}`} data-testid="link-profile-as-client"
                  className="text-[12px] font-semibold text-emerald-700 underline dark:text-emerald-300">
                  See it as a client does
                </Link>
              ) : null}
            />
            <form onSubmit={save} className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {fieldShown(view, 'display_name', state.profile) && fieldOf('display_name', (
                <Field label="Name" limit={PROFILE_LIMITS.display_name}>
                  <input className={inputClass} value={draft.display_name} onChange={set('display_name')} data-testid="advisor-profile-name" {...ro} />
                </Field>
              ))}
              {fieldShown(view, 'headline', state.profile) && fieldOf('headline', (
                <Field label="Headline" hint="One line. e.g. “ex-Stripe payments PM”." limit={PROFILE_LIMITS.headline}>
                  <input className={inputClass} value={draft.headline} onChange={set('headline')} data-testid="advisor-profile-headline" {...ro} />
                </Field>
              ), { after: (phase === 'draft' || phase === 'none') ? <EadwynSeed /> : null })}
              {fieldShown(view, 'bio', state.profile) && fieldOf('bio', (
                <Field label="Bio" limit={PROFILE_LIMITS.bio}>
                  <textarea rows={4} className={inputClass} value={draft.bio} onChange={set('bio')} data-testid="advisor-profile-bio" {...ro} />
                </Field>
              ), { wide: true })}
              {fieldShown(view, 'expertise', state.profile) && fieldOf('expertise', (
                <Field label="Expertise" hint={LIST_HINT}>
                  <input className={inputClass} value={draft.expertise} onChange={set('expertise')} data-testid="advisor-profile-expertise" {...ro} />
                </Field>
              ))}
              {fieldShown(view, 'sectors', state.profile) && fieldOf('sectors', (
                <Field label="Sectors" hint={LIST_HINT}>
                  <input className={inputClass} value={draft.sectors} onChange={set('sectors')} data-testid="advisor-profile-sectors" {...ro} />
                </Field>
              ))}
              {fieldShown(view, 'stages', state.profile) && fieldOf('stages', (
                <Field label="Stages" hint={LIST_HINT}>
                  <input className={inputClass} value={draft.stages} onChange={set('stages')} placeholder="pre-seed, seed" data-testid="advisor-profile-stages" {...ro} />
                </Field>
              ))}
              {fieldShown(view, 'languages', state.profile) && fieldOf('languages', (
                <Field label="Languages" hint={LIST_HINT}>
                  <input className={inputClass} value={draft.languages} onChange={set('languages')} placeholder="English, French" data-testid="advisor-profile-languages" {...ro} />
                </Field>
              ))}
              {fieldShown(view, 'country', state.profile) && fieldOf('country', (
                <Field label="Country" limit={PROFILE_LIMITS.country}>
                  <input className={inputClass} value={draft.country} onChange={set('country')} {...ro} />
                </Field>
              ))}
              {fieldShown(view, 'timezone', state.profile) && fieldOf('timezone', (
                <Field label="Time zone" hint="IANA name, e.g. America/Toronto." limit={PROFILE_LIMITS.timezone}>
                  <input className={inputClass} value={draft.timezone} onChange={set('timezone')} {...ro} />
                </Field>
              ))}
              {fieldShown(view, 'availability_note', state.profile) && fieldOf('availability_note', (
                <Field label="Availability" hint="In your own words. This is a note, not a calendar — your bookable slots live under Practice." limit={PROFILE_LIMITS.availability_note}>
                  <input className={inputClass} value={draft.availability_note} onChange={set('availability_note')}
                    placeholder="Two mornings a week, usually Tuesday and Thursday" {...ro} />
                </Field>
              ), { wide: true })}
              {fieldShown(view, 'headshot_url', state.profile) && fieldOf('headshot_url', (
                <Field label="Headshot URL" limit={PROFILE_LIMITS.headshot_url}>
                  <input className={inputClass} value={draft.headshot_url} onChange={set('headshot_url')} {...ro} />
                </Field>
              ))}
              {fieldShown(view, 'linkedin_url', state.profile) && fieldOf('linkedin_url', (
                <Field label="LinkedIn" limit={PROFILE_LIMITS.linkedin_url}>
                  <input className={inputClass} value={draft.linkedin_url} onChange={set('linkedin_url')} {...ro} />
                </Field>
              ))}
              {view === 'gaps' && ALL_KEYS.every((k) => filled(state.profile, k)) && (
                <p className="sm:col-span-2 text-[12px] text-axal-muted">No field is empty in your published profile.</p>
              )}

              {/* EX-17 / EX-21: the action bar, fixed at the foot of a phone's screen (44px targets), in the form at a desk. */}
              <div className="fixed inset-x-0 bottom-0 z-30 border-t border-gray-200 bg-white px-4 pb-[calc(8px+env(safe-area-inset-bottom))] pt-2 shadow-[0_-4px_12px_rgba(0,0,0,.06)] sm:col-span-2 lg:static lg:z-auto lg:border-0 lg:bg-transparent lg:p-0 lg:shadow-none dark:border-gray-700 dark:bg-gray-900 lg:dark:bg-transparent" data-testid="profile-bar">
                {phase === 'noProfile' ? (
                  <button type="submit" className={`${buttonClass} w-full sm:w-auto`} disabled={busy === 'save' || over.length > 0}
                    aria-describedby={over.length ? 'advisor-profile-over-limit' : undefined} data-testid="advisor-profile-save">
                    {busy === 'save' ? 'Creating…' : 'Create your profile'}
                  </button>
                ) : (
                  <>
                    <div className="mb-2 text-[12px] text-gray-800 dark:text-gray-200" role="status" data-testid="profile-summary">
                      {phase === 'stale' ? <b>This draft can’t be saved or published.</b>
                        : phase === 'unreadable' ? <b>Editing is paused until the draft loads.</b>
                        : unsaved && saved ? <><b>{toPublish.length} {toPublish.length === 1 ? 'change' : 'changes'} in the draft</b> · unsaved edits to {editedKeys(basis, draft).map((k) => LABELS[k]).join(', ')}</>
                        : unsaved ? <>Edited · <span className="text-gray-600 dark:text-gray-400">saving starts a private draft; founders keep seeing the published profile</span></>
                        : summary ? <><b>{summary.lead}</b> {summary.fields}</>
                        : saved ? 'The draft matches your published profile.'
                        : 'No draft · edit any field and press Save draft to start one'}
                    </div>
                    <div className="flex flex-col-reverse gap-2 sm:flex-row sm:flex-wrap sm:items-center sm:justify-end">
                      {saved && !mustReload ? (
                        // A stale draft's Discard sits in its notice at a desk, and in this bar on a phone (EX-21 D).
                        <button type="button" className={`${ghostButtonClass} text-red-800 dark:text-red-300${phase === 'stale' ? ' lg:hidden' : ''}`} ref={phase === 'stale' ? undefined : discardRef}
                          onClick={() => setDialog('discard')} disabled={Boolean(busy)} data-testid="profile-discard">🗑 Discard draft</button>
                      ) : null}
                      {bar.why ? <span className="text-[11.5px] text-gray-600 dark:text-gray-400" id="profile-bar-why">{bar.why}</span> : null}
                      <button type="submit" disabled={!bar.save || over.length > 0} data-testid="advisor-profile-save"
                        aria-describedby={[over.length ? 'advisor-profile-over-limit' : null, bar.why && !bar.save ? 'profile-bar-why' : null].filter(Boolean).join(' ') || undefined}
                        className={`${bar.primary === 'save' ? buttonClass : ghostButtonClass}${phase === 'stale' ? ' hidden lg:inline-block' : ''}`}>
                        {busy === 'save' ? 'Saving…' : 'Save draft'}
                      </button>
                      {phase === 'draft' || phase === 'stale' || saved ? (
                        <button type="button" ref={publishRef} disabled={!bar.publish} data-testid="profile-publish"
                          aria-describedby={bar.why && !bar.publish ? 'profile-bar-why' : undefined}
                          onClick={() => setDialog('publish')}
                          className={`${bar.primary === 'publish' ? buttonClass : ghostButtonClass}${phase === 'stale' ? ' hidden lg:inline-block' : ''}`}>
                          Publish changes
                        </button>
                      ) : null}
                    </div>
                  </>
                )}
                {over.length ? (
                  <p id="advisor-profile-over-limit" className="mt-2 text-[12px] text-axal-muted dark:text-gray-400" data-testid="advisor-profile-over-limit">
                    {overLimitLine(over, PROFILE_LIMIT_LABELS)}
                  </p>
                ) : null}
                <SaveNote note={note} testid="advisor-profile-note" />
              </div>
            </form>
          </Card>
        </div>

        <div className="space-y-4">
          {phase !== 'noProfile' ? (
            <Card padding="lg">
              <h2 className="text-[13px] font-extrabold text-gray-900 dark:text-gray-100">Draft vs public</h2>
              <p className="mt-2 text-[12px] text-gray-700 dark:text-gray-300">
                <b>Published profile.</b> Founders see it on your public page, in search and in booking links.
              </p>
              <p className="mt-2 text-[12px] text-gray-700 dark:text-gray-300" data-testid="profile-draft-vs-public">
                {saved
                  ? <><b>Draft · only you.</b> Founders see your published profile until you publish. Nothing in this draft is shown on your public page, in search or in booking links.</>
                  : 'No draft. Save draft keeps your edits private until you publish.'}
              </p>
            </Card>
          ) : null}
          <Card variant="sunken" padding="lg">
            <div className="text-[10px] font-extrabold uppercase tracking-[.09em] text-axal-muted">
              As a founder sees it
            </div>
            <div className="mt-3 flex items-start gap-3">
              {state.profile?.headshot_url
                ? <img src={state.profile.headshot_url} alt="" className="h-12 w-12 rounded-full object-cover" />
                : <div className="grid h-12 w-12 place-items-center rounded-full bg-axal-ground text-[10px] text-axal-muted dark:bg-gray-800">No photo</div>}
              <div className="min-w-0">
                <div className="truncate text-[13px] font-extrabold" data-testid="profile-founder-name">
                  {state.profile?.display_name || <Unrecorded>Unnamed</Unrecorded>}
                </div>
                <div className="text-[11.5px] text-axal-muted" data-testid="profile-founder-headline">
                  {state.profile?.headline || <Unrecorded />}
                </div>
              </div>
            </div>
            <dl className="mt-4 space-y-2 text-[11.5px]">
              {[
                ['Stages', state.profile?.stages],
                ['Sectors', state.profile?.sectors],
                ['Languages', state.profile?.languages],
              ].map(([label, value]) => (
                <div key={label} className="flex gap-2">
                  <dt className="w-20 shrink-0 text-axal-muted">{label}</dt>
                  <dd className="min-w-0" data-testid={`profile-founder-${label.toLowerCase()}`}>
                    {/* null is "never answered"; [] is "answered, and none". */}
                    {value == null ? <Unrecorded />
                      : value.length === 0 ? <Unrecorded>None recorded</Unrecorded>
                      : value.join(', ')}
                  </dd>
                </div>
              ))}
              {[
                ['Based in', state.profile?.country],
                ['Time zone', state.profile?.timezone],
                ['Availability', state.profile?.availability_note],
              ].map(([label, value]) => (
                <div key={label} className="flex gap-2">
                  <dt className="w-20 shrink-0 text-axal-muted">{label}</dt>
                  <dd className="min-w-0">{value || <Unrecorded />}</dd>
                </div>
              ))}
            </dl>
            <p className="mt-4 text-[11px] leading-relaxed text-axal-muted">
              This preview reads the published profile, not the form or the draft. What you see here is what a founder
              would see now.
            </p>
          </Card>
        </div>
      </div>
      {dialog === 'publish' && saved ? (
        <PublishConfirm title={publishTitle(toPublish.length)} rows={publishRows(published, saved.profile)} busy={busy === 'publish'}
          onCancel={() => closeDialog(publishRef)} onPublish={publish} />
      ) : null}
      {dialog === 'discard' && saved ? (
        <DiscardConfirm text={discardText(toPublish)} busy={busy === 'discard'}
          onCancel={() => closeDialog(discardRef)} onDiscard={discard} />
      ) : null}
      {toast ? (
        <DraftToast text={toast?.text} onDone={() => setToast(null)}
          link={toast?.link ? <Link to={toast?.link} className="ml-2 underline">View as founder ↗</Link> : null} />
      ) : null}
    </ZoneBody>
    </>
  );
}
