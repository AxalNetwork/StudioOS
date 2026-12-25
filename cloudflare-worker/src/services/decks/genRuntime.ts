/**
 * D1502 (#3753, deck v2 A3a) — the deck generation runtime, behind a seam.
 *
 * Routes talk only to `DeckGenRuntime` (`admit`, `startBatch`, `cancel`,
 * `status`, `rebuild`). `D1GenRuntime` is the implementation over D1 that every
 * other one builds on: `DeckGenRoom` (part 2, one Durable Object per deck, so a
 * run survives a closed tab) drives it, and so does B9's Queue fallback
 * (`queueRuntime.ts`, D1536). The
 * contract suite (`deck_gen_runtime_contract.test.ts`) runs against every one.
 *
 * ONE QUOTE, ONE HOLD (dk-auto AUTO-6, option (a): a `deck_build` class).
 *   - A run is a plan of lines: an area's text, an image, a guard or vision
 *     check, a critique pass, a retry. The quote is the sum of the lines, each
 *     line priced at its run's maximum (`quoteRun`), so what the run settles
 *     can never exceed it: quote = parent hold = sum of the lines ≥ settled.
 *   - `admit` takes ONE parent hold for the whole quote (`reserveBatch`), keyed
 *     by the request's `Idempotency-Key`, so a retried request is the same run
 *     and is never charged twice.
 *   - Each step runs under that hold (`RunOptions.parentHold`): it takes no hold
 *     of its own; its usage row names the parent and records its charge. The run
 *     settles the parent once, at the sum of its steps, when it ends.
 *   - A long run keeps its hold alive (`extendAiReservation`) at every step, so
 *     the five-minute rule never releases it mid-run.
 *
 * STOP charges what started. `cancel` stops the run at the next step: steps not
 * started are `stopped` and charged nothing; the parent settles at what ran,
 * and the rest of the hold is released.
 *
 * A FAILED STEP never sinks the others: it is `failed`, its area reports
 * `area_failed`, and the run goes on.
 *
 * CRASH SAFE. Every step's state is in D1 (migration 716). A step that is `done`
 * is never run again. `rebuild` restores a run whose driver died: a step left
 * `running` is `done` if its usage row exists (the charge happened); `failed`
 * (`outcome_unknown`, D11108 part 3) if a provider call of its was out, because
 * the provider may have run it; else back to `waiting` (nothing was sent). Then
 * `startBatch` resumes it.
 *
 * RETRY (D1600, #3879). A run admitted with `parentBatchUid` retries the failed
 * areas of that family (`services/decks/batchFollowUp.ts`). It is written only
 * while its quote fits what the family has not charged of the first run's
 * quote (`hold_exhausted` otherwise), in the same insert that checks the deck
 * is free, so two retries can never both spend the same remainder.
 *
 * Caps are throttles, not ceilings: a whole-deck run of 30–45 areas is admitted
 * and queues its steps; the `AiGovernor` (part 2) paces them per model and
 * account. One active run per deck (migration 716's partial unique index).
 */
import type { Env } from '../../types';
import { extendAiReservation, reserveAiBudget, settleAiReservation } from '../aiBudget';
import { modelById } from '../ai/catalogue';
import { noteCeilingAlerts, runPoint } from './observability';

export const FREE_LABEL = 'No model · free';
export const MAX_LINES = 400;
export const MAX_INPUT_CHARS = 16_000;
export const MAX_RESULT_CHARS = 64_000;

export type RunClass = 'areas' | 'deck_build';
export type PlanLine = {
  card_uid?: string | null;
  area_id?: string | null;
  element: string;
  /** What the step does: text, image, guard, vision, critique, retry. */
  kind: string;
  task?: string | null;
  model?: string | null;
  quote_microusd: number;
  /** The step's request, kept as JSON (at most `MAX_INPUT_CHARS`): what the executor sends the model. */
  input?: Record<string, unknown> | null;
};
export type AdmitInput = {
  deckId: number; projectId: number; userId: number; cls: RunClass;
  idemKey: string; lines: PlanLine[]; quoteUid?: string | null;
  /**
   * D1600 (#3879): the first run of the family this run retries. The run is
   * written only while its quote fits what that family has not charged of the
   * first run's quote; otherwise `hold_exhausted`.
   */
  parentBatchUid?: string | null;
};
export type Admitted =
  | { ok: true; uid: string; quote_microusd: number; reservation_uid: string | null; replayed: boolean }
  | { ok: false; refusal: string; message: string };

