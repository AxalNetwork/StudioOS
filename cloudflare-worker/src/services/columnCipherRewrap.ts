/**
 * D10506 (#10506) — the bounded, resumable re-wrap of the `integrations` credential columns onto the column cipher's
 * current key.
 *
 * A row is done when its stored value carries the current key id (`v1.<id>.`), so progress needs no table: each
 * run selects the rows that do not, in id order, after a cursor. Each row is decrypted under the key that wrote it
 * and encrypted under the current key with the same row binding (`integrations:<column>:<uid>`). It is written only
 * if the stored value is still the one read (compare and swap), so a concurrent save wins and a second run does
 * nothing. A row the keyring cannot read is counted and left as it is. Nothing here logs or returns a value, a key
 * or a row's content: the answer is counts and an id cursor.
 *
 * The order for the other encrypted columns is in documentation/architecture/decisions/D10506.md.
 */
import type { Env } from '../types';
import { currentPrefix, decryptColumn, encryptColumn } from './columnCipher';
import { INTEGRATION_CIPHER_COLUMNS } from '../integrations/secrets';

export const REWRAP_BATCH = 50;
export const REWRAP_MAX_BATCHES = 20;

export type RewrapColumn = `integrations.${(typeof INTEGRATION_CIPHER_COLUMNS)[number]}`;

/** Each target's SQL, written out so no identifier is interpolated into a statement. */
const TARGETS: Record<RewrapColumn, { column: string; count: string; select: string; update: string }> = {
  'integrations.credentials_enc': {
    column: 'credentials_enc',
    count: `SELECT COUNT(*) AS total,
              SUM(CASE WHEN substr(credentials_enc, 1, ?1) = ?2 THEN 1 ELSE 0 END) AS current
              FROM integrations WHERE credentials_enc IS NOT NULL AND credentials_enc != ''`,
    select: `SELECT id, uid, credentials_enc AS blob FROM integrations
              WHERE id > ?1 AND credentials_enc IS NOT NULL AND credentials_enc != '' AND substr(credentials_enc, 1, ?2) != ?3
              ORDER BY id LIMIT ?4`,
    update: 'UPDATE integrations SET credentials_enc = ?1 WHERE id = ?2 AND credentials_enc = ?3',
  },
  'integrations.webhook_secret_enc': {
    column: 'webhook_secret_enc',
    count: `SELECT COUNT(*) AS total,
              SUM(CASE WHEN substr(webhook_secret_enc, 1, ?1) = ?2 THEN 1 ELSE 0 END) AS current
              FROM integrations WHERE webhook_secret_enc IS NOT NULL AND webhook_secret_enc != ''`,
    select: `SELECT id, uid, webhook_secret_enc AS blob FROM integrations
              WHERE id > ?1 AND webhook_secret_enc IS NOT NULL AND webhook_secret_enc != '' AND substr(webhook_secret_enc, 1, ?2) != ?3
              ORDER BY id LIMIT ?4`,
    update: 'UPDATE integrations SET webhook_secret_enc = ?1 WHERE id = ?2 AND webhook_secret_enc = ?3',
  },
};

export const REWRAP_COLUMNS = Object.keys(TARGETS) as RewrapColumn[];
export const isRewrapColumn = (v: unknown): v is RewrapColumn => typeof v === 'string' && v in TARGETS;

export class RewrapError extends Error {
  readonly code: 'no_current_key_id';
  readonly sentence: string;
  constructor(code: 'no_current_key_id', sentence: string) { super(code); this.code = code; this.sentence = sentence; }
}

function prefixOrRefuse(env: Env): string {
  const prefix = currentPrefix(env);
  if (prefix === null) {
    throw new RewrapError('no_current_key_id', 'The current column key has no id (KEK_PII_ID), so there is nothing to re-wrap onto.');
  }
  return prefix;
}

export type RewrapCounts = { column: RewrapColumn; total: number; current: number; pending: number };

/** How many stored values the column holds, and how many already carry the current key id. Reads nothing else. */
export async function rewrapCounts(env: Env, target: RewrapColumn): Promise<RewrapCounts> {
  const prefix = prefixOrRefuse(env);
  const row = await env.DB.prepare(TARGETS[target].count).bind(prefix.length, prefix).first<{ total: number; current: number | null }>();
  const total = Number(row?.total ?? 0);
  const current = Number(row?.current ?? 0);
  return { column: target, total, current, pending: total - current };
}

export type RewrapReport = {
  column: RewrapColumn; apply: boolean; scanned: number; rewrapped: number; unreadable: number; conflicts: number;
  next_after_id: number; done: boolean;
};

/**
 * One bounded pass: at most `maxBatches` batches of REWRAP_BATCH rows after `afterId`. With `apply` false it writes
 * nothing and `rewrapped` counts the rows it would re-wrap. Resume with `next_after_id` until `done`; a later run from
 * 0 picks up only the rows still not on the current key.
 */
export async function rewrapColumn(env: Env, target: RewrapColumn,
  opts: { apply: boolean; afterId?: number; maxBatches?: number }): Promise<RewrapReport> {
  const prefix = prefixOrRefuse(env);
  const t = TARGETS[target];
  const maxBatches = Math.min(Math.max(1, Math.trunc(opts.maxBatches ?? 1)), REWRAP_MAX_BATCHES);
  let cursor = Math.max(0, Math.trunc(opts.afterId ?? 0));
  const report: RewrapReport = { column: target, apply: opts.apply, scanned: 0, rewrapped: 0, unreadable: 0, conflicts: 0, next_after_id: cursor, done: false };
  for (let b = 0; b < maxBatches; b++) {
    const { results } = await env.DB.prepare(t.select).bind(cursor, prefix.length, prefix, REWRAP_BATCH)
      .all<{ id: number; uid: string; blob: string }>();
    const rows = results ?? [];
    for (const row of rows) {
      cursor = row.id;
      report.scanned++;
      const plaintext = await decryptColumn(env, 'integrations', t.column, row.uid, row.blob);
      if (plaintext === null) { report.unreadable++; continue; }
      if (!opts.apply) { report.rewrapped++; continue; }
      const next = await encryptColumn(env, 'integrations', t.column, row.uid, plaintext);
      const res = await env.DB.prepare(t.update).bind(next, row.id, row.blob).run();
      if (Number(res.meta?.changes ?? 0) === 1) report.rewrapped++; else report.conflicts++;
    }
    report.next_after_id = cursor;
    if (rows.length < REWRAP_BATCH) { report.done = true; break; }
  }
  return report;
}
