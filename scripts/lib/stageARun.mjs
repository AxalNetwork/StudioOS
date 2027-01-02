/**
 * D4594 part 3 (#4594) — hosted Stage A, the pure half: names, the throwaway
 * Worker's config, the run's extra seed, the reconciliation reads and the
 * ceilings. No filesystem, no spawn, no network, so `stageARun.test.mjs`
 * holds every rule to account. `scripts/agent-stage-a.mjs` does the run.
 * The three ceilings are read, not stated (D10414): `timeLimit` and
 * `withinLimit`, `spendVerdict`, `compareWrites`.
 *
 * WHAT ONE RUN IS. A throwaway Worker `studioos-s4594-<run>` on workers.dev
 * over its own D1, KV, queues, DLQs, Workflow, R2 buckets and Durable Object
 * namespaces, all created for the run and deleted when it ends. The agent
 * engine is on for that Worker alone, and inference is the D4594 part 2 stub
 * (`AGENT_INFERENCE_STUB = "deterministic"`). Production is never touched.
 *
 * THE CONFIG IS DERIVED, never hand-written: `[env.preview]`'s tables, with
 * every identity replaced by the run's own. It is rendered ONCE as a list of
 * sections and printed two ways from that list:
 *   · flat (`renderFlat`), the file the deploy uses. Flat, so nothing is
 *     inherited from the top-level table: the top level holds `axal.vc`'s
 *     custom-domain routes, and an `[env.*]` inherits `routes` unless it
 *     overrides them. A flat config with no route cannot move the apex.
 *   · as `[env.s4594]` appended to the real `wrangler.toml` (`envView`), the
 *     text the #4566 preflight reads, so its production comparison is
 *     against the real production tables, not a copy.
 *
 * WHAT IS LEFT OUT, and why each is deliberate:
 *   · routes and custom domains: none; workers.dev only (`checkFlat`).
 *   · `[[services]]`, `[[tail_consumers]]`: none; nothing else is called.
 *   · the meeting bot's Durable Object: it lives in another Worker
 *     (`script_name`), so binding it would reach that Worker.
 *   · `[browser]`: the preflight passes only an unused browser.
 *   · analytics datasets and vectorize indexes: shared stores; not bound.
 *   · crons: none. A cron would run the platform's schedules on the run.
 *   · `[assets]`: the run calls `/api/*` only; no SPA is served.
 */

import { createHash } from 'node:crypto';

import { syntheticEmail, syntheticUid } from './agentSyntheticFixtures.mjs';
import { parseToml } from './branchConfig.mjs';
import { REHEARSAL_DB_PREFIX } from './migrationTargets.mjs';
import { KINDS } from './previewIsolation.mjs';

export const ISSUE = 4594;
/** A run id: the #4566 fixtures' shape (they mark every row with it). */
export const RUN_RE = /^[a-z0-9]{6,20}$/;
/** The env name the preflight reads the rendered tables under. */
export const STAGE_A_ENV = 's4594';

/** Owner decision 2 = A (2026-11-12): the run's ceilings. A ceiling that cannot be read stops the run. */
export const CEILINGS = Object.freeze({
  wallClockMs: 60 * 60 * 1000,
  d1RowsWritten: 1000,
  modelSpendMicrousd: 0,
  lifecyclesPerPath: 1,
});

/** D10414: teardown's own time, after the run's ceiling, and the most one delete may take of it. */
export const TEARDOWN = Object.freeze({ allowanceMs: 15 * 60 * 1000, perCallMs: 2 * 60 * 1000 });

/**
 * D10414: a time limit that starts now. `left()` never goes below 0; `budget(cap, what)` is the timeout to
 * hand to a spawn, a fetch or a poller. It throws once nothing is left and never answers 0, which
 * `spawnSync` reads as "no timeout".
 */
export function timeLimit({ limitMs, now, startedAt = now() }) {
  const left = () => Math.max(0, startedAt + limitMs - now());
  return {
    left,
    budget(capMs, what) {
      const ms = Math.floor(Math.min(capMs, left()));
      if (!(ms > 0)) throw new Error(`the ${limitMs / 60000}-minute ceiling ran out before ${what}`);
      return ms;
    },
  };
}

