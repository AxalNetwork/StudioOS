/**
 * D10431 part 2: every `<expr> [NOT] IN (SELECT value FROM json_each(?))` in the Worker
 * keeps exactly the rows the `<expr> [NOT] IN (?, ?, …)` it replaced would keep.
 *
 * The predicates are read from the source, so a new site is covered without an edit
 * here. Each runs with 150 values and with none, against an INTEGER, a TEXT and an
 * untyped column, with the list sent as numbers and as text: SQLite compares by
 * column affinity, and a wrong one would drop rows without an error.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs --test cloudflare-worker/test/bound_params_equivalence_10431.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { jsonList } from '../src/util/boundParams.ts';

const SRC = join(import.meta.dirname, '../src');
const LIST = 'IN (SELECT value FROM json_each(?))';
const MANY = 150;

/** The expression that ends at `end`: a column, or a call with its arguments. */
function operandBefore(sql: string, end: number): string {
  let i = end;
  if (sql[i - 1] === ')') {
    for (let depth = 0; i > 0;) {
      i--;
      if (sql[i] === ')') depth++;
      else if (sql[i] === '(' && --depth === 0) break;
    }
  }
  while (i > 0 && /[\w.]/.test(sql[i - 1])) i--;
  return sql.slice(i, end);
}

function predicates() {
  const found: { file: string; expr: string; not: boolean }[] = [];
  for (const file of readdirSync(SRC, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.ts') && f !== 'util/boundParams.ts').sort()) {
    const text = readFileSync(join(SRC, file), 'utf8');
    for (let at = text.indexOf(LIST); at >= 0; at = text.indexOf(LIST, at + 1)) {
      const before = text.slice(0, at).trimEnd();
      const not = /\bNOT$/i.test(before);
      found.push({ file, not, expr: operandBefore(before, not ? before.slice(0, -3).trimEnd().length : before.length) });
    }
  }
  return found;
}

const all = predicates();

/** The predicate with every column it names read from one test column. */
function overOneColumn(expr: string) {
  let columns = 0;
  const sql = expr.replace(/'[^']*'|[A-Za-z_][\w.]*/g, (word, at: number) => {
    if (word.startsWith("'") || expr[at + word.length] === '(') return word;
    columns++;
    return 'v';
  });
  return { sql, columns };
}

test('every site was read as a predicate over a column', () => {
  assert.ok(all.length >= 80, `${all.length} sites found: the pattern this test reads has changed`);
  for (const { file, expr } of all) assert.ok(overOneColumn(expr).columns >= 1, `${file}: read "${expr}"`);
});

const distinct = [...new Map(all.map((p) => [`${overOneColumn(p.expr).sql} ${p.not}`, p])).values()];

for (const { file, expr, not } of distinct) {
  test(`${file}: ${expr} ${not ? 'NOT ' : ''}IN keeps the same rows as an unchunked list`, () => {
    const json = /json_extract/i.test(expr);
    const lhs = overOneColumn(expr).sql;
    for (const type of json ? ['TEXT'] : ['INTEGER', 'TEXT', '']) {
      const db = new DatabaseSync(':memory:');
      db.exec(`CREATE TABLE t (id INTEGER PRIMARY KEY, v ${type})`);
      const add = db.prepare('INSERT INTO t (v) VALUES (?)');
      const key = (i: number) => (type === 'INTEGER' ? i : `k${i}`);
      // Rows past the list, one of them NULL, must fall on the same side of both forms.
      for (let i = 1; i <= MANY * 2; i++) add.run(json ? JSON.stringify({ uid: key(i) }) : key(i));
      add.run(null);
      for (let i = 1; i <= 5; i++) add.run(json ? JSON.stringify({ uid: String(i) }) : String(i));
      // The list holds what the expression itself makes of the first rows, so it matches them.
      const keys = (db.prepare(`SELECT ${lhs} AS k FROM t ORDER BY id LIMIT ${MANY}`).all() as { k: string | number }[]).map((r) => r.k);
      const digits = Array.from({ length: MANY }, (_, i) => i + 1);
      const lists: (string | number)[][] = [keys, digits, digits.map(String), []];
      for (const list of lists) {
        const plain = db.prepare(`SELECT id FROM t WHERE ${lhs} ${not ? 'NOT ' : ''}IN (${list.map(() => '?').join(', ')}) ORDER BY id`).all(...list);
        const bound = db.prepare(`SELECT id FROM t WHERE ${lhs} ${not ? 'NOT ' : ''}${LIST} ORDER BY id`).all(jsonList(list));
        assert.deepEqual(bound, plain, `${type || 'untyped'} column, ${list.length} values from ${list[0]}`);
      }
      const kept = db.prepare(`SELECT COUNT(*) AS n FROM t WHERE ${lhs} ${LIST}`).get(jsonList(keys)) as { n: number };
      assert.ok(kept.n >= MANY && kept.n < MANY * 2, 'the list matches its own rows, so the comparison is not of two empty reads');
      db.close();
    }
  });
}
