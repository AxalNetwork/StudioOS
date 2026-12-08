/**
 * D902 (#2681) — Pitch deck studio part 8: the share dialog (PD18), the
 * investor's viewer (PD20, PD22) and Share & analytics per version (PD19),
 * kept pure so the tests read them without a browser.
 *
 * ONE LINK WRITER. The dialog writes through `POST /api/cycles/raise/deck-links`,
 * the Raise module's own writer, with the one body (`shareBody`). The editor's
 * Share and "New link" on Share & analytics both open it. The link is shown
 * once: only its hash is stored.
 *
 * WHAT A LINK INCLUDES is the owner's question 3, unanswered: answer A, as the
 * canvas draws it. Whatever the switches say, the Worker never sends a bank
 * balance, an account or a counterparty, an internal score, or a quote without
 * its consent recorded (`services/decks/shareInclude.ts`).
 */

import { NOT_RECORDED } from '../../../lib/absence.js';
import { userFacingRaiseError } from '../../../lib/raiseErrors.js';
import { dayLabel } from './pitchStudioModel.js';
import { SOURCE_DATE_NOT_RECORDED, undatedSource } from './presentExportModel.js';
import { proofIncluded, proofRefOf } from './proofModel.js';

export const SHARE_TITLE = 'Share this deck';
export const SHARE_CTA = 'Create link';
export const NEW_LINK = 'New link';
export const TYPED = 'typed';
export const SHOWN_ONCE = 'The link is shown once. Withdraw it any time from Share & analytics.';
export const NDA_SWITCH = 'Require the NDA before the deck opens';
export const NEVER_SHARED = 'Never on a link: bank balances, accounts and counterparties, internal scores, and any quote without its consent recorded.';
export const NO_DECK = 'No deck yet. Build it before you share it.';
export const NO_LIMIT = 'No limit';
export const VIEW_LIMIT_MAX = 100;

export const EXPIRIES = [
  { id: 7, label: '7 days' },
  { id: 14, label: '14 days' },
  { id: 30, label: '30 days' },
  { id: null, label: 'Never' },
];
export const DEFAULT_EXPIRY = 14;

/** "What is included", in the canvas's words and order. */
export const INCLUDE_ROWS = [
  { key: 'figures', label: 'Figures with chips' },
  { key: 'sources', label: 'Sources appendix' },
  { key: 'notes', label: 'Speaker notes' },
  { key: 'bands', label: 'Scorecard and Product-market fit bands' },
  // D1507 (#3758): both off by default (pd9r). The cap table goes out as its totals only, never a holder's row.
  { key: 'cap_table', label: 'Cap-table totals' },
  { key: 'team_photos', label: 'Team photos' },
];
export const DEFAULT_INCLUDE = Object.freeze({ figures: true, sources: true, notes: false, bands: false, cap_table: false, team_photos: false });

/** The canvas's defaults: 14 days, Download and Forwarding off, the NDA on. */
export const DEFAULT_SHARE = Object.freeze({
  investor: '', label: '', expires: DEFAULT_EXPIRY, viewLimit: '',
  allowDownload: false, allowForwarding: false, ndaRequired: true, include: DEFAULT_INCLUDE,
  // D1573 (#3820): "Time per slide", on as pd35's row editor draws it; off keeps visit counts only.
  timePerSlide: true,
  // #4272 (ps7n): what the link shows: this version, or one of its tailored variants (`variant:<uid>`).
  target: 'version',
});

// ── #4272 ps7n: version or variant, and the watermark ─────────────────────────

/** The choice that sends the version itself; a variant is `variant:<uid>`. */
export const THIS_VERSION = 'version';
/** The watermark is not optional (D1565): every link names its investor. The toggle is drawn on and fixed. */
export const WATERMARK_LINE = 'Always on: every link carries a watermark naming its investor.';
export const VARIANTS_UNREAD = 'Variants could not be read. The link can still show this version.';

/** The "Version or variant" choices: this version first, then this version's tailored variants. */
export function linkTargets(deck, variants) {
  const out = [{ value: THIS_VERSION, label: deck?.version != null ? `v${deck.version} · this version` : 'This version' }];
  for (const v of Array.isArray(variants) ? variants : []) {
    const uid = typeof v?.uid === 'string' ? v.uid.trim() : '';
    if (!uid) continue;
    out.push({ value: `variant:${uid}`, label: `Variant · ${String(v.name || '').trim() || 'Unnamed'}` });
  }
  return out;
}

