/**
 * What an account loses the first time its email address is proven.
 *
 * An account can exist before anyone has shown they hold its address. Whatever
 * was set up on it until then belongs to nobody in particular, so the first
 * proof (the verification link, a sign-in link or an accepted branch
 * invitation) starts it clean:
 *   - sessions end and the sign-out floor rises, which ends API keys and
 *     assistant connections;
 *   - every way to sign in or recover goes: passkeys, the authenticator and its
 *     recovery codes, the phone, linked Google and Apple accounts, trusted
 *     contacts, a pending email change;
 *   - everything that sends the account's contents elsewhere is disconnected:
 *     push notifications, calendar feeds, connected calendars, mailboxes and
 *     integrations.
 * A new per-account store of either kind adds its statement to `CLEAR`.
 *
 * It runs BEFORE `email_verified` is written and it throws on failure. A
 * person whose proof could not be completed asks for another link; an account
 * never becomes verified with something left on it. An account that is already
 * verified is never passed here.
 */
import type { Env } from '../types';
import { clearTotp } from './authTotp';
import { clearSms } from './authSms';

const CLEAR = [
  "UPDATE user_sessions SET revoked_at = datetime('now') WHERE user_id = ? AND revoked_at IS NULL",
  "UPDATE email_change_requests SET revoked_at = datetime('now') WHERE user_id = ? AND confirmed_at IS NULL AND revoked_at IS NULL",
  'DELETE FROM passkeys WHERE user_id = ?',
  'DELETE FROM auth_trusted_contacts WHERE user_id = ?',
  'DELETE FROM user_google_links WHERE user_id = ?',
  'DELETE FROM user_apple_links WHERE user_id = ?',
  'DELETE FROM push_subscriptions WHERE user_id = ?',
  'DELETE FROM calendar_feed_tokens WHERE user_id = ?',
  'DELETE FROM google_oauth_tokens WHERE user_id = ?',
  'DELETE FROM microsoft_oauth_tokens WHERE user_id = ?',
  'DELETE FROM google_sheets_oauth_tokens WHERE user_id = ?',
  "UPDATE mail_accounts SET status = 'revoked', credentials = NULL, lifecycle_rev = lifecycle_rev + 1, disconnected_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE user_id = ?",
  "UPDATE linkedin_connections SET status = 'revoked', token_enc = NULL, disconnected_at = datetime('now'), updated_at = datetime('now') WHERE user_id = ?",
  'UPDATE users SET linkedin_sub = NULL, linkedin_email = NULL, linkedin_name = NULL, linkedin_connected_at = NULL WHERE id = ?',
  'UPDATE user_profile_ext SET linkedin_picture_url = NULL WHERE user_id = ?',
  "UPDATE integrations SET status = 'disconnected', credentials_enc = NULL, webhook_secret_enc = NULL WHERE user_id = ?",
];

/** Run one statement; a database that never created the table has nothing to clear. */
async function clearRows(env: Env, sql: string, userId: number): Promise<void> {
  try {
    await env.DB.prepare(sql).bind(userId).run();
  } catch (e) {
    if (!/no such table/i.test(String((e as Error)?.message ?? ''))) throw e;
  }
}

export async function clearBeforeFirstEmailProof(env: Env, userId: number): Promise<void> {
  // Tokens minted from this second on still stand; the caller mints one next.
  const floor = Math.floor(Date.now() / 1000);
  await env.DB.prepare('UPDATE users SET jwt_min_iat = MAX(COALESCE(jwt_min_iat, 0), ?) WHERE id = ?').bind(floor, userId).run();
  for (const sql of CLEAR) await clearRows(env, sql, userId);
  await clearTotp(env, userId);
  await clearSms(env, userId);
  await env.DB.prepare("UPDATE users SET totp_recovery_codes = NULL, tfa_methods = '[]' WHERE id = ?").bind(userId).run();
}
