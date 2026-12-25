/**
 * D1490 (#3904) — the `event_syndication` job: one action on one listing.
 *
 * It re-reads the event and asks `eligibility` **at run time**: an event
 * cancelled, unpublished or made private while its post waited never posts.
 * Each run writes the row and one log row. A platform refusal stores its
 * reason (≤500 characters, credentials removed) and throws, so the queue
 * retries; the third failed run marks the row `failed` and stops. A 429 reads
 * "Rate limited by <channel>; retry after <time>" when the platform names one.
 *
 * Every status guard is in the UPDATE, so a repeated message, or two at once,
 * calls the adapter once: a row already `posted` takes no second `post`.
 *
 * ONE LISTING PER ROW (#11108 part 5, D11108-p5). Before `create` is called the row says so (`post_state`
 * 'creating', under this run's `post_run`), and its answer is stored before anything else is done with it, so:
 *   · a later step that fails (publishing, a write) is retried on the listing that exists, never as a new one;
 *   · a second delivery that finds a create out sends nothing. It waits, and once `CREATE_LOST_MS` has gone by the
 *     run that sent it is taken as dead and the outcome as unknown;
 *   · an unknown outcome is never created again by itself. The row is `failed` with its reason, and a person's Retry
 *     first reads the channel (`find`): a listing there is adopted, and only a complete read that shows none lets a
 *     new create go out.
 * A refusal the channel answered with is still retried as before.
 */
import type { Env } from '../../types';
import { decryptChannelCredentials } from '../../integrations/secrets';
import { CHANNEL_NAMES, ChannelError, isChannelKey, syndicationChannel, type ListingInput, type ListingResult, type SyndicationAdapter } from './channels';
import { contentHash, listingEvent, listingLink } from './content';
import { eligibility, readSettings } from './eligibility';
import { enqueueSyndication, takeDown, type SyndicationAction } from './hooks';

/** The runs a listing gets before it is `failed`: the queue's `max_retries` (3). */
export const MAX_ATTEMPTS = 3;
/** A create with no stored answer after this long was sent by a run that died: an adapter gives up well before. */
export const CREATE_LOST_MS = 120_000;
const DETAIL_MAX = 500;

type Row = {
  id: number; uid: string; event_id: number; account_id: number; channel: string; status: string; sync_state: string | null;
  overrides_json: string; external_id: string | null; attempts: number; content_hash: string | null;
  post_state: 'creating' | 'created' | 'publishing' | 'unknown' | null; post_run: string | null; post_started_at: string | null; pushed_hash: string | null;
};
type Account = { id: number; uid: string; status: string; owner_kind: string; owner_user_id: number | null; external_account_id: string; display_name: string; credentials_enc: string | null };

/** One log row. `detail` is a sentence: never a token, never an attendee's email. */
export async function logSyndication(env: Env, row: {
  syndication_id?: number | null; account_id?: number | null; event_id?: number | null; channel: string;
  action: string; outcome: 'ok' | 'failed' | 'skipped'; http_status?: number | null; detail?: string | null; actor_user_id?: number | null;
}): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO event_syndication_log (syndication_id, account_id, event_id, channel, action, outcome, http_status, detail, actor_user_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).bind(row.syndication_id ?? null, row.account_id ?? null, row.event_id ?? null, row.channel, row.action, row.outcome,
    row.http_status ?? null, row.detail == null ? null : String(row.detail).slice(0, DETAIL_MAX), row.actor_user_id ?? null).run();
}

/** The platform's sentence, with every credential value removed and trimmed to 500 characters. */
export function cleanReason(message: string, credentials: Record<string, unknown> | null): string {
  let out = String(message || 'The channel refused the listing.');
  for (const v of Object.values(credentials ?? {})) {
    if (typeof v === 'string' && v.length >= 4) out = out.split(v).join('[redacted]');
  }
  out = out.replace(/\b(Bearer|token|key)[=:\s]+[A-Za-z0-9._~+/-]{8,}/gi, '$1 [redacted]');
  return out.slice(0, DETAIL_MAX);
}

