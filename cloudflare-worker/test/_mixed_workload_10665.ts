/**
 * #10665 (D10665) — the mixed founder and AI workload, rehearsed locally.
 *
 * WHAT IT RUNS. The Worker's own services over one migrated node:sqlite database (`benchWorld`, #4567), at once:
 * a chunked source import, five tenants searching their agents' approvals page by page, large files streamed with
 * their digest checked, tool reads that wait on the upstream lease, one job that fails until its retries run out,
 * teams asking the capacity ledger for more than it has (#10617), and task runs parked on a person's decision. 200,000 rows of another tenant's history sit in the searched table.
 *
 * HOW TIME WORKS. Operations really run, one at a time, in the order a single-writer database would serve them. The
 * clock is virtual: an operation holds the database for the time its statements took, and everything that was ready
 * before that waits. So queue age and latency come from measured statement times and one queue, not from how this
 * process happened to interleave promises. `clock: 'counted'` charges one unit a statement instead, for a test that
 * must give the same figures on any machine.
 *
 * WHAT IT CANNOT SAY. Every time is a local file's, so it ranks and compares; it is never a capacity figure
 * (`documentation/operations/D1_BENCHMARK.md` §1). Worker CPU, D1 rows read, hosted queue age and hosted cost are
 * reported as 'not measured', never as zero.
 */
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { benchWorld, pct, type Tenant, type World } from './_d1_bench.ts';
import { d1Over } from './_d1_sqlite.mjs';
import { SYNTHETIC_MODULE, SYNTHETIC_OPTION } from '../../scripts/lib/agentSyntheticFixtures.mjs';
import { admitInScope } from '../src/agents/engine.ts';
import { agentDlqConsumer, agentQueueConsumer } from '../src/agents/agentQueue.ts';
import { runTaskLoop, type LoopDeps } from '../src/agents/loop.ts';
import { agentRun } from '../src/services/agents/agentRun.ts';
import { queueList } from '../src/services/agents/queue.ts';
import { READERS } from '../src/services/agents/reads.ts';
import { admissionReport, admitAi, markAttempted, markUnknown, settleAdmission } from '../src/services/aiAdmission.ts';
import { loadAiBudget } from '../src/services/aiBudget.ts';
import { decideRail } from '../src/services/railProposals.ts';
import { bodyJson, membershipDigest, openRun, sealRun, sha256Hex, writeChunk, type CellValue } from '../src/services/researchSourceRecords.ts';
import { IMPORT_LIMITS } from '../src/services/researchSourceImports.ts';
import { UPSTREAM_LIMITS, acquireUpstream, emptyUpstreamState, releaseUpstream, upstreamHeld } from '../src/services/upstreamLease.ts';
import { blobKey, blobSourceRef, streamRevisionBytes } from '../src/services/workGraphBlobs.ts';
import { createRevision, registerAsset } from '../src/services/workGraphRevisions.ts';

export const EVIDENCE_LABEL = 'LOCAL SIMULATION / STUBBED INFERENCE';
export const NOT_MEASURED = 'not measured' as const;
/** The workload #10665 names. A test passes a smaller one; the ceilings refuse, never trim. */
export const ISSUE_WORKLOAD = Object.freeze({ importRows: 5000, chunkRows: 50, chunkPauseMs: 0, searchTenants: 5, sweeps: 6, tenantRows: 120, historyRows: 200_000,
  files: 4, fileBytes: 40 * 1024 * 1024, toolReads: 12, toolDelayMs: 3000, approvals: 100, retryJobs: 1 });
export type Workload = { -readonly [K in keyof typeof ISSUE_WORKLOAD]: number };
export const CEILING: Workload = { importRows: 20_000, chunkRows: IMPORT_LIMITS.MAX_CHUNK_RECORDS, chunkPauseMs: 10_000, searchTenants: 9, sweeps: 200, tenantRows: 5000,
  historyRows: 1_000_000, files: 16, fileBytes: 128 * 1024 * 1024, toolReads: 200, toolDelayMs: 60_000, approvals: 100, retryJobs: 20 };

export const CLASSES = ['import', 'search', 'file', 'tool', 'job', 'hold', 'approval'] as const;
export type Cls = (typeof CLASSES)[number];
/** `max_retries` and `retry_delay` of `studioos-agent-queue` in wrangler.toml; the test reads that file to hold them to it. */
export const AGENT_QUEUE_RETRIES = 3;
/** A team holds at most five proposals waiting before admission refuses `queue_full`, so 100 of them are 20 teams. */
export const WAITING_PER_TEAM = 5;
/**
 * #10617's capacity ledger under load. Each searching team asks for eight priced operations at once, each delivered
 * twice, against limits that fit five a team and eighteen in all. The limits are the rehearsal's own and synthetic; the
 * ledger is off in every environment, and the rehearsal's other runs do not pass through it.
 */
export const HOLDS = Object.freeze({ asks: 8, units: 100, settled: 60, limits: { window_s: 3600, platform_microusd: 1800, tenant_microusd: 500, workloads: {} } });
const HISTORY_TENANT = 9, FIRST_APPROVAL_TENANT = 10, TENANTS = 30, STREAM_CHUNK = 256 * 1024;

export type Options = Partial<Workload> & {
  clock?: 'measured' | 'counted';
  /** The virtual time after which the rehearsal stops; what had not ended is reported unfinished. */
  maxVirtualMs?: number;
  /** Runs the approvals list from the scope's agents instead of from every proposal (`agentFirst`). */
  agentFirst?: boolean;
  /** Insert the other team's history before the searching teams' rows. The default puts it after them: newer, and the list's worst case. */
  historyFirst?: boolean;
  /** Only these classes run; the default is all. */
  only?: readonly Cls[];
  /** Faults a test injects, to prove a broken run stays visible. */
  fault?: { importStopsAfter?: number; corruptFile?: number };
};

// ── The candidate mitigation ───────────────────────────────────────────────

