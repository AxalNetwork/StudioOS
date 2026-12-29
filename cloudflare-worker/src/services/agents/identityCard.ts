/**
 * D10631 part 2 (#10631) — who an assistant is, whom it acts for, what it may read and who can step in, for one
 * venture and one viewer. Read from the grants in force now; nothing here is stored and nothing is inferred.
 *
 * EACH PART SPEAKS FOR ITSELF. A part is `{ read: 'ok', … }`, `{ read: 'unreadable' }` when its own read failed, or
 * `{ read: 'not_recorded' }` when no store holds it. A failed read is never an empty list: "nobody can step in" and
 * "this could not be read" are different answers.
 *
 * AUTHORITY IS `maySponsor`, the rule every step of a run asks (D10503). A sponsor whose account is closed or who can
 * no longer manage the team is not named: the card says that the person who added the agent can no longer act.
 *
 * What a proposal actually read is not here. That belongs to the proposal (#10631 part 3).
 */
import type { Env, User } from '../../types';
import { configOf, customMcpEnabled, grantableTools } from '../../integrations/customMcp';
import type { IntegrationRow } from '../../integrations/registry';
import { effectiveAllowlistScope, readAllowlists } from './allowlists';
import type { ToolGrant } from './agentTools';
import { personaOf } from './personas';
import { loadPersonaSettings, personaView } from './rosterAdmin';
import { CANDIDATES_MAX, teamMembers } from './sponsor';
import { maySponsor, type AgentRow, type Scope } from './teams';

export type Person = { uid: string; name: string | null };
type Part<T> = ({ read: 'ok' } & T) | { read: 'unreadable' } | { read: 'not_recorded' };
/** `not_allowed`: granted, and the company's or project's tool list no longer has it. */
export type CardTool = { tool: string; server: string; state: 'ready' | 'disconnected' | 'not_allowed' };
export type IdentityCard = {
  as_of: string;
  who: { kind: 'eadwyn' | 'team_agent'; label: 'AI assistant'; name: string | null; uid: string | null; role_key: string | null; outside: boolean };
  venture: { kind: Scope['kind']; id: number | string; name: string };
  acts_for: Part<{ person: Person; can_act: true } | { person: null; can_act: false; reason: 'sponsor_cannot_act' }>;
  /** `member`: only what the signed-in member can open. `grants`: these tools on the sponsor's own servers, and no others. */
  may_read: Part<{ basis: 'member' } | { basis: 'grants'; tools: CardTool[] }>;
  /** `more`: the team is larger than was checked, so someone else may be able to as well. */
  can_step_in: Part<{ people: Person[]; more: boolean }>;
  state: Part<{ status: AgentRow['status']; paused_reason: string | null }>;
};

const person = (u: Pick<User, 'uid' | 'name'>): Person => ({ uid: String(u.uid), name: u.name || null });
/** A failed read becomes its own answer, logged by the part's name only. */
async function part<T>(name: string, read: () => Promise<Part<T>>): Promise<Part<T>> {
  try { return await read(); } catch { console.warn(`[agents] identity_card_unreadable part=${name}`); return { read: 'unreadable' }; }
}

const stepIn = (env: Env, s: Scope) => part<{ people: Person[]; more: boolean }>('can_step_in', async () => {
  const members = await teamMembers(env, s);
  const able = await Promise.all(members.map((m) => maySponsor(env, s, m)));
  return { read: 'ok', people: members.filter((_, i) => able[i]).map(person), more: members.length >= CANDIDATES_MAX };
});

/** The stored grants, or null when the column does not hold a list of them. `grantsOf` would call that "no tools". */
function storedGrants(json: string): ToolGrant[] | null {
  let v: unknown;
  try { v = JSON.parse(json); } catch { return null; }
  return Array.isArray(v) && v.every((g) => g && typeof g.integration_uid === 'string' && typeof g.tool === 'string') ? v as ToolGrant[] : null;
}

