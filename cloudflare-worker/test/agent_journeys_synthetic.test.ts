/**
 * #10412 (D10412): each default agent role's main workflow, end to end, on synthetic records whose right answer is
 * known; then again with a required input missing, and with the sponsor's access withdrawn. The real start route, loop,
 * readers, evidence check, `agentRun` and ledger run on the migrated schema (`_agent_journey_fixture.ts`); only the
 * model is a stub, and no assertion is about its words.
 *
 * WHAT A REFUSAL LEAVES, on main, per path:
 *   the sponsor, gone from the team, starts the task   404 before admission: no `agent_task_runs` row
 *   the sponsor goes before a sweep admits the task    admission does not look at the sponsor, so there is a row, and
 *                                                      it ends `refused` at `context`
 *   the sponsor goes after admission                   the row ends `refused` at `context`
 *   the sponsor stays only as an advisor               the row ends `refused` at `run`
 *   an input is missing, or a read has no reader       the row ends `refused` at `run`, or at `context`
 * None of them calls the model, takes a hold or writes an `ai_usage_logs` row.
 *
 * THE TABLE. A role with a read that has no reader is `blocked`, computed from `readAvailable`. When that reader lands
 * the role is `pending` until its row gets a `journey`: a reader's PR never edits this file.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs --test cloudflare-worker/test/agent_journeys_synthetic.test.ts
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { removeMigratedDatabases } from './_storage_schema.ts';
import { AGENT, MEMBER, PROJECT, SPONSOR, STRANGER } from './_agent_engine_fixture.ts';
import { STUB_ANSWER, modelCalls } from './_agent_lifecycle_fixture.ts';
import {
  RECORDS, TASK, blocksOf, dataRoomAnswer, demoteSponsor, journeyWorld, readsOf, removeSponsor, skillRoles, type Journey, type JourneyWorld,
} from './_agent_journey_fixture.ts';
import { ROLES } from '../src/services/agents/catalogue.ts';
import { READERS, readAvailable } from '../src/services/agents/reads.ts';

after(removeMigratedDatabases);

/**
 * `missing` is the input taken away and what the person reads. `record`: the source's rows are deleted, and the
 * role's library skill refuses on its evidence. `reader`: the role has no library skill that states a required input,
 * and for a plain task the only input main requires is a reader for every read in the book, so that is what goes.
 */
type Missing = { kind: 'record' | 'reader'; read: string; says: string };
/** `defect`: main cannot finish this journey, and why. The row holds what main does, and fails once it is fixed. */
type Full = { missing: Missing; defect?: { refusal: string; why: string } };
type Row = Journey & { journey?: Full };

const notReady = (input: string, why: string) => `This skill cannot run yet: ${input} (${why}). Nothing was charged.`;
const noReader = (key: string) => `The read ${key} is not available yet.`;