export type StepState = 'waiting' | 'running' | 'done' | 'failed' | 'stopped';
export type BatchState = 'queued' | 'running' | 'cancelling' | 'done' | 'cancelled' | 'failed';
export type StepRow = {
  batch_uid: string; seq: number; card_uid: string | null; area_id: string | null; element: string; kind: string;
  task: string | null; model: string | null; state: StepState; quote_microusd: number; charged_microusd: number;
  model_used: string | null; fallback_used: number; usage_log_id: number | null; error_code: string | null;
  started_at: string | null; ended_at: string | null; input: string | null; result: string | null;
  /** D11108 part 3: the key of the provider call that is out; null when none is. */
  call_key?: string | null;
};
/** D11108 part 3: a provider call was sent and its answer never came back. Only a person's retry sends the step again. */
export const OUTCOME_UNKNOWN = 'outcome_unknown';
/** D11108 part 3: another driver has this step's call out, or the step ended meanwhile. This driver writes nothing about it. */
export const STEP_SUPERSEDED = 'step_superseded';
export type BatchRow = {
  uid: string; deck_id: number; project_id: number; class: RunClass; state: BatchState; quote_uid: string | null;
  quote_microusd: number; reservation_uid: string | null; charged_microusd: number; idem_key: string; created_by: number;
  created_at: string; started_at: string | null; settled_at: string | null;
  /** D1600 (migration 752): when the return banner was opened, when the one notice went out, and the run this retries. */
  seen_at?: string | null; notified_at?: string | null; parent_batch_uid?: string | null;
  /** D1536 (#3785): which runtime drives the run (migration 202611022120); absent before it ran. */
  runtime?: 'do' | 'queue';
  /** D4374 (migration 202611040743): why a run stopped when its owner did not stop it (`timed_out`); null otherwise. */
  stop_reason?: string | null;
};
export type StepResult = {
  ok: boolean; charged_microusd: number; model_used?: string | null; fallback_used?: boolean;
  usage_log_id?: number | null; error_code?: string | null; variant?: unknown;
};
/** Runs one step under the parent hold. The default (part 2) calls `aiRouter.run` with `parentHold` and `rail.record = stepRecordRef(…)`. */
export type StepExecutor = (step: StepRow, ctx: { batch: BatchRow; parentHold: { uid: string; userId: number } | null }) => Promise<StepResult>;

/** What pd2b draws per row, plus the running "charged so far of held". */
export type GenEvent = {
  type: 'area_started' | 'area_busy' | 'area_retrying' | 'step_done' | 'variant_ready' | 'area_failed' | 'batch_done';
  /**
   * `area_busy` and `area_retrying` (D1600, pd9n's "Busy, retrying"): the retry this is (1, 2 or 3, counted
   * across the step's same-tier fallback), how long the step waits before it and, on `area_retrying`, when it runs.
   */
  attempt?: number; wait_ms?: number; next_at?: string;
  batch_uid: string; seq?: number; card_uid?: string | null; area_id?: string | null; element?: string;
  model_label?: string; state: StepState | BatchState; seconds?: number; cost_microusd?: number;
  charged_microusd: number; held_microusd: number; variant?: unknown;
};
export type BatchStatus = BatchRow & { steps: StepRow[]; held_microusd: number };

export interface DeckGenRuntime {
  admit(input: AdmitInput): Promise<Admitted>;
  /** Drives the run until it ends, or until `until` (epoch ms) passes between steps; then it returns with the run still going. */
  startBatch(uid: string, opts?: { until?: number }): Promise<BatchStatus | null>;
  cancel(uid: string, userId: number): Promise<BatchStatus | null>;
  status(uid: string): Promise<BatchStatus | null>;
  rebuild(uid: string): Promise<BatchStatus | null>;
}

