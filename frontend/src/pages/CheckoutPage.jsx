// /checkout — auth-protected cart checkout, or one isolated D755 token pack.
//   Left  = editable order summary + promo (subtotal / discount / VAT / total).
//   Right = Stripe Elements (Payment Intents) with #6B46C1 accent, prefilled
//           email, card, name, billing address (country drives VAT), optional
//           company / VAT number, save-payment-method toggle.
//
// Flow: createOrderIntent → get client_secret → confirm with Stripe →
// confirmOrder → redirect to /checkout/confirmation?order=MRD-YYYY-XXXXX.
// Prices/discount/VAT are recomputed server-side by /orders/intent — the client
// summary is a live preview only.
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Navigate, useNavigate, useLocation } from 'react-router-dom';
import { MODELS_PATH, TOKEN_PACKS_PATH, TOPUP_UNAVAILABLE, aiTokenState, packLabel, packOfferLines, sellableLine } from '../lib/aiTokens';
import { aiBudgetApi } from '../lib/api/aiBudget';
import { Elements, PaymentElement, AddressElement, useElements, useStripe } from '@stripe/react-stripe-js';
import { Loader2, Lock, AlertTriangle, ArrowLeft, ShoppingCart, CheckCircle2 } from 'lucide-react';
import { api } from '../lib/api';
import { useAuth } from '../hooks/useAuthSync';
import { useSettings } from '../contexts/SettingsContext';
import { getStripe, buildAppearance } from '../lib/stripe';
import { useCart } from '../components/products/useCart';
import { formatMoney, vatRate, cycleCadenceLabel } from '../components/products/productsShared';
import { canPay, promoRefusalOf, quoteFromIntent, quoteKey, quoteView } from './checkout/checkoutQuote.js';
import { BILLING_MAX, IDENTITY_NOT_SAVED, IDENTITY_PAUSE_MS, billingFields, identityKey } from './checkout/billingIdentity.js';

const PROMO_REASONS = {
  not_found: "That code isn't valid.",
  inactive: 'This code is no longer active.',
  expired: 'This code has expired.',
  product_not_eligible: "This code doesn't apply to these items.",
  product_list_unreadable: "This code can't be applied right now.",
  usage_limit_reached: 'This code has reached its usage limit.',
  currency_mismatch: "This code can't be used for this purchase.",
  // D1273 (#3299): a code's billing period and its per-member limits.
  interval_not_eligible: "This code doesn't apply to this billing period.",
  already_used: "You've already used this code.",
  not_first_purchase: 'This code is for a first purchase only.',
  first_purchase_unreadable: "We couldn't confirm this is your first purchase. Try again in a moment.",
  // D4855 (#4855): the licence's promotion ceiling.
  ceiling_exceeded: "This code's discount is more than this licence's promotion budget has left. Pay without it.",
  ceiling_unreadable: "This code can't be checked right now. Try again in a moment.",
};

