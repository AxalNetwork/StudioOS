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

/** Mounts `Component` with props a test can change (`show`), and answers each request with `respond(call, n)`: `[body, status]`. */
export async function mounted(Component, props, respond) {
  const before = globalThis.fetch, calls = [];
  globalThis.fetch = async (url, init = {}) => {
    const call = { url: String(url), method: init.method || 'GET', body: init.body ? JSON.parse(init.body) : null }; calls.push(call);
    const [body, status = 200] = await respond(call, calls.length);
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  };
  let show; const Page = () => { const [p, setP] = React.useState(props); show = setP; return React.createElement(Component, p); };
  const m = await mountContracts(React.createElement(Page), '/grow/customers?project_id=7', { id: 1, role: 'founder' });
  const settle = async () => { for (let i = 0; i < 4; i += 1) await m.flush(); };
  await settle();
  const press = async (label) => { await m.click(label); await settle(); };
  const act = async (fn) => { await React.act(async () => { await fn(); }); await settle(); };
  const submit = () => act(() => m.props(m.nodes().find((n) => n.tagName === 'FORM')).onSubmit({ preventDefault() {} }));
  return { ...m, calls, settle, press, act, submit, show: (p) => act(() => show(p)), done: async () => { await m.unmount(); globalThis.fetch = before; } };
}
