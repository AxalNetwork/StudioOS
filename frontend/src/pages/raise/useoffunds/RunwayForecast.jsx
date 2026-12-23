import { useEffect, useState } from 'react';
import { userFacingRaiseError } from '../../../lib/raiseErrors.js';
import { usePhoneWidth } from '../../../ui/phone/usePhoneWidth';
import { PhoneCardList } from '../../../ui/phone/PhoneCardList';
import { StateChip } from '../../../ui/Honesty.jsx';
import { BTN_GHOST, Card, EYEBROW, LINK, MONO, MUTED } from './UseOfFundsParts';
import { BOX, EntityBar, RevisionGate, RunwayGate, RunwayHeading, ledgerHref, useRunway } from './RunwayBridgeParts.jsx';
import { ExportLines, SourcesSheet } from './RunwayBridgeSheets.jsx';
import { NOT_CASH, amount, dayText, lineChip, monthShort, monthText, periodsLine, plain, runwayWords, shortDay, shortPrint, thousands } from './runwayBridgeModel.js';
import { Link } from 'react-router-dom';

/**
 * D10639 part 2 (#10639): Runway › Forecast traced to unrestricted operating
 * cash (canvas `design/incoming/raise-runway-forecast/`, RWR-01, RWR-03,
 * RWR-06, RWR-07 and phones P1, P3, P6). It reads; its writes are Save as rN
 * and the board-pack choice, both the owner's. The ten-driver forecast (UF8)
 * keeps its place below.
 */
const INK = 'text-axal-ink dark:text-gray-100';
const TH = `whitespace-nowrap px-2 py-2 text-right ${EYEBROW}`;
const NUM = `px-2 py-2 text-right ${MONO}`;
const LINE = 'border-b border-axal-hairline last:border-0 dark:border-gray-800';

const Chip = ({ of: [kind, label] }) => <StateChip kind={kind} label={label} className="w-fit font-sans" />;

function Tile({ label, value, chip, note, children, testId, first }) {
  return (
    <section className={`${BOX} ${first ? 'max-md:order-first' : ''}`} data-testid={testId}>
      <span className={EYEBROW}>{label}</span>
      {value ? <span className={`${MONO} text-[26px] font-extrabold leading-tight ${INK}`}>{value}</span> : chip ? <Chip of={chip} /> : null}
      {note ? <span className={`text-[12.5px] ${MUTED}`}>{note}</span> : null}
      {children}
    </section>
  );
}

function Tiles({ view }) {
  const cur = view.books.currency, last = view.books.periods.at(-1), run = runwayWords(view.runway);
  return (
    <div className="grid gap-3 md:grid-cols-3">
      <Tile label="Unrestricted operating cash" testId="rwr-cash" value={amount(last.unrestricted_minor, cur)} chip={lineChip(last.closing)}
        note={last.unrestricted_minor === null ? last.closing.reason : `As of ${dayText(last.as_of)} · closing balance less restricted funds`} />
      <Tile label="Net burn · latest month" testId="rwr-burn" value={amount(last.net_burn_minor, cur)} chip={last.state === 'unavailable' ? ['unavailable'] : ['partial', 'Unresolved']}
        note={last.net_burn_minor === null ? last.reason : `${monthText(last.month)} · outflows ${amount(last.outflows.amount_minor, cur)} less collections ${amount(last.collections.amount_minor, cur)}`} />
      <Tile label="Runway · default rule" testId="rwr-runway" value={run.value} chip={run.chip} note={run.note} first>
        {view.runway.state === 'runway' ? <span className={`text-[12px] ${MUTED}`}>Cash as of {dayText(view.runway.read.cash_as_of)}, burn as of {dayText(view.runway.read.burn_as_of)}</span> : null}
        {view.runway.state === 'not_applicable' ? <span className={`text-[12.5px] ${INK}`} data-testid="rwr-trend"><b>Cash trend</b> · <span className={MONO}>{view.trend.map((t) => amount(t.minor, cur) ?? 'Not recorded').join(' → ')}</span><span className={`block text-[12px] ${MUTED}`}>{view.trend.map((t) => shortDay(t.as_of)).join(', ')}</span></span> : null}
      </Tile>
    </div>
  );
}

