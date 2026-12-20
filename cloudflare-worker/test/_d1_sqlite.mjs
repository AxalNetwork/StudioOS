/**
 * A D1 binding backed by a real database.
 *
 * The LP route tests used to stub D1 by matching on SQL TEXT — a chain of
 * `if (sql.includes('and user_id'))` branches, each returning a hand-built row
 * set. That worked while the queries were frozen, and it stopped working the
 * moment the ownership predicate moved into `lpMembershipScope`: every branch
 * missed, every route got `[]`, and five IDOR tests went red without a single
 * behavioural change.
 *
 * Retuning those string matchers would have made the suite green and hollow.
 * A text-matching stub cannot tell a correct predicate from an incorrect one —
 * it only knows which strings it was taught. So the tests that guard against
 * serving another tenant's capital calls would have been asserting that a
 * query *looks* a certain way, which is exactly the property nobody cares
 * about.
 *
 * This runs the SQL. `node:sqlite` speaks the same dialect D1 does (D1 IS
 * SQLite), so the route's real query, with its real binds, decides which rows
 * come back. A scoping regression now fails these tests because the wrong rows
 * are returned, not because a substring moved.
 *
 * Surface implemented: the subset the worker actually uses —
 *   prepare(sql).bind(...).all() / .first() / .run(), and batch().
 */
import { DatabaseSync } from 'node:sqlite';

/**
 * WHY `meta` MATTERS HERE. lpClaim reads `meta.changes` to decide whether to
 * log a link, and `routes/customer_chat.ts:229` reads `meta.last_row_id` to key
 * the message it writes to the thread it has just created (D190: with the field
 * absent the message bound a null `thread_id` and every call still resolved).
 *
 * D517 — A WRITE WITH `RETURNING` IS COUNTED FROM ITS ROWS. Up to Node 22.15,
 * `StatementSync.run()` stepped a RETURNING statement once and stopped at its
 * first row, so `run().changes` was the PREVIOUS statement's count, and a batch
 * of `INSERT OR IGNORE … RETURNING` lines could report 0 for a line that wrote.
 * `all()` steps to completion on every Node, and RETURNING emits one row per row
 * written, so the row count IS the change count — for an ignored insert, zero.
 */
const RETURNING = /\bRETURNING\b/i;

/**
 * #10417 — ONE STATEMENT, ONE ANSWER, IN D1'S SHAPE.
 *
 * Every call (`all`, `first`, `run`, and each statement of a `batch`) runs through
 * `execute`, which steps the statement to completion and returns what a local D1
 * returns: `{ success, results, meta }`. `d1_sqlite_contract.test.ts` holds each of
 * these against Miniflare's D1:
 *
 * - `results` holds the rows of a read on every call, `run()` and `batch()`
 *   included; a write without RETURNING gives `[]`. `batch()` used to return
 *   write metadata and no rows for a SELECT.
 * - `meta.changes` counts the rows this statement wrote, from SQLite's own
 *   counters: 0 for a read (node:sqlite's `run()` repeated the previous write's
 *   count), the RETURNING rows for a RETURNING write (D517).
 * - `meta.last_row_id` is the connection's last insert rowid, as D1 reports it on
 *   every statement; `meta.changed_db` is whether the statement wrote anything.
 *
 * Not modelled, and named in the contract test: `rows_read`, `rows_written`,
 * `total_attempts`, `duration` and the served-by fields; and the error text, which
 * D1 wraps (`D1_ERROR: no such column: x at offset 7: SQLITE_ERROR`) where this
 * gives SQLite's own message (`no such column: x`). Code that tests an error by a
 * substring of SQLite's message behaves the same on both.
 * Rows are node:sqlite's null-prototype objects, where D1's are plain objects:
 * they compare equal by value, not under `deepStrictEqual` against a literal.
 */
const counters = new WeakMap();
function stats(db) {
  let st = counters.get(db);
  if (!st) counters.set(db, (st = db.prepare('SELECT total_changes() AS total, changes() AS changes, last_insert_rowid() AS last')));
  return st.get();
}
function execute(db, stmt, sql, binds) {
  const before = stats(db).total;
  // Run once. A failed statement is never retried: SQLite has reset changes()
  // by then, so a retry of `INSERT … WHERE changes() = 1` would write nothing
  // and succeed where D1 fails the batch.
  const rows = stmt.all(...binds);
  const after = stats(db);
  const wrote = Number(after.total) > Number(before);
  const changes = RETURNING.test(sql) ? rows.length : wrote ? Number(after.changes) : 0;
  return { success: true, results: rows, meta: { changes, last_row_id: Number(after.last ?? 0), changed_db: wrote } };
}

