/**
 * D10217 (#10217): the Mail link's read log is deleted after 90 days, by the
 * owner's answer of 2026-12-23. A row holds an audience key and a count, never
 * an address.
 *
 * `mail_link_events` is NOT purged, by the same answer: its digest is the only
 * thing that stops a redelivered unsubscribe, bounce or complaint from being
 * applied again, and Mail's events carry no age limit (services/mailLinkEvents.ts).
 *
 * The cutoff comes from the caller's clock. Every row is written with
 * `datetime('now')`, so the bound stamp has the column's own format and the
 * comparison can use idx_mail_link_reads_created_at. At most MAX_BATCHES
 * batches run in one pass; what is left waits for the next day and the result
 * says `capped`.
 */
import type { Env } from '../types';
import { sqlStamp } from '../util/cronSchedule';

export const MAIL_LINK_READS_RETENTION_DAYS = 90;
export const MAIL_LINK_READS_BATCH_ROWS = 500;
export const MAIL_LINK_READS_MAX_BATCHES = 40;

export async function purgeMailLinkReads(
  env: Env,
  now: Date,
  opts?: { batchRows?: number; maxBatches?: number },
): Promise<{ deleted: number; capped: boolean }> {
  const batchRows = opts?.batchRows ?? MAIL_LINK_READS_BATCH_ROWS;
  const maxBatches = opts?.maxBatches ?? MAIL_LINK_READS_MAX_BATCHES;
  const cutoff = sqlStamp(now.getTime() - MAIL_LINK_READS_RETENTION_DAYS * 86_400_000);
  let deleted = 0;
  for (let batch = 0; batch < maxBatches; batch += 1) {
    const r = await env.DB.prepare(
      `DELETE FROM mail_link_reads WHERE id IN (
         SELECT id FROM mail_link_reads WHERE created_at < ? ORDER BY created_at LIMIT ?)`,
    ).bind(cutoff, batchRows).run();
    const changes = Number(r?.meta?.changes ?? 0);
    deleted += changes;
    if (changes < batchRows) return { deleted, capped: false };
  }
  const left = await env.DB.prepare('SELECT 1 AS x FROM mail_link_reads WHERE created_at < ? LIMIT 1').bind(cutoff).first();
  return { deleted, capped: !!left };
}
