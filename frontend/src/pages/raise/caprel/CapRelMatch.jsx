import ResponsiveRecords, { RecordLabel } from './ResponsiveRecords.jsx';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { capitalRelationshipsApi } from '../../../lib/api/capitalRelationships';
import { Unreadable } from '../../../ui';
import RankByFit from '../../../ui/RankByFit';
import { applyRank } from '../../../lib/rankByFit';
import { AddDialog } from './CapRelPipeline';
import { DraftDialog } from './CapRelOutreach';
import { tabHref, TABS } from './capRelModel';
import { FIT_FILTERS, MATCH_PAGE, MATCH_SORTS, chequeApart, fundSize, mandateLines, matchQuery, pageLine, verifiedLine } from './capRelTabsModel';
import { userFacingRaiseError } from '../../../lib/raiseErrors.js';
import { MATCH_FILTERS, useTabFilters } from './capRelUrlFilters';
import { usePhoneWidth } from '../../../ui/phone/usePhoneWidth.js';
import { FitMark, RankedBanner, RankedShortlist, ShortlistSheet } from './CapRelShortlist.jsx';
import { FULL_LINE, barLine, countFailure, funds, listKey, pageOf, placesLine, rankedScopeLine, ranksLine, scopeOf, toggle } from './capRelShortlist.js';

/**
 * D1193 (#3127, CRL7) — Match: the fund directory against this venture
 * (D1190's match read), each fund's Fit from its stated focus against the
 * venture's sector, the people in your own network who work there, and the
 * verified investors on Axal as a count, never names.
 *
 * Add to pipeline opens Add investor with the fund filled in. "Not for us"
 * is not built: hiding a fund needs a store of its own (D1193 §5).
 *
 * #3938 (RA11): Rank by fit orders the funds on this page by meaning against
 * the venture and what the founder types, with one line each, as a view.
 *
 * D10475 (#10475): Stage, Invests in and a cheque amount with its currency
 * filter on what each fund states (D7749), shown on its row; the fund's
 * headquarters is labelled Headquarters and never stands in for where it
 * invests. Funds whose cheque cannot be compared are counted apart. When the
 * statements cannot be read those three filters are unavailable (503
 * `mandate_unavailable`) and the list is offered without them.
 *
 * D10481 part 2 (#10481, RKS-01 to RKS-15): funds are ticked on any page into a
 * shortlist of up to 25, and Rank by fit says which funds and how many a press
 * would rank before it is made: a free count the Worker reads (`dry_run`), and
 * the press waits for it.
 */

const CARD = 'rounded-xl border border-axal-hairline bg-white dark:border-gray-800 dark:bg-gray-900';
const MUTED = 'text-axal-muted dark:text-gray-400';
const INK = 'text-axal-ink dark:text-gray-100';
const FIELD = 'w-full rounded-lg border border-axal-hairline bg-white px-3 py-2 text-[13px] max-lg:min-h-11 text-axal-ink dark:border-gray-700 dark:bg-gray-950 dark:text-gray-100';
const LABEL = 'flex flex-col gap-1 text-[11px] font-bold uppercase tracking-wide text-axal-muted dark:text-gray-400';
const BTN_S = 'inline-flex min-h-11 items-center focus-visible:outline-2 focus-visible:outline-violet-600 lg:min-h-[32px] justify-center rounded-lg border border-axal-hairline bg-white px-2.5 text-[12px] font-semibold text-axal-ink hover:bg-gray-50 disabled:opacity-50 dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100 dark:hover:bg-gray-800';
const NO_MANDATE = { stage: '', invests_in: '', cheque: '', cheque_currency: '' };

function Facet({ label, name, value, options = [], onChange, none = 'Any' }) {
  return (
    <label className={LABEL}>{label}
      <select className={FIELD} value={value || ''} onChange={(e) => onChange(name, e.target.value)} data-testid={`caprel-match-filter-${name}`}>
        <option value="">{none}</option>
        {options.filter((o) => o.value !== 'none').map((o) => <option key={o.value} value={o.value}>{o.label}{o.count != null ? ` (${o.count})` : ''}</option>)}
      </select>
    </label>
  );
}

