/**
 * D5979 (#5979): deduplicate section incidents and deliver fenced updates to their verified Slack thread.
 * D5987 (#5987): no observation recovers an episode; `sectionIncidentRecovery.ts` alone does, after a
 * later deploy and fresh healthy evidence. An occurrence after recovery reopens the same row.
 * D10447 (#10447): one episode per operation while one exists, so one thread and one issue across days.
 * D5679-p3 (#5679): events may arrive out of order. Only an occurrence opens an episode, and the version kept is
 * the one observed last, not the one written last. An occurrence observed before the healthy evidence of a recovery is counted and does not
 * reopen the episode.
 */
import type { Env } from '../types';
import { branchOf } from '../util/branch';
import { sendVerifiedSection } from './sectionSlackPreview';

type Observation = {
  episodeId: string;
  eventId: string;
  fingerprint: string;
  section: string;
  impactedSections?: string[];
  /** When it was observed, epoch ms. Defaults to the time of the write. */
  at?: number;
} & ({ kind: 'occurrence' | 'recovery' } | { kind: 'version'; version: string });

type Episode = {
  episode_id: string;
  section_slug: string;
  impacted_sections: string;
  occurrence_total: number;
  checkpoint: number;
  version: string | null;
  posted_version: string | null;
  is_open: number;
  recovered: number;
  recovery_posted: number;
  recovered_version: string | null;
  attempts: number;
  channel_id: string | null;
  message_ts: string | null;
};

const sectionPattern = /^axalvc-(superadmin|admin|founder|investor|partner|advisor|explorer|all)-[a-z0-9]+(?:-[a-z0-9]+)*$/;
const identifier = /^[a-zA-Z0-9_.:-]{1,160}$/;
const validSection = (section: string) => section.length <= 80 && sectionPattern.test(section);
const maxAttempts = 5;
const retryBase = 15 * 60 * 1000;

/** The request only registers a background write. Storage errors stay in that task. */
export function enqueueSectionIncident(
  env: Env,
  context: Pick<ExecutionContext, 'waitUntil'>,
  event: Observation,
): void {
  try {
    context.waitUntil(storeObservation(env, event).catch(reportEnqueueFailure));
  } catch {
    reportEnqueueFailure();
  }
}

function reportEnqueueFailure() {
  console.warn('[section-incident-outbox] enqueue failed', { count: 1 });
}

/**
 * D10447: an operation (fingerprint and section) has one episode for as long as one exists, open or
 * recovered, whatever episode id the producer sends (its id carries the UTC day). Binds: fingerprint, section.
 */
const EPISODE_OF = `(SELECT e.episode_id FROM section_incident_outbox e WHERE e.fingerprint = ? AND e.section_slug = ?
  ORDER BY e.is_open DESC, e.recovered_ms DESC, e.episode_id LIMIT 1)`;

