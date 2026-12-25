/**
 * D1502 part 2 (#3753, deck v2 A3a): the step executor every deck generation
 * run uses by default — one step of the plan, run under the run's ONE parent
 * hold.
 *
 *   1. Wait for a slot from the account's `AiGovernor` (per-kind throttles, two
 *      runs per account, a token bucket per model).
 *   2. Run the step through `aiRouter.run` with `parentHold` (no hold of its
 *      own), `idempotencyKey` and `executionId`, and `rail.record =
 *      stepRecordRef(…)`, so its usage rows name the parent and the step.
 *   3. A busy model (429, 503 or 3040) backs off with jitter and retries; then
 *      the step falls back within the same tier (the element's other
 *      suggestions, D1503's `chain`) and records `fallback_used`. Any other
 *      refusal (a guard block, an invalid input, a spent allowance) ends the
 *      step: it is not a model's to answer. D1600 (#3879): at most
 *      `MAX_AREA_RETRIES` (3) automatic retries in all, counted across the
 *      fallback; then the step fails `model_busy`. Each try runs under its own
 *      Idempotency-Key and the step's one record ref (4.), so a retry never
 *      settles a hold of its own: the run charges the step once, when it lands.
 *      D11108 part 3: a new key is minted only after the provider is KNOWN to
 *      have refused the last one. A call whose answer never came (a timeout, a
 *      500, no status) may have run: the step stops as `outcome_unknown`, with
 *      no retry and no other model, until the founder retries the area. The key
 *      is on the step's row (`call_key`) while the call is out, so a restart
 *      does not send it again either, and two drivers send it once.
 *   4. What the step charged is what its usage rows say (`charged_microusd`
 *      summed by `record_ref` under the parent); the run clamps it to the
 *      step's line of the quote.
 *
 * A step with no task (a check the Worker does itself) runs no model and is free.
 */
import type { Env } from '../../types';
import { resultUnknown, run as aiRun, type RunOptions, type RunResult } from '../aiRouter';
import { admissionOn } from '../aiAdmission';
import { ELEMENT_ROUTES, GRID_PAGE } from './elementModels';
import { MAX_AREA_RETRIES, MAX_BUSY_RETRIES, backoffMs, governorFor, isBusy, waitForSlot, type GovernorClient } from './aiGovernor';
import { OUTCOME_UNKNOWN, STEP_SUPERSEDED, stepRecordRef, type StepExecutor, type StepResult, type StepRow } from './genRuntime';
import { pipelineStep } from './imageDraw';
import { afterOf, refineMessages, wordsOf } from './ensembles';
import { judgeArea } from './judge';
import { readChoice } from '../ai/decide';
import { AI_SURFACE } from '../aiSurfaces';

export type ExecutorDeps = {
  run?: (env: Env, opts: RunOptions) => Promise<RunResult>;
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
  governor?: GovernorClient;
  /** Told before each automatic retry of a busy model ("Busy, retrying"): the step's retry number (1 to `MAX_AREA_RETRIES`) and the wait. */
  onBusy?: (step: StepRow, attempt: number, ms: number) => void | Promise<void>;
};

const STEP_INPUT_KEYS = ['text', 'messages', 'systemPrompt', 'maxTokens', 'temperature', 'draw', 'drawJob', 'images', 'guardText'] as const;

function inputOf(step: StepRow): Record<string, unknown> {
  if (!step.input) return {};
  try { const v = JSON.parse(step.input); return v && typeof v === 'object' && !Array.isArray(v) ? v : {}; } catch { return {}; }
}

/** The same-tier candidates: the step's model, then the element's other suggestions; [undefined] lets the route choose. */
export function candidatesFor(step: Pick<StepRow, 'model' | 'element' | 'kind'>): Array<string | undefined> {
  const chain = ELEMENT_ROUTES[step.element]?.chain ?? [];
  const out: Array<string | undefined> = [];
  for (const m of [step.model, ...chain]) if (m && !out.includes(m)) out.push(m);
  return out.length ? out : [undefined];
}

/** D1512 (#3764): a stored deck image as a run's result names it: its uid, file URL, size, alt and model. */
export const storedView = (row: any) => ({
  uid: String(row.uid), url: `/api/decks/images/${row.uid}/file`, width: row.width == null ? null : Number(row.width),
  height: row.height == null ? null : Number(row.height), alt: row.alt ?? '', model: row.model ?? null,
  charged_microusd: row.charged_microusd == null ? null : Number(row.charged_microusd),
});

