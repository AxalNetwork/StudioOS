/**
 * D666 (#1496) — the StudioOS MCP server: a stateless Streamable HTTP server
 * (`@modelcontextprotocol/sdk`'s web-standard transport, one server per
 * request) behind the OAuth provider in `oauth.ts`, and the tool registry
 * #1497 adds the interview tools to.
 *
 * WHY NOT `agents`' createMcpHandler, which #1495 named: every published
 * `agents` release pins `@modelcontextprotocol/sdk` 1.30.0, inside
 * GHSA-6qxp-vccf-f47h's range (<1.31.0), so the worker's npm audit would go
 * red. createMcpHandler is this same transport in stateless mode; using the
 * patched SDK directly keeps the audit green and drops `agents`' tree. The
 * SDK validates tool input with @cfworker/json-schema, because its default
 * (ajv) compiles code with `new Function`, which Workers refuse.
 *
 * EVERY TOOL CALL, before its handler runs:
 *   - the grant's user is re-read (`grantUser`): an ended account, a deletion
 *     request or a later "sign out everywhere" refuses the call;
 *   - a tool that takes a company re-checks it (`grantCompany`): in the grant,
 *     and still writable by the user;
 *   - the grant's per-minute limit is counted, then the member's across every
 *     grant and key they hold (D849, `USER_CALLS_PER_MINUTE`);
 *   - one activity_logs line is written: tool, company, client, outcome.
 *     Never the arguments, never the result.
 *   - D843 (#2465): one `api_usage_events` row is written for every outcome,
 *     with an execution id, the duration and an error category, and the
 *     result's `_meta.execution_id` hands that id to the client.
 *   - D10616 (#10616): one receipt says whether the attempt was allowed, held or
 *     refused, with the revision of the policy that decided and the call's
 *     execution id. A name this connection is not listed, and arguments the
 *     schema refuses, leave one too.
 * A refusal is an error result in plain words, never an exception's text.
 *
 * D846 (#2467) — ONE REGISTRY, LISTED PER MEMBER. Every tool carries where it
 * comes from (`source`, with its `provider` registry key), a semver `version`
 * reported in `_meta`, an optional plan (`entitlement`) and whether it needs
 * its provider connected (`requiresConnection`). `createServer` registers
 * only the tools this principal may use: the token's scope covers the tool,
 * the plan is met, and the provider is connected and switched on for at least
 * one granted company. A tool left out answers a call by name exactly as an
 * unknown name does (`NOT_AVAILABLE`). Listing is not authorization: `callTool`
 * asks all of it again on every call. A tool's name is stable; a breaking
 * change registers `<name>_v2` beside it.
 */
