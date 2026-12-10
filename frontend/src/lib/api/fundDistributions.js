// D6239 (#6239) — a fund's distributions, for its GP of record (routes/funds.ts).
//
// `list` reads the fund's distribution lines (paid, pending and failed).
// `preview` returns the split the job will run, and writes nothing; it is
// fundAdminApi's one request (D714), not a second copy of it.
// `execute` records one distribution: the body carries `idempotency_key`
// (D9757), one key per confirmation, resent unchanged on every retry of that
// confirmation, so a second press or a retry after a timeout answers the
// first receipt instead of paying twice. `markPaid` moves one pending line to
// paid; a second call is refused 409. The Worker decides who may do each;
// a missing fresh step-up is answered by `request`'s Authenticate prompt,
// which resends the same request, key included.
import { request } from '../api.js';
import { fundAdminApi } from './fundAdmin.js';

export const fundDistributionsApi = {
  list: (fundId) => request(`/funds/distributions?fund_id=${encodeURIComponent(fundId)}`),
  preview: (fundId, proceedsCents) => fundAdminApi.distributionPreview(fundId, proceedsCents),
  execute: ({ fundId, proceedsCents, idempotencyKey }) =>
    request('/funds/distributions/execute', {
      method: 'POST',
      body: JSON.stringify({ fund_id: fundId, proceeds_cents: proceedsCents, idempotency_key: idempotencyKey }),
    }),
  markPaid: (distributionId) =>
    request(`/funds/distributions/${encodeURIComponent(distributionId)}/mark-paid`, { method: 'POST', body: '{}' }),
};
