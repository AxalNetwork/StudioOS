import { useEffect, useState } from 'react';
import Sheet from '../../../ui/Sheet.jsx';
import { StateChip } from '../../../ui/Honesty.jsx';
import { financialStatementsApi } from '../../../lib/api/financialStatements.js';
import Amount from './LedgerAmount.jsx';
import LedgerBeside from './LedgerBeside.jsx';
import { besideAsked } from './ledgerBesideModel.js';
import { ClaimPicker, EvidenceBody, PinDialog, useLedgerEvidence } from './LedgerEvidence.jsx';
import { PRIVATE_FIRST, UNCHANGED, evidenceState, linePins } from './ledgerEvidenceModel.js';
import { claimTitle as claimName } from '../../cycles/evidence/evidenceView.js';
import {
  FIGURE_WORD, REPORT_TITLE, basisWord, periodLong, periodOf, providerName, revisionOptions, shortDay, stampText, statementMeta,
} from './ledgerModel.js';

/**
 * D5836 part 2 (#5836, Raise v2 RA-42, RA-45 D): Reconcile a line. The exact amount and its state, a switcher over the
 * statement's revisions (each read by its own uid, so a corrected revision stays readable as it was), the period asked
 * and returned, basis, currency, source, read on and the source key. Nothing here changes QuickBooks or the plan.
 *
 * Part 4 (RA-42, RA-42 B, RA-45 D): Use as evidence… for the founder (D5837, `LedgerEvidence.jsx`). A refusal draws the
 * button disabled in the body with the Worker's sentence; a team member sees the lock box and no button. `evidence`
 * and `claims` hand in the reads for a server render, which runs no effect.
 *
 * Part 5 (RA-42, RA-42 B case 3, RA-45 D): Beside Mercury and Stripe (`LedgerBeside.jsx`), for the founder only (Q3 A),
 * on a revision's own total. `beside` hands in its read for a server render.
 */
const MAX_STEPS = 12;
const DL = 'grid grid-cols-[150px_minmax(0,1fr)] gap-x-3 gap-y-1.5 text-[12.5px] max-lg:grid-cols-[120px_minmax(0,1fr)]';
const DT = 'text-axal-muted dark:text-gray-400';
const DD = 'm-0 text-axal-ink dark:text-gray-100';
const MONO = 'font-mono tabular-nums';

/** The statement's revisions, newest first, walking `supersedes` back from the one opened. */
function useRevisionChain(projectId, statement) {
  const [chain, setChain] = useState({ items: [statement], done: !statement.supersedes, error: false });
  useEffect(() => {
    let live = true;
    (async () => {
      const items = [statement];
      let back = statement.supersedes;
      try {
        for (let i = 0; back && i < MAX_STEPS; i++) {
          const { item } = await financialStatementsApi.revision(projectId, back);
          items.push(item);
          back = item.supersedes;
        }
        if (live) setChain({ items, done: true, error: false });
      } catch {
        if (live) setChain({ items, done: true, error: true });
      }
    })();
    return () => { live = false; };
  }, [projectId, statement]);
  return chain;
}

const CLOSE = 'inline-flex min-h-[34px] items-center rounded-lg border border-axal-hairline bg-white px-3 text-[12.5px] font-bold text-axal-ink max-lg:min-h-[44px] dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100';
const PRIMARY = 'inline-flex min-h-[34px] items-center justify-center rounded-lg bg-axal-violet px-3 text-[12.5px] font-bold text-white max-lg:min-h-[44px] dark:bg-violet-400 dark:text-gray-950';

