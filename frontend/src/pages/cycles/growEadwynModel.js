/**
 * D4865 (#4865, canvas "Eadwyn Rail Shell" ERL-19 to ERL-21): Grow Overview's Channels and Feedback themes cards
 * and their ✦ controls, as data. The controls are `services/growPageControls.ts`'s; the steps are `eadwynRun.js`'s.
 */
import { formatMinor } from '../../lib/money.js';
import { modelName } from '../../ui/railModels.js';

/** The Worker's matrix page both controls are registered on. */
export const GROW_EADWYN_PAGE = 'Founder · Grow';

export const GROW_CONTROLS = Object.freeze({
  channels: Object.freeze({
    key: 'summarise:channels', label: 'Summarise channel results', what: 'Summarise this month’s channel results with Eadwyn',
    running: 'Summarising channel results…', title: 'Channel results', short: 'Not enough recorded to compare channels',
    link: Object.freeze({ path: '/grow/distribution', label: 'Record channel results in Distribution' }),
  }),
  themes: Object.freeze({
    key: 'draft:pricing_test', label: 'Draft a pricing test', what: 'Draft a pricing test from these themes with Eadwyn',
    running: 'Drafting a pricing test…', title: 'Pricing test', short: 'Not enough feedback to draft a pricing test',
    link: Object.freeze({ path: '/grow/product-improvement', label: 'Log feedback in Customers' }),
  }),
});

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const list = (v) => (Array.isArray(v) ? v : []);
const cardOf = (raw, slug) => list(raw?.cards).find((c) => c?.slug === slug) || null;
export const ROWS_SHOWN = 6;

/**
 * A card's rows from the overview read: `unreadable` when its module's read failed or answered no such card,
 * `empty` when nothing is recorded. A spend nobody typed is null, never zero.
 */
export function channelTable(raw) {
  const card = cardOf(raw, 'distribution');
  const channels = card?.series?.channels;
  if (!card || card.state === 'unreadable' || !Array.isArray(channels)) return { state: 'unreadable', rows: [], more: 0 };
  const rows = channels.map((c) => ({ name: String(c?.name ?? ''), state: c?.state ?? null, spend_cents: num(c?.spend_cents), customers: num(c?.customers) }));
  return { state: rows.length ? 'ok' : 'empty', rows: rows.slice(0, ROWS_SHOWN), more: Math.max(0, rows.length - ROWS_SHOWN) };
}

/** The themes and their notes in the last 90 days. Notes with no theme are counted apart, never as a theme. */
export function themeTable(raw) {
  const card = cardOf(raw, 'product-improvement');
  if (!card || card.state === 'unreadable' || !Array.isArray(card.series)) return { state: 'unreadable', rows: [], more: 0, unthemed: 0 };
  const all = card.series.map((t) => ({ theme: String(t?.theme ?? ''), notes: ['open', 'planned', 'shipped'].reduce((n, k) => n + (num(t?.[k]) ?? 0), 0) }));
  const rows = all.filter((t) => t.theme && t.theme !== 'Not recorded');
  const unthemed = all.filter((t) => t.theme === 'Not recorded').reduce((n, t) => n + t.notes, 0);
  return { state: all.length ? 'ok' : 'empty', rows: rows.slice(0, ROWS_SHOWN), more: Math.max(0, rows.length - ROWS_SHOWN), unthemed };
}

export const dollars = (cents) => (num(cents) == null ? null : formatMinor(cents, 'USD', { locale: 'en-US' }));

const said = (title, body, link = null) => Object.assign(new Error(body), { answered: { title, body, link } });

/** The Worker's refusals this page answers in the card's own words; every other error keeps its shared state. */
export function answerFor(error, control) {
  const code = error?.code;
  if (code === 'evidence_short') return said(control.short, error.message, control.link);
  if (code === 'assist_off') return said('Eadwyn is off on this page', 'Turn it on in Eadwyn settings. Nothing ran; nothing was charged.');
  if (['quote_stale', 'space_changed', 'space_access_lost', 'project_not_available', 'support_session_refused', 'ai_paused', 'plan_locked'].includes(code)) return said('Nothing ran', error.message);
  return error;
}

/** The quote with the model's name where it has one, as the confirmation prints it. */
export const namedQuote = (quote) => ({ ...quote, model: modelName(quote?.model) || quote?.model });

/** The run's `done` event as its one proposal, or the reason there is none, with what it charged. */
export function proposalFrom(events, control) {
  const done = list(events).find((e) => e?.event === 'done')?.data;
  if (!done) throw new Error('The run did not finish.');
  if (done.refusal) throw answerFor(Object.assign(new Error(done.refusal.message), { status: done.refusal.status, code: done.refusal.code }), control);
  const p = list(done.proposals)[0];
  const charged = Number.isSafeInteger(done.charged_microusd) ? done.charged_microusd : null;
  if (p?.uid && typeof p.value === 'string') return { uid: p.uid, title: p.title || control.title, value: p.value, charged };
  const why = list(done.dropped)[0]?.why;
  const body = why === 'record_changed' ? 'Your records changed while Eadwyn read them, so nothing was proposed. Press again for the current records.'
    : 'Eadwyn’s answer was not supported by your records, so it was not kept.';
  throw said('Nothing was proposed', body + (charged > 0 ? ' The run was charged.' : ''));
}

/** From the member's stored rows, newest first: the one still waiting, and the last one kept. */
export function storedProposals(rows, control) {
  const read = (r, payload) => (r && typeof payload?.value === 'string'
    ? { uid: r.uid, title: payload.title || control.title, value: payload.value, at: String(r.decided_at || r.created_at || '').slice(0, 10), charged: null } : null);
  const waiting = list(rows).find((r) => r?.status === 'proposed' && typeof r.payload?.value === 'string');
  const kept = list(rows).find((r) => r?.status === 'accepted' || r?.status === 'edited');
  return { waiting: read(waiting, waiting?.payload), kept: read(kept, kept?.status === 'edited' ? kept.decided_payload : kept?.payload) };
}