// Left column — editable order summary + promo.
// D10437: discount, VAT and total are the Worker's latest quote (`view`, from
// checkout/checkoutQuote.js), never browser arithmetic. While a newer quote is
// read the rows say so; a failed read says the total could not be read.
export function OrderSummary({ cart, appliedPromo, onPromoChange, view = { state: 'updating', figures: null }, onRetry, promoNotice = null, pack = null }) {
  const [code, setCode] = useState(appliedPromo?.code || '');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(null);

  useEffect(() => { setCode(appliedPromo?.code || ''); }, [appliedPromo]);

  const figures = view?.state === 'current' ? view.figures : null;
  const net = figures ? Math.max(0, figures.subtotal - figures.discount) : 0;
  const vatPct = figures?.estimate ? Math.round(figures.estimate * 100) : figures && net > 0 ? Math.round((figures.vat * 100) / net) : null;
  const pending = view?.state === 'unreadable' ? '—' : 'Updating…';
  const shown = (v) => (figures ? formatMoney(v, figures.currency || cart.currency) : pending);

  const apply = useCallback(async () => {
    const trimmed = code.trim();
    if (!trimmed || busy || !cart.items.length) return;
    setBusy(true); setMsg(null);
    try {
      const res = await api.validatePromo({ code: trimmed, price_id: cart.items[0].price_id });
      if (!res?.valid) {
        onPromoChange(null);
        setMsg({ ok: false, text: PROMO_REASONS[res?.reason] || "That code can't be applied." });
      } else {
        // D10437: the code only; the discount is whatever the next quote says.
        const { discount_cents: _browserDiscount, ...validated } = res;
        onPromoChange({ ...validated, code: res.code || trimmed });
        setMsg({ ok: true, text: res.free ? 'Your order is free.' : 'Promo applied.' });
      }
    } catch (e) {
      onPromoChange(null);
      setMsg({ ok: false, text: e?.message || "Couldn't check that code." });
    } finally { setBusy(false); }
  }, [code, busy, cart.items, onPromoChange]);

  return (
    <div className="rounded-xl border border-gray-200 dark:border-gray-800 bg-white dark:bg-gray-900 p-5">
      <h2 className="text-sm font-semibold text-gray-900 dark:text-gray-100 mb-3">Order summary</h2>
      <div className="divide-y divide-gray-100 dark:divide-gray-800">
        {cart.items.map((l) => (
          <div key={l.price_id} className="py-3">
            <div className="flex justify-between gap-3">
              <div className="min-w-0">
                <div className="text-sm font-medium text-gray-900 dark:text-gray-100 truncate">{pack ? `${packLabel(pack.unit_amount)} · One-time purchase` : l.name}</div>
                {!pack && <div className="text-xs text-gray-500 dark:text-gray-400">{cycleCadenceLabel(l.cycle || 'onetime')}</div>}
              </div>
              {!pack && <button onClick={() => l && cart.remove(l.price_id)} className="text-xs text-gray-400 hover:text-red-500 h-fit">Remove</button>}
            </div>
            <div className="mt-2 flex items-center justify-between">
              {!pack && <div className="inline-flex items-center border border-gray-300 dark:border-gray-700 rounded-lg overflow-hidden">
                <button onClick={() => cart.changeQty(l.price_id, -1)} className="w-7 h-8 text-gray-500 hover:bg-gray-50 dark:hover:bg-gray-800">−</button>
                <span className="min-w-[24px] text-center text-sm font-semibold text-gray-900 dark:text-gray-100">{l.quantity}</span>
                <button onClick={() => cart.changeQty(l.price_id, 1)} className="w-7 h-8 text-gray-500 hover:bg-gray-50 dark:hover:bg-gray-800">+</button>
              </div>}
              <span className="text-sm font-bold text-gray-900 dark:text-gray-100">
                {formatMoney((Number(l.unit_amount) || 0) * l.quantity, l.currency)}
              </span>
            </div>
          </div>
        ))}
      </div>

      {pack && <p className="mt-3 text-sm text-gray-600 dark:text-gray-300">Adds {formatMoney(pack.unit_amount, pack.currency)} to your top-up balance once the payment is confirmed.</p>}
      {pack && packOfferLines(pack).map(line => <p key={line} className="mt-1 text-sm text-gray-600 dark:text-gray-300" data-testid="checkout-pack-offer">{line}</p>)}
      {!pack && <><div className="mt-4 flex gap-2">
        <input
          value={code}
          onChange={(e) => { setCode(e.target.value); setMsg(null); }}
          onKeyDown={(e) => { if (e.key === 'Enter') apply(); }}
          placeholder="Promo code"
          autoCapitalize="characters"
          className="flex-1 h-10 px-3 rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-900 text-sm text-gray-900 dark:text-gray-100 placeholder-gray-400 focus:outline-none focus:ring-2 focus:ring-violet-500"
        />
        <button onClick={apply} disabled={busy || !code.trim()} className="h-10 px-4 rounded-lg border border-gray-300 dark:border-gray-700 text-sm font-semibold text-gray-700 dark:text-gray-200 hover:bg-gray-50 dark:hover:bg-gray-800 disabled:opacity-50">
          {busy ? <Loader2 size={14} className="animate-spin" /> : 'Apply'}
        </button>
      </div>
      {promoNotice && !msg && (
        <p data-testid="checkout-promo-notice" className="mt-2 text-xs flex items-center gap-1 text-red-600 dark:text-red-400">
          <AlertTriangle size={12} /> {promoNotice}
        </p>
      )}
      {msg && (
        <p className={`mt-2 text-xs flex items-center gap-1 ${msg.ok ? 'text-emerald-600 dark:text-emerald-400' : 'text-red-600 dark:text-red-400'}`}>
          {msg.ok ? <CheckCircle2 size={12} /> : <AlertTriangle size={12} />} {msg.text}
        </p>
      )}

      </>}
      <div data-testid="checkout-totals" data-quote-state={view?.state} aria-busy={view?.state === 'updating'} className={`mt-4 space-y-2 text-sm border-t border-gray-200 dark:border-gray-800 pt-4 ${view?.state === 'updating' ? 'animate-pulse' : ''}`}>
        <div className="flex justify-between text-gray-500 dark:text-gray-400">
          <span>Subtotal</span>
          <span data-testid="checkout-subtotal" className="text-gray-900 dark:text-gray-100 font-semibold">{shown(figures?.subtotal)}</span>
        </div>
        {figures && figures.discount > 0 && (
          <div className="flex justify-between text-emerald-600 dark:text-emerald-400">
            <span>Discount ({appliedPromo?.code})</span>
            <span data-testid="checkout-discount" className="font-semibold">−{shown(figures.discount)}</span>
          </div>
        )}
        <div className="flex justify-between text-gray-500 dark:text-gray-400">
          <span>{vatPct === null ? 'VAT' : `VAT (${vatPct}%${figures?.estimate ? ', est.' : ''})`}</span>
          <span data-testid="checkout-vat" className="text-gray-900 dark:text-gray-100 font-semibold">{shown(figures?.vat)}</span>
        </div>
        <div className="flex justify-between items-baseline pt-2 border-t border-gray-200 dark:border-gray-800">
          <span className="text-sm font-bold text-gray-900 dark:text-gray-100">Total</span>
          <span data-testid="checkout-total" className="text-2xl font-extrabold text-gray-900 dark:text-gray-100">{shown(figures?.total)}</span>
        </div>
        {view?.state === 'unreadable' && (
          <div data-testid="checkout-quote-unreadable" className="rounded-lg border border-red-300 dark:border-red-700 bg-red-50 dark:bg-red-900/20 p-3 text-sm text-red-700 dark:text-red-300 flex items-center justify-between gap-2">
            <span className="flex items-start gap-2"><AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" /> The total could not be read.</span>
            {onRetry && <button type="button" data-testid="checkout-quote-retry" onClick={onRetry} className="text-xs font-semibold underline">Try again</button>}
          </div>
        )}
      </div>
    </div>
  );
}