/**
 * Wrap a database this caller already built. `makeD1` applies one blob of DDL
 * and is the common case; a fixture assembled statement by statement — the
 * baseline plus every post-cutoff migration, each in its own try/catch — has
 * no such blob, so it builds the DatabaseSync itself and binds it here rather
 * than growing a second copy of the binding below.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @returns {object} the D1 binding surface the worker uses
 */
export function d1Over(db) {
  return {
    prepare(sql) {
      // Prepared lazily: a statement the route builds but never binds (or one
      // referencing a table this fixture omits) must not throw at prepare
      // time, because the routes wrap several reads in try/catch and treat a
      // throw as "table absent", which would silently pass the wrong test.
      let stmt = null;
      const get = () => (stmt ??= db.prepare(sql));
      // #10417: bind() returns a NEW statement holding its own parameters, as
      // D1's does; the template is never changed. It used to store them on the
      // one prepared object and return it, so `s.bind(1)` then `s.bind(2)` ran
      // both with 2 (two writes from one template in one batch hit a UNIQUE key).
      const statement = (binds) => {
        const run = () => execute(db, get(), sql, binds);
        return {
          bind: (...a) => statement(a),
          all: async () => run(),
          first: async (col) => {
            const row = run().results[0];
            if (row === undefined) return null;
            return col === undefined ? row : row?.[col] ?? null;
          },
          run: async () => run(),
          // The same answer as `run()`, synchronously — `batch` needs every
          // statement to execute before control returns to the event loop.
          runSync: run,
        };
      };
      return statement([]);
    },
    // ONE TRANSACTION, LIKE D1 (D370). D1 runs a batch as a single
    // transaction: every statement or none, and nothing from another request
    // lands between them. This used to `await` each statement in turn, so two
    // batches in flight at once interleaved statement by statement — a
    // fixture looser than production, which let a test "prove" a race that D1
    // cannot have, and could not prove the absence of one it can. Each
    // statement now runs synchronously inside a savepoint, so no other
    // request's code can run until the batch has committed or rolled back.
    // Each answer is the statement's own, rows included, in order (#10417).
    async batch(stmts) {
      const list = stmts || [];
      db.exec('SAVEPOINT d1_batch');
      try {
        const out = list.map((s) => s.runSync());
        db.exec('RELEASE d1_batch');
        return out;
      } catch (e) {
        db.exec('ROLLBACK TO d1_batch');
        db.exec('RELEASE d1_batch');
        throw e;
      }
    },
    async exec(sql) { db.exec(sql); return { count: 0, duration: 0 }; },
  };
}

/**
 * #10417: inject a fault into a statement. `patch(st)` runs on `st` AND on every
 * statement bind() makes from it, so an `all`, `first` or `run` the test replaces
 * is the one the Worker calls (the Worker binds before it runs). Replacing a method
 * on the prepared statement alone no longer reaches it: bind() returns a new
 * statement, as D1's does. `batch()` runs each statement directly and never calls
 * a patched method, as before.
 *
 * @param {any} st  a statement from `prepare`
 * @param {(st: any) => void} patch  mutates the statement it is given
 * @returns {any} `st`
 */
export function patchStatement(st, patch) {
  const bind = st.bind;
  st.bind = (...a) => patchStatement(bind(...a), patch);
  patch(st);
  return st;
}

/**
 * The same for every statement a binding prepares: `patch(sql, st)`.
 *
 * @param {object} DB  a binding from `d1Over` or `makeD1`
 * @param {(sql: string, st: any) => void} patch
 * @returns {object} a binding whose `prepare` applies `patch`
 */
export function onStatements(DB, patch) {
  const prepare = DB.prepare.bind(DB);
  return { ...DB, prepare: (sql) => patchStatement(prepare(sql), (st) => patch(sql, st)) };
}

/**
 * @param {string} schema  DDL applied once at construction.
 * @param {string} [seed]  Optional INSERTs.
 * @returns {{ DB: object, db: import('node:sqlite').DatabaseSync }}
 */
export function makeD1(schema, seed = '') {
  const db = new DatabaseSync(':memory:');
  db.exec(schema);
  if (seed) db.exec(seed);
  return { DB: d1Over(db), db };
}