import { agentMcpRefusal, type AgentMcpContext } from '../services/agents/allowlists';
import { outsideEffectiveScopes, outsidePrincipal, outsideProposalChoices, outsideToolAllowed, OUTSIDE_PROPOSE, type OutsidePrincipal } from '../services/agents/outsidePolicy';
import { logEvent } from '../services/agents/teams';
import { policyRevision, recordReceipt, type Decision, type ReceiptStage } from '../services/agents/actionReceipts';
import { agentDisclaimerText, disclaimerKeyForRole } from '../services/agents/disclaimers';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { CfWorkerJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/cfworker';
import type { Env, User } from '../types';
import type { SCOPES } from './oauth';
import { userMeetsTier, type Tier } from '../middleware/requireTier';
import { noteKeyFailures } from '../services/apiKeyLimits';
import { METERING_POLICY, MeteringRefused, listed, meteredCall, quoteFor, toolOperation, type MeteringPolicy } from '../services/metering';
import {
  ToolRefused, grantCompany, grantIdOf, grantUser, lastUsedKey, logToolCall, withinGrantLimit, withinUserLimit, type GrantProps, type RefusalReason, type ToolOutcome,
} from './grants';
import { newExecutionId, recordUsage, type UsageErrorCategory } from '../services/apiUsage';
import { budgetRefusalMessage } from '../services/aiRouter';

export interface ToolRun {
  env: Env;
  props: GrantProps;
  user: Awaited<ReturnType<typeof grantUser>>;
  /** The granted companies the user can still write to. */
  companies: Array<{ id: number; name: string }>;
  /** The checked company, when the tool takes one. */
  company: { id: number; name: string } | null;
  args: Record<string, unknown>;
  /** D846: for a tool that needs its provider, the granted company ids it is connected and switched on for. */
  connected: number[];
  /** D842 (#2470): this call's id, in its result's `_meta` and its activity line; #2465 records it, #2466 keys its hold on it. */
  executionId: string;
  /** D4424: verified connection context; never tool arguments or headers. */
  outside?: OutsidePrincipal | null;
  grantId?: string | null;
  /** D842: aborted when the call times out; a tool that holds AI tokens releases them on it (#2466). */
  signal: AbortSignal;
}

export type ToolScope = (typeof SCOPES)[number];
/** D846: where a tool's answer comes from. `connector` reads StudioOS's records of a connection, never the provider live (D713). */
export type ToolSource = 'axal' | 'connector' | 'remote_mcp';

export interface McpTool {
  name: string;
  /** D1315: the name the usage ledger and the call log keep when a tool is renamed, so stored values do not change. */
  storedAs?: string;
  /** D1315: earlier names that still call this tool. They are never listed in tools/list. */
  aliases?: readonly string[];
  requiredScope: ToolScope;
  source: ToolSource;
  /** A key in the connector registry (`integrations/registry.ts`), for a connector or remote tool. */
  provider?: string;
  /** Semver, reported in `_meta`. A breaking change registers `<name>_v2` instead of changing this tool. */
  version: string;
  /** The founder plan the tool needs (`userMeetsTier`); none means every plan. */
  entitlement?: Tier;
  /** True when the tool is listed only while `provider` is connected and switched on for a granted company. */
  requiresConnection?: boolean;
  title: string;
  description: string;
  /** A zod raw shape; the SDK turns it into the tool's JSON schema. */
  inputSchema: Record<string, any>;
  /** True when the tool takes a `company` argument that must be checked against the grant. */
  company: boolean;
  /** Read-only tools are annotated so; a write tool (#1497) sets false. */
  readOnly?: boolean;
  /**
   * D1588: a write tool whose run only leaves a proposal (or a draft) the
   * member decides, never a saved change. Eadwyn runs it as it is, instead of
   * wrapping its call as a generic proposal, so the proposal lands where the
   * member already decides it (the deck's Ask, Email's drafts).
   */
  proposes?: boolean;
  /** D4424: requires a verified outside Team binding, never an ordinary member grant. */
  outsideOnly?: boolean;
  /** D842: how long a call may run before it answers `timeout`; `TOOL_TIMEOUT_MS` when unset. */
  timeoutMs?: number;
  run: (r: ToolRun) => Promise<unknown>;
}

/** The scopes whose tools need the company writable, not only readable (D1588 adds raise:write). */
export const WRITE_SCOPES: ReadonlySet<string> = new Set(['validate:write', 'raise:write', 'team:propose']);

/** D842 (#2470): a tool call's default time limit. */
export const TOOL_TIMEOUT_MS = 20_000;

/** D842: the `_meta` key a call's execution id is reported under, on every result. */
export const EXECUTION_META = 'vc.axal/execution_id';

/** Where a member adds AI tokens (D786), for the `insufficient_tokens` body. */
export const ADD_TOKENS_HREF = '/pricing/products#token-packs';

/**
 * D842: a tool's own refusal code as `/mcp` names it (plan §3, with #2466's
 * codes). A member out of AI tokens is `insufficient_tokens`, with the body
 * #2466 defines: what was needed and what was available are unknown until
 * #2466's hold reports them, so they are null, never 0. A cap the member set
 * keeps its own code; an outage on our side is `unavailable`.
 */
export function mcpCode(code: string): string {
  if (code === 'budget_user_day' || code === 'budget_user_month') return 'insufficient_tokens';
  if (code === 'budget_org_month' || code === 'kill_switch') return 'unavailable';
  return code;
}

/** D842: the structured error result every refusal answers with: a sentence, a code, and the call's id. */
export function errorResult(sentence: string, code: string, executionId: string | null, extra: Record<string, unknown> = {}) {
  const body: Record<string, unknown> = { error: sentence, code, ...extra };
  if (code === 'insufficient_tokens') Object.assign(body, { needed_microusd: null, available_microusd: null, add_tokens_href: ADD_TOKENS_HREF });
  return text(body, true, executionId ?? undefined);
}

class ToolTimeout extends Error {}

/** Run `work` with a time limit: past it the signal aborts and the call answers `timeout`. */
async function withTimeout<T>(ms: number, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<never>((_, reject) => {
    // Reject before aborting, so a tool that answers on the abort cannot win the race.
    timer = setTimeout(() => { reject(new ToolTimeout()); controller.abort(); }, ms);
  });
  try { return await Promise.race([work(controller.signal), expired]); } finally { clearTimeout(timer); }
}

const REGISTRY: McpTool[] = [];

/** Add tools to the server. The read tools register here; #1497 adds the interview tools. */
export function registerMcpTools(tools: McpTool[]) {
  for (const t of tools) if (!REGISTRY.some((x) => x.name === t.name)) REGISTRY.push(t);
}
export const registeredTools = () => [...REGISTRY];

const text = (value: unknown, isError = false, executionId?: string) => ({
  content: [{ type: 'text' as const, text: JSON.stringify(value) }],
  ...(isError ? { isError: true } : {}),
  ...(executionId ? { _meta: { execution_id: executionId, [EXECUTION_META]: executionId } } : {}),
});

/**
 * D843 — where a call stopped, for its error category: the account check,
 * the scope check, the company check, or the tool itself.
 */
type CallStage = 'auth' | 'scope' | 'company' | 'run';

/** A ToolError's category, from its HTTP-like status. */
function toolErrorCategory(status: number): UsageErrorCategory {
  if (status === 401) return 'auth';
  if (status === 402) return 'scope';
  if (status === 403 || status === 404) return 'company';
  if (status === 408 || status === 504) return 'timeout';
  if (status === 429) return 'rate_limited';
  if (status >= 500) return 'internal';
  return 'invalid_input';
}

const STAGE_OF: Readonly<Record<CallStage, ReceiptStage>> = { auth: 'identity', scope: 'scope', company: 'company', run: 'effect' };
/** Refusal codes that ask to wait or to be read again: nothing was denied for good (D10616). */
const HELD_CODES: ReadonlySet<string> = new Set(['unavailable', 'allowlists_unreadable', 'insufficient_tokens', 'daily_limit']);
/** D10616: what decides a built-in tool: its declaration, the scopes held and, for an outside assistant, its role's policy. */
const toolPolicyRevision = (tool: McpTool | null, scope: readonly string[], outside: OutsidePrincipal | null = null) => policyRevision({
  tool: tool && { name: tool.name, version: tool.version, scope: tool.requiredScope, read_only: tool.readOnly !== false, company: tool.company, plan: tool.entitlement ?? null, connection: tool.requiresConnection ? tool.provider ?? null : null },
  scopes: [...scope].sort(), outside: outside && { reads: outside.rules.reads, may_propose: outside.rules.may_propose, allowed: outside.allowedTools },
});

/** What a tool this connection may not use answers, word for word what an unknown name answers. */
export const NOT_AVAILABLE = 'That tool is not available on this connection.';
/** The `_meta` keys a tool's listing and results carry. */
export const META = { version: 'vc.axal/version', source: 'vc.axal/source' } as const;
const toolMeta = (tool: McpTool) => ({ [META.version]: tool.version, [META.source]: tool.source });

/** The plan check, on the user's stored subscription. A read that fails denies. */
export async function toolEntitled(env: Env, user: { id: number; role: string | null }, tier: Tier | undefined): Promise<boolean> {
  if (!tier) return true;
  try {
    const sub = await env.DB.prepare('SELECT subscription_tier, subscription_status, subscription_renews_at FROM users WHERE id = ?')
      .bind(user.id).first<Record<string, string | null>>();
    return !!sub && userMeetsTier({ ...sub, id: user.id, role: user.role } as unknown as User, tier);
  } catch { return false; }
}

/**
 * The granted company ids (projects.id) for which the user's own `provider`
 * connection is active and switched on for the project's company (D713:
 * personal unless switched on). A read that fails connects nothing.
 */
export async function connectedCompanies(env: Env, userId: number, provider: string | undefined, companyIds: number[]): Promise<number[]> {
  if (!provider || !companyIds.length) return [];
  try {
    const r = await env.DB.prepare(
      'SELECT DISTINCT p.id AS id FROM integrations i ' +
      'JOIN integration_companies ic ON ic.integration_id = i.id AND ic.enabled = 1 ' +
      'JOIN user_company_links ucl ON ucl.company_id = ic.company_id AND ucl.user_id = i.user_id ' +
      'JOIN projects p ON p.company_id = ic.company_id AND p.deleted_at IS NULL ' +
      "WHERE i.user_id = ? AND i.provider_key = ? AND i.status = 'active' AND p.id IN (SELECT value FROM json_each(?)) ORDER BY p.id",
    ).bind(userId, provider, JSON.stringify(companyIds)).all<{ id: number }>();
    return (r.results || []).map((row) => Number(row.id));
  } catch { return []; }
}

/** Whether the principal may use the tool: its scope, its plan and, when it needs one, its connection. */
export async function toolAvailable(env: Env, user: { id: number; role: string | null }, scope: readonly string[], companyIds: number[], tool: McpTool): Promise<boolean> {
  if (!scope.some((granted) => granted === tool.requiredScope)) return false;
  if (!(await toolEntitled(env, user, tool.entitlement))) return false;
  if (tool.requiresConnection && !(await connectedCompanies(env, user.id, tool.provider, companyIds)).length) return false;
  return true;
}

/** The granted companies the user can still read. */
export async function liveCompanies(env: Env, props: GrantProps, user: Awaited<ReturnType<typeof grantUser>>) {
  return (await Promise.all(props.companies.map(async (id) => {
    try { return await grantCompany(env, props, user, id); } catch { return null; }
  }))).filter((c): c is { id: number; name: string } => c !== null);
}

/** The tools this principal is listed, or, when the grant no longer stands, none and the sentence why. */
export async function listedTools(env: Env, props: GrantProps, scope: readonly string[], grantId: string | null = null): Promise<{ tools: McpTool[]; refusal: string | null }> {
  let principal: Awaited<ReturnType<typeof grantUser>>;
  let outside: OutsidePrincipal | null = null;
  try {
    principal = await grantUser(env, props);
    outside = await outsidePrincipal(env, props, grantId);
    if (outside) { props = outside.props; scope = outsideEffectiveScopes(scope); }
  } catch (e) {
    if (e instanceof ToolRefused) return { tools: [], refusal: e.sentence };
    throw e;
  }
  const ids = (await liveCompanies(env, props, principal)).map((c) => c.id);
  const ok = await Promise.all(REGISTRY.map(async (t) => {
    if (!outside && t.outsideOnly) return false;
    if (outside && !(await outsideToolAllowed(env, outside, t.name, t.requiredScope, t.readOnly))) return false;
    return toolAvailable(env, principal, scope, ids, t);
  }));
  const choices = outside ? outsideProposalChoices(outside) : [];
  return { tools: REGISTRY.filter((_, i) => ok[i]).map(t => outside && t.name === OUTSIDE_PROPOSE ? {
    ...t,
    description: [t.description, agentDisclaimerText(disclaimerKeyForRole(outside.agent.role_key))].filter(Boolean).join(' '),
    inputSchema: { ...t.inputSchema,
      module: z.enum(choices.map(c => c.module) as [string, ...string[]]),
      option: z.enum([...new Set(choices.flatMap(c => c.options))] as [string, ...string[]]),
    },
  } : t), refusal: null };
}

/**
 * Run one tool call under the grant's checks. Exported for tests.
 *
 * OAuth grants are counted here; API-key requests are counted in oauth.ts
 * before the server is built, at the key's own rate.
 *
 * D844: a tool the metering policy prices above 0 runs inside `meteredCall`,
 * after every check above it passed, so a refused call holds nothing. Its
 * price is the policy's, never the arguments'. v1 prices every tool at 0, so
 * no member's call changes; `policy` is the server's own, and only tests pass
 * another.
 */
export async function callTool(env: Env, props: GrantProps, grantId: string | null, tool: McpTool, args: Record<string, unknown>, scope: readonly string[] = [], policy: MeteringPolicy = METERING_POLICY, agentContext?: AgentMcpContext) {
  const executionId = newExecutionId();
  // D1315: the ledger, the call log and the price keep the tool's stored name.
  const recorded = tool.storedAs ?? tool.name;
  const started = Date.now();
  let user: Awaited<ReturnType<typeof grantUser>> | null = null;
  let outside: OutsidePrincipal | null = null;
  let companyId: number | null = null;
  let stage: CallStage = 'auth';
  // D10616: set while the authority is read again after the token hold; a refusal then holds the action.
  let rechecking = false;
  // D842 keys use keyUid; retain D843's earlier principal field for callers.
  const apiKeyUid = props.keyUid ?? (props as GrantProps & { apiKeyUid?: string | null }).apiKeyUid ?? null;
  // D10616: the decision on this attempt. A tool that ran and then failed was allowed; a limit or an unreadable record holds.
  const receipt = async (outcome: ToolOutcome, code: string) => {
    const waits = rechecking || outcome === 'rate_limited' || HELD_CODES.has(code) || (outcome === 'error' && stage !== 'run');
    const decision: Decision = waits ? 'hold' : outcome === 'refused' ? 'refuse' : 'allow';
    const at: ReceiptStage = outcome === 'rate_limited' || code === 'insufficient_tokens' ? 'limit' : rechecking ? 'authority' : STAGE_OF[stage];
    await recordReceipt(env, user ?? { id: Number(props.userId) }, {
      decision, code, stage: at, surface: agentContext ? 'agent' : 'mcp', tool: recorded, tool_revision: tool.version, correlation_id: executionId, step: null,
      agent_uid: agentContext?.agent_uid ?? outside?.agent.uid ?? null, policy_revision: await toolPolicyRevision(tool, scope, outside),
    });
  };
  // The usage row first, so a failing activity line cannot skip it; its UNIQUE
  // execution_id keeps a second write for the same call out.
  const log = async (outcome: ToolOutcome, errorCategory: UsageErrorCategory | null = null, reason: RefusalReason | null = null, code: string = outcome) => {
    await recordUsage(env, {
      executionId, userId: user?.id ?? Number(props.userId), surface: 'mcp', operation: recorded, outcome: outcome === 'timeout' ? 'error' : outcome,
      errorCategory, durationMs: Date.now() - started, apiKeyUid, grantId, client: props.clientName ?? null, companyId,
    });
    await receipt(outcome, reason ?? code);
    if (user) await logToolCall(env, user, { tool: recorded, company: companyId, client: props.clientName, outcome, keyUid: apiKeyUid, grant: grantId, reason });
    if (outside && !(recorded === OUTSIDE_PROPOSE && outcome === 'ok')) {
      await logEvent(env, outside.agent.id, user!.id, outcome === 'ok' ? 'run' : 'refused', { source: 'mcp_client', tool: recorded, outcome });
    }
    // D849: a failing key may be failing for many calls; the member hears once an hour.
    if (apiKeyUid && user && (outcome === 'error' || outcome === 'timeout')) {
      try { await noteKeyFailures(env, user.id, apiKeyUid); }
      catch (notice) { console.warn('[mcp] key failure notice failed', (notice as Error)?.message); }
    }
  };
  try {
    user = await grantUser(env, props);
    outside = await outsidePrincipal(env, props, grantId);
    if (outside) { props = outside.props; scope = outsideEffectiveScopes(scope); }
    if ((!outside && tool.outsideOnly)
        || (outside && !(await outsideToolAllowed(env, outside, tool.name, tool.requiredScope, tool.readOnly)))) {
      throw new ToolRefused('That tool is not allowed for this outside assistant’s role and company.', 'tool_not_allowed');
    }
    if (agentContext) {
      if (tool.readOnly === false) throw new ToolRefused('Agents can only use read-only MCP tools.', 'tool_not_allowed');
      const denied = await agentMcpRefusal(env, user.id, agentContext, tool.name);
      if (denied) throw new ToolRefused(denied.message, denied.code);
    }
    stage = 'scope';
    if (!scope.includes(tool.requiredScope)) {
      throw new ToolRefused(outside && tool.name !== OUTSIDE_PROPOSE
        ? 'This connection needs permission to read for its team role. Reconnect your assistant with Team read permission.'
        : props.keyUid
        ? `This key needs ${tool.requiredScope} for ${tool.name}. Create a key with that permission.`
        : `This token needs ${tool.requiredScope} for ${tool.name}. Reconnect with that permission.`, 'insufficient_scope', 'scope');
    }
    if (!(await toolEntitled(env, user, tool.entitlement))) throw new ToolRefused(NOT_AVAILABLE);
    if (grantId && !(await withinGrantLimit(env, grantId))) {
      await log('rate_limited', 'rate_limited');
      return errorResult('Too many calls from this connection. Wait a minute and try again.', 'rate_limited', executionId);
    }
    // D849: the member's own limit, across every connection and key they hold.
    // An in-app call (no grant or API key) keeps its own turn caps.
    if ((grantId || props.keyUid) && !(await withinUserLimit(env, user.id))) {
      await log('rate_limited', 'rate_limited');
      return errorResult('Too many calls from your account across its connections. Wait a minute and try again.', 'rate_limited', executionId);
    }
    stage = 'company';
    let company: ToolRun['company'] = null;
    if (tool.company) {
      company = await grantCompany(env, props, user, args.company, WRITE_SCOPES.has(tool.requiredScope));
      companyId = company.id;
    }
    // The granted companies that still pass the check; one the user has lost drops out.
    const companies = await liveCompanies(env, props, user);
    let connected: number[] = [];
    if (tool.requiresConnection) {
      connected = await connectedCompanies(env, user.id, tool.provider, companies.map((c) => c.id));
      if (!connected.length) throw new ToolRefused(NOT_AVAILABLE);
      if (company && !connected.includes(company.id)) {
        throw new ToolRefused(`That connection is not switched on for ${company.name}. Switch it on from Connect a tool.`);
      }
    }
    stage = 'run';
    const operation = toolOperation(recorded);
    const priced = listed(operation, policy);
    if (!priced) console.warn('[mcp] tool has no metering price:', tool.name);
    const quote = !outside && priced ? quoteFor(operation, 1, policy) : 0;
    const runUser = user;
    // One id and abort signal connect D842's timeout to D843 usage and D844's hold.
    const result = await withTimeout(tool.timeoutMs ?? TOOL_TIMEOUT_MS, async (signal) => {
      const runTool = async () => {
        signal.throwIfAborted();
        // D10616: the hold above was a wait. The account and the company are read again before the tool runs.
        if (quote > 0) {
          rechecking = true;
          const now = await grantUser(env, props);
          if (!(await toolEntitled(env, now, tool.entitlement))) throw new ToolRefused(NOT_AVAILABLE);
          if (tool.company) await grantCompany(env, props, now, args.company, WRITE_SCOPES.has(tool.requiredScope));
          if (agentContext) {
            const lost = await agentMcpRefusal(env, now.id, agentContext, tool.name);
            if (lost) throw new ToolRefused(lost.message, lost.code);
          }
          signal.throwIfAborted();
          rechecking = false;
        }
        return tool.run({ env, props, user: runUser, companies, company, args, connected, executionId, signal, outside, grantId });
      };
      return quote > 0
        ? (await meteredCall(env, { userId: runUser.id, executionId, operation, quoteMicrousd: quote,
          pricingVersion: policy.version, apiKeyUid, signal, surface: 'mcp' }, runTool)).value
        : await runTool();
    });
    if (grantId && env.OAUTH_KV) {
      await env.OAUTH_KV.put(lastUsedKey(grantId), new Date().toISOString(), { expirationTtl: 31 * 86_400 }).catch(() => {});
    }
    await log('ok');
    return { ...text(result), _meta: { ...toolMeta(tool), execution_id: executionId, [EXECUTION_META]: executionId } };
  } catch (e) {
    if (e instanceof ToolTimeout) {
      await log('timeout', 'timeout');
      return errorResult('That call took too long and was stopped. Try again, or ask for less at once.', 'timeout', executionId);
    }
    if (e instanceof ToolRefused) {
      // A refusal inside a tool is about its access to the company.
      await log('refused', stage === 'run' ? 'company' : stage, e.reason, e.code);
      return errorResult(e.sentence, e.code, executionId);
    }
    if (e instanceof ToolError) {
      const code = mcpCode(e.code);
      await log('refused', code === 'insufficient_tokens' ? 'insufficient_tokens' : toolErrorCategory(e.status), e.code === 'daily_limit' ? 'daily_limit' : null, code);
      const sentence = code !== e.code ? budgetRefusalMessage(e.code) : e.sentence;
      return errorResult(sentence, code, executionId, { status: e.status });
    }
    if (e instanceof MeteringRefused) {
      // Every metering refusal is the AI token ledger's (no tokens, the member's limit, a pause or a hold in review): one category.
      await log('refused', 'insufficient_tokens', null, 'insufficient_tokens');
      return errorResult(e.sentence, e.code, executionId);
    }
    console.error('[mcp] tool failed:', tool.name, (e as Error)?.message);
    await log('error', 'internal');
    return errorResult('StudioOS could not complete that call.', 'unavailable', executionId);
  }
}

/**
 * A call to a tool this principal is not listed is answered as an unknown
 * name is, in our words, before the SDK's handler: the SDK's own answer names
 * the tool as "not found". The SDK keeps its handlers in `_requestHandlers`;
 * `mcp_registry_d846.test.ts` fails if that ever moves.
 */
function gateCalls(server: McpServer, listed: ReadonlySet<string>, refusal: string | null, aliases: ReadonlyMap<string, string> = new Map(),
  stopped: (code: 'not_listed' | 'arguments_invalid', name: string | null) => Promise<void> = async () => {}) {
  const handlers = (server.server as unknown as { _requestHandlers: Map<string, (req: any, extra: any) => Promise<unknown>> })._requestHandlers;
  const inner = handlers.get('tools/call');
  if (!inner) throw new Error('[mcp] the SDK has no tools/call handler to gate');
  handlers.set('tools/call', async (req, extra) => {
    const asked = String(req?.params?.name);
    // D1315: an old name calls the listed tool it became, without being listed itself.
    const name = listed.has(asked) ? asked : aliases.get(asked);
    if (!name) {
      await stopped('not_listed', null);
      return text({ error: refusal ?? NOT_AVAILABLE }, true);
    }
    const answer = await inner(name === asked ? req : { ...req, params: { ...req.params, name } }, extra) as { isError?: boolean; _meta?: Record<string, unknown> };
    // Every call that reached `callTool` carries its execution id; an error without one is the SDK refusing the arguments.
    if (answer?.isError && !answer._meta?.[EXECUTION_META]) await stopped('arguments_invalid', name);
    return answer;
  });
}

/** D1315: each listed tool's earlier names, mapped to the name it is listed under. */
export function toolAliases(tools: readonly McpTool[]): Map<string, string> {
  const listed = new Set(tools.map((t) => t.name));
  const out = new Map<string, string>();
  for (const t of tools) for (const a of t.aliases ?? []) if (!listed.has(a)) out.set(a, t.name);
  return out;
}

export async function createServer(env: Env, props: GrantProps, grantId: string | null, scope: readonly string[] = [], agentContext?: AgentMcpContext): Promise<McpServer> {
  const server = new McpServer({ name: 'StudioOS', version: '1.0.0' }, { jsonSchemaValidator: new CfWorkerJsonSchemaValidator() });
  const { tools, refusal } = await listedTools(env, props, scope, grantId);
  for (const tool of tools) {
    server.registerTool(tool.name, {
      title: tool.title,
      description: tool.description,
      inputSchema: tool.inputSchema,
      annotations: { readOnlyHint: tool.readOnly !== false, destructiveHint: false, openWorldHint: false },
      _meta: toolMeta(tool),
    }, (async (args: Record<string, unknown>) => callTool(env, props, grantId, tool, args ?? {}, scope, METERING_POLICY, agentContext)) as any);
  }
  // With nothing listed the SDK never installs its tool handlers; install them so tools/list answers [].
  if (!tools.length) (server as unknown as { setToolRequestHandlers(): void }).setToolRequestHandlers();
  gateCalls(server, new Set(tools.map((t) => t.name)), refusal, toolAliases(tools), async (code, name) => {
    // Counted against the connection, so refused names cannot write without end; past the limit nothing is written.
    // A member API key was already counted when it signed in (`oauth.ts`).
    if (grantId && !(await withinGrantLimit(env, grantId))) return;
    const tool = tools.find((t) => t.name === name) ?? null;
    await recordReceipt(env, { id: Number(props.userId) }, {
      decision: 'refuse', code, stage: code === 'not_listed' ? 'listing' : 'input', surface: agentContext ? 'agent' : 'mcp',
      tool: tool && (tool.storedAs ?? tool.name), tool_revision: tool?.version ?? null, correlation_id: newExecutionId(), step: null,
      agent_uid: agentContext?.agent_uid ?? null, policy_revision: await toolPolicyRevision(tool, scope),
    });
  });
  return server;
}

/** A fresh stateless server for one authenticated request, OAuth grant or member API key alike (D842). */
export async function serveMcp(request: Request, env: Env, props: GrantProps, grantId: string | null, scope: readonly string[]): Promise<Response> {
  const agent = request.headers.get('X-Axal-Agent');
  const integration = request.headers.get('X-Axal-Integration');
  if ((agent !== null || integration !== null) && (!agent || !/^[A-Za-z0-9_-]{1,128}$/.test(agent) || !integration || !/^[A-Za-z0-9_-]{1,128}$/.test(integration))) {
    return Response.json({ error: 'agent_context_invalid', message: 'Supply both the agent and its MCP connection.' }, { status: 400 });
  }
  const server = await createServer(env, props, grantId, scope, agent && integration ? { agent_uid: agent, integration_uid: integration } : undefined);
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  await server.connect(transport);
  return transport.handleRequest(request);
}

/** The provider's `apiHandler`: a fresh stateless server for each authenticated request. */
export const mcpApiHandler = {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    // The provider sets ctx.props to what completeAuthorization stored.
    const props = (ctx as unknown as { props: GrantProps }).props;
    const scope = (ctx as unknown as { auth?: { scope?: string[] } }).auth?.scope ?? [];
    return serveMcp(request, env, props, grantIdOf(request), scope);
  },
};

