/**
 * Task #9 — bidirectional ticket ↔ GitHub Issues sync service.
 *
 * Single home for every GitHub Issues API call the ticket system makes
 * (create / update / comment / labels / assignees), plus the pure mapping
 * logic that keeps both sides consistent:
 *
 *   - label mapping:   type → `bug`/`feature`/`task`,
 *                      priority → `priority:urgent|high|medium|low`,
 *                      category pass-through `audit`/`beta-readiness`/`tracking`,
 *                      constant `support-ticket` marker label.
 *   - status mapping:  local open/in_progress ↔ GH open;
 *                      resolved → closed/completed; closed → closed/not_planned.
 *   - loop prevention: every outbound body/comment carries an HTML source
 *                      marker (`<!-- axal-sync:ticket-<id> -->`) so the inbound
 *                      webhook can drop our own echoes; inbound deliveries are
 *                      deduped by GitHub's `X-GitHub-Delivery` GUID via the
 *                      `ticket_sync_events` D1 sidecar table.
 *
 * Validation is done inline (no zod) — matches the repo convention (see
 * services/advisor/writeRouter.ts: adding zod to the worker bundle is
 * deliberately avoided).
 *
 * All network helpers retry once with backoff on 5xx / secondary-rate-limit
 * responses and NEVER throw — they return `{ ok:false, status, error }` so
 * callers surface an explicit `github_sync_status` instead of failing the
 * underlying DB write silently.
 */
import { fetchWithTimeout } from '../util/fetchWithTimeout';
import type { Env } from '../types';

/* ------------------------------------------------------------------ */
/* Enums + pure mapping logic (unit-tested by string-slicing —        */
/* keep these functions self-contained; no closures over module state) */
/* ------------------------------------------------------------------ */

export const TICKET_TYPES = ['bug', 'feature', 'task'] as const;
export const TICKET_PRIORITIES = ['low', 'medium', 'high', 'urgent'] as const;
export const TICKET_STATUSES = ['open', 'in_progress', 'resolved', 'closed'] as const;
// Category labels pass through both directions untouched.
export const CATEGORY_LABELS = ['audit', 'beta-readiness', 'tracking'] as const;
export const SUPPORT_LABEL = 'support-ticket';
export const SYNC_MARKER_PREFIX = '<!-- axal-sync:ticket-';

export function syncMarker(ticketId: number | string): string {
  return `<!-- axal-sync:ticket-${ticketId} -->`;
}

export function hasSyncMarker(body: unknown): boolean {
  return typeof body === 'string' && body.includes('<!-- axal-sync:ticket-');
}

/*
 * D600 (D540 Q1 B) — the mirror names nobody.
 *
 * The issues land in a public repository, and the owner's answer on #1102 was
 * that the mirror strips the submitter's identity. So these two builders are
 * the only text the ticket routes send GitHub besides the member's own title,
 * description and reply, and neither takes a name or an email: the issue body
 * used to end "Submitted by: <name>", and a reply was signed with the name or,
 * failing that, the email address. The team finds the member from the ticket
 * on the platform, where the account is visible to an admin anyway.
 *
 * A reply still says which side wrote it, because a thread that does not say
 * who is answering whom cannot be followed.
 */
export type MirrorSource = 'StudioOS' | 'StudioOS (backfilled)';

export function mirrorIssueBody(
  t: { id: number | string; description?: string | null; priority?: string | null; type?: string | null; support_reference?: string | null },
  source: MirrorSource,
): string {
  // D10656 part 5: the tracker is public, so a billing support request is copied as its reference alone.
  const said = t.support_reference ? `Billing support request ${t.support_reference}. What the member wrote is kept in StudioOS and is not copied here.` : t.description || '';
  return `${said}\n\n---\n**Priority:** ${t.priority}\n**Type:** ${t.type || 'task'}\n**Source:** ${source}\n\n${syncMarker(t.id)}`;
}

/** The line a reply is signed with, by side. D604's ticket thread reads it back. */
export const REPLY_SIGNATURE = {
  member: '_Reply from the member who filed this ticket, via StudioOS_',
  team: '_Reply from the Axal team, via StudioOS_',
} as const;

export function mirrorReplyBody(body: string, from: 'member' | 'team', ticketId: number | string): string {
  return `${body}\n\n---\n${REPLY_SIGNATURE[from]}\n\n${syncMarker(ticketId)}`;
}

