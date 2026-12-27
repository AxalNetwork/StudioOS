/**
 * D10628 (#10628) — the cap table's export: one authorized selection of the
 * issuance record, and the CSV and description built from it. The route
 * (`routes/captable.ts`) gates the venture first and says which scope the
 * reader holds (`capTableExportScope`).
 *
 * TWO SCOPES. `full` is every holder. `investor` is the level a founder grants
 * an advisor on the Access tab (D1019): founders and investors with shares,
 * by the same rule the shared view uses (`namedAtInvestorLevel`). Every other
 * holder is withheld and counted.
 *
 * WHAT A TOTAL GIVES AWAY. Total less the rows shown is what the withheld
 * holders hold, and for one withheld holder that is their holding. So the
 * `investor` file has no whole-table figure: its total covers the holders
 * listed, and Options, Ownership %, Fully diluted shares and each class's
 * Issued are left out, with the reason. The count of withheld holders stays,
 * because the reader must know the list is not whole.
 *
 * ZERO AND UNKNOWN. A missing figure is an empty cell, never 0.
 */
import type { Env } from '../types';
import { readRecord } from './capTableRecord';
import { namedAtInvestorLevel } from './capTableAccessRecord';
import { csvSafe, stamp } from './csv';
import { num, registerFromRecord, sourceWord, withOwnership, type HolderRow, type SecurityRow } from './capTableRegister';
import { CSV_MEDIA_TYPE, REIMPORT_SENTENCE, cellCounts, type ColumnFact, type ExportPackage, type Fact, type Omission } from './dataExport';

export type CapTableExportScope = 'full' | 'investor';
type Owned = HolderRow & { ownership_pct: number | null };
type Column<T> = { name: string; meaning: string; unit: string; value: (row: T) => unknown; speaksFor?: (row: T) => boolean };

const pct4 = (p: number | null) => (p == null ? null : p.toFixed(4));
const whole = (n: number) => n.toLocaleString('en-US', { maximumFractionDigits: 6 });

const HOLDER_COLUMNS = (scope: CapTableExportScope, withEmail: boolean): Array<Column<Owned>> => [
  { name: 'Holder', meaning: 'Name as recorded. Two holders with the same name keep two rows.', unit: 'text', value: (h) => h.name },
  ...(withEmail ? [{ name: 'Email', meaning: 'The issuance record keeps no email, so this column is empty.', unit: 'text', value: (h: Owned) => h.email }] : []),
  { name: 'Security type', meaning: 'The issuance record keeps the class, not a type per holder, so this column is empty.', unit: 'text', value: (h) => h.security_type },
  { name: 'Shares', meaning: 'Shares held, options not included.', unit: 'whole shares', value: (h) => h.shares },
  ...(scope === 'full' ? [
    { name: 'Options', meaning: 'Options granted and not exercised or cancelled.', unit: 'whole options', value: (h: Owned) => num(h.options) },
    { name: 'Ownership % (fully diluted)', meaning: 'Shares and options as a share of fully diluted shares, which count the whole option pool. Empty when that figure is not known.', unit: 'percent, 4 decimals', value: (h: Owned) => pct4(h.ownership_pct) },
  ] : []),
  { name: 'Source', meaning: 'Where the row came from.', unit: 'text', value: (h) => sourceWord(h.source) },
  { name: 'Holder ID', meaning: 'Stable id on this cap table, which tells two holders with the same name apart. Empty when the holder is recorded by name only.', unit: 'id', value: (h) => h.id },
];

const SECURITY_COLUMNS = (scope: CapTableExportScope): Array<Column<SecurityRow>> => [
  { name: 'Security', meaning: 'The class\'s name, which no other class on this cap table has.', unit: 'text', value: (s) => s.name },
  { name: 'Class', meaning: 'Common, preferred or option pool.', unit: 'text', value: (s) => s.share_class },
  { name: 'Authorized', meaning: 'Shares the class may issue.', unit: 'whole shares', value: (s) => num(s.shares_authorized) },
  ...(scope === 'full' ? [{
    name: 'Issued', meaning: 'Shares issued in the class. Empty for an option pool, whose options are counted per holder.', unit: 'whole shares',
    value: (s: SecurityRow) => num(s.shares_issued), speaksFor: (s: SecurityRow) => s.share_class !== 'option_pool',
  }] : []),
  { name: 'Source', meaning: 'Where the row came from.', unit: 'text', value: (s) => sourceWord(s.source) },
];

const facts = <T>(section: string, columns: Array<Column<T>>, rows: T[]): ColumnFact[] => columns.map((c) => ({
  section, name: c.name, meaning: c.meaning, unit: c.unit,
  ...cellCounts(rows.filter((r) => c.speaksFor?.(r) ?? true).map(c.value)),
}));

/**
 * The selection, its CSV and its description. Throws `RecordError` (409) when
 * the record does not add up, and whatever a failed read throws: a file is
 * never built over a partial read.
 */
