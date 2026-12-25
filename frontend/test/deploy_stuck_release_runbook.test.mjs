// D10498 (#10498) — DEPLOY.md §5.3, the runbook for a release that is stuck,
// partial or serving the wrong build. Fails when an observation lacks its
// First check or Next decision, when the closure record misses a field, when
// the "grants no approval" sentence or one of the three authority citations
// is gone, when a cited script does not exist, or when a command that writes
// is not marked as needing an authority.
//
// Run: node --test frontend/test/deploy_stuck_release_runbook.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const DEPLOY = readFileSync(path.join(ROOT, 'documentation/operations/DEPLOY.md'), 'utf8');

/** The §5.3 section, from its heading to the next heading of level 2 or 3. */
export function stuckSection(doc) {
  const start = doc.indexOf('### 5.3 When a release is stuck, partial or serving the wrong build');
  if (start === -1) return '';
  const rest = doc.slice(start + 4);
  const end = rest.search(/^#{2,3} /m);
  return end === -1 ? doc.slice(start) : doc.slice(start, start + 4 + end);
}

const SECTION = stuckSection(DEPLOY);

/** The observation table's rows: `| n | what | first check | next decision |`. */
export function observationRows(section) {
  const header = section.indexOf('| # | What you see | First check (read only) | Next decision, and who takes it |');
  if (header === -1) return [];
  const rows = [];
  for (const line of section.slice(header).split('\n').slice(2)) {
    if (!line.startsWith('|')) break;
    const cells = line.split(/(?<!\\)\|/).slice(1, -1).map((c) => c.trim());
    rows.push({ n: cells[0], what: cells[1] ?? '', check: cells[2] ?? '', next: cells[3] ?? '' });
  }
  return rows;
}

const OBSERVATIONS = [
  ['1', /Verified and approved, no runner/],
  ['2', /superseded or rejected attempt/i],
  ['3', /D1 migration started, publication unclear/],
  ['4', /Published, smoke failed/],
  ['5', /Smoke passed, run still pending/],
];

test('the section exists, under §5, and the README row points at it', () => {
  assert.ok(SECTION.length > 1000, 'DEPLOY.md has no §5.3 stuck-release section');
  assert.ok(DEPLOY.indexOf(SECTION) > DEPLOY.indexOf('## 5. Verifying it actually shipped'));
  assert.ok(DEPLOY.indexOf(SECTION) < DEPLOY.indexOf('## 6. '));
  const readme = readFileSync(path.join(ROOT, 'documentation/operations/README.md'), 'utf8');
  assert.match(readme.split('\n').find((l) => l.startsWith('| `DEPLOY.md`')) ?? '', /§5\.3.*stuck, partial or serving the wrong build/);
});

test('each of the five observations has a First check and a Next decision that names who decides', () => {
  const rows = observationRows(SECTION);
  assert.equal(rows.length, 5);
  for (const [n, what] of OBSERVATIONS) {
    const row = rows.find((r) => r.n === n);
    assert.ok(row, `observation ${n} is missing`);
    assert.match(row.what, what, `observation ${n}`);
    assert.ok(row.check.length > 40, `observation ${n} has no First check`);
    assert.ok(row.next.length > 40, `observation ${n} has no Next decision`);
    assert.match(row.next, /owner|reviewer|`rollback` job|approval|not decided: ask the owner/, `observation ${n} names nobody`);
  }
});

test('the closure record template carries every field', () => {
  const block = SECTION.slice(SECTION.indexOf('Release closure record'));
  const template = block.slice(0, block.indexOf('```'));
  for (const field of ['candidate commit:', 'run:', 'observed:', 'read:', 'decision:', 'decided by:', 'production serves at close:', 'open follow-ups:']) {
    assert.ok(template.includes(field), `closure record lacks "${field}"`);
  }
});

test('it says it grants no approval, and cites the three authorities', () => {
  assert.match(SECTION, /This runbook grants no approval: every write\s+still needs the approval the workflow or the named authority requires\./);
  assert.match(SECTION, /\(\.\.\/architecture\/decisions\/D7151\.md\)/);
  assert.match(SECTION, /\(\.\.\/architecture\/decisions\/D7152\.md\)/);
  assert.match(SECTION, /\[§3\]\(#3-capture-a-rollback-point-first\)/);
  for (const file of ['D7151.md', 'D7152.md']) assert.ok(existsSync(path.join(ROOT, 'documentation/architecture/decisions', file)));
  assert.ok(DEPLOY.includes('## 3. Capture a rollback point first'));
  // Data restore and side effects have no recorded authority: the section says so rather than naming one.
  const authority = SECTION.slice(SECTION.indexOf('| Action | Authority |'), SECTION.indexOf('**The five observations.**'));
  assert.match(authority.split('\n').find((l) => l.startsWith('| Data restore')) ?? '', /not decided: ask the owner/);
  assert.match(authority.split('\n').find((l) => l.startsWith('| Side-effect reconciliation')) ?? '', /not decided: ask the owner/);
});

test('every script the section cites exists', () => {
  const cited = [...new Set(SECTION.match(/scripts\/[\w./-]+\.mjs/g) ?? [])];
  assert.ok(cited.length >= 3, `expected the reconcile, smoke and migration scripts, got ${cited}`);
  for (const p of cited) assert.ok(existsSync(path.join(ROOT, p)), `${p} is cited but does not exist`);
  for (const p of ['scripts/reconcile-publish.mjs', 'scripts/check-spa-live.mjs', 'scripts/migrate-d1.mjs']) assert.ok(cited.includes(p), `${p} not cited`);
});

test('the reconcile command is one an operator can run by hand', () => {
  const commands = [...SECTION.matchAll(/`(node scripts\/reconcile-publish\.mjs[^`]*)`/g)].map((m) => m[1]);
  assert.equal(commands.length, 2);
  // Outside Actions there is no GITHUB_SHA, and the evidence artifact holds no deploy.log.
  for (const c of commands) assert.match(c, /^node scripts\/reconcile-publish\.mjs <evidence-dir> --sha <candidate sha>$/);
});

test('every command reads only, or is marked as needing an authority', () => {
  const commands = [...SECTION.matchAll(/`([^`]*(?:node scripts\/|npx wrangler|curl |gh api)[^`]*)`/g)].map((m) => m[1]);
  assert.ok(commands.length >= 6);
  const WRITES = /wrangler (?:rollback|deploy(?!ments)|d1 execute)|--record|--baseline|--verify-marked|--adopt-legacy-ledger|-X (?:POST|PUT|PATCH|DELETE)|--method (?:POST|PUT|PATCH|DELETE)|gh run (?:cancel|rerun)|npm run deploy/;
  for (const c of commands) {
    if (!WRITES.test(c)) continue;
    const at = SECTION.indexOf(c);
    const line = SECTION.slice(SECTION.lastIndexOf('\n', at), SECTION.indexOf('\n', at));
    assert.match(line, /\(writes: needs [^)]+\)/, `a writing command is not marked: ${c}`);
  }
  // The migration reads are the dry run, never a mode that writes the ledger.
  for (const c of commands.filter((x) => x.includes('migrate-d1.mjs'))) assert.match(c, /--dry-run/);
});