export function priorityLabel(priority: string): string {
  return `priority:${priority}`;
}

/** Full outbound label set for a ticket. */
export function labelsForTicket(t: { type?: string | null; priority?: string | null; categories?: string[] }): string[] {
  const labels: string[] = ['support-ticket'];
  const type = (t.type || 'task').toLowerCase();
  if ((TICKET_TYPES as readonly string[]).includes(type)) labels.push(type);
  const priority = (t.priority || 'medium').toLowerCase();
  if ((TICKET_PRIORITIES as readonly string[]).includes(priority)) labels.push(`priority:${priority}`);
  for (const c of t.categories || []) {
    if ((CATEGORY_LABELS as readonly string[]).includes(c) && !labels.includes(c)) labels.push(c);
  }
  return labels;
}

/**
 * Inverse mapping: GitHub label objects (or names) → normalized fields.
 * Accepts both `priority:high` and the legacy `priority: high` spelling.
 */
export function parseLabelsFromGithub(labels: Array<{ name?: string } | string> | null | undefined): {
  priority: string | null; type: string | null; categories: string[]; names: string[];
} {
  const names = (labels || [])
    .map((l) => (typeof l === 'string' ? l : l?.name || ''))
    .filter(Boolean);
  let priority: string | null = null;
  let type: string | null = null;
  const categories: string[] = [];
  for (const raw of names) {
    const name = raw.toLowerCase().trim();
    const pm = name.match(/^priority:\s*(low|medium|high|urgent)$/);
    if (pm) { priority = pm[1]; continue; }
    if ((TICKET_TYPES as readonly string[]).includes(name)) { type = name; continue; }
    if ((CATEGORY_LABELS as readonly string[]).includes(name) && !categories.includes(name)) categories.push(name);
  }
  return { priority, type, categories, names };
}

export function mapGithubStatusToLocal(ghState: string, ghStateReason?: string | null): string {
  if (ghState === 'closed') {
    if (ghStateReason === 'not_planned') return 'closed';
    return 'resolved';
  }
  return 'open';
}

/** Local status → GitHub issue state patch. */
export function mapLocalStatusToGithub(status: string): { state: 'open' | 'closed'; state_reason: 'completed' | 'not_planned' | 'reopened' | null } {
  if (status === 'resolved') return { state: 'closed', state_reason: 'completed' };
  if (status === 'closed') return { state: 'closed', state_reason: 'not_planned' };
  return { state: 'open', state_reason: null };
}

/* ------------------------------------------------------------------ */
/* Inline validation (repo convention: no zod in the worker bundle)   */
/* ------------------------------------------------------------------ */

type Valid<T> = { ok: true; value: T } | { ok: false; error: string };

export function validateTicketCreate(data: any): Valid<{
  title: string; description: string | null; priority: string; type: string; project_id: number | null;
}> {
  if (!data || typeof data !== 'object') return { ok: false, error: 'invalid_payload' };
  const title = typeof data.title === 'string' ? data.title.trim() : '';
  if (!title || title.length > 200) return { ok: false, error: 'title must be 1-200 characters' };
  const description = typeof data.description === 'string' && data.description.trim()
    ? data.description.trim().slice(0, 10000) : null;
  const priority = String(data.priority || 'medium').toLowerCase();
  if (!(TICKET_PRIORITIES as readonly string[]).includes(priority)) return { ok: false, error: 'priority must be one of low|medium|high|urgent' };
  // D544 (#1107, S1's decision Q1 B): the type is a required choice with no
  // default. A ticket sent without one used to be filed as `task`, which put
  // ordinary support requests in the Super Admin's suggested-task queue.
  if (data.type === undefined || data.type === null || String(data.type).trim() === '') {
    return { ok: false, error: 'type is required: one of bug|feature|task' };
  }
  const type = String(data.type).trim().toLowerCase();
  if (!(TICKET_TYPES as readonly string[]).includes(type)) return { ok: false, error: 'type must be one of bug|feature|task' };
  const project_id = Number.isInteger(data.project_id) ? data.project_id : null;
  return { ok: true, value: { title, description, priority, type, project_id } };
}

