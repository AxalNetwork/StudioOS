/**
 * D10654 part 2 (#10654): qualify a service before quoting it. A partner firm compares the buyer's current way of
 * working with its own service, sees whether a price exists that suits both, asks a named colleague to approve one,
 * and later records what the pilot led to.
 *
 *   GET  /api/partner/service-comparisons                      the firm's comparisons
 *   POST /api/partner/service-comparisons                      a comparison with its first version
 *   GET  /api/partner/service-comparisons/approvers            colleagues who can be asked
 *   GET  /api/partner/service-comparisons/commercial           the commercial records, for Deliverables
 *   GET  /api/partner/service-comparisons/:uid?version=&cases= one version, with the firm's private costs; `cases` also works it out at that count
 *   GET  /api/partner/service-comparisons/:uid/preview?version= what the buyer would see
 *   POST /api/partner/service-comparisons/:uid/versions        the next version
 *   POST /api/partner/service-comparisons/:uid/decisions       request, withdraw, approve, refuse or decline
 *   POST /api/partner/service-comparisons/:uid/sales           the signed pilot, or a repeat purchase
 *   POST /api/partner/service-comparisons/:uid/progress        cases delivered and measured on the pilot
 *
 * Nothing here changes a live price, sends anything to a buyer, or moves money.
 */
import { Hono, type Context } from 'hono';
import type { Env, User } from '../types';
import { requireAuth } from '../auth';
import { isAdmin, mapError, requirePartnerProfile } from './_t13t14t15_helpers';
import { requireOwnEngagement } from './_partner_workspace_helpers';
import { activeCompanyFor } from '../middleware/activeCompany';
import { logActorAct } from '../services/actorLog';
import { readJsonObjectOrNull } from '../util/jsonBody';
import { refuse } from '../util/refusal';
import type { RouteMount } from '../util/routeRegistry';
import { atCaseCounts, buyerPreview, CASH_INPUTS, COST_LINES, evaluate, HOUR_INPUTS, type AllCosts, type Costs, type Hours, type Inputs, type Money, type Scope } from '../services/serviceQualification';
import {
  approversFor, buyerVersion, commercialRecord, comparisonByRequest, comparisonByUid, comparisonsWithSales, costsOf, createComparison, eventByRequest, eventsOf, latestProgress, linkSale,
  listFor, pilotOf, recordEvent, recordProgress, salesOf, saveVersion, sha256Hex, stateAfter, versionsOf, type ComparisonRow, type EventRow, type NewVersion,
} from '../services/serviceComparisons';

type Ctx = Context<{ Bindings: Env }>;
const UID_RE = /^[a-f0-9]{32}$/;
const REQUEST_RE = /^[A-Za-z0-9_-]{8,64}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const CURRENCY_RE = /^[A-Z]{3}$/;
const LIMITS = { list: 200, records: 50, versions: 200, steps: 30, name: 200, source: 300, reason: 2000, cents: 100_000_000_000, hourly_cents: 100_000_000, hours: 100_000, cases: 1_000_000 } as const;

/** A sentence about the field at fault; thrown while reading a body and answered as a 400. */
class Invalid extends Error {
  readonly sentence: string;
  constructor(sentence: string) { super(sentence); this.sentence = sentence; }
}
type Body = Record<string, unknown>;

