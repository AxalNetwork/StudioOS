/**
 * D1496 part 5 (#3844, of #3727; owner Q3 = A) — a team agent may read
 * through its sponsor's approved read tools (D852), and only those.
 *
 * GRANTS. `POST /api/teams/:scope/:id/agents` takes `tool_grants: [{
 * integration_uid, tool }]`. `checkGrants` accepts each only when the server is
 * the SPONSOR's own custom MCP connection (`customRowFor` binds `user_id`), it
 * is connected, and the tool is approved and pinned to the schema the sponsor
 * saw (`grantableTools`). D852 approves only read-annotated tools, and the one
 * write a connection may hold (D1343's mail send) never qualifies.
 *
 * READS. The sponsor names the reads a run makes (`tool_reads`), at most
 * `MAX_TOOL_READS` (5, `MAX_TOOL_CALLS_PER_TURN`); the model chooses none.
 * Each read is re-checked against the grant and the connection now, runs
 * through `callCustomTool` inside `meteredCall` (D844), and its result is cut
 * to `TOOL_RESULT_MAX` (8,192 UTF-8 bytes, cut on a whole character, D10416). Before
 * the call its arguments are checked against the tool's approved input schema
 * (`integrations/mcpArgs.ts`); a read that does not fit is refused 400 and nothing
 * is sent. The results enter the prompt only through
 * `toolResultsForModel`, the untrusted-data wrapper Eadwyn's tools use.
 *
 * DISCONNECT. A granted server that is gone, not connected, or whose tool is no
 * longer approved at its pinned schema (D852 drift) pauses the agent with
 * `tool_disconnected`, and the run is 409 `tool_disconnected` with `{ server:
 * { uid, name } }`. Nothing is called.
 *
 * Never logged: a tool's arguments or its result. Each read tried leaves one receipt (D10616, `actionReceipts.ts`).
 */
import { agentMcpAuthority, allowlistRefusal } from './allowlists';
import { planOk } from './modelOffers';
import type { Env, User } from '../../types';
import type { IntegrationRow } from '../../integrations/registry';
import { CustomMcpError, callCustomTool, configOf, customMcpEnabled, customRowFor, grantableTools, isConnectionUid, type CustomDeps } from '../../integrations/customMcp';
import { MAX_TOOL_CALLS_PER_TURN, toolResultsForModel, type EadwynToolResult } from '../eadwynTools';
import { meteredCall } from '../metering';
import { jsonBytes, MCP_ARGS_MAX_BYTES } from '../../integrations/mcpArgs';
import { policyRevision, recordReceipt, type Decision, type ReceiptStage } from './actionReceipts';
import { maySponsor, scopeOfAgent, type AgentRow } from './teams';

export const MAX_TOOL_READS = MAX_TOOL_CALLS_PER_TURN;
export const TOOL_RESULT_MAX = 8 * 1024;
export const MAX_GRANTS = 25;
/** The metered operation of an agent's read through a member's own server. Free in v1, like every MCP read (D844). */
export const AGENT_TOOL_OPERATION = 'agent.custom_tool_read';

export type ToolGrant = { integration_uid: string; tool: string };
export type ToolRead = { integration_uid: string; tool: string; arguments: Record<string, unknown> };
type No = { ok: false; status: number; code: string; message: string; extra?: Record<string, unknown> };
const no = (status: number, code: string, message: string, extra?: Record<string, unknown>): No => ({ ok: false, status, code, message, ...(extra ? { extra } : {}) });

export function grantsOf(json: string): ToolGrant[] {
  try {
    const v = JSON.parse(json);
    return Array.isArray(v) ? v.filter((t) => t && typeof t.integration_uid === 'string' && typeof t.tool === 'string')
      .map((t) => ({ integration_uid: t.integration_uid, tool: t.tool })) : [];
  } catch { return []; }
}

const serverOf = (uid: string, row: Pick<IntegrationRow, 'display_name'> | null) => ({ uid, name: row?.display_name || 'Your MCP server' });

const ARGS_INVALID = 'The read\'s arguments do not fit the input the tool was approved with, so nothing was sent.';

const NOT_APPROVED = 'Only read tools you approved on your own connected MCP servers can be given to an agent.';