/**
 * One step inside the run's limit: refused when no time is left, abandoned the moment the limit passes, and
 * failed when it finished late (a synchronous step holds the timer back). `timer` and `clear` are the
 * runtime's, or a test's.
 */
export async function withinLimit(name, limit, fn, { timer = setTimeout, clear = clearTimeout } = {}) {
  const ms = limit.budget(Infinity, name);
  const over = () => new Error('aborted: the wall-clock ceiling ran out');
  let t;
  const expired = new Promise((_, reject) => { t = timer(() => reject(over()), ms); });
  try {
    const result = await Promise.race([Promise.resolve().then(fn), expired]);
    if (!(limit.left() > 0)) throw over();
    return result;
  } catch (e) {
    throw limit.left() > 0 ? e : over();
  } finally { clear(t); }
}

/** The run's body, then teardown whatever the body did. Answers both errors; throws neither. */
export async function thenTeardown(body, teardown) {
  const out = { error: null, teardownError: null };
  try { await body(); } catch (e) { out.error = e; }
  try { await teardown(); } catch (e) { out.teardownError = e; }
  return out;
}

/** The variables the throwaway Worker sets over `[env.preview.vars]`; nothing else changes. */
export const STAGE_A_VARS = Object.freeze({
  ENVIRONMENT: 'preview',
  AGENT_ENGINE: 'on',
  TEAM_AGENTS_ENABLED: 'true',
  AGENT_AUTONOMY: 'manual',
  AGENT_INFERENCE_STUB: 'deterministic',
  MEETING_BOT: 'off',
  MEETING_BOT_TEAMS: 'off',
});

/** Every name one run creates. Throws on anything that is not a run id. */
export function stageANames(run) {
  if (!RUN_RE.test(String(run ?? ''))) throw new Error(`a Stage A run id is 6 to 20 of [a-z0-9]; got ${JSON.stringify(run)}`);
  const sfx = `s4594-${run}`;
  return {
    run,
    worker: `studioos-${sfx}`,
    // The database is a #4591 rehearsal side, so `migrate-d1.mjs --rehearsal <id>` provisions it unchanged.
    d1: { id: `${run}-src`, name: `${REHEARSAL_DB_PREFIX}${run}-src` },
    kv: ['TOKENS', 'RATE_LIMITS', 'OAUTH_KV'].map((binding) => ({ binding, title: `studioos-${sfx}-${binding.toLowerCase()}` })),
    /** A preview queue name, renamed for the run: `studioos-agent-queue-preview(-dlq)` → `studioos-agent-queue-s4594-<run>(-dlq)`. */
    queue: (preview) => {
      const m = /^(studioos-[a-z-]+?)-preview(-dlq)?$/.exec(String(preview));
      if (!m) throw new Error(`not a preview queue name: ${preview}`);
      return `${m[1]}-${sfx}${m[2] ?? ''}`;
    },
    workflow: (preview) => {
      const m = /^(studioos-[a-z-]+?)-preview$/.exec(String(preview));
      if (!m) throw new Error(`not a preview workflow name: ${preview}`);
      return `${m[1]}-${sfx}`;
    },
    bucket: (preview) => {
      const m = /^(studioos-[a-z-]+?)-preview$/.exec(String(preview));
      if (!m) throw new Error(`not a preview bucket name: ${preview}`);
      return `${m[1]}-${sfx}`;
    },
  };
}

const q = (s) => JSON.stringify(String(s));
const unq = (v) => { try { return JSON.parse(v); } catch { return String(v); } };
const PREVIEW = 'env.preview.';
/** Kinds copied with renamed identities; any other `[env.preview.*]` kind is dropped and named in `dropped`. */
const KEEP = new Set(['vars', 'd1_databases', 'kv_namespaces', 'ai', 'queues.producers', 'queues.consumers', 'durable_objects.bindings', 'migrations', 'workflows', 'r2_buckets']);
/** Top-level sections the flat config carries because the Worker's bundle needs them (module rules, logs). */
const CARRIED = new Set(['rules', 'observability', 'observability.logs', 'observability.traces']);

/**
 * The run's tables, as sections `{ kind, double, kv: Map }`, plus what was dropped.
 * `ids` are the identities `wrangler` printed when it created them:
 * `{ d1: <uuid>, kv: { TOKENS: <id>, RATE_LIMITS: <id>, OAUTH_KV: <id> } }`.
 */