// Right column — Stripe payment form (mounted inside <Elements>).
function PaymentForm({ email, fullName, onCountryChange, onPay, submitting, error, quoteCurrent = false }) {
  const stripe = useStripe();
  const elements = useElements();
  const [ready, setReady] = useState(false);

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!stripe || !elements || !quoteCurrent) return;
    onPay(stripe, elements);
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      <div>
        <label className="block text-xs font-medium text-gray-600 dark:text-gray-400 mb-1">Email</label>
        <input
          type="email"
          value={email}
          disabled
          className="w-full rounded-lg border border-gray-300 dark:border-gray-700 bg-gray-50 dark:bg-gray-800 px-3 py-2 text-sm text-gray-500 dark:text-gray-400"
        />
      </div>

      <div>
        <label className="block text-xs font-medium text-gray-600 dark:text-gray-400 mb-1">Card details</label>
        <PaymentElement options={{ layout: 'tabs' }} onReady={() => setReady(true)} />
      </div>

      <div>
        <label className="block text-xs font-medium text-gray-600 dark:text-gray-400 mb-1">Billing address</label>
        <AddressElement
          options={{
            mode: 'billing',
            fields: { phone: 'never' },
            defaultValues: {
              ...(fullName ? { name: fullName } : {}),
              address: { country: 'US' },
            },
          }}
          onChange={(ev) => {
            if (ev?.value?.address?.country) onCountryChange(ev.value.address.country);
          }}
        />
      </div>

      {error && (
        <div className="rounded-lg border border-red-300 dark:border-red-700 bg-red-50 dark:bg-red-900/20 p-3 text-sm text-red-700 dark:text-red-300 flex items-start gap-2">
          <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      <button
        type="submit"
        disabled={!stripe || !elements || submitting || !ready || !quoteCurrent}
        className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 bg-violet-600 hover:bg-violet-700 text-white rounded-lg text-sm font-semibold disabled:opacity-50 transition-colors"
      >
        {submitting ? <><Loader2 className="w-4 h-4 animate-spin" /> Processing…</> : 'Pay & complete order'}
      </button>
      <p className="text-xs text-gray-500 dark:text-gray-400 flex items-center justify-center gap-1.5">
        <Lock className="w-3 h-3" /> Secured by Stripe · Your card details never touch our servers.
      </p>
    </form>
  );
}

