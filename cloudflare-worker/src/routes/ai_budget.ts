import { Hono } from 'hono';
import type { Env } from '../types';
import { requireAuth, requireFactor, requireHqAdmin, requireStepUp, requireSuperAdmin, selectJwt } from '../auth';
import { AI_LICENCE_KEYS, AiBudgetReviewConflict, AiBudgetReviewNotFound, listAiBudgetReviews,
  aiPaused, listAiLicenceCaps, loadAiBudget, memberHolds, planView, resolveAiCaps, settleAiBudgetReview, TYPED_CAP_LICENCES, usdToMicro } from '../services/aiBudget';
import { parseSpendLimit, readSpendLimit, writeSpendLimit } from '../services/aiSpendLimit';
import { PLAN_AI_SHARE } from '../services/planAllowance';
import { aiTopupStatus, memberTopupReading, readAiTopupProduct } from '../services/aiTopups';
import { HISTORY_MAX, customTopUp, ledgerBalance, mirrorPackPrices, packOrdersToday, memberAccount, memberHistory, memberTopUp, packLines, packLabel, reconcile, recordAdjustment } from '../services/aiCredits';
import { logAdminAction } from '../services/adminAudit';
import { COST_GROUPS, COST_RANGES, costCsv, memberCost, type CostGroup, type CostRange } from '../services/aiCost';
import { CONSUMPTION_GROUPS, memberConsumption, memberDeckRuns, memberMonth, monthBounds, monthKey, type ConsumptionGroup } from '../services/aiConsumption';
import { DECK_PAGE_MAX, memberDeckRefunds, readDeckBatch } from '../services/decks/batchRefund';
import { refuse } from '../util/refusal';
import { AUTH_ERROR_STATUSES, STEP_UP_REQUIRED, stepUpRefusalBody } from '../util/authErrors';
import { recoveryCoolOffBody } from '../middleware/recoveryCoolOff';
import { priceList } from '../services/metering';

const r=new Hono<{Bindings:Env}>();
r.onError((error,c)=>{
  // D794: the step-up refusal keeps its code, so the SPA can ask for a fresh TOTP and retry.
  if (error.message===STEP_UP_REQUIRED) return c.json(stepUpRefusalBody(error),403);
  const status=AUTH_ERROR_STATUSES[error.message];
  if (status) return refuse(c,status,{code:'ai_budget_access_refused',message:'This account cannot access that AI budget operation.'});
  return refuse(c,503,{code:'ai_budget_unreadable',message:'Unreadable: the AI budget operation could not be completed.',raw:error});
});
/**
 * D1289 (#3372, CRP9): an Add tokens sheet was opened, for HQ › AI usage
 * (D791). One `activity_logs` row, `add_tokens_opened`, whose details hold
 * `from` (the entry point) and nothing else: never a prompt, an amount or a
 * page's text. A support session writes nothing.
 */
export const ADD_TOKENS_FROM=Object.freeze(['rail','assist','billing','usage','ai_tokens','pricing','phone','build','narrative','pitch_deck','digest','refused_run'] as const);
r.post('/add-tokens/opened',async c=>{
  const user=await requireAuth(c);
  const body=await c.req.json().catch(()=>null);
  const from=typeof body?.from==='string'?body.from:'';
  if (!(ADD_TOKENS_FROM as readonly string[]).includes(from)) return c.json({error:'invalid_from',message:'Name where Add tokens was opened.'},400);
  if ((await selectJwt(c))?.payload.impersonated_by) return c.json({ok:true,recorded:false});
  await c.env.DB.prepare('INSERT INTO activity_logs(action,details,actor,user_id) VALUES(?,?,?,?)')
    .bind('add_tokens_opened',JSON.stringify({from}),String(user.id),user.id).run();
  return c.json({ok:true,recorded:true});
});
r.get('/me',async c=>{
  const user=await requireAuth(c);
  // D1277 (#2482 step 1): `ai_paused` names D791's pause, so Usage › AI tokens says so rather than offering tokens that would not help.
  try { return c.json({ ...await loadAiBudget(c.env,user.id), ai_paused: await aiPaused(c.env,user.id) }); }
  catch(error) { return refuse(c,503,{code:'ai_budget_unreadable',message:'Unreadable: your AI allowance and top-up balance could not be read.',raw:error,audience:'member'}); }
});
/**
 * D1278 (#3304, #2482's contract gap 1): what things cost, read from the
 * metering policy (`METERING_POLICY`), never copied into the page. A free
 * operation is listed as a known 0. Members only (#2482 owner question 3).
 */