/** What the run's answer is, as the proposal the step leaves: text, or an image's reference. */
function variantOf(r: RunResult): unknown {
  if (r.image) return { image: r.image };
  return { text: r.output ?? '' };
}

async function chargedFor(env: Env, parentUid: string | null, ref: string): Promise<number> {
  if (!parentUid) return 0;
  const row = await env.DB.prepare('SELECT COALESCE(SUM(charged_microusd), 0) AS n FROM ai_usage_logs WHERE reservation_uid = ?1 AND record_ref = ?2')
    .bind(parentUid, ref).first<{ n: number }>().catch(() => null);
  return Number(row?.n || 0);
}

/**
 * D11108 part 3: whether a failed run left a call unanswered. A 503 is a "busy" answer here (D1600) and may be retried,
 * except while the admission ledger is on: it keeps the room of every 5xx, so nothing may follow one (D10617 §6).
 */
const unanswered = (env: Env, r: RunResult): boolean =>
  !r.ok && (r.attempts ?? []).some((a) => a.called && resultUnknown(a) && (!isBusy(a) || (admissionOn(env) && a.code !== 3040)));

/**
 * D11108 part 3: runs `call` with its key on the step's row, so at most one call of a step is out at a time. The claim is
 * one conditional write: it takes the row only while this driver's own last key, or none, is on it. The key comes off when
 * the provider is known to have refused; it stays on after an answer and after silence. `lost.yes` says another driver has
 * the step's call out, or the step has ended: nothing was sent, and this driver must not end the step.
 */
function claimed(env: Env, step: StepRow, run: NonNullable<ExecutorDeps['run']>, lost: { yes: boolean }) {
  let mine = '';
  return async (opts: RunOptions): Promise<RunResult> => {
    const key = String(opts.idempotencyKey);
    const took = await env.DB.prepare(
      `UPDATE deck_area_batch_steps SET call_key = ?3 WHERE batch_uid = ?1 AND seq = ?2 AND state = 'running' AND (call_key IS NULL OR call_key = ?4)`,
    ).bind(step.batch_uid, step.seq, key, mine).run();
    if (!Number(took?.meta?.changes)) { lost.yes = true; throw new Error(STEP_SUPERSEDED); }
    mine = key;
    const r = await run(env, opts);
    if (!r.ok && !unanswered(env, r) && !(r.refusal === 'step_replayed' && r.replayedStatus !== 'refunded')) {
      await env.DB.prepare('UPDATE deck_area_batch_steps SET call_key = NULL WHERE batch_uid = ?1 AND seq = ?2 AND call_key = ?3')
        .bind(step.batch_uid, step.seq, key).run();
    }
    return r;
  };
}

