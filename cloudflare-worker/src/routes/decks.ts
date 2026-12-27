import { holdsLicence } from '../services/accountLicences';
/**
 * Task #25 — Pitch deck builder (Worker mirror).
 *
 * 10-slide deck pulling project facts, per-slide rich-text
 * (markdown body) + image fields, version history, restore, and
 * ONE-TIME signed share URLs (HMAC + DB-tracked single-use).
 */
import { checkDeckPdf, expectedLinks, finishTaggedPdf, hasWords, pdfLangOf, pdfRenderOptions, printPageOf } from '../services/decks/pdfExport';
import { aiImagesOf } from '../services/decks/aiMarking';
import { deckCompliance } from '../services/decks/compliance';
import { Hono } from 'hono';
import type { Env } from '../types';
import { hydrateSuperAdmin, isSuperAdmin, requireAuth } from '../auth';
import { projectOwned } from '../services/decks/access';
import { ensureTier, tierCovers, userMeetsTier } from '../middleware/requireTier';
import { DECK_STUDIO_TIER } from '../services/decks/studioAccess';
import {
  DECK_METHODS, PREMIUM_METHOD_IDS, getMethod,
} from '../services/decks/methods';
import { autofillDeck, toEditorSlides } from '../services/decks/autofill';
// Task #15 — Axal 28-day Spin-Out Lab demo day deck. Custom autofill
// path that bypasses the generic field-source vocabulary in autofill.ts
// because the deck binds to Lab tables (interviews, milestones, OKRs)
// that don't fit the project/financials/captable source shape.
import { fillAxalSpinoutDemoDay, buildAxalSpinoutDemoDaySlides, buildAxalSpinoutCoverage } from '../services/decks/axalSpinoutDemoDay';
import { recommendMethod, listOverrides, setOverride, deleteOverride, engineDefault, engineDefaults, overrideOf } from '../services/decks/recommend';
import { logAdminAction } from '../services/adminAudit';
import { getDeckBrand, setStudioWatermark, ensureMethodAllowed, fetchLandingPageForProject, applyBrandKitToSlides } from '../services/decks/branding';
import { type RenderableDeck } from '../services/decks/render';
import { NO_NOTES as NO_SPEAKER_NOTES, NO_SOURCES as NO_SOURCES_RECORDED, aiCards, sourceLines } from '../services/decks/offlineHtml';
import { stripTrailingSlashes } from '../util/url';
import { BRAND_FONTS, brandKitPick, deckBrandKitFor } from '../services/decks/brandKit';
import { bindingKey } from '../util/schemaBootstrap';
import { applyExportImageCopies, checkedExportImageCopies, copyExternalImages, copyRefusalMessage, type ExportImageCopies } from '../services/decks/imageCopy';
import { refuse } from '../util/refusal';
import { DECK_PAGE_LOAD_MS, MAX_DECK_PDF_BYTES, renderUrl, type RenderFailure } from '../services/browserRun';
import { railFor } from '../util/railContext';
import { slideTotals, recordSlideSeconds, recordSlideCardUids } from '../services/deckSlideDwell';
import { logCycleWrite } from '../services/cycleActivity';
import { shareAnalytics, type LinkAnalytics } from '../services/decks/shareAnalytics';
import { timePerSlideOn } from '../services/decks/slideAnalytics';
import { gateFor, publishOf } from '../services/decks/publish';
import { DEFAULT_SHARE_INCLUDE, parseShareInclude, shareGatesFor, shareSlides, shareSpinoutFields, type ShareInclude } from '../services/decks/shareInclude';
import { sanitizeBinding } from '../services/decks/sources';
import { saveGateRefusal } from '../services/decks/saveGates';
import { brandLocksFor } from '../services/decks/brandLocks';
import { themeForKeep, type KeptPart } from '../services/decks/templateTheme';
import { TEMPLATE_METHOD } from '../services/decks/templates';
import {
  AUDIENCES, BLOCK_KINDS, CHART_RANGES, LIBRARY_CHART_TYPES, TYPED_CHART_TYPES, GRID_COLS, GRID_ROWS, IMAGE_FITS, IMAGE_TAGS, LAYOUTS, MAX_BLOCKS, NOTES_MAX, OVERLAYS,
  TEXT_STYLES, THEME_KINDS, VIDEO_RATIOS, contentHash, modelProblems, sanitizeModel, sanitizeTheme, themeOriginOf, withoutOrigin, assignCardUids, MODEL_VERSION, visibleCards,
} from '../services/decks/slideModel';
import { checkVideoLink } from '../services/decks/videoLink';
import { ensureDeckVersionColumns, ensureProposalOutlineColumns } from '../services/decks/deckVersionColumns';
import { cardBlobsOf, ensureCardBlobSchema, hashesOf, hydrateSlides, RENDITIONS_SWITCHED_ON, renditionKey, renditionSizeOf } from '../services/decks/cardBlobs';
import { isSupportSession } from '../integrations/providers/mercury';
import { deckShareMetrics, LEGACY_SHARE_NO_VIEW_LIMIT } from '../services/deckShareUse';
import { cleanOrder, variantSlides } from '../services/decks/variants';
import { revOf } from '../services/decks/ifMatch';
import { approvalRefusal, pendingApprovers } from '../services/decks/deckApproval';
import { newAssignments, notifyAssignments } from '../services/decks/cardStatus';
import { peopleOf } from '../services/decks/deckPeople';
import { funnelPoint, structuresChanged } from '../services/decks/observability';
import { keyOfProject } from '../services/decks/cardAudio';

// Compatibility export for deck modules that already import the gate from
// this router. New modules import services/decks/access directly.
export { projectOwned } from '../services/decks/access';

/** Called after projectOwned has verified this request's active-company scope. */
async function mercuryRunwayOwner(c: any, user: any, projectId: number): Promise<number | null> {
  if (!holdsLicence(user, 'founder') || user.founder_id == null || await isSupportSession(c)) return null;
  const project = await c.env.DB.prepare('SELECT founder_id FROM projects WHERE id = ?').bind(projectId).first() as { founder_id: number | null } | null;
  return project?.founder_id === user.founder_id ? Number(user.id) : null;
}

export async function auditDeckWrite(c: any, user: any, projectId: number, action: string, summary: string) {
  await logCycleWrite(c.env, { projectId, userId: Number(user.id), cycle: 'raise', module: 'pitch-deck', entityId: null, action, summary });
}

/** Export always follows the venture owner's plan, even when a cofounder exports. */
export async function deckOwnerBrand(env: Env, projectId: number) {
  const owner = await env.DB.prepare("SELECT u.id, u.role, u.subscription_tier FROM users u JOIN projects p ON p.founder_id = u.founder_id WHERE p.id = ? AND u.role = 'founder' ORDER BY u.id LIMIT 1").bind(projectId).first<any>();
  // Missing ownership never inherits a more generous exporter's plan.
  return getDeckBrand(env, owner || { id: 0, role: 'founder', subscription_tier: 'free' } as any);
}

const decks = new Hono<{ Bindings: Env }>();

const MIGRATED = new WeakMap<object, boolean>();
export async function ensureSchema(env: Env): Promise<void> {
  if (MIGRATED.get(bindingKey(env))) return;
  const stmts = [
    `CREATE TABLE IF NOT EXISTS pitch_decks (
       id INTEGER PRIMARY KEY AUTOINCREMENT,
       project_id INTEGER NOT NULL,
       version INTEGER NOT NULL DEFAULT 1,
       slides TEXT NOT NULL,
       title TEXT,
       is_current INTEGER DEFAULT 1,
       created_by INTEGER,
       created_at TEXT DEFAULT (datetime('now'))
     )`,
    `CREATE UNIQUE INDEX IF NOT EXISTS idx_decks_project ON pitch_decks(project_id, version)`,
    `CREATE UNIQUE INDEX IF NOT EXISTS idx_decks_one_current ON pitch_decks(project_id) WHERE is_current = 1`,
    `CREATE INDEX IF NOT EXISTS idx_decks_current ON pitch_decks(project_id, is_current)`,
    // Migration 498 (D767): a "Fill from project" proposal, never a version until kept; theme_json is migration 202612100157 (D8770-p4).
    `CREATE TABLE IF NOT EXISTS pitch_deck_proposals (
       id INTEGER PRIMARY KEY AUTOINCREMENT,
       project_id INTEGER NOT NULL,
       base_deck_id INTEGER NOT NULL,
       slides TEXT NOT NULL,
       title TEXT,
       method_id TEXT,
       created_by INTEGER,
       created_at TEXT DEFAULT (datetime('now')),
       theme_json TEXT
     )`,
    `CREATE INDEX IF NOT EXISTS idx_deck_proposals_project ON pitch_deck_proposals(project_id, id)`,
    // One-time share tokens: stores SHA-256(token), atomic-claim on read.
    `CREATE TABLE IF NOT EXISTS pitch_deck_share_tokens (
       id INTEGER PRIMARY KEY AUTOINCREMENT,
       deck_id INTEGER NOT NULL,
       token_hash TEXT NOT NULL UNIQUE,
       expires_at TEXT NOT NULL,
       used_at TEXT,
       view_limit INTEGER DEFAULT 1,
       view_count INTEGER NOT NULL DEFAULT 0,
       last_viewed_at TEXT,
       revoked_at TEXT,
       created_by INTEGER,
       created_at TEXT DEFAULT (datetime('now')),
       -- Migration 463 (D691): a fresh table matches an upgraded one.
       prospect_id INTEGER REFERENCES raise_prospects(id) ON DELETE SET NULL,
       investor_label TEXT,
       allow_download INTEGER NOT NULL DEFAULT 1 CHECK (allow_download IN (0, 1)),
       allow_forwarding INTEGER NOT NULL DEFAULT 1 CHECK (allow_forwarding IN (0, 1)),
       bound_viewer_hash TEXT,
       -- Migration 567 (D902): the NDA gate and what the link includes.
       nda_required INTEGER NOT NULL DEFAULT 0 CHECK (nda_required IN (0, 1)),
       include_json TEXT
     )`,
    `CREATE INDEX IF NOT EXISTS idx_deck_share_hash ON pitch_deck_share_tokens(token_hash)`,
    // Task #53 — per-impression telemetry surfaced in the Engagement panel.
    `CREATE TABLE IF NOT EXISTS deck_share_views (
       id INTEGER PRIMARY KEY AUTOINCREMENT,
       share_token_id INTEGER NOT NULL,
       deck_id INTEGER NOT NULL,
       ip_hash TEXT,
       ua_fingerprint TEXT,
       read_seconds INTEGER NOT NULL DEFAULT 0,
       created_at TEXT DEFAULT (datetime('now')),
       updated_at TEXT
     )`,
    `CREATE INDEX IF NOT EXISTS idx_deck_share_views_deck ON deck_share_views(deck_id, created_at)`,
    `CREATE INDEX IF NOT EXISTS idx_deck_share_views_tok ON deck_share_views(share_token_id)`,
  ];
  for (const s of stmts) {
    try { await env.DB.prepare(s).run(); } catch (e: any) { console.error('decks schema:', e?.message); }
  }
  // Lazy column bootstrap for older deployments where the share token
  // table predates Task #53. D1 has no ADD COLUMN IF NOT EXISTS; we
  // probe with PRAGMA and ALTER on demand.
  try {
    const cols = await env.DB.prepare(`PRAGMA table_info(pitch_deck_share_tokens)`).all<any>();
    const have = new Set(((cols.results || []) as any[]).map((r) => String(r.name)));
    if (!have.has('view_limit')) {
      try { await env.DB.prepare(`ALTER TABLE pitch_deck_share_tokens ADD COLUMN view_limit INTEGER DEFAULT 1`).run(); } catch {}
    }
    if (!have.has('view_count')) {
      try { await env.DB.prepare(`ALTER TABLE pitch_deck_share_tokens ADD COLUMN view_count INTEGER NOT NULL DEFAULT 0`).run(); } catch {}
    }
    if (!have.has('last_viewed_at')) {
      try { await env.DB.prepare(`ALTER TABLE pitch_deck_share_tokens ADD COLUMN last_viewed_at TEXT`).run(); } catch {}
    }
    // Migration 248 — task #196. Until this column existed a share link could
    // not be withdrawn: four ways to run out on its own and no way for its
    // owner to end it.
    if (!have.has('revoked_at')) {
      try { await env.DB.prepare(`ALTER TABLE pitch_deck_share_tokens ADD COLUMN revoked_at TEXT`).run(); } catch {}
    }
    // Migration 463 — D691: the investor a link was made for and its two
    // settings. Both settings default to 1, so an older link behaves as before.
    const add463: Array<[string, string]> = [
      ['prospect_id', `ALTER TABLE pitch_deck_share_tokens ADD COLUMN prospect_id INTEGER REFERENCES raise_prospects(id) ON DELETE SET NULL`],
      ['investor_label', `ALTER TABLE pitch_deck_share_tokens ADD COLUMN investor_label TEXT`],
      ['allow_download', `ALTER TABLE pitch_deck_share_tokens ADD COLUMN allow_download INTEGER NOT NULL DEFAULT 1 CHECK (allow_download IN (0, 1))`],
      ['allow_forwarding', `ALTER TABLE pitch_deck_share_tokens ADD COLUMN allow_forwarding INTEGER NOT NULL DEFAULT 1 CHECK (allow_forwarding IN (0, 1))`],
      ['bound_viewer_hash', `ALTER TABLE pitch_deck_share_tokens ADD COLUMN bound_viewer_hash TEXT`],
      // Migration 567 — D902: the NDA gate and what the link includes.
      ['nda_required', `ALTER TABLE pitch_deck_share_tokens ADD COLUMN nda_required INTEGER NOT NULL DEFAULT 0 CHECK (nda_required IN (0, 1))`],
      ['include_json', `ALTER TABLE pitch_deck_share_tokens ADD COLUMN include_json TEXT`],
      // Migration 738 — D1565: the variant a link opens and its recipient watermark.
      ['variant_id', `ALTER TABLE pitch_deck_share_tokens ADD COLUMN variant_id INTEGER REFERENCES deck_variants(id) ON DELETE SET NULL`],
      ['watermark_text', `ALTER TABLE pitch_deck_share_tokens ADD COLUMN watermark_text TEXT`],
    ];
    for (const [col, ddl] of add463) {
      if (!have.has(col)) {
        try { await env.DB.prepare(ddl).run(); } catch {}
      }
    }
  } catch {}
  // Migration 539 — D898: what a version records about itself, for the editor.
  await ensureDeckVersionColumns(env);
  // Migration 542 — D897: a New deck proposal's outline and kept cards.
  await ensureProposalOutlineColumns(env);
  // Migration 730 — D1539: the card blobs and each version's card hashes.
  await ensureCardBlobSchema(env);
  MIGRATED.set(bindingKey(env), true);
}

// Task #14 — lazy bootstrap of the projects columns added by migration
// 069. D1 has no `ADD COLUMN IF NOT EXISTS`; we probe PRAGMA and ALTER
// on demand so autofill works in any environment regardless of whether
// `wrangler d1 execute … 069_deck_autofill_fields.sql` has run.
// Mirrors `ensureAdvisorWeekColumn` / `ensureCalendarOAuthSchema`.
let _projectAutofillCols = false;
async function ensureProjectAutofillColumns(env: Env): Promise<void> {
  if (_projectAutofillCols) return;
  try {
    const cols = await env.DB.prepare(`PRAGMA table_info(projects)`).all<any>();
    const have = new Set(((cols.results || []) as any[]).map((r) => String(r.name)));
    const adds: Array<[string, string]> = [
      ['tagline', 'TEXT'],
      ['logo_url', 'TEXT'],
      ['som', 'REAL'],
      ['cac', 'REAL'],
      ['gross_margin_pct', 'REAL'],
      ['contact_email', 'TEXT'],
      ['vision', 'TEXT'],
      ['traction_summary', 'TEXT'],
    ];
    for (const [name, type] of adds) {
      if (have.has(name)) continue;
      try { await env.DB.prepare(`ALTER TABLE projects ADD COLUMN ${name} ${type}`).run(); }
      catch (e: any) {
        // `too many columns on sqlite_altertab` would block here; surface
        // it once so we know to move to a side table (see users-table
        // pattern in user_google_links from migration 065).
        console.error('[decks] ensureProjectAutofillColumns:', name, e?.message);
      }
    }
  } catch {}
  _projectAutofillCols = true;
}

// Task #53 — best-effort hashing of viewer identifiers. Stored
// per-impression so the founder can see "5 views, 12 min read" without
// learning the visitor's IP or UA verbatim. SHA-256(secret || value)
// keyed by JWT_SECRET so the hashes aren't a precomputed-rainbow target.
// ---------------------------------------------------------------------
// Task #2 — short-lived HMAC token for headless export. Browser
// Rendering can't carry the user's cookies/JWT, so we sign a
// scoped {deck_id, exp} payload and expose a public, token-gated
// /api/decks/print-export/:token endpoint that returns the deck JSON.
// The SPA route /deck/print-export/:token consumes the same token to
// drive an unauthenticated render of the live React templates.
// ---------------------------------------------------------------------
// b64url + b64urlDecode are defined later in this file (function-hoisted);
// reused here so we don't duplicate the implementation.
async function deckPrintHmacKey(env: Env): Promise<CryptoKey> {
  const secret = (env as any).JWT_SECRET || 'dev-secret-do-not-use';
  return crypto.subtle.importKey(
    'raw', new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify'],
  );
}
/**
 * D1112 (#2992): what an export asked to carry. The options ride inside the
 * signed payload, so the print page can show the speaker notes only when the
 * founder's own export asked for them; a token without them carries neither.
 */
export type PrintOptions = { notes: boolean; sources: boolean };
const NO_PRINT_OPTIONS: PrintOptions = { notes: false, sources: false };