function Bridge({ view, phone, onSources }) {
  const { periods, currency: cur, restrictions } = view.books;
  const show = (line) => (line.state === 'recorded' ? (phone ? thousands : plain)(line.amount_minor, cur) : <Chip of={lineChip(line)} />);
  const num = (minor) => (phone ? thousands : plain)(minor, cur);
  const reasons = [...new Set(restrictions.filter((x) => periods.some((p) => p.restrictions.includes(x.uid))).map((x) => x.reason))];
  const rows = [
    ['opening', phone ? 'Opening' : 'Opening cash', (p) => show(p.opening)],
    ['collections', phone ? '+ Collected' : '+ Collections received', (p) => show(p.collections)],
    ['outflows', phone ? '− Paid out' : '− Outflows paid', (p) => show(p.outflows)],
    ['closing', phone ? '= Closing' : '= Closing balance', (p) => <button type="button" className={`${LINK} ${MONO} underline max-md:min-h-[44px]`} aria-label={`Open sources for ${monthText(p.month)}`} onClick={() => onSources(p)} data-testid={`rwr-closing-${p.month}`}>{show(p.closing)}</button>],
    ...(periods.some((p) => p.difference_minor) ? [['difference', 'Difference', (p) => (p.difference_minor === null ? <Chip of={['partial', 'Unresolved']} /> : num(p.difference_minor))]] : []),
    ['restricted', phone ? '− Restricted' : `− Restricted funds${reasons.length ? ` · ${reasons.join(', ')}` : ''}`, (p) => (p.restricted_minor ? num(p.restricted_minor) : 'None')],
    ['unrestricted', phone ? '= Unrestricted' : '= Unrestricted operating cash', (p) => (p.unrestricted_minor === null ? <Chip of={lineChip(p.closing)} /> : num(p.unrestricted_minor))],
  ];
  const good = periods.every((p) => p.state === 'resolved');
  return (
    <Card title="Cash bridge · three closed periods" meta={phone ? `${cur} thousands, rounded` : cur} testId="rwr-bridge">
      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-left text-[12.5px] max-md:text-[12px]">
          <caption className="sr-only">Opening cash, collections, outflows and closing cash for {periods.map((p) => monthText(p.month)).join(', ')}</caption>
          <thead><tr className={LINE}><th scope="col" className={`py-2 pr-2 text-left ${EYEBROW}`}>Line</th>{periods.map((p) => <th key={p.month} scope="col" className={TH}>{phone ? monthShort(p.month) : monthText(p.month)}</th>)}</tr></thead>
          <tbody>{rows.map(([key, label, cell]) => (
            <tr key={key} className={`${LINE} ${key === 'unrestricted' ? 'bg-violet-50 font-extrabold dark:bg-violet-950/50' : ''}`} data-testid={`rwr-row-${key}`}>
              <th scope="row" className={`py-2 pr-2 text-left font-bold ${key === 'unrestricted' ? 'pl-2' : ''} ${INK}`}>{label}</th>
              {periods.map((p) => <td key={p.month} className={`${NUM} ${INK}`}>{cell(p)}</td>)}
            </tr>
          ))}</tbody>
        </table>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className={`text-[12.5px] ${good ? 'font-semibold text-emerald-700 dark:text-emerald-300' : MUTED}`} data-testid="rwr-check">{good ? '✓ ' : ''}{periodsLine(periods)}</span>
        <button type="button" className={BTN_GHOST} onClick={() => onSources(periods.at(-1))} data-testid="rwr-open-sources">Open sources for {monthText(periods.at(-1).month)}</button>
      </div>
      {periods.filter((p) => p.state !== 'resolved').map((p) => (
        <p key={p.month} className={`m-0 flex flex-wrap items-center gap-2 text-[12.5px] ${INK}`} data-testid={`rwr-gap-${p.month}`}><StateChip kind={p.state === 'unavailable' ? 'unavailable' : 'partial'} label={p.state === 'unavailable' ? undefined : 'Unresolved'} /><b>{monthText(p.month)}</b> <span className={MUTED}>{p.reason}</span></p>
      ))}
    </Card>
  );
}