const TABLE: Row[] = [
  {
    role: 'ceo', task: 'Prepare the board brief', module: 'operating-systems', option: 'draft:build/this-week', skill: 'board-meeting-brief', adds: ['grow.board_metrics'],
    journey: { missing: { kind: 'record', read: 'grow.board_metrics', says: notReady('recorded KPIs for the reporting period', 'nothing is recorded') } },
  },
  { role: 'cto', task: 'Draft the roadmap', module: 'product-roadmap', option: 'draft:build/roadmap' },
  {
    role: 'cpo', task: 'Summarize the interview', module: 'customer-research', option: 'summarise:session', skill: 'customer-interview-summary', adds: ['validate.transcripts'],
    journey: { missing: { kind: 'record', read: 'validate.transcripts', says: notReady('the transcript, speakers and consent status', 'nothing is recorded') } },
  },
  { role: 'cfo', task: 'Draft the runway note', module: 'use-of-funds', option: 'draft:raise/use-of-funds-runway' },
  {
    role: 'cmo', task: 'Draft the next campaign', module: 'distribution', option: 'draft:grow/customers',
    journey: { missing: { kind: 'reader', read: 'grow.records', says: noReader('grow.records') } },
  },
  {
    role: 'sales', task: 'Review the pipeline', module: 'distribution', option: 'draft:grow/customers', skill: 'pipeline-health-diagnostics', adds: ['raise.pipeline'],
    journey: { missing: { kind: 'record', read: 'raise.pipeline', says: notReady('opportunities with stage, stage-change dates and a snapshot date', 'nothing is recorded') } },
  },
  { role: 'coo', task: 'Draft this week', module: 'operating-systems', option: 'draft:build/this-week' },
  {
    role: 'general_counsel', task: 'List the contract clauses', module: 'fundraising-readiness', option: 'draft:raise/legal', skill: 'contract-clause-extraction', document: true,
    journey: { missing: { kind: 'record', read: 'data_room.index', says: notReady('the contract text, with document and version identity', 'the selected document\'s text has not been read yet') } },
  },
  {
    role: 'people', task: 'Draft the hiring plan', module: 'team-expansion', option: 'draft:grow/talent',
    journey: { missing: { kind: 'reader', read: 'cap_table.read', says: noReader('cap_table.read') } },
  },
  {
    role: 'research_analyst', task: 'Brief the interview', module: 'research', option: 'draft:research/ask', skill: 'customer-interview-summary', adds: ['validate.transcripts'],
    journey: {
      missing: { kind: 'record', read: 'validate.transcripts', says: notReady('the transcript, speakers and consent status', 'nothing is recorded') },
      defect: {
        refusal: 'option_not_allowed',
        why: '`optionsIn` (catalogue.ts) offers the options of Research\'s sub-pages, `optionRowIn` (agentRun.ts) looks only on "Founder · Research", so every option this role may propose is refused (#10957)',
      },
    },
  },
  {
    role: 'investor_relations', task: 'Draft the investor update', module: 'investor-narrative', option: 'draft:narrative-section', skill: 'monthly-investor-update', adds: ['stripe.revenue'],
    journey: { missing: { kind: 'record', read: 'stripe.revenue', says: notReady('period-aligned revenue metrics', 'nothing is recorded') } },
  },
];

type Readers = Partial<Record<string, unknown>>;
const built = (readers: Readers) => (k: string) => typeof readers[k] === 'function';
/** The reads of a row nothing serves yet. */
const blockedOn = (r: Row, available: (k: string) => boolean = readAvailable) => readsOf(r).filter((k) => !available(k));
const stateOf = (r: Row, available?: (k: string) => boolean) => (blockedOn(r, available).length ? 'blocked' : r.journey ? 'full' : 'pending');
const inState = (s: string, available?: (k: string) => boolean) => TABLE.filter((r) => stateOf(r, available) === s).map((r) => r.role);

const answerOf = (r: Row, key: string) => (key === 'data_room.index' ? dataRoomAnswer(!!r.document) : RECORDS[key].answer);
const marksOf = (r: Row) => readsOf(r).flatMap((k) => RECORDS[k]?.marks ?? []);
/** Every read a context holds, reduced to its known answer. */
const answers = (r: Row, blocks: Record<string, any>) => Object.fromEntries(readsOf(r).map((k) => [k, blocks[k] ? RECORDS[k].read(blocks[k]) : 'not in the context']));
const known = (r: Row) => Object.fromEntries(readsOf(r).map((k) => [k, answerOf(r, k)]));

const inWorld = async (r: Row, fn: (f: JourneyWorld) => Promise<void>, readers?: typeof READERS) => {
  const f = journeyWorld(r, { readers });
  try { await fn(f); } finally { f.close(); }
};
const admitted = async (f: JourneyWorld) => {
  const s = await f.start();
  assert.equal(s.status, 202, JSON.stringify(s.body));
  return s.body.run.uid as string;
};
/** What the person is shown for a run: the last line of its timeline, through the run route. */
const shown = async (f: JourneyWorld, uid: string, who = SPONSOR) => {
  const r = await f.call(who, 'GET', `/runs/${uid}`);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body.steps.at(-1).summary as string;
};
/** No model call, hold, usage row or proposal, and none of the sources' data in any row written since `before`. */
function nothingCharged(f: JourneyWorld, r: Row, before: Set<string>) {
  assert.equal(modelCalls(f.w), 0, 'a refused run called the model');
  assert.equal(f.count('SELECT COUNT(*) AS n FROM ai_usage_logs'), 0, 'a refused run wrote a usage row');
  assert.equal(f.count('SELECT COUNT(*) AS n FROM ai_budget_reservations'), 0, 'a refused run took a hold');
  assert.equal(f.count('SELECT COUNT(*) AS n FROM ai_rail_proposals'), 0, 'a refused run proposed');
  const written = [...f.stored()].filter((row) => !before.has(row));
  const leaked = marksOf(r).filter((m) => written.some((row) => row.includes(m)) || [...f.w.kv.m.values()].some((v) => v.includes(m)));
  assert.deepEqual(leaked, [], 'a refused run stored a source\'s data');
}
/** The run ended refused for `code`, names no charge, and its task is open again. */
function ended(f: JourneyWorld, uid: string, step: string, code: string) {
  const run = f.run(uid);
  assert.deepEqual([run.status, run.step, run.refusal, run.usage_log_id, run.proposal_uid], ['refused', step, code, null, null]);
  assert.equal(f.task().status, 'open', 'the task is not open again');
}

