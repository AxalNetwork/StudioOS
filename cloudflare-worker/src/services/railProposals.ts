/**
 * `ai_rail_proposals` (migration 506): what a rail option's run leaves for the
 * member to decide, and the member's decision (D780, #2105; D720 §7 and §9).
 *
 * "EADWYN DRAFTS; YOU SEND." A run never writes its output into a record. It
 * calls `proposeRail`, and the row waits. The member's press calls
 * `decideRail`: accept keeps it as Eadwyn wrote it, edit keeps the member's
 * version beside the original, discard throws it away. Writing the kept value
 * into a record is the record's own route, called by the member's Save, never
 * this file.
 *
 * WHO CALLS IT. Every rail option outside Validate (`validate_proposals`) and
 * the zone drafts (`research_zone_drafts`): D780's own two (the Super Admin's
 * `draft:publication-summary` and `draft:legal/notes`), and the other option
 * tasks (D778, D779) as they land.
 *
 * WHAT IT REFUSES.
 *   · A proposal for a field Eadwyn never fills (D777's registry): a payload
 *     that names its `field` is checked before it is stored, AND again when it
 *     is kept (D777 part 3). A proposal stored before its field was listed is
 *     discarded on the press, because it can never become acceptable; a
 *     member's edit that names a listed field is refused and the proposal
 *     stays open. Either way `NeverFillRefusal` is thrown and nothing is kept.
 *   · Another member's row: every read and every decision binds `user_id`.
 *   · A second decision: a row is decided once, atomically
 *     (`WHERE status = 'proposed'`), so two presses cannot both keep it.
 */
import { disclaimerKeyForRole } from './agents/disclaimers';
import type { Env } from '../types';
import { railOptionKey, railPageKey, railRecordKey } from './aiRouter';
import { neverFillMessage, neverFillReason } from './fills/neverFill';
import { recordFill } from './fills/provenance';
import type { Citation, FillClass, FillTarget } from './fills/types';

/** D777 part 3: a press that would keep a value for a field Eadwyn never fills. */
export class NeverFillRefusal extends Error {
  readonly field: string;
  /** True when the stored proposal itself names the field, so it was discarded. */
  readonly discarded: boolean;
  constructor(field: string, discarded: boolean) {
    super(neverFillMessage(field));
    this.name = 'NeverFillRefusal';
    this.field = field;
    this.discarded = discarded;
  }
}

export type RailProposalKind = 'draft' | 'proposal' | 'note';
export type RailProposalStatus = 'proposed' | 'accepted' | 'edited' | 'discarded' | 'withdrawn';
export const RAIL_PROPOSAL_KINDS: readonly RailProposalKind[] = ['draft', 'proposal', 'note'];
export type RailDecision = 'accept' | 'edit' | 'discard';

/** The longest payload stored, as JSON. A wall of text is not a proposal. */
export const MAX_PAYLOAD_CHARS = 16000;

export interface RailProposal {
  uid: string;
  disclaimer_key?: string;
  rail_page: string;
  rail_option: string;
  record_ref: string | null;
  kind: RailProposalKind;
  payload: Record<string, unknown>;
  model: string | null;
  usage_log_id: number | null;
  status: RailProposalStatus;
  decided_payload: Record<string, unknown> | null;
  decided_at: string | null;
  created_at: string;
}

type Row = {
  agent_id?: number | null;
  uid: string; rail_page: string; rail_option: string; record_ref: string | null;
  kind: RailProposalKind; payload_json: string; model: string | null; usage_log_id: number | null;
  status: RailProposalStatus; decided_payload_json: string | null; decided_at: string | null; created_at: string;
};

const parse = (s: string | null): Record<string, unknown> | null => {
  if (!s) return null;
  try { const v = JSON.parse(s); return v && typeof v === 'object' ? v : null; } catch { return null; }
};

function toProposal(r: Row): RailProposal {
  return {
    uid: r.uid, rail_page: r.rail_page, rail_option: r.rail_option, record_ref: r.record_ref,
    kind: r.kind, payload: parse(r.payload_json) || {}, model: r.model, usage_log_id: r.usage_log_id,
    status: r.status, decided_payload: parse(r.decided_payload_json), decided_at: r.decided_at, created_at: r.created_at,
  };
}