/** The grants an add may store, or 422 `tool_not_approved`. `undefined` and `[]` grant nothing. */
export async function checkGrants(env: Env, sponsorId: number, raw: unknown): Promise<{ ok: true; grants: ToolGrant[] } | No> {
  if (raw === undefined || raw === null || (Array.isArray(raw) && raw.length === 0)) return { ok: true, grants: [] };
  if (!Array.isArray(raw) || raw.length > MAX_GRANTS) return no(422, 'tool_not_approved', NOT_APPROVED);
  if (!customMcpEnabled(env)) return no(422, 'tool_not_approved', NOT_APPROVED);
  const out: ToolGrant[] = [];
  const rows = new Map<string, IntegrationRow | null>();
  for (const g of raw) {
    const uid = g && typeof g === 'object' ? (g as any).integration_uid : null;
    const tool = g && typeof g === 'object' ? (g as any).tool : null;
    if (!isConnectionUid(uid) || typeof tool !== 'string' || !tool) return no(422, 'tool_not_approved', NOT_APPROVED);
    // The sponsor's own: `customRowFor` binds user_id, so another member's server is not found.
    if (!rows.has(uid)) rows.set(uid, await customRowFor(env, sponsorId, uid));
    const row = rows.get(uid);
    const offer = row ? grantableTools(row) : null;
    if (!row || !offer || !offer.connected || !offer.tools.includes(tool)) return no(422, 'tool_not_approved', NOT_APPROVED, { integration_uid: uid, tool });
    if (!out.some((x) => x.integration_uid === uid && x.tool === tool)) out.push({ integration_uid: uid, tool });
  }
  return { ok: true, grants: out };
}

/** The granted tools as the profile shows them: each with its server's name and whether it can be read now. */
export async function grantsView(env: Env, a: Pick<AgentRow, 'tool_grants_json' | 'sponsor_user_id'>) {
  const out: { integration_uid: string; tool: string; server: { uid: string; name: string }; status: 'connected' | 'disconnected' }[] = [];
  const rows = new Map<string, IntegrationRow | null>();
  for (const g of grantsOf(a.tool_grants_json)) {
    if (!rows.has(g.integration_uid)) {
      let row: IntegrationRow | null = null;
      try { row = await customRowFor(env, a.sponsor_user_id, g.integration_uid); } catch { row = null; }
      rows.set(g.integration_uid, row);
    }
    const row = rows.get(g.integration_uid) ?? null;
    const offer = row ? grantableTools(row) : null;
    out.push({ ...g, server: serverOf(g.integration_uid, row), status: offer && offer.connected && offer.tools.includes(g.tool) ? 'connected' : 'disconnected' });
  }
  return out;
}

/** The run's `tool_reads`, shaped: an array of granted reads, at most five. */
export function cleanReads(raw: unknown, grants: ToolGrant[]): { ok: true; reads: ToolRead[] } | No {
  if (raw === undefined || raw === null) return { ok: true, reads: [] };
  if (!Array.isArray(raw)) return no(400, 'invalid_tool_reads', 'Tool reads are a list of { integration_uid, tool, arguments }.');
  if (raw.length > MAX_TOOL_READS) return no(422, 'too_many_tool_reads', `An agent reads through at most ${MAX_TOOL_READS} tools in one run.`);
  const reads: ToolRead[] = [];
  for (const r of raw) {
    const uid = r && typeof r === 'object' ? (r as any).integration_uid : null;
    const tool = r && typeof r === 'object' ? (r as any).tool : null;
    const args = r && typeof r === 'object' ? (r as any).arguments : undefined;
    if (typeof uid !== 'string' || typeof tool !== 'string') return no(400, 'invalid_tool_reads', 'Each tool read names its server and its tool.');
    if (args !== undefined && (!args || typeof args !== 'object' || Array.isArray(args))) return no(400, 'invalid_tool_reads', 'A tool read\'s arguments are an object.');
    if (!grants.some((g) => g.integration_uid === uid && g.tool === tool)) return no(403, 'tool_not_granted', 'This agent was not given that tool.');
    // D10416: a payload over the cap is refused here, before any server is opened.
    const size = jsonBytes(args ?? {});
    if (size === null || size > MCP_ARGS_MAX_BYTES) return no(400, 'tool_arguments_invalid', ARGS_INVALID, { reason: 'arguments_too_large' });
    reads.push({ integration_uid: uid, tool, arguments: (args as Record<string, unknown>) ?? {} });
  }
  return { ok: true, reads };
}

const utf8 = new TextEncoder();
/**
 * The longest prefix of `text` that is at most `max` UTF-8 bytes and ends on a whole character (D10416): a cut never
 * splits a multi-byte character or a surrogate pair.
 */
