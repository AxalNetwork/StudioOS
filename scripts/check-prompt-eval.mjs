#!/usr/bin/env node
/** #10238: report prompt hash alignment, fixed offline rubric controls and live
 * model-quality evidence separately. --write runs the offline arm for this exact
 * prompt hash before recording it. No live/model calls, no owner gate changes.
 */
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const NAME = 'check-prompt-eval';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const PROMPTS_DIR = resolve(root, 'cloudflare-worker/src/services/decks/prompts');
export const EVAL_DOC = resolve(root, 'documentation/product/ELEMENT_EVAL.md');
const MARK = /<!-- prompts-hash: ([0-9a-f]{64}) -->/;

/** The hash of a prompt set: `files` is [[name, contents]], hashed in name order. */
export function promptsHash(files) {
  const h = createHash('sha256');
  for (const [name, body] of [...files].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) h.update(`${name}\0${body}\0`);
  return h.digest('hex');
}

/** The prompt files on disk, as [[name, contents]]. */
export function promptFiles(dir = PROMPTS_DIR) {
  return readdirSync(dir).filter((n) => n.endsWith('.ts')).map((n) => [n, readFileSync(resolve(dir, n), 'utf8')]);
}

/** The hash ELEMENT_EVAL.md records, or null. */
export const recordedHash = (doc) => MARK.exec(String(doc))?.[1] ?? null;

/** The verdict: `{ code, line }`. */
export function verdict({ current, recorded, waived }) {
  if (!recorded) return { code: 2, line: 'ELEMENT_EVAL.md records no prompts-hash, so there is nothing to compare against.' };
  if (current === recorded) return { code: 0, line: 'prompt hash matches the recorded prompt set; this is not model-quality evidence.' };
  if (waived) return { code: 0, line: `the deck prompts changed (${current.slice(0, 12)} ≠ ${recorded.slice(0, 12)}), waived by the owner's prompt-eval-waiver label.` };
  return { code: 1, line: `a deck prompt changed (${current.slice(0, 12)} ≠ ${recorded.slice(0, 12)}) and ELEMENT_EVAL.md was not updated. Run the offline rubric and record the hash (node scripts/check-prompt-eval.mjs --write), or ask the owner for the prompt-eval-waiver label.` };
}

/** Read measurement state from the plan table; hashes/fixtures never imply live quality. */
export function modelQuality(doc) {
  const block = String(doc).split('<!-- plan-jobs:start -->')[1]?.split('<!-- plan-jobs:end -->')[0];
  if (!block) return 'not measured: plan table unavailable';
  const rows = block.split('\n').filter(line => /^\|/.test(line.trim()))
    .map(line => line.trim().replace(/^\||\|$/g, '').split('|').map(cell => cell.trim()))
    .filter(cells => cells.length === 7 && cells[0] !== 'Element' && !/^[-: ]+$/.test(cells[0]));
  if (!rows.length) return 'not measured: no evaluation rows';
  const notRun = rows.filter(cells => /not run/i.test(cells[5])).length;
  if (notRun) return `not measured: ${notRun} of ${rows.length} rows not run`;
  // A future live receipt must identify what ran, under which cap and on what date.
  const receipt = /<!-- model-quality: (.+) -->/.exec(doc)?.[1];
  try {
    const data = JSON.parse(receipt);
    if (typeof data.model !== 'string' || !data.model.trim() || !(Number.isFinite(data.cost_cap_usd) && data.cost_cap_usd > 0)
      || typeof data.date !== 'string' || !/^\d{4}-\d{2}-\d{2}T/.test(data.date) || !Number.isFinite(Date.parse(data.date))
      || data.rows !== rows.length || rows.some(cells => !/^measured$/i.test(cells[5]))) throw new Error('invalid receipt');
    return `recorded live run: model=${data.model}, cost cap USD=${data.cost_cap_usd}, date=${data.date}, rows=${rows.length}`;
  } catch { return `not measured: ${rows.length} rows lack a valid live receipt/status`; }
}

/** Existing runner/loader, without dependencies or a model. JSON failures stay failures. */
export function runOffline() {
  const processResult = spawnSync(process.execPath, ['--experimental-strip-types', '--no-warnings',
    '--import', './cloudflare-worker/test/_ts-loader.mjs', 'scripts/eval-elements.mjs', '--offline'],
    { cwd: root, encoding: 'utf8', timeout: 30000, maxBuffer: 4 * 1024 * 1024 });
  let result;
  try { result = JSON.parse(processResult.stdout); } catch { return { pass: false, line: 'not run: offline evaluator unavailable or invalid report' }; }
  const pass = processResult.status === 0 && Number.isInteger(result.total) && result.total > 0
    && result.passed === result.total && Array.isArray(result.rows) && result.rows.length === result.total
    && result.rows.every(row => row.pass === true);
  return { pass, result, line: `${result.passed} / ${result.total} fixtures passed${pass ? '' : ' (FAIL)'}` };
}

export function main(argv = process.argv.slice(2), env = process.env, { offline = runOffline, docPath = EVAL_DOC } = {}) {
  let files, doc;
  try { files = promptFiles(); doc = readFileSync(docPath, 'utf8'); }
  catch { console.error(`${NAME}: prompt files or eval document unavailable.`); return 2; }
  if (!files.length) { console.error(`${NAME}: no prompt files.`); return 2; }
  const current = promptsHash(files);
  const v = verdict({ current, recorded: recordedHash(doc), waived: env.PROMPT_EVAL_WAIVER === 'true' });
  console.log(`hash alignment: ${v.line}`);
  const evaluation = offline();
  const bound = evaluation.pass && evaluation.result?.prompts_hash === current;
  console.log(`offline rubric: ${evaluation.line}${evaluation.pass && !bound ? ' (FAIL: different prompt hash)' : ''}`);
  console.log(`model quality: ${modelQuality(doc)}`);
  if (!bound) return Math.max(v.code, 1); // A hash waiver never waives broken offline controls.
  if (argv.includes('--write')) {
    const receipt = { evaluator: evaluation.result.evaluator, timestamp: evaluation.result.timestamp,
      prompts_hash: current, fixture_hash: evaluation.result.fixture_hash, rubric_hash: evaluation.result.rubric_hash,
      passed: evaluation.result.passed, total: evaluation.result.total };
    const marker = `<!-- offline-rubric: ${JSON.stringify(receipt)} -->`;
    const updated = recordedHash(doc) ? doc.replace(MARK, `<!-- prompts-hash: ${current} -->`) : `${doc.trimEnd()}\n\n<!-- prompts-hash: ${current} -->\n`;
    writeFileSync(docPath, /<!-- offline-rubric: .* -->/.test(updated) ? updated.replace(/<!-- offline-rubric: .* -->/, marker) : `${updated.trimEnd()}\n\n${marker}\n`);
    console.log(`recorded passing offline controls for prompt hash ${current}; live quality unchanged.`);
    return 0;
  }
  return v.code;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main();
