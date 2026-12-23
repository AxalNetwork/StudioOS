/**
 * D10957 (#10957) — an option a module offers an agent is one the agent can run: the offer (`optionsIn`) and the run
 * (`optionRowIn`) read the same pages, for every module and every default role. Options outside the module, or on a
 * page that only looks like one of its own, are still refused.
 *
 * Reads the real catalogue and rail matrix; no database and no model.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs --test cloudflare-worker/test/agent_option_pages_10957.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { MODULES, ROLES, optionRowIn, optionRowsOf, optionsIn } from '../src/services/agents/catalogue.ts';
import { optionRowIn as runsAs, textOption } from '../src/services/agents/agentRun.ts';
import { railOptionRows } from '../src/services/ai/railMatrix.ts';

test('every option a default role may propose has a row an agent can run, in a module the role works in', () => {
  for (const r of ROLES) {
    const { works_in, may_propose } = r.default_rules;
    assert.ok(may_propose.length, r.key);
    for (const option of may_propose) {
      const rows = works_in.map((m) => runsAs(m, option)).filter((x) => x !== null);
      assert.ok(rows.length, `${r.key} may propose ${option}, and no module it works in can run it`);
      for (const row of rows) assert.ok(textOption(row), `${r.key}: ${option} on ${row.pageKey} is not a text option`);
    }
  }
});

test('every option every module offers resolves to its own row, and nothing it does not offer resolves', () => {
  const every = [...new Set(railOptionRows().map((o) => o.optionKey))];
  for (const m of MODULES) {
    const offered = optionsIn(m.key);
    assert.deepEqual(every.filter((k) => optionRowIn(m.key, k) !== null), every.filter((k) => offered.includes(k)), m.key);
    for (const k of offered) assert.equal(optionRowIn(m.key, k)!.optionKey, k);
  }
});

test('Research runs its options from the sub-page that registers each', () => {
  assert.deepEqual(['draft:research/ask', 'analyse:competitors', 'draft:research/library'].map((k) => optionRowIn('research', k)?.pageKey),
    ['Founder · Research · Ask', 'Founder · Research · Companies', 'Founder · Research · Library']);
});

test('a cycle module reads its own page and its cycle\'s, never another module\'s page', () => {
  assert.equal(optionRowIn('distribution', 'draft:distribution')?.pageKey, 'Founder · Grow · Distribution');
  assert.equal(optionRowIn('distribution', 'draft:update')?.pageKey, 'Founder · Grow');
  assert.equal(optionRowIn('distribution', 'draft:grow/talent'), null, 'another Grow module\'s option');
  assert.equal(optionRowIn('market-intelligence', 'draft:research/ask'), null, 'another area\'s option');
  assert.equal(optionRowIn('no-such-module', 'draft:update'), null);
  assert.equal(optionRowIn('research', 'no:such-option'), null);
});

test('no option is on two pages of one module, so the row it runs as is never a choice', () => {
  for (const m of MODULES) assert.equal(optionRowsOf(m.key).length, optionsIn(m.key).length, m.key);
});