/** S1's #4555 pass: the one variable the skill-runtime redeploy adds, on the throwaway Worker only. */
export const SKILL_RUNTIME_VARS = Object.freeze({ AGENT_SKILL_RUNTIME: 'cloudflare_sdk' });

/**
 * `opts.skillRuntime` true adds `SKILL_RUNTIME_VARS` (the #4555 pass); nothing else changes, so the
 * redeploy keeps every identity the #4566 preflight passed.
 */
export function stageASections(tomlSrc, run, ids, opts = {}) {
  const n = stageANames(run);
  if (!/^[0-9a-f-]{36}$/i.test(String(ids?.d1 ?? ''))) throw new Error('refusing a config without the run\'s database id');
  const { root, sections } = parseToml(tomlSrc);
  const out = [];
  const dropped = [];
  for (const s of sections) {
    if (!s.name.startsWith(PREVIEW)) continue;
    const kind = s.name.slice(PREVIEW.length);
    if (!KEEP.has(kind)) { dropped.push(kind); continue; }
    const kv = new Map(s.kv);
    switch (kind) {
      case 'vars':
        for (const [k, v] of Object.entries(STAGE_A_VARS)) kv.set(k, q(v));
        if (opts.skillRuntime) for (const [k, v] of Object.entries(SKILL_RUNTIME_VARS)) kv.set(k, q(v));
        kv.set('APP_URL', q(`https://${n.worker}.workers.dev`));
        kv.set('EXTRA_DEV_ORIGINS', q(''));
        break;
      case 'd1_databases':
        if (unq(kv.get('binding')) !== 'DB') throw new Error(`an unexpected preview database: ${kv.get('binding')}`);
        kv.set('database_name', q(n.d1.name)); kv.set('database_id', q(ids.d1));
        break;
      case 'kv_namespaces': {
        const b = unq(kv.get('binding'));
        if (!ids.kv?.[b]) throw new Error(`no namespace was created for ${b}`);
        kv.set('id', q(ids.kv[b]));
        break;
      }
      case 'queues.producers': kv.set('queue', q(n.queue(unq(kv.get('queue'))))); break;
      case 'queues.consumers':
        kv.set('queue', q(n.queue(unq(kv.get('queue')))));
        if (kv.has('dead_letter_queue')) kv.set('dead_letter_queue', q(n.queue(unq(kv.get('dead_letter_queue')))));
        break;
      case 'durable_objects.bindings':
        // Another Worker's namespace (the meeting bot's container): never bound.
        if (kv.has('script_name')) { dropped.push(`durable_objects.bindings:${unq(kv.get('name'))}`); continue; }
        break;
      case 'workflows': kv.set('name', q(n.workflow(unq(kv.get('name'))))); break;
      case 'r2_buckets': kv.set('bucket_name', q(n.bucket(unq(kv.get('bucket_name'))))); break;
      default: break;
    }
    out.push({ kind, double: s.double, kv });
  }
  const carried = sections.filter((s) => CARRIED.has(s.name)).map((s) => ({ kind: s.name, double: s.double, kv: new Map(s.kv), top: true }));
  return {
    names: n,
    head: { main: root.get('main'), compatibility_date: root.get('compatibility_date'), compatibility_flags: root.get('compatibility_flags') },
    sections: out, carried, dropped,
  };
}

const sectionText = (name, double, kv) => [double ? `[[${name}]]` : `[${name}]`, ...[...kv].map(([k, v]) => `${k} = ${v}`)].join('\n');

/** The deploy's config: flat, no `[env.*]`, no route. */
export function renderFlat(r) {
  const lines = [
    `# GENERATED by scripts/agent-stage-a.mjs for run ${r.names.run} (#${ISSUE}); deleted when the run ends. Never commit.`,
    `name = ${q(r.names.worker)}`,
    `main = ${r.head.main}`,
    `compatibility_date = ${r.head.compatibility_date}`,
    ...(r.head.compatibility_flags ? [`compatibility_flags = ${r.head.compatibility_flags}`] : []),
    'workers_dev = true',
    '',
  ];
  for (const s of r.carried) lines.push(sectionText(s.kind, s.double, s.kv), '');
  for (const s of r.sections) lines.push(sectionText(s.kind, s.double, s.kv), '');
  lines.push('[triggers]', 'crons = []', '');
  // `main` is relative to the config's own directory; the script writes it at the repo root.
  return lines.join('\n');
}