// A pack and the retired URL never mount useCart: even a stored promo stays untouched.
export default function CheckoutPage() {
  const location = useLocation();
  const params = new URLSearchParams(location.search);
  if (params.get('ai_topup') === '1') return <Navigate to={TOKEN_PACKS_PATH} replace />;
  if (params.has('token_pack')) return <TokenPackCheckout key={params.get('token_pack')} uid={params.get('token_pack')} />;
  return <CartCheckout />;
}

function CartCheckout() {
  const cart = useCart();
  return <Checkout cart={cart} />;
}

export function TokenPackCheckout({ uid }) {
  const [reading, setReading] = useState({ loading: true });
  useEffect(() => {
    let live = true;
    setReading({ loading: true });
    aiBudgetApi.topUp().then(data => { if (live) setReading({ data }); })
      .catch(() => { if (live) setReading({ error: true }); });
    return () => { live = false; };
  }, [uid]);
  // CR7 consumes CR2's pack list, not D750's deprecated single-product fields.
  const state = aiTokenState(reading);
  // The environment fallback has no pack uid; its advertised price id is its key.
  const pack = state === 'ready' && Array.isArray(reading.data?.packs)
    ? reading.data.packs.find(p => p.uid === uid || (p.uid == null && p.price_id === uid)) : null;
  const cart = useMemo(() => pack && sellableLine(pack) ? {
    items: [{ ...pack, name: packLabel(pack.unit_amount), quantity: 1, cycle: 'onetime' }],
    subtotal: pack.unit_amount, currency: pack.currency, promo: null,
  } : null, [pack]);
  if (state !== 'ready' || !cart) return <div className="max-w-lg mx-auto py-16 text-center text-gray-700 dark:text-gray-300" aria-busy={state === 'loading'}>
    <h1 className="text-lg font-bold">{state === 'loading' ? 'Loading token pack…' : state === 'unreadable' ? 'Unreadable' : TOPUP_UNAVAILABLE}</h1>
    {state === 'unreadable' && <p>The token pack could not be read. Refresh to retry.</p>}
    <a href={MODELS_PATH} className="mt-4 inline-flex text-violet-600 dark:text-violet-400">Back to Models</a>
  </div>;
  return <Checkout cart={cart} pack={pack} />;
}

