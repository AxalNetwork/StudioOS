/**
 * #4535 part 6: `validateWorkflow` checks a node's skill input contract against `FIRST_TEN` (skillInputs.ts).
 *   · a required need nothing covers is refused `input_contract_unmet`; an optional one is a limit, never a refusal;
 *   · a granted read covers a need (the owner's answer A), and so does a workflow input of the same evidence kind;
 *   · a node whose skill has no matrix, or whose skill was refused, is named in `not_checked`, and only those are.
 * Definitions, uids and agents are made up; the matrix is the real one.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/skill_workflow_inputs_4535.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  STARTUP_ASSESSMENT_SKILLS, checkShape, planRun, startupAssessment, validateWorkflow,
  type StartupNode, type ValidationContext, type WorkflowDefinition,
} from '../src/services/agents/skillWorkflow.ts';
import { FIRST_TEN } from '../src/services/agents/skillInputs.ts';

const hex = (c: string) => c.repeat(32);
const COMPANY = 41;
const SKILL = hex('1'), SPARE = hex('2');
const N = 'only_node';

type Ref = { slug: string; tools: string[] };
/** A one-node workflow on `main`, with `spare` as its fallback when given; both skills granted all they list. */
function world(main: Ref, o: { nodeTools?: string[]; spare?: Ref; edit?: (d: any) => void } = {}): [WorkflowDefinition, ValidationContext] {
  const fact = (uid: string, r: Ref) => ({
    uid, slug: r.slug, scope: 'hq' as const, company_id: null, status: 'published' as const, readable: true,
    versions: [{ version: 1, published: true, suspended: false, roles: ['cfo'], tools: r.tools, output_kind: 'brief' as const, content_hash: null, qualified: true }],
  });
  const exact = { pin: 'exact', version: 1 };
  const d: any = {
    schema: 1, uid: hex('a'), slug: 'made-up', name: 'Made up', purpose: 'A made-up purpose.', owner: { scope: 'company', company_id: COMPANY },
    provenance: { origin: 'company_authored', source_uid: null, note: null }, version: 1, lifecycle: 'draft', input_schema: [],
    output: { approval: 'required', notice: 'A proposal.', sections: [{ key: 's', title: 'S', required: false, sources: [{ node: N, field: 'summary' }] }] },
    nodes: [{
      key: N, title: 'Only', skill_uid: SKILL, version: exact, role_key: 'cfo', tools: o.nodeTools ?? main.tools, depends_on: [], inputs: [], mapping: {},
      outputs: [{ name: 'summary', type: 'text', required: true }], timeout_ms: 1000, max_retries: 0, approval: 'none', consequential: false,
      failure: o.spare ? { on_failure: 'fallback', then: 'stop', fallback: { skill_uid: SPARE, version: exact, role_key: 'cfo', tools: o.spare.tools } } : { on_failure: 'stop' },
      budget: { max_cost_cents: 10, max_output_bytes: 1024 },
    }],
    budget: { max_total_cost_cents: 100, max_run_ms: 10_000, max_concurrency: 1, max_fan_out: 1, max_total_attempts: 4, max_input_bytes: 1024, max_artifact_bytes: 1024, approval_expiry_hours: 1 },
  };
  o.edit?.(d);
  return [d, {
    scope: { company_id: COMPANY, project_id: null },
    skills: { [SKILL]: fact(SKILL, main), ...(o.spare ? { [SPARE]: fact(SPARE, o.spare) } : {}) },
    agents: { cfo: { uid: 'agent-cfo', role_key: 'cfo', company_id: COMPANY, status: 'active', grants: [...main.tools, ...(o.spare?.tools ?? [])], pins: {}, model: null } },
  }];
}
const run = (...a: Parameters<typeof world>) => validateWorkflow(...world(...a));
const refusals = (r: ReturnType<typeof validateWorkflow>) => (r.ok ? [] : r.refusals);
const needOf = (slug: string, read: string) => {
  const n = FIRST_TEN.find((s) => s.slug === slug)!.needs.find((x) => x.read === read)!;
  return { need: n.field, read: n.read, expects: n.expects };
};
const RUNWAY = 'cash-runway-snapshot', POLICY = 'contract-risk-issue-spotting';
const unmet = (slug: string, read: string, path = 'nodes[0]') => ({ code: 'input_contract_unmet', path, node: N, detail: needOf(slug, read) });
const notChecked = (path: string, node = N) => ({ node, path, not_checked: 'skill_input_contract' });

test('a required need no granted read covers is refused, naming the node, need, read and expected evidence', () => {
  const r = run({ slug: RUNWAY, tools: ['mercury.read'] });
  assert.deepEqual(refusals(r), [unmet(RUNWAY, 'grow.burn')]);
  assert.deepEqual(r.not_checked, [], 'the node was checked');
  // The node's own tools count, not all its skill lists.
  assert.deepEqual(refusals(run({ slug: RUNWAY, tools: ['mercury.read', 'grow.read'] }, { nodeTools: ['mercury.read'] })), [unmet(RUNWAY, 'grow.burn')]);
  // A tool of the source that is not a read of its records covers nothing.
  assert.deepEqual(refusals(run({ slug: RUNWAY, tools: ['mercury.read', 'grow.export'] })), [unmet(RUNWAY, 'grow.burn')]);
});

