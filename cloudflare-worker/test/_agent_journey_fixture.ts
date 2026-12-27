/**
 * #10412 (D10412): the world an agent journey runs in. One synthetic venture and its company per case, on the real
 * migrated schema: the sponsor (the venture's founder), a teammate, and an outsider. Every value is made up.
 *
 * What is real: the start route, admission, the scope object, every loop step, the context build, the readers, the
 * skill's evidence check, `agentRun`, holds, charges and usage rows. What is not: the model, which answers one fixed
 * draft (`_agent_lifecycle_fixture.ts`, whose gateway stub reaches no network), and the Workflow and queue bindings.
 *
 * `RECORDS` holds, per read key, the rows a journey seeds and the known answer the run's context must carry for them.
 * No test here reads the clock: a record that must be recent is dated by the database, relative to its own today.
 */
import { readFileSync } from 'node:fs';
import { Hono } from 'hono';
import { SignJWT } from 'jose';
import { ADMIN, AGENT, COMPANY, MEMBER, PROJECT, SPONSOR, hex, loopDeps, type World } from './_agent_engine_fixture.ts';
import { lifecycleWorld, type LifeWorld } from './_agent_lifecycle_fixture.ts';
import { buildContext, context, load, propose, runStep, type StepOut } from '../src/agents/loop.ts';
import { runByUid } from '../src/agents/engine.ts';
import { agentRun, type AgentRunInput } from '../src/services/agents/agentRun.ts';
import { roleOf } from '../src/services/agents/catalogue.ts';
import { checkRules } from '../src/services/agents/rulebook.ts';
import { READERS, readOne } from '../src/services/agents/reads.ts';
import { loadScope } from '../src/services/agents/teams.ts';
import { readLibrarySkill } from '../src/services/agents/skillLibrarySeed.ts';
import engineRoutes, { __setEngineRouteDeps } from '../src/routes/agent_engine.ts';
import { AUTH_ERROR_STATUSES } from '../src/util/authErrors.ts';

export const TASK = 200;
export const VENTURE = 'Synthetic venture';
const FILE = '7'.repeat(32);
const SKILL_UID = 'e'.repeat(32), SESSION = 'f'.repeat(32);

/** `seed` writes the rows, `remove` takes them away again, `read` picks the answer out of what the reader gave. */
type Recorded = {
  seed: (w: World) => void;
  remove?: (w: World) => void;
  read: (data: any) => unknown;
  answer: unknown;
  /** Strings that exist only in this source's rows. A refused run may store none of them. */
  marks: string[];
  /** The sentence the reader answers a sponsor its own rule does not admit; absent, the source has no rule of its own. */
  withheld?: string;
};

const activity = (cycle: string, lines: string[]) => (w: World) => {
  for (const line of lines) {
    w.db.prepare("INSERT INTO activity_logs (project_id, user_id, action, details, entity_type) VALUES (?, ?, 'updated', ?, ?)")
      .run(PROJECT, SPONSOR, line, cycle);
  }
};
const cycle = (key: string, module: string, lines: string[], marks: string[]): Recorded => ({
  seed: activity(`${key}.${module}`, lines),
  read: (d) => ({ summaries: d.records.map((r: any) => r.summary), modules: [...new Set(d.records.map((r: any) => r.module))], total: d.coverage.total }),
  answer: { summaries: [...lines].reverse(), modules: [module], total: lines.length },
  marks,
});

