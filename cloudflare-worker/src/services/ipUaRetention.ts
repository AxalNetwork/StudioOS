/**
 * D9047 (#9047) — how long sign-in links, sign-in sessions and the activity
 * log keep a member's IP address and browser string. The owner answered on
 * 2026-11-29 (1A, 2A, 3A); before this nothing ever removed these values.
 *
 *   magic_link_tokens  The row (email, token hash, IP, browser string) is
 *                      DELETED 30 days after the link expired or was used,
 *                      whichever came first. A link is useless after either.
 *   user_sessions      For a session that is revoked, or past the longest
 *                      lifetime any session token is minted with
 *                      (`JWT_EXPIRY_HOURS`), `ip` and `user_agent` are set to
 *                      NULL 90 days later. The row stays: it is the account's
 *                      security history (when, which factor, when revoked).
 *   activity_logs      `ip_address` and `user_agent` are set to NULL 90 days
 *                      after `created_at`. The action and every other column
 *                      stay.
 *
 *   webauthn_challenges  (D11192, #11192) A passkey challenge is DELETED one
 *                      day after it expired, used or not. It lives five
 *                      minutes, and asking for one needs no sign-in, so
 *                      nothing else bounds the table. It holds no IP address.
 *
 * Out of scope by the owner's answer: `legal_acceptances` and
 * `esign_audit_events`, whose IP and browser string are evidence for a
 * signature.
 *
 * THE CLOCK IS THE CALLER'S. The scheduled handler passes its tick's minute,
 * and each cutoff is computed from it in JavaScript and bound in SQL format
 * (`YYYY-MM-DD HH:MM:SS`). Every stored stamp is compared through
 * `datetime()`, so a value written as ISO compares by its instant, not as text
 * (D124, D125).
 *
 * BOUNDED. Each store is swept in batches of at most IP_UA_BATCH_ROWS rows: a
 * SELECT names the next batch by id (after a cursor, so cleared rows already
 * passed in this run are not read again), and one statement acts on the id
 * range that batch spans under the same predicate. At most IP_UA_MAX_BATCHES
 * batches run per store per sweep; a backlog larger than that carries on the
 * next day and the result says `capped`.
 *
 * It never throws. A store that cannot be read reports `readable: false` and
 * the others still run.
 *
 * Every statement below is a complete literal (scripts/check-sql-prepare.mjs).
 */
import type { Env } from '../types';
import { JWT_EXPIRY_HOURS } from '../auth';
import { sqlStamp } from '../util/cronSchedule';

/** Owner's answer 1A: sign-in links are deleted this many days after expiry or use. */
export const MAGIC_LINK_RETENTION_DAYS = 30;
/** Owner's answer 2A: an ended session's IP and browser string are cleared this many days after it ended. */
export const SESSION_IP_UA_RETENTION_DAYS = 90;
/** Owner's answer 3A: an activity row's IP and browser string are cleared this many days after it was written. */
export const ACTIVITY_IP_UA_RETENTION_DAYS = 90;
/** D11192: a passkey challenge is deleted this many days after it expired. */
export const PASSKEY_CHALLENGE_RETENTION_DAYS = 1;

export const IP_UA_BATCH_ROWS = 500;
export const IP_UA_MAX_BATCHES = 40;

const DAY_MS = 86_400_000;

export type StoreSweep =
  | { readable: true; changed: number; batches: number; capped: boolean }
  | { readable: false; reason: string; changed: number; batches: number };

export interface IpUaRetentionResult {
  magic_links_deleted: StoreSweep;
  sessions_cleared: StoreSweep;
  activity_cleared: StoreSweep;
  passkey_challenges_deleted: StoreSweep;
}

/** The cutoffs one sweep uses, all from the caller's clock. */
export function ipUaCutoffs(now: Date): { magicLink: string; sessionEnded: string; sessionMinted: string; activity: string; challenge: string } {
  const t = now.getTime();
  return {
    magicLink: sqlStamp(t - MAGIC_LINK_RETENTION_DAYS * DAY_MS),
    sessionEnded: sqlStamp(t - SESSION_IP_UA_RETENTION_DAYS * DAY_MS),
    // A session that was never revoked ended when its token expired, at most
    // JWT_EXPIRY_HOURS after it was minted; the 90 days run from there.
    sessionMinted: sqlStamp(t - SESSION_IP_UA_RETENTION_DAYS * DAY_MS - JWT_EXPIRY_HOURS * 3_600_000),
    activity: sqlStamp(t - ACTIVITY_IP_UA_RETENTION_DAYS * DAY_MS),
    challenge: sqlStamp(t - PASSKEY_CHALLENGE_RETENTION_DAYS * DAY_MS),
  };
}

