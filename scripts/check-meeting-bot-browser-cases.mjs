#!/usr/bin/env node
// #10242: compares a run of the meeting bot's browser fixture tests with the committed case list.
//
//   node scripts/check-meeting-bot-browser-cases.mjs <results.jsonl>          exit 1 on any problem
//   node scripts/check-meeting-bot-browser-cases.mjs --write <results.jsonl>  rewrite the list from a run
//                                                                             where every case passed
//
// The results are the JSON lines of meeting-bot/test/_case_reporter.mjs. The rules are in
// scripts/lib/meetingBotBrowserCases.mjs; .github/workflows/meeting-bot-image.yml runs it after the
// browser step.
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { compareCases, listFrom, parseResults } from './lib/meetingBotBrowserCases.mjs';

const LIST = fileURLToPath(new URL('../meeting-bot/test/browser-cases.json', import.meta.url));
const args = process.argv.slice(2);
const write = args.includes('--write');
const file = args.find((a) => !a.startsWith('--'));
if (!file) {
  console.error('usage: check-meeting-bot-browser-cases.mjs [--write] <results.jsonl>');
  process.exit(2);
}
const results = parseResults(readFileSync(file, 'utf8'));
if (write) {
  const cases = listFrom(results);
  writeFileSync(LIST, `${JSON.stringify({ issue: '#10242', cases }, null, 2)}\n`);
  console.log(`meeting-bot browser cases: wrote ${cases.length} cases to meeting-bot/test/browser-cases.json`);
  process.exit(0);
}
const expected = JSON.parse(readFileSync(LIST, 'utf8')).cases;
const r = compareCases(expected, results);
if (r.ok) {
  console.log(`meeting-bot browser cases: all ${r.passed} listed cases passed, none skipped.`);
  process.exit(0);
}
console.error(`meeting-bot browser cases: FAILED — ${r.problems.length} problem(s), ${r.passed} of ${expected.length} listed cases passed.`);
for (const p of r.problems) console.error(`  ${p}`);
process.exit(1);