export async function signDeckPrintToken(env: Env, deckId: number, ttlSec = 180, opts: PrintOptions = NO_PRINT_OPTIONS, imageCopies: ExportImageCopies = {}): Promise<string> {
  const exp = Math.floor(Date.now() / 1000) + ttlSec;
  const flags = `${opts.notes ? 'n' : ''}${opts.sources ? 's' : ''}`;
  const checked = checkedExportImageCopies(imageCopies);
  if (!checked) throw new Error('invalid export image references');
  const suffix = Object.keys(checked).length ? `|${flags}|${JSON.stringify(checked)}` : flags ? `|${flags}` : '';
  const payload = `deck-print|${deckId}|${exp}${suffix}`;
  const key = await deckPrintHmacKey(env);
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(payload));
  return `${b64url(new TextEncoder().encode(payload))}.${b64url(sig)}`;
}
export async function verifyDeckPrintToken(env: Env, token: string): Promise<({ deckId: number; imageCopies?: ExportImageCopies } & PrintOptions) | null> {
  try {
    const [pB64, sB64] = (token || '').split('.');
    if (!pB64 || !sB64) return null;
    const payloadBytes = b64urlDecode(pB64);
    const sigBytes = b64urlDecode(sB64);
    const key = await deckPrintHmacKey(env);
    const ok = await crypto.subtle.verify('HMAC', key, sigBytes, payloadBytes);
    if (!ok) return null;
    const payload = new TextDecoder().decode(payloadBytes);
    const [tag, idStr, expStr, flags = '', copiesText, ...extra] = payload.split('|');
    if (extra.length) return null;
    const imageCopies = copiesText === undefined ? undefined : checkedExportImageCopies(JSON.parse(copiesText));
    if (imageCopies === null) return null;
    if (tag !== 'deck-print' || !idStr || !expStr) return null;
    if (Math.floor(Date.now() / 1000) > Number(expStr)) return null;
    const deckId = parseInt(idStr, 10);
    if (!Number.isFinite(deckId) || deckId <= 0) return null;
    return { deckId, notes: flags.includes('n'), sources: flags.includes('s'), ...(imageCopies ? { imageCopies } : {}) };
  } catch { return null; }
}