async function storeObservation(env: Env, event: Observation) {
  if (![event.episodeId, event.eventId, event.fingerprint].every(value => identifier.test(value))
      || !validSection(event.section)
      || (event.kind === 'version' && !identifier.test(event.version))) return;
  const at = Number.isSafeInteger(event.at) && event.at! >= 0 ? event.at! : Date.now();
  const occurrence = Number(event.kind === 'occurrence');
  const impacted = [...new Set(event.impactedSections ?? [])]
    .filter(section => section !== event.section && validSection(section)).slice(0, 12);
  const operation = [event.fingerprint, event.section] as const;
  const version = event.kind === 'version' ? event.version : null;
  await env.DB.batch([
    // D10447: the check for an existing episode and the insert are one statement, so two first
    // occurrences arriving together leave one row. Every statement below resolves the episode again.
    env.DB.prepare(`INSERT INTO section_incident_outbox (episode_id, fingerprint, section_slug, impacted_sections, opened_ms)
      SELECT ?, ?, ?, ?, ?
      WHERE ? = 1 AND NOT EXISTS (SELECT 1 FROM section_incident_outbox WHERE fingerprint = ? AND section_slug = ?)
      ON CONFLICT (episode_id) DO NOTHING`)
      .bind(event.episodeId, ...operation, JSON.stringify(impacted), at, occurrence, ...operation),
    // A 'recovery' observation is recorded and nothing more (D5987). An occurrence on a recovered
    // row, observed since its healthy evidence, reopens it (`recovery_check` keeps the
    // evidence the recovery was granted on, D5987): any recovery reply not yet sent is dropped, since it is no longer true.
    env.DB.prepare(`UPDATE section_incident_outbox
      SET version = CASE WHEN ? IS NOT NULL AND ? >= COALESCE(version_ms, 0) THEN ? ELSE version END,
          version_ms = CASE WHEN ? IS NOT NULL THEN MAX(COALESCE(version_ms, 0), ?) ELSE version_ms END,
          impacted_sections = CASE WHEN ? = '[]' THEN impacted_sections ELSE ? END,
          last_seen_ms = CASE WHEN ? = 1 THEN MAX(COALESCE(last_seen_ms, 0), ?) ELSE last_seen_ms END,
          opened_ms = CASE WHEN ? = 1 AND is_open = 0 AND ? >= COALESCE(json_extract(recovery_check, '$.evidenceMs'), recovered_ms, 0) THEN ? ELSE opened_ms END,
          recovery_posted = CASE WHEN ? = 1 AND is_open = 0 AND ? >= COALESCE(json_extract(recovery_check, '$.evidenceMs'), recovered_ms, 0) THEN recovered ELSE recovery_posted END,
          is_open = CASE WHEN ? = 1 AND ? >= COALESCE(json_extract(recovery_check, '$.evidenceMs'), recovered_ms, 0) THEN 1 ELSE is_open END
      WHERE episode_id = ${EPISODE_OF}
        AND NOT EXISTS (SELECT 1 FROM section_incident_observations o
          WHERE o.episode_id = section_incident_outbox.episode_id AND o.event_id = ?)`)
      .bind(version, at, version, version, at,
        JSON.stringify(impacted), JSON.stringify(impacted), occurrence, at, occurrence, at, at, occurrence, at, occurrence, at,
        ...operation, event.eventId),
    env.DB.prepare(`INSERT INTO section_incident_observations (episode_id, event_id, kind)
      SELECT episode_id, ?, ? FROM section_incident_outbox WHERE episode_id = ${EPISODE_OF}
      ON CONFLICT DO NOTHING`)
      .bind(event.eventId, event.kind, ...operation),
    env.DB.prepare(`UPDATE section_incident_outbox SET occurrence_total =
      (SELECT COUNT(*) FROM section_incident_observations o
        WHERE o.episode_id = section_incident_outbox.episode_id AND o.kind = 'occurrence')
      WHERE episode_id = ${EPISODE_OF}`)
      .bind(...operation),
    env.DB.prepare(`UPDATE section_incident_outbox SET state = 'pending'
      WHERE episode_id = ${EPISODE_OF} AND state = 'delivered' AND (channel_id IS NULL OR checkpoint < occurrence_total
          OR posted_version IS NOT version OR recovered > recovery_posted)`).bind(...operation),
  ]);
}

function nextMessage(episode: Episode) {
  if (!episode.channel_id || !episode.message_ts) {
    const impacted = JSON.parse(episode.impacted_sections) as string[];
    const other = impacted.length ? ` Impacted sections: ${impacted.join(', ')}.` : '';
    return { text: `Incident opened. Recorded occurrences: ${episode.occurrence_total}.${other}`, checkpoint: episode.occurrence_total };
  }
  if (episode.checkpoint < episode.occurrence_total) {
    if (!episode.is_open) return { text: `Earlier occurrence reported after the recovery. Recorded occurrences: ${episode.occurrence_total}.`, checkpoint: episode.occurrence_total };
    return { text: `Incident recurred. Recorded occurrences: ${episode.occurrence_total}.`, checkpoint: episode.occurrence_total };
  }
  if (episode.version !== episode.posted_version) return { text: `Version: ${episode.version}.`, version: episode.version };
  // D5987: one reply per recovery generation, naming the deployed version it was granted on.
  return { text: `Incident recovered. Deployed version: ${episode.recovered_version ?? 'not recorded'}.`, recovery: episode.recovered };
}

