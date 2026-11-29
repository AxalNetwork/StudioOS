/**
 * D7014 (#7014) — the newsletter's "email me a fresh link": one public POST
 * that re-sends a pending address its confirmation link, or a confirmed
 * address its preferences link, and answers every address the same way.
 *
 *   POST /api/newsletter/fresh-link { email, turnstileToken, hp }
 *     → 200 FRESH_LINK_ANSWER, whatever the address's state:
 *       - pending (signed up, not confirmed): a new single-use confirm token
 *         replaces the old one (48 hours) and the Confirm subscription email
 *         goes. Double opt-in stays as D810 and D813 set it: only that link's
 *         POST confirms.
 *       - confirmed: the "manage your topics" email with the signed
 *         preferences link. Nothing on the row changes.
 *       - unknown: nothing is sent and NO ROW IS CREATED. Signing up is the
 *         subscribe route's job, behind its own consent wording.
 *       - unsubscribed, bounced or complained (D810 §4), paced (one email per
 *         address every ten minutes, `last_email_at`), or a honeypot hit:
 *         nothing is sent.
 *     Refusals that say nothing about the address: 400 `invalid_json` and
 *     `invalid_email` (its shape only), 403 `turnstile_failed`, 503
 *     `newsletter_unconfigured` in production until NEWSLETTER_TOKEN_KEY is
 *     set. Per IP it shares the `newsletter_public` bucket (10 a minute,
 *     fails closed; middleware/rateLimit.ts), which answers 429 like the
 *     other public newsletter routes.
 *
 * Its own file, not a handler in `routes/newsletter.ts`, because two open
 * pull requests (#9158, #9239) edit that file; the two small helpers below
 * repeat its sender and link base so this route edits nothing there.
 */
import { Hono } from 'hono';
import type { Env } from '../types';
import type { RouteMount } from '../util/routeRegistry';
import { refuse } from '../util/refusal';
import { mapError } from './_t13t14t15_helpers';
import { verifyTurnstile } from '../services/turnstile';
import { sendRawEmail } from '../services/email/gmail';
import { stripTrailingSlashes } from '../util/url';
import {
  CONFIRM_TTL_MS, isSuppressed, newConfirmToken, normalizeEmail, preferencesToken, subscriberByEmail, tokenKey,
  tooSoon, type SubscriberRow,
} from '../services/newsletter';
import * as mail from '../templates/email/newsletter';

const freshLink = new Hono<{ Bindings: Env }>();

const FROM = 'Axal VC <noreply@axal.vc>';
const REPLY_TO = 'support@axal.vc';

/** The one answer every address gets: nobody can learn from it who is subscribed. */
export const FRESH_LINK_ANSWER = Object.freeze({
  ok: true,
  message: 'If that address is on our list, a fresh link is on its way. Check your inbox.',
});

function baseUrl(env: Env): string {
  return stripTrailingSlashes(String(env.PUBLIC_BASE_URL || env.APP_URL || 'https://axal.vc'));
}

/** The labels of the topics waiting on the row, in the seed's order (migration 515). */
async function waitingTopicLabels(env: Env, subscriberId: number): Promise<string[]> {
  const rows = await env.DB.prepare(
    `SELECT t.label FROM newsletter_subscriber_topics s JOIN newsletter_topics t ON t.key = s.topic
      WHERE s.subscriber_id = ? AND s.enabled = 1 ORDER BY t.sort_order`,
  ).bind(subscriberId).all<{ label: string }>();
  return (rows.results || []).map((r) => r.label);
}

/** Sends one email as routes/newsletter.ts does, and stamps `last_email_at`, which paces the next. */
async function deliver(env: Env, row: Pick<SubscriberRow, 'id' | 'email'>, m: mail.NewsletterEmail): Promise<void> {
  const e = env as unknown as Record<string, unknown>;
  if (!e.GMAIL_CLIENT_ID || !e.GMAIL_CLIENT_SECRET || !e.GMAIL_REFRESH_TOKEN) {
    console.warn(`newsletter fresh link: no mail credentials; subscriber ${row.id} not emailed`);
    return;
  }
  // A reply to the person's own request, so an unsubscribe does not stop it; a bounce or complaint does.
  await sendRawEmail(env, { to: row.email, subject: m.subject, text: m.text, html: m.html, from: FROM, replyTo: REPLY_TO, mailClass: 'transactional' });
  await env.DB.prepare(`UPDATE newsletter_subscribers SET last_email_at = datetime('now') WHERE id = ?`).bind(row.id).run();
}

freshLink.post('/fresh-link', async (c) => {
  try {
    const key = tokenKey(c.env);
    if (!key) return refuse(c, 503, { code: 'newsletter_unconfigured', message: 'Newsletter signups are not open yet.' });
    let body: Record<string, unknown> = {};
    try { body = await c.req.json<Record<string, unknown>>(); } catch {
      return refuse(c, 400, { code: 'invalid_json', message: 'Send the request as JSON.' });
    }

    // Honeypot: the same answer, nothing done.
    if (typeof body.hp === 'string' && body.hp.trim()) return c.json(FRESH_LINK_ANSWER);

    const email = normalizeEmail(body.email);
    if (!email) return refuse(c, 400, { code: 'invalid_email', message: 'Enter a valid email address.' });

    const ip = c.req.header('CF-Connecting-IP') || undefined;
    const challenge = typeof body.turnstileToken === 'string' ? body.turnstileToken.slice(0, 4096) : '';
    if (!(await verifyTurnstile(c.env, challenge, ip))) {
      return refuse(c, 403, { code: 'turnstile_failed', message: 'We could not check that you are not a robot. Try again.' });
    }

    // A bounced or complained address gets nothing, and the same answer.
    if (await isSuppressed(c.env, email, 'transactional')) return c.json(FRESH_LINK_ANSWER);

    // Read only: an unknown address is never written, so this route cannot sign anyone up.
    const row = await subscriberByEmail(c.env, email);
    if (!row || tooSoon(row)) return c.json(FRESH_LINK_ANSWER);

    if (row.status === 'confirmed') {
      const token = encodeURIComponent(await preferencesToken(key, row.uid, row.token_version));
      await deliver(c.env, row, mail.manageExisting({ preferences_url: `${baseUrl(c.env)}/newsletter/preferences?token=${token}` }));
      return c.json(FRESH_LINK_ANSWER);
    }

    if (row.status === 'pending') {
      // A new token retires the old link: only its hash is kept, and confirming clears it (D810).
      const confirm = await newConfirmToken();
      const expires = new Date(Date.now() + CONFIRM_TTL_MS).toISOString();
      const updated = await c.env.DB.prepare(
        `UPDATE newsletter_subscribers SET confirm_token_hash = ?, confirm_expires_at = ? WHERE id = ? AND status = 'pending'`,
      ).bind(confirm.hash, expires, row.id).run();
      if (!Number((updated as { meta?: { changes?: number } })?.meta?.changes ?? 1)) return c.json(FRESH_LINK_ANSWER);
      const confirmUrl = `${baseUrl(c.env)}/newsletter/confirm?token=${encodeURIComponent(confirm.token)}`;
      await deliver(c.env, row, mail.confirmSubscription({ confirm_url: confirmUrl, topics: await waitingTopicLabels(c.env, row.id) }));
      return c.json(FRESH_LINK_ANSWER);
    }

    // Unsubscribed: no link, and no new consent from an unverified request. Signing up again is the way back.
    return c.json(FRESH_LINK_ANSWER);
  } catch (e) { return mapError(c, e); }
});

export default freshLink;

export const mount: RouteMount = { path: '/api/newsletter', router: freshLink };