/** The `record_ref` a step's usage row carries, so `rebuild` can tell a step that charged from one that did not. */
export const stepRecordRef = (batchUid: string, seq: number) => `deckstep:${batchUid}:${seq}`;
export const modelLabel = (model: string | null | undefined) => (model ? (modelById(model)?.name ?? model) : FREE_LABEL);
const ACTIVE: readonly BatchState[] = ['queued', 'running', 'cancelling'];
/**
 * D1551: the next waiting step whose `after` steps have all ended (done, failed or stopped).
 * Every ready draft goes before any ready second pass (a refine, a judge), so the deck's first
 * draft lands as early as the drivers allow (pd2b's p50).
 * A step that names no `after`, or one that is not in the run, is ready at once.
 */
export const READY_STEP = `SELECT s.* FROM deck_area_batch_steps s WHERE s.batch_uid = ?1 AND s.state = 'waiting'
  AND NOT EXISTS (
    SELECT 1 FROM json_each(CASE WHEN json_valid(s.input) THEN COALESCE(json_extract(s.input, '$.after'), '[]') ELSE '[]' END) a
    JOIN deck_area_batch_steps d ON d.batch_uid = s.batch_uid AND d.seq = a.value
    WHERE d.state IN ('waiting', 'running'))
  ORDER BY CASE WHEN s.kind IN ('refine', 'judge') THEN 1 ELSE 0 END, s.seq LIMIT 1`;
const nowSql = () => new Date().toISOString().slice(0, 19).replace('T', ' ');
const KEY = /^[A-Za-z0-9._:-]{8,120}$/;

/** What a done step wrote, as JSON; null when it wrote nothing or more than a run keeps. */
function resultJson(r: StepResult): string | null {
  if (!r.ok || r.variant === undefined) return null;
  try { const s = JSON.stringify(r.variant); return s.length <= MAX_RESULT_CHARS ? s : null; } catch { return null; }
}

export function quoteOf(lines: readonly PlanLine[]): number {
  return lines.reduce((s, l) => s + Math.max(0, Math.ceil(Number(l.quote_microusd) || 0)), 0);
}

export class D1GenRuntime implements DeckGenRuntime {
  private env: Env;
  private execute: StepExecutor;
  private emit: (e: GenEvent) => void | Promise<void>;
  constructor(env: Env, execute: StepExecutor, emit: (e: GenEvent) => void | Promise<void> = () => {}) {
    this.env = env;
    this.execute = execute;
    this.emit = emit;
  }

  private async batchRow(uid: string): Promise<BatchRow | null> {
    return (await this.env.DB.prepare('SELECT * FROM deck_area_batches WHERE uid = ?1').bind(uid).first<BatchRow>()) ?? null;
  }
  private async steps(uid: string): Promise<StepRow[]> {
    const r = await this.env.DB.prepare('SELECT * FROM deck_area_batch_steps WHERE batch_uid = ?1 ORDER BY seq').bind(uid).all<StepRow>();
    return (r.results || []) as StepRow[];
  }

  async status(uid: string): Promise<BatchStatus | null> {
    const b = await this.batchRow(uid);
    if (!b) return null;
    const steps = await this.steps(uid);
    return { ...b, steps, charged_microusd: steps.reduce((s, x) => s + Number(x.charged_microusd), 0), held_microusd: Number(b.quote_microusd) };
  }

