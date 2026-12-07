import { useEffect, useRef, useState } from 'react';
import { aiBudgetApi } from '../../lib/api/aiBudget';
import { reportError } from '../../lib/log';
import { Sheet } from '../../ui';
import { REASON_MAX, refundRefusal, refundView, reasonCheck, validBatchId } from './deckRunModel';

/**
 * D9827 (#9827, U9 to U11) — Refund a deck run: one sheet, opened from a run's "Refund this run" (the batch
 * ID and this screen's usage rows filled in) or from "Refund by batch ID" (empty). It sends
 * `POST /api/ai-budget/deck-batches/:uid/refund` with a reason of 10 to 400 characters, which the founder
 * never sees, and shows each charge's outcome as a word and a glyph.
 *
 * The run and its hold are drawn ◇ (dashed, "backend required") until the run read exists (#9828, Q1 A):
 * this screen sees usage rows, not the run. Eadwyn's "Draft with Eadwyn" is drawn ◇ too: its run is
 * D5130's backend (#5130), and a proposal with nothing behind it would be one nobody made. Eadwyn never
 * presses Refund.
 */

const BTN = 'inline-flex min-h-11 items-center justify-center whitespace-nowrap rounded-axal-sm px-3.5 text-[13px] font-semibold disabled:cursor-not-allowed disabled:opacity-50';
const PRIMARY = `${BTN} bg-rose-900 text-white hover:bg-rose-950 dark:bg-rose-800 dark:hover:bg-rose-700`;
const GHOST = `${BTN} border border-axal-hairline bg-white text-axal-ink hover:border-rose-300 dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100`;
const FIELD = 'w-full rounded-axal-sm border border-axal-hairline bg-white px-2.5 py-2 text-[13px] text-axal-ink focus:outline-none focus:ring-2 focus:ring-rose-300 dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100';
const LABEL = 'text-[11.5px] font-semibold text-axal-muted dark:text-gray-400';
const NOTE = 'text-[12px] leading-relaxed text-axal-muted dark:text-gray-400';
const ERR = 'text-[12px] text-red-700 dark:text-red-300';
const PENDING = 'rounded-axal-sm border border-dashed border-axal-hairline px-3 py-2 text-[12px] text-axal-muted dark:border-gray-700 dark:text-gray-400';
const TONE = { ok: 'text-emerald-700 dark:text-emerald-300', neutral: 'text-axal-muted dark:text-gray-400', warn: 'text-amber-800 dark:text-amber-300' };

function Pending({ title, need, testId }) {
  return (
    <div className={PENDING} data-testid={testId}>
      <p className="font-semibold"><span aria-hidden="true">◇ </span>{title}</p>
      <p>{need}</p>
    </div>
  );
}

/**
 * `run`: the run as this screen sees it (`deckRuns`), or null for Refund by batch ID.
 * `memberLabel`: who was looked up. `onRefunded(view)`: after an answer that refunded or reported.
 */
