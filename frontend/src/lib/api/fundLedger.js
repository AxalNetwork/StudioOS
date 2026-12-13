/** D628: a fund's ledger reads (`/api/fund-ledger`): the funds the caller administers, and one fund's ledger for a period. */
import { request } from '../api.js';
export const fundLedgerApi = {
  list: () => request('/fund-ledger'),
  read: (id, periodId) => request(`/fund-ledger/${id}${periodId ? `?period_id=${periodId}` : ''}`),
  accounts: (id) => request(`/fund-ledger/${id}/accounts`),
  addAccount: (id, body) => request(`/fund-ledger/${id}/accounts`, { method: 'POST', body: JSON.stringify(body) }),
  createPeriod: (id, body) => request(`/fund-ledger/${id}/periods`, { method: 'POST', body: JSON.stringify(body) }),
  feeTerms: (id) => request(`/fund-ledger/${id}/fee-terms`),
  recordFeeTerms: (id, body) => request(`/fund-ledger/${id}/fee-terms`, { method: 'POST', body: JSON.stringify(body) }),
  postEntry: (id, periodId, body) => request(`/fund-ledger/${id}/periods/${periodId}/entries`, { method: 'POST', body: JSON.stringify(body) }),
  accrueFee: (id, periodId, body) => request(`/fund-ledger/${id}/periods/${periodId}/fee-accrual`, { method: 'POST', body: JSON.stringify(body) }),
  recordExpense: (id, periodId, body) => request(`/fund-ledger/${id}/periods/${periodId}/expenses`, { method: 'POST', body: JSON.stringify(body) }),
  reconcile: (id, lineId, body) => request(`/fund-ledger/${id}/lines/${lineId}/reconcile`, { method: 'POST', body: JSON.stringify(body) }),
  setPeriodState: (id, periodId, body) => request(`/fund-ledger/${id}/periods/${periodId}/state`, { method: 'POST', body: JSON.stringify(body) }),
  history: (id) => request(`/fund-ledger/${id}/history`),
  renameAccount: (id, accountId, name) => request(`/fund-ledger/${id}/accounts/${accountId}`, { method: 'PATCH', body: JSON.stringify({ name }) }),
  retireAccount: (id, accountId) => request(`/fund-ledger/${id}/accounts/${accountId}/retire`, { method: 'POST' }),
  undoReconciliation: (id, lineId) => request(`/fund-ledger/${id}/lines/${lineId}/reconcile/undo`, { method: 'POST' }),
  /** D4812 part 3: assign (or, with null, remove) the fund's ledger administrator — the Super Admin's act. */
  setAdministrator: (id, userId) => request(`/fund-ledger/${id}/administrator`, { method: 'PUT', body: JSON.stringify({ user_id: userId }) }),
};