/** The real wrangler.toml with the run's tables appended as `[env.s4594]`, for the #4566 preflight. */
export function envView(tomlSrc, r) {
  const lines = [tomlSrc.trimEnd(), '', `[env.${STAGE_A_ENV}]`, `name = ${q(r.names.worker)}`, 'workers_dev = true', ''];
  for (const s of r.sections) lines.push(sectionText(`env.${STAGE_A_ENV}.${s.kind}`, s.double, s.kv), '');
  return `${lines.join('\n')}\n`;
}

/**
 * The guard on the flat config, run before every deploy. Throws on a route, a
 * custom domain, an `axal.vc` host, an `[env.*]` table, a service binding, a
 * cron, a browser, or any production identity from `wrangler.toml`.
 */
export function checkFlat(flat, tomlSrc) {
  const problems = [];
  if (/^\s*\[\[?routes\]?\]/m.test(flat) || /^\s*routes\s*=/m.test(flat) || /^\s*route\s*=/m.test(flat)) problems.push('declares a route');
  if (/custom_domain/.test(flat)) problems.push('declares a custom domain');
  if (/axal\.vc/.test(flat)) problems.push('names an axal.vc host');
  if (/^\s*\[\[?env\./m.test(flat)) problems.push('has an [env.*] table');
  if (/^\s*\[\[?(services|tail_consumers|browser|vectorize|analytics_engine_datasets)\]?\]/m.test(flat)) problems.push('binds a shared or outbound service');
  if (!/^\[triggers\]\ncrons = \[\]$/m.test(flat)) problems.push('runs crons');
  if (!/^workers_dev = true$/m.test(flat)) problems.push('is not on workers.dev');
  const { sections } = parseToml(tomlSrc);
  const prodValues = new Set();
  // The identity fields are the #4566 preflight's own (`KINDS`), so this guard and the preflight never disagree.
  for (const s of sections) {
    if (!s.name.startsWith('env.production.')) continue;
    const def = KINDS[s.name.slice('env.production.'.length)];
    for (const f of def?.identity ?? []) if (s.kv.has(f)) prodValues.add(unq(s.kv.get(f)));
  }
  prodValues.add('studioos');
  for (const v of prodValues) if (v && new RegExp(`= ${JSON.stringify(v).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'm').test(flat)) problems.push(`names production's ${v}`);
  if (problems.length) throw new Error(`refusing the Stage A config: ${problems.join('; ')}`);
  return true;
}

/** What the run must create before it can deploy, from the rendered sections. */
export function toCreate(r) {
  const queues = new Set();
  const workflows = [];
  const buckets = [];
  for (const s of r.sections) {
    if (s.kind === 'queues.producers') queues.add(unq(s.kv.get('queue')));
    if (s.kind === 'queues.consumers') { queues.add(unq(s.kv.get('queue'))); if (s.kv.has('dead_letter_queue')) queues.add(unq(s.kv.get('dead_letter_queue'))); }
    if (s.kind === 'workflows') workflows.push(unq(s.kv.get('name')));
    if (s.kind === 'r2_buckets') buckets.push(unq(s.kv.get('bucket_name')));
  }
  return { d1: r.names.d1.name, kv: r.names.kv.map((k) => k.title), queues: [...queues].sort(), workflows, buckets };
}

/**
 * The run's own seed beyond the #4566 fixtures: the sponsor's plan and the
 * licence cap row the router reads (the local harness sets the same,
 * `test/_agent_lifecycle_fixture.ts`). Synthetic money only; one tenant.
 */
export function extraSeed(run) {
  stageANames(run);
  const sponsor = syntheticEmail(run, 't0');
  return [
    { sql: "UPDATE users SET subscription_tier = 'growth', subscription_status = 'active' WHERE email = ?", args: [sponsor] },
    { sql: "INSERT OR IGNORE INTO ai_licence_caps (licence_key, daily_microusd, monthly_microusd, recorded_by) VALUES ('founder:growth', 0, 0, (SELECT id FROM users WHERE email = ?))", args: [sponsor] },
  ];
}

/**
 * S1's #4555 pass: one published HQ skill with one version, pinned to the synthetic agent at
 * version 1, as `skill_runtime_run_path_4555` seeds one. Synthetic text, no tools (the agent holds no
 * grants), the agent's own role. Its uid carries the run's mark. `cleanupStatements`
 * does not delete it: it goes with the run's throwaway database.
 */
export function skillSeed(run) {
  stageANames(run);
  const sponsor = syntheticEmail(run, 't0');
  const uid = syntheticUid(run, 'skill');
  const slug = `synthetic-${run}-brief`;
  const md = `---\nname: ${slug}\n---\nSynthetic SKILL.md for hosted Stage A (#4594). It proposes a brief; a named person decides.`;
  return [
    { sql: `INSERT INTO agent_skills (uid, scope, company_id, slug, name, purpose, steps_json, allowed_tools_json, output_kind, status, current_version, created_by)
       VALUES (?, 'hq', NULL, ?, 'Synthetic Stage A brief', 'Synthetic skill for hosted Stage A.', '["Draft a short synthetic brief."]', '[]', 'brief', 'published', 1, (SELECT id FROM users WHERE email = ?))`,
      args: [uid, slug, sponsor] },
    { sql: `INSERT INTO agent_skill_versions (skill_id, version, skill_md, name, purpose, steps_json, allowed_tools_json, output_kind, taxonomy_json, roles_json, published_by)
       VALUES ((SELECT id FROM agent_skills WHERE uid = ?), 1, ?, 'Synthetic Stage A brief', 'Synthetic skill for hosted Stage A.', '["Draft a short synthetic brief."]', '[]', 'brief', '[]', '["ceo"]', (SELECT id FROM users WHERE email = ?))`,
      args: [uid, md, sponsor] },
    { sql: `INSERT INTO agent_skill_links (agent_id, skill_id, version, linked_by)
       VALUES ((SELECT id FROM team_agents WHERE uid = ?), (SELECT id FROM agent_skills WHERE uid = ?), 1, (SELECT id FROM users WHERE email = ?))`,
      args: [syntheticUid(run, 't0-a0'), uid, sponsor] },
  ];
}

/** What one skill run must show (#4555): the runtime it asked for, the pinned version, and one usage row. */
export function skillRunVerdict({ event, usage, want }) {
  if (!event || !Array.isArray(usage)) return { ok: false, reason: 'the run event or its usage row could not be read' };
  const rt = event.skill_runtime ?? null;
  const problems = [];
  if (usage.length !== 1) problems.push(`${usage.length} usage rows for one run`);
  if (usage[0] && Number(usage[0].skill_version) !== 1) problems.push(`ran skill version ${usage[0]?.skill_version}, not the pinned 1`);
  if (want === 'legacy' && rt) problems.push(`asked for legacy, the event names ${JSON.stringify(rt)}`);
  if (want === 'cloudflare_sdk' && !rt) problems.push('asked for the SDK, the event names no runtime');
  return { ok: !problems.length, reason: problems.join('; ') || null, runtime: rt?.runtime ?? 'legacy', fallback: rt?.fallback ?? null };
}

/** The fixtures' ids for tenant 0, agent 0: the sponsor, the agent and its first task. */
export function fixtureIds(run) {
  stageANames(run);
  return { sponsorEmail: syntheticEmail(run, 't0'), agentUid: syntheticUid(run, 't0-a0'), taskUid: syntheticUid(run, 't0-a0-k0'), skillUid: syntheticUid(run, 'skill') };
}

/**
 * The reconciliation reads, after the paths ran: the local harness's own
 * ledger (`test/_agent_lifecycle_fixture.ts`, `ledger()`), so a hosted verdict
 * and a local one are computed the same way. Counts and states only; no text.
 */
export const RECONCILE = Object.freeze({
  holds: 'SELECT idempotency_key, status, operation, included_microusd + topup_microusd AS held, COALESCE(actual_included_microusd, 0) + COALESCE(actual_topup_microusd, 0) AS actual FROM ai_budget_reservations',
  usage: 'SELECT id, agent_id, model, charged_microusd FROM ai_usage_logs WHERE agent_id IS NOT NULL',
  proposals: 'SELECT uid, run_key, status, usage_log_id FROM ai_rail_proposals WHERE agent_id IS NOT NULL',
  runs: 'SELECT uid, status, step FROM agent_task_runs',
});

/**
 * The verdict from the reconciliation rows: no pending hold, at most one
 * proposal and one settled hold per key, settled equals charged, no run left
 * live. A read that failed is a failure, never a pass.
 */
export function reconcile({ holds, usage, proposals, runs }) {
  if (![holds, usage, proposals, runs].every(Array.isArray)) return { ok: false, reason: 'a reconciliation read failed', counts: null };
  const problems = [];
  const pending = holds.filter((h) => h.status === 'pending' || h.status === 'review').length;
  if (pending) problems.push(`${pending} hold(s) still pending`);
  const dupOf = (xs, key) => { const m = new Map(); for (const x of xs) if (x[key] != null) m.set(x[key], (m.get(x[key]) || 0) + 1); return [...m.values()].filter((v) => v > 1).length; };
  const dupProposals = dupOf(proposals, 'run_key');
  if (dupProposals) problems.push(`${dupProposals} run key(s) with more than one proposal`);
  const dupSettled = dupOf(holds.filter((h) => h.status === 'settled'), 'idempotency_key');
  if (dupSettled) problems.push(`${dupSettled} hold key(s) settled more than once`);
  const settled = holds.filter((h) => h.status === 'settled').reduce((s, h) => s + Number(h.actual || 0), 0);
  const charged = usage.reduce((s, u) => s + Number(u.charged_microusd || 0), 0);
  if (settled !== charged) problems.push(`settled ${settled} is not charged ${charged}`);
  const live = runs.filter((r) => ['admitted', 'running'].includes(r.status)).length;
  if (live) problems.push(`${live} run(s) still live`);
  if (!proposals.length) problems.push('no proposal was made');
  return {
    ok: !problems.length, reason: problems.join('; ') || null,
    counts: {
      holds: holds.length, settled_holds: holds.filter((h) => h.status === 'settled').length, usage_rows: usage.length,
      proposals: proposals.length, runs: runs.length, charged_microusd: charged, settled_microusd: settled,
    },
  };
}

/** D10414: where the spend figure comes from. One source: the job holds no credential that reads spend from outside the run. */
export const SPEND_SOURCE = "the run's own D1 (ai_usage_logs, ai_budget_reservations), read with wrangler d1 execute";

/** The spend reads: every usage row and every hold in the run's database. `stub` is 1 when the row's proposal carries the stub's answer. */
export const SPEND_READS = Object.freeze({
  usage: `SELECT u.id, u.guard_for, u.prompt_tokens, u.completion_tokens, u.est_cost_usd, COALESCE(u.charged_microusd, 0) AS charged_microusd, u.reservation_uid,
    EXISTS (SELECT 1 FROM ai_rail_proposals p WHERE p.usage_log_id = u.id AND p.payload_json LIKE '%synthetic inference stub%') AS stub FROM ai_usage_logs u`,
  holds: 'SELECT uid, status, COALESCE(actual_included_microusd, 0) + COALESCE(actual_topup_microusd, 0) AS actual FROM ai_budget_reservations',
});

/**
 * The spend verdict (owner decision on #10414, rule A): REAL spend must be 0, and the synthetic amount the
 * router charges for the stub's fixed usage is reported beside it. A row is the stub's when its proposal
 * carries the stub's answer, or when it is a guard check of such a row that used no tokens and cost
 * nothing (the stub's guard). Every other usage row is real, and fails the run even at no cost, as does
 * a hold settled for no stub row or one still open. A reading that is missing, empty or not a number
 * is unreadable, never zero.
 */
export function spendVerdict(reads) {
  const { usage, holds } = reads ?? {};
  const base = { model_spend_microusd: null, synthetic_charge_microusd: null, source: SPEND_SOURCE, sources_read: 1 };
  const nums = (row, keys) => keys.every((k) => row?.[k] !== null && row?.[k] !== undefined && row[k] !== '' && Number.isFinite(Number(row[k])) && Number(row[k]) >= 0);
  const readable = Array.isArray(usage) && Array.isArray(holds) && usage.length > 0
    && usage.every((u) => nums(u, ['id', 'prompt_tokens', 'completion_tokens', 'est_cost_usd', 'charged_microusd', 'stub']))
    && holds.every((h) => typeof h?.uid === 'string' && typeof h.status === 'string' && nums(h, ['actual']));
  if (!readable) return { ...base, sources_read: 0, ok: false, reason: 'the model spend could not be read' };
  const cost = (u) => Math.max(Number(u.charged_microusd), Math.ceil(Number(u.est_cost_usd) * 1e6));
  const stub = new Set(usage.filter((u) => Number(u.stub) === 1).map((u) => Number(u.id)));
  const freeGuard = (u) => u.guard_for != null && stub.has(Number(u.guard_for)) && cost(u) === 0 && Number(u.prompt_tokens) + Number(u.completion_tokens) === 0;
  const real = usage.filter((u) => !stub.has(Number(u.id)) && !freeGuard(u));
  const stubHolds = new Set(usage.filter((u) => stub.has(Number(u.id))).map((u) => u.reservation_uid));
  const realUsageHolds = new Set(real.map((u) => u.reservation_uid));
  // A hold a real usage row names is already counted by that row.
  const strayHolds = holds.filter((h) => Number(h.actual) > 0 && !stubHolds.has(h.uid) && !realUsageHolds.has(h.uid));
  const open = holds.filter((h) => ['pending', 'review'].includes(h.status)).length;
  const spend = real.reduce((n, u) => n + cost(u), 0) + strayHolds.reduce((n, h) => n + Number(h.actual), 0);
  const problems = [];
  if (spend > CEILINGS.modelSpendMicrousd) problems.push(`real model spend is ${spend} microusd, over ${CEILINGS.modelSpendMicrousd}`);
  if (real.length) problems.push(`${real.length} usage row(s) the stub did not answer`);
  if (open) problems.push(`${open} hold(s) still open, so the spend is not final`);
  return {
    ...base, model_spend_microusd: spend, synthetic_charge_microusd: usage.filter((u) => stub.has(Number(u.id))).reduce((n, u) => n + Number(u.charged_microusd), 0),
    usage_rows: usage.length, stub_rows: stub.size, ok: !problems.length, reason: problems.join('; ') || null,
  };
}

/** Every table of the run's database with its DDL: what a snapshot covers. */
export const TABLES_SQL = "SELECT name, sql FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' ORDER BY name";
const keyed = (t) => !/WITHOUT\s+ROWID\s*;?\s*$/i.test(String(t.sql)) && !/^\s*CREATE\s+VIRTUAL/i.test(String(t.sql));
/** One read per table: its rows, with the rowid where it has one (a row's identity across an update). */
export const snapshotSql = (tables) => tables.map((t) => `SELECT ${keyed(t) ? 'rowid AS "__rowid", ' : ''}* FROM "${String(t.name).replace(/"/g, '""')}"`);

const sha = (s) => createHash('sha256').update(s).digest('hex');
/**
 * What a snapshot keeps: per table, its row count, one digest, and a digest per row. No value leaves here.
 * `results[i]` is `tables[i]`'s rows. A table without a rowid is keyed by the row's own digest, so an
 * update there reads as a delete and an insert.
 */
export function snapshotOf(tables, results) {
  if (!Array.isArray(tables) || !tables.length || !Array.isArray(results) || results.length !== tables.length || !results.every(Array.isArray)) throw new Error('the tables could not all be read');
  return Object.fromEntries(tables.map((t, i) => {
    const seen = new Map();
    const rows = Object.fromEntries(results[i].map((r) => {
      const d = sha(JSON.stringify(r));
      if (keyed(t)) {
        if (r.__rowid == null) throw new Error(`${t.name}: a row came back without its rowid`);
        return [`r${r.__rowid}`, d];
      }
      seen.set(d, (seen.get(d) ?? 0) + 1);
      return [`${d}#${seen.get(d)}`, d];
    }));
    return [t.name, { count: results[i].length, digest: sha(JSON.stringify(Object.entries(rows).sort())), rows }];
  }));
}

/**
 * What the agent phase should change: one Workflow path, one manual run and three skill runs. Rows inserted
 * and updated, each `[least, most]`; nothing is deleted. Measured on the local lifecycle with these
 * seeds; `cloudflare-worker/test/stage_a_writes_10414.test.ts` re-measures it on every run.
 */
export const EXPECTED_WRITES = Object.freeze({
  // The five model runs: a usage row each, with three guard checks on the Workflow path's and two on the others'.
  ai_usage_logs: { insert: [16, 16] },
  ai_budget_reservations: { insert: [5, 5] },
  ai_credit_ledger: { insert: [15, 15] },
  ai_rail_proposals: { insert: [5, 5] },
  team_agent_events: { insert: [10, 10] },
  // The stub's synthetic charge, taken from the seeded synthetic balance.
  ai_topup_accounts: { update: [1, 1] },
  // One engine run of one task, accepted.
  agent_task_runs: { insert: [1, 1] },
  scope_tasks: { update: [1, 1] },
  scope_task_events: { insert: [3, 3] },
  agent_memory_notes: { insert: [1, 1] },
  notifications_inbox: { insert: [1, 1] },
  // The accepted task, and one action receipt for each of the five proposals (D10616).
  activity_logs: { insert: [6, 6] },
  agent_budget_usage: { insert: [1, 1] },
  agent_budget_settlements: { insert: [1, 1] },
  // The day's and the month's row; a run that crosses midnight UTC writes the next ones too.
  ai_included_spend: { insert: [2, 4] },
  // Dispatch timings, three for each delivery; a queue may deliver a message more than once.
  system_metrics: { insert: [3, 12] },
});

/**
 * The agent phase's writes: each table's rows inserted, updated and deleted between two snapshots, against
 * `expected`. Fails on a table not expected, a count outside its bounds, any delete, and a table created or
 * dropped. A row inserted and deleted again between the snapshots leaves nothing to see.
 */
export function compareWrites(before, after, expected = EXPECTED_WRITES) {
  if (!before || !after || !Object.keys(before).length || !Object.keys(after).length) return { ok: false, reason: 'the writes could not be read', rows_changed: null, tables: {} };
  const tables = {};
  const problems = [];
  let changed = 0;
  for (const name of [...new Set([...Object.keys(before), ...Object.keys(after), ...Object.keys(expected)])].sort()) {
    const a = before[name]; const b = after[name];
    if (!a !== !b) problems.push(`${name} was ${a ? 'dropped' : 'created'}`);
    const x = a?.rows ?? {}; const y = b?.rows ?? {};
    const inserted = Object.keys(y).filter((k) => !(k in x)).length;
    const deleted = Object.keys(x).filter((k) => !(k in y)).length;
    const updated = Object.keys(y).filter((k) => k in x && x[k] !== y[k]).length;
    changed += inserted + updated + deleted;
    const want = Object.hasOwn(expected, name) ? expected[name] : null;
    const within = (n, [least, most] = [0, 0]) => n >= least && n <= most;
    if (inserted || updated || deleted) tables[name] = { inserted, updated, deleted, digest_before: a?.digest ?? null, digest_after: b?.digest ?? null };
    if (deleted || !within(inserted, want?.insert) || !within(updated, want?.update)) {
      const same = (inserted || updated || deleted) && inserted === deleted ? ', row count unchanged' : '';
      problems.push(`${want ? '' : 'unexpected change: '}${name}: ${inserted} inserted, ${updated} updated, ${deleted} deleted${same}`);
    }
  }
  return { ok: !problems.length, reason: problems.join('; ') || null, rows_changed: changed, tables };
}

/**
 * The `ceilings` step's verdict from its three readings, and what the summary shows either way. `rows_changed`
 * counts rows, not D1's billed `rows_written`, which also counts index entries.
 */
export function ceilingsVerdict({ spend, writes, elapsedMs }) {
  const problems = [];
  if (!spend?.ok) problems.push(spend?.reason ?? 'the model spend could not be read');
  if (!writes?.ok) problems.push(writes?.reason ?? 'the writes could not be read');
  if (Number.isFinite(writes?.rows_changed) && writes.rows_changed > CEILINGS.d1RowsWritten) problems.push(`the agent phase changed ${writes.rows_changed} rows, over ${CEILINGS.d1RowsWritten}`);
  if (!(elapsedMs <= CEILINGS.wallClockMs)) problems.push('the wall-clock ceiling ran out');
  return { ok: !problems.length, reason: problems.join('; ') || null, measured: { spend: spend ?? null, writes: writes ?? null, elapsed_ms: elapsedMs ?? null } };
}
