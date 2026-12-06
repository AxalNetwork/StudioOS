import { useEffect, useRef, useState } from 'react';
import { aiBudgetApi } from '../../lib/api/aiBudget';
import { Card, Pill, Unrecorded, Unreadable } from '../../ui';
import { useAccountRead } from '../account/AccountCenter';
import { whenLabel } from '../account/usageModel';
import { billingText, memberMonthView, modelsView, monthOf } from './hqAiModel';
import { deckRuns, shiftMonth } from './deckRunModel';
import DeckRunRefundSheet from './DeckRunRefundSheet';

/**
 * D776 PR 2 (#2093) — HQ › AI allowances' read-only cards, beside D642's
 * plans and held runs and D755's packs (`PlatformAllowancesPage.jsx`):
 *
 *   - How members are charged: the Worker's billing mode, and who sets it
 *     (the owner, through `AI_BILLING`, never this page);
 *   - Models offered: each model with its cost and billed price per unit,
 *     Paid only, New, and the pages whose matrix rows name it (D764);
 *   - This month's spend, inside One member's AI account: by page and option,
 *     and each run with its cost, charge and model. Read from
 *     `GET /ai-budget/members/:id/runs`, which the Worker audits.
 *
 * The canvas (`screens['hq-allowances']`) draws none of these three, so they
 * follow the board's own card pattern. Nothing here writes.
 */

const HEADER = 'border-b border-axal-hairline px-4 py-3 text-sm font-bold dark:border-gray-800';
const ROW = 'border-b border-axal-ground px-4 py-2.5 text-[12.5px] last:border-0 dark:border-gray-800';
const NOTE = 'text-[12px] leading-relaxed text-axal-muted dark:text-gray-400';
const SUB = 'border-b border-axal-ground bg-axal-ground/60 px-4 py-1.5 font-mono text-[10.5px] font-semibold uppercase tracking-[0.06em] text-axal-muted dark:border-gray-800 dark:bg-gray-800/40 dark:text-gray-400';

/** How members are charged, from the models read's billing mode. */
export function BillingCard({ models }) {
  const text = models.status === 'ready' ? billingText(models.data) : null;
  return (
    <Card padding="none" className="overflow-hidden" data-testid="hq-billing-card">
      <div className={HEADER}>How members are charged</div>
      {models.status === 'loading' ? <p className="px-4 py-3 text-[12.5px] text-axal-muted">Reading the billing mode…</p>
        : !text ? <div className="px-4 py-3"><Unreadable what="The billing mode" claim="This is not a claim about how members are charged." onRetry={models.reload} /></div>
          : (
            <div className="flex flex-col gap-1.5 px-4 py-3">
              <p className="text-[15px] font-bold text-axal-ink dark:text-gray-100" data-testid="hq-billing-mode">{text}</p>
              <p className={NOTE} data-testid="hq-billing-set-by">Set by the owner through <span className="font-mono">AI_BILLING</span>, never on this page.</p>
              <p className={NOTE} data-testid="hq-billing-margin">HQ’s token margin counts token spend only. Allowance draws are already paid for by the plan’s price (D762).</p>
            </div>
          )}
    </Card>
  );
}

