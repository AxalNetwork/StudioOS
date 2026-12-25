/**
 * #4535 part 6: a workflow node whose skill has a recorded input contract (the first ten, #4667) must be able to supply
 * each input the skill requires: through a read its tools grant, or through a tagged workflow input mapped into it. An
 * optional input nothing supplies is a stated limit. A skill with no recorded contract is named as not checked, never
 * passed in silence. Only the static matrix is read. Every uid and name below is made up.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/skill_workflow_input_contract_4535.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { FIRST_TEN } from '../src/services/agents/skillInputs.ts';
import { inputContractOf } from '../src/services/agents/skillWorkflowContext.ts';
import {
  EVIDENCE_KINDS, planRun, startupAssessment, validateWorkflow,
  type Field, type NodeDef, type SkillFact, type Source, type ValidationContext, type WorkflowDefinition,
} from '../src/services/agents/skillWorkflow.ts';

const hex = (c: string) => c.repeat(32);
const COMPANY = 41;
const ALL = [...new Set(FIRST_TEN.flatMap((s) => s.needs.map((n) => `${n.read.split('.')[0]}.read`)))].filter((t) => !t.startsWith('manual'));
const READS = [...new Set(FIRST_TEN.flatMap((s) => s.needs.map((n) => n.read)))];
const uidOf = (slug: string) => { const i = FIRST_TEN.findIndex((s) => s.slug === slug); return hex((i < 0 ? 15 : i).toString(16)); };

const skill = (slug: string, over: Partial<SkillFact> = {}): SkillFact => ({
  uid: uidOf(slug), slug, scope: 'hq', company_id: null, status: 'published', readable: true,
  versions: [{ version: 1, published: true, suspended: false, roles: ['ceo'], tools: ALL, output_kind: 'brief', content_hash: 'h', qualified: true }],
  input_contract: inputContractOf({ slug, scope: 'hq' }), ...over,
});
const ctx = (...skills: SkillFact[]): ValidationContext => ({
  scope: { company_id: COMPANY, project_id: null }, skills: Object.fromEntries(skills.map((s) => [s.uid, s])),
  agents: { ceo: { uid: 'agent-1', role_key: 'ceo', company_id: COMPANY, status: 'active', grants: ALL, reads: READS, pins: {}, model: 'm' } },
});

const base = startupAssessment({ market_research: hex('0'), financial_analysis: hex('0'), product_assessment: hex('0'), legal_compliance_review: hex('0') }, { uid: hex('a') });
/** One node running `slug` with `tools`. */
function wf(slug: string, tools: string[], node: Partial<NodeDef> = {}, inputs: Field[] = []): WorkflowDefinition {
  const n: NodeDef = { ...base.nodes[0], key: 'only', skill_uid: uidOf(slug), role_key: 'ceo', tools, ...node };
  return {
    ...base, nodes: [n], input_schema: [...base.input_schema, ...inputs],
    output: { ...base.output, sections: [{ key: 'all', title: 'All', required: false, sources: [{ node: 'only', field: 'summary' }] }] },
  };
}
const POLICY = { read: 'manual:review_policy', expects: 'manual_evidence' } as const;
/** `contract-risk-issue-spotting` with its review policy supplied by a mapped input, or some broken form of it. */
function withPolicy(node: Partial<Field> = {}, input: Partial<Field> = {}, source: Source = { from: 'input', field: 'policy' }) {
  const n0 = base.nodes[0];
  return wf('contract-risk-issue-spotting', ['data_room.read', 'company.read'], {
    inputs: [...n0.inputs, { name: 'policy', type: 'text', required: true, evidence: { ...POLICY }, ...node }],
    mapping: { ...n0.mapping, policy: source },
  }, [{ name: 'policy', type: 'text', required: true, evidence: { ...POLICY }, ...input }]);
}
const RISK = skill('contract-risk-issue-spotting');
const unmet = (d: WorkflowDefinition, c: ValidationContext) => {
  const v = validateWorkflow(d, c);
  return v.ok ? [] : v.refusals.filter((r) => r.code === 'input_contract_unmet').map((r) => ({ path: r.path, node: r.node, ...r.detail }));
};

test('a required read the node does not use is refused with its need, read key and evidence kind', () => {
  const c = ctx(skill('cash-runway-snapshot'));
  assert.deepEqual(validateWorkflow(wf('cash-runway-snapshot', ['mercury.read', 'grow.read']), c).ok, true);
  assert.deepEqual(unmet(wf('cash-runway-snapshot', ['mercury.read']), c),
    [{ path: 'nodes[0]', node: 'only', need: 'monthly burn for the last three months', read: 'grow.burn', expects: 'typed_record' }]);
  // Every unmet need is named, not only the first. The agent holds both tools: what counts is what this node uses.
  assert.deepEqual(unmet(wf('cash-runway-snapshot', []), c).map((r: any) => r.read), ['mercury.balances', 'grow.burn']);
});