export function utf8Prefix(text: string, max: number): string {
  let bytes = 0;
  let end = 0;
  for (const ch of text) { // iterates code points, so a surrogate pair is one step
    const cp = ch.codePointAt(0)!;
    const n = cp < 0x80 ? 1 : cp < 0x800 ? 2 : cp < 0x10000 ? 3 : 4;
    if (bytes + n > max) break;
    bytes += n;
    end += ch.length;
  }
  return text.slice(0, end);
}

/** A result cut to `TOOL_RESULT_MAX` UTF-8 bytes of JSON, said so when cut (D10416). */
export function capResult(data: unknown): unknown {
  let text: string;
  try { text = JSON.stringify(data ?? null); } catch { return { unreadable: true }; }
  if (utf8.encode(text).length <= TOOL_RESULT_MAX) return data ?? null;
  return { truncated: true, text: utf8Prefix(text, TOOL_RESULT_MAX) };
}

export type ToolDeps = {
  call?: typeof callCustomTool;
  metered?: typeof meteredCall;
  custom?: CustomDeps;
};

export type Disconnected = { ok: false; disconnected: { uid: string; name: string } } ;

/**
 * D4667-p4 — what one approved MCP read is as evidence, beside the native readers' (`reads.ts`). It differs from a
 * native read in three ways, and says so: its answer has no typed contract the platform checked (no coverage, period
 * or currency it can vouch for), so it meets no input of a first-ten skill (`skillInputs.ts` readiness reads native
 * readers only, before any MCP call); an answer over `TOOL_RESULT_MAX` UTF-8 bytes is cut to a JSON prefix (`capResult`), so
 * `complete` is false and `bytes` is its whole encoded length; and its identity is the sponsor's own connection and the tool
 * approved on it (`ref: mcp_tool:<integration_uid>:<tool>`), read at `fetched_at`, not a record's own reference.
 * A read the tool refused is `outcome: 'refused'` and carries nothing. Never its arguments or its words.
 */
export type McpEvidence = {
  source: 'approved_mcp'; ref: string; server: { uid: string; name: string }; tool: string; read: number;
  fetched_at: string; outcome: 'data' | 'refused'; complete: boolean; bytes: number | null; typed: false;
};

/** Authority as it stands now for one read: the connection to call and the pin it is approved at, or what stops it. */
type Standing = { row: IntegrationRow | null; pin: string | null; revision: string; refusal: No | null; disconnected: boolean };

async function standing(env: Env, a: Pick<AgentRow, 'uid' | 'sponsor_user_id'>, r: ToolRead): Promise<Standing> {
  const { refusal, policy } = await agentMcpAuthority(env, a.sponsor_user_id, { agent_uid: a.uid, integration_uid: r.integration_uid }, r.tool);
  const row = refusal ? null : await customRowFor(env, a.sponsor_user_id, r.integration_uid);
  const offer = row ? grantableTools(row) : null;
  const disconnected = !refusal && !(row && offer?.connected && offer.tools.includes(r.tool));
  const pin = row ? configOf(row)?.approved[r.tool] ?? null : null;
  return { row, pin, refusal, disconnected, revision: await policyRevision({ ...policy, pin, connected: offer?.connected ?? null }) };
}

/** D10616: the authority a read was admitted on changed before it was sent. */
class ReadHeld extends Error {
  readonly now: Standing;
  readonly code: string;
  constructor(now: Standing, code: string) { super(code); this.now = now; this.code = code; }
}

/** Why an admitted read may not be sent now, or null. A tool approved again at another definition was not the one admitted. */
function lostSince(now: Standing, admittedPin: string | null): string | null {
  if (now.refusal) return now.refusal.code;
  if (now.disconnected) return 'tool_disconnected';
  return now.pin !== admittedPin ? 'tool_definition_changed' : null;
}

/**
 * Check every read's connection first (nothing is called when one is gone),
 * then run them in order, each metered. Answers the wrapped block for the
 * prompt, or the server that disconnected, or a refusal.
 *
 * D10616: each read's authority is read again before its turn, and once more after its session is open, right before the
 * call is sent. A grant, an approval, a tool's definition or an allow-list that changed in between holds that read and
 * ends the run: what an earlier read returned gives a later one nothing, and it does not reach the model. Every read
 * that was tried leaves one receipt (`actionReceipts.ts`).
 */
