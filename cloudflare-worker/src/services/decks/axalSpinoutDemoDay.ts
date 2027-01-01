import { readableRoomFiles } from '../raiseEvidence';
import { deckNdaRequired } from '../dataRoomNda';
/**
 * axalSpinoutDemoDay.ts — Task #15
 *
 * Builds the Axal 28-day Spin-Out Lab "Demo Day" deck payload from
 * canonical Lab data. 14 fixed sections in the spec-required order:
 *
 *   cover · problem · validation · market · solution · roadmap ·
 *   brand · venture_readiness · team · mentor_network · cap_table ·
 *   ask · axal_signal · contact
 *
 * Source tables (all read in parallel — `Promise.all`):
 *   - projects                 (name, sector, tagline, vision, problem,
 *                               solution, TAM/SAM/SOM, funding_needed,
 *                               use_of_funds, traction_summary, …)
 *   - users                    (display_name / name, spinout_lab_week,
 *                               spinout_lab_active, spinout_lab_started_at)
 *   - spinout_lab_milestones   (per-user milestone_key + week + completed_at)
 *   - discovery_interviews     (interview count, pains_json,
 *                               hypotheses_json, recent quotes)
 *   - roadmap_okrs             (objectives + key_results bucketed
 *                               Now / Next / Later, quarter)
 *   - score_snapshots          (total, tier, 6 sub-scores + ai_notes —
 *                               filtered to is_sandbox = 0)
 *   - financial_models         (inputs_json → runway/burn/use-of-funds)
 *   - cap_table_holders        (founders + investors with ownership %;
 *                               `kind` lazy-added by ensureSpinoutDeckSchema)
 *   - advisor_answers          (free-text colour for thesis / mentors /
 *                               team — question_id + raw_value)
 *
 * Honesty: when a row is absent the field is left as the literal '—'
 * placeholder so the adapter renders a visible <Nudge> cue. No
 * fabricated runway, use-of-funds split, quotes, or names — ever.
 *
 * Output shape mirrors `SpinoutDemoDayData` in the frontend adapter.
 * The route handler JSON-encodes each top-level section as a single
 * paragraph field keyed `axal_spinout_section_<name>`, which flows
 * through sanitizeSlides → buildTemplateData unchanged.
 */
import type { Env } from '../../types';
import { ensureDiscoveryValidationRatingColumns } from '../discoveryInterviewSchema';
import { computePainThemes } from '../painGroups';
import { ensureLandingPageBrandKitColumns } from '../landingPageSchema';
import { NETWORK_KIND_DEFAULT, SKILL_CATALOG, displayNetworkKind } from '../networkProfilesSchema';
import { computeRadar, type RadarResult } from '../radar';
import { RADAR_AXES, ensureSkillsTaxonomySchema } from '../skillsTaxonomySchema';
import { ensureSkillProfileSchema } from '../skillProfileSchema';
import { parseUseOfFundsValue } from '../../util/useOfFunds';
import { simulate, type Inputs, type SimulateResult } from '../captable';
import { readCapTable } from '../capTableToday';
import { ensureCapTableVariantColumn } from '../captableSchema';
import { ensureCompetitorSchema } from '../competitorSchema';
import { bindingKey, runSchemaGroups } from '../../util/schemaBootstrap';
import { deckMentorNames, deckProfiles } from './deckRoster';

/**
 * Task #1 — Load admin-managed mentor/partner network profiles.
 *
 * Returns the active roster ordered by display_order so the deck's
 * `mentor_network` section reflects the real Axal network instead of
 * synthesising rows from advisor_answers. What a slide draws of it is the
 * Team & Network advisor block (spinoutDeckData.ts), capped by the two
 * constants in `deckRoster.ts`.
 *
 * D225 — a failed read used to fall back to an empty array, so an
 * unreadable `network_profiles` table drew the same "no advisors" state as
 * a genuinely empty roster, on a deck founders show investors. It now
 * answers `{ rows, available, reason }` (the `supportQueues.ts`
 * `{ available, reason }` shape) so the caller can say the roster could
 * not be read instead of drawing it as empty. This is a READ path: it no
 * longer bootstraps the table (`ensureNetworkProfilesSchema` runs only on
 * the admin write routes, `admin_network_profiles.ts`), so "no such table"
 * is read the same as any other unreadable store rather than silently
 * created.
 *
 * `id` breaks the tie two rows with one display_order and one name would
 * otherwise leave to the engine, so the order HQ's Content page marks is the
 * order the deck reads (D214).
 *
 * Shape matches the `NetworkProfile[]` contract consumed by the deck
 * adapter (frontend/src/decks/templates/axal_spinout_demoday_app.tsx).
 */
export type NetworkProfileRow = {
  name: string;
  role: string;
  bio: string;
  company: string;
  skills: string[];
  photo_url: string | null;
  linkedin_url: string | null;
  kind: string;
};

export type NetworkProfilesResult = {
  rows: NetworkProfileRow[];
  available: boolean;
  reason?: string;
};

/** Why the roster could not be read, in words a founder or admin can act on. */
function networkProfilesUnreadableReason(err: unknown): string {
  const msg = String((err as Error)?.message || err || '');
  if (/no such table/i.test(msg)) {
    return 'The network profiles table has not been created on this database yet.';
  }
  return 'The network profiles table could not be read.';
}

export async function loadNetworkProfiles(env: Env): Promise<NetworkProfilesResult> {
  try {
    const rows = (await env.DB.prepare(
      `SELECT id, name, kind, role, company, bio, linkedin_url, photo_r2_key, skills_json
         FROM network_profiles
        WHERE is_active = 1
        ORDER BY display_order ASC, name ASC, id ASC`,
    ).all<any>()).results || [];
    return {
      available: true,
      rows: rows.map((r) => {
        let skills: string[] = [];
        try { const arr = JSON.parse(r.skills_json || '[]'); if (Array.isArray(arr)) skills = arr.map(String); }
        catch { /* noop */ }
        return {
          name: String(r.name || ''),
          role: String(r.role || ''),
          bio: String(r.bio || ''),
          company: String(r.company || ''),
          skills,
          photo_url: r.photo_r2_key ? `/api/public/network/${r.id}/photo` : null,
          linkedin_url: r.linkedin_url || null,
          kind: String(r.kind || NETWORK_KIND_DEFAULT),
        };
      }),
    };
  } catch (err) {
    console.warn('[axalSpinoutDemoDay] loadNetworkProfiles failed', err);
    return { rows: [], available: false, reason: networkProfilesUnreadableReason(err) };
  }
}

const DASH = '—';

const orDash = (v: unknown): string => {
  const s = (v == null ? '' : String(v)).trim();
  return s ? s : DASH;
};

const fmtMoney = (n: unknown): string => {
  const v = Number(n);
  if (!isFinite(v) || v <= 0) return DASH;
  if (v >= 1_000_000_000) return `$${(v / 1_000_000_000).toFixed(1)}B`;
  if (v >= 1_000_000) return `$${(v / 1_000_000).toFixed(1)}M`;
  if (v >= 1_000) return `$${(v / 1_000).toFixed(0)}K`;
  return `$${Math.round(v).toLocaleString()}`;
};

const fmtMonths = (n: unknown): string => {
  const v = Number(n);
  if (!isFinite(v) || v <= 0) return DASH;
  return `${Math.round(v)} months`;
};

/**
 * Lazy bootstrap for any spec-listed columns that may not exist yet.
 * Same self-healing pattern as ensureTelegramSchema / ensureXSchema.
 *
 * Today only `cap_table_holders.kind` is plausibly missing (the spec
 * calls for it but the original migration 020 didn't include it). All
 * other columns the deck consumes — score_snapshots.is_sandbox + the 6
 * sub-scores + ai_notes, financial_models.inputs_json, roadmap_okrs
 * kanban_status + quarter, discovery_interviews pains_json +
 * hypotheses_json, spinout_lab_milestones milestone_key + week +
 * completed_at, advisor_answers question_id + raw_value — already
 * exist in their original CREATE TABLE statements.
 *
 * `runSchemaBootstrap` reads the columns first and skips the ALTER when it
 * is there; a failure is logged and tried again on the next build.
 */
const SCHEMA_READY = new WeakMap<object, boolean>();
export async function ensureSpinoutDeckSchema(env: Env): Promise<void> {
  if (SCHEMA_READY.get(bindingKey(env))) return;
  const ok = await runSchemaGroups(env, 'spinoutDeck', [['ALTER TABLE cap_table_holders ADD COLUMN kind TEXT']]);
  if (ok) SCHEMA_READY.set(bindingKey(env), true);
}

// Mirrors services/spinoutLabCatalog.ts MILESTONES. Duplicated here so
// the deck module stays self-contained; unknown keys still degrade
// gracefully (rendered as key.replace(/_/g,' ')).
const WEEK_CATALOG: Array<{
  week: number; title: string; caption: string;
  keys: Array<{ key: string; label: string }>;
}> = [
  { week: 1, title: 'Discovery', caption: 'Talk to 8+ people. Tag pains. Form hypotheses.', keys: [
    { key: 'interview_5_logged', label: '5 interviews logged' },
    { key: 'pains_clustered', label: 'Pains clustered' },
    { key: 'hypothesis_drafted', label: 'Hypothesis drafted' },
  ] },
  { week: 2, title: 'Shape', caption: 'OKRs. Roadmap. First scoring pass.', keys: [
    { key: 'okrs_drafted', label: 'OKRs drafted' },
    { key: 'roadmap_outlined', label: 'Roadmap outlined' },
    { key: 'score_baseline', label: 'Baseline score' },
  ] },
  { week: 3, title: 'Validate', caption: 'Sharpen the model. Stress-test the cap table.', keys: [
    { key: 'financial_model_v1', label: 'Financial model v1' },
    { key: 'captable_seed', label: 'Cap table seeded' },
    { key: 'score_v2', label: 'Score v2' },
  ] },
  { week: 4, title: 'Stand up', caption: 'Incorporate, brand, ship the deck.', keys: [
    { key: 'brand_kit', label: 'Brand kit' },
    { key: 'pitch_deck_v1', label: 'Pitch deck v1' },
    { key: 'incorporation_completed', label: 'Incorporated' },
  ] },
];

/**
 * Task #17 — founding-team coverage radar shape, mirrored in the adapter.
 * `value`/`ideal` are 0..1 fractions so the SVG radar plots them directly.
 */
export type TeamRadarAxis = {
  slug: string;
  label: string;
  value: number;   // 0..1 — team "best-of" coverage on this axis
  gap: boolean;    // true when coverage falls below the gap threshold
};
export type TeamRadarGap = {
  slug: string;
  label: string;
  roles: string[]; // up to 2 suggested roles to hire for this gap axis
};
export type TeamRadar = {
  axes: TeamRadarAxis[];
  ideal: number;       // 0..1 — dashed reference polygon (constant per axis)
  has_data: boolean;
  gaps: TeamRadarGap[];
  member_count: number;
};

/**
 * Task #17 — static axis-slug → suggested hiring roles map. Used to label
 * gap-axis chips on the deck radar. Keyed by the canonical RADAR_AXES slugs;
 * the top 2 are surfaced. Richer suggestions (co-founder complement scoring)
 * can replace this later without changing the deck contract.
 */
