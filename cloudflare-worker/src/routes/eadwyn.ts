/**
 * /api/eadwyn — the Worker AI rail's conversations, and the connectors in
 * them (D652, #1464, part of D649).
 *
 * The rail's "Read this page back" (`POST /api/ai/workspace/explain`) stays
 * where it is. This adds what the canvas's `rail` and `railList` screens
 * draw: a conversation the member types into, its connector switches, answers
 * that name the connector they read, and the "Ready to send" card.
 *
 *   GET    /connectors                 the member's connections, for the "+" menu
 *   GET    /conversations?scope=&id=   the member's conversations in that company or project (D9277)
 *   GET    /conversations?workspace=   the member's conversations on that workspace (older clients)
 *   GET    /conversations/mine         every conversation the member has, for Studio's phone list (D701)
 *   POST   /conversations              { scope, id, workspace? } start one in that space (every switch off)
 *   GET    /conversations/:uid?before=&limit=   one page of its messages, newest page first, and their actions (D9290)
 *   DELETE /conversations/:uid         delete it, with its messages and actions
 *   PUT    /conversations/:uid/connectors   the switches, as a whole set
 *   POST   /conversations/:uid/quote   what one run would hold, before Send (D1442)
 *   POST   /conversations/:uid/ask     one run
 *   POST   /actions/:uid/confirm       the member's Send: the only write
 *   POST   /actions/:uid/cancel        the member's Cancel
 *   GET    /deck-tools?project=        D1588 (#3835): the deck and raise tools this member may use there
 *   POST   /deck-tools/:name           { project, args }: one call, in the member's own access → { result }
 *
 * Everything is the caller's own: every read is `WHERE user_id = ?`, and a
 * uid that is someone else's answers 404, the same as one that does not exist.
 *
 * D1442 (#3991): a support session (an impersonated token) and an Explorer
 * are refused on create, quote and ask before anything is read, run or held
 * (`askRefusal`), the panel's rule AK13 on the server. The quote and the ask
 * build their run from one helper (`askRunOptions`), so the hold the panel
 * shows before Send is the hold the run places.
 *
 * D9277 (#9277): A CONVERSATION'S SPACE. Every conversation belongs to exactly
 * one company or one project (`services/eadwynSpace.ts`), named when it starts
 * and never moved. A project under a company is not in the company's space, and
 * the company is not in the project's. Every read of a conversation, every
 * switch change, quote, ask and Send re-reads the member's access to that space
 * (403 `space_access_lost`); a pending action stores the space it was proposed
 * in and confirm re-checks it. The connector readers and the run are given the
 * space and read only its records; each source under an answer names it. A row
 * from before spaces with no company stays readable by its owner, and is never
 * run (409 `no_space`). Deleting a conversation and cancelling an action need
 * no space: both are the owner's own, and neither reads or sends anything.
 *
 * A company space still runs only while that company is the member's active one
 * (`company_changed` otherwise), as before.
 *
 * D9290 (#9290): A TURN IS STORED BEFORE ITS RUN. An ask carries a run id (`run_id`, or one the Worker makes). The
 * member's turn is stored under it before the model is called, and nothing runs if it cannot be. The model's answer
 * is parked on that turn in one small write, then stored as the reply under the same id; the run's hold is taken
 * under the id too (`idempotencyKey`), so one id is charged once. A replayed request with that id returns the
 * stored reply, finishes a parked one, or says the reply was lost; it never runs the model a second time. A reader
 * that fails is listed under the answer as `unavailable`, never left out, and the model is told it could not be
 * read. An attached file is read for that message only: its text is never stored, and the stored turn says so. The
 * detail read is paged with `before=`.
 */
import { Hono } from 'hono';
import type { Context } from 'hono';
import type { Env, User } from '../types';
import { requireAuth, selectJwt } from '../auth';
import { activeCompanyFor } from '../middleware/activeCompany';
import { ensureTier } from '../middleware/requireTier';
import { canAccessProject } from '../services/projectAccess';
import { projectInActiveCompany } from '../services/tenancyScope';
import {
  SPACE_REFUSALS,
  parseSpaceRef,
  projectInSpace,
  publicSpace,
  recheckSpace,
  resolveSpace,
  spaceChecker,
  spaceColumns,
  type Space,
  type SpaceCheck,
} from '../services/eadwynSpace';
import { run as aiRun, quoteRun, type RunOptions } from '../services/aiRouter';
import { isExplorer } from '../services/fills/scopes';
import { modelById, providerModelById } from '../services/ai/catalogue';
import { refuse } from '../util/refusal';
import {
  ensureIntegrationsSchema,
  getDescriptor,
  getProviderImpl,
  type IntegrationRow,
  type PushPreview,
} from '../integrations/registry';
import { ensureRole, logEvent, pushScopeRefusal } from './integrations';
import { ProviderPausedError, pausedSentence, providerPaused } from '../services/providerPause';
import { CONNECTOR_READERS } from '../services/eadwynReaders';
import { eadwynToolInfo, runEadwynToolCalls, type EadwynContext } from '../services/eadwynTools';
import { DECK_PAGE } from '../services/decks/eadwynDeckTools';
import { DECK_TOOLS } from '../mcp/tools/decks';
import { pageFromPath, railFor, refuseAssistOff, runRefusalView } from '../util/railContext';
import { UNTRUSTED_RULE, untrustedBlock } from '../services/ai/untrusted';
import {
  SEND_TARGETS,
  actionEnvelope,
  attentionReason,
  canonicalContent,
  isExpired,
  normaliseConnectorKeys,
  parseConnectorKeys,
  parseEnvelope,
  parseModelReply,
  payloadHash,
  readableConnectors,
  sourceFor,
  validateSend,
  type ConnectorSource,
  type SendProposal,
} from '../services/eadwynConnectors';

const eadwyn = new Hono<{ Bindings: Env }>();

const UID_RE = /^[0-9a-f]{32}$/;
const MAX_QUESTION = 2000;
const MAX_FILE_TEXT = 8000;
const HISTORY_TURNS = 10;
/** D9290: a run id the client chose (a uuid, or 32 hex), or one the Worker made. */
const RUN_ID_RE = /^[A-Za-z0-9-]{16,64}$/;
/** D9290: the detail read's page, newest messages first. */
const PAGE_DEFAULT = 50;
const PAGE_MAX = 100;
/** A row still `sending` this long after its claim stopped part-way; see `releaseStranded`. */
const STRANDED_MINUTES = 10;

function newUid(): string {
  const buf = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(buf).map((b) => b.toString(16).padStart(2, '0')).join('');
}

function safeJson<T>(s: string | null | undefined, def: T): T {
  if (!s) return def;
  try { return JSON.parse(s) as T; } catch { return def; }
}

interface ConversationRow {
  id: number; uid: string; user_id: number; company_id: number | null;
  scope_kind: string | null; project_id: number | null;
  workspace: string; title: string; connectors_json: string;
  created_at: string; updated_at: string;
}

interface ActionRow {
  id: number; uid: string; conversation_id: number; user_id: number; company_id: number | null;
  scope_kind: string | null; project_id: number | null;
  integration_id: number; provider_key: string; target_label: string; summary: string;
  payload_json: string; payload_hash: string; status: string; result_summary: string | null;
  created_at: string; decided_at: string | null;
}

async function loadConversation(env: Env, uid: string, userId: number): Promise<ConversationRow | null> {
  if (!UID_RE.test(uid)) return null;
  return (await env.DB.prepare('SELECT * FROM eadwyn_conversations WHERE uid = ? AND user_id = ?')
    .bind(uid, userId).first<ConversationRow>()) || null;
}

async function loadAction(env: Env, uid: string, userId: number): Promise<ActionRow | null> {
  if (!UID_RE.test(uid)) return null;
  return (await env.DB.prepare('SELECT * FROM eadwyn_pending_actions WHERE uid = ? AND user_id = ?')
    .bind(uid, userId).first<ActionRow>()) || null;
}

/** The member's connections, newest first, one per provider. */
async function loadConnections(env: Env, userId: number): Promise<IntegrationRow[]> {
  const rows = await env.DB.prepare('SELECT * FROM integrations WHERE user_id = ? ORDER BY id DESC')
    .bind(userId).all<IntegrationRow>();
  return rows.results ?? [];
}

