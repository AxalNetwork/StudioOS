import { useEffect, useRef, useState } from 'react';
import { financialStatementsApi } from '../../../lib/api/financialStatements.js';
import { userFacingRaiseError } from '../../../lib/raiseErrors.js';
import { Lightbox } from '../../../ui';
import Sheet from '../../../ui/Sheet.jsx';
import { StateChip } from '../../../ui/Honesty.jsx';
import { BTN, BTN_GHOST, EYEBROW, MONO, MUTED, useRead } from './UseOfFundsParts';
import { RULE_WORDS, amount, dayText, lineChip, monthText, providerLabel, shortPrint } from './runwayBridgeModel.js';

/**
 * D10639 part 2 (#10639): the forecast's two dialogs: the dated sources of one
 * closed period (RWR-02, RWR-P2; read only) and Choose the revision for the
 * board pack (RWR-05, RWR-P5; its one write is the choice).
 */
const INK = 'text-axal-ink dark:text-gray-100';
const ROW = 'flex flex-col gap-1 border-t border-axal-hairline py-2.5 first:border-0 dark:border-gray-800';

function SourceRow({ label, line, currency, children, strong = false }) {
  const s = line.source;
  return (
    <li className={ROW}>
      <span className="flex flex-wrap items-center justify-between gap-2">
        <span className={`text-[13px] font-bold ${INK}`}>{label}</span>
        {line.state === 'recorded' ? <span className={`${MONO} ${strong ? 'text-[15px]' : 'text-[13px]'} font-bold ${INK}`}>{amount(line.amount_minor, currency)}</span>
          : <StateChip kind={lineChip(line)[0]} label={lineChip(line)[1]} />}
      </span>
      {line.reason ? <span className={`text-[12px] ${MUTED}`}>{line.reason}</span> : null}
      {s ? <span className={`text-[12px] ${MUTED}`}>{providerLabel(s.provider)} · {s.report === 'balance_sheet' ? 'Balance sheet' : 'Profit and loss'}, {s.label} · {s.period.as_of ? `as of ${dayText(s.period.as_of)}` : `${dayText(s.period.start)} to ${dayText(s.period.end)}`} · imported {dayText(s.imported_at)}{s.revision > 1 ? ` · corrected ${s.revision - 1} time${s.revision > 2 ? 's' : ''}` : ''}</span> : null}
      {children}
    </li>
  );
}

/** The founder's own Mercury beside the closing balance (D5836's read; the founder only, never summed). */
function BankCheck({ projectId, line, api }) {
  const s = line.source;
  const read = useRead(() => api.beside(projectId, s.statement_uid, s.source_key), s && line.state === 'recorded' ? `rwr-beside:${s.statement_uid}` : null);
  const row = read.data?.rows?.find((x) => x.source === 'mercury');
  if (!s || read.status === 'loading') return null;
  if (!row) return <span className={`text-[12px] ${MUTED}`}>Mercury could not be read beside this balance.</span>;
  const same = row.comparable && row.difference_minor === '0';
  return (
    <span className="flex flex-wrap items-center gap-2 text-[12px]" data-testid="rwr-bank">
      {same ? <><span className="font-bold text-emerald-700 dark:text-emerald-300">✓ Both sources agree</span><span className={MUTED}>Mercury and the ledger give the same amount for this day.</span></>
        : row.comparable ? <><StateChip kind="partial" label="Unresolved" /><span className={MUTED}>Mercury differs by {row.difference} {row.currency}.</span></>
          : <span className={MUTED}>Mercury: {row.reason}</span>}
    </span>
  );
}

