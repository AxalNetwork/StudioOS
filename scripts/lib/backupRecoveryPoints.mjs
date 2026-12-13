/**
 * D10258 (#10258): the gap between D1 recovery points, measured from the export's start.
 *
 * A recovery point is the instant `wrangler d1 export` began: `backup-d1.yml` records it as the manifest's and
 * heartbeat's `exported_at`, taken at the start of the step "Record the Time Travel bookmark before the export". It is
 * not the run's creation or start (`created_at`, `run_started_at`), which can precede it by over an hour while the job
 * waits for a runner, and it is not the run's completion (`updated_at`) or the upload, which follow it. The RPO is the
 * time between two recovery points, so only export times enter it.
 *
 * From GitHub's run records alone (`actions: read`, no production credential) the closest reading of `exported_at`
 * is that step's `started_at` in `GET /actions/runs/<id>/jobs`: the step's first command stamps `exported_at`, so
 * the two agree to within the step's start-up (2 s or less in the 17 runs read on 2026-12-13).
 *
 *   backup_interval_exceeded  the two newest successful recovery points are more than BACKUP_RPO_MS apart;
 *   backup_rpo_warning        the newest recovery point is older than BACKUP_RPO_WARN_MS, before the RPO is missed.
 *
 * Unread export times are no observation: `readable: false`, never a recovery.
 */
const HOUR = 60 * 60_000;
export const BACKUP_RPO_MS = 24 * HOUR;
/** Twice-daily runs (D10258) put a point every 12 h; one missed or late run passes 20 h before the RPO is missed. */
export const BACKUP_RPO_WARN_MS = 20 * HOUR;
/** The step whose first command stamps `exported_at` (backup-d1.yml). */
export const EXPORT_STEP = /^Record the Time Travel bookmark before the export$/;
/** How many of the newest successful runs the reporter reads export times for: two give the interval. */
export const EXPORT_READS = 3;

const ms = (value) => (typeof value === 'number' ? value : Date.parse(value || ''));
const iso = (value) => (Number.isFinite(value) ? new Date(value).toISOString() : null);

/** The export's start for one run, from its jobs listing: the export step's `started_at`, or null. Never a run time. */
export function exportTimeOf(jobs) {
  const list = Array.isArray(jobs?.jobs) ? jobs.jobs : Array.isArray(jobs) ? jobs : [];
  for (const job of list) for (const step of job?.steps || []) {
    if (EXPORT_STEP.test(String(step?.name)) && step.conclusion === 'success') {
      const at = ms(step.started_at);
      if (Number.isFinite(at)) return iso(at);
    }
  }
  return null;
}

/**
 * The newest successful runs whose export time must be read, newest first. `runs` is the workflow's listing newest
 * first; only `main` schedule and dispatch runs that succeeded count.
 */
export function pointsToRead(runs, limit = EXPORT_READS) {
  if (!Array.isArray(runs)) return [];
  return runs.filter((r) => r?.head_branch === 'main' && ['schedule', 'workflow_dispatch'].includes(r.event) && r.conclusion === 'success')
    .sort((a, b) => ms(b.run_started_at || b.created_at) - ms(a.run_started_at || a.created_at)).slice(0, limit);
}

/**
 * Gaps between recovery points. `points` are `{ exportedAt, completedAt? }` (ISO or ms), any order; `completedAt` is
 * carried for the record and never measured. Seconds are whole and exact; hours are floored for the alert text.
 */
export function recoveryPointGaps(points, now) {
  const list = (Array.isArray(points) ? points : []).map((p) => ({ exportedAt: ms(p?.exportedAt), completedAt: ms(p?.completedAt) }))
    .filter((p) => Number.isFinite(p.exportedAt)).sort((a, b) => b.exportedAt - a.exportedAt);
  const gaps = list.slice(1).map((older, i) => ({ from: iso(older.exportedAt), to: iso(list[i].exportedAt),
    seconds: Math.round((list[i].exportedAt - older.exportedAt) / 1000) }));
  const newest = list[0];
  const newestAgeSeconds = newest && Number.isFinite(now) ? Math.max(0, Math.round((now - newest.exportedAt) / 1000)) : null;
  const intervalSeconds = gaps.length ? gaps[0].seconds : null;
  const largestGapSeconds = gaps.length ? Math.max(...gaps.map((g) => g.seconds)) : null;
  return { points: list.length, newestExportedAt: newest ? iso(newest.exportedAt) : null, newestAgeSeconds, intervalSeconds,
    intervalHours: intervalSeconds === null ? null : Math.floor(intervalSeconds / 3600), largestGapSeconds, gaps };
}

/**
 * The backup's recovery-point reasons. `runs` is the listing; `exportTimes` maps run id → export ISO time for the runs
 * `pointsToRead` named (undefined: the caller read none, and nothing is judged). Readable only when every named run has
 * an export time.
 */
export function backupRecoveryPoints(runs, exportTimes, now) {
  if (exportTimes === undefined) return { readable: true, judged: false, reasons: [], recoveryPoint: null };
  const named = pointsToRead(runs);
  const times = exportTimes instanceof Map ? exportTimes : new Map(Object.entries(exportTimes || {}).map(([k, v]) => [Number(k), v]));
  if (!Number.isFinite(now) || named.some((r) => !times.get(r.id))) return { readable: false, judged: false, reasons: [], recoveryPoint: null };
  const recoveryPoint = recoveryPointGaps(named.map((r) => ({ exportedAt: times.get(r.id), completedAt: r.updated_at })), now);
  const reasons = [];
  if (recoveryPoint.intervalSeconds !== null && recoveryPoint.intervalSeconds * 1000 > BACKUP_RPO_MS) reasons.push('backup_interval_exceeded');
  if (recoveryPoint.newestAgeSeconds !== null && recoveryPoint.newestAgeSeconds * 1000 > BACKUP_RPO_WARN_MS) reasons.push('backup_rpo_warning');
  return { readable: true, judged: true, reasons, recoveryPoint };
}