r.get('/prices',async c=>{
  await requireAuth(c);
  return c.json(priceList());
});
/**
 * D1278 (#2482's contract gap 2): the caller's own holds in progress, pending
 * or in review, each with what took it (operation, surface, key, execution)
 * and the Worker's own `expires_at`. Never another member's; no id in the
 * address.
 */
r.get('/holds',async c=>{
  const user=await requireAuth(c);
  try { return c.json({ holds: await memberHolds(c.env,user.id) }); }
  catch(error) { return refuse(c,503,{code:'ai_holds_unreadable',message:'Unreadable: your AI token holds could not be read.',raw:error,audience:'member'}); }
});
/**
 * D755 (#1919): the packs on sale, the hold and the latest purchase, with the
 * state and never the reason (D750 decision 3). `configured` and `product` are
 * D750's single-price fields, DEPRECATED: kept until CR4 PR 2 and CR7 merge.
 */
r.get('/top-up',async c=>{
  const user=await requireAuth(c);
  try {
    // D1366: a pack price the mirror lacks is fetched first, then the custom amount is read beside the packs.
    await mirrorPackPrices(c.env);
    const custom=await customTopUp(c.env).catch((e:unknown)=>{ console.warn('[ai_budget] custom amount unreadable',(e as Error)?.message); return null; });
    return c.json({...memberTopupReading(await readAiTopupProduct(c.env)),...await memberTopUp(c.env,user.id),custom});
  }
  catch(error) { return refuse(c,503,{code:'ai_topup_unreadable',message:'Unreadable: the AI top-up could not be read.',raw:error,audience:'member'}); }
});
// D755: the member's own top-up history, newest first; `runs=1` adds each run's hold, release and spend.
r.get('/history',async c=>{
  const user=await requireAuth(c);
  const limit=c.req.query('limit')===undefined?20:Number(c.req.query('limit'));
  if (!Number.isInteger(limit) || limit<1 || limit>HISTORY_MAX) return c.json({error:'invalid_limit',message:`Ask for 1 to ${HISTORY_MAX} rows.`},400);
  try { return c.json(await memberHistory(c.env,user.id,{before:c.req.query('before'),limit,runs:c.req.query('runs')==='1'})); }
  catch(error) {
    if (error instanceof RangeError) return c.json({error:'invalid_cursor',message:'That page cursor is not one this list gave.'},400);
    return refuse(c,503,{code:'ai_history_unreadable',message:'Unreadable: your top-up history could not be read.',raw:error,audience:'member'});
  }
});
/**
 * D776 (#2093): the member's own runs this month (or `month=YYYY-MM`), grouped
 * by the rail's page, by option within a page, or by record, with what they
 * were charged and the allowance and token split. Their own rows only.
 */
r.get('/runs',async c=>{
  const user=await requireAuth(c);
  const group=(c.req.query('group')??'page') as ConsumptionGroup;
  if (!CONSUMPTION_GROUPS.includes(group)) return c.json({error:'invalid_group',message:'Group by page, option or record.'},400);
  const month=c.req.query('month')??monthKey(new Date());
  if (!monthBounds(month)) return c.json({error:'invalid_month',message:'Give the month as YYYY-MM.'},400);
  try { return c.json(await memberConsumption(c.env,user.id,group,month)); }
  catch(error) { return refuse(c,503,{code:'ai_runs_unreadable',message:'Unreadable: where your AI spend went could not be read.',raw:error,audience:'member'}); }
});
/**
 * D787 (#2212): the member's own cost per day and per model, tokens in and
 * out, the other units, cost and charged (`services/aiCost.ts`). `range` is
 * `mtd` (the default), `30d` or `prev_month`, in UTC; `group` is `model` (the
 * default), `page` or `option`. Their own rows only: no user or company is
 * taken from the request. `cost.csv` is the same read, one row per day and model.
 */