type Batch = (afterId: number, limit: number) => Promise<number[]>;
type Apply = (firstId: number, lastId: number) => Promise<number>;

async function sweepStore(select: Batch, apply: Apply, batchRows: number, maxBatches: number): Promise<StoreSweep> {
  let changed = 0;
  let batches = 0;
  let cursor = 0;
  try {
    while (batches < maxBatches) {
      const ids = await select(cursor, batchRows);
      if (!ids.length) return { readable: true, changed, batches, capped: false };
      const first = ids[0];
      const last = ids[ids.length - 1];
      changed += await apply(first, last);
      batches += 1;
      cursor = last;
      if (ids.length < batchRows) return { readable: true, changed, batches, capped: false };
    }
    // The cap was reached: say so only when something eligible is left.
    const more = await select(cursor, 1);
    return { readable: true, changed, batches, capped: more.length > 0 };
  } catch (e) {
    return { readable: false, reason: e instanceof Error ? e.message : String(e), changed, batches };
  }
}

const idsOf = (r: { results?: Array<{ id: number }> } | null | undefined) =>
  (r?.results || []).map((x) => Number(x.id)).filter((id) => Number.isInteger(id));
const changesOf = (r: unknown) => Number((r as { meta?: { changes?: number } } | null)?.meta?.changes ?? 0);

/** Owner's answer 1A. */
export async function sweepMagicLinkTokens(
  env: Env,
  now: Date,
  opts?: { batchRows?: number; maxBatches?: number },
): Promise<StoreSweep> {
  const { magicLink } = ipUaCutoffs(now);
  return sweepStore(
    async (afterId, limit) => idsOf(await env.DB.prepare(
      `SELECT id FROM magic_link_tokens
        WHERE id > ?
          AND (datetime(expires_at) < datetime(?)
               OR (used_at IS NOT NULL AND datetime(used_at) < datetime(?)))
        ORDER BY id LIMIT ?`,
    ).bind(afterId, magicLink, magicLink, limit).all<{ id: number }>()),
    async (firstId, lastId) => changesOf(await env.DB.prepare(
      `DELETE FROM magic_link_tokens
        WHERE id >= ? AND id <= ?
          AND (datetime(expires_at) < datetime(?)
               OR (used_at IS NOT NULL AND datetime(used_at) < datetime(?)))`,
    ).bind(firstId, lastId, magicLink, magicLink).run()),
    opts?.batchRows ?? IP_UA_BATCH_ROWS,
    opts?.maxBatches ?? IP_UA_MAX_BATCHES,
  );
}

/** Owner's answer 2A. The row is kept; only `ip` and `user_agent` are cleared. */
export async function sweepEndedSessionIpUa(
  env: Env,
  now: Date,
  opts?: { batchRows?: number; maxBatches?: number },
): Promise<StoreSweep> {
  const { sessionEnded, sessionMinted } = ipUaCutoffs(now);
  return sweepStore(
    async (afterId, limit) => idsOf(await env.DB.prepare(
      `SELECT id FROM user_sessions
        WHERE id > ?
          AND (ip IS NOT NULL OR user_agent IS NOT NULL)
          AND ((revoked_at IS NOT NULL AND datetime(revoked_at) < datetime(?))
               OR datetime(created_at) < datetime(?))
        ORDER BY id LIMIT ?`,
    ).bind(afterId, sessionEnded, sessionMinted, limit).all<{ id: number }>()),
    async (firstId, lastId) => changesOf(await env.DB.prepare(
      `UPDATE user_sessions SET ip = NULL, user_agent = NULL
        WHERE id >= ? AND id <= ?
          AND (ip IS NOT NULL OR user_agent IS NOT NULL)
          AND ((revoked_at IS NOT NULL AND datetime(revoked_at) < datetime(?))
               OR datetime(created_at) < datetime(?))`,
    ).bind(firstId, lastId, sessionEnded, sessionMinted).run()),
    opts?.batchRows ?? IP_UA_BATCH_ROWS,
    opts?.maxBatches ?? IP_UA_MAX_BATCHES,
  );
}

