/**
 * D10452 (#10452) — THE PRICING SELECTION SHARE, AMONG CONSENTED BROWSERS, OVER ONE ENROLMENT INTERVAL.
 *
 * `routes/track.ts` stores `pricing_view` and `pricing_plan_selected` for browsers that granted analytics consent
 * (D4656). This is the one tested definition of the share of those browsers that select a plan, for the founder
 * pricing pilot (#4656). It is browser intent only: not sign-up, not payment, not a share of all visitors.
 *
 * THE DEFINITION. A browser is one `anon_id`. It is ENROLLED when its first `pricing_view` read falls in the
 * enrolment interval [start, end). It is SELECTED when it has a `pricing_plan_selected` at or after that first view
 * and less than 24 hours after it. One count per browser, however many views or selections it sent. Time is the
 * server's `created_at`, never the client's `client_ts`. A row with no `anon_id` belongs to no browser: it is
 * counted apart as unusable, never as a browser. With an `audience`, only rows whose pricing tab matches are read.
 *
 * MATURITY. Until the cutoff reaches end + 24 hours, a browser enrolled late in the interval may still select, so the
 * answer is `{ available: false, reason: 'window_open' }` with no count at all. An interval starting before the
 * 180-day purge floor (the nightly cron in `index.ts`) has lost rows, and is refused as `purged`. A read that fails
 * is `{ available: false, unreadable: true, reason }`, never a zero.
 *
 * NO CALLER. There is no route, page or client method ("No dashboards", ANALYTICS_FUNNEL.md). The reader's SELECT is
 * exported (`PRICING_SELECTION_SQL`) and printed verbatim in ANALYTICS_FUNNEL.md, so the figure can be read by the
 * doc's manual path before anything serves it. The table is never joined to accounts; the guard is
 * `cloudflare-worker/test/funnel_no_identity_join_10452.test.ts`.
 */
import type { Env } from '../types';

/** How long after a browser's first view a selection still counts. */
export const SELECTION_WINDOW_HOURS = 24;
/** The nightly purge's age (`index.ts`): rows older than this are gone. */
export const FUNNEL_RETENTION_DAYS = 180;

export const PRICING_SELECTION_LABEL =
  'Browser intent among consented browsers only: the share of browsers whose first pricing view fell in the interval '
  + 'that selected a plan within 24 hours. Not sign-up, not payment, and not a share of all visitors.';

/**
 * The reader's one bounded SELECT: the two pricing events from the interval's start to 24 hours past its end, with
 * the pricing tab from `props`. Binds: from, to (`YYYY-MM-DD HH:MM:SS`, UTC). ANALYTICS_FUNNEL.md prints it verbatim.
 */
export const PRICING_SELECTION_SQL = `SELECT event, anon_id, created_at,
       CASE WHEN json_valid(props) THEN json_extract(props, '$.audience') END AS audience
  FROM funnel_events
 WHERE event IN ('pricing_view', 'pricing_plan_selected')
   AND created_at >= ? AND created_at < ?
 ORDER BY created_at, id`;

export type FunnelRow = { event: string; anon_id: string | null; created_at: string; audience?: string | null };

export type PricingSelectionWindow = {
  /** Enrolment interval start, inclusive (epoch ms). */
  start: number;
  /** Enrolment interval end, exclusive (epoch ms). */
  end: number;
  /** The moment of the reading (epoch ms). */
  cutoff: number;
  /** Only this pricing tab (`founder`, `investor`, …); every tab when absent. */
  audience?: string | null;
};

export type PricingSelectionResult =
  | {
    available: true;
    label: string;
    interval: { start: string; end: string };
    window_hours: number;
    audience: string | null;
    /** Browsers whose first pricing view fell in the interval. */
    enrolled: number;
    /** Of those, browsers that selected a plan at or after that view and within 24 hours. */
    selected: number;
    /** Rows with no anon_id: they belong to no browser and are in neither count. */
    unusable_rows: number;
  }
  | { available: false; reason: 'window_open' | 'purged' | 'bad_interval'; detail: string }
  | { available: false; unreadable: true; reason: string };

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;

