/**
 * D10558 (#10558): an on-demand send that may run once per window, claimed in D1.
 *
 * A KV marker (read, then write) let a press in each location through while the
 * first write was still travelling. One D1 statement takes the window only when
 * it is free or over, so of any number of presses one gets it. The window runs
 * from the press that took it, not from a clock boundary.
 */
import type { Env } from '../types';
import { withDeadline } from '../util/deadline';

const DEADLINE_MS = 2_000;

export type SendWindow = { claimed: boolean; until: Date };

/** Claim `key` for `seconds` from `now`, or say when the window already held ends. Throws when D1 gives no answer. */
export async function claimSendWindow(env: Env, key: string, seconds: number, now: Date): Promise<SendWindow> {
  const at = now.getTime();
  const taken = await withDeadline(env.DB.prepare(`INSERT INTO send_window_claims (claim_key, until_ms) VALUES (?, ?)
    ON CONFLICT (claim_key) DO UPDATE SET until_ms = excluded.until_ms WHERE send_window_claims.until_ms <= ?
    RETURNING until_ms`).bind(key, at + seconds * 1000, at).first<{ until_ms: number }>(), DEADLINE_MS, 'send-window-claim');
  if (taken) return { claimed: true, until: new Date(taken.until_ms) };
  const held = await withDeadline(env.DB.prepare('SELECT until_ms FROM send_window_claims WHERE claim_key = ?')
    .bind(key).first<{ until_ms: number }>(), DEADLINE_MS, 'send-window-read');
  if (!held) throw new Error('send_window_unreadable');
  return { claimed: false, until: new Date(held.until_ms) };
}
