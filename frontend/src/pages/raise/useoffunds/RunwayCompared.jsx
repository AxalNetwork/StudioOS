import { usePhoneWidth } from '../../../ui/phone/usePhoneWidth';
import { PhoneCardList } from '../../../ui/phone/PhoneCardList';
import { StateChip } from '../../../ui/Honesty.jsx';
import { Card, EYEBROW, MONO, MUTED } from './UseOfFundsParts';
import { BOX, EntityBar, RevisionGate, RunwayGate, RunwayHeading, useRunway } from './RunwayBridgeParts.jsx';
import { amount, dayText, difference, entityLabel, monthText, monthsDifference, plain, runwayWords } from './runwayBridgeModel.js';

/**
 * D10639 part 2 (#10639): Scenarios compared against one revision (RWR-04,
 * RWR-P4): base, delayed collection, new hire and both, each figure with its
 * difference from base. Every figure is the Worker's and Modelled. The plan
 * scenarios' own comparison (UF10, UF11) keeps its place below.
 */
const INK = 'text-axal-ink dark:text-gray-100';
const NAMES = { base: 'Base', delayed: 'Delayed collection', hire: 'New hire', both: 'Both' };

/** The rows of the difference table: a label and, per scenario, the figure and its difference. */
export function comparedRows(c, cur) {
  const run = (v) => { const w = runwayWords(v); return w.value || w.chip[1]; };
  const by = (figure, diff) => c.scenarios.map((s) => ({ key: s.key, recorded: s.recorded, figure: figure(s), diff: s.key === 'base' ? null : diff(s) }));
  return [
    ...c.scenarios[0].closing.map((m, i) => ({ key: `closing-${m.month}`, label: `Closing cash · ${monthText(m.month)}`, cells: by((s) => plain(s.closing[i].minor, cur), (s) => difference(s.closing[i].diff_minor, cur)) })),
    { key: 'burn', label: 'Net burn · average of these three months', cells: by((s) => plain(s.average_burn_minor, cur), (s) => difference(s.average_burn_diff_minor, cur)) },
    { key: 'runway', label: 'Runway · default rule · latest closed month', strong: true, cells: by((s) => run(s.runway), () => '= no change') },
    { key: 'forward', label: 'Runway · forward burn', cells: by((s) => run(s.forward), (s) => monthsDifference(s.forward_diff_months)) },
    { key: 'out', label: 'Cash out around · forward burn', cells: by((s) => s.forward.cash_out_around || 'Not applicable', () => null) },
  ];
}

function Inputs({ view, currency }) {
  const { assumptions: a, scenarios: s } = view;
  const none = <span className="flex flex-wrap items-center gap-2"><StateChip kind="not_recorded" /></span>;
  return (
    <div className="grid gap-3 md:grid-cols-3">
      <section className={BOX} data-testid="rwr-input-base"><h3 className={`m-0 text-[14px] font-extrabold ${INK}`}>Base</h3><p className={`m-0 text-[12.5px] ${MUTED}`}>Monthly commitments as recorded. Recurring burn {amount(a.recurring_burn_minor, currency)} a month and {a.collections.length} dated collection{a.collections.length === 1 ? '' : 's'}.</p></section>
      <section className={BOX} data-testid="rwr-input-delayed"><h3 className={`m-0 text-[14px] font-extrabold ${INK}`}>Delayed collection</h3>{s.delays.length ? s.delays.map((d) => { const c = a.collections.find((x) => x.key === d.collection_key); return <p key={d.collection_key} className={`m-0 text-[12.5px] ${MUTED}`}>{c.label} pays {d.days} days late: {amount(c.amount_minor, currency)} due {dayText(c.due_on)} arrives {dayText(view.arrivals[c.key])}.</p>; }) : none}</section>
      <section className={BOX} data-testid="rwr-input-hire"><h3 className={`m-0 text-[14px] font-extrabold ${INK}`}>New hire</h3>{s.hires.length ? s.hires.map((h) => <p key={h.key} className={`m-0 text-[12.5px] ${MUTED}`}>{h.role} from {monthText(h.start_month)}: +{amount(h.monthly_minor, currency)} a month, all costs included.</p>) : none}</section>
    </div>
  );
}