const GAP_AXIS_ROLES: Record<string, string[]> = {
  product:          ['Head of Product', 'Senior PM'],
  engineering:      ['Founding Engineer', 'CTO'],
  design:           ['Lead Product Designer', 'Design Engineer'],
  gtm_sales:        ['Head of Sales', 'GTM Lead'],
  marketing_brand:  ['Head of Marketing', 'Growth Lead'],
  finance_ops:      ['Head of Finance', 'Ops Lead'],
  legal_compliance: ['General Counsel', 'Compliance Lead'],
  capital_network:  ['Head of Fundraising', 'Talent Lead'],
};

// Dashed "ideal coverage" reference: a constant target per axis (0–100).
const IDEAL_COVERAGE = 70;
// Coverage below this (0–100) flags an axis as a hiring gap. Mirrors the
// radar service's own gap_axes threshold so deck + profile views agree.
const GAP_THRESHOLD = 60;

/**
 * Map a RadarResult (single-user or team) into the deck's TeamRadar shape.
 * For teams (≥2 members) we plot per-axis `coverage` (best-of member); for a
 * solo founder we plot their own axis `score`. Gap axes get role chips.
 */
function buildTeamRadar(radar: RadarResult, memberCount: number): TeamRadar {
  const isTeam = Array.isArray(radar.team) && radar.team.length > 0;
  const gapSet = new Set(radar.gap_axes || []);
  const axes: TeamRadarAxis[] = RADAR_AXES.map((ax) => {
    let cov = 0;
    if (isTeam) {
      const t = radar.team!.find((x) => x.slug === ax.slug);
      cov = t ? t.coverage : 0;
    } else {
      const a = radar.axes.find((x) => x.slug === ax.slug);
      cov = a ? a.score : 0;
    }
    const gap = isTeam ? gapSet.has(ax.slug) : cov < GAP_THRESHOLD;
    return { slug: ax.slug, label: ax.label, value: Math.round(cov) / 100, gap };
  });
  const gaps: TeamRadarGap[] = axes
    .filter((a) => a.gap)
    .map((a) => ({ slug: a.slug, label: a.label, roles: (GAP_AXIS_ROLES[a.slug] || []).slice(0, 2) }));
  return {
    axes,
    ideal: IDEAL_COVERAGE / 100,
    has_data: radar.has_data,
    gaps,
    member_count: memberCount,
  };
}

/** Public output shape — mirrors SpinoutDemoDayData in the adapter. */
export type SpinoutDemoDayData = {
  meta: {
    project_name: string; sector: string;
    founder_name: string; contact_email: string;
    presented_on: string;
    week: number; days_remaining: number; lab_active: boolean;
    /**
     * D663 — in the Lab now or once (a start date on record). Only a member
     * has a programme day; see `programmeHolds` in spinoutDeckData.ts.
     */
    lab_member?: boolean;
    is_sample: boolean;
  };
  cover: {
    eyebrow: string; headline: string; sub: string; location: string;
    // Last-30-days activity log for the Cover ActivityLog30Day primitive.
    // Each entry is one day; `count` is the total (for height scaling) and
    // `modules` carries the per-module breakdown (milestone / interview /
    // advisor) so the strip can colour each source distinctly.
    activity_log: Array<{ date: string; count: number; modules: Record<string, number> }>;
  };
  // Task #4 — founder's saved Brand Builder kit, used by the deck to render
  // a "My brand kit" look (palette + typography). `present` is false when
  // the founder has no landing_pages row, in which case the deck falls back
  // to the editorial preset.
  brand_kit: { present: boolean; bg: string; accent: string; ink: string; fonts: string };
  problem: {
    eyebrow: string; headline: string; body: string; signals: string[];
    // Task #14 — clustered pain themes for ThemeFrequencyBars.
    pain_themes: Array<{ theme: string; mentions: number }>;
  };
  validation: {
    eyebrow: string; headline: string; body: string;
    metrics: Array<{ label: string; value: string; sub?: string }>;
    quotes: Array<{ name: string; role: string; takeaway: string }>;
    // Task #14 — 0–5 distribution of founder validation_rating values
    // for RatingDistribution. Plus the canonical question and any
    // revenue-proof badge (e.g. "First LOI signed").
    question: string;
    ratings: number[];
    // Task #2 — structured revenue proof. `status` always set so the
    // RevenueProofCard on the Validation slide always has something to
    // render (incl. graceful pre-revenue state). Numeric fields are
    // null when the founder hasn't logged them yet. The legacy
    // {amount,label,signed} pill fields are kept optional for back-compat
    // with older deck versions that still read them.
    revenue_proof: {
      status: 'paid' | 'pilot_paid' | 'pilot_signed' | 'pre_revenue';
      total_revenue: number | null;
      mrr: number | null;
      paying_customers: number | null;
      first_payment_date: string | null;
      amount?: string;
      label?: string;
      signed?: boolean;
    };
  };
  market: {
    eyebrow: string; headline: string;
    tam: string; sam: string; som: string;
    why_now: string[];
  };
  solution: {
    eyebrow: string; headline: string; body: string;
    capabilities: string[];
  };
  roadmap: {
    eyebrow: string; headline: string;
    quarter: string;
    now: string[]; next: string[]; later: string[];
  };
  // The Brand SLIDE was dropped; what survives of this block feeds other
  // slides — `tagline` is the thesis fallback on the rendered deck and the
  // three flags drive the cap-table readiness checklist. Its old eyebrow /
  // headline / vision were rebuilt on every deck load and read by nothing.
  brand: {
    tagline: string;
    brand_kit_ready: boolean;
    pitch_deck_ready: boolean;
    incorporated: boolean;
  };
  venture_readiness: {
    eyebrow: string; headline: string;
    total_score: string; tier: string;
    is_sandbox: boolean;
    breakdown: Array<{ label: string; value: string }>;
    ai_notes: string;
  };
  team: {
    eyebrow: string; headline: string;
    founders: Array<{ name: string; role: string; bio?: string; company?: string }>;
    team_intro: string;
  };
  mentor_network: {
    eyebrow: string; headline: string;
    body: string;
    mentors: string[];
    network_signals: string[];
    // Task #14 — typed profile cards for the new Mentors slide layout.
    // Task #1 — `company` carries the admin-managed affiliation.
    profiles: Array<{ name: string; role: string; bio: string; skills: string[]; company?: string; photo_url?: string | null }>;
    // Task #14 — aggregated skill coverage for SkillsSpider (label → 0..1).
    skill_coverage: Array<{ label: string; value: number }>;
    // Task #14 — counted breakdown of network categories (legal / design /
    // recruiting / …) so the "operating partners on call" panel renders
    // honest counts rather than fixed pills.
    network: Array<{ category: string; count: number }>;
    // Task #17 — real 8-axis founding-team coverage radar (from the live
    // skills taxonomy via computeRadar). Null when the taxonomy/profile
    // tables are unavailable; has_data=false when nobody has rated skills.
    team_radar: TeamRadar | null;
  };
  cap_table: {
    eyebrow: string; headline: string;
    holders: Array<{ name: string; role: string; ownership_pct: string; kind: string }>;
    note: string;
    // Task #28 — ownership segments derived from the project's saved
    // Cap-Table Simulator scenario (fully-diluted ledger). Preferred over the
    // standalone cap_table_holders table for Slide 08's donut. Empty when no
    // simulator scenario exists for the project (falls back to holders).
    sim_segments?: Array<[string, number]>;
    // D1018 (#2855) — where the segments come from: the record (Today) or the
    // saved model (Modelled); null when neither holds any.
    sim_source?: 'record' | 'model' | null;
  };
  ask: {
    eyebrow: string; headline: string;
    raise_amount: string; runway: string;
    use_of_funds: Array<{ label: string; pct: number }>;
    next_milestones: string[];
  };
  axal_signal: {
    eyebrow: string; headline: string;
    body: string;
    lab_weeks: Array<{
      week: number; title: string; caption: string;
      status: 'complete' | 'in_progress' | 'upcoming';
      milestones: Array<{ key: string; label: string; done: boolean }>;
    }>;
  };
  contact: {
    eyebrow: string; headline: string; body: string;
    contact_email: string; signoff: string;
    // Task #14 — "Review the deal" CTA payload (renamed from Contact).
    // `deal_access` carries the deal-room URL / NDA gate / data-room
    // status so the slide can render a single canonical CTA.
    deal_access: {
      deal_room_url: string;
      // D1102 (#2982): the founder's choice, else the room's own gates;
      // null when the room could not be read ("Unreadable", never "Not required").
      nda_required: boolean | null;
      data_room_ready: boolean | null;
      data_room_reason?: string | null;
      cta_label: string;
    };
  };
  // Task #14 — new Slide 6: Product Demo. Carries a single short loop
  // URL + caption. Falls back to a static screenshot when missing.
  product_demo: {
    eyebrow: string; headline: string; body: string;
    loop_url: string; live_url: string; screenshot_url: string; caption: string;
  };
  // Competitive landscape — the project's latest COMPLETED Competitor
  // Analysis (Market Intel). `present` is false when no completed analysis
  // exists for the project, in which case the deck mapper emits template
  // sample rows + a gap. `rows` are the top competitors (by position /
  // relevance); `gaps` / `wedge` come from the generated report's
  // output_json. All fields degrade to empty arrays / '' — never fabricated.
  competitor: {
    present: boolean;
    headline: string;
    rows: Array<{ name: string; category: string; stage: string; gap: string }>;
    gaps: string[];
    wedge: string;
  };
  // Traction — the project's ACTUAL revenue proof (validation.revenue_proof /
  // projects.revenue,mrr). `present` is true only when the project has logged
  // REAL revenue proof (status paid / pilot_paid). We deliberately carry NO
  // monthly series: financial_models.computed_json.months[] is a FORECAST
  // (projectFinancials derives it from units/price/growth/churn), not realized
  // revenue, so charting it as monthly traction would present projections as
  // fact. There is no actual monthly history anywhere in the schema — the deck
  // mapper renders an honest zero-baseline trend and flags the gap.
  traction: {
    present: boolean;
    mrr: number | null;
    total_revenue: number | null;
    paying_customers: number | null;
  };
};

