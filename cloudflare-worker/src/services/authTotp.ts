/**
 * Task #33 — Dedicated TOTP secret store.
 *
 * Pre-task #33, TOTP secrets were stored in `users.password_hash` (a
 * historical bug: the column was misused because the legacy schema lacked
 * a TOTP secret column). That meant the secret was indistinguishable from
 * a future bcrypt hash and every read of `password_hash` had to assume it
 * was actually a TOTP secret in base32. It also blocked Task #38 (SMS 2FA),
 * which needs to add a phone-based factor without colliding with the TOTP
 * column.
 *
 * The new `auth_totp` table holds:
 *   - secret_ct        : AES-GCM ciphertext of the base32 TOTP secret
 *                        (AAD = `auth_totp:secret:<user_id>`).
 *   - recovery_hashes  : JSON array of SHA-256 hex hashes (mirror of the
 *                        existing `users.totp_recovery_codes` column;
 *                        kept in lockstep so legacy readers continue to
 *                        work).
 *   - last_used_at     : audit field — last successful TOTP/recovery
 *                        consumption.
 *   - last_used_step   : the 30-second step of the last code accepted, so a
 *                        code is accepted once (`useTotpCode`).
 *
 * Migration strategy (lazy, gated on read):
 *   - On every `verifyTotpForLogin` call, if `auth_totp` has no row for the
 *     user but `users.password_hash` looks like a base32 TOTP secret
 *     (length 32, all-uppercase A-Z2-7), copy it into `auth_totp` and
 *     overwrite `users.password_hash` with NULL + set
 *     `password_reset_required = 1`. This drains the legacy storage at
 *     human pace without a big-bang batch.
 *   - New TOTP enrolments (`/api/auth/setup-totp`) write straight to
 *     `auth_totp` and never touch `users.password_hash`.
 */
import { TOTP, Secret } from 'otpauth';
import type { Env } from '../types';
import { encryptColumn, decryptColumn } from './columnCipher';
import { hashToken } from '../auth';
import { bindingKey, runSchemaBootstrap } from '../util/schemaBootstrap';

const BASE32_RE = /^[A-Z2-7]{16,64}$/;

const MIGRATED = new WeakMap<object, boolean>();
async function ensureSchema(env: Env): Promise<void> {
  if (MIGRATED.get(bindingKey(env))) return;
  const stmts = [
    `CREATE TABLE IF NOT EXISTS auth_totp (
       user_id INTEGER PRIMARY KEY,
       secret_ct TEXT NOT NULL,
       recovery_hashes TEXT NOT NULL DEFAULT '[]',
       created_at TEXT NOT NULL DEFAULT (datetime('now')),
       last_used_at TEXT,
       last_used_step INTEGER
     )`,
    `ALTER TABLE auth_totp ADD COLUMN last_used_step INTEGER`,
    // password_reset_required flag — true for users whose legacy
    // password_hash was overwritten with a TOTP secret and must therefore
    // re-establish a real authenticator. Used by the login route to gate
    // them into the recovery flow.
    `ALTER TABLE users ADD COLUMN password_reset_required INTEGER NOT NULL DEFAULT 0`,
  ];
  // #5343 (#4568 R2-04): asked first (`runSchemaBootstrap`). `users` is at D1's
  // 100-column limit, so the blind ALTER this replaces failed "too many columns"
  // (not "duplicate column") on every fresh isolate, logged a warning, and the
  // binding was marked ready anyway. A genuine failure now throws
  // `auth_totp_schema_not_ready` and is not remembered; the caller's own error path answers it.
  try {
    await runSchemaBootstrap(env, stmts);
  } catch {
    console.error('[authTotp] schema_not_ready');
    throw new Error(AUTH_TOTP_SCHEMA_NOT_READY);
  }
  MIGRATED.set(bindingKey(env), true);
}

