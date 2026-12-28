#!/usr/bin/env node
/**
 * #10627 — the study's one command.
 *
 *   node study.mjs validate                       the allocation and the template
 *   node study.mjs template                       a results file with every slot unrun
 *   node study.mjs build --out <folder>           the study page, one HTML file
 *   node study.mjs score --results <file> [...]   the report by case, on stdout
 *
 * `score` takes one file per slot run and merges them. It refuses a file with a
 * run slot that sits inside a git checkout, because results never go in the
 * repository, and a file made on another build of the page.
 */
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ALLOCATION, SLOTS, VIEWS, validateAllocation } from './allocation.mjs';
import { analyse, emptyResults, reportMarkdown, validateResults } from './score.mjs';

/** Whether a file, or a folder that may not exist yet, sits inside a git checkout. */
export function insideCheckout(path) {
  let dir = resolve(path);
  while (!existsSync(dir)) dir = dirname(dir);
  for (dir = realpathSync(dir); ; dir = dirname(dir)) {
    if (existsSync(join(dir, '.git'))) return true;
    if (dir === dirname(dir)) return false;
  }
}
/** Slot files into one: each run slot comes from the only file that ran it, and the rest stay unrun. */
export function mergeResults(files, build) {
  const merged = emptyResults(build);
  for (const results of files) {
    const errors = validateResults(results);
    if (errors.length) throw new Error(errors.join('\n'));
    const run = results.slots.map((s, i) => [s, i]).filter(([s]) => s.status !== 'unrun');
    if (run.length && results.build !== build) throw new Error(`a results file was made on build ${results.build}, and this checkout builds ${build}. Score it from the commit it was built from; never pool two builds`);
    for (const [s, i] of run) {
      if (merged.slots[i].status !== 'unrun') throw new Error(`${s.slot} is run in two files`);
      merged.slots[i] = s;
    }
  }
  return merged;
}

export async function main(args, print = console.log) {
  const [command, ...rest] = args;
  if (command === 'validate') {
    const errors = [...validateAllocation(ALLOCATION), ...validateResults(JSON.parse(readFileSync(new URL('./results-template.json', import.meta.url), 'utf8')))];
    print(errors.length ? errors.join('\n') : `Allocation is valid: ${SLOTS} slots of ${VIEWS} views. The template is unrun.`);
    return errors.length ? 1 : 0;
  }
  if (command === 'template') { print(JSON.stringify(emptyResults('none'), null, 2)); return 0; }
  const { buildStudy } = await import('./build.mjs');
  if (command === 'build' && rest[0] === '--out' && rest[1]) {
    const errors = validateAllocation(ALLOCATION), dir = resolve(rest[1]);
    if (insideCheckout(dir)) errors.push('Choose a folder outside the repository: the built page is never committed.');
    if (errors.length) { print(errors.join('\n')); return 1; }
    const { build, html } = await buildStudy(), file = join(dir, `thesis-coverage-study-${build}.html`);
    mkdirSync(dir, { recursive: true });
    writeFileSync(file, html); print(file); return 0;
  }
  if (command === 'score' && rest[0] === '--results' && rest.length > 1) {
    const files = rest.slice(1).map((path) => {
      const results = JSON.parse(readFileSync(path, 'utf8'));
      if (results?.slots?.some?.((s) => s?.status !== 'unrun') && insideCheckout(path)) throw new Error('a results file with a run slot is inside a git checkout. Move it out: results never go in the repository');
      return results;
    });
    print(reportMarkdown(analyse(mergeResults(files, (await buildStudy()).build)))); return 0;
  }
  print('Usage: study.mjs validate | template | build --out <folder> | score --results <file> [...]'); return 2;
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (error) => { console.error(error.message); process.exitCode = 1; });
}
