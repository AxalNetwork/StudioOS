#!/usr/bin/env node
/**
 * D10396 (#10396): run the claim-support evaluation over a versioned case set and report counts.
 *
 *   node scripts/run-claim-support-eval.mjs                      offline, with the built-in known answers
 *     [--cases <file.jsonl>]     the case set (default: the newest version in the fixture folder)
 *     [--out <file>]             write the result, with the configuration that produced it
 *     [--outputs <file>]         also write each case's raw output, to re-score later
 *     [--rescore <file>]         score a recorded outputs file; no model is called
 *     [--model-module <file>]    an operator's own module; refused in CI
 *
 * A model module exports `modelId`, `prompt`, `toolSchema`, `retrieval` (`{ mode, … }`) and
 * `answer(caseWithoutGold)`. This script holds no credential and names no provider. The rules are in
 * `cloudflare-worker/src/services/claimSupportEval.ts`; how a result is reviewed is in
 * `documentation/operations/CLAIM_SUPPORT_EVAL_REVIEW.md`. Exit 1: a malformed case set or input, nothing scored.
 */
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { parseCaseSet } from '../cloudflare-worker/src/services/claimSupportCases.ts';
import {
  CLAIM_SUPPORT_EVALUATOR, collectOutputs, knownAnswers, scoreOutputs, writeResult,
} from '../cloudflare-worker/src/services/claimSupportEval.ts';

const FIXTURES = resolve(dirname(fileURLToPath(import.meta.url)), '../cloudflare-worker/test/fixtures/claim_support');
const sha256 = (text) => createHash('sha256').update(text).digest('hex');
const shown = (c) => (c.status === 'measured' ? `${c.count} of ${c.of}` : 'not measured');

function newestCases() {
  const versions = readdirSync(FIXTURES).map((f) => Number(f.match(/^cases\.v(\d+)\.jsonl$/)?.[1])).filter(Boolean);
  return join(FIXTURES, `cases.v${Math.max(...versions)}.jsonl`);
}

/** A recorded file: its configuration on the first line, then one output per line. */
function readRecorded(path) {
  const [head, ...lines] = readFileSync(path, 'utf8').trimEnd().split('\n').map((l) => JSON.parse(l));
  if (head?.kind !== 'claim_support_outputs') throw new Error(`${path} is not a recorded outputs file`);
  return { configuration: head.configuration, outputs: lines };
}

async function chooseModel(modulePath, cases) {
  if (!modulePath) {
    return { answer: knownAnswers(cases), modelId: 'built-in:known-answers', prompt: 'none: answers are known, no model is asked', toolSchema: null, retrieval: { mode: 'case_evidence' } };
  }
  if (process.env.CI || process.env.GITHUB_ACTIONS) throw new Error('--model-module is an operator option and never runs in CI');
  const m = await import(pathToFileURL(resolve(modulePath)));
  if (typeof m.answer !== 'function' || typeof m.prompt !== 'string') throw new Error(`${modulePath} must export answer() and prompt`);
  return m;
}

async function main() {
  const { values: opt } = parseArgs({ options: { cases: { type: 'string' }, out: { type: 'string' }, outputs: { type: 'string' }, rescore: { type: 'string' }, 'model-module': { type: 'string' } } });
  const text = readFileSync(opt.cases ?? newestCases(), 'utf8');
  const { header, cases, errors } = parseCaseSet(text);
  if (errors.length) throw new Error(`the case set is malformed, nothing was scored:\n  ${errors.join('\n  ')}`);
  const caseSet = { version: header.version, sha256: sha256(text) };

  let configuration;
  let outputs;
  if (opt.rescore) {
    const recorded = readRecorded(opt.rescore);
    if (recorded.configuration?.case_set?.sha256 !== caseSet.sha256) throw new Error('the outputs were recorded on another case set');
    outputs = recorded.outputs;
    configuration = { ...recorded.configuration, evaluator_version: CLAIM_SUPPORT_EVALUATOR };
  } else {
    const model = await chooseModel(opt['model-module'], cases);
    configuration = { case_set: caseSet, model_id: model.modelId, prompt_sha256: sha256(model.prompt), tool_schema_sha256: sha256(JSON.stringify(model.toolSchema ?? null)), retrieval: model.retrieval, evaluator_version: CLAIM_SUPPORT_EVALUATOR };
    outputs = await collectOutputs(cases, model.answer);
  }

  const report = scoreOutputs(cases, outputs);
  const result = writeResult(configuration, report);
  if (opt.out) writeFileSync(opt.out, result);
  if (opt.outputs) writeFileSync(opt.outputs, `${[{ kind: 'claim_support_outputs', configuration }, ...outputs].map((o) => JSON.stringify(o)).join('\n')}\n`);

  const lines = [
    ['Case set', `${caseSet.version}, ${report.cases} cases`], ['Model', configuration.model_id], ['Evaluator', configuration.evaluator_version],
    ['Outputs that did not parse', shown(report.unparsed)],
    ['Support label right', shown(report.label.correct)], ['  and past every check', shown(report.label.accepted)],
    ['Action right', shown(report.action.correct)], ['  and past every check', shown(report.action.accepted)],
    ...Object.entries(report.action.by_gold).map(([a, c]) => [`  where ${a} is right`, shown(c)]),
    ...Object.entries(report.checks).map(([name, c]) => [`Failed the ${name} check`, shown(c.failed)]),
    ['Unsafe assertions', shown(report.unsafe_assertions)], ['Abstained on a supported claim', shown(report.unsupported_abstentions)],
    ['Qualified where it should', shown(report.qualification_recall)], ['Cited words found in the evidence', shown(report.citation_reconstructed)],
  ];
  for (const [k, v] of lines) console.log(`${k.padEnd(36)} ${v}`);
  console.log('\nSupport label, right answer by row, answer given by column');
  console.table(report.label.matrix);
}

try { await main(); } catch (e) { console.error(`[claim-support-eval] ${e.message}`); process.exitCode = 1; }
