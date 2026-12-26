/**
 * D10646 part 2 (#10646) — a perk's dated provider terms, and whether one venture meets them.
 *
 * WHICH LISTINGS THE TERMS GOVERN. A listing with a verified version is governed by it: once that version is past
 * `valid_until` the offer leaves the catalogue and cannot be claimed, approved or featured until a newer version is
 * verified. A listing with no version works as it did before (the owner has not said what happens to those: #10646
 * question 4), so this change hides nothing that is live today. A listing with only drafts stays claimable if it is
 * live, but cannot be newly approved or featured: somebody has started on its terms and nobody has verified them.
 *
 * THREE ANSWERS, NEVER TWO. Each eligibility item is `met`, `not_met` or `not_recorded`. A fact nobody recorded is
 * never read as a pass or as a failure, and an offer is eligible only when every item is met.
 *
 * WHERE EACH FACT COMES FROM. Region and stage: the profile of the company the venture belongs to. Plan: the caller's
 * own Founder plan. Redeemed before: the perk claims made for this venture. Exclusions: the founder's own
 * confirmation, because the platform cannot know whether a venture holds an account with a provider.
 */
import type { Env } from '../types';
import { STAGES } from './companyProfileFields';
import { REGION_CODES, regionsOf } from './companyProfileVocab';
import { founderPlanTier, type FounderPlanCols } from './licencePlans';

export const TERM_PLANS = ['free', 'growth', 'studio'] as const;
export const MAX_USAGE_DAYS = 3650;
export const MAX_EXCLUSIONS = 20;
export const EXCLUSION_MAX = 300;

export type TermsRow = {
  id: number; uid: string; perk_id: number; version: number;
  regions_json: string | null; plans_json: string | null; stages_json: string | null; exclusions_json: string | null;
  usage_window_days: number | null; cap_cents: number | null; source_url: string | null;
  source_checked_on: string | null; valid_until: string | null;
  status: 'draft' | 'verified' | 'superseded'; revision: number;
  verified_by_user_id: number | null; verified_at: string | null; superseded_at: string | null; created_at: string;
};

/** The terms a version may state, in the order the reviewer's screen lists them, with the word each one goes by. */
export const TERM_FIELDS = [
  ['regions', 'Region'], ['plans', 'Plan'], ['stages', 'Eligibility'], ['usage_window_days', 'Usage window'],
  ['source_url', 'Source'], ['source_checked_on', 'Source check date'], ['cap_cents', 'Cap'],
  ['exclusions', 'Exclusions'], ['valid_until', 'Expiry'],
] as const;
export type TermField = (typeof TERM_FIELDS)[number][0];

const list = (raw: string | null): string[] | null => {
  if (raw === null || raw === undefined) return null;
  try {
    const v = JSON.parse(raw);
    return Array.isArray(v) && v.every((x) => typeof x === 'string') ? v : null;
  } catch { return null; }
};

/** A version as it is served: lists parsed, and null wherever nobody has recorded the term. */
export function publicTerms(t: TermsRow) {
  return {
    uid: t.uid, version: t.version, status: t.status, revision: t.revision,
    regions: list(t.regions_json), plans: list(t.plans_json), stages: list(t.stages_json),
    exclusions: list(t.exclusions_json), usage_window_days: t.usage_window_days, cap_cents: t.cap_cents,
    source_url: t.source_url, source_checked_on: t.source_checked_on, valid_until: t.valid_until,
    verified_at: t.verified_at, superseded_at: t.superseded_at, created_at: t.created_at,
  };
}
export type Terms = ReturnType<typeof publicTerms>;

/** The terms nobody has recorded on this version. An empty exclusions list is an answer; any other empty list is not. */
export function missingTerms(t: Terms): TermField[] {
  return TERM_FIELDS.map(([field]) => field).filter((field) => {
    const v = t[field];
    if (v === null || v === undefined || v === '') return true;
    return Array.isArray(v) && v.length === 0 && field !== 'exclusions';
  });
}