/** The variant a choice names, or null for this version (or a choice that is not one). */
export function variantOf(target) {
  const m = /^variant:(.+)$/.exec(String(target ?? ''));
  return m ? m[1] : null;
}

/** "Frozen at v4 as of 21 Oct": a link never follows a later save. */
export function frozenLine(version) {
  if (!version || version.version == null) return NOT_RECORDED;
  const day = version.created_at ? dayLabel(version.created_at) : null;
  return day ? `Frozen at v${version.version} as of ${day}` : `Frozen at v${version.version}`;
}

/** The view limit typed: '' is no limit; otherwise a whole number 1–100, or NaN when it is not one. */
export function viewLimitOf(raw) {
  const s = String(raw ?? '').trim();
  if (!s) return null;
  if (!/^\d{1,3}$/.test(s)) return NaN;
  const n = Number(s);
  return n >= 1 && n <= VIEW_LIMIT_MAX ? n : NaN;
}

/** What stops the dialog's Create link, or null. */
export function shareProblem(state, deck) {
  if (!deck?.id) return NO_DECK;
  if (!state.investor) return 'Name the investor: one of your prospects, or type a name.';
  if (state.investor === TYPED && !String(state.label || '').trim()) return 'Type the investor\'s name.';
  if (Number.isNaN(viewLimitOf(state.viewLimit))) return `The view limit is a whole number from 1 to ${VIEW_LIMIT_MAX}, or empty for no limit.`;
  return null;
}

/**
 * The one writer's body (`createDeckLink`). D9786: `include.evidence` ("Proof from the data room") goes
 * out on only where its switch could be on (`proofIncluded`: the NDA on, a prospect with an email on
 * record among `prospects`); called without the prospects, it is always off.
 */
export function shareBody(state, deck, prospects = null) {
  const body = {
    deck_id: Number(deck.id),
    expires_days: state.expires == null ? null : Number(state.expires),
    view_limit: viewLimitOf(state.viewLimit),
    allow_download: Boolean(state.allowDownload),
    allow_forwarding: Boolean(state.allowForwarding),
    nda_required: Boolean(state.ndaRequired),
    include: { ...DEFAULT_INCLUDE, ...(state.include || {}), evidence: proofIncluded(state, prospects, TYPED) },
    time_per_slide: state.timePerSlide !== false,
  };
  if (state.investor === TYPED) body.investor_label = String(state.label || '').trim();
  else body.prospect_id = Number(state.investor);
  return body;
}

/** The sentence under the form: what Create link writes, before it writes. */
export function whatShareDoes(state, deck, investorName, variantName = null) {
  if (!deck?.id) return NO_DECK;
  const who = investorName || 'this investor';
  const what = variantOf(state?.target) ? `the ${variantName ? `“${variantName}”` : 'tailored'} variant of v${deck.version}` : `v${deck.version}`;
  const until = state.expires == null ? 'never expires' : `expires in ${state.expires} days`;
  const limit = viewLimitOf(state.viewLimit);
  const views = limit ? `opens ${limit === 1 ? 'once' : `${limit} times`}` : 'has no view limit';
  const nda = state.ndaRequired ? ' It asks for the NDA before any card shows.' : '';
  return `Creates one link to ${what} for ${who}. It ${until} and ${views}.${nda} Every link is logged on the deck.`;
}

/** The link to copy, only for the path the writer returns. */
export function shareUrl(result, origin = globalThis.location?.origin ?? '') {
  const path = result?.share_path;
  return typeof path === 'string' && /^\/share\/deck\/[A-Za-z0-9._~-]+$/.test(path) ? `${origin}${path}` : null;
}

/** A refusal as one sentence: the Worker's own words when it sent any. */
export function shareFailure(error) {
  return userFacingRaiseError(error, { fallback: 'The link could not be made. Nothing was sent.', scope: 'raise:pitch:share' });
}

// ---------------------------------------------------------------------------
// D6061 (#6061, PS-07): one investor at a time, and what that investor receives
// ---------------------------------------------------------------------------

