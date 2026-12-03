/**
 * Task #7 (IG) — Customer chat for paid tiers.
 *
 * Studio / Institutional / Partner-tier users can post a message that lands
 * in the Axal team's Slack channel as a new thread (or follow-up in their
 * existing thread). The `customer_chat_threads` table maps user_id ↔
 * (slack_channel, slack_thread_ts) so replies from Slack can route back.
 *
 * Free / Growth users see HTTP 402 (paywall) — the frontend redirects them
 * to the Help widget instead. Admin / advisor bypass tier (mirrors the
 * requireTier middleware pattern).
 *
 * Slack delivery uses an incoming-webhook posted to the
 * `AXAL_TEAM_SLACK_WEBHOOK_URL` env (the studio's own Slack workspace, not
 * the per-user `loadSlackWebhookForUser` integration). When the env is
 * unset the message is still stored in customer_chat_messages so we never
 * lose user intent; the route returns 202 with a `slack_delivered: false`
 * flag so the UI can show "queued — team will reply by email".
 */
import { fetchWithTimeout } from '../util/fetchWithTimeout';
import { Hono } from 'hono';
import { founderPlanTier, holds, investorPlanTier } from '../services/licencePlans';
import type { Env } from '../types';
import { requireAuth } from '../auth';
import { constantTimeEqual } from '../services/apiKeys';

const customerChat = new Hono<{ Bindings: Env }>();

// Spec excludes Growth; Studio / Institutional / Partner only.
const ALLOWED_FOUNDER_TIERS = new Set(['studio']);
const ALLOWED_INVESTOR_TIERS = new Set(['institutional']);

/**
 * True when the user's tier qualifies for customer chat.
 * D4729: a held Founder licence is read on its own Founder plan and a held Investor licence on its own Investor plan,
 * so a Founder-primary member with an Investor grant is eligible by either licence's paid plan, and never by the other's bypass.
 */
function isEligible(user: any): boolean {
  if (!user) return false;
  const role = String(user.role || '').toLowerCase();
  // Admin / advisor bypass — same as requireTier
  if (role === 'admin' || role === 'advisor') return true;
  // Partners get chat regardless of subscription tier (they're paying via partner contract).
  if (role === 'partner') return true;
  if (role === 'investor') {
    // A held Founder licence is read on its own Founder plan too (D4729).
    if (holds(user, 'founder') && ALLOWED_FOUNDER_TIERS.has(String(founderPlanTier(user)))) return true;
    return ALLOWED_INVESTOR_TIERS.has(String(investorPlanTier(user)));
  }
  // Founder default, and a held Investor licence on its own Investor plan.
  if (holds(user, 'investor') && ALLOWED_INVESTOR_TIERS.has(String(investorPlanTier(user)))) return true;
  return ALLOWED_FOUNDER_TIERS.has(String(founderPlanTier(user)));
}

function tierPaywall() {
  return {
    error: 'chat_requires_paid_tier',
    message: 'Customer chat is available on Studio / Institutional / Partner plans. Free and Growth users can use the Help widget to reach the team.',
    upgrade_to: 'studio',
  };
}

/** GET /api/customer-chat/thread — fetch the user's active thread + history. */
customerChat.get('/thread', async (c) => {
  const user = await requireAuth(c);
  if (!isEligible(user)) return c.json(tierPaywall(), 402);

  const env = c.env;
  const thread = await env.DB.prepare(
    `SELECT id, slack_channel, slack_thread_ts, subject, status, created_at, last_message_at
       FROM customer_chat_threads
      WHERE user_id = ? AND status = 'open'
      ORDER BY last_message_at DESC
      LIMIT 1`,
  ).bind(user.id).first<any>();

  if (!thread) {
    return c.json({ thread: null, messages: [] });
  }

  const msgs = await env.DB.prepare(
    `SELECT id, direction, body, created_at
       FROM customer_chat_messages
      WHERE thread_id = ?
      ORDER BY created_at ASC
      LIMIT 200`,
  ).bind(thread.id).all();

  return c.json({ thread, messages: msgs.results || [] });
});