async function hashViewerField(env: Env, value: string | null): Promise<string | null> {
  if (!value) return null;
  const secret = (env as any).JWT_SECRET || 'fallback-dev-only';
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${secret}|${value}`));
  const bytes = new Uint8Array(buf);
  let out = '';
  for (let i = 0; i < 8; i++) out += bytes[i].toString(16).padStart(2, '0');
  return out;
}

// Task #16 — must accept *both* the legacy {title,body,bullets,image_url}
// shape AND the new fielded shape { title, subtitle, spec_id, appendix,
// method_id, fields:[{key,label,kind,value,source,edited?}] }. Anything
// else is dropped. Caps prevent runaway sizes.
export function sanitizeSlides(input: any[]): any[] {
  // D1500: every card leaves with a uid, kept from the input when sound.
  return assignCardUids((input || []).slice(0, 60).map((s: any) => {
    const title = String((s?.title || '') as string).trim().slice(0, 120) || 'Slide';
    const sub = s?.subtitle ? String(s.subtitle).trim().slice(0, 200) : null;
    const body = s?.body ? String(s.body).trim().slice(0, 4000) : '';
    const bullets = Array.isArray(s?.bullets)
      ? s.bullets.map((b: any) => String(b).trim().slice(0, 400)).filter((b: string) => !!b).slice(0, 6)
      : [];
    let image_url: string | null = null;
    if (s?.image_url && typeof s.image_url === 'string') {
      const u = sanitizeImageUrl(s.image_url);
      if (u) image_url = u;
    }
    const out: any = { title, subtitle: sub, body, bullets, image_url };
    if (s?.spec_id) out.spec_id = String(s.spec_id).slice(0, 80);
    if (s?.method_id) out.method_id = String(s.method_id).slice(0, 80);
    if (s?.appendix) out.appendix = !!s.appendix;
    if (Array.isArray(s?.fields)) out.fields = sanitizeFields(s.fields);
    // D898: the editor's layout, notes, background and blocks, and (D896,
    // #2675) the card's own binding, so refresh can find it.
    Object.assign(out, sanitizeModel(s, sanitizeImageUrl));
    return out;
  }));
}

// `auto` = computed, non-editable field (e.g. the Cover Lab-activity strip);
// the editor renders it read-only. Must round-trip through persistence or a
// saved deck would silently revert it to an editable paragraph.
const ALLOWED_FIELD_KINDS = new Set(['title', 'subtitle', 'paragraph', 'bullets', 'image', 'metric_grid', 'quote', 'auto']);
function sanitizeFields(input: any[]): any[] {
  // Cap raised from 16 → 32 so per-slide flat-field templates (e.g. the
  // Axal axal_signal slide carries 19 fields after the JSON-blob removal)
  // round-trip cleanly. 32 is still small enough to bound storage.
  return input.slice(0, 32).map((f: any) => {
    const kind = ALLOWED_FIELD_KINDS.has(f?.kind) ? f.kind : 'paragraph';
    const key = String(f?.key || '').slice(0, 64) || 'field';
    const label = String(f?.label || '').slice(0, 80);
    const source = ['data', 'ai', 'placeholder', 'auto'].includes(f?.source) ? f.source : 'data';
    let value: any;
    if (kind === 'bullets') {
      value = Array.isArray(f?.value)
        ? f.value.map((b: any) => String(b).slice(0, 400)).filter(Boolean).slice(0, 16)
        : [];
    } else if (kind === 'metric_grid') {
      // `sub` preserved — Axal cap-table holders encode security+kind in it.
      value = Array.isArray(f?.value)
        ? f.value.slice(0, 16).map((c: any) => {
            const out: any = {
              label: String(c?.label || '').slice(0, 60),
              value: String(c?.value || '').slice(0, 80),
            };
            if (c?.sub != null) out.sub = String(c.sub).slice(0, 120);
            return out;
          })
        : [];
    } else if (kind === 'image') {
      value = f?.value ? sanitizeImageUrl(String(f.value)) : null;
    } else {
      value = String(f?.value || '').slice(0, 4000);
    }
    const out: any = { key, label, kind, value, source };
    if (f?.edited) out.edited = true;
    // Preserve the read-only flag so auto-computed fields stay non-editable
    // after a save/reload round-trip.
    if (f?.readonly) out.readonly = true;
    // D902 — a quote's consent, recorded on the field, is what lets a link carry it.
    if (f?.consent === true) out.consent = true;
    const binding = sanitizeBinding(f?.binding);
    if (binding) out.binding = binding;
    return out;
  });
}

// Task #16 — SSRF guard. Slide images & watermarks are eventually fed
// into Cloudflare Browser Rendering as <img src=…>. Reject anything but
// https:// and refuse RFC1918 / loopback hostnames so a malicious user
// can't make the headless browser request internal services.
function extractDeckMethodId(row: any): string | null {
  try {
    const arr = JSON.parse(row?.slides || '[]');
    for (const s of arr) {
      if (s && typeof s.method_id === 'string' && s.method_id) return s.method_id;
    }
  } catch {}
  return null;
}

/** A deck's field values by key, the first slide's value winning (Task #2's write-back). */
function deckFieldsByKey(slides: unknown[]): Record<string, any> {
  const out: Record<string, any> = {};
  for (const s of Array.isArray(slides) ? slides : []) {
    if (!Array.isArray((s as any)?.fields)) continue;
    for (const f of (s as any).fields) {
      if (f && typeof f.key === 'string' && !(f.key in out)) out[f.key] = f.value;
    }
  }
  return out;
}

/** The Review-the-deal slide's `contact_deal_access_json`, parsed, or null. */
function dealAccessOf(fieldByKey: Record<string, any>): Record<string, any> | null {
  let da: any = fieldByKey['contact_deal_access_json'];
  if (typeof da === 'string') {
    if (!da.trim()) return null;
    try { da = JSON.parse(da); } catch { return null; }
  }
  return da && typeof da === 'object' ? da : null;
}

/** The NDA flag a demo-day deck carries: the legacy field, else the deal-access JSON's; undefined when neither says. */
function slideNda(fieldByKey: Record<string, any>): boolean | undefined {
  const v = fieldByKey['contact_deal_access_nda_required'];
  if (typeof v === 'boolean') return v;
  if (v === 0 || v === 1) return !!v;
  if (v === 'true' || v === 'false') return v === 'true';
  const da = dealAccessOf(fieldByKey);
  return da && typeof da.nda_required === 'boolean' ? da.nda_required : undefined;
}

export function sanitizeImageUrl(input: string | null | undefined): string | null {
  if (!input) return null;
  const raw = String(input).trim();
  if (raw.length > 1000) return null;
  let u: URL;
  try { u = new URL(raw); } catch { return null; }
  if (u.protocol !== 'https:') return null;
  const host = u.hostname.toLowerCase();
  if (
    host === 'localhost' ||
    host === '0.0.0.0' ||
    host === '::1' ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    /^127\./.test(host) ||
    /^10\./.test(host) ||
    /^192\.168\./.test(host) ||
    /^169\.254\./.test(host) ||
    /^172\.(1[6-9]|2\d|3[0-1])\./.test(host)
  ) return null;
  return u.toString();
}



/**
 * D767 — a "Fill from project" proposal as the editor shows it beside the
 * current version. D897: a New deck's proposal also carries its outline and
 * the cards kept so far (migration 542); both are null on any other proposal.
 */
export function rowToProposal(row: any): any {
  let slides: any[] = [];
  try { slides = founderPitchSlides(JSON.parse(row.slides || '[]')); } catch { slides = []; }
  let outline: any = null;
  try { outline = row.outline_json ? JSON.parse(row.outline_json) : null; } catch { outline = null; }
  let kept: number[] | null = null;
  try { kept = row.kept_slides_json ? (JSON.parse(row.kept_slides_json) as unknown[]).filter((x): x is number => Number.isInteger(x)) : null; } catch { kept = null; }
  return {
    id: row.id, project_id: row.project_id, base_deck_id: row.base_deck_id,
    title: row.title, method_id: row.method_id, created_at: row.created_at, slides,
    outline: outline && typeof outline === 'object' ? outline : null, kept,
  };
}

/**
 * D897 §9 (#3659): what a proposal holds now, as one hash: its cards, what is
 * kept and its outline. A write that sends it back as `base_hash` is refused
 * 409 `proposal_changed` when another tab moved the proposal since.
 */
export async function proposalHash(row: any): Promise<string> {
  return contentHash(String(row?.slides ?? '[]'), `${row?.kept_slides_json ?? ''}|${row?.outline_json ?? ''}`);
}

export function founderPitchSlides(slides: any[]): any[] {
  return slides.filter((slide) => slide && typeof slide === 'object').map((slide) => ({ ...slide, fields: Array.isArray(slide.fields) ? slide.fields.map((field: any) => {
    if (!String(field?.key || '').startsWith('vr_')) return field;
    return { ...field, value: field.kind === 'metric_grid' || field.kind === 'bullets' ? [] : field.key === 'vr_sandbox' ? 'false' : 'Not recorded' };
  }) : slide.fields }));
}

export function rowToDeck(row: any, withSlides = true): any {
  const out: any = {
    id: row.id, project_id: row.project_id, version: row.version,
    title: row.title, is_current: !!row.is_current, created_at: row.created_at,
    // D898: who the version is for, its round, its theme and who saved it.
    // A version saved before D898 reads null for each: "Not recorded".
    audience: row.audience ?? null,
    round: row.round_ref ? { uid: row.round_ref, name: row.round_name ?? null } : null,
    theme: themeOfRow(row),
    content_hash: row.content_hash ?? null,
    by: row.created_by != null ? { id: Number(row.created_by), name: row.created_by_name ?? null } : null,
    // D1500: the model this Worker reads and writes; a save must send it back.
    model_version: MODEL_VERSION,
  };
  if (withSlides) {
    // D1500: a version saved before uids reads the same uids every time (`assignCardUids`).
    try { out.slides = assignCardUids(founderPitchSlides(JSON.parse(row.slides || '[]'))); } catch { out.slides = []; }
  }
  return out;
}

/**
 * D898 — a version as someone outside the venture reads it: the share link and
 * the headless print export. The speaker notes, who saved it, and who and which
 * round it was written for stay with the venture; the theme stays, because the
 * cards render on it.
 */
export function publicDeckOf(row: any): any {
  const { audience, round, by, content_hash, ...deck } = rowToDeck(row);
  void audience; void round; void by; void content_hash;
  // D8770-p5 (#8770): which template the theme came from is the venture's, as who saved it is.
  deck.theme = withoutOrigin(deck.theme);
  // D1545 (#3788): a hidden card reaches no reader: not Present, the share page or the print page.
  deck.slides = visibleCards(deck.slides || []).map((s: any) => {
    // D1579 (#3826): a card's status and assignee are the venture's working state, never an outside reader's.
    // D6066 (#6060): the "intentionally qualitative" mark is the founders' note to Review, never a reader's.
    const { notes, status, assignee, voice, qualitative, ...card } = s || {};
    void notes; void status; void assignee; void qualitative;
    // D1569 (#3816): an accepted AI voice-over reaches a reader as its label and model only; the clip plays through a signed link.
    if (voice?.key) card.voice = { label: voice.label, model: voice.model };
    return card;
  });
  // D1546: every reader of a deck (share, present, the print page the PDF and PowerPoint photograph)
  // gets Confidential and each card's footnotes from the one rule (`compliance.ts`).
  deck.compliance = deckCompliance(deck.slides, themeOfRow(row));
  return deck;
}

export function themeOfRow(row: any): any {
  if (!row?.theme_json) return null;
  try { return sanitizeTheme(JSON.parse(row.theme_json), sanitizeImageUrl); } catch { return null; }
}

/** What a version records about itself besides its slides (D898). */
export type VersionMeta = { audience?: string | null; round_ref?: string | null; theme?: any };

/**
 * The audience, round and theme a save asks for, checked: an unknown audience,
 * or a round that is not this venture's, is refused. A field the request
 * leaves out keeps the version's own (`base`).
 */
async function versionMetaOf(env: Env, projectId: number, body: any, base: any): Promise<VersionMeta | string> {
  const has = (k: string) => body && Object.prototype.hasOwnProperty.call(body, k);
  const audience = has('audience') ? body.audience : base?.audience ?? null;
  if (audience != null && !(AUDIENCES as readonly string[]).includes(audience)) return `audience must be one of ${AUDIENCES.join(', ')}`;
  const round_ref = has('round_ref') ? body.round_ref : base?.round_ref ?? null;
  if (round_ref != null) {
    if (typeof round_ref !== 'string' || round_ref.length > 64) return 'round_ref must be a round of this venture';
    const r = await env.DB.prepare('SELECT 1 AS ok FROM raise_rounds WHERE uid = ? AND project_id = ?').bind(round_ref, projectId).first<any>().catch(() => null);
    if (!r) return 'round_ref must be a round of this venture';
  }
  let theme = has('theme') ? body.theme : themeOfRow(base);
  if (theme != null) {
    theme = sanitizeTheme(theme, sanitizeImageUrl);
    if (!theme) return `theme.kind must be one of ${THEME_KINDS.join(', ')}`;
  }
  return { audience, round_ref, theme };
}

/**
 * Adds each version's round name and saver's name, for the deck read and the
 * versions list. A lookup that fails leaves the name null ("Not recorded"); the
 * version itself still reads.
 */
async function withNames(env: Env, rows: any[]): Promise<any[]> {
  const rounds = [...new Set(rows.map((r) => r.round_ref).filter((x) => typeof x === 'string'))];
  const users = [...new Set(rows.map((r) => r.created_by).filter((x) => x != null).map(Number))];
  const roundName = new Map<string, string | null>();
  const userName = new Map<number, string | null>();
  if (rounds.length && rows.length) {
    try {
      const res = await env.DB.prepare(
        `SELECT uid, name FROM raise_rounds WHERE project_id = ? AND uid IN (SELECT value FROM json_each(?))`,
      ).bind(Number(rows[0].project_id), JSON.stringify(rounds)).all<any>();
      for (const r of (res.results || []) as any[]) roundName.set(String(r.uid), r.name ?? null);
    } catch {}
  }
  if (users.length) {
    try {
      const res = await env.DB.prepare('SELECT id, name FROM users WHERE id IN (SELECT value FROM json_each(?))').bind(JSON.stringify(users)).all<any>();
      for (const u of (res.results || []) as any[]) userName.set(Number(u.id), u.name ?? null);
    } catch {}
  }
  return rows.map((r) => ({ ...r, round_name: roundName.get(r.round_ref) ?? null, created_by_name: userName.get(Number(r.created_by)) ?? null }));
}

/**
 * D9438 (#9438): whether saving `row` is the venture's first version: the row is a narrative build's
 * (`deck_area_batches`, class `deck_build`), is not current, and no version of the venture is. Then the save
 * has no base. Any other non-current row is an old version, and saving onto it stays a 409.
 */
export async function firstFromBuild(env: Env, row: { id: number | string; project_id: number | string; is_current: number | string }): Promise<boolean> {
  if (Number(row.is_current) === 1) return false;
  const r = await env.DB.prepare(`SELECT
      (SELECT COUNT(*) FROM pitch_decks WHERE project_id = ? AND is_current = 1) AS current,
      (SELECT COUNT(*) FROM deck_area_batches WHERE deck_id = ? AND class = 'deck_build') AS builds`)
    .bind(Number(row.project_id), Number(row.id)).first<{ current: number; builds: number }>().catch(() => null);
  return !!r && Number(r.current) === 0 && Number(r.builds) > 0;
}

/** #3748: the current row the caller read, not a client-supplied version. */
type DeckVersionBase = { id: number; version: number };

/**
 * D1501 (#3751): the one 409 body for a save that is not on the current
 * version, whether #3748's stale base found it or a stale `If-Match` did: the
 * current version's id, version and `rev`, the server's copy of it, and a plain
 * sentence (`SaveDialog` shows `message`).
 */
export async function versionConflictBody(env: Env, projectId: number) {
  const found = await env.DB.prepare('SELECT * FROM pitch_decks WHERE project_id = ? AND is_current = 1').bind(projectId).first<any>();
  const row = found ? await hydrateSlides(env, found) : null;
  const current: DeckVersionBase | null = row ? { id: Number(row.id), version: Number(row.version) } : null;
  return {
    error: 'deck_version_conflict', code: 'deck_version_conflict',
    message: 'This deck was saved somewhere else. Reload to see the current version.',
    current, rev: current ? current.version : null, server: row ? rowToDeck(row) : null,
  };
}

export async function insertVersion(env: Env, projectId: number, slides: any[], title: string, userId: number | null, meta: VersionMeta = {}, expectedBase?: DeckVersionBase | null): Promise<number> {
  const base = expectedBase === undefined
    ? await env.DB.prepare('SELECT id, version FROM pitch_decks WHERE project_id = ? AND is_current = 1').bind(projectId).first<DeckVersionBase>()
    : expectedBase;
  const stored = founderPitchSlides(slides);
  const theme = meta.theme ?? null;
  const hash = await contentHash(stored, theme);
  // D1539 (#3789): the version also records its cards' hashes, and each card
  // not stored yet becomes one `pitch_card_blobs` row. `slides` is still
  // written in full during the transition. Where migration 730 cannot be
  // reached, the version is written exactly as before.
  const blobs = await ensureCardBlobSchema(env) ? await cardBlobsOf(stored) : null;
  const update = env.DB.prepare('UPDATE pitch_decks SET is_current = 0 WHERE project_id = ? AND is_current = 1 AND id = ? AND version = ?')
    .bind(projectId, base?.id ?? null, base?.version ?? null);
  const metaArgs = [title, userId, meta.audience ?? null, meta.round_ref ?? null, theme ? JSON.stringify(theme) : null, hash] as const;
  // D1 batches are transactional. A stale UPDATE changes no row, so the
  // following INSERT does nothing; MAX(version) is read inside the same batch.
  // With no base, the INSERT writes only while the venture has no current
  // version (D9438: a narrative build's own version is never current, so a
  // venture's first save is not refused for it); a second first save loses.
  // The blobs go in the same batch, after the version and only when it was
  // written (`changes() = 1`), so a prune runs wholly before or after both.
  const results = blobs
    ? await env.DB.batch([
      update,
      env.DB.prepare(`INSERT INTO pitch_decks (project_id, version, slides, title, is_current, created_by, audience, round_ref, theme_json, content_hash, card_hashes)
        SELECT ?, COALESCE(MAX(version), 0) + 1, ?, ?, 1, ?, ?, ?, ?, ?, ?
          FROM pitch_decks WHERE project_id = ?
        HAVING changes() = 1 OR (? IS NULL AND COALESCE(SUM(is_current), 0) = 0)`)
        .bind(projectId, JSON.stringify(stored), ...metaArgs, JSON.stringify(blobs.hashes), projectId, base?.id ?? null),
      env.DB.prepare(`INSERT OR IGNORE INTO pitch_card_blobs (hash, json)
        SELECT json_extract(value, '$[0]'), json_extract(value, '$[1]') FROM json_each(?) WHERE changes() = 1`)
        .bind(JSON.stringify(blobs.blobs)),
    ])
    : await env.DB.batch([
      update,
      env.DB.prepare(`INSERT INTO pitch_decks (project_id, version, slides, title, is_current, created_by, audience, round_ref, theme_json, content_hash)
        SELECT ?, COALESCE(MAX(version), 0) + 1, ?, ?, 1, ?, ?, ?, ?, ?
          FROM pitch_decks WHERE project_id = ?
        HAVING changes() = 1 OR (? IS NULL AND COALESCE(SUM(is_current), 0) = 0)`)
        .bind(projectId, JSON.stringify(stored), ...metaArgs, projectId, base?.id ?? null),
    ]);
  if (Number(results[1]?.meta?.changes) !== 1) {
    throw Response.json(await versionConflictBody(env, projectId), { status: 409 });
  }
  return Number(results[1]?.meta?.last_row_id || 0);
}

// D897 (#2677): POST /generate moved to `routes/deck_new.ts`, where it builds a
// proposal the founder keeps card by card instead of writing a version.

/** GET /api/decks/recommend?project_id=... — suggested method for project. */
decks.get('/recommend', async (c) => {
  const user = await requireAuth(c);
  const pid = parseInt(c.req.query('project_id') || '');
  if (!pid) return c.json({ error: 'project_id required' }, 400);
  let proj: any;
  try {
    await projectOwned(c, user, pid);
    proj = await c.env.DB.prepare('SELECT id, name, sector, stage FROM projects WHERE id = ?')
      .bind(pid).first<any>();
  } catch (e: any) {
    if (e?.message === 'NotFound') return c.json({ error: 'not found' }, 404);
    return c.json({ error: 'forbidden' }, 403);
  }
  const rec = await recommendMethod(c.env, proj || {});
  return c.json(rec);
});

decks.get('/by-project/:pid', async (c) => {
  const user = await requireAuth(c);
  const pid = parseInt(c.req.param('pid'));
  try { await projectOwned(c, user, pid); } catch { return c.json({ error: 'forbidden' }, 403); }
  await ensureSchema(c.env);
  const rows = await c.env.DB.prepare(
    // Read metadata only: historical slide payloads can exceed D1's result limit.
    `SELECT id, project_id, version, title, is_current, created_at,
            created_by, audience, round_ref, content_hash
       FROM pitch_decks WHERE project_id = ? ORDER BY version DESC`
  ).bind(pid).all<any>();
  const proposal = await c.env.DB.prepare(
    'SELECT * FROM pitch_deck_proposals WHERE project_id = ? ORDER BY id DESC LIMIT 1',
  ).bind(pid).first<any>();
  // D1112 (#2992): PD2's Shared links column, each version's links ever made.
  // A count that could not be read is null, with the read's flag, never 0.
  let links: Map<number, number> | null = new Map();
  try {
    const res = await c.env.DB.prepare(
      `SELECT t.deck_id, COUNT(*) AS n FROM pitch_deck_share_tokens t
         JOIN pitch_decks d ON d.id = t.deck_id
        WHERE d.project_id = ? GROUP BY t.deck_id`,
    ).bind(pid).all<{ deck_id: number; n: number }>();
    for (const r of res.results || []) links.set(Number(r.deck_id), Number(r.n));
  } catch (e) {
    console.warn('[decks] shared link counts unreadable', (e as Error).message);
    links = null;
  }
  return c.json({
    versions: (await withNames(c.env, (rows.results ?? []) as any[])).map((r) => ({
      ...rowToDeck(r, false),
      shared_links: links ? links.get(Number(r.id)) ?? 0 : null,
    })),
    shared_links_readable: links !== null,
    // D897 §9 (#3659): a reopened proposal carries its hash, so its writes can say which one they read.
    proposal: proposal ? { ...rowToProposal(proposal), proposal_hash: await proposalHash(proposal) } : null,
  });
});

export async function getDeckRow(env: Env, id: number): Promise<any> {
  const row = await env.DB.prepare('SELECT * FROM pitch_decks WHERE id = ?').bind(id).first<any>();
  if (!row) throw new Error('NotFound');
  // D1539 (#3789): the slides from the version's card hashes; a version saved
  // before migration 730 reads its own `slides`.
  return (await withNames(env, [await hydrateSlides(env, row)]))[0];
}

// ---------------------------------------------------------------------
// Task #2 — public, HMAC-token-gated deck payload for headless export.
// ---------------------------------------------------------------------
// Task #28 — server-bake the founder's REAL Spin-Out cover signal (and
// the rest of the flat dotted-key field map) onto the unauthenticated
// share / print-export read responses. Those viewers can't call the
// authed /projects/:id/spinout-deck endpoint, so without this the print
// page falls back to the template SAMPLE (6→42). We source strictly from
// the PROJECT OWNER's Lab data (resolved via projects.founder_id → users),
// never the viewer, mirroring POST /projects/:id/spinout-deck. Any failure
// returns null so the viewer degrades to the sample instead of erroring.
// ---------------------------------------------------------------------
/** A malformed readiness card never discards unrelated public deck fields. */
export function founderSpinoutFields(fields: Record<string, string>): Record<string, string> {
  const safe = { ...fields };
  if ('validation.cards_json' in safe) {
    let cards: unknown;
    try { cards = JSON.parse(safe['validation.cards_json']); } catch { /* unreadable card data */ }
    safe['validation.cards_json'] = JSON.stringify(Array.isArray(cards)
      ? cards.filter((card: any) => Array.isArray(card) && !/axal\s+score/i.test(String(card[1] || ''))) : []);
  }
  return safe;
}

function bakeSpinoutFields(row: any): Record<string, unknown> | null {
  if (extractDeckMethodId(row) !== 'axal_spinout_demoday') return null;
  // D4595: the saved version is the complete render snapshot. Resolving Lab
  // records or template overrides here made an old/frozen version change after
  // it was saved. The editor already persists every template field in slides.
  return deckFieldsByKey(rowToDeck(row).slides || []);
}

// Drives the SPA route /deck/print-export/:token from inside a
// Cloudflare Browser Rendering session (which carries no auth cookies).
// Returns the same JSON shape as deckGet() so the print page's existing
// template-loading code path works unchanged.
// ---------------------------------------------------------------------
decks.get('/print-export/:token', async (c) => {
  const token = c.req.param('token');
  const v = await verifyDeckPrintToken(c.env, token);
  if (!v) return c.json({ error: 'invalid_or_expired_token' }, 403);
  await ensureSchema(c.env);
  let row = await c.env.DB.prepare('SELECT * FROM pitch_decks WHERE id = ?').bind(v.deckId).first<any>();
  if (!row) return c.json({ error: 'not_found' }, 404);
  if (v.imageCopies) {
    let slides: any[] = [];
    try { slides = JSON.parse(row.slides || '[]'); } catch { /* unreadable stored slides render empty */ }
    row = { ...row, slides: JSON.stringify(await applyExportImageCopies(c.env, Number(row.project_id), Array.isArray(slides) ? slides : [], v.imageCopies, c.req.url)) };
  }
  const methodId = extractDeckMethodId(row);
  let projectName: string | null = null;
  try {
    const pr = await c.env.DB.prepare('SELECT name FROM projects WHERE id = ?').bind(Number(row.project_id)).first<any>();
    if (pr?.name) projectName = String(pr.name).slice(0, 200);
  } catch {}
  return c.json({
    ...printDeckOf(row, v),
    method_id: methodId,
    project_id: Number(row.project_id) || null,
    project_name: projectName,
    spinout_fields: bakeSpinoutFields(row),
  });
});

/**
 * D1112 (#2992) — the version the headless export renders: the public deck,
 * plus what the export asked to carry. With notes, each card's speaker notes
 * (null where it has none); with sources, the Sources appendix the HTML file
 * carries (`sourceLines`, `aiCards`). Without them, neither, as before.
 */
export function printDeckOf(row: any, opts: PrintOptions): any {
  const deck = publicDeckOf(row);
  const full = rowToDeck(row);
  if (opts.notes) {
    // D1545: by uid, so a hidden card left out of the public deck never shifts a card's notes onto the next.
    const byUid = new Map((full.slides || []).map((s: any) => [s?.uid, s]));
    deck.slides = deck.slides.map((card: any) => {
      const notes = String((byUid.get(card?.uid) as any)?.notes ?? '').trim();
      return { ...card, notes: notes || null };
    });
  }
  deck.export_options = { notes: opts.notes, sources: opts.sources };
  const shown = visibleCards(full.slides || []);
  if (opts.sources) deck.sources_appendix = { lines: sourceLines(shown), ai: aiCards(shown) };
  return deck;
}

decks.get('/share/:token', async (c) => {
  const token = c.req.param('token');
  let payload: any;
  try { payload = await verifySignedToken(c.env, token); }
  catch (e: any) {
    // Expired signed tokens are functionally "gone" — return 410 so
    // viewer pages can show a "share link expired" state distinct from
    // an outright invalid signature (which stays 403).
    if (/expired/i.test(String(e?.message || ''))) {
      return closedLink(c, 'share link has expired', await expiredTokenDeckId(c.env, token));
    }
    return refuse(c, 403, { code: 'forbidden', message: 'This share link is not valid.', raw: e });
  }
  const m = /^deck:(\d+):v(\d+)$/.exec(String(payload?.k || ''));
  if (!m) return c.json({ error: 'bad token scope' }, 400);
  await ensureSchema(c.env);
  // D691 decision 5 — forwarding off binds the first browser. Checked before
  // the claim, so a refused browser uses no view.
  const bind = await bindShareViewer(c, await sha256Hex(token));
  if (bind.refused) return refuse(c, 403, { code: 'forwarding_off', message: SHARE_SENT_TO_SOMEONE_ELSE });
  // D902 — the link's NDA and what it includes. With the NDA required, a live
  // link sends no card, and uses no view, until the person opening it has
  // accepted the NDA on this link; the gate carries only what the NDA names.
  const link = await c.env.DB.prepare(
    'SELECT * FROM pitch_deck_share_tokens WHERE token_hash = ?',
  ).bind(await sha256Hex(token)).first<{ id: number; nda_required: number | null; include_json: string | null; prospect_id: number | null; investor_label: string | null; variant_id?: number | null; watermark_text?: string | null }>();
  const ndaRequired = Number(link?.nda_required ?? 0) === 1;
  // D1564 (#3811): a published link asks for the reader's email first, and
  // sends no card and uses no view until this browser has given one. While
  // public views are off (owner decision T) the gate is always on.
  // D4086: a published link stands only while its round allows it; a round
  // recorded under any exemption but 506(c) leaves it a private link.
  const storedPublish = publishOf(link?.include_json);
  const published = storedPublish && await (await import('./deck_publish')).linkStandsFor(c.env, parseInt(m[1])) ? storedPublish : null;
  if (link && published && gateFor(published) === 'email' && await shareLinkLive(c.env, await sha256Hex(token), bind.viewerHash)) {
    const { emailGatePassed, emailGateAnswer } = await import('./deck_publish');
    if (!(await emailGatePassed(c.env, c.req.header('cookie'), Number(link.id)))) {
      if (bind.setCookie) c.header('Set-Cookie', bind.setCookie);
      return c.json(await emailGateAnswer(c.env, parseInt(m[1])));
    }
  }
  if (link && ndaRequired && await shareLinkLive(c.env, await sha256Hex(token), bind.viewerHash)) {
    const gate = await ndaGate(c, Number(link.id), parseInt(m[1]));
    if (gate) {
      if (bind.setCookie) c.header('Set-Cookie', bind.setCookie);
      return c.json(gate);
    }
  }
  // Task #53 — atomic claim against view_limit. Increment view_count
  // only when there is capacity left and the token hasn't expired.
  // D1's meta.changes tells us if THIS request consumed a view slot.
  const h = await sha256Hex(token);
  const claim = await c.env.DB.prepare(
    `UPDATE pitch_deck_share_tokens
        SET view_count = view_count + 1,
            last_viewed_at = datetime('now'),
            used_at = CASE WHEN view_limit IS NOT NULL AND view_count + 1 >= view_limit THEN datetime('now') ELSE used_at END
      WHERE token_hash = ?
        AND (view_limit IS NULL OR view_count < view_limit)
        AND used_at IS NULL
        AND datetime(expires_at) > datetime('now')
        -- Task #196. Revoking sets expires_at too, so this predicate is
        -- belt-and-braces, deliberately: without it the guarantee would depend on
        -- two writes both landing, and a revoke that set revoked_at and failed to
        -- set expires_at would leave the link live while the panel reported it
        -- dead. It costs nothing on a row already fetched by unique index.
        AND revoked_at IS NULL
        -- D691 decision 5 — the live-link predicate's browser clause, so a claim
        -- can never use a view for a browser the link is not bound to.
        AND (allow_forwarding = 1 OR bound_viewer_hash = ?)`
  ).bind(h, bind.viewerHash).run();
  const changes = Number((claim as any)?.meta?.changes || 0);
  if (changes !== 1) {
    // Distinguish expired/exhausted (410 Gone) from never-existed (403).
    const tokRow = await c.env.DB.prepare(
      `SELECT id, view_count, view_limit, expires_at FROM pitch_deck_share_tokens WHERE token_hash = ?`
    ).bind(h).first<any>();
    if (!tokRow) return c.json({ error: 'share link is invalid' }, 403);
    return closedLink(c, 'share link is no longer valid', parseInt(m[1]));
  }
  const id = parseInt(m[1]);
  const row = await c.env.DB.prepare('SELECT * FROM pitch_decks WHERE id = ?').bind(id).first<any>();
  if (!row) return c.json({ error: 'deck not found' }, 404);

  // Log the impression. ip_hash & ua_fingerprint are SHA-256(secret||v)
  // truncated to 16 hex chars — enough to distinguish unique viewers in
  // the Engagement panel without storing raw PII.
  const tokRow = await c.env.DB.prepare(
    `SELECT id FROM pitch_deck_share_tokens WHERE token_hash = ?`
  ).bind(h).first<any>();
  const ip = c.req.header('cf-connecting-ip') || c.req.header('x-forwarded-for') || '';
  const ua = c.req.header('user-agent') || '';
  const ipHash = await hashViewerField(c.env, ip || null);
  const uaHash = await hashViewerField(c.env, ua || null);
  let viewId: number | null = null;
  try {
    const ins = await c.env.DB.prepare(
      `INSERT INTO deck_share_views (share_token_id, deck_id, ip_hash, ua_fingerprint, read_seconds)
       VALUES (?, ?, ?, ?, 0)`
    ).bind(Number(tokRow?.id) || 0, id, ipHash, uaHash).run();
    viewId = Number((ins as any)?.meta?.last_row_id || 0) || null;
  } catch {}

  // view_id is returned so the viewer can heartbeat read-time updates.
  // Task #6 — surface method_id + project_id + project_name at the top
  // level so the viewer can route to the right template renderer AND
  // render category-aware CTA copy without a second authed roundtrip.
  // method_id is extracted from the stamped slide blob via the same
  // helper /apply-method writes (and which the frontend already falls
  // back through), so a legacy deck saved before /apply-method (no
  // slide-level method_id) still surfaces null and the viewer renders
  // the generic fallback.
  const methodId = extractDeckMethodId(row);
  let projectName: string | null = null;
  try {
    const pr = await c.env.DB.prepare('SELECT name FROM projects WHERE id = ?').bind(Number(row.project_id)).first<any>();
    if (pr?.name) projectName = String(pr.name).slice(0, 200);
  } catch {}
  if (bind.setCookie) c.header('Set-Cookie', bind.setCookie);
  // D902 — only what the link includes leaves the Worker (`shareInclude.ts`).
  // D1586 (#3833): proof sits behind the NDA, so a link without one carries no `proof_ref`.
  const stored = parseShareInclude(link?.include_json);
  const included = { ...stored, evidence: stored.evidence && ndaRequired };
  // D898's public fields (no audience, round, author or hash), with the cards
  // as the link includes them: speaker notes go only with notes on.
  // D1565 (#3812): a link made with a variant opens the master's own cards in the variant's order.
  let cards = rowToDeck(row).slides;
  if (link?.variant_id) {
    try {
      const v = await c.env.DB.prepare('SELECT slide_order_json FROM deck_variants WHERE id = ? AND deck_id = ?').bind(Number(link.variant_id), id).first<{ slide_order_json: string }>();
      const order = v ? cleanOrder(cards, JSON.parse(v.slide_order_json || '[]')) : null;
      if (order) cards = variantSlides(cards, order);
    } catch { /* an unreadable variant opens the master as it is */ }
  }
  const sharedSlides = await withVoiceLinks(c.env, shareSlides(cards, included, await shareGatesFor(c.env, Number(row.project_id))), Number(row.project_id));
  return c.json({
    ...publicDeckOf(row),
    // D1507: quotes and logos go out only with the consent or permission the venture's records hold.
    // D1569 (#3816): a card's AI voice-over goes out as a signed link only, after every gate above passed.
    slides: sharedSlides,
    // D1565: who the link was made for, drawn over every card ("Prepared for …").
    watermark: link?.watermark_text ?? null,
    view_id: viewId,
    method_id: methodId,
    project_id: Number(row.project_id) || null,
    project_name: projectName,
    // Derived from the already-filtered saved cards, so template rendering
    // cannot reintroduce a quote, figure or cap-table field the link excluded.
    spinout_fields: shareSpinoutFields(extractDeckMethodId(row) === 'axal_spinout_demoday' ? deckFieldsByKey(sharedSlides) : null),
    // D691 decision 5 — the viewer hides Save as PDF when this is false. It
    // does not stop a screenshot or the browser's own print.
    allow_download: bind.allowDownload,
    nda_required: ndaRequired,
    // D1564: a link published as a page, and the gate it applies; null for an investor's own link.
    published: published ? { gate: gateFor(published) } : null,
    // D902 — a studio link names its investor and offers no deal pack (bug 12; `deck_share_actions.ts`).
    offers_deal_pack: !(link && (link.prospect_id != null || String(link.investor_label || '').trim() !== '')),
    included,
    // A link is frozen to the version it was made from (D902; the token's scope).
    frozen: { version: Number(row.version), as_of: row.created_at ?? null },
  });
});

/** D902 — PD22: a link that is no longer open says so, names the venture to ask, and shows nothing from the deck. */
export const SHARE_LINK_CLOSED = 'This link is no longer open.';
export const shareLinkAsk = (venture: string | null) => (venture ? `Ask ${venture} for a new one.` : 'Ask the venture for a new one.');

async function closedLink(c: any, error: string, deckId: number | null) {
  const env: Env = c.env;
  let venture: string | null = null;
  if (deckId) {
    try {
      const r = await env.DB.prepare('SELECT p.name FROM pitch_decks d JOIN projects p ON p.id = d.project_id WHERE d.id = ?')
        .bind(deckId).first<{ name: string | null }>();
      if (r?.name) venture = String(r.name).slice(0, 200);
    } catch { /* the card still says the link is closed */ }
  }
  return c.json({ error, code: 'link_closed', message: SHARE_LINK_CLOSED, venture, ask: shareLinkAsk(venture) }, 410);
}

/**
 * D902 — the NDA gate's answer, or null when this person accepted the NDA on
 * this link (`deck_share_conversions` 'nda_signed', written by
 * `POST /share/:token/nda`). It names the venture and the version, and sends
 * no card: the text is read from `GET /share/:token/nda`.
 */
export async function ndaGate(c: any, linkId: number, deckId: number) {
  const env: Env = c.env;
  let userId: number | null = null;
  try { userId = Number((await requireAuth(c)).id) || null; } catch { /* not signed in: the gate asks them to */ }
  if (userId) {
    try {
      const { ensureDeckShareConversionSchema } = await import('./deck_share_actions');
      await ensureDeckShareConversionSchema(env);
      const ok = await env.DB.prepare(
        "SELECT 1 AS ok FROM deck_share_conversions WHERE share_token_id = ? AND user_id = ? AND type = 'nda_signed' LIMIT 1",
      ).bind(linkId, userId).first<{ ok: number }>();
      if (ok) return null;
    } catch (e) {
      // An acceptance that cannot be read is not one: the gate stays shut.
      console.error('[decks share] NDA acceptance unreadable', (e as Error).message);
    }
  }
  const deck = await env.DB.prepare(
    'SELECT d.version, d.title, d.created_at, p.name AS project_name FROM pitch_decks d LEFT JOIN projects p ON p.id = d.project_id WHERE d.id = ?',
  ).bind(deckId).first<{ version: number; title: string | null; created_at: string | null; project_name: string | null }>();
  return {
    gate: 'nda',
    nda_required: true,
    nda_accepted: false,
    signed_in: userId != null,
    project_name: deck?.project_name ? String(deck.project_name).slice(0, 200) : null,
    title: deck?.title ?? null,
    frozen: { version: deck ? Number(deck.version) : null, as_of: deck?.created_at ?? null },
  };
}

/**
 * POST /api/decks/share/:token/heartbeat — viewer pings read-time so
 * the Engagement panel can show "12 min read". Capped at 2h per view
 * row to prevent runaway counters from a tab left open overnight.
 */
decks.post('/share/:token/heartbeat', async (c) => {
  const token = c.req.param('token');
  let payload: any;
  try { payload = await verifySignedToken(c.env, token); } catch { return c.json({ ok: false }, 200); }
  const m = /^deck:(\d+):v(\d+)$/.exec(String(payload?.k || ''));
  if (!m) return c.json({ ok: false }, 200);
  const body = await c.req.json().catch(() => ({} as any));
  const viewId = parseInt(body?.view_id);
  const seconds = Math.min(7200, Math.max(0, Number(body?.seconds) || 0));
  if (!viewId || !seconds) return c.json({ ok: true });
  await ensureSchema(c.env);
  // D691 decision 5 — the same live-link predicate as the share read.
  const live = await shareLinkLive(c.env, await sha256Hex(token), await viewerHashOf(c));
  if (!live) return c.json({ ok: false }, 200);
  // D1573 (#3820): "Time per slide" off keeps visit counts only. The share read wrote the view (the count);
  // nothing more is stored for this link: no read seconds, no seconds per card.
  const link = await c.env.DB.prepare('SELECT id, deck_id, include_json, variant_id FROM pitch_deck_share_tokens WHERE id = ?')
    .bind(live.id).first<{ id: number; deck_id: number; include_json: string | null; variant_id: number | null }>();
  if (!timePerSlideOn(link?.include_json)) return c.json({ ok: true, counts_only: true });
  // D4598: the view must be this link's own visit. A view id from another link of the deck is no beat of this one:
  // nothing is written to that visit (its seconds, its cards, its signals).
  const own = await c.env.DB.prepare('SELECT id FROM deck_share_views WHERE id = ? AND deck_id = ? AND share_token_id = ?')
    .bind(viewId, parseInt(m[1]), live.id).first<{ id: number }>();
  if (!own) return c.json({ ok: false }, 200);
  try {
    await c.env.DB.prepare(
      `UPDATE deck_share_views
          SET read_seconds = MIN(7200, ?),
              updated_at = datetime('now')
        WHERE id = ? AND deck_id = ? AND read_seconds < ?`
    ).bind(seconds, viewId, parseInt(m[1]), seconds).run();
  } catch {}
  // D663 — seconds on each slide, as the viewer's running totals. Each is
  // capped so a view's slides never add up to more than its read time.
  const totals = slideTotals(body?.slides);
  for (const [slide, slideSeconds] of totals) {
    try { await recordSlideSeconds(c.env, viewId, parseInt(m[1]), slide, slideSeconds); } catch {}
  }
  // D1500: and the card each slide is, by uid. D1573: read against the cards as this link sends them (its
  // variant's order, less what it leaves out), so a place on a tailored link names the right card.
  await recordSlideCardUids(c.env, viewId, parseInt(m[1]), totals.map(([slide]) => slide), async () => {
    const row = await c.env.DB.prepare('SELECT * FROM pitch_decks WHERE id = ?').bind(parseInt(m[1])).first<any>();
    return row ? linkSentCards(c.env, row, link) : [];
  });
  // D1568 (#3815): a read view of a prospect's link may signal a first view, a revisit or the ask reached.
  try {
    const { recordViewSignals } = await import('../services/raiseSignals');
    await recordViewSignals(c.env, viewId, parseInt(m[1]), totals.map(([slide]) => slide));
  } catch { /* a signal never fails a heartbeat */ }
  return c.json({ ok: true });
});

/** The slide order a variant names (D1565), by its row id or its uid; null with none, or one that cannot be read. */
async function variantOrderOf(env: Env, cards: any[], deckId: number, by: { id?: number | null; uid?: string | null }): Promise<number[] | null> {
  try {
    const v = by.id
      ? await env.DB.prepare('SELECT slide_order_json FROM deck_variants WHERE id = ? AND deck_id = ?').bind(Number(by.id), deckId).first<{ slide_order_json: string }>()
      : by.uid
        ? await env.DB.prepare('SELECT slide_order_json FROM deck_variants WHERE uid = ? AND deck_id = ?').bind(String(by.uid), deckId).first<{ slide_order_json: string }>()
        : null;
    return v ? cleanOrder(cards, JSON.parse(v.slide_order_json || '[]')) : null;
  } catch { return null; /* an unreadable variant opens the master as it is */ }
}

/**
 * D1573 (#3820): the cards a link sends, in the order its reader sees them: the
 * version's cards with their uids, in the link's variant order (D1565), less the
 * cards it leaves out (`shareSlides`). The share read sends the same list, so a
 * reader's slide place maps to one card here.
 */
export async function linkSentCards(env: Env, deckRow: any, link: { variant_id?: number | null; include_json?: string | null } | null): Promise<any[]> {
  const cards = rowToDeck(deckRow).slides || [];
  const order = link?.variant_id ? await variantOrderOf(env, cards, Number(deckRow.id), { id: Number(link.variant_id) }) : null;
  return shareSlides(order ? variantSlides(cards, order) : cards, parseShareInclude(link?.include_json));
}

/**
 * D4598 (#4598) part 2 — the effective content Share or Export is about to send, for the
 * check before it sends it: for a proposed link (not yet made), the SAME selection
 * `linkSentCards` computes for a persisted one — a variant and "what is included" — so
 * the check the dialog runs and the card a reaction later attributes to never drift
 * apart; for Export, the cards a hidden-card-dropping export carries (`exportDeckOf`'s
 * own rule — only a hidden card is ever left out; the two "include" options add text
 * elsewhere, never drop a card).
 */
export async function effectiveSlidesFor(env: Env, deckRow: any, opts: { kind: 'share' | 'export'; variantUid?: string | null; include?: Partial<ShareInclude> }): Promise<any[]> {
  const cards = rowToDeck(deckRow).slides || [];
  if (opts.kind === 'export') return visibleCards(cards);
  const order = opts.variantUid ? await variantOrderOf(env, cards, Number(deckRow.id), { uid: opts.variantUid }) : null;
  // D8771 part 4: with the venture's consents and permissions, as the share read serves them; without them the preview left out a quote or logo the link sends.
  return shareSlides(order ? variantSlides(cards, order) : cards, parseShareInclude(opts.include), await shareGatesFor(env, Number(deckRow.project_id)));
}

/** D895: unknown counts and an unlimited cap are distinct from measured zero. One rule, shared with the link records (D1111). */
export { deckShareMetrics };

/**
 * GET /api/decks/:id/engagement — founder-facing roll-up of share-link
 * activity for the Engagement panel. Returns active tokens + per-view
 * impressions (hashed identifiers only) so the founder can answer
 * "did anyone read it?" without leaking IPs.
 */
decks.get('/:id/engagement', async (c) => {
  const user = await requireAuth(c);
  const id = parseInt(c.req.param('id'));
  if (!Number.isFinite(id)) return c.json({ error: 'bad id' }, 400);
  await ensureSchema(c.env);
  let row: any;
  try { row = await getDeckRow(c.env, id); } catch { return c.json({ error: 'not found' }, 404); }
  try { await projectOwned(c, user, Number(row.project_id)); }
  catch { return c.json({ error: 'forbidden' }, 403); }
  const tokens = await c.env.DB.prepare(
    `SELECT id, expires_at, used_at, view_limit, view_count, last_viewed_at,
            revoked_at, created_at
       FROM pitch_deck_share_tokens
      WHERE deck_id = ?
      ORDER BY created_at DESC
      LIMIT 50`
  ).bind(id).all<any>();
  const views = await c.env.DB.prepare(
    `SELECT id, share_token_id, ip_hash, ua_fingerprint, read_seconds, created_at, updated_at
       FROM deck_share_views
      WHERE deck_id = ?
      ORDER BY created_at DESC
      LIMIT 200`
  ).bind(id).all<any>();
  const tokRows = (tokens.results || []) as any[];
  const viewRows = (views.results || []) as any[];
  const totalRead = viewRows.reduce((acc, v) => acc + (Number(v.read_seconds) || 0), 0);

  // Task #6 — surface conversion funnel alongside the existing view
  // metrics. We aggregate by type and join the latest conversion per
  // view so the engagement panel can render a per-view badge.
  let convAgg: Record<string, number> | null = {};
  const convByView = new Map<number, string>();
  try {
    const { ensureDeckShareConversionSchema } = await import('./deck_share_actions');
    await ensureDeckShareConversionSchema(c.env);
    const convRows = await c.env.DB.prepare(
      `SELECT view_id, type, created_at
         FROM deck_share_conversions
        WHERE deck_id = ?
        ORDER BY created_at ASC`
    ).bind(id).all<any>();
    for (const r of (convRows.results || []) as any[]) {
      convAgg[r.type] = (convAgg[r.type] || 0) + 1;
      if (r.view_id) convByView.set(Number(r.view_id), String(r.type));
    }
  } catch (e) {
    convAgg = null;
    console.error('[decks engagement] conversion aggregation failed', (e as Error).message);
  }

  // D902 — PD19 for this version: per-viewer median, seconds per card against
  // the version before, the ask, and each link's investor and settings.
  let analytics: Awaited<ReturnType<typeof shareAnalytics>> | null = null;
  try { analytics = await shareAnalytics(c.env, row); } catch (e) {
    console.error('[decks engagement] share analytics failed', (e as Error).message);
  }
  const linkOf = (shareId: number): LinkAnalytics | null => analytics?.links.get(Number(shareId)) ?? null;

  return c.json({
    deck_id: id,
    total_views: viewRows.length,
    total_read_seconds: viewRows.some(v => v.read_seconds == null) ? null : totalRead,
    last_viewed_at: viewRows[0]?.created_at || null,
    conversions: {
      signups:           convAgg === null ? null : (convAgg.signup ?? 0),
      nda_signed:        convAgg === null ? null : (convAgg.nda_signed ?? 0),
      feedbacks:         convAgg === null ? null : (convAgg.feedback ?? 0),
      deal_pack_opened:  convAgg === null ? null : (convAgg.deal_pack_opened ?? 0),
      deals_signed:      convAgg === null ? null : (convAgg.deal_signed ?? 0),
    },
    shares: tokRows.map((t) => ({
      id: t.id,
      created_at: t.created_at,
      expires_at: t.expires_at,
      ...deckShareMetrics(t),
      last_viewed_at: t.last_viewed_at,
      // Task #196 — `revoked_at` is the one thing `exhausted` cannot express, and
      // withdrawing sets `expires_at` too, so a revoked link looks neither
      // exhausted nor freshly live. Without this field the panel would report
      // "active" for a link the founder just ended, which reads as a failed
      // withdraw. `revoked_at` is also what distinguishes "the owner ended
      // this" from "it ran out" — the reason the column exists.
      revoked_at: t.revoked_at || null,
      // D902 — the investor and settings, null when the analytics could not be read.
      ...(linkOf(t.id) ?? { investor: null, allow_download: null, allow_forwarding: null, nda_required: null, include: null, nda_signed: null }),
    })),
    views: viewRows.map((v) => ({
      id: v.id, share_token_id: v.share_token_id,
      ip_hash: v.ip_hash, ua_fingerprint: v.ua_fingerprint,
      read_seconds: v.read_seconds == null ? null : Number(v.read_seconds),
      created_at: v.created_at, updated_at: v.updated_at,
      conversion: convByView.get(Number(v.id)) || null,
    })),
    analytics: analytics
      ? {
          available: true,
          viewers: analytics.viewers,
          median_seconds_per_viewer: analytics.median_seconds_per_viewer,
          cards: analytics.cards,
          previous: analytics.previous,
          reached_ask: analytics.reached_ask,
        }
      : { available: false, unreadable: true, reason: 'The views on this version could not be read. That is not the same as none.' },
  });
});

// D898 (#2676) — the slide model the editor draws: the grid, the twelve
// layouts as presets, the block kinds, chart types, audiences and themes. The
// editor reads it rather than keeping its own copy, so the two cannot drift.
// Registered before `/:id`, like every single-segment read.
decks.get('/model', async (c) => {
  await requireAuth(c);
  return c.json({
    grid: { cols: GRID_COLS, rows: GRID_ROWS },
    max_blocks: MAX_BLOCKS,
    notes_max: NOTES_MAX,
    layouts: LAYOUTS,
    block_kinds: BLOCK_KINDS,
    // D1538 (#3787): the library's types (pd6, 12), and the two drawn from typed figures beside them.
    chart_types: LIBRARY_CHART_TYPES,
    typed_chart_types: TYPED_CHART_TYPES,
    chart_ranges: CHART_RANGES,
    text_styles: TEXT_STYLES,
    image_tags: IMAGE_TAGS,
    // D903 (#2682): an image's fit, and a background's overlay in the brand ink.
    image_fits: IMAGE_FITS,
    overlays: OVERLAYS,
    video_ratios: VIDEO_RATIOS,
    audiences: AUDIENCES,
    themes: THEME_KINDS,
  });
});

// D898, PD1 and PD8 — the venture's brand kit, which the editor's centre card
// and its Design tab draw on: the newest live landing page's palette, fonts,
// logos and voice. `kit: null` is a venture with no brand kit yet; a read that
// fails is 503, never an empty kit. The inline logo SVG is not sent (the page
// would have to inject it); its URL forms are, through the image guard.
decks.get('/brand-kit', async (c) => {
  const user = await requireAuth(c);
  const pid = Number(c.req.query('project_id'));
  if (!Number.isSafeInteger(pid) || pid <= 0) return c.json({ error: 'project_id required' }, 400);
  try { await projectOwned(c, user, pid); } catch { return c.json({ error: 'forbidden' }, 403); }
  let row: any;
  try {
    row = await c.env.DB.prepare(
      `SELECT name, theme_color, palette_bg, palette_ink, palette_secondary, palette_accent, font_pairing, voice_json,
              logo_url, logo_dark_url, logo_svg, logo_dark_svg, updated_at
         FROM landing_pages WHERE project_id = ? AND archived_at IS NULL ORDER BY id DESC LIMIT 1`,
    ).bind(pid).first<any>();
  } catch (e) {
    console.warn('[decks] brand kit unreadable', (e as Error)?.message);
    return c.json({ error: 'Your brand kit could not be read.', code: 'unreadable' }, 503);
  }
  // D1562 (#3809): the deck's own kit (fonts, palette roles, image style, references, logo), and the fonts it may name.
  let deckKit: Awaited<ReturnType<typeof deckBrandKitFor>> = null;
  try { deckKit = await deckBrandKitFor(c.env, pid); }
  catch (e) {
    console.warn('[decks] deck brand kit unreadable', (e as Error)?.message);
    return c.json({ error: 'Your brand kit could not be read.', code: 'unreadable' }, 503);
  }
  if (!row && !deckKit) return c.json({ project_id: pid, kit: null, font_options: BRAND_FONTS });
  // D1562: the theme a one-click run applies first when a kit exists (AUTO-2), worked out here so the page never re-derives it.
  const pick = brandKitPick(row ? { palette_bg: row.palette_bg, palette_ink: row.palette_ink, palette_accent: row.palette_accent, theme_color: row.theme_color, palette_secondary: row.palette_secondary } : null, deckKit);
  if (!row) return c.json({ project_id: pid, font_options: BRAND_FONTS, pick, kit: { name: null, palette: { bg: null, ink: null, accent: null, secondary: null }, fonts: null, voice: [], logo: { light: null, dark: null, inline: false }, updated_at: deckKit!.updated_at, deck: deckKit } });
  const hex = (v: unknown) => (typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v.trim()) ? v.trim().toLowerCase() : null);
  let voice: string[] = [];
  try {
    const parsed = JSON.parse(row.voice_json || '[]');
    const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.tags) ? parsed.tags : [];
    voice = list.filter((t: unknown) => typeof t === 'string' && t.trim()).map((t: string) => t.trim().slice(0, 40)).slice(0, 8);
  } catch { voice = []; }
  return c.json({
    project_id: pid,
    kit: {
      name: typeof row.name === 'string' ? row.name.slice(0, 120) : null,
      palette: { bg: hex(row.palette_bg), ink: hex(row.palette_ink), accent: hex(row.palette_accent) ?? hex(row.theme_color), secondary: hex(row.palette_secondary) },
      fonts: typeof row.font_pairing === 'string' && row.font_pairing.trim() ? row.font_pairing.trim().slice(0, 120) : null,
      voice,
      logo: { light: sanitizeImageUrl(row.logo_url), dark: sanitizeImageUrl(row.logo_dark_url), inline: Boolean(row.logo_svg || row.logo_dark_svg) },
      updated_at: row.updated_at ?? null,
      deck: deckKit,
    },
    font_options: BRAND_FONTS,
    pick,
  });
});

// D898, PD8c — a video link, checked with its provider before it is placed.
// Only YouTube and Vimeo, only their fixed oEmbed URLs (services/decks/videoLink.ts).
decks.get('/video-link', async (c) => {
  await requireAuth(c);
  const r = await checkVideoLink(c.req.query('url'), sanitizeImageUrl);
  if (r.state === 'ok') return c.json(r);
  if (r.state === 'refused') return c.json({ error: 'Paste a YouTube or Vimeo link.', state: r.state }, 400);
  if (r.state === 'not_found') return c.json({ error: 'That video is not public, or does not exist.', state: r.state }, 404);
  return c.json({ error: 'The video could not be checked just now. Try again.', state: r.state }, 503);
});

decks.get('/methods', async (c) => {
  const user = await requireAuth(c);
  const tier = String((user as any).subscription_tier || 'free').toLowerCase();
  // D4729: the lock follows the same rule as the Raise + Grow gate, so a held licence's bypass never unlocks Founder's premium methods.
  const meetsStudio = userMeetsTier(user, 'studio');
  const items = DECK_METHODS.map((m) => ({
    id: m.id, key: m.key, label: m.label, prompt_hint: m.prompt_hint,
    best_for: m.best_for, slide_count: m.slide_count, premium: !!m.premium,
    category: m.category, ai_fill_hint: m.ai_fill_hint,
    locked: !!m.premium && !meetsStudio,
    fields_from_project: m.fields_from_project,
    fields_from_financials: m.fields_from_financials,
    fields_from_captable: m.fields_from_captable,
    slides: m.slides.map((s) => ({
      id: s.id, title: s.title, appendix: !!s.appendix,
      fields: s.fields.map((f) => ({ key: f.key, label: f.label, kind: f.kind, optional: !!f.optional })),
    })),
  }));
  const brand = await getDeckBrand(c.env, user as any);
  return c.json({
    methods: items,
    premium_method_ids: PREMIUM_METHOD_IDS,
    user_tier: tier,
    can_remove_footer: brand.can_remove_footer,
    // Capability mirrors server-side enforcement in setStudioWatermark
    // (studio tier required; bypass roles do NOT bypass tier here).
    can_upload_watermark: tierCovers(tier, 'studio'),
    watermark_url: brand.watermark_url,
  });
});

decks.get('/brand', async (c) => {
  const user = await requireAuth(c);
  const brand = await getDeckBrand(c.env, user as any);
  return c.json({ brand });
});

decks.get('/:id', async (c) => {
  const user = await requireAuth(c);
  const id = parseInt(c.req.param('id'));
  await ensureSchema(c.env);
  let row: any;
  try { row = await getDeckRow(c.env, id); } catch { return c.json({ error: 'not found' }, 404); }
  try { await projectOwned(c, user, Number(row.project_id)); }
  catch { return c.json({ error: 'forbidden' }, 403); }
  return c.json({ ...rowToDeck(row), spinout_fields: bakeSpinoutFields(row) });
});

decks.put('/:id', async (c) => {
  // Task #16 — free-tier founders may edit non-premium decks. Premium
  // gating is enforced from TRUSTED state: we look up method_id from the
  // currently-stored deck, not the request body, so a malicious client
  // can't omit/replace the method_id to bypass the paywall.
  const user = await requireAuth(c);
  const id = parseInt(c.req.param('id'));
  await ensureSchema(c.env);
  let row: any;
  try { row = await getDeckRow(c.env, id); } catch { return c.json({ error: 'not found' }, 404); }
  try { await projectOwned(c, user, Number(row.project_id), { write: true }); }
  catch { return c.json({ error: 'forbidden' }, 403); }
  const persistedMethod = extractDeckMethodId(row);
  if (persistedMethod && PREMIUM_METHOD_IDS.includes(persistedMethod as any)) {
    try { ensureMethodAllowed(user, persistedMethod, PREMIUM_METHOD_IDS); }
    catch { return c.json({ error: 'paywall', code: 'PAYWALL_PREMIUM_METHOD', method_id: persistedMethod, required_tier: 'studio' }, 402); }
  }
  // D1501 (#3751): `If-Match: <rev>` names the version the editor read (a deck's rev is its version).
  // A stale one is refused before anything is read or written, with the server's copy.
  // D9438 (#9438): a narrative build's version, saved by a venture with no current version, is its first.
  const first = Number(row.is_current) !== 1 && await firstFromBuild(c.env, row);
  const ifMatch = c.req.header('if-match');
  if (ifMatch != null) {
    const rev = revOf(ifMatch);
    if (rev == null) return c.json({ error: 'invalid_if_match', code: 'invalid_if_match', message: 'If-Match must be the version you edited, a whole number.' }, 400);
    if (rev !== Number(row.version) || (Number(row.is_current) !== 1 && !first)) return c.json(await versionConflictBody(c.env, Number(row.project_id)), 409);
  }
  const body = await c.req.json().catch(() => ({} as any));
  // D1500: a save in another model's shape is refused, never stripped: an
  // older editor would drop v2 fields, and a newer one would lose its own.
  if (body?.model_version !== MODEL_VERSION) {
    return c.json({ error: 'upgrade_required', code: 'upgrade_required', model_version: MODEL_VERSION,
      message: 'This editor and the server read decks differently. Reload the page, then save again. Nothing was saved.' }, 409);
  }
  // D898: a save the model cannot keep whole is refused with what is wrong,
  // never trimmed, so no block is lost without the founder being told.
  const problems = modelProblems(body?.slides, sanitizeImageUrl);
  if (problems.length) return c.json({ error: problems[0], code: 'SLIDE_MODEL', problems }, 400);
  const meta = await versionMetaOf(c.env, Number(row.project_id), body, row);
  if (typeof meta === 'string') return c.json({ error: meta, code: 'VERSION_META' }, 400);
  const slides = sanitizeSlides(body?.slides || []);
  // Refuse client-side attempts to escalate a non-premium deck into a
  // premium one via PUT — apply-method is the only way to switch templates.
  for (const s of slides) {
    if (s?.method_id && persistedMethod && s.method_id !== persistedMethod) {
      return c.json({ error: 'method_id may not be changed via PUT — use /apply-method', code: 'METHOD_LOCKED' }, 400);
    }
  }
  if (!slides.length) return c.json({ error: 'slides required' }, 400);
  // D1579 (#3826): a card newly assigned names someone who can work on the deck (D1570's people rule);
  // an assignee kept from the version before is not checked again, so a person who left never blocks a save.
  let priorSlides: unknown[] = [];
  try { priorSlides = JSON.parse(row.slides || '[]'); } catch { priorSlides = []; }
  const assigned = newAssignments(priorSlides, slides);
  if (assigned.length) {
    const people = new Set((await peopleOf(c.env, Number(row.project_id))).map((p) => p.id));
    const stray = assigned.find((a) => !people.has(a.user_id));
    if (stray) return refuse(c, 400, { code: 'assignee_not_on_deck', message: `Card ${stray.index + 1}: assign someone who can work on this deck. Nothing was saved.` });
  }
  // D1543 (#3781): a logo without its customer's permission, or a quote without recorded consent, is refused; nothing is written.
  const gate = await saveGateRefusal(c.env, Number(row.project_id), slides, { prior: priorSlides });
  if (gate) return refuse(c, 409, gate);
  // D1506: an outside image is copied into the venture's storage and the slide names the copy;
  // one that cannot be copied refuses the save, naming it.
  const copy = await copyExternalImages(c.env, { projectId: Number(row.project_id), deckId: Number(row.id), user: { id: Number(user.id), role: user.role }, requestUrl: c.req.url, slides });
  if (!copy.ok) return refuse(c, 422, { code: 'image_not_copied', message: copyRefusalMessage(copy.code), extra: { image_url: copy.image_url, reason: copy.code } });
  slides.splice(0, slides.length, ...copy.slides);
  const title = String(body?.title || row.title || 'Pitch deck').slice(0, 200);
  // D1510 (#3761): a save that changes any card's structure is the editor funnel's first step.
  const structureChanged = structuresChanged(priorSlides, slides);
  const newId = await insertVersion(c.env, Number(row.project_id), slides, title, Number(user.id) || null, meta,
    first ? null : { id: Number(row.id), version: Number(row.version) });
  // Only the save whose version won reaches here: each new assignment is told once.
  if (assigned.length) {
    await notifyAssignments(c.env, { projectId: Number(row.project_id), deckId: Number(newId), by: { id: Number(user.id), name: user.name ?? null }, assigned });
  }

  // Task #2 — Spin-Out Demo Day deck: when the founder edits the
  // Review-the-deal data-room URL or NDA flag inline on the slide,
  // write back to the project columns so the project remains the
  // single source of truth and the next deck version pre-fills. We
  // only touch the project when the slide actually carries a new value
  // (no clobber to null when the field is absent from the payload).
  if (persistedMethod === 'axal_spinout_demoday') {
    try {
      // Slides carry `fields` as an array of {key,value,...} descriptors
      // (see sanitizeFields). Build a key→value lookup across every slide
      // so we don't depend on slide id/spec_id staying stable.
      const fieldByKey = deckFieldsByKey(slides);
      let nextUrl: string | undefined;
      const urlVal = fieldByKey['contact_deal_access_url'];
      if (typeof urlVal === 'string') nextUrl = urlVal.trim();
      const da = dealAccessOf(fieldByKey);
      if (da && typeof da.deal_room_url === 'string' && nextUrl === undefined) nextUrl = da.deal_room_url.trim();
      // D1102 (#2982, migration 608): every save carries the NDA flag the
      // deck was built with, so a value equal to the saved version's is that
      // echo, not a choice. Only a changed value is the founder's choice.
      let savedSlides: unknown[] = [];
      try { savedSlides = JSON.parse(row.slides || '[]'); } catch { savedSlides = []; }
      const shownNda = slideNda(fieldByKey);
      const nextNda = shownNda !== undefined && shownNda !== slideNda(deckFieldsByKey(savedSlides)) ? shownNda : undefined;
      if (nextUrl !== undefined || nextNda !== undefined) {
        const { ensureProjectDataRoomColumns } = await import('./projects');
        await ensureProjectDataRoomColumns(c.env);
        const sets: string[] = [];
        const vals: any[] = [];
        if (nextUrl !== undefined) { sets.push('data_room_url = ?'); vals.push(nextUrl || null); }
        // The choice, and its mirror in the old column for a rolled-back Worker (migration 608).
        if (nextNda !== undefined) { sets.push('data_room_nda_choice = ?', 'data_room_nda_required = ?'); vals.push(nextNda ? 1 : 0, nextNda ? 1 : 0); }
        vals.push(Number(row.project_id));
        await c.env.DB.prepare(`UPDATE projects SET ${sets.join(', ')} WHERE id = ?`).bind(...vals).run();
      }

      // Task #31 — one source of truth: text fields edited inline on the
      // Problem / Solution / Product demo slides write back to their project
      // column so the deck and the project page always agree. Map slide field
      // key → project column. Only the plain-text fields that map cleanly are
      // mirrored here (structured/visual content stays owned by its module).
      const SOURCE_FIELD_TO_COLUMN: Record<string, string> = {
        problem_body: 'problem_statement',
        solution_body: 'solution',
        product_demo_loop_url: 'product_demo_video_url',
        product_demo_live_url: 'product_demo_live_url',
        product_demo_screenshot_url: 'product_demo_screenshot_url',
        product_demo_caption: 'product_demo_caption',
      };
      const srcSets: string[] = [];
      const srcVals: any[] = [];
      for (const [fieldKey, column] of Object.entries(SOURCE_FIELD_TO_COLUMN)) {
        const raw = fieldByKey[fieldKey];
        if (typeof raw !== 'string') continue;
        const trimmed = raw.trim();
        srcSets.push(`${column} = ?`);
        srcVals.push(trimmed || null);
      }
      if (srcSets.length) {
        const { ensureProjectProductDemoColumns } = await import('./projects');
        await ensureProjectProductDemoColumns(c.env);
        srcVals.push(Number(row.project_id));
        await c.env.DB.prepare(`UPDATE projects SET ${srcSets.join(', ')} WHERE id = ?`).bind(...srcVals).run();
      }
    } catch (e) {
      // Best-effort: a writeback failure must not block the deck save.
      console.error('[decks PUT] project writeback failed', (e as Error).message);
    }
  }

  if (structureChanged) funnelPoint(c.env, 'structure_change', { deckId: Number(newId), projectId: Number(row.project_id) });
  await auditDeckWrite(c, user, Number(row.project_id), 'deck_saved', 'Deck saved');
  return c.json(rowToDeck(await getDeckRow(c.env, Number(newId))));
});

decks.post('/:id/restore', async (c) => {
  const user = await requireAuth(c);
  const id = parseInt(c.req.param('id'));
  await ensureSchema(c.env);
  let row: any;
  try { row = await getDeckRow(c.env, id); } catch { return c.json({ error: 'not found' }, 404); }
  try { await projectOwned(c, user, Number(row.project_id), { write: true }); }
  catch { return c.json({ error: 'forbidden' }, 403); }
  let slides: any[] = [];
  try { slides = sanitizeSlides(JSON.parse(row.slides || '[]')); } catch {}
  const newId = await insertVersion(c.env, Number(row.project_id), slides, row.title, Number(user.id) || null,
    { audience: row.audience ?? null, round_ref: row.round_ref ?? null, theme: themeOfRow(row) });
  await auditDeckWrite(c, user, Number(row.project_id), 'deck_restored', 'Deck version restored');
  return c.json(rowToDeck(await getDeckRow(c.env, Number(newId))));
});

/**
 * D1539 §4 (#3789) — a card's 256 or 1024 px rendition, by the card's hash, for
 * the version's readers. NOT switched on: nothing renders or stores one until
 * the owner approves the monthly cost (D1556), so today this answers 404
 * `rendition_not_available` with `switched_on: false`. The key and the reader
 * are the seam the renderer will fill (`renditionKey`, the existing FILES bucket).
 */
decks.get('/:id/cards/:hash/rendition/:size', async (c) => {
  const user = await requireAuth(c);
  const id = parseInt(c.req.param('id'));
  const hash = c.req.param('hash');
  const size = renditionSizeOf(c.req.param('size'));
  if (!size) return refuse(c, 400, { code: 'invalid_rendition_size', message: 'A rendition is 256 or 1024 pixels wide.' });
  await ensureSchema(c.env);
  const none = () => refuse(c, 404, { code: 'rendition_not_available', message: 'This card has no picture yet.', extra: { switched_on: RENDITIONS_SWITCHED_ON } });
  if (!(await ensureCardBlobSchema(c.env))) return none();
  const row = await c.env.DB.prepare('SELECT project_id, card_hashes FROM pitch_decks WHERE id = ?').bind(id).first<any>();
  if (!row) return c.json({ error: 'not found' }, 404);
  try { await projectOwned(c, user, Number(row.project_id)); }
  catch { return c.json({ error: 'forbidden' }, 403); }
  if (!(hashesOf(row) || []).includes(hash)) return c.json({ error: 'not found' }, 404);
  const obj = RENDITIONS_SWITCHED_ON && c.env.FILES ? await c.env.FILES.get(renditionKey(hash, size)) : null;
  if (!obj) return none();
  return new Response(obj.body, { headers: { 'content-type': 'image/png', 'cache-control': 'private, max-age=31536000, immutable' } });
});

decks.post('/:id/share', async (c) => {
  ensureTier(await requireAuth(c), DECK_STUDIO_TIER); // D683, D4359: Raise + Grow
  const user = await requireAuth(c);
  const id = parseInt(c.req.param('id'));
  await ensureSchema(c.env);
  let row: any;
  try { row = await getDeckRow(c.env, id); } catch { return c.json({ error: 'not found' }, 404); }
  try { await projectOwned(c, user, Number(row.project_id), { write: true }); }
  catch { return c.json({ error: 'forbidden' }, 403); }
  // D1570 (#3817): no link until every approver on the deck has signed off this version.
  const waiting = await pendingApprovers(c.env, Number(row.project_id), id);
  if (waiting.length) return c.json(approvalRefusal(waiting), 409);
  const body = await c.req.json().catch(() => ({} as any));
  const ttlHours = Math.min(
    24 * 30,
    Math.max(1, Number(body?.expires_in_hours ?? body?.ttl_hours) || 72),
  );
  const ttlSeconds = ttlHours * 3600;
  // Task #53 — accept an optional view_limit (1..100). The spec says
  // links work "exactly once OR up to view_limit"; default stays 1 so
  // pre-Task-53 callers keep their one-time semantics.
  const viewLimit = Math.min(100, Math.max(1, Number(body?.view_limit) || 1));
  // D691 — the one link writer; this route keeps its caps and its tier line.
  const { id: shareId, token, expiresAt } = await createShareLink(c.env, {
    deckId: id, deckVersion: Number(row.version), userId: Number(user.id) || null, actorEmail: user.email || null,
    ttlSeconds, viewLimit, projectId: Number(row.project_id) || null,
  });
  return c.json({
    id: shareId,
    token, expires_in_seconds: ttlSeconds, expires_at: expiresAt,
    view_limit: viewLimit,
    // Canonical share URL per Task #53 spec is /share/deck/<token>; the
    // legacy /deck/share/<token> path is kept as an alias so existing
    // links continue to resolve.
    share_path: `/share/deck/${token}`,
    legacy_share_path: `/deck/share/${token}`,
    one_time: viewLimit === 1,
  });
});

/**
 * DELETE /api/decks/:id/shares/:shareId — withdraw a share link. Task #196.
 *
 * THE GAP THIS CLOSES. A founder generates a link, sends it to an investor, and
 * then the round changes, the deck is wrong, the recipient turns out to be a
 * competitor, or the email went to the wrong address. Until now there was no
 * control anywhere that stopped the link working: `pitch_deck_share_tokens` has
 * `expires_at`, `used_at`, `view_limit` and `view_count` — four ways for a link to
 * run out on its own, and none for its owner to end it. The Engagement panel lists
 * the links and their view counts, so a founder could watch a link they could not
 * stop being used.
 *
 * REVOKING IS EXPIRING, NOT DELETING, and `routes/captable.ts` states the reason
 * this is copied from: *"Revoke by expiring rather than deleting, so the view
 * history stays attributable to a link the owner can still see they created."* A
 * DELETE here would also orphan every `deck_share_views` row — `share_token_id`
 * has no foreign key and would simply dangle — taking with it the impression
 * history, which is the evidence a founder most wants after discovering a link
 * went somewhere it should not have.
 *
 * IDEMPOTENT, and that is a decision rather than a shortcut. Revoking an
 * already-revoked link returns 200 with the same body: the caller's intent is
 * satisfied, and a 409 would mean a founder who double-clicked the button, or hit
 * it from two tabs after a scare, got an error telling them the link might still
 * be live. The first `revoked_at` is kept, because the question worth answering
 * later is when it was withdrawn, not when someone last pressed the button.
 *
 * The access check is `POST /:id/share`'s — whoever may create a link for this
 * deck may end one — minus the tier gate. Revoking is not a paid capability: a
 * founder whose plan lapsed must still be able to withdraw a link they issued
 * while it did not.
 */
decks.delete('/:id/shares/:shareId', async (c) => {
  const user = await requireAuth(c);
  const id = parseInt(c.req.param('id'));
  const shareId = parseInt(c.req.param('shareId'));
  if (!Number.isFinite(id) || !Number.isFinite(shareId)) return c.json({ error: 'bad id' }, 400);
  await ensureSchema(c.env);
  let row: any;
  try { row = await getDeckRow(c.env, id); } catch { return c.json({ error: 'not found' }, 404); }
  try { await projectOwned(c, user, Number(row.project_id), { write: true }); }
  catch { return c.json({ error: 'forbidden' }, 403); }

  const out = await revokeShareLink(c.env, id, shareId);
  if (!out) return c.json({ error: 'not found' }, 404);
  if (out.newly_revoked) await auditDeckWrite(c, user, Number(row.project_id), 'deck_link_revoked', 'Deck link withdrawn');
  return c.json({ ok: true, ...out });
});

/**
 * D691 — the withdrawal, shared by this route and the Raise link record's
 * Revoke (#1700). Null when the link is not this deck's.
 */
export async function revokeShareLink(env: Env, deckId: number, shareId: number) {
  // SCOPED TO THIS DECK, not just to the token id. Without `AND deck_id = ?` a
  // founder who owns deck A could revoke a link on deck B by id — the deck is the
  // thing they were authorised for, and the token id alone carries no ownership.
  const tok = await env.DB.prepare(
    'SELECT id, revoked_at FROM pitch_deck_share_tokens WHERE id = ? AND deck_id = ?',
  ).bind(shareId, deckId).first<{ id: number; revoked_at: string | null }>();
  if (!tok) return null;

  // `revoked_at IS NULL` keeps the FIRST revocation's timestamp — see the header.
  await env.DB.prepare(
    `UPDATE pitch_deck_share_tokens
        SET revoked_at = datetime('now'), expires_at = datetime('now')
      WHERE id = ? AND revoked_at IS NULL`,
  ).bind(shareId).run();
  const fresh = await env.DB.prepare(
    'SELECT id, revoked_at, expires_at FROM pitch_deck_share_tokens WHERE id = ?',
  ).bind(shareId).first<any>();
  return {
    id: shareId,
    revoked_at: fresh?.revoked_at ?? null,
    expires_at: fresh?.expires_at ?? null,
    // True when this request is what withdrew it, false when it already was.
    // The panel can say "withdrawn" either way and does not need to care.
    newly_revoked: !tok.revoked_at,
  };
}

// ---------------------------------------------------------------------------
// D691 decision 5 (#1700) — a share link names its investor, and its
// settings are enforced.
// ---------------------------------------------------------------------------

/** "Never": the column is NOT NULL and the viewer compares it, so a sentinel. */
export const SHARE_NEVER_EXPIRES = '9999-12-31 23:59:59';
const SHARE_NEVER_EPOCH = Math.floor(Date.parse('9999-12-31T23:59:59Z') / 1000);
/** No view cap on a new link; old links keep theirs. */
export const SHARE_NO_VIEW_LIMIT = null;
export const SHARE_SENT_TO_SOMEONE_ELSE = 'This link was sent to someone else.';
/** The browser's id for bound links: random, HttpOnly, never readable by the page. */
export const SHARE_VIEWER_COOKIE = 'axal_deck_viewer';

export type CreateShareLinkArgs = {
  deckId: number;
  deckVersion: number;
  userId: number | null;
  actorEmail: string | null;
  /** Seconds the link lives; null is "Never". */
  ttlSeconds: number | null;
  viewLimit?: number | null;
  prospectId?: number | null;
  investorLabel?: string | null;
  allowDownload?: boolean;
  allowForwarding?: boolean;
  /** D902 — no card is sent until the NDA is accepted on this link. */
  ndaRequired?: boolean;
  /** D902 — what the link includes; the default when left out. */
  include?: ShareInclude;
  /** The deck's venture: the link's `raise.pitch-deck` row is logged under it (D691 decision 12). */
  projectId?: number | null;
};

/**
 * The one link writer: `POST /api/decks/:id/share` and the Raise cycle's
 * `POST /deck-links` (#1700) both call it. The caller checks ownership, the
 * plan and every id it takes. The raw token is returned once and never read
 * back: only its hash is stored. Given the deck's `projectId`, it logs the
 * link's one activity row itself, so both routes log alike.
 */
export async function createShareLink(env: Env, a: CreateShareLinkArgs): Promise<{ id: number | null; token: string; expiresAt: string; ttlSeconds: number }> {
  const now = Math.floor(Date.now() / 1000);
  const never = a.ttlSeconds == null;
  // The signed token carries the same expiry the row stores.
  const ttlSeconds = never ? SHARE_NEVER_EPOCH - now : Math.max(1, Math.floor(a.ttlSeconds as number));
  const token = await mintSignedToken(env, `deck:${a.deckId}:v${a.deckVersion}`, ttlSeconds, a.actorEmail);
  const expiresAt = never ? SHARE_NEVER_EXPIRES : new Date((now + ttlSeconds) * 1000).toISOString().replace('T', ' ').slice(0, 19);
  const label = typeof a.investorLabel === 'string' && a.investorLabel.trim() ? a.investorLabel.trim().slice(0, 200) : null;
  const ins = await env.DB.prepare(
    `INSERT INTO pitch_deck_share_tokens
       (deck_id, token_hash, expires_at, view_limit, view_count, created_by, prospect_id, investor_label, allow_download, allow_forwarding,
        nda_required, include_json)
     VALUES (?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?)`
  ).bind(
    a.deckId, await sha256Hex(token), expiresAt, a.viewLimit === LEGACY_SHARE_NO_VIEW_LIMIT ? null : a.viewLimit ?? SHARE_NO_VIEW_LIMIT, a.userId,
    a.prospectId ?? null, a.prospectId ? null : label,
    a.allowDownload === false ? 0 : 1, a.allowForwarding === false ? 0 : 1,
    a.ndaRequired ? 1 : 0, JSON.stringify(a.include ?? DEFAULT_SHARE_INCLUDE),
  ).run();
  // D367 — the link's row id, so the sheet that minted it can withdraw it
  // (DELETE /:id/shares/:shareId) when the founder replaces it. Null if the
  // driver did not report one; the sheet then says it could not withdraw.
  const id = Number(ins?.meta?.last_row_id) || null;
  // D1510 (#3761): the editor funnel's last step, by id, whichever route made the link.
  funnelPoint(env, 'share', { deckId: a.deckId, projectId: a.projectId ?? null });
  // D691 decision 12 — every link logs one row on the link's record, whichever
  // route made it. The summary names no investor.
  if (id != null && a.projectId) {
    await logCycleWrite(env, {
      projectId: a.projectId, userId: a.userId, cycle: 'raise', module: 'pitch-deck', entityId: id, action: 'deck_link_created',
      summary: never ? 'Link created; never expires' : `Link created; expires ${expiresAt.slice(0, 10)}`,
    });
  }
  return { id, token, expiresAt, ttlSeconds };
}

function cookieValue(c: any, name: string): string | null {
  const raw = String(c.req.header('cookie') || '');
  for (const part of raw.split(';')) {
    const at = part.indexOf('=');
    if (at > 0 && part.slice(0, at).trim() === name) {
      const v = part.slice(at + 1).trim();
      return /^[A-Za-z0-9_-]{16,128}$/.test(v) ? v : null;
    }
  }
  return null;
}

/** The hash of this browser's viewer cookie, or null when it has none. */
export async function viewerHashOf(c: any): Promise<string | null> {
  const v = cookieValue(c, SHARE_VIEWER_COOKIE);
  return v ? sha256Hex(`deck-viewer:${v}`) : null;
}

/**
 * The live-link predicate (decision 5): not revoked, not past `expires_at`,
 * and, with forwarding off, opened from the browser the link is bound to.
 * The share read, the heartbeat and the share actions' `verifyShareToken` all
 * ask it, so a revoked link stops everywhere at once.
 */
export async function shareLinkLive(env: Env, tokenHash: string, viewerHash: string | null): Promise<{ id: number; deck_id: number } | null> {
  const row = await env.DB.prepare(
    `SELECT id, deck_id FROM pitch_deck_share_tokens
      WHERE token_hash = ?
        AND revoked_at IS NULL
        AND datetime(expires_at) > datetime('now')
        AND (allow_forwarding = 1 OR (bound_viewer_hash IS NOT NULL AND bound_viewer_hash = ?))`,
  ).bind(tokenHash, viewerHash).first<{ id: number; deck_id: number }>();
  return row ? { id: Number(row.id), deck_id: Number(row.deck_id) } : null;
}

/**
 * Forwarding off binds the first browser to open the link: one
 * `UPDATE … WHERE bound_viewer_hash IS NULL`, so two first opens cannot both
 * win. Another browser is refused before any view is used.
 */
export async function bindShareViewer(c: any, tokenHash: string): Promise<{ refused: boolean; viewerHash: string | null; setCookie: string | null; allowDownload: boolean }> {
  const env: Env = c.env;
  const tok = await env.DB.prepare(
    `SELECT id, allow_download, allow_forwarding, bound_viewer_hash,
            (revoked_at IS NULL AND datetime(expires_at) > datetime('now')) AS live
       FROM pitch_deck_share_tokens WHERE token_hash = ?`,
  ).bind(tokenHash).first<{ id: number; allow_download: number | null; allow_forwarding: number | null; bound_viewer_hash: string | null; live: number }>();
  const allowDownload = tok ? Number(tok.allow_download ?? 1) === 1 : true;
  // A link that is not live binds no one: the claim below answers it, as today.
  if (!tok || !Number(tok.live) || Number(tok.allow_forwarding ?? 1) === 1) return { refused: false, viewerHash: null, setCookie: null, allowDownload };
  let value = cookieValue(c, SHARE_VIEWER_COOKIE);
  let setCookie: string | null = null;
  if (!value) {
    const bytes = crypto.getRandomValues(new Uint8Array(24));
    value = b64url(bytes);
    // The cookie lives as long as the link can, up to the 400 days browsers keep one.
    setCookie = `${SHARE_VIEWER_COOKIE}=${value}; Path=/api/decks/share; HttpOnly; Secure; SameSite=Lax; Max-Age=${400 * 24 * 3600}`;
  }
  const viewerHash = await sha256Hex(`deck-viewer:${value}`);
  if (!tok.bound_viewer_hash) {
    await env.DB.prepare(
      'UPDATE pitch_deck_share_tokens SET bound_viewer_hash = ? WHERE id = ? AND bound_viewer_hash IS NULL',
    ).bind(viewerHash, tok.id).run();
    const after = await env.DB.prepare('SELECT bound_viewer_hash FROM pitch_deck_share_tokens WHERE id = ?')
      .bind(tok.id).first<{ bound_viewer_hash: string | null }>();
    if (after?.bound_viewer_hash !== viewerHash) return { refused: true, viewerHash, setCookie: null, allowDownload };
    return { refused: false, viewerHash, setCookie, allowDownload };
  }
  if (tok.bound_viewer_hash !== viewerHash) return { refused: true, viewerHash, setCookie: null, allowDownload };
  return { refused: false, viewerHash, setCookie, allowDownload };
}

// --- HMAC token + sha helpers (mirror of backend) -----------------------

function b64url(buf: ArrayBuffer | Uint8Array): string {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let s = '';
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function b64urlDecode(s: string): Uint8Array {
  const pad = '='.repeat((4 - (s.length % 4)) % 4);
  const b = atob(s.replace(/-/g, '+').replace(/_/g, '/') + pad);
  const out = new Uint8Array(b.length);
  for (let i = 0; i < b.length; i++) out[i] = b.charCodeAt(i);
  return out;
}
function timingEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}
async function signingKey(env: Env): Promise<CryptoKey> {
  const secret = (env as any).FILE_TOKEN_SECRET || env.JWT_SECRET || '';
  if (!secret) throw new Error('FILE_TOKEN_SECRET (or JWT_SECRET) must be set');
  return crypto.subtle.importKey(
    'raw', new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify'],
  );
}
/** D1569 (#3816): a voice link lives an hour: long enough to present, short enough that a copied link dies. */
export const VOICE_LINK_TTL_S = 3600;
/** D1569: a link that plays one clip of this venture for an hour; null for any other key. */
export async function voiceLink(env: Env, key: unknown, projectId: number): Promise<string | null> {
  if (!keyOfProject(key, projectId)) return null;
  return `/api/decks/voice/${await mintSignedToken(env, key, VOICE_LINK_TTL_S, null)}`;
}
/** D1569: each card's voice as a reader gets it: its label, its model and a link to play it, never its key. */
export async function withVoiceLinks(env: Env, slides: any[], projectId: number): Promise<any[]> {
  const out: any[] = [];
  for (const s of slides || []) {
    const key = (s as any)?.voice?.key;
    const url = key ? await voiceLink(env, key, projectId) : null;
    if (!s || typeof s !== 'object' || !('voice' in s)) { out.push(s); continue; }
    const { voice, ...card } = s as any;
    out.push(url ? { ...card, voice: { label: voice.label, model: voice.model, url } } : card);
  }
  return out;
}
export async function mintSignedToken(env: Env, fileKey: string, ttlSeconds: number, actor: string | null): Promise<string> {
  const payload: any = { k: fileKey, exp: Math.floor(Date.now() / 1000) + Math.max(1, ttlSeconds) };
  if (actor) payload.a = actor;
  // D902 — a nonce, so two links made for one version in the same second are two
  // tokens. Without it they signed the same payload, and the second link's
  // insert failed on the unique hash.
  payload.n = b64url(crypto.getRandomValues(new Uint8Array(9)));
  const body = b64url(new TextEncoder().encode(JSON.stringify(payload)));
  const key = await signingKey(env);
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(body));
  return `${body}.${b64url(sig)}`;
}
/**
 * D902 — the deck an authentic but expired share token names, so its closed
 * card can name the venture. The signature is checked first, as
 * `verifySignedToken` does; a forged token names nothing.
 */
async function expiredTokenDeckId(env: Env, token: string): Promise<number | null> {
  try {
    const idx = token.indexOf('.');
    if (idx <= 0) return null;
    const body = token.slice(0, idx);
    const expected = b64url(await crypto.subtle.sign('HMAC', await signingKey(env), new TextEncoder().encode(body)));
    if (!timingEqual(expected, token.slice(idx + 1))) return null;
    const m = /^deck:(\d+):v(\d+)$/.exec(String(JSON.parse(new TextDecoder().decode(b64urlDecode(body)))?.k || ''));
    return m ? parseInt(m[1]) : null;
  } catch { return null; }
}

export async function verifySignedToken(env: Env, token: string): Promise<any> {
  const idx = token.indexOf('.');
  if (idx <= 0) throw new Error('Malformed token');
  const body = token.slice(0, idx);
  const sig = token.slice(idx + 1);
  const key = await signingKey(env);
  const expected = b64url(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(body)));
  if (!timingEqual(expected, sig)) throw new Error('Bad signature');
  const payload = JSON.parse(new TextDecoder().decode(b64urlDecode(body)));
  if (Number(payload?.exp || 0) < Math.floor(Date.now() / 1000)) throw new Error('Token expired');
  if (!payload?.k) throw new Error('Token missing key');
  return payload;
}
export async function sha256Hex(s: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  const bytes = new Uint8Array(buf);
  let out = '';
  for (let i = 0; i < bytes.length; i++) out += bytes[i].toString(16).padStart(2, '0');
  return out;
}

// =====================================================================
// Task #16 (DE) — Pitch Deck Builder rewrite endpoints.
// =====================================================================

/**
 * D778 part 5 (#2103): the page and option D771's inventory gives the two deck
 * form fills (`railOptions/founder.js`). A press's own headers win (`railFor`);
 * these stand for a client that sent none.
 */
export const DECK_FORM_RAIL = {
  page: 'Founder · Raise · Pitch deck',
  template: 'form:deck-template',
  fill: 'form:deck',
} as const;

/**
 * POST /api/decks/apply-method — autofill the picked template.
 *
 * D778 part 5: a template the model fills is PROPOSED (one
 * `pitch_deck_proposals` row, as "Fill from project" proposes) and no deck
 * version is written until the founder keeps it. The Spin-Out demo day
 * template copies Lab records and runs no model, so it still writes its
 * version, as before.
 */
decks.post('/apply-method', async (c) => {
  const user = await requireAuth(c);
  // Free-tier founders may apply any non-premium template. Premium
  // templates are gated below via ensureMethodAllowed → 402.
  const body = await c.req.json().catch(() => ({} as any));
  const pid = parseInt(body?.project_id);
  const methodId = String(body?.method_id || '').trim();
  if (!pid || !methodId) return c.json({ error: 'project_id and method_id required' }, 400);
  const method = getMethod(methodId);
  if (!method) return c.json({ error: 'unknown method_id' }, 400);
  try {
    ensureMethodAllowed(user, methodId, PREMIUM_METHOD_IDS);
  } catch (e: any) {
    return c.json({
      error: 'paywall', code: 'PAYWALL_PREMIUM_METHOD',
      method_id: methodId, required_tier: 'studio',
      message: 'This template is part of the Raise + Grow plan. Upgrade to unlock.',
    }, 402);
  }
  let proj: any;
  try {
    await projectOwned(c, user, pid, { write: true });
    proj = await c.env.DB.prepare('SELECT * FROM projects WHERE id = ?').bind(pid).first<any>();
  } catch (e: any) {
    if (e?.message === 'NotFound') return c.json({ error: 'not found' }, 404);
    return c.json({ error: 'forbidden' }, 403);
  }
  await ensureSchema(c.env);
  await ensureProjectAutofillColumns(c.env);

  // Task #15 — Axal Spin-Out Lab demo day uses a custom autofill path.
  // The deck binds 1:1 to Lab tables (spinout_lab_milestones,
  // discovery_interviews, roadmap_okrs, score_snapshots), which don't
  // fit the generic field-source vocabulary in autofill.ts. We build a
  // SpinoutDemoDayData record and persist it as 14 slides, each
  // carrying one JSON-encoded paragraph field per top-level section.
  // The frontend adapter (axal_spinout_demoday_app.tsx) reads those
  // back via buildTemplateData and merges onto its canonical SAMPLE_DATA
  // via mergeShape().
  if (methodId === 'axal_spinout_demoday') {
    const data = await fillAxalSpinoutDemoDay(c.env, Number(user.id), pid, { includeInternalScore: false });
    const wrapped = buildAxalSpinoutDemoDaySlides(data);
    const safeWrapped = sanitizeSlides(wrapped);
    // Task #6 — inject brand kit for spin-out (accent_only)
    const landingPage = await fetchLandingPageForProject(c.env, pid);
    const branded = applyBrandKitToSlides(safeWrapped, landingPage, method.brandTheme, proj.name);
    const title = `${proj.name} — ${method.label}`;
    const id = await insertVersion(c.env, pid, branded, title, Number(user.id) || null);
    const row = await c.env.DB.prepare('SELECT * FROM pitch_decks WHERE id = ?').bind(id).first<any>();
    // No generic coverage metric for the custom path — report 1 when
    // the project has a name + sector, else 0. Keeps the picker's
    // "filled" badge meaningful without lying.
    await auditDeckWrite(c, user, pid, 'deck_template_applied', 'Deck template applied');
    const coverage = data.meta.project_name !== '—' && data.meta.sector !== '—' ? 1 : 0.5;
    return c.json({
      deck: rowToDeck(row),
      method_id: methodId,
      coverage_pct: coverage,
      // Task #8 — 14-cell per-slide coverage map for the Fill-from-project grid.
      coverage: buildAxalSpinoutCoverage(data),
    });
  }

  // Run autofill, then convert to the editor slide JSON shape stored in
  // pitch_decks.slides. We also stash the method_id + spec_id on each
  // slide so the editor can re-render the right field controls.
  const rail = railFor(c, { page: DECK_FORM_RAIL.page, option: DECK_FORM_RAIL.template }, `project:${pid}`);
  const filled = await autofillDeck(c.env, method, pid, { userId: Number(user.id) || 0, projectId: pid, rail, mercuryOwnerUserId: await mercuryRunwayOwner(c, user, pid) });
  const editorSlides = toEditorSlides(method, filled);
  const wrapped = editorSlides.map((s) => ({
    title: s.title,
    subtitle: s.subtitle || null,
    spec_id: s.spec_id,
    appendix: s.appendix,
    method_id: methodId,
    fields: s.fields,
    // Legacy keys kept for backward-compat with the old renderer (share/link
    // pages still using the v1 editor will see something sensible).
    body: s.fields.find((f) => f.kind === 'paragraph')?.value || '',
    bullets: (s.fields.find((f) => f.kind === 'bullets')?.value as any) || [],
    image_url: (s.fields.find((f) => f.kind === 'image')?.value as any) || null,
  }));
  // Task #16 — run sanitizeSlides on the autofilled output too so
  // project-supplied image URLs (logo_url, cover_url, …) get the SSRF
  // guard before they're persisted and later rendered into the
  // headless browser during /export.
  const safeWrapped = sanitizeSlides(wrapped);
  // Task #6 — inject brand kit per the template's theme tier
  const landingPage = await fetchLandingPageForProject(c.env, pid);
  const branded = applyBrandKitToSlides(safeWrapped, landingPage, method.brandTheme, proj.name);
  const title = `${proj.name} — ${method.label}`;
  // The proposal sits beside the current version; base 0 when the project has none yet.
  const current = await c.env.DB.prepare('SELECT id FROM pitch_decks WHERE project_id = ? AND is_current = 1 ORDER BY id DESC LIMIT 1')
    .bind(pid).first<any>();
  const proposal = await proposeFill(c.env, { id: Number(current?.id) || 0, project_id: pid, title }, branded, methodId, Number(user.id));
  await auditDeckWrite(c, user, pid, 'deck_template_proposed', 'Deck template proposed');
  return c.json({
    proposal,
    method_id: methodId,
    coverage_pct: filled.total_coverage_pct,
  });
});

/**
 * D767 (#2096) — store a fill as the project's one unkept proposal. An
 * earlier unkept proposal is replaced (it was never a version); the deck
 * versions in `pitch_decks` are not read for writing and not touched.
 */
export async function proposeFill(env: Env, base: any, slides: any[], methodId: string, userId: number, opts: { theme?: unknown } = {}): Promise<any> {
  const projectId = Number(base.project_id);
  // D8770-p4 (#8770): a template's proposal keeps the template's theme for Keep; any other fill stores none.
  const theme = opts.theme != null ? sanitizeTheme(opts.theme, sanitizeImageUrl) : null;
  const insert = theme
    ? env.DB.prepare(
      `INSERT INTO pitch_deck_proposals (project_id, base_deck_id, slides, title, method_id, created_by, theme_json)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).bind(projectId, Number(base.id), JSON.stringify(slides), base.title ?? null, methodId, userId || null, JSON.stringify(theme))
    : env.DB.prepare(
      `INSERT INTO pitch_deck_proposals (project_id, base_deck_id, slides, title, method_id, created_by)
       VALUES (?, ?, ?, ?, ?, ?)`,
    ).bind(projectId, Number(base.id), JSON.stringify(slides), base.title ?? null, methodId, userId || null);
  const res = await env.DB.batch([
    env.DB.prepare('DELETE FROM pitch_deck_proposals WHERE project_id = ?').bind(projectId),
    insert,
  ]);
  const newId = Number((res[1] as any)?.meta?.last_row_id || 0);
  const row = await env.DB.prepare('SELECT * FROM pitch_deck_proposals WHERE id = ?').bind(newId).first<any>();
  return rowToProposal(row);
}