const object = (v: unknown, what: string): Body => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Invalid(`${what} is missing.`);
  return v as Body;
};
function text(v: unknown, max: number, what: string): string | null {
  if (v == null) return null;
  if (typeof v !== 'string' || v.trim().length > max) throw new Invalid(`${what} must be text of up to ${max} characters.`);
  return v.trim() || null;
}
function named(v: unknown, max: number, what: string): string {
  const t = text(v, max, what);
  if (!t) throw new Invalid(`${what} is missing.`);
  return t;
}
function whole(v: unknown, min: number, max: number, what: string): number | null {
  if (v == null) return null;
  if (!Number.isSafeInteger(v) || Number(v) < min || Number(v) > max) throw new Invalid(`${what} must be a whole number from ${min} to ${max}.`);
  return Number(v);
}
function hours(v: unknown, what: string, min = 0): number | null {
  if (v == null) return null;
  if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > LIMITS.hours || Math.abs(v * 100 - Math.round(v * 100)) > 1e-6) {
    throw new Invalid(`${what} must be a number of hours with at most two decimals.`);
  }
  return Math.round(v * 100) / 100;
}
function day(v: unknown, what: string): string | null {
  if (v == null || v === '') return null;
  const ok = typeof v === 'string' && DATE_RE.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) && new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) === v;
  // A day of slack: the caller's date can already be tomorrow in UTC.
  if (!ok || Date.parse(`${v}T00:00:00Z`) > Date.now() + 86_400_000) throw new Invalid(`${what} needs a real date that is not in the future.`);
  return v as string;
}
const dated = (b: Body, what: string) => ({ source: text(b.source, LIMITS.source, `The source of ${what}`), date: day(b.date, `The date of ${what}`) });

const label = (field: string) => field.replace(/_/g, ' ');
function money(v: unknown, field: string, max: number = LIMITS.cents): Money {
  const what = label(field), b = object(v, what);
  const cents = whole(b.cents, 0, max, `The amount of ${what}, in cents,`);
  const currency = b.currency == null ? null : String(b.currency);
  if (currency !== null && !CURRENCY_RE.test(currency)) throw new Invalid(`The currency of ${what} must be a three-letter code.`);
  if (cents !== null && currency === null) throw new Invalid(`The currency of ${what} is missing.`);
  return { cents, currency, ...dated(b, what) };
}
function hoursInput(v: unknown, field: string): Hours {
  const what = label(field), b = object(v, what);
  return { hours: hours(b.hours, what), ...dated(b, what) };
}
function scopeInput(v: unknown, what: string): Scope {
  const b = object(v, what);
  if (!Array.isArray(b.retained) || b.retained.length > LIMITS.steps) throw new Invalid(`List up to ${LIMITS.steps} steps the buyer's team keeps.`);
  return {
    ...Object.fromEntries(HOUR_INPUTS.map((f) => [f, hoursInput(b[f], f)])), ...Object.fromEntries(CASH_INPUTS.map((f) => [f, money(b[f], f)])),
    retained: b.retained.map((r) => {
      const s = object(r, 'A retained step'), step = named(s.step, LIMITS.name, 'The name of a retained step');
      return { step, who: text(s.who, LIMITS.name, `Who does ${step}`), hours: hours(s.hours, `The time for ${step}`), ...dated(s, step) };
    }),
  } as Scope;
}
const costsInput = (v: unknown, what: string) => { const b = object(v, what); return Object.fromEntries(COST_LINES.map((f) => [f, money(b[f], f)])) as Costs; };

function versionInput(b: Body): NewVersion {
  const currency = named(b.currency, 3, 'The currency');
  if (!CURRENCY_RE.test(currency)) throw new Invalid('The currency must be a three-letter code.');
  const i = object(b.inputs, 'The inputs'), k = object(b.costs, 'Your costs'), n = object(i.case_count, 'The case count');
  const narrow = i.narrow == null ? null : { ...scopeInput(i.narrow, 'The smaller scope'), label: named((i.narrow as Body).label, LIMITS.name, 'The name of the smaller scope') };
  if ((k.narrow == null) !== (narrow === null)) throw new Invalid('Send costs for the smaller scope when, and only when, there is one.');
  const second = i.second_purchase == null ? null : object(i.second_purchase, 'The second-purchase criterion');
  const inputs: Inputs = {
    // Zero is stored: the version then says there is no recommendation and why.
    case_count: { cases: whole(n.cases, 0, LIMITS.cases, 'The case count'), window: text(n.window, LIMITS.name, 'The case-count period'), ...dated(n, 'the case count') },
    hourly_value: money(i.hourly_value, 'hourly_value', LIMITS.hourly_cents),
    full: scopeInput(i.full, 'The full scope'), narrow,
    second_purchase: second && { criterion: named(second.criterion, 500, 'The second-purchase criterion'),
      hours_per_case: hours(second.hours_per_case, 'The second-purchase hours'), cases: whole(second.cases, 1, LIMITS.cases, 'The second-purchase case count') },
  };
  const costs: AllCosts = { full: costsInput(k.full, 'Your costs'), narrow: narrow ? costsInput(k.narrow, 'The costs of the smaller scope') : null };
  return { currency, inputs, costs };
}