/** #5343: what a genuinely failed bootstrap throws. */
export const AUTH_TOTP_SCHEMA_NOT_READY = 'auth_totp_schema_not_ready';
/** Exported for #5343's runtime-DDL test. */
export const ensureAuthTotpSchema = (env: Env): Promise<void> => ensureSchema(env);

export interface TotpRow {
  secret: string;            // decrypted base32
  recoveryHashes: string[];
  source: 'auth_totp' | 'legacy';
}

/**
 * Persist a freshly-minted TOTP secret + recovery codes to the new table.
 *
 * D430 — ONE BATCH, NO SWALLOWED MIRROR. `auth_totp.recovery_hashes` and
 * `users.totp_recovery_codes` are two copies of one set, and login consumes
 * from the `users` copy (auth.ts's tryConsumeRecoveryCode). Written as two
 * statements with the second in a try/catch, the copies could drift and the
 * caller never knew; a drift is exactly what let a regenerate-then-repair
 * resurrect a discarded set. Both writes go in one D1 batch now, so either
 * both land or the route fails and says so.
 */
export async function persistNewTotpEnrolment(
  env: Env,
  userId: number,
  secretBase32: string,
  recoveryHashes: string[],
  /** The step of the code that confirmed this secret, so that code opens nothing later. */
  usedStep: number | null = null,
): Promise<void> {
  await ensureSchema(env);
  const ct = await encryptColumn(env, 'auth_totp', 'secret', userId, secretBase32);
  const json = JSON.stringify(recoveryHashes);
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO auth_totp (user_id, secret_ct, recovery_hashes, last_used_step)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET
         secret_ct = excluded.secret_ct,
         recovery_hashes = excluded.recovery_hashes,
         last_used_step = excluded.last_used_step,
         created_at = datetime('now')`
    ).bind(userId, ct, json, usedStep),
    env.DB.prepare(`UPDATE users SET totp_recovery_codes = ? WHERE id = ?`).bind(json, userId),
  ]);
}

/**
 * D430 — replace the recovery set in both stores at once, without touching
 * `last_used_at`. This is what a REGENERATE does; `consumeRecoveryCode`
 * below is what a CONSUMPTION does, and stamps `last_used_at` because a code
 * was used. Regenerate used to write `users.totp_recovery_codes` alone, which
 * left `auth_totp.recovery_hashes` holding the discarded set for the next
 * repair to read back. There is no third way to write a recovery set.
 */
export async function replaceRecoveryHashes(
  env: Env,
  userId: number,
  hashes: string[],
): Promise<void> {
  await ensureSchema(env);
  const json = JSON.stringify(hashes);
  await env.DB.batch([
    env.DB.prepare(`UPDATE auth_totp SET recovery_hashes = ? WHERE user_id = ?`).bind(json, userId),
    env.DB.prepare(`UPDATE users SET totp_recovery_codes = ? WHERE id = ?`).bind(json, userId),
  ]);
}

/**
 * Load the TOTP secret + recovery hashes for a user. If the user is on the
 * legacy `users.password_hash` storage AND the value matches a base32
 * pattern, lazily migrate it to `auth_totp` and clear the legacy column.
 * Returns null if the user has no TOTP secret of any kind.
 */
/**
 * D433 — when the authenticator now in use was paired. `auth_totp.created_at`
 * is stamped by `persistNewTotpEnrolment` on every enrolment and re-pair, so
 * it is the pairing date the Account page's factor row reads. Null when no
 * authenticator row exists (a legacy `users.password_hash` secret has no date
 * until `loadTotp` migrates it).
 */
export async function loadTotpPairedAt(env: Env, userId: number): Promise<string | null> {
  await ensureSchema(env);
  const row = await env.DB.prepare(
    `SELECT created_at FROM auth_totp WHERE user_id = ?`
  ).bind(userId).first<{ created_at: string | null }>();
  return row?.created_at ?? null;
}

export async function loadTotp(
  env: Env,
  userId: number,
  legacyPasswordHash: string | null | undefined,
  legacyRecoveryHashesJson: string | null | undefined,
): Promise<TotpRow | null> {
  await ensureSchema(env);
  const row = await env.DB.prepare(
    `SELECT secret_ct, recovery_hashes FROM auth_totp WHERE user_id = ?`
  ).bind(userId).first<{ secret_ct: string; recovery_hashes: string }>();
  if (row) {
    const secret = await decryptColumn(env, 'auth_totp', 'secret', userId, row.secret_ct);
    if (!secret) return null;
    let hashes: string[] = [];
    try { hashes = JSON.parse(row.recovery_hashes || '[]'); } catch {}
    return { secret, recoveryHashes: Array.isArray(hashes) ? hashes : [], source: 'auth_totp' };
  }
  // Legacy path — secret lives in users.password_hash. Migrate on the way out.
  if (!legacyPasswordHash || !BASE32_RE.test(legacyPasswordHash)) return null;
  let legacyHashes: string[] = [];
  try { legacyHashes = JSON.parse(legacyRecoveryHashesJson || '[]'); } catch {}
  if (!Array.isArray(legacyHashes)) legacyHashes = [];
  try {
    const ct = await encryptColumn(env, 'auth_totp', 'secret', userId, legacyPasswordHash);
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO auth_totp (user_id, secret_ct, recovery_hashes)
         VALUES (?, ?, ?)
         ON CONFLICT(user_id) DO NOTHING`
      ).bind(userId, ct, JSON.stringify(legacyHashes)),
      // Task #1 — fully decouple TOTP state from `users.password_hash`.
      // The legacy column is now NULLed (so it carries no TOTP secret AND
      // no sentinel that would be mistaken for a credential), and
      // `password_reset_required = 1` is set so the next login surfaces
      // the recovery flow. Auth-factor presence is now derived solely
      // from the `auth_totp` row (see `hasTotpConfigured`).
      env.DB.prepare(`UPDATE users SET password_hash = NULL, password_reset_required = 1 WHERE id = ?`).bind(userId),
    ]);
  } catch (e) {
    console.error('[authTotp] lazy migration failed for user', userId, e);
    // Fall through and serve the secret from the legacy column for this
    // request so login isn't blocked.
  }
  return { secret: legacyPasswordHash, recoveryHashes: legacyHashes, source: 'legacy' };
}