type ProjectRow = {
  id: number; founder_id: number | null;
  name: string | null; sector: string | null; tagline: string | null;
  description: string | null; problem_statement: string | null;
  solution: string | null; why_now: string | null; vision: string | null;
  tam: number | null; sam: number | null; som: number | null;
  funding_needed: number | null; use_of_funds: string | null;
  contact_email: string | null; traction_summary: string | null;
  growth_signals: string | null; gross_margin_pct: number | null;
  // Task #2 — single source of truth for the "Review the deal" CTA on
  // the Spin-Out Demo Day deck. Both columns are nullable on older
  // projects; the deck adapter falls back to the deck-version override
  // (if the founder edited it inline before this column existed) and
  // then to defaults.
  data_room_url: string | null;
  // D1102 (#2982, migration 608): the founder's NDA choice — 1, 0, or NULL
  // when not chosen. The old `data_room_nda_required` column is not read.
  data_room_nda_choice: number | null;
  // Task #2 — structured revenue-proof inputs surfaced on the Validation
  // slide's RevenueProofCard. Editable from the project edit modal.
  // `revenue` (legacy total) is the source for `total_revenue`.
  revenue: number | null;
  mrr: number | null;
  paying_customers: number | null;
  first_payment_date: string | null;
  paid_pilot_status: string | null;
  // Task #31 — Product demo source (slot 6). Editable on the project detail
  // page; the deck reads these as its single source of truth.
  product_demo_video_url: string | null;
  product_demo_live_url: string | null;
  product_demo_caption: string | null;
  product_demo_screenshot_url: string | null;
};
type UserRow = {
  id: number; name: string | null; display_name: string | null; email: string | null;
  spinout_lab_active: number | null; spinout_lab_week: number | null;
  spinout_lab_started_at: string | null;
};
type InterviewRow = {
  interviewee_name: string | null; interviewee_role: string | null;
  notes: string | null; pains_json: string | null; hypotheses_json: string | null;
  featured: number | null;
  // Task #14 — 0–5 founder rating and free-text validation comment.
  validation_rating: number | null;
  validation_comment: string | null;
  interview_date: string | null;
};
type ScoreRow = {
  total_score: number | null; tier: string | null; is_sandbox: number | null;
  market_total: number | null; team_total: number | null;
  product_total: number | null; capital_total: number | null;
  fit_total: number | null; distribution_total: number | null;
  ai_notes: string | null;
};
type FinancialRow = { inputs_json: string | null; computed_json?: string | null };
type HolderRow = {
  name: string | null; ownership_pct: number | null;
  shares: number | null;
  security_type: string | null; kind: string | null;
};
type OKRRow = {
  objective: string | null; kanban_status: string | null;
  quarter: string | null; key_results_json: string | null;
};
type MilestoneRow = { milestone_key: string; week: number; completed_at: string };
type AdvisorAnswerRow = { question_id: string; raw_value: string | null; created_at: string };

/**
 * D663 (#1476) — in the Lab now, or once (a start date is on record). Only a
 * member has a programme day; a founder who never joined has neither flag.
 */
export const isLabMember = (u: { spinout_lab_active?: number | null; spinout_lab_started_at?: string | null }): boolean =>
  Number(u.spinout_lab_active ?? 0) === 1 || !!u.spinout_lab_started_at;

const daysRemaining = (startedAt: string | null | undefined): number => {
  if (!startedAt) return 28;
  const ms = Date.parse(startedAt.replace(' ', 'T') + (startedAt.includes('Z') ? '' : 'Z'));
  if (!isFinite(ms)) return 28;
  const elapsed = Math.max(0, Math.floor((Date.now() - ms) / 86_400_000));
  return Math.max(0, 28 - elapsed);
};

/** Extract a one-sentence "takeaway" from interview notes / first pain. */
const interviewTakeaway = (row: InterviewRow): string => {
  const notes = (row.notes || '').trim();
  if (notes) {
    const m = notes.match(/^[^.!?\n]{8,220}[.!?]?/);
    return (m ? m[0] : notes).slice(0, 200).trim();
  }
  try {
    const pains = JSON.parse(row.pains_json || '[]');
    if (Array.isArray(pains) && pains.length > 0) {
      const first = String(pains[0] || '').trim();
      if (first) return first.slice(0, 200);
    }
  } catch {}
  return '';
};

const signalsFromText = (raw: string, max = 3): string[] => {
  const text = (raw || '').trim();
  if (!text) return [];
  return text.split(/[\n;]\s*|\s+·\s+/).map((s) => s.trim()).filter(Boolean).slice(0, max);
};

const capabilitiesFromText = (raw: string): string[] => {
  const text = (raw || '').trim();
  if (!text) return [];
  const bullets = text.split(/\n|;|\s•\s|\s-\s/).map((s) => s.trim()).filter((s) => s.length >= 4);
  if (bullets.length >= 2) return bullets.slice(0, 4);
  return text.split(/[.!?]\s+/).map((s) => s.trim()).filter(Boolean).slice(0, 4);
};

const padTo = <T>(arr: T[], min: number, filler: T): T[] => {
  const out = arr.slice();
  while (out.length < min) out.push(filler);
  return out;
};

/**
 * Main entry — fetch every Lab table the deck needs in parallel and
 * shape into SpinoutDemoDayData. Safe to call on a brand-new user with
 * no rows: every section degrades to '—' placeholders or empty arrays,
 * which the adapter renders as <Nudge> cues pointing the founder back
 * to the right Lab page.
 */
/**
 * Task #28 — Derive Slide 08 ownership segments from a Cap-Table Simulator
 * result. Uses the fully-diluted ledger (last round if any, else founding),
 * keeps holders with a positive %, and caps at 6 wedges. Returns [] when the
 * result is missing/empty so callers fall back to the holders table.
 */
function segmentsFromSimResult(result: SimulateResult | null | undefined): Array<[string, number]> {
  if (!result || !Array.isArray(result.rounds)) return [];
  const ledger = result.rounds.length
    ? result.rounds[result.rounds.length - 1].ledger
    : (result.founding || []);
  return (ledger || [])
    .map((h) => [String(h.holder || ''), Number(h.pct) || 0] as [string, number])
    .filter((s) => s[0] && s[1] > 0)
    .slice(0, 6);
}

/**
 * Task #28 — Slide 08's ownership segments. D1018 (#2855): through the one
 * cap table reader, Today from the record when the record holds shares, else
 * the saved model (canonical only: a draft variant is never picked), which
 * prefers its cached result_json and re-simulates inputs_json when the cache
 * is missing. Returns no segments on any error (e.g. table absent) so the deck
 * silently falls back to cap_table_holders.
 */
export async function loadSimSegments(env: Env, projectId: number): Promise<{ segments: Array<[string, number]>; source: 'record' | 'model' | null }> {
  try {
    const cap = await readCapTable(env, projectId);
    if (cap.source === 'record') return { segments: segmentsFromSimResult(cap.today), source: 'record' };
    if (cap.source === 'none') return { segments: [], source: null };
    let result: SimulateResult | null = cap.model.result;
    if ((!result || !Array.isArray(result.rounds)) && cap.model.inputs) {
      try {
        const sim = simulate(cap.model.inputs as Inputs);
        if (!('errors' in sim)) result = sim;
      } catch { /* ignore malformed inputs */ }
    }
    const segments = segmentsFromSimResult(result);
    return { segments, source: segments.length ? 'model' : null };
  } catch {
    return { segments: [], source: null };
  }
}

/**
 * Load the project's newest COMPLETED Competitor Analysis (Market Intel) and
 * shape it into the deck's `competitor` block: the top competitors plus the
 * generated report's gaps / wedge.
 *
 * SCOPING mirrors routes/competitors.ts: analyses are owned by `user_id` and
 * carry an OPTIONAL `project_id`. We prefer the project-scoped analysis; when
 * none exists we fall back to the founder's newest completed analysis that has
 * no project attached (`project_id IS NULL`) — never another project's — so the
 * slide is populated for founders who ran a general analysis before linking it.
 *
 * Returns `{ present: false, … }` on any miss (no completed analysis, table
 * absent) so the deck mapper renders template rows + a gap. Never throws.
 */
type CompetitorReport = { gaps?: unknown; wedge?: unknown };
async function loadCompetitorLandscape(
  env: Env,
  userId: number,
  projectId: number,
): Promise<SpinoutDemoDayData['competitor']> {
  const empty: SpinoutDemoDayData['competitor'] = {
    present: false, headline: '', rows: [], gaps: [], wedge: '',
  };
  try {
    await ensureCompetitorSchema(env);
    // Newest completed analysis: project-scoped first, then the founder's
    // project-less analyses. Both constrained to this user so we never read
    // another founder's landscape.
    const analysis = await env.DB.prepare(
      `SELECT id FROM competitor_analyses
        WHERE user_id = ? AND status = 'complete'
          AND (project_id = ? OR project_id IS NULL)
        ORDER BY (project_id = ?) DESC, created_at DESC LIMIT 1`,
    ).bind(userId, projectId, projectId).first<{ id: string }>();
    if (!analysis?.id) return empty;

    const [cands, outRow] = await Promise.all([
      env.DB.prepare(
        `SELECT name, category, summary, details_json
           FROM competitor_candidates WHERE analysis_id = ?
          ORDER BY position ASC, relevance_score DESC LIMIT 4`,
      ).bind(analysis.id).all<{
        name: string | null; category: string | null;
        summary: string | null; details_json: string | null;
      }>(),
      env.DB.prepare(
        `SELECT output_json FROM competitor_analysis_outputs WHERE analysis_id = ?`,
      ).bind(analysis.id).first<{ output_json: string | null }>(),
    ]);

    let report: CompetitorReport = {};
    try { report = JSON.parse(outRow?.output_json || '{}') as CompetitorReport; } catch { /* keep {} */ }
    const reportGaps = Array.isArray(report.gaps)
      ? report.gaps.map((g) => String(g).trim()).filter(Boolean)
      : [];
    const wedge = typeof report.wedge === 'string' ? report.wedge.trim() : '';

    const rows = (cands?.results || []).map((c, i) => {
      let details: Record<string, unknown> = {};
      try { details = JSON.parse(c.details_json || '{}') as Record<string, unknown>; } catch { /* {} */ }
      // Category as a display word (Direct / Adjacent), stage from details when
      // present, and a one-line weakness from the report's per-index gap, then
      // the candidate summary. Trimmed to ~90 chars for the slide.
      const rawCat = String(c.category || '').trim().toLowerCase();
      const category = rawCat === 'direct' ? 'Direct' : rawCat === 'adjacent' ? 'Adjacent' : (rawCat ? rawCat[0].toUpperCase() + rawCat.slice(1) : DASH);
      const stageRaw = String((details.stage ?? details.traction ?? '') as string).trim();
      const stage = stageRaw ? stageRaw.slice(0, 40) : DASH;
      const gapSrc = String(reportGaps[i] || c.summary || '').trim();
      const gap = gapSrc ? gapSrc.slice(0, 90) : DASH;
      return { name: String(c.name || '').trim() || DASH, category, stage, gap };
    }).filter((r) => r.name !== DASH);

    if (!rows.length) return empty;
    return { present: true, headline: '', rows, gaps: reportGaps, wedge };
  } catch (err) {
    console.warn('[axalSpinoutDemoDay] loadCompetitorLandscape failed', err);
    return empty;
  }
}

