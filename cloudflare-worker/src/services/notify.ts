/**
 * Phase 0.2 — Worker-side notification publisher.
 *
 * Mirrors backend/app/services/notify.py for the production stack on
 * axal.vc. Persists into `notifications_inbox` (D1) and best-effort
 * dispatches to email + Slack honoring per-event opt-outs stored in
 * `users.notification_prefs` (canonical, also used by /settings).
 *
 * Failures are swallowed — a downed Slack webhook must NEVER break the
 * underlying business action that triggered the notify call.
 *
 * Task #14 — Quiet hours + digest pipeline.
 *  - `category` is an optional argument; uncategorised callers behave
 *    as before (treated as critical, sent immediately).
 *  - Critical categories (`security`, `billing`, `contract_sign_request`)
 *    bypass both quiet hours and digest buffering.
 *  - Non-critical email is dropped into `notification_outbox` when the
 *    user has digest set to daily/weekly, regardless of quiet hours — the
 *    digest cron is what paces it either way.
 *  - D333: quiet hours with digest=off no longer drops the email outright
 *    (it used to, logged as `suppressed_quiet_hours`). It buffers the same
 *    as a digest-on quiet-hours email, which `flushPendingDigests` drains
 *    at the next daily/weekly slot — paused, as `SettingsPage.jsx`'s Quiet
 *    Hours card promises, not lost.
 *  - Slack is intentionally NOT digestable for this slice (spec).
 *  - `flushPendingDigests(env)` is what the cron calls to assemble each
 *    user's pending outbox into a single email at 09:00 user-tz.
 */
import { fetchWithTimeout } from '../util/fetchWithTimeout';
import type { Env } from '../types';
import { stripTrailingSlashes } from '../util/url';
import { escapeHtml } from './email';
import { isSuppressed } from './newsletter';
import { digestTimeZone, openDigestSlot, waitedForSlot } from './digestSlot';
import { getUserSettings, isInQuietHours } from './userSettings';
import { effectiveChannels } from './notificationPolicy';
import { bindingKey, runSchemaBootstrap } from '../util/schemaBootstrap';
import { renderWeeklyDigest } from './email/canvasTransactional';

export type NotifyChannel = 'in_app' | 'email' | 'slack';
export type NotifyCategory =
  | 'security'
  | 'billing'
  | 'contract_sign_request'
  | 'mentions'
  | 'deals'
  | 'calendar'
  | 'scoring'
  | 'proactive_nudges'
  // Task #163 — obligations and NDAs approaching expiry. Named here rather
  // than passed as a bare string so the omission below is deliberate:
  // `compliance` is NOT in CRITICAL_CATEGORIES, because a renewal notice is
  // exactly the kind of thing quiet hours and the digest exist for. A
  // critical one would wake someone at 3am about a deadline 30 days out.
  | 'compliance'
  // D6695 (#6695) — a formation case: a request opened or answered, a stage
  // changed, a registry question, registered. Not critical: quiet hours and the
  // digest apply. The event types are FORMATION_NOTIFY_TYPES below.
  | 'formation'
  | string;

/** D6695 — the notification types of the `formation` category. */
export const FORMATION_NOTIFY_TYPES = Object.freeze({
  requestOpened: 'formation_request_opened',
  requestAnswered: 'formation_request_answered',
  stageChanged: 'formation_stage_changed',
  registryQuestion: 'formation_registry_question',
  registered: 'formation_registered',
} as const);

/** Categories that bypass quiet hours AND digest — spec'd by Task #14. */
export const CRITICAL_CATEGORIES: ReadonlySet<string> = new Set([
  'security',
  'billing',
  'contract_sign_request',
]);

export interface NotifyArgs {
  userId: number;
  type: string;
  title: string;
  body?: string | null;
  link?: string | null;
  payload?: Record<string, unknown> | null;
  channels?: NotifyChannel[];
  /** Task #14 — drives digest/quiet-hours routing. Omit for legacy
   *  callers; uncategorised notifications keep the pre-Task-14
   *  behaviour (sent immediately, no buffering). */
  category?: NotifyCategory;
}

