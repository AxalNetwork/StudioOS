/**
 * D1490 (#3904) — the four triggers. Each is one bound UPDATE of the event's
 * syndication rows, then one `event_syndication` job per row that has work,
 * keyed `uid:action:moves`. `moves` counts the times the row was moved to
 * waiting (D11238): a repeated trigger finds the row already waiting, keeps the
 * count and queues nothing new, and the same content sent again later is a new
 * move with a new key.
 *
 *   · Approve (`admin_events.ts`): every `selected` row → `pending`, `post`.
 *   · An edit (`events.ts` PATCH), by the host or an admin: a `posted` row
 *     whose `pushed_hash` differs from the event's new content hash →
 *     `sync_state = 'pending'` and `update`, or `'unsupported'` when its
 *     channel cannot edit a post.
 *   · Cancel (both routes): `posted` rows → `cancel`; the rest → `cancelled`.
 *   · Unpublish: `posted` rows → `withdraw`; the rest → `withdrawn`.
 *
 * NEVER FAILS THE EVENT WRITE. `runHook` catches everything, logs a code and
 * writes one `failed` log row when it can; the event's own change has already
 * landed and stands.
 */
import type { Env } from '../../types';
import { enqueueJob } from '../queue';
import { contentHash } from './content';
import { syndicationChannel } from './channels';

export type SyndicationAction = 'post' | 'update' | 'cancel' | 'withdraw';

/**
 * One queued job for one move of one row. The count is read from the UPDATE that
 * moved the row, which adds one only when the row was not already waiting: of two triggers at
 * once, both name the same job.
 */
export async function enqueueSyndication(env: Env, uid: string, action: SyndicationAction, moves: number): Promise<void> {
  await enqueueJob(env, 'event_syndication', { syndication_uid: uid, action }, { idempotency_key: `${uid}:${action}:${moves}` });
}

async function runHook(env: Env, name: string, eventId: number, work: () => Promise<void>): Promise<void> {
  try {
    await work();
  } catch {
    console.warn('[event-syndication] hook_failed', name);
    try {
      await env.DB.prepare(
        "INSERT INTO event_syndication_log (event_id, channel, action, outcome, detail) VALUES (?, 'all', ?, 'failed', ?)",
      ).bind(eventId, name === 'approve' ? 'post' : name === 'edit' ? 'update' : name, 'The listing could not be queued. The event change was saved.').run();
    } catch { /* the table may not exist yet; the event write stands either way */ }
  }
}

/** The channels whose adapter can do it: bound as one JSON array. */
function channelsThat(can: 'updates' | 'cancels', rows: Array<{ channel: string }>): string {
  return JSON.stringify([...new Set(rows.map((r) => r.channel))].filter((ch) => syndicationChannel(ch)?.[can]));
}

/** Approve: the ticked channels post. */
export async function onEventApproved(env: Env, event: Record<string, any>): Promise<void> {
  await runHook(env, 'approve', Number(event.id), async () => {
    const hash = await contentHash(event);
    const rows = await env.DB.prepare(
      `UPDATE event_syndications SET status = 'pending', content_hash = ?, last_error = NULL, skip_reason = NULL, moves = moves + 1, updated_at = datetime('now')
        WHERE event_id = ? AND status = 'selected' RETURNING uid, moves`,
    ).bind(hash, event.id).all<{ uid: string; moves: number }>();
    for (const r of rows.results || []) await enqueueSyndication(env, r.uid, 'post', r.moves);
  });
}

/** An edit: posted listings whose content changed are updated, where their channel can. */
export async function onEventEdited(env: Env, event: Record<string, any>): Promise<void> {
  await runHook(env, 'edit', Number(event.id), async () => {
    const hash = await contentHash(event);
    const posted = await env.DB.prepare(
      "SELECT channel FROM event_syndications WHERE event_id = ? AND status = 'posted'",
    ).bind(event.id).all<{ channel: string }>();
    if (!(posted.results || []).length) return;
    const rows = await env.DB.prepare(
      `UPDATE event_syndications
          SET sync_state = CASE WHEN channel IN (SELECT value FROM json_each(?)) THEN 'pending' ELSE 'unsupported' END,
              moves = moves + CASE WHEN sync_state = 'pending' AND content_hash = ? THEN 0 ELSE 1 END,
              content_hash = ?, updated_at = datetime('now')
        WHERE event_id = ? AND status = 'posted' AND (pushed_hash IS NULL OR pushed_hash != ?)
        RETURNING uid, sync_state, moves`,
    ).bind(channelsThat('updates', posted.results || []), hash, hash, event.id, hash).all<{ uid: string; sync_state: string; moves: number }>();
    for (const r of rows.results || []) if (r.sync_state === 'pending') await enqueueSyndication(env, r.uid, 'update', r.moves);
  });
}

async function closeListings(env: Env, eventId: number, kind: 'cancel' | 'withdraw'): Promise<void> {
  await runHook(env, kind, eventId, async () => {
    const closed = kind === 'cancel' ? 'cancelled' : 'withdrawn';
    // Not yet posted: nothing is out there to remove.
    await env.DB.prepare(
      `UPDATE event_syndications SET status = ?, sync_state = NULL, updated_at = datetime('now')
        WHERE event_id = ? AND status IN ('selected', 'pending', 'failed', 'skipped')`,
    ).bind(closed, eventId).run();
    const posted = await env.DB.prepare(
      "SELECT channel FROM event_syndications WHERE event_id = ? AND status = 'posted'",
    ).bind(eventId).all<{ channel: string }>();
    if (!(posted.results || []).length) return;
    const rows = await env.DB.prepare(
      `UPDATE event_syndications
          SET sync_state = CASE WHEN channel IN (SELECT value FROM json_each(?)) THEN 'pending' ELSE 'unsupported' END,
              moves = moves + CASE WHEN sync_state = 'pending' THEN 0 ELSE 1 END, updated_at = datetime('now')
        WHERE event_id = ? AND status = 'posted' RETURNING uid, sync_state, moves`,
    ).bind(channelsThat('cancels', posted.results || []), eventId).all<{ uid: string; sync_state: string; moves: number }>();
    for (const r of rows.results || []) if (r.sync_state === 'pending') await enqueueSyndication(env, r.uid, kind, r.moves);
  });
}

/** Either cancel route: posted listings are cancelled on their channel. */
export const onEventCancelled = (env: Env, eventId: number) => closeListings(env, eventId, 'cancel');
/** The desk's unpublish: posted listings are withdrawn. */
export const onEventUnpublished = (env: Env, eventId: number) => closeListings(env, eventId, 'withdraw');
