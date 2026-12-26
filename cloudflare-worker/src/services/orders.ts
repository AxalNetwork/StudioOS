/**
 * One-time CART ORDER service (Worker, prod) — parity with the FastAPI dev
 * backend, conforming to .local/tasks/products-cart-contract.md.
 *
 * A cart order combines one or more `one_time` catalog SKUs into a SINGLE
 * combined PaymentIntent. Prices ALWAYS come from the mirrored Stripe catalog
 * (services/catalog.ts) — never trusted from the client. VAT (5% for UAE) and
 * promo discounts are recomputed server-side.
 *
 * Fulfilment (webhook or belt-and-suspenders /confirm) is idempotent on the
 * order_ref / payment_intent_id:
 *   1. Mark the `orders` row paid (no-op if already paid).
 *   2. Insert `user_products` rows (one per line, carrying quantity).
 *   3. Record the promo redemption (reuse promo_redemptions).
 *   4. Stamp the invoice number.
 *   5. Send a branded confirmation email (reuse sendBrandedInvoiceEmail).
 * Steps 3 to 5 each have their own completion record in `order_effects`
 * (D10430), and a later call runs again only the ones still missing.
 */
import type { Env } from '../types';
import { getCatalog, type CatalogProduct, type CatalogPrice } from './catalog';
import {
  computeDiscount,
  recordPaidRedemption,
  type PromoRow,
} from './promos';
import { canRedeemPromo, reservePromo, type Refusal } from './promoRedemption';
import { sendBrandedInvoiceEmailBound } from './email';
import { AXAL_ENTITIES } from './legalDocFormat';
import {
  renderOrderInvoiceDocument,
  renderInvoiceAttachment,
  orderInvoiceDownloadUrl,
  type InvoiceLayoutInput,
} from './orderInvoicePdf';
import { bindingKey } from '../util/schemaBootstrap';
import { suffixAmount } from '../../../frontend/src/lib/money.js';

// ---------------------------------------------------------------------------
// Money helpers.
// ---------------------------------------------------------------------------

/** VAT rate for a normalized billing country. 5% for UAE variants, else 0. */
export function vatRate(billingCountry?: string | null): number {
  if (!billingCountry) return 0;
  const norm = billingCountry.trim().toLowerCase();
  const UAE = new Set(['ae', 'uae', 'united arab emirates', 'dubai']);
  return UAE.has(norm) ? 0.05 : 0;
}

// ---------------------------------------------------------------------------
// Shapes.
// ---------------------------------------------------------------------------

export interface OrderItemInput {
  price_id: string;
  quantity: number;
}

export interface OrderLine {
  price_id: string;
  product_id: string;
  name: string;
  kind: string;
  quantity: number;
  unit_amount: number;
  line_total: number;
  /** D806: set on the lines of an order D794's auto-reload placed. */
  origin?: 'auto_reload';
}

export type OrderStatus = 'pending' | 'paid' | 'failed';

/** D10430 — the effects that follow payment and grant, each with its own record in `order_effects`. */
export const ORDER_EFFECTS = ['promo_redemption', 'invoice_number', 'receipt_email'] as const;
export type OrderEffect = (typeof ORDER_EFFECTS)[number];
export type OrderEffectState = 'pending' | 'done' | 'not_applicable' | 'failed' | 'unconfirmed';

export interface OrderFulfilment {
  /**
   * `complete`: every effect is done or does not apply. `partial`: `missing`
   * names the ones that are not. `not_recorded`: paid before the records
   * existed. `unreadable`: the records could not be read.
   */
  status: 'complete' | 'partial' | 'not_recorded' | 'unreadable';
  missing: OrderEffect[];
  effects: { effect: OrderEffect; state: OrderEffectState }[];
}

export interface Order {
  order_ref: string;
  status: OrderStatus;
  created_at: string;
  paid_at: string | null;
  currency: string;
  subtotal: number;
  discount_cents: number;
  vat_cents: number;
  total: number;
  promo_code: string | null;
  items: OrderLine[];
  /** D10430: the secondary effects of a paid order. `status` above says the payment and the grant. */
  fulfilment?: OrderFulfilment;
  ai_topup?: NonNullable<Awaited<ReturnType<typeof import('./aiCredits').orderTopUp>>> | { state: 'unreadable' };
}

interface OrderRow {
  id: string;
  order_ref: string;
  user_id: number;
  status: string;
  currency: string;
  subtotal_cents: number;
  discount_cents: number;
  vat_cents: number;
  total_cents: number;
  promo_code: string | null;
  billing_country: string | null;
  payment_intent_id: string | null;
  items_json: string;
  invoice_number: string | null;
  created_at: string;
  paid_at: string | null;
  /** D10438: the buyer as they were at purchase. All null on an order made before the columns existed. */
  billing_name: string | null;
  billing_email: string | null;
  billing_company: string | null;
  billing_vat_number: string | null;
}

