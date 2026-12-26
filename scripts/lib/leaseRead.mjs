/**
 * D5580 part 9 (#5580): the read-only adapter for Merge Control's fenced issue leases (D5618). It asks
 * `GET /claims?issues=…` once, checks the answer and joins each lease to its WorkIntent; tested in
 * `leaseRead.test.mjs`.
 *
 * It never acquires, renews or releases a lease, and it blocks nothing. A state it cannot establish keeps its own
 * name, so a missing lease is never confused with a lease that was not read:
 *   not configured  no address or no read token was given to the scan; no request is made
 *   not read        configured, but this issue was not asked about
 *   unreadable      Merge Control refused, failed, or answered in a shape this file does not know
 *   none            read: nobody holds a lease on the issue (never taken, or released)
 *   expired         read: the last lease passed its expiry on Merge Control's own clock
 *   held            read: a live lease, held by the claim's slot or by a holder that names no slot
 *   fenced          read: a live lease held by another slot, so the claim's holder is fenced out
 */
import { canonicalSlot } from './notificationRouting.mjs';

export const LEASE_ROUTE = '/claims';
/** Merge Control answers for at most this many issues per request (`merge-control/src/index.ts`). */
export const MAX_LEASE_ISSUES = 50;
const MAX_BODY = 64 * 1024;
const ADMIN_SLOT = 'chatgptpro';
const iso = ms => new Date(ms).toISOString();
const natural = n => Number.isSafeInteger(n) && n >= 0;
/** Milliseconds a Date can hold, so a wild number is a malformed row and never throws. */
const instant = n => Number.isSafeInteger(n) && n > 0 && n <= 8.64e15;

/** The two settings, checked. The address must be a bare https origin: the token is sent to it and nowhere else. */
export function leaseConfig({ url, token } = {}) {
  const missing = [!url && 'MERGE_CONTROL_URL', !token && 'MERGE_CONTROL_LEASE_READ_TOKEN'].filter(Boolean);
  if (missing.length) return { ok: false, reason: `${missing.join(' and ')} not set, so Merge Control was not asked` };
  let parsed;
  try { parsed = new URL(url); } catch { parsed = null; }
  if (parsed?.protocol !== 'https:' || parsed.username || parsed.password || parsed.pathname !== '/' || parsed.search || parsed.hash) {
    return { ok: false, reason: 'MERGE_CONTROL_URL is not a bare https origin, so Merge Control was not asked' };
  }
  return { ok: true, origin: parsed.origin };
}

function validRow(row) {
  if (!row || !Number.isSafeInteger(row.issue) || !natural(row.counter)) return false;
  if (row.lease === null) return true;
  const l = row.lease;
  // D5618 gives a new lease the counter's own value, so any other pair is not an answer this file knows.
  return typeof l === 'object' && typeof l.holder === 'string' && l.holder.length > 0 && instant(l.expiresAt)
    && l.fence >= 1 && l.fence === row.counter;
}

/** `{ at, claims: [{ issue, counter, lease }] }` for exactly the issues asked, or null. */
export function parseLeases(body, asked) {
  if (!instant(body?.at) || !Array.isArray(body.claims) || !body.claims.every(validRow)) return null;
  const leases = new Map(body.claims.map(row => [row.issue, row]));
  if (leases.size !== body.claims.length || leases.size !== asked.length || !asked.every(n => leases.has(n))) return null;
  return { at: body.at, leases };
}

/** One bounded GET. Never throws, never retries, and its reasons never carry the address, the token or the body. */
export async function readLeases(issues, { url, token, fetchImpl = fetch, timeoutMs = 10000 } = {}) {
  const config = leaseConfig({ url, token });
  if (!config.ok) return { status: 'not configured', reason: config.reason };
  const asked = [...new Set(issues)].filter(n => Number.isSafeInteger(n) && n > 0).slice(0, MAX_LEASE_ISSUES);
  if (!asked.length) return { status: 'not read', reason: 'no claimed issue to ask Merge Control about' };
  const unreadable = reason => ({ status: 'unreadable', reason });
  let text;
  try {
    const res = await fetchImpl(`${config.origin}${LEASE_ROUTE}?issues=${asked.join(',')}`, {
      method: 'GET', redirect: 'error', signal: AbortSignal.timeout(timeoutMs), headers: { authorization: `Bearer ${token}`, accept: 'application/json' },
    });
    if (res.status === 401 || res.status === 403) return unreadable('Merge Control refused the lease read token');
    if (res.status !== 200) return unreadable(`Merge Control answered HTTP ${Number(res.status)}`);
    text = await res.text();
  } catch { return unreadable('Merge Control did not answer'); }
  let parsed = null;
  try { if (text.length <= MAX_BODY) parsed = parseLeases(JSON.parse(text), asked); } catch { /* malformed: reported below */ }
  return parsed ? { status: 'read', ...parsed } : unreadable('Merge Control answered in a shape the scan does not know');
}

/** The slot a lease holder names first (`S14`, `slot:S14/agent`, `S14 · agent`), or null. Merge Control's holder is free text. */
export function holderSlot(holder) {
  const first = /^(?:slot:)?([A-Za-z0-9]+)(?=$|[\s:/])/.exec(String(holder ?? '').trim())?.[1] ?? '';
  return first.toLowerCase() === ADMIN_SLOT ? ADMIN_SLOT : canonicalSlot(first);
}

/** One intent's lease. The raw holder text is never copied: only the slot it names. */
export function leaseOf(row, slot, at) {
  if (!row.lease) {
    return { status: 'none', reason: row.counter ? `released; the last fence was ${row.counter}` : 'no lease was ever taken on this issue', lastFence: row.counter || null };
  }
  const by = holderSlot(row.lease.holder);
  const lease = { fence: row.lease.fence, expiresAt: iso(row.lease.expiresAt), holderSlot: by };
  // D5618's changeLease: live only while expiresAt is after now.
  if (row.lease.expiresAt <= at) return { status: 'expired', reason: 'the lease passed its expiry; its fence no longer admits a write', ...lease };
  if (by && by !== slot) return { status: 'fenced', reason: `${by} holds the live lease, so ${slot} is fenced out`, ...lease };
  return { status: 'held', reason: by ? `${slot} holds the live lease` : 'the lease holder names no slot, so it was not compared with the claim', ...lease };
}

/** Sets `lease` on each intent from one `readLeases` answer. Returns the section's own `leases` record. */
export function joinLeases(intents, answer) {
  for (const intent of intents) {
    const row = answer.status === 'read' ? answer.leases.get(intent.issue) : null;
    if (row) intent.lease = leaseOf(row, intent.holder.slot, answer.at);
    else if (answer.status === 'read') intent.lease = { status: 'not read', reason: `past the ${MAX_LEASE_ISSUES} issues one lease read covers` };
    else intent.lease = { status: answer.status, reason: answer.reason };
  }
  return answer.status === 'read' ? { status: 'read', reason: null, at: iso(answer.at) } : { status: answer.status, reason: answer.reason, at: null };
}