/** Owner's answer 3A. The action is kept; only `ip_address` and `user_agent` are cleared. */
export async function sweepActivityLogIpUa(
  env: Env,
  now: Date,
  opts?: { batchRows?: number; maxBatches?: number },
): Promise<StoreSweep> {
  const { activity } = ipUaCutoffs(now);
  return sweepStore(
    async (afterId, limit) => idsOf(await env.DB.prepare(
      `SELECT id FROM activity_logs
        WHERE id > ?
          AND (ip_address IS NOT NULL OR user_agent IS NOT NULL)
          AND datetime(created_at) < datetime(?)
        ORDER BY id LIMIT ?`,
    ).bind(afterId, activity, limit).all<{ id: number }>()),
    async (firstId, lastId) => changesOf(await env.DB.prepare(
      `UPDATE activity_logs SET ip_address = NULL, user_agent = NULL
        WHERE id >= ? AND id <= ?
          AND (ip_address IS NOT NULL OR user_agent IS NOT NULL)
          AND datetime(created_at) < datetime(?)`,
    ).bind(firstId, lastId, activity).run()),
    opts?.batchRows ?? IP_UA_BATCH_ROWS,
    opts?.maxBatches ?? IP_UA_MAX_BATCHES,
  );
}

/** D11192 (#11192). A used challenge goes by its expiry too: it can never be claimed again either way. */
export async function sweepPasskeyChallenges(
  env: Env,
  now: Date,
  opts?: { batchRows?: number; maxBatches?: number },
): Promise<StoreSweep> {
  const { challenge } = ipUaCutoffs(now);
  return sweepStore(
    async (afterId, limit) => idsOf(await env.DB.prepare(
      `SELECT id FROM webauthn_challenges
        WHERE id > ? AND datetime(expires_at) < datetime(?)
        ORDER BY id LIMIT ?`,
    ).bind(afterId, challenge, limit).all<{ id: number }>()),
    async (firstId, lastId) => changesOf(await env.DB.prepare(
      `DELETE FROM webauthn_challenges
        WHERE id >= ? AND id <= ? AND datetime(expires_at) < datetime(?)`,
    ).bind(firstId, lastId, challenge).run()),
    opts?.batchRows ?? IP_UA_BATCH_ROWS,
    opts?.maxBatches ?? IP_UA_MAX_BATCHES,
  );
}

/** The daily sweep: all four stores, each independent of the others. */
export async function sweepIpUaRetention(
  env: Env,
  now: Date,
  opts?: { batchRows?: number; maxBatches?: number },
): Promise<IpUaRetentionResult> {
  return {
    magic_links_deleted: await sweepMagicLinkTokens(env, now, opts),
    sessions_cleared: await sweepEndedSessionIpUa(env, now, opts),
    activity_cleared: await sweepActivityLogIpUa(env, now, opts),
    passkey_challenges_deleted: await sweepPasskeyChallenges(env, now, opts),
  };
}

/** One log line for the scheduled handler. */
export function ipUaRetentionLine(r: IpUaRetentionResult): { level: 'info' | 'warn' | 'none'; line: string } {
  const part = (name: string, s: StoreSweep) =>
    s.readable ? `${name}=${s.changed}${s.capped ? ' (capped)' : ''}` : `${name}=unreadable`;
  const all = [r.magic_links_deleted, r.sessions_cleared, r.activity_cleared, r.passkey_challenges_deleted];
  const line = `[cron] ip/ua retention ${part('magic_links_deleted', r.magic_links_deleted)} `
    + `${part('sessions_cleared', r.sessions_cleared)} ${part('activity_cleared', r.activity_cleared)} `
    + part('passkey_challenges_deleted', r.passkey_challenges_deleted);
  if (all.some((s) => !s.readable)) return { level: 'warn', line };
  if (all.some((s) => s.changed > 0 || (s.readable && s.capped))) return { level: 'info', line };
  return { level: 'none', line };
}
