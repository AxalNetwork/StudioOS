/**
 * D10629 (#10629): the setup checklist and one role's saved draft, on cloudflare-worker/src/routes/onboarding_setup.ts
 * and onboarding.ts at /api/onboarding.
 *   setup({context, venture})  GET /onboarding/setup → { setup, contexts }
 *   draft(flow)                GET /onboarding/progress?flow= → that role's saved answers, step and revision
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
  draft: (flow) => request(`/onboarding/progress?flow=${encodeURIComponent(flow)}`),
};