function costQuery(c:any):{range:CostRange;group:CostGroup}|Response {
  const range=(c.req.query('range')??'mtd') as CostRange;
  if (!COST_RANGES.includes(range)) return c.json({error:'invalid_range',message:'Ask for mtd, 30d or prev_month.'},400);
  const group=(c.req.query('group')??'model') as CostGroup;
  if (!COST_GROUPS.includes(group)) return c.json({error:'invalid_group',message:'Group by model, page or option.'},400);
  return {range,group};
}
r.get('/cost',async c=>{
  const user=await requireAuth(c);
  const q=costQuery(c);
  if (q instanceof Response) return q;
  try { return c.json(await memberCost(c.env,Number(user.id),q.range,q.group)); }
  catch(error) { return refuse(c,503,{code:'ai_cost_unreadable',message:'Unreadable: your AI cost could not be read.',raw:error,audience:'member'}); }
});
r.get('/cost.csv',async c=>{
  const user=await requireAuth(c);
  const q=costQuery(c);
  if (q instanceof Response) return q;
  try {
    const cost=await memberCost(c.env,Number(user.id),q.range,q.group);
    return new Response(costCsv(cost),{headers:{'Content-Type':'text/csv; charset=utf-8',
      'Content-Disposition':`attachment; filename="ai-cost-${cost.range.from}-to-${cost.range.to}.csv"`,'Cache-Control':'no-store'}});
  }
  catch(error) { return refuse(c,503,{code:'ai_cost_unreadable',message:'Unreadable: your AI cost could not be read.',raw:error,audience:'member'}); }
});
/**
 * D788 (#2213): the member's own monthly AI spend limit (`services/aiSpendLimit.ts`):
 * the limit, this UTC month's charge, the share used, the notices, and the plan's
 * allowance beside it for context. D805's `pack_orders` is null, with
 * `pack_orders_reason`, when only that count cannot be read.
 */
r.get('/limit',async c=>{
  const user=await requireAuth(c);
  let read;
  try {
    const caps=await resolveAiCaps(c.env,user.id);
    read={...await readSpendLimit(c.env,user.id),
      allowance:{monthly_microusd:caps.monthly_microusd,source:caps.source,plan:planView(caps.plan)}};
  }
  catch(error) { return refuse(c,503,{code:'ai_spend_limit_unreadable',message:'Unreadable: your AI spend limit could not be read.',raw:error,audience:'member'}); }
  // D805: today's pack orders, counted as the purchase check counts them. D792 part 2 (#2270):
  // read on its own, so a count that cannot be read leaves the limit and allowance standing.
  try { return c.json({...read,pack_orders:await packOrdersToday(c.env,user.id)}); }
  catch(error) {
    console.error('[ai-budget/limit] pack orders read failed:',(error as Error)?.message);
    return c.json({...read,pack_orders:null,pack_orders_reason:'pack_orders_unreadable'});
  }
});
/**
 * D788: set (`monthly_limit_usd` in dollars, at most two decimals, $0 to
 * $100,000) or remove (`null`) the limit, and switch its notices. A money
 * setting, so it asks for a recent sign-in as billing does: a TOTP session
 * stepped up within its window.
 */