export function SourcesSheet({ r, period, onClose, onCommitments, api = financialStatementsApi }) {
  const { view } = r.shown;
  const cur = view.books.currency;
  const held = view.books.restrictions.filter((x) => period.restrictions.includes(x.uid));
  const latest = period.month === view.books.periods.at(-1).month;
  return (
    <Sheet eyebrow={`Sources · ${monthText(period.month)} closing balance${r.revision ? ` · r${r.revision.revision}` : ''}`}
      title={period.closing.state === 'recorded' ? `${amount(period.closing.amount_minor, cur)} at ${dayText(period.as_of)}` : `No closing balance at ${dayText(period.as_of)}`}
      onClose={onClose} width={560} phone="sheet" testId="rwr-sources"
      footer={(
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className={`text-[12px] ${MUTED}`}>Read only. Sources are never edited from here.</span>
          <span className="flex gap-2 max-md:w-full max-md:[&>*]:flex-1"><button type="button" className={BTN_GHOST} onClick={onCommitments}>Monthly commitments</button><button type="button" className={BTN} onClick={onClose}>Back to forecast</button></span>
        </div>
      )}>
      <div className="flex flex-col gap-3 px-5 py-3">
      <ul className="m-0 flex list-none flex-col p-0">
        <SourceRow label="Opening cash" line={period.opening} currency={cur} />
        <SourceRow label="+ Collections received" line={period.collections} currency={cur} />
        <SourceRow label="− Outflows paid" line={period.outflows} currency={cur} />
        <SourceRow label="= Closing balance" line={period.closing} currency={cur} strong>
          {r.data.viewer.owner ? <BankCheck projectId={r.projectId} line={period.closing} api={api} /> : null}
        </SourceRow>
        {period.difference_minor ? (
          <li className={ROW} data-testid="rwr-difference">
            <span className="flex flex-wrap items-center justify-between gap-2"><span className="flex items-center gap-2"><StateChip kind="partial" label="Unresolved" /><span className={`text-[13px] font-bold ${INK}`}>Difference</span></span>
              <span className={`${MONO} text-[13px] font-bold ${INK}`}>{amount(period.difference_minor, cur)}</span></span>
            <span className={`text-[12px] ${MUTED}`}>{period.reason} Money that is not income or an expense, such as an investment or a loan, shows up here.</span>
          </li>
        ) : null}
        <li className={ROW}>
          <span className="flex flex-wrap items-center justify-between gap-2"><span className={`text-[13px] font-bold ${INK}`}>− Restricted funds</span>
            <span className={`${MONO} text-[13px] font-bold ${INK}`}>{held.length ? amount(period.restricted_minor, cur) : 'None marked'}</span></span>
          {held.map((h) => <span key={h.uid} className={`text-[12px] ${MUTED}`}>{amount(h.amount_minor, cur)} marked restricted{r.data.people?.[h.recorded_by] ? ` by ${r.data.people[h.recorded_by]}` : ''} from {dayText(h.effective_on)}: “{h.reason}”</span>)}
          {held.length ? null : <span className={`text-[12px] ${MUTED}`}>Only the founder marks an amount restricted. An import never does.</span>}
        </li>
      </ul>
      <section className="flex flex-col gap-1 rounded-lg bg-violet-50 px-3 py-2.5 dark:bg-violet-950/40" data-testid="rwr-rule">
        <span className={EYEBROW}>Runway rule used</span>
        <span className={`text-[12.5px] ${INK}`}>{RULE_WORDS.latest_cash_over_latest_burn}</span>
        <span className={`text-[12px] ${MUTED}`}>{view.runway.read ? view.runway.read.dates : view.runway.reason}{latest ? '' : ' It reads the latest closed period, not this one.'}</span>
      </section>
      </div>
    </Sheet>
  );
}

export function ExportLines({ e }) {
  const rows = [['Revision', `${e.revision} · ${dayText(e.saved_on)}`], ['Assumptions', shortPrint(e.fingerprint)], ['Cash as of', dayText(e.cash_as_of)],
    ['Base runway', e.cash_out ? `${e.runway} · cash out around ${e.cash_out}` : e.runway], ['Scenarios', e.scenarios.length ? e.scenarios.join(', ') : 'Not recorded']];
  return (
    <dl className="m-0 flex flex-col gap-1.5 text-[12.5px]">
      {rows.map(([k, v]) => <div key={k} className="flex flex-wrap justify-between gap-2"><dt className={MUTED}>{k}</dt><dd className={`m-0 font-bold ${INK} ${k === 'Assumptions' ? MONO : ''}`} title={k === 'Assumptions' ? e.fingerprint : undefined}>{v}</dd></div>)}
    </dl>
  );
}

