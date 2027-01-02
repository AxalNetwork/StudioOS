import { fetchWithTimeout } from '../util/fetchWithTimeout';
import { holdsLicence } from '../services/accountLicences';
import { memberFileStatement, missingMemberFileStatement, recheckMemberFileStatement } from '../services/memberFiles';
/**
 * Epic 3 — Settings page backend.
 *
 * One Hono router covering every surface the /settings page needs:
 *   - GET/PATCH /api/settings                       universal + role prefs
 *   - POST     /api/settings/headshot               base64 -> R2
 *   - GET      /api/settings/headshot/:uid          public stream by user uid
 *   - POST     /api/settings/email-change/request   (24h confirm + revoke)
 *   - POST     /api/settings/email-change/confirm
 *   - POST     /api/settings/email-change/revoke
 *   - POST     /api/settings/totp/repair            verify current code, mint new secret
 *   - POST     /api/settings/sessions/revoke-all    bumps users.jwt_min_iat
 *   - POST     /api/settings/account/delete-request raises a request, no automation
 *   - POST     /api/settings/data-export            returns user's PII as JSON
 *
 * Schema additions live in ensureSchema(); the ALTER TABLE pattern matches
 * routes/kyc.ts so first-request migration is idempotent and side-effect free.
 */
import { revokeAllGrants } from '../mcp/grants';
import { Hono, type Context } from 'hono';
import { TOTP, Secret } from 'otpauth';
import * as QRCode from 'qrcode';
import type { Env } from '../types';
import { getSQL } from '../db';
import { requireAuth, refuseSupportSession, hashToken, generateToken, selectJwt, bumpJwtMinIat, jwtMinIatFloor } from '../auth';
import { activeCompanyFor } from '../middleware/activeCompany';
import { projectInActiveCompany } from '../services/tenancyScope';
import { hasTotpConfigured, loadTotp, loadTotpPairedAt, persistNewTotpEnrolment, replaceRecoveryHashes, totpStepOf, useTotpCode, TOTP_CODE_USED } from '../services/authTotp';
import { refuseFactorChange } from '../services/factorChange';
import { loadSms, getUserFactors, setUserFactor } from '../services/authSms';
import { ensureAuthBlockersSchema } from '../services/authBlockersSchema';
import { putHeadshotFromDataUri, getHeadshot } from '../services/r2';
import { sendVerificationEmailBound } from '../services/email';
import { sendBound as sendSecurityEmailBound } from '../services/email/send';
import {
  ensureUserSettings as ensureUserSettingsTable,
  getUserSettings,
  upsertUserSettings,
  SettingsValidationError,
  SettingsConflictError,
  expectedRevisionOf,
  effectiveVisibility,
  type UserSettingsPatch,
  type UserSettingsRow,
} from '../services/userSettings';
import { canWrite } from './_founder_validate_helpers';
import {
  effectiveDisplayName,
  ensureProfileExpansionSchema,
  getPersonalProfile,
  updatePersonalProfile,
  getCorporateProfile,
  updateCorporateProfile,
  computeMissingRequiredFields,
  ProfileValidationError,
  getProfileBackground,
  updateProfileBackground,
} from '../services/profileExpansion';
import { hashEmail } from '../util/hashEmail';
import { normalizeEmail } from '../util/accountEmail';
import { requestErasure, cancelErasure, loadOwnDsrOutcome } from '../services/dsrRequests';
import { MATCHING_MIN_COMPLETION_PCT } from '../services/matchingConsent';
import { countOwnActiveSessions, listOwnSessions, revokeUserSession } from '../services/userSessions';
import {
  LinkedInImportError,
  decodePdfDataUri,
  extractPdfLines,
  parseLinkedInProfile,
  buildAccountProposal,
  isLinkedInImageHost,
  normalizeProposalForApply,
  type ImportProposal,
} from '../services/linkedinImport';
import { bindingKey } from '../util/schemaBootstrap';
import { refuse } from '../util/refusal';
import { codeCheckLimit, rateGate } from '../services/authRateLimit';
import { memberCredentialOnly } from '../util/supportSession';
import { PUBLIC_PROFILE_FIELD_KEYS, effectiveFlags } from './public';
import { effectiveCategoryDefaults, mergeCategoryPatch } from '../services/notificationPolicy';
import { jsonWithEtag } from '../util/httpCache';
import { appleConfig } from '../services/appleIdToken';

const settings = new Hono<{ Bindings: Env }>();

// --- one-shot schema migration ---------------------------------------------

const SETTINGS_USER_COLUMNS: Array<[string, string]> = [
  ['bio', 'TEXT'],
  ['headshot_r2_key', 'TEXT'],
  ['jurisdictions', 'TEXT'],            // JSON array of country codes
  ['socials', 'TEXT'],                  // JSON object
  ['notification_prefs', 'TEXT'],       // JSON {event: {email,inapp,sms}}
  ['privacy_prefs', 'TEXT'],            // JSON {public_profile: {...}}
  ['role_prefs', 'TEXT'],               // JSON role-conditional
  ['jwt_min_iat', 'INTEGER DEFAULT 0'], // bump on Sign-out-everywhere
  ['deletion_requested_at', 'TIMESTAMP'],
  ['totp_recovery_codes', 'TEXT'],      // JSON array of SHA-256 hex hashes
  // linkedin_picture_url moved to the companion user_profile_ext table (users is
  // at D1's 100-column limit); ensured by ensureProfileExpansionSchema.
];

const MIGRATED = new WeakMap<object, boolean>();
async function ensureSchema(env: Env) {
  if (MIGRATED.get(bindingKey(env))) return;
  const db = env.DB;
  for (const [col, type] of SETTINGS_USER_COLUMNS) {
    try { await db.prepare(`ALTER TABLE users ADD COLUMN ${col} ${type}`).run(); } catch {}
  }
  try {
    await db.prepare(`CREATE TABLE IF NOT EXISTS email_change_requests (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      old_email TEXT NOT NULL,
      new_email TEXT NOT NULL,
      confirm_token_hash TEXT NOT NULL UNIQUE,
      revoke_token_hash TEXT NOT NULL UNIQUE,
      requested_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      confirm_expires_at TIMESTAMP NOT NULL,
      revoke_expires_at TIMESTAMP NOT NULL,
      confirmed_at TIMESTAMP,
      revoked_at TIMESTAMP
    )`).run();
    await db.prepare(`CREATE INDEX IF NOT EXISTS idx_ecr_user ON email_change_requests(user_id)`).run();
  } catch {}
  // user_sessions — one row per JWT mint, per-device revocation.
  try {
    await db.prepare(`CREATE TABLE IF NOT EXISTS user_sessions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      jti TEXT NOT NULL UNIQUE,
      user_agent TEXT,
      ip TEXT,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      last_seen_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      revoked_at TIMESTAMP
    )`).run();
    await db.prepare(`CREATE INDEX IF NOT EXISTS idx_us_user ON user_sessions(user_id)`).run();
    await db.prepare(`CREATE INDEX IF NOT EXISTS idx_us_jti ON user_sessions(jti)`).run();
  } catch {}
  // founder_invites — co-founder invites with 14d expiry, capped per project.
  try {
    await db.prepare(`CREATE TABLE IF NOT EXISTS founder_invites (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id INTEGER,
      inviter_user_id INTEGER NOT NULL,
      invitee_email TEXT NOT NULL,
      invitee_name TEXT,
      role TEXT NOT NULL DEFAULT 'co-founder',
      token_hash TEXT NOT NULL UNIQUE,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      expires_at TIMESTAMP NOT NULL,
      accepted_at TIMESTAMP,
      revoked_at TIMESTAMP
    )`).run();
    await db.prepare(`CREATE INDEX IF NOT EXISTS idx_fi_inviter ON founder_invites(inviter_user_id)`).run();
    await db.prepare(`CREATE INDEX IF NOT EXISTS idx_fi_project ON founder_invites(project_id)`).run();
  } catch {}
  // THE CREATE ABOVE IS EIGHT COLUMNS AND THIS FILE READS TWELVE (D192).
  // `user_sessions` is declared twice — here, and by migration 083 / the
  // baseline — and D1 holds one table per name, so whichever runs first wins
  // and `IF NOT EXISTS` cannot add a column to the other's. On a database this
  // bootstrap reached first, the step-up UPDATE in this same file
  // (`SET factor = 'totp', assurance_level = 'full', last_step_up_at = ?,
  // step_up_due_at = NULL`) names four columns the live table does not have and
  // throws — which is auth state, on the screen where a person turns 2FA on.
  //
  // So the owner is awaited rather than the CREATE widened: widening it would
  // put a second declaration of those four columns beside
  // `authBlockersSchema.ts`'s, which is the exact defect
  // `check-schema-pair-drift` exists to catch. This is `routes/brand.ts:99`'s
  // idiom — after the CREATEs, before the memo lands.
  //
  // It is best-effort BY DESIGN and that is not an oversight: the helper
  // carries its own deadline and cooldown, and its header says a route that
  // needs one of these columns keeps its own try/catch. What this call removes
  // is the case where NOTHING ever declared them on this path.
  await ensureAuthBlockersSchema(env);
  MIGRATED.set(bindingKey(env), true);
}

const FOUNDER_INVITE_CAP_PER_PROJECT = 10;
const FOUNDER_INVITE_EXPIRY_DAYS = 14;

// --- helpers ----------------------------------------------------------------

function safeJson<T>(s: any, fallback: T): T {
  if (!s) return fallback;
  try { return typeof s === 'string' ? JSON.parse(s) as T : s as T; } catch { return fallback; }
}

// base64-encode bytes in chunks (avoid call-stack blowups on large buffers).
function base64FromBytes(bytes: Uint8Array): string {
  let binary = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(binary);
}

function clampStr(v: unknown, max: number): string | null {
  if (v == null) return null;
  const s = String(v).trim();
  if (!s) return null;
  return s.slice(0, max);
}

function isEmail(v: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v.trim());
}

const APP_URL = (env: Env) => env.APP_URL || 'https://axal.vc';

// D258 — A WRONG AUTHENTICATOR CODE IS A 400, NEVER A 401, and the reason is on
// the client. `request()` in frontend/src/lib/api.js treats any 401 from a
// non-`/auth/` path on a protected page as an expired session: it clears the
// token, sends the person to /login and throws "Session expired". Every route
// below lives under `/settings/`, so a single typo in a six-digit code used to
// sign the person out mid-enrolment — on the one screen they came to in order
// to secure the account. The session is fine; the CODE is wrong, and that is a
// refusal of the input.
//
// One body for all four routes (re-enrol confirm, enrol confirm, repair,
// recovery-codes regenerate): `error` is the machine code a page branches on
// (`e.code` after readRefusal) and `message` is the sentence it prints. Codes
// rotate every 30 seconds and `validate` already allows one step either side,
// so the likeliest cause after a typo is a device clock that has drifted —
// which is what the sentence tells the person to check.
const WRONG_TOTP_CODE = {
  error: 'invalid_code',
  message: "That code didn't match. Check the time on your device and try again.",
} as const;

// --- GET /api/settings ------------------------------------------------------

/**
 * D4616 (#4616) — the caller's own session id (`jti`), from the token
 * authentication itself chose: `selectJwt` applies `getCurrentUser`'s rules
 * (cookie or Bearer, and which wins when both are sent). Reading the Bearer
 * header alone left a cookie-signed-in browser with no "This device" row.
 */
async function currentJtiFromRequest(c: Context<{ Bindings: Env }>): Promise<string | null> {
  try {
    const picked = await selectJwt(c);
    return typeof picked?.payload?.jti === 'string' ? picked.payload.jti : null;
  } catch { return null; }
}