/** POST /api/customer-chat/send — send a message into the Axal team Slack channel. */
customerChat.post('/send', async (c) => {
  const user = await requireAuth(c);
  if (!isEligible(user)) return c.json(tierPaywall(), 402);

  const body = await c.req.json().catch(() => ({}));
  const text = String(body?.text || '').trim();
  if (!text) return c.json({ error: 'empty_message' }, 400);
  if (text.length > 4000) return c.json({ error: 'message_too_long' }, 400);

  const env = c.env;

  // Look up existing open thread (newest first).
  let thread = await env.DB.prepare(
    `SELECT id, slack_channel, slack_thread_ts FROM customer_chat_threads
      WHERE user_id = ? AND status = 'open'
      ORDER BY last_message_at DESC LIMIT 1`,
  ).bind(user.id).first<any>();

  const tierLabel = user.role === 'investor'
    ? `investor/${(user as any).investor_tier || 'free'}`
    : user.role === 'partner'
      ? 'partner'
      : `founder/${(user as any).subscription_tier || 'free'}`;

  // Phase 1 (2026-05-26) — prefer the org-wide slackBus (bot token +
  // #axal-founders channel ID) when configured. Falls back to the legacy
  // AXAL_TEAM_SLACK_WEBHOOK_URL incoming webhook when the bot path isn't
  // wired yet so customer chat keeps working through the transition.
  const { postToChannel, resolveChannelId } = await import('../services/slackBus');
  const useBus = !!env.SLACK_BOT_TOKEN && !!resolveChannelId(env, 'founders');
  const legacyWebhookUrl = env.AXAL_TEAM_SLACK_WEBHOOK_URL || '';
  const legacyChannelLabel = env.AXAL_TEAM_SLACK_CHANNEL || '#customer-chat';

  // Common block payload used by both delivery paths.
  const composedBlocks: Array<Record<string, unknown>> = [
    {
      type: 'section',
      text: {
        type: 'mrkdwn',
        text: `*${user.name || user.email}* _(${tierLabel})_\n${text}`,
      },
    },
    {
      type: 'context',
      elements: [
        { type: 'mrkdwn', text: `:email: ${user.email} · user_id ${user.id}` },
      ],
    },
  ];
  const composedText = `*${user.name || user.email}* (${tierLabel}) — ${text.slice(0, 200)}${text.length > 200 ? '…' : ''}`;

  let slackDelivered = false;
  let newThreadTs: string | null = thread?.slack_thread_ts || null;

  // Helper for the legacy webhook path — also used as a fallback when
  // the bot path is configured but Slack rejects (bad scope, missing
  // channel membership, outage). Returns true on confirmed delivery.
  async function deliverViaLegacyWebhook(): Promise<boolean> {
    if (!legacyWebhookUrl) return false;
    const slackPayload: any = { text: composedText, blocks: composedBlocks };
    if (thread?.slack_thread_ts && !String(thread.slack_thread_ts).startsWith('pending:') && !String(thread.slack_thread_ts).startsWith('local:')) {
      slackPayload.thread_ts = thread.slack_thread_ts;
    }
    try {
      const res = await fetchWithTimeout(legacyWebhookUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(slackPayload),
      });
      if (!res.ok) return false;
      if (!thread) {
        // Webhooks don't return ts — synthesise a placeholder that the
        // /slack-reply Events handler rewrites to the real ts on first
        // inbound reply (existing behaviour, preserved).
        newThreadTs = `pending:${user.id}:${Date.now()}`;
      }
      return true;
    } catch (e) {
      console.warn('[customer-chat] legacy webhook post failed', (e as Error).message);
      return false;
    }
  }

  if (useBus) {
    // Bot-token path — chat.postMessage returns a real `ts` we can pin
    // as thread_ts for follow-ups, no more `pending:` placeholders.
    // Don't pass an existing `pending:` placeholder to Slack — it's not a
    // real ts and Slack would reject it. Only thread when we have a real ts.
    const realThreadTs = thread?.slack_thread_ts && !String(thread.slack_thread_ts).startsWith('pending:') && !String(thread.slack_thread_ts).startsWith('local:')
      ? thread.slack_thread_ts
      : undefined;
    const result = await postToChannel(env, {
      channel: 'founders',
      text: composedText,
      blocks: composedBlocks,
      thread_ts: realThreadTs,
      // Customer messages are unique enough that the 30s dedupe is fine,
      // but disable it on follow-ups inside an existing thread so quick
      // back-to-back messages don't get dropped.
      dedupe_ms: realThreadTs ? 0 : 30_000,
    });
    slackDelivered = result.ok;
    if (result.ok && !thread && result.ts) {
      newThreadTs = result.ts;
    }
    // Fallback to legacy webhook on bot failure (bad scope, missing
    // channel membership, Slack outage). `deduped` is not a real
    // failure — same payload already delivered seconds ago, no retry
    // needed and no fallback either.
    if (!result.ok && result.reason !== 'deduped' && legacyWebhookUrl) {
      slackDelivered = await deliverViaLegacyWebhook();
    }
  } else if (legacyWebhookUrl) {
    // Legacy webhook path — kept verbatim until the bot is provisioned.
    const slackPayload: any = { text: composedText, blocks: composedBlocks };
    if (thread?.slack_thread_ts && !String(thread.slack_thread_ts).startsWith('pending:') && !String(thread.slack_thread_ts).startsWith('local:')) {
      slackPayload.thread_ts = thread.slack_thread_ts;
    }
    try {
      const res = await fetchWithTimeout(legacyWebhookUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(slackPayload),
      });
      slackDelivered = res.ok;
      // Webhooks don't return ts — synthesise a placeholder that the
      // /slack-reply Events handler rewrites to the real ts on first
      // inbound reply (existing behaviour, preserved).
      if (!thread) {
        newThreadTs = `pending:${user.id}:${Date.now()}`;
      }
    } catch (e) {
      console.warn('[customer-chat] slack post failed', (e as Error).message);
    }
  }
  // Channel label used purely for the DB row's slack_channel column.
  const channel = useBus ? (resolveChannelId(env, 'founders') || '#axal-founders') : legacyChannelLabel;

  // Persist thread + message no matter what (so the user's intent is never lost).
  if (!thread) {
    const ins = await env.DB.prepare(
      `INSERT INTO customer_chat_threads (user_id, slack_channel, slack_thread_ts, subject, status, created_at, last_message_at)
       VALUES (?, ?, ?, ?, 'open', datetime('now'), datetime('now'))`,
    ).bind(user.id, channel, newThreadTs || `local:${user.id}:${Date.now()}`, text.slice(0, 80)).run();
    thread = { id: (ins as any).meta?.last_row_id, slack_channel: channel, slack_thread_ts: newThreadTs };
  } else {
    await env.DB.prepare(
      `UPDATE customer_chat_threads SET last_message_at = datetime('now') WHERE id = ?`,
    ).bind(thread.id).run();
  }

  await env.DB.prepare(
    `INSERT INTO customer_chat_messages (thread_id, direction, body, created_at)
     VALUES (?, 'in', ?, datetime('now'))`,
  ).bind(thread.id, text).run();

  return c.json({
    ok: true,
    thread_id: thread.id,
    slack_delivered: slackDelivered,
  }, slackDelivered ? 200 : 202);
});

