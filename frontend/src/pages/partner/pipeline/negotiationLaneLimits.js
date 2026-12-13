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

export function parseLaneLimit(input) {
  const value = Number(input);
  return /^[0-9]+$/.test(input.trim()) && Number.isSafeInteger(value) ? value : undefined;
}

export function laneLimitChange(receipt) {
  if (typeof receipt?.set_at !== 'string' || !Number.isFinite(Date.parse(receipt.set_at))) return null;
  return { set_at: receipt.set_at, set_by_name: receipt.set_by_name ?? null };
}