// Register both `''` and `'/'` so the worker matches `/api/settings` and
// `/api/settings/` identically — the FastAPI dev backend does the same via
// `@router.get("")` + `@router.get("/")`. Without the empty-path variant,
// `GET /api/settings` (no slash, what the frontend actually calls) falls
// through to the global `app.notFound` handler and returns
// `{"detail":"Not found"}`, which the UI surfaces as
// "Could not load your settings: Not found".
const getRootSettings = async (c: Context<{ Bindings: Env }>) => {
  await ensureSchema(c.env);
  // D4616 — `display_name` is a profile-expansion column (a no-op in production,
  // where the migration owns it).
  await ensureProfileExpansionSchema(c.env);
  const user = await requireAuth(c);
  const sql = getSQL(c.env);
  const rows = await sql`
    SELECT id, uid, email, name, display_name, role, email_verified, kyc_status, access_level,
           bio, headline, headshot_r2_key, jurisdictions, socials,
           notification_prefs, privacy_prefs, role_prefs,
           deletion_requested_at, last_active_at, created_at,
           totp_recovery_codes,
           0 AS totp_configured
    FROM users WHERE id = ${user.id}
  `;
  if (rows.length) {
    rows[0].totp_configured = (await hasTotpConfigured(c.env, user.id)) ? 1 : 0;
  }
  // D433 — the Account page's "Authenticator app" row reads the pairing date.
  // Read only when a factor is configured: an unpaired account has no date,
  // and a legacy row's absence must read as null rather than as a stamp.
  const totpPairedAt = rows.length && rows[0].totp_configured
    ? await loadTotpPairedAt(c.env, user.id) : null;
  const pendingChange = await sql`
    SELECT id, new_email, requested_at, confirm_expires_at, confirmed_at, revoked_at
    FROM email_change_requests
    WHERE user_id = ${user.id} AND confirmed_at IS NULL AND revoked_at IS NULL
      AND datetime(confirm_expires_at) > datetime('now')
    ORDER BY requested_at DESC LIMIT 1
  `;
  // AE-1: include only currently-connected integrations on the root
  // payload. Empty array when nothing is connected OR when any lookup
  // throws — never 500 the Settings page just because the optional
  // integrations subsystem is misconfigured. The dedicated
  // /api/settings/integrations endpoint owns the full Connect/Disconnect
  // catalogue; this is the lightweight summary the page header needs.
  let integrationsList: Array<{ provider: string; connected: true }> = [];
  try {
    const safeOne = async (q: () => Promise<any[]>): Promise<boolean> => {
      try { const r = await q(); return r.length > 0; } catch { return false; }
    };
    // #11244: LinkedIn is a sign-in, with no token kept; `linkedin_sub` is what /api/linkedin/status reads.
    const candidates: Array<[string, () => Promise<any[]>]> = [
      ['linkedin', () => sql`SELECT 1 FROM users WHERE id = ${user.id} AND linkedin_sub IS NOT NULL`],
      ['google',   () => sql`SELECT 1 FROM google_oauth_tokens   WHERE user_id = ${user.id} LIMIT 1`],
      ['outlook',  () => sql`SELECT 1 FROM microsoft_oauth_tokens WHERE user_id = ${user.id} LIMIT 1`],
    ];
    for (const [provider, q] of candidates) {
      if (await safeOne(q)) integrationsList.push({ provider, connected: true });
    }
  } catch (e) {
    console.warn('[settings] root integrations lookup failed (returning []):', (e as Error).message);
    integrationsList = [];
  }
  await sql.end();
  if (rows.length === 0) return c.json({ error: 'User not found' }, 404);
  const u = rows[0];
  // D169 — WHAT WAS DECIDED, for the subject, on the screen where they asked.
  // `deletion_requested_at` above is the OPEN flag and HQ's close clears it,
  // so without this the amber line vanishes the moment a decision is made and
  // the page reads as if no request was ever filed. Its own availability state
  // rather than a bare value: an unreadable ledger is not "nothing was
  // decided" (#204). No new `/api/*` method is owed — it rides this payload.
  const dsrOutcome = await loadOwnDsrOutcome(c.env, user.id);
  return c.json({
    integrations: integrationsList,
    id: u.id,
    uid: u.uid,
    email: u.email,
    name: u.name,
    // D4616 — the identity contract's display name, as stored (null when
    // unset), and the name other members see, by the public profile's rule.
    display_name: u.display_name || null,
    public_name: effectiveDisplayName(u),
    role: u.role,
    email_verified: !!u.email_verified,
    totp_configured: !!u.totp_configured,
    totp_paired_at: totpPairedAt,
    kyc_status: u.kyc_status || 'not_started',
    access_level: u.access_level || null,
    last_active_at: u.last_active_at || null,
    created_at: u.created_at,
    profile: {
      bio: u.bio || '',
      headline: u.headline || '',
      headshot_url: u.headshot_r2_key ? `/api/settings/headshot/${u.uid}` : null,
      socials: safeJson(u.socials, {}),
    },
    jurisdictions: safeJson<string[]>(u.jurisdictions, []),
    notification_prefs: safeJson(u.notification_prefs, {}),
    privacy_prefs: safeJson(u.privacy_prefs, { public_profile: { name: true, bio: true, headshot: true, socials: false } }),
    // D4615 — what the public profile actually shows (the role's defaults under the member's own switches, the
    // rule /api/public serves with), and the revision a public-profile save names.
    public_profile_effective: effectiveFlags(u.privacy_prefs, String(u.role || '').toLowerCase()),
    public_profile_revision: publicProfileRevisionOf(u.privacy_prefs),
    role_prefs: safeJson(u.role_prefs, {}),
    deletion_requested_at: u.deletion_requested_at || null,
    dsr_outcome: dsrOutcome,
    pending_email_change: pendingChange[0] ? {
      new_email: pendingChange[0].new_email,
      requested_at: pendingChange[0].requested_at,
      expires_at: pendingChange[0].confirm_expires_at,
    } : null,
    totp_recovery_codes_remaining: (() => {
      const arr = safeJson<string[]>(u.totp_recovery_codes, []);
      return Array.isArray(arr) ? arr.length : 0;
    })(),
    current_jti: await currentJtiFromRequest(c),
  });
};
settings.get('', getRootSettings);
settings.get('/', getRootSettings);

// --- PATCH /api/settings ----------------------------------------------------

const patchRootSettings = async (c: Context<{ Bindings: Env }>) => {
  await ensureSchema(c.env);
  const user = await requireAuth(c);
  const body = await c.req.json().catch(() => ({} as any));

  // Whitelist what's writable. Email is NEVER updated here — see /email-change.
  const updates: Array<{ col: string; val: any }> = [];

  if (body.name !== undefined) {
    const n = clampStr(body.name, 120);
    if (!n) return c.json({ error: 'Name cannot be empty' }, 400);
    updates.push({ col: 'name', val: n });
  }
  if (body.bio !== undefined) updates.push({ col: 'bio', val: clampStr(body.bio, 2000) });
  if (body.headline !== undefined) updates.push({ col: 'headline', val: clampStr(body.headline, 120) });
  if (body.socials !== undefined) {
    const s = body.socials || {};
    const safe: Record<string, string> = {};
    for (const k of ['linkedin', 'twitter', 'website', 'github', 'instagram']) {
      if (typeof s[k] === 'string') {
        const v = clampStr(s[k], 300);
        if (v) safe[k] = v;
      }
    }
    updates.push({ col: 'socials', val: JSON.stringify(safe) });
  }
  if (body.jurisdictions !== undefined) {
    const arr = Array.isArray(body.jurisdictions) ? body.jurisdictions : [];
    const safe = arr
      .map((x: unknown) => clampStr(x, 4))
      .filter((x: string | null): x is string => !!x && /^[A-Za-z]{2,3}$/.test(x))
      .map((x: string) => x.toUpperCase())
      .slice(0, 30);
    updates.push({ col: 'jurisdictions', val: JSON.stringify(safe) });
  }
  if (body.notification_prefs !== undefined) {
    // Free-form JSON, but bounded length to avoid abuse.
    const j = JSON.stringify(body.notification_prefs || {});
    if (j.length > 8000) return c.json({ error: 'notification_prefs too large' }, 400);
    updates.push({ col: 'notification_prefs', val: j });
  }
  if (body.privacy_prefs !== undefined) {
    // D4615 — this whole-map path stays for older clients, but it moves the public-profile revision on like the
    // field-level save does, so a tab that read the old revision cannot then overwrite this write unseen.
    const stored = await c.env.DB.prepare('SELECT privacy_prefs FROM users WHERE id = ?').bind(user.id).first<{ privacy_prefs: string | null }>();
    const next = { ...(body.privacy_prefs && typeof body.privacy_prefs === 'object' ? body.privacy_prefs : {}), revision: publicProfileRevisionOf(stored?.privacy_prefs) + 1 };
    const j = JSON.stringify(next);
    if (j.length > 4000) return c.json({ error: 'privacy_prefs too large' }, 400);
    updates.push({ col: 'privacy_prefs', val: j });
  }
  if (body.role_prefs !== undefined) {
    const j = JSON.stringify(body.role_prefs || {});
    if (j.length > 16000) return c.json({ error: 'role_prefs too large' }, 400);
    updates.push({ col: 'role_prefs', val: j });
  }

  if (updates.length === 0) return c.json({ ok: true, updated: 0 });

  // Tagged-template SQL doesn't support dynamic identifiers, so go through
  // the prepared-statement API for each column. Column names are from a
  // hard-coded whitelist above (no user input), so direct interpolation is safe.
  for (const u of updates) {
    await c.env.DB.prepare(`UPDATE users SET ${u.col} = ? WHERE id = ?`).bind(u.val, user.id).run();
  }
  return c.json({ ok: true, updated: updates.length });
};
settings.patch('', patchRootSettings);
settings.patch('/', patchRootSettings);

// --- POST /api/settings/headshot --------------------------------------------

settings.post('/headshot', async (c) => {
  await ensureSchema(c.env);
  const user = await requireAuth(c);
  const body = await c.req.json().catch(() => ({} as any));
  const dataUri = body?.data_uri;
  if (!dataUri || typeof dataUri !== 'string' || !dataUri.startsWith('data:image/')) {
    return c.json({ error: 'data_uri must be a data:image/* URI' }, 400);
  }
  // T22.5 — Single 14 MB encoded cap (≈10 MB raw after base64 decode);
  // the legacy ~3 MB pre-check was removed so this gate is the only one.
  if (dataUri.length > 14 * 1024 * 1024) {
    return c.json({ error: 'Image too large. Max 10 MB.' }, 413);
  }

  if (!c.env.FILES) {
    return c.json({ error: 'Headshot storage not configured in this environment' }, 503);
  }

  let meta;
  try {
    meta = await putHeadshotFromDataUri(c.env, user.id, dataUri);
  } catch (e: any) {
    // D1170 — the storage refusal is the answer, with its own shape.
    if (e instanceof Response) return e;
    return refuse(c, 400, { code: 'upload_failed', message: 'The photo could not be uploaded. Use a JPEG, PNG or WebP image of 3 MB or less.', raw: e });
  }

  const sql = getSQL(c.env);
  // Best-effort delete previous headshot from R2 to avoid orphans.
  const prev = await sql`SELECT headshot_r2_key, uid FROM users WHERE id = ${user.id}`;
  const oldKey = prev[0]?.headshot_r2_key;
  try {
    await c.env.DB.batch([
      c.env.DB.prepare('UPDATE users SET headshot_r2_key = ? WHERE id = ?').bind(meta.file_key,user.id),
      memberFileStatement(c.env,meta.file_key,user.id,'headshot',meta.size),
      recheckMemberFileStatement(c.env,oldKey??null,user.id,meta.file_key),
    ]);
  } catch {
    await sql.end();
    return c.json({ code: 'headshot_metadata_unavailable', error: 'The photo could not be saved. Try again.' },503);
  }
  await sql.end();
  if (oldKey && oldKey !== meta.file_key) {
    try { await c.env.FILES.delete(oldKey); await missingMemberFileStatement(c.env,oldKey,user.id).run(); } catch {}
  }
  return c.json({ ok: true, headshot_url: `/api/settings/headshot/${prev[0]?.uid || user.uid}` });
});

// --- GET /api/settings/headshot/:uid (public) -------------------------------

settings.get('/headshot/:uid', async (c) => {
  await ensureSchema(c.env);
  const uid = c.req.param('uid');
  if (!uid) return c.json({ error: 'uid required' }, 400);
  const sql = getSQL(c.env);
  // D4570-p28 (owner answer A): the same rule as the public card. Only an active account's photo is served, and
  // only by its uid: a numeric id no longer resolves, and a deactivated member reads as an unknown one.
  const rows = await sql`SELECT headshot_r2_key, privacy_prefs FROM users WHERE uid = ${uid} AND is_active = 1`;
  await sql.end();
  if (!rows.length || !rows[0].headshot_r2_key) return c.json({ error: 'Not found' }, 404);
  const privacy = safeJson<any>(rows[0].privacy_prefs, { public_profile: { headshot: true } });
  if (privacy?.public_profile?.headshot === false) {
    // Owner can fetch their own via authenticated session — treat 404 for everyone else.
    return c.json({ error: 'Not found' }, 404);
  }
  const obj = await getHeadshot(c.env, rows[0].headshot_r2_key);
  if (!obj) return c.json({ error: 'Storage unavailable' }, 503);
  const headers = new Headers();
  headers.set('content-type', obj.httpMetadata?.contentType || 'image/jpeg');
  headers.set('cache-control', 'public, max-age=300');
  return new Response(obj.body, { headers });
});

// --- Email change flow ------------------------------------------------------

settings.post('/email-change/request', memberCredentialOnly, async (c) => {
  await ensureSchema(c.env);
  const user = await requireAuth(c);
  const support = await refuseSupportSession(c, user.id);
  if (support) return support;
  const body = await c.req.json().catch(() => ({} as any));
  // D9043 — the new address is requested, checked and stored in its one normalised form.
  const newEmail = normalizeEmail(clampStr(body?.new_email, 254));
  if (!newEmail || !isEmail(newEmail)) return c.json({ error: 'Valid new_email required' }, 400);
  if (newEmail === normalizeEmail(user.email)) {
    return c.json({ error: 'New email matches current email' }, 400);
  }

  const sql = getSQL(c.env);
  const taken = await sql`SELECT 1 FROM users WHERE lower(email) = ${newEmail} AND id != ${user.id}`;
  if (taken.length) { await sql.end(); return c.json({ error: 'That email is already in use' }, 409); }

  // Invalidate any outstanding pending request for this user.
  await sql`UPDATE email_change_requests
            SET revoked_at = datetime('now')
            WHERE user_id = ${user.id} AND confirmed_at IS NULL AND revoked_at IS NULL`;

  const confirmRaw = generateToken();
  const revokeRaw = generateToken();
  const confirmHash = await hashToken(confirmRaw);
  const revokeHash = await hashToken(revokeRaw);
  const now = Date.now();
  const confirmExpires = new Date(now + 24 * 3600 * 1000).toISOString();
  // Per-epic spec: revocation window is 24h from request. Old-email owner
  // gets the same window as the new-email confirm; if confirmation lands
  // late the change is final.
  const revokeExpires = new Date(now + 24 * 3600 * 1000).toISOString();

  const requested = await sql`INSERT INTO email_change_requests
            (user_id, old_email, new_email, confirm_token_hash, revoke_token_hash, confirm_expires_at, revoke_expires_at)
            VALUES (${user.id}, ${user.email}, ${newEmail}, ${confirmHash}, ${revokeHash}, ${confirmExpires}, ${revokeExpires})
            RETURNING id`;
  await sql.end();
  const requestId = Number(requested[0]?.id);

  const confirmUrl = `${APP_URL(c.env)}/account/email/confirm?token=${confirmRaw}`;
  const revokeUrl = `${APP_URL(c.env)}/account/email/revoke?token=${revokeRaw}`;

  // Reuse the existing verification email sender — it already handles
  // Gmail OAuth + branding. The subject is repurposed but the body still
  // reads as a "Verify this address" CTA, which is correct for the
  // confirm side. The revoke side gets a plain one-pager.
  //
  // D8536 part 3: both go under the delivery contract. The subject is this
  // request row (one row, one issuance of both links): the confirm side goes
  // to the new address and the revoke side to the old, as the row names them.
  // A newer request revokes this one above, so its links have no recipient.
  const bound = async (kind: 'email_change_confirm' | 'email_change_revoke', name: string, url: string) =>
    (await sendVerificationEmailBound(c.env, { flow: 'sign_in', subject: { kind, id: requestId }, attempt: 1 }, name, url)
      .catch(() => null))?.state === 'accepted';
  const sentConfirm = await bound('email_change_confirm', user.name || newEmail, confirmUrl);
  const sentRevoke = await bound('email_change_revoke', user.name || user.email, revokeUrl);

  return c.json({
    ok: true,
    new_email: newEmail,
    confirm_url: !sentConfirm ? confirmUrl : undefined,
    revoke_url: !sentRevoke ? revokeUrl : undefined,
    confirm_expires_at: confirmExpires,
    revoke_expires_at: revokeExpires,
    email_sent: sentConfirm,
  });
});