export const ONE_LINK_EACH = 'One link per investor, so access, watermark and analytics are theirs alone.';
export const FROZEN_NOTE = 'Frozen. Edits after this do not reach them until you send a new version.';
export const FORWARDING_LINE = 'Off: the link opens only in the first browser that opens it.';
export const DOWNLOAD_LINE = 'Save as PDF from the viewer.';
export const NDA_LINE = 'They accept it on the link before any card shows.';
export const TIME_LINE = 'Measures seconds per card for this link.';
export const PREVIEW_NOTE = 'Built from the cards this link would send: the version or variant and what is included, as chosen.';

/** The header button over the page: "Investor links (3)" once the read answers, the bare words until then. */
export const linksButton = (n) => (Number.isInteger(n) && n >= 0 ? `Investor links (${n})` : 'Investor links');

/** The person a link is for, without their fund: "Pat Partner" from "Pat Partner · Fund A". */
export function recipientName(investorName) {
  const s = String(investorName ?? '').trim();
  return s ? s.split(' · ')[0].trim() || s : null;
}

/** The watermark the link will carry, as the one link writer words it (`watermarkFor`): the prospect and fund, or the name typed. */
export function watermarkPreview(investorName) {
  const s = String(investorName ?? '').trim();
  return s ? `Prepared for ${s}`.slice(0, 160) : null;
}

/** The day a new link stops opening, from today: null for Never. */
export function expiryDay(expires, now = Date.now()) {
  if (expires == null) return null;
  const days = Number(expires);
  if (!Number.isFinite(days)) return null;
  return dayLabel(new Date(Number(now) + days * 86_400_000).toISOString());
}

const ymd = (v) => (v ? String(v).slice(0, 10) : null);

/** One investor link's state in words, with the day it stops or stopped: revoke and expiry, per investor. */
export function linkStatusLine(row) {
  switch (row?.status) {
    case 'live': return row.expires_at ? `Live until ${ymd(row.expires_at)}` : 'Live · never expires';
    case 'withdrawn': return row.withdrawn_at ? `Withdrawn ${ymd(row.withdrawn_at)}` : 'Withdrawn';
    case 'expired': return row.expires_at ? `Expired ${ymd(row.expires_at)}` : 'Expired';
    case 'used_up': return 'Used up: its view limit is reached';
    default: return NOT_RECORDED;
  }
}

/**
 * The links the chosen investor already has on this version (`GET /api/decks/:id/investor-links`'s rows):
 * a prospect's by its id; a typed name's by the same name typed before.
 */
export function linksForInvestor(rows, state) {
  const list = Array.isArray(rows) ? rows : [];
  if (state?.investor && state.investor !== TYPED) {
    return list.filter((r) => r?.investor?.prospect_id != null && String(r.investor.prospect_id) === String(state.investor));
  }
  const typed = String(state?.label ?? '').trim().toLowerCase();
  if (!typed) return [];
  return list.filter((r) => r?.investor?.prospect_id == null && String(r?.investor?.label ?? '').trim().toLowerCase() === typed);
}

/**
 * "2 cards · appendix hidden · speaker notes hidden": the cards from the link-content read (the same
 * selection the link serves), and the two switches that hide whole parts. Never a count before it is read.
 */
export function includedLine(content, include, failed = false) {
  const inc = { ...DEFAULT_INCLUDE, ...(include || {}) };
  const n = Array.isArray(content?.slides) ? content.slides.length : null;
  const cards = failed ? 'Cards could not be read' : n == null ? 'Reading the cards…' : `${n} ${n === 1 ? 'card' : 'cards'}`;
  return [cards, inc.sources ? 'appendix included' : 'appendix hidden', inc.notes ? 'speaker notes included' : 'speaker notes hidden'].join(' · ');
}

/**
 * The right column: exactly what this investor receives, from the same inputs the link is made
 * from — the form's state (the body `shareBody` writes) and the cards `POST …/preflight/link-cards`
 * answers for that variant and "what is included" (what `effectiveSlidesFor` serves the link).
 * Pure: the page draws the first card from `content` beside these words.
 */
