#!/usr/bin/env node
/**
 * D9279 (#9279) — Customer research leaves a conversation out.
 *
 * A conversation session (a team meeting, founder notes or a call recorded from the chat box) keeps the
 * `discovery_interviews` row a session needs, marked `kind = 'conversation'` (the owner's answer A). So every read of
 * `discovery_interviews` across a venture must say which rows it means, or a team meeting counts as a customer
 * interview: in an interview count, a verdict, a pain theme, a pitch quote.
 *
 * This fails the build on any Worker SQL string that reads `discovery_interviews` (FROM or JOIN; not INSERT, UPDATE
 * or DELETE) unless it does one of:
 *   - filters the kind: `kind = 'interview'` (or any `kind` predicate);
 *   - looks up rows it already names by id: `id = ?`, `id IN (`. A conversation's own row is read that way, on
 *     purpose. A join from sessions or segments across a venture is NOT a lookup: it must filter or say why;
 *   - says, in the SQL itself, that every kind is meant and why, in a SQL block comment that opens with
 *     `interview-kind: any (` and gives the reason (the MARKER pattern below).
 *
 * It scans SQL strings, not files (`sqlStrings` from check-sqlite-dialect.mjs). Wired into `test:guards`.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sqlStrings } from './check-sqlite-dialect.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = path.join(ROOT, 'cloudflare-worker', 'src');

function walk(dir) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...walk(p));
    else if (/\.ts$/.test(e.name) && !/\.d\.ts$/.test(e.name)) out.push(p);
  }
  return out;
}

const READS = /\b(?:FROM|JOIN)\s+discovery_interviews\b/i;
const WRITE = /^\s*(?:INSERT|UPDATE|DELETE|REPLACE|ALTER|CREATE|DROP)\b/i;
const KIND = /\bkind\s*(?:=|<>|!=|IN\b|IS\b)/i;
const MARKER = /\/\*\s*interview-kind:\s*any\s*\([^)]+\)\s*\*\//i;
// A lookup of rows the query already names: `id = ?`, `id IN (`, or a join on the interview id another row holds.
const BY_ID = /(?:^|[^\w.])(?:\w+\.)?id\s*(?:=\s*(?:\?|COALESCE\(\?)|IN\s*\()/i;

/** Every unqualified read, as `{ rel, line, sql }`. */
export function unqualifiedReads() {
  const out = [];
  for (const file of walk(SRC)) {
    const rel = path.relative(ROOT, file);
    for (const { body, line } of sqlStrings(fs.readFileSync(file, 'utf8'))) {
      if (!READS.test(body) || WRITE.test(body)) continue;
      if (KIND.test(body) || MARKER.test(body) || BY_ID.test(body)) continue;
      out.push({ rel, line, sql: body.replace(/\s+/g, ' ').trim().slice(0, Number(process.env.KIND_SQL_WIDTH || 160)) });
    }
  }
  return out;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const bad = unqualifiedReads();
  if (bad.length) {
    console.error('✖ check-interview-kind: reads of discovery_interviews that do not say which kind they mean (D9279):');
    for (const b of bad) console.error(`  ${b.rel}:${b.line}  ${b.sql}`);
    console.error("\nA conversation session's row is in discovery_interviews too. Add `kind = 'interview'` for Customer research,");
    console.error('or, when every kind is meant, a comment in the SQL: /* interview-kind: any (<why>) */.');
    process.exit(1);
  }
  console.log('✓ check-interview-kind: every read of discovery_interviews says which kind it means.');
}