export function ChoosePackSheet({ r, onClose, onChosen }) {
  const { next } = r.data.pack;
  const [uid, setUid] = useState(r.revision.uid);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const go = useRef(null);
  const picked = r.revisions.find((x) => x.uid === uid);
  const read = useRead(() => r.api.revision(r.projectId, uid), `rwr-preview:${uid}`);
  const preview = read.data?.uid === uid ? read.data.export : null;
  useEffect(() => { if (error) go.current?.focus?.(); }, [error]);
  const save = async () => {
    setBusy(true); setError('');
    try { onChosen(await r.api.choose(r.projectId, next.event_id, { revision_uid: uid, expected_seq: next.choice?.seq ?? 0 })); return; }
    catch (e) {
      const had = next.choice ? `The board pack still uses r${next.choice.revision}.` : 'The board pack still has no revision.';
      setError(`r${picked.revision} was not chosen. ${userFacingRaiseError(e, { fallback: 'The save could not reach StudioOS.' })} ${had}`);
    }
    setBusy(false);
  };
  return (
    <Lightbox label="Choose the revision for the board pack" title="Choose the revision for the board pack" sub={`Board pack · ${next.title} · ${dayText(next.meeting_on)}`} onClose={onClose} width={640} phone="sheet" testId="rwr-choose-sheet"
      footer={(
        <div className="flex flex-col gap-2">
          {error ? <p role="alert" className="m-0 text-[12.5px] font-semibold text-red-700 dark:text-red-300" data-testid="rwr-choose-error">{error}</p> : null}
          <div className="flex justify-end gap-2 max-md:[&>*]:flex-1">
            <button type="button" className={BTN_GHOST} onClick={onClose} disabled={busy}>Cancel</button>
            <button ref={go} type="button" className={BTN} onClick={save} disabled={busy || !preview || !!picked?.blocked} data-testid="rwr-choose-go">{busy ? 'Saving…' : error ? 'Try again' : `Use r${picked.revision} for the board pack`}</button>
          </div>
        </div>
      )}>
      <div className="flex flex-col gap-3 px-5 py-4">
        <p className={`m-0 text-[12.5px] ${MUTED}`}>Choosing writes nothing to your ledger, imports or recorded cash. Earlier revisions stay available.</p>
        <fieldset className="m-0 flex flex-col gap-2 border-0 p-0"><legend className="sr-only">Revision</legend>
          {r.revisions.map((x) => (
            <label key={x.uid} className={`flex min-h-[44px] cursor-pointer items-start gap-2.5 rounded-lg border px-3 py-2 ${x.uid === uid ? 'border-axal-violet bg-violet-50 dark:border-violet-500 dark:bg-violet-950/50' : 'border-axal-hairline dark:border-gray-700'}`}>
              <input type="radio" name="rwr-revision" className="mt-1" checked={x.uid === uid} onChange={() => { setUid(x.uid); setError(''); }} data-testid={`rwr-pick-r${x.revision}`} />
              <span className="flex min-w-0 flex-1 flex-col gap-0.5"><span className={`text-[13px] font-bold ${INK}`}>r{x.revision} · {dayText(x.saved_at)}</span>
                <span className={`text-[12px] ${MUTED}`}>{x.blocked ? x.blocked.message : x.changed.join(' · ')}</span></span>
              <span className={`${MONO} text-[12px] ${MUTED}`} title={x.fingerprint}>{shortPrint(x.fingerprint)}</span>
            </label>
          ))}
        </fieldset>
        <section className="flex flex-col gap-2 rounded-lg bg-axal-ground px-3 py-2.5 dark:bg-gray-800" data-testid="rwr-preview">
          <span className={EYEBROW}>The board export will show</span>
          {preview ? <ExportLines e={preview} /> : read.status === 'unreadable' ? <span className="flex flex-wrap items-center gap-2 text-[12.5px]"><StateChip kind="unavailable" /><button type="button" className={BTN_GHOST} onClick={read.reload}>Retry</button></span> : <span className={`text-[12.5px] ${MUTED}`}>Reading…</span>}
        </section>
        <p className={`m-0 text-[12px] ${MUTED}`}>r{picked.revision} is kept exactly as it is now. A later change to an assumption makes r{r.revisions[0].revision + 1}.</p>
      </div>
    </Lightbox>
  );
}