/**
 * Use one recovery code up. The list is swapped only if it is still the list that was read, so a code sent twice at
 * once opens one session, and two codes sent at once are both spent. Every door that takes a recovery code uses this.
 */
export async function consumeRecoveryCode(env: Env, userId: number, raw: string): Promise<boolean> {
  const normalized = raw.replace(/[\s-]/g, '').toUpperCase();
  if (normalized.length !== 12) return false;
  const hash = await hashToken(`${normalized.slice(0, 4)}-${normalized.slice(4, 8)}-${normalized.slice(8, 12)}`);
  await ensureSchema(env);
  // One lost swap per code spent at the same moment; an account has ten.
  for (let attempt = 0; attempt < 10; attempt++) {
    const row = await env.DB.prepare('SELECT totp_recovery_codes AS codes FROM users WHERE id = ?').bind(userId).first<{ codes: string | null }>();
    let stored: unknown = null;
    try { stored = JSON.parse(row?.codes || '[]'); } catch { return false; }
    if (!Array.isArray(stored) || !stored.includes(hash)) return false;
    const left = JSON.stringify(stored.filter((h) => h !== hash));
    const swapped = await env.DB.prepare('UPDATE users SET totp_recovery_codes = ? WHERE id = ? AND totp_recovery_codes = ? RETURNING id')
      .bind(left, userId, row!.codes).first();
    if (!swapped) continue;
    await env.DB.prepare(`UPDATE auth_totp SET recovery_hashes = (SELECT totp_recovery_codes FROM users WHERE id = ?), last_used_at = datetime('now') WHERE user_id = ?`)
      .bind(userId, userId).run();
    return true;
  }
  return false;
}

