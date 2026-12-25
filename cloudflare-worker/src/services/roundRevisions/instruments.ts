/**
 * D10647 part 2 (#10647): the state of each outstanding instrument's terms, and whether they are complete enough for
 * a dilution figure. Pure.
 *
 * The cap table (D1017) stores a missing term as NULL, "Not recorded". The conversion engine reads the same NULL as
 * "there is no such term", so a SAFE with a discount and no recorded cap converts on the discount alone and gives a
 * figure nobody agreed. Here every term that sets the conversion must be recorded, or recorded as `none`, before the
 * engine is asked.
 */
import type { readRecord } from '../capTableRecord';
import { RoundRefusal, invalid } from './refusal';

export type RecordRead = Awaited<ReturnType<typeof readRecord>>;
export type TermState = 'recorded' | 'not_recorded' | 'not_verified' | 'unreadable';
export type TermRow = { instrument_uid: string; term: string; state: TermState; none: number; value: string | null };

const SAFE_TERMS = ['amount', 'currency', 'cap', 'discount', 'basis', 'mfn', 'source'] as const;
const NOTE_TERMS = [...SAFE_TERMS, 'interest', 'issued_on', 'maturity'] as const;
export type TermName = typeof NOTE_TERMS[number];
/** The terms an instrument may be recorded as not having. */
const MAY_HAVE_NONE: readonly string[] = ['cap', 'discount', 'mfn', 'interest'];
export const TERM_WORDS: Record<TermName, string> = {
  amount: 'Amount', currency: 'Currency', cap: 'Valuation cap', discount: 'Discount', basis: 'Pre- or post-money', mfn: 'Most favoured nation',
  source: 'Source document', interest: 'Interest', issued_on: 'Issue date', maturity: 'Maturity',
};

export type Instrument = { uid: string; name: string; kind: 'safe' | 'note'; linked: boolean; adjusted: boolean; values: Record<string, string | null>; terms: readonly TermName[] };
const text = (v: unknown): string | null => (v === null || v === undefined || v === '' ? null : String(v));

/** The recorded SAFEs and notes no recorded conversion has converted, each term as the cap table holds it now. */
export function outstanding(record: RecordRead): Instrument[] {
  const rows = (record.issuances as { rows: any[] }).rows.filter((r) => r.status === 'recorded' && r.related_uid);
  const converted = new Set(rows.filter((r) => r.kind === 'conversion').map((r) => r.related_uid));
  const adjusted = new Set(rows.filter((r) => r.kind !== 'conversion').map((r) => r.related_uid));
  return (record.instruments as { rows: any[] }).rows.filter((r) => !converted.has(r.uid)).map((r) => {
    const t = r.terms ?? {};
    const linked = r.safe_issuance_uid != null;
    return {
      uid: String(r.uid), name: String(r.holder?.name ?? '').trim(), kind: r.kind === 'note' ? 'note' as const : 'safe' as const, linked, adjusted: adjusted.has(r.uid),
      terms: r.kind === 'note' ? NOTE_TERMS : SAFE_TERMS,
      values: {
        // The cap table's own rule: a typed row with no currency predates the venture's currency and is USD.
        amount: text(r.amount_cents), currency: text(r.currency ?? (linked ? null : 'USD')), cap: text(t.cap_cents), discount: text(t.discount_bps), basis: text(t.basis),
        mfn: t.mfn == null ? null : t.mfn ? 'yes' : 'no', source: text(r.document_ref ?? r.safe_issuance_uid),
        interest: text(t.interest_bps), issued_on: text(r.issued_on), maturity: text(t.maturity_on),
      },
    };
  });
}

const SAID = ['recorded', 'none', 'not_verified', 'unreadable'] as const;
type Said = typeof SAID[number];

/** `[{ instrument_uid, terms: { cap: 'none', mfn: 'not_verified' } }]` → what the founder says of each term. */
function readSaid(v: unknown, list: Instrument[]): Map<string, Said> {
  const out = new Map<string, Said>();
  if (v === undefined || v === null) return out;
  if (!Array.isArray(v) || v.length > 200) throw invalid('instruments is a list of instruments and their terms.', 'instruments');
  for (const x of v) {
    const i = list.find((o) => o.uid === (x as any)?.instrument_uid);
    if (!i) throw new RoundRefusal(400, 'unknown_instrument', 'One of those instruments is not outstanding on this venture’s cap table.', { field: 'instruments' });
    const said = (x as any).terms;
    if (!said || typeof said !== 'object' || Array.isArray(said)) throw invalid('Say what is known of each term.', 'instruments');
    for (const [term, state] of Object.entries(said)) {
      if (!(i.terms as readonly string[]).includes(term)) throw invalid('That instrument has no such term.', 'instruments');
      if (!SAID.includes(state as Said)) throw invalid('A term is recorded, none, not_verified or unreadable.', 'instruments');
      const has = i.values[term] !== null;
      const word = TERM_WORDS[term as TermName];
      if (state === 'none' && !MAY_HAVE_NONE.includes(term)) throw invalid(`${word} cannot be marked as none.`, 'instruments');
      if (state === 'none' && has) throw new RoundRefusal(409, 'term_on_record', `${word} is recorded on the cap table, so it cannot be marked as none.`, { instrument_uid: i.uid, term });
      if ((state === 'recorded' || state === 'not_verified') && !has) throw new RoundRefusal(409, 'term_not_on_record', `${word} is not recorded on the cap table yet. Record it there first.`, { instrument_uid: i.uid, term });
      out.set(`${i.uid} ${term}`, state as Said);
    }
  }
  return out;
}

