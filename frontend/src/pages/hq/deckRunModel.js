/**
 * D9827 (#9827, U8 to U13) — deck runs in One member's AI account, and their refund, with no React.
 *
 * A member's month (`GET /api/ai-budget/members/:id/runs`) lists usage rows. A deck run's steps carry
 * `record` `deckstep:<batch uid>:<seq>` (`services/decks/genRuntime.ts` `stepRecordRef`), so the rows group
 * by batch: its distinct step numbers, what it charged this month, and when. A guard check (`guard_for` set)
 * is counted with its step and is never a step of its own. A charge that is not recorded makes the run's
 * total Not recorded, never $0.
 *
 * The refund is `POST /api/ai-budget/deck-batches/:uid/refund` (`services/decks/batchRefund.ts`). Each
 * charge comes back with an outcome; the words and glyphs are the canvas's (U10).
 */
import { microUsd } from '../account/usageModel';

export const REASON_MIN = 10;
export const REASON_MAX = 400;
const STEP_REF = /^deckstep:([A-Za-z0-9-]{8,64}):([0-9]{1,6})$/;
const BATCH_ID = /^[A-Za-z0-9-]{8,64}$/;

/** `9f2c…41ab`: the first and last four of a batch ID. */
export const shortId = (uid) => (typeof uid === 'string' && uid.length > 10 ? `${uid.slice(0, 4)}…${uid.slice(-4)}` : uid);
export const validBatchId = (uid) => BATCH_ID.test(String(uid || '').trim());

/** The month before or after `YYYY-MM`. */
export function shiftMonth(month, by) {
  const m = /^(\d{4})-(\d{2})$/.exec(month || '');
  if (!m) return month;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1 + by, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

/**
 * The month's deck runs, newest first, and the rows that are not part of one. Rows are the read's `runs`.
 * A guard row joins the run of the row it guards when that row is in the month's list.
 */
export function deckRuns(rows) {
  const list = Array.isArray(rows) ? rows.filter((r) => r && Number.isSafeInteger(r.id)) : [];
  const batchOfRow = new Map();
  for (const r of list) {
    const m = typeof r.record === 'string' ? STEP_REF.exec(r.record) : null;
    if (m) batchOfRow.set(r.id, { uid: m[1], seq: Number(m[2]) });
  }
  const runs = new Map();
  const other = [];
  for (const r of list) {
    const own = batchOfRow.get(r.id);
    const guarded = Number.isSafeInteger(r.guard_for) ? batchOfRow.get(r.guard_for) : null;
    const at = own || guarded;
    if (!at) { other.push(r); continue; }
    if (!runs.has(at.uid)) runs.set(at.uid, { uid: at.uid, steps: new Set(), rows: [], charged: 0, chargedKnown: true, first: null, last: null });
    const run = runs.get(at.uid);
    run.rows.push({ ...r, seq: at.seq, guard: !own });
    if (own) run.steps.add(at.seq);
    if (typeof r.charged_microusd === 'number') run.charged += r.charged_microusd;
    else run.chargedKnown = false;
    if (r.at) {
      if (!run.first || r.at < run.first) run.first = r.at;
      if (!run.last || r.at > run.last) run.last = r.at;
    }
  }
  const out = [...runs.values()].map((run) => ({
    uid: run.uid,
    short: shortId(run.uid),
    steps: [...run.steps].sort((a, b) => a - b),
    rows: run.rows.sort((a, b) => a.seq - b.seq || Number(a.guard) - Number(b.guard) || a.id - b.id),
    chargedMicrousd: run.chargedKnown ? run.charged : null,
    charged: run.chargedKnown ? microUsd(run.charged) : null,
    first: run.first,
    last: run.last,
  })).sort((a, b) => String(b.last || '').localeCompare(String(a.last || '')));
  return { runs: out, other };
}

/** The reason as sent, or the field's refusal. The Worker trims it and counts 10 to 400 characters. */
export function reasonCheck(text) {
  const t = String(text ?? '').trim();
  if (t.length < REASON_MIN || t.length > REASON_MAX) return { ok: false, error: `Give a reason of ${REASON_MIN} to ${REASON_MAX} characters.` };
  return { ok: true, reason: t };
}

export const OUTCOME = {
  refunded: { word: 'Refunded', glyph: '✓', tone: 'ok' },
  already_refunded: { word: 'Already refunded', glyph: '↺', tone: 'neutral' },
  over_settled: { word: 'Not refunded: over what the run settled', glyph: '∅', tone: 'warn' },
};

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The press's answer, as U10 draws it. Null when the answer is not one the Worker sends. */
export function refundView(res) {
  if (!res || typeof res !== 'object' || res.ok !== true || !Array.isArray(res.charges)) return null;
  const charges = res.charges.filter((ch) => ch && OUTCOME[ch.outcome]).map((ch) => ({
    seq: ch.seq,
    charged: typeof ch.charged_microusd === 'number' ? microUsd(ch.charged_microusd) : null,
    refunded: typeof ch.refunded_microusd === 'number' ? microUsd(ch.refunded_microusd) : null,
    ...OUTCOME[ch.outcome],
    outcome: ch.outcome,
  }));
  const stepsOf = (kind) => charges.filter((c) => c.outcome === kind).map((c) => c.seq);
  const now = stepsOf('refunded');
  const before = stepsOf('already_refunded');
  return {
    batch: res.batch_uid,
    member: res.member_id,
    holdStatus: res.hold_status ?? null,
    nothingSettled: res.nothing_settled === true,
    message: typeof res.message === 'string' ? res.message : '',
    charges,
    now: { amount: microUsd(res.refunded_microusd || 0), count: res.refunded_count || 0, steps: now,
      line: `${plural(res.refunded_count || 0, 'charge')}${now.length ? ` · ${now.length === 1 ? 'step' : 'steps'} ${now.join(', ')}` : ''}` },
    before: { amount: microUsd(res.already_refunded_microusd || 0), count: res.already_refunded_count || 0, steps: before,
      line: `${plural(res.already_refunded_count || 0, 'charge')}${before.length ? ` · ${before.length === 1 ? 'step' : 'steps'} ${before.join(', ')}` : ''}` },
    notified: (res.refunded_microusd || 0) > 0,
    inReview: res.nothing_settled === true && res.hold_status === 'review',
  };
}

/**
 * Where a refused press is shown, and in whose words. The reason and the batch ID are always kept.
 *   reason · id : under that field;  retry: 503, Press again;  paused: the 423 body as sent;  refused: 403.
 */
export function refundRefusal(err) {
  const status = Number(err?.status);
  const data = err?.data && typeof err.data === 'object' ? err.data : {};
  const code = err?.code || data.error || data.code || null;
  const said = typeof data.message === 'string' && data.message ? data.message
    : typeof err?.message === 'string' && err.message ? err.message : null;
  if (status === 400 && code === 'reason_required') return { at: 'reason', text: said || `Give a reason of ${REASON_MIN} to ${REASON_MAX} characters.` };
  if (status === 404) return { at: 'id', text: 'No deck batch has that ID.' };
  if (status === 503) return { at: 'form', retry: true, text: said || 'The refund was not recorded. Charges already refunded stay refunded; press again to finish.' };
  if (status === 423) return { at: 'form', paused: true, text: said || 'Refused for now.', until: data.cool_off_until ?? null, body: data };
  if (status === 403) return { at: 'form', refused: true, text: 'Refused: refunding a deck run needs HQ Admin or Super Admin.' };
  return { at: 'form', retry: true, text: said || 'The refund could not be sent. Nothing is known to have changed; press again.' };
}