/** The models offered, each with its prices, its flags and the pages that name it. */
export function ModelsCard({ models, newIds }) {
  const rows = models.status === 'ready' ? modelsView(models.data, newIds) : null;
  return (
    <Card padding="none" className="overflow-hidden" data-testid="hq-models-card">
      <div className={HEADER}>Models offered</div>
      {models.status === 'loading' ? <p className="px-4 py-3 text-[12.5px] text-axal-muted">Reading the models…</p>
        : !rows ? <div className="px-4 py-3"><Unreadable what="The models" claim="This is not a claim that none is offered." onRetry={models.reload} /></div>
          : rows.length === 0 ? <p className={`${ROW} text-axal-muted`} data-testid="hq-models-none">No model is offered.</p>
            : rows.map((m) => (
              <div key={m.id} className={ROW} data-testid="hq-model-row">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="font-semibold">{m.name}</span>
                  {m.kind && <span className="text-[11.5px] text-axal-muted dark:text-gray-400">{m.kind}</span>}
                  {m.paidOnly && <Pill tone="warn" data-testid="hq-model-paid-only">Paid billing only</Pill>}
                  {m.isNew && <Pill tone="info" data-testid="hq-model-new">New</Pill>}
                </div>
                {m.prices.map((p) => (
                  <p key={p.unit} className="font-mono text-[11.5px]" data-testid="hq-model-price">cost {p.cost} · billed {p.billed ?? '—'} {p.unit}</p>
                ))}
                <p className="mt-0.5 text-[11.5px] text-axal-muted dark:text-gray-400" data-testid="hq-model-pages">
                  {m.pages.length ? `Named on ${m.pages.join(', ')}` : 'No page’s row names it.'}
                </p>
              </div>
            ))}
    </Card>
  );
}

const BTN44 = 'inline-flex min-h-11 items-center justify-center whitespace-nowrap rounded-axal-sm px-3 text-[12.5px] font-semibold disabled:cursor-not-allowed disabled:opacity-50';
const REFUND = `${BTN44} bg-rose-900 text-white hover:bg-rose-950 dark:bg-rose-800 dark:hover:bg-rose-700`;
const QUIET = `${BTN44} border border-axal-hairline bg-white text-axal-ink hover:border-rose-300 dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100`;
const LINKISH = 'min-h-11 text-[12px] font-semibold text-axal-muted hover:text-rose-900 dark:text-gray-400 dark:hover:text-rose-300';

/** The run's own line in the month's list, as D776 drew it. */
function RunLine({ r }) {
  return (
    <p className={`${ROW} font-mono text-[11.5px] ${r.guard ? 'pl-7 text-axal-muted dark:text-gray-400' : ''}`} data-testid="hq-member-run">
      {r.when} · {r.guard ? 'Guard check' : r.model} · {r.page ?? 'no page'}{r.option ? ` · ${r.option}` : ''} · cost {r.cost ?? '—'} · charged {r.charged ?? 'not recorded'}
    </p>
  );
}

/**
 * One deck run (D9827, U8): the short batch ID with Copy, the distinct steps, what it charged this month,
 * and Refund this run at 44 px. Its rows open under Show rows; a guard check counts with its step.
 */
function DeckRunGroup({ run, rowsById, onRefund, refundedNow }) {
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try { await navigator.clipboard?.writeText(run.uid); setCopied(true); } catch { setCopied(false); }
  };
  return (
    <section className={`${ROW} flex flex-col gap-2`} aria-labelledby={`deck-run-${run.uid}`} data-testid="hq-deck-run" data-batch={run.uid}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h4 id={`deck-run-${run.uid}`} className="text-[13px] font-bold">Deck run <span className="font-mono">{run.short}</span></h4>
          <p className="font-mono text-[11.5px] text-axal-muted dark:text-gray-400" data-testid="hq-deck-run-line">
            [{run.steps.length}] {run.steps.length === 1 ? 'step' : 'steps'} ({run.steps.join(', ')}) · charged {run.charged ?? <Unrecorded reason="A row of this run has no recorded charge.">Not recorded</Unrecorded>} this month{run.last ? ` · ${whenLabel(run.last) ?? run.last}` : ''}
          </p>
          {run.charged === null && <p className="mt-0.5 text-[11.5px] text-axal-muted dark:text-gray-400">One row has no recorded charge, so the total is Not recorded. The Worker still refunds what the hold settled.</p>}
          {refundedNow && <p className="mt-0.5 text-[12px] text-emerald-700 dark:text-emerald-300" data-testid="hq-deck-run-refunded">Refunded just now · {refundedNow} · gone when you reload</p>}
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <button type="button" className={QUIET} onClick={copy} aria-label={`${copied ? 'Copied' : 'Copy ID'} ${run.uid}`} data-testid="hq-deck-run-copy">{copied ? 'Copied' : 'Copy ID'}</button>
          <button type="button" className={REFUND} onClick={() => onRefund(run)} data-testid="hq-deck-run-refund">Refund this run</button>
        </div>
      </div>
      <button type="button" className={`${LINKISH} self-start`} aria-expanded={open} onClick={() => setOpen((o) => !o)} data-testid="hq-deck-run-rows-toggle">
        {open ? 'Hide rows' : `Show rows · ${run.rows.length} ${run.rows.length === 1 ? 'row' : 'rows'} · guard checks counted with their step`}
      </button>
      {open && <div className="-mx-4 border-t border-axal-ground dark:border-gray-800">{run.rows.map((r) => rowsById.get(r.id) && <RunLine key={r.id} r={rowsById.get(r.id)} />)}</div>}
    </section>
  );
}

