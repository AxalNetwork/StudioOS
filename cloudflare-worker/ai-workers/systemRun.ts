/**
 * D765 (#2090), D720 §6 — a queue job no member started runs as a SYSTEM call:
 * through the router as `userId 0`, so it is logged at cost in
 * `ai_usage_logs` and charged to no member. These jobs called
 * `env.AI.run('@cf/meta/llama-3.1-8b-instruct')` directly before, so no row
 * recorded them at all, on a model Cloudflare marks deprecated.
 *
 * The answer keeps Workers AI's `{ response }` shape, so each job's parsing
 * and its fallback on an empty answer are unchanged; a refusal of a call with no key (`op`) reads as empty.
 *
 * D1478 §3937 fix 14: each job names its route, and none of them is the 8B —
 * `system_job` (valuation, equity, deal scoring), `system_legal` (the LPA) and
 * `system_review` (traction).
 *
 * D11108 part 4 (#11108): a job that gives its key (`op`) makes its call once. The call is on `system_ai_calls`
 * before it goes out, and:
 *   · answered: every later delivery of that job reads the stored answer and calls nothing;
 *   · refused, with the provider having done nothing: `SystemCallRefused`. A later delivery may ask again;
 *   · no answer, or another delivery's call still out: `SystemCallUnconfirmed`. Nothing is sent again and no other
 *     model is tried.
 * Both are `SystemCallUnanswered`: a job must not write its defaults as if the model had said them.
 */
import type { Env } from '../src/types';
import { resultUnknown, run } from '../src/services/aiRouter';

type Message = { role: 'system' | 'user' | 'assistant'; content: string };

export type SystemTask = 'system_job' | 'system_legal' | 'system_review';

/** The job's model call has no answer to give. */
export class SystemCallUnanswered extends Error {}
/** It may have run, or it could not be put on record and was not made. */
export class SystemCallUnconfirmed extends SystemCallUnanswered {}
/** It was refused and did not run. A later delivery may ask again. */
export class SystemCallRefused extends SystemCallUnanswered {}

/** How long a call's row is kept: longer than a queue message lives. */
export const SYSTEM_CALL_KEEP_DAYS = 14;

type SystemInput = { messages: Message[]; max_tokens: number; task?: SystemTask; /** The job's own key, the same on every delivery of it. */ op?: string | null };

export async function systemRun(env: Env, input: SystemInput): Promise<{ response: string }> {
  const task = input.task ?? 'system_job';
  const call = { task, userId: 0, messages: input.messages, maxTokens: input.max_tokens };
  if (!input.op) {
    const r = await run(env, call);
    return { response: r.ok ? String(r.output ?? '') : '' };
  }
  const id = crypto.randomUUID();
  let mine: { tries: number } | null;
  try {
    await env.DB.prepare("DELETE FROM system_ai_calls WHERE datetime(started_at) < datetime('now', ?)").bind(`-${SYSTEM_CALL_KEEP_DAYS} days`).run();
    mine = await env.DB.prepare(
      `INSERT INTO system_ai_calls (op_key, task, state, run) VALUES (?, ?, 'out', ?)
       ON CONFLICT (op_key) DO UPDATE SET state = 'out', run = excluded.run, tries = tries + 1, started_at = datetime('now'), updated_at = datetime('now')
         WHERE system_ai_calls.state = 'refused'
       RETURNING tries`,
    ).bind(input.op, task, id).first<{ tries: number }>();
    if (!mine) {
      const was = await env.DB.prepare('SELECT state, answer FROM system_ai_calls WHERE op_key = ?').bind(input.op).first<{ state: string; answer: string | null }>();
      if (was?.state === 'answered') return { response: String(was.answer ?? '') };
    }
  } catch (e) { throw new SystemCallUnconfirmed('The model call could not be put on record, so it was not made.', { cause: e }); }
  if (!mine) throw new SystemCallUnconfirmed('An earlier delivery of this job made the model call and its answer is not recorded. Nothing was sent again.');

  const end = async (state: 'answered' | 'refused' | 'unknown', answer: string | null) => {
    await env.DB.prepare("UPDATE system_ai_calls SET state = ?, answer = ?, updated_at = datetime('now') WHERE op_key = ? AND run = ? AND state = 'out'")
      .bind(state, answer, input.op, id).run();
  };
  let r: Awaited<ReturnType<typeof run>>;
  try { r = await run(env, { ...call, idempotencyKey: `${input.op}:${mine.tries}`, stopWhenUnknown: true }); }
  catch (e) {
    await end('unknown', null).catch(() => {}); // left 'out', it reads the same to the next delivery
    throw new SystemCallUnconfirmed('The model call ended without an answer.', { cause: e });
  }
  if (!r.ok && (r.refusal === 'step_replayed' || (r.attempts ?? []).some((a) => a.called && resultUnknown(a)))) {
    await end('unknown', null).catch(() => {});
    throw new SystemCallUnconfirmed('The model call was sent and never answered. It is not sent again.');
  }
  const response = r.ok ? String(r.output ?? '') : null;
  // The answer is in hand, so a row that cannot take it does not stop the job. The row then stays 'out', and a later delivery sends nothing.
  await end(response === null ? 'refused' : 'answered', response).catch(() => console.warn('[systemRun] answer_not_recorded', task));
  if (response === null) throw new SystemCallRefused('The model call was refused and did not run.');
  return { response };
}