// ---------------------------------------------------------------------------
// Schema bootstrap (idempotent; mirrors sql/migrations/152_cart_orders.sql
// and, for the four billing identity columns, D10438's migration).
// ---------------------------------------------------------------------------
const SCHEMA_READY = new WeakMap<object, boolean>();
export async function ensureOrdersSchema(env: Env): Promise<void> {
  if (SCHEMA_READY.get(bindingKey(env))) return;
  const stmts = [
    `CREATE TABLE IF NOT EXISTS orders (
      id                TEXT PRIMARY KEY,
      order_ref         TEXT NOT NULL UNIQUE,
      user_id           INTEGER NOT NULL,
      status            TEXT NOT NULL DEFAULT 'pending',
      currency          TEXT NOT NULL DEFAULT 'usd',
      subtotal_cents    INTEGER NOT NULL DEFAULT 0,
      discount_cents    INTEGER NOT NULL DEFAULT 0,
      vat_cents         INTEGER NOT NULL DEFAULT 0,
      total_cents       INTEGER NOT NULL DEFAULT 0,
      promo_code        TEXT,
      billing_country   TEXT,
      payment_intent_id TEXT,
      items_json        TEXT NOT NULL DEFAULT '[]',
      invoice_number    TEXT,
      created_at        TEXT NOT NULL DEFAULT (datetime('now')),
      paid_at           TEXT,
      billing_name       TEXT,
      billing_email      TEXT,
      billing_company    TEXT,
      billing_vat_number TEXT
    )`,
    `CREATE INDEX IF NOT EXISTS idx_orders_user ON orders(user_id, created_at DESC)`,
    `CREATE UNIQUE INDEX IF NOT EXISTS idx_orders_pi ON orders(payment_intent_id) WHERE payment_intent_id IS NOT NULL`,
    `CREATE TABLE IF NOT EXISTS user_products (
      id           TEXT PRIMARY KEY,
      user_id      INTEGER NOT NULL,
      order_ref    TEXT NOT NULL,
      product_id   TEXT,
      price_id     TEXT,
      kind         TEXT,
      label        TEXT,
      quantity     INTEGER NOT NULL DEFAULT 1,
      activated_at TEXT NOT NULL DEFAULT (datetime('now')),
      expires_at   TEXT,
      revoked_at   TEXT
    )`,
    `CREATE INDEX IF NOT EXISTS idx_user_products_user ON user_products(user_id)`,
    `CREATE INDEX IF NOT EXISTS idx_user_products_order ON user_products(order_ref)`,
  ];
  for (const s of stmts) {
    try {
      await env.DB.prepare(s).run();
    } catch (e) {
      console.warn('[orders] ensureOrdersSchema stmt failed:', (e as Error).message);
    }
  }
  SCHEMA_READY.set(bindingKey(env), true);
}

// ---------------------------------------------------------------------------
// order_ref generation — MRD-YYYY-XXXXX (5 uppercase base36 chars).
// ---------------------------------------------------------------------------
function randomBase36(len: number): string {
  const alphabet = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  const bytes = new Uint8Array(len);
  crypto.getRandomValues(bytes);
  let out = '';
  for (let i = 0; i < len; i++) out += alphabet[bytes[i] % 36];
  return out;
}

export function makeOrderRef(): string {
  const year = new Date().getUTCFullYear();
  return `MRD-${year}-${randomBase36(5)}`;
}

