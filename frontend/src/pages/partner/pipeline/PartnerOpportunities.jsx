/**
 * D10640 part 11 (#10640, COR-06) — a firm's opportunities at the top of Pipeline › Leads: one row per client need with its
 * owner, next action and five dated states, as cards below 1024px. A row opens the shared opportunity sheet.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { partnerOpportunitiesApi } from '../../../lib/api/partnerOpportunities.js';
import { DataState, StateChip } from '../../../ui/Honesty.jsx';
import { usePhoneWidth } from '../../../ui/phone/usePhoneWidth.js';
import { CARD, MUTED, OpportunityCards, OpportunityTable, PLAIN } from '../../founder/GrowOpportunityParts.jsx';
import { isNoPartnerProfile } from '../kit';
import { rowOf } from './partnerOpportunitiesModel.js';

const itemsOf = (d) => (Array.isArray(d?.items) ? d.items : []);

/** `turn` changes after a write elsewhere on the page, and reads the list again without blanking it. */
export default function PartnerOpportunities({ turn = 0, onOpen }) {
  const [read, setRead] = useState({ data: null, at: null, busy: true, error: null });
  const phone = usePhoneWidth();
  const mine = useRef(0);
  const load = useCallback(async (more = null) => {
    const now = ++mine.current;
    setRead((r) => ({ ...r, busy: true }));
    try {
      const page = await partnerOpportunitiesApi.list(more?.next_offset ?? 0);
      if (now !== mine.current) return;
      const held = new Set(itemsOf(more).map((o) => o.need_id));
      setRead({ data: more ? { ...page, items: [...itemsOf(more), ...itemsOf(page).filter((o) => !held.has(o.need_id))] } : page, at: new Date(), busy: false, error: null });
    } catch (e) {
      if (now === mine.current) setRead((r) => ({ ...r, busy: false, error: { none: isNoPartnerProfile(e?.message), why: e?.status >= 400 && e.status < 500 ? e.message : null } }));
    }
  }, []);
  useEffect(() => { load(); return () => { mine.current += 1; }; }, [load, turn]);

  const { data, error } = read;
  // The page already says there is no partner profile.
  if (!data && error?.none) return null;
  const rows = itemsOf(data).map(rowOf);
  return <section className="mb-6 grid gap-3" aria-labelledby="partner-opportunities-title" data-testid="partner-opportunities">
    <div><h2 id="partner-opportunities-title" className="m-0 text-[16px] font-extrabold text-axal-ink dark:text-gray-100">Opportunities{data ? ` · ${rows.length}${data.next_offset != null ? '+' : ''}` : ''}</h2>
      <p className={`m-0 ${MUTED}`}>By next action date. A signed proposal never counts as collected or recurring.</p></div>
    {!data && error && <div className={`${CARD} p-4`} data-testid="opportunities-unavailable"><DataState size="block" state="unavailable" what="Opportunities" reason={error.why || undefined} claim="This does not mean there are none." onRetry={() => load()} /></div>}
    {!data && !error && <div className={`${CARD} p-4`} data-testid="opportunities-loading"><p className={`m-0 ${MUTED}`}>Loading opportunities</p><DataState size="block" state="loading" what="Opportunities" /></div>}
    {data && <>
      {error && <div role="alert" className={`${CARD} flex flex-wrap items-center gap-2 px-4 py-2 text-[12.5px] text-axal-ink dark:text-gray-100`} data-testid="opportunities-stale"><StateChip kind="stale" label={`Read at ${read.at.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}`} /><span>These could not be read again, so they may have changed since.</span><button type="button" className={PLAIN} onClick={() => load()}>Read again</button></div>}
      <div className={`${CARD} overflow-hidden`} aria-busy={read.busy || undefined}>
        {rows.length === 0 ? <div className="p-5" data-testid="opportunities-empty"><b className="text-[14px] text-axal-ink dark:text-gray-100">No opportunities yet</b><p className={`m-0 mt-1 ${MUTED}`}>Each proposal you send appears here. So does a lead, once you record its owner or next action.</p></div>
          : phone ? <OpportunityCards rows={rows} onOpen={onOpen} /> : <OpportunityTable rows={rows} onOpen={onOpen} of="your firm" />}
      </div>
      <div className="flex flex-wrap items-center gap-3">
        {data.next_offset != null && <button type="button" className={PLAIN} disabled={read.busy} onClick={() => load(data)} data-testid="opportunities-more">Show more</button>}
        {rows.length > 0 && <Link to="/delivery/deliverables" className={PLAIN}>Open Delivery · Deliverables</Link>}
      </div>
    </>}
  </section>;
}