/** `YYYY-MM-DD HH:MM:SS` (SQLite, UTC) → epoch ms; NaN when unreadable. Pure. */
export function sqlMs(t: unknown): number {
  if (typeof t !== 'string' || !t) return NaN;
  return Date.parse(`${t.trim().replace(' ', 'T').slice(0, 19)}Z`);
}

/** Epoch ms → `YYYY-MM-DD HH:MM:SS`, the shape `created_at` is stored in. Pure. */
export function sqlTime(ms: number): string {
  return new Date(ms).toISOString().slice(0, 19).replace('T', ' ');
}

/** Refuse a window that is not ready, before any row is read. Pure. */
export function windowRefusal(w: PricingSelectionWindow): PricingSelectionResult | null {
  if (![w.start, w.end, w.cutoff].every(Number.isFinite) || w.end <= w.start) {
    return { available: false, reason: 'bad_interval', detail: 'The interval needs a start before its end.' };
  }
  if (w.cutoff < w.end + SELECTION_WINDOW_HOURS * HOUR_MS) {
    return {
      available: false, reason: 'window_open',
      detail: `A browser enrolled at the end of the interval can still select until ${new Date(w.end + SELECTION_WINDOW_HOURS * HOUR_MS).toISOString()}.`,
    };
  }
  if (w.start < w.cutoff - FUNNEL_RETENTION_DAYS * DAY_MS) {
    return {
      available: false, reason: 'purged',
      detail: `Rows older than ${FUNNEL_RETENTION_DAYS} days are purged nightly; the interval starts before ${new Date(w.cutoff - FUNNEL_RETENTION_DAYS * DAY_MS).toISOString()}.`,
    };
  }
  return null;
}

/** The share's counts from rows. Pure; nothing per browser survives it. */
export function pricingSelection(rows: FunnelRow[], w: PricingSelectionWindow): PricingSelectionResult {
  const refused = windowRefusal(w);
  if (refused) return refused;
  const audience = w.audience ?? null;
  const firstView = new Map<string, number>();
  const selections = new Map<string, number[]>();
  let unusable = 0;
  for (const r of rows) {
    if (r.event !== 'pricing_view' && r.event !== 'pricing_plan_selected') continue;
    if (audience !== null && (r.audience ?? null) !== audience) continue;
    const t = sqlMs(r.created_at);
    if (!Number.isFinite(t)) continue;
    const id = typeof r.anon_id === 'string' ? r.anon_id.trim() : '';
    if (!id) { unusable += 1; continue; }
    if (r.event === 'pricing_view') {
      const prev = firstView.get(id);
      if (prev === undefined || t < prev) firstView.set(id, t);
    } else {
      (selections.get(id) || selections.set(id, []).get(id)!).push(t);
    }
  }
  let enrolled = 0;
  let selected = 0;
  for (const [id, view] of firstView) {
    if (view < w.start || view >= w.end) continue;
    enrolled += 1;
    if ((selections.get(id) || []).some((t) => t >= view && t < view + SELECTION_WINDOW_HOURS * HOUR_MS)) selected += 1;
  }
  return {
    available: true,
    label: PRICING_SELECTION_LABEL,
    interval: { start: new Date(w.start).toISOString(), end: new Date(w.end).toISOString() },
    window_hours: SELECTION_WINDOW_HOURS,
    audience,
    enrolled,
    selected,
    unusable_rows: unusable,
  };
}

/** Reads the interval's rows with `PRICING_SELECTION_SQL` and folds them. A failed read is a stated state, never 0. */
export async function readPricingSelection(env: Env, w: PricingSelectionWindow): Promise<PricingSelectionResult> {
  const refused = windowRefusal(w);
  if (refused) return refused;
  let rows: FunnelRow[];
  try {
    const q = await env.DB.prepare(PRICING_SELECTION_SQL)
      .bind(sqlTime(w.start), sqlTime(w.end + SELECTION_WINDOW_HOURS * HOUR_MS))
      .all<FunnelRow>();
    rows = q.results || [];
  } catch (e) {
    return { available: false, unreadable: true, reason: `The pricing events could not be read: ${(e as Error)?.message || 'unknown'}.` };
  }
  return pricingSelection(rows, w);
}