/**
 * The approvals list, started from the scope's agents. `CROSS JOIN` only fixes SQLite's join order, so the rows are
 * the same; `idx_ai_rail_proposals_agent` then finds each agent's proposals. No index and no migration.
 */
export function agentFirst(sql: string): string {
  return sql.replace(/FROM ai_rail_proposals p\s+JOIN team_agents a ON a\.id = p\.agent_id(?=\s+LEFT JOIN users su)/, 'FROM team_agents a CROSS JOIN ai_rail_proposals p ON p.agent_id = a.id');
}

// ── The virtual clock and its one database ─────────────────────────────────

type Ask = { sleep: number } | { cls: Cls; tenant: number; on: string; run: () => Promise<unknown> };
type Actor = { name: string; cls: Cls; gen: AsyncGenerator<Ask, void, any> };
export type OpRow = { cls: Cls; tenant: number; on: string; ready: number; start: number; end: number; stmts: number; reads: number; writes: number; changed: number; held: number; error?: string };

class Engine {
  ops: OpRow[] = [];
  now = 0;
  free = new Map<string, number>();
  unfinished: string[] = [];
  /** Statements no running operation issued: a parked run that polled would show here. */
  stray = 0;
  /** The context of each run that has reached its wait. */
  waiting = new Set<unknown>();
  private started = false;
  private cur: OpRow | null = null;
  private ctx: unknown = null;
  private w: World;
  private clock: 'measured' | 'counted';
  private limit: number;
  constructor(w: World, clock: 'measured' | 'counted', limit: number) {
    this.w = w; this.clock = clock; this.limit = limit;
    const record = w.meter.record.bind(w.meter);
    w.meter.record = (sql, ms, changes, inBatch) => {
      record(sql, ms, changes, inBatch);
      // A parked run keeps the context it was parked in, so what it issues is its own unless a decision is waking it.
      const by = w.meter.als.getStore(), c = this.cur;
      if (by && this.waiting.has(by)) { if (c?.cls !== 'approval') { this.stray++; return; } } else if (by !== this.ctx) { if (this.started) this.stray++; return; }
      if (!c) return;
      c.stmts++; c.changed += changes; c.held += clock === 'counted' ? 1 : ms;
      if (/^\s*(INSERT|UPDATE|DELETE|REPLACE|WITH\b[\s\S]*\b(INSERT|UPDATE|DELETE))\b/i.test(sql)) c.writes++; else c.reads++;
    };
  }
  async run(actors: Actor[]) {
    this.started = true;
    const line = actors.map((a, i) => ({ a, ready: 0, seq: i, input: undefined as unknown }));
    let seq = line.length;
    while (line.length) {
      line.sort((x, y) => x.ready - y.ready || x.seq - y.seq);
      const e = line.shift()!;
      if (e.ready > this.limit) { this.unfinished.push(e.a.name); continue; }
      this.now = Math.max(this.now, e.ready);
      const r = await e.a.gen.next(e.input);
      if (r.done) continue;
      e.seq = seq++;
      if ('sleep' in r.value) { e.ready += r.value.sleep; e.input = undefined; line.push(e); continue; }
      const done = await this.op(r.value, e.ready);
      e.ready = done.end; e.input = done.value; line.push(e);
    }
  }
  private async op(ask: Exclude<Ask, { sleep: number }>, ready: number) {
    const start = Math.max(ready, this.free.get(ask.on) ?? 0);
    const row: OpRow = { cls: ask.cls, tenant: ask.tenant, on: ask.on, ready, start, end: start, stmts: 0, reads: 0, writes: 0, changed: 0, held: 0 };
    const ctx = { kind: ask.cls, stmts: 0, reads: 0, writes: 0, batches: 0, stages: {} };
    this.cur = row; this.ctx = ctx;
    const t = performance.now();
    let value: unknown;
    try { value = await this.w.meter.als.run(ctx, ask.run); } catch (e) { row.error = (e as Error)?.constructor?.name ?? 'Error'; value = { threw: row.error }; }
    const wall = this.clock === 'counted' ? row.held : performance.now() - t;
    this.cur = null; this.ctx = null;
    // The database is held for its statements only; a stream holds its own request for all of its work.
    this.free.set(ask.on, start + (ask.on === 'd1' ? row.held : Math.max(wall, 1)));
    row.end = start + (ask.on === 'd1' ? wall : Math.max(wall, 1));
    this.now = Math.max(this.now, row.end);
    this.ops.push(row);
    return { end: row.end, value };
  }
}

// ── The seven workloads ──────────────────────────────────────────────────────

const RECIPE = { id: 'synthetic-10665', wholeRecordHash: (cells: Array<[string, CellValue]>) => sha256Hex(bodyJson(cells)) };
const AT = new Date('2026-12-22T09:00:00Z');

async function* importer(w: World, o: Workload, facts: Facts, fault?: number): AsyncGenerator<Ask, void, any> {
  const columns = ['name', 'market', 'stage', 'note', 'link'], source = 'invented_market';
  const records = await Promise.all(Array.from({ length: o.importRows }, async (_, i) => {
    const id = `inv-${String(i).padStart(6, '0')}`;
    const cells = columns.map((c) => [c, `${c} ${i} https://${id}.synthetic.invalid/`] as [string, CellValue]);
    return { source_key: source, provider_record_id: id, stated_row_hash: await sha256Hex(id), body_sha256: await sha256Hex(bodyJson(cells)), cells };
  }));
  const manifest = { sources: [{ source_key: source, columns, expected_records: records.length, expected_cells: records.length * columns.length, digest: await membershipDigest(records), excluded_person_records: 0 }] };
  const d1 = (run: () => Promise<unknown>): Ask => ({ cls: 'import', tenant: -1, on: 'd1', run });
  const opened = yield d1(() => openRun(w.env.DB, { idempotencyKey: 'mixed-import', actorUserId: w.tenants[0].userId, payloadSha256: manifest.sources[0].digest, hashRecipeId: RECIPE.id,
    manifest: manifest as any, columnClasses: { [source]: Object.fromEntries(columns.map((c) => [c, { class: c === 'note' ? 'prose' : 'fact' }])) } as any, now: AT }));
  const chunks = Math.ceil(records.length / o.chunkRows);
  for (let c = 0; c < chunks; c++) {
    if (fault != null && c >= fault) break;
    const r = yield d1(() => writeChunk(w.env.DB, w.env, { runUid: opened.run_uid, chunkIndex: c, records: records.slice(c * o.chunkRows, (c + 1) * o.chunkRows), now: AT }));
    if (r?.status === 'written') facts.importRows += r.counts.new;
    if (o.chunkPauseMs) yield { sleep: o.chunkPauseMs };
  }
  const sealed = yield d1(() => sealRun(w.env.DB, opened.run_uid, AT));
  facts.importStatus = sealed?.status ?? 'unknown';
}