const at = (rows: TermRow[]) => new Map(rows.map((r) => [`${r.instrument_uid} ${r.term}`, r]));

/**
 * The term states a new revision stores: the cap table as it is now, what the founder says of it in this request, and
 * what they said on the revision before for a value that has not changed since.
 */
export function snapshot(record: RecordRead, said: unknown, before: TermRow[]): TermRow[] {
  const list = outstanding(record);
  const now = readSaid(said, list), prior = at(before);
  return list.flatMap((i) => i.terms.map((term): TermRow => {
    const value = i.values[term], key = `${i.uid} ${term}`, was = prior.get(key);
    const row = (state: TermState, none = 0): TermRow => ({ instrument_uid: i.uid, term, state, none, value: none ? null : value });
    const plain = () => (value !== null ? row('recorded') : i.linked && term === 'discount' ? row('recorded', 1) : row('not_recorded'));
    const s = now.get(key);
    if (s) return s === 'none' ? row('recorded', 1) : row(s);
    if (was && was.value === value && (was.none || was.state === 'not_verified' || was.state === 'unreadable')) return row(was.state, was.none);
    return plain();
  }));
}

export type MissingState = TermState | 'changed_since' | 'not_in_revision' | 'other_currency' | 'adjusted' | 'applies';
export type Missing = { instrument_uid: string | null; name: string | null; term: string; state: MissingState; sentence: string };
const SENTENCE: Record<MissingState, string> = {
  recorded: '', not_recorded: 'is not recorded', not_verified: 'is not verified', unreadable: 'could not be read from its source',
  changed_since: 'has changed on the cap table since this revision. Save a new revision', not_in_revision: 'was recorded after this revision. Save a new revision',
  other_currency: 'is in another currency than the cap table', adjusted: 'was cancelled or corrected on the cap table', applies: 'lets it take a later SAFE’s better cap, which the calculation does not apply',
};
export const missing = (i: Pick<Instrument, 'uid' | 'name'> | null, term: string, word: string, state: MissingState): Missing => ({
  instrument_uid: i?.uid ?? null, name: i?.name ?? null, term, state, sentence: `${word} ${SENTENCE[state]}.`,
});

/** A term's state on a revision against the cap table now. */
export function stateNow(i: Instrument, term: TermName, row: TermRow | undefined): MissingState {
  if (!row) return 'not_in_revision';
  if (row.value !== i.values[term]) return 'changed_since';
  return row.state;
}

/** Each outstanding instrument with its terms as the revision holds them, for the page. */
export function instrumentsView(list: Instrument[], rows: TermRow[]) {
  const by = at(rows);
  return list.map((i) => {
    const terms = i.terms.map((term) => {
      const row = by.get(`${i.uid} ${term}`);
      return { term, label: TERM_WORDS[term], state: stateNow(i, term, row), none: row?.none === 1, value: row?.value ?? null };
    });
    return { instrument_uid: i.uid, name: i.name, kind: i.kind, terms, blocking: blocking(i, by) };
  });
}

/** The terms that stop this one instrument from converting to an exact number of shares. */
function blocking(i: Instrument, by: Map<string, TermRow>): Missing[] {
  const need: TermName[] = ['amount', 'currency', 'cap', 'discount', 'basis'];
  const v = i.values;
  if (i.kind === 'note') {
    need.push('interest');
    if (Number(v.interest) > 0) need.push('issued_on');
  }
  const out = need.map((term) => missing(i, term, TERM_WORDS[term], stateNow(i, term, by.get(`${i.uid} ${term}`)))).filter((m) => m.state !== 'recorded');
  if (!out.length && !(Number(v.cap) > 0) && !(Number(v.discount) > 0)) out.push(missing(i, 'cap', 'A cap or a discount', 'not_recorded'));
  if (i.adjusted) out.push(missing(i, 'instrument', 'This instrument', 'adjusted'));
  return out;
}

export function missingTerms(record: RecordRead, rows: TermRow[]): Missing[] {
  const by = at(rows);
  return outstanding(record).flatMap((i) => {
    const out = blocking(i, by);
    if (!out.length && i.values.currency !== record.currency.code) out.push(missing(i, 'currency', TERM_WORDS.currency, 'other_currency'));
    return out;
  });
}