export async function readTools(env: Env, a: Pick<AgentRow, 'uid' | 'sponsor_user_id'>, reads: ToolRead[], executionId: string, deps: ToolDeps = {}):
  Promise<{ ok: true; block: string | null; calls: number; evidence: McpEvidence[] } | Disconnected | No> {
  if (!reads.length) return { ok: true, block: null, calls: 0, evidence: [] };
  const who = await sponsorLine(env, a.sponsor_user_id);
  const receipt = (n: number, tool: string, s: Pick<Standing, 'pin' | 'revision'>, decision: Decision, code: string, stage: ReceiptStage) => recordReceipt(env, who, {
    decision, code, stage, surface: 'agent', tool, tool_revision: s.pin, policy_revision: s.revision, correlation_id: executionId, step: n, agent_uid: a.uid,
  });
  if (!customMcpEnabled(env)) {
    await receipt(1, reads[0].tool, { pin: null, revision: await policyRevision({ custom_mcp: false }) }, 'refuse', 'custom_mcp_off', 'authority');
    return no(409, 'custom_mcp_off', 'Connected tools are switched off, so this run cannot read them.');
  }
  const admitted: Standing[] = [];
  for (const [i, r] of reads.entries()) {
    const s = await standing(env, a, r);
    if (s.refusal) { await receipt(i + 1, r.tool, s, 'refuse', s.refusal.code, 'authority'); return s.refusal; }
    if (s.disconnected) { await receipt(i + 1, r.tool, s, 'hold', 'tool_disconnected', 'definition'); return { ok: false, disconnected: serverOf(r.integration_uid, s.row) }; }
    admitted.push(s);
  }
  const call = deps.call ?? callCustomTool;
  const metered = deps.metered ?? meteredCall;
  const results: EadwynToolResult[] = [];
  const evidence: McpEvidence[] = [];
  let n = 0;
  for (const [i, r] of reads.entries()) {
    n += 1;
    let now = admitted[i];
    let sent = false;
    const recheck = async () => {
      try { now = await standing(env, a, r); } catch { throw new ReadHeld(now, 'authority_unreadable'); }
      const lost = lostSince(now, admitted[i].pin);
      if (lost) throw new ReadHeld(now, lost);
    };
    try {
      await recheck();
      const row = now.row!;
      const { value } = await metered(env, {
        userId: a.sponsor_user_id, executionId, operation: AGENT_TOOL_OPERATION, component: `read${n}`, quoteMicrousd: 0, surface: 'mcp',
      }, async () => call(env, row, r.tool, r.arguments, {
        ...deps.custom, agentContext: { agent_uid: a.uid, integration_uid: r.integration_uid },
        beforeSend: async () => { await recheck(); sent = true; },
      }));
      results.push({ name: r.tool, outcome: 'data', data: capResult(value.data) });
      const bytes = jsonBytes(value.data); // D10416: the whole result's encoded length
      evidence.push({ ...mcpRef(r, row, n), outcome: 'data', complete: bytes !== null && bytes <= TOOL_RESULT_MAX, bytes });
      await receipt(n, r.tool, now, 'allow', 'sent', 'effect');
    } catch (e) {
      const row = now.row ?? admitted[i].row!;
      if (e instanceof ReadHeld) {
        await receipt(n, r.tool, now, 'hold', e.code, e.code === 'tool_definition_changed' || e.code === 'tool_disconnected' ? 'definition' : 'authority');
        if (e.code === 'authority_unreadable') return no(409, e.code, 'What this agent may do could not be checked, so the run stopped. Try again shortly.');
        return now.refusal ?? { ok: false, disconnected: serverOf(r.integration_uid, row) };
      }
      // A schema changed at the server since it was pinned, or the sign-in was refused: the server is disconnected for this agent.
      if (e instanceof CustomMcpError && (e.code === 'tool_not_approved' || e.code === 'unauthorized' || e.code === 'not_found')) {
        await receipt(n, r.tool, now, 'hold', e.code === 'tool_not_approved' ? 'tool_definition_changed' : 'tool_disconnected', 'definition');
        return { ok: false, disconnected: serverOf(r.integration_uid, row) };
      }
      // D10416: arguments that do not fit the approved schema, or a schema the check cannot read, refuse the run.
      if (e instanceof CustomMcpError && e.code === 'tool_arguments_invalid') {
        await receipt(n, r.tool, now, 'refuse', e.code, 'input');
        return no(400, 'tool_arguments_invalid', ARGS_INVALID, { reason: e.detail });
      }
      if (e instanceof CustomMcpError && e.code === 'tool_schema_unsupported') {
        await receipt(n, r.tool, now, 'refuse', e.code, 'input');
        return no(400, 'tool_schema_unsupported', 'That tool describes its input in a way Axal cannot check, so it was not read.');
      }
      if (e instanceof CustomMcpError && e.code === 'tool_output_invalid') await receipt(n, r.tool, now, 'refuse', e.code, 'output');
      else if (sent) await receipt(n, r.tool, now, 'allow', 'tool_failed', 'effect');
      else await receipt(n, r.tool, now, 'hold', 'tool_unreachable', 'authority');
      results.push({ name: r.tool, outcome: 'refused', error: 'The tool could not be read.' });
      evidence.push({ ...mcpRef(r, row, n), outcome: 'refused', complete: false, bytes: null });
    }
  }
  return { ok: true, block: toolResultsForModel(results), calls: n, evidence };
}