async function toolsOf(env: Env, s: Scope, a: AgentRow): Promise<CardTool[] | null> {
  const grants = storedGrants(a.tool_grants_json);
  if (!grants) return null;
  if (!grants.length) return [];
  const governing = await effectiveAllowlistScope(env, s);
  const lists = governing && await readAllowlists(env, governing);
  if (!lists) return null;
  const rows = (await env.DB.prepare("SELECT * FROM integrations WHERE user_id = ? AND provider_key LIKE 'custom:%'")
    .bind(a.sponsor_user_id).all<IntegrationRow>()).results ?? [];
  return grants.map((g) => {
    const row = rows.find((r) => r.provider_key === `custom:${g.integration_uid}`);
    const offer = row && configOf(row) && customMcpEnabled(env) ? grantableTools(row) : null;
    const allowed = lists.tool_grants === null || lists.tool_grants.some((x) => x.integration_uid === g.integration_uid && x.tool === g.tool);
    return { tool: g.tool, server: row?.display_name || 'Connected server', state: !allowed ? 'not_allowed' : offer?.connected && offer.tools.includes(g.tool) ? 'ready' : 'disconnected' };
  });
}

/** The name the team sees: HQ's name for the persona, else the one it was given. Null when neither can be read. */
async function agentName(env: Env, a: AgentRow): Promise<string | null> {
  const given = [a.first_name, a.last_name].filter(Boolean).join(' ') || null;
  const p = personaOf(a.persona_key);
  if (!p) return given;
  try { return personaView(p, (await loadPersonaSettings(env)).get(p.key)).name || given; } catch { return given; }
}

const ventureOf = (s: Scope): IdentityCard['venture'] => ({ kind: s.kind, id: s.kind === 'company' ? s.uid : s.id, name: s.name });

/** Eadwyn in the member's own chat. The caller has checked that they can open the venture. */
export async function eadwynCard(env: Env, s: Scope, viewer: User, now = new Date()): Promise<IdentityCard> {
  return {
    as_of: now.toISOString(),
    who: { kind: 'eadwyn', label: 'AI assistant', name: 'Eadwyn', uid: null, role_key: null, outside: false },
    venture: ventureOf(s),
    acts_for: { read: 'ok', person: person(viewer), can_act: true },
    may_read: { read: 'ok', basis: 'member' },
    can_step_in: await stepIn(env, s),
    // No store holds a stop for the chat on one venture yet (D10631, "Backend required").
    state: { read: 'not_recorded' },
  };
}

/** One team agent. The caller has checked that the viewer can open its team. */
export async function agentCard(env: Env, s: Scope, a: AgentRow, now = new Date()): Promise<IdentityCard> {
  const [name, acts_for, may_read, can_step_in] = await Promise.all([
    agentName(env, a),
    part<{ person: Person; can_act: true } | { person: null; can_act: false; reason: 'sponsor_cannot_act' }>('acts_for', async () => {
      const u = await env.DB.prepare('SELECT * FROM users WHERE id = ? AND is_active = 1').bind(a.sponsor_user_id).first<User>();
      return u && await maySponsor(env, s, u)
        ? { read: 'ok', person: person(u), can_act: true } : { read: 'ok', person: null, can_act: false, reason: 'sponsor_cannot_act' };
    }),
    // An outside assistant's reads are its own provider's; this platform holds no list of them.
    a.source === 'mcp_client' ? Promise.resolve({ read: 'not_recorded' as const })
      : part<{ basis: 'grants'; tools: CardTool[] }>('may_read', async () => {
        const tools = await toolsOf(env, s, a);
        return tools ? { read: 'ok', basis: 'grants', tools } : { read: 'unreadable' };
      }),
    stepIn(env, s),
  ]);
  return {
    as_of: now.toISOString(),
    who: { kind: 'team_agent', label: 'AI assistant', name, uid: a.uid, role_key: a.role_key, outside: a.source === 'mcp_client' },
    venture: ventureOf(s), acts_for, may_read, can_step_in,
    state: { read: 'ok', status: a.status, paused_reason: a.paused_reason },
  };
}
