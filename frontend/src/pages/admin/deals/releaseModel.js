// D5460-p2 (#5460, ADP-05) — the reviewed release in the preparation editor: which revision each step names, which
// actions this admin may take and why one is not available, and the words for review, release and delivery states.
// The Worker (D5458-p3, dealReleaseStore.ts) decides every action; these rules only explain ahead of time what it
// will refuse, and never stand in for it. A refusal the server sends is shown in the server's own sentence.
import { isSuperAdminUser } from '../../../lib/shellRole.js';

export const REVIEW_ACTIONS = {
  submit: 'Submitted for review',
  approve: 'Approved',
  request_changes: 'Requested changes',
  reopen: 'Reopened for editing',
};

export const RELEASE_STATES = {
  published: 'Live',
  superseded: 'Replaced by a later release',
  withdrawn: 'Withdrawn',
  archived: 'Archived',
};

export const DELIVERY_STATES = {
  queued: 'Not sent yet',
  accepted: 'Accepted by the provider',
  failed: 'Failed',
  unknown: 'Outcome unknown',
  skipped: 'Skipped',
};

export const RELEASE_AUDIENCE_TEXT = {
  invited: 'Invited investors',
  invited_nda: 'Invited investors with an NDA in force',
  marketplace_teaser: 'Marketplace teaser',
};

/** The four simulated readers the server previews as (D5458-p3 `SYNTHETIC_READER`). No real investor is read. */
export const PREVIEW_AUDIENCES = [
  ['nda_authorised', 'Invited · NDA in force'],
  ['invited_without_nda', 'Invited · no NDA yet'],
  ['eligible_teaser', 'Eligible for the teaser'],
  ['not_eligible', 'Not in the audience'],
];

/**
 * The revisions the release steps name, from the first page of the revision list (newest first). A pointer the page
 * does not carry is `undefined`, which the screen reports as unavailable rather than guessing.
 */
export function releasePointers(items) {
  const list = Array.isArray(items) ? items : [];
  const find = (flag) => list.find((revision) => revision?.[flag] === true);
  return { working: find('working'), submitted: find('submitted'), approved: find('approved'), released: find('released') };
}

/**
 * D5460-p3: whether the saved audience is an invited one that names nobody. The server saves, submits and approves such
 * a revision, and refuses it only at publication (`recipients_missing`), so Submit says it first. No audience, or a
 * teaser, is not this case: the server answers those itself.
 */
export function invitedWithoutRecipients(manifest) {
  const audience = manifest?.audience;
  return (audience === 'invited' || audience === 'invited_nda')
    && !(Array.isArray(manifest.recipients) && manifest.recipients.length > 0);
}

const wrote = (actor, revision) => revision != null && Number(revision.created_by_user_id) === Number(actor?.id);

/**
 * The actions open to this admin on this preparation, each `{ key, label, enabled, reason }`. An action the state
 * does not offer is left out; one the state offers but this admin may not take is listed disabled with the reason,
 * so the owner's policy (a different admin approves; a Super Admin who did not write the revision publishes; only a
 * Super Admin withdraws or archives) is said before the click, not discovered after it.
 */
export function releaseActions({ detail, pointers, actor, dirty, liveRelease }) {
  const caps = new Set(detail?.capabilities || []);
  const state = detail?.preparation?.preparation_state;
  const published = detail?.preparation?.publication_state === 'published';
  const superAdmin = isSuperAdminUser(actor);
  const out = [];
  const no = (reason) => ({ enabled: false, reason });
  const yes = { enabled: true, reason: null };

  if ((state === 'draft' || state === 'changes_requested') && caps.has('submit')) {
    const n = detail.revision_no;
    out.push({ key: 'submit', label: n == null ? 'Submit for review' : `Submit revision ${n} for review`,
      ...(dirty ? no('Save your changes first. Only a saved revision can be reviewed.')
        : n == null ? no('Save the draft once before submitting it.')
          : invitedWithoutRecipients(detail.preparation.content?.audience_manifest)
            ? no('Name at least one invited investor in Audience first. An invited release with no one named cannot be published.')
            : yes) });
  }
  if (state === 'in_review' && caps.has('review')) {
    const rev = pointers.submitted;
    const n = rev?.revision_no;
    const missing = rev == null ? no('The revision under review could not be identified. Reload the page.') : null;
    out.push({ key: 'approve', label: n == null ? 'Approve' : `Approve revision ${n}`,
      ...(missing || (wrote(actor, rev) ? no(`You wrote revision ${n}. Another admin must approve it.`) : yes)) });
    out.push({ key: 'request_changes', label: 'Request changes…', ...(missing || yes) });
  }
  if ((state === 'in_review' || state === 'approved') && caps.has('edit')) {
    out.push({ key: 'reopen', label: 'Reopen for editing…',
      ...(pointers.submitted == null ? no('The submitted revision could not be identified. Reload the page.') : yes) });
  }
  if (state === 'approved' && caps.has('publish')) {
    const rev = pointers.approved;
    const n = rev?.revision_no;
    out.push({ key: 'publish', label: n == null ? 'Publish…' : `Publish revision ${n}…`,
      ...(rev == null ? no('The approved revision could not be identified. Reload the page.')
        : !superAdmin ? no('Only a Super Admin can publish.')
          : wrote(actor, rev) ? no(`You wrote revision ${n}. A second Super Admin must publish it.`) : yes) });
  }
  if (published && caps.has('withdraw')) {
    const reason = !superAdmin ? no('Only a Super Admin can withdraw or archive a release.')
      : liveRelease == null ? no('The live release could not be read. Reload the page.') : null;
    out.push({ key: 'withdraw', label: 'Withdraw…', ...(reason || yes) });
    out.push({ key: 'archive', label: 'Archive…', ...(reason || yes) });
  }
  return out;
}

/** An answer that does not say what happened: resend the SAME operation key to find out. */
export function outcomeUnknown(error) {
  return !error?.status || error.status === 408 || error.status >= 500
    || ['action_outcome_unknown', 'action_not_committed'].includes(error.code);
}

/** The sentence for a refused or ambiguous release action. The server writes refusals for the person reading. */
export function releaseFailureText(error) {
  if (outcomeUnknown(error)) return 'We could not confirm whether this took effect. Check the outcome: it resends the same request, so nothing happens twice.';
  if (error?.status === 423) return 'Writes are suspended for your session. Nothing was changed.';
  return error?.message || 'The request was refused. Nothing was changed.';
}

/** Deliveries by state, for the notice summary: a count per state the server recorded, never a guessed total. */
export function deliveryCounts(deliveries) {
  const out = {};
  for (const row of Array.isArray(deliveries) ? deliveries : []) out[row.state] = (out[row.state] || 0) + 1;
  return out;
}