  async admit(input: AdmitInput): Promise<Admitted> {
    if (!KEY.test(input.idemKey)) return { ok: false, refusal: 'invalid_idempotency_key', message: 'Send an Idempotency-Key of 8 to 120 letters, digits or . _ : -.' };
    const lines = Array.isArray(input.lines) ? input.lines : [];
    if (!lines.length) return { ok: false, refusal: 'empty_plan', message: 'Nothing to generate.' };
    if (lines.length > MAX_LINES) return { ok: false, refusal: 'plan_too_large', message: `A run holds at most ${MAX_LINES} steps.` };
    const inputs = lines.map((l) => (l.input == null ? null : JSON.stringify(l.input)));
    if (inputs.some((x) => x !== null && x.length > MAX_INPUT_CHARS)) return { ok: false, refusal: 'step_input_too_large', message: 'A step asks for more than a run can keep.' };
    // A retried request is the same run: one hold, one charge.
    const same = await this.env.DB.prepare('SELECT * FROM deck_area_batches WHERE idem_key = ?1').bind(input.idemKey).first<BatchRow>();
    if (same) {
      if (Number(same.created_by) !== input.userId || Number(same.deck_id) !== input.deckId) return { ok: false, refusal: 'idempotency_key_reused', message: 'That Idempotency-Key belongs to another run.' };
      return { ok: true, uid: same.uid, quote_microusd: Number(same.quote_microusd), reservation_uid: same.reservation_uid, replayed: true };
    }
    const busy = await this.env.DB.prepare(`SELECT uid FROM deck_area_batches WHERE deck_id = ?1 AND state IN ('queued','running','cancelling')`).bind(input.deckId).first<{ uid: string }>();
    if (busy) return { ok: false, refusal: 'deck_busy', message: 'This deck is already generating. Stop it or wait for it to finish.' };
    const quote = quoteOf(lines);
    const uid = crypto.randomUUID();
    let reservation: { uid: string; userId: number } | null = null;
    if (quote > 0) {
      const held = await reserveBatch(this.env, input.userId, quote, input.idemKey, uid);
      if (!held.ok) return { ok: false, refusal: held.refusal, message: 'Your AI allowance cannot hold this run.' };
      reservation = held.reservation;
    }
    // The run and its steps land together or not at all (one D1 batch is one
    // transaction): a replayed request never sees a run without its plan.
    // D1600: a retry is written only while its quote fits what its family has not charged of the first run's quote.
    const parentUid = input.parentBatchUid ?? null;
    const insertRun = this.env.DB.prepare(
      `INSERT INTO deck_area_batches (uid, deck_id, project_id, class, state, quote_uid, quote_microusd, reservation_uid, idem_key, created_by, parent_batch_uid)
       SELECT ?1, ?2, ?3, ?4, 'queued', ?5, ?6, ?7, ?8, ?9, ?10
        WHERE NOT EXISTS (SELECT 1 FROM deck_area_batches WHERE deck_id = ?2 AND state IN ('queued','running','cancelling'))
          AND NOT EXISTS (SELECT 1 FROM deck_area_batches WHERE idem_key = ?8)
          AND (?10 IS NULL OR ?6 <= (SELECT quote_microusd FROM deck_area_batches WHERE uid = ?10 AND deck_id = ?2)
            - (SELECT COALESCE(SUM(s.charged_microusd), 0) FROM deck_area_batch_steps s
                WHERE s.batch_uid IN (SELECT uid FROM deck_area_batches WHERE deck_id = ?2 AND (uid = ?10 OR parent_batch_uid = ?10))))`,
    ).bind(uid, input.deckId, input.projectId, input.cls, input.quoteUid ?? null, quote, reservation?.uid ?? null, input.idemKey, input.userId, parentUid);
    const insertSteps = lines.map((l, seq) => this.env.DB.prepare(
      `INSERT INTO deck_area_batch_steps (batch_uid, seq, card_uid, area_id, element, kind, task, model, quote_microusd, input)
       SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10 WHERE EXISTS (SELECT 1 FROM deck_area_batches WHERE uid = ?1)`,
    ).bind(uid, seq, l.card_uid ?? null, l.area_id ?? null, String(l.element), String(l.kind), l.task ?? null, l.model ?? null, Math.max(0, Math.ceil(Number(l.quote_microusd) || 0)), inputs[seq]));
    const wrote = await this.env.DB.batch([insertRun, ...insertSteps]).catch(() => null);
    if (!wrote || !Number(wrote[0]?.meta?.changes)) {
      // Another request with the same key won the race: that run is this one.
      // Its hold is the same keyed hold, so nothing is released.
      const raced = await this.env.DB.prepare('SELECT * FROM deck_area_batches WHERE idem_key = ?1').bind(input.idemKey).first<BatchRow>();
      if (raced && Number(raced.created_by) === input.userId && Number(raced.deck_id) === input.deckId) {
        return { ok: true, uid: raced.uid, quote_microusd: Number(raced.quote_microusd), reservation_uid: raced.reservation_uid, replayed: true };
      }
      // A hold no run holds (the deck was busy) is given back; the keyed hold
      // of a run under the same key is that run's, and stays.
      if (reservation && raced?.reservation_uid !== reservation.uid) await settleAiReservation(this.env, reservation, 0, true).catch(() => {});
      if (raced) return { ok: false, refusal: 'idempotency_key_reused', message: 'That Idempotency-Key belongs to another run.' };
      if (parentUid && !(await this.env.DB.prepare(`SELECT uid FROM deck_area_batches WHERE deck_id = ?1 AND state IN ('queued','running','cancelling')`).bind(input.deckId).first())) {
        return { ok: false, refusal: 'hold_exhausted', message: 'What is left of the first run\'s hold cannot cover this retry.' };
      }
      return { ok: false, refusal: 'deck_busy', message: 'This deck is already generating. Stop it or wait for it to finish.' };
    }
    return { ok: true, uid, quote_microusd: quote, reservation_uid: reservation?.uid ?? null, replayed: false };
  }