/** One tenant reading its approvals page by page, while a new one arrives between pages. */
async function* searcher(w: World, t: Tenant, o: Workload, facts: Facts): AsyncGenerator<Ask, void, any> {
  const user = w.db.prepare('SELECT * FROM users WHERE id = ?').get(t.userId);
  const mine = (id: string) => Number((w.db.prepare('SELECT a.project_id AS p FROM ai_rail_proposals p JOIN team_agents a ON a.id = p.agent_id WHERE p.uid = ?').get(id) as any)?.p) === t.projectId;
  for (let s = 0; s < o.sweeps; s++) {
    const want = new Set((w.db.prepare("SELECT p.uid FROM ai_rail_proposals p JOIN team_agents a ON a.id = p.agent_id WHERE a.project_id = ? AND p.rail_option = 'synthetic:list'").all(t.projectId) as any[]).map((r) => r.uid));
    const got: string[] = [];
    let cursor: number | null = null;
    do {
      const page: any = yield { cls: 'search', tenant: t.i, on: 'd1', run: () => queueList(w.env, { kind: 'project', id: t.projectId }, { option: 'synthetic:list', cursor }, user) };
      if (page.threw) { facts.searchFailures++; break; }
      for (const i of page.items) { got.push(i.uid); if (!mine(i.uid)) facts.crossTenant++; }
      cursor = page.next_cursor == null ? null : Number(page.next_cursor);
      if (cursor != null) proposal(w, t, `live-${t.i}-${s}-${cursor}`);
      yield { sleep: 20 };
    } while (cursor != null);
    const seen = new Set(got);
    facts.cursorRepeats += got.length - seen.size;
    facts.cursorMissed += [...want].filter((u) => !seen.has(u as string)).length;
    facts.sweeps[t.i] = (facts.sweeps[t.i] ?? 0) + 1;
  }
}

/** An R2 body read on demand, so how much of a file is in memory at once can be counted. */
export function pulledBody(bytes: Uint8Array, watch: { given: number; taken: number; peak: number }, corrupt = false) {
  let at = 0;
  return new ReadableStream<Uint8Array>({
    pull(c) {
      if (at >= bytes.byteLength) { c.close(); return; }
      const part = bytes.slice(at, at + STREAM_CHUNK);
      if (corrupt && at === 0) part[0] ^= 0xff;
      at += part.byteLength; watch.given += part.byteLength; watch.peak = Math.max(watch.peak, watch.given - watch.taken);
      c.enqueue(part);
    },
  }, { highWaterMark: 0 });
}

async function plantFiles(w: World, o: Workload, facts: Facts, corrupt?: number) {
  const objects = new Map<string, any>(), revisions: string[] = [];
  const base = new Uint8Array(o.fileBytes);
  for (let i = 0; i < base.length; i++) base[i] = (i * 31 + (i >>> 10)) & 255;
  for (let i = 0; i < o.files; i++) {
    const t = w.tenants[i % o.searchTenants], scope = { tenantId: t.i + 1, companyId: 1000 + t.i, projectId: t.projectId };
    const bytes = base.slice(); bytes[0] = i + 1;
    const digest = createHash('sha256').update(bytes).digest('hex'), key = blobKey(scope, digest, 'master');
    const watch = { given: 0, taken: 0, peak: 0 };
    facts.files.push({ watch, bytes: bytes.byteLength, status: 'not started' });
    objects.set(key, { key, size: bytes.byteLength, customMetadata: { digest }, checksums: {}, get body() { return pulledBody(bytes, watch, corrupt === i); } });
    const ctx = { scope: { ...scope, projectId: null } }, actor = { kind: 'person' as const, userId: t.userId };
    const a: any = await registerAsset(w.env, ctx, { scope, kind: 'image', accessClass: 'confidential', approvalPolicy: 'team_review', actor, idempotencyKey: `mixed-asset-${i}` });
    if (!a.ok) throw new Error(`mixed: asset ${a.code}`);
    const r: any = await createRevision(w.env, ctx, { assetUid: a.assetUid, parents: [], digest, byteLength: bytes.byteLength, mediaProfile: 'image/png', source: blobSourceRef(scope, digest, 'master'), author: actor, idempotencyKey: `mixed-rev-${i}` });
    if (!r.ok) throw new Error(`mixed: revision ${r.code}`);
    revisions.push(r.revisionUid);
  }
  w.env.FILES = { get: async (k: string) => objects.get(k) ?? null, head: async (k: string) => objects.get(k) ?? null };
  return revisions;
}