export function validateTicketUpdate(data: any): Valid<{
  status?: string; priority?: string; type?: string; assigned_to?: string;
}> {
  if (!data || typeof data !== 'object') return { ok: false, error: 'invalid_payload' };
  const out: any = {};
  if (data.status !== undefined) {
    const status = String(data.status).toLowerCase();
    if (!(TICKET_STATUSES as readonly string[]).includes(status)) return { ok: false, error: 'status must be one of open|in_progress|resolved|closed' };
    out.status = status;
  }
  if (data.priority !== undefined) {
    const priority = String(data.priority).toLowerCase();
    if (!(TICKET_PRIORITIES as readonly string[]).includes(priority)) return { ok: false, error: 'priority must be one of low|medium|high|urgent' };
    out.priority = priority;
  }
  if (data.type !== undefined) {
    const type = String(data.type).toLowerCase();
    if (!(TICKET_TYPES as readonly string[]).includes(type)) return { ok: false, error: 'type must be one of bug|feature|task' };
    out.type = type;
  }
  if (data.assigned_to !== undefined) {
    const assigned = String(data.assigned_to).trim();
    if (!assigned || assigned.length > 200) return { ok: false, error: 'assigned_to must be 1-200 characters' };
    out.assigned_to = assigned;
  }
  if (Object.keys(out).length === 0) return { ok: false, error: 'no valid fields to update' };
  return { ok: true, value: out };
}

export function validateComment(data: any): Valid<{ body: string }> {
  if (!data || typeof data !== 'object') return { ok: false, error: 'invalid_payload' };
  const body = typeof data.body === 'string' ? data.body.trim() : '';
  if (!body || body.length > 20000) return { ok: false, error: 'body must be 1-20000 characters' };
  return { ok: true, value: { body } };
}

/* ------------------------------------------------------------------ */
/* Assignee mapping                                                   */
/* ------------------------------------------------------------------ */

/**
 * Map a local `assigned_to` string (name or email) to a GitHub login via the
 * optional ADMIN_GITHUB_LOGINS env JSON, e.g.
 *   {"kim@axal.vc":"kim-axal","Alex Doe":"alexdoe"}
 * Keys are matched case-insensitively. Returns null when unmapped — callers
 * skip the GitHub assignee call rather than guessing a login.
 */
export function assigneeLoginFor(env: Env, assignedTo: string | null | undefined): string | null {
  if (!assignedTo) return null;
  const raw = (env as any).ADMIN_GITHUB_LOGINS;
  if (!raw) return null;
  try {
    const map = JSON.parse(raw);
    if (!map || typeof map !== 'object') return null;
    const needle = assignedTo.toLowerCase().trim();
    for (const [key, login] of Object.entries(map)) {
      if (key.toLowerCase().trim() === needle && typeof login === 'string' && login) return login;
    }
  } catch { /* malformed env — treat as unmapped */ }
  return null;
}

/* ------------------------------------------------------------------ */
/* Schema drift guard + sync-event dedup store                        */
/* ------------------------------------------------------------------ */

/** Idempotent runtime migrations for prod D1 drift (mirrors sql/schema_baseline.sql). */
export async function ensureTicketSyncSchema(env: Env): Promise<void> {
  const db = env.DB;
  const alters = [
    `ALTER TABLE tickets ADD COLUMN github_issue_number INTEGER`,
    `ALTER TABLE tickets ADD COLUMN github_issue_url TEXT`,
    `ALTER TABLE tickets ADD COLUMN type TEXT NOT NULL DEFAULT 'task'`,
    `ALTER TABLE tickets ADD COLUMN github_labels TEXT`,
    `ALTER TABLE tickets ADD COLUMN github_assignees TEXT`,
    // Stale-event guard: the issue's updated_at as of the last applied
    // inbound event; older deliveries are dropped instead of reverting state.
    `ALTER TABLE tickets ADD COLUMN github_updated_at TEXT`,
    // Migration 273. THESE THREE MUST STAY IN STEP WITH THAT FILE — a column
    // that exists in one definition and not the other gives a database whose
    // shape depends on which ran first, which is the metrics_snapshots
    // collision (#183, #202) all over again.
    //
    // Every column above records a mirror that SUCCEEDED. These record that
    // one was attempted and what came back, so a failure outlives the one
    // HTTP response it used to live in and a retry has something to select.
    `ALTER TABLE tickets ADD COLUMN github_sync_status TEXT`,
    `ALTER TABLE tickets ADD COLUMN github_sync_error TEXT`,
    `ALTER TABLE tickets ADD COLUMN github_sync_attempted_at TEXT`,
  ];
  for (const stmt of alters) {
    try { await db.prepare(stmt).run(); } catch { /* column exists */ }
  }
  try {
    await db.prepare(`CREATE TABLE IF NOT EXISTS ticket_sync_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ticket_id INTEGER,
      github_issue_number INTEGER,
      direction TEXT NOT NULL CHECK (direction IN ('outbound', 'inbound')),
      event_key TEXT UNIQUE NOT NULL,
      payload_hash TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    )`).run();
  } catch { /* ignore */ }
  try {
    // Migration 273's index. Same stay-in-step rule as the columns above.
    await db.prepare(
      `CREATE INDEX IF NOT EXISTS idx_tickets_sync_status ON tickets(github_sync_status, created_at DESC)`,
    ).run();
  } catch { /* ignore */ }
}

