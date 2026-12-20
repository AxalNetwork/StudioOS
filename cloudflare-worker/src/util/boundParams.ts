/**
 * D10431: D1 accepts at most 100 bound parameters in one statement. node:sqlite,
 * which the tests run on, accepts far more, so a list that grows past the limit
 * passes every test and fails only in production. Build a list from an array
 * with one of these two helpers, never with `ids.map(() => '?')` by hand;
 * `scripts/check-bound-params.mjs` fails CI on a new hand-built list.
 *
 * Which one:
 * - `boundChunks(ids, otherParams)` splits the list so each statement binds at
 *   most 100 parameters, counting the statement's other binds. Each chunk is its
 *   own statement, so it is correct only when the rows of the chunks simply add up:
 *   a lookup, an update or a delete by id. ORDER BY, LIMIT, COUNT, SUM and
 *   DISTINCT apply per chunk, not across the whole list, and NOT IN over chunks
 *   means something else entirely.
 * - `jsonList(ids)` binds the whole list as ONE parameter, read back with
 *   `IN (SELECT value FROM json_each(?))`. Use it when the statement must stay one
 *   query: ordering, a LIMIT, an aggregate across the list, or NOT IN.
 */

/** D1's per-statement limit on bound parameters. */
export const D1_MAX_BOUND_PARAMS = 100;

export type BoundChunk<T> = {
  /** This chunk's values, in their original order. */
  values: T[];
  /** `?, ?, …`, one per value, for `IN (${placeholders})`. Never empty. */
  placeholders: string;
};

/**
 * `ids` split so that each statement, binding `otherParams` parameters besides
 * the list, binds at most `D1_MAX_BOUND_PARAMS` in all. An empty list gives no
 * chunk at all, so no statement is built and no `IN ()` is written.
 */
export function boundChunks<T>(ids: readonly T[], otherParams = 0, max = D1_MAX_BOUND_PARAMS): BoundChunk<T>[] {
  if (!Number.isInteger(otherParams) || otherParams < 0) throw new RangeError('otherParams must be a whole number');
  const size = max - otherParams;
  if (size < 1) throw new RangeError(`A statement with ${otherParams} other parameters has no room for a list`);
  const out: BoundChunk<T>[] = [];
  for (let i = 0; i < ids.length; i += size) {
    const values = ids.slice(i, i + size);
    out.push({ values, placeholders: values.map(() => '?').join(', ') });
  }
  return out;
}

/**
 * The whole list as one bound parameter: `IN (SELECT value FROM json_each(?))`
 * with `jsonList(ids)` bound in its place. Values are numbers or strings; a
 * bigint or object would not round-trip through JSON, so it is refused.
 */
export function jsonList(ids: readonly (number | string)[]): string {
  for (const v of ids) {
    if (typeof v === 'number' ? !Number.isFinite(v) : typeof v !== 'string') throw new TypeError('jsonList takes finite numbers or strings');
  }
  return JSON.stringify(ids);
}

/** The SQL fragment `jsonList` is bound into. */
export const JSON_LIST_IN = 'IN (SELECT value FROM json_each(?))';