test('a read the rule book does not grant covers nothing, whatever tools the node uses', () => {
  const c = ctx(skill('cash-runway-snapshot'));
  c.agents.ceo.reads = ['mercury.balances'];
  assert.deepEqual(unmet(wf('cash-runway-snapshot', ['mercury.read', 'grow.read']), c).map((r: any) => r.read), ['grow.burn']);
  delete c.agents.ceo.reads;
  assert.equal(unmet(wf('cash-runway-snapshot', ['mercury.read', 'grow.read']), c).length, 2, 'a context that never said grants none');
});

test('a granted read covers a need only where a built reader gives that kind of evidence', () => {
  const s = skill('cash-runway-snapshot');
  assert.ok(s.input_contract!.every((n) => n.served), 'both readers are built');
  const none = skill('cash-runway-snapshot', { input_contract: s.input_contract!.map((n) => ({ ...n, served: false })) });
  assert.equal(unmet(wf('cash-runway-snapshot', ['mercury.read', 'grow.read']), ctx(none)).length, 2);
});

test('an optional need nothing supplies is a limit, never a refusal', () => {
  const v = validateWorkflow(wf('board-meeting-brief', ['project.read', 'grow.read']), ctx(skill('board-meeting-brief')));
  assert.ok(v.ok, JSON.stringify(!v.ok && v.refusals));
  assert.deepEqual(v.limits.map((l) => [l.node, l.read, l.expects]), [['only', 'mercury.balances', 'typed_record'], ['only', 'compliance.calendar', 'typed_record']]);
  assert.deepEqual(v.not_checked, []);
  assert.equal(v.resolved.only.not_checked, null);
});

test('a mapped workflow input of the same evidence covers a need no read can', () => {
  const v = validateWorkflow(withPolicy(), ctx(RISK));
  assert.ok(v.ok, JSON.stringify(!v.ok && v.refusals));
  assert.deepEqual(v.limits, []);
  const policy = [{ path: 'nodes[0]', node: 'only', need: 'the organization review policy', ...POLICY }];
  assert.deepEqual(unmet(wf('contract-risk-issue-spotting', ['data_room.read', 'company.read']), ctx(RISK)), policy, 'nothing mapped');
  for (const [why, d] of Object.entries({
    'the workflow input is another kind of evidence': withPolicy({}, { evidence: { read: POLICY.read, expects: 'document_text' } }),
    'the workflow input answers another read': withPolicy({}, { evidence: { read: 'manual:other', expects: 'manual_evidence' } }),
    'the node input is another kind of evidence': withPolicy({ evidence: { read: POLICY.read, expects: 'document_text' } }),
    'the node input is optional': withPolicy({ required: false }),
    'both inputs are optional': withPolicy({ required: false }, { required: false }),
  })) assert.deepEqual(unmet(d, ctx(RISK)), policy, why);
  const bare = withPolicy();
  delete bare.input_schema.at(-1)!.evidence;
  assert.deepEqual(unmet(bare, ctx(RISK)), policy, 'the workflow input carries no evidence tag');
});

test("another node's output never covers a need, and cannot be tagged as evidence", () => {
  const d = withPolicy({ type: 'text' }, {}, { from: 'node', node: 'first', field: 'summary' });
  const first: NodeDef = { ...base.nodes[0], key: 'first', skill_uid: uidOf('customer-interview-summary'), role_key: 'ceo', tools: ['validate.read'] };
  d.nodes = [first, { ...d.nodes[0], depends_on: ['first'] }];
  const c = ctx(RISK, skill('customer-interview-summary'));
  assert.deepEqual(unmet(d, c).map((r: any) => [r.node, r.read]), [['only', POLICY.read]]);
  d.nodes[0] = { ...first, outputs: first.outputs.map((f) => (f.name === 'summary' ? { ...f, evidence: { ...POLICY } } : f)) };
  const v = validateWorkflow(d, c);
  assert.deepEqual(!v.ok && v.refusals, [{ code: 'definition_invalid', path: 'nodes[0].outputs[0].evidence', detail: { reason: 'unknown_key' } }]);
});