/* ------------------------------------------------------------------ who, and which comparison */

type Handler = (c: Ctx, who: { user: User; partnerId: number }) => Promise<Response>;
/** A signed-in person of a firm. Support sessions read and never write. */
const firm = (write: boolean, run: Handler) => async (c: Ctx) => {
  try {
    const user = await requireAuth(c);
    const partner = await requirePartnerProfile(c.env, user);
    if (write && (user as { support_session?: unknown }).support_session) return refuse(c, 403, { code: 'support_read_only', message: 'Support sessions cannot change a comparison.' });
    return await run(c, { user, partnerId: Number(partner.id) });
  } catch (e) {
    if (e instanceof Invalid) return refuse(c, 400, { code: 'invalid_input', message: e.sentence });
    return mapError(c, e);
  }
};
/** The caller's id for one press, so a resend of it is the same request. */
function requestId(b: Body): string {
  if (typeof b.request_id !== 'string' || !REQUEST_RE.test(b.request_id)) throw new Invalid('The request id is missing.');
  return b.request_id;
}
const read = async (c: Ctx): Promise<Body> => object(await readJsonObjectOrNull(c), 'The request');
const comparisonOf = (c: Ctx, partnerId: number) => { const uid = c.req.param('uid') ?? ''; return UID_RE.test(uid) ? comparisonByUid(c.env, partnerId, uid) : null; };
const missing = (c: Ctx) => refuse(c, 404, { code: 'comparison_not_found', message: 'Your firm has no such comparison.' });
const noVersion = (c: Ctx) => refuse(c, 404, { code: 'version_not_found', message: 'This comparison has no such version.' });
const changed = (c: Ctx) => refuse(c, 409, { code: 'comparison_changed', message: 'This comparison changed since you opened it. Read it again before you save.' });

const personOf = (id: number | null, name: string | null) => (id === null ? null : name || `User ${id}`);
const eventDto = (e: EventRow) => ({ uid: e.uid, version: Number(e.version), kind: e.kind, price_cents: e.price_cents, reason: e.reason, by: personOf(e.actor_user_id, e.actor_name),
  approver: personOf(e.approver_user_id, e.approver_name), at: e.recorded_at });

