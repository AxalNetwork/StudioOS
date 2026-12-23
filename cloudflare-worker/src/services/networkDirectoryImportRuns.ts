/**
 * D10090 (#10090): the Super Admin read of the shared directory's import runs, for the source-run and coverage boards
 * of the D9070 console (#9070).
 *
 * A run is what the #7672 planner records in `network_directory_import_runs`: its mapping (`planner_version`), the
 * digest of its input, the counts the reviewed plan expected, and whether the apply completed. What the apply has
 * actually written is read from its durable checkpoints (`network_directory_import_rows`) joined to the source records
 * they name: rows by outcome, and the sources those rows came from.
 *
 * The run itself stores no source and no snapshot version, so neither is invented here. A run with no checkpoint names
 * no source (`sources: null`), and `snapshot_version` is always null: a versioned snapshot per source was not chosen
 * (D10107). Each run lists the fields it does not record in `not_recorded`, so a board says "Not recorded", never 0.
 *
 * D10107 (#10107): a run first applied since then stores the verified envelope of that apply: the snapshot's digest and
 * record count, the review manifest's hash, and the user id of the Super Admin who applied it. An earlier run stores
 * none of them and names all four in `not_recorded`.
 *
 * D10178 (#10178): a run whose apply was refused carries that refusal as `refusal: { code, at }`, so the board can
 * tell a stopped run from one in progress. `null` means no refusal is recorded since the run's last successful call;
 * a run refused before #10178 shipped reads null too, which is why the board words a planned run without a refusal as
 * "not complete" rather than "in progress".
 *
 * Counts and source names only: no entry, person, contact cell or private source is selected. An unreadable store
 * answers 503 `import_runs_unavailable`, never an empty list.
 */
import type { Env } from '../types';
import { DirectoryRefusal, pageSize } from './networkDirectory';

const RUN_UID = /^[A-Za-z0-9_.:-]{1,200}$/;

/** What a run's first apply stores (#10107). */
const ENVELOPE_FIELDS = ['snapshot_sha256', 'snapshot_record_count', 'review_manifest_hash', 'applied_by'] as const;

type Counts = { accepted: number; review: number; skipped: number };
export type ImportRun = {
  uid: string;
  status: 'planned' | 'complete';
  mapping_version: string;
  input_hash: string;
  started_at: string;
  completed_at: string | null;
  /** The last refusal of this run's apply, cleared by a later successful call (#10178). */
  refusal: { code: string; at: string } | null;
  /** What the reviewed plan expected; `input` is always accepted + review + skipped (a CHECK on the table). */
  planned: Counts & { input: number };
  /** What the apply has checkpointed so far, by the source record's outcome. */
  applied: Counts & { rows: number };
  sources: { uid: string; name: string; rows: number }[] | null;
  snapshot_version: null;
  /** The verified envelope of the run's first apply (#10107); all null on a run applied before it was stored. */
  snapshot_sha256: string | null;
  snapshot_record_count: number | null;
  review_manifest_hash: string | null;
  applied_by: number | null;
  not_recorded: ('snapshot_version' | typeof ENVELOPE_FIELDS[number] | 'completed_at' | 'sources')[];
};

function unavailable(e: unknown): DirectoryRefusal {
  console.warn('[network/directory] import runs unreadable', (e as Error)?.message);
  return new DirectoryRefusal(503, 'import_runs_unavailable', 'Import runs cannot be read right now. Nothing is shown rather than an empty list.');
}