test('an evidence tag has a closed shape', () => {
  const paths = (evidence: any) => { const v = validateWorkflow(withPolicy({}, { evidence }), ctx(RISK)); return v.ok ? [] : v.refusals.map((r) => r.path); };
  assert.deepEqual(paths('manual:review_policy'), ['$.input_schema[2].evidence']);
  assert.deepEqual(paths({ ...POLICY, note: 'x' }), ['$.input_schema[2].evidence.note']);
  assert.deepEqual(paths({ read: 'Not a key', expects: 'manual_evidence' }), ['$.input_schema[2].evidence.read']);
  assert.deepEqual(paths({ read: POLICY.read, expects: 'anything' }), ['$.input_schema[2].evidence.expects']);
  // A flag or a bare number holds no record, document or policy, so neither can carry one.
  for (const type of ['boolean', 'number'] as const) {
    const v = validateWorkflow(withPolicy({ type }, { type }), ctx(RISK));
    assert.deepEqual(!v.ok && v.refusals.map((r) => r.path), ['$.input_schema[2].evidence', 'nodes[0].inputs[2].evidence'], type);
  }
});

test('a skill with no recorded contract is named as not checked, on its node and in the reply', () => {
  const other = skill('made-up-skill');
  assert.equal(other.input_contract, null);
  const v = validateWorkflow(wf('made-up-skill', []), ctx(other));
  assert.ok(v.ok);
  assert.deepEqual(v.not_checked, [{ check: 'skill_input_contract', node: 'only' }]);
  assert.equal(v.resolved.only.not_checked, 'skill_input_contract');
  // A context that never said is the same as one that said there is none.
  const { input_contract: _, ...silent } = skill('cash-runway-snapshot');
  assert.deepEqual(validateWorkflow(wf('cash-runway-snapshot', []), ctx(silent)).not_checked, [{ check: 'skill_input_contract', node: 'only' }]);
  // A node refused before its contract was read, and a definition refused for its shape, were not checked either.
  assert.deepEqual(validateWorkflow(wf('cash-runway-snapshot', []), ctx()).not_checked, [{ check: 'skill_input_contract', node: 'only' }]);
  assert.deepEqual(validateWorkflow({}, ctx()).not_checked, [{ check: 'skill_input_contract', node: null }]);
});

test("a fallback's skill is held to its own contract, with its own tools", () => {
  const fb = (slug: string, tools: string[]) => wf('cash-runway-snapshot', ['mercury.read', 'grow.read'], {
    failure: { on_failure: 'fallback', then: 'stop', fallback: { skill_uid: uidOf(slug), version: { pin: 'exact', version: 1 }, role_key: 'ceo', tools } },
  });
  const c = ctx(skill('cash-runway-snapshot'), skill('board-meeting-brief'), skill('made-up-skill'));
  assert.deepEqual(unmet(fb('board-meeting-brief', ['grow.read']), c),
    [{ path: 'nodes[0].failure.fallback', node: 'only', need: 'the company or project profile', read: 'project.summary', expects: 'project_profile' }]);
  const v = validateWorkflow(fb('made-up-skill', []), c);
  assert.ok(v.ok);
  assert.deepEqual(v.not_checked, [{ check: 'skill_input_contract', node: 'only', fallback: true }]);
  assert.equal(v.resolved.only.not_checked, 'skill_input_contract');
});

test('a plan is refused on the same rule', async () => {
  const d = { ...wf('cash-runway-snapshot', ['mercury.read']), lifecycle: 'published' as const };
  const p = await planRun(d, ctx(skill('cash-runway-snapshot')), 'request-0001');
  assert.deepEqual(!p.ok && p.refusals.map((r) => r.code), ['input_contract_unmet']);
});

test('the matrix: every contract is an HQ skill’s, every need has a known kind, and the reads it can use are stated', () => {
  for (const s of FIRST_TEN) {
    const c = inputContractOf({ slug: s.slug, scope: 'hq' })!;
    assert.deepEqual(c.map(({ served: _, ...n }) => n), s.needs);
    for (const n of c) assert.ok((EVIDENCE_KINDS as readonly string[]).includes(n.expects), n.expects);
    // A company's own skill of the same name is not the library skill the matrix describes.
    assert.equal(inputContractOf({ slug: s.slug, scope: 'company' }), null);
  }
  const unserved = FIRST_TEN.flatMap((s) => inputContractOf({ slug: s.slug, scope: 'hq' })!.filter((n) => !n.served).map((n) => `${s.slug}:${n.read}${n.required ? '' : '?'}`));
  assert.deepEqual(unserved, ['board-meeting-brief:compliance.calendar?', 'contract-risk-issue-spotting:manual:review_policy', 'pipeline-health-diagnostics:raise.records?']);
});