/** One version as the firm sees it, with its costs and everything recorded on the comparison. */
async function firmView(c: Ctx, user: User, cmp: ComparisonRow, want: number | null, tried: number | null = null) {
  const [versions, events, sales] = await Promise.all([versionsOf(c.env, cmp.id), eventsOf(c.env, cmp.id), salesOf(c.env, cmp.id)]);
  const v = want === null ? versions[0] : versions.find((x) => Number(x.version) === want);
  if (!v) return null;
  const costs = await costsOf(c.env, v.id);
  if (!costs) throw new Error('service comparison version has no cost row');
  const evaluation = evaluate(v.inputs, costs, v.currency);
  const n = v.inputs.case_count.cases;
  const on = events.find((e) => Number(e.version) === Number(v.version));
  const state = stateAfter(on?.kind);
  const counts = [...new Set([4, 8, 10, 16, ...(n && n > 0 ? [n] : []), ...(tried ? [tried] : [])])].sort((a, b) => a - b);
  const pilot = pilotOf(sales);
  const head = Number(versions[0].version);
  return {
    uid: cmp.uid, service_name: cmp.service_name, buyer_name: cmp.buyer_name, latest_version: head,
    versions: versions.map((x) => ({ version: Number(x.version), saved_at: x.saved_at, state: stateAfter(events.find((e) => Number(e.version) === Number(x.version))?.kind) })),
    version: Number(v.version), currency: v.currency, saved_at: v.saved_at, saved_by: v.saved_by, inputs: v.inputs, costs, evaluation,
    at_case_counts: evaluation.verdict === 'no_recommendation' ? [] : atCaseCounts(v.inputs, costs, v.currency, counts),
    state, approver: on?.kind === 'requested' ? personOf(on.approver_user_id, on.approver_name) : null, price_cents: on?.kind === 'requested' || on?.kind === 'approved' ? on.price_cents : null,
    you_approve: Number(v.version) === head && on?.kind === 'requested' && on.approver_user_id === user.id,
    history: events.map(eventDto),
    commercial: commercialRecord(sales, pilot ? await latestProgress(c.env, pilot.id) : null, versions.find((x) => Number(x.version) === Number(pilot?.version))?.inputs.second_purchase ?? null),
  };
}

/** `?version=` as a number, null for the latest, or undefined when it is not one. */
function askedVersion(c: Ctx): number | null | undefined {
  const raw = c.req.query('version');
  return raw === undefined ? null : /^[1-9]\d{0,5}$/.test(raw) ? Number(raw) : undefined;
}
/** `?cases=`: a count to try without saving it. */
function askedCases(c: Ctx): number | null {
  const raw = c.req.query('cases');
  if (raw === undefined) return null;
  if (!/^[1-9]\d{0,6}$/.test(raw) || Number(raw) > LIMITS.cases) throw new Invalid(`The case count to try must be a whole number from 1 to ${LIMITS.cases}.`);
  return Number(raw);
}

/* ------------------------------------------------------------------ routes */

const app = new Hono<{ Bindings: Env }>();

app.get('/', firm(false, async (c, { user, partnerId }) => c.json(await listFor(c.env, partnerId, user.id, LIMITS.list))));

app.get('/approvers', firm(false, async (c, { user, partnerId }) => c.json({
  approvers: (await approversFor(c.env, partnerId, user.id)).map((p) => ({ id: Number(p.id), name: personOf(Number(p.id), p.name) })) })));

app.get('/commercial', firm(false, async (c, { partnerId }) => {
  const list = await comparisonsWithSales(c.env, partnerId, LIMITS.records + 1);
  const records = await Promise.all(list.slice(0, LIMITS.records).map(async (cmp) => {
    const [sales, versions] = await Promise.all([salesOf(c.env, cmp.id), versionsOf(c.env, cmp.id)]);
    const pilot = pilotOf(sales);
    if (!pilot) return null;
    const second = versions.find((v) => Number(v.version) === Number(pilot.version))?.inputs.second_purchase ?? null;
    return { uid: cmp.uid, service_name: cmp.service_name, buyer_name: cmp.buyer_name, ...commercialRecord(sales, await latestProgress(c.env, pilot.id), second) };
  }));
  return c.json({ records: records.filter((r) => r !== null), truncated: list.length > LIMITS.records });
}));

app.post('/', firm(true, async (c, { user, partnerId }) => {
  const b = await read(c);
  const names = { service_name: named(b.service_name, LIMITS.name, 'The service'), buyer_name: named(b.buyer_name, LIMITS.name, 'The buyer') };
  const request = requestId(b), v = versionInput(b);
  const sha = await sha256Hex(JSON.stringify([partnerId, names, v]));
  const uid = await createComparison(c.env, partnerId, user.id, names, v, { id: request, sha256: sha });
  if (!uid) {
    const before = await comparisonByRequest(c.env, user.id, request);
    if (before?.request_sha256 !== sha) return refuse(c, 409, { code: 'request_id_reused', message: 'This request id was already used for a different comparison.' });
    return c.json(await firmView(c, user, (await comparisonByUid(c.env, partnerId, before.uid))!, null));
  }
  await logActorAct(c.env, user, 'service_comparison_created', { comparison: uid, partner_id: partnerId });
  return c.json(await firmView(c, user, (await comparisonByUid(c.env, partnerId, uid))!, null), 201);
}));

