/**
 * Real-time event helpers — fire-and-forget broadcasts to the relevant
 * Durable Object instance. Safe to call from any worker route; if the DO
 * binding is missing (e.g. during a partial deploy) the call is a no-op
 * with a console warning. Never throws into the calling route.
 */
import type { Env } from '../types';
import { doNamespace } from '../util/doNamespace';

async function postToDO(env: Env, ns: DurableObjectNamespace | undefined, name: string, body: unknown): Promise<void> {
  if (!ns) {
    console.warn('[realtime] DO namespace missing — broadcast dropped');
    return;
  }
  try {
    const scoped = doNamespace(env, ns);
    const id = scoped.idFromName(name);
    const stub = scoped.get(id);
    // The DO base URL is irrelevant — the namespace stub routes by ID.
    await stub.fetch('https://do/broadcast', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  } catch (e) {
    console.error('[realtime] broadcast failed', e);
  }
}

export async function notifyPipelineRoom(
  env: Env,
  dealId: number | string,
  event: { type: string; [k: string]: unknown }
): Promise<void> {
  // Fan out to BOTH the per-deal room (for the detail modal) and the
  // global 'overview' room (for the board list view). Two cheap DO calls
  // that run in parallel; failures in one don't affect the other.
  const stamped = { ...event, ts: Date.now() };
  await Promise.allSettled([
    postToDO(env, env.PIPELINE_ROOM, `deal:${dealId}`, stamped),
    postToDO(env, env.PIPELINE_ROOM, 'overview', stamped),
  ]);
}

export async function notifyOnboardingChat(
  env: Env,
  userId: number | string,
  message: { role: 'user' | 'assistant' | 'system'; content: string }
): Promise<void> {
  await postToDO(env, env.ONBOARDING_CHAT, `user:${userId}`, message);
}

/** Used by /api/infra/queue to surface live connection counts. */
export async function getRealtimeStats(env: Env): Promise<{ pipeline_rooms: number; onboarding_rooms: number; active_ws: number | null; active_ws_approximate: true; note: string }> {
  // CF doesn't expose a "list all DO instances" API. We can't enumerate
  // active rooms cheaply — return a stub plus the binding-presence flags.
  return {
    pipeline_rooms: env.PIPELINE_ROOM ? -1 : 0,
    onboarding_rooms: env.ONBOARDING_CHAT ? -1 : 0,
    active_ws: await getActiveWS(env),
    active_ws_approximate: true,
    note: `${env.PIPELINE_ROOM && env.ONBOARDING_CHAT
      ? 'DOs bound. -1 means "not enumerable" — query a specific room via /api/realtime/room/:kind/:id/count for an exact count.'
      : 'DOes not bound. Real-time fan-out is disabled.'} ${ACTIVE_WS_NOTE}`,
  };
}

// ---------------------------------------------------------------------------
// Aggregate "currently-open WebSocket" gauge, kept by the DOs via
// bumpActiveWS(env, +1) on connect and bumpActiveWS(env, -1) on close/error.
//
// D10557: APPROXIMATE, and labelled so where it is read. It is a KV
// get-then-put, so two bumps inside KV's visibility window (about 60 s) lose
// one, and nothing corrects it later. An atomic counter would not make it exact
// either: a socket that ends without a close event is never subtracted, and one
// that fires both an error and a close is subtracted twice. Nothing may decide
// on this figure. A room's own /count is exact.
// ---------------------------------------------------------------------------
const ACTIVE_WS_KEY = 'realtime:ws:active';
const ACTIVE_WS_NOTE = 'active_ws is approximate: it can lose or repeat a connection and never corrects itself. null means it could not be read.';

export async function bumpActiveWS(env: Env, delta: number): Promise<void> {
  if (!env.RATE_LIMITS) return;
  try {
    const cur = parseInt((await env.RATE_LIMITS.get(ACTIVE_WS_KEY)) || '0', 10) || 0;
    const next = Math.max(0, cur + delta);
    await env.RATE_LIMITS.put(ACTIVE_WS_KEY, String(next));
  } catch {
    // Counter drift is acceptable; never block a connect/close on KV errors.
  }
}

/** The approximate gauge (D10557), or null when it could not be read: never a zero for a failed read. */
export async function getActiveWS(env: Env): Promise<number | null> {
  if (!env.RATE_LIMITS) return null;
  try {
    return parseInt((await env.RATE_LIMITS.get(ACTIVE_WS_KEY)) || '0', 10) || 0;
  } catch {
    return null;
  }
}

/**
 * Task #1 (CD) — Personal Advisor write-router realtime fan-out.
 *
 * Emits `page-fill:{user_id}:{page}` and `advisor-progress:{user_id}`
 * style events through the existing OnboardingChat DO (which already
 * has per-user room scoping via `user:{id}` and the WebSocket
 * subscription path at `/api/onboarding/ws/:user_id`). We piggyback
 * on the DO's existing chat-message envelope by using the `system`
 * role and a JSON-encoded content body the frontend can demux.
 *
 * Spec line item:
 *   "Each write inserts an activity_logs row tagged source='advisor'
 *    and emits page-fill:{user_id}:{page} + advisor-progress:{user_id}
 *    Durable Object events"
 *
 * Best-effort by design — failures are swallowed so they can never
 * block the user's chat turn.
 */
export async function notifyAdvisorPageFill(
  env: Env,
  userId: number,
  page: string | null,
  payload: { question_id: string; saved_to?: unknown },
): Promise<void> {
  if (!env.ONBOARDING_CHAT) return;
  await postToDO(env, env.ONBOARDING_CHAT, `user:${userId}`, {
    role: 'system',
    content: JSON.stringify({
      kind: 'page-fill',
      channel: page ? `page-fill:${userId}:${page}` : `page-fill:${userId}`,
      user_id: userId,
      page,
      question_id: payload.question_id,
      saved_to: payload.saved_to ?? null,
      ts: Date.now(),
    }),
  });
}

export async function notifyAdvisorProgress(
  env: Env,
  userId: number,
  payload: { total: number; answered: number; skipped: number; percent: number },
): Promise<void> {
  if (!env.ONBOARDING_CHAT) return;
  await postToDO(env, env.ONBOARDING_CHAT, `user:${userId}`, {
    role: 'system',
    content: JSON.stringify({
      kind: 'advisor-progress',
      channel: `advisor-progress:${userId}`,
      user_id: userId,
      ...payload,
      ts: Date.now(),
    }),
  });
}
