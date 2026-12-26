/** D10640 (#10640): synthetic opportunities and a mounted page that answers its requests, shared by the pipeline's and the detail's tests. */
import React from 'react';
import { mountContracts } from './_contracts_dom.mjs';

export const money = (over) => ({ currency: 'usd', invoiced_cents: 0, paid_cents: 0, refunded_cents: 0, collected_cents: 0, late_cents: 0, on_hold_cents: 0, ...over });
const SCOPE = { state: 'none', version: null, on: null, waiting_version: null, price_cents: null, currency: null, price_reason: null };
const DELIVERY = { state: 'not_started', total: 0, sent: 0, accepted: 0, disputed: 0, on: null };
const CASH = { state: 'not_invoiced', reason: null, on: null, invoices: 0, late: 0, on_hold: 0, totals: [] };
const RENEWAL = { state: 'not_due', on: null, due_on: null, reason: null, seq: 0, recurring: null, recurring_reason: null };
export const EVERY = ['next_action', 'scope', 'deliverables', 'recovery', 'collection', 'renewal', 'review'];
export const item = (uid, { scope, deliverables, collection, renewal, ...over } = {}) => ({
  uid, name: uid, stage: 'qualified', revision: 3, owner: { user_id: 1, name: 'Ada Founder' }, contact: { name: 'Ines Buyer', email: null }, contact_reason: null,
  next_action: 'Call', next_action_on: '2026-12-22', next_action_reason: null, buyer_criterion: 'Cut planning time', lost_reason: null, lost_on: null, access: { functions: [], edits: EVERY, can_grant: true }, ...over,
  scope: { ...SCOPE, ...scope }, deliverables: { ...DELIVERY, ...deliverables }, collection: { ...CASH, ...collection }, renewal: { ...RENEWAL, ...renewal },
});
export const signed = (cents, currency = 'usd') => ({ state: 'signed', version: 2, on: '2026-12-02', price_cents: cents, currency });

// ── One opportunity's detail
export const proposal = (version, state, cents, over = {}) => ({ uid: `p${version}`, version, scope: `Scope ${version}`, sent_on: `2026-11-2${version}`, state, signed_on: state === 'signed' ? '2026-12-02' : null, closed_on: ['superseded', 'withdrawn'].includes(state) ? '2026-12-01' : null, price_cents: cents, currency: cents == null ? null : 'usd', price_reason: cents == null ? 'Not part of what you do.' : null, ...over });
export const event = (revision, kind, over = {}) => ({ revision, kind, on: null, reason: null, details: {}, at: '2026-12-17T10:00:00Z', by: 'Ada Founder', ...over });
export const deliverable = (state, over = {}) => ({ uid: 'd1', title: 'Pilot setup', from_version: 2, delivers: { user_id: 4, name: 'Sam Ortega' }, due_on: '2027-01-08', state, state_on: state === 'not_sent' ? null : '2026-12-16', recovery_recorded: false, revision: 5, history: [event(1, 'added')], ...over });
export const DISPUTED = { history: [event(1, 'added'), event(2, 'sent', { on: '2026-12-12' }), event(3, 'disputed', { on: '2026-12-16', reason: 'Two depots are missing' })] };
export const PLANNED = { recovery_recorded: true, due_on: '2026-12-22', history: [...DISPUTED.history, event(4, 'recovery', { reason: 'Setup missed the scope', details: { action: 'Add the depots', delivers_user_id: 4, resend_by: '2026-12-22' } })] };
export const detail = (over = {}, more = {}) => ({ opportunity: item('Halden', over), proposals: [], deliverables: [], invoices: [], cash_events: [], renewals: [], reviews: [], history: [], grants: [], members: [{ user_id: 1, name: 'Ada Founder', founder: true }, { user_id: 4, name: 'Sam Ortega' }], can_write: true, ...more });

/** Mounts `Component` with props a test can change (`show`), and answers each request with `respond(call, n)`: `[body, status]`. */
export async function mounted(Component, props, respond, { path = '/grow/customers?project_id=7', user = { id: 1, role: 'founder' } } = {}) {
  const before = globalThis.fetch, calls = [];
  globalThis.fetch = async (url, init = {}) => {
    const call = { url: String(url), method: init.method || 'GET', body: init.body ? JSON.parse(init.body) : null }; calls.push(call);
    const [body, status = 200] = await respond(call, calls.length);
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  };
  let show; const Page = () => { const [p, setP] = React.useState(props); show = setP; return React.createElement(Component, p); };
  const m = await mountContracts(React.createElement(Page), path, user);
  const settle = async () => { for (let i = 0; i < 4; i += 1) await m.flush(); };
  await settle();
  const press = async (label) => { await m.click(label); await settle(); };
  const act = async (fn) => { await React.act(async () => { await fn(); }); await settle(); };
  const submit = () => act(() => m.props(m.nodes().find((n) => n.tagName === 'FORM')).onSubmit({ preventDefault() {} }));
  return { ...m, calls, settle, press, act, submit, show: (p) => act(() => show(p)), done: async () => { await m.unmount(); globalThis.fetch = before; } };
}
