/**
 * D8818 (#8818, X part 4) — a post on the founder's own X account, built and
 * sent once. The only file that calls `createTweet` for a founder's
 * connection, and the only one that deletes such a post.
 *
 * WHO REACHES IT. Only `integrations/providers/x.ts`'s `publish` and
 * `retract`, which only `services/publishCore.ts` calls, inside the founder's
 * confirm, retry or retract (D1319). The provider calls
 * `assertPublishGranted` first, so nothing here runs for a connection whose
 * sign-in did not grant `tweet.write` (the second consent, owner answer 3B).
 * No sync, cron or Eadwyn path imports this file.
 *
 * TEXT ONLY in this part. One post, at most 280 weighted characters (X's own
 * count, `weightedLength`). Media and threads are not offered: a draft with
 * images, or over the limit, is a problem line and Send stays off. Nothing is
 * cut or split silently.
 *
 * THE PREVIEW IS THE SEND. `previewPost` builds the text and the count with
 * no request; `publishPost` checks the envelope's text is still what the
 * preview makes of the draft, then sends exactly that.
 *
 * OUTCOMES (D1319's rule: an outcome that is not known is never re-sent):
 *  - `not_created` before the request: not this connection's account, a
 *    tampered envelope, the token unreadable or not refreshable, the circuit
 *    breaker open.
 *  - `not_created` after it, only when X answered with a refusal: a 401, a
 *    429 (with its retry-after), any other 4xx.
 *  - `unknown`: no answer (network, timeout), a 5xx, or a 2xx with no post id.
 */
import { PublishError, type IntegrationRow, type PublishInput, type PublishPreview, type PublishResult } from '../../integrations/registry';
import { createTweet, deleteTweet, weightedLength, XError } from '../xClient';

/** X's own limit for one post, in its weighted count. */
export const X_TEXT_LIMIT = 280;
/** What the confirm line says an X destination reaches (Publish · Boards). */
export const X_AUDIENCE = 'Public · Can be deleted later';

export const X_PROBLEMS = Object.freeze({
  empty: 'There is nothing to post.',
  media: 'A post to X from Axal VC carries text only for now. Remove the images.',
  not_this_account: 'This is not the X account this connection signed in as. Refresh your places.',
});

/** The connection's X user id and handle, as `connect` stored them. */
export function xAccountOf(row: Pick<IntegrationRow, 'config_json'>): { id: string; handle: string } | null {
  let cfg: Record<string, unknown> = {};
  try { cfg = JSON.parse(row.config_json || '{}') ?? {}; } catch { return null; }
  const id = typeof cfg.x_user_id === 'string' && /^\d{1,25}$/.test(cfg.x_user_id) ? cfg.x_user_id : null;
  const handle = typeof cfg.handle === 'string' && /^[A-Za-z0-9_]{1,15}$/.test(cfg.handle) ? cfg.handle : null;
  return id && handle ? { id, handle } : null;
}

/** The text X receives: the draft's lines, trimmed, with no other change. */
export function renderPost(text: string): string {
  return String(text ?? '').replace(/\r\n/g, '\n').trim();
}

/** The preview PUBLISH shows and hashes, built only from `input` and the connection: no request is made. */
export function previewPost(row: Pick<IntegrationRow, 'config_json'>, input: PublishInput): PublishPreview {
  const text = renderPost(input.text);
  const used = text ? weightedLength(text) : 0;
  const problems: string[] = [];
  if (!text) problems.push(X_PROBLEMS.empty);
  if (used > X_TEXT_LIMIT) problems.push(`${used} of ${X_TEXT_LIMIT} characters: shorten the post.`);
  if (input.media_r2_keys.length) problems.push(X_PROBLEMS.media);
  const account = xAccountOf(row);
  if (!account || String(input.destination?.external_account_id ?? '') !== account.id) problems.push(X_PROBLEMS.not_this_account);
  return {
    target: input.destination?.display_name ?? '',
    audience: X_AUDIENCE,
    fields: [{ name: 'text', value: text }],
    counts: [{ name: 'characters', used, limit: X_TEXT_LIMIT }],
    media: { count: input.media_r2_keys.length, limit: 0, types: [] },
    problems,
  };
}

const before = (code: string, httpStatus: number | null = null) => new PublishError('not_created', code, { httpStatus });

/** X's answer to a request that left, as D1319 reads it. */
function afterRequest(e: unknown): PublishError {
  if (e instanceof XError) {
    if (e.code === 'x_breaker_open') return before('unreachable');
    if (e.status === 429) return new PublishError('not_created', 'rate_limited', { httpStatus: 429, retryAfter: e.retryAfter != null ? String(e.retryAfter) : null });
    if (e.status === 401) return before('unauthorized', 401);
    if (typeof e.status === 'number' && e.status >= 400 && e.status < 500) return before(e.code === 'x_duplicate_content' ? 'duplicate' : 'rejected', e.status);
    return new PublishError('unknown', e.status && e.status >= 500 ? 'upstream' : 'no_answer', { httpStatus: e.status ?? null });
  }
  return new PublishError('unknown', 'no_answer');
}

/**
 * Send the envelope's post once. `token` returns the connection's access
 * token (refreshed behind its lease); any failure there is before the post
 * request, so `not_created`.
 */
export async function publishPost(
  row: Pick<IntegrationRow, 'id' | 'config_json'>,
  envelope: { input: PublishInput; preview: PublishPreview },
  token: () => Promise<string>,
): Promise<PublishResult> {
  const fresh = previewPost(row, envelope.input);
  const sent = envelope.preview?.fields?.find((f) => f.name === 'text')?.value;
  if (fresh.problems.length) throw before('preview_problems');
  if (typeof sent !== 'string' || sent !== fresh.fields[0].value) throw before('content_changed');
  const account = xAccountOf(row)!;
  let accessToken: string;
  try {
    accessToken = await token();
  } catch (e) {
    throw before(e instanceof XError && e.code === 'x_refresh_busy' ? 'busy' : 'unauthorized');
  }
  let answer;
  try {
    answer = await createTweet({ accessToken, accountId: `x-founder:${row.id}`, text: sent });
  } catch (e) {
    throw afterRequest(e);
  }
  const id = typeof answer?.data?.id === 'string' && /^\d{1,25}$/.test(answer.data.id) ? answer.data.id : null;
  if (!id) throw new PublishError('unknown', 'no_post_id');
  return { external_post_id: id, external_url: `https://x.com/${account.handle}/status/${id}` };
}

/** Delete a post this connection made. A refusal propagates for publishCore to record. */
export async function retractPost(row: Pick<IntegrationRow, 'id'>, externalPostId: string, token: () => Promise<string>): Promise<void> {
  if (!/^\d{1,25}$/.test(externalPostId)) throw new PublishError('not_created', 'not_a_post');
  await deleteTweet({ accessToken: await token(), accountId: `x-founder:${row.id}`, tweetId: externalPostId });
}