// The read tools are part of the server from the start.
import { READ_TOOLS } from './tools/context';
registerMcpTools(READ_TOOLS);

// The interview handlers register through the same gate as the reads.
import { INTERVIEW_TOOLS } from './tools/interviews';
import { ToolError } from '../services/assistantInterviews';
registerMcpTools(INTERVIEW_TOOLS);

// D846: the connector-backed reads, over StudioOS's own records (D713).
import { BUILD_TOOLS } from './tools/build';
import { CONNECTION_TOOLS } from './tools/connections';
registerMcpTools([...BUILD_TOOLS, ...CONNECTION_TOOLS]);

// D864: the member's customer chats, from Axal's own inbox records.
import { CHANNEL_TOOLS } from './tools/channels';
registerMcpTools(CHANNEL_TOOLS);

// D874: the member's recorded calls, from Axal's own meeting records.
import { MEETING_TOOLS } from './tools/meetings';
registerMcpTools(MEETING_TOOLS);

// D1343: Email's context and drafts. Neither sends; sending stays a press in Axal.
import { MAIL_TOOLS } from './tools/mail';
registerMcpTools(MAIL_TOOLS);

// D1588: the deck and raise tools. The write ones only propose; nothing is saved without the founder's press.
import { DECK_TOOLS } from './tools/decks';
registerMcpTools(DECK_TOOLS);
import { TEAM_TOOLS } from './tools/team';
registerMcpTools(TEAM_TOOLS);
