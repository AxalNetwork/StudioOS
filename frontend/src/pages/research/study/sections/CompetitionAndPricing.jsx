/**
 * D7734 · RST-23/24 (canvas D7703-p3): Competition and pricing. Alternatives by kind, field by field; prices only on
 * the lines the Worker draws (D7724); a hint from a saved analysis only as a proposal (D7723); Would pay records and
 * service-engagement readings in their own blocks. Every figure, grouping and reason is the Worker's: nothing here is
 * converted, annualised, averaged, totalled or paired by amount.
 */
import React, { useCallback, useEffect, useState } from 'react';
import { researchStudyAlternativesApi } from '../../../../lib/api/researchStudyAlternatives.js';
import { researchStudyRefsApi } from '../../../../lib/api/researchStudyRefs.js';
import { competitorPricesApi } from '../../../../lib/api/competitorPrices.js';
import { codeAmount, exponentOf, majorToMinor } from '../../../../lib/money.js';
import { DataState, StateChip } from '../../../../ui/Honesty.jsx';
import { CARD, DD, DT, H2, INPUT, MUTED, PRIMARY, SECONDARY, TEXT_BTN } from '../StudyParts.jsx';
import { ventureCase } from '../studyModel.js';

// ---- words ---------------------------------------------------------------------------------------------------------

export const KINDS = [
  ['direct_competitor', 'Direct competitor'], ['adjacent_product', 'Adjacent product'],
  ['in_house', 'In-house solution'], ['status_quo', 'Status quo'],
];
/** Kinds that may name a competitor (D7724: an in-house solution or the status quo names no company). */
const COMPANY_KINDS = new Set(['direct_competitor', 'adjacent_product']);
export const FIELDS = [
  ['target_customer', 'Target customer'], ['distribution', 'Distribution'], ['buying_process', 'Buying process'],
  ['implementation_cost', 'Implementation cost'], ['switching_cost', 'Switching cost'], ['reason_to_switch', 'Reason to switch'],
  ['differentiation_claim', 'Differentiation claim'],
];
const LINK_FIELDS = [...FIELDS, ['price', 'Price'], ['revenue', 'Revenue'], ['market_share', 'Market share'], ['willingness_to_pay', 'Would pay']];
const PRICE_KIND = 'price_observation';
const WTP_KINDS = new Set(['validate_demand_signal', 'validate_payment']);

const CHARGE = { subscription: 'Subscription', usage: 'Usage', implementation_fee: 'Implementation fee', quote: 'Quote' };
const UNIT = { per_seat: 'per seat', per_account: 'per account', per_use: 'per use', flat: 'flat' };
const PERIOD = { monthly: 'monthly', quarterly: 'quarterly', annual: 'annual', one_time: 'one-time', per_use: 'per use', not_stated: 'billing period not stated' };
const TERM = { no_commitment: 'no commitment', monthly: 'monthly term', annual: 'annual term', multi_year: 'multi-year term', not_stated: 'contract term not stated' };
const REGION = { global: 'Global', north_america: 'North America', latin_america: 'Latin America', europe: 'Europe',
  united_kingdom: 'United Kingdom', middle_east_africa: 'Middle East and Africa', asia_pacific: 'Asia Pacific' };
const SOURCE = { official_page: 'Official page', filing: 'Filing', permitted_quotation: 'Permitted quotation', interview: 'Interview' };
const TERM_NAME = { charge_type: 'charge type', pricing_unit: 'unit', unit_quantity: 'unit quantity', unit_label: 'unit label',
  billing_period: 'billing period', contract_term: 'contract term', currency: 'currency' };
const WTP_KIND = { would_pay: 'Would pay', loi: 'Letter of intent', pre_sale: 'Pre-sale', need_to_have: 'Need to have', waitlist: 'Waitlist' };
const EVIDENCE_STATE = { reference_removed: 'Reference removed', gone: 'No longer at its source', unreadable: 'Unavailable',
  not_available: 'Not available', refused: 'Withheld' };

const listWords = (items) => items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
const says = (map, v) => (v == null ? null : map[v] ?? String(v));

/**
 * A stated amount with its currency code, as the source states it: "EUR 49", "EUR 0", "USD 0.0004". An amount with
 * more decimals than the currency's own is shown digit for digit, never rounded. Null when no amount is recorded.
 */
export function statedAmount(amount, currency) {
  if (amount == null || amount === '') return null;
  const text = String(amount);
  const decimals = text.includes('.') ? text.split('.')[1].length : 0;
  const exp = exponentOf(currency);
  if (exp != null && decimals <= exp) {
    const shown = codeAmount(majorToMinor(text, currency), currency);
    if (shown) return shown;
  }
  return `${currency} ${text}`;
}

/** The terms of a price line in words, in the order the Worker matches them. */
export function termsWords(t) {
  const unit = t.charge_type === 'usage' && t.unit_quantity
    ? `per ${t.unit_quantity} ${t.unit_label ?? ''}`.trim() : says(UNIT, t.pricing_unit);
  return [says(CHARGE, t.charge_type), unit, says(PERIOD, t.billing_period), says(TERM, t.contract_term), t.currency]
    .filter(Boolean).join(' · ');
}