/**
 * Record a sync event; returns false when the event_key was already seen
 * (idempotency). Uses INSERT OR IGNORE + changes count for atomicity.
 */
export async function recordSyncEvent(env: Env, args: {
  ticketId?: number | null; issueNumber?: number | null;
  direction: 'outbound' | 'inbound'; eventKey: string; payloadHash?: string | null;
}): Promise<boolean> {
  try {
    const res = await env.DB.prepare(
      `INSERT OR IGNORE INTO ticket_sync_events (ticket_id, github_issue_number, direction, event_key, payload_hash) VALUES (?, ?, ?, ?, ?)`
    ).bind(args.ticketId ?? null, args.issueNumber ?? null, args.direction, args.eventKey, args.payloadHash ?? null).run();
    return ((res as any)?.meta?.changes ?? 0) > 0;
  } catch (e) {
    console.warn('[githubSync] recordSyncEvent failed', (e as Error).message);
    // Fail open for OUTBOUND bookkeeping, but callers deduping INBOUND
    // deliveries treat `true` as "not seen before" — that's the safe default
    // here because reprocessing a delivery is idempotent (status/labels are
    // absolute writes, not increments).
    return true;
  }
}

/**
 * Release a previously claimed sync event so a webhook redelivery can be
 * reprocessed after a mid-handler failure (claim-then-release pattern:
 * the delivery GUID is claimed up front for dedup, and released if the
 * ticket mutation fails so GitHub's retry isn't swallowed as a duplicate).
 */
export async function releaseSyncEvent(env: Env, eventKey: string): Promise<void> {
  try {
    await env.DB.prepare(`DELETE FROM ticket_sync_events WHERE event_key = ?`).bind(eventKey).run();
  } catch (e) {
    console.warn('[githubSync] releaseSyncEvent failed', (e as Error).message);
  }
}

export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

/* ------------------------------------------------------------------ */
/* GitHub REST helpers (retry + explicit failure)                     */
/* ------------------------------------------------------------------ */

export function githubConfigured(env: Env): boolean {
  return !!(env.GITHUB_ACCESS_TOKEN && env.GITHUB_REPO_OWNER && env.GITHUB_REPO_NAME);
}

/**
 * D213 — what the mirror would write to, by the mirror's own rule.
 *
 * THE REPO IS NAMED ONLY WHEN BOTH HALVES ARE SET, because that is what
 * `githubConfigured` requires before `ghFetch` will run. The GitHub console
 * (`routes/admin_github.ts`) shows a default repository when the variables are
 * unset, for display; the mirror never falls back to it, so a summary of the
 * mirror must not either.
 *
 * NOTHING ELSE ABOUT THE TOKEN LEAVES HERE. Whether it is set is a boolean; no
 * prefix, no suffix, no length. The console's `token_preview` used to show
 * eight characters of it; D223 removed that, so neither surface does now.
 */
export function githubMirrorTarget(env: Env): { token_set: boolean; repo: string | null; configured: boolean } {
  const owner = env.GITHUB_REPO_OWNER;
  const name = env.GITHUB_REPO_NAME;
  return {
    token_set: !!env.GITHUB_ACCESS_TOKEN,
    repo: owner && name ? `${owner}/${name}` : null,
    configured: githubConfigured(env),
  };
}