export async function fillAxalSpinoutDemoDay(
  env: Env,
  userId: number,
  projectId: number,
  options: { includeInternalScore?: boolean } = {},
): Promise<SpinoutDemoDayData> {
  await ensureSpinoutDeckSchema(env);
  // Task #14 — migration 074 adds discovery_interviews.validation_rating /
  // validation_comment. Until it's applied in prod, lazy-bootstrap the
  // columns here so the SELECT below doesn't throw and silently null out
  // every interview-derived deck section (quotes / pains / ratings).
  await ensureDiscoveryValidationRatingColumns(env);
  // Task #4 — brand-kit columns on landing_pages may be un-applied on prod;
  // self-heal so the brand_kit SELECT below doesn't throw.
  await ensureLandingPageBrandKitColumns(env);
  // Task #29 — cap_table_scenarios.is_variant may be un-applied on prod; self-heal
  // so loadSimSegments' canonical-only filter doesn't throw (and silently drop
  // back to cap_table_holders).
  await ensureCapTableVariantColumn(env);
  // Task #1 — load admin-managed mentor/partner roster in parallel with
  // the rest of the project reads; replaces the synthesised profiles
  // path that derived names from advisor_answers free-text.
  const networkProfilesPromise = loadNetworkProfiles(env);
  const DB = env.DB;

  const [
    proj, user, storedScore, financial, holders,
    interviews, interviewCount, okrs, milestones, advisorAnswers,
    landingPage,
  ] = await Promise.all([
    DB.prepare(`SELECT * FROM projects WHERE id = ?`).bind(projectId).first<ProjectRow>(),
    DB.prepare(`
      SELECT id, name, display_name, email, spinout_lab_active,
             spinout_lab_week, spinout_lab_started_at
      FROM users WHERE id = ?
    `).bind(userId).first<UserRow>(),
    DB.prepare(`
      SELECT total_score, tier, is_sandbox,
             market_total, team_total, product_total,
             capital_total, fit_total, distribution_total, ai_notes
      FROM score_snapshots
      WHERE project_id = ? AND COALESCE(is_sandbox, 0) = 0
      ORDER BY id DESC LIMIT 1
    `).bind(projectId).first<ScoreRow>().catch(() => null),
    DB.prepare(`
      SELECT inputs_json, computed_json FROM financial_models
      WHERE project_id = ? ORDER BY id DESC LIMIT 1
    `).bind(projectId).first<FinancialRow>().catch(() => null),
    DB.prepare(`
      SELECT name, ownership_pct, shares, security_type, kind
      FROM cap_table_holders
      WHERE project_id = ? OR (project_id IS NULL AND user_id = ?)
      ORDER BY COALESCE(ownership_pct, 0) DESC, COALESCE(shares, 0) DESC LIMIT 12
    `).bind(projectId, userId).all<HolderRow>().catch(() => ({ results: [] as HolderRow[] })),
    DB.prepare(`
      SELECT interviewee_name, interviewee_role, notes, pains_json, hypotheses_json,
             COALESCE(featured, 0) AS featured,
             COALESCE(validation_rating, NULL) AS validation_rating,
             COALESCE(validation_comment, NULL) AS validation_comment,
             interview_date
      FROM discovery_interviews WHERE project_id = ? AND kind = 'interview'
      ORDER BY COALESCE(featured, 0) DESC, id DESC LIMIT 50
    `).bind(projectId).all<InterviewRow>().catch(() => ({ results: [] as InterviewRow[] })),
    DB.prepare(`SELECT COUNT(*) AS n FROM discovery_interviews WHERE project_id = ? AND kind = 'interview'`)
      .bind(projectId).first<{ n: number }>().catch(() => ({ n: 0 })),
    DB.prepare(`
      SELECT objective, kanban_status, quarter, key_results_json
      FROM roadmap_okrs WHERE project_id = ?
      ORDER BY sort_order ASC, id ASC LIMIT 18
    `).bind(projectId).all<OKRRow>().catch(() => ({ results: [] as OKRRow[] })),
    DB.prepare(`
      SELECT milestone_key, week, completed_at FROM spinout_lab_milestones
      WHERE user_id = ? ORDER BY week ASC
    `).bind(userId).all<MilestoneRow>().catch(() => ({ results: [] as MilestoneRow[] })),
    DB.prepare(`
      SELECT question_id, raw_value, created_at FROM advisor_answers
      WHERE user_id = ? AND raw_value IS NOT NULL AND TRIM(raw_value) <> ''
      ORDER BY id DESC LIMIT 200
    `).bind(userId).all<AdvisorAnswerRow>().catch(() => ({ results: [] as AdvisorAnswerRow[] })),
    DB.prepare(`
      SELECT theme_color, palette_bg, palette_ink, font_pairing
      FROM landing_pages WHERE project_id = ? ORDER BY id LIMIT 1
    `).bind(projectId).first<{
      theme_color: string | null; palette_bg: string | null;
      palette_ink: string | null; font_pairing: string | null;
    }>().catch(() => null),
  ]);
  const score = options.includeInternalScore === false ? null : storedScore;

  const p = (proj || {}) as Partial<ProjectRow>;
  const u = (user || {}) as Partial<UserRow>;
  const holdersList = holders?.results || [];
  const interviewsList = interviews?.results || [];
  const okrList = okrs?.results || [];
  const milestoneList = milestones?.results || [];
  const advisorList = advisorAnswers?.results || [];
  const interviewN = Number(interviewCount?.n ?? 0) || 0;

  const labActive = Number(u.spinout_lab_active ?? 0) === 1;
  const week = Math.max(1, Math.min(4, Number(u.spinout_lab_week ?? 1)));
  const remaining = daysRemaining(u.spinout_lab_started_at ?? null);

  // Task #1 — the linked founder's editable company / affiliation, used
  // to label the merged people slide's founder cards. Sourced from the
  // founders table via projects.founder_id; matched onto the cap-table-
  // derived founder cards by name (falls back to the sole founder).
  // Degrades to no company if the column/table is missing.
  let founderCompany = '';
  let founderRowName = '';
  if (p.founder_id != null) {
    try {
      const fr = await DB.prepare(`SELECT name, company FROM founders WHERE id = ?`)
        .bind(p.founder_id).first<{ name: string | null; company: string | null }>();
      founderCompany = String(fr?.company || '').trim();
      founderRowName = String(fr?.name || '').trim();
    } catch (_e) { /* column/table missing — degrade gracefully */ }
  }

  const projectName = orDash(p.name);
  const sector = orDash(p.sector);
  const founderName = orDash(u.display_name || u.name);
  const contactEmail = orDash(p.contact_email || u.email);
  const presentedOn = new Date().toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });

  // ------ validation: pains + hypotheses from real interviews ----------
  const distinctPains = new Set<string>();
  let validatedHypotheses = 0;
  for (const it of interviewsList) {
    try {
      const arr = JSON.parse(it.pains_json || '[]');
      if (Array.isArray(arr)) for (const x of arr) distinctPains.add(String(x).toLowerCase().trim());
    } catch {}
    try {
      const hyps = JSON.parse(it.hypotheses_json || '[]');
      if (Array.isArray(hyps)) {
        validatedHypotheses += hyps.filter((h: any) => {
          const status = String((h && (h.status || h.state)) || '').toLowerCase();
          return status === 'validated' || status === 'confirmed' || status === 'true';
        }).length;
      }
    } catch {}
  }
  // Notes-based fallback if hypotheses_json is empty but notes mention validation.
  if (validatedHypotheses === 0) {
    for (const it of interviewsList) {
      const n = (it.notes || '').toLowerCase();
      if (n.includes('confirmed') || n.includes('validated')) validatedHypotheses += 1;
    }
  }

  // Task #18 — founder-curated quotes. The SQL above already orders
  // featured rows first; when at least one interview is starred we keep
  // only those (capped at 3), otherwise we fall back to the recency-based
  // top 3 just like before. Empty-takeaway / unnamed rows are still
  // filtered out so blank stars don't push real signal off the slide.
  const candidateQuotes = interviewsList
    .map((it) => ({
      name: orDash(it.interviewee_name),
      role: it.interviewee_role || '',
      takeaway: interviewTakeaway(it),
      featured: Number(it.featured ?? 0) === 1,
    }))
    .filter((it) => it.takeaway && it.name !== DASH);
  const starred = candidateQuotes.filter((q) => q.featured);
  const interviewQuotes = (starred.length > 0 ? starred : candidateQuotes)
    .slice(0, 3)
    .map(({ name, role, takeaway }) => ({ name, role, takeaway }));

  // ------ roadmap: bucket OKRs by kanban_status, pull quarter ---------
  const okrByStatus = (status: string): string[] =>
    okrList
      .filter((o) => (o.kanban_status || '').toLowerCase() === status)
      .map((o) => String(o.objective || '').trim())
      .filter(Boolean)
      .slice(0, 4);
  const okrNow = okrByStatus('now');
  const okrNext = okrByStatus('next');
  const okrLater = okrByStatus('later');
  const quarter = orDash(okrList.find((o) => o.quarter)?.quarter || '');

  // ------ milestones map for brand + axal_signal weeks ----------------
  const doneMap = new Map<string, string>();
  for (const m of milestoneList) doneMap.set(m.milestone_key, m.completed_at);
  const labWeeks = WEEK_CATALOG.map((wc) => {
    const ms = wc.keys.map((k) => ({ key: k.key, label: k.label, done: doneMap.has(k.key) }));
    const allDone = ms.every((m) => m.done);
    let status: 'complete' | 'in_progress' | 'upcoming' = 'upcoming';
    if (allDone) status = 'complete';
    else if (wc.week === week && labActive) status = 'in_progress';
    return { week: wc.week, title: wc.title, caption: wc.caption, status, milestones: ms };
  });

  // ------ financials: inputs_json first, fall back to computed_json ---
  let runwayMonths: unknown = null;
  let financialUseOfFunds: Array<{ label: string; pct: number }> = [];
  try {
    const fj = JSON.parse(financial?.inputs_json || '{}');
    runwayMonths = fj.runway_months ?? fj.runway ?? null;
    if (Array.isArray(fj.use_of_funds)) {
      financialUseOfFunds = fj.use_of_funds
        .map((x: any) => ({ label: String(x?.label || '').trim(), pct: Number(x?.pct) }))
        .filter((x: { label: string; pct: number }) => x.label && isFinite(x.pct) && x.pct > 0)
        .slice(0, 5);
    }
  } catch {}
  if (runwayMonths == null) {
    try {
      const cj = JSON.parse(financial?.computed_json || '{}');
      runwayMonths = cj.runway_months ?? cj.runway ?? null;
    } catch {}
  }
  // Project-string parse is the third source; never invent a 50/30/20 split.
  // Task #2 — parseUseOfFundsValue reads the structured allocator JSON first,
  // then falls back to legacy free-text.
  const useOfFundsParsed = financialUseOfFunds.length > 0
    ? financialUseOfFunds
    : parseUseOfFundsValue(p.use_of_funds);

  // ------ team + mentor colour from advisor_answers -------------------
  const advisorMap = new Map<string, string>();
  for (const a of advisorList) {
    if (!advisorMap.has(a.question_id) && a.raw_value) {
      advisorMap.set(a.question_id, a.raw_value);
    }
  }
  const teamIntro = advisorMap.get('founder.lab.team_intro')
    || advisorMap.get('founder.lab.why_us')
    || advisorMap.get('team.intro')
    || '';
  const mentorBody = advisorMap.get('founder.lab.mentors')
    || advisorMap.get('founder.lab.network')
    || advisorMap.get('founder.dd.mentors')
    || '';
  const networkSignals = signalsFromText(
    advisorMap.get('founder.lab.network_signals') || '',
    3,
  );

  // ------ founders + cap-table holders --------------------------------
  // Spec requires ownership % to be derived from `shares` when an
  // explicit `ownership_pct` is missing — the base schema (migration
  // 020) makes `ownership_pct` optional but always carries `shares`.
  // We compute a total shares sum across the whole pulled set and use
  // it as the denominator so derived pcts agree with what the cap-
  // table UI shows. Explicit `ownership_pct` always wins; derivation
  // is the fallback.
  const totalShares = holdersList.reduce(
    (s, h) => s + (isFinite(Number(h.shares)) ? Math.max(0, Number(h.shares)) : 0),
    0,
  );
  const effectivePct = (h: HolderRow): number | null => {
    if (h.ownership_pct != null && isFinite(Number(h.ownership_pct))) {
      return Number(h.ownership_pct);
    }
    const sh = Number(h.shares);
    if (totalShares > 0 && isFinite(sh) && sh > 0) {
      return (sh / totalShares) * 100;
    }
    return null;
  };
  const holdersWithPct = holdersList.map((h) => ({ row: h, pct: effectivePct(h) }));

  // "Founder" rows = explicit kind=founder OR common-stock holders OR
  // anyone holding ≥5% who isn't tagged as an investor/ESOP.
  const founders = holdersWithPct
    .filter(({ row, pct }) => {
      const k = (row.kind || '').toLowerCase();
      if (k === 'investor' || k === 'esop') return false;
      const st = (row.security_type || '').toLowerCase();
      return k === 'founder' || st.includes('common') || (pct ?? 0) >= 5;
    })
    .slice(0, 4)
    .map(({ row, pct }) => ({
      name: orDash(row.name),
      role: pct != null
        ? `Founder · ${Math.round(pct * 10) / 10}%`
        : 'Founder',
      bio: undefined as string | undefined,
      company: '' as string,
    }))
    .filter((f) => f.name !== DASH);

  // Attach the linked founder's affiliation to the matching card (by
  // name, case-insensitive) or to the sole founder when there's exactly
  // one — the cap-table holder name may differ from the founder record.
  if (founderCompany && founders.length > 0) {
    const target = founderRowName
      ? founders.find((f) => f.name.toLowerCase() === founderRowName.toLowerCase())
      : undefined;
    if (target) target.company = founderCompany;
    else if (founders.length === 1) founders[0].company = founderCompany;
  }

  const allHolders = holdersWithPct
    .filter(({ row, pct }) => row.name && (pct ?? 0) > 0)
    .slice(0, 10)
    .map(({ row, pct }) => ({
      name: orDash(row.name),
      role: (row.security_type || '').trim() || DASH,
      ownership_pct: pct != null ? `${Math.round(pct * 10) / 10}%` : DASH,
      kind: (row.kind || '').trim() || DASH,
    }));

  // Task #28 — ownership segments from the project's Cap-Table Simulator
  // scenario (preferred over the holders table on Slide 08).
  const { segments: simSegments, source: simSource } = await loadSimSegments(env, projectId);

  // Competitive landscape — newest completed Competitor Analysis (Market
  // Intel). Empty (present:false) when the founder has not run one; the deck
  // mapper then renders template rows + a gap.
  const competitor = await loadCompetitorLandscape(env, userId, projectId);

  // ------ Task #14: activity log (last 30 days of Lab events) ---------
  // Aggregates milestones + interviews + advisor answers by day so the
  // Cover ActivityLog30Day primitive can render an honest pulse. Dates
  // outside the 30-day window are dropped. Empty days render as zero-
  // count slots (skeleton dots) on the slide.
  const activityLog: SpinoutDemoDayData['cover']['activity_log'] = (() => {
    const now = Date.now();
    // Per-day, per-module event counts. Each module (milestone, interview,
    // advisor) is coloured separately on the Cover strip; `count` keeps the
    // per-day total for height scaling.
    const buckets = new Map<string, Record<string, number>>();
    const note = (raw: string | null | undefined, module: string) => {
      if (!raw) return;
      const ms = Date.parse(raw.length === 10 ? `${raw}T00:00:00Z` : raw);
      if (!isFinite(ms)) return;
      const ageDays = Math.floor((now - ms) / 86_400_000);
      if (ageDays < 0 || ageDays > 30) return;
      const day = new Date(ms).toISOString().slice(0, 10);
      const cur = buckets.get(day) || {};
      cur[module] = (cur[module] || 0) + 1;
      buckets.set(day, cur);
    };
    for (const m of milestoneList) note(m.completed_at, 'milestone');
    for (const it of interviewsList) note(it.interview_date, 'interview');
    for (const a of advisorList) note(a.created_at, 'advisor');
    // Build 30 calendar days backwards from today; zero-fill missing.
    const out: SpinoutDemoDayData['cover']['activity_log'] = [];
    for (let i = 29; i >= 0; i--) {
      const d = new Date(now - i * 86_400_000).toISOString().slice(0, 10);
      const modules = buckets.get(d) || {};
      const count = Object.values(modules).reduce((s, n) => s + n, 0);
      out.push({ date: d, count, modules });
    }
    return out;
  })();

  // ------ Task #29: pain themes — founder-curated grouping -------------
  // Replaces the legacy exact-normalized clustering (Task #14) with the
  // shared resolver in services/painGroups.ts. Paraphrases collapse into a
  // founder-curated group; `mentions` is the count of DISTINCT interviews
  // per theme (matching the "n / total interviews" label). Output shape
  // `[{theme, mentions}]` is unchanged, so the downstream mapper / flatten
  // / export / share / print path stays identical. Empty real data yields
  // no themes → the deck shows its honest placeholder, never BASEPOINT.
  const painThemes = (await computePainThemes(env, projectId, interviewsList)).slice(0, 6);

  // ------ Task #14: ratings distribution + revenue proof --------------
  // A 6-BUCKET HISTOGRAM indexed by rating, not a per-interview list: the
  // declared type is "0–5 distribution of founder validation_rating values"
  // (see SpinoutDemoDayData.validation.ratings) and the deck mapper reads it
  // that way — `ratedN` sums the buckets to get the number of rated
  // interviews, and `fitN = ratings[4] + ratings[5]` counts the 4★ and 5★ ones
  // (spinoutDeckData.ts:297-298).
  //
  // This used to emit the flat list `[5,4,5,3]`. Consumed as a histogram that
  // made `ratedN` the SUM OF THE SCORES (17 "rated interviews" from 4), and
  // `fitN` the ratings of interviews #5 and #6 read as 4★/5★ counts — so a
  // project with fewer than six rated interviews always reported ZERO
  // solution-fit, and the funnel's conversion percentage was meaningless.
  // Every founder's Validation slide carried those numbers to investors.
  const ratings = [0, 0, 0, 0, 0, 0];
  for (const it of interviewsList) {
    if (it.validation_rating == null) continue;
    const n = Number(it.validation_rating);
    if (!isFinite(n) || n < 0 || n > 5) continue;
    ratings[Math.round(n)] += 1;
  }

  // Task #2 — structured revenue proof. Founder edits the four fields
  // (total_revenue, mrr, paying_customers, first_payment_date) +
  // paid_pilot_status from the project edit modal; the deck renders
  // a RevenueProofCard with graceful pre-revenue fallback. We also
  // derive a legacy {amount,label,signed} pill so older deck versions
  // and the inline `RevenueBadge` keep working.
  const revenueProof = (() => {
    const totalRevenue = typeof p.revenue === 'number' && isFinite(p.revenue) && p.revenue > 0 ? p.revenue : null;
    const mrr = typeof p.mrr === 'number' && isFinite(p.mrr) && p.mrr > 0 ? p.mrr : null;
    const payingCustomers = typeof p.paying_customers === 'number' && isFinite(p.paying_customers) && p.paying_customers > 0
      ? Math.floor(p.paying_customers)
      : null;
    const firstPaymentDate = (typeof p.first_payment_date === 'string' && p.first_payment_date.trim()) || null;
    const rawStatus = (p.paid_pilot_status || '').trim().toLowerCase();
    const allowed = new Set(['paid', 'pilot_paid', 'pilot_signed', 'pre_revenue']);
    let status: 'paid' | 'pilot_paid' | 'pilot_signed' | 'pre_revenue';
    if (allowed.has(rawStatus)) {
      status = rawStatus as 'paid' | 'pilot_paid' | 'pilot_signed' | 'pre_revenue';
    } else if (totalRevenue || mrr) {
      status = 'paid';
    } else if (payingCustomers && payingCustomers > 0) {
      status = 'pilot_paid';
    } else {
      status = 'pre_revenue';
    }
    // Legacy pill back-compat: only emit when we have a concrete number.
    let amount: string | undefined;
    let label: string | undefined;
    let signed: boolean | undefined;
    if (mrr) { amount = `${fmtMoney(mrr)}`; label = 'MRR'; signed = status === 'paid'; }
    else if (totalRevenue) { amount = `${fmtMoney(totalRevenue)}`; label = 'REVENUE'; signed = status === 'paid'; }
    else if (status === 'pilot_signed') { amount = '—'; label = 'PILOT SIGNED'; signed = true; }
    return {
      status,
      total_revenue: totalRevenue,
      mrr,
      paying_customers: payingCustomers,
      first_payment_date: firstPaymentDate,
      ...(amount ? { amount, label, signed } : {}),
    };
  })();

  // ------ Traction: ACTUAL revenue proof only --------------------------
  // `present` is true only when the founder has logged REAL revenue proof
  // (status paid / pilot_paid). We carry no monthly series on purpose: the
  // financial model's computed months are a forecast, not realized revenue,
  // and there is no actual monthly history in the schema. The deck mapper
  // renders an honest zero-baseline trend and flags the missing history.
  const traction: SpinoutDemoDayData['traction'] = {
    present: revenueProof.status === 'paid' || revenueProof.status === 'pilot_paid',
    mrr: revenueProof.mrr,
    total_revenue: revenueProof.total_revenue,
    paying_customers: revenueProof.paying_customers,
  };

  // ------ Task #1: mentor profiles + skill coverage + network --------
  // Real, admin-managed roster from network_profiles (loaded above).
  // D225 — `available`/`reason` distinguish a genuinely empty roster from
  // one that could not be read; `networkRoster` itself is `[]` either way,
  // so every reader below (skills, kind counts, mentor names) still works
  // unchanged, and only the body copy below tells the two apart.
  const { rows: networkRoster, available: networkAvailable, reason: networkReason } =
    await networkProfilesPromise;
  const profiles = deckProfiles(networkRoster).map((np) => ({
    name: np.name || DASH,
    role: np.role || '',
    bio: np.bio || '',
    company: np.company || '',
    skills: np.skills,
    photo_url: np.photo_url,
    linkedin_url: np.linkedin_url,
    // D229 — a legacy row stored before the role's rename still carries
    // 'mentor'; the deck shows it as Advisor without rewriting the row.
    kind: displayNetworkKind(np.kind),
  }));
  // Skill coverage spider: count of active profiles per axis, normalised
  // 0..1 against the busiest axis so the radar stays well-shaped.
  const skillBag = new Map<string, number>();
  for (const ax of SKILL_CATALOG) skillBag.set(ax, 0);
  for (const np of networkRoster) for (const s of np.skills) {
    const key = (SKILL_CATALOG as readonly string[]).find((a) => a.toLowerCase() === s.toLowerCase());
    if (key) skillBag.set(key, (skillBag.get(key) || 0) + 1);
  }
  const maxSkill = Math.max(1, ...Array.from(skillBag.values()));
  const skillCoverage = Array.from(skillBag.entries())
    .map(([label, n]) => ({ label, value: maxSkill > 0 ? n / maxSkill : 0 }));
  // Network breakdown: counts grouped by profile kind (mentor/partner/
  // advisor/investor) for the constellation rail. Falls back to the
  // legacy SKILL_CATALOG-by-axis view if the roster is empty so older
  // decks don't regress to an empty bar chart.
  const kindCounts = new Map<string, number>();
  for (const np of networkRoster) {
    // D229 — grouped by what the kind reads as today (a legacy 'mentor' row
    // counts as Advisor), not by the retired stored name.
    const k = displayNetworkKind(np.kind);
    kindCounts.set(k, (kindCounts.get(k) || 0) + 1);
  }
  const networkBreakdown = kindCounts.size > 0
    ? Array.from(kindCounts.entries()).map(([category, count]) => ({
        category: category.charAt(0).toUpperCase() + category.slice(1) + 's',
        count,
      }))
    : (SKILL_CATALOG as readonly string[]).slice(0, 6).map((cat) => ({ category: cat, count: 0 }));
  // Task #1 — mentorBody / networkSignals were the legacy
  // advisor_answers-derived inputs to the slide. The slide now reads
  // from the admin-managed roster, but we keep the variables resolved
  // (no dead-code lint) in case a future audit wants to compare the
  // old free-text vs the new curated source.
  void mentorBody; void networkSignals;

  // ------ Task #17: real 8-axis founding-team coverage radar ----------
  // The founding team = the Lab founder plus any active cofounder
  // connections. We compute the radar directly off the live skills
  // taxonomy (same source as /api/radar) and degrade to null on any
  // schema/DB error so the slide falls back to the legacy skill_coverage
  // spider rather than throwing.
  let teamRadar: TeamRadar | null = null;
  try {
    const teamUserIds: number[] = [userId];
    try {
      const conns = await DB.prepare(`
        SELECT user_a_id, user_b_id FROM cofounder_connections
        WHERE status = 'active' AND (user_a_id = ? OR user_b_id = ?)
      `).bind(userId, userId).all<{ user_a_id: number; user_b_id: number }>();
      for (const cn of (conns?.results || [])) {
        const other = Number(cn.user_a_id) === userId ? Number(cn.user_b_id) : Number(cn.user_a_id);
        if (Number.isInteger(other) && other > 0 && !teamUserIds.includes(other)) {
          teamUserIds.push(other);
        }
      }
    } catch { /* cofounder_connections missing — solo founder radar */ }
    await ensureSkillsTaxonomySchema(env);
    await ensureSkillProfileSchema(env);
    const radar = await computeRadar(env, teamUserIds);
    teamRadar = buildTeamRadar(radar, teamUserIds.length);
  } catch (err) {
    console.warn('[axalSpinoutDemoDay] team radar compute failed', err);
    teamRadar = null;
  }

  // ------ Task #14 + Task #2: deal-room access payload --------------
  // Task #2 — `data_room_url` and the NDA choice live on the project as
  // the single source of truth (editable on Project detail and via the
  // inline editor on the Review-the-deal slide, which writes back via
  // decks PUT). When the founder hasn't set a URL yet we still render the
  // CTA in "pending" state so the slide layout doesn't collapse.
  // D1102 (#2982, migration 608): "NDA required" is the founder's choice
  // when they made one, Yes or No; until then the room's own gates decide
  // it (`services/dataRoomNda.ts`). The incorporation step no longer does.
  const dataRoomUrl = (p.data_room_url || '').trim();
  const dataRoomNdaRequired = await deckNdaRequired(env, projectId, p.data_room_nda_choice);
  const roomReadiness = await readableRoomFiles(env, projectId)
    .then(files => ({ ready: files.length > 0, reason: null as string | null }))
    .catch(() => ({ ready: null, reason: 'Data room could not be read.' }));
  const dealAccess = {
    deal_room_url: dataRoomUrl,
    nda_required: dataRoomNdaRequired,
    data_room_ready: roomReadiness.ready,
    data_room_reason: roomReadiness.reason,
    cta_label: 'Review the deal',
  };

  // ------ Task #14 / #31: product demo (slot 6) -----------------------
  // Single source of truth: the project's Product demo columns (editable on
  // the project detail page). Each falls back to an honest placeholder so the
  // slide layout never collapses when the founder hasn't filled it in.
  const pdVideo = (p.product_demo_video_url || '').trim();
  const pdLive = (p.product_demo_live_url || '').trim();
  const pdCaption = (p.product_demo_caption || '').trim();
  const pdShot = (p.product_demo_screenshot_url || '').trim();
  const productDemo = {
    eyebrow: '06 · Product demo',
    headline: 'See it in motion.',
    body: orDash(p.description || p.solution),
    loop_url: pdVideo,
    live_url: pdLive,
    screenshot_url: pdShot,
    caption: pdCaption || 'A 30-second loop of the MVP — drop a video URL on the project to surface here.',
  };

  // ------ assemble all sections ---------------------------------------
  return {
    meta: {
      project_name: projectName, sector,
      founder_name: founderName, contact_email: contactEmail,
      presented_on: presentedOn,
      week, days_remaining: remaining, lab_active: labActive,
      lab_member: isLabMember(u),
      is_sample: false,
    },

    cover: {
      eyebrow: 'Axal VC · 28-Day Spin-Out Lab · Demo Day',
      headline: orDash(p.tagline) !== DASH ? String(p.tagline) : `${projectName} — Demo Day`,
      // EMPTY when the founder has not written a vision — never a canned
      // sentence. The deck mapper uses this as a thesis source, and an
      // unconditional literal here made `thesisSrc` always truthy, so the
      // "add a one-line thesis" gap could never fire and a project with no
      // tagline and no vision exported as NOT-draft with filler as its thesis
      // (spinoutDeckData.ts:258-260). The cover slide supplies its own display
      // fallback; absence has to stay visible to the gap logic.
      sub: orDash(p.vision) !== DASH ? String(p.vision) : '',
      location: `Presented ${presentedOn} · Axal Network`,
      activity_log: activityLog,
    },

    // Task #4 — founder's saved Brand Builder kit. `present` true whenever a
    // landing_pages row exists; the deck's buildBrandKitTheme sanitises any
    // empty / invalid colour to a contrast-safe fallback.
    brand_kit: {
      present: !!landingPage,
      bg: landingPage?.palette_bg || '',
      accent: landingPage?.theme_color || '',
      ink: landingPage?.palette_ink || '',
      fonts: landingPage?.font_pairing || '',
    },

    problem: {
      eyebrow: '01 · Problem',
      headline: 'Why this is broken today.',
      body: orDash(p.problem_statement),
      signals: signalsFromText(p.growth_signals || ''),
      pain_themes: painThemes,
    },

    validation: {
      eyebrow: '02 · Validation',
      headline: interviewN > 0
        ? `${interviewN} discovery interviews — what we heard.`
        : 'Discovery — what we heard.',
      body: orDash(p.why_now),
      metrics: [
        { label: 'Interviews', value: interviewN > 0 ? String(interviewN) : DASH, sub: 'logged in Lab' },
        { label: 'Distinct pains', value: distinctPains.size > 0 ? String(distinctPains.size) : DASH, sub: 'tagged' },
        { label: 'Hypotheses validated', value: validatedHypotheses > 0 ? String(validatedHypotheses) : DASH, sub: 'evidence-backed' },
      ],
      quotes: interviewQuotes,
      question: 'How well does our solution address the problem? (0–5)',
      ratings,
      revenue_proof: revenueProof,
    },

    market: {
      eyebrow: '03 · Market',
      headline: sector !== DASH ? `${sector} — sized for a real outcome.` : 'Sized for a real outcome.',
      tam: fmtMoney(p.tam),
      sam: fmtMoney(p.sam),
      som: fmtMoney(p.som),
      why_now: signalsFromText(p.why_now || ''),
    },

    solution: {
      eyebrow: '04 · Solution',
      headline: 'A first cut of what we will ship.',
      body: orDash(p.solution || p.description),
      capabilities: capabilitiesFromText(p.solution || p.description || ''),
    },

    roadmap: {
      eyebrow: '05 · Roadmap',
      headline: quarter !== DASH ? `Roadmap — ${quarter}.` : 'What we ship next.',
      quarter,
      now: okrNow,
      next: okrNext,
      later: okrLater,
    },

    brand: {
      tagline: orDash(p.tagline),
      brand_kit_ready: doneMap.has('brand_kit'),
      pitch_deck_ready: doneMap.has('pitch_deck_v1'),
      incorporated: doneMap.has('incorporation_completed'),
    },

    venture_readiness: {
      eyebrow: '07 · Venture readiness',
      headline: options.includeInternalScore === false ? 'Not recorded' : (score?.tier && score?.total_score != null)
        ? `Axal score: ${Math.round(Number(score.total_score))}/100 — ${score.tier}.`
        : 'Axal score — to be run in Week 2.',
      total_score: score?.total_score != null ? `${Math.round(Number(score.total_score))}/100` : DASH,
      tier: orDash(score?.tier),
      is_sandbox: Number(score?.is_sandbox ?? 0) === 1,
      breakdown: score ? [
        { label: 'Market', value: score.market_total != null ? `${Math.round(Number(score.market_total))}` : DASH },
        { label: 'Team', value: score.team_total != null ? `${Math.round(Number(score.team_total))}` : DASH },
        { label: 'Product', value: score.product_total != null ? `${Math.round(Number(score.product_total))}` : DASH },
        { label: 'Capital', value: score.capital_total != null ? `${Math.round(Number(score.capital_total))}` : DASH },
        { label: 'Fit', value: score.fit_total != null ? `${Math.round(Number(score.fit_total))}` : DASH },
        { label: 'Distribution', value: score.distribution_total != null ? `${Math.round(Number(score.distribution_total))}` : DASH },
      ] : [],
      ai_notes: orDash(score?.ai_notes),
    },

    team: {
      eyebrow: '08 · Team',
      headline: 'Why we are the founders to build this.',
      founders,
      team_intro: teamIntro,
    },

    mentor_network: {
      eyebrow: '10 · Mentors & network',
      headline: 'Who is around the table.',
      // Task #1 — body now narrates the curated roster instead of
      // echoing free-text advisor answers. D225 — an unreadable roster
      // says so, with its reason, instead of drawing as an empty one.
      body: !networkAvailable
        ? `Network roster unreadable: ${networkReason}`
        : networkRoster.length > 0
          ? `${networkRoster.length} mentors, partners, advisors, and investors in the Axal network.`
          : DASH,
      // mentors + network_signals are no longer derived from
      // advisor_answers via signalsFromText — that produced the
      // "Lead, Lead" fragment regression. They come from the
      // admin-managed roster directly.
      mentors: deckMentorNames(networkRoster),
      network_signals: networkBreakdown.map((b) => `${b.category}: ${b.count}`),
      profiles,
      skill_coverage: skillCoverage,
      network: networkBreakdown,
      team_radar: teamRadar,
    },

    cap_table: {
      eyebrow: '10 · Cap table',
      headline: doneMap.has('captable_seed')
        ? 'Seeded in Week 3. Clean. Founder-controlled.'
        : 'Cap table — to be seeded in Week 3.',
      holders: allHolders,
      sim_segments: simSegments,
      sim_source: simSource,
      note: doneMap.has('incorporation_completed')
        ? 'Incorporated in Week 4.'
        : 'Pre-incorporation — entity stands up in Week 4.',
    },

    ask: {
      eyebrow: '11 · Ask',
      headline: p.funding_needed && Number(p.funding_needed) > 0
        ? `Raising ${fmtMoney(p.funding_needed)}.`
        : 'What we are raising — and what it buys.',
      raise_amount: fmtMoney(p.funding_needed),
      runway: fmtMonths(runwayMonths),
      use_of_funds: useOfFundsParsed,
      next_milestones: padTo([...okrNow.slice(0, 1), ...okrNext.slice(0, 1), ...okrLater.slice(0, 1)], 3, DASH),
    },

    axal_signal: {
      eyebrow: '12 · Axal signal',
      headline: labActive
        ? `Week ${week} of 4 — ${remaining} days remaining.`
        : 'Built across 28 days of Lab work.',
      body: orDash(score?.ai_notes),
      lab_weeks: labWeeks,
    },

    contact: {
      eyebrow: '13 · Review the deal',
      headline: 'Review the deal.',
      body: orDash(p.traction_summary),
      contact_email: contactEmail,
      signoff: founderName !== DASH ? `— ${founderName}` : '— The founding team',
      deal_access: dealAccess,
    },

    product_demo: productDemo,

    competitor,

    traction,
  };
}