r.put('/limit',async c=>{
  try { await requireFactor(c,'totp'); await requireStepUp(c); }
  catch(error) {
    // The gate's own answers, as billing's: the step-up body the SPA prompts from, else `{detail}`.
    const msg=(error as Error)?.message;
    if (msg===STEP_UP_REQUIRED) return c.json(stepUpRefusalBody(error),403);
    if (msg && AUTH_ERROR_STATUSES[msg]) return c.json({detail:msg},AUTH_ERROR_STATUSES[msg] as 401|403);
    throw error;
  }
  const user=await requireAuth(c);
  const parsed=parseSpendLimit(await c.req.json().catch(()=>null));
  if (!parsed.ok) return c.json({error:'invalid_spend_limit',field:parsed.field,message:parsed.message},400);
  try {
    await writeSpendLimit(c.env,user.id,parsed.limit_microusd,parsed.notify);
    return c.json(await readSpendLimit(c.env,user.id));
  }
  catch(error) { return refuse(c,503,{code:'ai_spend_limit_unwritable',message:'Unreadable: your AI spend limit could not be saved.',raw:error,audience:'member'}); }
});
// ---------------------------------------------------------------------------
// D794 (#2219): the member's own opt-in auto-reload. Each route is a money
// setting: a TOTP session signed in recently (as billing's checkout is), and a
// write is refused during an account recovery's cool-off (D248).
// ---------------------------------------------------------------------------
async function moneySettingsUser(c:any) {
  await requireFactor(c,'totp');
  await requireStepUp(c);
  return requireAuth(c);
}
r.get('/auto-reload',async c=>{
  const user=await moneySettingsUser(c);
  try {
    const { readAutoReload } = await import('../services/aiAutoReload');
    return c.json(await readAutoReload(c.env,user as any));
  } catch(error) { return refuse(c,503,{code:'ai_auto_reload_unreadable',message:'Unreadable: your auto-reload settings could not be read.',raw:error,audience:'member'}); }
});
r.put('/auto-reload',async c=>{
  const user=await moneySettingsUser(c);
  const coolOff=recoveryCoolOffBody(user);
  if (coolOff) return c.json(coolOff,423);
  const body=await c.req.json().catch(()=>null);
  try {
    const { saveAutoReload, readAutoReload } = await import('../services/aiAutoReload');
    const out=await saveAutoReload(c.env,user as any,body);
    if (!out.ok) return c.json({error:out.error,field:out.field,message:out.message},400);
    return c.json(await readAutoReload(c.env,user as any));
  } catch(error) { return refuse(c,503,{code:'ai_auto_reload_not_saved',message:'Your auto-reload settings were not saved. Nothing changed.',raw:error,audience:'member'}); }
});
r.post('/auto-reload/setup',async c=>{
  const user=await moneySettingsUser(c);
  const coolOff=recoveryCoolOffBody(user);
  if (coolOff) return c.json(coolOff,423);
  if (!c.env.STRIPE_SECRET_KEY) return refuse(c,503,{code:'stripe_not_configured',message:'Cards cannot be saved right now.',audience:'member'});
  const body=await c.req.json().catch(()=>({})) as any;
  const nonce=typeof body?.nonce==='string' && /^[A-Za-z0-9_-]{1,64}$/.test(body.nonce) ? body.nonce : crypto.randomUUID();
  try {
    const { createReloadSetup } = await import('../services/aiAutoReload');
    return c.json(await createReloadSetup(c.env,user as any,nonce));
  } catch(error) { return refuse(c,502,{code:'setup_intent_failed',message:'A card could not be set up. Nothing was charged; try again in a moment.',raw:error,audience:'member'}); }
});
// D750, then D755 §14: why each pack is or is not offered, for the Super Admin only. The top-level
// fields are D750's single-price line, DEPRECATED until CR8 draws `packs`.
r.get('/top-up/status',async c=>{
  await requireSuperAdmin(c);
  try {
    const {stripeMode}=await import('../services/catalog');
    const lines=await packLines(c.env);
    return c.json({...await aiTopupStatus(c.env),mode:stripeMode(c.env),packs:lines.map(l=>({uid:l.uid,origin:l.origin,
      label:l.face_cents===null?null:packLabel(l.face_cents),state:l.state,reason:l.reason,price_id_suffix:l.price_id?l.price_id.slice(-6):null,
      on_sale:l.on_sale,bonus_microusd:l.bonus_microusd,sort:l.origin==='environment'?null:l.sort,adoptable:l.adoptable,
      offer_starts_at:l.offer_starts_at,offer_ends_at:l.offer_ends_at,first_purchase_only:l.first_purchase_only}))});
  }
  catch(error) { return refuse(c,503,{code:'ai_topup_unreadable',message:'Unreadable: the AI top-up could not be read.',raw:error}); }
});
r.get('/caps',async c=>{
  await requireSuperAdmin(c);
  // D783: the typed caps (the admin licence only), and each catalogue plan's computed allowance, read-only.
  try {
    const {plansAndPacks}=await import('../services/aiCredits');
    const catalogue=(await plansAndPacks(c.env)).plans;
    return c.json({plans:await listAiLicenceCaps(c.env),share:PLAN_AI_SHARE,catalogue});
  }
  catch(error) { return refuse(c,503,{code:'ai_caps_unreadable',message:'Unreadable: the AI plan allowances could not be read.',raw:error}); }
});
r.get('/reviews',async c=>{
  await requireSuperAdmin(c);
  try { return c.json({items:await listAiBudgetReviews(c.env)}); }
  catch(error) { return refuse(c,503,{code:'ai_reviews_unreadable',message:'Unreadable: the held AI runs could not be read.',raw:error}); }
});
for (const action of ['charge','refund'] as const) r.post(`/reviews/:uid/${action}`,async c=>{
  const actor=await requireSuperAdmin(c);
  const body=await c.req.json().catch(()=>null);
  const reason=body?.reason;
  if (typeof reason!=='string' || reason.trim().length<10 || reason.length>2000)
    return refuse(c,400,{code:'ai_review_reason_required',message:'Give a reason of at least 10 characters to settle this held run.'});
  try { return c.json(await settleAiBudgetReview(c.env,c.req.param('uid'),action,actor.id,reason)); }
  catch(error) {
    if (error instanceof AiBudgetReviewNotFound) return refuse(c,404,{code:'ai_review_not_found',message:'This held AI run was not found.'});
    if (error instanceof AiBudgetReviewConflict) return refuse(c,409,{code:'ai_review_not_pending',message:'This AI run is no longer held for review.'});
    return refuse(c,503,{code:'ai_review_not_settled',message:'Unreadable: the held AI run could not be settled.',raw:error});
  }
});
r.put('/caps/:licence',async c=>{
  const actor=await requireSuperAdmin(c);
  const key=c.req.param('licence');
  if (!AI_LICENCE_KEYS.includes(key as any)) return c.json({error:'invalid_licence',message:'Choose a recorded licence key.'},400);
  if (!TYPED_CAP_LICENCES.has(key as any)) return refuse(c,409,{code:'ai_allowance_computed',
    message:"This plan's AI allowance is 25% of what each member pays for it, so it cannot be typed."});
  const body=await c.req.json().catch(()=>null);
  if (!body || typeof body.daily_usd!=='number' || typeof body.monthly_usd!=='number'
    || !Number.isFinite(body.daily_usd) || !Number.isFinite(body.monthly_usd) || body.daily_usd<0 || body.monthly_usd<0
    || body.daily_usd>Number.MAX_SAFE_INTEGER/1000000 || body.monthly_usd>Number.MAX_SAFE_INTEGER/1000000)
    return c.json({error:'invalid_caps',message:'Record nonnegative daily and monthly USD caps.'},400);
  try {
    const day=usdToMicro(body.daily_usd),month=usdToMicro(body.monthly_usd);
    const results=await c.env.DB.batch([
      c.env.DB.prepare(`INSERT INTO ai_licence_caps(licence_key,daily_microusd,monthly_microusd,recorded_by) VALUES(?,?,?,?)
        ON CONFLICT(licence_key) DO UPDATE SET daily_microusd=excluded.daily_microusd,monthly_microusd=excluded.monthly_microusd,
        recorded_by=excluded.recorded_by,updated_at=datetime('now')`).bind(key,day,month,actor.id),
      c.env.DB.prepare('INSERT INTO activity_logs(action,details,actor,user_id) VALUES(?,?,?,?)')
        .bind('ai_licence_caps_recorded',JSON.stringify({licence_key:key,daily_microusd:day,monthly_microusd:month}),String(actor.id),actor.id),
    ]);
    if (results.length!==2 || results.some(x=>x.success!==true)) throw new Error('AI caps unreadable');
    return c.json({licence_key:key,daily_microusd:day,monthly_microusd:month});
  } catch(error) { return refuse(c,503,{code:'ai_caps_not_saved',message:'The AI caps were not saved.',raw:error}); }
});
// ---------------------------------------------------------------------------
// D755 §14 (#1919): one member's AI account, adjustments and reconcile. Super Admin only.
// ---------------------------------------------------------------------------
async function memberOf(c:any):Promise<number|null> {
  const id=Number(c.req.param('userId'));
  if (!Number.isSafeInteger(id) || id<=0) return null;
  const row=await c.env.DB.prepare('SELECT id FROM users WHERE id=?').bind(id).first();
  return row?id:null;
}
r.get('/members/:userId',async c=>{
  const actor=await requireSuperAdmin(c);
  const limit=c.req.query('limit')===undefined?20:Number(c.req.query('limit'));
  if (!Number.isInteger(limit) || limit<1 || limit>HISTORY_MAX) return c.json({error:'invalid_limit',message:`Ask for 1 to ${HISTORY_MAX} rows.`},400);
  try {
    const id=await memberOf(c);
    if (id===null) return refuse(c,404,{code:'ai_member_not_found',message:'No member has that ID.'});
    const account=await memberAccount(c.env,id,{before:c.req.query('before'),limit});
    await logAdminAction(c.env,actor.id,(actor as any).email ?? '','ai_member_account_read',{member_id:id});
    return c.json(account);
  } catch(error) {
    if (error instanceof RangeError) return c.json({error:'invalid_cursor',message:'That page cursor is not one this list gave.'},400);
    return refuse(c,503,{code:'ai_member_account_unreadable',message:'Unreadable: this member\'s AI account could not be read.',raw:error});
  }
});
r.post('/members/:userId/adjustments',async c=>{
  const actor=await requireSuperAdmin(c);
  const body=await c.req.json().catch(()=>null) as any;
  const amount=body?.amount_usd, reason=typeof body?.reason==='string'?body.reason.trim():'', key=body?.idempotency_key;
  if (typeof key!=='string' || !/^[A-Za-z0-9_-]{8,64}$/.test(key))
    return c.json({error:'idempotency_key_required',message:'Send an idempotency key of 8 to 64 letters, digits, - or _.'},400);
  // The bounds and the reason's length are recordAdjustment's (§16), checked there once.
  const delta=typeof amount==='number' && Number.isFinite(amount) ? Math.sign(amount)*Math.round(Math.abs(amount)*1_000_000) : NaN;
  if (!Number.isSafeInteger(delta))
    return c.json({error:'ai_adjustment_out_of_bounds',message:'An adjustment moves at most $100 either way, and never $0.'},400);
  try {
    const id=await memberOf(c);
    if (id===null) return refuse(c,404,{code:'ai_member_not_found',message:'No member has that ID.'});
    const out=await recordAdjustment(c.env,{userId:id,actorId:actor.id,deltaMicrousd:delta,reason,key});
    if (!out.ok) return c.json({error:out.error,message:out.detail},out.error==='idempotency_key_reused'?409:400);
    return c.json({uid:out.uid,already_recorded:out.already,delta_microusd:out.delta_microusd,balance_microusd:out.balance_microusd,
      ledger_balance_microusd:await ledgerBalance(c.env,id)});
  } catch(error) { return refuse(c,503,{code:'ai_adjustment_not_recorded',message:'The adjustment was not recorded. Nothing changed.',raw:error}); }
});
// ---------------------------------------------------------------------------
// D776 PR 2 (#2093): HQ › AI allowances, read-only. HQ's Admin and Super Admin.
// ---------------------------------------------------------------------------
/**
 * One member's month: their runs by option within a page, with the charge and
 * the allowance and token split (the member's own grouped read, scoped by
 * user_id), and each run with its cost, charge and model. Each read is
 * audited, as D755's member account read is; the audit line names the member's
 * id and the month, never a figure.
 */