function reasonOf(err: unknown, channel: string, credentials: Record<string, unknown> | null): { detail: string; status: number | null } {
  const status = err instanceof ChannelError ? err.status : null;
  if (status === 429) {
    const name = isChannelKey(channel) ? CHANNEL_NAMES[channel] : channel;
    const after = err instanceof ChannelError && err.retryAfter ? `; retry after ${err.retryAfter}` : '';
    return { detail: `Rate limited by ${name}${after}`.slice(0, DETAIL_MAX), status };
  }
  return { detail: cleanReason(err instanceof Error ? err.message : String(err), credentials), status };
}

function overridesOf(json: string): ListingInput['overrides'] {
  try {
    const o = JSON.parse(json || '{}');
    return o && typeof o === 'object' && !Array.isArray(o) ? o : {};
  } catch { return {}; }
}

const httpsOrNull = (u: unknown) => (typeof u === 'string' && /^https:\/\//i.test(u) ? u.slice(0, 2000) : null);

/** The job. Payload: `{ syndication_uid, action }`. */
export async function runSyndicationJob(env: Env, payload: { syndication_uid?: string; action?: string }, now: () => Date = () => new Date()): Promise<void> {
  const action = payload?.action as SyndicationAction;
  if (!payload?.syndication_uid || !['post', 'update', 'cancel', 'withdraw'].includes(action)) return;
  const row = await env.DB.prepare('SELECT * FROM event_syndications WHERE uid = ?').bind(payload.syndication_uid).first<Row>();
  if (!row) return; // unselected while queued
  // Only the state this action was queued from does work: a repeat is a no-op.
  if (action === 'post' && row.status !== 'pending') return;
  if (action !== 'post' && (row.status !== 'posted' || row.sync_state !== 'pending')) return;

  const account = await env.DB.prepare('SELECT * FROM event_channel_accounts WHERE id = ?').bind(row.account_id).first<Account>();
  const event = await env.DB.prepare('SELECT * FROM events WHERE id = ?').bind(row.event_id).first<Record<string, any>>();
  const base = { syndication_id: row.id, account_id: row.account_id, event_id: row.event_id, channel: row.channel };

  if (action === 'post') {
    // The run-time check: cancelled while queued means cancelled, not posted.
    if (!event || event.status === 'cancelled') {
      await env.DB.prepare("UPDATE event_syndications SET status = 'cancelled', updated_at = datetime('now') WHERE id = ? AND status = 'pending'").bind(row.id).run();
      await logSyndication(env, { ...base, action: 'post', outcome: 'skipped', detail: 'The event was cancelled before it posted.' });
      return;
    }
    const host = event.host_user_id == null ? null
      : await env.DB.prepare('SELECT role FROM users WHERE id = ?').bind(event.host_user_id).first<{ role: string }>();
    const settings = await readSettings(env);
    const ok = account ? eligibility(event as any, account, host?.role ?? null, settings) : { ok: false as const, reason: 'Account expired' as const };
    if (!ok.ok) {
      // A publish that was sent may have put the listing on sale: take it down rather than forget it.
      if (row.post_state === 'publishing') { await takeDown(env, row, 'withdraw'); return; }
      await env.DB.prepare("UPDATE event_syndications SET status = 'skipped', skip_reason = ?, updated_at = datetime('now') WHERE id = ? AND status = 'pending'")
        .bind(ok.reason, row.id).run();
      await logSyndication(env, { ...base, action: 'skip', outcome: 'skipped', detail: ok.reason });
      return;
    }
  }

  const adapter = syndicationChannel(row.channel, env);
  if (!adapter || !account || !event) {
    await fail(env, row, base, action, 'This channel has no adapter yet, so nothing was sent.', null, true);
    return;
  }
  let credentials: Record<string, unknown> | null = null;
  try { credentials = await decryptChannelCredentials(env, account.uid, account.credentials_enc); }
  catch { credentials = null; }
  const input: ListingInput = {
    event: listingEvent(event),
    link: listingLink(env.APP_URL, String(event.slug), row.channel),
    overrides: overridesOf(row.overrides_json),
    credentials,
    account: { external_account_id: account.external_account_id, display_name: account.display_name },
  };
  try {
    if (action === 'post') await post(env, adapter, row, input, base, await contentHash(event), now());
    else await perform(env, adapter, action, row, input, base, event);
  } catch (err) {
    if (err instanceof Unconfirmed) {
      await markUnknown(env, row, base, err.run, reasonOf(err.cause, row.channel, credentials));
      return; // retrying cannot answer it; a person's Retry reads the channel first
    }
    if (err instanceof StillOut) throw new Error('event_syndication post is still out'); // the queue comes back later
    const { detail, status } = reasonOf(err, row.channel, credentials);
    const last = row.attempts + 1 >= MAX_ATTEMPTS;
    await fail(env, row, base, action, detail, status, last);
    if (!last) throw new Error(`event_syndication ${action} failed`); // the queue retries; no text in the message
  }
}

type Base = { syndication_id: number; account_id: number; event_id: number; channel: string };

/** A create was sent and nothing says what became of it. */
class Unconfirmed extends Error {
  run: string | null;
  constructor(run: string | null, cause: unknown) { super('unconfirmed', { cause }); this.run = run; }
}
/** Another delivery has the create out. */
class StillOut extends Error {}

const channelName = (channel: string) => (isChannelKey(channel) ? CHANNEL_NAMES[channel] : channel);
const unknownSentence = (channel: string) => `${channelName(channel)} did not confirm this listing, so it may already exist there. Nothing more was sent. Retry checks ${channelName(channel)} for it first.`;

/** Create (or adopt) the listing, store its id, then put it on sale. Each step picks up where a dead run stopped. */
async function post(env: Env, adapter: SyndicationAdapter, row: Row, input: ListingInput, base: Base, hash: string, now: Date): Promise<void> {
  let externalId = row.external_id;
  let pushed = row.pushed_hash;
  if (row.post_state !== 'created' && row.post_state !== 'publishing') {
    if (row.post_state === 'creating') {
      if (now.getTime() - Date.parse(String(row.post_started_at)) < CREATE_LOST_MS) throw new StillOut();
      throw new Unconfirmed(row.post_run, new Error(unknownSentence(row.channel)));
    }
    let made: ListingResult | null = null;
    if (row.post_state === 'unknown') {
      if (!adapter.find) throw new Unconfirmed(null, new Error(`${channelName(row.channel)} cannot be checked from here, so nothing was sent. Look for the listing there.`));
      try { made = await adapter.find(env, input); } catch (err) { throw new Unconfirmed(null, err); }
    }
    const adopted = !!made;
    const run = crypto.randomUUID();
    const claimed = await env.DB.prepare(
      `UPDATE event_syndications SET post_state = 'creating', post_run = ?, post_started_at = ?, external_id = NULL, external_url = NULL, updated_at = datetime('now')
        WHERE id = ? AND status = 'pending' AND post_state IS ?`,
    ).bind(run, now.toISOString(), row.id, row.post_state).run();
    if (!Number(claimed.meta?.changes ?? 0)) return; // another delivery took it, or the listing was closed
    try {
      made ??= await adapter.create(env, input);
      if (!made.external_id) throw new ChannelError(`${channelName(row.channel)} answered without a listing id.`, 502);
    } catch (err) {
      if (err instanceof ChannelError && !err.unanswered) {
        // Refused: nothing was made, so the next try may create.
        await env.DB.prepare("UPDATE event_syndications SET post_state = NULL, post_run = NULL, post_started_at = NULL WHERE id = ? AND post_run = ?").bind(row.id, run).run();
        throw err;
      }
      throw new Unconfirmed(run, err);
    }
    externalId = String(made.external_id).slice(0, 200);
    // An adopted listing says what the event said back then, so it is brought up to date before it goes on sale.
    pushed = adopted ? null : hash;
    // Only the run whose create is out stores its answer. One that was given up on while it was still working is
    // the proof the row was missing, so it takes its row back.
    let after: { status: string } | null;
    try {
      after = await env.DB.prepare(
        `UPDATE event_syndications SET post_state = ?, post_run = NULL, post_started_at = NULL, external_id = ?, external_url = ?, pushed_hash = ?,
            status = CASE WHEN status = 'failed' THEN 'pending' ELSE status END, last_error = NULL, updated_at = datetime('now')
          WHERE id = ? AND post_run = ? RETURNING status`,
      ).bind(adapter.goLive ? 'created' : 'publishing', externalId, httpsOrNull(made.external_url), pushed, row.id, run).first<{ status: string }>();
    } catch (err) { throw new Unconfirmed(run, err); }
    if (!after) {
      await logSyndication(env, { ...base, action: 'post', outcome: 'failed', detail: `An earlier try also made listing ${externalId} on ${channelName(row.channel)}. Remove it there.` });
      return;
    }
    if (after.status !== 'pending') {
      // The event was cancelled or the listing taken off while the create was out. A draft is on sale nowhere.
      if (!adapter.goLive) await takeDown(env, row, after.status === 'cancelled' ? 'cancel' : 'withdraw');
      return;
    }
  }
  if (adapter.goLive) {
    // The event was edited since this draft was made, or the listing was adopted: it says the new thing before it is on sale.
    if (pushed !== hash && adapter.updates) {
      await adapter.update(env, { ...input, external_id: String(externalId) });
      await env.DB.prepare("UPDATE event_syndications SET pushed_hash = ? WHERE id = ? AND status = 'pending' AND external_id = ?").bind(hash, row.id, externalId).run();
      pushed = hash;
    }
    const going = await env.DB.prepare(
      "UPDATE event_syndications SET post_state = 'publishing', updated_at = datetime('now') WHERE id = ? AND status = 'pending' AND external_id = ? AND post_state IN ('created', 'publishing')",
    ).bind(row.id, externalId).run();
    if (!Number(going.meta?.changes ?? 0)) return;
    await adapter.goLive(env, { ...input, external_id: String(externalId) });
  }
  // On a channel with no draft step, an adopted listing is brought up to date as any later edit is.
  const stale = pushed !== hash && adapter.updates;
  const posted = await env.DB.prepare(
    `UPDATE event_syndications SET status = 'posted', post_state = NULL, sync_state = CASE WHEN ? THEN 'pending' WHEN pushed_hash = ? THEN 'in_sync' ELSE 'unsupported' END,
        content_hash = ?, last_error = NULL, attempts = attempts + 1, posted_at = datetime('now'), updated_at = datetime('now')
      WHERE id = ? AND status = 'pending' AND external_id = ? AND post_state = 'publishing'`,
  ).bind(stale ? 1 : 0, hash, hash, row.id, externalId).run();
  if (!Number(posted.meta?.changes ?? 0)) return;
  await logSyndication(env, { ...base, action: 'post', outcome: 'ok' });
  if (stale) await enqueueSyndication(env, row.uid, 'update', hash);
}

/** The create went out and is unconfirmed: the row is `failed` and nothing re-creates it by itself. */
async function markUnknown(env: Env, row: Row, base: Base, run: string | null, why: { detail: string; status: number | null }): Promise<void> {
  const name = channelName(row.channel);
  const detail = (why.detail.startsWith(name) && why.detail.includes('may already exist') ? why.detail : `${unknownSentence(row.channel)} (${why.detail})`).slice(0, DETAIL_MAX);
  // `run` null is a check that could not tell: the row already reads unknown and holds no run.
  const kept = await env.DB.prepare(
    `UPDATE event_syndications SET post_state = 'unknown', status = CASE WHEN status = 'pending' THEN 'failed' ELSE status END, last_error = ?, attempts = attempts + 1, updated_at = datetime('now')
      WHERE id = ? AND post_run IS ? AND post_state IN ('creating', 'unknown')`,
  ).bind(detail, row.id, run ?? row.post_run).run();
  if (Number(kept.meta?.changes ?? 0)) await logSyndication(env, { ...base, action: 'post', outcome: 'failed', http_status: why.status, detail });
}

async function perform(env: Env, adapter: SyndicationAdapter, action: SyndicationAction, row: Row, input: ListingInput,
  base: { syndication_id: number; account_id: number; event_id: number; channel: string }, event: Record<string, any>): Promise<void> {
  const hash = await contentHash(event);
  const withId = { ...input, external_id: String(row.external_id ?? '') };
  if (action === 'update') {
    const r = await adapter.update(env, withId);
    await env.DB.prepare(
      `UPDATE event_syndications SET sync_state = 'in_sync', pushed_hash = ?, content_hash = ?, external_url = COALESCE(?, external_url),
          last_error = NULL, attempts = attempts + 1, updated_at = datetime('now')
        WHERE id = ? AND status = 'posted' AND sync_state = 'pending'`,
    ).bind(hash, hash, httpsOrNull(r.external_url), row.id).run();
    await logSyndication(env, { ...base, action: 'update', outcome: 'ok' });
    return;
  }
  await adapter.cancel(env, withId);
  await env.DB.prepare(
    `UPDATE event_syndications SET status = ?, sync_state = 'in_sync', last_error = NULL, attempts = attempts + 1, updated_at = datetime('now')
      WHERE id = ? AND status = 'posted' AND sync_state = 'pending'`,
  ).bind(action === 'cancel' ? 'cancelled' : 'withdrawn', row.id).run();
  await logSyndication(env, { ...base, action, outcome: 'ok' });
}

/** A failed run: the reason on the row and in the log; `failed` once the runs are spent. */
async function fail(env: Env, row: Row, base: { syndication_id: number; account_id: number; event_id: number; channel: string },
  action: SyndicationAction, detail: string, status: number | null, final: boolean): Promise<void> {
  if (action === 'post') {
    await env.DB.prepare(
      `UPDATE event_syndications SET status = CASE WHEN ? THEN 'failed' ELSE status END, last_error = ?, attempts = attempts + 1, updated_at = datetime('now')
        WHERE id = ? AND status = 'pending'`,
    ).bind(final ? 1 : 0, detail, row.id).run();
  } else {
    await env.DB.prepare(
      `UPDATE event_syndications SET sync_state = CASE WHEN ? THEN 'failed' ELSE sync_state END, last_error = ?, attempts = attempts + 1, updated_at = datetime('now')
        WHERE id = ? AND status = 'posted'`,
    ).bind(final ? 1 : 0, detail, row.id).run();
  }
  await logSyndication(env, { ...base, action, outcome: 'failed', http_status: status, detail });
}

/**
 * The queue's dead-letter end: a message that ran out of retries marks its row
 * failed, keeping the reason the last run stored.
 */
export async function markSyndicationDead(env: Env, payload: { syndication_uid?: string; action?: string }): Promise<void> {
  if (!payload?.syndication_uid) return;
  if (payload.action === 'post') {
    // A create still out when the retries end is unconfirmed, not failed clean (#11108 part 5).
    const row = await env.DB.prepare('SELECT channel FROM event_syndications WHERE uid = ?').bind(payload.syndication_uid).first<{ channel: string }>();
    await env.DB.prepare(
      `UPDATE event_syndications SET status = 'failed', last_error = CASE WHEN post_state = 'creating' THEN ? ELSE last_error END,
          post_state = CASE WHEN post_state = 'creating' THEN 'unknown' ELSE post_state END, updated_at = datetime('now') WHERE uid = ? AND status = 'pending'`,
    ).bind(unknownSentence(String(row?.channel ?? '')), payload.syndication_uid).run();
  } else {
    await env.DB.prepare("UPDATE event_syndications SET sync_state = 'failed', updated_at = datetime('now') WHERE uid = ? AND status = 'posted' AND sync_state = 'pending'")
      .bind(payload.syndication_uid).run();
  }
}
