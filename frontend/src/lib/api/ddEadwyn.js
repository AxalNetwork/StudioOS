// D6885 (#6885) — Eadwyn on a diligence case. Worker: routes/dd_rail_run.ts (D6884). Caller only.
//   POST /api/ai/rail/run { page: 'Due diligence', option, case_uid, section_id?, mode? }
//     dd:summary, dd:request_drafts, dd:memo_draft, dd:section_summary
//   POST /api/ai/rail/run { page: 'Due diligence', option: 'dd:answer_from_room', request_id, text? }
//     the subject's own run: the request names the case, so their page never holds its uid
//     → the run's events; `done` is { proposals: [{ uid, text, citations, … }], usage_log_id },
//       or none with { refusal: { code, message } }, { reason, message? } or { dropped: [{ why }] }
// Each proposal is decided through railProposalsApi, and deciding writes no case record.
import { fillsApi } from './fills.js';
import { railProposalsApi } from './railProposals.js';

/** The name D6884 files a case's runs under, and the page switch it reads. */
export const DD_RAIL_PAGE = 'Due diligence';

export const ddEadwynApi = {
  run: async (option, body) => {
    const events = await fillsApi.run({ page: DD_RAIL_PAGE, option, ...body });
    const done = events.find((e) => e.event === 'done')?.data;
    if (!done) throw new Error('Eadwyn could not be reached. Nothing was proposed.');
    return done;
  },
  list: (option, record) => railProposalsApi.list({ option, record }),
  decide: (uid, decision, payload) => railProposalsApi.decide(uid, decision, payload),
};