export function Checkout({ cart, pack = null }) {
  const navigate = useNavigate();
  const { user } = useAuth();
  const { effectiveTheme } = useSettings();
  const isDark = effectiveTheme === 'dark';

  const email = user?.email || '';
  const fullName = user?.full_name || user?.name || '';

  const stripePromise = useMemo(() => getStripe(), []);
  const [stripeConfigured, setStripeConfigured] = useState(null);
  useEffect(() => { stripePromise.then((s) => setStripeConfigured(s !== null)); }, [stripePromise]);

  const appliedPromo = cart.promo;
  const setAppliedPromo = cart.setPromo;
  const [billingCountry, setBillingCountry] = useState('');
  const [company, setCompany] = useState('');
  const [vatNumber, setVatNumber] = useState('');
  const [savePm, setSavePm] = useState(false);

  const [clientSecret, setClientSecret] = useState(null);
  const [orderRef, setOrderRef] = useState(null);
  const [freeOrder, setFreeOrder] = useState(false);
  const [intentError, setIntentError] = useState(null);
  const [submitting, setSubmitting] = useState(false);
  const [payError, setPayError] = useState(null);
  // D10437: the latest quote, the key of the cart it is for, and whether a newer one is being read.
  const [quote, setQuote] = useState(null);
  const [reading, setReading] = useState(true);
  const [quoteFailed, setQuoteFailed] = useState(false);
  const [retryTick, setRetryTick] = useState(0);
  const [promoNotice, setPromoNotice] = useState(null);
  const currentKey = quoteKey({ items: cart.items, promoCode: pack ? '' : appliedPromo?.code, billingCountry });
  // #10437 scope: a token pack keeps its own summary (one fixed line, no promo, VAT estimated from the
  // billing country) and its own pay gate, as before; only the cart reads the quote.
  const packRate = pack ? vatRate(billingCountry) : 0;
  const view = pack
    ? { state: 'current', figures: { subtotal: cart.subtotal, discount: 0, vat: Math.round(cart.subtotal * packRate),
      total: cart.subtotal + Math.round(cart.subtotal * packRate), currency: cart.currency, free: false, estimate: packRate } }
    : quoteView({ quote, currentKey, reading, failed: quoteFailed });
  const payable = canPay(view);

  const nonceRef = useRef(null);
  if (nonceRef.current == null) {
    nonceRef.current =
      (typeof crypto !== 'undefined' && crypto.randomUUID && crypto.randomUUID()) || String(Date.now());
  }

  // D10438: the invoice's company and VAT number. They change no figure, so they never re-quote:
  // `identityRef` is what is typed now, `intentRef` the order on screen (its request, its client
  // secret and the identity it last recorded), and `savingRef` runs one save at a time.
  const identityRef = useRef({ company: '', vatNumber: '' });
  identityRef.current = { company, vatNumber };
  const intentRef = useRef(null);
  const savingRef = useRef(Promise.resolve());

  // Resolves once the order on screen records what is typed; rejects when it could not.
  const saveIdentity = useCallback(() => {
    const next = savingRef.current.catch(() => {}).then(async () => {
      const intent = intentRef.current;
      const typed = identityRef.current;
      if (!intent || identityKey(typed) === intent.saved) return;
      intent.saved = null; // unknown until this answers: a lost answer may have been recorded
      const res = await api.createOrderIntent({ ...intent.body, ...billingFields(typed) });
      // The same cart answers the same payment. Anything else is not the one the card form is for.
      if (res?.free || res?.client_secret !== intent.clientSecret) throw new Error(IDENTITY_NOT_SAVED);
      intent.saved = identityKey(typed);
    });
    savingRef.current = next;
    return next;
  }, []);

  // Typing saves after a pause; leaving the input saves at once; Pay waits for the save.
  useEffect(() => {
    if (!clientSecret || submitting) return undefined;
    const timer = setTimeout(() => { saveIdentity().catch(() => {}); }, IDENTITY_PAUSE_MS);
    return () => clearTimeout(timer);
  }, [company, vatNumber, clientSecret, submitting, saveIdentity]);

  // Empty cart → nothing to check out.
  const empty = cart.items.length === 0;

  // Create / refresh the combined order PaymentIntent whenever the cart, promo
  // or billing country changes. Server recomputes amounts (never trusts client).
  useEffect(() => {
    if (empty || stripeConfigured !== true) { if (stripeConfigured === false) setReading(false); return; }
    let cancelled = false;
    const key = quoteKey({ items: cart.items, promoCode: pack ? '' : appliedPromo?.code, billingCountry });
    setReading(true);
    setQuoteFailed(false);
    setIntentError(null);
    setClientSecret(null);
    setOrderRef(null);
    setFreeOrder(false);
    intentRef.current = null;
    const body = {
      items: cart.items.map((l) => ({ price_id: l.price_id, quantity: l.quantity })),
      nonce: nonceRef.current,
    };
    if (!pack && appliedPromo?.code) body.promo_code = appliedPromo.code;
    if (billingCountry) body.billing_country = billingCountry;
    const identity = identityRef.current;
    const cartBody = { ...body };
    Object.assign(body, billingFields(identity));
    api.createOrderIntent(body)
      .then((res) => {
        if (cancelled) return;
        if (pack && res?.free) throw new Error('The token-pack order could not be read. Refresh to retry.');
        const next = quoteFromIntent(res, key);
        if (!next && !pack) throw new Error('The total could not be read.');
        setQuote(next);
        setReading(false);
        setOrderRef(res?.order_ref || null);
        if (res?.free) {
          setFreeOrder(true);
          setClientSecret(null);
        } else {
          setFreeOrder(false);
          setClientSecret(res?.client_secret || null);
          intentRef.current = { body: cartBody, clientSecret: res?.client_secret, saved: identityKey(identity) };
        }
      })
      .catch((e) => {
        if (cancelled) return;
        // D10437: a promo the Worker refuses for this cart is cleared with its reason, and a quote without it is read.
        const refused = !pack && appliedPromo?.code ? promoRefusalOf(e) : null;
        if (refused) {
          setPromoNotice(PROMO_REASONS[refused] || "That code can't be applied.");
          setAppliedPromo(null);
          return;
        }
        setQuoteFailed(true);
        setReading(false);
        setIntentError(e?.message || 'Could not start checkout.');
      });
    return () => { cancelled = true; };
  }, [empty, stripeConfigured, cart.items, appliedPromo, billingCountry, pack, retryTick]);

  const leaveIdentity = () => { if (clientSecret && !submitting) saveIdentity().catch(() => {}); };

  const finish = useCallback(async (paymentIntentId) => {
    try {
      if (paymentIntentId && !pack) await api.confirmOrder(paymentIntentId);
    } catch {
      // Fulfilment also runs server-side via webhook; the confirmation page
      // reads the authoritative order. Don't block the redirect on a 409.
    }
    if (!pack) cart.clear();
    const packQuery = pack ? `&token_pack=${encodeURIComponent(pack.uid ?? pack.price_id)}` : '';
    navigate(`/checkout/confirmation?order=${encodeURIComponent(orderRef)}${packQuery}`);
  }, [cart, navigate, orderRef, pack]);

  // Free order (100%-off promo) — server already fulfilled; just redirect.
  const completeFree = useCallback(async () => {
    if (!orderRef || !payable) return;
    cart.clear();
    navigate(`/checkout/confirmation?order=${encodeURIComponent(orderRef)}`);
  }, [cart, navigate, orderRef, payable]);

  const pay = useCallback(async (stripe, elements) => {
    if (submitting) return;
    setSubmitting(true);
    setPayError(null);
    try {
    const { error: submitError } = await elements.submit();
    if (submitError) {
      setPayError(submitError.message || 'Please check your payment details.');
      setSubmitting(false);
      return;
    }
    // D10438: a paid order's identity is never rewritten, so what is typed is recorded before the charge.
    try { await saveIdentity(); }
    catch {
      setPayError(IDENTITY_NOT_SAVED);
      setSubmitting(false);
      return;
    }
    const { error: confirmError, paymentIntent } = await stripe.confirmPayment({
      elements,
      redirect: 'if_required',
      confirmParams: {
        payment_method_data: {
          billing_details: { name: fullName || undefined, email: email || undefined },
        },
        ...(!pack && savePm ? { setup_future_usage: 'off_session' } : {}),
      },
    });
    if (confirmError) {
      setPayError(pack ? `The payment did not go through, so no tokens were added. ${confirmError.message || ''}`.trim() : confirmError.message || 'Payment failed. Please try again.');
      setSubmitting(false);
      return;
    }
    const status = paymentIntent?.status;
    if (status === 'succeeded' || status === 'processing' || status === 'requires_capture') {
      await finish(paymentIntent?.id);
      return;
    }
    setPayError(pack ? 'The payment did not go through, so no tokens were added.' : 'Payment could not be completed. Please try another card.');
    setSubmitting(false);
    } catch (error) {
      const message = error?.message || 'Payment could not be completed. Please try another card.';
      setPayError(pack ? `The payment did not go through, so no tokens were added. ${message}` : message);
      setSubmitting(false);
    }
  }, [submitting, fullName, email, savePm, finish, pack, saveIdentity]);

  if (empty) {
    return (
      <div className="max-w-lg mx-auto py-16 text-center">
        <span className="inline-flex w-16 h-16 rounded-2xl bg-violet-50 dark:bg-violet-950/40 text-violet-300 dark:text-violet-500 items-center justify-center mb-4">
          <ShoppingCart size={30} />
        </span>
        <h1 className="text-lg font-bold text-gray-900 dark:text-gray-100">Your order is empty</h1>
        <p className="mt-1.5 text-sm text-gray-500 dark:text-gray-400">Add one-time items from the catalog to check out.</p>
        <button onClick={() => navigate(MODELS_PATH)} className="mt-4 inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-violet-600 hover:bg-violet-700 text-white text-sm font-medium">
          <ArrowLeft size={15} /> Back to Models
        </button>
      </div>
    );
  }

  return (
    <div className="max-w-5xl space-y-6">
      <div>
        <button onClick={() => navigate(MODELS_PATH)} className="inline-flex items-center gap-1.5 text-sm text-gray-500 dark:text-gray-400 hover:text-violet-600 dark:hover:text-violet-400 mb-2">
          <ArrowLeft size={15} /> Back to Models
        </button>
        <h1 className="text-2xl font-bold text-gray-900 dark:text-gray-100">Checkout</h1>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-start">
        <OrderSummary
          cart={cart}
          pack={pack}
          appliedPromo={appliedPromo}
          onPromoChange={(p) => { setPromoNotice(null); setAppliedPromo(p); }}
          view={view}
          onRetry={() => setRetryTick((t) => t + 1)}
          promoNotice={promoNotice}
        />

        <div className="rounded-xl border border-gray-200 dark:border-gray-800 bg-white dark:bg-gray-900 p-5 space-y-4">
          <h2 className="text-sm font-semibold text-gray-900 dark:text-gray-100">Payment</h2>

          {stripeConfigured === null && (
            <div className="text-sm text-gray-500 dark:text-gray-400 flex items-center gap-2 animate-pulse">
              <Loader2 className="w-4 h-4 animate-spin" /> Loading payment form…
            </div>
          )}
          {stripeConfigured === false && (
            <div className="rounded-lg border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-900/20 p-4 text-sm text-amber-800 dark:text-amber-200 flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
              <span>Payments are not configured in this environment.</span>
            </div>
          )}
          {intentError && (
            <div className="rounded-lg border border-red-300 dark:border-red-700 bg-red-50 dark:bg-red-900/20 p-3 text-sm text-red-700 dark:text-red-300 flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" /> <span>{intentError}</span>
            </div>
          )}

          {/* Optional company / VAT, recorded on the order (D10438). A free order is already issued and an
              unconfigured checkout makes none, so neither offers inputs whose text would go nowhere. */}
          {stripeConfigured !== false && !freeOrder && (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-gray-600 dark:text-gray-400 mb-1">Company (optional)</label>
              <input value={company} onChange={(e) => setCompany(e.target.value)} onBlur={leaveIdentity} disabled={submitting} maxLength={BILLING_MAX.company} data-testid="checkout-company" className="w-full rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-900 px-3 py-2 text-sm text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-2 focus:ring-violet-500" />
            </div>
            <div>
              <label className="block text-xs font-medium text-gray-600 dark:text-gray-400 mb-1">VAT number (optional)</label>
              <input value={vatNumber} onChange={(e) => setVatNumber(e.target.value)} onBlur={leaveIdentity} disabled={submitting} maxLength={BILLING_MAX.vatNumber} data-testid="checkout-vat-number" className="w-full rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-900 px-3 py-2 text-sm text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-2 focus:ring-violet-500" />
            </div>
          </div>
          )}

          {stripeConfigured === true && freeOrder && (
            <div className="space-y-3">
              <div className="rounded-lg border border-emerald-300 dark:border-emerald-700 bg-emerald-50 dark:bg-emerald-900/20 p-3 text-sm text-emerald-700 dark:text-emerald-300 flex items-start gap-2">
                <CheckCircle2 className="w-4 h-4 mt-0.5 shrink-0" />
                <span>Your promo covers the full amount — no payment required.</span>
              </div>
              <button onClick={completeFree} disabled={!payable} data-testid="checkout-complete-free" className="w-full disabled:opacity-50 px-4 py-2.5 bg-violet-600 hover:bg-violet-700 text-white rounded-lg text-sm font-semibold">
                Complete free order
              </button>
            </div>
          )}

          {stripeConfigured === true && !freeOrder && clientSecret && (
            <Elements
              key={`${clientSecret}:${effectiveTheme}`}
              stripe={stripePromise}
              options={{ clientSecret, appearance: buildAppearance(isDark) }}
            >
              {!pack && <label className="flex items-center gap-2 text-sm text-gray-700 dark:text-gray-300 cursor-pointer">
                <input type="checkbox" checked={savePm} onChange={(e) => setSavePm(e.target.checked)} className="rounded border-gray-300 dark:border-gray-700 text-violet-600 focus:ring-violet-500" />
                Save this payment method for future purchases
              </label>}
              <PaymentForm
                email={email}
                fullName={fullName}
                onCountryChange={setBillingCountry}
                onPay={pay}
                submitting={submitting}
                error={payError}
                quoteCurrent={payable}
              />
            </Elements>
          )}

          {stripeConfigured === true && !freeOrder && !clientSecret && !intentError && (
            <div className="text-sm text-gray-500 dark:text-gray-400 flex items-center gap-2 animate-pulse">
              <Loader2 className="w-4 h-4 animate-spin" /> Preparing your order…
            </div>
          )}
        </div>
        {pack && <p className="text-xs text-gray-500 dark:text-gray-400">Sold by Axal VC Management LLC.</p>}
    </div>
    </div>
  );
}