function Footer({ kind, phone, onClose, onUse }) {
  const ready = kind === 'ready';
  if (ready && phone) {
    return (
      <div className="sticky bottom-0 flex w-full flex-col gap-1.5">
        <button type="button" onClick={onUse} className={`${PRIMARY} w-full`} data-testid="ledger-evidence-use">Use as evidence…</button>
        <span className="text-center text-[11.5px] text-axal-muted dark:text-gray-400">Private first (D5837). Founder only.</span>
      </div>
    );
  }
  const line = ready ? `${PRIVATE_FIRST} ${UNCHANGED}` : kind === 'locked' ? `Read only. ${UNCHANGED}` : UNCHANGED;
  return (
    <div className="flex w-full flex-wrap items-center justify-between gap-2">
      <span className="text-[12px] text-axal-muted dark:text-gray-400" data-testid="ledger-reconcile-foot">{line}</span>
      <div className="flex gap-2">
        <button type="button" onClick={onClose} data-testid="ledger-reconcile-close" className={CLOSE}>Close</button>
        {ready && <button type="button" onClick={onUse} className={PRIMARY} data-testid="ledger-evidence-use">Use as evidence…</button>}
      </div>
    </div>
  );
}

export default function LedgerReconcileSheet({ projectId, statement, line, onClose, phone = false, evidence: initialEvidence = null, claims = null, initialPick = false, beside = null }) {
  const chain = useRevisionChain(projectId, statement);
  const [uid, setUid] = useState(statement.uid);
  const evidence = useLedgerEvidence(projectId, initialEvidence);
  const [pick, setPick] = useState(initialPick), [dialog, setDialog] = useState(null), [notice, setNotice] = useState('');
  const options = revisionOptions(chain.items, line.source_key);
  const chosen = chain.items.find((s) => s.uid === uid) ?? statement;
  const shownLine = chosen.uid === statement.uid ? line : (chosen.lines || []).find((l) => l.source_key === line.source_key) ?? null;
  const figure = Object.keys(chosen.figures || {}).find((k) => chosen.figures[k]?.source_key === line.source_key && chosen.figures[k]?.state === 'recorded');
  const replacedBy = chosen.superseded_by ? chain.items.find((s) => s.uid === chosen.superseded_by) : null;
  const meta = [figure ? FIGURE_WORD[figure] : null, statementMeta({ ...chosen, revisions: null })].filter(Boolean).join(' · ');
  const state = evidenceState({ access: evidence.access, read: evidence.read, chosen, line: shownLine });
  const pins = evidence.access === 'founder' ? linePins(evidence.read, chain.items, line.source_key) : [];
  const done = (sentence) => { setPick(false); setDialog(null); setNotice(sentence); evidence.reload(); };
  return (
    <Sheet title={line.label} eyebrow={`Reconcile a line · ${REPORT_TITLE[statement.report]}`} sub={meta} onClose={onClose} width={720} testId="ledger-reconcile"
      footer={<Footer kind={state.kind} phone={phone} onClose={onClose} onUse={() => { setNotice(''); setPick(true); }} />}>
      <div className="flex flex-col gap-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-baseline gap-2" data-testid="ledger-reconcile-amount">
            {shownLine ? <Amount l={shownLine} big /> : <StateChip kind="not_recorded" />}
            {shownLine && (shownLine.state === 'value' || shownLine.state === 'zero') && <span className={`${MONO} text-[13px] text-axal-muted dark:text-gray-400`}>{chosen.currency}</span>}
          </div>
          {options.length > 1 ? (
            <div role="radiogroup" aria-label="Revision" className="flex flex-wrap gap-1.5" data-testid="ledger-revisions">
              {options.map((o) => (
                <button key={o.uid} type="button" role="radio" aria-checked={o.uid === uid} onClick={() => setUid(o.uid)} data-testid={`ledger-revision-${o.revision}`}
                  className={`inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border px-2.5 text-[12px] font-semibold max-lg:min-h-[44px] ${o.uid === uid
                    ? 'border-violet-600 bg-violet-50 text-violet-800 dark:border-violet-400 dark:bg-violet-400/10 dark:text-violet-200'
                    : 'border-axal-hairline bg-white text-axal-ink dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100'}`}>
                  {`Revision ${o.revision}${o.day ? ` · ${o.day}` : ''}${o.latest ? ' · latest' : ''}`}
                  {!o.latest && <span className="text-[11px] text-amber-800 dark:text-amber-300">Corrected</span>}
                </button>
              ))}
            </div>
          ) : chain.done && !chain.error ? (
            <span className={`${MONO} text-[11.5px] text-axal-muted dark:text-gray-400`} data-testid="ledger-revision-only">Revision {statement.revision} of {statement.revisions ?? statement.revision}{statement.superseded_by ? '' : ' · latest'}</span>
          ) : null}
        </div>
        {chain.error && <p className="m-0 text-[12px] text-axal-muted dark:text-gray-400" data-testid="ledger-revisions-unavailable"><StateChip kind="unavailable" /> The earlier revisions could not be read. This revision is shown as it was read.</p>}
        {replacedBy && (
          <div role="status" className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-[12.5px] text-amber-900 dark:border-amber-500/50 dark:bg-amber-500/10 dark:text-amber-200" data-testid="ledger-reconcile-corrected">
            <b>Corrected: Revision {replacedBy.revision} replaced this one{shortDay(replacedBy.imported_at) ? ` on ${stampText(replacedBy.imported_at)?.split(',')[0]}` : ''}.</b>
            <div>It stays readable, and pins made on it keep pointing here.</div>
          </div>
        )}
        {!shownLine && <p className="m-0 text-[12.5px] text-axal-muted dark:text-gray-400" data-testid="ledger-reconcile-no-line">This revision has no line with this source key.</p>}
        {shownLine?.reason && <p className="m-0 text-[12.5px] text-axal-muted dark:text-gray-400">{shownLine.reason}</p>}
        <dl className={DL} data-testid="ledger-reconcile-facts">
          <dt className={DT}>Section</dt><dd className={DD}>{line.section || REPORT_TITLE[statement.report]}</dd>
          <dt className={DT}>Statement</dt><dd className={DD}>{REPORT_TITLE[chosen.report]}</dd>
          <dt className={DT}>Period asked</dt><dd className={`${DD} ${MONO}`}>{periodLong(chosen.requested)}</dd>
          <dt className={DT}>Period returned</dt><dd className={`${DD} ${MONO}`}>{chosen.returned ? periodLong(chosen.returned) : <StateChip kind="not_recorded" label="Not returned" />}</dd>
          <dt className={DT}>Basis</dt><dd className={DD}>{basisWord(chosen.basis)}</dd>
          <dt className={DT}>Currency</dt><dd className={DD}>{chosen.currency}</dd>
          <dt className={DT}>Source</dt><dd className={DD}>{providerName(chosen.provider)}</dd>
          <dt className={DT}>Read on</dt><dd className={`${DD} ${MONO}`}>{stampText(chosen.imported_at) ?? <StateChip kind="not_recorded" />}</dd>
          <dt className={DT}>Source key</dt><dd className={`${DD} ${MONO} text-axal-muted dark:text-gray-400`}>{line.source_key}</dd>
        </dl>
        {periodOf(chosen) && chosen.period_mismatch && <p className="m-0 text-[12px] text-axal-muted dark:text-gray-400">QuickBooks returned a different period.</p>}
        {besideAsked({ founder: evidence.access === 'founder', statement: chosen, line: shownLine }) && (
          <LedgerBeside key={`${chosen.uid}-${line.source_key}`} projectId={projectId} uid={chosen.uid} sourceKey={line.source_key} phone={phone} initial={chosen.uid === statement.uid ? beside : null} />
        )}
        <EvidenceBody state={state} pins={pins} read={evidence.read} notice={notice} onRetry={evidence.reload}
          onWithdraw={(sel) => { setNotice(''); setDialog({ kind: 'withdraw', sel }); }} onReview={(sel, review) => { setNotice(''); setDialog({ kind: 'review', sel, review }); }} />
      </div>
      {pick && state.kind === 'ready' && (
        <ClaimPicker projectId={projectId} option={state.option} initialClaims={claims} onClose={() => setPick(false)}
          onPinned={(_sel, claim) => done(`Pinned to “${claimName(claim)}”, Private. Share it from its evidence item when you choose to.`)} />
      )}
      {dialog && <PinDialog projectId={projectId} dialog={dialog} onClose={() => setDialog(null)} onDone={done} />}
    </Sheet>
  );
}
