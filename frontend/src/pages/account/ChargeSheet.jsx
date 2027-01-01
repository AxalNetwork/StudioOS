import { useState } from 'react';
import { accessExplanationApi } from '../../lib/api/accessExplanation.js';
import { Pill, Unreadable } from '../../ui';
import Sheet from '../../ui/Sheet.jsx';
import { BTN, LoadingRows, useAccountRead } from './AccountCenter';
import { SupportRequest } from './SupportRequest';
import { chargeAmounts, chargeEvents, invoiceWords, stamp } from './accessModel';

/**
 * D10656 part 4 (#10656): "Where this charge came from" (EAX-03), one of the member's own orders: charged, given back,
 * net, whether the invoice adds up to it, and a dated timeline. Read only. No card, charge or payment id is drawn.
 */
const LABEL = 'font-mono text-[10.5px] font-semibold uppercase tracking-[0.06em] text-axal-muted dark:text-gray-400';
const INK = 'text-axal-ink dark:text-gray-100';
const QUIET = 'text-[12px] text-axal-muted dark:text-gray-400';

export default function ChargeSheet({ orderRef, item, onClose, client = accessExplanationApi }) {
  const read = useAccountRead(() => client.charge(orderRef));
  const [asking, setAsking] = useState(null);
  const onAsk = () => setAsking(true);
  const d = read.status === 'ready' && Array.isArray(read.data?.timeline) ? read.data : null;
  const invoice = d ? invoiceWords(d) : null;
  return (
    <Sheet title={asking ? 'Ask support' : 'Where this charge came from'} eyebrow={`Order ${orderRef}`} sub={item || undefined} onClose={onClose} width={520} phone="sheet" testId="charge-sheet">
      <div className="px-5 py-4 text-[13px]">
        {asking ? <SupportRequest about="charge" orderRef={orderRef} item={item} client={client} onDone={() => setAsking(false)} doneLabel="Done, back to this charge" />
          : read.status === 'loading' ? <LoadingRows lines={5} />
          : !d ? (read.httpStatus === 404 ? <p className={`m-0 ${INK}`} data-testid="charge-not-found">No order of yours has this reference.</p>
            : <div><Unreadable what="This charge" claim="This is not a claim that nothing was charged or refunded." onRetry={read.reload} /><button type="button" className={`${BTN.link} max-sm:min-h-[44px]`} onClick={onAsk} autoFocus={asking === false} data-testid="charge-ask">Ask support</button></div>)
            : (
              <div className="flex flex-col gap-4" data-testid="charge-body">
                <dl className="m-0 grid grid-cols-2 gap-3 sm:grid-cols-3">{chargeAmounts(d).map((a) => (
                  <div key={a.key} data-testid={`charge-${a.key}`}><dt className={LABEL}>{a.label}</dt><dd className={`m-0 font-mono text-[17px] font-medium ${INK}`}>{a.value}</dd></div>
                ))}</dl>
                <div data-testid="charge-invoice"><Pill tone={invoice.tone}>{invoice.text}</Pill></div>
                <div><h3 className={`m-0 mb-1.5 ${LABEL}`}>Dated timeline</h3>
                  <ol className="m-0 flex list-none flex-col gap-2 p-0" data-testid="charge-timeline">{chargeEvents(d).map((e) => (
                    <li key={e.key} className="grid grid-cols-[18px_minmax(0,1fr)] gap-2"><span aria-hidden="true" className={INK}>{e.glyph}</span><span className={INK}>{e.text}<span className={`block font-mono ${QUIET}`}>{e.when}</span></span></li>
                  ))}</ol></div>
                {d.licences.some((l) => l.state === 'removed_on_record') ? <p className={`m-0 ${QUIET}`} data-testid="charge-removed">A licence marked removed is not verified: a second payment for this order would not be recorded here.</p> : null}
                {d.other_payment?.seen ? <p className={`m-0 ${INK}`} data-testid="charge-other-payment">Another payment was made for this order. Its refunds and disputes are not taken off the net here.</p> : null}
                <p className={`m-0 ${QUIET}`}>A refund’s date is the day we last recorded it. When it was asked for, and when your bank settled it, are not recorded. Neither is which AI run used the tokens from this order.</p>
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1"><span className={QUIET}>As of {stamp(d.as_of) || 'a time not recorded'}</span>
                  <button type="button" className={`${BTN.link} max-sm:min-h-[44px]`} onClick={read.reload} data-testid="charge-refresh">Refresh</button>
                  <button type="button" className={`${BTN.link} max-sm:min-h-[44px]`} onClick={onAsk} autoFocus={asking === false} data-testid="charge-ask">Ask support</button></div>
              </div>
            )}
      </div>
    </Sheet>
  );
}
