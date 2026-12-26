/** Atomic claim metadata. Invalid metadata is expired, never a valid holder. */
export function claimRef(issue) {
  if (!/^[1-9]\d*$/.test(String(issue))) throw new Error('issue must be a positive integer');
  return `refs/heads/claim/${issue}`;
}
/** D5580 part 10: the longest lifespan a holder may estimate, in hours (90 days). */
export const MAX_ESTIMATE_HOURS = 2160;
// D5580 part 10: `estimateHours` is the holder's optional guess, from the first claim to done. It never expires a claim.
// D7259: `batch` marks a member tracker's ref that a remediation batch claim wrote; release of that batch removes it.
export function claimMessage({ issue, slot, agent, session, at = new Date(), ttlHours = 24, batch, estimateHours }) {
  claimRef(issue);
  if (![slot, agent, session].every(v => typeof v === 'string' && v.length > 0 && v.length <= 200)) throw new Error('slot, agent and session required');
  const createdAt = new Date(at).toISOString();
  if (!(Number.isFinite(ttlHours) && ttlHours > 0 && ttlHours <= 168)) throw new Error('invalid TTL');
  if (batch !== undefined) claimRef(batch);
  if (estimateHours !== undefined && !(Number.isFinite(estimateHours) && estimateHours > 0 && estimateHours <= MAX_ESTIMATE_HOURS)) throw new Error(`invalid estimate: more than 0 and at most ${MAX_ESTIMATE_HOURS} hours`);
  return JSON.stringify({ version: 1, issue: Number(issue), slot, agent, session, at: createdAt, ttlHours,
    ...(batch === undefined ? {} : { batch: Number(batch) }), ...(estimateHours === undefined ? {} : { estimateHours }) });
}
export function parseClaim(message) {
  try {
    const value = JSON.parse(message);
    if (value?.version !== 1) return null;
    claimMessage(value);
    return value;
  } catch { return null; }
}
export function isExpired(claim, now = Date.now()) {
  return !claim || !parseClaim(JSON.stringify(claim)) || new Date(now).getTime() >= Date.parse(claim.at) + claim.ttlHours * 3600000;
}