test('a granted read covers a need: the source\'s read tool, or the read key itself', () => {
  for (const tools of [['mercury.read', 'grow.read'], ['mercury.balances', 'grow.burn']]) {
    const r = run({ slug: RUNWAY, tools });
    assert.ok(r.ok, JSON.stringify(refusals(r)));
    assert.deepEqual([r.not_checked, r.limits], [[], []]);
  }
});

test('an uncovered optional need is a limit, never a refusal, and a refused reply still carries it', () => {
  const lacking = [{ node: N, path: 'nodes[0]', ...needOf(POLICY, 'company.profile') }];
  const r = run({ slug: POLICY, tools: ['data_room.read'] }, { edit: policyInput });
  assert.ok(r.ok, JSON.stringify(refusals(r)));
  assert.deepEqual(r.limits, lacking);
  const bad = run({ slug: POLICY, tools: ['data_room.read'] });
  assert.deepEqual(refusals(bad), [unmet(POLICY, 'manual:review_policy')]);
  assert.deepEqual(bad.limits, lacking);
});

/** The review policy as a workflow input, mapped to a node input that names the need it stands in for. */
function policyInput(d: any) {
  d.input_schema = [{ name: 'policy', type: 'text', required: true, evidence: 'manual_evidence' }];
  d.nodes[0].inputs = [{ name: 'review_policy', type: 'text', required: true, supplies: 'manual:review_policy' }];
  d.nodes[0].mapping = { review_policy: { from: 'input', field: 'policy' } };
}

test('a mapped workflow input covers a need only when it names it, is mapped, required and of the same evidence kind', () => {
  const tools = ['data_room.read', 'company.read'];
  assert.ok(run({ slug: POLICY, tools }, { edit: policyInput }).ok);
  const breaks: Record<string, (d: any) => void> = {
    'another evidence kind': (d) => { d.input_schema[0].evidence = 'typed_record'; },
    'no evidence kind': (d) => { delete d.input_schema[0].evidence; },
    'names no need': (d) => { delete d.nodes[0].inputs[0].supplies; },
    'names another need': (d) => { d.nodes[0].inputs[0].supplies = 'company.profile'; },
    'not mapped': (d) => { d.nodes[0].inputs[0].required = false; d.nodes[0].mapping = {}; },
    'an optional workflow input': (d) => { d.nodes[0].inputs[0].required = false; d.input_schema[0].required = false; },
  };
  for (const [why, fn] of Object.entries(breaks)) {
    const r = run({ slug: POLICY, tools }, { edit: (d) => { policyInput(d); fn(d); } });
    assert.deepEqual(refusals(r), [unmet(POLICY, 'manual:review_policy')], why);
  }
  const typed = run({ slug: POLICY, tools }, { edit: (d) => { policyInput(d); d.input_schema[0].type = 'text_list'; } });
  assert.deepEqual(refusals(typed).map((x) => x.code), ['input_contract_unmet', 'mapping_type_mismatch']);
  // An optional need is covered by an optional input.
  const optional = run({ slug: POLICY, tools: ['data_room.read'] }, { edit: (d) => {
    policyInput(d);
    d.input_schema.push({ name: 'profile', type: 'text', required: false, evidence: 'company_profile' });
    d.nodes[0].inputs.push({ name: 'profile', type: 'text', required: false, supplies: 'company.profile' });
    d.nodes[0].mapping.profile = { from: 'input', field: 'profile' };
  } });
  assert.ok(optional.ok, JSON.stringify(refusals(optional)));
  assert.deepEqual(optional.limits, []);
});

test('one input of a kind does not cover another need of the same kind', () => {
  const r = run({ slug: RUNWAY, tools: [] }, { edit: (d) => {
    d.input_schema = [{ name: 'balances', type: 'text', required: true, evidence: 'typed_record' }];
    d.nodes[0].inputs = [{ name: 'balances', type: 'text', required: true, supplies: 'mercury.balances' }];
    d.nodes[0].mapping = { balances: { from: 'input', field: 'balances' } };
  } });
  assert.deepEqual(refusals(r), [unmet(RUNWAY, 'grow.burn')]);
});

test('evidence and supplies have one place each and a closed set of values', () => {
  const shape = (fn: (d: any) => void) => checkShape(world({ slug: POLICY, tools: [] }, { edit: (d) => { policyInput(d); fn(d); } })[0]).map((x) => [x.code, x.path]);
  assert.deepEqual(shape(() => {}), []);
  assert.deepEqual(shape((d) => { d.input_schema[0].evidence = 'hearsay'; }), [['definition_invalid', '$.input_schema[0].evidence']]);
  assert.deepEqual(shape((d) => { d.nodes[0].inputs[0].supplies = 'the policy'; }), [['definition_invalid', 'nodes[0].inputs[0].supplies']]);
  assert.deepEqual(shape((d) => { d.input_schema[0].supplies = 'company.profile'; }), [['definition_invalid', '$.input_schema[0].supplies']]);
  assert.deepEqual(shape((d) => { d.nodes[0].inputs[0].evidence = 'typed_record'; }), [['definition_invalid', 'nodes[0].inputs[0].evidence']]);
  assert.deepEqual(shape((d) => { d.nodes[0].outputs[0].evidence = 'typed_record'; }), [['definition_invalid', 'nodes[0].outputs[0].evidence']]);
});

