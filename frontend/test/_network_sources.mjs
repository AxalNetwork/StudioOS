/**
 * D11056 (#11056): the Network overview's combined read, for tests that answer the nine reads by their own addresses.
 *
 * `NETWORK_PATHS` is the Worker's `SOURCES` (routes/network_overview_sources.ts); `network_overview_sources_11056.test.ts`
 * holds the two equal. `networkLines(url, answer)` is the body for a combined request: `answer(path)` gives
 * `{ status, body }` for each source asked for. Null for any other address.
 */
export const NETWORK_PATHS = {
  book: '/api/contacts/book',
  followUps: '/api/contacts/book/follow-ups-due?limit=3',
  summary: '/api/relationships/summary',
  pending: '/api/relationships/intro-requests?status=pending',
  accepted: '/api/relationships/intro-requests?status=accepted',
  made: '/api/relationships/intro-requests?status=made',
  propositions: '/api/introductions/propositions?status=pending',
  contacts: '/api/contacts',
  activity: '/api/relationships/activity?limit=5',
};
export async function networkLines(url, answer) {
  const u = new URL(url, 'http://unit.test');
  if (u.pathname !== '/api/network-overview/sources') return null;
  const lines = await Promise.all(u.searchParams.get('keys').split(',').map(async (source) => JSON.stringify({ source, ...(await answer(NETWORK_PATHS[source])) })));
  return `${lines.join('\n')}\n`;
}