// ── The table itself ────────────────────────────────────────────────────────

test('every default role has one row, and each row is blocked, pending or a full journey', (t) => {
  assert.deepEqual(TABLE.map((r) => r.role).sort(), ROLES.map((r) => r.key).sort());
  for (const r of TABLE) {
    const role = ROLES.find((x) => x.key === r.role)!;
    assert.ok(role.default_rules.works_in.includes(r.module) && role.default_rules.may_propose.includes(r.option), `${r.role} may not do its journey's task`);
    if (r.skill) assert.ok(skillRoles(r.skill).includes(r.role), `${r.skill} is not one of ${r.role}'s library skills`);
  }
  for (const r of TABLE.filter((x) => x.journey)) assert.deepEqual(readsOf(r).filter((k) => !RECORDS[k]), [], `${r.role} reads a source with no known answer in RECORDS`);
  for (const r of TABLE) t.diagnostic(`${r.role}: ${stateOf(r)}${blockedOn(r).length ? ` (blocked_on: ${blockedOn(r).join(', ')})` : ''}${r.journey?.defect ? ` (defect: ${r.journey.defect.why})` : ''}`);
  t.diagnostic(`journey_pending: ${inState('pending').join(', ') || 'none'}`);
});

test('journey_pending is the unblocked roles with no journey yet, whichever readers exist', () => {
  // Every reader built: a role that was only blocked is pending, and a role with a journey never is.
  const noJourney = TABLE.filter((r) => !r.journey).map((r) => r.role);
  assert.deepEqual(inState('pending', () => true), noJourney);
  assert.deepEqual(inState('blocked', () => true), []);
  // No reader built: all are blocked, so none is pending, journey or not.
  assert.deepEqual(inState('blocked', () => false), TABLE.map((r) => r.role));
  assert.deepEqual(inState('pending', () => false), []);
  // As main stands: no role is both, and none is lost.
  assert.equal(inState('blocked').length + inState('pending').length + inState('full').length, TABLE.length);
});

// ── Blocked and pending roles ───────────────────────────────────────────────

/** One row under one set of readers, by its state under them: refused for the missing read, or no longer refused for it. */
async function checkReaders(r: Row, readers: Readers) {
  const [key] = blockedOn(r, built(readers));
  await inWorld(r, async (f) => {
    const before = f.stored();
    const uid = await admitted(f);
    const out = await f.drive(uid, ['load', 'context']);
    if (!key) { assert.notEqual((out as any).refusal, 'read_unavailable', `${r.role} is still refused for a read`); return; }
    assert.deepEqual(out, { go: false, status: 'refused', refusal: 'read_unavailable' });
    ended(f, uid, 'context', 'read_unavailable');
    assert.equal(await shown(f, uid), noReader(key));
    nothingCharged(f, r, before);
  }, readers as typeof READERS);
}

for (const r of TABLE.filter((x) => stateOf(x) !== 'full')) {
  test(`${r.role} (${stateOf(r)}): ${blockedOn(r).length ? `refused while ${blockedOn(r)[0]} has no reader` : 'no longer refused for a missing reader'}`, () => checkReaders(r, READERS));
}