settings.post('/email-change/confirm', async (c) => {
  await ensureSchema(c.env);
  const body = await c.req.json().catch(() => ({} as any));
  const token = clampStr(body?.token, 200);
  if (!token) return c.json({ error: 'Token required' }, 400);
  const tokenHash = await hashToken(token);
  const sql = getSQL(c.env);
  const rows = await sql`SELECT * FROM email_change_requests WHERE confirm_token_hash = ${tokenHash}`;
  if (!rows.length) { await sql.end(); return c.json({ error: 'Invalid or expired link' }, 400); }
  const rec = rows[0];
  if (rec.confirmed_at) { await sql.end(); return c.json({ error: 'Already confirmed' }, 400); }
  if (rec.revoked_at) { await sql.end(); return c.json({ error: 'This change was revoked' }, 400); }
  if (new Date(rec.confirm_expires_at) < new Date()) { await sql.end(); return c.json({ error: 'Confirmation link expired' }, 400); }

  // Race-check: ensure the new email isn't taken in the interim.
  const newEmail = normalizeEmail(rec.new_email);
  const taken = await sql`SELECT 1 FROM users WHERE lower(email) = ${newEmail} AND id != ${rec.user_id}`;
  if (taken.length) { await sql.end(); return c.json({ error: 'That email was claimed by another account' }, 409); }

  await sql`UPDATE users SET email = ${newEmail} WHERE id = ${rec.user_id}`;
  await sql`UPDATE email_change_requests SET confirmed_at = datetime('now') WHERE id = ${rec.id}`;
  await sql`INSERT INTO activity_logs (action, details, actor, user_id)
            VALUES ('email_changed',
                    ${`Email changed from ${rec.old_email} to ${rec.new_email} (revocable until ${rec.revoke_expires_at})`},
                    ${rec.new_email}, ${rec.user_id})`;
  await sql.end();
  return c.json({ ok: true, email: newEmail, revoke_expires_at: rec.revoke_expires_at });
});

settings.post('/email-change/revoke', async (c) => {
  await ensureSchema(c.env);
  const body = await c.req.json().catch(() => ({} as any));
  const token = clampStr(body?.token, 200);
  if (!token) return c.json({ error: 'Token required' }, 400);
  const tokenHash = await hashToken(token);
  const sql = getSQL(c.env);
  const rows = await sql`SELECT * FROM email_change_requests WHERE revoke_token_hash = ${tokenHash}`;
  if (!rows.length) { await sql.end(); return c.json({ error: 'Invalid or expired link' }, 400); }
  const rec = rows[0];
  if (rec.revoked_at) { await sql.end(); return c.json({ error: 'Already revoked' }, 400); }
  if (new Date(rec.revoke_expires_at) < new Date()) { await sql.end(); return c.json({ error: 'Revocation window expired' }, 400); }

  // If the change had already landed, reverse it.
  // D9043: the old address goes back in its normalised form. If another account already holds that form
  // in any case (a pair from before D9043), the address goes back exactly as it was stored, so the revert neither
  // fails on the UNIQUE index nor joins the two accounts; the pair is left for the backfill's report.
  if (rec.confirmed_at) {
    const oldEmail = normalizeEmail(rec.old_email);
    const holder = await sql`SELECT id FROM users WHERE LOWER(email) = ${oldEmail} AND id != ${rec.user_id} LIMIT 1`;
    if (holder.length) {
      // account-email-exact: restores this account's own pre-D9043 address byte for byte (see above).
      await sql`UPDATE users SET email = ${rec.old_email} WHERE id = ${rec.user_id}`;
    } else {
      await sql`UPDATE users SET email = ${oldEmail} WHERE id = ${rec.user_id}`;
    }
  }
  await sql`UPDATE email_change_requests SET revoked_at = datetime('now') WHERE id = ${rec.id}`;
  // Bump min_iat so any tokens minted under the new email are forced out.
  //
  // D165 — this was an inlined copy of `bumpJwtMinIat` WITHOUT its `+1`, and the
  // activity_logs line two statements below says "all sessions invalidated". The
  // comparison in getCurrentUser is a strict `<`, so a token minted in this same
  // second was NOT invalidated and the record said it was. The helper is the
  // one definition of both the floor and the write. Nothing here reads the
  // returned floor — this handler answers with the reverted email, not a stamp —
  // so the call is not assigned. CodeQL caught the binding this left behind on
  // the first draft; see the worker tsconfig for why nothing local did.
  await bumpJwtMinIat(c.env, rec.user_id);
  await sql`INSERT INTO activity_logs (action, details, actor, user_id)
            VALUES ('email_change_revoked',
                    ${`Email change revoked: ${rec.new_email} -> ${rec.old_email}; all sessions invalidated`},
                    ${rec.old_email}, ${rec.user_id})`;
  await sql.end();
  return c.json({ ok: true, email: rec.old_email });
});

// --- TOTP repair ------------------------------------------------------------

/**
 * Task #50 — Fresh TOTP re-enrolment path that does NOT require an
 * existing TOTP code. Eligibility: the caller must be on a session
 * minted via recovery (i.e. user_recovery_state.step_up_due_at IS NOT NULL;
 * D189 moved it off `users`, which is at D1's 100-column cap).
 * This unblocks the "I lost my authenticator → recover via email magic
 * → re-pair within 7 days" loop. /totp/repair still exists for users
 * who have a working code and want to swap secrets.
 *
 * Flow:
 *   POST /totp/re-enrol/start         → { totp_secret, provisioning_uri, qr_code }
 *   POST /totp/re-enrol/confirm       { totp_secret, code } → { ok, recovery_codes }
 */
settings.post('/totp/re-enrol/start', memberCredentialOnly, async (c) => {
  await ensureSchema(c.env);
  const user = await requireAuth(c);
  const support = await refuseSupportSession(c, user.id);
  if (support) return support;
  const sql = getSQL(c.env);
  const row = await sql`SELECT step_up_due_at FROM user_recovery_state WHERE user_id = ${user.id}`;
  await sql.end();
  if (!row.length || !row[0].step_up_due_at) {
    return c.json({ error: 'not_eligible', message: 'Fresh re-enrol is only available after account recovery. Use /totp/repair if you still have a working authenticator.' }, 403);
  }
  const secret = new Secret();
  const t = new TOTP({ issuer: 'Axal VC StudioOS', label: user.email, secret });
  const uri = t.toString();
  let qrBase64: string | null = null;
  try {
    const dataUrl = await QRCode.toDataURL(uri);
    qrBase64 = dataUrl.replace('data:image/png;base64,', '');
  } catch {}
  return c.json({ totp_secret: secret.base32, provisioning_uri: uri, qr_code: qrBase64 });
});

settings.post('/totp/re-enrol/confirm', memberCredentialOnly, async (c) => {
  await ensureSchema(c.env);
  const user = await requireAuth(c);
  const support = await refuseSupportSession(c, user.id);
  if (support) return support;
  const body = await c.req.json().catch(() => ({} as any));
  const proposedSecret = clampStr(body?.totp_secret, 64);
  const code = clampStr(body?.totp_code, 12);
  if (!proposedSecret || !code) return c.json({ error: 'totp_secret and totp_code required' }, 400);
  const sql = getSQL(c.env);
  const row = await sql`SELECT step_up_due_at FROM user_recovery_state WHERE user_id = ${user.id}`;
  if (!row.length || !row[0].step_up_due_at) {
    await sql.end();
    return c.json({ error: 'not_eligible' }, 403);
  }
  let step: number | null;
  try { step = totpStepOf(proposedSecret, code); }
  catch { await sql.end(); return c.json({ error: 'invalid_secret' }, 400); }
  if (step === null) {
    await sql.end();
    return c.json(WRONG_TOTP_CODE, 400);
  }
  // Mint fresh recovery codes alongside the new secret. Task #11 — must use
  // the canonical XXXX-XXXX-XXXX format: the previous generateToken().slice(0,10)
  // produced 10-char codes that tryConsumeRecoveryCode (which hard-requires 12
  // chars after normalisation) could NEVER redeem at login.
  const recoveryPlain: string[] = [];
  const recoveryHashes: string[] = [];
  for (let i = 0; i < 10; i++) {
    const raw = generateRecoveryCode();
    recoveryPlain.push(raw);
    recoveryHashes.push(await hashToken(raw));
  }
  await persistNewTotpEnrolment(c.env, user.id, proposedSecret, recoveryHashes, step);
  try { await setUserFactor(c.env, user.id, 'totp'); } catch {}
  // Clear the step-up nag AND bump jwt_min_iat so the lower-assurance
  // session minted at recovery time is invalidated (forces a fresh
  // login with the new TOTP, which lands at factor='totp').
  //
  // D165 — THE ONE SITE THAT DOES NOT CALL `bumpJwtMinIat`, deliberately. These
  // two columns move together in ONE statement: clearing the step-up nag while
  // the lower-assurance session is still valid is exactly the state this write
  // exists to leave behind, so splitting it in two to reuse the helper would
  // trade a real atomicity guarantee for a tidier call site. What it DOES share
  // is `jwtMinIatFloor()` — this site had re-typed the arithmetic and dropped
  // the `+1`, so the session minted at recovery time survived if it was minted
  // in the same second as its own invalidation.
  const nowSec = jwtMinIatFloor();
  // D189 — THE TWO HALVES NOW LIVE IN TWO TABLES, AND THE BATCH IS WHAT KEEPS
  // D165'S GUARANTEE TRUE. The note above argues these move together in ONE
  // statement because clearing the step-up nag while the lower-assurance
  // session is still valid is exactly the state this write exists to leave
  // behind. `recovery_step_up_due_at` is no longer a column on `users` — it
  // could never be one, `users` being at D1's 100-column cap, and migration
  // 277 moved it to `user_recovery_state` — so the single statement is not
  // available any more. `DB.batch` runs its statements as one transaction,
  // which preserves the property rather than trading it away for a tidier
  // diff. Splitting this into two awaits would reintroduce exactly the window
  // D165 closed.
  await c.env.DB.batch([
    c.env.DB.prepare(
      `INSERT INTO user_recovery_state (user_id, step_up_due_at, updated_at)
       VALUES (?, NULL, datetime('now'))
       ON CONFLICT(user_id) DO UPDATE SET step_up_due_at = NULL,
                                          updated_at     = datetime('now')`,
    ).bind(user.id),
    c.env.DB.prepare(`UPDATE users SET jwt_min_iat = ? WHERE id = ?`).bind(nowSec, user.id),
  ]);
  // D666: the old sessions end, and so does every AI assistant's grant.
  await revokeAllGrants(c.env, user.id);
  await sql`INSERT INTO activity_logs (action, details, actor, user_id)
            VALUES ('totp_reenrolled_post_recovery',
                    'Fresh authenticator paired after recovery; old session signed out',
                    ${user.email}, ${user.id})`;
  await sql.end();
  return c.json({
    ok: true,
    recovery_codes: recoveryPlain,
    note: 'Save these one-time recovery codes somewhere safe. Sign in again with your new authenticator.',
  });
});

// --- Task #11: first-time optional TOTP enrolment ----------------------------
//
// Two-phase flow mirroring /totp/re-enrol/*, but for users who have NO
// authenticator yet (magic-link / Google / freshly-verified classic signups).
// start() only PROPOSES a secret — nothing persists until confirm() proves the
// user's app produces valid codes for it, so an abandoned wizard leaves zero
// half-enrolled state. confirm() then upgrades the CURRENT session in place
// (factor='totp', assurance 'full'): the user just presented exactly the
// evidence a TOTP login would, so forcing a re-login would add nothing.
//
//   POST /totp/enrol/start    → { totp_secret, provisioning_uri, qr_code }
//   POST /totp/enrol/confirm  { totp_secret, totp_code } → { ok, recovery_codes }
//
// No rate limit on confirm: the client supplies the secret it is verifying
// against, so guessing codes has zero attack value.

settings.post('/totp/enrol/start', memberCredentialOnly, async (c) => {
  await ensureSchema(c.env);
  const user = await requireAuth(c);
  const support = await refuseSupportSession(c, user.id);
  if (support) return support;
  const refused = await refuseFactorChange(c, user.id);
  if (refused) return refused;
  if (await hasTotpConfigured(c.env, user.id)) {
    return c.json({ error: 'already_configured', message: 'An authenticator is already set up on this account. Use re-pair instead.' }, 403);
  }
  const secret = new Secret();
  const t = new TOTP({ issuer: 'Axal VC StudioOS', label: user.email, secret });
  const uri = t.toString();
  let qrBase64: string | null = null;
  try {
    const dataUrl = await QRCode.toDataURL(uri);
    qrBase64 = dataUrl.replace('data:image/png;base64,', '');
  } catch {}
  return c.json({ totp_secret: secret.base32, provisioning_uri: uri, qr_code: qrBase64 });
});

