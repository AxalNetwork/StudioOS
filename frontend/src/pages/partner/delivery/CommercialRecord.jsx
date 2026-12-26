/**
 * D10654 part 3 (#10654, QV-07 and QV-16): the commercial record of each signed pilot, above the deliverables log: the
 * signed pilot, delivered work, collected cash and repeat purchase as four records, none standing in for another.
 */
import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { serviceComparisonsApi } from '../../../lib/api/serviceComparisons';
import { Unreadable, Unrecorded } from '../../../ui/Honesty';
import { Pill, SlideOver, isNoPartnerProfile, offerGhostButtonClass } from '../kit';
import { LinkSaleForm, ProgressForm } from '../offers/SaleForms';
import { day, hours, moneyCents } from '../offers/qualifyModel';
import { EYEBROW, MUTED, QCard } from '../offers/qualifyParts';
import { zoneReadError } from '../offers/useGuardedWrite';

function Tile({ label, chip, value, note, testId }) {
  return (
    <div className="min-w-0 space-y-1 rounded-lg border border-axal-hairline p-3 dark:border-gray-700" data-testid={testId}>
      <h4 className={EYEBROW}>{label}</h4>
      {value != null && <b className="block text-[18px] tabular-nums">{value}</b>}
      {chip}
      {note && <span className={`block ${MUTED}`}>{note}</span>}
    </div>
  );
}

function Record({ r, onOpen }) {
  const { signed_pilot: s, delivered_work: d, collected_cash: c, repeat_purchase: again, second_purchase: next } = r;
  const m = (cents, cur = r.currency) => moneyCents(cents, cur);
  return (
    <QCard title={`${r.service_name} for ${r.buyer_name}`} data-testid="commercial-record"
      aside={<Link className="inline-flex min-h-[44px] items-center text-[13px] font-semibold text-amber-800 underline dark:text-amber-300" to={`/offers/testing?comparison=${encodeURIComponent(r.uid)}&version=${r.version}`}>Comparison v{r.version}</Link>}>
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Tile testId="commercial-signed" label="Signed pilot" value={m(s.total_cents, s.currency)} note={<>Signed {day(s.at)}{s.client ? ` · ${s.client}` : ''}
            {s.approved_total_cents != null && <span className="block">Approved: {s.cases} cases × {m(s.approved_per_case_cents)} = {m(s.approved_total_cents)}. {s.differs_from_approved === null ? 'In another currency, so not compared.' : s.differs_from_approved ? 'The signed amount is different.' : 'The signed amount is the same.'}</span>}</>}
          chip={s.state === 'cancelled' ? <Pill tone="neutral">Cancelled</Pill> : <Pill tone="ok">Signed</Pill>} />
        <Tile testId="commercial-delivered" label="Delivered work" value={d.cases_delivered == null ? null : `${d.cases_delivered} of ${d.cases} cases`}
          chip={d.state === 'not_recorded' ? <Unrecorded /> : <Pill tone={d.state === 'delivered' ? 'ok' : 'info'}>{d.state === 'delivered' ? 'Delivered' : 'In progress'}</Pill>}
          note={d.as_of ? `As of ${day(d.as_of)} · ${d.source}` : d.at ? `Delivered ${day(d.at)} · case count not recorded` : null} />
        <Tile testId="commercial-cash" label="Collected cash" value={m(c.cents, c.currency)}
          chip={c.state === 'not_recorded' || c.state === 'void' ? <Unrecorded /> : c.state === 'collected' ? <Pill tone="ok">Paid</Pill> : <Pill tone="warn">{m(c.outstanding_cents, c.currency)} outstanding</Pill>}
          note={c.state === 'collected' ? `Invoice paid ${day(c.at)}` : c.state === 'outstanding' ? 'Invoiced, not yet paid' : c.state === 'void' ? 'The invoice was voided.' : 'No invoice on this engagement.'} />
        <Tile testId="commercial-repeat" label="Repeat purchase" value={again.state === 'recorded' ? again.count : null}
          chip={again.state === 'recorded' ? <Pill tone="ok">Recorded</Pill> : <Unrecorded />} note={again.state === 'recorded' ? `First ${day(again.first_at)}` : s.state === 'cancelled' ? 'The pilot was cancelled, so no purchase repeats it.' : 'No second purchase yet'} />
      </div>
      <p className="text-[13px]">{r.recurring_from ? `Counts as recurring from ${day(r.recurring_from)}, the first repeat purchase. The pilot itself does not.` : 'A pilot is not recurring revenue. This counts as recurring only once a repeat purchase is recorded, and only from that purchase on.'}</p>
      {next && (
        <p className="text-[13px]" data-testid="commercial-criterion"><b className="block">What would justify a second purchase</b>{next.criterion}{' '}
          <span className="block">{next.measured ? `Measured so far: ${hours(next.measured.hours_per_case)} per case across ${next.measured.cases} cases.` : 'Nothing measured yet.'}
            {' '}{next.met === true ? 'Met.' : next.target ? `Not yet met${next.cases_to_go ? ` · ${next.cases_to_go} ${next.cases_to_go === 1 ? 'case' : 'cases'} to go` : ''}.` : 'No target figure was set.'}</span></p>
      )}
      {s.state !== 'cancelled' && (
        <div className="flex flex-wrap gap-2">
          <button type="button" className={offerGhostButtonClass} aria-haspopup="dialog" onClick={() => onOpen({ r, what: 'progress' })}>Record cases delivered</button>
          <button type="button" className={offerGhostButtonClass} aria-haspopup="dialog" onClick={() => onOpen({ r, what: 'repeat' })}>Record a repeat purchase</button>
        </div>
      )}
    </QCard>
  );
}

