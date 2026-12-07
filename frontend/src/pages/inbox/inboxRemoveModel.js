/**
 * D9831 (#9831, N3 to N5) — the rules behind Remove on `/inbox`, with no React:
 * Eadwyn's batch proposal, and the batch run that removes one notice at a time.
 *
 * THE PROPOSAL IS A RULE, NOT A MODEL RUN. It offers the read notices of one
 * kind older than a number of days (30 by default), the kind with the most
 * such notices first. Unread notices are never offered. It removes nothing:
 * Accept only opens the review sheet, and the member removes from there.
 */
export const AGE_CHOICES = [30, 60, 90];
const DAY = 86_400_000;

const isOld = (n, days, now) => {
  const t = Date.parse(n?.created_at || '');
  return Number.isFinite(t) && now - t > days * DAY;
};

/** The read notices older than `days`, by kind, as `{ kind: [ids] }`. */
export function oldReadByKind(items, days = 30, now = Date.now()) {
  const out = {};
  for (const n of items || []) {
    if (!n?.read_at || !isOld(n, days, now)) continue;
    (out[n.type] ||= []).push(n.id);
  }
  return out;
}

/**
 * The proposal for `{ kind, days }`, or for the kind with the most matches when
 * `kind` is not given. Null when nothing matches. `ids` is in list order.
 */
export function proposalFor(items, { kind = null, days = 30 } = {}, now = Date.now()) {
  const byKind = oldReadByKind(items, days, now);
  let chosen = kind;
  if (!chosen) {
    const ranked = Object.entries(byKind).sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]));
    chosen = ranked[0]?.[0] ?? null;
  }
  const ids = chosen ? byKind[chosen] || [] : [];
  return ids.length ? { kind: chosen, days, ids } : null;
}

/**
 * Remove `ids` one at a time with `removeOne(id)`, which resolves to
 * `'removed'`, `'gone'` (already removed elsewhere) or `'failed'`, or throws
 * (read as failed). `onStep(id, outcome)` hears each answer before the next is
 * sent; `shouldStop()` is asked before each send ("Stop after this one").
 * Returns `{ outcomes: { id: outcome }, removed, failed, stopped }`; ids never
 * sent are absent from `outcomes`.
 */
export async function runBatch(ids, removeOne, { onStep = () => {}, shouldStop = () => false } = {}) {
  const outcomes = {};
  let stopped = false;
  for (const id of ids) {
    if (shouldStop()) { stopped = true; break; }
    let outcome;
    try { outcome = await removeOne(id); } catch { outcome = 'failed'; }
    if (outcome !== 'removed' && outcome !== 'gone') outcome = 'failed';
    outcomes[id] = outcome;
    onStep(id, outcome);
  }
  const vals = Object.values(outcomes);
  return {
    outcomes,
    removed: vals.filter((o) => o !== 'failed').length,
    failed: Object.keys(outcomes).filter((id) => outcomes[id] === 'failed').map((id) => (typeof ids[0] === 'number' ? Number(id) : id)),
    stopped,
  };
}

/** The answer of `DELETE /api/notifications/:id` as an outcome. */
export function removalOutcome(res) {
  return Number(res?.deleted) > 0 ? 'removed' : 'gone';
}