  async startBatch(uid: string, opts: { until?: number } = {}): Promise<BatchStatus | null> {
    const b0 = await this.batchRow(uid);
    if (!b0) return null;
    if (!ACTIVE.includes(b0.state)) return this.status(uid);
    await this.env.DB.prepare(`UPDATE deck_area_batches SET state = 'running', started_at = COALESCE(started_at, ?2) WHERE uid = ?1 AND state = 'queued'`).bind(uid, nowSql()).run();
    const parent = b0.reservation_uid ? { uid: b0.reservation_uid, userId: Number(b0.created_by) } : null;
    for (;;) {
      const b = (await this.batchRow(uid))!;
      if (b.state !== 'running') break;
      if (opts.until !== undefined && Date.now() >= opts.until) return this.status(uid);
      // D1551 (#3798): a line runs only once every line it is after (an ensemble's draft, or its drafts) has ended.
      // A line blocked on a step another driver is running is left to that driver, which claims it next.
      const step = await this.env.DB.prepare(READY_STEP).bind(uid).first<StepRow>();
      if (!step) break;
      // Claim the step; a driver that raced here claims nothing and looks for the next one.
      const claim = await this.env.DB.prepare(`UPDATE deck_area_batch_steps SET state = 'running', started_at = ?3 WHERE batch_uid = ?1 AND seq = ?2 AND state = 'waiting'`).bind(uid, step.seq, nowSql()).run();
      if (!Number(claim?.meta?.changes)) continue;
      if (parent) await extendAiReservation(this.env, parent).catch(() => false);
      const started = Date.now();
      const charged0 = await this.chargedSoFar(uid);
      await this.emit({ type: 'area_started', batch_uid: uid, seq: step.seq, card_uid: step.card_uid, area_id: step.area_id, element: step.element, model_label: modelLabel(step.model), state: 'running', charged_microusd: charged0, held_microusd: Number(b.quote_microusd) });
      let r: StepResult;
      try { r = await this.execute({ ...step, state: 'running' }, { batch: b, parentHold: parent }); }
      catch { r = { ok: false, charged_microusd: 0, error_code: 'step_threw' }; }
      if (!r.ok && r.error_code === STEP_SUPERSEDED) continue; // the driver whose call is out ends the step
      // Never more than the step's line: the quote stays the settled maximum.
      const charged = Math.min(Math.max(0, Math.ceil(Number(r.charged_microusd) || 0)), Number(step.quote_microusd));
      await this.env.DB.prepare(
        `UPDATE deck_area_batch_steps SET state = ?3, charged_microusd = ?4, model_used = ?5, fallback_used = ?6, usage_log_id = ?7, error_code = ?8, ended_at = ?9, result = ?10
          WHERE batch_uid = ?1 AND seq = ?2 AND state = 'running'`,
      ).bind(uid, step.seq, r.ok ? 'done' : 'failed', charged, r.model_used ?? step.model, r.fallback_used ? 1 : 0, r.usage_log_id ?? null, r.ok ? null : (r.error_code ?? 'step_failed'), nowSql(), resultJson(r)).run();
      const seconds = Math.round((Date.now() - started) / 100) / 10;
      const so = await this.chargedSoFar(uid);
      const base = { batch_uid: uid, seq: step.seq, card_uid: step.card_uid, area_id: step.area_id, element: step.element, model_label: modelLabel(r.model_used ?? step.model), seconds, cost_microusd: charged, charged_microusd: so, held_microusd: Number(b.quote_microusd) };
      if (r.ok) {
        await this.emit({ type: 'step_done', ...base, state: 'done' });
        if (r.variant !== undefined) await this.emit({ type: 'variant_ready', ...base, state: 'done', variant: r.variant });
      } else {
        await this.emit({ type: 'area_failed', ...base, state: 'failed' });
      }
    }
    return this.finish(uid);
  }

