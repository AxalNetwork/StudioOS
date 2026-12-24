/**
 * D10639 part 2 (#10639): the board export of the revision a pack uses. Pure.
 *
 * It prints the same `viewOf` the page draws, with the revision's number, its
 * date and its whole fingerprint. The store withholds a revision that no longer
 * matches its fingerprint before this file sees it.
 */
import { toMajorString } from '../../../../frontend/src/lib/money.js';
import { csvCell } from '../capTableRegister';
import { providerName } from './bridge';
import type { RunwayView, View } from './forecast';

const signed = (minor: number | null, currency: string) => (minor === null ? null : `${minor < 0 ? '-' : ''}${toMajorString(Math.abs(minor), currency)}`);
const runwayText = (r: RunwayView) => (r.state === 'runway' ? `${r.read!.months} months` : r.state === 'not_applicable' ? 'Not applicable' : 'Unresolved');
export const SCENARIO_NAMES = { base: 'Base', delayed: 'Delayed collection', hire: 'New hire', both: 'Both' } as const;

export type PackExport = { meeting: { title: string; meeting_on: string }; revision: number; saved_at: string; fingerprint: string; view: View };

/** The short form the dialog previews and the chosen page shows, in the export's own words. */
export function exportSummary(p: Pick<PackExport, 'revision' | 'saved_at' | 'fingerprint' | 'view'>) {
  const v = p.view;
  return {
    revision: `r${p.revision}`, saved_on: p.saved_at.slice(0, 10), fingerprint: p.fingerprint, cash_as_of: v.books.as_of,
    runway: runwayText(v.runway), cash_out: v.runway.cash_out_around,
    scenarios: v.comparison.state === 'modelled' ? v.comparison.scenarios.filter((s) => s.recorded && s.key !== 'both').map((s) => SCENARIO_NAMES[s.key]) : [],
  };
}

export function packCsv(p: PackExport): string {
  const v = p.view, cur = v.books.currency, out: string[] = [];
  const w = (...cells: unknown[]) => out.push(cells.map(csvCell).join(','));
  const s = exportSummary(p);
  w('Runway forecast', `${p.meeting.title} (${p.meeting.meeting_on})`);
  w('Revision', s.revision); w('Saved', s.saved_on); w('Assumption fingerprint', s.fingerprint);
  w('Books', `${providerName(v.books.provider)} company ${v.books.entity_key}`); w('Currency', cur); w('Cash as of', s.cash_as_of);
  w('Base runway', s.runway); w('Cash out around', s.cash_out ?? 'Not applicable'); w('Runway rule', v.runway.read?.rule ?? null); w('Dates', v.runway.read?.dates ?? null);
  w(''); w('Cash bridge', ...v.books.periods.map((x) => x.month));
  const line = (label: string, f: (x: View['books']['periods'][number]) => number | null) => w(label, ...v.books.periods.map((x) => signed(f(x), cur) ?? 'Not recorded'));
  line('Opening cash', (x) => x.opening.amount_minor); line('Collections received', (x) => x.collections.amount_minor); line('Outflows paid', (x) => x.outflows.amount_minor);
  line('Closing balance', (x) => x.closing.amount_minor); line('Difference', (x) => x.difference_minor); line('Restricted funds', (x) => x.restricted_minor); line('Unrestricted operating cash', (x) => x.unrestricted_minor);
  w('State', ...v.books.periods.map((x) => (x.state === 'resolved' ? 'Reconciled' : x.state === 'unavailable' ? 'Unavailable' : 'Unresolved')));
  w(''); w('Scenarios compared (Modelled)');
  if (v.comparison.state !== 'modelled') w(v.comparison.state === 'not_recorded' ? 'Not recorded' : 'Unresolved', v.comparison.reason);
  else {
    const shown = v.comparison.scenarios.filter((x) => x.recorded);
    w('Figure', ...shown.map((x) => SCENARIO_NAMES[x.key]));
    shown[0].closing.forEach((c, i) => w(`Closing cash ${c.month}`, ...shown.map((x) => signed(x.closing[i].minor, cur))));
    w('Average net burn, next 3 months', ...shown.map((x) => signed(x.average_burn_minor, cur)));
    w('Runway, default rule', ...shown.map((x) => runwayText(x.runway)));
    w('Runway, forward burn', ...shown.map((x) => runwayText(x.forward)));
    w('Cash out around, forward burn', ...shown.map((x) => x.forward.cash_out_around ?? 'Not applicable'));
  }
  return out.join('\r\n');
}
