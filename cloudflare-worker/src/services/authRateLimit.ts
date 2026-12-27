/**
 * The fail-closed limits on sign-in and code checks, used by `routes/auth.ts` and `routes/settings.ts`: a KV limit
 * (`checkRateLimit`), the per-account limit on checking an authenticator or recovery code (`codeCheckLimit`, D11337),
 * and the reply for a refused or unreadable limit (`rateGate`).
 */
import type { Env } from '../types';
import { withDeadline } from '../util/deadline';
import { bumpAtomicCounter } from './atomicLease';

/**
 * The three answers a throttle can give. `deny` is the person's own doing —
 * they really have asked too often. `unavailable` is ours: the limiter could
 * not be consulted, so we refuse without knowing. Collapsing the two into one
 * boolean is what made a KV outage reach the browser as "Too many requests.
 * Please wait a minute" — advice that would never come true, sending the user
 * away to wait on a queue that was not the problem.
 */
export type RateVerdict = 'allow' | 'deny' | 'unavailable';

// A KV round trip that has not answered in this long counts as an outage.
// Nothing in the handler below can run until it returns, so the choice is not
// between a fast answer and a slow one — it is between an answer and none.
const RATE_KV_DEADLINE_MS = 2_000;

export async function checkRateLimit(env: Env, key: string, max: number, windowSec: number): Promise<RateVerdict> {
  // Fail-CLOSED on any KV error (audit M1). These limiters guard sensitive
  // auth / registration / magic-link / step-up endpoints, so a KV outage must
  // DENY rather than silently disable throttling — fail-open would re-open
  // credential-stuffing / OTP brute-force during the very window it's needed.
  // Log only the bucket prefix (the key tail carries the email → PII, L5).
  //
  // A STALL IS AN OUTAGE. Both KV calls carry a deadline because KV takes no
  // AbortSignal: without one, a namespace that answers neither leaves this
  // `await` pending for the life of the request and the fail-closed branch
  // below — correct, and tested — never runs. That is how sign-in came to
  // return the browser's own "The server did not respond within 30s" on
  // 2026-09-12 with nothing logged: not a missing error path, an unreachable
  // one. The verdict is `unavailable` rather than `deny` so the caller can say
  // which of the two happened instead of blaming the person for our outage.
  let attempts: number[] = [];
  try {
    const data = await withDeadline(env.RATE_LIMITS.get(key), RATE_KV_DEADLINE_MS, `ratelimit-get:${key.split(':')[0]}`);
    const now = Date.now();
    attempts = data ? JSON.parse(data) : [];
    attempts = attempts.filter(t => now - t < windowSec * 1000);
    if (attempts.length >= max) return 'deny';
    attempts.push(now);
    await withDeadline(
      env.RATE_LIMITS.put(key, JSON.stringify(attempts), { expirationTtl: windowSec }),
      RATE_KV_DEADLINE_MS,
      `ratelimit-put:${key.split(':')[0]}`,
    );
  } catch (e) {
    console.error('checkRateLimit KV error (failing closed) bucket=%s', key.split(':')[0], e);
    return 'unavailable';
  }
  return 'allow';
}

/**
 * The limit on checking an authenticator or recovery code: 5 in 5 minutes for one account. Requests sent together
 * count one by one in the `AiGovernor` counter (D9205); without that binding (tests, a local run) the KV limit above
 * applies. Either one refuses when it cannot be read.
 */
export async function codeCheckLimit(env: Env, key: string): Promise<RateVerdict> {
  const max = 5, windowSec = 300;
  if (!env.AI_GOVERNOR) return checkRateLimit(env, key, max, windowSec);
  try {
    const window = Math.floor(Date.now() / 1000 / windowSec);
    const count = await withDeadline(bumpAtomicCounter(env, `code:${key}`, window, windowSec), RATE_KV_DEADLINE_MS, `code-limit:${key.split(':')[0]}`);
    return count > max ? 'deny' : 'allow';
  } catch (e) {
    console.error('codeCheckLimit counter error (failing closed) bucket=%s', key.split(':')[0], e);
    return 'unavailable';
  }
}

// What a non-`allow` verdict looks like to the caller. `null` means carry on.
// The 503 says the limiter is the thing that failed, and carries a code so the
// cause is legible from a screenshot alone — the same reason SAFE_ERROR_CODES
// exists in routes/auth.ts.
const LIMITER_DOWN_COPY = 'We could not check the request limit for this endpoint, so the request was refused. This is a problem on our side, not yours — please try again in a moment.';

export function rateGate(c: any, verdict: RateVerdict, denyCopy: string): any | null {
  if (verdict === 'allow') return null;
  if (verdict === 'deny') return c.json({ error: denyCopy }, 429);
  return c.json({ error: LIMITER_DOWN_COPY, code: 'rate_limiter_unavailable' }, 503);
}
