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

const SAFE_TERMS = ['amount', 'currency', 'cap', 'discount', 'basis', 'mfn', 'issued_on', 'source'] as const;
const NOTE_TERMS = [...SAFE_TERMS, 'interest', 'maturity'] as const;
export type TermName = typeof NOTE_TERMS[number];
/** The terms an instrument may be recorded as not having. */
const MAY_HAVE_NONE: readonly string[] = ['cap', 'discount', 'mfn', 'interest'];
export const TERM_WORDS: Record<TermName, string> = {
  amount: 'Amount', currency: 'Currency', cap: 'Valuation cap', discount: 'Discount', basis: 'Pre- or post-money', mfn: 'Most favoured nation',
  source: 'Source document', interest: 'Interest', issued_on: 'Issue date', maturity: 'Maturity',
};

export type Instrument = { uid: string; name: string; kind: 'safe' | 'note'; linked: boolean; adjusted: boolean; holder_kind: string | null; values: Record<string, string | null>; terms: readonly TermName[] };
const text = (v: unknown): string | null => (v === null || v === undefined || v === '' ? null : String(v));

/** Every recorded SAFE and note, each term as the cap table holds it now, and whether a recorded conversion has converted it. */
function recorded(record: RecordRead): (Instrument & { converted: boolean })[] {
  const rows = (record.issuances as { rows: any[] }).rows.filter((r) => r.status === 'recorded' && r.related_uid);
  const converted = new Set(rows.filter((r) => r.kind === 'conversion').map((r) => r.related_uid));
  const adjusted = new Set(rows.filter((r) => r.kind !== 'conversion').map((r) => r.related_uid));
  return (record.instruments as { rows: any[] }).rows.map((r) => {
    const t = r.terms ?? {};
    const linked = r.safe_issuance_uid != null;
    return {
      converted: converted.has(r.uid), uid: String(r.uid), name: String(r.holder?.name ?? '').trim(), kind: r.kind === 'note' ? 'note' as const : 'safe' as const, linked, adjusted: adjusted.has(r.uid), holder_kind: r.holder_kind ?? null,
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

/** Those that no recorded conversion has converted. */
export const outstanding = (record: RecordRead): Instrument[] => recorded(record).filter((i) => !i.converted);

const SAID = ['recorded', 'none', 'not_recorded', 'not_verified', 'unreadable'] as const;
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
      if (!SAID.includes(state as Said)) throw invalid('A term is recorded, none, not_recorded, not_verified or unreadable.', 'instruments');
      const has = i.values[term] !== null;
      const word = TERM_WORDS[term as TermName];
      if (state === 'none' && !MAY_HAVE_NONE.includes(term)) throw invalid(`${word} cannot be marked as none.`, 'instruments');
      if (state === 'none' && has) throw new RoundRefusal(409, 'term_on_record', `${word} is recorded on the cap table, so it cannot be marked as none.`, { instrument_uid: i.uid, term });
      // This takes back a "none" said by mistake. A signed StudioOS SAFE with no discount says so itself.
      if (state === 'not_recorded' && (has || (i.linked && term === 'discount'))) throw new RoundRefusal(409, 'term_on_record', `${word} is known from the record, so it cannot be marked as not recorded.`, { instrument_uid: i.uid, term });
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

export type MissingState = TermState | 'changed_since' | 'not_in_revision' | 'other_currency' | 'adjusted' | 'applies' | 'not_converted' | 'after_close';
export type Missing = { instrument_uid: string | null; name: string | null; term: string; state: MissingState; sentence: string };
const SENTENCE: Record<MissingState, string> = {
  recorded: '', not_recorded: 'is not recorded', not_verified: 'is not verified', unreadable: 'could not be read from its source',
  changed_since: 'has changed on the cap table since this revision. Save a new revision', not_in_revision: 'was recorded after this revision. Save a new revision',
  other_currency: 'is in another currency than the cap table', adjusted: 'was cancelled or corrected on the cap table', applies: 'lets it take a later instrument’s better terms, which the calculation does not apply',
  not_converted: 'does not convert in this scenario, so what it will take is not in the round', after_close: 'is after this round’s close date, so it cannot convert in it',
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

/** Whether `later`'s terms are ones an MFN holder could want over their own. A post-money cap is worth more than the same pre-money one. */
function betterTerms(later: Instrument, own: Instrument): boolean {
  const n = (i: Instrument, term: TermName) => Number(i.values[term] ?? 0);
  const cap = n(later, 'cap') > 0 && (!n(own, 'cap') || n(later, 'cap') < n(own, 'cap') || (later.values.basis === 'post_money' && own.values.basis === 'pre_money'));
  return cap || n(later, 'discount') > n(own, 'discount') || (later.kind === 'note' && n(later, 'interest') > n(own, 'interest'));
}

/**
 * What stops the figure because of a most favoured nation term. The engine reports MFN against SAFE caps and applies
 * none of it, so an instrument whose MFN is live or not known may stand beside a later instrument only when that one
 * offers nothing better, whatever their order. Which one is later needs both issue dates; without them better terms
 * count as later. Two of one day have no order either, so better terms there count as later too.
 *
 * A later instrument that has already converted still counts: its holder's terms were given. A revision holds no term
 * states for it, so its terms and date are the cap table's own. One whose terms are too incomplete to compare, or in
 * another currency, is not known to be worse.
 */
export function mfnMissing(record: RecordRead, rows: TermRow[]): Missing[] {
  const by = at(rows), all = recorded(record);
  const row = (i: Instrument, term: TermName) => by.get(`${i.uid} ${term}`);
  const dateState = (i: Instrument & { converted: boolean }): MissingState => (i.converted ? (i.values.issued_on ? 'recorded' : 'not_recorded') : stateNow(i, 'issued_on', row(i, 'issued_on')));
  const date = (i: Instrument & { converted: boolean }) => (dateState(i) === 'recorded' ? i.values.issued_on : null);
  // An outstanding instrument's own gaps stop the figure by themselves; a converted one's can only be seen here.
  const unknown = (i: Instrument & { converted: boolean }, own: Instrument) => i.converted && ((i.values.cap === null && i.values.discount === null)
    || i.values.currency !== own.values.currency
    || (i.values.cap !== null && i.values.basis === null && own.values.basis !== 'post_money')
    || (i.kind === 'note' && i.values.interest === null));
  const out = new Map<string, Missing>();
  const add = (m: Missing) => out.set(`${m.instrument_uid} ${m.term}`, m);
  for (const own of all.filter((i) => !i.converted)) {
    const state = stateNow(own, 'mfn', row(own, 'mfn'));
    if (state === 'recorded' && own.values.mfn !== 'yes') continue;
    for (const other of all) {
      if (other === own || !(betterTerms(other, own) || unknown(other, own))) continue;
      const undated = [own, other].filter((i) => !date(i));
      if (!undated.length && date(other)! < date(own)!) continue;
      for (const i of undated) add(missing(i, 'issued_on', TERM_WORDS.issued_on, dateState(i)));
      add(missing(own, 'mfn', TERM_WORDS.mfn, state === 'recorded' ? 'applies' : state));
    }
  }
  return [...out.values()];
}