async function* streamer(w: World, i: number, revisionUid: string, o: Workload, facts: Facts): AsyncGenerator<Ask, void, any> {
  const t = w.tenants[i % o.searchTenants], f = facts.files[i];
  const ctx = { scope: { tenantId: t.i + 1, companyId: 1000 + t.i, projectId: null } };
  const opened: any = yield { cls: 'file', tenant: t.i, on: 'd1', run: () => streamRevisionBytes(w.env, ctx, { revisionUid, actor: { kind: 'person', userId: t.userId } }) };
  if (!opened.ok) { f.status = `refused ${opened.code ?? opened.threw}`; return; }
  const reader = opened.body.getReader();
  for (;;) {
    // Four chunks a turn: each file is its own request, so streams do not queue behind each other or the database.
    const r: any = yield { cls: 'file', tenant: t.i, on: `file:${i}`, run: async () => {
      for (let k = 0; k < 4; k++) { const { done, value } = await reader.read(); if (done) return { done: true }; f.watch.taken += value.byteLength; }
      return { done: false };
    } };
    if (r.threw) { f.status = 'failed'; return; }
    if (r.done) { f.status = f.watch.taken === f.bytes ? 'complete' : 'short'; return; }
  }
}

type Lease = { state: ReturnType<typeof emptyUpstreamState>; peak: number; peakTenant: number; refused: Record<string, number>; n: number };
/** A tool call that waits for an upstream slot, holds it while the tool answers late, then reads once. */
async function* tool(w: World, i: number, o: Workload, eng: Engine, lease: Lease, facts: Facts): AsyncGenerator<Ask, void, any> {
  // The first four reads are one team's, so its own share is reached before the model's limit is.
  const t = w.tenants[i < 4 ? 0 : i % o.searchTenants], at = () => 1_000_000 + Math.round(eng.now);
  let token: string | null = null;
  while (token == null) {
    const r = acquireUpstream(lease.state, { execution: `tool-${i}`, tenant: `t${t.i}`, product: 'rail', model: 'synthetic' }, at(), `tok-${++lease.n}`);
    lease.state = r.state;
    if (r.result.ok) { token = r.result.token; break; }
    lease.refused[r.result.reason] = (lease.refused[r.result.reason] ?? 0) + 1;
    facts.retries.tool++;
    yield { sleep: Math.max(1, r.result.wait_ms) };
  }
  const held = upstreamHeld(lease.state, at());
  lease.peak = Math.max(lease.peak, held.leases); lease.peakTenant = Math.max(lease.peakTenant, ...Object.values(held.byTenant));
  yield { sleep: o.toolDelayMs };
  const read: any = yield { cls: 'tool', tenant: t.i, on: 'd1', run: async () => { await loadAiBudget(w.env, t.userId); return { ok: true }; } };
  lease.state = releaseUpstream(lease.state, token, read.ok ? 'done' : 'unknown', at()).state;
  if (read.ok) facts.toolsDone++;
}

// `engine: false`: an engine run needs the agents gateway (D7073). Here the stub answers and there is no gateway.
const loopDeps = (w: World): LoopDeps => ({ env: w.env, agentRun: (env: any, i: any) => agentRun(env, { ...i, engine: false }), readers: READERS, runtime: async () => { throw new Error('no runtime in the rehearsal'); }, track: async () => {}, now: () => AT } as any);
let serial = 0;
function task(w: World, t: Tenant, agentId: number): number {
  const uid = `syn-mixed-t${t.i}-k${++serial}`;
  w.db.prepare(`INSERT INTO scope_tasks (uid, scope_kind, project_id, title, module, option, assignee_kind, assignee_agent_id, status, board_column, created_by_user_id)
    VALUES (?, 'project', ?, 'Synthetic task', ?, ?, 'agent', ?, 'open', 'ready', ?)`).run(uid, t.projectId, SYNTHETIC_MODULE, SYNTHETIC_OPTION, agentId, t.userId);
  return Number((w.db.prepare('SELECT id FROM scope_tasks WHERE uid = ?').get(uid) as any).id);
}
async function admit(w: World, t: Tenant, agentId: number): Promise<string> {
  const r: any = await admitInScope(w.env, { kind: 'project', id: t.projectId }, { agentId, taskId: task(w, t, agentId), by: t.userId } as any);
  if (!r.ok) throw new Error(`mixed: not admitted (${r.code})`);
  return r.run.uid;
}

/** One admitted run whose start always fails: the queue delivers it, retries it, and hands it to the dead-letter consumer. */
async function* failingJob(w: World, t: Tenant, facts: Facts): AsyncGenerator<Ask, void, any> {
  const op = (run: () => Promise<unknown>): Ask => ({ cls: 'job', tenant: t.i, on: 'd1', run });
  const admitted: any = yield op(async () => ({ uid: await admit(w, t, t.agents[1].id) }));
  if (admitted.threw) return;
  facts.jobs.push(admitted.uid);
  const body = { job_type: 'agent_run', payload: { run_uid: admitted.uid }, idempotency_key: admitted.uid };
  const deliver = async (queue: string, attempts: number, consumer: (b: any) => Promise<void>) => {
    let said = 'none', delay = 0;
    const m = { id: admitted.uid, timestamp: AT, attempts, body, ack() { said = 'ack'; }, retry(x?: { delaySeconds?: number }) { said = 'retry'; delay = x?.delaySeconds ?? 0; } };
    await consumer({ queue, messages: [m], ackAll() { m.ack(); }, retryAll() { m.retry(); } });
    return { said, delay };
  };
  for (let attempts = 1; attempts <= AGENT_QUEUE_RETRIES + 1; attempts++) {
    facts.jobDeliveries++;
    const r: any = yield op(() => deliver('studioos-agent-queue', attempts, (b) => agentQueueConsumer(b, w.env, {} as any, async () => { throw new Error('synthetic start failure'); })));
    if (r.said === 'ack') return;
    if (attempts <= AGENT_QUEUE_RETRIES) { facts.retries.job++; yield { sleep: r.delay * 1000 }; }
  }
  yield op(() => deliver('studioos-agent-queue-dlq', 1, (b) => agentDlqConsumer(b, w.env, {} as any, async (m: any) => { facts.deadLetters += m.messages.length; for (const x of m.messages) x.ack(); })));
}

