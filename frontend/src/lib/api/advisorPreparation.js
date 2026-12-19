/** #10083 (D10083): a founder's preparation for one booked advisor session, read by its founder or advisor and written by its founder. */
import { request } from '../api.js';

export const advisorPreparationApi = {
  /** `{ booking_id, preparation: { state: 'recorded' | 'not_recorded', questions, materials, revision, updated_at } }`. */
  readBookingPreparation: (bookingId) => request(`/advisors/bookings/${encodeURIComponent(bookingId)}/preparation`),
  /** The founder only. `revision` is the one the read returned (0 when nothing was saved). */
  saveBookingPreparation: (bookingId, { revision, questions, materials }) => request(`/advisors/bookings/${encodeURIComponent(bookingId)}/preparation`, {
    method: 'PUT', body: JSON.stringify({ revision, questions, materials }),
  }),
};