/** Enrich only the already owner-gated rows; role metadata never comes from model output. */
async function withAgentDisclaimers(env: Env, rows: Row[]): Promise<RailProposal[]> {
  const ids = [...new Set(rows.flatMap((r) => r.agent_id == null ? [] : [r.agent_id]))];
  const keys = new Map<number, string>();
  if (ids.length) {
    const agents = await env.DB.prepare('SELECT id, role_key FROM team_agents WHERE id IN (SELECT value FROM json_each(?))')
      .bind(JSON.stringify(ids)).all<{ id: number; role_key: string }>();
    for (const agent of agents.results ?? []) {
      const key = disclaimerKeyForRole(agent.role_key);
      if (key) keys.set(agent.id, key);
    }
  }
  return rows.map((r) => ({ ...toProposal(r), ...(r.agent_id != null && keys.has(r.agent_id) ? { disclaimer_key: keys.get(r.agent_id)! } : {}) }));
}

export interface ProposeInput {
  userId: number;
  page: string;
  option: string;
  record?: string | null;
  kind: RailProposalKind;
  payload: Record<string, unknown>;
  model?: string | null;
  usageLogId?: number | null;
  /** D1496 part 2 (#3842): the team agent that made it (`ai_rail_proposals.agent_id`, migration 712); the row stays the sponsor's. */
  agentId?: number | null;
  /** #3846 (#3742 E2): the task the agent worked on (`task_id`, migration 727). Agents only. */
  taskId?: number | null;
  /**
   * #3846: the run's identity, `agent:<run uid>` (`run_key`, unique in migration
   * 727). A second proposal for the same key is never stored: `proposeRail`
   * answers the one already there. Agents only.
   */
  runKey?: string | null;
}

/** A run key as `agentRun` writes it: `agent:` and the run uid. */
export const RUN_KEY_RE = /^agent:[A-Za-z0-9-]{8,64}$/;

/**
 * Why a proposal may not be stored, or null when it may. A reason rather than a
 * boolean, so a caller can say what was refused.
 */
export function proposeRefusal(input: ProposeInput): string | null {
  if (!Number.isSafeInteger(input.userId) || input.userId <= 0) return 'no member';
  if (!railPageKey(input.page)) return 'not a rail page';
  if (!railOptionKey(input.option)) return 'not a rail option';
  if (input.record != null && !railRecordKey(input.record)) return 'not a record';
  if (input.agentId != null && !(Number.isSafeInteger(input.agentId) && input.agentId > 0)) return 'not an agent';
  if ((input.taskId != null || input.runKey != null) && input.agentId == null) return 'a task or a run key is an agent\'s';
  if (input.taskId != null && !(Number.isSafeInteger(input.taskId) && input.taskId > 0)) return 'not a task';
  if (input.runKey != null && !RUN_KEY_RE.test(input.runKey)) return 'not a run key';
  if (!RAIL_PROPOSAL_KINDS.includes(input.kind)) return 'not a kind';
  if (!input.payload || typeof input.payload !== 'object' || Array.isArray(input.payload)) return 'no payload';
  if (JSON.stringify(input.payload).length > MAX_PAYLOAD_CHARS) return 'payload too long';
  const field = input.payload.field;
  if (typeof field === 'string' && neverFillReason(field)) return 'a field Eadwyn never fills';
  return null;
}