const sleepReal = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export function stepExecutor(env: Env, deps: ExecutorDeps = {}): StepExecutor {
  const sleep = deps.sleep ?? sleepReal;
  const random = deps.random ?? Math.random;
  const execute = async (step: StepRow, ctx: Parameters<StepExecutor>[1], run: ReturnType<typeof claimed>): Promise<StepResult> => {
    if (!step.task) return { ok: true, charged_microusd: 0, model_used: null };
    const account = Number(ctx.batch.created_by);
    const ref = stepRecordRef(step.batch_uid, step.seq);
    const parentUid = ctx.parentHold?.uid ?? null;
    const gov = deps.governor ?? governorFor(env, account);
    const lease = await waitForSlot(gov, { account, run: step.batch_uid, kind: step.kind, model: step.model }, { sleep }).catch(() => null);
    if (!lease) return { ok: false, charged_microusd: await chargedFor(env, parentUid, ref), error_code: 'governor_unavailable' };
    const input = inputOf(step);
    const passed: Partial<RunOptions> = {};
    for (const k of STEP_INPUT_KEYS) if (input[k] !== undefined) (passed as any)[k] = input[k];
    const option = typeof input.option === 'string' ? input.option : (ELEMENT_ROUTES[step.element]?.option ?? null);
    // D1551 (#3798): the ensembles' second calls read what their drafts wrote.
    const afterRows = async () => {
      const seqs = afterOf(input);
      if (!seqs.length) return [] as StepRow[];
      const rows = await env.DB.prepare('SELECT * FROM deck_area_batch_steps WHERE batch_uid = ?1 AND seq IN (SELECT value FROM json_each(?2)) ORDER BY seq')
        .bind(step.batch_uid, JSON.stringify(seqs)).all<StepRow>();
      return (rows.results || []) as StepRow[];
    };
    if (step.kind === 'refine') {
      // A refine whose draft wrote nothing runs nothing and is free; the draft's own failure stands.
      const [draft] = await afterRows();
      const words = draft && draft.state === 'done' ? wordsOf(draft.result) : null;
      const refine = input.refine as { label: string; limit: number; voice: string; card: string } | undefined;
      if (!words || !refine) { await gov.release(lease.id).catch(() => {}); return { ok: false, charged_microusd: 0, error_code: 'draft_missing' }; }
      const m = refineMessages(refine, words);
      passed.systemPrompt = m.systemPrompt;
      passed.messages = [{ role: 'user', content: m.user }];
    }
    if (step.kind === 'judge') {
      try {
        const drafts = (await afterRows()).sort((a, b) => Number(inputOf(a).variant ?? 0) - Number(inputOf(b).variant ?? 0));
        const judge = (input.judge ?? {}) as { element?: string; source?: string | null };
        const variants = drafts.map((d, i) => ({ n: i + 1, state: d.state === 'done' ? 'ready' as const : 'failed' as const, payload: { kind: 'text', after: wordsOf(d.result) ?? '' } }));
        let usageLogId: number | null = null;
        const out = await judgeArea({
          // Inside the run's one hold (AUTO-5): the judge's line of the quote is its whole budget.
          perJudgeMicrousd: Number(step.quote_microusd), budgetMicrousd: Number(step.quote_microusd),
          decide: async (q) => {
            // The same `run` as every other step, so the judge is metered, idempotent and under the parent hold.
            const r = await run({
              task: 'module_decision' as RunOptions['task'], userId: account, model: q.model, surface: AI_SURFACE.raisePitch,
              rail: { page: GRID_PAGE, option, record: ref }, parentHold: ctx.parentHold ?? undefined,
              idempotencyKey: `${ref}:judge`, executionId: step.batch_uid,
              specialist: { operation: 'decision', questions: { [q.key]: { type: 'choice', instructions: q.instructions, criteria: q.options } } },
              text: q.text,
            } as RunOptions);
            const charged_microusd = await chargedFor(env, parentUid, ref);
            if (!r.ok) return { ok: false as const, result: r, charged_microusd };
            usageLogId = r.usageLogId ?? null;
            return { ok: true as const, answer: readChoice(r.output, q.key, Object.keys(q.options)), model: r.usage?.model ?? q.model, usageLogId, charged_microusd };
          },
        }, { element: String(judge.element ?? step.element), source: judge.source ?? null, variants: variants as any, seed: `${step.batch_uid}:${step.seq}`, generators: drafts.map((d) => d.model_used ?? d.model) });
        const charged = await chargedFor(env, parentUid, ref);
        if (out.state !== 'ranked') return { ok: false, charged_microusd: charged, error_code: out.refusal.code, model_used: out.model ?? step.model };
        return {
          ok: true, charged_microusd: charged, model_used: out.model, usage_log_id: usageLogId,
          variant: { judge: { best: out.judgement.best, of: out.judgement.of, score: out.judgement.score, clears: out.judgement.clears, ranking: out.judgement.ranking } },
        };
      } finally {
        await gov.release(lease.id).catch(() => {});
      }
    }
    let last: RunResult | null = null;
    let fellBack = false;
    // D1505 (#3756): an image step is the image pipeline, not a bare draw:
    // expand, draw at its size and seed, check, style, alt. A refused image
    // settles at zero and is redrawn once; nothing unchecked leaves the step.
    if (step.task === 'deck_image') {
      try {
        let n = 0;
        const d = (passed.draw && typeof passed.draw === 'object' ? passed.draw : {}) as { width?: number; height?: number };
        const r = await pipelineStep(env, {
          userId: account, projectId: Number(ctx.batch.project_id), deckId: Number(ctx.batch.deck_id) || null, cardUid: step.card_uid, area: step.area_id,
          base: String(passed.text ?? ''), draw: { ...passed, task: 'deck_image', userId: account, ...(step.model ? { model: step.model } : {}) } as RunOptions,
          model: step.model, size: d.width && d.height ? { width: d.width, height: d.height } : null,
          parentHold: ctx.parentHold ?? null, rail: { page: GRID_PAGE, option, record: ref },
          // D1512 (#3764): the area's variant, and the ask the stored proposal answers.
          variant: Number(input.variant) || 0,
          store: input.store && typeof input.store === 'object' ? input.store as any : null,
          run: (o) => run({ ...o, userId: account, parentHold: ctx.parentHold ?? undefined, idempotencyKey: `${ref}:p${n++}`, executionId: step.batch_uid, rail: { page: GRID_PAGE, option, record: ref } }),
        });
        const charged = await chargedFor(env, parentUid, ref);
        if (!r.ok) return { ok: false, charged_microusd: charged, error_code: r.code };
        return {
          ok: true, charged_microusd: charged, model_used: r.model, usage_log_id: r.usage_log_id,
          // D1512: the stored proposal, never the bytes (a run's result is JSON, at most MAX_RESULT_CHARS).
          variant: { image: r.stored ? storedView(r.stored) : null, alt: r.alt, seed: r.seed, variant_index: r.variant_index, pipeline_uid: r.pipeline_uid, steps: r.steps, qa: r.qa, refused: r.refused },
        };
      } finally {
        await gov.release(lease.id).catch(() => {});
      }
    }
    // D1600: the step's automatic retries, counted across the fallback; at `MAX_AREA_RETRIES` it stops.
    let retries = 0;
    let exhausted = false;
    try {
      const candidates = candidatesFor(step);
      for (let i = 0; i < candidates.length; i++) {
        const model = candidates[i];
        let busy = false;
        let replayed = false;
        for (let attempt = 0; attempt <= MAX_BUSY_RETRIES; attempt++) {
          const r = await run({
            ...passed,
            task: step.task as RunOptions['task'],
            userId: account,
            ...(model ? { model } : {}),
            parentHold: ctx.parentHold ?? undefined,
            idempotencyKey: `${ref}:${i}:${attempt}`,
            executionId: step.batch_uid,
            rail: { page: GRID_PAGE, option, record: ref },
          });
          if (r.ok) {
            return {
              ok: true, charged_microusd: await chargedFor(env, parentUid, ref),
              model_used: r.usage?.model ?? model ?? null, fallback_used: fellBack || !!r.usage?.fallback_used,
              usage_log_id: r.usageLogId ?? null, variant: variantOf(r),
            };
          }
          last = r;
          // D11108 part 3: this key's call is on the ledger. Known to have used nothing: the next key may ask. Else it may have run.
          if (r.refusal === 'step_replayed' && r.replayedStatus === 'refunded') { replayed = true; continue; }
          if (r.refusal === 'step_replayed' || unanswered(env, r)) return { ok: false, charged_microusd: await chargedFor(env, parentUid, ref), error_code: OUTCOME_UNKNOWN, fallback_used: fellBack };
          replayed = false;
          busy = (r.attempts ?? []).some((a) => a.called && isBusy(a));
          if (!busy) break;
          if (attempt >= MAX_BUSY_RETRIES || retries >= MAX_AREA_RETRIES) break;
          retries++;
          const ms = backoffMs(attempt, random);
          await deps.onBusy?.(step, retries, ms);
          await sleep(ms);
        }
        if (busy && retries >= MAX_AREA_RETRIES) { exhausted = true; break; }
        // A refusal that is not a model's (guard, input, allowance) ends the step; a busy or failed model falls back.
        if (!busy && !replayed && last && last.refusal !== 'all_models_failed') break;
        fellBack = true;
      }
    } finally {
      await gov.release(lease.id).catch(() => {});
    }
    return { ok: false, charged_microusd: await chargedFor(env, parentUid, ref), error_code: exhausted ? 'model_busy' : (last?.refusal ?? 'step_failed'), fallback_used: fellBack };
  };
  return async (step, ctx) => {
    const lost = { yes: false };
    try {
      return await execute(step, ctx, claimed(env, step, deps.run ?? aiRun, lost));
    } catch (e) {
      if (lost.yes) return { ok: false, charged_microusd: 0, error_code: STEP_SUPERSEDED };
      throw e;
    }
  };
}