const INBOX_MIGRATED = new WeakMap<object, boolean>();
/** Migration 053's inbox columns, for a database that never ran it (#5343). */
export const INBOX_COLUMNS: readonly string[] = Object.freeze([
  `ALTER TABLE notifications_inbox ADD COLUMN category TEXT`,
  `ALTER TABLE notifications_inbox ADD COLUMN severity TEXT DEFAULT 'info'`,
  `ALTER TABLE notifications_inbox ADD COLUMN cta_url TEXT`,
  `ALTER TABLE notifications_inbox ADD COLUMN template_key TEXT`,
]);
/** Exported for #5343's runtime-DDL test. */
export async function ensureInbox(env: Env): Promise<boolean> {
  if (INBOX_MIGRATED.get(bindingKey(env))) return true;
  try {
    await env.DB.prepare(
      `CREATE TABLE IF NOT EXISTS notifications_inbox (
         id INTEGER PRIMARY KEY AUTOINCREMENT,
         user_id INTEGER NOT NULL,
         type TEXT NOT NULL,
         title TEXT NOT NULL,
         body TEXT,
         link TEXT,
         payload TEXT,
         channel TEXT DEFAULT 'in_app',
         read_at TIMESTAMP,
         created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
       )`,
    ).run();
    await env.DB.prepare(
      `CREATE INDEX IF NOT EXISTS idx_inbox_user_unread
         ON notifications_inbox(user_id, read_at, created_at)`,
    ).run();
    // Task #2 (IB) — spec columns, for a dev/preview D1 that never ran
    // migration 053. #5343: asked first (`runSchemaBootstrap`), so an
    // up-to-date database issues no ALTER; a real failure reaches the catch
    // below, which leaves the flag unset and fails the caller closed.
    await runSchemaBootstrap(env, INBOX_COLUMNS);
    // Task #14 — outbox for digest + quiet-hours buffering (mirrors
    // sql/migrations/013_notifications_digest.sql so dev/preview that
    // never run wrangler d1 execute still work).
    await env.DB.prepare(
      `CREATE TABLE IF NOT EXISTS notification_outbox (
         id INTEGER PRIMARY KEY AUTOINCREMENT,
         user_id INTEGER NOT NULL,
         type TEXT NOT NULL,
         title TEXT NOT NULL,
         body TEXT,
         link TEXT,
         payload TEXT,
         category TEXT,
         reason TEXT NOT NULL DEFAULT 'digest',
         created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
         flushed_at TIMESTAMP,
         flushed_digest_id TEXT
       )`,
    ).run();
    await env.DB.prepare(
      `CREATE INDEX IF NOT EXISTS idx_outbox_user_pending
         ON notification_outbox(user_id, flushed_at)`,
    ).run();
    INBOX_MIGRATED.set(bindingKey(env), true);
    return true;
  } catch (e) {
    console.error('[notify] schema_not_ready', (e as Error)?.message ?? '');
    return false;
  }
}

async function loadPrefs(env: Env, userId: number): Promise<Record<string, any>> {
  try {
    const r: any = await env.DB.prepare(
      `SELECT notification_prefs FROM users WHERE id = ?`,
    ).bind(userId).first();
    if (!r?.notification_prefs) return {};
    try { return JSON.parse(r.notification_prefs) || {}; } catch { return {}; }
  } catch {
    return {};
  }
}

// D4615: per-event and per-category opt-outs and the locked email types are one rule now, in
// `services/notificationPolicy.ts` (`effectiveChannels`), which Settings reports as well.

