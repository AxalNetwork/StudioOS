/**
 * D5982 (#5982): count-only section outcomes as bounded counters, posted as one counts-only
 * digest per section per window.
 *
 *   · `recordSectionIncidentCount` takes a D5980 `count_only` decision and adds it to the counter
 *     keyed (section slug, operation code, window). No per-event row, no Slack call. The operation
 *     code is `<source>.<outcome>` from the rules' fixed vocabulary; any other field the caller
 *     holds is never read, so a restricted or raw payload cannot reach storage or a message.
 *   · `drainSectionDigests` is the scheduled pass. A closed window with at least one count gets one
 *     digest row (its primary key is the section and the window), sent through the same verified
 *     sender as incidents, with fixed labels and numbers only. An empty window has no row and
 *     posts nothing.
 *   · Incident threads go first. The pass sends nothing while any incident-outbox message is due or
 *     the outbox is backing off a rate limit, and a digest's own retries and rate limits live in
 *     `section_incident_digests`, which the outbox never reads.
 *   · With the section bindings unset, or on a branch Worker, nothing is counted and nothing is sent.
 *
 * The window, the caps and the retry rules below are PROPOSED for owner review (D5982); #5679 does
 * not fix them.
 */
import type { Env } from '../types';
import { branchOf } from '../util/branch';
import type { SectionIncidentDecision } from './sectionIncidentRules';
import { sendVerifiedSection } from './sectionSlackPreview';

/** Proposed: one digest window is one UTC hour. */
export const DIGEST_WINDOW_MS = 60 * 60 * 1000;
/** Proposed: a window is digested only once it has been closed this long, so late writes land first. */
export const DIGEST_GRACE_MS = 5 * 60 * 1000;
/** Proposed: a counter saturates here; the digest then reads "at least". */
export const DIGEST_COUNT_CAP = 100_000;
/** Proposed: at most this many digests are sent in one scheduled pass. */
export const DIGESTS_PER_PASS = 3;
/** Proposed: counters and finished digests older than this are deleted. Older windows are never digested. */
export const DIGEST_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_ATTEMPTS = 5;
const RETRY_BASE_MS = 15 * 60 * 1000;
const LEASE_MS = 10 * 60 * 1000;

const SLUG = /^axalvc-(superadmin|admin|founder|investor|partner|advisor|explorer|all)-([a-z0-9]+(?:-[a-z0-9]+)*)$/;
/** D5680: security sections are restricted and never reach a generic digest. */
const RESTRICTED = new Set(['axalvc-superadmin-security']);
const SOURCES = { server_operation: 'server operation', verified_profile: 'verified profile', subsystem: 'subsystem' } as const;
const OUTCOMES = { ok: 'unmapped ok', expected_4xx: 'expected 4xx', failure: 'unconfirmed failure' } as const;
type Source = keyof typeof SOURCES;
type Outcome = keyof typeof OUTCOMES;

export type DigestCountResult = 'counted' | 'off' | 'skipped' | 'failed';
export type DigestPassResult = 'unconfigured' | 'deferred' | 'checked';

function configured(env: Env): boolean {
  try {
    if (branchOf(env)) return false;
  } catch {
    return false;
  }
  return Boolean(env.DB && env.SLACK_BOT_TOKEN && env.AXAL_SECTION_SLACK_TEAM_ID && env.AXAL_SECTION_SLACK_CHANNELS);
}

export const windowStart = (instant: number) => Math.floor(instant / DIGEST_WINDOW_MS) * DIGEST_WINDOW_MS;