export async function ownedProposal(c: any, user: any, id: number): Promise<any | Response> {
  const env = c.env as Env;
  const row = id ? await env.DB.prepare('SELECT * FROM pitch_deck_proposals WHERE id = ?').bind(id).first<any>() : null;
  if (!row) return c.json({ error: 'not found' }, 404);
  try { await projectOwned(c, user, Number(row.project_id), { write: true }); } catch { return c.json({ error: 'forbidden' }, 403); }
  return row;
}

/**
 * D8770-p4 (#8770, Q4 = A) — the theme a kept proposal's version takes: the template's, when the proposal
 * came from a template (`theme_json`), with the venture's locked brand-kit parts kept from `baseTheme`;
 * else `baseTheme`, as D898 does. Used by Keep here and by `keep-slides` (deck_new.ts).
 * D8770-p5 (Q5 = A): the kept theme says which template it came from. The name is the template's now, read by
 * the uid in the proposal's `method_id`; a template that cannot be read leaves the theme with no origin.
 */
export async function themeOnKeep(env: Env, row: any, baseTheme: any): Promise<{ theme: any; kept: KeptPart[]; applied: boolean }> {
  const templateTheme = themeOfRow(row);
  if (!templateTheme) return { theme: baseTheme ?? null, kept: [], applied: false };
  const { theme, kept } = themeForKeep(templateTheme, baseTheme, await brandLocksFor(env, Number(row.project_id)));
  const uid = String(row.method_id || '').startsWith(TEMPLATE_METHOD) ? String(row.method_id).slice(TEMPLATE_METHOD.length) : null;
  const template = uid ? await env.DB.prepare('SELECT name FROM deck_templates WHERE uid = ?').bind(uid).first<{ name: string }>().catch(() => null) : null;
  const origin = template ? themeOriginOf({ template_uid: uid, name: template.name, kept_at: new Date().toISOString() }) : null;
  return { theme: origin ? { ...withoutOrigin(theme), origin } : withoutOrigin(theme), kept, applied: true };
}

