/**
 * D5586 part 6 (#5586): the provider reader #5570's `reconcile` asks what a provider actually runs for a lease (the
 * owner's answer E1, 2026-11-28). It starts with Cloudflare only, read through a binding the Worker already has:
 * `AGENT_TASK`, the agent-task Workflow whose instance id is the run uid (`agents/doRuntime.ts`).
 *
 *   instance queued, running, waiting, paused or pausing   `running`  the slot stays admitted
 *   instance complete, errored or terminated               `gone`     the slot is released and billed once
 *   anything else, no instance, no binding, a throw        `unknown`  the slot keeps its place (D5570 part 2)
 *
 * Every other provider (`azure`, `gcp`, `aws`, `byoc`) is `unknown` and keeps its slot: nothing reads them yet.
 *
 * NOT ZERO. No record prices a Workflow run, so the measured cost is always `unavailable`; #5570 then charges the
 * lease's reserve, marked not measured (D5586 §1). A swarm ticket's lease is keyed by the ticket uid, which names no
 * Workflow instance, so it reads `unknown` and settles through the swarm as before.
 */
import type { Env } from '../../types';
import type { ProviderObservation, ProviderStateReader } from './workspaceAdmission';

const UNKNOWN: ProviderObservation = Object.freeze({ state: 'unknown', measured_microusd: 'unavailable' });
const RUNNING = new Set(['queued', 'running', 'waiting', 'paused', 'waitingForPause']);
const GONE = new Set(['complete', 'errored', 'terminated']);

/** A Workflow instance status as a provider observation. */
export function observeWorkflowStatus(status: unknown): ProviderObservation {
  if (typeof status !== 'string') return UNKNOWN;
  if (RUNNING.has(status)) return { state: 'running', measured_microusd: 'unavailable' };
  if (GONE.has(status)) return { state: 'gone', measured_microusd: 'unavailable' };
  return UNKNOWN;
}

/** The reader the coordinator hands `createAdmissionControl`. It never throws. */
export function cloudflareProviderReader(env: Partial<Pick<Env, 'AGENT_TASK'>> | undefined): ProviderStateReader {
  return async (lease) => {
    if (lease?.provider !== 'cloudflare' || !env?.AGENT_TASK) return UNKNOWN;
    try {
      const instance = await env.AGENT_TASK.get(lease.run_uid);
      const s = await instance.status();
      return observeWorkflowStatus(s?.status);
    } catch {
      return UNKNOWN;
    }
  };
}