export async function drainSectionIncidents(env: Env, now = new Date()) {
  if (branchOf(env) || !env.SLACK_BOT_TOKEN || !env.AXAL_SECTION_SLACK_TEAM_ID || !env.AXAL_SECTION_SLACK_CHANNELS) {
    return 'unconfigured' as const;
  }
  const instant = now.getTime();
  await env.DB.prepare(`UPDATE section_incident_outbox
    SET state = 'uncertain', last_reason = 'lease_expired', lease_until = NULL, claim_token = NULL
    WHERE state = 'sending' AND lease_until <= ?`).bind(instant).run();
  const due = await env.DB.prepare(`SELECT episode_id FROM section_incident_outbox
    WHERE state = 'pending' AND next_at <= ?
      AND NOT EXISTS (SELECT 1 FROM section_incident_outbox WHERE last_reason = 'rate_limited' AND next_at > ?)
    ORDER BY next_at, episode_id LIMIT 4`).bind(instant, instant).all<{ episode_id: string }>();
  for (const { episode_id } of due.results) {
    const token = crypto.randomUUID();
    // D10447: the cooldown is asked again here, in the claim itself. Another drain may have recorded one
    // since this drain read its due list; the row then stays pending with its attempts unchanged.
    const episode = await env.DB.prepare(`UPDATE section_incident_outbox
      SET state = 'sending', attempts = attempts + 1, claim_token = ?, lease_until = ?
      WHERE episode_id = ? AND state = 'pending' AND next_at <= ?
        AND NOT EXISTS (SELECT 1 FROM section_incident_outbox WHERE last_reason = 'rate_limited' AND next_at > ?)
      RETURNING episode_id, section_slug, impacted_sections, occurrence_total, checkpoint, version, posted_version,
        is_open, recovered, recovery_posted, recovered_version, attempts, channel_id, message_ts`)
      .bind(token, instant + 10 * 60 * 1000, episode_id, instant, instant).first<Episode>();
    if (!episode) continue;
    const message = nextMessage(episode);
    const thread = episode.channel_id && episode.message_ts ? { channel: episode.channel_id, ts: episode.message_ts } : undefined;
    const outcome = await sendVerifiedSection(env, episode.section_slug, message.text, thread);
    if (outcome.ok) {
      await env.DB.batch([
        env.DB.prepare(`UPDATE section_incident_outbox SET checkpoint = ?, posted_version = ?, recovery_posted = MAX(recovery_posted, ?),
          channel_id = COALESCE(channel_id, ?), message_ts = COALESCE(message_ts, ?),
          attempts = 0, next_at = 0, last_reason = NULL WHERE episode_id = ? AND claim_token = ?`)
          .bind(message.checkpoint ?? episode.checkpoint, message.version ?? episode.posted_version,
            message.recovery ?? episode.recovery_posted, outcome.channel, outcome.ts, episode_id, token),
        env.DB.prepare(`UPDATE section_incident_outbox SET state = CASE WHEN (channel_id IS NULL OR checkpoint < occurrence_total
          OR posted_version IS NOT version OR recovered > recovery_posted) THEN 'pending' ELSE 'delivered' END,
          claim_token = NULL, lease_until = NULL WHERE episode_id = ? AND claim_token = ?`).bind(episode_id, token),
      ]);
      continue;
    }
    const state = outcome.reason === 'receipt_unconfirmed' ? 'uncertain' : episode.attempts >= maxAttempts ? 'exhausted' : 'pending';
    const next = instant + Math.max(retryBase * 2 ** (episode.attempts - 1), (outcome.retry_after_seconds ?? 0) * 1000);
    await env.DB.prepare(`UPDATE section_incident_outbox SET state = ?, next_at = ?, last_reason = ?,
      claim_token = NULL, lease_until = NULL WHERE episode_id = ? AND claim_token = ?`)
      .bind(state, next, outcome.reason, episode_id, token).run();
    if (outcome.reason === 'rate_limited') break;
  }
  return 'checked' as const;
}