export function RunwayCompared({ projectId, search = '', api }) {
  const phone = usePhoneWidth();
  const r = useRunway(projectId, api);
  const view = r.shown?.view, c = view?.comparison, cur = view?.books.currency, last = view?.books.periods.at(-1);
  const rows = c?.state === 'modelled' ? comparedRows(c, cur) : null;
  const shown = (cell) => (cell.recorded ? <>{cell.figure}{cell.diff ? <span className={`block text-[12px] font-normal ${MUTED}`}>{cell.diff}</span> : null}</> : <StateChip kind="not_recorded" />);
  return (
    <section className="flex min-w-0 flex-col gap-3" aria-label="Runway scenarios compared" data-testid="rwr-compared">
      <RunwayHeading r={r} search={search} page="compare" phone={phone} title="Runway scenarios compared" sub={view && last.unrestricted_minor !== null ? `${r.revision ? `Revision r${r.revision.revision}` : 'Imports as they are now'} · ${entityLabel(r.entity)} · from ${amount(last.unrestricted_minor, cur)} unrestricted cash at ${dayText(last.as_of)}` : 'Base, delayed collection and new hire against one revision.'} />
      <RunwayGate r={r} search={search}>
        {r.entity ? <EntityBar r={r} phone={phone} /> : null}
        <RevisionGate r={r}>{view && !rows ? (
          <section className={BOX} data-testid="rwr-compared-none"><StateChip kind={c.state === 'not_recorded' ? 'not_recorded' : 'partial'} label={c.state === 'not_recorded' ? undefined : 'Unresolved'} className="w-fit" /><p className={`m-0 text-[12.5px] ${INK}`}>{c.reason}</p></section>
        ) : view ? (
          <>
            <Inputs view={view} currency={cur} />
            <Card title="Difference from base" meta={<StateChip kind="provisional" label="Modelled" />} testId="rwr-difference-table">
              <p className={`m-0 text-[12.5px] ${MUTED}`}>Figure, then its difference from base; a minus means less cash or fewer months. The default rule reads a closed month, so a planned change cannot move it.</p>
              {phone ? <PhoneCardList label="Scenarios" testId="rwr-scenario-cards" cards={c.scenarios.map((s, i) => ({ key: s.key, title: NAMES[s.key], lines: rows.map((row) => [row.label, shown(row.cells[i]), { mono: true }]) }))} /> : (
                <div className="overflow-x-auto"><table className="w-full border-collapse text-left text-[12.5px]">
                  <thead><tr className="border-b border-axal-hairline dark:border-gray-800"><th scope="col" className={`px-2 py-2 text-left ${EYEBROW}`}>Figure · {cur}</th>{c.scenarios.map((s) => <th key={s.key} scope="col" className={`whitespace-nowrap px-2 py-2 text-right ${EYEBROW}`}>{NAMES[s.key]}</th>)}</tr></thead>
                  <tbody>{rows.map((row) => (
                    <tr key={row.key} className={`border-b border-axal-hairline align-top last:border-0 dark:border-gray-800 ${row.strong ? 'bg-violet-50 dark:bg-violet-950/50' : ''}`} data-testid={`rwr-compare-${row.key}`}><th scope="row" className={`px-2 py-2 text-left font-bold ${INK}`}>{row.label}</th>
                      {row.cells.map((cell) => <td key={cell.key} className={`px-2 py-2 text-right ${MONO} ${INK} ${row.strong ? 'font-extrabold' : ''}`}>{shown(cell)}</td>)}</tr>
                  ))}</tbody></table></div>
              )}
              <p className={`m-0 text-[12.5px] ${MUTED}`}>A delay moves cash between months. A hire adds its cost to each month from its start. Each applies once, so their order cannot change a figure.</p>
            </Card>
          </>
        ) : null}</RevisionGate>
      </RunwayGate>
    </section>
  );
}
