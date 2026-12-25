export function readLaneLimit(limits, stage) {
  const value = limits?.[stage];
  if (value === null || (Number.isSafeInteger(value) && value >= 0)) return value;
  return undefined;
}

export function laneLimitSummary(count, limit, { complete, companySelected, companyName }) {
  const firmLimit = limit === null ? 'no firm limit'
    : limit === undefined ? 'firm limit unavailable' : `firm limit ${limit}`;
  if (!complete) return { text: `Unreadable · ${firmLimit}` };
  if (companySelected) {
    const scope = companyName ? `for ${companyName}` : 'across the firm';
    return { text: `${count} ${scope} · ${firmLimit}` };
  }
  if (limit === undefined) return { text: String(count) };
  if (limit === null) return { text: `${count} · no limit` };
  const text = `${count} of ${limit}`;
  if (count > limit) return { text: `${text} · ${count - limit} over`, mark: 'Over' };
  if (limit === 0) return { text: `${text} · no capacity` };
  if (count === limit) return { text, mark: 'Full' };
  return { text };
}

/**
 * PP-14: a stage on the phone's selector, drawn "7/5 ▲" and read "7 of 5, 2 over".
 * It compares a count with a limit only where the lane header does, so a selected
 * company, an unfinished read and an unreadable limit leave the count alone.
 */
export function laneLimitChoice(count, limit, scope) {
  if (!scope.complete) return { text: '', label: 'count unavailable' };
  if (scope.companySelected || limit === undefined) return { text: String(count), label: String(count) };
  const { text, mark } = laneLimitSummary(count, limit, scope);
  const label = text.replaceAll(' · ', ', ');
  return {
    text: limit === null ? String(count) : `${count}/${limit}`,
    label: mark === 'Full' ? `${label}, full` : label,
    mark,
  };
}

export function parseLaneLimit(input) {
  const value = Number(input);
  return /^[0-9]+$/.test(input.trim()) && Number.isSafeInteger(value) ? value : undefined;
}

export function laneLimitChange(receipt) {
  if (typeof receipt?.set_at !== 'string' || !Number.isFinite(Date.parse(receipt.set_at))) return null;
  return { set_at: receipt.set_at, set_by_name: receipt.set_by_name ?? null };
}

/**
 * #9817 (PP-13; #9819's `wip_limit_changes`): the sheet's line about who last
 * changed a lane's limit, or null when there is nothing to say.
 *
 * - No change row and a stored limit: a legacy limit set before #9819, so
 *   PP-13's "Not recorded · who set it". No setter or date is invented.
 * - No change row and no limit: never set, so nothing is drawn.
 * - A change row with no limit: the limit was cleared by that person at that
 *   time, so "Cleared", not "Set".
 * - A change row whose `set_by_name` is null: the editor's account is gone.
 *   The recorded time stays and the name reads Not recorded.
 */
export function laneLimitAttribution(change, limit) {
  if (!change) return limit == null ? null : { kind: 'legacy', text: 'Not recorded · who set it' };
  const verb = limit === null ? 'Cleared' : 'Set';
  return {
    kind: limit === null ? 'cleared' : 'set',
    verb,
    at: change.set_at,
    text: change.set_by_name ? `${verb} by ${change.set_by_name}` : `Not recorded · who ${verb.toLowerCase()} it`,
  };
}