/**
 * POST /api/customer-chat/slack-reply — webhook handler for Slack Events API
 * `message.channels` events. Matches thread_ts back to a thread row and
 * appends the reply as a direction='out' message.
 *
 * D9563 (#9563) — WHO MAY CALL THIS. Only Slack, proved by its signature
 * (`SLACK_SIGNING_SECRET`), checked on every request before the body is
 * parsed, the registration handshake included. With no secret configured
 * nothing is accepted: the endpoint answers 503 and writes no row, in every
 * environment. A reply is the team's words shown to a customer, so a request
 * that cannot be proved to come from the team's workspace is never one.
 *
 * Body shape (Slack Events API outer envelope):
 *   { type: 'event_callback', event: { type: 'message', thread_ts, text, channel, user, bot_id } }
 */
const SLACK_TS = /^[0-9]{1,12}$/;
const SLACK_MAX_AGE_SECONDS = 60 * 5;

/** True when `raw` carries Slack's own v0 signature for this secret, made within the last five minutes. */
export async function slackSigned(secret: string, ts: string, sig: string, raw: string, nowMs: number = Date.now()): Promise<'ok' | 'stale_request' | 'bad_signature'> {
  if (!SLACK_TS.test(ts) || Math.abs(nowMs / 1000 - Number(ts)) > SLACK_MAX_AGE_SECONDS) return 'stale_request';
  const key = await crypto.subtle.importKey(
    'raw', new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'],
  );
  const buf = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`v0:${ts}:${raw}`));
  const hex = Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, '0')).join('');
  return constantTimeEqual(`v0=${hex}`, sig) ? 'ok' : 'bad_signature';
}

