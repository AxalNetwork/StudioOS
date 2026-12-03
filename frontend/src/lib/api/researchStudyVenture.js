// D7722: the study owner's demand evidence and entry plan for the study's linked venture.
import { request } from '../api.js';

export const researchStudyVentureApi = {
  demand: uid => request(`/research/projects/${encodeURIComponent(uid)}/study/venture/demand`),
  entryPlan: uid => request(`/research/projects/${encodeURIComponent(uid)}/study/venture/entry-plan`),
};