export default function DeckRunRefundSheet({ run = null, memberLabel = null, onClose, onRefunded, api = aiBudgetApi }) {
  const [batch, setBatch] = useState(run?.uid ?? '');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [fieldError, setFieldError] = useState({});
  const [refusal, setRefusal] = useState(null);
  const [result, setResult] = useState(null);
  const sending = useRef(false);
  const reasonRef = useRef(null);
  const byId = !run;
  const count = reason.trim().length;
  const ready = validBatchId(batch) && count >= 10 && count <= REASON_MAX;

  useEffect(() => { if (fieldError.reason) reasonRef.current?.focus?.(); }, [fieldError.reason]);

  const press = async () => {
    if (sending.current) return;
    const checked = reasonCheck(reason);
    if (!validBatchId(batch)) { setFieldError({ id: 'A batch ID is 8 to 64 letters, digits or dashes.' }); return; }
    if (!checked.ok) { setFieldError({ reason: checked.error }); return; }
    sending.current = true; setBusy(true); setFieldError({}); setRefusal(null);
    try {
      const res = await api.refundDeckBatch(batch.trim(), { reason: checked.reason });
      const view = refundView(res);
      if (!view) throw Object.assign(new Error('The answer was not one this screen reads.'), { status: 0 });
      setResult(view);
      onRefunded?.(view);
    } catch (e) {
      reportError('hq-allowances:deck-refund', e);
      const r = refundRefusal(e);
      if (r.at === 'reason') setFieldError({ reason: r.text });
      else if (r.at === 'id') setFieldError({ id: r.text });
      else setRefusal(r);
    } finally { sending.current = false; setBusy(false); }
  };

  const footer = result ? (
    <div className="flex justify-end"><button type="button" className={PRIMARY} onClick={onClose} data-testid="deck-refund-done">Done</button></div>
  ) : (
    <div className="flex flex-wrap items-center justify-end gap-2">
      {busy && <span role="status" className={`mr-auto ${NOTE}`} data-testid="deck-refund-busy">Refunding… do not close.</span>}
      <button type="button" className={GHOST} onClick={onClose} disabled={busy} data-testid="deck-refund-cancel">Cancel</button>
      <button type="button" className={PRIMARY} onClick={press} disabled={busy || !ready || refusal?.refused || refusal?.paused} data-testid="deck-refund-go">
        {busy ? 'Refunding…' : refusal?.retry ? 'Press again' : run?.charged ? `Refund up to ${run.charged}` : 'Refund'}
      </button>
    </div>
  );

  return (
    <Sheet title="Refund a deck run" eyebrow={byId ? 'Refund by batch ID · no member is looked up' : `One member’s AI account${memberLabel ? ` · ${memberLabel}` : ''}`}
      onClose={() => !busy && onClose()} footer={footer} width={560} phone="full" testId="deck-refund-sheet" focusKey={result ? 'result' : 'form'}>
      <div className="flex flex-col gap-3 px-5 py-4 text-[13px] text-axal-ink dark:text-gray-100">
        {result ? <Result view={result} /> : (
          <>
            {byId ? (
              <label className="flex flex-col gap-1">
                <span className={LABEL}>Batch ID · 8 to 64 letters, digits or dashes</span>
                <input className={`${FIELD} font-mono`} value={batch} onChange={(e) => { setBatch(e.target.value); setFieldError((f) => ({ ...f, id: null })); }}
                  aria-invalid={!!fieldError.id} aria-describedby={fieldError.id ? 'deck-refund-id-error' : undefined} data-testid="deck-refund-id" />
                {fieldError.id && <span id="deck-refund-id-error" role="alert" className={ERR} data-testid="deck-refund-id-error">{fieldError.id}</span>}
                <span className={NOTE}>The screen shows no usage rows for a typed ID: the Worker names the member after the press.</span>
              </label>
            ) : (
              <>
                <p className="font-mono text-[12.5px] break-all" data-testid="deck-refund-batch">Batch ID · {run.uid}</p>
                <div data-testid="deck-refund-seen">
                  <p className={LABEL}>What this screen can see · usage rows this month</p>
                  <ul className="mt-1 divide-y divide-axal-ground rounded-axal-sm border border-axal-hairline dark:divide-gray-800 dark:border-gray-700">
                    {run.rows.map((r) => (
                      <li key={r.id} className={`flex flex-wrap justify-between gap-2 px-3 py-1.5 font-mono text-[11.5px] ${r.guard ? 'pl-6 text-axal-muted dark:text-gray-400' : ''}`} data-testid="deck-refund-row">
                        <span>{r.guard ? '+ guard check' : `Step ${r.seq}`} · {typeof r.model === 'string' ? r.model.split('/').pop() : 'model not recorded'}</span>
                        <span>{typeof r.charged_microusd === 'number' ? `$${(r.charged_microusd / 1e6).toFixed(2)}` : 'Not recorded'}</span>
                      </li>
                    ))}
                  </ul>
                  <p className={`mt-1 ${NOTE}`}>{run.steps.length} {run.steps.length === 1 ? 'step' : 'steps'} · charged {run.charged ?? 'Not recorded'} this month</p>
                </div>
                <Pending title="The run" need="Its name, kind, status and quote need the run read (backend required)." testId="deck-refund-run-pending" />
                <Pending title="Hold" need="What it held and settled needs the run read (backend required). Until then the press reports the hold’s status." testId="deck-refund-hold-pending" />
              </>
            )}
            <label className="flex flex-col gap-1">
              <span className="flex items-center justify-between gap-2">
                <span className={LABEL}>Reason · 10 to 400 characters</span>
                <button type="button" aria-disabled="true" disabled className="text-[12px] font-semibold text-axal-muted opacity-70 dark:text-gray-400" title="Not available yet" data-testid="deck-refund-draft-eadwyn">
                  <span aria-hidden="true">◇ </span>Draft with Eadwyn
                </button>
              </span>
              <textarea ref={reasonRef} rows={4} maxLength={REASON_MAX + 100} className={FIELD} value={reason} placeholder="Why this run is refunded"
                onChange={(e) => { setReason(e.target.value); setFieldError((f) => ({ ...f, reason: null })); }}
                aria-invalid={!!fieldError.reason} aria-describedby={`deck-refund-reason-help${fieldError.reason ? ' deck-refund-reason-error' : ''}`} data-testid="deck-refund-reason" />
              {fieldError.reason && <span id="deck-refund-reason-error" role="alert" className={ERR} data-testid="deck-refund-reason-error">{fieldError.reason}</span>}
              <span id="deck-refund-reason-help" className={`flex justify-between gap-2 ${NOTE}`}>
                <span>The founder never sees this reason.</span>
                <span className={count > REASON_MAX ? 'text-red-700 dark:text-red-300' : ''} data-testid="deck-refund-count">{count} / {REASON_MAX}</span>
              </span>
            </label>
            <p className={NOTE}>Every charge of this run goes back to the founder’s AI tokens (top-up balance), one ledger row each. Pressing again refunds nothing twice. Not a goodwill adjustment: for that, use Adjust balance (Super Admin).</p>
            {refusal && <FormRefusal r={refusal} />}
          </>
        )}
      </div>
    </Sheet>
  );
}