/** What a fund states about its stage, where it invests and its first cheque; "Not recorded" for each unstated. */
function MandateCell({ mandate }) {
  const m = mandateLines(mandate);
  const tone = (v) => (v === 'Not recorded' || v === 'Unavailable' ? MUTED : INK);
  return (
    <td role="cell" className="px-3 py-2.5 text-[12px]" data-testid="caprel-match-mandate"><RecordLabel>What it states</RecordLabel>
      <div className={tone(m.stage)}><span className={MUTED}>Stage: </span>{m.stage}</div>
      <div className={tone(m.where)}><span className={MUTED}>Invests in: </span>{m.where}</div>
      <div className={tone(m.cheque)}><span className={MUTED}>Cheque: </span>{m.cheque}</div>
    </td>
  );
}

/** A cheque amount and its currency; the amount is sent only with a currency (amounts are never compared across currencies). */
function ChequeFilter({ f, d, setF, fieldError }) {
  const amount = /^\d+$/.test(String(f.cheque || '')) ? f.cheque : '';
  const [typed, setTyped] = useState(amount);
  useEffect(() => { setTyped(amount); }, [amount]);
  const served = (d?.facets?.cheque?.currencies || []).map((x) => x.currency);
  const currencies = [...new Set([...served, ...(f.cheque_currency ? [f.cheque_currency] : [])])].sort();
  const needsCurrency = !!amount && !f.cheque_currency;
  const commit = (v) => { const clean = String(v || '').replace(/[^\d]/g, '').replace(/^0+/, ''); if (clean !== amount) setF({ cheque: clean }); };
  const msgId = 'caprel-match-cheque-msg';
  return (
    <fieldset className="m-0 flex flex-col gap-1 border-0 p-0" data-testid="caprel-match-cheque">
      <legend className="text-[11px] font-bold uppercase tracking-wide text-axal-muted dark:text-gray-400">First cheque</legend>
      <div className="flex gap-2">
        <input className={`${FIELD} min-w-0`} inputMode="numeric" placeholder="Amount" aria-label="Cheque amount, whole units" value={typed}
          onChange={(e) => setTyped(e.target.value)} onBlur={(e) => commit(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); commit(e.currentTarget.value); } }}
          aria-invalid={needsCurrency || !!fieldError} aria-describedby={needsCurrency || fieldError ? msgId : undefined} data-testid="caprel-match-cheque-amount" />
        <select className={`${FIELD} w-24`} aria-label="Cheque currency" value={f.cheque_currency || ''} onChange={(e) => setF({ cheque_currency: e.target.value })} data-testid="caprel-match-cheque-currency">
          <option value="">Currency</option>
          {currencies.map((c) => <option key={c} value={c}>{c}</option>)}
        </select>
      </div>
      {needsCurrency || fieldError
        ? <p id={msgId} role="alert" className="m-0 text-[11.5px] text-red-700 dark:text-red-300" data-testid="caprel-match-cheque-needs-currency">{fieldError || 'Choose a currency: an amount is only compared with cheques stated in the same currency.'}</p>
        : null}
    </fieldset>
  );
}

