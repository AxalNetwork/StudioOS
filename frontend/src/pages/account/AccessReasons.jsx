import { useState } from 'react';
import { Link } from 'react-router-dom';
import { accessExplanationApi } from '../../lib/api/accessExplanation.js';
import { Pill, Unreadable } from '../../ui';
import Sheet from '../../ui/Sheet.jsx';
import { BTN, LoadingRows, PanelCard, useAccountRead } from './AccountCenter';
import { accessHeadline, accessTimeline, heldParts, openHolds, payerWords, sourceName, sourceState, stamp, untilWords } from './accessModel';
import { dayLabel } from './accountCenterModel';
import { SupportRequest, SupportSheet } from './SupportRequest';

/**
 * D10656 part 4 (#10656): why the member has the founder lens (EAX-01, EAX-02) and what their AI token holds came to
 * (EAX-02), from `/api/access-explanation`. Read only. Another payer is "Another party" and nothing more.
 */
const LABEL = 'font-mono text-[10.5px] font-semibold uppercase tracking-[0.06em] text-axal-muted dark:text-gray-400';
const INK = 'text-axal-ink dark:text-gray-100';
const QUIET = 'text-[12px] text-axal-muted dark:text-gray-400';
const RULE = 'border-axal-hairline dark:border-gray-800';

export function AccessReasons({ read, onAsk, focusAsk = false, billingLink = true }) {
  if (read.status === 'loading') return <LoadingRows lines={3} />;
  const d = read.data;
  if (read.status !== 'ready' || !Array.isArray(d?.sources)) return <div><Unreadable what="What gives you access" claim="This is not a claim that you have no access." onRetry={read.reload} /><button type="button" className={`${BTN.link} max-sm:min-h-[44px]`} onClick={onAsk} autoFocus={focusAsk} data-testid="access-ask">Ask support</button></div>;
  const policy = d.policy?.version;
  return (
    <div className="flex flex-col gap-3 text-[13px]" data-testid="access-reasons">
      <p className={`m-0 font-semibold ${INK}`} data-testid="access-headline">{accessHeadline(d)}</p>
      {d.sources.length ? (
        <ul className="m-0 flex list-none flex-col p-0">{d.sources.map((s) => {
          const state = sourceState(s);
          return (
            <li key={s.kind} className={`flex flex-wrap items-start justify-between gap-x-3 gap-y-1 border-t py-2.5 first:border-t-0 ${RULE}`} data-testid={`access-source-${s.kind}`}>
              <span className="min-w-0"><span className={`block font-semibold ${INK}`}>{sourceName(s)}</span><span className={`block ${QUIET}`}>{untilWords(s)} · Paid by: {payerWords(s)}</span></span>
              <Pill tone={state.tone}><span aria-hidden="true">{state.glyph}</span> {state.label}</Pill>
            </li>
          );
        })}</ul>
      ) : null}
      {d.sources.some((s) => s.effective_to) ? (
        <div><h3 className={`m-0 mb-1 ${LABEL}`}>Dated timeline</h3>
          <ol className="m-0 flex list-none flex-col gap-1 p-0" data-testid="access-timeline">{accessTimeline(d).map((e) => (
            <li key={`${e.at}-${e.text}`} className={`grid grid-cols-[104px_minmax(0,1fr)] gap-2 ${e.today ? `font-semibold ${INK}` : QUIET}`} aria-current={e.today ? 'date' : undefined}><span className="font-mono text-[12px]">{dayLabel(e.at)}</span><span>{e.text}</span></li>
          ))}</ol></div>
      ) : null}
      <p className={`m-0 ${QUIET}`}>Not recorded: when each source began, a licence as a source{policy ? '' : ', and the policy version it was given under'}.</p>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1"><span className={QUIET} data-testid="access-as-of">As of {stamp(d.as_of) || 'a time not recorded'}</span>
        <button type="button" className={`${BTN.link} max-sm:min-h-[44px]`} onClick={read.reload} data-testid="access-refresh">Refresh</button>
        {billingLink ? <Link to="/account/billing" className={`${BTN.link} max-sm:inline-flex max-sm:min-h-[44px] max-sm:items-center`}>Billing and orders</Link> : null}
        <button type="button" className={`${BTN.link} max-sm:min-h-[44px]`} onClick={onAsk} autoFocus={focusAsk} data-testid="access-ask">Ask support</button></div>
    </div>
  );
}