r.get('/members/:userId/runs',async c=>{
  const actor=await requireHqAdmin(c);
  const month=c.req.query('month')??monthKey(new Date());
  if (!monthBounds(month)) return c.json({error:'invalid_month',message:'Give the month as YYYY-MM.'},400);
  try {
    const id=await memberOf(c);
    if (id===null) return refuse(c,404,{code:'ai_member_not_found',message:'No member has that ID.'});
    const out=await memberMonth(c.env,id,month);
    await logAdminAction(c.env,actor.id,(actor as any).email ?? '','ai_member_runs_read',{member_id:id,month});
    return c.json(out);
  } catch(error) { return refuse(c,503,{code:'ai_member_runs_unreadable',message:'Unreadable: where this member\'s AI spend went could not be read.',raw:error}); }
});
// ---------------------------------------------------------------------------
// D4373 (#4373): refund one deck generation run. HQ's Admin and Super Admin.
// Every settled charge of the batch goes back to the founder's AI tokens, one
// ledger and audit row each; a second press refunds nothing again.
// ---------------------------------------------------------------------------
r.post('/deck-batches/:uid/refund',async c=>{
  const actor=await requireHqAdmin(c);
  const body=await c.req.json().catch(()=>null) as any;
  const uid=c.req.param('uid');
  if (!/^[A-Za-z0-9-]{8,64}$/.test(uid)) return c.json({error:'batch_not_found',message:'No deck batch has that ID.'},404);
  try {
    const { refundBatch, REASON_MIN, REASON_MAX } = await import('../services/decks/batchRefund');
    const out=await refundBatch(c.env,{batchUid:uid,actorId:actor.id,reason:body?.reason});
    if (!out.ok) return out.error==='batch_not_found'
      ? c.json({error:'batch_not_found',message:'No deck batch has that ID.'},404)
      : c.json({error:'reason_required',message:`Give a reason of ${REASON_MIN} to ${REASON_MAX} characters.`},400);
    return c.json(out);
  } catch(error) { return refuse(c,503,{code:'deck_batch_refund_not_recorded',message:'The refund was not recorded. Charges already refunded stay refunded; press again to finish.',raw:error}); }
});
// ---------------------------------------------------------------------------
// D9828 (#9828): HQ's reads beside the refund (D9098). HQ's Admin and Super
// Admin, each read audited as the member's runs read is (the audit line names
// the member and the run, never a figure). None returns a balance or a
// refund's reason.
// ---------------------------------------------------------------------------
/** `?limit=` for the paged lists: 25 when absent, 1 to DECK_PAGE_MAX. */
const pageLimit=(raw:string|undefined)=>raw===undefined?25:Number(raw);
r.get('/deck-batches/:uid',async c=>{
  const actor=await requireHqAdmin(c);
  const uid=c.req.param('uid');
  if (!/^[A-Za-z0-9-]{8,64}$/.test(uid)) return refuse(c,404,{code:'batch_not_found',message:'No deck batch has that ID.'});
  try {
    const out=await readDeckBatch(c.env,uid);
    if (!out) return refuse(c,404,{code:'batch_not_found',message:'No deck batch has that ID.'});
    await logAdminAction(c.env,actor.id,(actor as any).email ?? '','ai_deck_batch_read',{member_id:out.member_id,batch_uid:uid});
    return c.json(out);
  } catch(error) { return refuse(c,503,{code:'deck_batch_unreadable',message:'Unreadable: this deck run could not be read.',raw:error}); }
});
/** A member's paged deck list: the gate, the limit, the member, the audit line and the read's own refusal. */
async function memberDeckPage(c:any,action:string,read:typeof memberDeckRuns|typeof memberDeckRefunds,unreadable:{code:string;message:string}) {
  const actor=await requireHqAdmin(c);
  const limit=pageLimit(c.req.query('limit'));
  if (!Number.isInteger(limit) || limit<1 || limit>DECK_PAGE_MAX) return refuse(c,400,{code:'invalid_limit',message:`Ask for 1 to ${DECK_PAGE_MAX} rows.`});
  try {
    const id=await memberOf(c);
    if (id===null) return refuse(c,404,{code:'ai_member_not_found',message:'No member has that ID.'});
    const out=await read(c.env,id,{before:c.req.query('before'),limit});
    await logAdminAction(c.env,actor.id,(actor as any).email ?? '',action,{member_id:id});
    return c.json(out);
  } catch(error) {
    if (error instanceof RangeError) return refuse(c,400,{code:'invalid_cursor',message:'That page cursor is not one this list gave.'});
    return refuse(c,503,{...unreadable,raw:error});
  }
}
r.get('/members/:userId/deck-batches',c=>memberDeckPage(c,'ai_member_deck_batches_read',memberDeckRuns,
  {code:'ai_member_deck_batches_unreadable',message:'Unreadable: this member\'s deck runs could not be read.'}));
r.get('/members/:userId/deck-refunds',c=>memberDeckPage(c,'ai_member_deck_refunds_read',memberDeckRefunds,
  {code:'ai_member_deck_refunds_unreadable',message:'Unreadable: this member\'s earlier deck refunds could not be read.'}));
r.get('/reconcile',async c=>{
  await requireSuperAdmin(c);
  try { return c.json(await reconcile(c.env)); }
  catch(error) { return refuse(c,503,{code:'ai_reconcile_unreadable',message:'Unreadable: the AI balances could not be reconciled.',raw:error}); }
});
export default r;