/** One team's burst against the capacity ledger: every operation delivered twice, one answer lost, then the refused ones asked again. */
async function* holder(w: World, t: Tenant, eng: Engine, facts: Facts): AsyncGenerator<Ask, void, any> {
  const env = { DB: w.env.DB, AI_ADMISSION_LIMITS: JSON.stringify(HOLDS.limits) }, h = facts.holds, tenant = `user:${t.userId}`;
  const now = () => new Date(AT.getTime() + Math.round(eng.now)), op = (run: () => Promise<unknown>): Ask => ({ cls: 'hold', tenant: t.i, on: 'd1', run });
  // Read from the rows themselves, so the ledger's own sums are not what vouches for them.
  const used = (mine: string) => Number((w.db.prepare(`SELECT COALESCE(SUM(CASE status WHEN 'settled' THEN settled_microusd WHEN 'deferred' THEN 0 WHEN 'released' THEN 0 ELSE units_microusd END), 0) AS n FROM ai_admissions WHERE ? = '' OR tenant = ?`).get(mine, mine) as any).n);
  const look = () => { h.peak = Math.max(h.peak, used('')); h.peakTenant = Math.max(h.peakTenant, used(tenant)); };
  let open = Array.from({ length: HOLDS.asks }, (_, i) => `hold-t${t.i}-${i}`), lost = false;
  for (let round = 0; round < 2; round++) {
    const got: any = yield op(async () => {
      // Both deliveries of every operation are in flight together, as two Worker isolates would have them.
      const all = await Promise.all([...open, ...open].map((id) => admitAi(env, { operationId: id, digest: 'a'.repeat(64), tenant, workload: 'synthetic', units: HOLDS.units, rateRevision: 'synthetic' }, now())));
      look();
      return { all };
    });
    if (got.threw) return;
    const taken: string[] = [], left: string[] = [];
    open.forEach((id, i) => {
      const two = [got.all[i], got.all[i + open.length]];
      h.refused += two.filter((a) => !a.ok && a.kind === 'refuse').length;
      const ok = two.filter((a) => a.ok);
      if (ok.length) { taken.push(id); if (ok.filter((a) => !a.replayed).length !== 1) h.heldTwice++; } else left.push(id);
    });
    h.admitted += taken.length; h.deferred += left.length;
    yield op(async () => { for (const id of taken) if (!(await markAttempted(env, id, null, now()))) h.refused++; look(); });
    yield { sleep: 500 };
    yield op(async () => {
      for (const id of taken) {
        // The first answer never comes back: whether the provider did the work is not known.
        if (!lost) { lost = true; h.lost++; await markUnknown(env, id, now()); } else await settleAdmission(env, id, HOLDS.settled, now());
      }
      look();
    });
    open = left;
  }
}

type Parked = { uid: string; tenant: Tenant; wake: (payload: unknown) => void; ended: Promise<unknown> };
/** Runs the task's real loop to its wait. The loop then sits on one promise, as a Workflow sits on `waitForEvent`. */
async function park(w: World, eng: Engine, t: Tenant, agentId: number, facts: Facts): Promise<Parked> {
  const uid = await admit(w, t, agentId);
  const ctx = { kind: 'waiting', stmts: 0, reads: 0, writes: 0, batches: 0, stages: {} };
  let wake!: (p: unknown) => void, reached!: () => void;
  const waiting = new Promise<void>((r) => { reached = r; });
  const step: any = {
    do: async (_n: string, a: any, b?: any) => (b ?? a)(),
    waitForEvent: (_n: string, _o: unknown) => { facts.waits++; eng.waiting.add(ctx); reached(); return new Promise((r) => { wake = (payload) => r({ payload }); }); },
    sleep: async () => { facts.loopSleeps++; }, sleepUntil: async () => { facts.loopSleeps++; },
  };
  const ended = w.meter.als.run(ctx, () => runTaskLoop(uid, step, loopDeps(w)));
  const out: any = await Promise.race([waiting, ended]);
  if (out) throw new Error(`mixed: the run ended before its wait (${out.refusal ?? out.status})`);
  return { uid, tenant: t, wake, ended };
}

async function* decider(w: World, parked: Parked[], after: number, facts: Facts): AsyncGenerator<Ask, void, any> {
  yield { sleep: after };
  for (const p of parked) {
    const r: any = yield { cls: 'approval', tenant: p.tenant.i, on: 'd1', run: async () => {
      const uid = (w.db.prepare('SELECT proposal_uid AS u FROM agent_task_runs WHERE uid = ?').get(p.uid) as any).u;
      await decideRail(w.env, p.tenant.userId, uid, 'accept');
      await p.ended;
      return { ok: true };
    } };
    if (r.ok) facts.decided++;
  }
}

// ── The world, the facts and the verdict ───────────────────────────────────

function proposal(w: World, t: Tenant, uid: string) {
  w.db.prepare("INSERT INTO ai_rail_proposals (uid, user_id, kind, rail_page, rail_option, payload_json, status, agent_id) VALUES (?, ?, 'draft', 'Founder · Build', 'synthetic:list', '{}', 'accepted', ?)").run(uid, t.userId, t.agents[0].id);
}

export type Facts = {
  planned: Workload; ran: readonly Cls[]; importRows: number; importStatus: string; sweeps: Record<number, number>; searchFailures: number; crossTenant: number; cursorRepeats: number; cursorMissed: number;
  files: { watch: { given: number; taken: number; peak: number }; bytes: number; status: string }[];
  toolsDone: number; leasePeak: number; leasePeakTenant: number; leaseRefused: Record<string, number>; leaseLeft: number;
  jobs: string[]; jobDeliveries: number; deadLetters: number; jobsLost: number; waits: number; loopSleeps: number; stray: number; decided: number; approvalsDone: number; chargedTwice: number;
  holds: { admitted: number; deferred: number; refused: number; heldTwice: number; lost: number; lostRoom: number; peak: number; peakTenant: number; unbalanced: number };
  retries: { tool: number; job: number }; threw: number; unfinished: string[];
};

