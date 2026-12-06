// D9831 (#9831) — remove one of the caller's notifications, permanently
// (`DELETE /api/notifications/:id`). Answers `{ deleted: 1 }`, or
// `{ deleted: 0 }` when it was already gone; a 503 `notifications_unreadable`
// means nothing was removed.
import { request } from '../api.js';

export const notificationRemovalApi = {
  remove: (id) => request(`/notifications/${encodeURIComponent(id)}`, { method: 'DELETE' }),
};
