/** Reopening an advisor's own blocked hours (D11250): `{ slot_id }`, or the `{ from, until }` a block takes. */
import { request } from '../api.js';

export const advisorSlotsApi = {
  unblock: (data) => request('/advisors/me/slots/unblock', { method: 'POST', body: JSON.stringify(data) }),
};