/**
 * D767 — Keep: the proposal becomes the project's new current version,
 * written by the same `insertVersion` every save uses, and the proposal row
 * goes. Earlier versions stay as they were.
 */
decks.post('/proposals/:id/keep', async (c) => {
  const user = await requireAuth(c);
  await ensureSchema(c.env);
  const row = await ownedProposal(c, user, parseInt(c.req.param('id')));
  if (row instanceof Response) return row;
  let slides: any[] = [];
  try { slides = JSON.parse(row.slides || '[]'); } catch { slides = []; }
  // D898: the kept version is for the same audience, round and theme as the version it was proposed over.
  const base = await c.env.DB.prepare('SELECT audience, round_ref, theme_json FROM pitch_decks WHERE id = ? AND project_id = ?')
    .bind(row.base_deck_id, row.project_id).first<any>().catch(() => null);
  // D8770-p4 (#8770, Q4 = A): a template's theme applies on Keep; locked brand-kit parts win and are listed.
  const { theme, kept, applied: templateTheme } = await themeOnKeep(c.env, row, themeOfRow(base));
  const deckId = await insertVersion(c.env, Number(row.project_id), slides, row.title || 'Pitch deck', Number(user.id) || null,
    base ? { audience: base.audience ?? null, round_ref: base.round_ref ?? null, theme } : (theme ? { theme } : {}));
  await c.env.DB.prepare('DELETE FROM pitch_deck_proposals WHERE id = ?').bind(row.id).run();
  const fresh = await getDeckRow(c.env, deckId);
  await auditDeckWrite(c, user, Number(row.project_id), 'deck_kept', 'Deck proposal kept');
  return c.json(templateTheme ? { deck: rowToDeck(fresh), theme_applied: true, brand_locks_kept: kept } : { deck: rowToDeck(fresh) });
});