/** The counter key, or null for anything outside the fixed vocabulary or a restricted section. */
export function digestKey(decision: SectionIncidentDecision | null | undefined): { section: string; operation: string; n: number } | null {
  if (!decision || decision.action !== 'count_only') return null;
  const { slug, source, outcome, occurrences } = decision.event ?? ({} as any);
  if (typeof slug !== 'string' || slug.length > 80 || !SLUG.test(slug) || RESTRICTED.has(slug)) return null;
  if (!Object.hasOwn(SOURCES, source) || !Object.hasOwn(OUTCOMES, outcome)) return null;
  const n = Number.isSafeInteger(occurrences) && occurrences > 0 ? Math.min(occurrences, DIGEST_COUNT_CAP) : 0;
  return n ? { section: slug, operation: `${source}.${outcome}`, n } : null;
}

/** Add one count-only decision to its window's counter. Never throws; storage errors are logged once with a fixed line. */
export async function countSectionIncident(env: Env, decision: SectionIncidentDecision, now: Date = new Date()): Promise<DigestCountResult> {
  if (!configured(env)) return 'off';
  const key = digestKey(decision);
  if (!key) return 'skipped';
  try {
    await env.DB.prepare(`INSERT INTO section_incident_counters (section_slug, operation, window_start, count)
      VALUES (?, ?, ?, ?)
      ON CONFLICT (section_slug, operation, window_start) DO UPDATE SET count = MIN(count + excluded.count, ?)`)
      .bind(key.section, key.operation, windowStart(now.getTime()), key.n, DIGEST_COUNT_CAP).run();
    return 'counted';
  } catch {
    console.warn('[section-incident-digest] count failed', { count: 1 });
    return 'failed';
  }
}

/** For a request path: registers the write with `waitUntil` so the response never waits on it. */
export function recordSectionIncidentCount(env: Env, context: Pick<ExecutionContext, 'waitUntil'>, decision: SectionIncidentDecision, now: Date = new Date()): void {
  try {
    context.waitUntil(countSectionIncident(env, decision, now));
  } catch {
    console.warn('[section-incident-digest] count failed', { count: 1 });
  }
}

const iso = (ms: number) => new Date(ms).toISOString().slice(0, 16).replace('T', ' ');

/** The digest text: fixed labels, the window and numbers. Nothing from an event is copied. */
export function digestText(section: string, start: number, rows: Array<{ operation: string; count: number }>): string {
  const [, audience, code] = SLUG.exec(section)!;
  const parts = rows
    .map(({ operation, count }) => {
      const [source, outcome] = operation.split('.') as [Source, Outcome];
      if (!Object.hasOwn(SOURCES, source) || !Object.hasOwn(OUTCOMES, outcome)) return null;
      const n = Math.min(Math.max(0, Math.trunc(count)), DIGEST_COUNT_CAP);
      return `${OUTCOMES[outcome]} (${SOURCES[source]}): ${n >= DIGEST_COUNT_CAP ? `at least ${DIGEST_COUNT_CAP}` : n}`;
    })
    .filter(Boolean);
  return `[axalvc][${audience}][${code}][digest] Counts only, ${iso(start)} to ${iso(start + DIGEST_WINDOW_MS)} UTC. ${parts.join('; ')}.`;
}

/** True while any incident-thread message is due or the outbox is honouring a rate limit. */
async function incidentsWaiting(env: Env, instant: number): Promise<boolean> {
  const row = await env.DB.prepare(`SELECT 1 AS waiting FROM section_incident_outbox
    WHERE (state = 'pending' AND next_at <= ?) OR (last_reason = 'rate_limited' AND next_at > ?) LIMIT 1`)
    .bind(instant, instant).first<{ waiting: number }>();
  return Boolean(row);
}

