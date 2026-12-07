// D5585 part 28 (#5585, #8608): the reviewer page's model — "Releases to review", board WG-27 and WG-27B of the
// "WorkGraph Release Administration and Review" canvas (D5580-p7). Pure rules over what the reviewer routes answer, so the
// page and its test read the same ones. No sample content: every value is the Worker's.

/** The reviewer page of one company, and of one release on it. */
export const reviewPath = (uid) => `/account/portfolio/${encodeURIComponent(uid)}/releases`;

/**
 * The scope to read in for a company uid, from `GET /mine`: the company's entries (one per release tenant, nearly always
 * one). `null` while the company is not among the reader's companies with release records.
 */
export function scopesForUid(mine, uid) {
  const list = (mine?.companies || []).filter((c) => c.companyUid === uid);
  return list.length ? list : null;
}
/** Everything waiting for the reader across their companies: what the Inbox counts. */
export const waitingCount = (companies) => (Array.isArray(companies) ? companies : []).reduce((n, c) => n + (c.revoked ? 0 : (c.pending || 0) + (c.renderPending || 0)), 0);

/**
 * What each policy profile's approval must carry, and who approves it: the store's `POLICY_PROFILES` (`needs`,
 * `authorities`), mirrored so the sheet can ask for the right references before sending. The Worker still decides.
 */
export const PROFILE_RULES = Object.freeze({
  code: { authorities: ['maintainer'], needs: { citations: false, rights: false, disclosure: false } },
  marketing: { authorities: ['brand_owner', 'marketing_lead'], needs: { citations: false, rights: true, disclosure: true } },
  investor_pitch: { authorities: ['founder', 'partner'], needs: { citations: true, rights: false, disclosure: true } },
  contract: { authorities: ['counsel', 'authorized_signatory'], needs: { citations: false, rights: false, disclosure: false } },
  protected_data: { authorities: ['security_officer'], needs: { citations: false, rights: false, disclosure: false } },
});
const NO_NEEDS = { citations: false, rights: false, disclosure: false };
export const needsOf = (profile) => PROFILE_RULES[profile]?.needs || NO_NEEDS;
/** The authorities the reader holds that approve a profile. */
export const authoritiesFor = (profile, held) => (PROFILE_RULES[profile]?.authorities || []).filter((a) => (held || []).includes(a));

/** The decisions a reviewer may record (`approve`, `reject`, `request_changes`, `withdraw`), in words. */
export const DECISIONS = Object.freeze([
  ['approve', 'Approve'], ['reject', 'Reject'], ['request_changes', 'Request changes'], ['withdraw', 'Withdraw'],
]);
export const decisionLabel = (k) => (DECISIONS.find(([v]) => v === k) || [k, String(k || '').replace(/_/g, ' ')])[1];

/** The reader's own live decision on one profile, from the release read's `mine`, or null. */
export const myDecisionOn = (mine, profile) => (mine?.decisions || []).find((d) => d.profile === profile) || null;

/**
 * Which decisions are open for a profile, each with why not: an author cannot approve their own release, and only a
 * live decision of the reader's own can be withdrawn.
 */
export function decisionChoices(mine, profile) {
  const own = myDecisionOn(mine, profile);
  return DECISIONS.map(([key, label]) => {
    if (key === 'approve' && mine?.author) return { key, label, open: false, why: 'You cut this release: an author cannot approve their own.' };
    if (key === 'withdraw' && !own) return { key, label, open: false, why: 'Withdraw takes back your own live decision; you have none on this profile.' };
    return { key, label, open: true, why: '' };
  });
}

/** Citations from what was typed: revision ids separated by commas, spaces or new lines, each kept once. */
export const parseCitations = (raw) => [...new Set(String(raw ?? '').split(/[\s,]+/).map((s) => s.trim()).filter(Boolean))];

/** The store's reference rule (`refOk`): 1 to 200 characters. */
const refOk = (r) => typeof r === 'string' && r.length >= 1 && r.length <= 200;
/**
 * The problem with a decision before it is sent, or null: a profile, an authority the reader holds for it, a decision
 * that is open, and, for an approval, the references the profile needs (at most 32 citations of at most 80 characters).
 */
export function decideProblem(form, mine) {
  const { profile, authority, decision, disclosureRef = '', rightsRef = '', approvalRef = '' } = form || {};
  // The citations as typed (text) or already split (a list).
  const citations = Array.isArray(form?.citations) ? form.citations : parseCitations(form?.citations);
  if (!profile) return 'Choose the profile you are deciding.';
  if (!authority || !authoritiesFor(profile, mine?.authorities).includes(authority)) return 'Choose an authority you hold that approves this profile.';
  const choice = decisionChoices(mine, profile).find((c) => c.key === decision);
  if (!choice) return 'Choose a decision.';
  if (!choice.open) return choice.why;
  if (approvalRef && !refOk(approvalRef)) return 'An approval reference is at most 200 characters.';
  if (decision === 'approve') {
    const needs = needsOf(profile);
    if (needs.citations && !citations.length) return 'This profile’s approval cites the evidence it relied on: add at least one revision id.';
    if (needs.rights && !rightsRef) return 'This profile’s approval names its rights reference.';
    if (needs.disclosure && !disclosureRef) return 'This profile’s approval names its disclosure reference.';
  }
  if (citations.length > 32) return 'At most 32 citations.';
  if (citations.some((c) => c.length > 80)) return 'A citation is a revision id of at most 80 characters.';
  for (const r of [disclosureRef, rightsRef]) if (r && !refOk(r)) return 'A reference is at most 200 characters.';
  return null;
}