export function recipientPreview({ state, deck, investorName = null, variantName = null, content = null, contentFailed = false, walkthrough = false, now = Date.now() }) {
  const s = state || DEFAULT_SHARE;
  const who = recipientName(investorName);
  const version = content?.version ?? deck?.version ?? null;
  const v = version == null ? 'This version' : `v${version}`;
  const variant = variantOf(s.target);
  const what = variant ? `The ${variantName ? `“${variantName}”` : 'tailored'} variant of ${v}` : v;
  const saved = deck?.created_at ? ` as saved ${dayLabel(deck.created_at)}` : '';
  const until = s.expires == null ? 'Never expires' : `Expires ${expiryDay(s.expires, now)}`;
  const limit = viewLimitOf(s.viewLimit);
  const can = ['View the cards'];
  const cannot = [];
  (s.allowDownload ? can : cannot).push('Save as PDF');
  (s.allowForwarding ? can : cannot).push('Open the link in another browser');
  if (walkthrough) can.push('Watch your walkthrough');
  if (s.ndaRequired) cannot.push('See a card before accepting the NDA');
  if (Number.isInteger(limit)) cannot.push(`Open it more than ${limit === 1 ? 'once' : `${limit} times`}`);
  return {
    title: who ? `What ${who} will receive` : 'What this investor will receive',
    header: `${deck?.title || 'Pitch deck'} · ${v}`,
    frozen: viewerNote({ version, as_of: deck?.created_at ?? null }),
    gate: s.ndaRequired ? NDA_GATE_TITLE : null,
    watermark: watermarkPreview(investorName),
    cards: includedLine(content, s.include, contentFailed),
    limits: [s.allowDownload ? 'Download on' : 'No download', until].join(' · '),
    summary: [v, s.ndaRequired ? 'NDA first' : 'No NDA', s.allowDownload ? 'download on' : 'no download'].join(' · '),
    sees: `${what}${saved} · not your draft`,
    can, cannot,
    timing: s.timePerSlide === false ? 'Visit counts only' : 'Seconds per card are measured',
  };
}

// ---------------------------------------------------------------------------
// The viewer (PD20, PD22)
// ---------------------------------------------------------------------------

export const LINK_CLOSED = 'This link is no longer open.';
export const ACCEPT_AND_OPEN = 'Accept and open';
export const SIGN_IN_TO_ACCEPT = 'Sign in to accept';
export const NDA_GATE_TITLE = 'Accept the NDA to open this deck';
export const NDA_UNREADABLE = 'The NDA could not be read, so the deck stays closed. Try again in a moment.';

/** What the share read answered: the closed card, the NDA gate, or the deck. */
export function viewerState(deck, error) {
  if (error && (error.status === 410 || error.data?.code === 'link_closed')) return 'closed';
  if (deck?.gate === 'nda') return 'gate';
  return deck ? 'deck' : error ? 'failed' : 'loading';
}

/** PD22's card: the sentence, and who to ask. Nothing from the deck. */
export function closedCard(error) {
  const venture = typeof error?.data?.venture === 'string' && error.data.venture.trim() ? error.data.venture.trim() : null;
  return { title: LINK_CLOSED, line: venture ? `Ask ${venture} for a new one.` : 'Ask the venture for a new one.' };
}

const BINDING_GRADES = new Set(['Measured', 'Reviewed', 'Sourced', 'Stated', NOT_RECORDED]);

/**
 * The chip under a figure: the grade of the record it is bound to (D896),
 * else the field's recorded source.
 */
export function chipOf(field) {
  const grade = field?.binding?.grade;
  if (typeof grade === 'string' && BINDING_GRADES.has(grade)) return grade;
  switch (field?.source) {
    case 'data': return 'From records';
    case 'auto': return 'Computed';
    case 'ai': return 'Drafted';
    case 'placeholder': return NOT_RECORDED;
    default: return null;
  }
}

/**
 * The figures a shared version shows, card by card, each with its chip. D8772
 * Q3 A: a figure whose source has no recorded day says so in its chip
 * ("Measured · date not recorded"), as Present's source line does; a dated
 * source or a figure with no source adds nothing.
 */