  private async chargedSoFar(uid: string): Promise<number> {
    const r = await this.env.DB.prepare('SELECT COALESCE(SUM(charged_microusd), 0) AS n FROM deck_area_batch_steps WHERE batch_uid = ?1').bind(uid).first<{ n: number }>();
    return Number(r?.n || 0);
  }

  /** Ends a run that has no step left to start: stops the waiting ones when cancelling, settles the parent once. */
  private async finish(uid: string): Promise<BatchStatus | null> {
    const b = await this.batchRow(uid);
    if (!b || !ACTIVE.includes(b.state)) return this.status(uid);
    const running = await this.env.DB.prepare(`SELECT COUNT(*) AS n FROM deck_area_batch_steps WHERE batch_uid = ?1 AND state = 'running'`).bind(uid).first<{ n: number }>();
    if (Number(running?.n || 0) > 0) return this.status(uid); // another driver is mid-step; it finishes the run
    if (b.state === 'cancelling') {
      await this.env.DB.prepare(`UPDATE deck_area_batch_steps SET state = 'stopped', ended_at = ?2 WHERE batch_uid = ?1 AND state = 'waiting'`).bind(uid, nowSql()).run();
    } else {
      const waiting = await this.env.DB.prepare(`SELECT COUNT(*) AS n FROM deck_area_batch_steps WHERE batch_uid = ?1 AND state = 'waiting'`).bind(uid).first<{ n: number }>();
      if (Number(waiting?.n || 0) > 0) return this.status(uid);
    }
    const charged = await this.chargedSoFar(uid);
    const done = await this.env.DB.prepare(`SELECT COUNT(*) AS n FROM deck_area_batch_steps WHERE batch_uid = ?1 AND state = 'done'`).bind(uid).first<{ n: number }>();
    const end: BatchState = b.state === 'cancelling' ? 'cancelled' : Number(done?.n || 0) > 0 ? 'done' : 'failed';
    const closed = await this.env.DB.prepare(`UPDATE deck_area_batches SET state = ?2, charged_microusd = ?3, settled_at = ?4 WHERE uid = ?1 AND state IN ('queued','running','cancelling')`)
      .bind(uid, end, charged, nowSql()).run();
    // Only the driver that closed the run settles it and says so: the others closed nothing.
    if (!Number(closed?.meta?.changes)) return this.status(uid);
    if (b.reservation_uid) {
      await settleAiReservation(this.env, { uid: b.reservation_uid, userId: Number(b.created_by) }, charged, charged === 0);
    }
    await this.emit({ type: 'batch_done', batch_uid: uid, state: end, charged_microusd: charged, held_microusd: Number(b.quote_microusd) });
    // D1510 (#3761): one Analytics Engine point per run, from the driver that closed it, and HQ's ceiling alerts.
    const st = await this.status(uid);
    if (st) {
      const started = Date.parse(`${String(b.created_at ?? '').replace(' ', 'T')}Z`);
      const seconds = Number.isFinite(started) ? Math.max(0, Math.round((Date.now() - started) / 1000)) : null;
      runPoint(this.env, {
        uid, deck_id: Number(b.deck_id), project_id: Number(b.project_id), class: b.class, runtime: b.runtime ?? null, state: end,
        quote_microusd: Number(b.quote_microusd), charged_microusd: charged, steps: st.steps.length,
        done: st.steps.filter((x) => x.state === 'done').length, failed: st.steps.filter((x) => x.state === 'failed').length, seconds,
      });
    }
    await noteCeilingAlerts(this.env).catch(() => null);
    return st;
  }