/** D767 — Discard: deletes the proposal and nothing else. */
decks.delete('/proposals/:id', async (c) => {
  const user = await requireAuth(c);
  await ensureSchema(c.env);
  const row = await ownedProposal(c, user, parseInt(c.req.param('id')));
  if (row instanceof Response) return row;
  await c.env.DB.prepare('DELETE FROM pitch_deck_proposals WHERE id = ?').bind(row.id).run();
  await auditDeckWrite(c, user, Number(row.project_id), 'deck_proposal_discarded', 'Deck proposal discarded');
  return c.json({ ok: true });
});

/**
 * Task #14 — POST /api/decks/:id/autofill
 * Re-runs the auto-fill pipeline against the deck's existing method_id
 * and PROPOSES the result (D767, #2096): one `pitch_deck_proposals` row,
 * replacing the project's earlier unkept proposal if any. No deck version
 * is written or changed: the founder keeps it (`POST /proposals/:id/keep`)
 * or discards it (`DELETE /proposals/:id`). Used by the editor's "Fill from
 * project" button.
 *
 * The method_id is read from the first slide's `method_id` stamp that
 * `/apply-method` writes on creation. If the deck was created before
 * the new fielded editor (legacy 10-slide shape), or the stamp is
 * missing, returns 409 with `code:'no_method_id'` so the client can
 * direct the user to pick a template first via `/apply-method`.
 */