settings.post('/totp/enrol/confirm', memberCredentialOnly, async (c) => {
  await ensureSchema(c.env);
  const user = await requireAuth(c);
  const support = await refuseSupportSession(c, user.id);
  if (support) return support;
  const refused = await refuseFactorChange(c, user.id);
  if (refused) return refused;
  const body = await c.req.json().catch(() => ({} as any));
  const proposedSecret = clampStr(body?.totp_secret, 64);
  const code = clampStr(body?.totp_code, 12);
  if (!proposedSecret || !code) return c.json({ error: 'totp_secret and totp_code required' }, 400);
  if (await hasTotpConfigured(c.env, user.id)) {
    return c.json({ error: 'already_configured' }, 403);
  }
  let step: number | null;
  try { step = totpStepOf(proposedSecret, code); }
  catch { return c.json({ error: 'invalid_secret' }, 400); }
  if (step === null) {
    return c.json(WRONG_TOTP_CODE, 400);
  }
  // Recovery codes in the canonical XXXX-XXXX-XXXX format — the only shape
  // tryConsumeRecoveryCode will redeem at login.
  const recoveryPlain: string[] = [];
  const recoveryHashes: string[] = [];
  for (let i = 0; i < 10; i++) {
    const rc = generateRecoveryCode();
    recoveryPlain.push(rc);
    recoveryHashes.push(await hashToken(rc));
  }
  await persistNewTotpEnrolment(c.env, user.id, proposedSecret, recoveryHashes, step);
  try { await setUserFactor(c.env, user.id, 'totp'); } catch {}

  // Upgrade the current session in place — the point of optional enrolment is
  // that the user stays signed in. Deliberately NO jwt_min_iat bump (that
  // would evict this very session). last_step_up_at=now is exactly what
  // POST /auth/step-up grants after a TOTP proof; created_at is untouched so
  // requireStepUp's window math stays honest.
  const nowIso = new Date().toISOString();
  const sel = await selectJwt(c);
  const jti = sel?.payload?.jti as string | undefined;
  if (jti) {
    try {
      await c.env.DB.prepare(
        `UPDATE user_sessions
            SET factor = 'totp', assurance_level = 'full',
                last_step_up_at = ?, step_up_due_at = NULL
          WHERE jti = ? AND user_id = ?`,
      ).bind(nowIso, jti, user.id).run();
    } catch (e) { console.error('[settings:totp-enrol] session upgrade failed', e); }
  }
  const sql = getSQL(c.env);
  // Defensive: also clear the user-level relock deadline (getCurrentUser reads
  // session step_up_due_at || user_recovery_state.step_up_due_at; re-enrol clears
  // this too).
  try { await sql`UPDATE user_recovery_state SET step_up_due_at = NULL, updated_at = datetime('now') WHERE user_id = ${user.id}`; } catch {}
  const enrolled = await sql`INSERT INTO activity_logs (action, details, actor, user_id)
            VALUES ('totp_enrolled', 'Authenticator app enrolled (first-time, optional TOTP)', ${user.email}, ${user.id})
            RETURNING id`;
  await sql.end();

  // Security notification — standard factor-addition control (mirrors
  // auth_passkey_added). Best-effort; never blocks enrolment.
  //
  // D8536 part 3: under the delivery contract. The subject is the
  // `totp_enrolled` row just written, so the address is the account it names
  // and a queue retry of this alert reconciles instead of mailing it twice.
  try {
    const notifyIp = (c.req.header('cf-connecting-ip') || c.req.header('x-forwarded-for') || '').split(',')[0].trim().slice(0, 64) || 'unknown';
    const activityId = Number(enrolled[0]?.id);
    if (activityId) {
      await sendSecurityEmailBound(c.env, 'auth_totp_added', { flow: 'alert', subject: { kind: 'totp_enrolment', id: activityId }, attempt: 1 },
        { name: user.name || user.email, ip: notifyIp }, { userId: user.id });
    }
  } catch (e) { console.error('[settings:totp-enrol] notification email failed', (e as Error)?.name || 'Error'); }

  return c.json({
    ok: true,
    recovery_codes: recoveryPlain,
    note: 'Save these one-time recovery codes somewhere safe — they will not be shown again.',
  });
});

settings.post('/totp/repair', memberCredentialOnly, async (c) => {
  await ensureSchema(c.env);
  const user = await requireAuth(c);
  const support = await refuseSupportSession(c, user.id);
  if (support) return support;
  const body = await c.req.json().catch(() => ({} as any));
  const code = clampStr(body?.totp_code, 12);
  if (!code) return c.json({ error: 'Current TOTP code required' }, 400);
  // The count `/api/auth/step-up` uses: one per account for a signed-in person's code checks.
  const gate = rateGate(c, await codeCheckLimit(c.env, `stepup:${user.id}`), 'Too many attempts. Please wait a few minutes.');
  if (gate) return gate;

  const sql = getSQL(c.env);
  // Task #1 — read the current secret from `auth_totp` (with legacy
  // password_hash fallback handled inside loadTotp). Re-pair persists the
  // NEW secret to auth_totp via persistNewTotpEnrolment; password_hash is
  // no longer mutated.
  const userRow = await sql`SELECT password_hash, totp_recovery_codes FROM users WHERE id = ${user.id}`;
  const totpRow = userRow.length
    ? await loadTotp(c.env, user.id, userRow[0].password_hash, userRow[0].totp_recovery_codes)
    : null;
  if (!totpRow) {
    await sql.end();
    return c.json({ error: 'TOTP is not configured for this account' }, 400);
  }
  const accepted = await useTotpCode(c.env, user.id, totpRow.secret, code);
  if (accepted !== 'ok') {
    await sql.end();
    return c.json(accepted === 'used' ? TOTP_CODE_USED : WRONG_TOTP_CODE, 400);
  }

  const secret = new Secret();
  const newTotp = new TOTP({ issuer: 'Axal VC StudioOS', label: user.email, secret });
  const newSecret = secret.base32;
  // D430 — a repair mints a new SECRET and keeps the recovery set the person
  // holds. That set is the one login consumes from, `users.totp_recovery_codes`
  // (read above), never the `auth_totp` mirror `loadTotp` returned: before
  // D430 regenerate wrote the `users` column alone, so the mirror could still
  // hold the set the person had just discarded, and re-persisting it here
  // brought those codes back to life and killed the ones they had saved.
  await persistNewTotpEnrolment(c.env, user.id, newSecret, recoveryCodesOf(userRow[0].totp_recovery_codes));
  try { await setUserFactor(c.env, user.id, 'totp'); } catch {}
  // Invalidate existing sessions — the user is about to scan a new QR.
  //
  // D165 — the third inlined copy that dropped the `+1`, on a handler whose own
  // response says "Your existing sessions have been signed out."
  await bumpJwtMinIat(c.env, user.id);
  // Task #50 — clear the step-up deadline once the user has re-paired
  // their authenticator. The cool-off is intentionally NOT cleared
  // (the spec ties it to time, not factor enrolment) but the auto-
  // relock guard in getCurrentUser() now stops firing.
  try {
    await sql`UPDATE user_recovery_state SET step_up_due_at = NULL, updated_at = datetime('now') WHERE user_id = ${user.id}`;
  } catch {}
  await sql`INSERT INTO activity_logs (action, details, actor, user_id)
            VALUES ('totp_repaired', 'User re-paired TOTP from /settings; all sessions invalidated',
                    ${user.email}, ${user.id})`;
  await sql.end();

  const uri = newTotp.toString();
  let qrBase64: string | null = null;
  try {
    const dataUrl = await QRCode.toDataURL(uri);
    qrBase64 = dataUrl.replace('data:image/png;base64,', '');
  } catch {}
  return c.json({
    ok: true,
    totp_secret: newSecret,
    provisioning_uri: uri,
    qr_code: qrBase64,
    message: 'Scan the new QR with your authenticator. Your existing sessions have been signed out.',
  });
});

// --- Sessions: sign out everywhere ------------------------------------------

settings.post('/sessions/revoke-all', async (c) => {
  await ensureSchema(c.env);
  const user = await requireAuth(c);
  const sql = getSQL(c.env);
  // D165 — this site was the only one of four that had the `+1`, and its comment
  // is where the rule was written down. Both now live in `bumpJwtMinIat`, so the
  // rule cannot be re-typed correctly here and wrongly three handlers up again.
  const nowSec = await bumpJwtMinIat(c.env, user.id);
  await sql`INSERT INTO activity_logs (action, details, actor, user_id)
            VALUES ('sessions_revoked_all', 'User revoked all active sessions from /settings',
                    ${user.email}, ${user.id})`;
  await sql.end();
  return c.json({ ok: true, revoked_at: nowSec });
});

// --- Account: delete request + data export ----------------------------------

settings.post('/account/delete-request', async (c) => {
  await ensureSchema(c.env);
  const user = await requireAuth(c);
  const sql = getSQL(c.env);
  // D168/D4675 — THE OPEN FLAG AND THE LEDGER ROW HQ CAN LATER CLOSE, in one
  // batch (`requestErasure`). Asking twice while one is open keeps the first
  // receipt stamp, so the clock has one value. If the ledger cannot be
  // written the flag is still set: a member must never be unable to ask, and
  // HQ's close derives the missing row from the flag.
  await requestErasure(c.env, user.id);
  // D666: an account asking to be erased keeps no AI assistant connected.
  await revokeAllGrants(c.env, user.id);
  await sql`INSERT INTO activity_logs (action, details, actor, user_id)
            VALUES ('account_deletion_requested',
                    'User requested account deletion via /settings (manual review required)',
                    ${user.email}, ${user.id})`;
  await sql.end();
  return c.json({ ok: true, message: 'Deletion request received. Our team will reach out within 7 days.' });
});

settings.post('/account/delete-request/cancel', async (c) => {
  await ensureSchema(c.env);
  const user = await requireAuth(c);
  const sql = getSQL(c.env);
  // D168/D4675 — `withdrawn` IS THE SUBJECT'S OWN OUTCOME, written with the
  // flag in one batch (`cancelErasure`), naming no operator. `cancelled` is
  // false when no request was open — HQ closed it first — and then nothing
  // is recorded as cancelled over the decision already on file.
  const { cancelled } = await cancelErasure(c.env, user.id);
  if (cancelled) {
    await sql`INSERT INTO activity_logs (action, details, actor, user_id)
              VALUES ('account_deletion_cancelled', 'User cancelled their pending deletion request',
                      ${user.email}, ${user.id})`;
  }
  await sql.end();
  return c.json({ ok: true, cancelled });
});

settings.get('/data-export', async (c) => {
  await ensureSchema(c.env);
  const user = await requireAuth(c);
  const sql = getSQL(c.env);
  const userRow = await sql`SELECT id, uid, email, name, role, bio, jurisdictions, socials,
                                   notification_prefs, privacy_prefs, role_prefs,
                                   kyc_status, created_at, last_active_at
                            FROM users WHERE id = ${user.id}`;
  const activity = await sql`SELECT action, details, created_at FROM activity_logs WHERE user_id = ${user.id} ORDER BY created_at DESC LIMIT 500`;
  await sql.end();
  // D1530 (#3849, E5): the agents, rule books, memory notes and run history this member can see.
  let agents: unknown = null;
  try {
    const { exportAgentData } = await import('../services/agents/memory');
    agents = await exportAgentData(c.env, user as any);
  } catch { agents = { unavailable: true }; }
  const payload = {
    exported_at: new Date().toISOString(),
    user: userRow[0] || null,
    recent_activity: activity,
    agents,
    note: 'This export contains your account profile and the most recent 500 activity log entries. For a full export across all sub-systems (deals, projects, KYC), contact support.',
  };
  return new Response(JSON.stringify(payload, null, 2), {
    headers: {
      'content-type': 'application/json',
      'content-disposition': `attachment; filename="axal-data-export-${user.uid || user.id}.json"`,
    },
  });
});

// --- Sessions: list + per-session revoke ------------------------------------

settings.get('/sessions', async (c) => {
  await ensureSchema(c.env);
  const user = await requireAuth(c);
  // D4616 — the shared rule (services/sessionStatus.ts), scoped to the caller:
  // each row says whether it still opens a door, and `active_count` counts only
  // those, as /security and HQ do.
  const currentJti = await currentJtiFromRequest(c);
  const [sessions, activeCount] = await Promise.all([
    listOwnSessions(c.env, user.id, currentJti),
    countOwnActiveSessions(c.env, user.id),
  ]);
  return c.json({ sessions, active_count: activeCount });
});

settings.post('/sessions/:id/revoke', async (c) => {
  await ensureSchema(c.env);
  const user = await requireAuth(c);
  const id = parseInt(c.req.param('id') || '0', 10);
  if (!id) return c.json({ error: 'session id required' }, 400);
  // D481 — the revoke is shared with HQ · Security; `user.id` keeps this door
  // to the caller's own rows.
  const out = await revokeUserSession(c.env, id, user.id);
  if (out.outcome === 'not_found') return c.json({ error: 'Not found' }, 404);
  // D4614 — one revocation, one audit row. `already_revoked` (a repeat, or the
  // loser of a concurrent revoke) changed nothing, so it records nothing; the
  // caller is still told the session is ended, as before (D4618).
  if (out.outcome === 'revoked') {
    const sql = getSQL(c.env);
    await sql`INSERT INTO activity_logs (action, details, actor, user_id)
              VALUES ('session_revoked', ${`User revoked session ${id} from /settings`}, ${user.email}, ${user.id})`;
    await sql.end();
  }
  return c.json({ ok: true });
});

// --- TOTP recovery codes ----------------------------------------------------
//
// 8 one-time codes formatted XXXX-XXXX-XXXX, each ~62 bits of entropy. We
// store SHA-256 hashes in users.totp_recovery_codes and return the plaintext
// to the user exactly once. Login consumption (verifying a code instead of a
// TOTP) is intentionally a follow-up — this surface only covers generation
// and rotation, which is the architect's explicit ask for "recovery codes
// management".

/**
 * D430 — the recovery set as login reads it: `users.totp_recovery_codes`,
 * a JSON array of hashes, or the empty set when the column holds nothing
 * parseable (which is also the set login would accept from it).
 */
function recoveryCodesOf(json: string | null | undefined): string[] {
  const arr = safeJson<unknown>(json, []);
  return Array.isArray(arr) ? arr.filter((h): h is string => typeof h === 'string') : [];
}

function generateRecoveryCode(): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // skip ambiguous I,O,0,1
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  const chars: string[] = [];
  for (let i = 0; i < 12; i++) chars.push(alphabet[bytes[i] % alphabet.length]);
  return `${chars.slice(0, 4).join('')}-${chars.slice(4, 8).join('')}-${chars.slice(8, 12).join('')}`;
}

