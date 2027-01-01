/** D11056 (#11056): the founder Network overview's nine reads in one request (`routes/network_overview_sources.ts`), each answer handed over as it arrives. */
import { readSources } from '../sourceStream.js';

/** What the page reads, by the key each card uses. */
export const NETWORK_SOURCES = ['book', 'followUps', 'summary', 'pending', 'accepted', 'made', 'propositions', 'contacts', 'activity'];

export const networkOverviewApi = {
  /** One request for `keys`. Calls `onSource(source, error, value)` as each answers; throws when the request itself failed. */
  read: (keys, onSource, options) => readSources(`/network-overview/sources?keys=${keys.map(encodeURIComponent).join(',')}`, onSource, options),
};