/** The Worker's reason a price stands alone, in words. An unknown reason is shown as the Worker gave it. */
export function reasonWords(n) {
  const terms = (n.differs_on ?? []).map((t) => TERM_NAME[t] ?? t);
  if (n.reason === 'term_not_stated') return `The source did not state its ${listWords(terms)}, so it matches no other price.`;
  if (n.reason === 'terms_differ') return terms.length ? `It differs from the nearest other price on ${listWords(terms)}.` : 'Its terms differ from every other price.';
  if (n.reason === 'no_other_price') return 'No other price is on the same terms.';
  return `The Worker’s reason: ${String(n.reason)}.`;
}

/** What a saved price still needs before Save can be pressed (D7723: the price is never kept on partial terms). */
export function priceMissing(d) {
  const missing = [];
  const need = (key, ok) => { if (!ok) missing.push(key); };
  need('product', d.product.trim());
  need('plan', d.plan.trim());
  need('charge_type', d.charge_type);
  need('amount', d.amount.trim() || d.charge_type === 'quote');
  need('currency', /^[A-Za-z]{3}$/.test(d.currency.trim()));
  need('pricing_unit', d.pricing_unit);
  need('billing_period', d.billing_period);
  need('contract_term', d.contract_term);
  need('region', d.region);
  need('captured_on', /^\d{4}-\d{2}-\d{2}$/.test(d.captured_on));
  need('source_kind', d.source_kind);
  if (d.source_kind === 'official_page' || d.source_kind === 'filing') need('source_url', /^https?:\/\//.test(d.source_url.trim()));
  if (d.charge_type === 'usage') { need('unit_quantity', d.unit_quantity.trim()); need('unit_label', d.unit_label.trim()); }
  need('source_use_confirmed', d.source_use_confirmed === true);
  if (d.source_kind === 'permitted_quotation') need('source_share_confirmed', d.source_share_confirmed === true);
  return missing;
}

const BLANK_PRICE = { product: '', plan: '', charge_type: '', amount: '', currency: '', pricing_unit: '', unit_quantity: '', unit_label: '',
  billing_period: '', contract_term: '', region: '', captured_on: '', source_kind: '', source_url: '', source_use_confirmed: false,
  source_share_confirmed: false };

/** The save body: every term the person gave, nothing prefilled from the hint (D7723). */
export function priceBody(proposal, d) {
  const body = { analysis_id: proposal.analysis_id, candidate_id: proposal.candidate_id, hint_text: proposal.hint_text,
    product: d.product.trim(), plan: d.plan.trim(), charge_type: d.charge_type, currency: d.currency.trim().toUpperCase(),
    pricing_unit: d.pricing_unit, billing_period: d.billing_period, contract_term: d.contract_term, region: d.region,
    captured_on: d.captured_on, source_kind: d.source_kind, source_use_confirmed: d.source_use_confirmed === true };
  if (d.amount.trim()) body.amount = d.amount.trim();
  if (d.charge_type === 'usage') { body.unit_quantity = d.unit_quantity.trim(); body.unit_label = d.unit_label.trim(); }
  if (d.source_url.trim() && d.source_kind !== 'interview') body.source_url = d.source_url.trim();
  if (d.source_kind === 'permitted_quotation') body.source_share_confirmed = d.source_share_confirmed === true;
  return body;
}

// ---- reads ---------------------------------------------------------------------------------------------------------

async function allRefs(projectUid) {
  const refs = [];
  for (;;) {
    const page = await researchStudyRefsApi.list(projectUid, { limit: 100, offset: refs.length });
    if (!Array.isArray(page?.refs) || !Number.isInteger(page.total)) throw new Error('The study’s references could not be read in full.');
    refs.push(...page.refs);
    if (refs.length >= page.total) return refs;
    if (!page.refs.length) throw new Error('The study’s references could not be read in full.');
  }
}

function useRead(reader, key) {
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState({});
  useEffect(() => {
    let active = true;
    setState({});
    if (key == null) return undefined;
    reader(key).then((value) => { if (active) setState({ value }); }, (error) => { if (active) setState({ error }); });
    return () => { active = false; };
  }, [reader, key, attempt]);
  return { ...state, retry: useCallback(() => setAttempt((n) => n + 1), []) };
}

function Problem({ error, what, retry }) {
  const refused = error?.status >= 400 && error?.status < 500 && error?.status !== 429;
  return <DataState state={refused ? 'refused' : 'unavailable'} what={what} claim={error?.message} onRetry={refused ? undefined : retry} announce="always" />;
}

function ReadState({ read, what }) {
  if (read.error) return <Problem error={read.error} what={what} retry={read.retry} />;
  return read.value === undefined ? <DataState state="loading" what={what} size="block" /> : null;
}

function Field({ label, value, onChange, children, area, ...attrs }) {
  const props = { className: INPUT, value: value ?? '', onChange: (e) => onChange(e.target.value), ...attrs };
  return <label className="grid min-w-0 gap-1 text-xs font-semibold text-axal-ink dark:text-gray-100">{label}
    {children ? <select {...props}>{children}</select> : area ? <textarea rows={2} {...props} /> : <input {...props} />}
  </label>;
}

const Options = ({ map, empty }) => <><option value="">{empty}</option>{Object.entries(map).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</>;

// ---- A · alternatives ----------------------------------------------------------------------------------------------

function Evidence({ items, unlink }) {
  return <span className="flex flex-wrap gap-x-2 gap-y-1">{items.map((e) => <span key={e.link_uid} className="inline-flex items-center gap-1">
    {e.state === 'ok'
      ? <span className={MUTED}>{e.label}{e.is_current === false ? ' · a newer version exists' : ''}</span>
      : <StateChip kind={e.state === 'refused' ? 'refused' : e.state === 'unreadable' ? 'unavailable' : 'not_recorded'} label={EVIDENCE_STATE[e.state] ?? e.state} />}
    {unlink && <button type="button" className={TEXT_BTN} onClick={() => unlink(e.link_uid)} aria-label={`Unlink ${e.label ?? 'this reference'}`}>Unlink</button>}
  </span>)}</span>;
}

function FieldRow({ label, field, unlink }) {
  const { value, support, evidence } = field ?? { value: null, support: 'unsupported', evidence: [] };
  return <>
    <dt className={DT}>{label}</dt>
    <dd className={`${DD} grid justify-items-start gap-1`}>
      {value && <span className="whitespace-pre-wrap">{value}</span>}
      {!value && support !== 'unsupported' && <StateChip kind="not_recorded" label="Not recorded" />}
      {support === 'supported' && <Evidence items={evidence} unlink={unlink} />}
      {support === 'unsupported' && <span><StateChip kind="not_recorded" label="Unsupported" /> <span className={MUTED}>{value ? 'no linked evidence' : 'nothing recorded and no linked evidence'}</span></span>}
      {support === 'not_readable' && <span className="grid gap-1"><span className={MUTED}>Its linked evidence could not be read:</span><Evidence items={evidence} unlink={unlink} /></span>}
    </dd>
  </>;
}

function LinkForm({ alt, refs, onLink }) {
  const [field, setField] = useState('');
  const [ref, setRef] = useState('');
  const fits = (r) => r.state === 'ok' && (field === 'price' ? r.kind === PRICE_KIND
    : field === 'willingness_to_pay' ? WTP_KINDS.has(r.kind) : r.kind !== PRICE_KIND);
  const choices = field ? refs.filter(fits) : [];
  const submit = () => { if (field && ref) onLink(alt.uid, field, ref).then((ok) => { if (ok) { setField(''); setRef(''); } }); };
  return <form className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,2fr)_auto] sm:items-end" onSubmit={(e) => { e.preventDefault(); submit(); }}>
    <Field label="Field" value={field} onChange={(v) => { setField(v); setRef(''); }}>
      <option value="">Choose a field</option>{LINK_FIELDS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
    </Field>
    <Field label="Study reference" value={ref} onChange={setRef} disabled={!field}>
      <option value="">{field && !choices.length ? 'No reference of this study fits this field' : 'Choose a reference'}</option>
      {choices.map((r) => <option key={r.uid} value={r.uid}>{r.source_label ?? r.label}</option>)}
    </Field>
    <button type="button" className={SECONDARY} disabled={!field || !ref} onClick={submit}>Link</button>
  </form>;
}

function AlternativeCard({ alt, segments, refs, archived, onLink, onUnlink }) {
  const segment = alt.segment_uid ? segments.find((s) => s.uid === alt.segment_uid)?.name ?? 'Segment not readable' : 'Whole study';
  const withheld = alt.prices.filter((p) => p.state === 'withheld').length;
  const unlink = archived ? null : (linkUid) => onUnlink(alt.uid, linkUid);
  return <article className={CARD} data-testid={`alternative-${alt.uid}`}>
    <div className="flex flex-wrap items-baseline justify-between gap-2">
      <h4 className="text-[15px] font-bold text-axal-ink dark:text-white">{alt.name}{alt.subject?.name ? <span className={MUTED}> · {alt.subject.name}</span> : null}</h4>
      <span className={MUTED}>segment {segment}</span>
    </div>
    <dl className="grid gap-x-4 gap-y-2 sm:grid-cols-[160px_minmax(0,1fr)]">
      {FIELDS.map(([k, l]) => <FieldRow key={k} label={l} field={alt.fields?.[k]} unlink={unlink} />)}
    </dl>
    {withheld > 0 && <p className={MUTED}><StateChip kind="refused" label="Withheld" /> {withheld} {withheld === 1 ? 'price' : 'prices'} on this alternative</p>}
    {!archived && <details><summary className={TEXT_BTN}>Link a study reference</summary>
      <LinkForm alt={alt} refs={refs} onLink={onLink} /></details>}
  </article>;
}

const BLANK_ALT = { kind: '', name: '', competitor_key: '', segment_uid: '', ...Object.fromEntries(FIELDS.map(([k]) => [k, ''])) };

function AddAlternative({ segments, onAdd }) {
  const [d, setD] = useState(BLANK_ALT);
  const put = (k) => (v) => setD((x) => ({ ...x, [k]: v }));
  const company = COMPANY_KINDS.has(d.kind);
  const submit = () => {
    const body = { kind: d.kind, name: d.name.trim(), segment_uid: d.segment_uid || null, competitor_key: company && d.competitor_key.trim() ? d.competitor_key.trim() : null };
    for (const [k] of FIELDS) if (d[k].trim()) body[k] = d[k].trim();
    onAdd(body).then((ok) => { if (ok) setD(BLANK_ALT); });
  };
  return <form className="grid gap-3" onSubmit={(e) => { e.preventDefault(); if (d.kind && d.name.trim()) submit(); }}>
    <div className="grid gap-3 sm:grid-cols-3">
      <Field label="Kind" value={d.kind} onChange={put('kind')} required>
        <option value="">Choose a kind</option>{KINDS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
      </Field>
      <Field label="Name" value={d.name} onChange={put('name')} maxLength={200} required />
      <Field label="Segment" value={d.segment_uid} onChange={put('segment_uid')}>
        <option value="">Whole study</option>{segments.map((s) => <option key={s.uid} value={s.uid}>{s.name}</option>)}
      </Field>
    </div>
    {company && <Field label="Competitor name, as it appears in your prices" value={d.competitor_key} onChange={put('competitor_key')} maxLength={200} />}
    <div className="grid gap-3 sm:grid-cols-2">
      {FIELDS.map(([k, l]) => <Field key={k} label={l} value={d[k]} onChange={put(k)} maxLength={2000} area />)}
    </div>
    <p className={MUTED}>A field you fill reads Unsupported until you link a study reference to it.</p>
    <div><button type="button" className={PRIMARY} disabled={!d.kind || !d.name.trim()} onClick={submit}>Add the alternative</button></div>
  </form>;
}

// ---- B · prices ----------------------------------------------------------------------------------------------------

function History({ price, ventureId }) {
  const reader = useCallback(() => competitorPricesApi.series({ competitor: price.competitor_name, product: price.product, plan: price.plan,
    project: ventureId ?? undefined }), [price.competitor_name, price.product, price.plan, ventureId]);
  const read = useRead(reader, price.ref_uid);
  const series = read.value?.series;
  return <div className="grid gap-1 rounded-lg bg-axal-ground p-2 dark:bg-gray-950" data-testid="price-history">
    <ReadState read={read} what="The price history" />
    {series && !series.length && <DataState state="not_recorded" reason="No dated entry is readable for this plan." />}
    {series?.map((s) => <p key={s.uid} className="text-[12.5px] text-axal-ink dark:text-gray-200">
      {s.withdrawn ? <><b>Withdrawn</b> on {String(s.withdrawn.at).slice(0, 10)}: “{s.withdrawn.reason}”. No amount is shown.</>
        : <><b>{statedAmount(s.amount, s.currency) ?? 'Quote, no public figure'}</b> · {termsWords(s)}</>}
      {' '}· captured {s.captured_on}{s.entered_at ? ` · entered ${String(s.entered_at).slice(0, 10)}` : ''}
      {s.corrects ? ' · corrects an earlier entry' : ''}{s.replaced_by ? ' · corrected since; stays readable' : ''}
    </p>)}
  </div>;
}

function PriceRow({ p, altName, ventureId }) {
  const [open, setOpen] = useState(false);
  const amount = statedAmount(p.amount, p.currency);
  return <div className="grid gap-1 py-2 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_minmax(0,2fr)] sm:gap-3" data-testid="price-row">
    <div><b className="text-axal-ink dark:text-white">{p.competitor_name} · {p.product} · {p.plan}</b>
      <span className={`block ${MUTED}`}>{(p.alternative_uids ?? [p.alternative_uid]).map(altName).join(', ')}</span></div>
    <div className="font-bold text-axal-ink dark:text-white">{amount ?? <span className="italic">Quote, no public figure</span>}</div>
    <div className={MUTED}>{says(REGION, p.region)} · captured {p.captured_on} · {says(SOURCE, p.source_kind)}
      {' '}<button type="button" className={TEXT_BTN} aria-expanded={open} onClick={() => setOpen((x) => !x)}>{open ? 'Hide history' : 'History'}</button></div>
    {open && <div className="sm:col-span-3"><History price={p} ventureId={ventureId} /></div>}
  </div>;
}

function Prices({ comparison, altName, ventureId }) {
  const { lines = [], not_comparable: alone = [] } = comparison.price_comparison ?? {};
  const withdrawn = comparison.alternatives.flatMap((a) => a.prices.filter((p) => p.state === 'ok' && p.pinned?.withdrawn).map((p) => ({ ...p, alt: a.name })));
  if (!lines.length && !alone.length && !withdrawn.length) {
    return <DataState state="not_recorded" reason="No price is linked to an alternative of this study. A price reaches the comparison only through a link." />;
  }
  return <div className="grid gap-3">
    {lines.map((line, i) => <div key={i} className="rounded-lg border border-axal-hairline p-3 dark:border-gray-700" data-testid="price-line">
      <header className="flex flex-wrap items-baseline justify-between gap-2">
        <b className="text-axal-ink dark:text-white">Comparable · {termsWords(line.terms)}</b>
        <span className={MUTED}>{line.prices.length} prices · on one line because every term matches as stated</span>
      </header>
      <ul>{line.prices.map((p) => <li key={p.ref_uid} className="border-t border-axal-hairline first:border-t-0 dark:border-gray-700"><PriceRow p={{ ...p, ...line.terms }} altName={altName} ventureId={ventureId} /></li>)}</ul>
    </div>)}
    {alone.length > 0 && <div className="rounded-lg border border-axal-hairline p-3 dark:border-gray-700" data-testid="price-not-comparable">
      <header className="flex flex-wrap items-baseline justify-between gap-2"><b className="text-axal-ink dark:text-white">Not comparable</b>
        <span className={MUTED}>side by side, never on one line</span></header>
      <ul>{alone.map((n) => <li key={n.ref_uid} className="grid gap-1 border-t border-axal-hairline py-2 first:border-t-0 dark:border-gray-700">
        <PriceRow p={{ ...n, ...n.terms }} altName={altName} ventureId={ventureId} />
        <span className="text-[12.5px] text-axal-ink dark:text-gray-200">{termsWords(n.terms)}</span>
        <span className="text-[12.5px] text-axal-ink dark:text-gray-200"><b>The Worker’s reason:</b> {reasonWords(n)}</span>
      </li>)}</ul>
    </div>}
    {withdrawn.map((p) => <div key={p.link_uid} className="rounded-lg border border-dashed border-axal-hairline p-3 dark:border-gray-700" data-testid="price-withdrawn">
      <b className="text-axal-ink dark:text-white">{p.alt} · {p.pinned.product} · {p.pinned.plan}</b>
      <p className="text-[12.5px] text-axal-ink dark:text-gray-200">Withdrawn{p.pinned.withdrawn_reason ? `: “${p.pinned.withdrawn_reason}”` : ''}</p>
      <p className={MUTED}>No amount is shown. The entry stays in the history.</p>
    </div>)}
  </div>;
}

// ---- C · revenue and market share ----------------------------------------------------------------------------------

function RevenueShare({ alternatives }) {
  const rows = alternatives.flatMap((a) => [['revenue', 'revenue'], ['market_share', 'market share']].map(([k, w]) => ({ a, k, w, items: a[k] ?? [] })));
  const any = rows.some((r) => r.items.length);
  if (!any) return <DataState state="not_recorded" reason="No observation is linked as revenue or market share. Nothing is estimated." />;
  return <ul className="grid gap-2">{rows.filter((r) => r.items.length).map(({ a, k, w, items }) => <li key={a.uid + k}>
    <b className="text-axal-ink dark:text-white">{a.name} · {w}</b> <Evidence items={items} />
  </li>)}</ul>;
}

// ---- RST-24 A · proposals from saved analyses ----------------------------------------------------------------------

function PriceForm({ proposal, alternatives, projectUid, onDone, onCancel }) {
  const [d, setD] = useState(BLANK_PRICE);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [saved, setSaved] = useState(null);
  const [alt, setAlt] = useState('');
  const [refUid, setRefUid] = useState(null);
  const put = (k) => (v) => setD((x) => ({ ...x, [k]: v }));
  const missing = priceMissing(d);
  async function save() {
    setBusy(true); setError(null);
    try { setSaved((await competitorPricesApi.save(priceBody(proposal, d))).price); } catch (e) { setError(e); } finally { setBusy(false); }
  }
  async function attach() {
    setBusy(true); setError(null);
    try {
      let uid = refUid;
      if (!uid) { uid = (await researchStudyRefsApi.add(projectUid, { kind: PRICE_KIND, topic: 'pricing', source_key: saved.uid })).ref.uid; setRefUid(uid); }
      await researchStudyAlternativesApi.link(projectUid, alt, { field: 'price', ref_uid: uid });
      onDone();
    } catch (e) { setError(e); } finally { setBusy(false); }
  }
  if (saved) {
    return <div className="grid gap-2" role="status">
      <p className="text-[13px] text-axal-ink dark:text-gray-100"><b>Price saved.</b> It reaches the comparison once it is a reference of this study and linked to an alternative.</p>
      {refUid && <p className={MUTED}>Added to the study, not linked yet. Linking again keeps the same reference.</p>}
      <Field label="Link it to" value={alt} onChange={setAlt}>
        <option value="">Choose an alternative</option>{alternatives.map((a) => <option key={a.uid} value={a.uid}>{a.name}</option>)}
      </Field>
      {error && <p role="alert" className="text-[12.5px] text-red-700 dark:text-red-400">{error.message}</p>}
      <div className="flex flex-wrap gap-2"><button type="button" className={PRIMARY} disabled={!alt || busy} onClick={attach}>Add to the study and link</button>
        <button type="button" className={SECONDARY} onClick={onCancel}>Done for now</button></div>
    </div>;
  }
  return <form className="grid gap-3" onSubmit={(e) => { e.preventDefault(); if (!missing.length) save(); }} aria-label={`Add a price · ${proposal.competitor_name}`}>
    <p className={MUTED}>Every field is required, and nothing is filled in from the hint. Save stays off until all are given.</p>
    <div className="grid gap-3 sm:grid-cols-3">
      <Field label="Product" value={d.product} onChange={put('product')} maxLength={200} />
      <Field label="Plan" value={d.plan} onChange={put('plan')} maxLength={200} />
      <Field label="Charge type" value={d.charge_type} onChange={put('charge_type')}><Options map={CHARGE} empty="Choose" /></Field>
      <Field label="Amount" value={d.amount} onChange={put('amount')} inputMode="decimal" placeholder={d.charge_type === 'quote' ? 'Quote, no public figure' : 'As stated, such as 49 or 0.0004'} />
      <Field label="Currency" value={d.currency} onChange={put('currency')} maxLength={3} placeholder="Three-letter code" />
      <Field label="Pricing unit" value={d.pricing_unit} onChange={put('pricing_unit')}><Options map={UNIT} empty="Choose" /></Field>
      {d.charge_type === 'usage' && <>
        <Field label="Units the price covers" value={d.unit_quantity} onChange={put('unit_quantity')} inputMode="decimal" placeholder="1000" />
        <Field label="Unit label" value={d.unit_label} onChange={put('unit_label')} maxLength={200} placeholder="API calls" /></>}
      <Field label="Billing period" value={d.billing_period} onChange={put('billing_period')}><Options map={PERIOD} empty="Choose" /></Field>
      <Field label="Contract term" value={d.contract_term} onChange={put('contract_term')}><Options map={TERM} empty="Choose" /></Field>
      <Field label="Region" value={d.region} onChange={put('region')}><Options map={REGION} empty="Choose" /></Field>
      <Field label="Capture date" value={d.captured_on} onChange={put('captured_on')} type="date" />
      <Field label="Source kind" value={d.source_kind} onChange={put('source_kind')}>
        <option value="">Choose</option>{['official_page', 'filing', 'permitted_quotation'].map((k) => <option key={k} value={k}>{SOURCE[k]}</option>)}
      </Field>
      <Field label="Source link" value={d.source_url} onChange={put('source_url')} list={`pages-${proposal.candidate_id}`} placeholder="https://" />
      <datalist id={`pages-${proposal.candidate_id}`}>{proposal.pages.map((p) => <option key={p.url} value={p.url}>{p.title ?? p.kind ?? p.url}</option>)}</datalist>
    </div>
    <label className="flex items-start gap-2 text-[13px] text-axal-ink dark:text-gray-100">
      <input type="checkbox" className="mt-1 h-5 w-5" checked={d.source_use_confirmed} onChange={(e) => put('source_use_confirmed')(e.target.checked)} />
      <span><b>This source’s terms allow keeping this price.</b> Required. You confirm it; the platform does not check the source’s terms.</span>
    </label>
    {d.source_kind === 'permitted_quotation' && <label className="flex items-start gap-2 text-[13px] text-axal-ink dark:text-gray-100">
      <input type="checkbox" className="mt-1 h-5 w-5" checked={d.source_share_confirmed} onChange={(e) => put('source_share_confirmed')(e.target.checked)} />
      <span><b>The quotation may be shared.</b> Required for a permitted quotation.</span></label>}
    {missing.length > 0 && <p className={MUTED} data-testid="price-missing">Save is off until you give: {listWords(missing.map((m) => m.replaceAll('_', ' ')))}.</p>}
    {error && <p role="alert" className="text-[12.5px] text-red-700 dark:text-red-400">{error.message}</p>}
    <div className="flex flex-wrap gap-2"><button type="button" className={PRIMARY} disabled={missing.length > 0 || busy} onClick={save}>Save price</button>
      <button type="button" className={SECONDARY} onClick={onCancel}>Cancel</button></div>
  </form>;
}

function AnalysisProposals({ analysis: r, alternatives, projectUid, archived, reload }) {
  const analysisId = r.pinned?.analysis_id ?? null;
  const read = useRead(competitorPricesApi.proposals, analysisId);
  const [open, setOpen] = useState(null);
  return <div className="grid gap-2 rounded-lg border border-axal-hairline p-3 dark:border-gray-700" data-testid="analysis-proposals">
    <b className="text-axal-ink dark:text-white">{r.source_label ?? r.label}</b>
    {r.pinned?.saved_at && <span className={MUTED}>saved {String(r.pinned.saved_at).slice(0, 10)} · run by you</span>}
    <ReadState read={read} what="The analysis’s pricing hints" />
    {read.value?.proposals?.every((p) => !p.hints.length) && <DataState state="not_recorded" reason="This analysis found no pricing hint." />}
    {read.value?.proposals?.flatMap((p) => p.hints.map((h, i) => ({ ...p, hint_text: h.hint_text, key: `${p.candidate_id}:${i}`, analysis_id: read.value.analysis_id })))
      .map((p) => <div key={p.key} className="grid gap-1 border-t border-axal-hairline pt-2 dark:border-gray-700">
        <b className="text-axal-ink dark:text-white">{p.competitor_name}</b>
        <span className={DT}>Pricing hint · raw text · a proposal, not a price</span>
        <q className="text-[13px] text-axal-ink dark:text-gray-100">{p.hint_text}</q>
        {p.pages.length > 0 && <span className={MUTED}>Its fetched pages: {p.pages.map((g) => `${g.title ?? g.kind ?? 'page'}${g.fetched_at ? ` · ${String(g.fetched_at).slice(0, 10)}` : ''}`).join('; ')}</span>}
        {!archived && (open === p.key
          ? <PriceForm proposal={p} alternatives={alternatives} projectUid={projectUid} onCancel={() => setOpen(null)} onDone={() => { setOpen(null); reload(); }} />
          : <div><button type="button" className={SECONDARY} onClick={() => setOpen(p.key)}>Add a price from this hint…</button></div>)}
      </div>)}
  </div>;
}

function Proposals({ refs, alternatives, projectUid, archived, reload }) {
  const analyses = refs.filter((r) => r.kind === 'competitor_analysis');
  if (!analyses.length) return <DataState state="not_recorded" reason="This study references no saved competitor analysis, so there is no hint to propose." />;
  return <div className="grid gap-3">{analyses.map((r) => r.state === 'ok'
    ? <AnalysisProposals key={r.uid} analysis={r} alternatives={alternatives} projectUid={projectUid} archived={archived} reload={reload} />
    : r.state === 'refused'
      ? <p key={r.uid} className={MUTED}><StateChip kind="refused" label="Withheld" /> <b>This analysis is not on your list.</b> Hints show only to the member who ran the analysis. No name and no hint are shown.</p>
      : <DataState key={r.uid} state={r.state === 'unreadable' ? 'unavailable' : 'not_recorded'} what="A referenced analysis" reason={r.state === 'gone' ? 'The analysis is no longer available.' : undefined} />)}</div>;
}

// ---- RST-24 E · Would pay; F · readings -----------------------------------------------------------------------------

function WouldPay({ wtp, alternatives }) {
  if (!wtp || wtp.state === 'no_references') {
    return <DataState state="not_recorded" reason="This study references no Validate demand record with an amount." />;
  }
  const beside = (refUid) => alternatives.filter((a) => a.willingness_to_pay?.listed?.some((l) => l.ref_uid === refUid)).map((a) => a.name);
  return <div className="grid gap-2" data-testid="would-pay">
    {wtp.listed.length > 0 && <ul className="grid gap-2">{wtp.listed.map((w) => {
      const by = beside(w.ref_uid);
      return <li key={w.ref_uid} className="grid gap-1 border-t border-axal-hairline pt-2 first:border-t-0 dark:border-gray-700 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)] sm:gap-3">
        <b className="text-axal-ink dark:text-white">{says(WTP_KIND, w.kind) ?? 'Demand record'}</b>
        <span className="text-axal-ink dark:text-gray-100">{codeAmount(w.amount_cents, w.currency) ?? 'Not recorded'} · {w.period}</span>
        <span className={MUTED}>{w.status ? String(w.status).replaceAll('_', ' ') : 'Status not recorded'}{w.date ? ` · ${w.date}` : ''}{w.is_current === false ? ' · a newer version exists' : ''}</span>
        <span className={MUTED}>{by.length ? `Beside ${by.join(', ')} · linked by you` : 'Not linked to an alternative'}</span>
      </li>;
    })}</ul>}
    {(wtp.omitted?.no_amount > 0 || wtp.omitted?.no_period > 0) && <p className={MUTED}>
      Not shown: {wtp.omitted.no_amount} with no amount and {wtp.omitted.no_period} with no period recorded.</p>}
    {wtp.withheld?.count > 0 && <p className={MUTED}><StateChip kind="refused" label="Withheld" /> {wtp.withheld.count} {wtp.withheld.count === 1 ? 'record' : 'records'}: a count and nothing else.</p>}
    {wtp.not_read?.count > 0 && <p className={MUTED}><StateChip kind="unavailable" label="Unavailable" /> {wtp.not_read.count} {wtp.not_read.count === 1 ? 'record' : 'records'} could not be read.</p>}
    <p className={MUTED}>Their own block: never averaged with prices, never matched by amount, and no interview detail.</p>
  </div>;
}

function Readings({ refs }) {
  const readings = refs.filter((r) => r.kind === 'market_reading');
  return <div className="grid gap-2" data-testid="readings">{readings.map((r) => r.state === 'ok'
    ? <div key={r.uid} className="grid gap-1 rounded-lg border border-axal-hairline p-3 dark:border-gray-700">
      <span className={DT}>{r.pinned?.price_label}</span>
      <b className="text-axal-ink dark:text-white">{r.pinned?.metric}</b>
      {r.pinned?.scope && <span className={MUTED}>scope: {r.pinned.scope}</span>}
      <span className="font-bold text-axal-ink dark:text-white">{codeAmount(r.pinned?.range_low_cents, 'USD')} – {codeAmount(r.pinned?.range_high_cents, 'USD')}</span>
      <span className={MUTED}>{r.pinned?.comparable_count} comparables · ran {String(r.pinned?.ran_at ?? '').slice(0, 10)} · your own reading</span>
    </div>
    : <DataState key={r.uid} state={r.state === 'refused' ? 'refused' : r.state === 'unreadable' ? 'unavailable' : 'not_recorded'} what="A referenced reading" />)}</div>;
}

// ---- the section ---------------------------------------------------------------------------------------------------

function Block({ letter, title, note, children, testid }) {
  return <section className={CARD} data-testid={testid}>
    <div className="flex flex-wrap items-baseline justify-between gap-2"><h3 className={H2}>{letter} · {title}</h3>{note && <span className={MUTED}>{note}</span>}</div>
    {children}
  </section>;
}

export default function CompetitionAndPricing({ projectUid, data, archived }) {
  const comparison = useRead(researchStudyAlternativesApi.comparison, projectUid);
  const refs = useRead(allRefs, projectUid);
  const [notice, setNotice] = useState(null);
  const [adding, setAdding] = useState(false);
  const segments = data?.segments ?? [];
  const venture = ventureCase(data?.venture);
  const reload = () => { comparison.retry(); refs.retry(); };
  async function write(fn, done) {
    setNotice(null);
    try { await fn(); setNotice({ ok: done }); reload(); return true; } catch (e) { setNotice({ error: e }); return false; }
  }
  const onAdd = (body) => write(() => researchStudyAlternativesApi.add(projectUid, body), 'Alternative added.').then((ok) => { if (ok) setAdding(false); return ok; });
  const onLink = (alt, field, refUid) => write(() => researchStudyAlternativesApi.link(projectUid, alt, { field, ref_uid: refUid }), 'Reference linked.');
  const onUnlink = (alt, linkUid) => write(() => researchStudyAlternativesApi.unlink(projectUid, alt, linkUid), 'Reference unlinked. It stays in the study.');

  const c = comparison.value;
  const alts = c?.alternatives ?? [];
  const altName = (uid) => alts.find((a) => a.uid === uid)?.name ?? 'An alternative';
  const refList = refs.value ?? [];
  const hasReadings = refList.some((r) => r.kind === 'market_reading');

  return <div className="grid min-w-0 gap-4 break-words text-sm text-axal-ink dark:text-gray-100" data-testid="study-competition">
    <header className="grid gap-1">
      <span className={DT}>Competition and pricing</span>
      <h2 className="text-xl font-bold text-axal-ink dark:text-white">Alternatives and the price comparison</h2>
      <p className={MUTED}>Each alternative is described field by field; a field with no linked evidence reads Unsupported. Prices sit on one line only when their terms match. Nothing is converted, annualised, averaged or totalled.</p>
    </header>
    {archived && <p className={MUTED}>This archived study is read-only.</p>}
    {notice?.ok && <p role="status" className="text-[12.5px]">{notice.ok}</p>}
    {notice?.error && <p role="alert" className="text-[12.5px] text-red-700 dark:text-red-400">{notice.error.message}</p>}
    <ReadState read={comparison} what="The study’s alternatives" />
    {c && <>
      <Block letter="A" title={`Alternatives by kind · ${alts.length}`} testid="alternatives">
        {!alts.length && <DataState state="not_recorded" reason="No alternative is recorded for this study yet. Add a competitor, an adjacent product, an in-house solution or the status quo." />}
        {refs.error && <Problem error={refs.error} what="The study’s references, for linking" retry={refs.retry} />}
        {KINDS.map(([k, label]) => {
          const mine = alts.filter((a) => a.kind === k);
          return mine.length ? <div key={k} className="grid gap-3"><h4 className={DT}>{label} · {mine.length}</h4>
            {mine.map((a) => <AlternativeCard key={a.uid} alt={a} segments={segments} refs={refList} archived={archived} onLink={onLink} onUnlink={onUnlink} />)}
          </div> : null;
        })}
        {!archived && (adding
          ? <div className="grid gap-2"><AddAlternative segments={segments} onAdd={onAdd} /><div><button type="button" className={SECONDARY} onClick={() => setAdding(false)}>Cancel</button></div></div>
          : <div><button type="button" className={PRIMARY} onClick={() => setAdding(true)}>Add an alternative</button></div>)}
      </Block>
      <Block letter="B" title="Prices you linked to an alternative" note="region and capture date beside every price" testid="prices">
        <Prices comparison={c} altName={altName} ventureId={venture.state === 'readable' ? venture.id : null} />
      </Block>
      <Block letter="C" title="Revenue or market share" testid="revenue-share"><RevenueShare alternatives={alts} /></Block>
      {c.withheld?.prices > 0 && <Block letter="D" title="Withheld by the Worker" testid="withheld">
        <p><StateChip kind="refused" label="Withheld" /> <b>{c.withheld.prices} {c.withheld.prices === 1 ? 'price' : 'prices'} withheld</b></p>
        <p className={MUTED}>A count and nothing else: no alternative, plan or amount is named.</p>
      </Block>}
      <Block letter="E" title="Would pay, letter of intent and pre-sale" note="from Validate, read only" testid="would-pay-block">
        <WouldPay wtp={c.willingness_to_pay} alternatives={alts} />
      </Block>
    </>}
    <Block letter="F" title="Prices from your saved analyses" note="a hint is a proposal, never a price" testid="proposals">
      <ReadState read={refs} what="The study’s references" />
      {refs.value && <Proposals refs={refList} alternatives={alts} projectUid={projectUid} archived={archived || !c} reload={reload} />}
    </Block>
    {hasReadings && <Block letter="G" title="What comparable engagements cost, in US dollars. Not product prices." testid="readings-block">
      <Readings refs={refList} />
    </Block>}
  </div>;
}