export const RECORDS: Record<string, Recorded> = {
  'project.summary': {
    seed: (w) => { w.db.prepare("UPDATE projects SET stage = 'mvp', problem_statement = 'Synthetic clinics reconcile 412 invoices by hand.' WHERE id = ?").run(PROJECT); },
    read: (d) => [d.name, d.stage, d.problem_statement],
    answer: [VENTURE, 'mvp', 'Synthetic clinics reconcile 412 invoices by hand.'],
    marks: ['412 invoices'],
  },
  'company.profile': {
    seed: (w) => { w.db.prepare("UPDATE company_profiles SET stage = 'seed', description = 'Synthetic holding of permit 8841.' WHERE id = ?").run(COMPANY); },
    read: (d) => [d.company_name, d.stage, d.description],
    answer: ['Synthetic company', 'seed', 'Synthetic holding of permit 8841.'],
    marks: ['permit 8841'],
  },
  'team.roster': {
    // The agent under test and one teammate agent, which is paused: the roster says so.
    seed: (w) => {
      w.agent(61, 'planted_role', { status: 'paused' });
      w.db.prepare("UPDATE team_agents SET first_name = 'Rosterby' WHERE id = 61").run();
    },
    read: (d) => d.agents.filter((a: any) => a.first_name === 'Rosterby').map((a: any) => [a.role_key, a.status]),
    answer: [['planted_role', 'paused']],
    marks: ['Rosterby'],
  },
  'validate.records': cycle('validate', 'customer-research', ['Logged interview 9 of 12.', 'Pain tag: reconciliation-7731.'], ['interview 9 of 12', 'reconciliation-7731']),
  'build.records': cycle('build', 'product-roadmap', ['Milestone Alder slipped to week 14.'], ['Milestone Alder']),
  'grow.records': cycle('grow', 'distribution', ['Campaign Birch brought 58 trials.', 'Campaign Cedar brought 3 trials.'], ['Campaign Birch', 'Campaign Cedar']),
  'raise.records': cycle('raise', 'use-of-funds', ['Round target set to 1,250,777.'], ['1,250,777']),
  'cap_table.read': {
    seed: (w) => w.db.exec(`
      INSERT INTO cap_table_share_classes(id, project_id, name, kind, authorized_shares) VALUES (1, ${PROJECT}, 'Common', 'common', 10000000);
      INSERT INTO cap_table_issuances(project_id, kind, holder_name, class_id, shares, issued_on, source, status, origin) VALUES
        (${PROJECT}, 'founding', 'Synthetic Holder A', 1, 6100300, '2026-01-01', 'typed', 'recorded', 'owner'),
        (${PROJECT}, 'founding', 'Synthetic Holder B', 1, 1899700, '2026-01-01', 'typed', 'recorded', 'owner');`),
    read: (d) => [d.outstanding.shares, d.fully_diluted.shares],
    answer: [8_000_000, 8_000_000],
    marks: ['Synthetic Holder A', 'Synthetic Holder B', '6100300'],
    withheld: 'The sponsor may not open this cap table in full.',
  },
  'network.relationships': {
    // The teammate's two contacts, shared with the venture's team and its agents; a third has no eligible source.
    seed: (w) => {
      const c = w.db.prepare('INSERT INTO network_connections(id, user_id, name, email, company, title, source) VALUES (?, ?, ?, ?, ?, ?, ?)');
      c.run(21, MEMBER, 'Synthetic Prospect Ash', 'ash@example.invalid', 'Ash Works', 'Buyer', 'manual');
      c.run(22, MEMBER, 'Synthetic Prospect Elm', null, 'Elm Works', 'Partner', 'manual');
      c.run(23, MEMBER, 'Synthetic Prospect Fir', null, 'Fir Works', 'Buyer', 'linkedin_api');
      w.db.prepare("INSERT INTO contact_sources(owner_user_id, contact_table, contact_id, source, created_row) VALUES (?, 'network_connections', 23, 'linkedin_api', 1)").run(MEMBER);
      w.db.prepare("INSERT INTO relationship_shares(user_id, team_key, granted_at, agents_from) VALUES (?, ?, '2026-12-01', '2026-12-01')").run(MEMBER, `project:${PROJECT}`);
    },
    read: (d) => d.records.map((r: any) => [r.name, r.company, r.title]),
    answer: [['Synthetic Prospect Ash', 'Ash Works', 'Buyer'], ['Synthetic Prospect Elm', 'Elm Works', 'Partner']],
    marks: ['Synthetic Prospect Ash', 'Elm Works'],
    withheld: 'Only the venture\'s team reads the relationships shared with it.',
  },
  'data_room.index': {
    // One contract, replaced once, its current text read. The journey selects it, so the read carries its passages.
    seed: (w) => {
      w.db.prepare(`INSERT INTO data_room_files (id, uid, project_id, name, r2_key, content_type, size_bytes, updated_at)
        VALUES (70, ?, ?, 'Synthetic services agreement.pdf', 'data-room/synthetic/70', 'application/pdf', 10, '2026-11-01 09:00:00')`).run(FILE, PROJECT);
      w.db.prepare("INSERT INTO data_room_search_state (file_id, project_id, status, passages, indexed_at) VALUES (70, ?, 'indexed', 2, '2026-11-01 10:00:00')").run(PROJECT);
      ['Services agreement (invented).', '9.1 Liability is capped at 48,213 (invented).'].forEach((text, seq) => w.db
        .prepare('INSERT INTO data_room_passages (project_id, file_id, seq, text, vector_id) VALUES (?, 70, ?, ?, ?)').run(PROJECT, seq, text, `drf:70:${seq}`));
    },
    remove: (w) => w.db.exec('DELETE FROM data_room_passages; DELETE FROM data_room_search_state;'),
    // An index when the run selects no document; the document's own text when it does.
    read: (d) => (d.document ? d.document.passages.map((p: any) => p.text) : d.files.map((f: any) => [f.name, f.text])),
    answer: null, // per journey: `dataRoomAnswer`
    marks: ['48,213', 'Synthetic services agreement'],
    withheld: 'Only the venture\'s founder and co-founders read its data room.',
  },
  // ── Reads a scope adds to the role's book, because the role's library skill needs them ──
  'grow.board_metrics': {
    seed: (w) => w.db.exec(`
      INSERT INTO custom_kpis(id, uid, project_id, label, unit, currency) VALUES (11, 'customers', ${PROJECT}, 'Synthetic paying customers', 'count', NULL);
      INSERT INTO custom_kpi_values(uid, kpi_id, as_of, value, value_cents) VALUES
        ('kpi-now', 11, date('now', '-10 days'), 37, NULL), ('kpi-before', 11, date('now', '-40 days'), 29, NULL);`),
    remove: (w) => w.db.exec('DELETE FROM custom_kpi_values'),
    read: (d) => d.records.map((r: any) => [r.label, r.value]),
    answer: [['Synthetic paying customers', 37], ['Synthetic paying customers', 29]],
    marks: ['Synthetic paying customers'],
    withheld: 'Only the venture’s team reads its recorded board metrics.',
  },
  'validate.transcripts': {
    seed: (w) => {
      w.db.exec(`
        INSERT INTO discovery_interviews(id, project_id, interviewee_name) VALUES (1, ${PROJECT}, 'Synthetic Interviewee');
        INSERT INTO interview_sessions(id, uid, interview_id, project_id, created_by_user_id, channel, consent_status, consent_method, consent_at, started_at)
          VALUES (1, 's1', 1, ${PROJECT}, ${SPONSOR}, 'video', 'given', 'verbal', datetime('now', '-10 days'), datetime('now', '-10 days'));`);
      const seg = w.db.prepare("INSERT INTO interview_transcript_segments(session_id, source, start_ms, end_ms, speaker_label, text) VALUES (1, 'final', ?, ?, ?, ?)");
      seg.run(0, 900, 'Interviewer', 'What slows you down?');
      seg.run(900, 1800, 'Interviewee', 'Matching 26 supplier statements each Friday.');
    },
    remove: (w) => w.db.exec('DELETE FROM interview_transcript_segments; DELETE FROM interview_sessions'),
    read: (d) => d.records.flatMap((r: any) => r.segments.map((s: any) => [s.speaker, s.text])),
    answer: [['Interviewer', 'What slows you down?'], ['Interviewee', 'Matching 26 supplier statements each Friday.']],
    marks: ['26 supplier statements'],
    withheld: 'Only the venture\'s own team reads its interview transcripts.',
  },
  'raise.pipeline': {
    seed: (w) => w.db.exec(`INSERT INTO raise_prospects(uid, project_id, name, firm, stage, amount, currency) VALUES
      ('p1', ${PROJECT}, 'Synthetic Investor', 'Synthetic Fund Oak', 'committed', 150000, 'USD')`),
    remove: (w) => w.db.exec('DELETE FROM raise_prospects'),
    read: (d) => d.records.map((r: any) => [r.firm, r.stage, r.amount, r.currency]),
    answer: [['Synthetic Fund Oak', 'committed', 15_000_000, 'USD']],
    marks: ['Synthetic Fund Oak'],
    withheld: 'Only the venture\'s own team reads its raise pipeline.',
  },
  'stripe.revenue': {
    // Two entries of one month and none of another currency: the month's total is the known answer.
    seed: (w) => w.db.exec(`INSERT INTO revenue_entries(uid, project_id, customer, amount_cents, currency, revenue_type, received_on, source) VALUES
      ('r1', ${PROJECT}, 'Synthetic customer', 120050, 'usd', 'recurring', date('now', '-10 days'), 'csv'), ('r2', ${PROJECT}, 'Synthetic customer', 79950, 'usd', 'recurring', date('now', '-10 days'), 'csv')`),
    remove: (w) => w.db.exec('DELETE FROM revenue_entries'),
    read: (d) => d.by_month.map((m: any) => [m.amount, m.entries, m.currency]),
    answer: [[200_000, 2, 'USD']],
    marks: ['120050', '79950'],
  },
};