app.get('/:uid', firm(false, async (c, { user, partnerId }) => {
  const cmp = await comparisonOf(c, partnerId);
  if (!cmp) return missing(c);
  const want = askedVersion(c);
  const view = want === undefined ? null : await firmView(c, user, cmp, want, askedCases(c));
  return view ? c.json(view) : noVersion(c);
}));

app.get('/:uid/preview', firm(false, async (c, { partnerId }) => {
  const cmp = await comparisonOf(c, partnerId);
  if (!cmp) return missing(c);
  const view = askedVersion(c);
  const version = view === null ? Number((await versionsOf(c.env, cmp.id))[0].version) : view;
  const v = version === undefined ? null : await buyerVersion(c.env, cmp.id, version);
  if (!v) return noVersion(c);
  const costs = await costsOf(c.env, v.id);
  const e = evaluate(v.inputs, costs!, v.currency);
  const offer = e.verdict === 'overlap' ? { scope: v.inputs.full, figures: e.figures!, label: null }
    : e.verdict === 'narrow_scope' ? { scope: v.inputs.narrow!, figures: e.narrow!.figures, label: e.narrow!.label } : null;
  if (!offer) return refuse(c, 409, { code: 'nothing_to_offer', message: 'There is nothing to show a buyer until this version has an overlap.' });
  const on = (await eventsOf(c.env, cmp.id)).find((x) => Number(x.version) === Number(v.version));
  const priced = on?.kind === 'requested' || on?.kind === 'approved' ? on.price_cents : null;
  return c.json({
    service_name: cmp.service_name, buyer_name: cmp.buyer_name, version: Number(v.version), saved_at: v.saved_at, currency: v.currency, scope_label: offer.label,
    ...buyerPreview(v.inputs, offer.scope, offer.figures),
    price: priced === null ? null : { per_case_cents: priced, total_cents: priced * v.inputs.case_count.cases!, approved: on!.kind === 'approved' },
  });
}));

app.post('/:uid/versions', firm(true, async (c, { user, partnerId }) => {
  const cmp = await comparisonOf(c, partnerId);
  if (!cmp) return missing(c);
  const b = await read(c), next = versionInput(b);
  const [versions, events] = await Promise.all([versionsOf(c.env, cmp.id), eventsOf(c.env, cmp.id)]);
  const latest = Number(versions[0].version);
  if (b.expected_version !== latest) return changed(c);
  if (stateAfter(events.find((e) => Number(e.version) === latest)?.kind) === 'requested') {
    return refuse(c, 409, { code: 'version_locked', message: `Version ${latest} is waiting for approval. Withdraw the request before you change the scope.` });
  }
  if (latest >= LIMITS.versions) return refuse(c, 409, { code: 'too_many_versions', message: 'This comparison has reached its version limit.' });
  if (!(await saveVersion(c.env, { comparisonId: cmp.id, latest, lastEventId: Number(events[0]?.id ?? 0) }, user.id, next))) return changed(c);
  await logActorAct(c.env, user, 'service_comparison_version_saved', { comparison: cmp.uid, version: latest + 1 });
  return c.json(await firmView(c, user, cmp, null), 201);
}));

const ACTIONS = { request: 'requested', withdraw: 'withdrawn', approve: 'approved', refuse: 'refused', decline: 'declined' } as const;