/** The scheduled pass. Run after `drainSectionIncidents`. */
export async function drainSectionDigests(env: Env, now: Date = new Date()): Promise<DigestPassResult> {
  if (!configured(env)) return 'unconfigured';
  const instant = now.getTime();
  const closedBefore = windowStart(instant - DIGEST_GRACE_MS);
  const oldest = instant - DIGEST_RETENTION_MS;
  await env.DB.batch([
    env.DB.prepare(`DELETE FROM section_incident_counters WHERE window_start < ?`).bind(oldest),
    env.DB.prepare(`DELETE FROM section_incident_digests WHERE window_start < ? AND state IN ('delivered', 'uncertain', 'exhausted')`).bind(oldest),
    env.DB.prepare(`UPDATE section_incident_digests SET state = 'uncertain', last_reason = 'lease_expired', lease_until = NULL, claim_token = NULL
      WHERE state = 'sending' AND lease_until <= ?`).bind(instant),
    // One row per section and closed window that has a count. Its key makes a second impossible.
    env.DB.prepare(`INSERT INTO section_incident_digests (section_slug, window_start)
      SELECT DISTINCT section_slug, window_start FROM section_incident_counters
      WHERE window_start < ? AND window_start >= ? AND count > 0
      ON CONFLICT (section_slug, window_start) DO NOTHING`).bind(closedBefore, oldest),
  ]);
  if (await incidentsWaiting(env, instant)) return 'deferred';
  const due = await env.DB.prepare(`SELECT section_slug, window_start FROM section_incident_digests
    WHERE state = 'pending' AND next_at <= ?
      AND NOT EXISTS (SELECT 1 FROM section_incident_digests WHERE last_reason = 'rate_limited' AND next_at > ?)
    ORDER BY window_start, section_slug LIMIT ?`).bind(instant, instant, DIGESTS_PER_PASS)
    .all<{ section_slug: string; window_start: number }>();
  for (const { section_slug: section, window_start: start } of due.results) {
    const token = crypto.randomUUID();
    const claimed = await env.DB.prepare(`UPDATE section_incident_digests
      SET state = 'sending', attempts = attempts + 1, claim_token = ?, lease_until = ?
      WHERE section_slug = ? AND window_start = ? AND state = 'pending' AND next_at <= ?
      RETURNING attempts`).bind(token, instant + LEASE_MS, section, start, instant).first<{ attempts: number }>();
    if (!claimed) continue;
    const counts = await env.DB.prepare(`SELECT operation, count FROM section_incident_counters
      WHERE section_slug = ? AND window_start = ? AND count > 0 ORDER BY operation`).bind(section, start)
      .all<{ operation: string; count: number }>();
    if (!counts.results.length || RESTRICTED.has(section) || !SLUG.test(section)) {
      await env.DB.prepare(`UPDATE section_incident_digests SET state = 'delivered', last_reason = 'nothing_to_send',
        claim_token = NULL, lease_until = NULL WHERE section_slug = ? AND window_start = ? AND claim_token = ?`)
        .bind(section, start, token).run();
      continue;
    }
    const outcome = await sendVerifiedSection(env, section, digestText(section, start, counts.results));
    if (outcome.ok) {
      await env.DB.prepare(`UPDATE section_incident_digests SET state = 'delivered', channel_id = ?, message_ts = ?,
        last_reason = NULL, claim_token = NULL, lease_until = NULL WHERE section_slug = ? AND window_start = ? AND claim_token = ?`)
        .bind(outcome.channel, outcome.ts, section, start, token).run();
      continue;
    }
    // The outbox's rules: an ambiguous post is never resent; definite failures back off and stop at five.
    const state = outcome.reason === 'receipt_unconfirmed' ? 'uncertain' : claimed.attempts >= MAX_ATTEMPTS ? 'exhausted' : 'pending';
    const next = instant + Math.max(RETRY_BASE_MS * 2 ** (claimed.attempts - 1), (outcome.retry_after_seconds ?? 0) * 1000);
    await env.DB.prepare(`UPDATE section_incident_digests SET state = ?, next_at = ?, last_reason = ?,
      claim_token = NULL, lease_until = NULL WHERE section_slug = ? AND window_start = ? AND claim_token = ?`)
      .bind(state, next, outcome.reason, section, start, token).run();
    if (outcome.reason === 'rate_limited') break;
  }
  return 'checked';
}
