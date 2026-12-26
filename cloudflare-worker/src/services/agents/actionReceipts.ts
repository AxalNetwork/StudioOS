/**
 * D10616 (#10616): one receipt for every attempt an agent or an assistant makes to use a tool, and the revision of the
 * policy that decided it.
 *
 *   allow   the call was made, or the proposal may be saved (`save_allowed`, written before the save).
 *   hold    nothing was sent: what the task was admitted on no longer stands (a grant or an approval withdrawn, a tool's
 *           definition changed, a sponsor or an agent gone), a limit asks to wait, or the policy cannot be read.
 *   refuse  nothing was sent: this caller was never allowed this.
 *
 * STORED as one `activity_logs` line (`action_receipt`) under the member the call runs for: the decision, its fixed
 * code, the stage that decided, the tool, the policy revision and the correlation id (the MCP call's execution id, or the
 * agent run's uid with the read's number). Never an argument, a result, a returned sentence, a name the caller made up,
 * a server's address or a credential: `receiptOf` copies only the fields below, each held to a closed shape.
 *
 * A receipt records a decision. It is never read to make one, so an earlier `allow` gives nothing to a later call.
 */
import type { Env } from '../../types';
import { logActorAct } from '../actorLog';

export type Decision = 'allow' | 'hold' | 'refuse';
/** Raised when what a decision reads changes, so receipts written under different rules are told apart. */
export const ACTION_POLICY_VERSION = 1;
export const RECEIPT_ACTION = 'action_receipt';

export type ReceiptStage = 'listing' | 'input' | 'identity' | 'scope' | 'company' | 'limit' | 'authority' | 'definition' | 'output' | 'effect';
export type Receipt = {
  decision: Decision; code: string; stage: ReceiptStage; surface: 'mcp' | 'agent';
  /** The registered or approved tool's name; null when the name asked for is not one of them. */
  tool: string | null; tool_revision: string | null; policy_revision: string; correlation_id: string; step: number | null; agent_uid: string | null;
};

const CODE = /^[a-z][a-z0-9_]{0,63}$/;
const TOOL = /^[A-Za-z0-9_.\-/]{1,64}$/;
const ID = /^[A-Za-z0-9_-]{1,80}$/;
const REVISION = /^[A-Za-z0-9.]{1,64}$/;
const shaped = (v: unknown, re: RegExp): string | null => (typeof v === 'string' && re.test(v) ? v : null);

/** Only the closed fields, each in its shape. A value outside it is left out, never copied. */
export function receiptOf(r: Receipt): Record<string, unknown> {
  return {
    v: ACTION_POLICY_VERSION, decision: r.decision, code: shaped(r.code, CODE) ?? 'unspecified', stage: r.stage, surface: r.surface,
    tool: shaped(r.tool, TOOL), tool_revision: shaped(r.tool_revision, REVISION), policy_revision: shaped(r.policy_revision, REVISION),
    correlation_id: shaped(r.correlation_id, ID), step: Number.isSafeInteger(r.step) ? r.step : null, agent_uid: shaped(r.agent_uid, ID),
  };
}

/** Best effort, as every activity line is: a line that cannot be written never turns a refusal into a call. */
export async function recordReceipt(env: Env, user: { id: number; email?: string | null }, r: Receipt): Promise<void> {
  await logActorAct(env, user, RECEIPT_ACTION, receiptOf(r));
}

/** JSON with sorted keys, so equal policies print equal. */
function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o).sort().map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`).join(',')}}`;
  }
  return JSON.stringify(v ?? null);
}

/** The revision of the policy that decided: a digest of what it read. The parts themselves are never stored. */
export async function policyRevision(parts: Record<string, unknown>): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonical({ ...parts, v: ACTION_POLICY_VERSION })));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('').slice(0, 16);
}