export default function CapRelMatch({ projectId, search = '' }) {
  // D5377: the filters, sort and offset are the address's, read through MATCH_FILTERS' allowed sets.
  const [f, setF] = useTabFilters(MATCH_FILTERS, projectId);
  const [typed, setTyped] = useState(f.q);
  useEffect(() => { setTyped(f.q); }, [f.q]);
  const [n, setN] = useState(0);
  const [read, setRead] = useState({ status: 'loading', data: null, error: '' });
  const [adding, setAdding] = useState(null);
  const [asking, setAsking] = useState(null);
  // D10481: the last press's answer with what it ranked; the ticks; the scope the member picked (null follows the ticks).
  const [ranked, setRanked] = useState(null);
  const [ticks, setTicks] = useState([]);
  const [picked, setPicked] = useState(null);
  const [full, setFull] = useState(false);
  const [words, setWords] = useState('');
  const [reviewing, setReviewing] = useState(false);
  const [count, setCount] = useState(null);
  const [recount, setRecount] = useState(0);
  const [added, setAdded] = useState(() => new Set());
  const [said, setSaid] = useState('');
  const opener = useRef(null);
  const phone = usePhoneWidth();
  useEffect(() => {
    let alive = true;
    setRead((r) => ({ status: 'loading', data: r.data, error: '' }));
    Promise.resolve().then(() => capitalRelationshipsApi.match(projectId, matchQuery(f)))
      .then((data) => { if (alive) setRead({ status: 'ready', data, error: '' }); })
      .catch((e) => {
        if (!alive) return;
        // D10475: the fund statements cannot be read, so the stage, country and cheque filters cannot answer.
        if (e?.status === 503 && e?.code === 'mandate_unavailable') { setRead({ status: 'mandate_unavailable', data: null, error: '', field: null }); return; }
        setRead({ status: e?.status === 400 ? 'refused' : 'unreadable', data: null, error: userFacingRaiseError(e, { fallback: '' }), field: e?.field || null });
      });
    return () => { alive = false; };
  }, [projectId, f, n]);
  // Another page or filter set is another list: its order is the read's again. A re-read of the same list keeps a ranking the member paid for.
  useEffect(() => { setRanked(null); }, [projectId, f]);
  // A shortlist belongs to its venture.
  useEffect(() => { setTicks([]); setPicked(null); setFull(false); setReviewing(false); setCount(null); setAdded(new Set()); setSaid(''); }, [projectId]);
  const set = (k, v, opts) => setF({ [k]: v }, opts);
  const d = read.data;
  const rank = ranked?.scope === 'page' ? ranked.answer : null;
  const shown = applyRank(d?.items || [], (fund) => fund.uid, rank);
  const items = shown.list;
  const network = items.flatMap((fund) => (fund.warm_paths || []).map((w) => ({ ...w, fund: fund.name, fundRow: fund, prospectId: fund.in_pipeline?.prospect_id ?? null, key: `${fund.uid}:${w.name}` })));
  const outreach = TABS.find((t) => t.id === 'outreach');
  const mandateOff = d?.mandate_status === 'unavailable';
  const apart = chequeApart(d, f);
  const chequeFieldError = read.status === 'refused' && (read.field === 'cheque' || read.field === 'cheque_currency') ? read.error : '';

  /* D10481: the scope, its free count, and the press ------------------------ */
  const listAt = useMemo(() => listKey(matchQuery(f)), [f]);
  const page = pageOf(f.offset);
  const scope = scopeOf(picked, ticks);
  const uids = useMemo(() => ticks.map((t) => t.uid), [ticks]);
  const onPage = (d?.items || []).length;
  const pageReady = read.status === 'ready' && onPage > 0;
  const wanted = JSON.stringify([projectId, scope, scope === 'shortlist' ? uids : matchQuery(f), recount]);
  const counts = scope === 'shortlist' ? uids.length > 0 : pageReady;
  useEffect(() => {
    // A re-read of the same page (a fund added to the pipeline) is the same scope: its count stands.
    if (!counts || count?.key === wanted) return undefined;
    let alive = true;
    const settle = (r) => { if (alive) setCount((c) => ({ ...r, key: wanted, scope, was: r.status === 'counted' ? r.n : c?.was ?? null })); };
    Promise.resolve().then(() => capitalRelationshipsApi.matchRankCount(projectId, scope === 'shortlist' ? {} : matchQuery(f), scope === 'shortlist' ? uids : null))
      .then((a) => {
        settle({ status: 'counted', n: a.candidates, top: a.top });
        if (alive) setSaid(`${ranksLine(a.candidates, scope)}. Shows the top ${a.top}.`);
      }).catch((e) => settle(countFailure(e)));
    return () => { alive = false; };
    // `wanted` is the scope, the ticks or the filters, and a retry.
  }, [wanted, counts]);
  const now = count?.key === wanted ? count : null;
  const missing = now?.status === 'refused' ? now.missing : [];
  const missingNames = ticks.filter((t) => missing.includes(t.uid)).map((t) => t.fund.name).join(', ');
  const countView = (() => {
    if (scope === 'shortlist' && !uids.length) return { status: 'empty', line: ranksLine(0, scope), detail: 'Tick funds on any page, or choose This page. A run with nothing to rank is never started or charged.' };
    if (!now) {
      return count?.scope === scope && count.was != null && scope === 'shortlist' && count.was !== uids.length
        ? { status: 'changed', was: count.was, line: ranksLine(uids.length, scope), detail: 'While the new count is read the press waits, so it never charges for a count you have not seen.' }
        : { status: 'counting', detail: 'Reading the count from the fund directory. Rank by fit waits for it. Nothing is charged.' };
    }
    if (now.status === 'counted') return { status: 'counted', line: ranksLine(now.n, scope), detail: `Shows the top ${now.top} · free count` };
    if (now.status === 'refused') return { status: 'refused', line: `No count yet: remove ${missingNames} first`, detail: 'Rank by fit waits for a count it can show you.' };
    if (now.status === 'denied') return { status: 'denied', line: now.message, detail: 'No count is read and no run can start. The funds and your ticks stay as they were.' };
    return { status: 'unavailable', line: 'The count could not be read. Nothing was charged.', detail: 'Rank by fit waits for a count you can see. This is not a claim that no fund fits.' };
  })();
  const tick = (fund) => {
    const next = toggle(ticks, fund, { page, key: listAt });
    setFull(next.full);
    if (next.full) { setSaid(FULL_LINE); return; }
    setTicks(next.ticks);
    const pages = new Set(next.ticks.map((t) => `${t.key}:${t.page}`)).size;
    setSaid(`${fund.name} ${next.ticks.length > ticks.length ? 'ticked' : 'unticked'}. ${next.ticks.length} in your shortlist across ${pages} ${pages === 1 ? 'page' : 'pages'}.`);
  };
  const remove = (gone) => { setTicks((t) => t.filter((x) => !gone.includes(x.uid))); setFull(false); };
  const clearTicks = () => { setTicks([]); setPicked(null); setFull(false); setSaid('Your shortlist is empty.'); };
  const review = (e) => { opener.current = e?.currentTarget || null; setReviewing(true); };
  const goPage = (offset) => {
    setF({ offset });
    if (ticks.length) setSaid(`Page ${pageOf(offset)}. The ${funds(ticks.length)} you ticked ${ticks.length === 1 ? 'is' : 'are'} kept.`);
  };
  const onRanked = (answer) => {
    setRanked({ answer, scope, ticks, words: words.trim(), counted: now?.n });
    setReviewing(false);
    setSaid(`${rankedScopeLine(answer.candidates, scope)}. Ranked by fit: ${(answer.rows || []).length} of ${answer.candidates} first.`);
  };
  const places = placesLine(ticks, listAt);
  const rankProps = {
    onRanked, label: 'What kind of investor? (optional)', query: words, onQuery: setWords, count: countView, onRetryCount: () => setRecount((x) => x + 1),
    scope: { value: scope, onChange: setPicked, options: [
      { value: 'shortlist', label: 'Your shortlist', size: funds(ticks.length), detail: missing.length ? `${ticks.length} ticked, ${missing.length} refused` : places ? `Ticked ${places.startsWith('page') ? 'on ' : ''}${places}` : 'Nothing ticked yet' },
      { value: 'page', label: 'This page', size: funds(onPage), detail: d ? `The funds shown, ${pageLine(f.offset, onPage, d.total)}` : null },
    ] },
  };
  const press = (query) => (scope === 'shortlist'
    ? capitalRelationshipsApi.matchRank(projectId, {}, query, uids)
    : capitalRelationshipsApi.matchRank(projectId, matchQuery(f), query));
  const isTracked = (fund) => !!fund.in_pipeline || added.has(String(fund.uid));
  const tickedHere = (d?.items || []).filter((fund) => uids.includes(String(fund.uid))).length;
  const result = ranked?.scope === 'shortlist' ? ranked : null;
  return (
    <div className="flex min-w-0 flex-col gap-4" data-testid="caprel-match">
      <p className="sr-only" aria-live="polite" data-testid="caprel-match-said">{said}</p>
      <p className={`m-0 rounded-xl border border-violet-200 bg-axal-lavender px-4 py-2.5 text-[12.5px] ${INK} dark:border-violet-900 dark:bg-violet-950/30`}>
        Match reads each fund’s stated focus against your venture. It never shows another venture’s data.
      </p>
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[250px_minmax(0,1fr)]">
        <aside className={`${CARD} flex flex-col gap-3 p-4`} data-testid="caprel-match-filters">
          <h3 className={`m-0 text-[11px] font-extrabold uppercase tracking-wide ${MUTED}`}>Filters</h3>
          <Facet label="Fit" name="fit" value={f.fit} onChange={set} options={FIT_FILTERS.filter((o) => o.value)} />
          <Facet label="Sector" name="focus" value={f.focus} onChange={set} options={d?.facets?.focus} />
          <Facet label="Headquarters" name="hq_country" value={f.hq_country} onChange={set} options={d?.facets?.hq_country} none="Anywhere" />
          <Facet label="Stage they invest at" name="stage" value={f.stage} onChange={set} options={d?.facets?.stage} />
          <Facet label="Invests in" name="invests_in" value={f.invests_in} onChange={set} options={d?.facets?.invests_in} none="Anywhere" />
          <ChequeFilter f={f} d={d} setF={setF} fieldError={chequeFieldError} />
          {mandateOff ? <p className="m-0 text-[11.5px] text-amber-800 dark:text-amber-300" data-testid="caprel-match-mandate-off">{d.mandate_reason || 'Unavailable: the fund statements could not be read'}. Stage, Invests in and First cheque have no values.</p> : null}
          <Facet label="Fund size" name="size_band" value={f.size_band} onChange={set} options={d?.facets?.size_band} />
          <label className={`flex items-center gap-2 text-[12.5px] font-semibold ${INK}`}>
            <input type="checkbox" checked={f.warm} onChange={(e) => set('warm', e.target.checked)} data-testid="caprel-match-warm" /> Has a warm path
          </label>
          <p className={`m-0 text-[11.5px] ${MUTED}`}>Headquarters is where a fund is based. Invests in is what its sources state about where it invests; one is never read from the other.</p>
          <p className={`m-0 text-[11.5px] ${MUTED}`}>Ticked funds stay ticked when you change page or filter.</p>
          {d?.fit_basis ? <p className={`m-0 text-[11.5px] ${MUTED}`}>{d.fit_basis}</p> : null}
        </aside>
        <div className="flex min-w-0 flex-col gap-4">
          <section className={`${CARD} flex min-w-0 flex-col`} data-testid="caprel-match-funds">
            {result ? <RankedShortlist result={result} listAt={listAt} page={page} tracked={isTracked} onAdd={setAdding} onClear={() => setRanked(null)} /> : <>
            <div className="flex flex-wrap items-center gap-2 border-b border-axal-hairline px-4 py-3 dark:border-gray-800">
              <h3 className={`m-0 mr-auto text-[14px] font-extrabold ${INK}`}>From the fund directory</h3>
              <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); set('q', typed, { replace: true }); }}>
                <input className={`${FIELD} w-48`} placeholder="Search funds" value={typed} onChange={(e) => setTyped(e.target.value)} aria-label="Search funds" data-testid="caprel-match-search" />
              </form>
              <select className={`${FIELD} w-auto`} value={f.sort} onChange={(e) => set('sort', e.target.value)} aria-label="Sort" data-testid="caprel-match-sort">
                {MATCH_SORTS.map((o) => <option key={o.value} value={o.value}>Sort: {o.label}</option>)}
              </select>
            </div>
            {ranked ? (
              <div className="flex flex-wrap items-center gap-2 border-b border-axal-hairline px-4 py-3 dark:border-gray-800">
                <div className="mr-auto min-w-0"><RankedBanner result={ranked} placed={shown.ranked} /></div>
                <button type="button" className={BTN_S} onClick={() => setRanked(null)} data-testid="caprel-match-usual">Usual order</button>
              </div>
            ) : null}
            {!phone && d && onPage ? (
              <div className="border-b border-axal-hairline px-4 py-3 dark:border-gray-800">
                <RankByFit run={(query) => press(query)} {...rankProps} testid="caprel-match-rank" />
              </div>
            ) : null}
            {!phone && ticks.length ? (
              <div className="flex flex-wrap items-center gap-2 border-b border-axal-hairline bg-axal-lavender px-4 py-2 text-[12.5px] dark:border-gray-800 dark:bg-violet-950/30" data-testid="caprel-match-selection">
                <span className={`mr-auto ${INK}`}><strong>{tickedHere} ticked on this page</strong> · {ticks.length} in your shortlist{places ? `, ticked ${places.startsWith('page') ? 'on ' : ''}${places}` : ''}</span>
                {full ? <span role="alert" className="font-semibold text-red-700 dark:text-red-300" data-testid="caprel-match-full">{FULL_LINE}</span> : null}
                <span className="flex gap-2"><button type="button" className={BTN_S} onClick={review} data-testid="caprel-match-review">Review selection</button>
                  <button type="button" className={BTN_S} onClick={clearTicks} data-testid="caprel-match-clear-ticks">Clear ticks</button></span>
              </div>
            ) : null}
            {d?.sector_reason ? <p className="m-0 px-4 pt-3 text-[12.5px] text-amber-800 dark:text-amber-300" data-testid="caprel-match-no-sector">{d.sector_reason}</p> : null}
            {read.status === 'refused' && !chequeFieldError ? <p role="alert" className="m-0 px-4 py-3 text-[12.5px] text-red-700 dark:text-red-300">{read.error || 'That filter is not one the directory takes.'}</p> : null}
            {read.status === 'mandate_unavailable' ? (
              <div role="alert" className="flex flex-wrap items-center gap-2 px-4 py-3 text-[12.5px] text-amber-800 dark:text-amber-300" data-testid="caprel-match-mandate-unavailable">
                <span className="mr-auto"><strong>Stage, country and cheque filters are unavailable.</strong> The fund statements could not be read. This is not a claim that no fund fits.</span>
                <button type="button" className={BTN_S} onClick={() => setF(NO_MANDATE)} data-testid="caprel-match-without-mandate">Show the list without them</button>
              </div>
            ) : null}
            {apart && (apart.worded || apart.none || apart.otherCurrency) ? (
              <div className={`flex flex-wrap items-center gap-2 border-b border-axal-hairline px-4 py-2.5 text-[12px] ${MUTED} dark:border-gray-800`} data-testid="caprel-match-cheque-apart">
                <span className="mr-auto">Not in these matches, because their cheque cannot be compared with {apart.currency} {Number(f.cheque).toLocaleString('en-US')}:
                  {' '}{apart.worded} stated in words, {apart.none} with no cheque stated{apart.otherCurrency != null ? `, ${apart.otherCurrency} stated only in another currency` : ''}.</span>
                {apart.worded ? <button type="button" className={BTN_S} onClick={() => setF({ cheque: 'worded', cheque_currency: '' })} data-testid="caprel-match-list-worded">List the {apart.worded} in words</button> : null}
                {apart.none ? <button type="button" className={BTN_S} onClick={() => setF({ cheque: 'none', cheque_currency: '' })} data-testid="caprel-match-list-none">List the {apart.none} with none</button> : null}
              </div>
            ) : null}
            {f.cheque === 'worded' || f.cheque === 'none' ? (
              <div className={`flex flex-wrap items-center gap-2 border-b border-axal-hairline px-4 py-2.5 text-[12px] ${MUTED} dark:border-gray-800`} data-testid="caprel-match-cheque-listing">
                <span className="mr-auto">{f.cheque === 'worded' ? 'Funds that state their cheque in words only.' : 'Funds with no cheque stated.'}</span>
                <button type="button" className={BTN_S} onClick={() => setF({ cheque: '' })}>Clear</button>
              </div>
            ) : null}
            {read.status === 'unreadable' ? <div className="px-4 py-3"><Unreadable what="The fund directory" claim="This is not a claim that no fund fits." onRetry={() => setN((x) => x + 1)} /></div> : null}
            {read.status === 'loading' && !d ? <div className="m-4 h-40 animate-pulse rounded-lg bg-axal-ground dark:bg-gray-800" data-testid="caprel-match-loading" /> : null}
            {d ? (
              <div>
                <ResponsiveRecords>
                  <table role="table" className="w-full min-w-[960px] border-collapse text-left text-[12.5px]">
                    <thead role="rowgroup"><tr role="row" className={`border-b border-axal-hairline text-[10.5px] font-extrabold uppercase tracking-wide ${MUTED} dark:border-gray-800`}>
                      {['Shortlist', 'Fund · focus', 'Headquarters', 'What it states', 'Fund size', 'Fit', 'Warm path', ''].map((h) => <th role="columnheader" key={h} className="px-3 py-2 font-extrabold">{h === 'Shortlist' ? <span className="sr-only">{h}</span> : h}</th>)}
                    </tr></thead>
                    <tbody role="rowgroup">
                      {items.map((fund) => (
                        <tr role="row" key={fund.uid} className={`border-b border-axal-hairline align-top last:border-0 dark:border-gray-800 ${uids.includes(String(fund.uid)) ? 'bg-axal-lavender max-lg:border-violet-600 dark:bg-violet-950/30' : ''}`} data-testid="caprel-match-row">
                          <td role="cell" className="px-3 py-2.5">
                            <label className={`flex cursor-pointer items-center gap-2 text-[12.5px] font-semibold max-lg:min-h-11 ${INK}`}>
                              <input type="checkbox" className="h-4 w-4 accent-violet-600 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-violet-600 max-lg:h-5 max-lg:w-5" checked={uids.includes(String(fund.uid))}
                                onChange={() => tick(fund)} aria-label={`Tick ${fund.name}`} data-testid="caprel-match-tick" />
                              <span aria-hidden="true" className="lg:hidden">{uids.includes(String(fund.uid)) ? 'In your shortlist' : 'Add to your shortlist'}</span>
                            </label>
                          </td>
                          <td role="cell" className="px-3 py-2.5"><RecordLabel>Fund</RecordLabel><div className={`font-bold ${INK}`}>{fund.name}</div><div className={MUTED}>Focus: {fund.sector_focus || 'Not recorded'}</div>
                            {shown.lineFor(fund) ? <div className="mt-1 text-[11.5px] text-violet-800 dark:text-violet-300" data-testid="caprel-match-rank-line">{shown.lineFor(fund)}</div> : null}</td>
                          <td role="cell" className={`px-3 py-2.5 ${INK}`}><RecordLabel>Headquarters</RecordLabel>{fund.hq || 'Not recorded'}</td>
                          <MandateCell mandate={fund.mandate} />
                          <td role="cell" className={`px-3 py-2.5 font-mono ${fund.fund_size_cents != null ? INK : MUTED}`} data-testid="caprel-match-size"><RecordLabel>Fund size</RecordLabel>{fundSize(fund)}</td>
                          <td role="cell" className="px-3 py-2.5"><RecordLabel>Fit</RecordLabel>
                            <FitMark fit={fund.fit} />
                            <div className={`mt-1 text-[11.5px] ${MUTED}`}>Their focus: {fund.fit?.their_focus || 'not recorded'}. Your sector: {fund.fit?.your_sector || 'not recorded'}.</div>
                          </td>
                          <td role="cell" className={`px-3 py-2.5 ${fund.warm_paths?.length ? INK : MUTED}`}><RecordLabel>Warm path</RecordLabel>{fund.warm_paths?.length ? fund.warm_paths.map((w) => w.sentence).join('; ') : '—'}</td>
                          <td role="cell" className="px-3 py-2.5 text-right">
                            {isTracked(fund)
                              ? <span className={`text-[12px] font-semibold ${MUTED}`} data-testid="caprel-match-tracked">In your pipeline</span>
                              : <button type="button" className={BTN_S} onClick={() => setAdding(fund)} data-testid="caprel-match-add">Add to pipeline</button>}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </ResponsiveRecords>
                {!items.length ? <p className={`m-0 px-4 py-3 text-[12.5px] ${MUTED}`} data-testid="caprel-match-none">No fund in the directory matches these filters.</p> : null}
              </div>
            ) : null}
            {d ? (
              <div className="flex items-center justify-between gap-2 border-t border-axal-hairline px-4 py-2.5 text-[12px] dark:border-gray-800">
                <span className={MUTED} data-testid="caprel-match-count">{pageLine(f.offset, items.length, d.total)}</span>
                <span className="flex gap-2">
                  <button type="button" className={BTN_S} disabled={f.offset === 0} onClick={() => goPage(Math.max(0, f.offset - MATCH_PAGE))}>Previous</button>
                  <button type="button" className={BTN_S} disabled={f.offset + items.length >= d.total} onClick={() => goPage(f.offset + MATCH_PAGE)} data-testid="caprel-match-next">Next</button>
                </span>
              </div>
            ) : null}
            </>}
            {!phone && d && !onPage && ticks.length ? (
              <p className={`m-0 border-t border-axal-hairline px-4 py-2.5 text-[12px] ${MUTED} dark:border-gray-800`} data-testid="caprel-match-nothing-to-rank">There is nothing on this page to rank. Your shortlist keeps its {funds(ticks.length)} and can still be reviewed.</p>
            ) : null}
            {phone && d && !result ? (
              <div className="sticky bottom-0 z-10 flex flex-wrap items-center gap-2 rounded-b-xl border-t border-axal-hairline bg-white px-4 py-2.5 pb-[max(10px,env(safe-area-inset-bottom))] dark:border-gray-800 dark:bg-gray-900" data-testid="caprel-match-bar">
                <span className="mr-auto min-w-0 text-[12.5px]"><strong className={`block ${INK}`}>{ticks.length} in your shortlist</strong><span className={MUTED}>{barLine(ticks, listAt, page)}</span></span>
                <button type="button" onClick={review} data-testid="caprel-match-review" className="inline-flex min-h-11 items-center justify-center rounded-lg bg-violet-600 px-4 text-[13px] font-bold text-white hover:bg-violet-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-violet-600">Review and rank</button>
                {full ? <span role="alert" className="w-full text-[12px] font-semibold text-red-700 dark:text-red-300" data-testid="caprel-match-full">{FULL_LINE}</span> : null}
              </div>
            ) : null}
          </section>
          <section className={`${CARD} flex flex-col gap-2 border-violet-200 bg-axal-lavender p-4 dark:border-violet-900 dark:bg-violet-950/30`} data-testid="caprel-match-verified">
            <h3 className={`m-0 text-[14px] font-extrabold ${INK}`}>Investors on Axal</h3>
            <p className={`m-0 text-[12.5px] ${INK}`}>{d ? verifiedLine(d.verified_investors) : 'Read with the directory.'}</p>
            <Link to={tabHref(TABS.find((t) => t.id === 'calls'), search)} className={`${BTN_S} w-fit no-underline`}>Open Calls</Link>
          </section>
          <section className={`${CARD} flex flex-col gap-2 p-4`} data-testid="caprel-match-network">
            <h3 className={`m-0 text-[14px] font-extrabold ${INK}`}>Your network</h3>
            {network.length ? network.map((w) => (
              <div key={w.key} className="flex flex-wrap items-center gap-2 border-t border-axal-hairline py-2 first:border-0 dark:border-gray-800">
                <div className="mr-auto"><div className={`text-[13px] font-bold ${INK}`}>{w.name}</div><div className={`text-[12px] ${MUTED}`}>{w.title ? `${w.title} at ` : 'Works at '}{w.fund}</div></div>
                {w.prospectId
                  ? <button type="button" className={BTN_S} onClick={() => setAsking(w)} data-testid="caprel-match-intro">Ask for an intro</button>
                  : <button type="button" className={BTN_S} onClick={() => setAdding(w.fundRow)} data-testid="caprel-match-intro-add">Add {w.fund} first</button>}
              </div>
            )) : <p className={`m-0 text-[12.5px] ${MUTED}`}>{d?.warm_basis || 'Nobody in your network works at a fund on this page.'}</p>}
            <p className={`m-0 text-[11.5px] ${MUTED}`}>Ask for an intro has Eadwyn draft it; the draft waits in <Link to={tabHref(outreach, search)} className="underline">Outreach</Link>, and you send it from your own email. A fund is in your pipeline first, so the intro sits on its record.</p>
          </section>
        </div>
      </div>
      {reviewing ? <ShortlistSheet ticks={ticks} listAt={listAt} missing={missing} phone={phone} opener={opener} onRemove={remove} onClose={() => setReviewing(false)} rankProps={{ ...rankProps, run: press }} /> : null}
      {adding ? <AddDialog projectId={projectId} fund={adding} onClose={() => setAdding(null)} onDone={() => { setAdded((x) => new Set(x).add(String(adding.uid))); setN((x) => x + 1); }} /> : null}
      {asking ? <DraftDialog projectId={projectId} purpose="intro" prospect={{ id: asking.prospectId, name: asking.fund }} via={asking.name} onClose={() => setAsking(null)} /> : null}
    </div>
  );
}