/** #11274: a row's link as a URL that works outside the app: an in-app path is put on `root`, which has no trailing slash. */
function absoluteLink(link: string, root: string): string {
  if (/^https?:\/\//i.test(link)) return link;
  return `${root}${link.startsWith('/') ? '' : '/'}${link}`;
}

/** The site's root for a link in an email. */
const emailRoot = (env: Env): string => stripTrailingSlashes((env as { APP_URL?: string }).APP_URL || 'https://axal.vc');

/**
 * #11274: the HTML part of a plain-text notification that carries links. It
 * looks as `sendNotificationEmail`'s own wrapper does, keeps the line breaks,
 * and makes a line that is only a URL a link to itself.
 */
function plainHtml(text: string): string {
  const lines = text.split('\n').map((line) => {
    const url = line.trim();
    return /^https?:\/\/\S+$/i.test(url) ? `<a href="${escapeHtml(url)}">${escapeHtml(url)}</a>` : escapeHtml(line);
  });
  return `<p style="font-family:'Space Grotesk',sans-serif;font-size:14px;color:#111;">${lines.join('<br>')}</p>`;
}

/**
 * Task #1 (Slack, 2026-05-10) — Block Kit renderer for the 5 spec'd
 * trigger events (contract_signed, deal_stage_change, advisor_session_booked,
 * score_generated, dd_report_ready). Unknown event types fall through to a
 * plain section block so any future notify() call still delivers something
 * useful instead of silently dropping the Slack channel.
 */
function buildSlackBlocks(args: NotifyArgs, appUrl: string): Record<string, unknown> {
  const root = stripTrailingSlashes(appUrl);
  const link = args.link ? absoluteLink(args.link, root) : null;
  const HEADERS: Record<string, string> = {
    contract_signed: ':inbox_tray: Contract signed',
    deal_stage_change: ':twisted_rightwards_arrows: Deal stage updated',
    advisor_session_booked: ':calendar: Advisor session booked',
    score_generated: ':bar_chart: New score generated',
    dd_report_ready: ':page_facing_up: Due diligence report ready',
  };
  const headerText = HEADERS[args.type] || ':bell: Axal update';
  const blocks: Array<Record<string, unknown>> = [
    { type: 'header', text: { type: 'plain_text', text: headerText, emoji: true } },
    { type: 'section', text: { type: 'mrkdwn', text: `*${args.title}*${args.body ? `\n${args.body}` : ''}` } },
  ];
  if (link) {
    blocks.push({
      type: 'actions',
      elements: [{
        type: 'button',
        text: { type: 'plain_text', text: 'Open in Axal', emoji: true },
        url: link,
        style: 'primary',
      }],
    });
  }
  blocks.push({
    type: 'context',
    elements: [{ type: 'mrkdwn', text: `Axal StudioOS · _Manage in <${root}/account/notifications|Notification settings>_` }],
  });
  // `text` fallback is required by Slack for screen readers / push previews.
  return {
    text: `${args.title}${args.body ? ` — ${args.body}` : ''}`,
    blocks,
  };
}

async function postSlackBlocks(webhook: string, payload: Record<string, unknown>): Promise<void> {
  try {
    const res = await fetchWithTimeout(webhook, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      // Deliberately do NOT log the response body — Slack error responses
      // can echo the webhook URL or `team`/`channel` context, which would
      // leak per-user webhook material into centralized logs.
      console.warn('[notify] slack non-2xx', res.status);
    }
  } catch (e) {
    console.warn('[notify] slack failed', e);
  }
}

/** Returns true on confirmed dispatch, false otherwise. Callers that
 *  participate in the digest flush MUST honour the boolean — marking an
 *  outbox row flushed on a swallowed error is silent data loss. */
async function sendEmail(env: Env, to: string, subject: string, body: string, html?: string): Promise<boolean> {
  try {
    const { sendNotificationEmail } = await import('./email');
    return await sendNotificationEmail(env, to, subject, body, html ? { html } : undefined);
  } catch (e) {
    console.warn('[notify] email failed', e);
    return false;
  }
}

/** Formation legal notices need the transport result before recording a sent time. */
export async function sendFormationNoticeEmail(env: Env, to: string, body: string): Promise<boolean> {
  const { sendNotificationEmail } = await import('./email');
  return sendNotificationEmail(env, to, 'Axal formation privacy notice', body);
}

async function enqueueOutbox(env: Env, args: NotifyArgs, reason: 'digest' | 'quiet_hours'): Promise<void> {
  try {
    await env.DB.prepare(
      `INSERT INTO notification_outbox
         (user_id, type, title, body, link, payload, category, reason)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(
      args.userId,
      args.type,
      args.title,
      args.body ?? null,
      args.link ?? null,
      args.payload ? JSON.stringify(args.payload) : null,
      args.category ?? null,
      reason,
    ).run();
  } catch (e) {
    console.warn('[notify] outbox enqueue failed', e);
  }
}

/**
 * Tells a member's open pages and devices about an inbox row that already exists. Every failure is swallowed: the row
 * is what was delivered. The caller decides about quiet hours. Exported for #10633, whose row is written in a batch
 * with its delivery record.
 *
 * Realtime goes through the existing PipelineRoom DO 'overview' channel, which the bell already subscribes to. The
 * DO's broadcast() filters `type:"notification"` frames to the recipient socket only — server-side authorization, NOT
 * client-side filtering.
 */
export async function pushInboxRow(env: Env, row: { id: number | null; userId: number; type: string; title: string; body?: string | null; link?: string | null }): Promise<void> {
  try {
    const { notifyPipelineRoom } = await import('./realtime');
    await notifyPipelineRoom(env, 'overview', {
      type: 'notification',
      user_id: row.userId,
      notification: {
        id: row.id,
        type: row.type,
        title: row.title,
        body: row.body ?? null,
        link: row.link ?? null,
        read_at: null,
        created_at: new Date().toISOString(),
      },
    });
  } catch (e) { console.warn('[notify] realtime push failed', e); }

  // D334/D335 built the /push/* routes and the RFC 8291 sender but
  // never called either from here — a Codex review on that PR caught
  // that "enabling push produces the setup test" (/push/test) "while
  // every subsequent real notification is lost as soon as the
  // browser has no active WebSocket." Fanned out alongside the
  // realtime broadcast above (same quiet-hours skip, same
  // best-effort swallow) rather than as its own channel in
  // `notification_prefs` — a device either has push subscriptions or
  // it doesn't, and the in-app row this block already gates on is
  // the signal a push notification mirrors.
  try {
    const subs: any = await env.DB.prepare(
      `SELECT id, endpoint, p256dh, auth FROM push_subscriptions WHERE user_id = ?`,
    ).bind(row.userId).all();
    const rows = (subs?.results || []) as Array<{ id: number; endpoint: string; p256dh: string; auth: string }>;
    if (rows.length) {
      // Codex review: this looped sequentially with no timeout —
      // notify() is itself awaited by the business request handler
      // that triggered it, so one slow push service multiplied by
      // up to 20 subscriptions (the /push/subscribe cap) made that
      // handler's latency cumulative, with no bound at all if a
      // provider simply never responds. Threading a Worker
      // ExecutionContext through notify() to truly background this
      // past the response would touch every one of its call sites —
      // out of scope for this fix — so instead each send races a
      // fixed timeout (`sendWebPushBounded`, shared with /push/test's
      // own fan-out) and all rows run concurrently rather than
      // one-at-a-time: the wait is bounded by the timeout, not by
      // (timeout × subscription count).
      const { sendWebPushBounded } = await import('./webpush');
      await Promise.all(rows.map(async (sub) => {
        try {
          const result = await sendWebPushBounded(env, sub, {
            title: row.title,
            body: row.body ?? '',
            link: row.link ?? '/inbox',
            type: row.type,
          });
          if (!result.ok && result.gone) {
            await env.DB.prepare(`DELETE FROM push_subscriptions WHERE id = ?`).bind(sub.id).run();
          }
        } catch (e) { console.warn('[notify] web push send failed', e); }
      }));
    }
  } catch (e) { console.warn('[notify] web push fan-out failed', e); }
}

/**
 * Best-effort fan-out. Returns the inbox row id on success, null otherwise.
 * Caller MUST not await this in a way that affects user-facing latency on
 * failure — wrap with try/catch at the call site as a defense-in-depth.
 */
export async function notify(env: Env, args: NotifyArgs): Promise<number | null> {
  try {
    if (!(await ensureInbox(env))) return null;
    const channels: NotifyChannel[] = (args.channels && args.channels.length > 0) ? args.channels : ['in_app'];
    const prefs = await loadPrefs(env, args.userId);

    // Task #14 — categorisation drives quiet-hours + digest routing (WHEN). Uncategorised calls are treated as
    // critical for timing, so a caller that never opted into the pipeline is not delayed. Which channels go out at
    // all (WHETHER) is D4615's `effectiveChannels`: the locked email types (D333) are always emailed, and an event
    // or category opt-out suppresses a channel — an uncategorised caller's own event opt-out still works.
    const isCritical = !args.category || CRITICAL_CATEGORIES.has(args.category);
    // D4615 — the member's settings are read first: the category switches decide WHETHER (with the event switches,
    // in `effectiveChannels`, the one rule Settings also reports), and quiet hours and the digest decide WHEN.
    // A settings read that fails leaves the category switches at their default (on) and quiet hours off, so a
    // lookup failure never silently drops a message; it never blocks the notify either.
    let quiet = false;
    let settings: Awaited<ReturnType<typeof getUserSettings>> | null = null;
    try {
      settings = await getUserSettings(env, args.userId);
      quiet = isInQuietHours(settings);
    } catch (e) { console.warn('[notify] settings lookup failed', e); }
    const parse = (s: unknown) => { try { const v = JSON.parse(String(s || '{}')); return v && typeof v === 'object' ? v : {}; } catch { return {}; } };
    const resolved = effectiveChannels({
      type: args.type, category: args.category ?? null, requested: channels, eventPrefs: prefs,
      categories: settings ? { email: parse(settings.notif_categories_email), inapp: parse(settings.notif_categories_inapp) } : null,
    }).channels as NotifyChannel[];
    if (resolved.length === 0) return null;
    const digest = settings?.digest_frequency || 'off';

    let rowId: number | null = null;
    if (resolved.includes('in_app')) {
      // Task #2 (IB) — also stamp category/severity/cta_url/template_key
      // so the Notification Center UI can filter + render CTA buttons
      // without re-parsing payload. Severity derives from isCritical
      // when caller didn't pass one explicitly (CRITICAL_CATEGORIES set).
      const severity = isCritical ? 'critical' : 'info';
      const ctaUrl = args.link ?? null;
      const templateKey = (args.payload as any)?.template_key ?? null;
      const insert: any = await env.DB.prepare(
        `INSERT INTO notifications_inbox
           (user_id, type, title, body, link, payload, channel,
            category, severity, cta_url, template_key)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(
        args.userId,
        args.type,
        args.title,
        args.body ?? null,
        args.link ?? null,
        args.payload ? JSON.stringify(args.payload) : null,
        resolved.join(','),
        args.category ?? null,
        severity,
        ctaUrl,
        templateKey,
      ).run();
      rowId = Number(insert?.meta?.last_row_id || 0) || null;

      // Realtime and web push (`pushInboxRow`). Skipped during quiet hours for
      // non-critical messages — the row is already in the inbox, so the bell
      // will surface it on next focus.
      if (!(quiet && !isCritical)) {
        await pushInboxRow(env, { id: rowId, userId: args.userId, type: args.type, title: args.title, body: args.body, link: args.link });
      }
    }

    // Email routing — the only channel that participates in digest
    // buffering for this slice (Slack is intentionally out of scope).
    if (resolved.includes('email')) {
      if (isCritical) {
        await dispatchEmail(env, args);
      } else if (digest === 'daily' || digest === 'weekly') {
        // D333: digest buffering applies whether or not the user is
        // currently inside quiet hours — the digest cron is what paces
        // delivery either way, so quiet hours doesn't need a second check
        // here. The one it used to do (below) was the actual defect.
        await enqueueOutbox(env, args, 'digest');
      } else if (quiet) {
        // D333: quiet hours used to silently drop this email outright when
        // the user's digest was off — `recordActivity('suppressed_quiet_hours')`
        // and nothing else, so an opted-out-of-digests user lost the email
        // entirely rather than just having it wait. Codex review caught
        // the first fix here: sending it immediately contradicted
        // SettingsPage.jsx's own "Push and non-critical email are paused
        // during this window" — correct, this card is the UI's promise
        // about this exact behaviour, and quiet hours is supposed to pause
        // it, not skip pausing because a different setting is off. So
        // instead it buffers the same way a digest-on quiet-hours email
        // does (`enqueueOutbox(..., 'quiet_hours')`), which the existing
        // digest cadence flush (`flushPendingDigests`, defaulting to daily
        // when digest is 'off') already drains at the user's next 09:00
        // local slot, or once the window ends if it covers 09:00 (D11236). Paused and later delivered, never vanished — which
        // is the actual promise, not "delivered the instant quiet hours
        // technically allow a digest-less user through."
        await enqueueOutbox(env, args, 'quiet_hours');
      } else {
        await dispatchEmail(env, args);
      }
    }

    // Task #1 (Slack, 2026-05-10) — load the per-user incoming-webhook
    // URL from the integrations table (legacy global env.SLACK_WEBHOOK_URL
    // fallback removed — broadcasting every user's notifications to one
    // shared channel was a privacy footgun). The opt-outs are already
    // applied above by `effectiveChannels` (D4615), so this block only needs
    // to honour quiet-hours and dispatch.
    if (resolved.includes('slack')) {
      const skipSlack = quiet && !isCritical;
      if (!skipSlack) {
        try {
          const { loadSlackWebhookForUser } = await import('../integrations/providers/slack');
          const hook = await loadSlackWebhookForUser(env, args.userId);
          if (hook?.url) {
            const appUrl = (env as { APP_URL?: string }).APP_URL || '';
            await postSlackBlocks(hook.url, buildSlackBlocks(args, appUrl));
          }
        } catch (e) { console.warn('[notify] slack lookup failed', e); }
      }
    }

    return rowId;
  } catch (e) {
    console.error('[notify] failed', { type: args.type, userId: args.userId, e });
    return null;
  }
}

async function dispatchEmail(env: Env, args: NotifyArgs): Promise<void> {
  try {
    const u: any = await env.DB.prepare(`SELECT email FROM users WHERE id = ?`).bind(args.userId).first();
    if (!u?.email) return;
    const said = args.body || args.title;
    const url = args.link ? absoluteLink(args.link, emailRoot(env)) : null;
    // A body that already holds the URL is not given it twice.
    const text = url && !said.includes(url) ? `${said}\n\n${url}` : said;
    await sendEmail(env, u.email, `[Axal] ${args.title}`, text, url ? plainHtml(text) : undefined);
  } catch (e) { console.warn('[notify] email lookup failed', e); }
}

// ---------------------------------------------------------------------------
// Task #14 — digest cron flush.
// ---------------------------------------------------------------------------

interface OutboxRow {
  id: number;
  user_id: number;
  type: string;
  title: string;
  body: string | null;
  link: string | null;
  category: string | null;
  reason: string;
  created_at: string;
}

function renderDigestEmail(rows: OutboxRow[], cadence: 'daily' | 'weekly', root: string): { subject: string; body: string } {
  const subject = `[Axal] Your ${cadence} digest — ${rows.length} update${rows.length === 1 ? '' : 's'}`;
  const lines: string[] = [];
  lines.push(`You have ${rows.length} update${rows.length === 1 ? '' : 's'} from the last ${cadence === 'daily' ? '24 hours' : 'week'}.`);
  lines.push('');
  for (const r of rows) {
    lines.push(`• ${r.title}`);
    if (r.body) lines.push(`  ${r.body.replace(/\s+/g, ' ').slice(0, 240)}`);
    if (r.link) lines.push(`  ${absoluteLink(r.link, root)}`);
    lines.push('');
  }
  lines.push('— Axal StudioOS');
  return { subject, body: lines.join('\n') };
}

/**
 * Task #8 (Slack digest, 2026-05-10) — Block Kit renderer for the
 * post-quiet-hours digest. Mirrors the email digest content (one bullet
 * per buffered item) but compressed into Slack's section-block limits:
 *  - mrkdwn `text` field is hard-capped at 3000 chars by Slack; we cap
 *    at 20 visible items and tail with a "...and N more" line so very
 *    chatty days don't break Slack delivery.
 *  - Each item links to either the original `link` (absolute URL or
 *    in-app path resolved against APP_URL) when present, otherwise the
 *    in-app inbox at `/inbox`.
 *  - Always renders an "Open inbox" action button as the primary CTA so
 *    the user has one click back to the catch-up surface.
 *  - Always returns a `text:` fallback for screen readers / push
 *    previews (Slack rejects payloads with neither `text` nor `blocks`).
 */
function renderDigestSlackBlocks(
  rows: OutboxRow[],
  cadence: 'daily' | 'weekly',
  appUrl: string,
): Record<string, unknown> {
  const root = stripTrailingSlashes(appUrl);
  const inboxUrl = `${root}/inbox`;
  const escape = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const resolveLink = (raw: string | null): string => {
    return raw ? absoluteLink(raw, root) : inboxUrl;
  };

  const MAX_ITEMS = 20;
  const visible = rows.slice(0, MAX_ITEMS);
  const overflow = rows.length - visible.length;

  const bullets = visible.map((r) => {
    const title = escape(r.title || '(untitled update)');
    const url = resolveLink(r.link);
    const sub = r.body ? `\n      _${escape(r.body.replace(/\s+/g, ' ').slice(0, 180))}_` : '';
    return `• <${url}|${title}>${sub}`;
  });
  if (overflow > 0) {
    bullets.push(`_…and ${overflow} more — <${inboxUrl}|view all in your inbox>_`);
  }
  // 3000-char Slack section limit. If we overflow even after the cap,
  // truncate the joined string and re-anchor the inbox link.
  let bulletText = bullets.join('\n');
  if (bulletText.length > 2900) {
    bulletText = bulletText.slice(0, 2800).replace(/\n[^\n]*$/, '');
    bulletText += `\n_Truncated — <${inboxUrl}|view all in your inbox>_`;
  }

  const headerText = `:envelope_with_arrow: Your ${cadence} Axal digest`;
  const introText = `*${rows.length} update${rows.length === 1 ? '' : 's'}* buffered during your quiet hours over the last ${cadence === 'daily' ? '24 hours' : 'week'}.`;
  const blocks: Array<Record<string, unknown>> = [
    { type: 'header', text: { type: 'plain_text', text: headerText, emoji: true } },
    { type: 'section', text: { type: 'mrkdwn', text: introText } },
    { type: 'section', text: { type: 'mrkdwn', text: bulletText } },
    {
      type: 'actions',
      elements: [{
        type: 'button',
        text: { type: 'plain_text', text: 'Open inbox', emoji: true },
        url: inboxUrl,
        style: 'primary',
      }],
    },
    {
      type: 'context',
      elements: [{ type: 'mrkdwn', text: `Axal StudioOS · _Manage in <${root}/account/notifications|Notification settings>_` }],
    },
  ];
  return {
    text: `Your ${cadence} Axal digest — ${rows.length} update${rows.length === 1 ? '' : 's'}`,
    blocks,
  };
}

/**
 * #11274: how many rows the weekly HTML draws as cards. Any more are counted
 * under them with the inbox's link; the plain-text part lists every row.
 */
const WEEKLY_CARDS = 20;

/** The most digests one tick sends. A slot stays open all day, so the rest go out on the next ticks. */
const DIGESTS_PER_TICK = 100;
/** Sends that fail in a row before a tick gives up: the mailer is down, not one address. */
const DIGEST_FAILURES_PER_TICK = 5;
/** How many waiting members one read of the scan takes. */
const DIGEST_SCAN_PAGE = 500;

interface DigestUser {
  user_id: number; tz: string; cadence: 'daily' | 'weekly'; slot: string;
  quiet_hours_start: string | null; quiet_hours_end: string | null; quiet_hours_tz: string | null;
}

/** Every member with rows that were waiting when their open slot opened, by user id. */
async function dueDigests(env: Env, now: Date): Promise<DigestUser[]> {
  const due: DigestUser[] = [];
  for (let after = 0; ;) {
    const res = await env.DB.prepare(
      // A member with no settings row has the defaults `notify()` buffered by, a weekly digest. One whose digest is
      // off is still flushed daily: a row held by quiet hours, or buffered before they turned it off.
      `SELECT o.user_id AS user_id, MIN(o.created_at) AS oldest, s.timezone AS timezone,
              CASE WHEN s.user_id IS NULL THEN 'weekly' ELSE s.digest_frequency END AS digest,
              s.quiet_hours_start AS quiet_hours_start, s.quiet_hours_end AS quiet_hours_end, s.quiet_hours_tz AS quiet_hours_tz
         FROM notification_outbox o
         LEFT JOIN user_settings s ON s.user_id = o.user_id
        WHERE o.flushed_at IS NULL AND o.user_id > ?
        GROUP BY o.user_id
        ORDER BY o.user_id
        LIMIT ?`,
    ).bind(after, DIGEST_SCAN_PAGE).all<any>();
    const page = res?.results || [];
    for (const r of page) {
      const cadence = r.digest === 'weekly' ? 'weekly' : 'daily';
      const tz = digestTimeZone(r);
      const slot = openDigestSlot(tz, cadence, now);
      if (slot && waitedForSlot(tz, slot, String(r.oldest))) {
        due.push({
          user_id: Number(r.user_id), tz, cadence, slot,
          quiet_hours_start: r.quiet_hours_start, quiet_hours_end: r.quiet_hours_end, quiet_hours_tz: r.quiet_hours_tz,
        });
      }
    }
    if (page.length < DIGEST_SCAN_PAGE) return due;
    after = Number(page[page.length - 1].user_id);
  }
}

/**
 * Sends each member one digest per slot: 09:00 on their own clock, every day or on Mondays (`digestSlot.ts`,
 * D11236). The every-minute cron in index.ts calls it with the tick's scheduled time. A slot stays open until
 * midnight, so a late tick sends it and a failed send is tried again on the next tick.
 *
 * Rows are claimed before the send: `flushed_digest_id` starts with the slot's date, and no second digest can be
 * claimed for a slot that holds one. So two ticks that overlap, or a send whose record was lost, never mail twice in
 * one slot; the second is tried again in the next one. `flushed_at` is set only once the email went.
 */
export async function flushPendingDigests(env: Env, now: Date = new Date()): Promise<{ scanned: number; sent: number; rows: number }> {
  if (!(await ensureInbox(env))) return { scanned: 0, sent: 0, rows: 0 };
  let users: DigestUser[];
  try { users = await dueDigests(env, now); } catch (e) {
    console.warn('[notify] flushPendingDigests scan failed', e);
    return { scanned: 0, sent: 0, rows: 0 };
  }

  let sent = 0, totalRows = 0, failedInARow = 0;
  // Each tick starts one member further on, so members whose send keeps failing never hold back the rest.
  const first = Math.floor(now.getTime() / 60_000) % (users.length || 1);
  for (const u of [...users.slice(first), ...users.slice(0, first)]) {
    if (sent >= DIGESTS_PER_TICK || failedInARow >= DIGEST_FAILURES_PER_TICK) break;
    const { cadence } = u;
    const digestId = `${u.slot}/${crypto.randomUUID()}`;
    let rows: OutboxRow[] = [];
    let userEmail: string | null = null;
    try {
      const r: any = await env.DB.prepare(`SELECT email FROM users WHERE id = ?`).bind(u.user_id).first();
      userEmail = r?.email || null;
      // No address, or one that bounced or complained: no later send can work, so the rows are settled, not kept.
      const undeliverable = !userEmail ? 'no_email' : await isSuppressed(env, userEmail, 'transactional') ? 'suppressed' : null;
      if (undeliverable) {
        await env.DB.prepare(
          'UPDATE notification_outbox SET flushed_at = CURRENT_TIMESTAMP, flushed_digest_id = ? WHERE user_id = ? AND flushed_at IS NULL',
        ).bind(undeliverable, u.user_id).run();
        continue;
      }
      // P2 (Codex, D333): a row held by quiet hours waits for the window to end, and a window such as 22:00–10:00 is
      // still on at 09:00. A `digest` row goes at the slot regardless.
      const quiet = isInQuietHours(u, now) ? 1 : 0;
      const claim = await env.DB.prepare(
        `UPDATE notification_outbox SET flushed_digest_id = ?
          WHERE id IN (SELECT id FROM notification_outbox
                        WHERE user_id = ? AND flushed_at IS NULL AND (? = 0 OR reason <> 'quiet_hours')
                        ORDER BY id LIMIT 100)
            AND NOT EXISTS (SELECT 1 FROM notification_outbox d
                             WHERE d.user_id = ? AND d.flushed_digest_id > ? AND d.flushed_digest_id < ?)`,
      ).bind(digestId, u.user_id, quiet, u.user_id, `${u.slot}/`, `${u.slot}0`).run();
      if (!claim.meta.changes) continue;
      const r2 = await env.DB.prepare(
        `SELECT id, user_id, type, title, body, link, category, reason, created_at
           FROM notification_outbox WHERE user_id = ? AND flushed_digest_id = ? ORDER BY id`,
      ).bind(u.user_id, digestId).all<OutboxRow>();
      rows = r2.results || [];
    } catch (e) { console.warn('[notify] digest claim failed', e); continue; }
    if (!userEmail || rows.length === 0) continue;

    // D333: the WEEKLY digest email renders through the Emails canvas's M4
    // (`renderWeeklyDigest`) instead of the plain-text bullet list this used
    // to build by hand. Codex review on this PR caught that the first cut
    // used it unconditionally: the canvas template hardcodes "WEEK OF" and
    // "Three things from your week", so a daily-cadence user got an HTML
    // body describing a week while the subject and plain-text alternative
    // correctly said "daily". `canvasTransactional.ts` has no daily
    // variant (the design canvas only specifies a weekly one), so a daily
    // digest keeps its plain rendering (`plainHtml`, #11274: the same lines,
    // with their links) rather than this guessing at daily-specific canvas
    // copy nobody designed. `renderDigestEmail` still backs the plain-text
    // part for both cadences + the Slack digest below, neither of which
    // the canvas covers.
    const root = emailRoot(env);
    const { subject, body } = renderDigestEmail(rows, cadence, root);
    const html = cadence === 'weekly' ? renderWeeklyDigest({
      to: userEmail,
      // P2 (Codex, D333): must format in the recipient's own tz, or a user
      // east of UTC whose local Monday 09:00 is still Sunday UTC sees
      // yesterday's date in the "WEEK OF" label — the cadence check above
      // already uses u.tz; this formatter has to match it.
      weekLabel: new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', timeZone: u.tz }).format(now),
      cards: rows.slice(0, WEEKLY_CARDS).map((r) => ({
        kicker: (r.category || r.type || 'update').toUpperCase(),
        title: r.title,
        body: r.body ? r.body.replace(/\s+/g, ' ').slice(0, 180) : '',
        link: r.link ? absoluteLink(r.link, root) : undefined,
      })),
      total: rows.length,
      dashboardUrl: `${root}/inbox`,
      unsubscribeUrl: `${root}/account/notifications`,
    }).html : plainHtml(body);
    const ok = await sendEmail(env, userEmail, subject, body, html);
    try {
      await env.DB.prepare(
        ok
          ? 'UPDATE notification_outbox SET flushed_at = CURRENT_TIMESTAMP WHERE user_id = ? AND flushed_digest_id = ?'
          // Not sent: give the rows back, and the next tick tries again.
          : 'UPDATE notification_outbox SET flushed_digest_id = NULL WHERE user_id = ? AND flushed_digest_id = ?',
      ).bind(u.user_id, digestId).run();
    } catch (e) { console.warn('[notify] digest outcome not recorded', e); }
    if (!ok) {
      console.warn('[notify] digest email failed; the next tick tries again', { user_id: u.user_id });
      failedInARow += 1;
      continue;
    }
    failedInARow = 0;
    sent += 1;
    totalRows += rows.length;

    // Task #8 (Slack digest, 2026-05-10) — best-effort fan-out to the
    // user's connected Slack webhook AFTER the email succeeds + rows
    // are marked flushed. Slack delivery is intentionally NOT a gating
    // condition for flushing: email is the primary digest channel
    // (every digest user has an email); a transient Slack 5xx must not
    // re-send tomorrow's email. Users without a connected Slack
    // integration are a no-op (loadSlackWebhookForUser returns null).
    try {
      const { loadSlackWebhookForUser } = await import('../integrations/providers/slack');
      const hook = await loadSlackWebhookForUser(env, u.user_id);
      if (hook?.url) {
        const appUrl = (env as { APP_URL?: string }).APP_URL || '';
        await postSlackBlocks(hook.url, renderDigestSlackBlocks(rows, cadence, appUrl));
      }
    } catch (e) { console.warn('[notify] slack digest dispatch failed', e); }
  }
  return { scanned: users.length, sent, rows: totalRows };
}
