/**
 * D10431: a D1 stand-in that refuses what D1 refuses. `node:sqlite` binds thousands
 * of parameters in one statement; D1 binds at most 100 and fails the query. Wrap a
 * test's D1 in this to make a list that outgrew the limit fail here too.
 */
export const D1_LIMIT = 100;

export function withBoundLimit(d1) {
  return {
    ...d1,
    prepare(sql) {
      const stmt = d1.prepare(sql);
      const bind = stmt.bind.bind(stmt);
      stmt.bind = (...values) => {
        if (values.length > D1_LIMIT) throw new Error(`D1_ERROR: too many SQL variables (${values.length})`);
        return bind(...values);
      };
      return stmt;
    },
  };
}
