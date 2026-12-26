/**
 * D10629 (#10629): the setup checklist, on cloudflare-worker/src/routes/onboarding_setup.ts at /api/onboarding.
 *   setup({context, venture})  GET /onboarding/setup → { setup, contexts }
 * The wizard reads a role's saved draft through `api.onboardingGetProgress(flow)`.
 */
import { request } from '../api.js';

export const onboardingSetupApi = {
  setup: ({ context, venture } = {}) => {
    const q = new URLSearchParams();
    if (context) q.set('context', context);
    if (venture != null) q.set('venture', String(venture));
    const query = q.toString();
    return request(`/onboarding/setup${query ? `?${query}` : ''}`);
  },
};