function NotCash({ view, onCommitments }) {
  const last = view.books.periods.at(-1);
  return (
    <Card title="Not in cash available" testId="rwr-not-cash">
      <ul className="m-0 flex list-none flex-col p-0">
        <li className={`flex items-start justify-between gap-2 py-2 ${LINE}`}><span className="flex flex-col"><span className={`text-[13px] font-bold ${INK}`}>Restricted funds</span><span className={`text-[12px] ${MUTED}`}>Held in the bank, subtracted in the bridge</span></span><span className={`${MONO} whitespace-nowrap text-[13px] ${INK}`}>{last.restricted_minor ? plain(last.restricted_minor, view.books.currency) : 'None marked'}</span></li>
        {NOT_CASH.map((x) => <li key={x.key} className={`flex flex-col py-2 ${LINE}`}><span className={`text-[13px] font-bold ${INK}`}>{x.label}</span><span className={`text-[12px] ${MUTED}`}>{x.note}</span></li>)}
      </ul>
      <StateChip kind="not_applicable" label="Excluded from runway" className="w-fit" />
      <button type="button" className={BTN_GHOST} onClick={onCommitments} data-testid="rwr-commitments-open">Monthly commitments, next four months</button>
    </Card>
  );
}

const items = (list, cur) => (list.length ? list.map((x) => <span key={x.key} className="block">{plain(x.amount_minor, cur)} <span className={`font-sans text-[12px] ${MUTED}`}>· {x.label} · {shortDay(x.due_on)}</span></span>) : <span className={`font-sans ${MUTED}`}>None</span>);

function Commitments({ r, phone, search, onBack }) {
  const { view } = r.shown, c = view.commitments, cur = view.books.currency;
  const others = r.data.entities.filter((e) => e.id !== r.entity.id && e.view.runway.state === 'unresolved');
  return (
    <div className="flex flex-col gap-3" data-testid="rwr-commitments">
      <Card title="Monthly commitments, next four months" meta={<button type="button" className={BTN_GHOST} onClick={onBack} data-testid="rwr-commitments-back">Back to the bridge</button>} testId="rwr-commitments-card">
        {c.state !== 'modelled' ? (
          <p className={`m-0 flex flex-wrap items-center gap-2 text-[12.5px] ${INK}`} data-testid="rwr-commitments-none"><StateChip kind={c.state === 'not_recorded' ? 'not_recorded' : 'partial'} label={c.state === 'not_recorded' ? undefined : 'Unresolved'} />{c.reason}</p>
        ) : (
          <>
            <p className={`m-0 flex flex-wrap items-center gap-2 text-[12.5px] ${MUTED}`}>Recurring burn, one-off commitments and dated collections, starting from {amount(c.opening_minor, cur)} unrestricted cash at {dayText(c.as_of)}. <StateChip kind="provisional" label="Modelled" /></p>
            {phone ? <PhoneCardList label="Monthly commitments" testId="rwr-months" cards={c.months.map((m) => ({ key: m.month, title: monthText(m.month), lines: [
              ['Closing cash', plain(m.closing_minor, cur), { mono: true }], ['Net change', plain(m.net_minor, cur), { mono: true }], ['Recurring burn', plain(m.recurring_minor, cur), { mono: true }], ['One-off commitments', items(m.one_offs, cur), { mono: true, wide: true }], ['Collections due', items(m.collections, cur), { mono: true, wide: true }]] }))} /> : (
              <div className="overflow-x-auto"><table className="w-full border-collapse text-left text-[12.5px]">
                <thead><tr className={LINE}>{['Month', 'Recurring burn', 'One-off commitments', 'Collections due', 'Net change', 'Closing cash'].map((h, i) => <th key={h} scope="col" className={i ? TH : `py-2 pr-2 text-left ${EYEBROW}`}>{h}</th>)}</tr></thead>
                <tbody>{c.months.map((m) => (
                  <tr key={m.month} className={`${LINE} align-top`} data-testid={`rwr-month-${m.month}`}><th scope="row" className={`py-2 pr-2 text-left font-bold ${INK}`}>{monthText(m.month)}</th>
                    <td className={`${NUM} ${INK}`}>{plain(m.recurring_minor, cur)}</td><td className={`${NUM} ${INK}`}>{items(m.one_offs, cur)}</td><td className={`${NUM} ${INK}`}>{items(m.collections, cur)}</td>
                    <td className={`${NUM} ${INK}`}>{plain(m.net_minor, cur)}</td><td className={`${NUM} font-extrabold ${INK}`}>{plain(m.closing_minor, cur)}</td></tr>
                ))}</tbody></table></div>
            )}
          </>
        )}
        {view.assumptions.reserves.map((x) => <p key={x.key} className={`m-0 text-[12.5px] ${MUTED}`}>Reserve set aside: {x.label} {amount(x.amount_minor, cur)}, earmarked inside operating cash. It is not an outflow until spent.</p>)}
        {c.passed?.length ? <p className={`m-0 text-[12.5px] ${MUTED}`} data-testid="rwr-passed">Not counted, because their dates fall in a closed month: {c.passed.map((x) => `${x.label} (${dayText(x.due_on)})`).join(', ')}.</p> : null}
      </Card>
      {others.map((e) => (
        <Card key={e.id} title={`${e.entity_key} · ${e.currency}`} meta={<StateChip kind="partial" label="Unresolved" />} testId="rwr-other-unresolved">
          <p className={`m-0 text-[12.5px] ${INK}`}>{e.view.runway.reason} Nothing is filled in or assumed.</p>
          <Link className={`${LINK} text-[12.5px]`} to={ledgerHref(search)}>Import the statement from your ledger ›</Link>
        </Card>
      ))}
      <Together data={r.data} />
    </div>
  );
}