function FormRefusal({ r }) {
  return (
    <div role="alert" className="rounded-axal-sm border border-red-200 bg-red-50/60 px-3 py-2 text-[12.5px] text-red-800 dark:border-red-900 dark:bg-red-950/30 dark:text-red-200" data-testid="deck-refund-refusal">
      <p>{r.text}</p>
      {r.paused && r.until && <p className="mt-1 font-mono text-[11.5px]" data-testid="deck-refund-cool-off">cool_off_until · {r.until}</p>}
      {r.retry && <p className="mt-1">Your reason is kept. Press again to finish.</p>}
    </div>
  );
}

function Result({ view }) {
  return (
    <div className="flex flex-col gap-3" data-testid="deck-refund-result">
      <p role="status" aria-live="polite" className="text-[14px] font-semibold" data-testid="deck-refund-message">{view.message}</p>
      {view.nothingSettled ? (
        <>
          <p className={NOTE}>Nothing was refunded. No notice was sent.</p>
          {view.inReview && <a href="#hq-held" className="text-[12.5px] font-semibold text-rose-900 hover:underline dark:text-rose-300" data-testid="deck-refund-review-link">Open the review queue</a>}
        </>
      ) : (
        <>
          <p className={NOTE}>Per charge · hold status at the press: {view.holdStatus ?? 'not recorded'}</p>
          <ul className="divide-y divide-axal-ground rounded-axal-sm border border-axal-hairline dark:divide-gray-800 dark:border-gray-700" data-testid="deck-refund-charges">
            {view.charges.map((c) => (
              <li key={c.seq} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2" data-testid="deck-refund-charge" data-outcome={c.outcome}>
                <span className="font-mono text-[12px]">Step {c.seq} · charged {c.charged ?? 'Not recorded'}</span>
                <span className={`text-[12.5px] font-semibold ${TONE[c.tone]}`}><span aria-hidden="true">{c.glyph} </span>{c.word}{c.outcome === 'refunded' && c.refunded ? ` ${c.refunded}` : ''}</span>
              </li>
            ))}
          </ul>
          <dl className="grid grid-cols-2 gap-2" data-testid="deck-refund-totals">
            <div className="rounded-axal-sm border border-axal-hairline px-3 py-2 dark:border-gray-700"><dt className={LABEL}>Refunded now</dt><dd className="font-mono text-[15px] font-bold">{view.now.amount}</dd><dd className={NOTE}>{view.now.line}</dd></div>
            <div className="rounded-axal-sm border border-axal-hairline px-3 py-2 dark:border-gray-700"><dt className={LABEL}>Refunded before</dt><dd className="font-mono text-[15px] font-bold">{view.before.amount}</dd><dd className={NOTE}>{view.before.line}</dd></div>
          </dl>
          <p className={NOTE} data-testid="deck-refund-notice">{view.notified
            ? `The member was told: ${view.now.amount} added to their AI top-up balance. The notice gives the amount, never the reason.`
            : 'No notice was sent: nothing new went back.'}</p>
        </>
      )}
    </div>
  );
}
