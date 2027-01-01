// D5944 — firm-owned advisory negotiation lane limits.
import { request } from '../api.js';

export const partnerNegotiationsApi = {
  setLaneLimit: (stage, limit) => request(
    `/partner/pipeline/negotiations/wip-limits/${encodeURIComponent(stage)}`,
    { method: 'PUT', body: JSON.stringify({ limit }) },
  ),
  // #9817: Eadwyn's suggested limits (`routes/partner_limit_drafts.ts`). Priced first; it writes no limit.
  limitDraft: () => request('/partner/pipeline/limit-drafts').then((r) => r?.proposal ?? null),
  limitDraftQuote: () => request('/partner/pipeline/limit-drafts/quote', { method: 'POST', body: '{}' }).then((r) => r?.quote),
  limitDraftRun: (quote) => request('/partner/pipeline/limit-drafts/run', {
    method: 'POST', body: JSON.stringify({ confirm_quote: quote?.confirm_quote }),
  }).then((r) => r?.proposal ?? null),
};