/**
 * One member's month, drawn inside One member's AI account once a member is found (D776 PR 2), with the
 * month switch and the month's deck runs grouped by batch, each with Refund this run (D9827, U8).
 * `onRefunded` lets the card re-read the Super Admin's ledger after a refund.
 */
export function MemberSpend({ memberId, memberLabel = null, api = aiBudgetApi, onRefunded }) {
  const [month, setMonth] = useState(monthOf());
  const [sheet, setSheet] = useState(null);
  const [refunded, setRefunded] = useState({});
  const opener = useRef(null);
  // The month the shown answer was read for. A late answer for a month left behind never claims the new one.
  const asked = useRef(null);
  const latest = useRef(month);
  latest.current = month;
  const read = useAccountRead(async () => { const m = month; const data = await api.memberRuns(memberId, { month: m }); if (m === latest.current) asked.current = m; return data; });
  const first = useRef(true);
  useEffect(() => { if (first.current) { first.current = false; return; } read.reload(); }, [month]); // eslint-disable-line react-hooks/exhaustive-deps
  // A month that has not arrived yet reads as loading: the last month's figures are never shown under the new one.
  const arrived = read.status === 'ready' && asked.current === month;
  const loading = read.status === 'loading' || (read.status === 'ready' && !arrived);
  const v = arrived ? memberMonthView(read.data) : null;
  const grouped = arrived ? deckRuns(read.data?.runs) : { runs: [], other: [] };
  const rowsById = new Map((v?.runs ?? []).map((r) => [r.id, r]));
  const otherIds = new Set(grouped.other.map((r) => r.id));
  const current = monthOf();
  useEffect(() => { setRefunded({}); }, [month]);
  const openSheet = (run, e) => { opener.current = e?.currentTarget ?? document.activeElement; setSheet({ run }); };
  const close = () => { setSheet(null); setTimeout(() => opener.current?.focus?.(), 0); };
  return (
    <div data-testid="hq-member-spend">
      <div className={`${SUB} flex flex-wrap items-center justify-between gap-2`}>
        <span role="status" aria-live="polite" data-testid="hq-member-month">This month · {month}</span>
        <span className="flex items-center gap-1 normal-case tracking-normal">
          <button type="button" className={`${LINKISH} px-2`} onClick={() => setMonth(shiftMonth(month, -1))} aria-label={`Show ${shiftMonth(month, -1)}`} data-testid="hq-member-month-prev">‹ {shiftMonth(month, -1)}</button>
          <button type="button" className={`${LINKISH} px-2`} onClick={() => setMonth(shiftMonth(month, 1))} disabled={month >= current} aria-label={`Show ${shiftMonth(month, 1)}`} data-testid="hq-member-month-next">{shiftMonth(month, 1)} ›</button>
        </span>
      </div>
      {loading ? <p className="px-4 py-2.5 text-[12.5px] text-axal-muted dark:text-gray-400" aria-busy="true" data-testid="hq-member-month-loading">Reading this member’s month…</p>
        : !v ? (
          <div className="px-4 py-2">
            <Unreadable what="This member’s month" claim="This is not a claim that they ran nothing. The lookup and Refund by batch ID still work." onRetry={read.reload} />
            <button type="button" className={`${QUIET} mt-2`} onClick={(e) => openSheet(null, e)} data-testid="hq-deck-run-by-id">Refund by batch ID</button>
          </div>
        )
          : (
            <>
              <p className={`${ROW} font-mono`} data-testid="hq-member-spend-total">{v.total.runs} {v.total.runs === 1 ? 'run' : 'runs'} · charged {v.total.charged ?? 'not recorded'}</p>
              {v.pages.length === 0 ? <p className={`${ROW} text-axal-muted`} data-testid="hq-member-spend-none">No run this month.</p>
                : v.pages.map((p) => (
                  <div key={p.key} className={ROW} data-testid="hq-member-spend-page">
                    <div className="flex justify-between gap-2">
                      <span className="font-semibold">{p.noPage ? <Unrecorded reason="These runs recorded no page.">Not recorded</Unrecorded> : p.label}</span>
                      <span className="font-mono">{p.charged ?? 'Not recorded'}</span>
                    </div>
                    {p.options.map((o) => (
                      <div key={o.key} className="flex justify-between gap-2 pl-3 text-[12px] text-axal-muted dark:text-gray-400" data-testid="hq-member-spend-option">
                        <span>{o.noOption ? 'No option' : o.label} · {o.runs} {o.runs === 1 ? 'run' : 'runs'}</span>
                        <span className="font-mono">{o.charged ?? 'Not recorded'}</span>
                      </div>
                    ))}
                  </div>
                ))}
              {v.truncated && <p className={`${ROW} ${NOTE}`}>Only the 200 largest are shown.</p>}
              <div className={`${SUB} flex flex-wrap items-center justify-between gap-2`}>
                <span>Each run · deck runs grouped by batch</span>
                <span className="flex items-center gap-2 normal-case tracking-normal">
                  <button type="button" aria-disabled="true" disabled title="Not available yet" className="text-[11.5px] font-semibold opacity-70" data-testid="hq-deck-run-find-eadwyn"><span aria-hidden="true">◇ </span>Find retried runs with Eadwyn</button>
                  <button type="button" className={`${LINKISH} px-1`} onClick={(e) => openSheet(null, e)} data-testid="hq-deck-run-by-id">Refund by batch ID</button>
                </span>
              </div>
              {grouped.runs.length === 0 ? <p className={`${ROW} text-axal-muted`} data-testid="hq-deck-runs-none">No deck run this month for this member.</p>
                : grouped.runs.map((run) => <DeckRunGroup key={run.uid} run={run} rowsById={rowsById} refundedNow={refunded[run.uid]} onRefund={(r) => openSheet(r)} />)}
              <div className={SUB}>Other runs</div>
              {grouped.other.length === 0 ? <p className={`${ROW} text-axal-muted`}>No other run this month.</p>
                : v.runs.filter((r) => otherIds.has(r.id)).map((r) => <RunLine key={r.id} r={r} />)}
              {v.runsTruncated
                ? <p className={`${ROW} ${NOTE}`} data-testid="hq-member-runs-truncated">Only the 100 newest runs are listed. Use Refund by batch ID for an older run. A deck run cut by the limit can show fewer steps than it had.</p>
                : <p className={`${ROW} ${NOTE}`}>{v.runs.length} rows this month, all listed.</p>}
            </>
          )}
      {sheet && (
        <DeckRunRefundSheet run={sheet.run} memberLabel={memberLabel} api={api} onClose={close}
          onRefunded={(view) => {
            if (view.now.count > 0 || view.before.count > 0) setRefunded((m) => ({ ...m, [view.batch]: view.now.count > 0 ? view.now.amount : 'nothing new' }));
            onRefunded?.(view);
          }} />
      )}
    </div>
  );
}

/** The models read, shared by How members are charged and Models offered. */
export function useHqModels(api = aiBudgetApi) {
  return useAccountRead(() => api.models());
}