export async function capTableExport(
  env: Env, venture: { id: number; name: string | null }, reader: { scope: CapTableExportScope; withEmail: boolean }, now: Date = new Date(),
): Promise<ExportPackage & { asOf: string; holders: number; securities: number; withheld: number }> {
  const { scope } = reader;
  const withEmail = reader.withEmail && scope === 'full';
  const asOf = stamp(now);
  const record = await readRecord(env, venture.id, { closeUids: false });
  const register = registerFromRecord(record);
  const kinds = ((record.by_holder as { rows?: Array<{ kind: string | null }> }).rows || []).map((h) => h.kind);
  const visible = register.holders.filter((h, i) => scope === 'full' || (namedAtInvestorLevel(kinds[i]) && num(h.shares) !== 0));
  const withheld = register.holders.length - visible.length;
  const owned = withOwnership(visible, register.fully_diluted);
  const holders: Owned[] = owned.holders;
  const securities = register.securities;
  const holderColumns = HOLDER_COLUMNS(scope, withEmail);
  const securityColumns = SECURITY_COLUMNS(scope);

  const out: string[] = [];
  const w = (...cells: unknown[]) => out.push(cells.map(csvSafe).join(','));
  const totalLabel = scope === 'full' ? 'Total shares' : 'Total shares (holders listed)';
  w('Cap table, as recorded', `As of ${asOf}`);
  w('');
  w('Holders');
  w(...holderColumns.map((c) => c.name));
  for (const h of holders) w(...holderColumns.map((c) => c.value(h)));
  w(totalLabel, ...(withEmail ? [''] : []), '', owned.total_shares);
  w('');
  if (scope === 'full') w('Fully diluted shares', register.fully_diluted, register.fully_diluted_reason);
  w('Securities');
  w(...securityColumns.map((c) => c.name));
  for (const s of securities) w(...securityColumns.map((c) => c.value(s)));

  const known = (n: number | null | undefined, reason?: string | null) => (n == null ? `Not recorded.${reason ? ` ${reason}` : ''}` : whole(n));
  const totals: Fact[] = [{ label: totalLabel, value: known(owned.total_shares) }];
  if (scope === 'full') totals.push({ label: 'Fully diluted shares', value: known(register.fully_diluted, register.fully_diluted_reason) });

  const issued = record.issuances.rows.filter((r) => r.status === 'recorded' && r.shares != null && r.class_uid != null);
  const days = issued.map((r) => r.issued_on).filter((d): d is string => !!d).sort();
  // The latest issuance may be a withheld holder's, so only the full scope is told its date.
  const dates: Fact[] = scope === 'full' ? [
    { label: 'Latest issuance date', value: days.length ? days[days.length - 1] : 'Not recorded' },
    { label: 'Issuances with no date', value: String(issued.length - days.length) },
  ] : [];

  const omissions: Omission[] = [];
  if (withheld > 0) omissions.push({ kind: 'withheld', title: `${withheld} ${withheld === 1 ? 'holder' : 'holders'} withheld`, text: 'Counted, never named, and not in the total.' });
  if (scope === 'investor') {
    omissions.push({ kind: 'withheld', title: 'Whole-table figures withheld', text: 'Options, Ownership %, Fully diluted shares and each class\'s Issued are left out, because they would show what the holders you cannot see hold.' });
  }
  if (!withEmail) omissions.push({ kind: 'withheld', title: 'Email column withheld', text: 'You can view but not edit, so there is no column for holders\' emails.' });
  omissions.push(
    { kind: 'absent', title: 'Added up per holder', text: 'One row per holder. Which class each issuance was, its date and price, and any vesting are in the record and not in this file.' },
    { kind: 'absent', title: 'Not in this file', text: 'SAFEs and notes, saved scenarios (their own export), documents and history.' },
    { kind: 'changed', title: 'Changed on the way out', text: 'Text that starts with = + - @ (not a plain number) gets a leading apostrophe, so a spreadsheet never runs it.' },
  );

  return {
    kind: 'cap_table', csv: out.join('\r\n') + '\r\n', asOf, holders: holders.length, securities: securities.length, withheld,
    description: {
      title: 'Cap table',
      selection: `Holders and securities of ${venture.name || 'this venture'} that you can see`,
      as_of: `${asOf} (UTC), the day the record was read`,
      file: { name: `cap-table-${venture.id}-${asOf}.csv`, format: 'CSV', encoding: 'UTF-8', media_type: CSV_MEDIA_TYPE },
      counts: [{ label: 'Holders', value: String(holders.length) }, { label: 'Securities', value: String(securities.length) }],
      withheld: { count: withheld, what: 'holders' },
      totals,
      currency: 'None. This file counts shares and holds no money.',
      dates,
      columns: [...facts('Holders', holderColumns, holders), ...facts('Securities', securityColumns, securities)],
      layout: `The file opens with an As of line and lists the holders, then a ${totalLabel} row${scope === 'full' ? ' and a Fully diluted shares row' : ''}, then each security.`,
      omissions,
      destinations: [
        { fit: 'yes', text: 'Spreadsheet apps. The file has no byte order mark, so in Excel choose UTF-8 when you import it if accents look wrong.' },
        { fit: 'map', text: 'Another cap table tool: map the columns yourself.' },
      ],
      formats: [{ name: 'CSV', offered: true, reason: null }],
      reimport: `${REIMPORT_SENTENCE} It is a copy for reading, not a backup.`,
      empty: holders.length === 0 && securities.length === 0,
    },
  };
}