export default function CommercialRecord({ api = serviceComparisonsApi }) {
  const [state, setState] = useState({ data: null, error: null });
  const [open, setOpen] = useState(null);
  const load = useCallback(() => {
    setState((s) => ({ ...s, error: null }));
    api.commercial().then((data) => {
      // An answer without the list is a failed read: this section must never take the deliverables below it down.
      if (!Array.isArray(data?.records)) throw new Error('The answer was not a commercial record.');
      setState({ data, error: null });
    }).catch((e) => setState({ data: null, error: zoneReadError(e), noFirm: isNoPartnerProfile(e?.message) }));
  }, [api]);
  useEffect(() => { load(); }, [load]);
  const done = () => { setOpen(null); load(); };
  // No firm, or no pilot signed from a comparison: the deliverables below are the whole zone.
  if (state.noFirm || (state.data && !state.data.records.length)) return null;
  return (
    <section className="mb-8 space-y-3" aria-label="Commercial record" data-testid="commercial-section">
      <h2 className="text-[18px] font-extrabold text-axal-ink dark:text-gray-100">Commercial record</h2>
      {state.error && <Unreadable what="The commercial record" claim={`This says nothing about what was signed or paid. ${state.error}`} onRetry={load} size="block" />}
      {!state.data && !state.error && <p role="status" className={MUTED}>Loading the commercial record.</p>}
      {(state.data?.records || []).map((r) => <Record key={r.uid} r={r} onOpen={setOpen} />)}
      {state.data?.truncated && <p className={MUTED}>The {state.data.records.length} most recent are shown. There are more.</p>}
      <SlideOver open={!!open} onClose={() => setOpen(null)} title={open?.what === 'repeat' ? 'Record a repeat purchase' : 'Record cases delivered'}>
        {open?.what === 'progress' && <ProgressForm api={api} uid={open.r.uid} onDone={done} onCancel={() => setOpen(null)} />}
        {open?.what === 'repeat' && <LinkSaleForm api={api} uid={open.r.uid} version={open.r.version} kind="repeat" onDone={done} onCancel={() => setOpen(null)} />}
      </SlideOver>
    </section>
  );
}
