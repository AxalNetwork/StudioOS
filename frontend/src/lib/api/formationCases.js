/**
 * D6703 (#6703): HQ intake cases and immutable answer sets; new-company intake creates the venture through the existing project route first.
 * D6704 (#6704), read by D6708's founder flow: `options` (GET /:uid/options[?open=form_key]) answers the rule output and a
 * suggestion_uid + notice_hash, or 403 `options_off` while the launch flag is off; `choose` (POST /:uid/choice) records the founder's choice.
 * D9663 (#9663), read by D6708 part 2: `optionsSwitch` (GET /api/formation/options-switch) → `{ on }`, the global launch row
 * only; `advance` (POST /:uid/details or /:uid/quoted, body `{ revision }` plus `quote_uid` for quoted) moves the founder's case.
 */
import { request } from '../api.js';

const FOUNDER_STEPS = Object.freeze(['details', 'quoted']);

export const formationCasesApi = {
  async createForNewCompany(projectInput) {
    const project = await request('/projects', { method: 'POST', body: JSON.stringify(projectInput) });
    try {
      const intake = await formationCasesApi.create({ project_id: project.id, intent: 'new_company' });
      return { ...intake, project };
    } catch (error) {
      // Retain the created subject so a retry resumes it instead of creating another venture.
      error.projectId = project.id;
      throw error;
    }
  },
  create: (subject) => request('/formation/cases', { method: 'POST', body: JSON.stringify(subject) }),
  get: (uid) => request(`/formation/cases/${encodeURIComponent(uid)}`),
  saveAnswers: (uid, answers, revision) => request(`/formation/cases/${encodeURIComponent(uid)}/answers`, {
    method: 'POST', body: JSON.stringify({ answers, revision }),
  }),
  options: (uid, open = null) => request(`/formation/cases/${encodeURIComponent(uid)}/options${open ? `?open=${encodeURIComponent(open)}` : ''}`),
  choose: (uid, body) => request(`/formation/cases/${encodeURIComponent(uid)}/choice`, { method: 'POST', body: JSON.stringify(body) }),
  // `to` is `details` or `quoted`, the two steps formation_cases.ts mounts in one loop (D9663).
  advance: (uid, to, body) => {
    if (!FOUNDER_STEPS.includes(to)) throw new Error('A case moves to details or quoted.');
    return request(`/formation/cases/${encodeURIComponent(uid)}/${to}`, { method: 'POST', body: JSON.stringify(body) });
  },
  optionsSwitch: () => request('/formation/options-switch'),
};
