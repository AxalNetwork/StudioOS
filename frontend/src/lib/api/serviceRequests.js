/** Catalogue requests, from both ends: the ones I sent and the ones made to my firm (#11284). */
import { request } from '../api.js';

export const serviceRequestsApi = {
  list: (side, page = 1) => request(`/services/requests?side=${encodeURIComponent(side)}&page=${encodeURIComponent(page)}`),
};