/** The sponsor a receipt is written under; the address is hashed by the log, never stored. */
export async function sponsorLine(env: Env, id: number): Promise<{ id: number; email: string | null }> {
  try { return { id, email: (await env.DB.prepare('SELECT email FROM users WHERE id = ?').bind(id).first<{ email: string | null }>())?.email ?? null }; }
  catch { return { id, email: null }; }
}

/**
 * D10616: whether an agent's finished work may still be saved, read again after the model answered. The work is held when
 * the agent was removed, its sponsor changed, left the plan or can no longer manage the team, the company or project no
 * longer allows its model or tools, or a tool the work was read through was withdrawn or disconnected meanwhile. An agent paused meanwhile still has its answer kept for a person, as before (D4572).
 */
export async function workHeld(env: Env, a: Pick<AgentRow, 'id' | 'uid' | 'sponsor_user_id'>, reads: readonly Pick<ToolRead, 'integration_uid' | 'tool'>[], runUid: string): Promise<No | null> {
  const row = await env.DB.prepare('SELECT * FROM team_agents WHERE id = ?').bind(a.id).first<AgentRow>();
  const scope = row && row.status !== 'removed' ? await scopeOfAgent(env, row) : null;
  const user = await env.DB.prepare('SELECT * FROM users WHERE id = ? AND is_active = 1').bind(a.sponsor_user_id).first<User>();
  const grants = row ? grantsOf(row.tool_grants_json) : [];
  const lost = async (r: Pick<ToolRead, 'integration_uid' | 'tool'>) => {
    const conn = await customRowFor(env, a.sponsor_user_id, r.integration_uid);
    const offer = conn ? grantableTools(conn) : null;
    return !offer?.connected || !offer.tools.includes(r.tool);
  };
  let code = !row || !scope ? 'agent_removed'
    : row.sponsor_user_id !== a.sponsor_user_id ? 'sponsor_changed'
      : !user || !(await maySponsor(env, scope, user)) ? 'sponsor_lost_access'
        : !planOk(user) ? 'plan_required'
          : reads.some((r) => !grants.some((g) => g.integration_uid === r.integration_uid && g.tool === r.tool)) ? 'tool_not_granted'
            : (await allowlistRefusal(env, scope, row.model_id, [...reads]))?.code ?? null;
  for (const r of code ? [] : reads) if (await lost(r)) { code = 'tool_disconnected'; break; }
  await recordReceipt(env, { id: a.sponsor_user_id, email: user?.email ?? null }, {
    decision: code ? 'hold' : 'allow', code: code ?? 'save_allowed', stage: 'effect', surface: 'agent', tool: null, tool_revision: null,
    policy_revision: await policyRevision({ agent: a.uid, status: row?.status ?? null, scope: scope ? `${scope.kind}:${scope.id}` : null, grants }),
    correlation_id: runUid, step: null, agent_uid: a.uid,
  });
  return code ? no(409, 'authority_changed', 'What this agent may do changed while it was working, so its answer was not saved. What the run used was still charged.', { reason: code }) : null;
}

const mcpRef = (r: ToolRead, row: IntegrationRow, n: number) => ({
  source: 'approved_mcp' as const, ref: `mcp_tool:${r.integration_uid}:${r.tool}`, server: serverOf(r.integration_uid, row), tool: r.tool, read: n,
  fetched_at: new Date().toISOString(), typed: false as const,
});
