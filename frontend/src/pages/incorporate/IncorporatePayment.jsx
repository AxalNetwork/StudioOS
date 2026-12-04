/**
 * D1414 (#3696, INC3) — the payment step: Stripe's embedded terminal for the
 * order's `client_secret`, the declined line with Try again, and the line
 * before an order exists. Shared since D6708 part 2 (#6708): the legacy flow
 * (`IncorporateFlow.jsx`) and the founder's formation case (`CaseFlow.jsx`)
 * pay through this one step, so a case is paid exactly as an order is.
 */
import React, { Suspense, lazy } from 'react';
import { fmtCents } from '../../lib/incorporationPricing.js';
import { BTN_SECONDARY } from '../team/teamUi.jsx';
import { DECLINED } from './incorporateModel.js';

// The Stripe terminal loads with its step (it reads the publishable key when its module loads).
const AxalCheckout = lazy(() => import('../../components/AxalCheckout'));

const CARD = 'rounded-axal-lg border border-axal-hairline bg-white px-[18px] py-4 dark:border-gray-700 dark:bg-gray-900';
const INK = 'text-axal-ink dark:text-gray-100';
const MUTED = 'text-[12.5px] text-axal-muted dark:text-gray-400';

export const BEFORE_ORDER = 'Pay and submit starts the order. Paid securely through Stripe. Axal VC never stores your card details.';

export default function PaymentCard({ order, declined, onDeclined, onRetry, onPaid, before = BEFORE_ORDER }) {
  return (
    <section className={CARD} data-testid="incorporate-payment">
      <header className="mb-3 flex flex-wrap items-center gap-2">
        <h2 className={`m-0 text-[15px] font-extrabold tracking-[-.02em] ${INK}`}>Payment</h2>
      </header>
      {declined ? (
        <p role="alert" className="m-0 mb-3 flex flex-wrap items-center justify-between gap-2 rounded-axal-md border border-red-200 bg-red-50 px-3 py-2.5 text-[13px] text-red-800 dark:border-red-900 dark:bg-red-950/30 dark:text-red-200" data-testid="incorporate-declined">
          {DECLINED}
          <button type="button" className={BTN_SECONDARY} onClick={onRetry}>Try again</button>
        </p>
      ) : null}
      {order?.client_secret && !declined ? (
        <Suspense fallback={<p className={MUTED}>Reading…</p>}>
          <AxalCheckout clientSecret={order.client_secret} submitLabel={`Pay ${fmtCents(order.amount_cents, order.currency) || ''}`.trim()}
            onSuccess={onPaid} onError={onDeclined} />
        </Suspense>
      ) : !order ? <p className={MUTED}>{before}</p> : null}
    </section>
  );
}
