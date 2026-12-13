// D9835 (#9835) — a ✦ page control: its price after the press, then its run, which files one proposal.
// Worker: routes/rail_run.ts (`services/ai/pageControls.ts` registers the controls). Caller only.
//   POST /api/ai/rail/quote { page, control, space: { scope: 'company'|'project', id }, record?, model? }
//     → { ok, quote: { uid, page, control, label, space: { scope, id, name }, record: { type, id },
//                      model, hold_microusd, expires_at } }
//   POST /api/ai/rail/run { page, option: 'control:<key>', quote: <uid>, space: { scope, id } }
//     → the run's events (meta, guard, done); `done` carries `proposals`, `dropped` and `space`.
//     409 quote_required / quote_stale (press again), 409 space_changed (the member switched space).
// Accept, Edit and Discard are `POST /api/ai/rail/proposals/:uid/decide` (railProposals.js).
import { request } from '../api.js';
import { fillsApi } from './fills.js';

export const railControlsApi = {
  quote: ({ page, control, space, record = null, model = null }) =>
    request('/ai/rail/quote', {
      method: 'POST',
      body: JSON.stringify({ page, control, space, ...(record != null ? { record } : {}), ...(model ? { model } : {}) }),
    }),
  run: ({ page, control, quote, space }) => fillsApi.run({ page, option: `control:${control}`, quote, space }),
};