export interface GhResult { ok: boolean; status: number; data: any; error?: string }

async function ghFetch(env: Env, path: string, init: RequestInit = {}, opts: { retry?: boolean } = {}): Promise<GhResult> {
  if (!githubConfigured(env)) return { ok: false, status: 0, data: null, error: 'github_not_configured' };
  const url = `https://api.github.com/repos/${env.GITHUB_REPO_OWNER}/${env.GITHUB_REPO_NAME}${path}`;
  const headers = {
    Authorization: `Bearer ${env.GITHUB_ACCESS_TOKEN}`,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'Content-Type': 'application/json',
    'User-Agent': 'StudioOS-Worker',
    ...(init.headers || {}),
  };
  const tries = opts.retry === false ? 1 : 2;
  for (let attempt = 0; attempt < tries; attempt++) {
    try {
      const resp = await fetchWithTimeout(url, { ...init, headers });
      const retryable = resp.status >= 500
        || (resp.status === 403 && (resp.headers.get('retry-after') || resp.headers.get('x-ratelimit-remaining') === '0'))
        || resp.status === 429;
      if (retryable && attempt + 1 < tries) {
        await new Promise((r) => setTimeout(r, 750));
        continue;
      }
      let data: any = null;
      try { data = await resp.json(); } catch { /* empty body */ }
      if (!resp.ok) {
        return { ok: false, status: resp.status, data, error: data?.message || `github_http_${resp.status}` };
      }
      return { ok: true, status: resp.status, data };
    } catch (e) {
      if (attempt + 1 < tries) { await new Promise((r) => setTimeout(r, 750)); continue; }
      return { ok: false, status: 0, data: null, error: `network: ${(e as Error).message}` };
    }
  }
  return { ok: false, status: 0, data: null, error: 'unreachable' };
}

/**
 * Dispatch a `workflow_dispatch` workflow (D110).
 *
 * WHY THIS NEEDS A SCOPE THE TICKET SYNC DOES NOT. Every other call in this
 * file works on Issues, which `GITHUB_ACCESS_TOKEN` can already do. Triggering
 * a workflow needs **`actions: write`** — a strictly larger grant, and the
 * reason D.11 lists this token separately rather than treating the ticket
 * sync's presence as proof the button will work. A token with only the Issues
 * scope answers 403 here, which is a different failure from "not configured"
 * and the caller reports it as one.
 *
 * A SUCCESSFUL DISPATCH RETURNS 204 AND NO BODY, and it returns 204 whether
 * the workflow then succeeds, fails or is never scheduled. So this answers
 * "the request was accepted", never "the branch was provisioned" — which is
 * exactly why `licence_deployments.status` starts at `requested` and moves
 * only when the run itself says so.
 *
 * NEVER RETRIED HERE (D4706). A dispatch that timed out or answered 5xx may
 * still have queued a run, so sending it again is how one click becomes two
 * runs. It is sent once; an answer that never arrived (`status: 0`) or a 5xx
 * is an UNKNOWN outcome, which the caller settles by reading GitHub's runs.
 */
export async function dispatchWorkflow(
  env: Env,
  workflowFile: string,
  ref: string,
  inputs: Record<string, string>,
): Promise<GhResult> {
  return ghFetch(env, `/actions/workflows/${encodeURIComponent(workflowFile)}/dispatches`, {
    method: 'POST',
    body: JSON.stringify({ ref, inputs }),
  }, { retry: false });
}

/**
 * D4706 — the runs a `workflow_dispatch` produced, oldest first.
 *
 * A dispatch returns no run id, so the only way from "GitHub accepted it" to
 * "this is the run" is to list the workflow's dispatched runs created since
 * and match them. `createdSince` is an ISO time; GitHub's `created` filter
 * takes `>=` with it. Read-only: needs only `actions: read`.
 */
export async function listDispatchedRuns(env: Env, workflowFile: string, createdSince: string): Promise<GhResult> {
  const q = new URLSearchParams({ event: 'workflow_dispatch', created: `>=${createdSince}`, per_page: '20' });
  const res = await ghFetch(env, `/actions/workflows/${encodeURIComponent(workflowFile)}/runs?${q}`);
  if (!res.ok) return res;
  const runs = Array.isArray(res.data?.workflow_runs) ? res.data.workflow_runs : [];
  runs.sort((a: any, b: any) => String(a.created_at).localeCompare(String(b.created_at)));
  return { ...res, data: runs };
}