export async function operatorImportRuns(env: Env, opts: { limit?: string | null; after?: string | null }) {
  const limit = pageSize(opts.limit);
  const after = opts.after || null;
  if (after !== null && !RUN_UID.test(after)) throw new DirectoryRefusal(400, 'invalid_cursor', 'That is not an import run reference.');
  try {
    if (after !== null) {
      const known = await env.DB.prepare('SELECT 1 AS ok FROM network_directory_import_runs WHERE uid = ?').bind(after).first();
      if (!known) throw new DirectoryRefusal(400, 'invalid_cursor', 'That import run is not recorded; start from the first page.');
    }
    const total = await env.DB.prepare('SELECT COUNT(*) AS n FROM network_directory_import_runs').first<{ n: number }>();
    // Newest first; the cursor is the last run's uid, compared as the (created_at, uid) pair it sorts by.
    const rows = (await env.DB.prepare(
      `SELECT uid, planner_version, input_hash, input_count, accepted_count, review_count, skipped_count, status, created_at, completed_at,
              last_refusal_code, last_refused_at, snapshot_sha256, snapshot_record_count, review_manifest_hash, applied_by
         FROM network_directory_import_runs
        WHERE ? IS NULL OR (created_at, uid) < (SELECT created_at, uid FROM network_directory_import_runs WHERE uid = ?)
        ORDER BY created_at DESC, uid DESC LIMIT ?`,
    ).bind(after, after, limit + 1).all<any>()).results ?? [];
    const page = rows.slice(0, limit);
    const uids = JSON.stringify(page.map((r) => r.uid));
    const tallies = page.length === 0 ? [] : (await env.DB.prepare(
      `SELECT i.run_uid, r.disposition, s.uid AS source_uid, s.name AS source_name, COUNT(*) AS n
         FROM network_directory_import_rows i
         JOIN network_directory_source_records r ON r.uid = i.source_record_uid
         JOIN network_directory_sources s ON s.uid = r.source_uid
        WHERE i.run_uid IN (SELECT value FROM json_each(?))
        GROUP BY i.run_uid, r.disposition, s.uid, s.name`,
    ).bind(uids).all<{ run_uid: string; disposition: string; source_uid: string; source_name: string; n: number }>()).results ?? [];
    const runs: ImportRun[] = page.map((r) => {
      const mine = tallies.filter((t) => t.run_uid === r.uid);
      const by = (d: string) => mine.filter((t) => t.disposition === d).reduce((s, t) => s + Number(t.n), 0);
      const sources = new Map<string, { uid: string; name: string; rows: number }>();
      for (const t of mine) {
        const s = sources.get(t.source_uid) ?? { uid: t.source_uid, name: t.source_name, rows: 0 };
        s.rows += Number(t.n);
        sources.set(t.source_uid, s);
      }
      const applied = { rows: mine.reduce((s, t) => s + Number(t.n), 0), accepted: by('accept'), review: by('review'), skipped: by('skip') };
      const not_recorded: ImportRun['not_recorded'] = ['snapshot_version', ...ENVELOPE_FIELDS.filter((k) => r[k] == null)];
      if (!r.completed_at) not_recorded.push('completed_at');
      if (applied.rows === 0) not_recorded.push('sources');
      return {
        uid: r.uid, status: r.status, mapping_version: r.planner_version, input_hash: r.input_hash,
        started_at: r.created_at, completed_at: r.completed_at ?? null,
        refusal: r.status === 'planned' && r.last_refusal_code ? { code: String(r.last_refusal_code), at: String(r.last_refused_at ?? '') } : null,
        planned: { input: Number(r.input_count), accepted: Number(r.accepted_count), review: Number(r.review_count), skipped: Number(r.skipped_count) },
        applied,
        sources: applied.rows === 0 ? null : [...sources.values()].sort((a, b) => a.name.localeCompare(b.name) || a.uid.localeCompare(b.uid)),
        snapshot_version: null,
        snapshot_sha256: r.snapshot_sha256 ?? null, snapshot_record_count: r.snapshot_record_count ?? null,
        review_manifest_hash: r.review_manifest_hash ?? null, applied_by: r.applied_by ?? null,
        not_recorded,
      };
    });
    return { runs, total: Number(total?.n ?? 0), next_after: rows.length > limit ? page[page.length - 1].uid : null };
  } catch (e) {
    if (e instanceof DirectoryRefusal) throw e;
    throw unavailable(e);
  }
}