  async cancel(uid: string, userId: number): Promise<BatchStatus | null> {
    const b = await this.batchRow(uid);
    if (!b || Number(b.created_by) !== userId) return null;
    if (!ACTIVE.includes(b.state)) return this.status(uid);
    await this.env.DB.prepare(`UPDATE deck_area_batches SET state = 'cancelling' WHERE uid = ?1 AND state IN ('queued','running')`).bind(uid).run();
    // A run with no step in flight ends now; one mid-step ends when that step lands.
    return this.finish(uid);
  }

  async rebuild(uid: string): Promise<BatchStatus | null> {
    const b = await this.batchRow(uid);
    if (!b) return null;
    if (!ACTIVE.includes(b.state)) return this.status(uid);
    for (const s of (await this.steps(uid)).filter((x) => x.state === 'running')) {
      const row = b.reservation_uid
        ? await this.env.DB.prepare(// The answered row says the step ran; what it charged is every row under its ref (a busy retry's included).
          // D11108 part 3: a guard check's row (`guard_for`) is not an answer: it is written for a call the provider refused too.
          'SELECT id, model, fallback_used, (SELECT COALESCE(SUM(charged_microusd), 0) FROM ai_usage_logs WHERE reservation_uid = ?1 AND record_ref = ?2) AS charged_microusd FROM ai_usage_logs WHERE reservation_uid = ?1 AND record_ref = ?2 AND refusal IS NULL AND guard_for IS NULL ORDER BY id DESC LIMIT 1')
          .bind(b.reservation_uid, stepRecordRef(uid, s.seq)).first<any>()
        : null;
      if (row) {
        await this.env.DB.prepare(`UPDATE deck_area_batch_steps SET state = 'done', charged_microusd = ?3, model_used = ?4, fallback_used = ?5, usage_log_id = ?6, ended_at = ?7 WHERE batch_uid = ?1 AND seq = ?2 AND state = 'running'`)
          .bind(uid, s.seq, Math.min(Number(row.charged_microusd || 0), Number(s.quote_microusd)), row.model ?? s.model, Number(row.fallback_used) ? 1 : 0, Number(row.id), nowSql()).run();
      } else {
        // D11108 part 3: the marker is read in the write itself, so a call that leaves meanwhile is not missed.
        await this.env.DB.prepare(
          `UPDATE deck_area_batch_steps SET state = CASE WHEN call_key IS NULL THEN 'waiting' ELSE 'failed' END,
              started_at = CASE WHEN call_key IS NULL THEN NULL ELSE started_at END,
              error_code = CASE WHEN call_key IS NULL THEN error_code ELSE ?3 END,
              ended_at = CASE WHEN call_key IS NULL THEN NULL ELSE ?4 END
            WHERE batch_uid = ?1 AND seq = ?2 AND state = 'running'`,
        ).bind(uid, s.seq, OUTCOME_UNKNOWN, nowSql()).run();
      }
    }
    return this.status(uid);
  }
}

/**
 * The run's ONE parent hold, keyed by the request's Idempotency-Key, so a
 * retried request takes no second hold (D844's keyed hold).
 */
export async function reserveBatch(env: Env, userId: number, quoteMicrousd: number, idemKey: string, batchUid: string) {
  const held = await reserveAiBudget(env, userId, quoteMicrousd, new Date(), {
    idempotencyKey: `deck-batch:${idemKey}`,
    context: { operation: 'deck.generate', surface: 'ai', executionId: batchUid },
  });
  if (!held.ok) return { ok: false as const, refusal: held.refusal as string };
  return { ok: true as const, reservation: held.reservation, replayed: 'replayed' in held && held.replayed === true };
}