/** Every check, by name. A run is complete only when each one that applies holds; the rest are named, not dropped. */
export function checks(f: Facts): { name: string; ok: boolean; saw: string }[] {
  const p = f.planned, on = (c: Cls) => f.ran.includes(c), out: { name: string; ok: boolean; saw: string }[] = [];
  const add = (name: string, ok: boolean, saw: string) => out.push({ name, ok, saw });
  add('every workload ended', f.unfinished.length === 0 && f.threw === 0, `${f.unfinished.length} unfinished, ${f.threw} threw`);
  if (on('import')) add('the import is whole and sealed', f.importRows === p.importRows && f.importStatus === 'complete', `${f.importRows} of ${p.importRows} rows, ${f.importStatus}`);
  if (on('search')) {
    const done = Array.from({ length: p.searchTenants }, (_, i) => f.sweeps[i] ?? 0);
    add('every tenant finished its searches', done.every((n) => n === p.sweeps) && f.searchFailures === 0, `${done.join(', ')} of ${p.sweeps}, ${f.searchFailures} failed`);
    add('no tenant read another tenant\'s row', f.crossTenant === 0, String(f.crossTenant));
    add('no page repeated or skipped a row', f.cursorRepeats === 0 && f.cursorMissed === 0, `${f.cursorRepeats} repeated, ${f.cursorMissed} skipped`);
  }
  if (on('file')) {
    add('every file arrived whole and verified', f.files.length === p.files && f.files.every((x) => x.status === 'complete'), f.files.map((x) => x.status).join(', '));
    add('no file was held whole in memory', f.files.every((x) => x.watch.peak <= 8 * STREAM_CHUNK), `${Math.max(0, ...f.files.map((x) => x.watch.peak))} bytes at most`);
  }
  if (on('tool')) add('tool reads stayed inside the upstream limits', f.toolsDone === p.toolReads && f.leaseLeft === 0 && f.leasePeak <= UPSTREAM_LIMITS.modelConcurrent && f.leasePeakTenant <= UPSTREAM_LIMITS.tenantConcurrent,
    `${f.toolsDone} of ${p.toolReads} done, at most ${f.leasePeak} at once and ${f.leasePeakTenant} for one tenant, ${f.leaseLeft} left held`);
  if (on('job')) add('no job was lost at the retry cutoff', f.jobs.length === p.retryJobs && f.jobsLost === 0 && f.deadLetters === p.retryJobs && f.jobDeliveries === p.retryJobs * (AGENT_QUEUE_RETRIES + 1),
    `${f.jobDeliveries} deliveries, ${f.deadLetters} dead-lettered, ${f.jobsLost} lost`);
  if (on('hold')) {
    const h = f.holds, L = HOLDS.limits;
    add('budget holds stayed inside their limits', h.admitted > 0 && h.deferred > 0 && h.refused === 0 && h.peak <= L.platform_microusd && h.peakTenant <= L.tenant_microusd,
      `${h.admitted} held, ${h.deferred} told to wait, ${h.refused} refused; at most ${h.peak} of ${L.platform_microusd} units, ${h.peakTenant} of ${L.tenant_microusd} for one team`);
    add('no hold was taken twice or lost', h.heldTwice === 0 && h.lost > 0 && h.lostRoom === h.lost * HOLDS.units && h.unbalanced === 0,
      `${h.heldTwice} held twice; ${h.lost} unknown outcomes keep ${h.lostRoom} units; ${h.unbalanced} units unaccounted for`);
  }
  if (on('approval')) {
    add('waiting runs did not poll', f.waits === p.approvals && f.stray === 0 && f.loopSleeps === 0, `${f.waits} waits, ${f.stray} statements and ${f.loopSleeps} sleeps while waiting`);
    add('every waiting run ended once', f.decided === p.approvals && f.approvalsDone === p.approvals && f.chargedTwice === 0, `${f.approvalsDone} of ${p.approvals} done, ${f.chargedTwice} charged twice`);
  }
  return out;
}

const round = (n: number, d = 2) => Number(n.toFixed(d));
const spread = (l: number[]) => (l.length ? { p50: round(pct(l, 50)), p95: round(pct(l, 95)), max: round(Math.max(...l)) } : null);