/** `space` is the one the member was just found to be in; null for a row with no company or project (D9277). */
function publicConversation(row: ConversationRow, space: Space | null) {
  return {
    uid: row.uid,
    workspace: row.workspace,
    space: publicSpace(space),
    title: row.title,
    connectors: parseConnectorKeys(row.connectors_json),
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

/**
 * What the card shows. `content` is what Send sends, as the provider's
 * preview resolved it: the record and every field with its value. `payload`
 * is the push payload itself. `summary` is the model's line, which the card
 * labels as Eadwyn's words. A row stored before content existed has
 * `content: null` and cannot be sent (confirm answers `content_changed`).
 */
function publicAction(row: ActionRow) {
  const envelope = parseEnvelope(row.payload_json);
  return {
    uid: row.uid,
    connector: row.provider_key,
    connector_name: getDescriptor(row.provider_key)?.display_name || row.provider_key,
    target: row.target_label,
    summary: row.summary,
    content: envelope?.content ?? null,
    payload: envelope?.send ?? safeJson<Record<string, unknown>>(row.payload_json, {}),
    status: row.status,
    result_summary: row.result_summary,
    created_at: row.created_at,
    decided_at: row.decided_at,
  };
}

// ──────────────────────────────────────────────────────────────── connectors

/**
 * GET /connectors — the "Connectors ›" list: the member's connections, one
 * per provider, each with the reason it cannot be used ('' when it can). A
 * row with a reason is drawn greyed with that reason, as `railList` draws
 * "Sign-in expired".
 */
eadwyn.get('/connectors', async (c) => {
  await ensureIntegrationsSchema(c.env);
  const user = await requireAuth(c);
  const seen = new Set<string>();
  const out: { key: string; name: string; reason: string }[] = [];
  for (const row of await loadConnections(c.env, user.id)) {
    if (seen.has(row.provider_key) || !getDescriptor(row.provider_key)) continue;
    seen.add(row.provider_key);
    out.push({
      key: row.provider_key,
      name: getDescriptor(row.provider_key)!.display_name,
      reason: attentionReason(row),
    });
  }
  out.sort((a, b) => a.name.localeCompare(b.name));
  return c.json({ connectors: out });
});

// ────────────────────────────────────────────────────────────── conversations

/** D9277: the refusal for a stored row whose space did not check out. */
function spaceRefusal(c: Context<{ Bindings: Env }>, check: Extract<SpaceCheck, { ok: false }>) {
  return check.reason === 'no_space'
    ? refuse(c, 409, { code: 'no_space', message: SPACE_REFUSALS.no_space })
    : refuse(c, 403, { code: 'space_access_lost', message: SPACE_REFUSALS.space_access_lost });
}

/**
 * D9277: `?scope=company|project&id=` lists the member's conversations in that space, once the member is found to be
 * in it (403 `space_not_member`). `?workspace=` keeps working for older clients: the rows on that workspace whose
 * space the member is still in, plus their rows with no space.
 */
eadwyn.get('/conversations', async (c) => {
  const user = await requireAuth(c);
  const scope = c.req.query('scope');
  if (scope !== undefined || c.req.query('id') !== undefined) {
    const ref = parseSpaceRef(scope, c.req.query('id'));
    if (!ref) return refuse(c, 400, { code: 'space_invalid', message: SPACE_REFUSALS.space_invalid });
    const space = await resolveSpace(c.env, user, ref);
    if (!space) return refuse(c, 403, { code: 'space_not_member', message: SPACE_REFUSALS.space_not_member });
    // A company row the previous Worker wrote has no scope_kind yet; it is still company scope.
    const rows = ref.scope === 'company'
      ? await c.env.DB.prepare(
        'SELECT * FROM eadwyn_conversations WHERE user_id = ? AND (scope_kind = \'company\' OR scope_kind IS NULL) AND company_id = ? AND project_id IS NULL ' +
        'ORDER BY updated_at DESC, id DESC LIMIT 20',
      ).bind(user.id, ref.id).all<ConversationRow>()
      : await c.env.DB.prepare(
        'SELECT * FROM eadwyn_conversations WHERE user_id = ? AND scope_kind = \'project\' AND project_id = ? ORDER BY updated_at DESC, id DESC LIMIT 20',
      ).bind(user.id, ref.id).all<ConversationRow>();
    return c.json({ space: publicSpace(space), conversations: (rows.results ?? []).map((r) => publicConversation(r, space)) });
  }
  const workspace = String(c.req.query('workspace') || '').trim().slice(0, 60);
  if (!workspace) return c.json({ error: 'workspace is required' }, 400);
  const rows = await c.env.DB.prepare(
    'SELECT * FROM eadwyn_conversations WHERE user_id = ? AND workspace = ? ORDER BY updated_at DESC, id DESC LIMIT 20',
  ).bind(user.id, workspace).all<ConversationRow>();
  const check = spaceChecker(c.env, user);
  const out: ReturnType<typeof publicConversation>[] = [];
  for (const r of rows.results ?? []) {
    const k = await check(r);
    if (k.ok) out.push(publicConversation(r, k.space));
    else if (k.reason === 'no_space') out.push(publicConversation(r, null));
  }
  return c.json({ conversations: out });
});

/**
 * D701 — the caller's conversations across both stores, for the Conversations
 * list on Studio's phone page (#1663). It is registered BEFORE
 * `/conversations/:uid`: after it, "mine" would reach `loadConversation`,
 * fail `UID_RE` and answer 404.
 *
 * - The rail's: the caller's 20 newest `eadwyn_conversations`, each with its
 *   message count. An empty title reads "<workspace> conversation".
 * - Profiling: ONE `advisor_conversations` row, the one `/api/advisor/start`
 *   resumes (the newest active row) or, with none active, the newest of any
 *   state, which `/progress` reads. Listing every row would repeat "Profiling
 *   questions" once per restart. Its count is its user and assistant messages.
 *
 * Every query is `WHERE user_id = ?` with the caller from `requireAuth`; the
 * read takes no id and no parameter, and writes nothing (`releaseStranded` is
 * not called). Each half is read on its own: one that throws is left out and
 * named in `unreadable`, so the page says that half could not be read rather
 * than "no conversations".
 */
interface MineRow {
  id: string;
  kind: 'eadwyn' | 'profiling';
  title: string;
  workspace: string | null;
  /** D9277: the rail row's company or project; null for profiling and for a rail row with neither. */
  space: { scope: 'company' | 'project'; id: number; name: string | null } | null;
  updated_at: string;
  messages: number;
  answered: number | null;
  total: number | null;
  active: boolean;
}

/** A stored time as milliseconds; SQLite's 'YYYY-MM-DD HH:MM:SS' is UTC. */
function storedMs(at: string): number {
  const s = String(at ?? '').trim();
  const iso = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(s) ? `${s.replace(' ', 'T')}Z` : s;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : 0;
}

eadwyn.get('/conversations/mine', async (c) => {
  const user = await requireAuth(c);
  const unreadable: Array<'eadwyn' | 'profiling'> = [];
  const rows: Array<MineRow & { _id: number }> = [];

  try {
    const rail = await c.env.DB.prepare(
      `SELECT c.id, c.uid, c.workspace, c.title, c.updated_at, c.scope_kind, c.company_id, c.project_id,
              (SELECT COUNT(*) FROM eadwyn_messages m WHERE m.conversation_id = c.id) AS messages
         FROM eadwyn_conversations c
        WHERE c.user_id = ?
        ORDER BY c.updated_at DESC, c.id DESC
        LIMIT 20`,
    ).bind(user.id).all<{
      id: number; uid: string; workspace: string; title: string; updated_at: string; messages: number;
      scope_kind: string | null; company_id: number | null; project_id: number | null;
    }>();
    // D9277: a row whose space the member lost is left out; a row with no space is the owner's own and stays.
    const check = spaceChecker(c.env, user);
    for (const r of rail.results ?? []) {
      const k = await check(r);
      if (!k.ok && k.reason === 'space_access_lost') continue;
      const title = String(r.title ?? '').trim();
      rows.push({
        _id: Number(r.id),
        id: r.uid,
        kind: 'eadwyn',
        title: title || `${r.workspace} conversation`,
        workspace: r.workspace,
        space: k.ok ? publicSpace(k.space) : null,
        updated_at: r.updated_at,
        messages: Number(r.messages),
        answered: null,
        total: null,
        active: false,
      });
    }
  } catch {
    unreadable.push('eadwyn');
  }

  try {
    type P = { id: number; uid: string; state: string; answered_count: number; total_questions: number; updated_at: string; messages: number };
    const active = await c.env.DB.prepare(
      `SELECT a.id, a.uid, a.state, a.answered_count, a.total_questions, a.updated_at,
              (SELECT COUNT(*) FROM advisor_messages m WHERE m.conversation_id = a.id AND m.role IN ('user', 'assistant')) AS messages
         FROM advisor_conversations a
        WHERE a.user_id = ? AND a.state = 'active'
        ORDER BY a.id DESC
        LIMIT 1`,
    ).bind(user.id).first<P>();
    const row = active ?? await c.env.DB.prepare(
      `SELECT a.id, a.uid, a.state, a.answered_count, a.total_questions, a.updated_at,
              (SELECT COUNT(*) FROM advisor_messages m WHERE m.conversation_id = a.id AND m.role IN ('user', 'assistant')) AS messages
         FROM advisor_conversations a
        WHERE a.user_id = ?
        ORDER BY a.id DESC
        LIMIT 1`,
    ).bind(user.id).first<P>();
    if (row) {
      rows.push({
        _id: Number(row.id),
        id: row.uid,
        kind: 'profiling',
        title: 'Profiling questions',
        workspace: null,
        space: null,
        updated_at: row.updated_at,
        messages: Number(row.messages),
        answered: Number(row.answered_count),
        total: Number(row.total_questions),
        active: row.state === 'active',
      });
    }
  } catch {
    unreadable.push('profiling');
  }

  // Newest first; on a tie the rail row first, then the higher id.
  rows.sort((a, b) => storedMs(b.updated_at) - storedMs(a.updated_at)
    || (a.kind === b.kind ? 0 : a.kind === 'eadwyn' ? -1 : 1)
    || b._id - a._id);
  return c.json({ conversations: rows.map(({ _id, ...r }) => r), unreadable });
});

/**
 * D9277: `{ scope, id, workspace? }` starts a conversation in that company or project, once the member is found to be
 * in it (403 `space_not_member`). An older client's `{ workspace }` alone starts one in the active company; with no
 * active company there is no space to start it in (400 `space_required`).
 */
eadwyn.post('/conversations', async (c) => {
  const user = await requireAuth(c);
  const no = await askRefusal(c, user);
  if (no) return no;
  const body = await c.req.json<{ workspace?: string; scope?: unknown; id?: unknown }>().catch(() => null);
  const workspace = String(body?.workspace || '').trim().slice(0, 60);
  let space: Space | null;
  if (body?.scope !== undefined || body?.id !== undefined) {
    const ref = parseSpaceRef(body?.scope, body?.id);
    if (!ref) return refuse(c, 400, { code: 'space_invalid', message: SPACE_REFUSALS.space_invalid });
    space = await resolveSpace(c.env, user, ref);
    if (!space) return refuse(c, 403, { code: 'space_not_member', message: SPACE_REFUSALS.space_not_member });
  } else {
    if (!workspace) return c.json({ error: 'workspace is required' }, 400);
    const companyId = await activeCompanyFor(c, user);
    space = companyId === null ? null : await resolveSpace(c.env, user, { scope: 'company', id: companyId });
    if (!space) return refuse(c, 400, { code: 'space_required', message: SPACE_REFUSALS.space_required });
  }
  const cols = spaceColumns(space);
  const uid = newUid();
  // Every switch starts off: `connectors_json` takes its default, '[]'.
  await c.env.DB.prepare(
    'INSERT INTO eadwyn_conversations (uid, user_id, scope_kind, company_id, project_id, workspace) VALUES (?, ?, ?, ?, ?, ?)',
  ).bind(uid, user.id, cols.scope_kind, cols.company_id, cols.project_id, workspace || space.scope).run();
  const row = await loadConversation(c.env, uid, user.id);
  return c.json({ conversation: row ? publicConversation(row, space) : null }, 201);
});

/**
 * The way out of `sending`. Confirm claims a row (`sending`, with the claim's
 * time in `decided_at`) before it calls the provider and settles it after. A
 * Worker that dies between the two leaves the row claimed for good, so a row
 * still `sending` STRANDED_MINUTES after its claim is closed as `failed`, with
 * the one thing known about it: nobody knows whether it arrived. It is never
 * re-sent: that could send twice.
 */
async function releaseStranded(env: Env, conversationId: number): Promise<void> {
  await env.DB.prepare(
    'UPDATE eadwyn_pending_actions SET status = \'failed\', result_summary = ?, decided_at = CURRENT_TIMESTAMP ' +
    'WHERE conversation_id = ? AND status = \'sending\' AND (decided_at IS NULL OR decided_at < datetime(\'now\', ?))',
  ).bind(
    'The send stopped part-way, so it is not known whether this arrived. Check the connected account before asking again.',
    conversationId, `-${STRANDED_MINUTES} minutes`,
  ).run();
}

/**
 * GET /conversations/:uid?before=&limit= — D9290 (#9290): one page of the conversation, oldest first within the
 * page. With no `before`, the newest `limit` messages (50 by default, at most 100); `before=<message id>`, the page
 * older than that message. `page.before` is the id to pass for the next older page, null when there is none, and
 * `page.has_more` says whether one exists. `actions` are the ones this page's replies proposed.
 *
 * A member turn whose reply is not stored carries `pending: true`: its run is still going, or its reply was never
 * stored (an ask replayed with its `run_id` settles which). 400 `page_invalid` for a `before` or `limit` that is not
 * a whole number above zero.
 */
eadwyn.get('/conversations/:uid', async (c) => {
  const user = await requireAuth(c);
  const conv = await loadConversation(c.env, c.req.param('uid'), user.id);
  if (!conv) return c.json({ error: 'not_found' }, 404);
  // D9277: read only while the member is still in its space; a row with no space is its owner's to read.
  const check = await recheckSpace(c.env, user, conv);
  if (!check.ok && check.reason === 'space_access_lost') return spaceRefusal(c, check);
  const rawBefore = c.req.query('before');
  const rawLimit = c.req.query('limit');
  const before = rawBefore === undefined || rawBefore === '' ? null : Number(rawBefore);
  const limit = rawLimit === undefined || rawLimit === '' ? PAGE_DEFAULT : Number(rawLimit);
  if ((before !== null && (!Number.isSafeInteger(before) || before < 1)) || !Number.isSafeInteger(limit) || limit < 1) {
    return refuse(c, 400, { code: 'page_invalid', message: 'That page of the conversation could not be read: before and limit are whole numbers above zero.' });
  }
  const size = Math.min(limit, PAGE_MAX);
  await releaseStranded(c.env, conv.id);
  // One more than the page, newest first, to know whether an older page exists.
  const rows = await c.env.DB.prepare(
    'SELECT m.id, m.role, m.content, m.sources_json, m.action_uid, m.run_id, m.created_at, ' +
    '(m.role = \'user\' AND m.run_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM eadwyn_messages a ' +
    'WHERE a.conversation_id = m.conversation_id AND a.run_id = m.run_id AND a.role = \'assistant\')) AS pending ' +
    'FROM eadwyn_messages m WHERE m.conversation_id = ? AND (? IS NULL OR m.id < ?) ORDER BY m.id DESC LIMIT ?',
  ).bind(conv.id, before, before, size + 1).all<{
    id: number; role: string; content: string; sources_json: string; action_uid: string | null;
    run_id: string | null; created_at: string; pending: number;
  }>();
  const newest = rows.results ?? [];
  const hasMore = newest.length > size;
  const page = newest.slice(0, size).reverse();
  const actionUids = page.map((m) => m.action_uid).filter((u): u is string => !!u);
  const actions = actionUids.length
    ? (await c.env.DB.prepare(
      'SELECT * FROM eadwyn_pending_actions WHERE conversation_id = ? AND uid IN (SELECT value FROM json_each(?)) ORDER BY id',
    ).bind(conv.id, JSON.stringify(actionUids)).all<ActionRow>()).results ?? []
    : [];
  return c.json({
    conversation: publicConversation(conv, check.ok ? check.space : null),
    messages: page.map((m) => ({
      id: m.id, role: m.role, content: m.content,
      sources: safeJson<ConnectorSource[]>(m.sources_json, []),
      action_uid: m.action_uid, run_id: m.run_id, created_at: m.created_at,
      ...(m.pending ? { pending: true } : {}),
    })),
    actions: actions.map(publicAction),
    page: { before: hasMore && page.length ? page[0].id : null, has_more: hasMore, limit: size },
  });
});

eadwyn.delete('/conversations/:uid', async (c) => {
  const user = await requireAuth(c);
  const conv = await loadConversation(c.env, c.req.param('uid'), user.id);
  if (!conv) return c.json({ error: 'not_found' }, 404);
  // Children first, explicitly: D1 enforces the cascade, but a fixture or a
  // copy with foreign keys off would otherwise keep orphans.
  await c.env.DB.batch([
    c.env.DB.prepare('DELETE FROM eadwyn_pending_actions WHERE conversation_id = ?').bind(conv.id),
    c.env.DB.prepare('DELETE FROM eadwyn_messages WHERE conversation_id = ?').bind(conv.id),
    c.env.DB.prepare('DELETE FROM eadwyn_conversations WHERE id = ?').bind(conv.id),
  ]);
  return c.json({ ok: true });
});

eadwyn.put('/conversations/:uid/connectors', async (c) => {
  const user = await requireAuth(c);
  const conv = await loadConversation(c.env, c.req.param('uid'), user.id);
  if (!conv) return c.json({ error: 'not_found' }, 404);
  const check = await recheckSpace(c.env, user, conv);
  if (!check.ok) return spaceRefusal(c, check);
  const body = await c.req.json<{ keys?: unknown }>().catch(() => null);
  const keys = normaliseConnectorKeys(body?.keys);
  await c.env.DB.prepare(
    'UPDATE eadwyn_conversations SET connectors_json = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?',
  ).bind(JSON.stringify(keys), conv.id).run();
  return c.json({ connectors: keys });
});

// ───────────────────────────────────────────────────────────────────── ask

const ASK_PROMPT = [
  'You are Eadwyn, answering a question from the person using this workspace.',
  '',
  'You are given the conversation so far, and, under "Connector data", what each',
  'connector the person switched on returned. Those lines and the conversation',
  'are everything you know about their business.',
  '',
  // D1506, D6420: connector lines and an attached file arrive in the last message as delimited blocks.
  UNTRUSTED_RULE,
  '',
  'Rules:',
  '- Never state a figure that is not in the lines you were given.',
  '- If nothing given answers the question, say what is missing.',
  '- No advice about raising money, investing, taxes, or legal structure.',
  '- Plain sentences, at most six. No markdown.',
  '',
  'You never send, save or change anything. If the person asks for something to',
  'be sent to a connector listed under "Can propose", you may PROPOSE it; the',
  'person decides. Reply with ONE JSON object and nothing else:',
  '{"answer": "<your answer>", "send": null}',
  'or, to propose a send:',
  '{"answer": "<your answer>", "send": {"connector": "<key>", "payload": {"<field>": <id>}, "summary": "<one line>"}}',
].join('\n');

interface AskedRead { key: string; source: ConnectorSource; facts: string[] }

/**
 * RULE 1 in the route: the readers are called for `readableConnectors(...)`
 * and nothing else. Exported for the test that a disabled connector is never
 * read.
 */
export async function readForRun(
  env: Env,
  user: User,
  enabledKeys: readonly string[],
  connections: readonly IntegrationRow[],
  space: Space | number | null,
  readers = CONNECTOR_READERS,
): Promise<{ readable: IntegrationRow[]; reads: AskedRead[] }> {
  // D9277: a run is given its space. A bare number is a company (the shape before spaces).
  const companyId = typeof space === 'number' ? space : space?.companyId ?? null;
  const projectId = typeof space === 'number' ? null : space?.projectId ?? null;
  const named = space !== null && typeof space === 'object' ? { scope: space.scope, id: space.id } : null;
  const readable = readableConnectors(enabledKeys, connections);
  const reads: AskedRead[] = [];
  const scoped = (source: ConnectorSource): ConnectorSource => (named ? { ...source, space: named } : source);
  for (const row of readable) {
    const reader = readers[row.provider_key];
    if (!reader) continue;
    try {
      const out = await reader(env, user, row, companyId, projectId);
      const facts = out.facts.slice(0, 20).map((f) => String(f).slice(0, 300));
      // D9290: "no matching records" is a read that found nothing, and the source says so.
      const records = typeof out.records === 'number' ? out.records : facts.length;
      reads.push({
        key: row.provider_key,
        source: scoped({ ...sourceFor(row.provider_key, out.as_of ?? row.last_synced_at ?? null), status: records > 0 ? 'read' : 'no_records' }),
        facts,
      });
    } catch (e) {
      // D9290: a reader that failed is listed as unavailable, with the connection's last sync where known. Never left out.
      console.warn('[eadwyn] read failed', row.provider_key, (e as Error).message);
      reads.push({
        key: row.provider_key,
        source: scoped({ ...sourceFor(row.provider_key, row.last_synced_at ?? null), status: 'unavailable' }),
        facts: [],
      });
    }
  }
  return { readable, reads };
}

function companyChanged(c: Context<{ Bindings: Env }>) {
  return refuse(c, 409, {
    code: 'company_changed',
    message: 'This conversation belongs to a company that is not your active one now. Switch back to it, or start a new conversation.',
  });
}

/**
 * D9277: the space a run, or a Send, happens in, re-checked now; or the refusal. A company space also runs only while
 * that company is the member's active one (`company_changed`), as before spaces.
 */
async function runSpace(c: Context<{ Bindings: Env }>, user: User, row: ConversationRow | ActionRow): Promise<Space | Response> {
  const check = await recheckSpace(c.env, user, row);
  if (!check.ok) return spaceRefusal(c, check);
  if (check.space.scope === 'company' && (await activeCompanyFor(c, user)) !== check.space.id) return companyChanged(c);
  return check.space;
}

/** The target must be the member's to write and inside the space (D9277): its own project, or a project of its company. */
async function targetAllowed(env: Env, user: User, space: Space, p: SendProposal): Promise<boolean> {
  const project = p.field === 'project_id'
    ? await env.DB.prepare('SELECT id, founder_id, company_id FROM projects WHERE id = ?')
      .bind(p.target_id).first<{ id: number; founder_id: number | null; company_id: number | null }>()
    : await env.DB.prepare('SELECT p.id, p.founder_id, p.company_id FROM deals d JOIN projects p ON p.id = d.project_id WHERE d.id = ?')
      .bind(p.target_id).first<{ id: number; founder_id: number | null; company_id: number | null }>();
  if (!project) return false;
  if (!projectInSpace(space, project)) return false;
  return canAccessProject(env, user, project, { write: true });
}

/** The provider's preview of this proposal's push, or null when it cannot say. */
async function previewFor(env: Env, row: IntegrationRow, p: SendProposal): Promise<PushPreview | null> {
  const preview = getProviderImpl(row.provider_key)?.preview;
  if (!preview) return null;
  try {
    return await preview(env, row, { [p.field]: p.target_id });
  } catch (e) {
    console.warn('[eadwyn] preview refused', row.provider_key, (e as Error).message);
    return null;
  }
}

/** D1442: the panel's words for the two members Ask is not for (AK13). */
export const ASK_REFUSALS = Object.freeze({
  support_session_refused: 'A support session cannot ask Eadwyn. Nothing was run, and nothing was held.',
  no_profile: 'Ask opens once you hold a venture or a profile.',
});

/**
 * D1442: a support session (a token an admin holds as the member) and an
 * Explorer get no run. Checked first on create, quote and ask, before the
 * conversation, the connectors or the model are read, so nothing is held.
 */
async function askRefusal(c: Context<{ Bindings: Env }>, user: User): Promise<Response | null> {
  if ((await selectJwt(c))?.payload?.impersonated_by) {
    return refuse(c, 403, { code: 'support_session_refused', message: ASK_REFUSALS.support_session_refused });
  }
  if (isExplorer(user)) return refuse(c, 403, { code: 'no_profile', message: ASK_REFUSALS.no_profile });
  return null;
}

type AskBody = { question?: string; model?: string; page?: string; file?: { name?: string; text?: string }; run_id?: unknown };

/**
 * D9290: the member's stored turn. An attached file is read for this message only: its text is never stored, and the
 * line says so, so the thread and every later turn's history say it is not kept.
 */
export function turnContent(question: string, fileName: string): string {
  return fileName ? `${question}\n\n[Attached: ${fileName}. Read for this message only; not kept for later turns.]` : question;
}

/** The switched-on connections a reply may propose a send to. */
function sendableOf(readable: readonly IntegrationRow[]): IntegrationRow[] {
  return readable.filter((r) => SEND_TARGETS[r.provider_key] && getProviderImpl(r.provider_key)?.push && getProviderImpl(r.provider_key)?.preview);
}

/** What a run reads before it runs: the member's words, the switched-on connectors and the earlier turns. */
interface AskInputs {
  question: string;
  model: string | undefined;
  page: string | undefined;
  fileName: string;
  fileText: string;
  readable: IntegrationRow[];
  reads: AskedRead[];
  sendable: IntegrationRow[];
  turns: { role: 'user' | 'assistant'; content: string }[];
  /** D9277: the conversation's space, re-checked for this request. */
  space: Space;
}

/** `runId`: D9290, the ask's own turn, which is stored before the run and so is left out of its history. */
async function askInputs(env: Env, user: User, conv: ConversationRow, space: Space, body: AskBody | null, question: string, runId = ''): Promise<AskInputs> {
  const model = String(body?.model || '').trim().slice(0, 120) || undefined;
  const page = typeof body?.page === 'string' ? body.page.slice(0, 200) : undefined;
  const fileName = String(body?.file?.name || '').trim().slice(0, 120);
  const fileText = String(body?.file?.text || '').slice(0, MAX_FILE_TEXT);

  const enabled = parseConnectorKeys(conv.connectors_json);
  const connections = await loadConnections(env, user.id);
  const { readable, reads } = await readForRun(env, user, enabled, connections, space);

  const history = await env.DB.prepare(
    'SELECT role, content FROM eadwyn_messages WHERE conversation_id = ? AND (run_id IS NULL OR run_id <> ?) ORDER BY id DESC LIMIT ?',
  ).bind(conv.id, runId, HISTORY_TURNS).all<{ role: 'user' | 'assistant'; content: string }>();
  const turns = (history.results ?? []).reverse();

  const sendable = sendableOf(readable);
  return { question, model, page, fileName, fileText, readable, reads, sendable, turns, space };
}

/**
 * D1442: THE ONE BUILDER of an ask's run. `POST /:uid/quote` prices exactly
 * this and `POST /:uid/ask` runs exactly this, so the hold said before Send
 * cannot drift from the hold the run places.
 */
export function askRunOptions(c: Context<{ Bindings: Env }>, user: User, x: AskInputs): RunOptions {
  const { question, fileText } = x;
  // The connectors a send may name come from the catalogue, so they stay in the system message.
  const canPropose = x.sendable.length
    ? `Can propose:\n${x.sendable.map((r) => `- ${r.provider_key}: payload field ${SEND_TARGETS[r.provider_key].map((t) => `${t.field} (${t.label})`).join(' or ')}`).join('\n')}`
    : 'Can propose: nothing.';
  // D9277: the space is named by kind and id only (its name is member-typed text, so it stays out of this message).
  const spaceLine = `Space: this conversation belongs to one ${x.space.scope} (${x.space.scope} ${x.space.id}). ` +
    `The connector data is that ${x.space.scope}'s only. Never answer about another company or project.`;
  // D6420 (D1506): what a connector returned and what the member attached are outside text. They
  // leave the system message and travel with the question, each inside its own block. The file's
  // name is caller-typed and is not written here. The member's stored message keeps it
  // (`turnContent`), so later turns replay it in a user message, never in the system message. D9290: the file's
  // text is read for this message only and never stored.
  // D9290: a connector that could not be read is named apart from the data (by its catalogue name), so the answer
  // says it was unavailable instead of reading it as having no records.
  const got = x.reads.filter((r) => r.source.status !== 'unavailable');
  const lost = x.reads.filter((r) => r.source.status === 'unavailable');
  const data = [
    got.length
      ? `Connector data:\n${got.map((r) => `[${r.source.name}]\n${untrustedBlock('connector_row', r.facts.map((f) => `- ${f}`).join('\n'))}`).join('\n\n')}`
      : 'Connector data: none. No connector is switched on, or none returned anything.',
    lost.length
      ? `Unavailable connectors (switched on, but they could not be read for this answer; say so, and never treat them as having no records):\n${lost.map((r) => `- ${r.source.name}`).join('\n')}`
      : '',
    x.fileText ? `Attached file (read for this message only; it is not kept for later turns):\n${untrustedBlock('attached_file', x.fileText)}` : '',
  ].filter(Boolean).join('\n\n');
  return {
    task: 'workspace_explain',
    userId: user.id,
    model: x.model,
    surface: x.page,
    // D765: the rail's page, else the page's workspace; asking Eadwyn is the option.
    rail: railFor(c, { page: pageFromPath(x.page, 'eadwyn'), option: 'ask:eadwyn' }),
    systemPrompt: `${ASK_PROMPT}\n\n${spaceLine}\n\n${canPropose}`,
    messages: [...x.turns.map((t) => ({ role: t.role, content: t.content })), { role: 'user' as const, content: `${data}\n\nQuestion:\n${x.question}` }],
    maxTokens: 600,
    temperature: 0.2,
    // D763: the guard checks what the member typed and attached, once, before
    // the model runs; the connector data and the earlier turns are not theirs
    // to be checked again.
    guardText: fileText ? `${question}\n\n${fileText}` : question,
    role: user.role,
  };
}

/** The name the panel prints for a model id, or null when the catalogue has none. */
const modelLabel = (id: string): string | null => modelById(id)?.name ?? providerModelById(id)?.name ?? null;

/**
 * POST /conversations/:uid/quote — D1442 (#3991): the panel's cost line
 * before Send ("Holds up to $X · you pay what it uses"). The same inputs and
 * the same builder as `/ask`, priced by `quoteRun`: it reads the switched-on
 * connectors as the run would, and runs, holds and writes nothing (no
 * `ai_usage_logs` row, no message).
 *
 *   { question ≤ 2000, page?, model?, file? }
 *     → { ai: true, hold_microusd, model, model_label }
 *     | { ai: false, reason, message }   a refusal the run itself would give (the switch, the budget, the model)
 *
 * 400 `question_required`, 403 `support_session_refused` / `no_profile` /
 * `space_access_lost`, 404 for a uid that is not the caller's, 409
 * `company_changed` / `no_space`.
 */
eadwyn.post('/conversations/:uid/quote', async (c) => {
  await ensureIntegrationsSchema(c.env);
  const user = await requireAuth(c);
  const no = await askRefusal(c, user);
  if (no) return no;
  const conv = await loadConversation(c.env, c.req.param('uid'), user.id);
  if (!conv) return c.json({ error: 'not_found' }, 404);
  const body = await c.req.json<AskBody>().catch(() => null);
  const question = String(body?.question || '').trim().slice(0, MAX_QUESTION);
  if (!question) return refuse(c, 400, { code: 'question_required', message: 'Type a question to see what it holds.' });
  const space = await runSpace(c, user, conv);
  if (space instanceof Response) return space;
  const q = await quoteRun(c.env, askRunOptions(c, user, await askInputs(c.env, user, conv, space, body, question)));
  if (!q.ok) {
    const view = runRefusalView(q);
    return c.json({ ai: false, reason: view?.code ?? q.refusal, message: view?.message ?? 'The hold for this question could not be worked out. Nothing was run.' });
  }
  return c.json({ ai: true, hold_microusd: q.hold_microusd, model: q.model, model_label: modelLabel(q.model) });
});

/**
 * POST /conversations/:uid/ask — one run (D652), its turn stored first (D9290, #9290).
 *
 *   { question ≤ 2000, page?, model?, file?, run_id? }
 *     → { ok: true, run_id, answer, sources, action, usage, replayed? , lost? }
 *
 * In this order, after the gates: a `run_id` already stored in this conversation is a REPLAY (below). Otherwise the
 * member's turn is stored under the run id (503 `turn_not_stored` and nothing runs if it cannot be), the model runs
 * with its hold keyed to the run id, the answer is parked on the turn, and the reply is stored under the same id. A
 * run that is refused or fails takes its turn back out, so the thread never shows a question nothing answered.
 *
 * A replay never runs the model again: a stored reply is returned as stored; a parked one is finished and returned;
 * a run still going answers 409 `run_in_flight`; a run that was charged and whose reply was never parked is closed
 * with a reply that says so (`lost: true`), and a run that was refunded answers 409 `run_not_answered`. The same
 * run id with a different question answers 409 `run_id_reused`.
 */
eadwyn.post('/conversations/:uid/ask', async (c) => {
  await ensureIntegrationsSchema(c.env);
  const user = await requireAuth(c);
  const no = await askRefusal(c, user);
  if (no) return no;
  const conv = await loadConversation(c.env, c.req.param('uid'), user.id);
  if (!conv) return c.json({ error: 'not_found' }, 404);

  const body = await c.req.json<AskBody>().catch(() => null);
  const question = String(body?.question || '').trim().slice(0, MAX_QUESTION);
  if (!question) return c.json({ error: 'question is required' }, 400);
  const rawRun = body?.run_id;
  if (rawRun !== undefined && rawRun !== null && (typeof rawRun !== 'string' || !RUN_ID_RE.test(rawRun))) {
    return refuse(c, 400, { code: 'run_id_invalid', message: 'That run id cannot be read. Nothing was run.' });
  }
  const runId = typeof rawRun === 'string' ? rawRun : newUid();
  // Membership, re-read on every run and every replay: the space is resolved against the
  // member's access now, not when the conversation started.
  const space = await runSpace(c, user, conv);
  if (space instanceof Response) return space;
  const content = turnContent(question, String(body?.file?.name || '').trim().slice(0, 120));

  // D9290: a replay. Whatever the earlier request left is answered from what is stored.
  const earlier = await loadTurn(c.env, conv.id, runId);
  if (earlier && earlier.content !== content) {
    return refuse(c, 409, { code: 'run_id_reused', message: 'That run id belongs to another question in this conversation. Nothing was run.' });
  }
  if (earlier) {
    const settled = await settleStored(c, user, conv, space, runId);
    if (settled) return settled;
  }

  const inputs = await askInputs(c.env, user, conv, space, body, question, runId);
  const { reads, sendable, page } = inputs;
  const opts = askRunOptions(c, user, inputs);
  // D9290: the hold is taken under the run id, so one run id takes one hold and runs the model once (D844, #3846).
  opts.idempotencyKey = `eadwyn:${conv.uid}:${runId}`;

  // D9290: the member's turn is stored before the model runs. Unstored, nothing runs.
  if (!earlier) {
    let stored = 0;
    try {
      const ins = await c.env.DB.prepare(
        'INSERT OR IGNORE INTO eadwyn_messages (conversation_id, role, content, run_id) VALUES (?, \'user\', ?, ?)',
      ).bind(conv.id, content, runId).run();
      stored = Number(ins.meta?.changes ?? 0);
    } catch (e) {
      return refuse(c, 503, { code: 'turn_not_stored', message: 'Your question could not be saved, so it was not sent. Nothing was run or charged.', raw: (e as Error).message });
    }
    // Another request with this run id stored it first, between the read above and this write.
    if (!stored) return runInFlight(c);
  }

  // D765's and D552's listings read each call's task, page and rail at the call: all three are the builder's, named here.
  const r = await aiRun(c.env, { ...opts, task: opts.task, surface: page, rail: opts.rail });

  if (r.refusal === 'step_replayed') {
    // The run id's hold was taken before: by a request still running, or one that stopped after the model.
    const settled = await settleStored(c, user, conv, space, runId);
    if (settled) return settled;
    if (r.replayedStatus === 'pending') return runInFlight(c);
    if (r.replayedStatus === 'refunded') {
      await dropTurn(c.env, conv.id, runId);
      return refuse(c, 409, { code: 'run_not_answered', message: 'This question was not answered, and nothing was charged. Ask it again.' });
    }
    return c.json(await closeLost(c, user, conv, runId));
  }
  // Refused or failed: nothing was answered, so the turn comes back out of the thread.
  if (!r.ok) await dropTurn(c.env, conv.id, runId);

  if (r.refusal === 'assist_off') return refuseAssistOff(c);
  if (r.refusal === 'guard_blocked') {
    return c.json({ error: 'safety_block', message: 'That question could not be sent.', category: r.guard?.codes[0]?.toLowerCase() ?? 'unsafe' }, 422);
  }
  if (!r.ok) {
    return c.json({
      ok: false,
      refusal: r.refusal ?? null,
      message: r.refusal === 'model_not_offered'
        ? 'That model is no longer offered for this page. Nothing was run.'
        : r.refusal === 'budget_user_month' || r.refusal === 'budget_user_day'
          ? 'This month’s AI budget is spent. Nothing was run.'
          // D763: the guard withheld the answer, or could not check it; its own words.
          : r.refusal === 'guard_blocked_output' || r.refusal === 'guard_unavailable'
            ? r.error
            : 'The model could not be reached. Nothing was run, and nothing was charged.',
      ...(r.guard?.refusal?.link ? { link: r.guard.refusal.link } : {}),
      usage: { model: r.usage.model, est_cost_usd: 0 },
    }, 503);
  }

  const reply = parseModelReply(r.output || '');
  const parked: ParkedReply = {
    answer: reply.answer || 'No answer came back.',
    send: reply.send ?? null,
    sources: reads.map((x) => x.source),
    action_uid: newUid(),
  };
  // D9290: the answer is parked on the turn in one small write, so a reply whose own row fails to store is finished
  // on replay from here, without a second run. A park that fails leaves the run's hold to say it ran (`closeLost`).
  try {
    await c.env.DB.prepare('UPDATE eadwyn_messages SET reply_json = ? WHERE conversation_id = ? AND run_id = ? AND role = \'user\'')
      .bind(JSON.stringify(parked), conv.id, runId).run();
  } catch (e) {
    console.warn('[eadwyn] reply not parked', (e as Error).message);
  }

  let action: ActionRow | null;
  try {
    action = await storeReply(c, user, conv, space, runId, question, parked, sendable);
  } catch (e) {
    return refuse(c, 503, {
      code: 'reply_not_stored',
      message: 'The answer came back but could not be saved. Reload, or ask again with the same run, to see it; it will not run or charge again.',
      raw: (e as Error).message,
    });
  }

  return c.json({
    ok: true,
    run_id: runId,
    answer: parked.answer,
    sources: parked.sources,
    action: action ? publicAction(action) : null,
    // The run's receipt: what it cost, and which connectors it read (D9290: and which could not be read).
    usage: {
      model: r.usage.model,
      est_cost_usd: r.usage.est_cost_usd,
      cached: r.usage.cached,
      fallback_used: r.usage.fallback_used,
      prompt_tokens: r.usage.prompt_tokens,
      completion_tokens: r.usage.completion_tokens,
      connectors_read: parked.sources.filter((s) => s.status !== 'unavailable').map((s) => s.key),
      connectors_unavailable: parked.sources.filter((s) => s.status === 'unavailable').map((s) => s.key),
    },
  });
});

/** D9290: what an answer leaves on its turn between the model and the reply's own row. */
interface ParkedReply {
  answer: string;
  send: unknown;
  sources: ConnectorSource[];
  /** The uid the proposed action takes, chosen once, so a finish on replay cannot store a second card. */
  action_uid: string;
}

interface TurnRow { id: number; content: string; reply_json: string | null }

async function loadTurn(env: Env, conversationId: number, runId: string): Promise<TurnRow | null> {
  return (await env.DB.prepare('SELECT id, content, reply_json FROM eadwyn_messages WHERE conversation_id = ? AND run_id = ? AND role = \'user\'')
    .bind(conversationId, runId).first<TurnRow>()) || null;
}

/** A turn nothing answered, taken back out. Never one with a reply, stored or parked. */
async function dropTurn(env: Env, conversationId: number, runId: string): Promise<void> {
  try {
    await env.DB.prepare(
      'DELETE FROM eadwyn_messages WHERE conversation_id = ? AND run_id = ? AND role = \'user\' AND reply_json IS NULL ' +
      'AND NOT EXISTS (SELECT 1 FROM eadwyn_messages a WHERE a.conversation_id = ? AND a.run_id = ? AND a.role = \'assistant\')',
    ).bind(conversationId, runId, conversationId, runId).run();
  } catch (e) {
    // Left in place, it shows as `pending`, and a replay with its run id settles it.
    console.warn('[eadwyn] turn not dropped', (e as Error).message);
  }
}

function runInFlight(c: Context<{ Bindings: Env }>) {
  return refuse(c, 409, { code: 'run_in_flight', message: 'This question is still being answered. Reload in a moment to see the answer.' });
}

/** The words a run that was charged, and whose answer was never saved, is closed with. */
export const LOST_REPLY = 'This answer was not saved, so it cannot be shown. It was not run again, and nothing more was charged. Ask again for a new answer.';

/**
 * D9290: a replay answered from what is stored, or null when nothing is (the run is still to happen, or is going).
 * A stored reply is returned as stored; a parked one is finished first. Neither runs the model or charges.
 */
async function settleStored(
  c: Context<{ Bindings: Env }>, user: User, conv: ConversationRow, space: Space, runId: string,
): Promise<Response | null> {
  const reply = await c.env.DB.prepare(
    'SELECT content, sources_json, action_uid, reply_json FROM eadwyn_messages WHERE conversation_id = ? AND run_id = ? AND role = \'assistant\'',
  ).bind(conv.id, runId).first<{ content: string; sources_json: string; action_uid: string | null; reply_json: string | null }>();
  if (reply) {
    const action = reply.action_uid ? await loadAction(c.env, reply.action_uid, user.id) : null;
    return c.json(replayBody(runId, reply.content, safeJson<ConnectorSource[]>(reply.sources_json, []), action, reply.reply_json === LOST_MARK));
  }
  const turn = await loadTurn(c.env, conv.id, runId);
  const parked = safeJson<ParkedReply | null>(turn?.reply_json, null);
  if (!turn || !parked || typeof parked.answer !== 'string') return null;
  // The connections a send may go to, as now: a target that stopped being sendable gives no card.
  const connections = await loadConnections(c.env, user.id);
  const sendable = sendableOf(readableConnectors(parseConnectorKeys(conv.connectors_json), connections));
  const question = turn.content.split('\n\n[Attached: ')[0];
  const action = await storeReply(c, user, conv, space, runId, question, parked, sendable);
  return c.json(replayBody(runId, parked.answer, Array.isArray(parked.sources) ? parked.sources : [], action, false));
}

/** The marker a lost reply's row carries in `reply_json`, so a later replay says `lost` too. */
const LOST_MARK = '{"lost":true}';

function replayBody(runId: string, answer: string, sources: ConnectorSource[], action: ActionRow | null, lost: boolean) {
  return {
    ok: true,
    run_id: runId,
    answer,
    sources,
    action: action ? publicAction(action) : null,
    replayed: true,
    ...(lost ? { lost: true } : {}),
    // Nothing ran for this request, so nothing was charged for it.
    usage: {
      model: null, est_cost_usd: 0, cached: false, fallback_used: false, prompt_tokens: 0, completion_tokens: 0,
      connectors_read: [] as string[], connectors_unavailable: [] as string[],
    },
  };
}

/** D9290: a run that was charged and whose answer was never parked: its turn is closed with a reply that says so. */
async function closeLost(c: Context<{ Bindings: Env }>, user: User, conv: ConversationRow, runId: string) {
  await c.env.DB.prepare(
    'INSERT OR IGNORE INTO eadwyn_messages (conversation_id, role, content, run_id, reply_json) VALUES (?, \'assistant\', ?, ?, ?)',
  ).bind(conv.id, LOST_REPLY, runId, LOST_MARK).run();
  const settled = await c.env.DB.prepare(
    'SELECT content, reply_json FROM eadwyn_messages WHERE conversation_id = ? AND run_id = ? AND role = \'assistant\'',
  ).bind(conv.id, runId).first<{ content: string; reply_json: string | null }>();
  return replayBody(runId, settled?.content ?? LOST_REPLY, [], null, (settled?.reply_json ?? LOST_MARK) === LOST_MARK);
}

/**
 * D9290: the reply, stored under its run id, from the answer parked on the turn. Called by the ask and, for a reply
 * whose row failed to store, by its replay. The action takes the parked uid, so a second finish finds the first
 * card instead of storing another; the reply's row is `INSERT OR IGNORE` against the run's unique index.
 */
async function storeReply(
  c: Context<{ Bindings: Env }>, user: User, conv: ConversationRow, space: Space, runId: string, question: string,
  parked: ParkedReply, sendable: readonly IntegrationRow[],
): Promise<ActionRow | null> {
  // RULE 2 in the route: a proposed write becomes a ROW, never a call. The
  // provider's `push` is not reachable from this handler.
  let action = await loadAction(c.env, parked.action_uid, user.id);
  if (!action) {
    const proposal = validateSend(parked.send, sendable.map((s) => s.provider_key));
    const integration = proposal ? sendable.find((s) => s.provider_key === proposal.connector) : undefined;
    // RULE 3: the content is resolved now, by the provider's own builder, and
    // stored with the payload. A target the provider cannot preview (gone, or
    // in a company switched off for it) gives no card.
    const content = proposal && integration && await targetAllowed(c.env, user, space, proposal)
      ? await previewFor(c.env, integration, proposal)
      : null;
    if (proposal && integration && content) {
      const payloadJson = actionEnvelope(proposal, content);
      // D9277: the action records the space it was proposed in; confirm re-checks it.
      const cols = spaceColumns(space);
      await c.env.DB.prepare(
        'INSERT OR IGNORE INTO eadwyn_pending_actions (uid, conversation_id, user_id, scope_kind, company_id, project_id, integration_id, provider_key, target_label, summary, payload_json, payload_hash) ' +
        'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      ).bind(
        parked.action_uid, conv.id, user.id, cols.scope_kind, cols.company_id, cols.project_id, integration.id, proposal.connector,
        content.target.slice(0, 200), proposal.summary, payloadJson, await payloadHash(payloadJson),
      ).run();
      action = await loadAction(c.env, parked.action_uid, user.id);
    }
  }

  // The reply and the turn's settling in one batch: the parked answer is cleared only with its reply stored.
  await c.env.DB.batch([
    c.env.DB.prepare('INSERT OR IGNORE INTO eadwyn_messages (conversation_id, role, content, sources_json, action_uid, run_id) VALUES (?, \'assistant\', ?, ?, ?, ?)')
      .bind(conv.id, parked.answer, JSON.stringify(parked.sources), action?.uid ?? null, runId),
    c.env.DB.prepare('UPDATE eadwyn_messages SET reply_json = NULL WHERE conversation_id = ? AND run_id = ? AND role = \'user\'')
      .bind(conv.id, runId),
    c.env.DB.prepare(
      'UPDATE eadwyn_conversations SET updated_at = CURRENT_TIMESTAMP, title = CASE WHEN title = \'\' THEN ? ELSE title END WHERE id = ?',
    ).bind(question.slice(0, 80), conv.id),
  ]);
  return action;
}

// ─────────────────────────────────────────────────────────────────── actions

/**
 * POST /actions/:uid/confirm — the member's Send, and the ONLY place a
 * connector is written from a conversation.
 *
 * The request body is never read. Before anything is sent, in this order:
 *   - the row is the member's, still `pending`, under a day old;
 *   - its stored envelope re-hashes to `payload_hash` (`action_changed`), and
 *     has content (a row from before content was stored has none);
 *   - the connection is still active, the provider can push and preview;
 *   - the member is still in the space the action was proposed in
 *     (`space_access_lost`, D9277), and a company space is still the
 *     member's active company (`company_changed`);
 *   - the same company-and-project guard `/api/integrations/:uid/push` runs
 *     (`pushScopeRefusal`: `company_not_enabled`, `project_not_enabled`);
 *   - the target is still the member's to write, in that space
 *     (`target_not_allowed`): `targetAllowed`, run again, not trusted from
 *     the proposal;
 *   - the provider's preview, rebuilt now, is byte-for-byte the content the
 *     card showed (`content_changed`).
 * Then the row is claimed (`pending` → `sending`, under a day old) in one
 * conditional UPDATE, so a double click sends once, and only then is `push`
 * called with the stored payload.
 */
eadwyn.post('/actions/:uid/confirm', async (c) => {
  await ensureIntegrationsSchema(c.env);
  const user = await requireAuth(c);
  ensureRole(c, user);
  const action = await loadAction(c.env, c.req.param('uid'), user.id);
  if (!action) return c.json({ error: 'not_found' }, 404);
  if (action.status !== 'pending') {
    return refuse(c, 409, { code: 'action_not_pending', message: 'This action was already sent or cancelled.' });
  }
  if (isExpired(action.created_at)) {
    await c.env.DB.prepare('UPDATE eadwyn_pending_actions SET status = \'expired\', decided_at = CURRENT_TIMESTAMP WHERE id = ? AND status = \'pending\'')
      .bind(action.id).run();
    return refuse(c, 409, { code: 'action_expired', message: 'This action is more than a day old. Ask again to get a fresh one.' });
  }
  if (await payloadHash(action.payload_json) !== action.payload_hash) {
    return refuse(c, 409, { code: 'action_changed', message: 'This action changed after it was shown, so it was not sent.' });
  }
  const envelope = parseEnvelope(action.payload_json);
  if (!envelope) return contentChanged(c);

  const row = await c.env.DB.prepare('SELECT * FROM integrations WHERE id = ? AND user_id = ?')
    .bind(action.integration_id, user.id).first<IntegrationRow>();
  if (!row || row.status !== 'active' || row.provider_key !== action.provider_key) {
    return refuse(c, 409, { code: 'connector_unavailable', message: 'That connector is not connected any more. Reconnect it, then ask again.' });
  }
  const desc = getDescriptor(row.provider_key);
  if (desc && desc.tier !== 'free') ensureTier(user, desc.tier as 'growth' | 'studio');
  const impl = getProviderImpl(row.provider_key);
  if (!impl?.push || !impl.preview) {
    return refuse(c, 422, { code: 'push_not_supported', message: 'This connector cannot receive updates.' });
  }

  const space = await runSpace(c, user, action);
  if (space instanceof Response) return space;
  const scope = await pushScopeRefusal(c, user, row, envelope.send);
  if (scope) {
    return refuse(c, 403, {
      code: scope,
      message: scope === 'company_not_enabled'
        ? 'This connector is switched off for your active company, so nothing was sent.'
        : 'That project is not in a company this connector is switched on for, so nothing was sent.',
    });
  }
  const proposal = validateSend({ connector: row.provider_key, payload: envelope.send }, [row.provider_key]);
  if (!proposal || !(await targetAllowed(c.env, user, space, proposal))) {
    return refuse(c, 403, { code: 'target_not_allowed', message: 'That record is no longer yours to update in this company or project, so nothing was sent.' });
  }
  // D11104: refused before the claim, so the member can still send this card once the provider is back on.
  const paused = pausedSentence(desc?.display_name ?? row.provider_key);
  if (await providerPaused(c.env, row.provider_key)) return refuse(c, 503, { code: 'provider_paused', message: paused, extra: { provider_key: row.provider_key } });
  const now = await previewFor(c.env, row, proposal);
  if (!now || canonicalContent(now) !== canonicalContent(envelope.content)) return contentChanged(c);

  const claim = await c.env.DB.prepare(
    'UPDATE eadwyn_pending_actions SET status = \'sending\', decided_at = CURRENT_TIMESTAMP ' +
    'WHERE id = ? AND status = \'pending\' AND created_at > datetime(\'now\', \'-1 day\')',
  ).bind(action.id).run();
  if (!claim.meta?.changes) {
    return refuse(c, 409, { code: 'action_not_pending', message: 'This action was already sent, cancelled, or is more than a day old.' });
  }

  const payload = envelope.send;
  let out;
  try {
    out = await impl.push(c as Context<{ Bindings: Env }>, user, row, payload);
  } catch (e) {
    const off = e instanceof ProviderPausedError; // D11104: switched off after the check above
    const msg = (e as Error).message || 'push failed';
    await c.env.DB.prepare(
      'UPDATE eadwyn_pending_actions SET status = \'failed\', result_summary = ?, decided_at = CURRENT_TIMESTAMP WHERE id = ?',
    ).bind(off ? 'Not sent: Axal had paused this connector.' : 'Not sent: the connector refused the update.', action.id).run();
    await logEvent(c.env, {
      integration_id: row.id, user_id: user.id, provider_key: row.provider_key,
      direction: 'outbound', event_type: 'eadwyn_send', status: 'error',
      request_summary: `Sent from Eadwyn: ${action.target_label}`, response_summary: msg, payload,
    });
    if (off) return refuse(c, 503, { code: 'provider_paused', message: paused, extra: { provider_key: row.provider_key } });
    return refuse(c, 502, { code: 'push_failed', message: 'The update could not be sent to the connected account. Check the connection and try again.', raw: msg, audience: 'owner' });
  }
  // The push happened. Nothing below may record it as failed: a write that
  // throws here leaves the row `sending`, which `releaseStranded` closes as
  // "not known", never as "not sent".
  await c.env.DB.prepare(
    'UPDATE eadwyn_pending_actions SET status = \'sent\', result_summary = ?, decided_at = CURRENT_TIMESTAMP WHERE id = ?',
  ).bind(String(out.summary || '').slice(0, 500), action.id).run();
  await logEvent(c.env, {
    integration_id: row.id, user_id: user.id, provider_key: row.provider_key,
    direction: 'outbound', event_type: 'eadwyn_send', status: 'ok',
    http_status: out.http_status, request_summary: `Sent from Eadwyn: ${action.target_label}`,
    response_summary: out.summary, external_id: out.external_id ?? null, payload,
  });
  const done = await loadAction(c.env, action.uid, user.id);
  return c.json({ ok: true, action: done ? publicAction(done) : null });
});

function contentChanged(c: Context<{ Bindings: Env }>) {
  return refuse(c, 409, {
    code: 'content_changed',
    message: 'What this would send is no longer what the card showed, so nothing was sent. Ask again for a fresh card.',
  });
}

/** POST /actions/:uid/cancel — the member's Cancel. Nothing is sent; the row and the log say so. */
eadwyn.post('/actions/:uid/cancel', async (c) => {
  await ensureIntegrationsSchema(c.env);
  const user = await requireAuth(c);
  const action = await loadAction(c.env, c.req.param('uid'), user.id);
  if (!action) return c.json({ error: 'not_found' }, 404);
  const res = await c.env.DB.prepare(
    'UPDATE eadwyn_pending_actions SET status = \'cancelled\', decided_at = CURRENT_TIMESTAMP WHERE id = ? AND status = \'pending\'',
  ).bind(action.id).run();
  if (!res.meta?.changes) {
    return refuse(c, 409, { code: 'action_not_pending', message: 'This action was already sent or cancelled.' });
  }
  await logEvent(c.env, {
    integration_id: action.integration_id, user_id: user.id, provider_key: action.provider_key,
    direction: 'internal', event_type: 'eadwyn_cancel', status: 'ok',
    request_summary: `Cancelled in Eadwyn: ${action.target_label}`,
    payload: parseEnvelope(action.payload_json)?.send ?? safeJson<Record<string, unknown>>(action.payload_json, {}),
  });
  const done = await loadAction(c.env, action.uid, user.id);
  return c.json({ ok: true, action: done ? publicAction(done) : null });
});

// ---------------------------------------------------------------------------
// D1588 (#3835, deck v2 F9): the deck and raise tools, in the member's own
// access. They are the MCP registry's (`mcp/tools/decks.ts`), run through
// Eadwyn's one gate (`runEadwynToolCalls`): the member, only this venture, the
// tool's own schema, and every call re-checked on the server. A write tool
// leaves a proposal (the deck's Ask, the deck proposal, an Email draft) and
// answers its id; nothing is saved. There is no chat or thread here.
// ---------------------------------------------------------------------------

export const DECK_TOOL_NAMES: ReadonlySet<string> = new Set(DECK_TOOLS.map((t) => t.name));

/** The venture the call is about: one the member may reach under their active company, or null. */
async function deckToolContext(c: Context<{ Bindings: Env }>, user: User, raw: unknown): Promise<EadwynContext | null> {
  const id = Number(raw);
  if (!Number.isInteger(id) || id <= 0) return null;
  const project = await c.env.DB.prepare('SELECT id, founder_id, company_id FROM projects WHERE id = ? AND deleted_at IS NULL')
    .bind(id).first<{ id: number; founder_id: number | null; company_id: number | null }>();
  if (!project || !projectInActiveCompany(await activeCompanyFor(c, user), project)) return null;
  return { userId: Number(user.id), page: DECK_PAGE, option: 'deck:tools', record: `project:${id}`, companyId: id };
}

eadwyn.get('/deck-tools', async (c) => {
  const user = await requireAuth(c);
  const no = await askRefusal(c, user);
  if (no) return no;
  const ctx = await deckToolContext(c, user, c.req.query('project'));
  if (!ctx) return c.json({ error: 'not_found' }, 404);
  return c.json({ tools: eadwynToolInfo(ctx).filter((t) => DECK_TOOL_NAMES.has(t.name)) });
});

eadwyn.post('/deck-tools/:name', async (c) => {
  const user = await requireAuth(c);
  const no = await askRefusal(c, user);
  if (no) return no;
  const name = c.req.param('name');
  if (!DECK_TOOL_NAMES.has(name)) return c.json({ error: 'not_found' }, 404);
  const body = await c.req.json<{ project?: unknown; args?: unknown }>().catch(() => null);
  const ctx = await deckToolContext(c, user, body?.project);
  if (!ctx) return c.json({ error: 'not_found' }, 404);
  const [result] = await runEadwynToolCalls(c.env, ctx, [{ name, args: body?.args }]);
  return c.json({ result });
});

export default eadwyn;