/** D4706 — one run's jobs: their names say which branch code the run is for. */
export async function listRunJobs(env: Env, runId: string | number): Promise<GhResult> {
  const res = await ghFetch(env, `/actions/runs/${encodeURIComponent(String(runId))}/jobs?per_page=10`);
  if (!res.ok) return res;
  return { ...res, data: Array.isArray(res.data?.jobs) ? res.data.jobs : [] };
}

/**
 * `retry: false` (D5984) sends the POST once: a create that timed out or
 * answered 5xx may still have opened the issue, so its caller settles it from
 * a durable intent instead of sending it again.
 */
export async function createIssue(
  env: Env,
  args: { title: string; body: string; labels: string[]; assignees?: string[] },
  opts: { retry?: boolean } = {},
): Promise<GhResult> {
  return ghFetch(env, '/issues', { method: 'POST', body: JSON.stringify(args) }, opts);
}

export async function updateIssue(env: Env, issueNumber: number, patch: {
  title?: string; body?: string; state?: 'open' | 'closed'; state_reason?: string | null; labels?: string[];
}): Promise<GhResult> {
  return ghFetch(env, `/issues/${issueNumber}`, { method: 'PATCH', body: JSON.stringify(patch) });
}

export async function addComment(env: Env, issueNumber: number, body: string, opts: { retry?: boolean } = {}): Promise<GhResult> {
  return ghFetch(env, `/issues/${issueNumber}/comments`, { method: 'POST', body: JSON.stringify({ body }) }, opts);
}

export async function setLabels(env: Env, issueNumber: number, labels: string[]): Promise<GhResult> {
  return ghFetch(env, `/issues/${issueNumber}/labels`, { method: 'PUT', body: JSON.stringify({ labels }) });
}

/**
 * D544 — add labels and leave the issue's others alone. `setLabels` PUTs,
 * which replaces every label; a review decision must not strip the type and
 * priority labels the sync put there.
 */
export async function addLabels(env: Env, issueNumber: number, labels: string[]): Promise<GhResult> {
  return ghFetch(env, `/issues/${issueNumber}/labels`, { method: 'POST', body: JSON.stringify({ labels }) });
}

/** Replace assignees wholesale (DELETE existing not needed — PATCH issue). */
export async function setAssignees(env: Env, issueNumber: number, assignees: string[]): Promise<GhResult> {
  return ghFetch(env, `/issues/${issueNumber}`, { method: 'PATCH', body: JSON.stringify({ assignees }) });
}

export async function fetchIssue(env: Env, issueNumber: number): Promise<GhResult> {
  return ghFetch(env, `/issues/${issueNumber}`, { method: 'GET' });
}

/** D5681 part 2: one page (100) of the repository's issues with every one of `labels`, open and closed, oldest first. */
export async function fetchIssuesPage(env: Env, labels: readonly string[], page: number): Promise<GhResult> {
  return ghFetch(env, `/issues?state=all&labels=${encodeURIComponent(labels.join(','))}&sort=created&direction=asc&per_page=100&page=${page}`, { method: 'GET' });
}

export async function fetchComments(env: Env, issueNumber: number): Promise<GhResult> {
  return ghFetch(env, `/issues/${issueNumber}/comments?per_page=50`, { method: 'GET' });
}

/**
 * D5585 part 3 — one page (100) of an issue's or pull request's comments, oldest first, so a caller can read them
 * all before concluding a comment is absent (`fetchComments` reads the first 50 only).
 */
export async function fetchCommentsPage(env: Env, issueNumber: number, page: number): Promise<GhResult> {
  return ghFetch(env, `/issues/${issueNumber}/comments?per_page=100&page=${page}`, { method: 'GET' });
}

/** D5585 part 3 — delete one issue or pull request comment by its id. GitHub answers 204; an absent one is 404. */
export async function deleteComment(env: Env, commentId: number): Promise<GhResult> {
  return ghFetch(env, `/issues/comments/${commentId}`, { method: 'DELETE' }, { retry: false });
}