decks.post('/:id/autofill', async (c) => {
  const user = await requireAuth(c);
  const id = parseInt(c.req.param('id'));
  if (!id) return c.json({ error: 'id required' }, 400);
  await ensureSchema(c.env);
  await ensureProjectAutofillColumns(c.env);
  let row: any;
  try { row = await getDeckRow(c.env, id); }
  catch { return c.json({ error: 'not found' }, 404); }
  try { await projectOwned(c, user, Number(row.project_id), { write: true }); }
  catch { return c.json({ error: 'forbidden' }, 403); }

  // Extract method_id from the persisted slides. /apply-method stamps
  // it on every slide; we accept any non-empty match.
  let slides: any[] = [];
  try { slides = JSON.parse(row.slides || '[]'); } catch { slides = []; }
  const methodId = String(
    slides.find((s) => s && typeof s.method_id === 'string')?.method_id || '',
  ).trim();
  if (!methodId) {
    return c.json({
      error: 'no_method_id',
      code: 'no_method_id',
      message: 'Deck has no template. Pick one via "Apply template" first.',
    }, 409);
  }
  const method = getMethod(methodId);
  if (!method) return c.json({ error: 'unknown_method_id', method_id: methodId }, 400);
  try {
    ensureMethodAllowed(user, methodId, PREMIUM_METHOD_IDS);
  } catch {
    return c.json({
      error: 'paywall', code: 'PAYWALL_PREMIUM_METHOD',
      method_id: methodId, required_tier: 'studio',
    }, 402);
  }

  // Task #15 — custom re-fill path for the Spin-Out Lab demo day deck
  // (mirrors the apply-method branch above so /:id/autofill stays in
  // sync when the founder pushes "Fill from project" after logging more
  // interviews / completing more milestones).
  if (methodId === 'axal_spinout_demoday') {
    const data = await fillAxalSpinoutDemoDay(c.env, Number(user.id), Number(row.project_id), { includeInternalScore: false });
    const wrapped = buildAxalSpinoutDemoDaySlides(data);
    const safeWrapped = sanitizeSlides(wrapped);
    const proposal = await proposeFill(c.env, row, safeWrapped, methodId, Number(user.id));
    await auditDeckWrite(c, user, Number(row.project_id), 'deck_fill_proposed', 'Deck fill proposed from records');
    const coverage = data.meta.project_name !== '—' && data.meta.sector !== '—' ? 1 : 0.5;
    return c.json({
      proposal,
      method_id: methodId,
      coverage_pct: coverage,
      slide_confidence: safeWrapped.map((s: any, i: number) => ({
        index: i, spec_id: s.spec_id, title: s.title, coverage_pct: coverage,
      })),
      // Task #8 — 14-cell per-slide coverage map for the Fill-from-project grid.
      coverage: buildAxalSpinoutCoverage(data),
    });
  }

  const rail = railFor(c, { page: DECK_FORM_RAIL.page, option: DECK_FORM_RAIL.fill }, `project:${Number(row.project_id)}`);
  const filled = await autofillDeck(c.env, method, Number(row.project_id), { userId: Number(user.id) || 0, projectId: Number(row.project_id), rail, mercuryOwnerUserId: await mercuryRunwayOwner(c, user, Number(row.project_id)) });
  const editorSlides = toEditorSlides(method, filled);
  const wrapped = editorSlides.map((s) => ({
    title: s.title,
    subtitle: s.subtitle || null,
    spec_id: s.spec_id,
    appendix: s.appendix,
    method_id: methodId,
    fields: s.fields,
    body: s.fields.find((f) => f.kind === 'paragraph')?.value || '',
    bullets: (s.fields.find((f) => f.kind === 'bullets')?.value as any) || [],
    image_url: (s.fields.find((f) => f.kind === 'image')?.value as any) || null,
  }));
  const safeWrapped = sanitizeSlides(wrapped);
  // Task #6 — re-inject brand kit on re-fill (preserve original method.brandTheme)
  const projectName = String(
    (await c.env.DB.prepare('SELECT name FROM projects WHERE id = ?').bind(Number(row.project_id)).first<any>())?.name || ''
  );
  const landingPage = await fetchLandingPageForProject(c.env, Number(row.project_id));
  const branded = applyBrandKitToSlides(safeWrapped, landingPage, method.brandTheme, projectName);
  const proposal = await proposeFill(c.env, row, branded, methodId, Number(user.id));
  await auditDeckWrite(c, user, Number(row.project_id), 'deck_fill_proposed', 'Deck fill proposed from records');
  // Per-slide confidence — surfaced in the editor rail. `filled.slides`
  // and `editorSlides` share the same order/length.
  const slide_confidence = filled.slides.map((s, i) => ({
    index: i,
    spec_id: s.spec_id,
    title: s.title,
    coverage_pct: s.coverage_pct,
  }));
  return c.json({
    proposal,
    method_id: methodId,
    coverage_pct: filled.total_coverage_pct,
    slide_confidence,
  });
});