app.post('/:uid/decisions', firm(true, async (c, { user, partnerId }) => {
  const cmp = await comparisonOf(c, partnerId);
  if (!cmp) return missing(c);
  const b = await read(c);
  if (typeof b.action !== 'string' || !Object.hasOwn(ACTIONS, b.action)) throw new Invalid('Choose request, withdraw, approve, refuse or decline.');
  const kind = ACTIONS[b.action as keyof typeof ACTIONS];
  const request = requestId(b);
  const version = whole(b.version, 1, LIMITS.versions, 'The version');
  const price = kind === 'requested' ? whole(b.price_cents, 0, LIMITS.cents, 'The price per case, in cents,') : null;
  const reason = kind === 'refused' || kind === 'declined' ? named(b.reason, LIMITS.reason, 'The reason') : null;
  const approver = kind === 'requested' ? whole(b.approver_user_id, 1, Number.MAX_SAFE_INTEGER, 'The approver') : null;
  if (kind === 'requested' && (price === null || approver === null)) throw new Invalid('Name the approver and the price per case.');

  // The hash covers the comparison, so a replay is always of this one.
  const sha = await sha256Hex(JSON.stringify([cmp.uid, kind, version, price, reason, approver]));
  const replay = async () => {
    const before = await eventByRequest(c.env, user.id, request);
    if (!before) return null;
    return before.request_sha256 === sha ? c.json(await firmView(c, user, cmp, version))
      : refuse(c, 409, { code: 'request_id_reused', message: 'This request id was already used for a different decision.' });
  };
  const again = await replay();
  if (again) return again;

  const [versions, events] = await Promise.all([versionsOf(c.env, cmp.id), eventsOf(c.env, cmp.id)]);
  const v = versions[0];
  if (version !== Number(v.version)) return changed(c);
  const on = events.find((e) => Number(e.version) === version), state = stateAfter(on?.kind);
  const waiting = kind === 'withdrawn' || kind === 'approved' || kind === 'refused';
  if (waiting && state !== 'requested') return refuse(c, 409, { code: 'nothing_waiting', message: `Version ${version} is not waiting for approval.` });
  if (!waiting && state === 'requested') return refuse(c, 409, { code: 'version_locked', message: `Version ${version} is waiting for approval. Withdraw the request first.` });
  if (!waiting && state !== 'open') return refuse(c, 409, { code: 'already_decided', message: `Version ${version} already has a decision. Save a new version to change it.` });
  if ((kind === 'approved' || kind === 'refused') && on!.approver_user_id !== user.id) {
    return refuse(c, 403, { code: 'not_the_approver', message: 'Only the approver named on this request can answer it.' });
  }
  if (kind === 'requested') {
    if (approver === user.id) return refuse(c, 403, { code: 'cannot_approve_own', message: 'Ask a colleague. You cannot approve your own request.' });
    if (!(await approversFor(c.env, partnerId, user.id)).some((p) => Number(p.id) === approver)) return refuse(c, 403, { code: 'approver_not_in_firm', message: 'The approver must be an active member of your firm.' });
    const e = evaluate(v.inputs, (await costsOf(c.env, v.id))!, v.currency);
    const room = e.verdict === 'narrow_scope' ? e.narrow!.room : e.room;
    if (!room) return refuse(c, 409, { code: 'no_verdict_to_approve', message: 'This version has no price that suits both sides, so there is nothing to approve.' });
    if (price! < room.from_cents || price! > room.to_cents) return refuse(c, 409, { code: 'price_outside_room', message: 'The price must cover your full cost and stay at or under the buyer ceiling.' });
  }
  const recorded = await recordEvent(c.env, { comparisonId: cmp.id, latest: Number(v.version), lastEventId: Number(events[0]?.id ?? 0) }, { versionId: v.id, kind,
    price_cents: kind === 'approved' ? on!.price_cents : price, reason, approver_user_id: kind === 'requested' ? approver : on?.approver_user_id ?? null,
    actor_user_id: user.id, request_id: request, request_sha256: sha });
  // The same request arriving twice at once: the second writes nothing and answers as a replay.
  if (!recorded) return await replay() ?? changed(c);
  await logActorAct(c.env, user, `service_comparison_${kind}`, { comparison: cmp.uid, version });
  return c.json(await firmView(c, user, cmp, version), 201);
}));