/**
 * Build the 14 slides written to `pitch_decks.slides`. Each slide
 * carries a small set of *typed* flat fields the editor can render as
 * real text inputs / bullet lists / metric grids — no more raw JSON
 * blobs in the author surface.
 *
 * Field-key map mirrors the adapter's `hydrate()` in
 * `frontend/src/decks/templates/axal_spinout_demoday_app.tsx`.
 * Complex object arrays (validation quotes, team founders, cap-table
 * holders, axal-signal lab weeks) still ride as one JSON-encoded
 * paragraph with a `_json` suffix — these are populated by Lab data
 * and aren't meant to be hand-edited from the deck builder.
 */
export function buildAxalSpinoutDemoDaySlides(data: SpinoutDemoDayData): Array<Record<string, unknown>> {
  const MAX_BYTES = 3900;
  const trimDeep = (val: unknown): unknown => {
    if (typeof val === 'string') {
      return val.length > 400 ? val.slice(0, 397) + '…' : val;
    }
    if (Array.isArray(val)) return val.slice(0, 8).map(trimDeep);
    if (val && typeof val === 'object') {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(val)) out[k] = trimDeep(v);
      return out;
    }
    return val;
  };
  const encJson = (obj: unknown): string => {
    const first = JSON.stringify(obj);
    if (first.length <= MAX_BYTES) return first;
    const second = JSON.stringify(trimDeep(obj));
    if (second.length <= MAX_BYTES) return second;
    return JSON.stringify(Array.isArray(obj) ? [] : {});
  };

  // trimDeep retained for the (rare) oversize defense — every emitted
  // field is hard-capped at MAX_BYTES so a runaway Lab payload can't
  // poison the slide write. encJson is now actively used by Task #14
  // for the new structured payloads (activity_log, pain_themes,
  // ratings, revenue_proof, mentor profiles + skills + network,
  // deal_access).
  void trimDeep;
  const capStr = (s: string): string =>
    s.length > MAX_BYTES ? s.slice(0, MAX_BYTES - 1) + '…' : s;
  const para = (key: string, value: string, label?: string) =>
    ({ kind: 'paragraph', key, value: capStr(String(value ?? '')), ...(label ? { label } : {}) });
  const bullets = (key: string, value: string[]) => ({ kind: 'bullets', key, value: (value || []).map((x) => capStr(String(x ?? ''))) });
  const metrics = (key: string, value: Array<{ label: string; value: string; sub?: string }>) =>
    ({ kind: 'metric_grid', key, value });

  const m = data.meta;
  const c = data.cover;
  const p = data.problem;
  const v = data.validation;
  const mk = data.market;
  const s = data.solution;
  const r = data.roadmap;
  const b = data.brand;
  const bk = data.brand_kit;
  const vr = data.venture_readiness;
  const t = data.team;
  const mn = data.mentor_network;
  const ct = data.cap_table;
  const ask = data.ask;
  const as = data.axal_signal;
  const ctc = data.contact;
  const pd = data.product_demo;
  // Task #14 — JSON-encoded blobs for new structured payloads. Same
  // _json paragraph round-trip as quotes / founders / holders so the
  // editor can stay hand-edit-friendly without forcing typed schemas.
  const jsonField = (key: string, value: unknown) =>
    para(key, encJson(value ?? null));
  // Auto-computed, non-editable field. The editor renders it read-only
  // (with an "Auto" indicator) rather than as a hand-editable input, but
  // the JSON value still round-trips through buildTemplateData so the
  // slide renders. Used for the Cover Lab-activity strip.
  const autoJsonField = (key: string, value: unknown, label?: string) =>
    ({ kind: 'auto', key, value: encJson(value ?? null), source: 'auto', readonly: true, ...(label ? { label } : {}) });

  // Pads variable-length arrays to a fixed slot count so every Axal
  // deck — sample or hydrated — surfaces the same set of editable
  // fields. Slot count picked to match the spec rendering: up to 3
  // discovery quotes, 4 founders, 4 lab weeks.
  const padTo3 = <T,>(a: T[], empty: T): [T, T, T] => [a[0] ?? empty, a[1] ?? empty, a[2] ?? empty];
  const padTo4 = <T,>(a: T[], empty: T): [T, T, T, T] =>
    [a[0] ?? empty, a[1] ?? empty, a[2] ?? empty, a[3] ?? empty];

  const emptyQuote = { name: '', role: '', takeaway: '' };
  const emptyFounder = { name: '', role: '', bio: '', company: '' };
  const emptyWeek: SpinoutDemoDayData['axal_signal']['lab_weeks'][number] = {
    week: 0, title: '', caption: '', status: 'upcoming', milestones: [],
  };

  const [q1, q2, q3] = padTo3(v.quotes, emptyQuote);
  const [f1, f2, f3, f4] = padTo4(t.founders, emptyFounder);
  const [w1, w2, w3, w4] = padTo4(as.lab_weeks, emptyWeek);

  // Encode milestones as "[x] Label" / "[ ] Label" so they round-trip
  // through a plain bullets field. The `key` field on each milestone
  // is regenerated from the label slug on the hydrate side — keys
  // exist only to give React a stable list id, never user-facing.
  const milestonesAsBullets = (
    ms: SpinoutDemoDayData['axal_signal']['lab_weeks'][number]['milestones'],
  ): string[] => (ms || []).map((x) => `${x.done ? '[x]' : '[ ]'} ${x.label}`);

  // Cap-table holders flatten to one metric_grid row per holder:
  // label = name, value = ownership_pct, sub = "security · kind".
  // The `kind` field carries one of: founder | investor | esop | ''.
  const holdersAsGrid = (hs: SpinoutDemoDayData['cap_table']['holders']) =>
    (hs || []).map((h) => ({
      label: h.name,
      value: h.ownership_pct,
      sub: [h.role, h.kind].filter((x) => x && x !== DASH).join(' · '),
    }));

  // Use-of-funds round-trips through metric_grid: value is "45%"
  // (already string-formatted) and adapter strips the trailing % on read.
  const useOfFundsGrid = ask.use_of_funds.map((u) => ({ label: u.label, value: `${u.pct}%` }));

  const SLIDES: Array<{ spec_id: string; title: string; fields: Array<Record<string, unknown>> }> = [
    {
      spec_id: 'cover', title: 'Cover',
      fields: [
        para('cover_eyebrow', c.eyebrow),
        para('cover_headline', c.headline),
        para('cover_sub', c.sub),
        para('cover_location', c.location),
        autoJsonField('cover_activity_log_json', c.activity_log, 'Last 30 days · Lab activity'),
        // Deck-wide envelope (project name, founder, week) flattened
        // onto slide 0 so the editor surfaces every value as a real
        // input — never a JSON blob.
        para('meta_project_name', m.project_name),
        para('meta_sector', m.sector),
        para('meta_founder_name', m.founder_name),
        para('meta_contact_email', m.contact_email),
        para('meta_presented_on', m.presented_on),
        para('meta_week', String(m.week)),
        para('meta_days_remaining', String(m.days_remaining)),
        para('meta_lab_active', m.lab_active ? 'true' : 'false'),
        para('meta_is_sample', m.is_sample ? 'true' : 'false'),
        // Task #4 — founder's brand kit flattened onto the cover so the deck
        // can auto-theme as "My brand kit". Empty / invalid values are made
        // contrast-safe on the render side (buildBrandKitTheme).
        para('brandkit_present', bk.present ? 'true' : 'false'),
        para('brandkit_bg', bk.bg),
        para('brandkit_accent', bk.accent),
        para('brandkit_ink', bk.ink),
        para('brandkit_fonts', bk.fonts),
      ],
    },
    {
      spec_id: 'problem', title: 'Problem',
      fields: [
        para('problem_eyebrow', p.eyebrow),
        para('problem_headline', p.headline),
        para('problem_body', p.body),
        bullets('problem_signals', p.signals),
        jsonField('problem_pain_themes_json', p.pain_themes),
      ],
    },
    {
      spec_id: 'validation', title: 'Validation',
      fields: [
        para('validation_eyebrow', v.eyebrow),
        para('validation_headline', v.headline),
        para('validation_body', v.body),
        para('validation_question', v.question),
        jsonField('validation_ratings_json', v.ratings),
        jsonField('validation_revenue_proof_json', v.revenue_proof),
        metrics('validation_metrics', v.metrics),
        para('validation_quote1_name', q1.name),
        para('validation_quote1_role', q1.role),
        para('validation_quote1_takeaway', q1.takeaway),
        para('validation_quote2_name', q2.name),
        para('validation_quote2_role', q2.role),
        para('validation_quote2_takeaway', q2.takeaway),
        para('validation_quote3_name', q3.name),
        para('validation_quote3_role', q3.role),
        para('validation_quote3_takeaway', q3.takeaway),
      ],
    },
    {
      spec_id: 'market', title: 'Market',
      fields: [
        para('market_eyebrow', mk.eyebrow),
        para('market_headline', mk.headline),
        para('market_tam', mk.tam),
        para('market_sam', mk.sam),
        para('market_som', mk.som),
        bullets('market_why_now', mk.why_now),
      ],
    },
    {
      spec_id: 'solution', title: 'Solution',
      fields: [
        para('solution_eyebrow', s.eyebrow),
        para('solution_headline', s.headline),
        para('solution_body', s.body),
        bullets('solution_capabilities', s.capabilities),
      ],
    },
    {
      // Task #14 — new slot 6: Product Demo.
      spec_id: 'product_demo', title: 'Product demo',
      fields: [
        para('product_demo_eyebrow', pd.eyebrow),
        para('product_demo_headline', pd.headline),
        para('product_demo_body', pd.body),
        para('product_demo_loop_url', pd.loop_url, 'Demo video URL (YouTube, Vimeo, or direct .mp4/.webm link)'),
        para('product_demo_live_url', pd.live_url, 'Live demo URL (link investors to the running product)'),
        para('product_demo_screenshot_url', pd.screenshot_url),
        para('product_demo_caption', pd.caption),
      ],
    },
    {
      spec_id: 'roadmap', title: 'Roadmap',
      fields: [
        para('roadmap_eyebrow', r.eyebrow),
        para('roadmap_headline', r.headline),
        para('roadmap_quarter', r.quarter),
        bullets('roadmap_now', r.now),
        bullets('roadmap_next', r.next),
        bullets('roadmap_later', r.later),
      ],
    },
    {
      // Task #1 — Team & readiness + Mentors & network collapsed into a
      // single people slide: founder cards + network roster + readiness
      // bars + skill radar. Carries every team_*, vr_* and mn_* flat key
      // so the editor surfaces real inputs (never JSON blobs).
      spec_id: 'team_network', title: 'Team & network',
      fields: [
        para('team_eyebrow', t.eyebrow),
        para('team_headline', t.headline),
        para('team_intro', t.team_intro),
        para('vr_eyebrow', vr.eyebrow),
        para('vr_headline', vr.headline),
        para('vr_total_score', vr.total_score),
        para('vr_tier', vr.tier),
        para('vr_sandbox', vr.is_sandbox ? 'true' : 'false'),
        metrics('vr_breakdown', vr.breakdown.map((x) => ({ label: x.label, value: x.value }))),
        para('vr_ai_notes', vr.ai_notes),
        para('team_founder1_name', f1.name),
        para('team_founder1_role', f1.role),
        para('team_founder1_company', f1.company ?? ''),
        para('team_founder1_bio', f1.bio ?? ''),
        para('team_founder2_name', f2.name),
        para('team_founder2_role', f2.role),
        para('team_founder2_company', f2.company ?? ''),
        para('team_founder2_bio', f2.bio ?? ''),
        para('team_founder3_name', f3.name),
        para('team_founder3_role', f3.role),
        para('team_founder3_company', f3.company ?? ''),
        para('team_founder3_bio', f3.bio ?? ''),
        para('team_founder4_name', f4.name),
        para('team_founder4_role', f4.role),
        para('team_founder4_company', f4.company ?? ''),
        para('team_founder4_bio', f4.bio ?? ''),
        para('mn_eyebrow', mn.eyebrow),
        para('mn_headline', mn.headline),
        para('mn_body', mn.body),
        bullets('mn_mentors', mn.mentors),
        bullets('mn_network_signals', mn.network_signals),
        jsonField('mn_profiles_json', mn.profiles),
        jsonField('mn_skill_coverage_json', mn.skill_coverage),
        jsonField('mn_network_json', mn.network),
        jsonField('mn_team_radar_json', mn.team_radar),
      ],
    },
    {
      spec_id: 'cap_table', title: 'Cap table',
      fields: [
        para('ct_eyebrow', ct.eyebrow),
        para('ct_headline', ct.headline),
        para('ct_note', ct.note),
        // Task #1 — incorporation status relocated here from the dropped
        // Brand slide; powers the cap-table status pills + doc checklist.
        para('ct_incorporated', b.incorporated ? 'true' : 'false'),
        metrics('ct_holders', holdersAsGrid(ct.holders)),
      ],
    },
    {
      spec_id: 'ask', title: 'Ask',
      fields: [
        para('ask_eyebrow', ask.eyebrow),
        para('ask_headline', ask.headline),
        para('ask_raise_amount', ask.raise_amount),
        para('ask_runway', ask.runway),
        metrics('ask_use_of_funds', useOfFundsGrid),
        bullets('ask_next_milestones', ask.next_milestones.filter((x) => x && x !== DASH)),
      ],
    },
    {
      // Task #14 — renamed from Contact → Review the deal. Keeps the
      // legacy `contact_*` field keys for backwards compat with decks
      // saved before the rename; adds `contact_deal_access_json` for
      // the new CTA payload.
      spec_id: 'review_the_deal', title: 'Review the deal',
      fields: [
        para('contact_eyebrow', ctc.eyebrow),
        para('contact_headline', ctc.headline),
        para('contact_body', ctc.body),
        para('contact_email', ctc.contact_email),
        para('contact_signoff', ctc.signoff),
        jsonField('contact_deal_access_json', ctc.deal_access),
        // Lab week milestones still emitted as hidden payload — kept
        // out of the slide registry but useful for share/PDF previews
        // that may still reference the old axal_signal section.
        para('as_eyebrow', as.eyebrow),
        para('as_headline', as.headline),
        para('as_body', as.body),
        para('as_week1_title', w1.title),
        bullets('as_week1_milestones', milestonesAsBullets(w1.milestones)),
        para('as_week2_title', w2.title),
        bullets('as_week2_milestones', milestonesAsBullets(w2.milestones)),
        para('as_week3_title', w3.title),
        bullets('as_week3_milestones', milestonesAsBullets(w3.milestones)),
        para('as_week4_title', w4.title),
        bullets('as_week4_milestones', milestonesAsBullets(w4.milestones)),
      ],
    },
  ];

  return SLIDES.map((sl) => ({
    title: sl.title,
    subtitle: null,
    spec_id: sl.spec_id,
    appendix: false,
    method_id: 'axal_spinout_demoday',
    fields: sl.fields,
    body: '',
    bullets: [],
    image_url: null,
  }));
}