/** Billing's card: the founder lens is the one tool explained today. */
export function AccessCard({ client = accessExplanationApi }) {
  const read = useAccountRead(() => client.founderLens());
  const [asking, setAsking] = useState(false);
  return (
    <PanelCard title="Why I have access" aside="Market Intel’s founder lens" data-testid="card-access"><AccessReasons read={read} onAsk={() => setAsking(true)} billingLink={false} />
      {asking ? <SupportSheet about="founder_lens" client={client} onClose={() => setAsking(false)} /> : null}</PanelCard>
  );
}

function AccessSheet({ client, onClose }) {
  const read = useAccountRead(() => client.founderLens());
  const [asking, setAsking] = useState(null);
  return (
    <Sheet title={asking ? 'Ask support' : 'Why I have access'} sub="Market Intel’s founder lens" onClose={onClose} width={480} phone="sheet" testId="access-sheet"><div className="px-5 py-4">
      {asking ? <SupportRequest about="founder_lens" client={client} onDone={() => setAsking(false)} /> : <AccessReasons read={read} onAsk={() => setAsking(true)} focusAsk={asking === false} />}
    </div></Sheet>
  );
}

/** Beside the tool itself. It reads only when it is opened. */
export function WhyAccess({ client = accessExplanationApi, className = '' }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className={`${BTN.link} max-sm:min-h-[44px] ${className}`} aria-haspopup="dialog" onClick={() => setOpen(true)} data-testid="button-why-access">Why I have access</button>
      {open ? <AccessSheet client={client} onClose={() => setOpen(false)} /> : null}
    </>
  );
}

/** AI tokens held: reserved = consumed + released + unconfirmed, for this month's holds and any older one still open. */
export function HeldTokensCard({ client = accessExplanationApi }) {
  const read = useAccountRead(() => client.aiHolds());
  const d = read.data;
  const open = read.status === 'ready' && d?.totals ? openHolds(d) : [];
  return (
    <PanelCard title="AI tokens held" action={<Link to="/account/usage" className={BTN.link}>See usage</Link>} data-testid="card-held-tokens">
      {read.status === 'loading' ? <LoadingRows lines={2} />
        : read.status !== 'ready' || !d?.totals ? <Unreadable what="Your AI token holds" claim="This is not a claim that nothing is held." onRetry={read.reload} />
          : d.holds_total === 0 ? <p className={`m-0 text-[13px] ${INK}`} data-testid="held-none">No AI tokens have been held this month.</p>
            : (
              <div className="flex flex-col gap-3">
                <p className={`m-0 ${QUIET}`}>{d.holds_total} {d.holds_total === 1 ? 'hold' : 'holds'}: taken this month, or older and still open. Reserved = consumed + released + unconfirmed.</p>
                <dl className="m-0 grid grid-cols-2 gap-3 sm:grid-cols-4">{heldParts(d.totals).map((p) => (
                  <div key={p.key} className="min-w-0" data-testid={`held-${p.key}`}><dt className={LABEL}><span aria-hidden="true">{p.glyph}</span> {p.label}</dt><dd className={`m-0 font-mono text-[17px] font-medium ${INK}`}>{p.value}</dd><dd className={`m-0 ${QUIET}`}>{p.note}</dd></div>
                ))}</dl>
                {d.reconciles ? null : <p role="alert" className="m-0 text-[12.5px] font-semibold text-amber-800 dark:text-amber-300" data-testid="held-unreconciled">These figures do not add up, so treat them as not verified.</p>}
                {open.length ? (
                  <div><h3 className={`m-0 mb-1 ${LABEL}`}>Still held</h3><ul className="m-0 flex list-none flex-col p-0" data-testid="held-open">{open.map((h) => (
                    <li key={h.uid} className={`flex flex-wrap justify-between gap-x-3 border-t py-2 text-[12.5px] first:border-t-0 ${RULE}`}><span className={`min-w-0 ${INK}`}>{h.where}<span className={`block ${QUIET}`}>{h.when} · {h.why}</span></span><span className={`font-mono ${INK}`}>{h.amount}</span></li>
                  ))}</ul></div>
                ) : null}
                {d.truncated ? <p className={`m-0 ${QUIET}`}>Only the newest {d.holds.length} are listed. The figures cover all {d.holds_total}.</p> : null}
              </div>
            )}
    </PanelCard>
  );
}