export async function mixedWorkload(o: Options = {}) {
  const p: Workload = { ...ISSUE_WORKLOAD };
  for (const k of Object.keys(ISSUE_WORKLOAD) as (keyof Workload)[]) {
    if (o[k] != null) p[k] = o[k]!;
    const min = k === 'chunkPauseMs' || k === 'historyRows' || k === 'toolDelayMs' ? 0 : 1;
    if (!Number.isSafeInteger(p[k]) || p[k] < min || p[k] > CEILING[k]) throw new Error(`${k} must be ${min} to ${CEILING[k]}`);
  }
  const ran = o.only ?? CLASSES, on = (c: Cls) => ran.includes(c);
  const w = benchWorld({ tenants: TENANTS, agentsPerTenant: 2, run: 'mixed' });
  // The services log each dropped broadcast and failed start; the report counts them instead.
  const said = { warn: console.warn, error: console.error, info: console.info };
  console.warn = console.error = console.info = () => {};
  try {
    if (o.agentFirst) { const prepare = w.env.DB.prepare; w.env.DB.prepare = (sql: string) => prepare(agentFirst(sql)); }
    const wakes = new Map<string, (p: unknown) => void>();
    w.env.AGENT_TASK = { get: async (id: string) => ({ sendEvent: async (ev: { payload: unknown }) => { wakes.get(id)?.(ev.payload); } }) };
    w.db.exec('BEGIN');
    const busy = w.tenants[HISTORY_TENANT];
    const own = () => { for (const t of w.tenants.slice(0, p.searchTenants)) for (let i = 0; i < p.tenantRows; i++) proposal(w, t, `list-${t.i}-${i}`); };
    if (!o.historyFirst) own();
    if (p.historyRows) w.db.prepare(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?) INSERT INTO ai_rail_proposals (uid, user_id, kind, rail_page, rail_option, payload_json, status, agent_id)
      SELECT 'history-' || i, ?, 'draft', 'Founder · Build', 'synthetic:list', '{}', 'accepted', ? FROM n`).run(p.historyRows, busy.userId, busy.agents[0].id);
    if (o.historyFirst) own();
    w.db.exec('COMMIT');

    const eng = new Engine(w, o.clock ?? 'measured', o.maxVirtualMs ?? 600_000);
    const facts: Facts = { planned: p, ran, importRows: 0, importStatus: 'not started', sweeps: {}, searchFailures: 0, crossTenant: 0, cursorRepeats: 0, cursorMissed: 0, files: [], toolsDone: 0,
      leasePeak: 0, leasePeakTenant: 0, leaseRefused: {}, leaseLeft: 0, jobs: [], jobDeliveries: 0, deadLetters: 0, jobsLost: 0, waits: 0, loopSleeps: 0, stray: 0, decided: 0, approvalsDone: 0, chargedTwice: 0,
      holds: { admitted: 0, deferred: 0, refused: 0, heldTwice: 0, lost: 0, lostRoom: 0, peak: 0, peakTenant: 0, unbalanced: 0 },
      retries: { tool: 0, job: 0 }, threw: 0, unfinished: [] };
    const lease: Lease = { state: emptyUpstreamState(), peak: 0, peakTenant: 0, refused: {}, n: 0 };

    const parked: Parked[] = [];
    if (on('approval')) for (let i = 0; i < p.approvals; i++) {
      const t = w.tenants[FIRST_APPROVAL_TENANT + Math.floor(i / WAITING_PER_TEAM)], k = await park(w, eng, t, t.agents[0].id, facts);
      wakes.set(k.uid, k.wake); parked.push(k);
    }
    const revisions = on('file') ? await plantFiles(w, p, facts, o.fault?.corruptFile) : [];
    const plan = await readPlans(w, w.tenants[0]);
    const coldWarm = await coldAndWarm(w, w.tenants[0], o.agentFirst === true);
    const mitigation = await trade(w, { searching_team: w.tenants[0], history_team: busy });

    const actors: Actor[] = [];
    const add = (cls: Cls, name: string, gen: Actor['gen']) => { if (on(cls)) actors.push({ cls, name, gen }); };
    add('import', 'import', importer(w, p, facts, o.fault?.importStopsAfter));
    for (const t of w.tenants.slice(0, p.searchTenants)) add('search', `search ${t.i}`, searcher(w, t, p, facts));
    revisions.forEach((r, i) => add('file', `file ${i}`, streamer(w, i, r, p, facts)));
    for (let i = 0; i < p.toolReads; i++) add('tool', `tool ${i}`, tool(w, i, p, eng, lease, facts));
    for (let i = 0; i < p.retryJobs; i++) add('job', `job ${i}`, failingJob(w, w.tenants[i % p.searchTenants], facts));
    for (const t of w.tenants.slice(0, p.searchTenants)) add('hold', `holds ${t.i}`, holder(w, t, eng, facts));
    // The decisions come last: until then a parked run must have done nothing at all.
    add('approval', 'decisions', decider(w, parked, 100_000, facts));
    await eng.run(actors);

    const n = (sql: string, ...a: any[]) => Number((w.db.prepare(sql).get(...a) as any).n);
    facts.stray = eng.stray; facts.unfinished = eng.unfinished; facts.threw = eng.ops.filter((x) => x.error && x.cls !== 'file').length;
    facts.leasePeak = lease.peak; facts.leasePeakTenant = lease.peakTenant; facts.leaseRefused = lease.refused;
    facts.leaseLeft = lease.state.leases.length;
    facts.jobsLost = facts.jobs.filter((u) => n("SELECT COUNT(*) AS n FROM agent_task_runs r JOIN scope_tasks t ON t.id = r.task_id WHERE r.uid = ? AND r.status = 'failed' AND r.refusal = 'queue_exhausted' AND t.status = 'open'", u) !== 1).length;
    facts.approvalsDone = parked.filter((x) => n("SELECT COUNT(*) AS n FROM agent_task_runs WHERE uid = ? AND status = 'done'", x.uid) === 1).length;
    facts.chargedTwice = n("SELECT COUNT(*) AS n FROM (SELECT reservation_uid FROM ai_credit_ledger WHERE kind = 'spend' AND reservation_uid IS NOT NULL GROUP BY reservation_uid HAVING COUNT(*) > 1)");

    if (on('hold')) {
      const { groups } = await admissionReport(w.env, AT), sum = (k: string) => groups.filter((g: any) => g.status !== 'deferred').reduce((s: number, g: any) => s + Number(g[k]), 0);
      facts.holds.lostRoom = n("SELECT COALESCE(SUM(units_microusd), 0) AS n FROM ai_admissions WHERE status = 'reconcile'");
      facts.holds.unbalanced = Math.abs(facts.holds.admitted * HOLDS.units - (sum('held_microusd') + sum('settled_microusd') + sum('released_microusd') - sum('over_microusd')));
    }

    const list = checks(facts), busyD1 = eng.ops.filter((x) => x.on === 'd1');
    // The window the import and the searches share: later the database is idle, waiting on people and retries.
    const shared = eng.ops.filter((x) => x.cls === 'search' || x.cls === 'import'), until = Math.max(1, ...shared.map((x) => x.end));
    const classes = Object.fromEntries(CLASSES.filter(on).map((c) => {
      const ops = eng.ops.filter((x) => x.cls === c), d1 = ops.filter((x) => x.on === 'd1');
      return [c, { requests: ops.length, failed: ops.filter((x) => x.error).length, retries: c === 'tool' ? facts.retries.tool : c === 'job' ? facts.retries.job : 0,
        statements_read: ops.reduce((s, x) => s + x.reads, 0), statements_written: ops.reduce((s, x) => s + x.writes, 0), rows_changed: ops.reduce((s, x) => s + x.changed, 0),
        d1_held: round(d1.reduce((s, x) => s + x.held, 0)), queue_age: spread(d1.map((x) => x.start - x.ready)), latency: spread(ops.map((x) => x.end - x.ready)),
        rows_read: NOT_MEASURED, worker_cpu: NOT_MEASURED, hosted_queue_age: NOT_MEASURED, hosted_cost: NOT_MEASURED }];
    }));
    const p95 = w.tenants.slice(0, p.searchTenants).map((t) => pct(eng.ops.filter((x) => x.cls === 'search' && x.tenant === t.i).map((x) => x.end - x.ready), 95));
    const share = (c: Cls) => round(busyD1.filter((x) => x.cls === c && x.start < until).reduce((s, x) => s + x.held, 0) / until, 3);
    const used = Object.fromEntries(CLASSES.filter(on).map((c) => [c, share(c)])) as Record<Cls, number>;
    const total = round(Object.values(used).reduce((s, x) => s + x, 0), 3), most = (Object.keys(used) as Cls[]).sort((a, b) => used[b] - used[a])[0];
    return {
      class: 'simulated' as const, label: EVIDENCE_LABEL, clock: o.clock ?? 'measured', agent_first: o.agentFirst === true, history: o.historyFirst ? 'oldest' as const : 'newest' as const, workload: p, ran,
      outcome: list.every((c) => c.ok) ? 'complete' as const : 'incomplete' as const, checks: list, classes,
      fairness: on('search') ? { p95_by_tenant: p95.map((x) => round(x)), worst_over_median: round(Math.max(...p95) / (pct(p95, 50) || 1)) } : null,
      back_pressure: { most_at_once: lease.peak, most_for_one_tenant: lease.peakTenant, waits: lease.refused },
      database: { shared_window: round(until), used_by: used, used: total, most_used_by: most },
      plan, mitigation, cold_warm: coldWarm, facts,
    };
  } finally { Object.assign(console, said); w.db.close(); }
}

/** The approvals list's plan over the seeded table, as `main` writes it and started from the agents. */
async function readPlans(w: World, t: Tenant) {
  const user = w.db.prepare('SELECT * FROM users WHERE id = ?').get(t.userId), base: any = d1Over(w.db), seen: string[] = [];
  await queueList({ ...w.env, DB: { ...base, prepare: (s: string) => { seen.push(s); return base.prepare(s); } } } as any, { kind: 'project', id: t.projectId }, {}, user as any);
  const sql = seen.find((s) => /AS run_usage_log_id/.test(s));
  if (!sql) throw new Error('mixed: queueList issued no list statement');
  const plan = (s: string) => (w.db.prepare(`EXPLAIN QUERY PLAN ${s}`).all() as any[]).map((r) => String(r.detail)).filter((d) => /^(SCAN|SEARCH) [pa]\b|TEMP B-TREE/.test(d));
  const rows = Number((w.db.prepare('SELECT COUNT(*) AS n FROM ai_rail_proposals').get() as any).n);
  // The list reads newest first and stops at a full page, so what it passes on the way is every newer row of another team.
  const ahead = Number((w.db.prepare(`SELECT COUNT(*) AS n FROM ai_rail_proposals WHERE id > (SELECT MAX(p.id) FROM ai_rail_proposals p
    JOIN team_agents a ON a.id = p.agent_id WHERE a.project_id = ?)`).get(t.projectId) as any).n);
  return { rows, rows_newer_than_its_own: ahead, statement: 'services/agents/queue.ts queueList', on_main: plan(sql), agent_first: plan(agentFirst(sql)),
    // Once queueList itself changes, the rewrite matches nothing and the two plans are one.
    rewrite_applies: agentFirst(sql) !== sql };
}

/** The mitigation's cost: the page of a searching team and of the team that owns the history, each way, warm. */
async function trade(w: World, who: Record<string, Tenant>) {
  const base: any = d1Over(w.db), out: Record<string, { on_main_ms: number; agent_first_ms: number; same_answer: boolean }> = {};
  for (const [name, t] of Object.entries(who)) {
    const user = w.db.prepare('SELECT * FROM users WHERE id = ?').get(t.userId);
    const read = async (rewrite: (s: string) => string) => {
      const env = { ...w.env, DB: { ...base, prepare: (s: string) => base.prepare(rewrite(s)) } }, took: number[] = [];
      let body = '';
      for (let i = 0; i < 3; i++) { const at = performance.now(); body = JSON.stringify(await queueList(env as any, { kind: 'project', id: t.projectId }, { option: 'synthetic:list' }, user as any)); took.push(performance.now() - at); }
      return { ms: round(Math.min(...took)), body };
    };
    const main = await read((s) => s), first = await read(agentFirst);
    out[name] = { on_main_ms: main.ms, agent_first_ms: first.ms, same_answer: main.body === first.body };
  }
  return out;
}

/** The same page for the same person, first over a new connection with nothing cached, then again. */
async function coldAndWarm(w: World, t: Tenant, rewrite: boolean) {
  const user = w.db.prepare('SELECT * FROM users WHERE id = ?').get(t.userId);
  const db = new DatabaseSync(w.db.location(), { readOnly: true });
  try {
    const base: any = d1Over(db), env = { ...w.env, DB: { ...base, prepare: (s: string) => base.prepare(rewrite ? agentFirst(s) : s) } };
    const read = async () => { const at = performance.now(); const r = await queueList(env as any, { kind: 'project', id: t.projectId }, { option: 'synthetic:list' }, user as any); return { ms: round(performance.now() - at), body: JSON.stringify(r) }; };
    const cold = await read(), warm = await read();
    return { cold_ms: cold.ms, warm_ms: warm.ms, same_answer: cold.body === warm.body, items: JSON.parse(cold.body).items.length };
  } finally { db.close(); }
}
