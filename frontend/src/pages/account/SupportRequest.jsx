import { useEffect, useId, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { accessExplanationApi } from '../../lib/api/accessExplanation.js';
import { Pill } from '../../ui';
import Sheet from '../../ui/Sheet.jsx';
import { BTN, INPUT, Outcome } from './AccountCenter';
import { SUPPORT_DETAILS_MAX, SUPPORT_REASONS, stamp, supportSubjects } from './accessModel';
import { refusalText } from './accountCenterModel';

/**
 * D10656 part 5 (#10656): "Ask support" (EAX-04) and "Request sent" (EAX-05). It files a Help ticket that carries a
 * safe reference, what it is about, the reason and the member's words, and never an amount, an id or another payer.
 */
const INK = 'text-axal-ink dark:text-gray-100';
const NOT_CONFIRMED = 'We could not confirm that your request was sent. Send it again: it will not be filed twice.';
const QUIET = 'text-[12px] text-axal-muted dark:text-gray-400';
const LEGEND = `mb-1.5 text-[12.5px] font-semibold ${INK}`;

function Choices({ legend, name, options, value, onChange }) {
  return (
    <fieldset className="m-0 min-w-0 border-0 p-0"><legend className={LEGEND}>{legend}</legend>
      <div className="flex flex-col">{options.map((o) => (
        <label key={o.id} className={`flex min-h-[32px] items-center gap-2 max-sm:min-h-[44px] ${INK}`}>
          <input type="radio" name={name} value={o.id} checked={value === o.id} onChange={() => onChange(o.id)} className="accent-violet-600" data-testid={`support-${o.id}`} /><span className="min-w-0">{o.label}</span>
        </label>
      ))}</div>
    </fieldset>
  );
}

/** The form, then what was sent. It is drawn inside the sheet the question came from. */
export function SupportRequest({ about, orderRef, item, onDone, doneLabel = 'Done', client = accessExplanationApi }) {
  const id = useId(), top = useRef(null), sentKey = useRef({ content: '', key: '' });
  const [subject, setSubject] = useState(about), [reason, setReason] = useState(''), [details, setDetails] = useState('');
  const [busy, setBusy] = useState(false), [error, setError] = useState(null), [sent, setSent] = useState(null);
  useEffect(() => { top.current?.focus(); }, [sent]);
  const send = async (e) => {
    e.preventDefault();
    if (busy) return;
    if (!reason) { setError('Choose what looks wrong.'); return; }
    const ask = { about: subject, order_ref: subject === 'charge' ? orderRef : null, reason, details: details.trim() || null };
    // The same request sent again keeps its key, so a lost answer never files a second ticket.
    const content = JSON.stringify(ask);
    if (sentKey.current.content !== content) sentKey.current = { content, key: crypto.randomUUID() };
    setBusy(true); setError(null);
    try { setSent(await client.askSupport({ ...ask, request_key: sentKey.current.key })); }
    catch (err) { setError(err?.status >= 400 && err.status < 500 ? refusalText(err, NOT_CONFIRMED) : NOT_CONFIRMED); }
    finally { setBusy(false); }
  };
  if (sent) return (
    <div className="flex flex-col gap-3 text-[13px]" data-testid="support-sent">
      <div><Pill tone="ok"><span aria-hidden="true">✓</span> Sent</Pill></div>
      <h3 ref={top} tabIndex={-1} className={`m-0 text-[15px] font-bold outline-none ${INK}`}>Request sent</h3>
      <p className={`m-0 ${INK}`}>Your reference is <strong className="font-mono" data-testid="support-reference">{sent.reference}</strong>. Support sees the reference, what it is about, your name and your words.</p>
      <dl className={`m-0 grid grid-cols-[64px_minmax(0,1fr)] gap-y-1 ${INK}`}><dt className={QUIET}>About</dt><dd className="m-0">{sent.about}</dd><dt className={QUIET}>Asked</dt><dd className="m-0 font-mono text-[12px]">{stamp(sent.asked_at) || 'Not recorded'}</dd></dl>
      <p className={`m-0 ${QUIET}`}>Replies arrive in Help › Tickets. Replies there are copied to a public tracker, so keep names, amounts and card details out of them.</p>
      <div className="flex flex-wrap items-center gap-3"><button type="button" className={`${BTN.primary} max-sm:min-h-[44px]`} onClick={onDone} data-testid="support-done">{doneLabel}</button>
        <Link to={`/help/tickets/${sent.ticket_id}`} className={`${BTN.link} max-sm:inline-flex max-sm:min-h-[44px] max-sm:items-center`}>Open the ticket</Link></div>
    </div>
  );
  return (
    <form className="flex flex-col gap-4 text-[13px]" onSubmit={send} data-testid="support-form">
      <p ref={top} tabIndex={-1} className={`m-0 outline-none ${INK}`}>Support gets a safe reference, not your records. Card details, other payers and amounts stay on this page.</p>
      <Choices legend="What is it about?" name={`${id}-about`} options={supportSubjects(orderRef, item)} value={subject} onChange={setSubject} />
      <Choices legend="What looks wrong?" name={`${id}-reason`} options={SUPPORT_REASONS} value={reason} onChange={(v) => { setReason(v); setError(null); }} />
      <div><label htmlFor={`${id}-details`} className={`block ${LEGEND}`}>Add details <span className="font-normal">(optional)</span></label>
        <textarea id={`${id}-details`} rows={3} maxLength={SUPPORT_DETAILS_MAX} value={details} onChange={(e) => setDetails(e.target.value)} aria-describedby={`${id}-hint`} className={`${INPUT} h-auto w-full py-2`} data-testid="support-details" />
        <p id={`${id}-hint`} className={`m-0 mt-1 ${QUIET}`}>Don’t type card numbers or another person’s details.</p></div>
      <dl className={`m-0 grid gap-2 sm:grid-cols-2 ${QUIET}`}><div><dt className={`font-semibold ${INK}`}>Support sees</dt><dd className="m-0">The reference, what it is about, when you asked, your name and your words</dd></div>
        <div><dt className={`font-semibold ${INK}`}>Support doesn’t see here</dt><dd className="m-0">Card details, amounts, or who else paid</dd></div></dl>
      <Outcome outcome={error ? { tone: 'error', text: error } : null} />
      <div className="flex flex-wrap gap-3"><button type="submit" className={`${BTN.primary} max-sm:min-h-[44px]`} disabled={busy} data-testid="support-send">{busy ? 'Sending…' : 'Send request'}</button>
        <button type="button" className={`${BTN.ghost} max-sm:min-h-[44px]`} onClick={onDone} data-testid="support-cancel">Cancel</button></div>
    </form>
  );
}

export function SupportSheet({ onClose, ...ask }) {
  return <Sheet title="Ask support" sub="Billing and orders" onClose={onClose} width={480} phone="sheet" testId="support-sheet"><div className="px-5 py-4"><SupportRequest {...ask} onDone={onClose} /></div></Sheet>;
}