customerChat.post('/slack-reply', async (c) => {
  const env = c.env;
  const raw = await c.req.text();

  // D9563: the signature first. No secret, no reply.
  const signingSecret = String(env.SLACK_SIGNING_SECRET || '');
  if (!signingSecret) {
    return c.json({ error: 'slack_reply_unconfigured', message: 'Replies from Slack are not set up here.' }, 503);
  }
  const signed = await slackSigned(
    signingSecret, c.req.header('x-slack-request-timestamp') || '', c.req.header('x-slack-signature') || '', raw,
  );
  if (signed !== 'ok') return c.json({ error: signed }, 401);

  let payload: any = {};
  try { payload = JSON.parse(raw); } catch { return c.json({ error: 'invalid_json' }, 400); }

  // URL verification handshake (Slack sends this once when the endpoint is registered, signed like any event).
  if (payload.type === 'url_verification' && typeof payload.challenge === 'string') {
    return c.json({ challenge: payload.challenge });
  }

  if (payload.type !== 'event_callback' || payload.event?.type !== 'message') {
    return c.json({ ok: true, ignored: true });
  }
  const event = payload.event;
  // Ignore bot echoes of our own outgoing messages.
  if (event.bot_id || event.subtype === 'bot_message') return c.json({ ok: true, ignored: true });
  const threadTs = event.thread_ts || event.ts;
  const channel = event.channel;
  const text = String(event.text || '').trim();
  if (!threadTs || !channel || !text) return c.json({ ok: true, ignored: true });

  // Resolve thread row. First an exact match on the canonical Slack thread_ts.
  const named = () => env.DB.prepare(
    `SELECT id FROM customer_chat_threads
      WHERE slack_channel = ? AND slack_thread_ts = ?
      LIMIT 1`,
  ).bind(channel, threadTs).first<any>();
  let row = await named();

  // Then a `pending:*` placeholder: incoming webhooks return no ts, so the outbound write stores a placeholder that
  // the first reply reconciles. D9563: a placeholder says nothing about which customer a reply is for, so it is
  // matched only when no other customer could be meant: the event is a reply inside a thread (a top-level message in
  // the channel is not a reply to anyone), and exactly one placeholder is waiting in this channel from the last 30
  // minutes. Two waiting, or none, and the reply is left unmatched. What this cannot tell apart is a reply in some
  // other thread of the same channel while one placeholder waits; the bot-token path, which stores Slack's own ts,
  // has no placeholder and no such case.
  const inThread = typeof event.thread_ts === 'string' && event.thread_ts !== '' && event.thread_ts !== event.ts;
  if (!row && inThread) {
    // The claim is one statement. Read-then-write let two replies arriving together both find the one placeholder
    // waiting and both be stored on it, whichever Slack thread each came from; and a second customer's placeholder
    // written between the read and the write went unseen. Here the placeholder is rewritten to Slack's ts only if
    // it is still a placeholder, still the only one waiting, and no thread already holds this ts.
    await env.DB.prepare(
      `UPDATE customer_chat_threads SET slack_thread_ts = ?
        WHERE slack_channel = ?
          AND slack_thread_ts LIKE 'pending:%'
          AND datetime(created_at) > datetime('now', '-30 minutes')
          AND (SELECT COUNT(*) FROM customer_chat_threads w
                WHERE w.slack_channel = ? AND w.slack_thread_ts LIKE 'pending:%'
                  AND datetime(w.created_at) > datetime('now', '-30 minutes')) = 1
          AND NOT EXISTS (SELECT 1 FROM customer_chat_threads o WHERE o.slack_channel = ? AND o.slack_thread_ts = ?)`,
    ).bind(threadTs, channel, channel, channel, threadTs).run();
    // Whoever holds this Slack thread now: this request's claim, or a reply in the same thread that got there
    // first. A reply from another Slack thread finds nothing and is left unmatched.
    row = await named();
  }

  if (!row) {
    // No matching thread — silently drop. Slack retries are bounded by their
    // own backoff; returning 200 prevents endless re-deliveries.
    return c.json({ ok: true, unmatched: true });
  }

  await env.DB.prepare(
    `INSERT INTO customer_chat_messages (thread_id, direction, body, created_at)
     VALUES (?, 'out', ?, datetime('now'))`,
  ).bind(row.id, text).run();
  await env.DB.prepare(
    `UPDATE customer_chat_threads SET last_message_at = datetime('now') WHERE id = ?`,
  ).bind(row.id).run();

  return c.json({ ok: true });
});

export default customerChat;
export { isEligible as isCustomerChatEligible };
