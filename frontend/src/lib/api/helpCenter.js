// D603 — the Help Center's weekly guide views and yes/no answers. A guide is
// addressed by its anchor, `<area>/<guide>`. Worker: routes/help_center.ts.
import { request } from '../api.js';

const part = (anchor, i) => encodeURIComponent(String(anchor || '').split('/')[i] || '');

export const helpCenterApi = {
  // Counts once per member per guide per day; the reply says whether it did.
  recordView: (anchor) => request(`/help/guides/${part(anchor, 0)}/${part(anchor, 1)}/view`, { method: 'POST' }),
  popular: ({ days = 7, limit = 4 } = {}) =>
    request(`/help/popular?days=${encodeURIComponent(days)}&limit=${encodeURIComponent(limit)}`),
  myFeedback: (anchor) => request(`/help/guides/${part(anchor, 0)}/${part(anchor, 1)}/feedback`),
  // `missing` is sent only with a "no".
  saveFeedback: (anchor, answer, missing) => request(`/help/guides/${part(anchor, 0)}/${part(anchor, 1)}/feedback`, {
    method: 'PUT',
    body: JSON.stringify(answer === 'no' && missing ? { answer, missing } : { answer }),
  }),
  // Admin: per-guide yes/no counts and each "what was missing", no member identity.
  adminFeedback: () => request('/admin/help/feedback'),
  // D6861: a search that found no guide. The Worker keeps the query with no
  // member, withholds one that looks like an email address or an account number.
  recordSearchMiss: (query) => request('/help/search-misses', { method: 'POST', body: JSON.stringify({ query }) }),
  // D7514: stores the search a "with Eadwyn" control is about to run on, and returns its id. Runs nothing.
  ask: ({ query, cameFrom = null, guides = [] }) => request('/help/asks', {
    method: 'POST', body: JSON.stringify({ query, guides, ...(cameFrom ? { came_from: cameFrom } : {}) }),
  }),
  // Admin: the searches that found nothing over the last N days, most searched first.
  adminSearchMisses: ({ days = 30 } = {}) => request(`/admin/help/search-misses?days=${encodeURIComponent(days)}`),
};