export async function markTotpUsed(env: Env, userId: number): Promise<void> {
  try {
    await env.DB.prepare(`UPDATE auth_totp SET last_used_at = datetime('now') WHERE user_id = ?`)
      .bind(userId).run();
  } catch {}
}

const TOTP_PERIOD_SECONDS = 30;

/** The time step this code belongs to, one step either side of now, or null when it is not this secret's code. */
export function totpStepOf(secretBase32: string, code: string): number | null {
  const timestamp = Date.now();
  const delta = new TOTP({ secret: Secret.fromBase32(secretBase32), period: TOTP_PERIOD_SECONDS }).validate({ token: code, window: 1, timestamp });
  return delta === null ? null : Math.floor(timestamp / 1000 / TOTP_PERIOD_SECONDS) + delta;
}

/**
 * Accept one authenticator code, once. The step is written only if it is later than the last one accepted, in one
 * statement, so a code sent twice, or at two doors at once, passes one of them. Every check of a paired authenticator
 * that grants something uses this. `last_used_at` stays `markTotpUsed`'s, for a sign-in or a step-up (D430).
 */
export async function useTotpCode(env: Env, userId: number, secretBase32: string, code: string): Promise<'ok' | 'invalid' | 'used'> {
  const step = totpStepOf(secretBase32, code);
  if (step === null) return 'invalid';
  await ensureSchema(env);
  const taken = await env.DB.prepare(
    `UPDATE auth_totp SET last_used_step = ?
      WHERE user_id = ? AND (last_used_step IS NULL OR last_used_step < ?) RETURNING user_id`,
  ).bind(step, userId, step).first();
  if (taken) return 'ok';
  // No row at all: a legacy secret that `loadTotp` could not move this time. It is served from `users`, as before.
  const row = await env.DB.prepare('SELECT 1 AS x FROM auth_totp WHERE user_id = ?').bind(userId).first();
  return row ? 'used' : 'ok';
}

/** What a page prints for a code that was right and is spent. */
export const TOTP_CODE_USED = {
  error: 'code_already_used',
  message: 'That code was already used. Wait for your app to show a new one, then try again.',
} as const;

/** True iff the user is currently in the legacy storage (for diagnostics). */
export function isLegacyTotpSecret(passwordHash: string | null | undefined): boolean {
  return !!passwordHash && BASE32_RE.test(passwordHash);
}

/**
 * Task #1 — Auth-factor presence check. The canonical source of truth for
 * "does this user have TOTP configured?" is now an `auth_totp` row OR a
 * legacy base32 secret still pending migration in `users.password_hash`.
 * Call sites that previously gated on `!!user.password_hash` should use
 * this helper instead so `password_hash` can be reserved for real
 * credential storage in the future.
 */
export async function hasTotpConfigured(env: Env, userId: number): Promise<boolean> {
  await ensureSchema(env);
  const row = await env.DB.prepare(
    `SELECT 1 AS x FROM auth_totp WHERE user_id = ? LIMIT 1`
  ).bind(userId).first<{ x: number }>();
  if (row) return true;
  // Legacy fallback — a base32 secret still parked in users.password_hash
  // that hasn't been lazily migrated yet (loadTotp moves it on next login).
  const legacy = await env.DB.prepare(
    `SELECT password_hash FROM users WHERE id = ?`
  ).bind(userId).first<{ password_hash: string | null }>();
  return !!legacy?.password_hash && BASE32_RE.test(legacy.password_hash);
}

/**
 * Task #1 — Hard-delete a user's TOTP enrolment AND any legacy base32
 * secret in `users.password_hash`. Used by the "re-pair TOTP" flow after
 * the new secret is persisted, and by full TOTP disable.
 */
export async function clearTotp(env: Env, userId: number): Promise<void> {
  await ensureSchema(env);
  await env.DB.batch([
    env.DB.prepare(`DELETE FROM auth_totp WHERE user_id = ?`).bind(userId),
    env.DB.prepare(`UPDATE users SET password_hash = NULL WHERE id = ?`).bind(userId),
  ]);
}