/** Store what a run proposed. Throws with the refusal's reason; returns the new row. */
export async function proposeRail(env: Env, input: ProposeInput): Promise<RailProposal> {
  const why = proposeRefusal(input);
  if (why) throw new Error(`ai_rail_proposals: ${why}`);
  const uid = crypto.randomUUID();
  const values = [
    uid, input.userId, railPageKey(input.page), railOptionKey(input.option),
    input.record != null ? railRecordKey(input.record) : null, input.kind,
    JSON.stringify(input.payload), input.model ?? null, input.usageLogId ?? null,
  ];
  // D1496 part 2: an agent's proposal names its agent; #3846: a run's, its task and run key too.
  // A member's own keeps the statement it had.
  if (input.agentId != null && (input.taskId != null || input.runKey != null)) {
    try {
      await env.DB.prepare(
        `INSERT INTO ai_rail_proposals
           (uid, user_id, rail_page, rail_option, record_ref, kind, payload_json, model, usage_log_id, agent_id, task_id, run_key)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(...values, input.agentId, input.taskId ?? null, input.runKey ?? null).run();
    } catch (e) {
      // #3846: another attempt of the same run stored its proposal first; that one is the run's.
      const first = input.runKey && /UNIQUE/i.test(String((e as Error)?.message)) ? await railByRunKey(env, input.userId, input.runKey) : null;
      if (first) return first;
      throw e;
    }
  } else if (input.agentId != null) {
    await env.DB.prepare(
      `INSERT INTO ai_rail_proposals
         (uid, user_id, rail_page, rail_option, record_ref, kind, payload_json, model, usage_log_id, agent_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(...values, input.agentId).run();
  } else {
    await env.DB.prepare(
      `INSERT INTO ai_rail_proposals
         (uid, user_id, rail_page, rail_option, record_ref, kind, payload_json, model, usage_log_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(...values).run();
  }
  const row = await getRail(env, input.userId, uid);
  if (!row) throw new Error('ai_rail_proposals: the row could not be read back');
  return row;
}

/** #3846: the proposal a run stored under its key (the sponsor's row), or null. */
export async function railByRunKey(env: Env, userId: number, runKey: string): Promise<RailProposal | null> {
  if (!RUN_KEY_RE.test(runKey)) return null;
  const row = await env.DB.prepare(
    `SELECT *
       FROM ai_rail_proposals WHERE run_key = ? AND user_id = ?`,
  ).bind(runKey, userId).first<Row>();
  return row ? (await withAgentDisclaimers(env, [row]))[0] : null;
}

// Literal SQL throughout this file, so the schema guards can read every statement.
const ownRow = (env: Env, userId: number, uid: string) => env.DB.prepare(
  `SELECT *
     FROM ai_rail_proposals WHERE uid = ? AND user_id = ?`,
).bind(uid, userId).first<Row>();

/** One of the member's own proposals, by uid, or null. */
export async function getRail(env: Env, userId: number, uid: string): Promise<RailProposal | null> {
  const row = await ownRow(env, userId, uid);
  return row ? (await withAgentDisclaimers(env, [row]))[0] : null;
}

/** The member's own proposals for one option, newest first; `record` and `status` narrow them. */
/**
 * The member's own rows, newest first, at most 50. A rail option, or (D1442,
 * the Ask panel's "N waiting") a rail page, picks them: at least one of the
 * two, never neither. `run` narrows to the rows one run proposed
 * (`usage_log_id`). Every filter is a bound `? IS NULL OR column = ?` pair,
 * and `user_id` is always bound.
 */
export async function listRail(env: Env, userId: number, q: { option?: string | null; page?: string | null; record?: string | null; status?: RailProposalStatus | null; run?: number | null }): Promise<RailProposal[]> {
  const option = q.option != null ? railOptionKey(q.option) : null;
  if (q.option != null && !option) return [];
  const page = q.page != null ? railPageKey(q.page) : null;
  if (q.page != null && !page) return [];
  if (!option && !page) return [];
  const record = q.record != null ? railRecordKey(q.record) : null;
  if (q.record != null && !record) return [];
  const run = q.run != null && Number.isSafeInteger(q.run) && q.run > 0 ? q.run : null;
  if (q.run != null && run == null) return [];
  // A null filter matches every row: `? IS NULL OR column = ?`, bound twice.
  const r = await env.DB.prepare(
    `SELECT *
       FROM ai_rail_proposals
      WHERE user_id = ?
        AND (? IS NULL OR rail_option = ?)
        AND (? IS NULL OR rail_page = ?)
        AND (? IS NULL OR record_ref = ?)
        AND (? IS NULL OR status = ?)
        AND (? IS NULL OR usage_log_id = ?)
      ORDER BY id DESC LIMIT 50`,
  ).bind(userId, option, option, page, page, record, record, q.status || null, q.status || null, run, run).all<Row>();
  return withAgentDisclaimers(env, r.results || []);
}

/**
 * The member's press on one of their own proposals. Returns the decided row,
 * or null when there is no such proposal of theirs or it was already decided.
 * `edit` needs the member's version, and records it beside Eadwyn's.
 */
export async function decideRail(env: Env, userId: number, uid: string, decision: RailDecision, edited?: Record<string, unknown> | null): Promise<RailProposal | null> {
  return decideRailAs(env, { ownerId: userId, deciderId: null }, uid, decision, edited);
}

/** The refusal's words, wherever such a proposal can be accepted. */
export const STALE_WORDS = 'This agent’s sponsor changed after it proposed this. Discard it and run the agent again for its new sponsor.';

/**
 * D10630 part 2: whether an agent's proposal was made for a sponsor who has since been replaced. It was read and paid
 * for on their authority, so it can be discarded but not kept. The agent's events are asked too, for a sponsor who
 * left and came back. False for a proposal no team agent made. Each UPDATE that keeps one (`decideRailAs`, `acceptDraft`,
 * `acceptPlan`) repeats the condition, so a sponsor who changes after the read still stops the write.
 */
export async function agentProposalStale(env: Env, uid: string): Promise<boolean> {
  return !!(await env.DB.prepare(
    `SELECT 1 AS ok FROM ai_rail_proposals p JOIN team_agents a ON a.id = p.agent_id
      WHERE p.uid = ? AND (p.user_id <> a.sponsor_user_id
        OR EXISTS (SELECT 1 FROM team_agent_events e WHERE e.agent_id = p.agent_id AND e.kind = 'sponsor_changed' AND datetime(e.created_at) > datetime(p.created_at)))`,
  ).bind(uid).first<{ ok: number }>());
}

/**
 * THE decide: the member's own press (`decideRail`) and, D1496 part 3
 * (#3843), a team manager's or the agent's sponsor's press on an agent's
 * proposal from the queue (`services/agents/queue.ts`, which checks the gate
 * before it calls this). `ownerId` is the row's `user_id` (an agent's
 * proposal is its sponsor's); `deciderId` is who pressed from the queue,
 * written to `decided_by_user_id` (migration 712). The member's own press
 * passes null and keeps the statements it had: its row's owner decided it.
 * Once only, atomically; the never-fill check runs here for both. #3742 E3 hooks the Workflow `decision` event to this one function.
 */
export async function decideRailAs(env: Env, who: { ownerId: number; deciderId: number | null }, uid: string, decision: RailDecision, edited?: Record<string, unknown> | null): Promise<RailProposal | null> {
  const userId = who.ownerId;
  const status: RailProposalStatus | null = decision === 'accept' ? 'accepted' : decision === 'edit' ? 'edited' : decision === 'discard' ? 'discarded' : null;
  if (!status) return null;
  // #9283 part 2: a proposal asked for in a team room is decided by the person named there, whichever route is pressed.
  const { roomDecisionRefusal, replyInRoom } = await import('./teamRoomRequests');
  if (await roomDecisionRefusal(env, uid, who.deciderId ?? who.ownerId, decision)) return null;
  // D1263: these decisions must pin/link and audit in their own atomic founder writer.
  const row = await ownRow(env, userId, uid);
  const routed = row ? toProposal(row) : null;
  if (routed && ['raise:evidence', 'raise:evidence-link'].includes(routed.rail_option)) return null;
  // D1583 (#3830): a derived teaser, one-pager or memo is kept only by its own route, which stores it with the
  // accept in one batch (`routes/deck_derive.ts`); here it can only be discarded.
  if (routed && routed.rail_option.startsWith('derive:') && status !== 'discarded') return null;
  // D4170 (#4170): a data room proposal's one file change is written only by the room's own accept, behind the
  // room's gate (`routes/data_room_proposals.ts`); here it can only be discarded.
  // D4488: Distribution acceptance requires fresh venture access and the creative transaction.
  if (routed?.rail_option === 'draft:distribution' && status !== 'discarded') return null;
  if (routed && routed.rail_option.startsWith('dataroom:') && status !== 'discarded') return null;
  // D6909 part 4: a mark-request draft is kept only by its own route, behind the investor's held scope or HQ's gate
  // (`routes/mark_request_drafts.ts`); here it can only be discarded.
  if (routed && routed.rail_option.startsWith('markreq:') && status !== 'discarded') return null;
  // D6897 part 3: a Share outside Axal draft is kept only by its own route, behind the founders' Evidence gate
  // (`routes/raise_share_drafts.ts`); here it can only be discarded.
  if (routed && routed.rail_option.startsWith('share:') && status !== 'discarded') return null;
  // D5461: a deal preparation proposal is kept only by its own route, through the draft's revision-checked save after
  // the source and model-use rechecks (`routes/admin_deal_preparation_assist.ts`); here it can only be discarded.
  if (routed && routed.rail_option.startsWith('dealprep:') && status !== 'discarded') return null;
  // D5918: a Closing owner/due proposal is kept only by its own route, which writes the checklist item and its
  // event in one batch while the item still holds the owner and due date it was proposed from
  // (`routes/closing_rail_run.ts`); here it can only be discarded.
  if (routed?.rail_option === 'closing:owner-due' && status !== 'discarded') return null;
  if (status === 'edited' && (!edited || typeof edited !== 'object' || JSON.stringify(edited).length > MAX_PAYLOAD_CHARS)) return null;
  // D777 part 3: keeping a value re-checks the never-fill registry. The stored
  // field may have been listed since it was proposed, and an edit may name one.
  if (status === 'accepted' || status === 'edited') {
    const open = routed;
    if (open && open.status === 'proposed') {
      // D10630 part 2: the old sponsor's own press is refused here, the queue's before it gets here.
      if (row?.agent_id != null && await agentProposalStale(env, uid)) return null;
      const stored = open.payload.field;
      if (typeof stored === 'string' && neverFillReason(stored)) {
        if (who.deciderId != null) {
          await env.DB.prepare(
            `UPDATE ai_rail_proposals
                SET status = 'discarded', decided_at = CURRENT_TIMESTAMP, decided_by_user_id = ?, updated_at = CURRENT_TIMESTAMP
              WHERE uid = ? AND user_id = ? AND status = 'proposed'`,
          ).bind(who.deciderId, uid, userId).run();
        } else {
          await env.DB.prepare(
            `UPDATE ai_rail_proposals
                SET status = 'discarded', decided_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
              WHERE uid = ? AND user_id = ? AND status = 'proposed'`,
          ).bind(uid, userId).run();
        }
        throw new NeverFillRefusal(stored, true);
      }
      const named = status === 'edited' ? edited?.field : undefined;
      if (typeof named === 'string' && neverFillReason(named)) throw new NeverFillRefusal(named, false);
    }
  }
  const kept = status === 'edited' ? JSON.stringify(edited) : null;
  // D10630 part 2: keeping an agent's proposal asks `agentProposalStale` again inside the write, so a sponsor who
  // changes after the check above still stops it.
  const res = row?.agent_id != null && status !== 'discarded'
    ? await env.DB.prepare(
      `UPDATE ai_rail_proposals
          SET status = ?, decided_payload_json = ?, decided_at = CURRENT_TIMESTAMP, decided_by_user_id = COALESCE(?, decided_by_user_id), updated_at = CURRENT_TIMESTAMP
        WHERE uid = ? AND user_id = ? AND status = 'proposed'
          AND NOT EXISTS (SELECT 1 FROM team_agents a WHERE a.id = ai_rail_proposals.agent_id AND a.sponsor_user_id <> ai_rail_proposals.user_id)
          AND NOT EXISTS (SELECT 1 FROM team_agent_events e WHERE e.agent_id = ai_rail_proposals.agent_id AND e.kind = 'sponsor_changed'
            AND datetime(e.created_at) > datetime(ai_rail_proposals.created_at))`,
    ).bind(status, kept, who.deciderId, uid, userId).run()
    : who.deciderId != null
    ? await env.DB.prepare(
      `UPDATE ai_rail_proposals
          SET status = ?, decided_payload_json = ?, decided_at = CURRENT_TIMESTAMP, decided_by_user_id = ?, updated_at = CURRENT_TIMESTAMP
        WHERE uid = ? AND user_id = ? AND status = 'proposed'`,
    ).bind(status, kept, who.deciderId, uid, userId).run()
    : await env.DB.prepare(
      `UPDATE ai_rail_proposals
          SET status = ?, decided_payload_json = ?, decided_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
        WHERE uid = ? AND user_id = ? AND status = 'proposed'`,
    ).bind(status, kept, uid, userId).run();
  if (!res.meta?.changes) return null;
  const decided = await getRail(env, userId, uid);
  // #3742 E3 (D1528): an agent run's proposal sends its decision to the waiting run. Never while the engine is off.
  if (decided && env.AGENT_ENGINE && env.AGENT_ENGINE !== 'off') {
    try {
      const { deliverDecision } = await import('../agents/loop');
      await deliverDecision(env, uid, decided.status);
    } catch { console.warn('[rail] agent_decision_undelivered'); }
  }
  if (decided) {
    try { await replyInRoom(env, uid); } catch { console.warn('[rooms] reply_failed'); }
  }
  // D1530 (#3849, E5): a handoff's proposal makes (or ends) its step of the chain. Never while the engine is off.
  if (decided && decided.rail_option === 'propose:handoff' && env.AGENT_ENGINE && env.AGENT_ENGINE !== 'off') {
    try {
      const { decideHandoff } = await import('./agents/handoffs');
      await decideHandoff(env, uid, decided.status, who.deciderId ?? who.ownerId, decided.decided_payload);
    } catch { console.warn('[rail] handoff_decision_unapplied'); }
  }
  return decided;
}

/** The platform takes back a member's open proposals on a record that moved on. Returns how many. */
export async function withdrawRail(env: Env, userId: number, option: string, record: string): Promise<number> {
  const o = railOptionKey(option);
  const r = railRecordKey(record);
  if (!o || !r) return 0;
  const res = await env.DB.prepare(
    `UPDATE ai_rail_proposals SET status = 'withdrawn', updated_at = CURRENT_TIMESTAMP
      WHERE user_id = ? AND rail_option = ? AND record_ref = ? AND status = 'proposed'`,
  ).bind(userId, o, r).run();
  return Number(res.meta?.changes || 0);
}

/**
 * D777 part 3: record the one value a member kept from a rail placement, after
 * the record's own Save has written it. One proposal, one field, one row: a
 * placement is accepted one by one, so nothing here records in bulk.
 *
 * The proposal must be the member's own, a `proposal` (not a draft or a note),
 * and kept (`accepted` or `edited`). Its run (`usage_log_id`) and the proposal
 * itself (`ai_proposal_id`, migration 518) are copied onto the provenance row,
 * so the field can say which run placed it and what it cost. `recordFill`
 * refuses a field Eadwyn never fills, whatever the caller passed.
 */
export interface RailFillInput {
  userId: number;
  uid: string;
  target: FillTarget;
  /** What the record's Save actually wrote. */
  writtenValue: string;
  fillClass: FillClass;
  citation?: Citation | null;
  targetRowRef?: string | null;
}

export async function recordRailFill(env: Env, input: RailFillInput): Promise<number> {
  const row = await env.DB.prepare(
    `SELECT id, rail_option, kind, status, payload_json, decided_payload_json, model, usage_log_id
       FROM ai_rail_proposals WHERE uid = ? AND user_id = ?`,
  ).bind(input.uid, input.userId).first<{
    id: number; rail_option: string; kind: RailProposalKind; status: RailProposalStatus;
    payload_json: string; decided_payload_json: string | null; model: string | null; usage_log_id: number | null;
  }>();
  if (!row) throw new Error('ai_rail_proposals: no such proposal of yours');
  if (row.kind !== 'proposal') throw new Error('ai_rail_proposals: only a placement proposal fills a field');
  if (row.status !== 'accepted' && row.status !== 'edited') throw new Error('ai_rail_proposals: the proposal has not been kept');
  const payload = parse(row.payload_json) || {};
  const value = payload.value ?? payload.text ?? '';
  return recordFill(env, {
    target: input.target,
    proposalId: null,
    aiProposalId: row.id,
    usageLogId: row.usage_log_id,
    fillClass: input.fillClass,
    proposedValue: typeof value === 'string' ? value : JSON.stringify(value),
    writtenValue: input.writtenValue,
    citation: input.citation ?? null,
    model: row.model,
    task: row.rail_option,
    decidedBy: input.userId,
    targetRowRef: input.targetRowRef ?? null,
  });
}