settings.post('/totp/recovery-codes/regenerate', memberCredentialOnly, async (c) => {
  await ensureSchema(c.env);
  const user = await requireAuth(c);
  const support = await refuseSupportSession(c, user.id);
  if (support) return support;
  const body = await c.req.json().catch(() => ({} as any));
  const code = clampStr(body?.totp_code, 12);
  if (!code) return c.json({ error: 'Current TOTP code required' }, 400);
  // The count `/api/auth/step-up` uses: one per account for a signed-in person's code checks.
  const gate = rateGate(c, await codeCheckLimit(c.env, `stepup:${user.id}`), 'Too many attempts. Please wait a few minutes.');
  if (gate) return gate;
  const sql = getSQL(c.env);
  // Task #1 — load via authTotp service (auth_totp row → legacy fallback).
  const userRow = await sql`SELECT password_hash, totp_recovery_codes FROM users WHERE id = ${user.id}`;
  const totpRow = userRow.length
    ? await loadTotp(c.env, user.id, userRow[0].password_hash, userRow[0].totp_recovery_codes)
    : null;
  if (!totpRow) {
    await sql.end();
    return c.json({ error: 'TOTP is not configured for this account' }, 400);
  }
  const accepted = await useTotpCode(c.env, user.id, totpRow.secret, code);
  if (accepted !== 'ok') {
    await sql.end();
    return c.json(accepted === 'used' ? TOTP_CODE_USED : WRONG_TOTP_CODE, 400);
  }
  // T5 — 10 codes (was 8) to match the audit-plan spec and the Settings UI
  // copy ("X of 10 remaining"). Single-use semantics are enforced on the
  // login path (auth.ts:tryConsumeRecoveryCode).
  const plain: string[] = [];
  const hashes: string[] = [];
  for (let i = 0; i < 10; i++) {
    const c1 = generateRecoveryCode();
    plain.push(c1);
    hashes.push(await hashToken(c1));
  }
  // D430 — both stores in one batch. Writing `users.totp_recovery_codes`
  // alone left `auth_totp.recovery_hashes` holding the discarded set, which
  // the next /totp/repair read back and re-persisted to both columns.
  await replaceRecoveryHashes(c.env, user.id, hashes);
  await sql`INSERT INTO activity_logs (action, details, actor, user_id)
            VALUES ('totp_recovery_codes_regenerated', 'User regenerated TOTP recovery codes', ${user.email}, ${user.id})`;
  await sql.end();
  return c.json({
    ok: true,
    codes: plain,
    message: 'Save these codes somewhere safe — they will not be shown again. Each code can be used once if you lose access to your authenticator.',
  });
});

// --- Founder co-founder invites ---------------------------------------------

settings.get('/founder/invites', async (c) => {
  await ensureSchema(c.env);
  const user = await requireAuth(c);
  if (!holdsLicence(user, 'founder')) return c.json({ error: 'Founder role required' }, 403);
  const sql = getSQL(c.env);
  const rows = await sql`
    SELECT id, project_id, invitee_email, invitee_name, role, created_at, expires_at, accepted_at, revoked_at
    FROM founder_invites
    WHERE inviter_user_id = ${user.id}
    ORDER BY created_at DESC
    LIMIT 100
  `;
  await sql.end();
  return c.json({ invites: rows, cap_per_project: FOUNDER_INVITE_CAP_PER_PROJECT });
});

settings.post('/founder/invites', async (c) => {
  await ensureSchema(c.env);
  const user = await requireAuth(c);
  if (!holdsLicence(user, 'founder')) return c.json({ error: 'Founder role required' }, 403);
  const body = await c.req.json().catch(() => ({} as any));
  const inviteeEmail = clampStr(body?.invitee_email, 254);
  if (!inviteeEmail || !isEmail(inviteeEmail)) return c.json({ error: 'Valid invitee_email required' }, 400);
  const inviteeName = clampStr(body?.invitee_name, 120);
  const role = clampStr(body?.role, 40) || 'co-founder';
  const projectId = body?.project_id != null ? parseInt(String(body.project_id), 10) || null : null;

  const sql = getSQL(c.env);
  // Authorization: if a project_id is supplied, the inviting founder must
  // own that project. Without this check, any founder could consume the
  // invite cap on any other founder's project (broken access control).
  if (projectId !== null) {
    if (!user.founder_id) {
      await sql.end();
      return c.json({ error: 'Founder profile required to invite to a project' }, 403);
    }
    // Company scoping: a founder acting for one company must not invite a
    // collaborator onto another company's project. Two full literals; the
    // refusal is the existing one, so a project in the other company is
    // indistinguishable from one that does not exist.
    const inviteCompanyId = await activeCompanyFor(c, user);
    const owns = inviteCompanyId === null
      ? await sql`SELECT id FROM projects WHERE id = ${projectId} AND founder_id = ${user.founder_id} AND deleted_at IS NULL`
      : await sql`SELECT id FROM projects WHERE id = ${projectId} AND founder_id = ${user.founder_id} AND (company_id = ${inviteCompanyId} OR company_id IS NULL) AND deleted_at IS NULL`;
    if (!owns.length) {
      await sql.end();
      return c.json({ error: 'Project not found or not owned by you' }, 403);
    }
  }
  // Cap pending+accepted invites per project (or per inviter when project null).
  const countRows = projectId
    ? await sql`SELECT COUNT(*) AS n FROM founder_invites WHERE project_id = ${projectId} AND revoked_at IS NULL`
    : await sql`SELECT COUNT(*) AS n FROM founder_invites WHERE project_id IS NULL AND inviter_user_id = ${user.id} AND revoked_at IS NULL`;
  const n = Number(countRows[0]?.n || 0);
  if (n >= FOUNDER_INVITE_CAP_PER_PROJECT) {
    await sql.end();
    return c.json({ error: `Invite cap reached (${FOUNDER_INVITE_CAP_PER_PROJECT} per project)` }, 409);
  }

  const tokenRaw = generateToken();
  const tokenHash = await hashToken(tokenRaw);
  const expires = new Date(Date.now() + FOUNDER_INVITE_EXPIRY_DAYS * 86400 * 1000).toISOString();
  const invited = await sql`INSERT INTO founder_invites
            (project_id, inviter_user_id, invitee_email, invitee_name, role, token_hash, expires_at)
            VALUES (${projectId}, ${user.id}, ${inviteeEmail}, ${inviteeName}, ${role}, ${tokenHash}, ${expires})
            RETURNING id`;
  await sql`INSERT INTO activity_logs (action, details, actor, user_id)
            VALUES ('cofounder_invited', ${`Invited ${inviteeEmail} as ${role}`}, ${user.email}, ${user.id})`;
  await sql.end();

  const acceptUrl = `${APP_URL(c.env)}/invites/cofounder?token=${tokenRaw}`;
  // D8536 part 3: under the delivery contract; the invitation row is the
  // subject and names the address. The body is the one this invite has
  // always been sent with.
  const sent = (await sendVerificationEmailBound(c.env,
    { flow: 'invitation', subject: { kind: 'founder_invite', id: Number(invited[0]?.id) }, attempt: 1 },
    inviteeName || inviteeEmail, acceptUrl).catch(() => null))?.state === 'accepted';
  return c.json({
    ok: true,
    invitee_email: inviteeEmail,
    expires_at: expires,
    accept_url: !sent ? acceptUrl : undefined,
    email_sent: sent,
  });
});

settings.delete('/founder/invites/:id', async (c) => {
  await ensureSchema(c.env);
  const user = await requireAuth(c);
  if (!holdsLicence(user, 'founder')) return c.json({ error: 'Founder role required' }, 403);
  const id = parseInt(c.req.param('id') || '0', 10);
  if (!id) return c.json({ error: 'invite id required' }, 400);
  const sql = getSQL(c.env);
  const owned = await sql`SELECT id FROM founder_invites WHERE id = ${id} AND inviter_user_id = ${user.id} AND revoked_at IS NULL`;
  if (!owned.length) { await sql.end(); return c.json({ error: 'Not found' }, 404); }
  await sql`UPDATE founder_invites SET revoked_at = datetime('now') WHERE id = ${id}`;
  await sql.end();
  return c.json({ ok: true });
});

// ---------------------------------------------------------------------------
// Task #20 — Phase B · Prompt 6 — Settings expansion (tabbed).
//
// New surfaces backed by the `user_settings` table (services/userSettings.ts +
// sql/migrations/002_user_settings.sql). The legacy GET/PATCH /api/settings
// remains the canonical channel for name/bio/socials/jurisdictions/role_prefs;
// the sub-routes below own everything in user_settings (theme, density,
// sidebar_default, profile_slug, timezone, locale, quiet hours, visibility,
// show_in_directory, etc.). Each sub-route is a focused projection of the
// row, returning only the fields the matching UI tab needs.
// ---------------------------------------------------------------------------

function pickProfile(row: UserSettingsRow) {
  return {
    timezone: row.timezone,
    locale: row.locale,
    pronouns: row.pronouns,
    archetype_sex: row.archetype_sex ?? null,
    profile_slug: row.profile_slug,
  };
}
function pickPrivacy(row: UserSettingsRow) {
  return {
    // D702 — the visibility the profile is SERVED with, not the stored word:
    // a member who never chose reads Public, as their profile is served.
    visibility: effectiveVisibility(row.visibility, row.visibility_chosen_at ?? null),
    visibility_chosen: !!row.visibility_chosen_at,
    show_in_directory: !!row.show_in_directory,
    discoverable: !!row.discoverable,
    matching_opt_in: !!row.matching_opt_in,
    revision: Number(row.privacy_revision ?? 0),
  };
}

// Task #19 — the "Include me in matching" consent may only be enabled once the
// user's profile is at least MATCHING_MIN_COMPLETION_PCT complete. Read the
// stored completeness ring (recomputed after every profile save) cheaply.
async function getProfileCompletionPct(env: Env, userId: number): Promise<number> {
  try {
    const r = await env.DB.prepare(`SELECT profile_completion_pct FROM users WHERE id = ?`)
      .bind(userId).first<{ profile_completion_pct: number | null }>();
    return Number(r?.profile_completion_pct) || 0;
  } catch { return 0; }
}

async function privacyResponse(env: Env, userId: number, row: UserSettingsRow) {
  const pct = await getProfileCompletionPct(env, userId);
  return {
    ...pickPrivacy(row),
    profile_completion_pct: pct,
    matching_min_pct: MATCHING_MIN_COMPLETION_PCT,
    matching_eligible: pct >= MATCHING_MIN_COMPLETION_PCT,
  };
}
function pickAppearance(row: UserSettingsRow) {
  return {
    theme: row.theme,
    density: row.density,
    sidebar_default: row.sidebar_default,
  };
}
function pickNotifications(row: UserSettingsRow) {
  let email: Record<string, boolean> = {};
  let inapp: Record<string, boolean> = {};
  try { email = JSON.parse(row.notif_categories_email || '{}'); } catch {}
  try { inapp = JSON.parse(row.notif_categories_inapp || '{}'); } catch {}
  return {
    digest_frequency: row.digest_frequency,
    notif_categories_email: email,
    notif_categories_inapp: inapp,
    // D4615 — the switches as delivery reads them (unset is on; a mandatory category is always on) and the
    // categories whose switch is locked, so Settings draws what `notify()` does.
    effective_categories: effectiveCategoryDefaults({ email, inapp }),
    quiet_hours_start: row.quiet_hours_start,
    quiet_hours_end: row.quiet_hours_end,
    quiet_hours_tz: row.quiet_hours_tz,
    revision: Number(row.notifications_revision ?? 0),
  };
}
function pickFeatureFlags(row: UserSettingsRow): Record<string, boolean> {
  try { return JSON.parse(row.feature_flags || '{}'); } catch { return {}; }
}

/** D4615 — the public-profile revision, kept inside `users.privacy_prefs` (users is at D1's column limit). */
function publicProfileRevisionOf(raw: unknown): number {
  const v = safeJson<any>(raw, {})?.revision;
  return typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : 0;
}

function handleSettingsError(c: Context<{ Bindings: Env }>, e: unknown) {
  if (e instanceof SettingsConflictError) {
    const current = e.group === 'privacy' ? { ...pickPrivacy(e.current), revision: Number(e.current.privacy_revision ?? 0) } : pickNotifications(e.current);
    const message = 'These settings changed in another tab or save since you opened them, so nothing was saved. The other change is shown; make yours again if you still want it.';
    return refuse(c, 409, { code: e.group === 'privacy' ? 'privacy_conflict' : 'notifications_conflict', message, extra: { current } });
  }
  if (e instanceof SettingsValidationError) {
    // Task #14 — return a field-level error envelope so the
    // /account/notifications form can inline messages next to the
    // offending input rather than firing a generic toast.
    const body: Record<string, unknown> = { error: e.message };
    if (e.field) {
      body.field = e.field;
      body.errors = { [e.field]: e.message };
    }
    return c.json(body, e.status as any);
  }
  console.error('[settings v2] update failed', e);
  return c.json({ error: 'Update failed' }, 500);
}

// GET /api/settings/v2 — full user_settings row (all tabs at once).
settings.get('/v2', async (c) => {
  await ensureSchema(c.env);
  const user = await requireAuth(c);
  const row = await getUserSettings(c.env, user.id);
  return c.json({
    profile: pickProfile(row),
    privacy: pickPrivacy(row),
    appearance: pickAppearance(row),
    notifications: pickNotifications(row),
    feature_flags: pickFeatureFlags(row),
  });
});

// --- Profile sub-route ------------------------------------------------------
settings.get('/profile', async (c) => {
  await ensureUserSettingsTable(c.env);
  const user = await requireAuth(c);
  const row = await getUserSettings(c.env, user.id);
  return c.json(pickProfile(row));
});
settings.put('/profile', async (c) => {
  await ensureUserSettingsTable(c.env);
  const user = await requireAuth(c);
  const body = await c.req.json().catch(() => ({} as any));
  const patch: UserSettingsPatch = {};
  if ('timezone' in body) patch.timezone = body.timezone;
  if ('locale' in body) patch.locale = body.locale;
  if ('pronouns' in body) patch.pronouns = body.pronouns;
  if ('archetype_sex' in body) patch.archetype_sex = body.archetype_sex;
  if ('profile_slug' in body) patch.profile_slug = body.profile_slug;
  try {
    const row = await upsertUserSettings(c.env, user.id, patch);
    return c.json(pickProfile(row));
  } catch (e) { return handleSettingsError(c, e); }
});

