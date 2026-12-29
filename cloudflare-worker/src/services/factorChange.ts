/**
 * Who may add or remove a passkey, or pair a first authenticator. An account that already has a strong factor must
 * prove it recently: otherwise a session that only read an email could add a factor of its own and count as strong.
 */
import type { Context } from 'hono';
import type { Env } from '../types';
import { requireStepUp, selectJwt } from '../auth';
import { STEP_UP_REQUIRED } from '../util/authErrors';
import { ensureAuthBlockersSchema } from './authBlockersSchema';
import { hasTotpConfigured } from './authTotp';

/**
 * A session that account recovery opened, while the account still owes a new factor. The person has lost the old one,
 * so it cannot be asked for; recovery has already alerted the account and paused sensitive actions.
 */
async function inRecovery(c: Context<{ Bindings: Env }>, userId: number): Promise<boolean> {
  const jti = (await selectJwt(c))?.payload?.jti;
  if (typeof jti !== 'string') return false;
  const row = await c.env.DB.prepare(
    `SELECT s.factor FROM user_sessions s JOIN user_recovery_state r ON r.user_id = s.user_id
      WHERE s.jti = ? AND s.user_id = ? AND r.step_up_due_at IS NOT NULL`,
  ).bind(jti, userId).first<{ factor: string | null }>();
  return String(row?.factor ?? '').startsWith('recovery');
}

/** The refusal, or null when the change may go ahead. With an authenticator it throws the step-up prompt instead. */
export async function refuseFactorChange(c: Context<{ Bindings: Env }>, userId: number): Promise<Response | null> {
  await ensureAuthBlockersSchema(c.env);
  const totp = await hasTotpConfigured(c.env, userId);
  if (!totp && !(await c.env.DB.prepare('SELECT 1 AS x FROM passkeys WHERE user_id = ? LIMIT 1').bind(userId).first())) return null;
  if (await inRecovery(c, userId)) return null;
  try {
    await requireStepUp(c);
    return null;
  } catch (e) {
    // The prompt takes an authenticator code, which a passkey-only account does not have.
    if (totp || !(e instanceof Error) || e.message !== STEP_UP_REQUIRED) throw e;
    return c.json({
      error: 'passkey_sign_in_required',
      message: 'Sign in again with your passkey, then try again. If you no longer have it, use account recovery on the sign-in page.',
    }, 403);
  }
}