/**
 * Task #8 — per-slide coverage map for the "Fill from project" (now "Ask Eadwyn to draft from project", #3930) grid the
 * old builder drew (retired by D898 group E; the fill still returns it). 11 cells in the canonical slide order; each cell
 * records (a) the source table(s) it reads, (b) whether the slide will
 * populate vs. needs founder input, and (c) a short count_label the UI
 * shows as a badge ("3/5 interviews", "0 holders", "score: ✓").
 *
 * Derived entirely from the SpinoutDemoDayData object so we don't need
 * to re-query D1. `data.meta.is_sample === true` is treated as fully
 * uncovered (no slide gets a green dot) — keeps the grid honest when
 * the deck is being previewed before any real Lab data exists.
 */
export type AxalSpinoutCoverageCell = {
  spec_id: string;
  title: string;
  source: string;
  has: boolean;
  count_label: string;
};
export function buildAxalSpinoutCoverage(data: SpinoutDemoDayData): AxalSpinoutCoverageCell[] {
  const isReal = !data.meta.is_sample;
  const notDash = (v: string | null | undefined): boolean =>
    !!v && String(v).trim() !== '' && String(v).trim() !== DASH;
  const intOr0 = (v: string | null | undefined): number => {
    const n = parseInt(String(v ?? '').trim(), 10);
    return isFinite(n) ? n : 0;
  };

  // ── validation: pull interview / pain counts back out of metrics ──
  const interviewN = intOr0(data.validation.metrics?.[0]?.value);
  const painsN = intOr0(data.validation.metrics?.[1]?.value);
  const hypN = intOr0(data.validation.metrics?.[2]?.value);

  // ── roadmap: total OKR objectives bucketed into now/next/later ─
  const okrTotal =
    (data.roadmap.now?.length || 0) +
    (data.roadmap.next?.length || 0) +
    (data.roadmap.later?.length || 0);

  // ── ask: use_of_funds line + raise/runway ──
  const usePcts = data.ask.use_of_funds || [];
  const hasRaise = notDash(data.ask.raise_amount);
  const hasRunway = notDash(data.ask.runway);

  // ── axal_signal: count completed milestones across the 4 weeks ──
  const totalMilestones = data.axal_signal.lab_weeks.reduce(
    (s, w) => s + (w.milestones?.length || 0), 0);
  const doneMilestones = data.axal_signal.lab_weeks.reduce(
    (s, w) => s + (w.milestones?.filter((m) => m.done).length || 0), 0);

  // ── market: count of TAM/SAM/SOM cells that are non-DASH ──
  const marketFilled =
    (notDash(data.market.tam) ? 1 : 0) +
    (notDash(data.market.sam) ? 1 : 0) +
    (notDash(data.market.som) ? 1 : 0);

  const cells: AxalSpinoutCoverageCell[] = [
    {
      spec_id: 'cover', title: 'Cover',
      source: 'projects.name + projects.tagline',
      has: isReal && notDash(data.meta.project_name),
      count_label: notDash(data.meta.project_name) ? `${data.meta.project_name}` : 'project: —',
    },
    {
      spec_id: 'problem', title: 'Problem',
      source: 'projects.problem_statement',
      has: isReal && notDash(data.problem.body),
      count_label: notDash(data.problem.body) ? 'problem: ✓' : 'problem: —',
    },
    {
      spec_id: 'validation', title: 'Validation',
      source: 'discovery_interviews.pains_json',
      has: isReal && interviewN > 0,
      count_label: `${interviewN}/5 interviews · ${painsN} pains · ${hypN} hypotheses`,
    },
    {
      spec_id: 'market', title: 'Market',
      source: 'projects.tam/sam/som',
      has: isReal && marketFilled > 0,
      count_label: `${marketFilled}/3 sized`,
    },
    {
      spec_id: 'solution', title: 'Solution',
      source: 'projects.solution',
      has: isReal && notDash(data.solution.body),
      count_label: notDash(data.solution.body)
        ? `${(data.solution.capabilities || []).length} capabilities`
        : 'solution: —',
    },
    {
      spec_id: 'product_demo', title: 'Product demo',
      source: 'projects.description',
      has: isReal && (notDash(data.product_demo.loop_url) || notDash(data.product_demo.body)),
      count_label: notDash(data.product_demo.loop_url) ? 'demo: ✓' : 'demo: —',
    },
    {
      spec_id: 'roadmap', title: 'Roadmap',
      source: 'roadmap_okrs',
      has: isReal && okrTotal > 0,
      count_label: `${okrTotal} OKRs (${data.roadmap.now?.length || 0} now)`,
    },
    {
      // Task #1 — Team & readiness + Mentors & network merged into one
      // people slide. Coverage reflects founders + roster + score in a
      // single cell.
      spec_id: 'team_network', title: 'Team & network',
      source: 'cap_table_holders + network_profiles + score_snapshots',
      has: isReal && (
        (data.team.founders?.length || 0) > 0 ||
        notDash(data.venture_readiness.tier) ||
        (data.mentor_network.profiles?.length || 0) > 0 ||
        (data.mentor_network.mentors?.length || 0) > 0
      ),
      count_label: `${data.team.founders?.length || 0} founders · ${data.mentor_network.profiles?.length || 0} network · score ${notDash(data.venture_readiness.total_score) ? data.venture_readiness.total_score : '—'}`,
    },
    {
      spec_id: 'cap_table', title: 'Cap table',
      source: 'cap_table_holders',
      has: isReal && (data.cap_table.holders?.length || 0) > 0,
      count_label: `${data.cap_table.holders?.length || 0} holders`,
    },
    {
      spec_id: 'ask', title: 'Ask',
      source: 'projects.funding_needed + financial_models.inputs_json',
      has: isReal && (hasRaise || hasRunway || usePcts.length > 0),
      count_label: [
        hasRaise ? `raise ${data.ask.raise_amount}` : 'raise: —',
        hasRunway ? `${data.ask.runway} runway` : 'runway: —',
        `${usePcts.length} use-of-funds`,
      ].join(' · '),
    },
    {
      spec_id: 'review_the_deal', title: 'Review the deal',
      source: 'projects.contact_email + deal_access',
      has: isReal && notDash(data.contact.contact_email),
      count_label: notDash(data.contact.contact_email)
        ? `email: ✓ · ${doneMilestones}/${totalMilestones} milestones`
        : 'email: —',
    },
  ];
  return cells;
}
