/**
 * D10640 part 8 (#10640) — one customer opportunity, opened over the list (COR-02): five dated states, the next action,
 * every proposal version, and each deliverable with what the buyer said and the recovery (COR-03). Each control records
 * something that happened. None of them sends a message or moves money.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { growOpportunitiesApi as api } from '../../lib/api/growOpportunities.js';
import { DataState, StateChip } from '../../ui/Honesty.jsx';
import Sheet from '../../ui/Sheet.jsx';
import GrowOpportunityForm from './GrowOpportunityForm.jsx';
import { CARD, Cell, Chip, MUTED, PLAIN } from './GrowOpportunityParts.jsx';
import { rowOf } from './growOpportunitiesModel.js';
import { changeForm, decisionForm, deliverableForm, deliverableView, deliveryForm, FIVE, proposalForm, proposalViews } from './growOpportunityDetailModel.js';

const SECTION = `${CARD} grid gap-3 p-4`;
const H3 = 'm-0 text-[14px] font-extrabold text-axal-ink outline-none dark:text-gray-100';
const BODY = 'm-0 break-words text-[13px] leading-snug text-axal-ink dark:text-gray-100';

function Fact({ label, cell }) {
  return <div className="contents"><dt className={MUTED}>{label}</dt><dd className="m-0 min-w-0 break-words"><Cell cell={cell} /></dd></div>;
}
function Proposal({ p, actions, children }) {
  return <li className="grid gap-1.5 py-3 first:pt-0 last:pb-0" data-testid={`proposal-${p.uid}`}>
    <div className="flex flex-wrap items-center gap-2"><b className={BODY}>{p.title}</b><Chip {...p.state} /><span className={MUTED}>{p.sent}</span></div>
    {p.price ? <p className={BODY}><b className="tabular-nums">{p.price}</b>{p.step && <span className={MUTED}> · {p.step}</span>}</p> : <p className="m-0 flex flex-wrap items-center gap-2"><StateChip kind="refused" label="Price not shown to you" /><span className={MUTED}>{p.price_reason}</span></p>}
    {p.scope && <p className={`${BODY} whitespace-pre-line`}>{p.scope}</p>}
    {actions}{children}
  </li>;
}
function Deliverable({ d, onStep, children }) {
  return <li className="grid gap-1.5 py-3 first:pt-0 last:pb-0" data-testid={`deliverable-${d.uid}`}>
    <div className="flex flex-wrap items-center gap-2"><b className={BODY}>{d.title}</b><Chip {...d.state} />{d.on && <span className={`${MUTED} tabular-nums`}>{d.on}</span>}</div>
    <p className={`m-0 ${MUTED}`}>{[d.who, d.due, d.invoice].filter(Boolean).join(' · ')}</p>
    {d.dispute && <p className={BODY}><b>The buyer disputes:</b> {d.dispute}</p>}
    {d.recovery && <p className={BODY}><b>Recovery:</b> {d.recovery.action} <span className={MUTED}>What went wrong: {d.recovery.reason}</span></p>}
    {d.needs_recovery && <p className={`m-0 ${MUTED}`}>Plan the recovery before it can be sent again.</p>}
    {!children && d.steps.length > 0 && <div className="flex flex-wrap gap-2">{d.steps.map((s) => <button key={s.kind} type="button" className={PLAIN} aria-label={`${s.label}: ${d.title}`} onClick={() => onStep(s.kind)}>{s.label}</button>)}</div>}
    {children}
    {d.history.length > 0 && <details><summary className={`min-h-[24px] cursor-pointer font-bold ${MUTED}`}>History</summary><ol className="m-0 mt-1 grid list-none gap-1 p-0">{d.history.map((e) => <li key={e.key} className={MUTED}><b>{e.when}</b> · {e.what}{e.who && `, ${e.who}`}{e.more && ` · ${e.more}`}{e.reason && ` · ${e.reason}`}</li>)}</ol></details>}
  </li>;
}

export default function GrowOpportunityDetail({ projectId, uid, name, onClose, onChanged }) {
  const [read, setRead] = useState({ data: null, at: null, busy: true, error: null });
  const [form, setForm] = useState(null);
  const [said, setSaid] = useState('');
  const turn = useRef(0), status = useRef(null);

  const load = useCallback(async () => {
    const mine = ++turn.current;
    setRead((r) => ({ ...r, busy: true }));
    try {
      const data = await api.read(projectId, uid);
      if (mine === turn.current) setRead({ data, at: new Date(), busy: false, error: null });
      return true;
    } catch (e) {
      if (mine === turn.current) setRead((r) => ({ ...r, busy: false, error: { why: e?.status >= 400 && e.status < 500 ? e.message : null } }));
      return false;
    }
  }, [projectId, uid]);
  useEffect(() => { load(); return () => { turn.current += 1; }; }, [load]);
  // The form that was open is gone, so focus goes to what it did.
  useEffect(() => { if (said) status.current?.focus?.(); }, [said]);

  const d = read.data, o = d?.opportunity;
  const open = (at, shape, save) => { setSaid(''); setForm({ at, shape, save }); };
  const shut = () => { setForm(null); setSaid('Nothing was changed.'); };
  /** The save reads the record as it stands now, so "Show the current record" lets the same form be sent again. */
  const draw = (at) => (form?.at === at ? <GrowOpportunityForm key={at} form={form.shape} testId="opportunity-form" onCancel={shut} onReload={async () => { if (await load()) setSaid('This is the current record. What you typed is still in the form.'); }}
    onSave={async (values) => { await form.save(form.shape.body(values), d); setForm(null); setSaid(form.shape.done); load(); onChanged(); }} /> : null);
  const may = (part) => o.access.edits.includes(part);
  const cells = o && rowOf(o);
  const versions = d ? proposalViews(d.proposals) : [], last = d?.proposals.at(-1);
  const signed = d?.proposals.some((p) => p.state === 'signed');
  const now = (r, key, id) => r[key].find((x) => x.uid === id);

  return <Sheet title={o?.name || name || 'Opportunity'} sub={cells?.who} width={760} onClose={onClose} testId="opportunity-detail">
    <div className="grid gap-3 p-5" aria-busy={read.busy || undefined}>
      <p ref={status} role="status" tabIndex={-1} className={said ? `${CARD} m-0 px-4 py-2 text-[12.5px] text-axal-ink outline-none dark:text-gray-100` : 'sr-only'} data-testid="opportunity-said">{said}</p>
      {!d && (read.error ? <DataState size="block" state="unavailable" what="This opportunity" reason={read.error.why || undefined} onRetry={load} /> : <><p className={`m-0 ${MUTED}`}>Loading this opportunity</p><DataState size="block" state="loading" what="This opportunity" /></>)}
      {d && <>
        {read.error && <div role="alert" className={`${CARD} flex flex-wrap items-center gap-2 px-4 py-2 ${BODY}`} data-testid="opportunity-detail-stale"><StateChip kind="stale" label={`Read at ${read.at.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}`} /><span>This could not be read again, so it may have changed since.</span><button type="button" className={PLAIN} onClick={load}>Read again</button></div>}
        <dl className="m-0 grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5" data-testid="opportunity-five">{FIVE.map(([key, label]) => <div key={key} className={`${CARD} min-w-0 p-3 text-[12.5px] leading-snug text-axal-ink dark:text-gray-100`} data-testid={`opportunity-state-${key}`}><dt className="mb-1.5 text-[10px] font-extrabold uppercase tracking-[.06em] text-axal-muted dark:text-gray-400">{label}</dt><dd className="m-0 break-words"><Cell cell={cells[key]} /></dd></div>)}</dl>
        <p className={`m-0 ${MUTED}`}>A signed proposal records scope, not money. Collected counts recorded payments only, less refunds.</p>

        <section className={SECTION} aria-labelledby="opportunity-next">
          <h3 id="opportunity-next" className={H3}>Next action</h3>
          <dl className="m-0 grid grid-cols-[116px_minmax(0,1fr)] gap-x-3 gap-y-2 text-[13px] text-axal-ink dark:text-gray-100">
            <Fact label="Owner" cell={o.owner ? { text: o.owner.name || 'Unnamed member' } : { chip: { tone: 'unrecorded', glyph: '○', word: 'No owner' } }} /><Fact label="Next action" cell={cells.next} /><Fact label="Buyer criterion" cell={cells.criterion} />
            <Fact label="Contact" cell={!o.contact ? { chip: { tone: 'denied', glyph: '⊘', word: 'Not shown to you' }, note: o.contact_reason } : o.contact.name || o.contact.email ? { text: o.contact.name || o.contact.email, note: o.contact.name ? o.contact.email : null } : { chip: { tone: 'unrecorded', glyph: '○', word: 'Not recorded' } }} />
            {o.stage === 'lost' && o.lost_reason && <Fact label="Why lost" cell={{ text: o.lost_reason }} />}
          </dl>
          {draw('change') || (may('next_action') && <div><button type="button" className={PLAIN} data-testid="opportunity-change" onClick={() => open('change', changeForm(o, d.members, o.access.functions.length > 0), (body, r) => api.change(projectId, uid, { ...body, revision: r.opportunity.revision }))}>Change</button></div>)}
        </section>

        <section className={SECTION} aria-labelledby="opportunity-scope">
          <h3 id="opportunity-scope" className={H3}>Scope · proposal versions</h3>
          {versions.length ? <ul className="m-0 list-none divide-y divide-axal-hairline p-0 dark:divide-gray-800">{versions.map((v, i) => { const p = d.proposals[i]; const decide = (state) => open(`proposal-${v.uid}`, decisionForm(p, state), (body) => api.decideProposal(projectId, uid, v.uid, body)); return <Proposal key={v.uid} p={v}
            actions={form?.at !== `proposal-${v.uid}` && v.waiting && may('scope') && <div className="flex flex-wrap gap-2"><button type="button" className={PLAIN} onClick={() => decide('signed')}>Record as signed</button><button type="button" className={PLAIN} onClick={() => decide('withdrawn')}>Withdraw</button></div>}>{draw(`proposal-${v.uid}`)}</Proposal>; })}</ul>
            : <p className={`m-0 ${MUTED}`}>{o.scope.state === 'none' ? 'No proposal is recorded yet.' : 'No signed version yet.'}</p>}
          {draw('proposal') || (may('scope') && <div><button type="button" className={PLAIN} data-testid="opportunity-add-proposal" onClick={() => open('proposal', proposalForm(last), (body, r) => api.addProposal(projectId, uid, { ...body, after_version: r.proposals.at(-1)?.version ?? 0 }))}>{last ? 'Record a new version' : 'Record a proposal'}</button></div>)}
        </section>

        <section className={SECTION} aria-labelledby="opportunity-deliverables">
          <h3 id="opportunity-deliverables" className={H3}>Deliverables · who must deliver</h3>
          {d.deliverables.length ? <ul className="m-0 list-none divide-y divide-axal-hairline p-0 dark:divide-gray-800">{d.deliverables.map((x) => <Deliverable key={x.uid} d={deliverableView(x, d.invoices, o.access.edits)}
            onStep={(kind) => open(`deliverable-${x.uid}`, deliveryForm(x, kind, d.members), (body, r) => api.recordDelivery(projectId, uid, x.uid, { ...body, revision: now(r, 'deliverables', x.uid).revision }))}>{draw(`deliverable-${x.uid}`)}</Deliverable>)}</ul>
            : <p className={`m-0 ${MUTED}`}>{signed || o.scope.state === 'signed' ? 'No deliverable is recorded yet.' : 'Deliverables come from a signed proposal. None is signed yet.'}</p>}
          {draw('deliverable') || (may('deliverables') && o.scope.state === 'signed' && <div><button type="button" className={PLAIN} data-testid="opportunity-add-deliverable" onClick={() => open('deliverable', deliverableForm(d.members), (body) => api.addDeliverable(projectId, uid, body))}>Add a deliverable</button></div>)}
        </section>
      </>}
    </div>
  </Sheet>;
}