/**
 * The deck's slides, re-sanitized, and the same deck in the text writer's
 * shape: one per slide, plus the Sources appendix as a last page when asked
 * for. The PDF/PowerPoint export and D904's Google Slides export share it.
 */
/**
 * D1506: a stored version's outside images, copied before it is exported, so the
 * export browser loads only our own origin. The export uses an in-memory row naming
 * the copies; historical versions remain immutable. One that cannot be copied stays
 * as it was: the export says it is missing, and the export browser cannot load it.
 */
export async function copyStoredDeckImages(c: any, user: { id: number; role?: string | null }, row: any): Promise<{ row: any; imageCopies?: ExportImageCopies } | { refused: Response }> {
  let slides: any[] = [];
  try { slides = JSON.parse(row.slides || '[]'); } catch { return { row }; }
  const copy = await copyExternalImages(c.env, { projectId: Number(row.project_id), deckId: Number(row.id), user: { id: Number(user.id), role: user.role }, requestUrl: c.req.url, slides, mode: 'export' });
  if (!copy.ok) return { refused: refuse(c, 422, { code: 'image_not_copied', message: copyRefusalMessage(copy.code), extra: { image_url: copy.image_url, reason: copy.code } }) };
  if (!copy.copied) return { row };
  const text = JSON.stringify(copy.slides);
  return { row: { ...row, slides: text }, imageCopies: copy.imageCopies };
}

export function exportDeckOf(row: any, opts: PrintOptions): { slides: any[]; renderable: RenderableDeck } {
  let slides: any[] = [];
  try { slides = JSON.parse(row.slides || '[]'); } catch { slides = []; }
  if (!Array.isArray(slides)) slides = [];
  // Re-sanitize persisted slides (defence-in-depth against legacy rows
  // pre-dating sanitizeImageUrl) before they reach Browser Rendering.
  // D1545 (#3788): a hidden card is in no export (PowerPoint, .odp, Google Slides).
  slides = visibleCards(founderPitchSlides(sanitizeSlides(slides)));
  const notesOf = (s: any) => (opts.notes ? String(s?.notes ?? '').trim() || NO_SPEAKER_NOTES : undefined);
  const renderable: RenderableDeck = {
    title: row.title || 'Pitch deck',
    project_name: row.title || '',
    slides: slides.map((s: any) => {
      if (Array.isArray(s.fields)) {
        return { title: s.title, subtitle: s.subtitle, appendix: !!s.appendix, fields: s.fields, notes: notesOf(s) };
      }
      const fields: any[] = [];
      if (s.title) fields.push({ key: 'title', label: 'Title', kind: 'title', value: s.title });
      if (s.subtitle) fields.push({ key: 'sub', label: 'Subtitle', kind: 'subtitle', value: s.subtitle });
      if (s.body) fields.push({ key: 'body', label: 'Body', kind: 'paragraph', value: s.body });
      if (Array.isArray(s.bullets) && s.bullets.length) {
        fields.push({ key: 'bullets', label: 'Bullets', kind: 'bullets', value: s.bullets });
      }
      if (s.image_url) fields.push({ key: 'img', label: 'Image', kind: 'image', value: s.image_url });
      return { title: s.title || 'Slide', subtitle: s.subtitle, appendix: false, fields, notes: notesOf(s) };
    }),
  };
  // The Sources appendix is one more page: the print page draws it after the cards.
  if (opts.sources) {
    const lines = sourceLines(slides);
    renderable.slides.push({
      title: 'Sources', appendix: true,
      fields: [{ key: 'sources', label: 'Sources', kind: 'bullets', value: lines.length ? lines.map((l) => `Card ${l.card} (${l.title}) · ${l.figure}: ${l.line}`) : [NO_SOURCES_RECORDED] }],
      notes: opts.notes ? NO_SPEAKER_NOTES : undefined,
    });
  }
  return { slides, renderable };
}

const RENDER_FAILED: Record<'pdf', { code: string; message: string }> = {
  pdf: { code: 'pdf_render_failed', message: 'The PDF could not be produced. Try again in a moment.' },
};

/**
 * D1575 (#3822): a PDF the browser answered that does not match the screen —
 * the wrong page size, a font not embedded, words flattened to a picture or a
 * link that is not live. Refused with the check's codes, never handed out.
 */
function fidelityRefusal(c: any, codes: string[], pages: number) {
  const diagnostic = { reason: 'pdf_fidelity', checks: codes, pages };
  console.error('[decks/export] pdf check failed', JSON.stringify(diagnostic));
  return refuse(c, 502, { code: 'pdf_fidelity_failed', message: 'The PDF did not come out as the deck shows. Try again in a moment.', extra: { diagnostic } });
}

/**
 * #3655: a failed render, with what failed as codes only — the renderer's
 * reason, its status, the attempts and the slide. Never the print URL (it
 * carries a signed token), the page's text or the deck's content.
 */
function renderRefusal(c: any, format: 'pdf', f: RenderFailure & { slide?: number }) {
  const diagnostic: Record<string, unknown> = { reason: f.code, attempts: f.attempts };
  if (f.status != null) diagnostic.status = f.status;
  if (f.slide != null) diagnostic.slide = f.slide;
  console.error('[decks/export] render failed', format, JSON.stringify(diagnostic));
  return refuse(c, 502, { ...RENDER_FAILED[format], extra: { diagnostic } });
}

/**
 * POST /api/decks/:id/export — { format: 'pdf' | 'pptx' } → file bytes.
 *
 *  - PDF: Browser Rendering navigates to the live React SPA print
 *    template at /deck/print-export/:hmacToken with print_mode=pdf.
 *    D1575 (#3822): a studio deck prints at its aspect, 1920×1080 at 16:9
 *    and 1440×1080 at 4:3 (a template deck stays 16:9), and the PDF is
 *    checked before it is handed out: its page size, fonts embedded, words
 *    as text and every link live (`services/decks/pdfExport.ts`).
 *  - PPTX: D1574 (#3821) — answered by `deck_exports.ts`, mounted before
 *    this router, as the editable PowerPoint (`pptxEditable.ts`): native
 *    text, shapes and charts on The Grid's placement. It no longer
 *    photographs each slide, so it never reaches this handler.
 *
 * #3655: the render goes through `renderUrl` (`services/browserRun.ts`), the
 * documented `BROWSER.quickAction`, with a bounded retry; a failure answers a
 * code-only `diagnostic`, and only a checked PDF is ever handed out.
 */
decks.post('/:id/export', async (c) => {
  const user = await requireAuth(c);
  const id = parseInt(c.req.param('id'));
  await ensureSchema(c.env);
  let row: any;
  try { row = await getDeckRow(c.env, id); } catch { return c.json({ error: 'not found' }, 404); }
  try { await projectOwned(c, user, Number(row.project_id), { write: true }); }
  catch { return c.json({ error: 'forbidden' }, 403); }
  const body = await c.req.json().catch(() => ({} as any));
  const format = String(body?.format || 'pdf').toLowerCase();
  // D1574: 'pptx' is answered by deck_exports.ts before this handler runs.
  if (format !== 'pdf') {
    return c.json({ error: 'format must be pdf | pptx' }, 400);
  }
  const copied = await copyStoredDeckImages(c, user, row);
  if ('refused' in copied) return copied.refused;
  row = copied.row;
  // D1112 (#2992): PD17's two options apply to every format, not only HTML.
  const opts: PrintOptions = { notes: body?.notes === true, sources: body?.sources === true };
  const fname = (row.title || 'pitch-deck').replace(/[^A-Za-z0-9_-]+/g, '-').slice(0, 80);

  // #3655: the documented `quickAction`, never `BROWSER.fetch` to a made-up host.
  const browserAvailable = typeof c.env.BROWSER?.quickAction === 'function';

  // Public base URL the headless browser will hit. The worker serves
  // the SPA assets at /deck/print-export/:token on both axal.vc and
  // app.axal.vc — pick the configured canonical host.
  const publicBase = stripTrailingSlashes(
    (c.env as any).PUBLIC_BASE_URL || (c.env as any).APP_URL || 'https://axal.vc'
  );

  if (!browserAvailable) {
    // Dev / unprovisioned env — let the client fall back to its
    // existing html2canvas + jsPDF pipeline.
    return c.json({
      error: 'browser_binding_unavailable',
      message: 'Server-side PDF export requires Cloudflare Browser Rendering. Use the client print fallback.',
      fallback: 'client_render',
    }, 503);
  }
  // D1575 (#3822): the deck's own page, and what its PDF must carry.
  const { slides: printed } = exportDeckOf(row, opts);
  const page = printPageOf({ slides: printed, theme: themeOfRow(row), methodId: extractDeckMethodId(row) });
  const token = await signDeckPrintToken(c.env, id, 180, opts, copied.imageCopies);
  const r = await renderUrl(c.env, 'pdf', pdfRenderOptions(`${publicBase}/deck/print-export/${token}?print_mode=pdf`, page, DECK_PAGE_LOAD_MS),
    { kind: 'pdf', maxBytes: MAX_DECK_PDF_BYTES });
  if (!r.ok) return renderRefusal(c, 'pdf', r);
  // D1578 (#3825): the tagged PDF finished for PDF/UA (title, language, XMP) and its AI pictures marked,
  // then checked with the rest; a PDF that fails is refused, never handed out.
  const ai = await aiImagesOf(c.env, Number(row.project_id), printed);
  const pdf = await finishTaggedPdf(r.bytes, { title: row.title || 'Pitch deck', lang: pdfLangOf(themeOfRow(row)), ai });
  const checked = await checkDeckPdf(pdf, page, { links: expectedLinks(printed), words: hasWords(printed), ua: { ai: ai.length } });
  if (!checked.ok) return fidelityRefusal(c, checked.codes, checked.pages);
  await auditDeckWrite(c, user, Number(row.project_id), 'deck_exported', 'Deck exported');
  return new Response(pdf, {
    status: 200,
    headers: {
      'Content-Type': 'application/pdf',
      'Content-Disposition': `attachment; filename="${fname}.pdf"`,
      'Cache-Control': 'no-store',
    },
  });
});

// --- Branding endpoints (Studio tier custom watermark) ---------------

decks.put('/brand/watermark', async (c) => {
  const user = await requireAuth(c);
  const body = await c.req.json().catch(() => ({} as any));
  // D898 group E (#2676): the studio names the venture the watermark was
  // changed from, so the change is one row on that venture's ledger. The
  // watermark itself stays the account's, on every venture's exports.
  const pid = body?.project_id == null ? null : Number(body.project_id);
  if (pid != null) {
    if (!Number.isInteger(pid) || pid <= 0) return c.json({ error: 'invalid_project_id' }, 400);
    try { await projectOwned(c, user, pid, { write: true }); } catch { return c.json({ error: 'forbidden' }, 403); }
  }
  const cleared = body?.watermark_url == null || body.watermark_url === '';
  try {
    await setStudioWatermark(c.env, user as any, body?.watermark_url ?? null);
  } catch (e: any) {
    if (e?.message === 'STUDIO_TIER_REQUIRED') {
      return c.json({ error: 'studio_tier_required', required_tier: 'studio' }, 402);
    }
    if (e?.message === 'INVALID_WATERMARK_URL') {
      return c.json({ error: 'watermark_url must be https URL ≤1000 chars' }, 400);
    }
    if (e?.message === 'WATERMARK_HOST_NOT_PUBLIC') {
      return c.json({ error: 'watermark_url must be on a public host' }, 400);
    }
    return c.json({ error: 'failed' }, 500);
  }
  if (pid != null) {
    await auditDeckWrite(c, user, pid, cleared ? 'deck_watermark_cleared' : 'deck_watermark_set',
      cleared ? 'Deck watermark cleared' : 'Deck watermark set');
  }
  const brand = await getDeckBrand(c.env, user as any);
  return c.json({ brand });
});

// --- Admin overrides for the recommendation engine -------------------

decks.get('/admin/recommend-overrides', async (c) => {
  const user = await requireAuth(c);
  if (String(user.role) !== 'admin') return c.json({ error: 'forbidden' }, 403);
  const overrides = await listOverrides(c.env);
  // D4155 K4 (#4191): the engine's own pick for each cell of HQ's grid, so a cell with no override names it.
  return c.json({ overrides, defaults: engineDefaults() });
});

/** D4155 K4 (#4191): every default-template change carries a reason of at least ten characters. */
const TEMPLATE_REASON_MIN = 10;
const templateReason = (v: unknown): string | null => (typeof v === 'string' && v.trim().length >= TEMPLATE_REASON_MIN ? v.trim().slice(0, 1000) : null);
const reasonRequired = (c: any) => c.json({ error: 'reason_required', message: `Say why, in at least ${TEMPLATE_REASON_MIN} characters.` }, 400);

decks.put('/admin/recommend-overrides', async (c) => {
  const user = await requireAuth(c);
  if (String(user.role) !== 'admin') return c.json({ error: 'forbidden' }, 403);
  // D905 (#2684, PD21): the Super Admin on HQ sets the default template by sector and stage; a branch admin reads it.
  if (!isSuperAdmin(await hydrateSuperAdmin(c.env, user))) return c.json({ error: 'super_admin_required', message: 'Only the Super Admin sets the default template by sector and stage.' }, 403);
  const body = await c.req.json().catch(() => ({} as any));
  const sector = String(body?.sector || '').trim();
  const stage = String(body?.stage || '').trim();
  const methodId = String(body?.method_id || '').trim();
  if (!sector || !stage || !methodId) return c.json({ error: 'sector, stage, method_id required' }, 400);
  if (!getMethod(methodId)) return c.json({ error: 'unknown method_id' }, 400);
  const reason = templateReason(body?.reason);
  if (!reason) return reasonRequired(c);
  const before = (await overrideOf(c.env, sector, stage))?.method_id ?? null;
  await setOverride(c.env, sector, stage, methodId, Number(user.id) || null);
  await logAdminAction(c.env, Number(user.id), String(user.email || ''), 'deck_default_template_set', {
    sector, stage, before: { method_id: before, engine_default: engineDefault(sector, stage).method_id }, after: { method_id: methodId }, reason,
  });
  const overrides = await listOverrides(c.env);
  return c.json({ overrides, defaults: engineDefaults() });
});

decks.delete('/admin/recommend-overrides', async (c) => {
  const user = await requireAuth(c);
  if (String(user.role) !== 'admin') return c.json({ error: 'forbidden' }, 403);
  // D905 (#2684, PD21): the Super Admin on HQ sets the default template by sector and stage; a branch admin reads it.
  if (!isSuperAdmin(await hydrateSuperAdmin(c.env, user))) return c.json({ error: 'super_admin_required', message: 'Only the Super Admin sets the default template by sector and stage.' }, 403);
  const sector = c.req.query('sector') || '';
  const stage = c.req.query('stage') || '';
  if (!sector || !stage) return c.json({ error: 'sector + stage query required' }, 400);
  // The reason rides in the body: a DELETE's query string lands in access logs, a reason should not.
  const body = await c.req.json().catch(() => ({} as any));
  const reason = templateReason(body?.reason);
  if (!reason) return reasonRequired(c);
  const before = (await overrideOf(c.env, sector, stage))?.method_id ?? null;
  await deleteOverride(c.env, sector, stage);
  await logAdminAction(c.env, Number(user.id), String(user.email || ''), 'deck_default_template_reset', {
    sector, stage, before: { method_id: before }, after: { method_id: null, engine_default: engineDefault(sector, stage).method_id }, reason,
  });
  const overrides = await listOverrides(c.env);
  return c.json({ overrides, defaults: engineDefaults() });
});

export default decks;