// --- Profile / Personal + Corporate sub-routes (Task #16, slice 1) ---------
//
// Two new surfaces under /api/settings/profile/{personal,corporate}. The
// existing /profile (above) keeps its UserSettings-row contract — locale,
// timezone, pronouns, profile_slug. These new routes own the identity +
// legal-entity blocks contracts depend on. PII (tax_id, phone) is stored
// encrypted via services/columnCipher.ts; reads only ever return *_last4.
async function recordProfileAudit(
  env: Env, userId: number, email: string, action: string, summary: string,
) {
  try {
    const sql = getSQL(env);
    const actor = await hashEmail(email || '');
    await sql`INSERT INTO activity_logs (action, details, actor, user_id)
              VALUES (${action}, ${summary}, ${actor}, ${userId})`;
    await sql.end();
  } catch (e) {
    console.error('[profile audit] failed', e);
  }
}

function handleProfileError(c: Context<{ Bindings: Env }>, e: unknown) {
  if (e instanceof ProfileValidationError) {
    // AE-1: mirror handleSettingsError envelope so the UI can inline
    // {errors: {field: msg}} the same way for both validators.
    const body: Record<string, unknown> = { error: e.message };
    if (e.field) {
      body.field = e.field;
      body.errors = { [e.field]: e.message };
    }
    return c.json(body, e.status as any);
  }
  console.error('[profile expansion] update failed', e);
  return c.json({ error: 'Update failed' }, 500);
}

settings.get('/profile/personal', async (c) => {
  await ensureProfileExpansionSchema(c.env);
  const user = await requireAuth(c);
  try { return c.json(await getPersonalProfile(c.env, user.id)); }
  catch (e) { return handleProfileError(c, e); }
});
settings.put('/profile/personal', async (c) => {
  await ensureProfileExpansionSchema(c.env);
  const user = await requireAuth(c);
  const body = await c.req.json().catch(() => ({} as any));
  try {
    const updated = await updatePersonalProfile(c.env, user.id, body);
    await recordProfileAudit(
      c.env, user.id, user.email, 'profile_personal_updated',
      `Updated personal profile fields: ${Object.keys(body).join(', ') || '(none)'}`,
    );
    return c.json(updated);
  } catch (e) { return handleProfileError(c, e); }
});

// --- Profile / Identity + Details + Legal-entity aliases (Task #25, AE-1) --
//
// Three named projections over the same underlying data the `/profile/personal`
// + `/profile/corporate` routes already own. The Settings UI is split into
// these three tabs, so the API mirrors that grouping; each surface validates
// only the keys it owns and never silently drops siblings.
//
//   identity      — display_name, headline, pronouns, profile_slug, timezone,
//                   locale  + full_legal_name, date_of_birth, nationality
//   details       — address_line1/2, city, state_or_region, postal_code,
//                   country, phone_e164, tax_residency_country, tax_id_number
//   legal-entity  — alias of /profile/corporate (entity + signing authority + UBOs)
//
// PII (tax_id, phone) is encrypted at rest via columnCipher inside
// updatePersonalProfile / updateCorporateProfile — we never see plaintext on
// the read path. profile_completion_pct is recomputed inside those helpers
// and returned in every response.
const IDENTITY_PERSONAL_KEYS = ['display_name','headline','full_legal_name','date_of_birth','nationality'] as const;
const IDENTITY_SETTINGS_KEYS = ['pronouns','archetype_sex','profile_slug','timezone','locale'] as const;
const DETAILS_PERSONAL_KEYS = [
  'tax_residency_country','tax_id_number','phone_e164',
  'address_line1','address_line2','city','state_or_region','postal_code','country',
] as const;

function pickIdentity(
  personal: Awaited<ReturnType<typeof getPersonalProfile>>,
  settingsRow: UserSettingsRow,
  corporate: Awaited<ReturnType<typeof getCorporateProfile>>,
) {
  return {
    display_name: personal.display_name,
    headline: personal.headline,
    pronouns: settingsRow.pronouns,
    archetype_sex: settingsRow.archetype_sex ?? null,
    profile_slug: settingsRow.profile_slug,
    timezone: settingsRow.timezone,
    locale: settingsRow.locale,
    full_legal_name: personal.full_legal_name,
    date_of_birth: personal.date_of_birth,
    nationality: personal.nationality,
    profile_completion_pct: personal.profile_completion_pct,
    // AE-2: backend-authoritative "what to fill next" list. Mirrors the
    // same field set computeCompletionPct uses, so the Settings top
    // banner never disagrees with the ring percentage.
    missing_required_fields: computeMissingRequiredFields(personal, corporate),
  };
}

function pickDetails(personal: Awaited<ReturnType<typeof getPersonalProfile>>) {
  return {
    tax_residency_country: personal.tax_residency_country,
    tax_id_last4: personal.tax_id_last4,
    has_tax_id: personal.has_tax_id,
    phone_last4: personal.phone_last4,
    has_phone: personal.has_phone,
    address_line1: personal.address_line1,
    address_line2: personal.address_line2,
    city: personal.city,
    state_or_region: personal.state_or_region,
    postal_code: personal.postal_code,
    country: personal.country,
    profile_completion_pct: personal.profile_completion_pct,
  };
}

settings.get('/profile/identity', async (c) => {
  await ensureProfileExpansionSchema(c.env);
  await ensureUserSettingsTable(c.env);
  const user = await requireAuth(c);
  try {
    const [p, s, corp] = await Promise.all([
      getPersonalProfile(c.env, user.id),
      getUserSettings(c.env, user.id),
      getCorporateProfile(c.env, user.id),
    ]);
    return c.json(pickIdentity(p, s, corp));
  } catch (e) { return handleProfileError(c, e); }
});
settings.put('/profile/identity', async (c) => {
  await ensureProfileExpansionSchema(c.env);
  await ensureUserSettingsTable(c.env);
  const user = await requireAuth(c);
  const body = await c.req.json().catch(() => ({} as Record<string, unknown>));
  const personalPatch: Record<string, unknown> = {};
  for (const k of IDENTITY_PERSONAL_KEYS) if (k in body) personalPatch[k] = (body as any)[k];
  const settingsPatch: UserSettingsPatch = {};
  for (const k of IDENTITY_SETTINGS_KEYS) {
    if (k in body) (settingsPatch as any)[k] = (body as any)[k];
  }
  try {
    // Validate the user_settings half FIRST — its errors are field-level
    // and cheap; running personal updates first would commit a half-write
    // before the settings validation rejects.
    const sRow = Object.keys(settingsPatch).length
      ? await upsertUserSettings(c.env, user.id, settingsPatch)
      : await getUserSettings(c.env, user.id);
    const pRow = Object.keys(personalPatch).length
      ? await updatePersonalProfile(c.env, user.id, personalPatch)
      : await getPersonalProfile(c.env, user.id);
    if (Object.keys(personalPatch).length) {
      await recordProfileAudit(
        c.env, user.id, user.email, 'profile_identity_updated',
        `Updated identity fields: ${Object.keys(body).join(', ') || '(none)'}`,
      );
    }
    const corp = await getCorporateProfile(c.env, user.id);
    return c.json(pickIdentity(pRow, sRow, corp));
  } catch (e) {
    if (e instanceof SettingsValidationError) return handleSettingsError(c, e);
    return handleProfileError(c, e);
  }
});

// Task #66 — structured public career background (experience / education /
// certifications) + website. Rendered on the public person profile.
settings.get('/profile/background', async (c) => {
  await ensureProfileExpansionSchema(c.env);
  const user = await requireAuth(c);
  try { return c.json(await getProfileBackground(c.env, user.id)); }
  catch (e) { return handleProfileError(c, e); }
});
settings.put('/profile/background', async (c) => {
  await ensureProfileExpansionSchema(c.env);
  const user = await requireAuth(c);
  const body = await c.req.json().catch(() => ({} as Record<string, unknown>));
  const patch: Record<string, unknown> = {};
  for (const k of ['experience', 'education', 'certifications', 'website']) {
    if (k in body) patch[k] = (body as any)[k];
  }
  try {
    const updated = await updateProfileBackground(c.env, user.id, patch);
    await recordProfileAudit(
      c.env, user.id, user.email, 'profile_background_updated',
      `Updated background fields: ${Object.keys(patch).join(', ') || '(none)'}`,
    );
    return c.json(updated);
  } catch (e) { return handleProfileError(c, e); }
});

// Task #67 — Autopopulate profile from LinkedIn.
//
// Two review-and-confirm endpoints. NOTHING is written on /preview; the client
// shows the parsed proposal, the user edits/deselects, then POSTs the reviewed
// proposal to /apply. Two sources:
//   - source:'account' — reads the connected LinkedIn identity (prod only; the
//     columns are populated at OAuth callback). Includes the licdn photo.
//   - source:'pdf'     — a LinkedIn "Save to PDF" export as a data: URI. Parsed
//     in-Worker with no external calls (sandboxed). PDF-only, 8 MB cap,
//     content-type + magic-byte validated, all text sanitized.
// Responses carry X-Content-Type-Options: nosniff.
function linkedinImportErr(c: Context, e: unknown) {
  if (e instanceof LinkedInImportError) {
    return c.json({ error: e.message, code: e.code }, e.status as 400);
  }
  console.error('[linkedin-import] unexpected:', (e as any)?.message || e);
  return c.json({ error: 'Import failed. Please try again.' }, 500);
}

settings.post('/profile/linkedin-import/preview', async (c) => {
  await ensureProfileExpansionSchema(c.env);
  await ensureSchema(c.env);
  const user = await requireAuth(c);
  const body = await c.req.json().catch(() => ({} as Record<string, unknown>));
  const source = body?.source === 'account' ? 'account' : body?.source === 'pdf' ? 'pdf' : null;
  if (!source) {
    return c.json({ error: "source must be 'account' or 'pdf'" }, 400);
  }
  try {
    let proposal: ImportProposal;
    if (source === 'account') {
      const sql = getSQL(c.env);
      const rows = await sql`SELECT u.linkedin_sub, u.linkedin_name, e.linkedin_picture_url
                             FROM users u
                             LEFT JOIN user_profile_ext e ON e.user_id = u.id
                             WHERE u.id = ${user.id}`;
      await sql.end();
      proposal = buildAccountProposal(rows[0] as any);
    } else {
      const { bytes } = decodePdfDataUri(body?.pdf_data_uri);
      const lines = await extractPdfLines(bytes);
      proposal = parseLinkedInProfile(lines);
    }
    c.header('X-Content-Type-Options', 'nosniff');
    return c.json({ proposal });
  } catch (e) { return linkedinImportErr(c, e); }
});

settings.post('/profile/linkedin-import/apply', async (c) => {
  await ensureProfileExpansionSchema(c.env);
  await ensureSchema(c.env);
  const user = await requireAuth(c);
  const body = await c.req.json().catch(() => ({} as Record<string, unknown>));
  try {
    const p = normalizeProposalForApply(body);
    const applied: string[] = [];

    // Identity fields → personal profile. Location maps to city (freeform);
    // never to country/postal, which are ISO-validated and would reject.
    const personalPatch: Record<string, unknown> = {};
    if (p.fields.display_name) personalPatch.display_name = p.fields.display_name;
    if (p.fields.full_legal_name) personalPatch.full_legal_name = p.fields.full_legal_name;
    if (p.fields.headline) personalPatch.headline = p.fields.headline;
    if (p.fields.location) personalPatch.city = p.fields.location;
    if (Object.keys(personalPatch).length) {
      await updatePersonalProfile(c.env, user.id, personalPatch);
      applied.push(...Object.keys(personalPatch));
    }

    // Bio (about/summary) is a direct users.bio write (2000-char cap already
    // applied in normalizeProposalForApply).
    if (p.fields.bio) {
      await c.env.DB.prepare(`UPDATE users SET bio = ? WHERE id = ?`)
        .bind(p.fields.bio, user.id).run();
      applied.push('bio');
    }

    // Structured career background → experience / education / certifications
    // (JSON arrays) + website. Only include what the user kept.
    const bgPatch: Record<string, unknown> = {};
    if (p.experience.length) bgPatch.experience = p.experience;
    if (p.education.length) bgPatch.education = p.education;
    if (p.certifications.length) {
      // ProfileBackground certifications use {name, issuer, year, url}; our
      // parser emits {name, issuer, year} — shape-compatible.
      bgPatch.certifications = p.certifications;
    }
    if (p.fields.website) bgPatch.website = p.fields.website;
    if (Object.keys(bgPatch).length) {
      await updateProfileBackground(c.env, user.id, bgPatch);
      applied.push(...Object.keys(bgPatch));
    }

    // Photo (best-effort): fetch the host-allowlisted licdn URL, re-encode as a
    // data: URI, store via the same hardened headshot path. Never fatal.
    let photoApplied = false;
    if (p.photo_url && isLinkedInImageHost(p.photo_url) && c.env.FILES) {
      try {
        const res = await fetchWithTimeout(p.photo_url, { redirect: 'error' });
        const ct = (res.headers.get('content-type') || '').toLowerCase();
        if (res.ok && /^image\/(jpeg|png|webp)/.test(ct)) {
          const buf = new Uint8Array(await res.arrayBuffer());
          if (buf.byteLength > 0 && buf.byteLength <= 3 * 1024 * 1024) {
            const b64 = base64FromBytes(buf);
            const meta = await putHeadshotFromDataUri(
              c.env, user.id, `data:${ct.split(';')[0]};base64,${b64}`,
            );
            const sql = getSQL(c.env);
            const prev = await sql`SELECT headshot_r2_key FROM users WHERE id = ${user.id}`;
            const oldKey = prev[0]?.headshot_r2_key;
            await c.env.DB.batch([
              c.env.DB.prepare('UPDATE users SET headshot_r2_key = ? WHERE id = ?').bind(meta.file_key,user.id),
              memberFileStatement(c.env,meta.file_key,user.id,'headshot',meta.size),
              recheckMemberFileStatement(c.env,oldKey??null,user.id,meta.file_key),
            ]);
            await sql.end();
            if (oldKey && oldKey !== meta.file_key) { try { await c.env.FILES.delete(oldKey); await missingMemberFileStatement(c.env,oldKey,user.id).run(); } catch {} }
            photoApplied = true;
            applied.push('photo');
          }
        }
      } catch {
        console.error('[linkedin-import] photo fetch failed (non-fatal)');
      }
    }

    await recordProfileAudit(
      c.env, user.id, user.email, 'profile_linkedin_import',
      `Applied LinkedIn import fields: ${applied.join(', ') || '(none)'}`,
    );
    c.header('X-Content-Type-Options', 'nosniff');
    return c.json({ ok: true, applied, photo_applied: photoApplied });
  } catch (e) { return linkedinImportErr(c, e); }
});