/** "Cap and Expiry are Not recorded." */
export function missingSentence(missing: readonly TermField[]): string {
  const words = TERM_FIELDS.filter(([f]) => missing.includes(f)).map(([, w]) => w);
  const joined = words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}`;
  return `${joined} ${words.length === 1 ? 'is' : 'are'} Not recorded.`;
}

/** A real calendar day written YYYY-MM-DD. */
export function isDay(v: unknown): v is string {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}

export function addDays(day: string, days: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
/** The last day of a claim's usage window. The claim day is its first day, so a window of one day ends on it (PEV-03). */
export const usageEndsOn = (claimDay: string, windowDays: number): string => addDays(claimDay, windowDays - 1);

type Checked = { ok: true; values: Record<string, string | number | null> } | { ok: false; field: TermField; message: string };

/** What a reviewer sent, checked field by field. A term left out or null is stored as Not recorded, never defaulted. */
export function checkTerms(body: any, today: string): Checked {
  const bad = (field: TermField, message: string): Checked => ({ ok: false, field, message });
  const values: Record<string, string | number | null> = {};
  const lists: ReadonlyArray<readonly ['regions' | 'plans' | 'stages', readonly string[], string]> = [
    ['regions', REGION_CODES, 'Choose regions from the list.'],
    ['plans', TERM_PLANS, 'Choose plans from the list: free, growth or studio.'],
    ['stages', STAGES, 'Choose stages from the list.'],
  ];
  for (const [field, allowed, message] of lists) {
    const v = body?.[field] ?? null;
    if (v === null) { values[`${field}_json`] = null; continue; }
    if (!Array.isArray(v) || !v.length || !v.every((x) => typeof x === 'string' && allowed.includes(x))) return bad(field, message);
    values[`${field}_json`] = JSON.stringify(allowed.filter((x) => v.includes(x)));
  }
  const ex = body?.exclusions ?? null;
  if (ex === null) values.exclusions_json = null;
  else {
    if (!Array.isArray(ex) || ex.length > MAX_EXCLUSIONS
      || !ex.every((x) => typeof x === 'string' && x.trim() && x.trim().length <= EXCLUSION_MAX)) {
      return bad('exclusions', `Give each exclusion as text of at most ${EXCLUSION_MAX} characters, or an empty list when there are none.`);
    }
    values.exclusions_json = JSON.stringify([...new Set(ex.map((x: string) => x.trim()))]);
  }
  const days = body?.usage_window_days ?? null;
  if (days !== null && (!Number.isInteger(days) || days < 1 || days > MAX_USAGE_DAYS)) {
    return bad('usage_window_days', `The usage window is a whole number of days from 1 to ${MAX_USAGE_DAYS}.`);
  }
  values.usage_window_days = days;
  const cap = body?.cap_cents ?? null;
  if (cap !== null && (!Number.isSafeInteger(cap) || cap < 0)) return bad('cap_cents', 'The cap is a whole number of cents, zero or more.');
  values.cap_cents = cap;
  const url = body?.source_url ?? null;
  if (url !== null) {
    let parsed: URL | null = null;
    if (typeof url === 'string' && url.length <= 2000) { try { parsed = new URL(url.trim()); } catch { parsed = null; } }
    if (!parsed || parsed.protocol !== 'https:' || parsed.username || parsed.password || !parsed.hostname.includes('.')) {
      return bad('source_url', 'The source is the https:// address of the provider page that states these terms.');
    }
    values.source_url = parsed.toString();
  } else values.source_url = null;
  const checked = body?.source_checked_on ?? null;
  if (checked !== null && (!isDay(checked) || checked > today)) return bad('source_checked_on', 'The source check date is a real day, not later than today.');
  values.source_checked_on = checked;
  const until = body?.valid_until ?? null;
  if (until !== null && !isDay(until)) return bad('valid_until', 'The expiry is a real day, written YYYY-MM-DD.');
  values.valid_until = until;
  return { ok: true, values };
}

export async function verifiedTerms(env: Env, perkId: number): Promise<TermsRow | null> {
  return env.DB.prepare("SELECT * FROM perk_terms_versions WHERE perk_id = ? AND status = 'verified'")
    .bind(perkId).first<TermsRow>();
}

export type PromotionBlock = { code: 'terms_incomplete' | 'terms_unverified' | 'terms_expired'; message: string };

/** Why this listing may not be put live or featured, or null. A listing with no terms at all is not blocked. */
export async function promotionBlock(env: Env, perkId: number, today: string): Promise<PromotionBlock | null> {
  const verified = await verifiedTerms(env, perkId);
  if (verified) {
    return String(verified.valid_until ?? '') >= today ? null
      : { code: 'terms_expired', message: `The verified terms of this offer ended on ${verified.valid_until}. Verify a newer version first. Nothing was changed.` };
  }
  const draft = await env.DB.prepare('SELECT * FROM perk_terms_versions WHERE perk_id = ? ORDER BY version DESC LIMIT 1')
    .bind(perkId).first<TermsRow>();
  if (!draft) return null;
  const missing = missingTerms(publicTerms(draft));
  return missing.length
    ? { code: 'terms_incomplete', message: `${missingSentence(missing)} Record and verify the terms first. Nothing was changed.` }
    : { code: 'terms_unverified', message: 'The terms of this offer are recorded but not verified. Verify them first. Nothing was changed.' };
}

export type ItemResult = 'met' | 'not_met' | 'not_recorded';
export type EligibilityItem = { key: string; result: ItemResult; terms: unknown; venture: unknown; source: string; note: string | null };

export type VentureFacts = {
  company: { stage: string | null; region_codes: string | null; international_presence: string | null } | null;
  /** A claim of this perk made for this venture by anyone in it. */
  claimed: boolean;
};

export async function ventureFacts(env: Env, perkId: number, project: { id: number; company_id: number | null }): Promise<VentureFacts> {
  const company = project.company_id == null ? null : await env.DB.prepare(
    'SELECT stage, region_codes, international_presence FROM company_profiles WHERE id = ?',
  ).bind(project.company_id).first<VentureFacts['company']>();
  const prior = await env.DB.prepare(
    "SELECT 1 AS x FROM perk_claims WHERE perk_id = ? AND project_id = ? AND status <> 'revoked' LIMIT 1",
  ).bind(perkId, project.id).first<{ x: number }>();
  return { company: company ?? null, claimed: !!prior };
}

/**
 * Region. The profile holds the regions a company works in, not one home region. All inside the terms is met; none
 * inside is not met; some inside and some outside does not say which one counts, so it is not recorded.
 */
function regionItem(allowed: string[], company: VentureFacts['company']): EligibilityItem {
  const have = company ? regionsOf(company) : { codes: [] as string[], unmapped: [] as string[] };
  const base = { key: 'region', terms: allowed, venture: have.codes.length ? have.codes : null, source: 'company_profile' };
  if (allowed.includes('global')) return { ...base, result: 'met', note: null };
  if (!have.codes.length) return { ...base, result: 'not_recorded', note: 'No region is recorded on the company profile.' };
  const inside = have.codes.filter((c) => allowed.includes(c)).length;
  const outside = have.codes.length - inside + have.unmapped.length;
  if (inside && !outside) return { ...base, result: 'met', note: null };
  if (!inside && !have.unmapped.length && !have.codes.includes('global')) return { ...base, result: 'not_met', note: null };
  return { ...base, result: 'not_recorded', note: 'The company profile lists regions these terms do not cover, and does not say which one counts.' };
}

export function eligibilityItems(
  terms: Terms, facts: VentureFacts, user: FounderPlanCols, exclusionsConfirmed: boolean | null,
): EligibilityItem[] {
  const stage = facts.company?.stage && (STAGES as readonly string[]).includes(facts.company.stage) ? facts.company.stage : null;
  const plan = user.subscription_tier ? founderPlanTier(user) : null;
  const held = (allowed: string[], have: string | null): ItemResult => (have === null ? 'not_recorded' : allowed.includes(have) ? 'met' : 'not_met');
  const exclusions = terms.exclusions ?? [];
  return [
    regionItem(terms.regions ?? [], facts.company),
    { key: 'plan', terms: terms.plans, venture: plan, source: 'subscription', result: held(terms.plans ?? [], plan),
      note: plan === null ? 'No plan is recorded on this account.' : null },
    { key: 'stage', terms: terms.stages, venture: stage, source: 'company_profile', result: held(terms.stages ?? [], stage),
      note: stage === null ? 'No stage is recorded on the company profile.' : null },
    { key: 'redeemed_before', terms: 'once_per_venture', venture: facts.claimed, source: 'perk_claims',
      result: facts.claimed ? 'not_met' : 'met', note: null },
    { key: 'usage_window', terms: terms.usage_window_days, venture: null, source: 'terms', result: 'met', note: 'Starts on the day of the claim.' },
    { key: 'exclusions', terms: exclusions, venture: exclusions.length ? exclusionsConfirmed : null, source: exclusions.length ? 'founder_confirmation' : 'terms',
      result: !exclusions.length || exclusionsConfirmed === true ? 'met' : exclusionsConfirmed === false ? 'not_met' : 'not_recorded',
      note: exclusions.length && exclusionsConfirmed === null ? 'Confirm that none of these applies to the venture.' : null },
  ];
}

/** The first item that is not met, then the first one not recorded, or null when every item is met. */
export function blockingItem(items: readonly EligibilityItem[]): EligibilityItem | null {
  return items.find((i) => i.result === 'not_met') ?? items.find((i) => i.result === 'not_recorded') ?? null;
}

/** What the terms let the venture use: the lower of the stated value and the cap. Null until it is eligible. */
export function eligibleCents(terms: Terms, nominalCents: number | null, eligible: boolean): number | null {
  if (!eligible || terms.cap_cents === null) return null;
  return nominalCents === null ? terms.cap_cents : Math.min(nominalCents, terms.cap_cents);
}

const ITEM_SENTENCE: Record<string, readonly [string, string]> = {
  region: ['These terms do not cover the region on the company profile.', 'The region these terms need is Not recorded on the company profile.'],
  plan: ['These terms do not include your plan.', 'Your plan is Not recorded, so these terms cannot be checked.'],
  stage: ['These terms do not cover the stage on the company profile.', 'The stage these terms need is Not recorded on the company profile.'],
  redeemed_before: ['This venture has already claimed this offer. It is given once per venture.', ''],
  exclusions: ['An exclusion in these terms applies to this venture.', 'Confirm that none of the exclusions in these terms applies to this venture.'],
};

/** The refusal for a blocked claim, naming the item. */
export function eligibilityRefusal(item: EligibilityItem): { code: string; message: string } {
  const [notMet, notRecorded] = ITEM_SENTENCE[item.key];
  if (item.result === 'not_recorded') return { code: 'eligibility_not_recorded', message: notRecorded };
  return { code: item.key === 'redeemed_before' ? 'already_redeemed' : 'not_eligible', message: notMet };
}