export function figureChips(slides) {
  const out = [];
  (Array.isArray(slides) ? slides : []).forEach((s, i) => {
    for (const f of Array.isArray(s?.fields) ? s.fields : []) {
      if (f?.kind !== 'metric_grid' || !Array.isArray(f.value)) continue;
      for (const cell of f.value) {
        const value = String(cell?.value ?? '').trim();
        out.push({
          card: String(i + 1).padStart(2, '0'),
          label: String(cell?.label ?? '').trim() || String(f.label || '').trim() || 'Figure',
          value: value || NOT_RECORDED,
          chip: `${chipOf(f) || NOT_RECORDED}${undatedSource(cell?.binding || f.binding) ? ` · ${SOURCE_DATE_NOT_RECORDED}` : ''}`,
          // D9786 (PS-14): the data-room citation the share read sent for this figure, or null: "See the proof" shows only with one.
          ...(value && proofRefOf(f) ? { proofRef: proofRefOf(f), asOf: typeof f.binding.as_of === 'string' ? f.binding.as_of : null } : {}),
        });
      }
    }
  });
  return out;
}

/** Under the viewer's header: the version it is frozen to, and the deal page slot (DEAL #2421). */
export function viewerNote(frozen) {
  if (!frozen?.version) return null;
  const day = frozen.as_of ? dayLabel(frozen.as_of) : null;
  return `Frozen at v${frozen.version}${day ? ` as of ${day}` : ''}. The deal page shows this same viewer.`;
}

// ---------------------------------------------------------------------------
// Share & analytics per version (PD19)
// ---------------------------------------------------------------------------

/** The Worker's PD19 block, or null when it is not there or could not be read. */
export const analyticsOf = (engagement) => (engagement?.analytics?.available ? engagement.analytics : null);

/**
 * Seconds per card on this version, and on the version before it to draw
 * dotted. A card nobody read on a version that was read is a measured 0; with
 * no version before, `previous` is null throughout.
 */
export function cardSeries(analytics) {
  if (!analytics?.cards) return null;
  const now = new Map((analytics.cards.seconds || []).map((r) => [Number(r.index), Number(r.seconds) || 0]));
  const before = analytics.previous ? new Map((analytics.previous.seconds || []).map((r) => [Number(r.index), Number(r.seconds) || 0])) : null;
  const last = Math.max(-1, ...now.keys(), ...(before ? before.keys() : []));
  const rows = [];
  for (let i = 0; i <= last; i++) {
    rows.push({ index: i, label: String(i + 1).padStart(2, '0'), seconds: now.get(i) ?? 0, previous: before ? before.get(i) ?? 0 : null });
  }
  return { version: analytics.cards.version, previousVersion: analytics.previous?.version ?? null, rows, max: Math.max(1, ...rows.map((r) => Math.max(r.seconds, r.previous ?? 0))) };
}

/**
 * The funnel over unique viewers: opened, accepted the NDA, reached the ask.
 * A count nobody can read is null, never 0; a version with no ask card says so.
 */
export function shareFunnel(stats, analytics) {
  const of = analytics?.viewers ?? stats?.viewers ?? null;
  const share = (n) => (n == null || !of ? 0 : Math.min(100, Math.round((n / of) * 100)));
  const ask = analytics?.reached_ask;
  const reached = ask?.recorded ? Number(ask.viewers) : null;
  return [
    { label: 'Opened', n: of, width: share(of) },
    { label: 'Accepted the NDA', n: stats?.ndaSigned ?? null, width: share(stats?.ndaSigned ?? null) },
    { label: 'Reached the ask', n: reached, width: share(reached), reason: ask && !ask.recorded ? ask.reason : null },
  ];
}

/** A link's settings, as one short line. */
export function settingsLine(share) {
  if (!share || share.allow_download == null) return NOT_RECORDED;
  const parts = [];
  parts.push(share.view_limit ? `${share.view_limit} ${share.view_limit === 1 ? 'view' : 'views'}` : 'No view limit');
  parts.push(share.allow_download ? 'Download on' : 'Download off');
  parts.push(share.allow_forwarding ? 'Forwarding on' : 'Forwarding off');
  return parts.join(' · ');
}

/** "NDA: 2 signed", "NDA: none yet", or "No NDA", per link. */
export function ndaCell(share) {
  if (!share || share.nda_required == null) return NOT_RECORDED;
  if (!share.nda_required) return 'No NDA';
  return share.nda_signed ? `${share.nda_signed} signed` : 'None signed yet';
}