app.post('/:uid/sales', firm(true, async (c, { user, partnerId }) => {
  const cmp = await comparisonOf(c, partnerId);
  if (!cmp) return missing(c);
  const b = await read(c);
  if (b.kind !== 'pilot' && b.kind !== 'repeat') throw new Invalid('Say whether this is the pilot or a repeat purchase.');
  const version = whole(b.version, 1, LIMITS.versions, 'The version'), engagementId = whole(b.engagement_id, 1, Number.MAX_SAFE_INTEGER, 'The engagement');
  if (version === null || engagementId === null) throw new Invalid('Name the version and the engagement.');
  const engagement = await requireOwnEngagement(c.env, partnerId, engagementId, isAdmin(user) ? null : await activeCompanyFor(c, user));
  const v = await buyerVersion(c.env, cmp.id, version);
  if (!v) return noVersion(c);
  if (!(await linkSale(c.env, { comparisonId: cmp.id, versionId: v.id, engagementId: Number(engagement.id), partnerId, kind: b.kind, userId: user.id }))) {
    return refuse(c, 409, { code: 'sale_not_linked', message: b.kind === 'pilot'
      ? 'A pilot needs an approved version and a live engagement that the buyer accepted after that approval and that is not linked already. A comparison has one live pilot.'
      : 'A repeat purchase needs an approved version, a pilot that is not cancelled, and a later live engagement with the same buyer, accepted after that approval.' });
  }
  await logActorAct(c.env, user, `service_comparison_${b.kind}_linked`, { comparison: cmp.uid, version, engagement_id: engagementId });
  return c.json(await firmView(c, user, cmp, version), 201);
}));

app.post('/:uid/progress', firm(true, async (c, { user, partnerId }) => {
  const cmp = await comparisonOf(c, partnerId);
  if (!cmp) return missing(c);
  const b = await read(c);
  const delivered = whole(b.delivered_cases, 0, LIMITS.cases, 'Cases delivered'), measured = whole(b.measured_cases, 0, LIMITS.cases, 'Cases measured');
  // A service can cost the buyer time, so a measured figure may be negative.
  const perCase = hours(b.hours_released_per_case, 'Hours released per case', -LIMITS.hours);
  if (delivered === null || measured === null) throw new Invalid('Say how many cases were delivered and how many were measured.');
  if (measured > delivered) throw new Invalid('You cannot measure more cases than you delivered.');
  if ((measured > 0) !== (perCase !== null)) throw new Invalid('Send the hours released per case when, and only when, cases were measured.');
  const source = named(b.source, LIMITS.source, 'The source'), asOf = day(b.as_of, 'This record');
  if (!asOf) throw new Invalid('The date is missing.');
  const pilot = pilotOf(await salesOf(c.env, cmp.id));
  if (!pilot) return refuse(c, 409, { code: 'no_pilot', message: 'Record the signed pilot first.' });
  if (pilot.cases !== null && delivered > pilot.cases) return refuse(c, 409, { code: 'more_than_pilot', message: `This pilot covers ${pilot.cases} ${pilot.cases === 1 ? 'case' : 'cases'}, so no more than that can be recorded as delivered.` });
  if (!(await recordProgress(c.env, pilot.id, user.id, { delivered_cases: delivered, measured_cases: measured, hours_released_per_case: perCase, source, as_of: asOf }))) {
    return refuse(c, 409, { code: 'pilot_cancelled', message: 'This pilot was cancelled, so no work can be recorded on it.' });
  }
  await logActorAct(c.env, user, 'service_comparison_progress_recorded', { comparison: cmp.uid, delivered_cases: delivered, measured_cases: measured });
  return c.json(await firmView(c, user, cmp, Number(pilot.version)), 201);
}));

export const mount: RouteMount = { path: '/api/partner/service-comparisons', router: app };
export default app;