settings.get('/profile/details', async (c) => {
  await ensureProfileExpansionSchema(c.env);
  const user = await requireAuth(c);
  try { return c.json(pickDetails(await getPersonalProfile(c.env, user.id))); }
  catch (e) { return handleProfileError(c, e); }
});
settings.put('/profile/details', async (c) => {
  await ensureProfileExpansionSchema(c.env);
  const user = await requireAuth(c);
  const body = await c.req.json().catch(() => ({} as Record<string, unknown>));
  const patch: Record<string, unknown> = {};
  for (const k of DETAILS_PERSONAL_KEYS) if (k in body) patch[k] = (body as any)[k];
  try {
    const updated = await updatePersonalProfile(c.env, user.id, patch);
    await recordProfileAudit(
      c.env, user.id, user.email, 'profile_details_updated',
      `Updated address/contact fields: ${Object.keys(patch).join(', ') || '(none)'}`,
    );
    return c.json(pickDetails(updated));
  } catch (e) { return handleProfileError(c, e); }
});

// /profile/legal-entity is a thin alias of /profile/corporate so the
// Settings UI tab name and the URL stay in lock-step. Mutations and the
// audit-log row keep the existing 'profile_corporate_updated' action.
settings.get('/profile/legal-entity', async (c) => {
  await ensureProfileExpansionSchema(c.env);
  const user = await requireAuth(c);
  try { return c.json(await getCorporateProfile(c.env, user.id)); }
  catch (e) { return handleProfileError(c, e); }
});
settings.put('/profile/legal-entity', async (c) => {
  await ensureProfileExpansionSchema(c.env);
  const user = await requireAuth(c);
  const body = await c.req.json().catch(() => ({} as any));
  try {
    const updated = await updateCorporateProfile(c.env, user.id, body);
    await recordProfileAudit(
      c.env, user.id, user.email, 'profile_corporate_updated',
      `Updated legal-entity fields: ${Object.keys(body).join(', ') || '(none)'}`,
    );
    return c.json(updated);
  } catch (e) { return handleProfileError(c, e); }
});

settings.get('/profile/corporate', async (c) => {
  await ensureProfileExpansionSchema(c.env);
  const user = await requireAuth(c);
  try { return c.json(await getCorporateProfile(c.env, user.id)); }
  catch (e) { return handleProfileError(c, e); }
});
settings.put('/profile/corporate', async (c) => {
  await ensureProfileExpansionSchema(c.env);
  const user = await requireAuth(c);
  const body = await c.req.json().catch(() => ({} as any));
  try {
    const updated = await updateCorporateProfile(c.env, user.id, body);
    await recordProfileAudit(
      c.env, user.id, user.email, 'profile_corporate_updated',
      `Updated corporate profile fields: ${Object.keys(body).join(', ') || '(none)'}`,
    );
    return c.json(updated);
  } catch (e) { return handleProfileError(c, e); }
});

// D5318 (#5318, H10): the appearance and explainer reads are one member's own
// choices, keyed on the session, so `private` (no shared cache may keep them)
// and `no-cache` (the browser asks every time and gets a 304 when nothing
// changed), so a save in another tab or device shows on the next load.
const MEMBER_SETTINGS_CACHE = 'private, no-cache';

// --- Page header explainers (Task #15) --------------------------------------
//
// `dismissed_explainers` is a JSON array of pageKey strings stored on
// user_settings. The frontend's localStorage cache is overwritten from
// the server on first authed page load — server is source of truth so
// dismissals roam across devices.
function readDismissedList(row: UserSettingsRow): string[] {
  try {
    const arr = JSON.parse(row.dismissed_explainers || '[]');
    return Array.isArray(arr) ? arr.filter((s: unknown) => typeof s === 'string') : [];
  } catch { return []; }
}

settings.get('/explainers', async (c) => {
  await ensureUserSettingsTable(c.env);
  const user = await requireAuth(c);
  const row = await getUserSettings(c.env, user.id);
  // D5318 (H10): one member's list, so never a shared cache; the browser revalidates every time (ETag → 304).
  return jsonWithEtag(c, { dismissed: readDismissedList(row) }, MEMBER_SETTINGS_CACHE);
});

settings.post('/explainer-dismissed', async (c) => {
  await ensureUserSettingsTable(c.env);
  const user = await requireAuth(c);
  const body = await c.req.json().catch(() => ({} as any));
  const key = typeof body?.page_key === 'string' ? body.page_key.trim().slice(0, 64) : '';
  if (!key || !/^[a-z0-9_]+$/.test(key)) {
    return c.json({ error: 'page_key is required (a-z, 0-9, _, ≤64 chars)' }, 400);
  }
  const row = await getUserSettings(c.env, user.id);
  const next = Array.from(new Set([...readDismissedList(row), key]));
  await c.env.DB.prepare(
    `INSERT INTO user_settings (user_id, dismissed_explainers) VALUES (?, ?)
       ON CONFLICT(user_id) DO UPDATE SET
         dismissed_explainers = excluded.dismissed_explainers,
         updated_at = CURRENT_TIMESTAMP`,
  ).bind(user.id, JSON.stringify(next)).run();
  return c.json({ dismissed: next });
});

settings.post('/explainer-restore', async (c) => {
  await ensureUserSettingsTable(c.env);
  const user = await requireAuth(c);
  const body = await c.req.json().catch(() => ({} as any));
  const raw = typeof body?.page_key === 'string' ? body.page_key.trim().slice(0, 64) : '';
  const row = await getUserSettings(c.env, user.id);
  const current = readDismissedList(row);
  let next: string[];
  if (raw === 'all') {
    next = [];
  } else if (raw && /^[a-z0-9_]+$/.test(raw)) {
    next = current.filter((k) => k !== raw);
  } else {
    return c.json({ error: 'page_key must be a valid key or "all"' }, 400);
  }
  await c.env.DB.prepare(
    `INSERT INTO user_settings (user_id, dismissed_explainers) VALUES (?, ?)
       ON CONFLICT(user_id) DO UPDATE SET
         dismissed_explainers = excluded.dismissed_explainers,
         updated_at = CURRENT_TIMESTAMP`,
  ).bind(user.id, JSON.stringify(next)).run();
  return c.json({ dismissed: next });
});

// --- Privacy sub-route ------------------------------------------------------
//
// D702 — `?project=N` adds that venture's "Let investors find my venture"
// (`projects.investor_findable`, migration 467) to the read and the write. The
// caller must be able to write the venture (`canWrite`: its founder or an
// admin); a venture they cannot write answers 403 and NOTHING is written, a
// missing or deleted one 404, and so does one outside the founder's active
// company. NULL (never chosen) reads as true.
type PrivacyProject = { id: number; founder_id: number | null; company_id: number | null; investor_findable: number | null };
async function privacyProject(
  c: Context<{ Bindings: Env }>, user: any,
): Promise<{ project: PrivacyProject | null } | { refusal: Response }> {
  const raw = c.req.query('project');
  if (raw == null || raw === '') return { project: null };
  const id = Number(raw);
  if (!Number.isInteger(id) || id <= 0) {
    return { refusal: c.json({ error: 'project is a venture id.', field: 'project' }, 400) };
  }
  const row = await c.env.DB.prepare(
    'SELECT id, founder_id, company_id, investor_findable FROM projects WHERE id = ? AND deleted_at IS NULL',
  ).bind(id).first<PrivacyProject>();
  if (!row) return { refusal: c.json({ error: 'Project not found' }, 404) };
  if (!canWrite({ id: row.id, founder_id: row.founder_id }, user)) {
    return { refusal: c.json({ error: 'Only the venture\'s founder can change who finds it.' }, 403) };
  }
  // Outside the founder's active company the venture is not in this workspace
  // (routes/founder_profile.ts `ventureFor` answers the same). Admins are exempt.
  if (String(user?.role || '').toLowerCase() !== 'admin'
      && !projectInActiveCompany(await activeCompanyFor(c, user), row)) {
    return { refusal: c.json({ error: 'Project not found' }, 404) };
  }
  return { project: row };
}
function withFindable(body: Record<string, unknown>, project: PrivacyProject | null) {
  if (!project) return body;
  return { ...body, project_id: project.id, investor_findable: project.investor_findable !== 0 };
}

settings.get('/privacy', async (c) => {
  await ensureUserSettingsTable(c.env);
  const user = await requireAuth(c);
  const p = await privacyProject(c, user);
  if ('refusal' in p) return p.refusal;
  const row = await getUserSettings(c.env, user.id);
  return c.json(withFindable(await privacyResponse(c.env, user.id, row), p.project));
});
settings.put('/privacy', async (c) => {
  await ensureUserSettingsTable(c.env);
  const user = await requireAuth(c);
  const body = await c.req.json().catch(() => ({} as any));
  const p = await privacyProject(c, user);
  if ('refusal' in p) return p.refusal;
  let findable: boolean | undefined;
  if ('investor_findable' in body) {
    if (!p.project) {
      return c.json({ error: 'investor_findable needs ?project= naming your venture.', field: 'investor_findable' }, 400);
    }
    if (typeof body.investor_findable !== 'boolean') {
      return c.json({ error: 'investor_findable is true or false.', field: 'investor_findable' }, 400);
    }
    findable = body.investor_findable;
  }
  const patch: UserSettingsPatch = {};
  if ('visibility' in body) patch.visibility = body.visibility;
  if ('show_in_directory' in body) patch.show_in_directory = body.show_in_directory;
  if ('discoverable' in body) patch.discoverable = body.discoverable;
  // Task #19 — enabling matching consent is gated on profile completeness.
  if ('matching_opt_in' in body) {
    if (body.matching_opt_in) {
      const pct = await getProfileCompletionPct(c.env, user.id);
      if (pct < MATCHING_MIN_COMPLETION_PCT) {
        return c.json({
          error: `Complete at least ${MATCHING_MIN_COMPLETION_PCT}% of your profile before opting into matching.`,
          field: 'matching_opt_in',
          errors: { matching_opt_in: `Profile is ${pct}% complete (need ${MATCHING_MIN_COMPLETION_PCT}%).` },
        }, 400);
      }
    }
    patch.matching_opt_in = body.matching_opt_in;
  }
  const expected = expectedRevisionOf(body.expected_revision);
  if (expected === 'invalid') return c.json({ error: 'expected_revision is the revision you read, a whole number.', field: 'expected_revision' }, 400);
  try {
    // D4615 — only the keys sent change; the privacy revision moves with every write, and a write that names a
    // revision a newer save has passed changes nothing (409 privacy_conflict with the current choices).
    const row = Object.keys(patch).length
      ? await upsertUserSettings(c.env, user.id, patch, { group: 'privacy', expected })
      : await getUserSettings(c.env, user.id);
    let project = p.project;
    if (project && findable !== undefined) {
      await c.env.DB.prepare('UPDATE projects SET investor_findable = ? WHERE id = ?')
        .bind(findable ? 1 : 0, project.id).run();
      project = { ...project, investor_findable: findable ? 1 : 0 };
    }
    return c.json(withFindable(await privacyResponse(c.env, user.id, row), project));
  } catch (e) { return handleSettingsError(c, e); }
});

// D4615 — the public-profile switches, field by field. Only the switches a save names change; the save names the
// revision it read (the `revision` key inside users.privacy_prefs), and one a newer save has passed changes nothing
// (409 public_profile_conflict, with what is stored now). The answer carries what the public profile will show.
settings.put('/privacy/public-profile', async (c) => {
  await ensureSchema(c.env);
  const user = await requireAuth(c);
  const body = await c.req.json().catch(() => null) as Record<string, unknown> | null;
  const fields = body?.fields;
  if (!fields || typeof fields !== 'object' || Array.isArray(fields) || !Object.keys(fields).length) {
    return c.json({ error: 'Name the switches to change, as { fields: { name: true } }.', field: 'fields' }, 400);
  }
  for (const [k, v] of Object.entries(fields as Record<string, unknown>)) {
    if (!PUBLIC_PROFILE_FIELD_KEYS.has(k)) return c.json({ error: `${k} is not a public-profile field.`, field: k }, 400);
    if (typeof v !== 'boolean') return c.json({ error: `${k} is true or false.`, field: k }, 400);
  }
  const expected = expectedRevisionOf(body?.expected_revision);
  if (expected === 'invalid') return c.json({ error: 'expected_revision is the revision you read, a whole number.', field: 'expected_revision' }, 400);
  const row = await c.env.DB.prepare('SELECT privacy_prefs, role FROM users WHERE id = ?').bind(user.id).first<{ privacy_prefs: string | null; role: string | null }>();
  if (!row) return c.json({ error: 'User not found' }, 404);
  const role = String(row.role || '').toLowerCase();
  const stored = safeJson<any>(row.privacy_prefs, {}) || {};
  const read = publicProfileRevisionOf(row.privacy_prefs);
  const conflict = () => refuse(c, 409, {
    code: 'public_profile_conflict',
    message: 'Your public profile changed in another tab or save since you opened it, so nothing was saved. It now shows the other change; make yours again if you still want it.',
    extra: { public_profile_effective: effectiveFlags(row.privacy_prefs, role), public_profile_revision: read },
  });
  if (expected !== null && expected !== read) return conflict();
  const next = {
    ...stored,
    public_profile: { ...(stored.public_profile && typeof stored.public_profile === 'object' ? stored.public_profile : {}), ...(fields as Record<string, boolean>) },
    revision: read + 1,
  };
  const json = JSON.stringify(next);
  if (json.length > 4000) return c.json({ error: 'privacy_prefs too large' }, 400);
  // Compare-and-swap on the revision read, so a save racing this one cannot be overwritten by the merge.
  const res = await c.env.DB.prepare(
    "UPDATE users SET privacy_prefs = ? WHERE id = ? AND COALESCE(json_extract(privacy_prefs, '$.revision'), 0) = ?",
  ).bind(json, user.id, read).run();
  if (Number(res?.meta?.changes ?? 0) !== 1) return conflict();
  return c.json({
    public_profile: next.public_profile,
    public_profile_effective: effectiveFlags(json, role),
    public_profile_revision: next.revision,
  });
});