test('a reader landing for a blocked key moves its role on, and keeps every check above green', async () => {
  const stub = async () => ({ records: [], coverage: { returned: 0, total: 0, omitted: 0, complete: true } });
  for (const key of new Set(TABLE.flatMap((r) => blockedOn(r)))) {
    // One key at a time: a role waiting on two is still refused, for the other one.
    const readers = { ...READERS, [key]: stub };
    for (const r of TABLE.filter((x) => blockedOn(x).includes(key))) {
      assert.ok(!blockedOn(r, built(readers)).includes(key));
      await checkReaders(r, readers);
    }
  }
  const all = { ...READERS, ...Object.fromEntries(TABLE.flatMap((r) => blockedOn(r)).map((k) => [k, stub])) };
  for (const r of TABLE.filter((x) => !x.journey)) {
    assert.equal(stateOf(r, built(all)), 'pending');
    await checkReaders(r, all);
  }
});

// ── Full journeys ───────────────────────────────────────────────────────────

for (const r of TABLE.filter((x) => stateOf(x) === 'full')) {
  const { missing, defect } = r.journey!;

  test(`${r.role}, complete: reads as the sponsor and ${defect ? `is refused ${defect.refusal} (a known defect)` : 'leaves one proposal nothing has applied'}`, () => inWorld(r, async (f) => {
    const stranger = await f.start(STRANGER);
    assert.equal(stranger.status, 404, 'an outsider started the task');
    assert.equal(f.count('SELECT COUNT(*) AS n FROM agent_task_runs'), 0, 'an outsider\'s start admitted a run');
    const before = f.stored();
    const uid = await admitted(f);
    const out = await f.drive(uid);

    // The known answer, on the one context the run built.
    assert.equal(f.inputs.length, 1, 'the run did not build exactly one context');
    assert.deepEqual(answers(r, blocksOf(f.inputs[0].prompt)), known(r));
    // A room's index carries no document text, so the contract's figure is in the context only when it is selected.
    for (const m of marksOf(r).filter((x) => r.document || x !== '48,213')) assert.ok(f.inputs[0].prompt.includes(m), `"${m}" is not in the context, so its absence elsewhere proves nothing`);
    if (r.skill) assert.equal(f.inputs[0].readiness?.slug, r.skill, 'the skill\'s evidence was not checked');

    if (defect) {
      assert.deepEqual(out, { go: false, status: 'refused', refusal: defect.refusal }, `${r.role} no longer stops at its defect: remove \`defect\` from its row`);
      ended(f, uid, 'run', defect.refusal);
      nothingCharged(f, r, before);
      return;
    }
    assert.deepEqual(out, { go: true });
    const rows = f.w.db.prepare('SELECT * FROM ai_rail_proposals').all() as any[];
    assert.equal(rows.length, 1, 'not exactly one proposal');
    const [p] = rows, run = f.run(uid);
    assert.deepEqual([p.status, p.decided_at ?? null, p.user_id, p.agent_id, p.task_id, p.rail_option, p.run_key], ['proposed', null, SPONSOR, AGENT, TASK, r.option, `agent:${uid}`]);
    assert.deepEqual(JSON.parse(p.payload_json), { text: STUB_ANSWER }, 'the row does not hold the stub\'s fixed draft');
    // One model call and one charge, named by the run and by the proposal: what the refused variants must not have.
    const usage = f.w.db.prepare('SELECT id, user_id, agent_id, charged_microusd FROM ai_usage_logs WHERE guard_for IS NULL').all() as any[];
    assert.equal(modelCalls(f.w), 1);
    assert.equal(usage.length, 1);
    assert.deepEqual([usage[0].user_id, usage[0].agent_id, usage[0].charged_microusd > 0], [SPONSOR, AGENT, true]);
    assert.deepEqual([run.status, run.proposal_uid, run.usage_log_id, p.usage_log_id], ['waiting_decision', p.uid, usage[0].id, usage[0].id]);
    // Nothing applied it: the task waits, and the venture's activity has no line for it.
    assert.equal(f.task().status, 'waiting_decision');
    assert.equal(f.count("SELECT COUNT(*) AS n FROM activity_logs WHERE action = 'agent_task_done'"), 0);
    // The audited reads and the ledger name ids and counts, never a source's data.
    const written = [...f.stored()].filter((row) => !before.has(row));
    assert.deepEqual(marksOf(r).filter((m) => written.some((row) => row.includes(m))), []);
  }));

  test(`${r.role}, ${missing.read} missing: "${missing.says}"`, () => {
    const without = { ...READERS };
    if (missing.kind === 'reader') delete without[missing.read];
    return inWorld(r, async (f) => {
      if (missing.kind === 'record') RECORDS[missing.read].remove!(f.w);
      const before = f.stored();
      const uid = await admitted(f);
      const [step, code] = missing.kind === 'record' ? ['run', 'skill_not_ready'] : ['context', 'read_unavailable'];
      assert.deepEqual(await f.drive(uid), { go: false, status: 'refused', refusal: code });
      ended(f, uid, step, code);
      assert.equal(await shown(f, uid), missing.says);
      assert.equal(f.inputs.length, 0, 'the agent was run');
      nothingCharged(f, r, before);
    }, without);
  });

  test(`${r.role}, sponsor removed before admission: their own start is refused with no run; a sweep's run ends refused`, () => inWorld(r, async (f) => {
    removeSponsor(f.w);
    const before = f.stored();
    const own = await f.start();
    assert.deepEqual([own.status, own.body.error, own.body.message], [404, 'not_found', 'There is no such task.']);
    assert.equal(f.count('SELECT COUNT(*) AS n FROM agent_task_runs'), 0, 'a refused start left a run');
    nothingCharged(f, r, before);

    const swept = await f.w.runtime.admit({ kind: 'project', id: PROJECT }, { agentId: AGENT, taskId: TASK, by: null, source: 'sweep' });
    assert.ok(swept.ok, JSON.stringify(swept));
    await lostAccess(f, swept.run.uid);
    nothingCharged(f, r, before);
  }));

  test(`${r.role}, sponsor removed after admission: the run ends refused and the agent is paused`, () => inWorld(r, async (f) => {
    const start = f.stored();
    const uid = await admitted(f);
    const before = f.byHand(start, removeSponsor);
    await lostAccess(f, uid);
    nothingCharged(f, r, before);
  }));

  test(`${r.role}, sponsor kept only as an advisor: each source's own rule withholds it, and the run ends refused`, () => inWorld(r, async (f) => {
    const start = f.stored();
    const uid = await admitted(f);
    assert.equal((await f.drive(uid, ['load', 'context'])).go, true);
    const before = f.byHand(start, demoteSponsor);
    const blocks = await f.contextNow(uid);
    for (const key of f.reads) {
      const says = RECORDS[key].withheld;
      if (says) assert.deepEqual(blocks[key], { withheld: true, reason: says }, `${key} answered a sponsor who is not on the team`);
      else assert.equal(blocks[key]?.withheld, undefined, `${key} has a rule of its own now: give it a \`withheld\` sentence`);
    }
    // A skill whose required evidence is withheld stops at its check; anything else at the sponsor's right to run it.
    const evidence = missing.kind === 'record' && RECORDS[missing.read].withheld;
    const code = evidence ? 'skill_not_ready' : 'sponsor_lost_access';
    assert.deepEqual(await f.drive(uid, ['run']), { go: false, status: 'refused', refusal: code });
    ended(f, uid, 'run', code);
    assert.equal(await shown(f, uid, MEMBER), evidence
      ? missing.says.replace(/\([^)]*\)\. Nothing/, '(the sponsor may not read it). Nothing') : 'The agent was paused.');
    nothingCharged(f, r, before);
  }));
}

/** Driven to its end, the run stops at `context`: the sponsor cannot see the team, and the agent waits for a new one. */
async function lostAccess(f: JourneyWorld, uid: string) {
  assert.deepEqual(await f.drive(uid), { go: false, status: 'refused', refusal: 'sponsor_lost_access' });
  ended(f, uid, 'context', 'sponsor_lost_access');
  assert.equal(await shown(f, uid, MEMBER), 'The sponsor can no longer see this team.');
  assert.deepEqual([f.agent().status, f.agent().paused_reason], ['paused', 'sponsor_left']);
  assert.equal(f.inputs.length, 0, 'the agent was run');
}