// ---------------------------------------------------------------------------
// SHA-1 hex — for the idempotency key fragment (items+promo+billing_country).
// ---------------------------------------------------------------------------
export async function sha1Hex(s: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-1', new TextEncoder().encode(s));
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

// ---------------------------------------------------------------------------
// Cart pricing — resolve every line from the catalog, reject non-one_time.
// ---------------------------------------------------------------------------
export interface PricedCart {
  lines: OrderLine[];
  subtotal: number;
  currency: string;
}

export type PriceError = { error: string };

/**
 * Resolve + price a cart against the mirrored catalog. Rejects any price that
 * is not an active `one_time` price. Currency is taken from the first line;
 * every line must share it. Returns a PriceError on any invalid line.
 */
export async function priceCart(
  env: Env,
  items: OrderItemInput[],
): Promise<PricedCart | PriceError> {
  if (!Array.isArray(items) || items.length === 0) return { error: 'empty_cart' };
  const catalog = await getCatalog(env);
  // Index price_id → { product, price }.
  const priceIndex = new Map<string, { product: CatalogProduct; price: CatalogPrice }>();
  for (const product of catalog) {
    for (const price of product.prices) priceIndex.set(price.id, { product, price });
  }

  const lines: OrderLine[] = [];
  let subtotal = 0;
  let currency: string | null = null;
  for (const item of items) {
    const priceId = typeof item.price_id === 'string' ? item.price_id : '';
    const quantity = Number(item.quantity);
    if (!priceId || !Number.isInteger(quantity) || quantity < 1) return { error: 'invalid_item' };
    const found = priceIndex.get(priceId);
    if (!found) return { error: 'not_one_time' };
    const { product, price } = found;
    if (!price.active || !product.active) return { error: 'not_one_time' };
    if (price.type !== 'one_time' || price.unit_amount == null) return { error: 'not_one_time' };
    if (currency === null) currency = price.currency;
    else if (currency !== price.currency) return { error: 'currency_mismatch' };
    const lineTotal = price.unit_amount * quantity;
    subtotal += lineTotal;
    lines.push({
      price_id: price.id,
      product_id: product.id,
      name: product.name,
      kind: product.kind,
      quantity,
      unit_amount: price.unit_amount,
      line_total: lineTotal,
    });
  }
  return { lines, subtotal, currency: currency ?? 'usd' };
}

// ---------------------------------------------------------------------------
// Promo — validate against the cart. Percent applies to subtotal; amount_off
// capped at subtotal. Uses the first line's product for the allow-list check.
// ---------------------------------------------------------------------------
export interface CartPromo {
  promo: PromoRow;
  discountCents: number;
  /** D4855: the ledger row holding this discount against the licence's ceiling, or null where none applies. */
  reservationRef: string | null;
}

/** D4855: a refused cart code carries the rule's refusal, so the route can say what is left. */
export type CartPromoRefusal = { error: string; refusal: Refusal };

export async function resolveCartPromo(
  env: Env,
  code: string,
  cart: PricedCart,
  userId: number,
  /** D4855: the cart's order id. Given, the discount is reserved against the ceiling; omitted, the cart is only checked. */
  reference?: string,
): Promise<CartPromo | CartPromoRefusal | PriceError> {
  // Validate against EVERY distinct product in the cart. A promo restricted to
  // a subset of products must not discount the whole subtotal — otherwise an
  // attacker could add one eligible SKU to discount ineligible ones. The promo
  // must be valid for all lines; discount is then computed on the full subtotal.
  const productIds = [...new Set(cart.lines.map((l) => l.product_id))];
  let promoRow: PromoRow | null = null;
  for (const productId of productIds) {
    // D1273: the member, for a code's per-member limits. A cart is one-time, so no interval.
    // D4855: the same rule every checkout asks, ceiling included.
    const v = await canRedeemPromo(env, { code, productId, amountCents: cart.subtotal, currency: cart.currency, buyer: { userId, interval: null }, reference });
    if (!v.ok) return { error: v.reason, refusal: v };
    promoRow = v.promo;
  }
  if (!promoRow) return { error: 'promo_invalid' };
  const { discountCents } = computeDiscount(promoRow, cart.subtotal);
  let reservationRef: string | null = null;
  if (reference) {
    // One reservation for the whole cart, however many products it holds.
    const taken = await reservePromo(env, { code, productId: productIds[0], amountCents: cart.subtotal, currency: cart.currency, buyer: { userId, interval: null }, reference });
    if (!taken.ok) return { error: taken.reason, refusal: taken };
    reservationRef = taken.reservation?.ref ?? null;
  }
  return { promo: promoRow, discountCents, reservationRef };
}

// ---------------------------------------------------------------------------
// Order row helpers.
// ---------------------------------------------------------------------------
function rowToOrder(row: OrderRow): Order {
  let items: OrderLine[] = [];
  try {
    items = JSON.parse(row.items_json) as OrderLine[];
  } catch {
    /* corrupt row → empty items */
  }
  const status: OrderStatus =
    row.status === 'paid' || row.status === 'failed' ? row.status : 'pending';
  return {
    order_ref: row.order_ref,
    status,
    created_at: row.created_at,
    paid_at: row.paid_at,
    currency: row.currency,
    subtotal: row.subtotal_cents,
    discount_cents: row.discount_cents,
    vat_cents: row.vat_cents,
    total: row.total_cents,
    promo_code: row.promo_code,
    items,
  };
}

interface EffectRow {
  order_ref: string;
  effect: OrderEffect;
  state: OrderEffectState;
  attempts: number;
}

async function effectRows(env: Env, orderRefs: string[]): Promise<EffectRow[]> {
  const res = await env.DB.prepare(
    'SELECT order_ref, effect, state, attempts FROM order_effects WHERE order_ref IN (SELECT value FROM json_each(?))',
  ).bind(JSON.stringify(orderRefs)).all<EffectRow>();
  return res.results ?? [];
}

const SETTLED: ReadonlySet<OrderEffectState> = new Set(['done', 'not_applicable']);

/** What an order's effect rows say. An effect with no row beside recorded ones is `pending`, never done. */
export function orderFulfilment(rows: Pick<EffectRow, 'effect' | 'state'>[]): OrderFulfilment {
  if (!rows.length) return { status: 'not_recorded', missing: [], effects: [] };
  const effects = ORDER_EFFECTS.map((effect) => ({
    effect,
    state: rows.find((r) => r.effect === effect)?.state ?? ('pending' as const),
  }));
  const missing = effects.filter((e) => !SETTLED.has(e.state)).map((e) => e.effect);
  return { status: missing.length ? 'partial' : 'complete', missing, effects };
}

/** Each paid order with its fulfilment. A failed read says so on the order rather than failing it. */
async function withFulfilment(env: Env, orders: Order[]): Promise<Order[]> {
  const paid = orders.filter((o) => o.status === 'paid');
  if (!paid.length) return orders;
  let rows: EffectRow[] | null = null;
  try {
    rows = await effectRows(env, paid.map((o) => o.order_ref));
  } catch (e) {
    console.warn('[orders] fulfilment records unreadable:', (e as Error).message);
  }
  for (const order of paid) {
    order.fulfilment = rows
      ? orderFulfilment(rows.filter((r) => r.order_ref === order.order_ref))
      : { status: 'unreadable', missing: [], effects: [] };
  }
  return orders;
}

export async function getOrderRow(env: Env, orderRef: string): Promise<OrderRow | null> {
  await ensureOrdersSchema(env);
  return env.DB.prepare('SELECT * FROM orders WHERE order_ref = ?').bind(orderRef).first<OrderRow>();
}

export async function getOrderRowByPi(env: Env, piId: string): Promise<OrderRow | null> {
  await ensureOrdersSchema(env);
  return env.DB.prepare('SELECT * FROM orders WHERE payment_intent_id = ?')
    .bind(piId)
    .first<OrderRow>();
}

/** Owner-scoped order fetch → Order view or null. */
export async function getOrderForUser(
  env: Env,
  orderRef: string,
  userId: number,
): Promise<Order | null> {
  const row = await getOrderRow(env, orderRef);
  if (!row || row.user_id !== userId) return null;
  const [order] = await withFulfilment(env, [rowToOrder(row)]);
  const { orderTopUp } = await import('./aiCredits');
  const topup = await orderTopUp(env, userId, orderRef);
  if (topup) order.ai_topup = topup;
  else if (order.items.some(line => line.kind === 'token_pack')) {
    // The order records a pack, but its purchase cannot yet be read. Preserve
    // the receipt without mistaking a paid order for credited tokens.
    order.ai_topup = { state: 'unreadable' };
  }
  return order;
}

/** All of a user's orders, most recent first. */
export async function listOrdersForUser(env: Env, userId: number): Promise<Order[]> {
  await ensureOrdersSchema(env);
  const res = await env.DB.prepare(
    'SELECT * FROM orders WHERE user_id = ? ORDER BY created_at DESC',
  )
    .bind(userId)
    .all<OrderRow>();
  return withFulfilment(env, (res.results ?? []).map(rowToOrder));
}

/**
 * Find an existing order for an idempotency signature (user + items+promo+
 * billing_country hash), stored in payment_intent_id-less lookup via a
 * deterministic order_ref cache in KV. We instead re-use the DB: match on
 * user_id + a stable signature stored in items_json's implicit hash is
 * impractical, so callers pass the computed signature and we look up by a
 * dedicated `sig` we stamp into the order's id prefix.
 */

/** D10438: what the buyer typed at checkout, already cleaned by `cleanBillingText`. */
export interface BillingIdentityInput {
  name?: string | null;
  company?: string | null;
  vatNumber?: string | null;
}

/** D10438: the longest value kept for each typed field, in characters. The checkout inputs stop at the same lengths. */
export const BILLING_TEXT_MAX = { name: 200, company: 200, vatNumber: 40 } as const;

/** One line of plain text: control and direction-override characters out, runs of space closed, cut to `max`. Null when nothing is left. */
export function cleanBillingText(raw: unknown, max: number): string | null {
  if (typeof raw !== 'string') return null;
  const line = raw
    .replace(/[\p{Cc}\u2028\u2029]+/gu, ' ')
    .replace(/[\u202A-\u202E\u2066-\u2069]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return [...line].slice(0, max).join('').trim() || null;
}

/** The four stored values: the account's email and name now, with what was typed over them. */
async function identityAtPurchase(env: Env, args: UpsertPendingArgs): Promise<Array<string | null>> {
  const account = await accountIdentity(env, args.userId);
  return [
    args.billing?.name || account?.name || null,
    account?.email || null,
    args.billing?.company || null,
    args.billing?.vatNumber || null,
  ];
}

async function accountIdentity(env: Env, userId: number): Promise<{ email: string | null; name: string | null } | null> {
  return env.DB.prepare('SELECT email, name FROM users WHERE id = ?')
    .bind(userId)
    .first<{ email: string | null; name: string | null }>();
}

/**
 * D10438: the buyer an order's invoice names, read from the order. An order
 * with neither name nor email stored was made before the columns existed, and
 * reads the account.
 */
async function buyerOnOrder(env: Env, row: OrderRow): Promise<{ email: string | null; name: string | null }> {
  if (row.billing_email || row.billing_name) return { email: row.billing_email, name: row.billing_name };
  return (await accountIdentity(env, row.user_id)) ?? { email: null, name: null };
}

export interface UpsertPendingArgs {
  id: string;
  orderRef: string;
  userId: number;
  currency: string;
  subtotal: number;
  discountCents: number;
  vatCents: number;
  total: number;
  promoCode: string | null;
  billingCountry: string | null;
  paymentIntentId: string | null;
  items: OrderLine[];
  /** D10438: typed at checkout. Left out, the order still records the account's name and email. */
  billing?: BillingIdentityInput;
}

/**
 * Insert (or return existing) a pending order keyed by its deterministic id
 * (sha1 signature). Idempotent: if the id already exists, the existing row is
 * returned (its order_ref/payment_intent_id are stable across refreshes).
 */
export async function upsertPendingOrder(
  env: Env,
  args: UpsertPendingArgs,
): Promise<OrderRow> {
  await ensureOrdersSchema(env);
  const existing = await env.DB.prepare('SELECT * FROM orders WHERE id = ?')
    .bind(args.id)
    .first<OrderRow>();
  if (existing) {
    // Refresh mutable pricing fields + payment_intent_id (still pending) so a
    // re-priced cart with the same signature stays consistent, but NEVER touch
    // a row that's already paid.
    if (existing.status === 'pending') {
      await env.DB.prepare(
        `UPDATE orders SET
           currency = ?, subtotal_cents = ?, discount_cents = ?, vat_cents = ?,
           total_cents = ?, promo_code = ?, billing_country = ?,
           payment_intent_id = ?, items_json = ?,
           billing_name = ?, billing_email = ?, billing_company = ?, billing_vat_number = ?
         WHERE id = ? AND status = 'pending'`,
      )
        .bind(
          args.currency,
          args.subtotal,
          args.discountCents,
          args.vatCents,
          args.total,
          args.promoCode,
          args.billingCountry,
          args.paymentIntentId,
          JSON.stringify(args.items),
          ...(await identityAtPurchase(env, args)),
          args.id,
        )
        .run();
      return (await env.DB.prepare('SELECT * FROM orders WHERE id = ?')
        .bind(args.id)
        .first<OrderRow>())!;
    }
    return existing;
  }
  await env.DB.prepare(
    `INSERT INTO orders
       (id, order_ref, user_id, status, currency, subtotal_cents, discount_cents,
        vat_cents, total_cents, promo_code, billing_country, payment_intent_id, items_json,
        billing_name, billing_email, billing_company, billing_vat_number)
     VALUES (?, ?, ?, 'pending', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      args.id,
      args.orderRef,
      args.userId,
      args.currency,
      args.subtotal,
      args.discountCents,
      args.vatCents,
      args.total,
      args.promoCode,
      args.billingCountry,
      args.paymentIntentId,
      JSON.stringify(args.items),
      ...(await identityAtPurchase(env, args)),
    )
    .run();
  return (await env.DB.prepare('SELECT * FROM orders WHERE id = ?')
    .bind(args.id)
    .first<OrderRow>())!;
}

/**
 * Insert a free/promo order (no PaymentIntent) as PENDING, so a subsequent
 * fulfilOrder() call atomically flips it to paid and runs the fulfilment
 * side-effects (grants, promo redemption, invoice, email) exactly once.
 * Inserting it as 'paid' would make fulfilOrder see changes=0 and skip them.
 * Idempotent on the deterministic id.
 */
export async function insertPaidFreeOrder(
  env: Env,
  args: UpsertPendingArgs,
): Promise<OrderRow> {
  await ensureOrdersSchema(env);
  const existing = await env.DB.prepare('SELECT * FROM orders WHERE id = ?')
    .bind(args.id)
    .first<OrderRow>();
  if (existing) {
    // D10438: a free order whose fulfilment failed is still pending, so its buyer may still change.
    if (existing.status !== 'pending') return existing;
    await env.DB.prepare(
      `UPDATE orders SET billing_name = ?, billing_email = ?, billing_company = ?, billing_vat_number = ?
         WHERE id = ? AND status = 'pending'`,
    ).bind(...(await identityAtPurchase(env, args)), args.id).run();
    return (await env.DB.prepare('SELECT * FROM orders WHERE id = ?').bind(args.id).first<OrderRow>())!;
  }
  await env.DB.prepare(
    `INSERT INTO orders
       (id, order_ref, user_id, status, currency, subtotal_cents, discount_cents,
        vat_cents, total_cents, promo_code, billing_country, payment_intent_id,
        items_json, billing_name, billing_email, billing_company, billing_vat_number)
     VALUES (?, ?, ?, 'pending', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      args.id,
      args.orderRef,
      args.userId,
      args.currency,
      args.subtotal,
      args.discountCents,
      args.vatCents,
      args.total,
      args.promoCode,
      args.billingCountry,
      args.paymentIntentId,
      JSON.stringify(args.items),
      ...(await identityAtPurchase(env, args)),
    )
    .run();
  return (await env.DB.prepare('SELECT * FROM orders WHERE id = ?')
    .bind(args.id)
    .first<OrderRow>())!;
}

// ---------------------------------------------------------------------------
// Fulfilment — idempotent on order_ref / payment_intent_id.
// ---------------------------------------------------------------------------

/**
 * Fulfil a paid order idempotently. Safe to call from both the webhook and the
 * /confirm belt-and-suspenders path, and safe to re-call (no-op once paid).
 *   1. Mark orders.status='paid', paid_at=now (no-op if already paid), and
 *   2. insert user_products rows (one per line, carrying quantity), both in
 *      one batch, so a failed grant leaves the order pending (#9855).
 *   3. Run each secondary effect (promo redemption, invoice number, receipt
 *      email) whose record is not settled, whoever marked the order paid (D10430).
 * An effect that fails never fails the call: the returned Order view's
 * `fulfilment` is then `partial` and names it. `dueOnly` (the scheduled retry) leaves an effect that is still resting,
 * or has used its runs, alone.
 *
 * `paidBy` is the payment that succeeded. Each time the checkout opens, the
 * order names a new payment, so the one that paid may be an earlier one. The
 * paid order names the payment that paid it (D10440).
 */
export async function fulfilOrder(env: Env, orderRef: string, paidBy: string | null = null, opts: { dueOnly?: boolean } = {}): Promise<Order | null> {
  await ensureOrdersSchema(env);
  const row = await getOrderRow(env, orderRef);
  if (!row) return null;

  const items = (() => {
    try {
      return JSON.parse(row.items_json) as OrderLine[];
    } catch {
      return [] as OrderLine[];
    }
  })();

  // Steps 1 and 2 — mark paid and grant, in one D1 batch (#9855). D1 runs a
  // batch as one transaction, so a grant that fails rolls the status back as
  // well: the order stays pending, the delivery fails (the webhook answers
  // 503) and the next delivery, or /confirm, runs the whole fulfilment once.
  // Before #9855 the status committed alone, and a retry that saw it paid
  // skipped the grant for good.
  //
  // The UPDATE only mutates a still-pending row, so a concurrent or
  // re-delivered fulfilment sees changes=0 and treats the order as already
  // paid. Its grant rows carry the same deterministic id per
  // (order_ref + price_id), so INSERT OR IGNORE adds nothing. An order already
  // read as paid runs no batch at all, so a redelivery never re-grants a row
  // that was since removed.
  // D755 §6: a token pack is a balance, not a licence, so its line grants no
  // row; the payment webhook alone credits it.
  // D10440: a payment event that arrives after the order's full refund or lost
  // dispute records the payment, and its grant is written already removed. Only
  // a reversal of the payment that paid counts, not one of another attempt.
  const { isTokenPackPrice } = await import('./aiCredits');
  if (row.status !== 'paid') {
    const grants: D1PreparedStatement[] = [];
    for (const line of items) {
      if (await isTokenPackPrice(env, line.price_id)) continue;
      const upId = await sha1Hex(`${orderRef}:${line.price_id}`);
      grants.push(
        env.DB.prepare(
          `INSERT OR IGNORE INTO user_products
             (id, user_id, order_ref, product_id, price_id, kind, label, quantity, revoked_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, 
             CASE WHEN EXISTS (SELECT 1 FROM order_reversals r WHERE r.order_ref = ? AND r.payment_intent_id = ? AND r.state IN ('full', 'lost')) THEN datetime('now') END)`,
        ).bind(
          upId,
          row.user_id,
          orderRef,
          line.product_id,
          line.price_id,
          line.kind,
          line.name,
          line.quantity,
          orderRef,
          paidBy ?? row.payment_intent_id,
        ),
      );
    }
    // D10430: the three effect records start `pending` in the same transaction,
    // so a crash straight after payment still leaves them named as missing.
    await env.DB.batch([
      env.DB.prepare(
        `UPDATE orders SET status = 'paid', paid_at = datetime('now'), payment_intent_id = COALESCE(?, payment_intent_id)
           WHERE order_ref = ? AND status != 'paid'`,
      ).bind(paidBy, orderRef),
      ...grants,
      ...ORDER_EFFECTS.map((effect) =>
        env.DB.prepare('INSERT OR IGNORE INTO order_effects (order_ref, effect) VALUES (?, ?)').bind(orderRef, effect)),
    ]);
  }

  const paid = await getOrderRow(env, orderRef);
  if (!paid) return null;
  await runMissingEffects(env, paid, items, opts.dueOnly === true);
  const [order] = await withFulfilment(env, [rowToOrder(paid)]);
  return order;
}

interface EffectOutcome {
  state: Exclude<OrderEffectState, 'pending'>;
  reason?: string;
}

/**
 * D10430 — run each effect whose record is `pending` or `failed`.
 *
 * The attempt is counted before the effect runs, so a crash inside one still
 * counts, and the state is written only after the effect answered. No write
 * replaces a settled state, so of two concurrent runs the one that saw the
 * effect happen wins. Nothing here throws: the order is already paid.
 *
 * `unconfirmed` is not run again. The send may have been accepted, and D10393
 * forbids sending it again under another identity.
 */
async function runMissingEffects(env: Env, row: OrderRow, items: OrderLine[], dueOnly: boolean): Promise<void> {
  let open: EffectRow[];
  try {
    open = (await effectRows(env, [row.order_ref])).filter((r) => r.state === 'pending' || r.state === 'failed');
  } catch (e) {
    console.warn('[orders] fulfilment records unreadable:', (e as Error).message);
    return;
  }
  for (const effect of ORDER_EFFECTS) {
    if (!open.some((r) => r.effect === effect)) continue;
    try {
      // The retry's bounds again, per effect: a sibling that is due must not bring in one still resting or out of runs.
      const claimed = await (dueOnly
        ? env.DB.prepare(
          `UPDATE order_effects SET attempts = attempts + 1, updated_at = datetime('now')
            WHERE order_ref = ? AND effect = ? AND state IN ('pending', 'failed')
              AND attempts < ? AND datetime(updated_at) <= datetime('now', '-' || (? * (1 << MAX(attempts - 1, 0))) || ' minutes')`,
        ).bind(row.order_ref, effect, EFFECT_RETRY.maxAttempts, EFFECT_RETRY.restMinutes)
        : env.DB.prepare(
          `UPDATE order_effects SET attempts = attempts + 1, updated_at = datetime('now')
            WHERE order_ref = ? AND effect = ? AND state IN ('pending', 'failed')`,
        ).bind(row.order_ref, effect)).run();
      if ((claimed.meta?.changes ?? 0) !== 1) continue;
      let outcome: EffectOutcome | null;
      try {
        outcome = await EFFECTS[effect](env, row, items);
      } catch (e) {
        console.warn(`[orders] ${effect} failed:`, (e as Error).message);
        outcome = { state: 'failed', reason: 'error' };
      }
      if (!outcome) continue; // another call is still running this effect; the record stays open
      await env.DB.prepare(
        `UPDATE order_effects SET state = ?, reason = ?, updated_at = datetime('now')
          WHERE order_ref = ? AND effect = ? AND state NOT IN ('done', 'not_applicable')`,
      ).bind(outcome.state, outcome.reason ?? null, row.order_ref, effect).run();
    } catch (e) {
      console.warn(`[orders] ${effect} not recorded:`, (e as Error).message);
    }
  }
}

const EFFECTS: Record<OrderEffect, (env: Env, row: OrderRow, items: OrderLine[]) => Promise<EffectOutcome | null>> = {
  promo_redemption: recordOrderPromo,
  invoice_number: stampInvoiceNumber,
  receipt_email: sendOrderReceipt,
};

/** Idempotent on the PaymentIntent id, or on `order:<order_ref>` for a free order. */
async function recordOrderPromo(env: Env, row: OrderRow, items: OrderLine[]): Promise<EffectOutcome> {
  if (!row.promo_code) return { state: 'not_applicable' };
  const { getPromoByCode } = await import('./promos');
  const promo = await getPromoByCode(env, row.promo_code);
  if (!promo) return { state: 'failed', reason: 'promo_not_found' };
  // D1274: a cart names its product and price only when it holds one.
  const products = new Set(items.map((l) => l.product_id));
  const prices = new Set(items.map((l) => l.price_id));
  await recordPaidRedemption(env, {
    promoId: promo.id,
    userId: row.user_id,
    paymentIntentId: row.payment_intent_id || `order:${row.order_ref}`,
    detail: {
      source: 'cart',
      productId: products.size === 1 ? [...products][0] : null,
      priceId: prices.size === 1 ? [...prices][0] : null,
      amountBeforeCents: row.subtotal_cents,
      discountCents: row.discount_cents,
      currency: row.currency,
    },
  });
  return { state: 'done' };
}

/** The invoice number is the order reference; the PDF is rendered on request from the order. */
async function stampInvoiceNumber(env: Env, row: OrderRow): Promise<EffectOutcome> {
  await env.DB.prepare('UPDATE orders SET invoice_number = ? WHERE order_ref = ?')
    .bind(row.order_ref, row.order_ref)
    .run();
  return { state: 'done' };
}

/** The branded confirmation email, with the PDF attached. */
async function sendOrderReceipt(env: Env, row: OrderRow, items: OrderLine[]): Promise<EffectOutcome | null> {
  const orderRef = row.order_ref;
  // D10438: the receipt names the buyer the order recorded. It is delivered to the account's address
  // now (the `order_receipt` binding below reads it), so the account decides whether it can be sent.
  if (!(await accountIdentity(env, row.user_id))?.email) return { state: 'not_applicable', reason: 'no_email_on_file' };
  // D10439: a failed render is logged and the receipt names the download page instead.
  const invoice = await renderInvoiceAttachment(orderRef, () => renderOrderInvoicePdf(env, orderRef), {
    downloadUrl: orderInvoiceDownloadUrl(String(env.PUBLIC_BASE_URL || (env as any).APP_URL || 'https://axal.vc'), orderRef),
  });
  const { isTokenPackPrice } = await import('./aiCredits');
  let topUp: { usageUrl: string } | null = null;
  for (const line of items) {
    if (await isTokenPackPrice(env, line.price_id)) {
      const base = String(env.PUBLIC_BASE_URL || (env as any).APP_URL || 'https://axal.vc').replace(/\/$/, '');
      topUp = { usageUrl: `${base}/account/usage#top-ups` };
      break;
    }
  }
  // D8536 — to the buyer the order row names, under the reference
  // `billing:order_receipt:<order_ref>:1`: a re-run of this step for the
  // same order is answered from the ledger instead of mailed again.
  const sent = await sendBrandedInvoiceEmailBound(env, { flow: 'billing', subject: { kind: 'order_receipt', id: orderRef }, attempt: 1, needsLedger: true }, {
    name: (await buyerOnOrder(env, row)).name,
    amountCents: row.total_cents,
    currency: row.currency,
    description: items.map((l) => `${l.name} ×${l.quantity}`).join(', ') || 'Axal StudioOS',
    invoiceNumber: orderRef,
    pdfBytes: invoice.pdfBytes,
    invoiceDownloadUrl: invoice.downloadUrl,
    // The day it was paid, which on a retry is not today. `paid_at` is SQLite's UTC text.
    paidAt: row.paid_at ? new Date(`${row.paid_at.replace(' ', 'T')}Z`) : new Date(),
    seller: AXAL_ENTITIES.management.name,
    topUp,
  });
  if (sent.state === 'accepted' || sent.state === 'delivered') return { state: 'done' };
  if (sent.state === 'timed_out') {
    // The ledger answers `timed_out` for a row another call is still sending, too. That call records
    // the outcome; settling it here as `unconfirmed` would stop the retry of a send that was refused.
    if (sent.reconciled) {
      // A send still `sending` after 15 minutes died with its Worker: its outcome is unknown, so it is not sent again.
      const ref = await env.DB.prepare("SELECT state, datetime(updated_at) <= datetime('now', '-15 minutes') AS stale FROM email_send_refs WHERE ref = ?")
        .bind(sent.ref).first<{ state: string; stale: number }>();
      if (ref?.state !== 'timed_out' && !(ref?.state === 'sending' && ref.stale)) return null;
    }
    return { state: 'unconfirmed', reason: 'timed_out' };
  }
  return { state: 'failed', reason: sent.reason ?? sent.state };
}

/**
 * D10430, D11035 — the retry's bounds: orders per call, orders per tick, runs per effect, and the first rest between
 * runs. The rest doubles after each run (10, 20, 40 … 640 minutes), so the eight runs span about 21 hours.
 */
export const EFFECT_RETRY = { batch: 20, tick: 5, maxAttempts: 8, restMinutes: 10 } as const;

/**
 * Run `fulfilOrder` again for paid orders with an effect still `pending` or
 * `failed`, oldest first. An effect run `maxAttempts` times no longer brings
 * its order in; the order stays `partial`. The scheduled handler calls this
 * every five minutes (D11035).
 */
export async function retryMissingOrderEffects(
  env: Env,
  limit: number = EFFECT_RETRY.batch,
): Promise<{ tried: number; complete: number; partial: string[] }> {
  const due = await env.DB.prepare(
    `SELECT e.order_ref AS order_ref FROM order_effects e JOIN orders o ON o.order_ref = e.order_ref
      WHERE e.state IN ('pending', 'failed') AND e.attempts < ? AND o.status = 'paid'
        AND datetime(e.updated_at) <= datetime('now', '-' || (? * (1 << MAX(e.attempts - 1, 0))) || ' minutes')
      GROUP BY e.order_ref ORDER BY MIN(e.updated_at) LIMIT ?`,
  )
    .bind(EFFECT_RETRY.maxAttempts, EFFECT_RETRY.restMinutes, Math.max(1, Math.min(limit, EFFECT_RETRY.batch)))
    .all<{ order_ref: string }>();
  const out = { tried: 0, complete: 0, partial: [] as string[] };
  for (const { order_ref } of due.results ?? []) {
    out.tried += 1;
    let status: string | undefined;
    try {
      status = (await fulfilOrder(env, order_ref, null, { dueOnly: true }))?.fulfilment?.status;
    } catch (e) {
      console.warn('[orders] effect retry failed:', (e as Error).message);
    }
    if (status === 'complete') out.complete += 1;
    else out.partial.push(order_ref);
  }
  return out;
}

// ---------------------------------------------------------------------------
// PDF invoice — reuse the shared pdf-lib renderer. The legal-document renderer
// (renderAgreementPdf) is agreement-specific, so we render a clean itemised
// invoice here using the same pdf-lib primitives already bundled in the worker.
// ---------------------------------------------------------------------------
/** D755 (#1914) §17: the words a token pack's invoice line reads; `cents` is the line's face value. */
export function tokenPackLineWords(cents: number): string {
  const dollars = cents % 100 === 0 ? String(cents / 100) : (cents / 100).toFixed(2);
  return `$${dollars} of tokens — added to your AI top-up balance`;
}
export const TOKEN_PACK_INVOICE_NOTE = 'Tokens never expire. VAT, where it applies, is not part of the tokens.';

function formatMoneyCents(cents: number, currency: string): string {
  return suffixAmount(cents, (currency || 'usd').toUpperCase()) ?? '';
}

/** D10439 (#10439): the invoice's words for `layoutOrderInvoice`, read from the order (D10438: the buyer too). */
export async function orderInvoiceInput(env: Env, orderRef: string): Promise<InvoiceLayoutInput> {
  const row = await getOrderRow(env, orderRef);
  if (!row) throw new Error('order_not_found');
  const items = (() => {
    try {
      return JSON.parse(row.items_json) as OrderLine[];
    } catch {
      return [] as OrderLine[];
    }
  })();
  const buyer = await buyerOnOrder(env, row);

  // D10439 (#10439): the words only; encoding, truncation and pages are `orderInvoicePdf.ts`'s.
  // D755 (#1914): every cart order is `marketplace`, paid to Management
  // (D707), so the seller is Axal VC Management LLC.
  const seller = AXAL_ENTITIES.management;
  const billedTo: string[] = [];
  const named = [buyer.name, buyer.email].filter(Boolean).join(' · ');
  if (named) billedTo.push(`Billed to: ${named}`);
  if (row.billing_company) billedTo.push(`Company: ${row.billing_company}`);
  if (row.billing_vat_number) billedTo.push(`VAT number: ${row.billing_vat_number}`);
  const { isTokenPackPrice } = await import('./aiCredits');
  const packLines = await Promise.all(items.map((l) => isTokenPackPrice(env, l.price_id)));
  const totals: InvoiceLayoutInput['totals'] = [{ label: 'Subtotal', amount: formatMoneyCents(row.subtotal_cents, row.currency) }];
  if (row.discount_cents > 0) totals.push({ label: 'Discount', amount: formatMoneyCents(-row.discount_cents, row.currency) });
  totals.push({ label: 'VAT', amount: formatMoneyCents(row.vat_cents, row.currency) });
  totals.push({ label: 'Total', amount: formatMoneyCents(row.total_cents, row.currency), strong: true });
  return {
    orderRef,
    sellerName: seller.name,
    sellerDescriptor: seller.descriptor,
    date: (row.paid_at || row.created_at || '').slice(0, 10),
    billedTo,
    status: row.status.toUpperCase(),
    lines: items.map((line, i) => ({
      label: packLines[i] ? tokenPackLineWords(line.line_total) : line.name || line.price_id,
      quantity: String(line.quantity),
      amount: formatMoneyCents(line.line_total, row.currency),
    })),
    totals,
    // A mixed order cannot exist (CR1 refuses it), so a pack line means a pack order.
    note: packLines.some(Boolean) ? TOKEN_PACK_INVOICE_NOTE : null,
  };
}

export async function renderOrderInvoicePdf(env: Env, orderRef: string): Promise<Uint8Array> {
  const input = await orderInvoiceInput(env, orderRef);
  const { bytes } = await renderOrderInvoiceDocument(input, {
    title: `Invoice ${orderRef}`,
    author: AXAL_ENTITIES.management.name,
  });
  return bytes;
}

// ---------------------------------------------------------------------------
// Refunds and disputes (D10440).
// ---------------------------------------------------------------------------
// D10440 (#10440): what a refund or a dispute does to a one-time cart order's licences.
//
// The owner's rule: a full refund or a lost dispute removes the licence for good. An open dispute leaves it until it
// is decided. A partial refund keeps it, and only the amount is recorded.
//
// ORDER DOES NOT MATTER. Each refunded charge and each dispute is one row that only moves forward (`partial` to `full`,
// `open` to `won` or `lost`), so a repeat or a late event cannot undo a later one. The transaction that writes a grant
// (`fulfilOrder`) and the one that writes a reversal both look for a full refund or a lost dispute, so whichever comes
// second marks the grant removed.
//
// ONLY THE PAYMENT THAT PAID COUNTS. Opening the checkout again makes a second payment for the same order. Each row names
// its payment, and only a reversal of the payment the paid order names removes the licences.
//
// Called only from the verified Stripe webhook (`routes/billing.ts`). Token packs are a balance, not a licence, and stay
// with `aiCreditReversals.ts`.

const refOf = (v: unknown, prefixes: readonly string[]) =>
  typeof v === 'string' && /^[a-z]{2}_[A-Za-z0-9]+$/.test(v) && prefixes.includes(v.slice(0, 2)) ? v : null;
const cents = (v: unknown) => (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : null);

/**
 * The cart order a charge or dispute belongs to, or null when it is another payment's. A pending order names only its
 * newest payment; a charge also carries the metadata its payment was made with (`routes/orders.ts`), which finds the order
 * for an earlier one.
 */
async function orderFor(env: Env, paymentIntent: unknown, meta?: any): Promise<{ orderRef: string; pi: string } | null> {
  const pi = typeof paymentIntent === 'string' ? paymentIntent : (paymentIntent as { id?: unknown } | null)?.id;
  if (typeof pi !== 'string' || !pi) return null;
  const named = meta?.kind === 'cart_order' && typeof meta.order_ref === 'string' ? meta.order_ref.trim() : '';
  const row = await getOrderRowByPi(env, pi) ?? (named ? await getOrderRow(env, named) : null);
  if (!row) return null;
  // The local webhook may accept an unsigned event. It cannot remove a licence.
  if (!env.STRIPE_WEBHOOK_SECRET) throw new Error('order reversal webhook is not configured');
  return { orderRef: row.order_ref, pi };
}

async function record(env: Env, { orderRef, pi }: { orderRef: string; pi: string }, kind: 'refund' | 'dispute', sourceRef: string, state: string, amount: number): Promise<void> {
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO order_reversals (order_ref, source_ref, payment_intent_id, kind, state, amount_cents) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (order_ref, source_ref) DO UPDATE SET
         state = CASE WHEN excluded.state IN ('full', 'lost') OR (excluded.state = 'won' AND order_reversals.state = 'open')
                      THEN excluded.state ELSE order_reversals.state END,
         amount_cents = MAX(order_reversals.amount_cents, excluded.amount_cents), updated_at = datetime('now')`,
    ).bind(orderRef, sourceRef, pi, kind, state, amount),
    env.DB.prepare(`UPDATE user_products SET revoked_at = datetime('now') WHERE order_ref = ? AND revoked_at IS NULL
        AND EXISTS (SELECT 1 FROM order_reversals r JOIN orders o ON o.order_ref = r.order_ref AND o.payment_intent_id = r.payment_intent_id
          WHERE r.order_ref = user_products.order_ref AND r.state IN ('full', 'lost'))`)
      .bind(orderRef),
  ]);
}

/** `charge.refunded`. `amount_refunded` is the running total, so a second partial refund moves the same row. True when a cart order paid it. */
export async function recordOrderRefund(env: Env, charge: any): Promise<boolean> {
  const order = await orderFor(env, charge?.payment_intent, charge?.metadata);
  if (!order) return false;
  const id = refOf(charge?.id, ['ch', 'py']);
  const total = cents(charge?.amount);
  const refunded = cents(charge?.amount_refunded);
  if (!id || !total || refunded === null) throw new Error('order refund unreadable');
  if (refunded > 0) await record(env, order, 'refund', id, refunded >= total ? 'full' : 'partial', refunded);
  return true;
}

/** `charge.dispute.created` and `charge.dispute.closed`. A warning that closed is a dispute won. True when a cart order paid it. */
export async function recordOrderDispute(env: Env, dispute: any): Promise<boolean> {
  const order = await orderFor(env, dispute?.payment_intent);
  if (!order) return false;
  const id = refOf(dispute?.id, ['dp', 'du']);
  const amount = cents(dispute?.amount);
  const status = dispute?.status;
  if (!id || amount === null || typeof status !== 'string') throw new Error('order dispute unreadable');
  const state = status === 'lost' ? 'lost' : status === 'won' || status === 'warning_closed' ? 'won' : 'open';
  await record(env, order, 'dispute', id, state, amount);
  return true;
}