const Together = ({ data }) => (data.combined ? (
  <Card title="Every currency together" meta={<StateChip kind="partial" label="Unresolved" />} testId="rwr-combined"><p className={`m-0 text-[12.5px] ${INK}`}>{data.combined.reason}</p></Card>
) : null);

function Revisions({ r, phone }) {
  if (!r.revisions.length) return null;
  const packs = (x) => (x.packs.length ? <span className="font-semibold text-emerald-700 dark:text-emerald-300">✓ {x.packs.map((p) => `${p.title}, ${dayText(p.meeting_on)}`).join('; ')}</span> : <span className={MUTED}>{!x.blocked ? 'Available' : x.blocked.code === 'balance_stale' ? 'Off while the balance is stale' : 'Not available'}</span>);
  const open = (x) => <button type="button" className={BTN_GHOST} aria-label={`Open r${x.revision}`} aria-pressed={x.uid === r.revision?.uid} onClick={() => r.set({ entity: r.entity.id, revision: x.uid })} data-testid={`rwr-open-r${x.revision}`}>{x.uid === r.revision?.uid ? 'Showing' : 'Open'}</button>;
  return (
    <Card title="Revisions" meta={r.data.revisions_not_listed ? `${r.data.revisions_not_listed} earlier not listed` : null} testId="rwr-revisions">
      {phone ? <PhoneCardList label="Revisions" testId="rwr-revision-cards" cards={r.revisions.map((x) => ({ key: x.uid, title: `r${x.revision} · ${dayText(x.saved_at)}`, lines: [['What changed', x.changed.join(' · ') || 'Not recorded', { wide: true }], ['Assumptions', shortPrint(x.fingerprint), { mono: true }], ['Board pack', packs(x)]], actions: open(x) }))} /> : (
        <div className="overflow-x-auto"><table className="w-full border-collapse text-left text-[12.5px]">
          <thead><tr className={LINE}>{['Revision', 'Saved', 'What changed', 'Assumptions', 'Board pack', 'Action'].map((h) => <th key={h} scope="col" className={`px-2 py-2 text-left ${EYEBROW}`}>{h}</th>)}</tr></thead>
          <tbody>{r.revisions.map((x) => (
            <tr key={x.uid} className={LINE} data-testid={`rwr-revision-r${x.revision}`}><th scope="row" className={`px-2 py-2 text-left font-bold ${INK}`}>r{x.revision}</th><td className={`px-2 py-2 ${INK}`}>{dayText(x.saved_at)}</td><td className={`px-2 py-2 ${INK}`}>{x.changed.join(' · ') || 'Not recorded'}</td>
              <td className={`px-2 py-2 ${MONO} ${MUTED}`} title={x.fingerprint}>{shortPrint(x.fingerprint)}</td><td className="px-2 py-2">{packs(x)}</td><td className="px-2 py-2">{open(x)}</td></tr>
          ))}</tbody></table></div>
      )}
      <p className={`m-0 text-[12px] ${MUTED}`}>A revision is never overwritten. Earlier board packs keep the revision they used.</p>
    </Card>
  );
}