/** What the data room must answer: the selected contract's own text, or the room's index when none is selected. */
export const dataRoomAnswer = (selected: boolean): unknown => (selected
  ? ['Services agreement (invented).', '9.1 Liability is capped at 48,213 (invented).'] : [['Synthetic services agreement.pdf', 'read']]);

export type Journey = {
  role: string; task: string; module: string; option: string;
  /** The library skill the task runs as a session, and the reads the scope adds to the role's book for it. */
  skill?: string; adds?: string[]; document?: boolean;
};

const library = (slug: string) => readLibrarySkill(readFileSync(new URL(`../src/services/agents/skills/${slug}.md`, import.meta.url), 'utf8')) as
  { steps: string[]; tools: string[]; roles: string[] };
export const skillRoles = (slug: string) => library(slug).roles;

export const readsOf = (j: { role: string; adds?: string[] }) => [...roleOf(j.role)!.default_rules.reads, ...(j.adds ?? [])];

const quiet = async <T>(fn: () => Promise<T>): Promise<T> => {
  const saved = [console.warn, console.error, console.info];
  console.warn = console.error = console.info = () => {};
  try { return await fn(); } finally { [console.warn, console.error, console.info] = saved; }
};

/** A venture with this journey's agent, task and records. `readers` stands in for the registered ones. */
export function journeyWorld(j: Journey, o: { readers?: typeof READERS } = {}) {
  const w: LifeWorld = lifecycleWorld();
  w.db.prepare('UPDATE projects SET name = ?, description = NULL WHERE id = ?').run(VENTURE, PROJECT);
  w.db.prepare("UPDATE company_profiles SET company_name = 'Synthetic company' WHERE id = ?").run(COMPANY);
  w.db.prepare("INSERT INTO project_members(project_id, user_id, role, status) VALUES (?, ?, 'cofounder', 'accepted')").run(PROJECT, MEMBER);
  const reads = readsOf(j);
  w.agent(AGENT, j.role);
  w.task(TASK, AGENT, { title: j.task });
  w.db.prepare('UPDATE scope_tasks SET module = ?, option = ? WHERE id = ?').run(j.module, j.option, TASK);
  if (j.adds?.length) {
    // The scope's own version of the book, through the validator an editor's save passes.
    const checked = checkRules({ ...roleOf(j.role)!.default_rules, reads });
    if (!checked.ok) throw new Error(checked.message);
    w.db.prepare(`INSERT INTO team_rulebooks (uid, scope_kind, project_id, role_key, version, rules_json, created_by)
      VALUES ('journey-book', 'project', ?, ?, 1, ?, ?)`).run(PROJECT, j.role, JSON.stringify(checked.rules), SPONSOR);
  }
  if (j.skill) {
    const { steps, tools, roles } = library(j.skill);
    w.db.prepare(`INSERT INTO agent_skills (id, uid, scope, slug, name, purpose, steps_json, allowed_tools_json, output_kind, status, current_version, created_by)
      VALUES (1, ?, 'hq', ?, ?, 'Library skill.', ?, ?, 'brief', 'published', 1, ?)`).run(SKILL_UID, j.skill, j.skill, JSON.stringify(steps), JSON.stringify(tools), ADMIN);
    w.db.prepare(`INSERT INTO agent_skill_versions (skill_id, version, skill_md, name, purpose, steps_json, allowed_tools_json, output_kind, taxonomy_json, roles_json, published_by)
      VALUES (1, 1, 'md', ?, 'Library skill.', ?, ?, 'brief', '[]', ?, ?)`).run(j.skill, JSON.stringify(steps), JSON.stringify(tools), JSON.stringify(roles), ADMIN);
    w.db.prepare('INSERT INTO agent_skill_links (agent_id, skill_id, version, linked_by) VALUES (?, 1, 1, ?)').run(AGENT, SPONSOR);
    w.db.prepare('UPDATE team_agents SET tool_grants_json = ? WHERE id = ?').run(JSON.stringify(tools.map((tool) => ({ integration_uid: 'a'.repeat(32), tool }))), AGENT);
    w.db.prepare(`INSERT INTO agent_duties (uid, agent_id, kind, title, cadence, hour_utc, minute_utc, zone, run_at, skill_id, skill_version, target_kind, target_id, next_due_at, status, created_by)
      VALUES (?, ?, 'session', ?, 'once', 9, 0, 'UTC', '2026-12-01 09:00:00', 1, 1, ?, ?, '2026-12-01 09:00:00', 'done', ?)`)
      .run(SESSION, AGENT, j.task, j.document ? 'document' : null, j.document ? FILE : null, SPONSOR);
    w.db.prepare("UPDATE scope_tasks SET source_kind = 'duty', source_ref = ? WHERE id = ?").run(SESSION, TASK);
  }
  for (const key of reads) RECORDS[key]?.seed(w);

  const inputs: AgentRunInput[] = [];
  const deps = loopDeps(w, (env, input) => { inputs.push(input); return agentRun(env, input); }, o.readers ?? READERS);

  __setEngineRouteDeps({ runtime: async () => w.runtime });
  const app = new Hono();
  app.onError((e: any, c) => c.json({ detail: String(e?.message) }, (AUTH_ERROR_STATUSES[e?.message] ?? 500) as any));
  app.route('/api/teams', engineRoutes);
  /** A request as `who`, through the engine's own routes and auth. */
  const call = async (who: number, method: string, path: string) => {
    const jwt = await new SignJWT({ user_id: who }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h')
      .sign(new TextEncoder().encode(w.env.JWT_SECRET));
    const r = await quiet(async () => app.request(`/api/teams${path}`, { method, headers: { Authorization: `Bearer ${jwt}` } }, w.env));
    return { status: r.status, body: await r.json() as any };
  };
  const start = (who = SPONSOR) => call(who, 'POST', `/tasks/${hex(TASK, 'c')}/start`);

  const STEPS = { load, context, run: runStep, propose };
  /** The loop's steps in order until one refuses. */
  const drive = (uid: string, steps: Array<keyof typeof STEPS> = ['load', 'context', 'run', 'propose']) =>
    quiet(async () => {
      let out: StepOut = { go: true };
      for (const name of steps) {
        out = await STEPS[name](deps, uid);
        if (!out.go) break;
      }
      return out;
    });

  const task = () => w.db.prepare('SELECT * FROM scope_tasks WHERE id = ?').get(TASK) as any;
  const agent = () => w.db.prepare('SELECT * FROM team_agents WHERE id = ?').get(AGENT) as any;
  /** The context a run would be given now, built by the loop's own builder, as `{ read key: what its reader answered }`. */
  const contextNow = async (uid: string) => {
    const b = await buildContext(deps, { run: (await runByUid(w.env, uid))!, agent: agent(), task: task() });
    if (!b.ok) throw new Error(b.refusal);
    return blocksOf(b.prompt);
  };
  /** What each source's own rule answers the sponsor now, asked directly: since D10503 the loop refuses before any reader runs. */
  const sourcesNow = async () => {
    const scope = (await loadScope(w.env, 'project', String(PROJECT)))!;
    const document = j.document ? `data_room_file:${FILE}` : null;
    const out: Record<string, any> = {};
    for (const key of reads) out[key] = (await readOne(w.env, key, { scope, agent: agent(), projectId: PROJECT, document }, o.readers ?? READERS)).data;
    return out;
  };

  // Every stored row, so a case can ask what a run wrote anywhere.
  const tables = (w.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all() as any[]).map((t) => t.name as string);
  const stored = () => new Set(tables.flatMap((t) => w.db.prepare(`SELECT * FROM "${t}"`).all().map((r) => `${t} ${JSON.stringify(r)}`)));
  /** `before` with the rows the test itself writes by hand in `act`, so what is left over is what the run wrote. */
  const byHand = (before: Set<string>, act: (w: World) => void) => {
    const was = stored();
    act(w);
    return new Set([...before, ...[...stored()].filter((row) => !was.has(row))]);
  };
  const count = (sql: string) => Number((w.db.prepare(sql).get() as any).n);

  return {
    w, reads, inputs, start, call, drive, contextNow, sourcesNow, stored, byHand, count,
    run: (uid: string) => w.db.prepare('SELECT * FROM agent_task_runs WHERE uid = ?').get(uid) as any,
    task, agent,
    close: () => { __setEngineRouteDeps(null); w.close(); },
  };
}
export type JourneyWorld = ReturnType<typeof journeyWorld>;

/** The read blocks of a prompt, each parsed back to what its reader answered. */
export function blocksOf(prompt: string): Record<string, any> {
  const out: Record<string, any> = {};
  for (const [, key, json] of prompt.matchAll(/<agent_data source="read:([a-z_.]+)" trust="data">(.*?)<\/agent_data>/g)) out[key] = JSON.parse(json).data;
  return out;
}

/** The sponsor leaves the venture: it passes to the teammate, and the sponsor holds no seat on it. */
export const removeSponsor = (w: World) => { w.db.prepare('UPDATE projects SET founder_id = 101 WHERE id = ?').run(PROJECT); };
/** The same, but the sponsor stays as an advisor: they still see the venture, and no source that is its team's own. */
export const demoteSponsor = (w: World) => {
  removeSponsor(w);
  w.db.prepare("INSERT INTO project_members(project_id, user_id, role, status) VALUES (?, ?, 'advisor', 'accepted')").run(PROJECT, SPONSOR);
};