test('a skill outside FIRST_TEN, a refused skill and a definition without its shape are named as not checked', () => {
  const outside = run({ slug: 'made-up-skill', tools: [] });
  assert.ok(outside.ok);
  assert.deepEqual(outside.not_checked, [notChecked('nodes[0]')]);
  const [d, c] = world({ slug: RUNWAY, tools: ['mercury.read'] });
  const gone = validateWorkflow(d, { ...c, skills: {} });
  assert.deepEqual(refusals(gone).map((x) => x.code), ['skill_not_found']);
  assert.deepEqual(gone.not_checked, [notChecked('nodes[0]')]);
  const shapeless = run({ slug: RUNWAY, tools: [] }, { spare: { slug: RUNWAY, tools: [] }, edit: (x) => { x.when = 'always'; x.nodes.push({ key: 'NOT A KEY' }); } });
  assert.ok(!shapeless.ok);
  assert.deepEqual(shapeless.not_checked, [notChecked('nodes[0]'), notChecked('nodes[0].failure.fallback'), notChecked('nodes[1]', '#1')]);
  for (const odd of [null, 'x', {}]) assert.deepEqual(validateWorkflow(odd, c).not_checked, []);
});

test('a fallback skill is checked against its own matrix with its own tools', () => {
  const tools = ['mercury.read', 'grow.read'];
  const bad = run({ slug: RUNWAY, tools }, { spare: { slug: RUNWAY, tools: ['grow.read'] } });
  assert.deepEqual(refusals(bad), [unmet(RUNWAY, 'mercury.balances', 'nodes[0].failure.fallback')]);
  const outside = run({ slug: RUNWAY, tools }, { spare: { slug: 'made-up-skill', tools: ['grow.read'] } });
  assert.ok(outside.ok);
  assert.deepEqual(outside.not_checked, [notChecked('nodes[0].failure.fallback')]);
});

test('Startup Assessment: only legal-due-diligence-coordination is checked; the other three are named', () => {
  const nodes = Object.keys(STARTUP_ASSESSMENT_SKILLS) as StartupNode[];
  const uids = Object.fromEntries(nodes.map((n, i) => [n, hex(String(i + 1))])) as Record<StartupNode, string>;
  const ctx: ValidationContext = {
    scope: { company_id: COMPANY, project_id: null },
    skills: Object.fromEntries(nodes.map((n) => {
      const s = STARTUP_ASSESSMENT_SKILLS[n];
      return [uids[n], { uid: uids[n], slug: s.slug, scope: 'hq', company_id: null, status: 'published', readable: true,
        versions: [{ version: 1, published: true, suspended: false, roles: [s.role_key], tools: [...s.tools], output_kind: 'brief', content_hash: null, qualified: true }] }];
    })),
    agents: Object.fromEntries(nodes.map((n) => {
      const s = STARTUP_ASSESSMENT_SKILLS[n];
      return [s.role_key, { uid: `agent-${n}`, role_key: s.role_key, company_id: COMPANY, status: 'active', grants: [...s.tools], pins: {}, model: null }];
    })),
  };
  const def = startupAssessment(uids, { uid: hex('a') });
  const r = validateWorkflow(def, ctx);
  assert.ok(r.ok, JSON.stringify(refusals(r)));
  assert.deepEqual(r.not_checked, [notChecked('nodes[0]', 'market_research'), notChecked('nodes[1]', 'financial_analysis'), notChecked('nodes[2]', 'product_assessment')]);
  assert.deepEqual(r.limits, []);
  const noRaise = structuredClone(def);
  noRaise.nodes[3].tools = ['data_room.read'];
  const bad = validateWorkflow(noRaise, ctx);
  const legal = 'legal-due-diligence-coordination';
  assert.deepEqual(refusals(bad), [{ code: 'input_contract_unmet', path: 'nodes[3]', node: 'legal_compliance_review', detail: needOf(legal, 'raise.diligence') }]);
  assert.deepEqual(bad.limits, [{ node: 'legal_compliance_review', path: 'nodes[3]', ...needOf(legal, 'raise.records') }]);
});

test('an unmet contract plans nothing, and the validator takes only the static matrix from skillInputs', async () => {
  const [d, c] = world({ slug: RUNWAY, tools: ['mercury.read'] }, { edit: (x) => { x.lifecycle = 'published'; } });
  const p = await planRun(d, c, 'request-0001');
  assert.deepEqual(!p.ok && p.refusals.map((x) => x.code), ['input_contract_unmet']);
  const src = readFileSync(new URL('../src/services/agents/skillWorkflow.ts', import.meta.url), 'utf8');
  assert.deepEqual(src.match(/^import .*$/gm), ["import { EXPECTS, FIRST_TEN, type Expects, type Need } from './skillInputs';"]);
});