/** RWR-06: what the next pack's export prints, from the revision that pack uses, whatever is on the page. */
function ExportCard({ r }) {
  const next = r.data.pack?.next;
  const [state, setState] = useState({ status: 'loading' });
  const [error, setError] = useState('');
  const [again, setAgain] = useState(0);
  const chosen = next?.choice?.revision_uid;
  useEffect(() => {
    if (!chosen) return undefined;
    let alive = true;
    setState({ status: 'loading' });
    Promise.resolve().then(() => r.api.pack(r.projectId, next.event_id, next.meeting_on)).then((data) => { if (alive) setState({ status: 'ready', data }); }, (e) => { if (alive) setState({ status: 'failed', message: userFacingRaiseError(e, { fallback: 'The board export could not be read.' }) }); });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chosen, next?.choice?.seq, again]);
  if (!chosen) return null;
  const download = async () => { setError(''); try { await r.api.exportCsv(r.projectId, next.event_id, next.meeting_on); } catch (e) { setError(userFacingRaiseError(e, { fallback: 'The export could not be made. Try again.' })); } };
  return (
    <Card title={`Board export · ${next.title}`} meta={dayText(next.meeting_on)} testId="rwr-export">
      {state.data ? <ExportLines e={state.data.export} /> : state.status === 'failed' ? <p role="alert" className={`m-0 flex flex-wrap items-center gap-2 text-[12.5px] ${INK}`}><StateChip kind="unavailable" />{state.message}<button type="button" className={BTN_GHOST} onClick={() => setAgain((n) => n + 1)}>Retry</button></p> : <p className={`m-0 text-[12.5px] ${MUTED}`}>Reading…</p>}
      <p className={`m-0 text-[12px] ${MUTED}`}>These are the same figures, words and fingerprint the export prints. If they ever differ, the export is withheld with the reason.</p>
      <button type="button" className={`${BTN_GHOST} w-fit`} onClick={download} disabled={!state.data} data-testid="rwr-export-csv">Download the board export · CSV</button>
      {error ? <p role="alert" className="m-0 text-[12.5px] font-semibold text-red-700 dark:text-red-300">{error}</p> : null}
    </Card>
  );
}

export function RunwayForecast({ projectId, search = '', api, statementsApi }) {
  const phone = usePhoneWidth();
  const r = useRunway(projectId, api);
  const [month, setMonth] = useState(null);
  const commitments = r.params.get('view') === 'commitments';
  const choice = r.data?.pack?.next?.choice;
  const period = r.shown?.view.books.periods.find((p) => p.month === month);
  const toCommitments = () => { setMonth(null); r.set({ view: 'commitments' }); };
  return (
    <section className="flex min-w-0 flex-col gap-3" aria-label="Runway forecast" data-testid="rwr-forecast">
      <RunwayHeading r={r} search={search} page="forecast" phone={phone} title="Runway forecast" sub="Runway traced to unrestricted operating cash. Nothing here changes your books." />
      <RunwayGate r={r} search={search}>
        {choice ? <p role="status" className="m-0 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-[12.5px] text-emerald-900 dark:border-emerald-800 dark:bg-emerald-950 dark:text-emerald-100" data-testid="rwr-chosen"><b>✓ r{choice.revision} is the revision for the {r.data.pack.next.title} pack.</b> Nothing in your ledger, imports or recorded cash changed.</p> : null}
        {r.entity ? <EntityBar r={r} phone={phone} /> : null}
        <RevisionGate r={r}>{r.shown ? (commitments ? <Commitments r={r} phone={phone} search={search} onBack={() => r.set({ view: null })} /> : (
          <>
            <Tiles view={r.shown.view} />
            <div className="grid items-start gap-3 lg:grid-cols-[minmax(0,1fr)_300px]">
              <Bridge view={r.shown.view} phone={phone} onSources={(p) => setMonth(p.month)} />
              <NotCash view={r.shown.view} onCommitments={toCommitments} />
            </div>
            <Together data={r.data} />
          </>
        )) : null}</RevisionGate>
        <ExportCard r={r} />
        <Revisions r={r} phone={phone} />
      </RunwayGate>
      {period ? <SourcesSheet r={r} period={period} onClose={() => setMonth(null)} onCommitments={toCommitments} api={statementsApi} /> : null}
    </section>
  );
}