// --- Appearance sub-route (theme/density/sidebar_default) -------------------
settings.get('/appearance', async (c) => {
  await ensureUserSettingsTable(c.env);
  const user = await requireAuth(c);
  const row = await getUserSettings(c.env, user.id);
  // D5318 (H10): the member's own theme, so never a shared cache; a save shows on the next read (ETag → 304).
  return jsonWithEtag(c, pickAppearance(row), MEMBER_SETTINGS_CACHE);
});
settings.put('/appearance', async (c) => {
  await ensureUserSettingsTable(c.env);
  const user = await requireAuth(c);
  const body = await c.req.json().catch(() => ({} as any));
  const patch: UserSettingsPatch = {};
  if ('theme' in body) patch.theme = body.theme;
  if ('density' in body) patch.density = body.density;
  if ('sidebar_default' in body) patch.sidebar_default = body.sidebar_default;
  try {
    const row = await upsertUserSettings(c.env, user.id, patch);
    return c.json(pickAppearance(row));
  } catch (e) { return handleSettingsError(c, e); }
});

// --- Notifications sub-route (digest + categories + quiet hours) ------------
settings.get('/notifications', async (c) => {
  await ensureUserSettingsTable(c.env);
  const user = await requireAuth(c);
  const row = await getUserSettings(c.env, user.id);
  return c.json(pickNotifications(row));
});
settings.put('/notifications', async (c) => {
  await ensureUserSettingsTable(c.env);
  const user = await requireAuth(c);
  const body = await c.req.json().catch(() => ({} as any));
  const patch: UserSettingsPatch = {};
  if ('digest_frequency' in body) patch.digest_frequency = body.digest_frequency;
  // D4615 — a category map is merged, not replaced: only the categories a save names change (null clears one back
  // to its default), so two tabs editing different categories both keep their choice. A mandatory category refuses
  // `false`. The merge reads the stored map; the revision check below is what makes it safe against a racing save.
  if ('notif_categories_email' in body || 'notif_categories_inapp' in body) {
    const stored = await getUserSettings(c.env, user.id);
    const parse = (v: string) => { try { return JSON.parse(v || '{}') || {}; } catch { return {}; } };
    for (const key of ['notif_categories_email', 'notif_categories_inapp'] as const) {
      if (!(key in body)) continue;
      const m = mergeCategoryPatch(parse(stored[key]), body[key]);
      if (!m.ok) return c.json({ error: m.message, field: key, errors: { [key]: m.message }, category: m.field }, 400);
      patch[key] = m.value;
    }
  }
  if ('quiet_hours_start' in body) patch.quiet_hours_start = body.quiet_hours_start;
  if ('quiet_hours_end' in body) patch.quiet_hours_end = body.quiet_hours_end;
  if ('quiet_hours_tz' in body) patch.quiet_hours_tz = body.quiet_hours_tz;
  const expected = expectedRevisionOf(body.expected_revision);
  if (expected === 'invalid') return c.json({ error: 'expected_revision is the revision you read, a whole number.', field: 'expected_revision' }, 400);
  try {
    const row = Object.keys(patch).length
      ? await upsertUserSettings(c.env, user.id, patch, { group: 'notifications', expected })
      : await getUserSettings(c.env, user.id);
    return c.json(pickNotifications(row));
  } catch (e) { return handleSettingsError(c, e); }
});

// --- Security sub-route (read-only summary; mutations go through dedicated
// endpoints — /sessions, /totp/repair, /totp/recovery-codes/regenerate) -----
settings.get('/security', async (c) => {
  await ensureSchema(c.env);
  const user = await requireAuth(c);
  const sql = getSQL(c.env);
  const rows = await sql`
    SELECT email_verified, totp_recovery_codes,
           0 AS totp_configured
      FROM users WHERE id = ${user.id}
  `;
  if (rows.length) {
    rows[0].totp_configured = (await hasTotpConfigured(c.env, user.id)) ? 1 : 0;
  }
  await sql.end();
  // D4616 — the same count as the session list's: not revoked, inside its
  // token's lifetime, and minted after the account's sign-out floor.
  const activeSessions = await countOwnActiveSessions(c.env, user.id);
  if (!rows.length) return c.json({ error: 'User not found' }, 404);
  const remaining = (() => {
    try { return (JSON.parse(rows[0].totp_recovery_codes || '[]') || []).length; }
    catch { return 0; }
  })();
  // Task #6 — surface the unified factor list + SMS summary so the Security
  // tab can render the SMS panel + last-4 without a second round-trip. We
  // intentionally NEVER return the full phone number — only the trailing 4.
  const smsRow = await loadSms(c.env, user.id);
  const factors = await getUserFactors(c.env, user.id);
  const totpPairedAt = rows[0].totp_configured ? await loadTotpPairedAt(c.env, user.id) : null;
  return c.json({
    email_verified: !!rows[0].email_verified,
    totp_configured: !!rows[0].totp_configured,
    totp_paired_at: totpPairedAt,
    totp_recovery_codes_remaining: remaining,
    active_sessions: activeSessions,
    sms_configured: !!smsRow,
    sms_last4: smsRow?.last4 || null,
    sms_country: smsRow?.country || null,
    tfa_methods: factors,
  });
});

// --- Integrations sub-route (connected accounts overview) ------------------
settings.get('/integrations', async (c) => {
  await ensureSchema(c.env);
  const user = await requireAuth(c);
  const sql = getSQL(c.env);
  // Best-effort lookups against tables that may not exist on every env;
  // any failure becomes "not connected" rather than a 500.
  const safeOne = async (q: () => Promise<any[]>): Promise<boolean> => {
    try { const r = await q(); return r.length > 0; } catch { return false; }
  };
  // #11244: as /api/linkedin/status; Disconnect clears it. No LinkedIn token is kept.
  const linkedin = await safeOne(() => sql`SELECT 1 FROM users WHERE id = ${user.id} AND linkedin_sub IS NOT NULL`);
  const google = await safeOne(() => sql`SELECT 1 FROM google_oauth_tokens WHERE user_id = ${user.id} LIMIT 1`);
  const microsoft = await safeOne(() => sql`SELECT 1 FROM microsoft_oauth_tokens WHERE user_id = ${user.id} LIMIT 1`);
  await sql.end();
  return c.json({
    accounts: [
      { provider: 'linkedin', connected: linkedin, disconnect_url: '/api/linkedin/disconnect' },
      { provider: 'google',   connected: google,   disconnect_url: '/api/calendar/google/disconnect' },
      { provider: 'outlook',  connected: microsoft, disconnect_url: '/api/calendar/microsoft/disconnect' },
      { provider: 'slack',    connected: false,    disconnect_url: null },
    ],
    api_keys_enabled: false, // T20 — feature flag is OFF until API tier ships.
    api_keys: [],
  });
});

// --- Task #51 — Connected sign-in accounts (Google) ------------------------
// Sits next to /account/integrations but is conceptually separate: that
// route covers Calendar/Mail/Slack OAuth links (productivity), this one
// covers identity providers that can SIGN IN. The Settings → Security
// panel renders it inline so the user sees "Google sign-in: linked /
// not linked" alongside their TOTP + SMS + recovery state.
//
// The unlink path enforces a no-orphan guard: we refuse to unlink the
// last sign-in path. "Sign-in paths" here means anything that lets the
// user authenticate without an admin-resolved recovery flow — TOTP,
// passkey (future), or magic-link to a verified email. Without that
// guard a user could lock themselves out by unlinking Google from an
// account that has no other factor configured.
settings.get('/connected-accounts', async (c) => {
  await ensureSchema(c.env);
  const user = await requireAuth(c);
  const sql = getSQL(c.env);
  const rows = await sql`SELECT google_sub FROM user_google_links WHERE user_id = ${user.id}` as any[];
  // D6957: the Apple ID linked for Sign in with Apple. The table arrives with
  // migration 202611161900; before it has, nothing is linked.
  const appleRows = await sql`SELECT apple_sub, private_email FROM user_apple_links WHERE user_id = ${user.id}`
    .catch(() => []) as any[];
  await sql.end();
  const row = rows[0] || {};
  const appleRow = appleRows[0] || {};
  const factors = await getUserFactors(c.env, user.id);
  const totpConfigured = await hasTotpConfigured(c.env, user.id);
  const smsRow = await loadSms(c.env, user.id);
  // A user can safely unlink Google iff at least one OTHER real sign-in
  // path remains. In this codebase the only routes that can mint a
  // session WITHOUT going through Google are TOTP (/api/auth/login) and
  // SMS (/api/auth/sms/*). Verified email alone is NOT a standalone
  // sign-in path here — the email-verification token only unlocks the
  // TOTP setup step, it cannot complete a login. Treating it as a fall-
  // back would leave Google-only accounts with no way back in.
  const otherSignInPathRemaining = totpConfigured || !!smsRow;
  return c.json({
    accounts: [
      {
        provider: 'google',
        connected: !!row.google_sub,
        unlinkable: !!row.google_sub && otherSignInPathRemaining,
        unlink_blocked_reason: row.google_sub && !otherSignInPathRemaining
          ? 'last_sign_in_path'
          : null,
      },
      {
        provider: 'apple',
        connected: !!appleRow.apple_sub,
        private_email: !!appleRow.private_email,
        unlinkable: !!appleRow.apple_sub && otherSignInPathRemaining,
        unlink_blocked_reason: appleRow.apple_sub && !otherSignInPathRemaining
          ? 'last_sign_in_path'
          : null,
      },
    ],
    available: {
      configured: !!(c.env.GOOGLE_AUTH_CLIENT_ID && c.env.GOOGLE_AUTH_CLIENT_SECRET),
      apple_configured: !!appleConfig(c.env),
    },
    factors,
  });
});

settings.post('/connected-accounts/google/unlink', memberCredentialOnly, async (c) => {
  await ensureSchema(c.env);
  const user = await requireAuth(c);
  const sql = getSQL(c.env);
  try {
    const rows = await sql`SELECT google_sub FROM user_google_links WHERE user_id = ${user.id}` as any[];
    const row = rows[0];
    if (!row?.google_sub) {
      return c.json({ error: 'No Google account linked.' }, 400);
    }
    const totpConfigured = await hasTotpConfigured(c.env, user.id);
    const smsRow = await loadSms(c.env, user.id);
    // No-orphan guard. Only TOTP or SMS count as alternate sign-in paths;
    // verified email alone cannot complete a login in this codebase
    // (it only unlocks TOTP setup), so it MUST NOT bypass the guard.
    const otherSignInPathRemaining = totpConfigured || !!smsRow;
    if (!otherSignInPathRemaining) {
      return c.json({
        error: 'Set up your authenticator app (TOTP) or add SMS recovery before unlinking Google — it is currently your only sign-in path.',
        code: 'last_sign_in_path',
      }, 409);
    }
    await sql`DELETE FROM user_google_links WHERE user_id = ${user.id}`;
    const eh = await hashEmail(user.email);
    await sql`INSERT INTO activity_logs (action, details, actor, user_id)
              VALUES ('google_account_unlinked', 'user unlinked Google sign-in', ${eh}, ${user.id})`;
    return c.json({ ok: true });
  } catch (e: any) {
    return refuse(c, 500, { code: 'unlink_failed', message: 'Google sign-in could not be unlinked. Nothing changed; try again in a moment.', raw: e });
  } finally {
    try { await sql.end(); } catch {}
  }
});

// D6957 — unlink Sign in with Apple, under the same no-orphan guard as Google.
settings.post('/connected-accounts/apple/unlink', memberCredentialOnly, async (c) => {
  await ensureSchema(c.env);
  const user = await requireAuth(c);
  const sql = getSQL(c.env);
  try {
    const rows = await sql`SELECT apple_sub FROM user_apple_links WHERE user_id = ${user.id}` as any[];
    if (!rows[0]?.apple_sub) {
      return c.json({ error: 'No Apple ID linked.' }, 400);
    }
    const totpConfigured = await hasTotpConfigured(c.env, user.id);
    const smsRow = await loadSms(c.env, user.id);
    if (!(totpConfigured || !!smsRow)) {
      return c.json({
        error: 'Set up your authenticator app (TOTP) or add SMS recovery before unlinking Apple — it is currently your only sign-in path.',
        code: 'last_sign_in_path',
      }, 409);
    }
    await sql`DELETE FROM user_apple_links WHERE user_id = ${user.id}`;
    const eh = await hashEmail(user.email);
    await sql`INSERT INTO activity_logs (action, details, actor, user_id)
              VALUES ('apple_account_unlinked', 'user unlinked Sign in with Apple', ${eh}, ${user.id})`;
    return c.json({ ok: true });
  } catch (e: any) {
    return refuse(c, 500, { code: 'unlink_failed', message: 'Apple sign-in could not be unlinked. Nothing changed; try again in a moment.', raw: e });
  } finally {
    try { await sql.end(); } catch {}
  }
});

// D1316 (#3474): the old admin-only Developer panel's three routes (GET/PUT
// /developer and POST /developer/resync-indices) are retired with the panel and
// its three clients. `user_settings.feature_flags` stays; the
// `developer_resync_indices` lines already written stay as they are.

export default settings;
