/**
 * D10640 part 13 (#10640, COR-20) — "Who does what" on Firm Settings. The firm's main account gives each colleague sales,
 * delivery, support or finance. Anyone else reads their own functions and who sets them.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { partnerFirmApi as api } from '../../lib/api/partnerFirm.js';
import { DataState } from '../../ui/Honesty.jsx';
import GrowOpportunityForm from '../founder/GrowOpportunityForm.jsx';
import { BODY, CARD, HINT, MUTED, PLAIN } from '../founder/GrowOpportunityParts.jsx';
import { firmFunctionsForm, personLabel, personLine } from './firmFunctionsModel.js';
import { isNoPartnerProfile } from './kit';

const ID = 'who-does-what';

export default function FirmFunctions() {
  const [read, setRead] = useState({ data: null, error: null });
  const [open, setOpen] = useState(null);
  const [said, setSaid] = useState('');
  const turn = useRef(0), status = useRef(null), heading = useRef(null), sent = useRef(false);
  const load = useCallback(async () => {
    const mine = ++turn.current;
    try { const data = await api.people(); if (!Array.isArray(data?.people)) throw new Error('The answer holds no people'); if (mine === turn.current) setRead({ data, error: null }); return true; } catch (e) {
      if (mine === turn.current) setRead((r) => ({ ...r, error: { none: isNoPartnerProfile(e?.message), why: e?.status >= 400 && e.status < 500 ? e.message : null } }));
      return false;
    }
  }, []);
  useEffect(() => { load(); return () => { turn.current += 1; }; }, [load]);
  useEffect(() => { if (said) status.current?.focus?.(); }, [said]);
  const { data: d, error } = read;
  // A refused page links here, so its reader lands on the answer.
  useEffect(() => {
    if (!d || sent.current || globalThis.location?.hash !== `#${ID}`) return;
    sent.current = true; heading.current?.scrollIntoView?.(); heading.current?.focus?.();
  }, [d]);

  // The firm profile above already says there is no firm.
  if (!d && error?.none) return null;
  const mine = d && !d.can_set ? d.people[0] : null;
  return <section className={`${CARD} mt-6 grid gap-3 p-5`} aria-labelledby={ID} data-testid="firm-functions">
    <h2 id={ID} ref={heading} tabIndex={-1} className="m-0 text-sm font-semibold text-axal-ink outline-none dark:text-gray-100">Who does what</h2>
    <p ref={status} role="status" tabIndex={-1} className={said ? `${BODY} font-bold outline-none` : 'sr-only'}>{said}</p>
    {!d && (error ? <DataState size="block" state="unavailable" what="Who does what" reason={error.why || undefined} onRetry={load} /> : <DataState size="block" state="loading" what="Who does what" />)}
    {d?.note && <p className={BODY}>{d.note}</p>}
    {mine && <p className={BODY} data-testid="firm-functions-mine"><b>You:</b> {personLine(mine)}.</p>}
    {d && !d.can_set && d.set_by && <p className={`m-0 ${MUTED}`}>{personLabel(d.set_by)} sets who does what in your firm.</p>}
    {d?.can_set && <>
      <p className={HINT}>You are your firm’s main account. Give a colleague a function, and they see and change only what it gives, for every client.</p>
      {d.people.length < 2 && <p className={`m-0 ${MUTED}`}>Nobody else has an account in your firm yet.</p>}
      <ul className="m-0 grid list-none gap-2 p-0">{d.people.map((p) => {
        const form = open === p.user_id ? firmFunctionsForm(p) : null;
        return <li key={p.user_id} className="grid gap-3 rounded-lg border border-axal-hairline p-3 dark:border-gray-700" data-testid={`firm-person-${p.user_id}`}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className={`${BODY} min-w-0`}><h3 className="m-0 text-[13px] font-bold">{personLabel(p)}</h3><span className={`${MUTED} block`}>{personLine(p)}</span></div>
            {!p.main && !form && <button type="button" className={PLAIN} aria-label={`Change what ${personLabel(p)} does`} onClick={() => { setSaid(''); setOpen(p.user_id); }}>Change</button>}
          </div>
          {form && <GrowOpportunityForm form={form} testId="firm-functions-form" onCancel={() => { setOpen(null); setSaid('Nothing was changed.'); }} onReload={load}
            onSave={async (v) => { const now = await api.setFunctions(p.user_id, form.body(v)); turn.current += 1; setRead({ data: now, error: null }); setOpen(null); setSaid(form.done); }} />}
        </li>;
      })}</ul>
    </>}
  </section>;
}
